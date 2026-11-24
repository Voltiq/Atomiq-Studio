//! DuckDB, compiled into the app. A connection opens one database file;
//! other files can be ATTACHed and show up as more databases (catalogs).
//!
//! DuckDB allows one open instance of a file per process, so every connection
//! to the same file is cloned from one shared instance, which closes when the
//! last connection to it does.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, LazyLock, Mutex, Weak};
use std::time::Instant;

use duckdb::arrow::array::{Array, AsArray};
use duckdb::arrow::datatypes::DataType;
use duckdb::arrow::util::display::{ArrayFormatter, FormatOptions};
use duckdb::{AccessMode, Config, Connection, InterruptHandle};

use crate::export::Writer;
use crate::model::*;

/// The shared instance for a file.
type Root = Mutex<Connection>;

static ROOTS: LazyLock<Mutex<HashMap<String, Weak<Root>>>> = LazyLock::new(Default::default);

pub struct DuckConn {
    conn: Connection,
    /// duckdb-rs can't say whether a transaction is open, so it's followed here.
    in_tx: std::cell::Cell<bool>,
    /// Keeps the shared instance alive; dropped after `conn`.
    _root: Arc<Root>,
}

impl DuckConn {
    pub fn interrupt_handle(&self) -> Arc<InterruptHandle> {
        self.conn.interrupt_handle()
    }
}

fn message(e: &duckdb::Error) -> String {
    match e {
        duckdb::Error::DuckDBFailure(_, Some(m)) => m.clone(),
        other => other.to_string(),
    }
}

fn sql_error(e: &duckdb::Error) -> SqlError {
    let text = message(e);
    // DuckDB names the error class first: "Catalog Error: Table with name x does not exist!"
    let code = text.split_once(" Error:").map(|(kind, _)| kind.trim().to_string()).filter(|k| !k.contains(' ') || k.len() < 24);
    SqlError {
        message: text,
        code,
        ..Default::default()
    }
}

fn key(cfg: &ConnectConfig) -> String {
    let file = Path::new(cfg.file.trim());
    // The folder always exists, the file only after the first open; resolve the folder so
    // both spellings (8.3 names, relative paths) give the same key.
    let path = match (file.parent(), file.file_name()) {
        (Some(dir), Some(name)) => std::fs::canonicalize(if dir.as_os_str().is_empty() { Path::new(".") } else { dir })
            .map(|d| d.join(name).display().to_string())
            .unwrap_or_else(|_| file.display().to_string()),
        _ => file.display().to_string(),
    };
    format!("{}|{}", path.to_lowercase(), cfg.read_only)
}

pub fn open(cfg: &ConnectConfig) -> Result<DuckConn, String> {
    let file = cfg.file.trim();
    if file.is_empty() {
        return Err("Choose a database file.".into());
    }
    if file != ":memory:" && !cfg.create_file && !Path::new(file).exists() {
        return Err(format!("There's no database file at {file}."));
    }
    let k = key(cfg);
    let mut roots = ROOTS.lock().unwrap();
    let root = match roots.get(&k).and_then(Weak::upgrade) {
        Some(r) => r,
        None => {
            let mut config = Config::default();
            if cfg.read_only {
                config = config.access_mode(AccessMode::ReadOnly).map_err(|e| message(&e))?;
            }
            let conn = Connection::open_with_flags(file, config).map_err(|e| {
                let m = message(&e);
                if m.contains("lock") {
                    format!("{file} is open in another program (DuckDB lets one program write to a file at a time). {m}")
                } else if m.contains("not a valid DuckDB database") || m.contains("Unknown file") || m.contains("magic") {
                    format!("This file isn't a DuckDB database, or it's damaged. ({m})")
                } else {
                    m
                }
            })?;
            let r = Arc::new(Mutex::new(conn));
            roots.retain(|_, w| w.strong_count() > 0);
            roots.insert(k, Arc::downgrade(&r));
            r
        }
    };
    drop(roots);
    let conn = root.lock().unwrap().try_clone().map_err(|e| message(&e))?;
    Ok(DuckConn { conn, in_tx: Default::default(), _root: root })
}

fn current_database(c: &DuckConn) -> Option<String> {
    c.conn.query_row("SELECT current_database()", [], |r| r.get::<_, String>(0)).ok()
}

