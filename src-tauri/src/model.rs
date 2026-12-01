//! Types shared by every database engine and the frontend.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value as Json};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    Mariadb,
    Mysql,
    Postgres,
    #[default]
    Sqlite,
    Duckdb,
    Mssql,
}

/// Engines that share a wire protocol and SQL dialect.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Family {
    Mysql,
    Postgres,
    Sqlite,
    Duckdb,
    Mssql,
}

impl Engine {
    pub fn family(self) -> Family {
        match self {
            Engine::Mariadb | Engine::Mysql => Family::Mysql,
            Engine::Postgres => Family::Postgres,
            Engine::Sqlite => Family::Sqlite,
            Engine::Duckdb => Family::Duckdb,
            Engine::Mssql => Family::Mssql,
        }
    }
}

/// Mirrors libpq's modes: "prefer" and "require" encrypt without checking
/// the certificate, "verify-full" also checks the certificate and host name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum SslMode {
    Disable,
    #[default]
    Prefer,
    Require,
    VerifyFull,
}

fn default_ssl() -> SslMode {
    SslMode::Prefer
}

fn default_timeout() -> u64 {
    10
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ConnectConfig {
    pub engine: Engine,
    #[serde(default)]
    pub host: String,
    #[serde(default)]
    pub port: u16,
    #[serde(default)]
    pub user: String,
    #[serde(default)]
    pub password: String,
    /// Database to open first. Empty means the server default.
    #[serde(default)]
    pub database: String,
    #[serde(default = "default_ssl")]
    pub ssl: SslMode,
    /// CA certificate file (PEM or DER) to check the server against.
    #[serde(default)]
    pub ssl_ca: String,
    /// Client certificate: a .p12 / .pfx bundle, or a PEM certificate with `ssl_key`.
    #[serde(default)]
    pub ssl_cert: String,
    /// PKCS#8 key for a PEM client certificate.
    #[serde(default)]
    pub ssl_key: String,
    /// Reach the server through an SSH tunnel.
    #[serde(default)]
    pub ssh: Option<SshConfig>,
    /// Set once the tunnel is up: connect to this port on 127.0.0.1 instead.
    #[serde(skip)]
    pub tunnel_port: Option<u16>,
    /// SQLite database file.
    #[serde(default)]
    pub file: String,
    /// Create the SQLite file if it doesn't exist yet.
    #[serde(default)]
    pub create_file: bool,
    /// Refuse writes at the database level.
    #[serde(default)]
    pub read_only: bool,
    #[serde(default = "default_timeout")]
    pub timeout_secs: u64,
    /// SQL Server: sign in as the Windows user instead of with a password.
    #[serde(default)]
    pub windows_auth: bool,
}

fn default_ssh_port() -> u16 {
    22
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SshAuth {
    Password,
    Key,
    /// Keys held by an SSH agent: the Windows OpenSSH agent, the one `SSH_AUTH_SOCK` names, or Pageant.
    Agent,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SshConfig {
    pub host: String,
    #[serde(default = "default_ssh_port")]
    pub port: u16,
    pub user: String,
    pub auth: SshAuth,
    #[serde(default)]
    pub password: String,
    /// Private key file (OpenSSH or PEM).
    #[serde(default)]
    pub key_file: String,
    /// Passphrase for an encrypted key.
    #[serde(default)]
    pub passphrase: String,
    /// Reach the SSH server through this one first, OpenSSH's `-J`: `[user@]host[:port]`, empty for none.
    /// It signs in the same way as the SSH server.
    #[serde(default)]
    pub jump: String,
    /// Host keys the user accepted that aren't in known_hosts yet: their SHA256 fingerprints.
    #[serde(default)]
    pub trust_host_keys: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectResult {
    pub session_id: String,
    pub server_version: String,
    /// Database the connection opened in, if any.
    pub database: Option<String>,
    pub encrypted: bool,
    /// Connected through an SSH tunnel.
    pub tunneled: bool,
}

/// How the frontend should treat a column's values.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Number,
    Text,
    Binary,
    Bool,
    Date,
    Json,
    Other,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnMeta {
    pub name: String,
    pub type_name: String,
    pub kind: Kind,
}

/// A single value read from the server. Numbers stay text so nothing
/// loses precision on the way to the grid.
#[derive(Debug, Clone)]
pub enum Val {
    Null,
    Num(String),
    Text(String),
    Bytes(Vec<u8>),
}

/// Binary values longer than this are sent as a preview only.
const BINARY_PREVIEW: usize = 256;

impl Val {
    /// Grid cells: null, a string, or an object for binary and cut-off text.
    pub fn into_json(self, text_limit: usize) -> Json {
        match self {
            Val::Null => Json::Null,
            Val::Num(s) => Json::String(s),
            Val::Text(s) => {
                if s.len() <= text_limit {
                    Json::String(s)
                } else {
                    let cut = floor_char_boundary(&s, text_limit);
                    json!({ "text": &s[..cut], "len": s.len(), "truncated": true })
                }
            }
            Val::Bytes(b) => {
                let shown = b.len().min(BINARY_PREVIEW);
                json!({ "hex": hex(&b[..shown]), "len": b.len(), "truncated": b.len() > shown })
            }
        }
    }
}

pub fn floor_char_boundary(s: &str, max: usize) -> usize {
    if max >= s.len() {
        return s.len();
    }
    let mut i = max;
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

pub fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(DIGITS[(b >> 4) as usize] as char);
        out.push(DIGITS[(b & 0xf) as usize] as char);
    }
    out
}

pub fn unhex(text: &str) -> Option<Vec<u8>> {
    if text.len() % 2 != 0 {
        return None;
    }
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok())
        .collect()
}

#[derive(Debug, Clone, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct SqlError {
    pub message: String,
    pub code: Option<String>,
    /// 1-based character position of the problem in the statement, if known.
    pub position: Option<u32>,
    pub detail: Option<String>,
    pub hint: Option<String>,
}

impl SqlError {
    pub fn plain(message: impl Into<String>) -> Self {
        SqlError {
            message: message.into(),
            ..Default::default()
        }
    }
}

#[derive(Debug, Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StatementResult {
    /// Index of the statement this result belongs to. A statement that
    /// returns several result sets (like CALL) appears more than once.
    pub index: usize,
    pub columns: Vec<ColumnMeta>,
    pub rows: Vec<Vec<Json>>,
    /// The statement returned a result set, even if it had no rows.
    pub has_rows: bool,
    /// More rows came back than `maxRows`; only the first ones are included.
    pub truncated: bool,
    /// Every row the server sent, including those left out.
    pub row_count: u64,
    pub affected_rows: Option<u64>,
    pub last_insert_id: Option<u64>,
    pub warnings: u32,
    pub message: Option<String>,
    pub duration_ms: f64,
    pub error: Option<SqlError>,
}

