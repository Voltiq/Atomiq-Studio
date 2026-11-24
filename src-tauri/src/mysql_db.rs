//! MariaDB and MySQL, over the text protocol so values arrive exactly as
//! the server formats them.

use std::time::{Duration, Instant};

use mysql::consts::{ColumnFlags, ColumnType};
use mysql::prelude::Queryable;
use mysql::{ClientIdentity, Column, Conn, DriverError, Error, OptsBuilder, SslOpts, Value};

use crate::export::Writer;
use crate::model::*;

pub struct MyConn {
    conn: Conn,
    /// Database selected on the connection, as far as we know.
    database: Option<String>,
    last_used: Instant,
    broken: bool,
    encrypted: bool,
    /// The connection's sql_select_limit, when it isn't the server's default (none).
    select_limit: Option<u64>,
}

impl MyConn {
    pub fn is_broken(&self) -> bool {
        self.broken
    }

    pub fn database(&self) -> Option<String> {
        self.database.clone()
    }
}

fn describe(e: &Error) -> String {
    match e {
        Error::MySqlError(err) if err.code == 1045 && err.message.contains("using password: NO") => {
            no_password_hint(&err.message)
        }
        Error::MySqlError(err) => format!("{} (error {})", err.message, err.code),
        Error::DriverError(DriverError::TlsNotSupported) => {
            "The server doesn't support encrypted connections. Set Encryption to “Prefer” or “Off”.".into()
        }
        Error::IoError(err) => friendly_io(err),
        Error::DriverError(DriverError::UnknownAuthPlugin(plugin)) => unsupported_auth(plugin),
        other => other.to_string(),
    }
}

/// Signed in without a password and refused. With Windows sign-in that usually
/// means no MariaDB account is tied to this Windows account yet, so say which
/// account Windows presented and how to allow it.
fn no_password_hint(message: &str) -> String {
    match crate::winauth::windows_account() {
        Some(account) => {
            let user = account.rsplit('\\').next().unwrap_or(&account).to_string();
            format!(
                "{message} (error 1045). If you sign in with Windows: Windows presented the account {account}, and no \
                 MariaDB account accepts it. An administrator can allow it with \
                 CREATE USER '{user}'@'localhost' IDENTIFIED VIA gssapi AS '{account}'; then connect as {user}. \
                 Otherwise, enter this account's password."
            )
        }
        None => format!("{message} (error 1045). Enter this account's password."),
    }
}

/// The account signs in some other way than with a password, which the driver
/// can't speak (Windows sign-in is handled by the vendored driver on Windows).
fn unsupported_auth(plugin: &str) -> String {
    match plugin {
        "auth_gssapi_client" => "This account signs in with GSSAPI (Kerberos), which Atomiq Studio supports on Windows \
            only. Use an account with a password."
            .into(),
        "dialog" | "auth_pam" => "This account signs in through PAM, which Atomiq Studio doesn't support yet. \
            Use an account with a password."
            .into(),
        other => format!("This account signs in with “{other}”, which Atomiq Studio doesn't support yet. Use an account with a password."),
    }
}

fn friendly_io(err: &std::io::Error) -> String {
    use std::io::ErrorKind::*;
    match err.kind() {
        ConnectionRefused => "The server refused the connection. Check the host and port, and that the database server is running.".into(),
        TimedOut | WouldBlock => "The server didn't answer in time. Check the host and port, and any firewall in between.".into(),
        ConnectionReset | ConnectionAborted | BrokenPipe | UnexpectedEof => {
            "The server closed the connection.".into()
        }
        _ => err.to_string(),
    }
}

fn sql_error(e: &Error) -> SqlError {
    match e {
        Error::MySqlError(err) => SqlError {
            message: err.message.clone(),
            code: Some(format!("{} ({})", err.code, err.state)),
            ..Default::default()
        },
        other => SqlError::plain(describe(other)),
    }
}

/// Errors that leave the connection unusable.
fn is_fatal(e: &Error) -> bool {
    !matches!(e, Error::MySqlError(_))
}

