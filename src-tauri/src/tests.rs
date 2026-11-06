//! Integration tests against real servers.
//!
//! MariaDB/MySQL tests run when ATOMIQ_TEST_MYSQL is set to
//! "user:password@host:port", e.g. `root:root@127.0.0.1:3306`. They create and drop a database
//! of their own, or, with ATOMIQ_TEST_MYSQL_DB set, work in that existing database.
//! PostgreSQL tests use ATOMIQ_TEST_PG the same way.
//! SQLite tests always run.

use crate::export::{ExportOptions, Format};
use crate::model::*;
use crate::session::*;

fn server(var: &str, engine: Engine) -> Option<ConnectConfig> {
    let spec = std::env::var(var).ok()?;
    let (auth, addr) = spec.rsplit_once('@')?;
    let (user, password) = auth.split_once(':')?;
    let (host, port) = addr.rsplit_once(':')?;
    Some(ConnectConfig {
        engine,
        host: host.into(),
        port: port.parse().ok()?,
        user: user.into(),
        password: password.into(),
        database: String::new(),
        ssl: SslMode::Prefer,
        file: String::new(),
        create_file: false,
        read_only: false,
        timeout_secs: 5,
    })
}

fn block<F: std::future::Future>(f: F) -> F::Output {
    tauri::async_runtime::block_on(f)
}

fn run(session: &str, db: Option<&str>, sql: &[&str]) -> RunResponse {
    block(db_run(
        session.into(),
        Target {
            database: db.map(str::to_string),
            pin: None,
        },
        sql.iter().map(|s| s.to_string()).collect(),
        None,
        None,
    ))
    .expect("run failed")
}

fn temp_path(name: &str) -> String {
    let dir = std::env::temp_dir().join("atomiq-studio-tests");
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(name);
    let _ = std::fs::remove_file(&path);
    path.to_string_lossy().into_owned()
}

