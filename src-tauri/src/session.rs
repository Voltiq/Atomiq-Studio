//! Open connections, pooled per session, and the commands that use them.
//!
//! Browsing borrows a pooled connection for each request, so the sidebar,
//! grids and dialogs never wait on each other. Query tabs "pin" their own
//! connection, so transactions and session variables survive between runs.

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};

use serde::Serialize;

use crate::export::{ExportOptions, Writer};
use crate::model::*;
use crate::tunnel::{self, Tunnel};
use crate::{duckdb_db, mssql_db, mysql_db, off_thread, pg_db, sqlite_db};

enum Conn {
    My(mysql_db::MyConn),
    Pg(pg_db::PgConn),
    Lite(sqlite_db::LiteConn),
    Duck(duckdb_db::DuckConn),
    Ms(mssql_db::MsConn),
}

impl Conn {
    fn is_broken(&self) -> bool {
        match self {
            Conn::My(c) => c.is_broken(),
            Conn::Pg(c) => c.is_broken(),
            Conn::Ms(c) => c.is_broken(),
            Conn::Lite(_) | Conn::Duck(_) => false,
        }
    }

    fn into_my(self) -> Option<mysql_db::MyConn> {
        match self {
            Conn::My(c) => Some(c),
            _ => None,
        }
    }

    fn into_pg(self) -> Option<pg_db::PgConn> {
        match self {
            Conn::Pg(c) => Some(c),
            _ => None,
        }
    }

    fn into_ms(self) -> Option<mssql_db::MsConn> {
        match self {
            Conn::Ms(c) => Some(c),
            _ => None,
        }
    }

    fn into_duck(self) -> Option<duckdb_db::DuckConn> {
        match self {
            Conn::Duck(c) => Some(c),
            _ => None,
        }
    }

    fn into_lite(self) -> Option<sqlite_db::LiteConn> {
        match self {
            Conn::Lite(c) => Some(c),
            _ => None,
        }
    }
}

/// What it takes to stop a running statement.
enum Cancel {
    My(u32),
    Pg(tokio_postgres::CancelToken, Option<postgres_native_tls::MakeTlsConnector>),
    Lite(rusqlite::InterruptHandle),
    Duck(Arc<duckdb::InterruptHandle>),
    /// SQL Server: the connection's spid, ended with KILL from another connection.
    Ms(i32),
}

struct Session {
    config: ConnectConfig,
    /// Idle connections by database (Postgres needs one per database).
    idle: Mutex<HashMap<String, Vec<Conn>>>,
    /// Dedicated connections by pin key.
    pinned: Mutex<HashMap<String, Conn>>,
    /// Running statements by query id.
    running: Mutex<HashMap<String, Cancel>>,
    /// Query tabs whose connection broke; their next run says it starts over.
    lost_pins: Mutex<std::collections::HashSet<String>>,
    /// The SSH tunnel every connection goes through, if any. Closed with the session.
    _tunnel: Option<Tunnel>,
}

const MAX_IDLE: usize = 4;

static SESSIONS: LazyLock<Mutex<HashMap<String, Arc<Session>>>> = LazyLock::new(Default::default);

fn session(id: &str) -> Result<Arc<Session>, String> {
    SESSIONS
        .lock()
        .unwrap()
        .get(id)
        .cloned()
        .ok_or_else(|| "This connection is closed. Connect again to continue.".to_string())
}

impl Session {
    fn family(&self) -> Family {
        self.config.engine.family()
    }

    fn pool_key(&self, database: Option<&str>) -> String {
        match self.family() {
            Family::Postgres => database
                .filter(|d| !d.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| pg_db::default_database(&self.config)),
            _ => String::new(),
        }
    }

    fn take(&self, target: &Target) -> Option<Conn> {
        match &target.pin {
            Some(pin) => self.pinned.lock().unwrap().remove(pin),
            None => {
                let key = self.pool_key(target.database.as_deref());
                self.idle.lock().unwrap().get_mut(&key).and_then(Vec::pop)
            }
        }
    }

    fn put(&self, target: &Target, conn: Conn) {
        if conn.is_broken() {
            return;
        }
        match &target.pin {
            Some(pin) => {
                self.pinned.lock().unwrap().insert(pin.clone(), conn);
            }
            None => {
                let key = match &conn {
                    Conn::Pg(c) => c.database.clone(),
                    _ => String::new(),
                };
                let mut idle = self.idle.lock().unwrap();
                let list = idle.entry(key).or_default();
                if list.len() < MAX_IDLE {
                    list.push(conn);
                }
            }
        }
    }

    fn track(&self, query_id: &Option<String>, cancel: Cancel) {
        if let Some(id) = query_id {
            self.running.lock().unwrap().insert(id.clone(), cancel);
        }
    }

