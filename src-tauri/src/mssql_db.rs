//! Microsoft SQL Server, over TDS with tiberius. Statements run as plain
//! batches, so `USE`, temp tables and SET options last for the connection.

use std::time::{Duration, Instant};

use chrono::{DateTime, FixedOffset, NaiveDate, NaiveDateTime, NaiveTime};
use futures_util::StreamExt;
use tiberius::{AuthMethod, Client, ColumnData, ColumnType, Config, EncryptionLevel, FromSql, QueryItem};
use tokio::net::TcpStream;
use tokio_util::compat::{Compat, TokioAsyncWriteCompatExt};

use crate::export::Writer;
use crate::model::*;

type Tds = Client<Compat<TcpStream>>;

pub struct MsConn {
    client: Tds,
    /// The server's id for this connection, to stop a running statement with KILL.
    pub spid: i32,
    pub database: String,
    in_tx: bool,
    broken: bool,
    last_used: Instant,
}

impl MsConn {
    pub fn is_broken(&self) -> bool {
        self.broken
    }
}

fn describe(e: &tiberius::error::Error) -> String {
    use tiberius::error::Error as E;
    match e {
        E::Server(t) => t.message().to_string(),
        E::Io { message, .. } => {
            let lower = message.to_lowercase();
            if lower.contains("refused") || lower.contains("10061") {
                "The server refused the connection. Check the host and port, that SQL Server is running and that TCP/IP is turned on in SQL Server Configuration Manager.".into()
            } else {
                format!("The connection failed: {message}")
            }
        }
        E::Tls(m) => format!("Couldn't set up encryption: {m}. If the server uses a self-signed certificate, set Encryption to “Prefer” or “Require”."),
        other => other.to_string(),
    }
}

fn sql_error(e: &tiberius::error::Error) -> SqlError {
    match e {
        // 596: the statement was stopped with KILL (the Stop button).
        tiberius::error::Error::Server(t) if t.code() == 596 => SqlError {
            message: "Stopped. SQL Server stops a statement by closing its connection, so the next run opens a new one.".into(),
            code: Some("596".into()),
            ..Default::default()
        },
        tiberius::error::Error::Server(t) => SqlError {
            message: t.message().to_string(),
            code: Some(t.code().to_string()),
            position: None,
            detail: (t.line() > 0).then(|| {
                if t.procedure().is_empty() {
                    format!("Line {}", t.line())
                } else {
                    format!("Line {} in {}", t.line(), t.procedure())
                }
            }),
            hint: None,
        },
        other => SqlError::plain(describe(other)),
    }
}

fn is_lost(e: &tiberius::error::Error) -> bool {
    matches!(e, tiberius::error::Error::Io { .. } | tiberius::error::Error::Protocol(_))
}

pub fn quote(name: &str) -> String {
    format!("[{}]", name.replace(']', "]]"))
}

fn config(cfg: &ConnectConfig, database: &str) -> Result<Config, String> {
    let mut c = Config::new();
    let host = if cfg.host.trim().is_empty() { "localhost" } else { cfg.host.trim() };
    c.host(host);
    c.port(if cfg.port == 0 { 1433 } else { cfg.port });
    if !database.is_empty() {
        c.database(database);
    }
    c.application_name("Atomiq Studio");
    if cfg.windows_auth {
        #[cfg(windows)]
        c.authentication(AuthMethod::Integrated);
        #[cfg(not(windows))]
        return Err("Windows sign-in only works on Windows.".into());
    } else {
        c.authentication(AuthMethod::sql_server(&cfg.user, &cfg.password));
    }
    match cfg.ssl {
        // Only the sign-in is encrypted, as every SQL Server client does.
        SslMode::Disable => c.encryption(EncryptionLevel::Off),
        SslMode::Prefer => {
            c.encryption(EncryptionLevel::On);
            c.trust_cert();
        }
        SslMode::Require => {
            c.encryption(EncryptionLevel::Required);
            c.trust_cert();
        }
        SslMode::VerifyFull => {
            c.encryption(EncryptionLevel::Required);
            if !cfg.ssl_ca.trim().is_empty() {
                c.trust_cert_ca(cfg.ssl_ca.trim());
            }
        }
    }
    Ok(c)
}

async fn open_stream(addr: &str, secs: u64) -> Result<TcpStream, String> {
    let tcp = tokio::time::timeout(Duration::from_secs(secs.max(1)), TcpStream::connect(addr))
        .await
        .map_err(|_| "The server didn't answer in time. Check the host and port, and any firewall in between.".to_string())?
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::ConnectionRefused {
                "The server refused the connection. Check the host and port, that SQL Server is running and that TCP/IP is turned on in SQL Server Configuration Manager.".to_string()
            } else {
                format!("Couldn't reach the server: {e}")
            }
        })?;
    let _ = tcp.set_nodelay(true);
    Ok(tcp)
}