fn opts(cfg: &ConnectConfig, ssl: Option<SslOpts>) -> OptsBuilder {
    let mut init = vec!["SET NAMES utf8mb4".to_string()];
    if cfg.read_only {
        init.push("SET SESSION TRANSACTION READ ONLY".into());
    }
    let host = if cfg.tunnel_port.is_some() {
        "127.0.0.1"
    } else if cfg.host.trim().is_empty() {
        "localhost"
    } else {
        cfg.host.trim()
    };
    OptsBuilder::new()
        .ip_or_hostname(Some(host))
        .tcp_port(cfg.tunnel_port.unwrap_or(if cfg.port == 0 { 3306 } else { cfg.port }))
        .user(Some(cfg.user.clone()))
        .pass(Some(cfg.password.clone()))
        .db_name((!cfg.database.is_empty()).then(|| cfg.database.clone()))
        .prefer_socket(false)
        .tcp_connect_timeout(Some(Duration::from_secs(cfg.timeout_secs.max(1))))
        // Keep-alive probes notice a dead network path (and stop NAT and firewalls dropping idle connections).
        .tcp_keepalive_time_ms(Some(60_000))
        .init(init)
        .ssl_opts(ssl)
}

/// Encryption settings, with the CA and client certificate files checked up front
/// so a bad file gets a clear message rather than a TLS error.
fn ssl_opts(cfg: &ConnectConfig) -> Result<SslOpts, String> {
    let mut tls = SslOpts::default()
        .with_danger_accept_invalid_certs(!crate::tls::verify_chain(cfg))
        .with_danger_skip_domain_validation(cfg.ssl != SslMode::VerifyFull);
    if cfg.ssl == SslMode::Disable {
        return Ok(tls);
    }
    let ca = cfg.ssl_ca.trim();
    if !ca.is_empty() {
        crate::tls::load_ca(ca)?;
        tls = tls.with_root_cert_path(Some(std::path::PathBuf::from(ca)));
    }
    let cert = cfg.ssl_cert.trim();
    if !cert.is_empty() {
        crate::tls::load_identity(cert, &cfg.ssl_key)?;
        let lower = cert.to_ascii_lowercase();
        let identity = if lower.ends_with(".p12") || lower.ends_with(".pfx") {
            ClientIdentity::new(std::path::PathBuf::from(cert))
        } else {
            ClientIdentity::new_pem(std::path::PathBuf::from(cert), std::path::PathBuf::from(cfg.ssl_key.trim()))
        };
        tls = tls.with_client_identity(Some(identity));
    }
    Ok(tls)
}

pub fn connect(cfg: &ConnectConfig) -> Result<MyConn, String> {
    let tls = ssl_opts(cfg)?;
    let (conn, encrypted) = match cfg.ssl {
        SslMode::Disable => (Conn::new(opts(cfg, None)), false),
        SslMode::Prefer => match Conn::new(opts(cfg, Some(tls))) {
            Err(Error::DriverError(DriverError::TlsNotSupported)) => (Conn::new(opts(cfg, None)), false),
            other => (other, true),
        },
        SslMode::Require | SslMode::VerifyFull => (Conn::new(opts(cfg, Some(tls))), true),
    };
    let conn = conn.map_err(|e| describe(&e))?;
    Ok(MyConn {
        conn,
        database: (!cfg.database.is_empty()).then(|| cfg.database.clone()),
        last_used: Instant::now(),
        broken: false,
        encrypted,
        select_limit: None,
    })
}

/// Connects and reports the server version.
pub fn hello(cfg: &ConnectConfig) -> Result<(MyConn, String, bool), String> {
    let mut c = connect(cfg)?;
    let version: Option<String> = c
        .conn
        .query_first("SELECT VERSION()")
        .map_err(|e| describe(&e))?;
    let db: Option<Option<String>> = c.conn.query_first("SELECT DATABASE()").map_err(|e| describe(&e))?;
    c.database = db.flatten();
    let encrypted = c.encrypted;
    Ok((c, version.unwrap_or_default(), encrypted))
}

/// Reuses a pooled connection if it still answers, or opens a new one. The flag
/// says an existing connection had dropped and was replaced.
fn ready(cfg: &ConnectConfig, existing: Option<MyConn>) -> Result<(MyConn, bool), String> {
    let had = existing.is_some();
    if let Some(mut c) = existing {
        if !c.broken && (c.last_used.elapsed() < Duration::from_secs(10) || c.conn.ping().is_ok()) {
            return Ok((c, false));
        }
    }
    connect(cfg).map(|c| (c, had))
}