    fn untrack(&self, query_id: &Option<String>) {
        if let Some(id) = query_id {
            self.running.lock().unwrap().remove(id);
        }
    }
}

fn default_port(engine: Engine) -> u16 {
    match engine.family() {
        Family::Mysql => 3306,
        Family::Postgres => 5432,
        Family::Mssql => 1433,
        Family::Sqlite | Family::Duckdb => 0,
    }
}

/// Starts the SSH tunnel, if the connection uses one, and points the config at it.
async fn start_tunnel(config: &mut ConnectConfig) -> Result<Option<Tunnel>, String> {
    let Some(ssh) = config.ssh.clone().filter(|_| !matches!(config.engine.family(), Family::Sqlite | Family::Duckdb)) else {
        return Ok(None);
    };
    let mut host = config.host.as_str();
    if matches!(config.engine.family(), Family::Mssql) {
        let (server, instance) = mssql_db::server_and_instance(&config.host);
        if instance.is_some() && config.port == 0 {
            return Err("SQL Server Browser can't be reached through an SSH tunnel. Enter the instance's TCP port, shown in SQL Server Configuration Manager.".into());
        }
        host = server;
    }
    let port = if config.port == 0 { default_port(config.engine) } else { config.port };
    let t = tunnel::open(&ssh, host, port, config.timeout_secs).await?;
    config.tunnel_port = Some(t.local_port);
    Ok(Some(t))
}

/// Opens a connection and reports what's on the other end.
async fn hello(config: &ConnectConfig) -> Result<(Conn, ConnectResult), String> {
    let (conn, server_version, database, encrypted) = match config.family_of() {
        Family::Mysql => {
            let cfg = config.clone();
            let (c, version, encrypted) = off_thread(move || mysql_db::hello(&cfg)).await??;
            let db = c.database();
            (Conn::My(c), version, db, encrypted)
        }
        Family::Postgres => {
            let (c, version, encrypted) = pg_db::hello(config).await?;
            let db = Some(c.database.clone());
            (Conn::Pg(c), version, db, encrypted)
        }
        Family::Sqlite => {
            let cfg = config.clone();
            let (c, version) = off_thread(move || sqlite_db::hello(&cfg)).await??;
            (Conn::Lite(c), version, Some("main".to_string()), false)
        }
        Family::Duckdb => {
            let cfg = config.clone();
            let (c, version, db) = off_thread(move || duckdb_db::hello(&cfg)).await??;
            (Conn::Duck(c), version, db, false)
        }
        Family::Mssql => {
            let (c, version, db, encrypted) = mssql_db::hello(config).await?;
            (Conn::Ms(c), version, db, encrypted)
        }
    };
    Ok((
        conn,
        ConnectResult {
            session_id: String::new(),
            server_version,
            database,
            encrypted,
            tunneled: config.tunnel_port.is_some(),
        },
    ))
}

impl ConnectConfig {
    fn family_of(&self) -> Family {
        self.engine.family()
    }
}

/// Closes connections off the UI thread; MySQL says goodbye over the network.
async fn close(conns: Vec<Conn>) {
    if conns.is_empty() {
        return;
    }
    let _ = off_thread(move || drop(conns)).await;
}

#[tauri::command]
pub async fn db_connect(mut config: ConnectConfig) -> Result<ConnectResult, String> {
    let tunnel = start_tunnel(&mut config).await?;
    let (conn, mut result) = hello(&config).await?;
    let id = uuid::Uuid::new_v4().to_string();
    let session = Arc::new(Session {
        config,
        idle: Default::default(),
        pinned: Default::default(),
        running: Default::default(),
        lost_pins: Default::default(),
        _tunnel: tunnel,
    });
    session.put(&Target::default(), conn);
    SESSIONS.lock().unwrap().insert(id.clone(), session);
    result.session_id = id;
    Ok(result)
}

/// Checks that the details work, without keeping the connection.
#[tauri::command]
pub async fn db_test(mut config: ConnectConfig) -> Result<ConnectResult, String> {
    let tunnel = start_tunnel(&mut config).await?;
    let (conn, result) = hello(&config).await?;
    close(vec![conn]).await;
    drop(tunnel);
    Ok(result)
}

/// Statements that only read, so running them again can't change anything twice.
fn only_reads(statements: &[String]) -> bool {
    statements.iter().all(|sql| {
        let word: String = sql
            .trim_start()
            .chars()
            .take_while(|c| c.is_ascii_alphabetic())
            .collect::<String>()
            .to_ascii_lowercase();
        matches!(word.as_str(), "select" | "show" | "explain" | "describe" | "desc" | "pragma" | "values" | "table")
    })
}