pub async fn connect(cfg: &ConnectConfig, database: &str) -> Result<MsConn, String> {
    let mut config = config(cfg, database)?;
    // Through a tunnel, connect to its local end; encryption still checks the real host name.
    let mut addr = match cfg.tunnel_port {
        Some(port) => format!("127.0.0.1:{port}"),
        None => config.get_addr(),
    };
    let secs = cfg.timeout_secs.max(1);
    let mut client = None;
    // Azure SQL may send the client on to another server once.
    for _ in 0..2 {
        let tcp = open_stream(&addr, secs).await?;
        let attempt = tokio::time::timeout(Duration::from_secs(secs * 2), Client::connect(config.clone(), tcp.compat_write()))
            .await
            .map_err(|_| "The server didn't finish signing in. Check the host and port.".to_string())?;
        match attempt {
            Ok(c) => {
                client = Some(c);
                break;
            }
            Err(tiberius::error::Error::Routing { host, port }) if cfg.tunnel_port.is_none() => {
                config.host(&host);
                config.port(port);
                addr = format!("{host}:{port}");
            }
            Err(e) => return Err(sign_in_error(&e, cfg)),
        }
    }
    let client = client.ok_or("The server kept redirecting the connection.")?;
    let mut conn = MsConn {
        client,
        spid: 0,
        database: String::new(),
        in_tx: false,
        broken: false,
        last_used: Instant::now(),
    };
    let row = first_row(&mut conn.client, "SELECT CAST(@@SPID AS int), DB_NAME()").await?;
    conn.spid = row.first().cloned().flatten().and_then(|s| s.parse().ok()).unwrap_or(0);
    conn.database = row.get(1).cloned().flatten().unwrap_or_default();
    Ok(conn)
}

fn sign_in_error(e: &tiberius::error::Error, cfg: &ConnectConfig) -> String {
    if let tiberius::error::Error::Server(t) = e {
        if t.code() == 18456 {
            return if cfg.windows_auth {
                "SQL Server doesn't accept your Windows account. Ask an administrator to add it as a login.".into()
            } else {
                "SQL Server didn't accept the user name and password. If you sign in to SQL Server with Windows, turn on “Sign in with Windows”; a server set to Windows sign-in only also refuses SQL logins.".into()
            };
        }
        if t.code() == 4060 {
            return format!("{} Check the database name.", t.message());
        }
    }
    describe(e)
}

/// The first row of a query, as text.
async fn first_row(client: &mut Tds, sql: &str) -> Result<Vec<Option<String>>, String> {
    let stream = client.simple_query(sql).await.map_err(|e| describe(&e))?;
    let row = stream.into_row().await.map_err(|e| describe(&e))?;
    Ok(match row {
        Some(row) => row.into_iter().map(|cd| text_of(&cell(&cd))).collect(),
        None => Vec::new(),
    })
}

fn text_of(v: &Val) -> Option<String> {
    match v {
        Val::Null => None,
        Val::Num(s) | Val::Text(s) => Some(s.clone()),
        Val::Bytes(b) => Some(format!("0x{}", hex(b))),
    }
}

pub async fn hello(cfg: &ConnectConfig) -> Result<(MsConn, String, Option<String>, bool), String> {
    let mut conn = connect(cfg, cfg.database.trim()).await?;
    let row = first_row(&mut conn.client, "SELECT CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(128))").await?;
    let version = row.first().cloned().flatten().unwrap_or_default();
    // Reading this needs VIEW SERVER STATE; without it, trust the setting.
    let encrypted = match first_row(&mut conn.client, "SELECT encrypt_option FROM sys.dm_exec_connections WHERE session_id = @@SPID").await {
        Ok(row) => row.first().cloned().flatten().is_some_and(|v| v.eq_ignore_ascii_case("TRUE")),
        Err(_) => cfg.ssl != SslMode::Disable,
    };
    let db = Some(conn.database.clone());
    Ok((conn, version, db, encrypted))
}

/// Reuses a connection if it still answers, or opens a new one. The flag says an
/// existing connection had dropped and was replaced.
async fn ready(cfg: &ConnectConfig, existing: Option<MsConn>) -> Result<(MsConn, bool), String> {
    if let Some(mut c) = existing {
        if !c.broken {
            if c.last_used.elapsed() < Duration::from_secs(10) {
                return Ok((c, false));
            }
            if first_row(&mut c.client, "SELECT 1").await.is_ok() {
                return Ok((c, false));
            }
        }
        return connect(cfg, cfg.database.trim()).await.map(|c| (c, true));
    }
    connect(cfg, cfg.database.trim()).await.map(|c| (c, false))
}

