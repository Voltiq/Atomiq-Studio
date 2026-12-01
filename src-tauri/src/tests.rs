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

    // Reading stops at the limit (the server stops sending), unless every row is asked for; the
    // limit doesn't stay on the connection.
    let seq = |max_rows: usize, read_all: bool| {
        block(db_run(
            sid.clone(),
            Target {
                database: Some(db.into()),
                pin: None,
            },
            vec!["SELECT seq FROM seq_1_to_2500".into()],
            Some(RunOptions {
                max_rows,
                read_all,
                ..Default::default()
            }),
            None,
        ))
    };
    // seq_1_to_2500 is MariaDB's; MySQL has no sequence tables.
    if let Ok(many) = seq(100, false) {
        if many.results[0].error.is_none() {
            assert_eq!(many.results[0].rows.len(), 100);
            assert!(many.results[0].truncated);
            assert_eq!(many.results[0].row_count, 100);
            let all = seq(100, true).unwrap();
            assert_eq!((all.results[0].rows.len(), all.results[0].row_count), (100, 2500));
            let more = seq(5000, false).unwrap();
            assert_eq!((more.results[0].rows.len(), more.results[0].truncated), (2500, false));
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
    // CREATE changes no rows, so it reports no count rather than "0 rows affected".
    assert_eq!(res[0].affected_rows, None);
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
// SSH tunnels, against small SSH servers and an SSH agent in this process, and against real
// OpenSSH servers when ATOMIQ_TEST_SSH is set (CI starts them in Docker)
// ---------------------------------------------------------------------------

mod ssh {
    use std::sync::Arc;

    use russh::keys::agent::client::AgentClient;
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

    /// A client key, and the file it's written to.
    pub fn client_key() -> (PrivateKey, String) {
        let key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
        let file = temp_path("ssh-client-key");
        key.write_openssh_file(std::path::Path::new(&file), russh::keys::ssh_key::LineEnding::LF).unwrap();
        (key, file)
    }

    /// Starts an SSH server that accepts `client`; returns its port and host key fingerprint.
    pub async fn start(client: &PrivateKey) -> (u16, String) {
        let host_key = PrivateKey::random(&mut rand::rng(), Algorithm::Ed25519).unwrap();
        let fingerprint = host_key.public_key().fingerprint(HashAlg::Sha256).to_string();
        let config = Arc::new(server::Config {
            keys: vec![host_key],
            ..Default::default()
        });
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let public = client.public_key().clone();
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
        (port, fingerprint)
    }

    /// Starts an SSH agent holding `key`; returns what SSH_AUTH_SOCK should name (a named pipe on
    /// Windows, a socket elsewhere).
    pub async fn agent(key: &PrivateKey, name: &str) -> String {
        use russh::keys::agent::server::serve;
        #[cfg(windows)]
        let path = {
            use tokio::net::windows::named_pipe::ServerOptions;
            let name = format!(r"\\.\pipe\atomiq-test-agent-{}-{name}", std::process::id());
            let first = ServerOptions::new().first_pipe_instance(true).create(&name).unwrap();
            let next_name = name.clone();
            let incoming = futures_util::stream::unfold(first, move |pipe| {
                let name = next_name.clone();
                async move {
                    pipe.connect().await.ok()?;
                    let next = ServerOptions::new().create(&name).ok()?;
                    Some((Ok::<_, std::io::Error>(pipe), next))
                }
            });
            tokio::spawn(serve(Box::pin(incoming), ()));
            name
        };
        #[cfg(unix)]
        let path = {
            let path = temp_path(&format!("ssh-agent-{name}.sock"));
            let listener = tokio::net::UnixListener::bind(&path).unwrap();
            let incoming = futures_util::stream::unfold(listener, |l| async move {
                let next = l.accept().await.map(|(s, _)| s);
                Some((next, l))
            });
            tokio::spawn(serve(Box::pin(incoming), ()));
            path
        };
        #[cfg(windows)]
        let mut client = AgentClient::connect_named_pipe(&path).await.unwrap();
        #[cfg(unix)]
        let mut client = AgentClient::connect_uds(&path).await.unwrap();
        client.add_identity(key, &[]).await.unwrap();
        path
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
            jump: String::new(),
            trust_host_keys: Vec::new(),
        }
    }

    pub async fn round_trip(local_port: u16) -> Vec<u8> {
        let mut s = TcpStream::connect(("127.0.0.1", local_port)).await.unwrap();
        s.write_all(b"through the tunnel").await.unwrap();
        let mut buf = vec![0u8; 18];
        s.read_exact(&mut buf).await.unwrap();
        buf
    }

    /// The fingerprint and host of an unknown host key error.
    pub fn unknown_host(err: &str) -> (String, String) {
        let rest = err.strip_prefix(crate::tunnel::UNKNOWN_HOST).unwrap_or_else(|| panic!("not an unknown host: {err}"));
        let (fp, host) = rest.split_once(' ').unwrap();
        (fp.to_string(), host.to_string())
    }

    /// Opens the tunnel, accepting each unknown host key it meets; returns the hosts it asked about.
    pub async fn open_trusting(cfg: &mut SshConfig, target: &str, port: u16) -> (crate::tunnel::Tunnel, Vec<String>) {
        let mut asked = Vec::new();
        loop {
            match crate::tunnel::open(cfg, target, port, 10).await {
                Ok(t) => return (t, asked),
                Err(e) => {
                    let (fp, host) = unknown_host(&e);
                    assert!(asked.len() < 3, "asked again: {e}");
                    asked.push(host);
                    cfg.trust_host_keys.push(fp);
                }
            }
        }
    }

    /// Selects 41 + 1 on the MariaDB / MySQL server through `ssh`.
    pub async fn query_through(mut db: ConnectConfig, ssh: SshConfig) {
        db.ssh = Some(ssh);
        let hello = db_connect(db).await.expect("connect through the tunnel");
        assert!(hello.tunneled);
        let r = db_run(hello.session_id.clone(), Target::default(), vec!["SELECT 41 + 1".into()], None, None)
            .await
            .expect("run");
        assert_eq!(r.results[0].rows[0][0], serde_json::json!("42"));
        db_disconnect(hello.session_id).await.unwrap();
    }
}

#[test]
fn ssh_tunnel() {
    // A known_hosts of our own, so the real one isn't touched.
    let known = temp_path("known_hosts");
    std::env::set_var("ATOMIQ_KNOWN_HOSTS", &known);
    block(async {
        let (client, key_file) = ssh::client_key();
        let (port, fingerprint) = ssh::start(&client).await;
        let echo = ssh::echo().await;

        // An unknown host key: refused, with its fingerprint and host for the user to check.
        let err = crate::tunnel::open(&ssh::config(port, SshAuth::Password), "127.0.0.1", echo, 5)
            .await
            .err()
            .expect("unknown host key accepted");
        assert_eq!(err, format!("{}{fingerprint} 127.0.0.1:{port}", crate::tunnel::UNKNOWN_HOST));

        // Accepted: saved to known_hosts, and bytes flow both ways.
        let mut cfg = ssh::config(port, SshAuth::Password);
        cfg.trust_host_keys = vec![fingerprint.clone()];
        let t = crate::tunnel::open(&cfg, "127.0.0.1", echo, 5).await.expect("tunnel");
        assert_eq!(ssh::round_trip(t.local_port).await, b"through the tunnel");
        assert!(std::fs::read_to_string(&known).unwrap().contains("ssh-ed25519"));
        drop(t);

        // Known now; signing in with a key works too.
        let mut cfg = ssh::config(port, SshAuth::Key);
        cfg.key_file = key_file.clone();
        let t = crate::tunnel::open(&cfg, "127.0.0.1", echo, 5).await.expect("key tunnel");
        assert_eq!(ssh::round_trip(t.local_port).await, b"through the tunnel");
        assert_eq!(ssh::round_trip(t.local_port).await, b"through the tunnel");
        drop(t);

        // A wrong password says so.
        let mut cfg = ssh::config(port, SshAuth::Password);
        cfg.password = "nope".into();
        let err = crate::tunnel::open(&cfg, "127.0.0.1", echo, 5).await.err().expect("bad password accepted");
        assert!(err.contains("didn't accept the password"), "{err}");

        // Through a jump host: its key is asked about first, then the server's is already known.
        let (jump_port, jump_fingerprint) = ssh::start(&client).await;
        let mut cfg = ssh::config(port, SshAuth::Key);
        cfg.key_file = key_file.clone();
        cfg.jump = format!("{}@127.0.0.1:{jump_port}", ssh::USER);
        let err = crate::tunnel::open(&cfg, "127.0.0.1", echo, 5).await.err().expect("unknown jump host accepted");
        assert_eq!(ssh::unknown_host(&err), (jump_fingerprint, format!("127.0.0.1:{jump_port}")));
        let (t, asked) = ssh::open_trusting(&mut cfg, "127.0.0.1", echo).await;
        assert_eq!(asked, [format!("127.0.0.1:{jump_port}")]);
        assert_eq!(ssh::round_trip(t.local_port).await, b"through the tunnel");
        drop(t);
        // The jump host's user defaults to the tunnel's, and a wrong password names the jump host.
        cfg.auth = SshAuth::Password;
        cfg.jump = format!("127.0.0.1:{jump_port}");
        let t = crate::tunnel::open(&cfg, "127.0.0.1", echo, 5).await.expect("jump with password");
        assert_eq!(ssh::round_trip(t.local_port).await, b"through the tunnel");
        drop(t);
        cfg.password = "nope".into();
        let err = crate::tunnel::open(&cfg, "127.0.0.1", echo, 5).await.err().expect("bad password accepted");
        assert!(err.contains(&format!("{}@127.0.0.1", ssh::USER)), "{err}");
        cfg.jump = "tester@".into();
        let err = crate::tunnel::open(&cfg, "127.0.0.1", echo, 5).await.err().expect("bad jump accepted");
        assert!(err.contains("should look like user@host:port"), "{err}");

        // The real servers below use the agent the job started; the one here comes after them.
        real_servers().await;

        // Keys from an SSH agent, alone and through the jump host.
        let saved = std::env::var_os("SSH_AUTH_SOCK");
        std::env::set_var("SSH_AUTH_SOCK", ssh::agent(&client, "1").await);
        let mut cfg = ssh::config(port, SshAuth::Agent);
        let t = crate::tunnel::open(&cfg, "127.0.0.1", echo, 5).await.expect("agent tunnel");
        assert_eq!(ssh::round_trip(t.local_port).await, b"through the tunnel");
        drop(t);
        cfg.jump = format!("127.0.0.1:{jump_port}");
        cfg.trust_host_keys.clear();
        let t = crate::tunnel::open(&cfg, "127.0.0.1", echo, 5).await.expect("agent through the jump host");
        assert_eq!(ssh::round_trip(t.local_port).await, b"through the tunnel");
        drop(t);
        // An agent without the key the server wants.
        let (other, _) = ssh::client_key();
        std::env::set_var("SSH_AUTH_SOCK", ssh::agent(&other, "2").await);
        cfg.jump.clear();
        let err = crate::tunnel::open(&cfg, "127.0.0.1", echo, 5).await.err();
        match saved {
            Some(v) => std::env::set_var("SSH_AUTH_SOCK", v),
            None => std::env::remove_var("SSH_AUTH_SOCK"),
        }
        let err = err.expect("agent without the key accepted");
        assert!(err.contains("didn't accept any of the SSH agent's keys"), "{err}");

        // A database through the tunnel, when a MariaDB / MySQL server is available.
        if let Some(db) = server("ATOMIQ_TEST_MYSQL", Engine::Mariadb) {
            ssh::query_through(db, ssh::config(port, SshAuth::Password)).await;
        }
    });
}

/// Real OpenSSH servers: ATOMIQ_TEST_SSH is `user:password@host:port`, ATOMIQ_TEST_SSH_JUMP a second
/// server as `host:port` (same account), ATOMIQ_TEST_SSH_KEY a key both accept, and SSH_AUTH_SOCK an
/// agent holding it. The tunnels go to the MariaDB / MySQL server of ATOMIQ_TEST_MYSQL.
async fn real_servers() {
    let Ok(spec) = std::env::var("ATOMIQ_TEST_SSH") else {
        eprintln!("skipped: ATOMIQ_TEST_SSH not set");
        return;
    };
    let db = server("ATOMIQ_TEST_MYSQL", Engine::Mariadb).expect("ATOMIQ_TEST_SSH needs ATOMIQ_TEST_MYSQL");
    let (auth, addr) = spec.rsplit_once('@').unwrap();
    let (user, password) = auth.split_once(':').unwrap();
    let (host, port) = addr.rsplit_once(':').unwrap();
    let base = SshConfig {
        host: host.into(),
        port: port.parse().unwrap(),
        user: user.into(),
        auth: SshAuth::Password,
        password: password.into(),
        key_file: String::new(),
        passphrase: String::new(),
        jump: String::new(),
        trust_host_keys: Vec::new(),
    };

    // Password: the host key is asked about once, then the database answers through the tunnel.
    let mut cfg = base.clone();
    let (t, asked) = ssh::open_trusting(&mut cfg, &db.host, db.port).await;
    assert_eq!(asked, [addr.to_string()]);
    drop(t);
    ssh::query_through(db.clone(), cfg).await;

    let key = std::env::var("ATOMIQ_TEST_SSH_KEY").ok();
    if let Some(key) = &key {
        ssh::query_through(db.clone(), SshConfig { auth: SshAuth::Key, key_file: key.clone(), ..base.clone() }).await;
    }
    if std::env::var_os("SSH_AUTH_SOCK").is_some() {
        ssh::query_through(db.clone(), SshConfig { auth: SshAuth::Agent, ..base.clone() }).await;
    }
    if let Ok(jump) = std::env::var("ATOMIQ_TEST_SSH_JUMP") {
        let mut cfg = SshConfig { jump: jump.clone(), ..base.clone() };
        let (t, asked) = ssh::open_trusting(&mut cfg, &db.host, db.port).await;
        assert_eq!(asked, [jump.clone()]);
        drop(t);
        ssh::query_through(db.clone(), cfg).await;
        if let Some(key) = &key {
            let cfg = SshConfig { auth: SshAuth::Key, key_file: key.clone(), jump: jump.clone(), ..base.clone() };
            ssh::query_through(db.clone(), cfg).await;
        }
        if std::env::var_os("SSH_AUTH_SOCK").is_some() {
            ssh::query_through(db.clone(), SshConfig { auth: SshAuth::Agent, jump, ..base.clone() }).await;
        }
    }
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
    assert_eq!(res[4].row_count, 1000);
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

/// SQL Server: ATOMIQ_TEST_MSSQL is "user:password@host:port", or "windows@host:port" to sign in as
/// the Windows user. Creates and drops a database of its own.
#[test]
fn mssql_roundtrip() {
    let Ok(spec) = std::env::var("ATOMIQ_TEST_MSSQL") else { return };
    let cfg = match spec.strip_prefix("windows@") {
        Some(addr) => {
            let (host, port) = addr.rsplit_once(':').expect("host:port");
            ConnectConfig {
                engine: Engine::Mssql,
                host: host.into(),
                port: port.parse().unwrap(),
                windows_auth: true,
                ssl: SslMode::Prefer,
                timeout_secs: 5,
                ..Default::default()
            }
        }
        None => server("ATOMIQ_TEST_MSSQL", Engine::Mssql).expect("ATOMIQ_TEST_MSSQL"),
    };
    let hello = block(db_connect(cfg.clone())).expect("connect");
    assert!(hello.server_version.starts_with(|c: char| c.is_ascii_digit()), "{}", hello.server_version);
    assert!(hello.encrypted);
    let sid = hello.session_id.clone();
    let r = run(&sid, None, &["SELECT SERVERPROPERTY('ProductMajorVersion') AS v, SQL_VARIANT_PROPERTY(CAST(1.5 AS sql_variant), 'BaseType') AS t, CAST(N'x' AS sql_variant) AS s, CAST(12.345 AS sql_variant) AS n"]);
    let row = &r.results[0].rows[0];
    assert!(row[0].as_str().is_some_and(|v| v.parse::<u32>().is_ok()), "{row:?}");
    assert_eq!(row[1], serde_json::json!("numeric"));
    assert_eq!(row[2], serde_json::json!("x"));
    assert_eq!(row[3], serde_json::json!("12.345"));
    let db = "atomiq_test";
    run(&sid, Some("master"), &[&format!("IF DB_ID('{db}') IS NOT NULL BEGIN ALTER DATABASE [{db}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [{db}] END"), &format!("CREATE DATABASE [{db}]")]);

    let r = run(
        &sid,
        Some(db),
        &[
            "CREATE TABLE t (id int IDENTITY(1,1) PRIMARY KEY, name nvarchar(50) NOT NULL, price decimal(10,2), data varbinary(10), at datetime2, d date, ok bit, g uniqueidentifier, m money, f float)",
            "INSERT INTO t (name, price, data, at, d, ok, g, m, f) VALUES (N'a''b €', 2.5, 0xCAFE, '2024-05-01 10:20:30.1234567', '2024-05-01', 1, '6F9619FF-8B86-D011-B42D-00C04FC964FF', 12.34, 0.5), (N'c', NULL, NULL, NULL, NULL, 0, NULL, NULL, NULL)",
            "SELECT * FROM t ORDER BY id",
            "UPDATE t SET price = 3 WHERE id = 2",
            "SELECT DB_NAME() AS db",
            "SELECT * FROM missing",
        ],
    );
    let res = &r.results;
    assert!(res[0].error.is_none(), "{:?}", res[0].error);
    assert_eq!(res[1].affected_rows, Some(2), "{:?}", res[1].error);
    let sel = &res[2];
    let names: Vec<&str> = sel.columns.iter().map(|c| c.name.as_str()).collect();
    assert_eq!(names, ["id", "name", "price", "data", "at", "d", "ok", "g", "m", "f"]);
    let row = &sel.rows[0];
    assert_eq!(row[0], serde_json::json!("1"));
    assert_eq!(row[1], serde_json::json!("a'b €"));
    assert_eq!(row[2], serde_json::json!("2.50"));
    assert_eq!(row[3]["hex"], serde_json::json!("cafe"));
    assert_eq!(row[4], serde_json::json!("2024-05-01 10:20:30.1234567"));
    assert_eq!(row[5], serde_json::json!("2024-05-01"));
    assert_eq!(row[6], serde_json::json!("1"));
    assert_eq!(row[7], serde_json::json!("6F9619FF-8B86-D011-B42D-00C04FC964FF"));
    assert_eq!(row[9], serde_json::json!("0.5"));
    assert_eq!(sel.rows[1][2], serde_json::Value::Null);
    assert_eq!(res[3].affected_rows, Some(1));
    assert_eq!(res[4].rows[0][0], serde_json::json!(db));
    let err = res[5].error.as_ref().expect("error");
    assert!(err.message.contains("missing"), "{}", err.message);
    assert_eq!(err.code.as_deref(), Some("208"));

    // A query tab keeps its transaction between runs.
    let pinned = |sql: &[&str]| {
        block(db_run(
            sid.clone(),
            Target { database: Some(db.into()), pin: Some("tab".into()) },
            sql.iter().map(|s| s.to_string()).collect(),
            None,
            None,
        ))
        .expect("run")
    };
    let r = pinned(&["BEGIN TRANSACTION", "DELETE FROM t"]);
    assert!(r.in_transaction);
    assert_eq!(r.results[1].affected_rows, Some(2));
    let r = pinned(&["ROLLBACK", "SELECT COUNT(*) FROM t"]);
    assert!(!r.in_transaction);
    assert_eq!(r.results[1].rows[0][0], serde_json::json!("2"));
    block(db_release(sid.clone(), "tab".into())).unwrap();

    // Stop ends the statement by closing its connection; the next run opens a new one.
    let (sid2, db2) = (sid.clone(), db.to_string());
    let slow = std::thread::spawn(move || {
        block(db_run(
            sid2,
            Target { database: Some(db2), pin: Some("slow".into()) },
            vec!["WAITFOR DELAY '00:00:20'".into()],
            None,
            Some("q-slow".into()),
        ))
    });
    std::thread::sleep(std::time::Duration::from_millis(800));
    block(db_cancel(sid.clone(), "q-slow".into())).expect("cancel");
    let stopped = slow.join().unwrap().expect("run");
    let err = stopped.results[0].error.as_ref().expect("stopped");
    assert!(err.message.starts_with("Stopped."), "{}", err.message);
    let again = block(db_run(
        sid.clone(),
        Target { database: Some(db.into()), pin: Some("slow".into()) },
        vec!["SELECT 1".into()],
        None,
        None,
    ))
    .expect("run after stop");
    assert!(again.results[0].error.is_none(), "{:?}", again.results[0].error);
    assert!(again.reconnected);

    // Procedures can return several result sets.
    let r = run(&sid, Some(db), &["SELECT 1 AS a; SELECT 2 AS b, 3 AS c"]);
    assert_eq!(r.results.len(), 2);
    assert_eq!(r.results[1].columns.len(), 2);

    let path = temp_path("mssql.sql");
    let summary = block(db_export(
        sid.clone(),
        Target { database: Some(db.into()), pin: None },
        "SELECT * FROM t ORDER BY id".into(),
        ExportOptions {
            format: Format::Sql,
            path: path.clone(),
            table: "[t]".into(),
            ..serde_json::from_value(serde_json::json!({ "format": "sql", "path": path })).unwrap()
        },
        None,
    ))
    .expect("export");
    assert_eq!(summary_rows(&summary), 2);
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(text.contains("N'a''b €'") && text.contains("0xcafe"), "{text}");

    run(&sid, Some("master"), &[&format!("ALTER DATABASE [{db}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE"), &format!("DROP DATABASE [{db}]")]);
    block(db_disconnect(sid)).unwrap();
}

/// Fills a SQL Server database called "atomiq_demo" with sample tables to try the app on:
/// ATOMIQ_MSSQL_DEMO=windows@localhost:1433 cargo test --lib mssql_demo -- --ignored
#[test]
#[ignore]
fn mssql_demo() {
    let Ok(spec) = std::env::var("ATOMIQ_MSSQL_DEMO") else { return };
    let cfg = match spec.strip_prefix("windows@") {
        Some(addr) => {
            let (host, port) = addr.rsplit_once(':').expect("host:port");
            ConnectConfig {
                engine: Engine::Mssql,
                host: host.into(),
                port: port.parse().unwrap(),
                windows_auth: true,
                timeout_secs: 5,
                ..Default::default()
            }
        }
        None => {
            std::env::set_var("ATOMIQ_TEST_MSSQL", &spec);
            server("ATOMIQ_TEST_MSSQL", Engine::Mssql).expect("user:password@host:port")
        }
    };
    let sid = block(db_connect(cfg)).expect("connect").session_id;
    run(&sid, Some("master"), &[
        "IF DB_ID('atomiq_demo') IS NOT NULL BEGIN ALTER DATABASE [atomiq_demo] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [atomiq_demo] END",
        "CREATE DATABASE [atomiq_demo]",
    ]);
    let r = run(&sid, Some("atomiq_demo"), &[
        "CREATE SCHEMA sales",
        "CREATE TABLE dbo.customers (id int IDENTITY(1,1) CONSTRAINT PK_customers PRIMARY KEY, name nvarchar(100) NOT NULL, email varchar(200) NULL CONSTRAINT UQ_customers_email UNIQUE, country char(2) NOT NULL DEFAULT 'DE', created datetime2(0) NOT NULL DEFAULT SYSDATETIME())",
        "CREATE TABLE sales.orders (id int IDENTITY(1000,1) PRIMARY KEY, customer_id int NOT NULL CONSTRAINT FK_orders_customers REFERENCES dbo.customers(id) ON DELETE CASCADE, total decimal(10,2) NOT NULL DEFAULT ((0)), status varchar(20) NOT NULL DEFAULT 'new', placed datetimeoffset NOT NULL DEFAULT SYSDATETIMEOFFSET(), ref uniqueidentifier NOT NULL DEFAULT NEWID(), receipt varbinary(max) NULL, net AS (total / 1.19))",
        "CREATE INDEX IX_orders_status ON sales.orders (status, placed)",
        "CREATE TABLE dbo.audit_log (at datetime NOT NULL DEFAULT GETDATE(), who sysname NOT NULL DEFAULT SUSER_SNAME(), what nvarchar(max) NULL, flag bit NULL)",
        "EXEC sp_addextendedproperty N'MS_Description', N'People who buy things', N'SCHEMA', N'dbo', N'TABLE', N'customers'",
        "EXEC sp_addextendedproperty N'MS_Description', N'ISO country code', N'SCHEMA', N'dbo', N'TABLE', N'customers', N'COLUMN', N'country'",
        "INSERT INTO dbo.customers (name, email, country) SELECT TOP (250) CONCAT(N'Kunde ', ROW_NUMBER() OVER (ORDER BY (SELECT NULL)), N' – Müller'), CONCAT('c', ROW_NUMBER() OVER (ORDER BY (SELECT NULL)), '@example.com'), CASE ABS(CHECKSUM(NEWID())) % 3 WHEN 0 THEN 'DE' WHEN 1 THEN 'AT' ELSE 'CH' END FROM sys.all_objects",
        "INSERT INTO sales.orders (customer_id, total, status, receipt) SELECT TOP (2000) 1 + ABS(CHECKSUM(NEWID())) % 250, CAST(ABS(CHECKSUM(NEWID())) % 50000 / 100.0 AS decimal(10,2)), CASE ABS(CHECKSUM(NEWID())) % 3 WHEN 0 THEN 'new' WHEN 1 THEN 'paid' ELSE 'shipped' END, CASE WHEN ABS(CHECKSUM(NEWID())) % 5 = 0 THEN 0xCAFEBABE END FROM sys.all_objects a CROSS JOIN sys.all_objects b",
        "INSERT INTO dbo.audit_log (what, flag) VALUES (N'Demo created', 1), (NULL, NULL)",
        "CREATE VIEW sales.big_orders AS SELECT o.id, c.name, o.total FROM sales.orders o JOIN dbo.customers c ON c.id = o.customer_id WHERE o.total > 400",
        "CREATE PROCEDURE dbo.top_customers @n int = 5 AS BEGIN SET NOCOUNT ON; SELECT TOP (@n) c.name, SUM(o.total) AS spent FROM dbo.customers c JOIN sales.orders o ON o.customer_id = c.id GROUP BY c.name ORDER BY spent DESC; END",
        "CREATE FUNCTION dbo.order_count (@customer int) RETURNS int AS BEGIN RETURN (SELECT COUNT(*) FROM sales.orders WHERE customer_id = @customer); END",
        "CREATE FUNCTION sales.orders_of (@customer int) RETURNS TABLE AS RETURN (SELECT id, total, status FROM sales.orders WHERE customer_id = @customer)",
        "CREATE TRIGGER sales.orders_status_audit ON sales.orders AFTER UPDATE AS BEGIN SET NOCOUNT ON; IF UPDATE(status) INSERT INTO dbo.audit_log (what) SELECT CONCAT(N'order ', i.id, N' is now ', i.status) FROM inserted i; END",
        "CREATE SEQUENCE dbo.invoice_number AS bigint START WITH 10000 INCREMENT BY 1",
        "CREATE TYPE dbo.email_address FROM varchar(190) NOT NULL",
        "CREATE TYPE dbo.order_lines AS TABLE (product nvarchar(50) NOT NULL, quantity int NOT NULL, price decimal(10,2) NULL)",
    ]);
    for x in &r.results {
        assert!(x.error.is_none(), "statement {}: {:?}", x.index, x.error);
    }
    block(db_disconnect(sid)).unwrap();
}
