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
        ..Default::default()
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
        ..Default::default()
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
        ..Default::default()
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

// ---------------------------------------------------------------------------
// SSH tunnels, against a small SSH server in this process
// ---------------------------------------------------------------------------

mod ssh {
    use std::sync::Arc;

    use russh::keys::{Algorithm, HashAlg, PrivateKey};
    use russh::server::{self, Auth, ChannelOpenHandle, Msg, Session};
    use russh::Channel;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};

    use super::*;

    pub const USER: &str = "tester";
    pub const PASSWORD: &str = "tunnel-pw";

    struct Server {
        client_key: russh::keys::PublicKey,
    }

    impl server::Handler for Server {
        type Error = russh::Error;

        async fn auth_password(&mut self, user: &str, password: &str) -> Result<Auth, Self::Error> {
            Ok(if user == USER && password == PASSWORD { Auth::Accept } else { Auth::reject() })
        }

        async fn auth_publickey(&mut self, user: &str, key: server::VerifiedPublicKey<'_>) -> Result<Auth, Self::Error> {
            Ok(if user == USER && *key.public_key == self.client_key { Auth::Accept } else { Auth::reject() })
        }

        async fn channel_open_direct_tcpip(
            &mut self,
            channel: Channel<Msg>,
            host: &str,
            port: u32,
            _from: &str,
            _from_port: u32,
            reply: ChannelOpenHandle,
            _session: &mut Session,
        ) -> Result<(), Self::Error> {
            let addr = format!("{host}:{port}");
            tokio::spawn(async move {
                let Ok(mut tcp) = TcpStream::connect(addr).await else { return };
                reply.accept().await;
                let mut stream = channel.into_stream();
                let _ = tokio::io::copy_bidirectional(&mut tcp, &mut stream).await;
            });
            Ok(())
        }
    }

    /// Starts the SSH server; returns its port, host key fingerprint and a client key file it accepts.
    pub async fn start() -> (u16, String, String) {
        let host_key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
        let fingerprint = host_key.public_key().fingerprint(HashAlg::Sha256).to_string();
        let client_key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
        let key_file = temp_path("ssh-client-key");
        client_key.write_openssh_file(std::path::Path::new(&key_file), russh::keys::ssh_key::LineEnding::LF).unwrap();
        let config = Arc::new(server::Config {
            keys: vec![host_key],
            ..Default::default()
        });
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let public = client_key.public_key().clone();
        tokio::spawn(async move {
            while let Ok((socket, _)) = listener.accept().await {
                let handler = Server { client_key: public.clone() };
                let config = config.clone();
                tokio::spawn(async move {
                    if let Ok(running) = server::run_stream(config, socket, handler).await {
                        let _ = running.await;
                    }
                });
            }
        });
        (port, fingerprint, key_file)
    }

    /// A TCP server that sends back what it receives.
    pub async fn echo() -> u16 {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let mut buf = [0u8; 1024];
                    while let Ok(n) = socket.read(&mut buf).await {
                        if n == 0 || socket.write_all(&buf[..n]).await.is_err() {
                            break;
                        }
                    }
                });
            }
        });
        port
    }

    pub fn config(port: u16, auth: SshAuth) -> SshConfig {
        SshConfig {
            host: "127.0.0.1".into(),
            port,
            user: USER.into(),
            auth,
            password: PASSWORD.into(),
            key_file: String::new(),
            passphrase: String::new(),
            trust_host_key: None,
        }
    }

    pub async fn round_trip(local_port: u16) -> Vec<u8> {
        let mut s = TcpStream::connect(("127.0.0.1", local_port)).await.unwrap();
        s.write_all(b"through the tunnel").await.unwrap();
        let mut buf = vec![0u8; 18];
        s.read_exact(&mut buf).await.unwrap();
        buf
    }
}