/// Switches to the database a statement should run in.
async fn use_database(c: &mut MsConn, database: &Option<String>) -> Result<(), String> {
    let Some(db) = database.as_deref().filter(|d| !d.is_empty()) else {
        return Ok(());
    };
    if db == c.database {
        return Ok(());
    }
    let stream = c.client.simple_query(format!("USE {}", quote(db))).await.map_err(|e| {
        c.broken |= is_lost(&e);
        describe(&e)
    })?;
    stream.into_results().await.map_err(|e| describe(&e))?;
    c.database = db.to_string();
    Ok(())
}

/// Reads the connection's database and whether a transaction is open.
async fn refresh_state(c: &mut MsConn) {
    match first_row(&mut c.client, "SELECT DB_NAME(), @@TRANCOUNT").await {
        Ok(row) => {
            if let Some(db) = row.first().cloned().flatten() {
                c.database = db;
            }
            c.in_tx = row.get(1).cloned().flatten().is_some_and(|n| n != "0");
        }
        Err(_) => c.broken = true,
    }
}

// ---------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------

fn kind_of(t: ColumnType) -> Kind {
    use ColumnType as T;
    match t {
        T::Int1 | T::Int2 | T::Int4 | T::Int8 | T::Intn | T::Float4 | T::Float8 | T::Floatn | T::Money | T::Money4 | T::Decimaln | T::Numericn => {
            Kind::Number
        }
        T::Bit | T::Bitn => Kind::Bool,
        T::Datetime4 | T::Datetime | T::Datetimen | T::Daten | T::Timen | T::Datetime2 | T::DatetimeOffsetn => Kind::Date,
        T::BigVarBin | T::BigBinary | T::Image => Kind::Binary,
        T::BigVarChar | T::BigChar | T::NVarchar | T::NChar | T::Text | T::NText | T::Guid | T::Xml => Kind::Text,
        _ => Kind::Other,
    }
}

fn type_label(t: ColumnType) -> &'static str {
    use ColumnType as T;
    match t {
        T::Null => "null",
        T::Bit | T::Bitn => "bit",
        T::Int1 => "tinyint",
        T::Int2 => "smallint",
        T::Int4 | T::Intn => "int",
        T::Int8 => "bigint",
        T::Float4 => "real",
        T::Float8 | T::Floatn => "float",
        T::Money => "money",
        T::Money4 => "smallmoney",
        T::Datetime4 => "smalldatetime",
        T::Datetime | T::Datetimen => "datetime",
        T::Daten => "date",
        T::Timen => "time",
        T::Datetime2 => "datetime2",
        T::DatetimeOffsetn => "datetimeoffset",
        T::Guid => "uniqueidentifier",
        T::Decimaln => "decimal",
        T::Numericn => "numeric",
        T::BigVarBin => "varbinary",
        T::BigBinary => "binary",
        T::Image => "image",
        T::BigVarChar => "varchar",
        T::BigChar => "char",
        T::NVarchar => "nvarchar",
        T::NChar => "nchar",
        T::Text => "text",
        T::NText => "ntext",
        T::Xml => "xml",
        T::Udt => "udt",
        T::SSVariant => "sql_variant",
    }
}

fn date_text<T: for<'a> FromSql<'a>>(cd: &ColumnData<'static>, f: impl Fn(T) -> String) -> Val {
    match T::from_sql(cd) {
        Ok(Some(v)) => Val::Text(f(v)),
        Ok(None) => Val::Null,
        Err(e) => Val::Text(format!("({e})")),
    }
}

/// A time of day with at most `digits` fractional digits (SQL Server keeps up to 7), without trailing zeros.
fn clock(t: NaiveTime, digits: u32) -> String {
    use chrono::Timelike;
    let base = t.format("%H:%M:%S").to_string();
    if digits == 0 {
        return base;
    }
    let unit = 10u32.pow(9 - digits);
    let frac = ((t.nanosecond() % 1_000_000_000 + unit / 2) / unit).min(10u32.pow(digits) - 1);
    if frac == 0 {
        return base;
    }
    let text = format!("{frac:0width$}", width = digits as usize);
    format!("{base}.{}", text.trim_end_matches('0'))
}

fn stamp(date: NaiveDate, time: NaiveTime, digits: u32) -> String {
    format!("{} {}", date.format("%Y-%m-%d"), clock(time, digits))
}