pub fn hello(cfg: &ConnectConfig) -> Result<(DuckConn, String, Option<String>), String> {
    let c = open(cfg)?;
    let version: String = c
        .conn
        .query_row("SELECT version()", [], |r| r.get(0))
        .map_err(|e| message(&e))?;
    let db = current_database(&c);
    Ok((c, version.trim_start_matches('v').to_string(), db))
}

/// A DuckDB-style name for an Arrow type, and how to show it.
fn describe_type(t: &DataType) -> (String, Kind) {
    use DataType::*;
    let (name, kind) = match t {
        Boolean => ("BOOLEAN", Kind::Bool),
        Int8 => ("TINYINT", Kind::Number),
        Int16 => ("SMALLINT", Kind::Number),
        Int32 => ("INTEGER", Kind::Number),
        Int64 => ("BIGINT", Kind::Number),
        UInt8 => ("UTINYINT", Kind::Number),
        UInt16 => ("USMALLINT", Kind::Number),
        UInt32 => ("UINTEGER", Kind::Number),
        UInt64 => ("UBIGINT", Kind::Number),
        Float16 | Float32 => ("FLOAT", Kind::Number),
        Float64 => ("DOUBLE", Kind::Number),
        Decimal128(p, s) | Decimal256(p, s) => {
            return (if *s == 0 && *p == 38 { "HUGEINT".into() } else { format!("DECIMAL({p},{s})") }, Kind::Number)
        }
        Utf8 | LargeUtf8 | Utf8View => ("VARCHAR", Kind::Text),
        Binary | LargeBinary | BinaryView | FixedSizeBinary(_) => ("BLOB", Kind::Binary),
        Date32 | Date64 => ("DATE", Kind::Date),
        Time32(_) | Time64(_) => ("TIME", Kind::Date),
        Timestamp(_, Some(_)) => ("TIMESTAMP WITH TIME ZONE", Kind::Date),
        Timestamp(_, None) => ("TIMESTAMP", Kind::Date),
        Interval(_) | Duration(_) => ("INTERVAL", Kind::Other),
        List(_) | LargeList(_) | FixedSizeList(_, _) | ListView(_) | LargeListView(_) => ("LIST", Kind::Json),
        Struct(_) => ("STRUCT", Kind::Json),
        Map(_, _) => ("MAP", Kind::Json),
        Union(_, _) => ("UNION", Kind::Other),
        Dictionary(_, v) => return (if v.is_numeric() { describe_type(v).0 } else { "ENUM".into() }, Kind::Text),
        Null => ("NULL", Kind::Other),
        _ => ("", Kind::Other),
    };
    (name.to_string(), kind)
}

const FORMAT: FormatOptions<'static> = FormatOptions::new()
    .with_null("NULL")
    .with_timestamp_format(Some("%Y-%m-%d %H:%M:%S%.f"))
    .with_timestamp_tz_format(Some("%Y-%m-%d %H:%M:%S%.f%:z"))
    .with_datetime_format(Some("%Y-%m-%d %H:%M:%S%.f"));

/// One column of a batch as values.
fn column_values(array: &dyn Array, kind: Kind) -> Result<Vec<Val>, String> {
    let n = array.len();
    if kind == Kind::Binary {
        let bytes = |i: usize| -> Vec<u8> {
            match array.data_type() {
                DataType::Binary => array.as_binary::<i32>().value(i).to_vec(),
                DataType::LargeBinary => array.as_binary::<i64>().value(i).to_vec(),
                DataType::BinaryView => array.as_binary_view().value(i).to_vec(),
                DataType::FixedSizeBinary(_) => array.as_fixed_size_binary().value(i).to_vec(),
                _ => Vec::new(),
            }
        };
        return Ok((0..n).map(|i| if array.is_null(i) { Val::Null } else { Val::Bytes(bytes(i)) }).collect());
    }
    let f = ArrayFormatter::try_new(array, &FORMAT).map_err(|e| e.to_string())?;
    Ok((0..n)
        .map(|i| {
            if array.is_null(i) {
                Val::Null
            } else {
                let s = f.value(i).to_string();
                match kind {
                    Kind::Number => Val::Num(s),
                    _ => Val::Text(s),
                }
            }
        })
        .collect())
}