#[test]
fn ssh_tunnel() {
    // A known_hosts of our own, so the real one isn't touched.
    let known = temp_path("known_hosts");
    std::env::set_var("ATOMIQ_KNOWN_HOSTS", &known);
    block(async {
        let (port, fingerprint, key_file) = ssh::start().await;
        let echo = ssh::echo().await;

        // An unknown host key: refused, with its fingerprint for the user to check.
        let err = crate::tunnel::open(&ssh::config(port, SshAuth::Password), "127.0.0.1", echo, 5)
            .await
            .err()
            .expect("unknown host key accepted");
        assert_eq!(err, format!("{}{fingerprint}", crate::tunnel::UNKNOWN_HOST));

        // Accepted: saved to known_hosts, and bytes flow both ways.
        let mut cfg = ssh::config(port, SshAuth::Password);
        cfg.trust_host_key = Some(fingerprint.clone());
        let t = crate::tunnel::open(&cfg, "127.0.0.1", echo, 5).await.expect("tunnel");
        assert_eq!(ssh::round_trip(t.local_port).await, b"through the tunnel");
        assert!(std::fs::read_to_string(&known).unwrap().contains("ssh-ed25519"));
        drop(t);

        // Known now; signing in with a key works too.
        let mut cfg = ssh::config(port, SshAuth::Key);
        cfg.key_file = key_file;
        let t = crate::tunnel::open(&cfg, "127.0.0.1", echo, 5).await.expect("key tunnel");
        assert_eq!(ssh::round_trip(t.local_port).await, b"through the tunnel");
        assert_eq!(ssh::round_trip(t.local_port).await, b"through the tunnel");

        // A wrong password says so.
        let mut cfg = ssh::config(port, SshAuth::Password);
        cfg.password = "nope".into();
        let err = crate::tunnel::open(&cfg, "127.0.0.1", echo, 5).await.err().expect("bad password accepted");
        assert!(err.contains("didn't accept the password"), "{err}");

        // A database through the tunnel, when a MariaDB / MySQL server is available.
        if let Some(mut db) = server("ATOMIQ_TEST_MYSQL", Engine::Mariadb) {
            db.ssh = Some(ssh::config(port, SshAuth::Password));
            let hello = db_connect(db).await.expect("connect through the tunnel");
            assert!(hello.tunneled);
            let r = db_run(
                hello.session_id.clone(),
                Target::default(),
                vec!["SELECT 41 + 1".into()],
                None,
                None,
            )
            .await
            .expect("run");
            assert_eq!(r.results[0].rows[0][0], serde_json::json!("42"));
            db_disconnect(hello.session_id).await.unwrap();
        }
    });
}

#[test]
fn mysql_reconnect() {
    let Some(cfg) = server("ATOMIQ_TEST_MYSQL", Engine::Mariadb) else { return };
    let hello = block(db_connect(cfg)).expect("connect");
    let id = &hello.session_id;
    let first = run(id, None, &["SELECT CONNECTION_ID()"]);
    let conn_id = first.results[0].rows[0][0].as_str().unwrap().to_string();

    // Something else ends the pooled connection (a server restart, an idle timeout, KILL).
    let other = block(db_connect(server("ATOMIQ_TEST_MYSQL", Engine::Mariadb).unwrap())).unwrap();
    run(&other.session_id, None, &[&format!("KILL {conn_id}")]);

    // A read runs again on a new connection instead of failing.
    let again = run(id, None, &["SELECT CONNECTION_ID()"]);
    assert!(again.results[0].error.is_none(), "{:?}", again.results[0].error);
    assert_ne!(again.results[0].rows[0][0].as_str().unwrap(), conn_id);

    // A query tab's own connection: reopened, and the tab is told its session state is gone.
    let pinned = |sql: &str| {
        block(db_run(
            id.clone(),
            Target { database: None, pin: Some("tab".into()) },
            vec![sql.into()],
            None,
            None,
        ))
        .unwrap()
    };
    let tab_conn = pinned("SELECT CONNECTION_ID()").results[0].rows[0][0].as_str().unwrap().to_string();
    run(&other.session_id, None, &[&format!("KILL {tab_conn}")]);
    std::thread::sleep(std::time::Duration::from_millis(10_500));
    let after = pinned("SELECT 1");
    assert!(after.reconnected);
    assert!(after.results[0].error.is_none());

    // Dropped while the tab isn't looking, and used again right away: that run fails, the next
    // one starts over and says so.
    let tab_conn = pinned("SELECT CONNECTION_ID()").results[0].rows[0][0].as_str().unwrap().to_string();
    run(&other.session_id, None, &[&format!("KILL {tab_conn}")]);
    let failed = pinned("SELECT 1");
    assert!(failed.results[0].error.is_some() && !failed.reconnected);
    let next = pinned("SELECT 1");
    assert!(next.reconnected && next.results[0].error.is_none());
    assert!(!pinned("SELECT 1").reconnected);

    block(db_disconnect(other.session_id)).unwrap();
    block(db_disconnect(hello.session_id)).unwrap();
}