fn cell(cd: &ColumnData<'static>) -> Val {
    fn n<T: ToString>(v: &Option<T>) -> Val {
        v.as_ref().map_or(Val::Null, |x| Val::Num(x.to_string()))
    }
    match cd {
        ColumnData::U8(v) => n(v),
        ColumnData::I16(v) => n(v),
        ColumnData::I32(v) => n(v),
        ColumnData::I64(v) => n(v),
        ColumnData::F32(v) => n(v),
        ColumnData::F64(v) => n(v),
        ColumnData::Numeric(v) => n(v),
        ColumnData::Bit(v) => v.map_or(Val::Null, |b| Val::Num(if b { "1" } else { "0" }.into())),
        ColumnData::String(v) => v.as_ref().map_or(Val::Null, |s| Val::Text(s.to_string())),
        ColumnData::Guid(v) => v.map_or(Val::Null, |g| Val::Text(g.to_string().to_uppercase())),
        ColumnData::Binary(v) => v.as_ref().map_or(Val::Null, |b| Val::Bytes(b.to_vec())),
        ColumnData::Xml(v) => v.as_ref().map_or(Val::Null, |x| Val::Text(x.to_string())),
        ColumnData::DateTime(_) => date_text(cd, |d: NaiveDateTime| stamp(d.date(), d.time(), 3)),
        ColumnData::SmallDateTime(_) => date_text(cd, |d: NaiveDateTime| stamp(d.date(), d.time(), 0)),
        ColumnData::DateTime2(_) => date_text(cd, |d: NaiveDateTime| stamp(d.date(), d.time(), 7)),
        ColumnData::Date(_) => date_text(cd, |d: NaiveDate| d.format("%Y-%m-%d").to_string()),
        ColumnData::Time(_) => date_text(cd, |t: NaiveTime| clock(t, 7)),
        ColumnData::DateTimeOffset(_) => date_text(cd, |d: DateTime<FixedOffset>| {
            let local = d.naive_local();
            format!("{} {}", stamp(local.date(), local.time(), 7), d.format("%:z"))
        }),
    }
}

fn columns_of(meta: &[tiberius::Column]) -> Vec<ColumnMeta> {
    meta.iter()
        .map(|c| ColumnMeta {
            name: c.name().to_string(),
            type_name: type_label(c.column_type()).to_string(),
            kind: kind_of(c.column_type()),
        })
        .collect()
}

// ---------------------------------------------------------------------------
// Running
// ---------------------------------------------------------------------------

fn first_word(sql: &str) -> String {
    let mut rest = sql.trim_start();
    // Skip leading comments.
    loop {
        if let Some(r) = rest.strip_prefix("--") {
            rest = r.split_once('\n').map_or("", |(_, b)| b).trim_start();
        } else if let Some(r) = rest.strip_prefix("/*") {
            rest = r.split_once("*/").map_or("", |(_, b)| b).trim_start();
        } else {
            break;
        }
    }
    rest.chars().take_while(|c| c.is_ascii_alphabetic()).collect::<String>().to_ascii_uppercase()
}

/// Statements whose changed-row count is worth showing.
fn counts_rows(sql: &str) -> bool {
    matches!(first_word(sql).as_str(), "INSERT" | "UPDATE" | "DELETE" | "MERGE" | "WITH")
}

async fn execute(c: &mut MsConn, index: usize, sql: &str, opts: &RunOptions, out: &mut Vec<StatementResult>) -> bool {
    let started = Instant::now();
    let mut stream = match c.client.simple_query(sql).await {
        Ok(s) => s,
        Err(e) => {
            c.broken |= is_lost(&e);
            out.push(StatementResult {
                index,
                duration_ms: elapsed_ms(started),
                error: Some(sql_error(&e)),
                ..Default::default()
            });
            return false;
        }
    };
    let mut entry = StatementResult { index, ..Default::default() };
    let mut sets = 0;
    let mut error = None;
    while let Some(item) = stream.next().await {
        match item {
            Ok(QueryItem::Metadata(meta)) => {
                // A procedure can return several result sets: one result each.
                if sets > 0 {
                    entry.duration_ms = elapsed_ms(started);
                    out.push(std::mem::replace(&mut entry, StatementResult { index, ..Default::default() }));
                }
                sets += 1;
                entry.has_rows = true;
                entry.columns = columns_of(meta.columns());
            }
            Ok(QueryItem::Row(row)) => {
                entry.row_count += 1;
                if entry.rows.len() < opts.max_rows {
                    entry.rows.push(row.into_iter().map(|cd| cell(&cd).into_json(opts.text_limit)).collect());
                } else {
                    entry.truncated = true;
                }
            }
            Err(e) => {
                c.broken |= is_lost(&e);
                error = Some(sql_error(&e));
                break;
            }
        }
    }
    drop(stream);
    let ok = error.is_none();
    entry.error = error;
    if ok && !entry.has_rows && counts_rows(sql) {
        if let Ok(row) = first_row(&mut c.client, "SELECT CAST(@@ROWCOUNT AS bigint)").await {
            entry.affected_rows = row.first().cloned().flatten().and_then(|n| n.parse().ok());
        }
    }
    entry.duration_ms = elapsed_ms(started);
    out.push(entry);
    ok
}