#[test]
fn mysql_roundtrip() {
    let Some(cfg) = server("ATOMIQ_TEST_MYSQL", Engine::Mariadb) else {
        eprintln!("skipped: ATOMIQ_TEST_MYSQL not set");
        return;
    };
    let hello = block(db_connect(cfg.clone())).expect("connect");
    assert!(!hello.server_version.is_empty());
    let sid = hello.session_id.clone();

    // ATOMIQ_TEST_MYSQL_DB names an existing database to work in (for an account that can't create
    // databases); only the tables t and t2 are made and dropped there. Otherwise a database of its own.
    let existing = std::env::var("ATOMIQ_TEST_MYSQL_DB").ok();
    let db = existing.clone().unwrap_or_else(|| "atomiq_test".to_string());
    let db = db.as_str();
    let setup = if existing.is_some() {
        run(&sid, Some(db), &["DROP TABLE IF EXISTS t, t2"])
    } else {
        run(
            &sid,
            None,
            &[&format!("DROP DATABASE IF EXISTS {db}"), &format!("CREATE DATABASE {db} CHARACTER SET utf8mb4")],
        )
    };
    assert!(setup.results.iter().all(|r| r.error.is_none()), "{:?}", setup.results);

    let r = run(
        &sid,
        Some(db),
        &[
            "CREATE TABLE t (id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50), price DECIMAL(10,2), data BLOB, flag BIT(1), made DATETIME, doc JSON)",
            "INSERT INTO t (name, price, data, flag, made, doc) VALUES ('Ärger ''quoted''', 12.50, X'00FF10', b'1', '2024-02-29 13:45:00', '{\"a\": 1}'), (NULL, NULL, NULL, NULL, NULL, NULL)",
            "SELECT * FROM t ORDER BY id",
            "SELECT * FROM t WHERE 1 = 0",
            "SELEC oops",
        ],
    );
    let res = &r.results;
    assert_eq!(res.len(), 5, "{res:?}");
    assert_eq!(res[1].affected_rows, Some(2));
    assert_eq!(res[1].last_insert_id, Some(1));
    let select = &res[2];
    assert!(select.has_rows);
    assert_eq!(select.columns[0].type_name, "INT UNSIGNED");
    assert_eq!(select.columns[2].kind, Kind::Number);
    assert_eq!(select.columns[3].kind, Kind::Binary);
    assert_eq!(select.rows.len(), 2);
    assert_eq!(select.rows[0][1], serde_json::json!("Ärger 'quoted'"));
    assert_eq!(select.rows[0][2], serde_json::json!("12.50"));
    assert_eq!(select.rows[0][3]["hex"], serde_json::json!("00ff10"));
    assert_eq!(select.rows[0][4], serde_json::json!("1"));
    assert_eq!(select.rows[0][5], serde_json::json!("2024-02-29 13:45:00"));
    assert_eq!(select.rows[1][1], serde_json::Value::Null);
    // An empty result still describes its columns.
    assert!(res[3].has_rows);
    assert_eq!(res[3].columns.len(), 7);
    assert!(res[3].rows.is_empty());
    let err = res[4].error.as_ref().expect("syntax error");
    assert!(err.code.as_deref().unwrap_or("").starts_with("1064"), "{err:?}");
    assert_eq!(r.database.as_deref(), Some(db));

    // Stop on the first error by default.
    let stopped = run(&sid, Some(db), &["SELECT 1", "SELECT nope FROM t", "SELECT 2"]);
    assert_eq!(stopped.results.len(), 2);

    // Truncation keeps counting.
    let many = block(db_run(
        sid.clone(),
        Target {
            database: Some(db.into()),
            pin: None,
        },
        vec!["SELECT seq FROM seq_1_to_2500".into()],
        Some(RunOptions {
            max_rows: 100,
            ..Default::default()
        }),
        None,
    ));
    if let Ok(many) = many {
        if many.results[0].error.is_none() {
            assert_eq!(many.results[0].rows.len(), 100);
            assert!(many.results[0].truncated);
            assert_eq!(many.results[0].row_count, 2500);
        }
    }

    // A failing statement inside a transaction rolls everything back.
    let tx = block(db_run(
        sid.clone(),
        Target {
            database: Some(db.into()),
            pin: None,
        },
        vec![
            "INSERT INTO t (name) VALUES ('rolled back')".into(),
            "INSERT INTO t (nope) VALUES (1)".into(),
        ],
        Some(RunOptions {
            transaction: true,
            ..Default::default()
        }),
        None,
    ))
    .unwrap();
    assert!(tx.results.last().unwrap().error.is_some());
    let count = run(&sid, Some(db), &["SELECT COUNT(*) FROM t"]);
    assert_eq!(count.results[0].rows[0][0], serde_json::json!("2"));

    // Pinned connections keep session state.
    let pin = Target {
        database: Some(db.into()),
        pin: Some("tab-1".into()),
    };
    block(db_run(sid.clone(), pin.clone(), vec!["SET @x = 42".into()], None, None)).unwrap();
    let again = block(db_run(sid.clone(), pin.clone(), vec!["SELECT @x".into()], None, None)).unwrap();
    assert_eq!(again.results[0].rows[0][0], serde_json::json!("42"));
    let switched = block(db_run(sid.clone(), pin.clone(), vec!["USE information_schema".into()], None, None)).unwrap();
    assert_eq!(switched.database.as_deref(), Some("information_schema"));
    block(db_release(sid.clone(), "tab-1".into())).unwrap();

    // Export to CSV and SQL.
    let csv = temp_path("t.csv");
    let summary = block(db_export(
        sid.clone(),
        Target {
            database: Some(db.into()),
            pin: None,
        },
        "SELECT id, name, price, data FROM t ORDER BY id".into(),
        ExportOptions {
            format: Format::Csv,
            path: csv.clone(),
            append: false,
            header: true,
            bom: false,
            null_text: String::new(),
            table: String::new(),
            rows_per_insert: 100,
        },
        None,
    ))
    .expect("export csv");
    assert!(summary_rows(&summary) == 2);
    let text = std::fs::read_to_string(&csv).unwrap();
    assert_eq!(text, "id,name,price,data\n1,Ärger 'quoted',12.50,0x00ff10\n2,,,\n");

    let sql = temp_path("t.sql");
    block(db_export(
        sid.clone(),
        Target {
            database: Some(db.into()),
            pin: None,
        },
        "SELECT id, name, price, data FROM t ORDER BY id".into(),
        ExportOptions {
            format: Format::Sql,
            path: sql.clone(),
            append: false,
            header: true,
            bom: false,
            null_text: String::new(),
            table: "`t2`".into(),
            rows_per_insert: 100,
        },
        None,
    ))
    .expect("export sql");
    let dump = std::fs::read_to_string(&sql).unwrap();
    assert_eq!(
        dump,
        "INSERT INTO `t2` (`id`, `name`, `price`, `data`) VALUES\n  (1, 'Ärger \\'quoted\\'', 12.50, X'00ff10'),\n  (2, NULL, NULL, NULL);\n"
    );
    // The dump loads back in.
    let reload = run(
        &sid,
        Some(db),
        &["CREATE TABLE t2 LIKE t", &dump, "SELECT name FROM t2 WHERE id = 1"],
    );
    assert!(reload.results.iter().all(|r| r.error.is_none()), "{:?}", reload.results);
    assert_eq!(reload.results[2].rows[0][0], serde_json::json!("Ärger 'quoted'"));

    // Cancelling a long statement.
    let sid2 = sid.clone();
    let handle = std::thread::spawn(move || {
        block(db_run(
            sid2,
            Target::default(),
            vec!["SELECT SLEEP(10)".into()],
            None,
            Some("long".into()),
        ))
    });
    std::thread::sleep(std::time::Duration::from_millis(700));
    let started = std::time::Instant::now();
    block(db_cancel(sid.clone(), "long".into())).expect("cancel");
    let out = handle.join().unwrap().unwrap();
    assert!(started.elapsed().as_secs() < 5);
    // MariaDB answers a killed SLEEP with 1 (interrupted) rather than an error.
    assert!(out.results[0].error.is_some() || out.results[0].rows[0][0] == serde_json::json!("1"));

    if existing.is_some() {
        run(&sid, Some(db), &["DROP TABLE IF EXISTS t, t2"]);
    } else {
        run(&sid, None, &[&format!("DROP DATABASE {db}")]);
    }
    block(db_disconnect(sid)).unwrap();
}