/// Statements whose "Count" result is the number of rows they changed.
fn first_word(sql: &str) -> String {
    let mut s = sql.trim_start();
    // Skip leading comments.
    loop {
        if let Some(rest) = s.strip_prefix("--") {
            s = rest.split_once('\n').map(|(_, r)| r).unwrap_or("").trim_start();
        } else if let Some(rest) = s.strip_prefix("/*") {
            s = rest.split_once("*/").map(|(_, r)| r).unwrap_or("").trim_start();
        } else {
            break;
        }
    }
    s.chars().take_while(|c| c.is_ascii_alphabetic()).collect::<String>().to_ascii_uppercase()
}

fn has_returning(sql: &str) -> bool {
    sql.to_ascii_uppercase().contains("RETURNING")
}

fn execute(c: &DuckConn, index: usize, sql: &str, opts: &RunOptions, out: &mut Vec<StatementResult>) -> bool {
    let started = Instant::now();
    let fail = |e: SqlError, out: &mut Vec<StatementResult>| {
        out.push(StatementResult {
            index,
            duration_ms: elapsed_ms(started),
            error: Some(e),
            ..Default::default()
        });
        false
    };
    let mut stmt = match c.conn.prepare(sql) {
        Ok(s) => s,
        Err(e) => return fail(sql_error(&e), out),
    };
    let word = first_word(sql);
    match word.as_str() {
        "BEGIN" | "START" => c.in_tx.set(true),
        "COMMIT" | "END" | "ROLLBACK" | "ABORT" => c.in_tx.set(false),
        _ => {}
    }
    let dml = matches!(word.as_str(), "INSERT" | "UPDATE" | "DELETE" | "MERGE") && !has_returning(sql);
    let stream = match stmt.stream_arrow([]) {
        Ok(s) => s,
        Err(e) => return fail(sql_error(&e), out),
    };
    let schema = stream.get_schema();
    let fields = schema.fields();
    // Everything that isn't a query answers with one "Count" or "Success" column, or none.
    let status_only = fields.is_empty()
        || (fields.len() == 1
            && matches!(fields[0].name().as_str(), "Count" | "Success")
            && !matches!(word.as_str(), "SELECT" | "WITH" | "FROM" | "VALUES" | "TABLE" | "SUMMARIZE" | "PIVOT" | "UNPIVOT"));
    if dml || status_only {
        let mut changed: u64 = 0;
        for batch in stream {
            match batch {
                Ok(b) if dml && b.num_columns() == 1 => {
                    if let Ok(vals) = column_values(b.column(0).as_ref(), Kind::Number) {
                        for v in vals {
                            if let Val::Num(n) = v {
                                changed += n.parse::<u64>().unwrap_or(0);
                            }
                        }
                    }
                }
                Ok(_) => {}
                Err(e) => return fail(SqlError::plain(e.to_string()), out),
            }
        }
        out.push(StatementResult {
            index,
            affected_rows: dml.then_some(changed),
            duration_ms: elapsed_ms(started),
            ..Default::default()
        });
        return true;
    }

    let columns: Vec<ColumnMeta> = fields
        .iter()
        .map(|f| {
            let (type_name, kind) = describe_type(f.data_type());
            ColumnMeta {
                name: f.name().clone(),
                type_name,
                kind,
            }
        })
        .collect();
    let mut entry = StatementResult {
        index,
        has_rows: true,
        ..Default::default()
    };
    for batch in stream {
        let batch = match batch {
            Ok(b) => b,
            Err(e) => {
                entry.error = Some(SqlError::plain(e.to_string()));
                break;
            }
        };
        let rows = batch.num_rows();
        let room = opts.max_rows.saturating_sub(entry.rows.len());
        if room < rows {
            entry.truncated = true;
        }
        let take = rows.min(room);
        entry.row_count += if opts.read_all { rows } else { take } as u64;
        if take == 0 {
            if opts.read_all {
                continue;
            }
            break;
        }
        let mut cols = Vec::with_capacity(columns.len());
        for (i, col) in columns.iter().enumerate() {
            match column_values(batch.column(i).slice(0, take).as_ref(), col.kind) {
                Ok(v) => cols.push(v),
                Err(e) => {
                    entry.error = Some(SqlError::plain(e));
                    break;
                }
            }
        }
        if entry.error.is_some() {
            break;
        }
        let mut iters: Vec<_> = cols.into_iter().map(Vec::into_iter).collect();
        for _ in 0..take {
            entry
                .rows
                .push(iters.iter_mut().map(|it| it.next().unwrap_or(Val::Null).into_json(opts.text_limit)).collect());
        }
    }
    entry.columns = columns;
    entry.duration_ms = elapsed_ms(started);
    let ok = entry.error.is_none();
    out.push(entry);
    ok
}