async fn batch(c: &mut MsConn, sql: &str) -> Result<(), String> {
    let stream = c.client.simple_query(sql).await.map_err(|e| {
        c.broken |= is_lost(&e);
        describe(&e)
    })?;
    stream.into_results().await.map(|_| ()).map_err(|e| describe(&e))
}

pub async fn run(
    cfg: &ConnectConfig,
    existing: Option<MsConn>,
    database: Option<String>,
    statements: &[String],
    opts: &RunOptions,
    on_start: impl Fn(&MsConn),
) -> (Option<MsConn>, Result<RunResponse, String>) {
    let (mut c, reconnected) = match ready(cfg, existing).await {
        Ok(c) => c,
        Err(e) => return (None, Err(e)),
    };
    if let Err(e) = use_database(&mut c, &database).await {
        return (Some(c), Err(e));
    }
    on_start(&c);

    let mut results = Vec::new();
    let mut failed = false;
    if opts.transaction {
        if let Err(e) = batch(&mut c, "BEGIN TRANSACTION").await {
            return (Some(c), Err(e));
        }
    }
    for (i, sql) in statements.iter().enumerate() {
        if !execute(&mut c, i, sql, opts, &mut results).await {
            failed = true;
            if c.broken || !opts.continue_on_error || opts.transaction {
                break;
            }
        }
    }
    if opts.transaction && !c.broken {
        let end = if failed { "IF @@TRANCOUNT > 0 ROLLBACK TRANSACTION" } else { "COMMIT TRANSACTION" };
        if let Err(e) = batch(&mut c, end).await {
            if !failed {
                results.push(StatementResult {
                    index: statements.len().saturating_sub(1),
                    error: Some(SqlError::plain(e)),
                    ..Default::default()
                });
            }
        }
    }
    if !c.broken {
        refresh_state(&mut c).await;
    }
    c.last_used = Instant::now();
    let response = RunResponse {
        results,
        database: Some(c.database.clone()),
        in_transaction: c.in_tx,
        reconnected,
    };
    (Some(c), Ok(response))
}

pub async fn export(
    cfg: &ConnectConfig,
    existing: Option<MsConn>,
    database: Option<String>,
    sql: &str,
    writer: &mut Writer,
    on_start: impl Fn(&MsConn),
) -> (Option<MsConn>, Result<u64, String>) {
    let mut c = match ready(cfg, existing).await {
        Ok((c, _)) => c,
        Err(e) => return (None, Err(e)),
    };
    if let Err(e) = use_database(&mut c, &database).await {
        return (Some(c), Err(e));
    }
    on_start(&c);
    let outcome: Result<u64, String> = async {
        let mut stream = c.client.simple_query(sql).await.map_err(|e| describe(&e))?;
        let mut started = false;
        while let Some(item) = stream.next().await {
            match item.map_err(|e| describe(&e))? {
                QueryItem::Metadata(meta) => {
                    // Only the first result set is exported.
                    if started {
                        break;
                    }
                    started = true;
                    writer.begin(&columns_of(meta.columns()))?;
                }
                QueryItem::Row(row) => {
                    let values: Vec<Val> = row.into_iter().map(|cd| cell(&cd)).collect();
                    writer.row(&values)?;
                }
            }
        }
        Ok(writer.rows())
    }
    .await;
    if outcome.is_err() {
        // Whatever is left of the reply is read before the next statement; a dropped link shows up there.
        c.last_used = Instant::now() - Duration::from_secs(60);
    } else {
        c.last_used = Instant::now();
    }
    (Some(c), outcome)
}

/// Stops a running statement by ending its connection from another one.
pub async fn kill(cfg: &ConnectConfig, spid: i32) -> Result<(), String> {
    if spid <= 0 {
        return Ok(());
    }
    let mut c = connect(cfg, "").await?;
    batch(&mut c, &format!("KILL {spid}")).await
}
