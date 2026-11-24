//! SQLite, compiled into the app. A "server" here is one database file.

use std::path::Path;
use std::time::{Duration, Instant};

use rusqlite::types::ValueRef;
use rusqlite::{Connection, InterruptHandle, OpenFlags};

use crate::export::Writer;
use crate::model::*;

pub struct LiteConn {
    conn: Connection,
}

impl LiteConn {
    pub fn interrupt_handle(&self) -> InterruptHandle {
        self.conn.get_interrupt_handle()
    }
}

fn sql_error(e: &rusqlite::Error) -> SqlError {
    match e {
        rusqlite::Error::SqliteFailure(err, message) => SqlError {
            message: message.clone().unwrap_or_else(|| err.to_string()),
            code: Some(format!("{:?}", err.code)),
            ..Default::default()
        },
        rusqlite::Error::SqlInputError { msg, offset, .. } => SqlError {
            message: msg.clone(),
            position: u32::try_from(*offset).ok().map(|o| o + 1),
            ..Default::default()
        },
        other => SqlError::plain(other.to_string()),
    }
}

pub fn open(cfg: &ConnectConfig) -> Result<LiteConn, String> {
    let file = cfg.file.trim();
    if file.is_empty() {
        return Err("Choose a database file.".into());
    }
    if !cfg.create_file && !Path::new(file).exists() {
        return Err(format!("There's no database file at {file}."));
    }
    let mut flags = OpenFlags::SQLITE_OPEN_URI | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    if cfg.read_only {
        flags |= OpenFlags::SQLITE_OPEN_READ_ONLY;
    } else {
        flags |= OpenFlags::SQLITE_OPEN_READ_WRITE;
        if cfg.create_file {
            flags |= OpenFlags::SQLITE_OPEN_CREATE;
        }
    }
    let conn = Connection::open_with_flags(file, flags).map_err(|e| sql_error(&e).message)?;
    conn.busy_timeout(Duration::from_secs(5)).map_err(|e| e.to_string())?;
    // Reading the schema checks that this really is a SQLite database.
    conn.query_row("SELECT count(*) FROM sqlite_master", [], |_| Ok(()))
        .map_err(|e| format!("This file isn't a SQLite database, or it's damaged. ({})", sql_error(&e).message))?;
    let _ = conn.execute_batch("PRAGMA foreign_keys = ON");
    Ok(LiteConn { conn })
}

