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
use crate::{mysql_db, off_thread, pg_db, sqlite_db};

enum Conn {
    My(mysql_db::MyConn),
    Pg(pg_db::PgConn),
    Lite(sqlite_db::LiteConn),
}

impl Conn {
    fn is_broken(&self) -> bool {
        match self {
            Conn::My(c) => c.is_broken(),
            Conn::Pg(c) => c.is_broken(),
            Conn::Lite(_) => false,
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
}

struct Session {
    config: ConnectConfig,
    /// Idle connections by database (Postgres needs one per database).
    idle: Mutex<HashMap<String, Vec<Conn>>>,
    /// Dedicated connections by pin key.
    pinned: Mutex<HashMap<String, Conn>>,
    /// Running statements by query id.
    running: Mutex<HashMap<String, Cancel>>,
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
    };
    Ok((
        conn,
        ConnectResult {
            session_id: String::new(),
            server_version,
            database,
            encrypted,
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
pub async fn db_connect(config: ConnectConfig) -> Result<ConnectResult, String> {
    let (conn, mut result) = hello(&config).await?;
    let id = uuid::Uuid::new_v4().to_string();
    let session = Arc::new(Session {
        config,
        idle: Default::default(),
        pinned: Default::default(),
        running: Default::default(),
    });
    session.put(&Target::default(), conn);
    SESSIONS.lock().unwrap().insert(id.clone(), session);
    result.session_id = id;
    Ok(result)
}

/// Checks that the details work, without keeping the connection.
#[tauri::command]
pub async fn db_test(config: ConnectConfig) -> Result<ConnectResult, String> {
    let (conn, result) = hello(&config).await?;
    close(vec![conn]).await;
    Ok(result)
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

    let (conn, result) = match s.family() {
        Family::Mysql => {
            let (s2, t, qid) = (s.clone(), target.clone(), query_id.clone());
            let existing = existing.and_then(Conn::into_my);
            let (c, r) = off_thread(move || {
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
            .await?;
            (c.map(Conn::My), r)
        }
        Family::Postgres => {
            let db = s.pool_key(target.database.as_deref());
            let existing = existing.and_then(Conn::into_pg);
            let (c, r) = pg_db::run(&s.config, existing, db, &statements, &opts, |c| {
                let (token, tls) = c.cancel_handle();
                s.track(&query_id, Cancel::Pg(token, tls));
            })
            .await;
            (c.map(Conn::Pg), r)
        }
        Family::Sqlite => {
            let (s2, qid) = (s.clone(), query_id.clone());
            let existing = existing.and_then(Conn::into_lite);
            let (c, r) = off_thread(move || {
                sqlite_db::run(&s2.config, existing, &statements, &opts, &|c| {
                    s2.track(&qid, Cancel::Lite(c.interrupt_handle()))
                })
            })
            .await?;
            (c.map(Conn::Lite), r)
        }
    };
    s.untrack(&query_id);
    if let Some(c) = conn {
        s.put(&target, c);
    }
    result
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
    };
    s.untrack(&query_id);
    if let Some(c) = conn {
        s.put(&pooled, c);
    }
    Ok(ExportSummary { rows: result?, path })
}