fn default_max_rows() -> usize {
    1000
}

fn default_text_limit() -> usize {
    256 * 1024
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunOptions {
    #[serde(default = "default_max_rows")]
    pub max_rows: usize,
    /// Keep going after a statement fails.
    #[serde(default)]
    pub continue_on_error: bool,
    /// Longest text value sent in full, in bytes.
    #[serde(default = "default_text_limit")]
    pub text_limit: usize,
    /// Wrap the statements in a transaction and roll back if one fails.
    #[serde(default)]
    pub transaction: bool,
    /// Read a statement's rows to the end even past `max_rows`, so they're all counted and later
    /// result sets (SQL Server's plans) still arrive. Otherwise reading stops at `max_rows`, and
    /// `truncated` says there were more.
    #[serde(default)]
    pub read_all: bool,
}

impl Default for RunOptions {
    fn default() -> Self {
        RunOptions {
            max_rows: default_max_rows(),
            continue_on_error: false,
            text_limit: default_text_limit(),
            transaction: false,
            read_all: false,
        }
    }
}

/// Where statements run.
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    /// Database to run in. Postgres opens a connection per database;
    /// MySQL switches with USE; SQLite ignores it.
    #[serde(default)]
    pub database: Option<String>,
    /// Keeps a dedicated connection under this key (one per query tab),
    /// so session state like transactions and variables survives between runs.
    #[serde(default)]
    pub pin: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RunResponse {
    pub results: Vec<StatementResult>,
    /// Current database after the run (MySQL can switch with USE).
    pub database: Option<String>,
    /// A transaction is still open on the connection.
    pub in_transaction: bool,
    /// The query tab's own connection had dropped and a new one was opened, so
    /// session state (variables, an open transaction) is gone.
    pub reconnected: bool,
}

/// Statements whose changed-row count means something; DDL and SET report 0 or nothing.
pub fn changes_rows(sql: &str) -> bool {
    let mut rest = sql.trim_start();
    loop {
        if let Some(r) = rest.strip_prefix("--") {
            rest = r.split_once('\n').map_or("", |(_, b)| b).trim_start();
        } else if let Some(r) = rest.strip_prefix("/*") {
            rest = r.split_once("*/").map_or("", |(_, b)| b).trim_start();
        } else {
            break;
        }
    }
    let word: String = rest.chars().take_while(|c| c.is_ascii_alphabetic()).collect::<String>().to_ascii_uppercase();
    matches!(word.as_str(), "INSERT" | "UPDATE" | "DELETE" | "MERGE" | "WITH" | "COPY" | "REPLACE" | "LOAD")
}

pub fn elapsed_ms(started: std::time::Instant) -> f64 {
    (started.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0
}
