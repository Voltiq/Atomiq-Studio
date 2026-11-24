//! PostgreSQL, using the simple query protocol so values arrive as the
//! server's own text. Column types come from preparing the statement first.

use std::time::{Duration, Instant};

use futures_util::{pin_mut, StreamExt};
use postgres_native_tls::MakeTlsConnector;
use tokio_postgres::error::ErrorPosition;
use tokio_postgres::types::{Kind as PgKind, Type};
use tokio_postgres::{CancelToken, Client, NoTls, SimpleQueryMessage};

use crate::export::Writer;
use crate::model::*;

pub struct PgConn {
    client: Client,
    pub database: String,
    tls: Option<MakeTlsConnector>,
    last_used: Instant,
    encrypted: bool,
}

impl PgConn {
    pub fn is_broken(&self) -> bool {
        self.client.is_closed()
    }

    pub fn cancel_handle(&self) -> (CancelToken, Option<MakeTlsConnector>) {
        (self.client.cancel_token(), self.tls.clone())
    }
}

fn describe(e: &tokio_postgres::Error) -> String {
    if let Some(db) = e.as_db_error() {
        let mut text = db.message().to_string();
        if let Some(detail) = db.detail() {
            text.push_str(&format!(" {detail}"));
        }
        return text;
    }
    let text = e.to_string();
    let lower = text.to_lowercase();
    if lower.contains("refused") {
        "The server refused the connection. Check the host and port, and that PostgreSQL is running.".into()
    } else if lower.contains("timed out") || lower.contains("timeout") {
        "The server didn't answer in time. Check the host and port, and any firewall in between.".into()
    } else if lower.contains("server does not support tls") {
        "The server doesn't support encrypted connections. Set Encryption to “Prefer” or “Off”.".into()
    } else {
        // "error connecting to server: ..." reads fine; drop Rust's debug noise.
        text
    }
}

fn sql_error(e: &tokio_postgres::Error) -> SqlError {
    match e.as_db_error() {
        Some(db) => SqlError {
            message: db.message().to_string(),
            code: Some(db.code().code().to_string()),
            position: match db.position() {
                Some(ErrorPosition::Original(p)) => Some(*p),
                _ => None,
            },
            detail: db.detail().map(str::to_string),
            hint: db.hint().map(str::to_string),
        },
        None => SqlError::plain(describe(e)),
    }
}

pub fn default_database(cfg: &ConnectConfig) -> String {
    if cfg.database.trim().is_empty() {
        "postgres".into()
    } else {
        cfg.database.trim().to_string()
    }
}

pub async fn connect(cfg: &ConnectConfig, database: &str) -> Result<PgConn, String> {
    let mut pc = tokio_postgres::Config::new();
    let host = if cfg.host.trim().is_empty() { "localhost" } else { cfg.host.trim() };
    pc.host(host).port(if cfg.port == 0 { 5432 } else { cfg.port });
    if let Some(port) = cfg.tunnel_port {
        // Through the tunnel, but TLS still checks the certificate against the real host name.
        pc.hostaddr(std::net::IpAddr::from([127, 0, 0, 1])).port(port);
    }
    pc
        .user(&cfg.user)
        .password(cfg.password.as_bytes())
        .dbname(database)
        .application_name("Atomiq Studio")
        .connect_timeout(Duration::from_secs(cfg.timeout_secs.max(1)))
        .keepalives(true);
    if cfg.read_only {
        pc.options("-c default_transaction_read_only=on");
    }

    if cfg.ssl == SslMode::Disable {
        pc.ssl_mode(tokio_postgres::config::SslMode::Disable);
        let (client, connection) = pc.connect(NoTls).await.map_err(|e| describe(&e))?;
        tauri::async_runtime::spawn(async move {
            let _ = connection.await;
        });
        return Ok(PgConn {
            client,
            database: database.to_string(),
            tls: None,
            last_used: Instant::now(),
            encrypted: false,
        });
    }

    let mut builder = native_tls::TlsConnector::builder();
    crate::tls::configure(&mut builder, cfg)?;
    let connector = builder.build().map_err(|e| format!("Couldn't set up encryption: {e}"))?;
    let tls = MakeTlsConnector::new(connector);
    pc.ssl_mode(match cfg.ssl {
        SslMode::Prefer => tokio_postgres::config::SslMode::Prefer,
        _ => tokio_postgres::config::SslMode::Require,
    });
    let (client, connection) = pc.connect(tls.clone()).await.map_err(|e| describe(&e))?;
    tauri::async_runtime::spawn(async move {
        let _ = connection.await;
    });
    let mut conn = PgConn {
        client,
        database: database.to_string(),
        tls: Some(tls),
        last_used: Instant::now(),
        encrypted: false,
    };
    conn.encrypted = query_scalar(&conn.client, "SELECT ssl::text FROM pg_stat_ssl WHERE pid = pg_backend_pid()")
        .await
        .map(|v| v.as_deref() == Some("true"))
        .unwrap_or(cfg.ssl != SslMode::Prefer);
    Ok(conn)
}