fn use_database(c: &mut MyConn, database: Option<&str>) -> Result<(), String> {
    let Some(db) = database.filter(|d| !d.is_empty()) else {
        return Ok(());
    };
    if c.database.as_deref() == Some(db) {
        return Ok(());
    }
    c.conn.select_db(db).map_err(|e| {
        if is_fatal(&e) {
            c.broken = true;
        }
        describe(&e)
    })?;
    c.database = Some(db.to_string());
    Ok(())
}

/// Has the server send at most `limit` rows of each result set (`None`: all of them), so a large
/// result isn't sent in full only to be cut off here. sql_select_limit only limits the rows sent
/// back: subqueries, INSERT ... SELECT, CREATE TABLE ... SELECT and stored routines are untouched.
fn select_limit(c: &mut MyConn, limit: Option<u64>) -> Result<(), String> {
    if c.select_limit == limit {
        return Ok(());
    }
    let sql = match limit {
        Some(n) => format!("SET SESSION sql_select_limit = {n}"),
        None => "SET SESSION sql_select_limit = DEFAULT".to_string(),
    };
    c.conn.query_drop(sql).map_err(|e| {
        c.broken = is_fatal(&e);
        describe(&e)
    })?;
    c.select_limit = limit;
    Ok(())
}

pub fn column_meta(col: &Column) -> ColumnMeta {
    use ColumnType::*;
    let flags = col.flags();
    let binary = col.character_set() == 63;
    let (name, kind) = match col.column_type() {
        MYSQL_TYPE_TINY => ("TINYINT", Kind::Number),
        MYSQL_TYPE_SHORT => ("SMALLINT", Kind::Number),
        MYSQL_TYPE_INT24 => ("MEDIUMINT", Kind::Number),
        MYSQL_TYPE_LONG => ("INT", Kind::Number),
        MYSQL_TYPE_LONGLONG => ("BIGINT", Kind::Number),
        MYSQL_TYPE_DECIMAL | MYSQL_TYPE_NEWDECIMAL => ("DECIMAL", Kind::Number),
        MYSQL_TYPE_FLOAT => ("FLOAT", Kind::Number),
        MYSQL_TYPE_DOUBLE => ("DOUBLE", Kind::Number),
        MYSQL_TYPE_YEAR => ("YEAR", Kind::Number),
        MYSQL_TYPE_BIT => ("BIT", Kind::Number),
        MYSQL_TYPE_DATE | MYSQL_TYPE_NEWDATE => ("DATE", Kind::Date),
        MYSQL_TYPE_TIME | MYSQL_TYPE_TIME2 => ("TIME", Kind::Date),
        MYSQL_TYPE_DATETIME | MYSQL_TYPE_DATETIME2 => ("DATETIME", Kind::Date),
        MYSQL_TYPE_TIMESTAMP | MYSQL_TYPE_TIMESTAMP2 => ("TIMESTAMP", Kind::Date),
        MYSQL_TYPE_JSON => ("JSON", Kind::Json),
        MYSQL_TYPE_ENUM => ("ENUM", Kind::Text),
        MYSQL_TYPE_SET => ("SET", Kind::Text),
        MYSQL_TYPE_GEOMETRY => ("GEOMETRY", Kind::Binary),
        MYSQL_TYPE_VECTOR => ("VECTOR", Kind::Binary),
        MYSQL_TYPE_TINY_BLOB | MYSQL_TYPE_MEDIUM_BLOB | MYSQL_TYPE_LONG_BLOB | MYSQL_TYPE_BLOB => {
            if binary {
                ("BLOB", Kind::Binary)
            } else {
                ("TEXT", Kind::Text)
            }
        }
        MYSQL_TYPE_VAR_STRING | MYSQL_TYPE_VARCHAR => {
            if binary {
                ("VARBINARY", Kind::Binary)
            } else {
                ("VARCHAR", Kind::Text)
            }
        }
        MYSQL_TYPE_STRING => {
            if flags.contains(ColumnFlags::ENUM_FLAG) {
                ("ENUM", Kind::Text)
            } else if flags.contains(ColumnFlags::SET_FLAG) {
                ("SET", Kind::Text)
            } else if binary {
                ("BINARY", Kind::Binary)
            } else {
                ("CHAR", Kind::Text)
            }
        }
        MYSQL_TYPE_NULL => ("NULL", Kind::Other),
        _ => ("UNKNOWN", Kind::Other),
    };
    let unsigned = kind == Kind::Number
        && flags.contains(ColumnFlags::UNSIGNED_FLAG)
        && !matches!(name, "BIT" | "YEAR");
    ColumnMeta {
        name: col.name_str().into_owned(),
        type_name: if unsigned { format!("{name} UNSIGNED") } else { name.to_string() },
        kind,
    }
}