fn summary_rows(s: &ExportSummary) -> u64 {
    serde_json::to_value(s).unwrap()["rows"].as_u64().unwrap()
}

#[test]
fn postgres_roundtrip() {
    let Some(cfg) = server("ATOMIQ_TEST_PG", Engine::Postgres) else {
        eprintln!("skipped: ATOMIQ_TEST_PG not set");
        return;
    };
    let hello = block(db_connect(cfg)).expect("connect");
    let sid = hello.session_id.clone();
    run(&sid, None, &["DROP DATABASE IF EXISTS dbstudio_test"]);
    let created = run(&sid, None, &["CREATE DATABASE dbstudio_test"]);
    assert!(created.results[0].error.is_none(), "{:?}", created.results);

    let r = run(
        &sid,
        Some("dbstudio_test"),
        &[
            "CREATE TABLE t (id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, name text, price numeric(10,2), data bytea, ok boolean, made timestamptz, doc jsonb, tags text[])",
            "INSERT INTO t (name, price, data, ok, made, doc, tags) VALUES ('it''s', 12.5, '\\x00ff10', true, '2024-02-29 13:45:00+00', '{\"a\": 1}', '{x,y}'), (NULL, NULL, NULL, NULL, NULL, NULL, NULL)",
            "SELECT id, name, price, data, ok, doc, tags FROM t ORDER BY id",
            "SELECT * FROM t WHERE false",
            "SELEC oops",
        ],
    );
    let res = &r.results;
    assert_eq!(res.len(), 5, "{res:?}");
    assert_eq!(res[1].affected_rows, Some(2));
    let s = &res[2];
    assert_eq!(s.columns[0].type_name, "integer");
    assert_eq!(s.columns[2].kind, Kind::Number);
    assert_eq!(s.columns[3].kind, Kind::Binary);
    assert_eq!(s.columns[4].kind, Kind::Bool);
    assert_eq!(s.rows[0][1], serde_json::json!("it's"));
    assert_eq!(s.rows[0][2], serde_json::json!("12.50"));
    assert_eq!(s.rows[0][3]["hex"], serde_json::json!("00ff10"));
    assert_eq!(s.rows[0][4], serde_json::json!("t"));
    assert_eq!(s.rows[0][6], serde_json::json!("{x,y}"));
    assert!(res[3].has_rows && res[3].columns.len() == 8);
    let err = res[4].error.as_ref().unwrap();
    assert_eq!(err.code.as_deref(), Some("42601"));
    assert_eq!(err.position, Some(1));

    // Cancelling.
    let sid2 = sid.clone();
    let handle = std::thread::spawn(move || {
        block(db_run(sid2, Target::default(), vec!["SELECT pg_sleep(10)".into()], None, Some("long".into())))
    });
    std::thread::sleep(std::time::Duration::from_millis(700));
    block(db_cancel(sid.clone(), "long".into())).expect("cancel");
    let out = handle.join().unwrap().unwrap();
    assert_eq!(out.results[0].error.as_ref().and_then(|e| e.code.clone()).as_deref(), Some("57014"));

    block(db_disconnect(sid.clone())).unwrap();
    // Dropping needs every connection to the database closed first.
    let hello = block(db_connect(server("ATOMIQ_TEST_PG", Engine::Postgres).unwrap())).unwrap();
    run(&hello.session_id, None, &["DROP DATABASE dbstudio_test"]);
    block(db_disconnect(hello.session_id)).unwrap();
}