#[tauri::command]
pub async fn db_disconnect(session_id: String) -> Result<(), String> {
    let Some(s) = SESSIONS.lock().unwrap().remove(&session_id) else {
        return Ok(());
    };
    let mut conns: Vec<Conn> = s.idle.lock().unwrap().drain().flat_map(|(_, v)| v).collect();
    conns.extend(s.pinned.lock().unwrap().drain().map(|(_, c)| c));
    close(conns).await;
    Ok(())
}

/// Closes every session. The page calls this when it starts, so connections
/// left open by an earlier page (after a reload) don't linger on the server.
#[tauri::command]
pub async fn db_disconnect_all() -> Result<(), String> {
    let all: Vec<Arc<Session>> = SESSIONS.lock().unwrap().drain().map(|(_, s)| s).collect();
    let mut conns = Vec::new();
    for s in all {
        conns.extend(s.idle.lock().unwrap().drain().flat_map(|(_, v)| v));
        conns.extend(s.pinned.lock().unwrap().drain().map(|(_, c)| c));
    }
    close(conns).await;
    Ok(())
}

/// Closes a query tab's dedicated connection.
#[tauri::command]
pub async fn db_release(session_id: String, pin: String) -> Result<(), String> {
    let Ok(s) = session(&session_id) else {
        return Ok(());
    };
    s.lost_pins.lock().unwrap().remove(&pin);
    let conn = s.pinned.lock().unwrap().remove(&pin);
    close(conn.into_iter().collect()).await;
    Ok(())
}

#[tauri::command]
pub async fn db_run(
    session_id: String,
    target: Target,
    statements: Vec<String>,
    options: Option<RunOptions>,
    query_id: Option<String>,
) -> Result<RunResponse, String> {
    let s = session(&session_id)?;
    let opts = options.unwrap_or_default();
    let existing = s.take(&target);
    let reused = existing.is_some();
    let (conn, result) = run_once(&s, &target, existing, statements.clone(), opts.clone(), &query_id).await;
    s.untrack(&query_id);

    // A pooled connection that died since its last use (a network drop, a server restart, an idle
    // timeout) fails on its first statement. Reads are safe to run again on a new connection.
    let dropped = conn.as_ref().map_or(true, Conn::is_broken);
    let first_failed = matches!(&result, Ok(r) if r.results.first().is_some_and(|x| x.error.is_some()));
    if reused && dropped && first_failed && target.pin.is_none() && only_reads(&statements) {
        let (conn, result) = run_once(&s, &target, None, statements, opts, &query_id).await;
        s.untrack(&query_id);
        if let Some(c) = conn {
            s.put(&target, c);
        }
        return result;
    }
    let mut result = result;
    if let Some(pin) = &target.pin {
        let mut lost = s.lost_pins.lock().unwrap();
        if dropped {
            lost.insert(pin.clone());
        } else if !reused && lost.remove(pin) {
            if let Ok(r) = &mut result {
                r.reconnected = true;
            }
        }
    }
    if let Some(c) = conn {
        s.put(&target, c);
    }
    result
}

async fn run_once(
    s: &Arc<Session>,
    target: &Target,
    existing: Option<Conn>,
    statements: Vec<String>,
    opts: RunOptions,
    query_id: &Option<String>,
) -> (Option<Conn>, Result<RunResponse, String>) {
    match s.family() {
        Family::Mysql => {
            let (s2, t, qid) = (s.clone(), target.clone(), query_id.clone());
            let existing = existing.and_then(Conn::into_my);
            let out = off_thread(move || {
                mysql_db::run(
                    &s2.config,
                    existing,
                    t.database.clone(),
                    &statements,
                    &opts,
                    &|id| s2.track(&qid, Cancel::My(id)),
                    t.pin.is_some(),
                )
            })
            .await;
            match out {
                Ok((c, r)) => (c.map(Conn::My), r),
                Err(e) => (None, Err(e)),
            }
        }
        Family::Postgres => {
            let db = s.pool_key(target.database.as_deref());
            let existing = existing.and_then(Conn::into_pg);
            let (c, r) = pg_db::run(&s.config, existing, db, &statements, &opts, |c| {
                let (token, tls) = c.cancel_handle();
                s.track(query_id, Cancel::Pg(token, tls));
            })
            .await;
            (c.map(Conn::Pg), r)
        }
        Family::Sqlite => {
            let (s2, qid) = (s.clone(), query_id.clone());
            let existing = existing.and_then(Conn::into_lite);
            let out = off_thread(move || {
                sqlite_db::run(&s2.config, existing, &statements, &opts, &|c| {
                    s2.track(&qid, Cancel::Lite(c.interrupt_handle()))
                })
            })
            .await;
            match out {
                Ok((c, r)) => (c.map(Conn::Lite), r),
                Err(e) => (None, Err(e)),
            }
        }
        Family::Duckdb => {
            let (s2, qid, db) = (s.clone(), query_id.clone(), target.database.clone());
            let existing = existing.and_then(Conn::into_duck);
            let out = off_thread(move || {
                duckdb_db::run(&s2.config, existing, db, &statements, &opts, &|c| {
                    s2.track(&qid, Cancel::Duck(c.interrupt_handle()))
                })
            })
            .await;
            match out {
                Ok((c, r)) => (c.map(Conn::Duck), r),
                Err(e) => (None, Err(e)),
            }
        }
        Family::Mssql => {
            let existing = existing.and_then(Conn::into_ms);
            let (c, r) = mssql_db::run(&s.config, existing, target.database.clone(), &statements, &opts, |c| {
                s.track(query_id, Cancel::Ms(c.spid))
            })
            .await;
            (c.map(Conn::Ms), r)
        }
    }
}