fn convert(value: Value, meta: &ColumnMeta) -> Val {
    match value {
        Value::NULL => Val::Null,
        Value::Bytes(bytes) => match meta.kind {
            Kind::Binary => Val::Bytes(bytes),
            // BIT columns arrive as raw big-endian bytes.
            Kind::Number if meta.type_name == "BIT" => {
                let n = bytes.iter().fold(0u128, |acc, b| (acc << 8) | *b as u128);
                Val::Num(n.to_string())
            }
            Kind::Number => Val::Num(String::from_utf8_lossy(&bytes).into_owned()),
            _ => match String::from_utf8(bytes) {
                Ok(s) => Val::Text(s),
                Err(e) => Val::Bytes(e.into_bytes()),
            },
        },
        Value::Int(i) => Val::Num(i.to_string()),
        Value::UInt(u) => Val::Num(u.to_string()),
        Value::Float(f) => Val::Num(f.to_string()),
        Value::Double(d) => Val::Num(d.to_string()),
        other => Val::Text(other.as_sql(true).trim_matches('\'').to_string()),
    }
}

fn execute(c: &mut MyConn, index: usize, sql: &str, opts: &RunOptions, out: &mut Vec<StatementResult>) -> bool {
    let started = Instant::now();
    let mut result = match c.conn.query_iter(sql) {
        Ok(r) => r,
        Err(e) => {
            if is_fatal(&e) {
                c.broken = true;
            }
            out.push(StatementResult {
                index,
                duration_ms: elapsed_ms(started),
                error: Some(sql_error(&e)),
                ..Default::default()
            });
            return false;
        }
    };

    let mut ok = true;
    let mut produced = false;
    while let Some(mut set) = result.iter() {
        produced = true;
        let columns: Vec<ColumnMeta> = set.columns().as_ref().iter().map(column_meta).collect();
        let mut entry = StatementResult {
            index,
            has_rows: !columns.is_empty(),
            ..Default::default()
        };
        if columns.is_empty() {
            // Statements without rows carry their counts in the OK packet,
            // which has to be read before moving on.
            entry.affected_rows = Some(set.affected_rows()).filter(|_| changes_rows(sql));
            entry.last_insert_id = set.last_insert_id().filter(|id| *id > 0);
            entry.warnings = set.warnings() as u32;
            let info = set.info_str();
            if !info.is_empty() {
                entry.message = Some(info.into_owned());
            }
        }
        for row in set.by_ref() {
            match row {
                Ok(row) => {
                    if entry.rows.len() >= opts.max_rows {
                        entry.truncated = true;
                        if !opts.read_all {
                            // The rest of the set is skipped when the next one is read.
                            break;
                        }
                        entry.row_count += 1;
                        continue;
                    }
                    entry.row_count += 1;
                    let values = row
                        .unwrap()
                        .into_iter()
                        .zip(columns.iter())
                        .map(|(v, m)| convert(v, m).into_json(opts.text_limit))
                        .collect();
                    entry.rows.push(values);
                }
                Err(e) => {
                    if is_fatal(&e) {
                        c.broken = true;
                    }
                    entry.error = Some(sql_error(&e));
                    ok = false;
                    break;
                }
            }
        }
        entry.columns = columns;
        entry.duration_ms = elapsed_ms(started);
        out.push(entry);
        if !ok || c.broken {
            break;
        }
    }
    if !produced {
        out.push(StatementResult {
            index,
            affected_rows: Some(result.affected_rows()).filter(|_| changes_rows(sql)),
            duration_ms: elapsed_ms(started),
            ..Default::default()
        });
    }
    drop(result);
    ok
}