#[test]
fn dbeaver_credentials() {
    use cbc::cipher::{block_padding::Pkcs7, BlockEncryptMut, KeyIvInit};
    // Encrypted the way DBeaver writes credentials-config.json.
    let key: [u8; 16] = [
        0xba, 0xbb, 0x4a, 0x9f, 0x77, 0x4a, 0xb8, 0x53, 0xc9, 0x6c, 0x2d, 0x65, 0x3d, 0xfe, 0x54, 0x4a,
    ];
    let iv = [7u8; 16];
    let plain = br##"{"mysql8-1":{"#connection":{"user":"app","password":"s3cret"}}}"##;
    let mut buf = vec![0u8; plain.len() + 16];
    buf[..plain.len()].copy_from_slice(plain);
    let body = cbc::Encryptor::<aes::Aes128>::new(&key.into(), &iv.into())
        .encrypt_padded_mut::<Pkcs7>(&mut buf, plain.len())
        .unwrap();
    let file = [iv.as_slice(), body].concat();
    let json = crate::conn_import::decrypt_dbeaver(&file).unwrap();
    assert_eq!(json.as_bytes(), plain);
    assert!(crate::conn_import::decrypt_dbeaver(&file[..20]).is_err());

    // A chosen data-sources.json picks up the credentials next to it.
    let dir = std::path::PathBuf::from(temp_path("dbeaver-import"));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("data-sources.json"), b"\xEF\xBB\xBF{\"connections\":{}}").unwrap();
    std::fs::write(dir.join("credentials-config.json"), &file).unwrap();
    let chosen = dir.join("data-sources.json").display().to_string();
    let source = block(crate::conn_import::import_source("dbeaver".into(), Some(chosen))).unwrap().unwrap();
    let json = serde_json::to_value(&source).unwrap();
    assert_eq!(json["texts"][0], "{\"connections\":{}}");
    assert_eq!(json["credentials"].as_str().unwrap().as_bytes(), plain);
    std::fs::remove_dir_all(&dir).unwrap();

    let missing = block(crate::conn_import::import_source("pgpass".into(), Some("Z:\\nope\\pgpass.conf".into())));
    assert!(missing.err().unwrap().contains("Couldn't read"));
}