#[tauri::command]
pub async fn db_cancel(session_id: String, query_id: String) -> Result<(), String> {
    let s = session(&session_id)?;
    let handle = s.running.lock().unwrap().remove(&query_id);
    match handle {
        None => Ok(()),
        Some(Cancel::My(id)) => {
            let cfg = s.config.clone();
            off_thread(move || mysql_db::kill(&cfg, id)).await?
        }
        Some(Cancel::Pg(token, tls)) => pg_db::cancel(token, tls).await,
        Some(Cancel::Lite(handle)) => {
            handle.interrupt();
            Ok(())
        }
        Some(Cancel::Duck(handle)) => {
            handle.interrupt();
            Ok(())
        }
        Some(Cancel::Ms(spid)) => mssql_db::kill(&s.config, spid).await,
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSummary {
    rows: u64,
    path: String,
}

/// Runs a query and writes every row to a file, without holding the
/// rows in memory.
#[tauri::command]
pub async fn db_export(
    session_id: String,
    target: Target,
    sql: String,
    options: ExportOptions,
    query_id: Option<String>,
) -> Result<ExportSummary, String> {
    let s = session(&session_id)?;
    let path = options.path.clone();
    let mut writer = Writer::open(options, s.family())?;
    let pooled = Target {
        database: target.database.clone(),
        pin: None,
    };
    let existing = s.take(&pooled);

    let (conn, result) = match s.family() {
        Family::Mysql => {
            let (s2, qid, db) = (s.clone(), query_id.clone(), target.database.clone());
            let existing = existing.and_then(Conn::into_my);
            let (c, r) = off_thread(move || {
                let (c, r) = mysql_db::export(&s2.config, existing, db, &sql, &mut writer, &|id| {
                    s2.track(&qid, Cancel::My(id))
                });
                (c, r.and_then(|_| writer.finish()))
            })
            .await?;
            (c.map(Conn::My), r)
        }
        Family::Postgres => {
            let db = s.pool_key(target.database.as_deref());
            let existing = existing.and_then(Conn::into_pg);
            let (c, r) = pg_db::export(&s.config, existing, db, &sql, &mut writer, |c| {
                let (token, tls) = c.cancel_handle();
                s.track(&query_id, Cancel::Pg(token, tls));
            })
            .await;
            (c.map(Conn::Pg), r.and_then(|_| writer.finish()))
        }
        Family::Sqlite => {
            let (s2, qid) = (s.clone(), query_id.clone());
            let existing = existing.and_then(Conn::into_lite);
            let (c, r) = off_thread(move || {
                let (c, r) = sqlite_db::export(&s2.config, existing, &sql, &mut writer, &|c| {
                    s2.track(&qid, Cancel::Lite(c.interrupt_handle()))
                });
                (c, r.and_then(|_| writer.finish()))
            })
            .await?;
            (c.map(Conn::Lite), r)
        }
        Family::Duckdb => {
            let (s2, qid, db) = (s.clone(), query_id.clone(), target.database.clone());
            let existing = existing.and_then(Conn::into_duck);
            let (c, r) = off_thread(move || {
                let (c, r) = duckdb_db::export(&s2.config, existing, db, &sql, &mut writer, &|c| {
                    s2.track(&qid, Cancel::Duck(c.interrupt_handle()))
                });
                (c, r.and_then(|_| writer.finish()))
            })
            .await?;
            (c.map(Conn::Duck), r)
        }
        Family::Mssql => {
            let existing = existing.and_then(Conn::into_ms);
            let (c, r) = mssql_db::export(&s.config, existing, target.database.clone(), &sql, &mut writer, |c| {
                s.track(&query_id, Cancel::Ms(c.spid))
            })
            .await;
            (c.map(Conn::Ms), r.and_then(|_| writer.finish()))
        }
    };
    s.untrack(&query_id);
    if let Some(c) = conn {
        s.put(&pooled, c);
    }
    Ok(ExportSummary { rows: result?, path })
}