pub fn run(
    cfg: &ConnectConfig,
    existing: Option<MyConn>,
    database: Option<String>,
    statements: &[String],
    opts: &RunOptions,
    on_start: &dyn Fn(u32),
    pinned: bool,
) -> (Option<MyConn>, Result<RunResponse, String>) {
    let (mut c, reconnected) = match ready(cfg, existing) {
        Ok(c) => c,
        Err(e) => return (None, Err(e)),
    };
    if let Err(e) = use_database(&mut c, database.as_deref()) {
        return (Some(c), Err(e));
    }
    // One row past the limit tells there are more.
    let limit = (!opts.read_all).then(|| (opts.max_rows as u64).saturating_add(1));
    if let Err(e) = select_limit(&mut c, limit) {
        return (Some(c), Err(e));
    }
    on_start(c.conn.connection_id());

    let mut results = Vec::new();
    let mut failed = false;
    if opts.transaction {
        if let Err(e) = c.conn.query_drop("START TRANSACTION") {
            c.broken = is_fatal(&e);
            return (Some(c), Err(describe(&e)));
        }
    }
    let mut switched = false;
    for (i, sql) in statements.iter().enumerate() {
        let lower = sql.trim_start().get(..4).unwrap_or("").to_ascii_lowercase();
        switched |= lower == "use " || lower == "use\t" || lower == "use\n";
        if !execute(&mut c, i, sql, opts, &mut results) {
            failed = true;
            if c.broken || !opts.continue_on_error || opts.transaction {
                break;
            }
        }
    }
    if opts.transaction && !c.broken {
        let end = if failed { "ROLLBACK" } else { "COMMIT" };
        if let Err(e) = c.conn.query_drop(end) {
            c.broken = is_fatal(&e);
            if !failed {
                results.push(StatementResult {
                    index: statements.len().saturating_sub(1),
                    error: Some(sql_error(&e)),
                    ..Default::default()
                });
            }
        }
    }

    let mut in_transaction = false;
    if !c.broken && (pinned || switched) {
        if let Ok(Some(db)) = c.conn.query_first::<Option<String>, _>("SELECT DATABASE()") {
            c.database = db;
        }
        if pinned && cfg.engine == Engine::Mariadb {
            in_transaction = c
                .conn
                .query_first::<u8, _>("SELECT @@in_transaction")
                .ok()
                .flatten()
                .unwrap_or(0)
                == 1;
        }
    }
    c.last_used = Instant::now();
    let database = c.database.clone();
    (
        Some(c),
        Ok(RunResponse {
            results,
            database,
            in_transaction,
            reconnected: reconnected && pinned,
        }),
    )
}

pub fn export(
    cfg: &ConnectConfig,
    existing: Option<MyConn>,
    database: Option<String>,
    sql: &str,
    writer: &mut Writer,
    on_start: &dyn Fn(u32),
) -> (Option<MyConn>, Result<u64, String>) {
    let mut c = match ready(cfg, existing).map(|(c, _)| c) {
        Ok(c) => c,
        Err(e) => return (None, Err(e)),
    };
    if let Err(e) = use_database(&mut c, database.as_deref()) {
        return (Some(c), Err(e));
    }
    // An export takes every row.
    if let Err(e) = select_limit(&mut c, None) {
        return (Some(c), Err(e));
    }
    on_start(c.conn.connection_id());
    let outcome = (|| {
        let mut result = c.conn.query_iter(sql).map_err(|e| (is_fatal(&e), describe(&e)))?;
        let Some(mut set) = result.iter() else {
            return Ok(0);
        };
        let columns: Vec<ColumnMeta> = set.columns().as_ref().iter().map(column_meta).collect();
        writer.begin(&columns).map_err(|e| (false, e))?;
        for row in set.by_ref() {
            let row = row.map_err(|e| (is_fatal(&e), describe(&e)))?;
            let values: Vec<Val> = row
                .unwrap()
                .into_iter()
                .zip(columns.iter())
                .map(|(v, m)| convert(v, m))
                .collect();
            writer.row(&values).map_err(|e| (false, e))?;
        }
        Ok(writer.rows())
    })();
    c.last_used = Instant::now();
    match outcome {
        Ok(n) => (Some(c), Ok(n)),
        Err((fatal, e)) => {
            c.broken = fatal;
            (Some(c), Err(e))
        }
    }
}

/// Stops a running statement from a second connection.
pub fn kill(cfg: &ConnectConfig, connection_id: u32) -> Result<(), String> {
    let mut plain = cfg.clone();
    plain.database = String::new();
    let mut c = connect(&plain)?;
    c.conn
        .query_drop(format!("KILL QUERY {connection_id}"))
        .map_err(|e| describe(&e))
}