#[test]
fn duckdb_roundtrip() {
    let file = temp_path("test.duckdb");
    let _ = std::fs::remove_file(format!("{file}.wal"));
    let cfg = ConnectConfig {
        engine: Engine::Duckdb,
        file: file.clone(),
        create_file: true,
        timeout_secs: 5,
        ..Default::default()
    };
    let hello = block(db_connect(cfg.clone())).expect("connect");
    assert_eq!(hello.database.as_deref(), Some("test"));
    assert!(hello.server_version.starts_with(|c: char| c.is_ascii_digit()), "{}", hello.server_version);
    let sid = hello.session_id.clone();
    let r = run(
        &sid,
        None,
        &[
            "CREATE TABLE t (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, price DECIMAL(10,2), data BLOB, ts TIMESTAMP, tags VARCHAR[], ok BOOLEAN)",
            "INSERT INTO t VALUES (1, 'a''b', 2.5, '\\xCA\\xFE'::BLOB, TIMESTAMP '2024-05-01 10:20:30', ['x', 'y'], true), (2, 'c', NULL, NULL, NULL, NULL, false)",
            "SELECT id, name, price, data, ts, tags, ok, 1 + 1 AS two FROM t ORDER BY id",
            "UPDATE t SET price = 3 WHERE id = 2",
            "SELECT * FROM range(5000)",
            "SELECT * FROM missing",
        ],
    );
    let res = &r.results;
    assert_eq!(res.len(), 6, "{res:?}");
    assert!(res[0].error.is_none() && !res[0].has_rows, "{:?}", res[0]);
    assert_eq!(res[1].affected_rows, Some(2));
    let row = &res[2].rows[0];
    assert_eq!(row[1], serde_json::json!("a'b"));
    assert_eq!(row[2], serde_json::json!("2.50"));
    assert_eq!(row[3]["hex"], serde_json::json!("cafe"));
    assert_eq!(row[4], serde_json::json!("2024-05-01 10:20:30"));
    assert_eq!(row[5], serde_json::json!("[x, y]"));
    assert_eq!(res[2].rows[1][5], serde_json::Value::Null);
    assert_eq!(res[2].columns[2].kind, Kind::Number);
    assert_eq!(res[2].columns[4].kind, Kind::Date);
    assert_eq!(res[2].columns[6].kind, Kind::Bool);
    assert_eq!(res[2].rows[1][2], serde_json::Value::Null);
    assert_eq!(res[3].affected_rows, Some(1));
    assert!(res[5].error.as_ref().unwrap().message.contains("missing"));
    assert_eq!(res[5].error.as_ref().unwrap().code.as_deref(), Some("Catalog"));
    assert_eq!(res[4].row_count, 5000);
    assert_eq!(res[4].rows.len(), 1000);
    assert!(res[4].truncated);

    // A second session on the same file shares the open instance.
    let other = block(db_connect(cfg)).expect("second connect");
    let seen = run(&other.session_id, None, &["SELECT count(*) FROM t"]);
    assert_eq!(seen.results[0].rows[0][0], serde_json::json!("2"));

    // Transactions stay open in a pinned tab, and an attached file is another database.
    let attached = temp_path("other.duckdb");
    let pinned = |sql: &str| {
        block(db_run(
            sid.clone(),
            Target { database: None, pin: Some("tab".into()) },
            vec![sql.into()],
            None,
            None,
        ))
        .unwrap()
    };
    assert!(pinned("BEGIN TRANSACTION").in_transaction);
    assert!(!pinned("ROLLBACK").in_transaction);
    let att = pinned(&format!("ATTACH '{}' AS other", attached.replace('\'', "''")));
    assert!(att.results[0].error.is_none(), "{:?}", att.results[0]);
    let used = pinned("USE other");
    assert_eq!(used.database.as_deref(), Some("other"));
    let back = block(db_run(
        sid.clone(),
        Target { database: Some("test".into()), pin: Some("tab".into()) },
        vec!["SELECT current_database()".into()],
        None,
        None,
    ))
    .unwrap();
    assert_eq!(back.results[0].rows[0][0], serde_json::json!("test"));

    block(db_disconnect(other.session_id)).unwrap();
    block(db_disconnect(sid)).unwrap();
    // Once every session is closed, the file can be opened again from scratch.
    assert!(block(db_test(ConnectConfig {
        engine: Engine::Duckdb,
        file,
        read_only: true,
        ..Default::default()
    }))
    .is_ok());
}

/// Writes a small demo database for trying DuckDB in the app: `ATOMIQ_DUCKDB_DEMO=path`.
#[test]
#[ignore]
fn duckdb_demo() {
    let Ok(file) = std::env::var("ATOMIQ_DUCKDB_DEMO") else { return };
    let _ = std::fs::remove_file(&file);
    let h = block(db_connect(ConnectConfig { engine: Engine::Duckdb, file, create_file: true, ..Default::default() })).unwrap();
    let r = run(&h.session_id, None, &[
        "CREATE SEQUENCE customers_id_seq",
        "CREATE TABLE customers (id BIGINT PRIMARY KEY DEFAULT nextval('customers_id_seq'), name VARCHAR NOT NULL, country VARCHAR, tags VARCHAR[], joined DATE)",
        "CREATE TABLE orders (id BIGINT PRIMARY KEY, customer_id BIGINT REFERENCES customers(id), total DECIMAL(10,2), placed_at TIMESTAMP, meta STRUCT(channel VARCHAR, coupon VARCHAR))",
        "CREATE INDEX orders_customer ON orders (customer_id)",
        "COMMENT ON TABLE customers IS 'People who bought something'",
        "INSERT INTO customers (name, country, tags, joined) SELECT 'Customer ' || i, ['NL','DE','FR','US'][1 + i % 4], ['vip'], DATE '2024-01-01' + i::INTEGER FROM range(200) t(i)",
        "INSERT INTO orders SELECT i, 1 + i % 200, round(random() * 500, 2), TIMESTAMP '2024-03-01 09:00:00' + INTERVAL (i) HOUR, {'channel': 'web', 'coupon': NULL} FROM range(5000) t(i)",
        "CREATE VIEW revenue_by_country AS SELECT c.country, count(*) AS orders, sum(o.total) AS revenue FROM orders o JOIN customers c ON c.id = o.customer_id GROUP BY ALL",
        "CHECKPOINT",
    ]);
    for x in &r.results { assert!(x.error.is_none(), "{:?}", x.error); }
    block(db_disconnect(h.session_id)).unwrap();
}