async fn query_scalar(client: &Client, sql: &str) -> Result<Option<String>, String> {
    let messages = client.simple_query(sql).await.map_err(|e| describe(&e))?;
    for m in messages {
        if let SimpleQueryMessage::Row(row) = m {
            return Ok(row.get(0).map(str::to_string));
        }
    }
    Ok(None)
}

pub async fn hello(cfg: &ConnectConfig) -> Result<(PgConn, String, bool), String> {
    let conn = connect(cfg, &default_database(cfg)).await?;
    let version = query_scalar(&conn.client, "SHOW server_version").await?.unwrap_or_default();
    let encrypted = conn.encrypted;
    Ok((conn, version, encrypted))
}

/// Reuses a connection if it still answers, or opens a new one. The flag says an
/// existing connection had dropped and was replaced.
async fn ready(cfg: &ConnectConfig, existing: Option<PgConn>, database: &str) -> Result<(PgConn, bool), String> {
    let mut dropped = false;
    if let Some(c) = existing {
        let alive = !c.client.is_closed()
            && (c.last_used.elapsed() < Duration::from_secs(10) || c.client.simple_query("").await.is_ok());
        if alive && c.database == database {
            return Ok((c, false));
        }
        dropped = !alive;
    }
    connect(cfg, database).await.map(|c| (c, dropped))
}

fn kind_of(ty: &Type) -> Kind {
    if let PgKind::Array(_) = ty.kind() {
        return Kind::Text;
    }
    if let PgKind::Enum(_) = ty.kind() {
        return Kind::Text;
    }
    match ty.name() {
        "int2" | "int4" | "int8" | "float4" | "float8" | "numeric" | "oid" | "xid" | "cid" | "money" => Kind::Number,
        "bool" => Kind::Bool,
        "date" | "time" | "timetz" | "timestamp" | "timestamptz" | "interval" => Kind::Date,
        "json" | "jsonb" => Kind::Json,
        "bytea" => Kind::Binary,
        "text" | "varchar" | "bpchar" | "name" | "char" | "uuid" | "citext" | "xml" | "inet" | "cidr" | "macaddr" => Kind::Text,
        _ => Kind::Other,
    }
}

/// Friendly names for the most common internal type names.
fn type_label(ty: &Type) -> String {
    let name = match ty.kind() {
        PgKind::Array(inner) => return format!("{}[]", type_label(inner)),
        _ => ty.name(),
    };
    match name {
        "int2" => "smallint",
        "int4" => "integer",
        "int8" => "bigint",
        "float4" => "real",
        "float8" => "double precision",
        "bpchar" => "char",
        "varchar" => "varchar",
        "timestamptz" => "timestamptz",
        "bool" => "boolean",
        other => other,
    }
    .to_string()
}

fn convert(text: Option<&str>, kind: Kind) -> Val {
    match text {
        None => Val::Null,
        Some(s) => match kind {
            Kind::Number => Val::Num(s.to_string()),
            Kind::Binary => match s.strip_prefix("\\x").and_then(unhex) {
                Some(bytes) => Val::Bytes(bytes),
                None => Val::Text(s.to_string()),
            },
            _ => Val::Text(s.to_string()),
        },
    }
}

/// Column names and types, from preparing the statement without running it.
async fn describe_columns(client: &Client, sql: &str) -> Result<Vec<ColumnMeta>, tokio_postgres::Error> {
    let stmt = client.prepare(sql).await?;
    Ok(stmt
        .columns()
        .iter()
        .map(|c| ColumnMeta {
            name: c.name().to_string(),
            type_name: type_label(c.type_()),
            kind: kind_of(c.type_()),
        })
        .collect())
}