#[test]
fn sqlite_roundtrip() {
    let file = temp_path("test.sqlite");
    let cfg = ConnectConfig {
        engine: Engine::Sqlite,
        host: String::new(),
        port: 0,
        user: String::new(),
        password: String::new(),
        database: String::new(),
        ssl: SslMode::Disable,
        file: file.clone(),
        create_file: true,
        read_only: false,
        timeout_secs: 5,
    };
    let hello = block(db_connect(cfg)).expect("connect");
    let sid = hello.session_id.clone();
    let r = run(
        &sid,
        None,
        &[
            "CREATE TABLE t (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, price REAL, data BLOB)",
            "INSERT INTO t (name, price, data) VALUES ('a''b', 2.0, X'CAFE'), ('c', 1.25, NULL)",
            "SELECT id, name, price, data, 1 + 1 AS two FROM t",
            "UPDATE t SET price = 3 WHERE id = 1",
            "SELECT * FROM missing",
        ],
    );
    let res = &r.results;
    assert_eq!(res.len(), 5, "{res:?}");
    assert_eq!(res[0].affected_rows, Some(0));
    assert_eq!(res[1].affected_rows, Some(2));
    assert_eq!(res[1].last_insert_id, Some(2));
    assert_eq!(res[2].rows[0][1], serde_json::json!("a'b"));
    assert_eq!(res[2].rows[0][2], serde_json::json!("2.0"));
    assert_eq!(res[2].rows[0][3]["hex"], serde_json::json!("cafe"));
    assert_eq!(res[2].columns[4].kind, Kind::Number);
    assert_eq!(res[3].affected_rows, Some(1));
    assert!(res[4].error.as_ref().unwrap().message.contains("no such table"));

    // Missing files aren't created unless asked.
    let missing = ConnectConfig {
        file: temp_path("missing.sqlite"),
        create_file: false,
        ..server_like_sqlite()
    };
    assert!(block(db_test(missing)).is_err());
    block(db_disconnect(sid)).unwrap();
}

fn server_like_sqlite() -> ConnectConfig {
    ConnectConfig {
        engine: Engine::Sqlite,
        host: String::new(),
        port: 0,
        user: String::new(),
        password: String::new(),
        database: String::new(),
        ssl: SslMode::Disable,
        file: String::new(),
        create_file: false,
        read_only: false,
        timeout_secs: 5,
    }
}

#[test]
fn secrets_roundtrip() {
    use crate::secrets::*;
    let key = format!("test-{}", uuid::Uuid::new_v4());
    assert_eq!(secret_get(key.clone()).unwrap(), None);
    secret_set(key.clone(), "pässwörd".into()).unwrap();
    assert_eq!(secret_get(key.clone()).unwrap().as_deref(), Some("pässwörd"));
    secret_delete(key.clone()).unwrap();
    assert_eq!(secret_get(key).unwrap(), None);
}