pub fn hello(cfg: &ConnectConfig) -> Result<(LiteConn, String), String> {
    let c = open(cfg)?;
    let version: String = c
        .conn
        .query_row("SELECT sqlite_version()", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    Ok((c, version))
}

/// Type affinity rules from the SQLite documentation.
fn affinity(decl: &str) -> Kind {
    let t = decl.to_ascii_uppercase();
    if t.contains("INT") {
        Kind::Number
    } else if t.contains("CHAR") || t.contains("CLOB") || t.contains("TEXT") {
        Kind::Text
    } else if t.contains("BLOB") {
        Kind::Binary
    } else if t.contains("REAL") || t.contains("FLOA") || t.contains("DOUB") {
        Kind::Number
    } else if t.contains("BOOL") {
        Kind::Bool
    } else if t.contains("DATE") || t.contains("TIME") {
        Kind::Date
    } else if t.contains("JSON") {
        Kind::Json
    } else {
        Kind::Number
    }
}

fn convert(v: ValueRef<'_>) -> Val {
    match v {
        ValueRef::Null => Val::Null,
        ValueRef::Integer(i) => Val::Num(i.to_string()),
        ValueRef::Real(f) => Val::Num(format_real(f)),
        ValueRef::Text(t) => match std::str::from_utf8(t) {
            Ok(s) => Val::Text(s.to_string()),
            Err(_) => Val::Bytes(t.to_vec()),
        },
        ValueRef::Blob(b) => Val::Bytes(b.to_vec()),
    }
}

/// Like SQLite's own output: whole numbers keep a ".0".
fn format_real(f: f64) -> String {
    if f.is_finite() && f.fract() == 0.0 && f.abs() < 1e15 {
        format!("{f:.1}")
    } else {
        f.to_string()
    }
}

fn value_kind(v: &Val) -> Option<Kind> {
    match v {
        Val::Null => None,
        Val::Num(_) => Some(Kind::Number),
        Val::Text(_) => Some(Kind::Text),
        Val::Bytes(_) => Some(Kind::Binary),
    }
}

fn execute(c: &LiteConn, index: usize, sql: &str, opts: &RunOptions, out: &mut Vec<StatementResult>) -> bool {
    let started = Instant::now();
    let fail = |e: &rusqlite::Error, out: &mut Vec<StatementResult>| {
        out.push(StatementResult {
            index,
            duration_ms: elapsed_ms(started),
            error: Some(sql_error(e)),
            ..Default::default()
        });
        false
    };
    let mut stmt = match c.conn.prepare(sql) {
        Ok(s) => s,
        Err(e) => return fail(&e, out),
    };
    let count = stmt.column_count();
    if count == 0 {
        let before = c.conn.total_changes();
        if let Err(e) = stmt.raw_execute() {
            return fail(&e, out);
        }
        let changed = c.conn.total_changes().saturating_sub(before);
        let first = sql.trim_start().split_whitespace().next().unwrap_or("").to_ascii_uppercase();
        let dml = matches!(first.as_str(), "INSERT" | "UPDATE" | "DELETE" | "REPLACE" | "WITH");
        out.push(StatementResult {
            index,
            affected_rows: dml.then_some(changed),
            last_insert_id: (dml && first != "DELETE" && first != "UPDATE")
                .then(|| c.conn.last_insert_rowid())
                .and_then(|id| u64::try_from(id).ok())
                .filter(|id| *id > 0),
            duration_ms: elapsed_ms(started),
            ..Default::default()
        });
        return true;
    }

    let mut columns: Vec<ColumnMeta> = stmt
        .columns()
        .iter()
        .map(|col| {
            let decl = col.decl_type().unwrap_or("").to_string();
            ColumnMeta {
                name: col.name().to_string(),
                kind: if decl.is_empty() { Kind::Other } else { affinity(&decl) },
                type_name: decl,
            }
        })
        .collect();

    let mut entry = StatementResult {
        index,
        has_rows: true,
        ..Default::default()
    };
    let mut rows = stmt.raw_query();
    loop {
        match rows.next() {
            Ok(Some(row)) => {
                if entry.rows.len() >= opts.max_rows {
                    entry.truncated = true;
                    if !opts.read_all {
                        break;
                    }
                    entry.row_count += 1;
                    continue;
                }
                entry.row_count += 1;
                let mut values = Vec::with_capacity(count);
                for (i, col) in columns.iter_mut().enumerate() {
                    let v = row.get_ref(i).map(convert).unwrap_or(Val::Null);
                    // Expressions have no declared type; go by the first value.
                    if col.kind == Kind::Other && col.type_name.is_empty() {
                        if let Some(kind) = value_kind(&v) {
                            col.kind = kind;
                        }
                    }
                    values.push(v.into_json(opts.text_limit));
                }
                entry.rows.push(values);
            }
            Ok(None) => break,
            Err(e) => {
                entry.error = Some(sql_error(&e));
                break;
            }
        }
    }
    drop(rows);
    entry.columns = columns;
    entry.duration_ms = elapsed_ms(started);
    let ok = entry.error.is_none();
    out.push(entry);
    ok
}

pub fn run(
    cfg: &ConnectConfig,
    existing: Option<LiteConn>,
    statements: &[String],
    opts: &RunOptions,
    on_start: &dyn Fn(&LiteConn),
) -> (Option<LiteConn>, Result<RunResponse, String>) {
    let c = match existing {
        Some(c) => c,
        None => match open(cfg) {
            Ok(c) => c,
            Err(e) => return (None, Err(e)),
        },
    };
    on_start(&c);
    let mut results = Vec::new();
    let mut failed = false;
    if opts.transaction {
        if let Err(e) = c.conn.execute_batch("BEGIN") {
            return (Some(c), Err(sql_error(&e).message));
        }
    }
    for (i, sql) in statements.iter().enumerate() {
        if !execute(&c, i, sql, opts, &mut results) {
            failed = true;
            if !opts.continue_on_error || opts.transaction {
                break;
            }
        }
    }
    if opts.transaction && !c.conn.is_autocommit() {
        let end = if failed { "ROLLBACK" } else { "COMMIT" };
        if let Err(e) = c.conn.execute_batch(end) {
            if !failed {
                results.push(StatementResult {
                    index: statements.len().saturating_sub(1),
                    error: Some(sql_error(&e)),
                    ..Default::default()
                });
            }
        }
    }
    let in_transaction = !c.conn.is_autocommit();
    (
        Some(c),
        Ok(RunResponse {
            results,
            database: Some("main".into()),
            in_transaction,
            reconnected: false,
        }),
    )
}

pub fn export(
    cfg: &ConnectConfig,
    existing: Option<LiteConn>,
    sql: &str,
    writer: &mut Writer,
    on_start: &dyn Fn(&LiteConn),
) -> (Option<LiteConn>, Result<u64, String>) {
    let c = match existing {
        Some(c) => c,
        None => match open(cfg) {
            Ok(c) => c,
            Err(e) => return (None, Err(e)),
        },
    };
    on_start(&c);
    let outcome = (|| {
        let mut stmt = c.conn.prepare(sql).map_err(|e| sql_error(&e).message)?;
        let columns: Vec<ColumnMeta> = stmt
            .columns()
            .iter()
            .map(|col| {
                let decl = col.decl_type().unwrap_or("").to_string();
                ColumnMeta {
                    name: col.name().to_string(),
                    kind: if decl.is_empty() { Kind::Other } else { affinity(&decl) },
                    type_name: decl,
                }
            })
            .collect();
        writer.begin(&columns)?;
        let count = columns.len();
        let mut rows = stmt.raw_query();
        while let Some(row) = rows.next().map_err(|e| sql_error(&e).message)? {
            let values: Vec<Val> = (0..count)
                .map(|i| row.get_ref(i).map(convert).unwrap_or(Val::Null))
                .collect();
            writer.row(&values)?;
        }
        Ok(writer.rows())
    })();
    (Some(c), outcome)
}