async fn execute(c: &PgConn, index: usize, sql: &str, opts: &RunOptions, out: &mut Vec<StatementResult>) -> bool {
    let started = Instant::now();
    let fail = |e: &tokio_postgres::Error, out: &mut Vec<StatementResult>| {
        out.push(StatementResult {
            index,
            duration_ms: elapsed_ms(started),
            error: Some(sql_error(e)),
            ..Default::default()
        });
        false
    };

    // Preparing parses the statement without running it. A syntax error
    // here is the same one running it would give.
    let typed = match describe_columns(&c.client, sql).await {
        Ok(cols) => cols,
        Err(e) if e.as_db_error().is_some() => return fail(&e, out),
        Err(_) => Vec::new(),
    };

    let stream = match c.client.simple_query_raw(sql).await {
        Ok(s) => s,
        Err(e) => return fail(&e, out),
    };
    pin_mut!(stream);

    let mut entry = StatementResult { index, ..Default::default() };
    let mut columns: Vec<ColumnMeta> = Vec::new();
    while let Some(message) = stream.next().await {
        match message {
            Ok(SimpleQueryMessage::RowDescription(desc)) => {
                entry.has_rows = true;
                columns = desc
                    .iter()
                    .enumerate()
                    .map(|(i, col)| match typed.get(i) {
                        Some(t) if t.name == col.name() => t.clone(),
                        _ => ColumnMeta {
                            name: col.name().to_string(),
                            type_name: String::new(),
                            kind: Kind::Other,
                        },
                    })
                    .collect();
            }
            Ok(SimpleQueryMessage::Row(row)) => {
                if entry.rows.len() >= opts.max_rows {
                    entry.truncated = true;
                    if !opts.read_all {
                        // The connection drops the rest as it arrives.
                        break;
                    }
                    entry.row_count += 1;
                    continue;
                }
                entry.row_count += 1;
                let values = (0..row.len())
                    .map(|i| {
                        let kind = columns.get(i).map(|c| c.kind).unwrap_or(Kind::Other);
                        convert(row.get(i), kind).into_json(opts.text_limit)
                    })
                    .collect();
                entry.rows.push(values);
            }
            Ok(SimpleQueryMessage::CommandComplete(n)) => {
                if !entry.has_rows && changes_rows(sql) {
                    entry.affected_rows = Some(n);
                }
            }
            Ok(_) => {}
            Err(e) => {
                entry.error = Some(sql_error(&e));
                break;
            }
        }
    }
    entry.columns = columns;
    entry.duration_ms = elapsed_ms(started);
    let ok = entry.error.is_none();
    out.push(entry);
    ok
}

pub async fn run(
    cfg: &ConnectConfig,
    existing: Option<PgConn>,
    database: String,
    statements: &[String],
    opts: &RunOptions,
    on_start: impl Fn(&PgConn),
) -> (Option<PgConn>, Result<RunResponse, String>) {
    let (mut c, reconnected) = match ready(cfg, existing, &database).await {
        Ok(c) => c,
        Err(e) => return (None, Err(e)),
    };
    on_start(&c);

    let mut results = Vec::new();
    let mut failed = false;
    if opts.transaction {
        if let Err(e) = c.client.batch_execute("BEGIN").await {
            return (Some(c), Err(describe(&e)));
        }
    }
    for (i, sql) in statements.iter().enumerate() {
        if !execute(&c, i, sql, opts, &mut results).await {
            failed = true;
            if c.client.is_closed() || !opts.continue_on_error || opts.transaction {
                break;
            }
        }
    }
    if opts.transaction && !c.client.is_closed() {
        let end = if failed { "ROLLBACK" } else { "COMMIT" };
        if let Err(e) = c.client.batch_execute(end).await {
            if !failed {
                results.push(StatementResult {
                    index: statements.len().saturating_sub(1),
                    error: Some(sql_error(&e)),
                    ..Default::default()
                });
            }
        }
    }
    c.last_used = Instant::now();
    let database = Some(c.database.clone());
    (
        Some(c),
        Ok(RunResponse {
            results,
            database,
            in_transaction: false,
            reconnected,
        }),
    )
}

pub async fn export(
    cfg: &ConnectConfig,
    existing: Option<PgConn>,
    database: String,
    sql: &str,
    writer: &mut Writer,
    on_start: impl Fn(&PgConn),
) -> (Option<PgConn>, Result<u64, String>) {
    let mut c = match ready(cfg, existing, &database).await.map(|(c, _)| c) {
        Ok(c) => c,
        Err(e) => return (None, Err(e)),
    };
    on_start(&c);
    let outcome: Result<u64, String> = async {
        let typed = describe_columns(&c.client, sql).await.map_err(|e| describe(&e))?;
        let stream = c.client.simple_query_raw(sql).await.map_err(|e| describe(&e))?;
        pin_mut!(stream);
        let mut columns = typed;
        while let Some(message) = stream.next().await {
            match message.map_err(|e| describe(&e))? {
                SimpleQueryMessage::RowDescription(desc) => {
                    if columns.len() != desc.len() {
                        columns = desc
                            .iter()
                            .map(|col| ColumnMeta {
                                name: col.name().to_string(),
                                type_name: String::new(),
                                kind: Kind::Other,
                            })
                            .collect();
                    }
                    writer.begin(&columns)?;
                }
                SimpleQueryMessage::Row(row) => {
                    let values: Vec<Val> = (0..row.len())
                        .map(|i| convert(row.get(i), columns.get(i).map(|c| c.kind).unwrap_or(Kind::Other)))
                        .collect();
                    writer.row(&values)?;
                }
                _ => {}
            }
        }
        Ok(writer.rows())
    }
    .await;
    c.last_used = Instant::now();
    (Some(c), outcome)
}

pub async fn cancel(token: CancelToken, tls: Option<MakeTlsConnector>) -> Result<(), String> {
    match tls {
        Some(tls) => token.cancel_query(tls).await,
        None => token.cancel_query(NoTls).await,
    }
    .map_err(|e| describe(&e))
}