fn use_database(c: &DuckConn, database: Option<&str>) -> Result<(), String> {
    let Some(db) = database.filter(|d| !d.is_empty()) else { return Ok(()) };
    if current_database(c).as_deref() == Some(db) {
        return Ok(());
    }
    c.conn
        .execute_batch(&format!("USE \"{}\"", db.replace('"', "\"\"")))
        .map_err(|e| message(&e))
}

pub fn run(
    cfg: &ConnectConfig,
    existing: Option<DuckConn>,
    database: Option<String>,
    statements: &[String],
    opts: &RunOptions,
    on_start: &dyn Fn(&DuckConn),
) -> (Option<DuckConn>, Result<RunResponse, String>) {
    let c = match existing {
        Some(c) => c,
        None => match open(cfg) {
            Ok(c) => c,
            Err(e) => return (None, Err(e)),
        },
    };
    if let Err(e) = use_database(&c, database.as_deref()) {
        return (Some(c), Err(e));
    }
    on_start(&c);
    let mut results = Vec::new();
    let mut failed = false;
    if opts.transaction {
        if let Err(e) = c.conn.execute_batch("BEGIN TRANSACTION") {
            return (Some(c), Err(message(&e)));
        }
        c.in_tx.set(true);
    }
    for (i, sql) in statements.iter().enumerate() {
        if !execute(&c, i, sql, opts, &mut results) {
            failed = true;
            if !opts.continue_on_error || opts.transaction {
                break;
            }
        }
    }
    if opts.transaction && c.in_tx.get() {
        let end = if failed { "ROLLBACK" } else { "COMMIT" };
        c.in_tx.set(false);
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
    let in_transaction = c.in_tx.get();
    let database = current_database(&c);
    (
        Some(c),
        Ok(RunResponse {
            results,
            database,
            in_transaction,
            reconnected: false,
        }),
    )
}

pub fn export(
    cfg: &ConnectConfig,
    existing: Option<DuckConn>,
    database: Option<String>,
    sql: &str,
    writer: &mut Writer,
    on_start: &dyn Fn(&DuckConn),
) -> (Option<DuckConn>, Result<u64, String>) {
    let c = match existing {
        Some(c) => c,
        None => match open(cfg) {
            Ok(c) => c,
            Err(e) => return (None, Err(e)),
        },
    };
    on_start(&c);
    let outcome = (|| {
        use_database(&c, database.as_deref())?;
        let mut stmt = c.conn.prepare(sql).map_err(|e| message(&e))?;
        let stream = stmt.stream_arrow([]).map_err(|e| message(&e))?;
        let columns: Vec<ColumnMeta> = stream
            .get_schema()
            .fields()
            .iter()
            .map(|f| {
                let (type_name, kind) = describe_type(f.data_type());
                ColumnMeta {
                    name: f.name().clone(),
                    type_name,
                    kind,
                }
            })
            .collect();
        writer.begin(&columns)?;
        for batch in stream {
            let batch = batch.map_err(|e| e.to_string())?;
            let cols = columns
                .iter()
                .enumerate()
                .map(|(i, col)| column_values(batch.column(i).as_ref(), col.kind))
                .collect::<Result<Vec<_>, _>>()?;
            let mut iters: Vec<_> = cols.into_iter().map(Vec::into_iter).collect();
            for _ in 0..batch.num_rows() {
                let row: Vec<Val> = iters.iter_mut().map(|it| it.next().unwrap_or(Val::Null)).collect();
                writer.row(&row)?;
            }
        }
        Ok(writer.rows())
    })();
    (Some(c), outcome)
}
