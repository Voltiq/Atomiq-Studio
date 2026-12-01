//! SSH tunnels: a local port on 127.0.0.1 that forwards every connection
//! through an SSH server to the database host.
//!
//! The host key is checked against the user's `~/.ssh/known_hosts` (the file
//! OpenSSH uses). An unknown key fails with `ssh-unknown-host:` and its
//! fingerprint and host, so the page can ask; once accepted, it's added to that file.
//! A jump host (OpenSSH's `-J`) is signed in to first, and the SSH server is
//! reached through it; its host key is checked the same way.
//! A changed key always fails. If the SSH session drops, the next database
//! connection through the tunnel opens a new one on the same local port.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use russh::client::{self, Handle};
use russh::keys::agent::client::{AgentClient, AgentStream};
use russh::keys::agent::AgentIdentity;
use russh::keys::{self, HashAlg, PrivateKeyWithHashAlg, PublicKey, PublicKeyOrCertificate};
use tokio::net::{TcpListener, TcpStream};

use crate::model::{SshAuth, SshConfig};

/// Prefix of the error for a host key the user hasn't accepted yet; the
/// fingerprint and `host:port` follow it, separated by a space.
pub const UNKNOWN_HOST: &str = "ssh-unknown-host:";

/// What the host key check found, for the error message.
#[derive(Default)]
enum KeyCheck {
    #[default]
    NotSeen,
    Known,
    Unknown(String),
    Changed(String),
    Failed(String),
}

struct Client {
    host: String,
    port: u16,
    trust: Vec<String>,
    check: Arc<Mutex<KeyCheck>>,
    /// The jump host's session this one runs through; dropped with it.
    _jump: Option<Handle<Client>>,
}

impl client::Handler for Client {
    type Error = russh::Error;

    async fn check_server_key(&mut self, key: &PublicKeyOrCertificate) -> Result<bool, Self::Error> {
        let owned: PublicKey;
        let key: &PublicKey = match key {
            PublicKeyOrCertificate::PublicKey { key, .. } => key,
            PublicKeyOrCertificate::Certificate(cert) => {
                owned = PublicKey::from(cert.public_key().clone());
                &owned
            }
        };
        let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();
        let file = known_hosts_file();
        let outcome = match keys::check_known_hosts_path(&self.host, self.port, key, &file) {
            Ok(true) => KeyCheck::Known,
            Ok(false) if self.trust.contains(&fingerprint) => {
                match keys::known_hosts::learn_known_hosts_path(&self.host, self.port, key, &file) {
                    Ok(()) => KeyCheck::Known,
                    Err(e) => KeyCheck::Failed(format!("Couldn't add the host key to known_hosts: {e}")),
                }
            }
            Ok(false) => KeyCheck::Unknown(fingerprint),
            Err(keys::Error::KeyChanged { line }) => KeyCheck::Changed(format!("{fingerprint} (known_hosts line {line})")),
            Err(e) => KeyCheck::Failed(format!("Couldn't check known_hosts: {e}")),
        };
        let ok = matches!(outcome, KeyCheck::Known);
        *self.check.lock().unwrap() = outcome;
        Ok(ok)
    }
}

/// OpenSSH's known_hosts; `ATOMIQ_KNOWN_HOSTS` points elsewhere (the tests use it).
fn known_hosts_file() -> std::path::PathBuf {
    if let Some(p) = std::env::var_os("ATOMIQ_KNOWN_HOSTS") {
        return p.into();
    }
    std::env::home_dir().unwrap_or_default().join(".ssh").join("known_hosts")
}

fn ssh_port(cfg: &SshConfig) -> u16 {
    if cfg.port == 0 { 22 } else { cfg.port }
}

/// Where the SSH server is reached from first: OpenSSH's `-J [user@]host[:port]`.
struct Jump {
    user: String,
    host: String,
    port: u16,
}

fn parse_jump(text: &str, default_user: &str) -> Result<Option<Jump>, String> {
    let text = text.trim();
    if text.is_empty() {
        return Ok(None);
    }
    let bad = || format!("The jump host “{text}” should look like user@host:port.");
    let (user, rest) = match text.rsplit_once('@') {
        Some((u, r)) => (u.trim().to_string(), r.trim()),
        None => (default_user.trim().to_string(), text),
    };
    // [::1]:22, host:22, host
    let (host, port) = if let Some(inner) = rest.strip_prefix('[') {
        let (h, after) = inner.split_once(']').ok_or_else(bad)?;
        match after.strip_prefix(':') {
            Some(p) => (h, p.parse::<u16>().map_err(|_| bad())?),
            None if after.is_empty() => (h, 22),
            None => return Err(bad()),
        }
    } else {
        match rest.rsplit_once(':') {
            Some((h, p)) if !h.contains(':') => (h, p.parse::<u16>().map_err(|_| bad())?),
            _ => (rest, 22),
        }
    };
    if host.is_empty() || user.is_empty() || host.contains(char::is_whitespace) {
        return Err(bad());
    }
    Ok(Some(Jump { user, host: host.to_string(), port: if port == 0 { 22 } else { port } }))
}

/// Starts SSH on `stream` and checks the host key of `host:port`. `jump` is the session the stream
/// runs through, kept alive as long as this one.
async fn handshake<S>(
    stream: S,
    host: &str,
    port: u16,
    trust: &[String],
    jump: Option<Handle<Client>>,
    timeout: Duration,
) -> Result<Handle<Client>, String>
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let check = Arc::new(Mutex::new(KeyCheck::default()));
    let handler = Client {
        host: host.to_string(),
        port,
        trust: trust.to_vec(),
        check: check.clone(),
        _jump: jump,
    };
    let config = Arc::new(client::Config {
        keepalive_interval: Some(Duration::from_secs(30)),
        keepalive_max: 3,
        ..Default::default()
    });
    let result = tokio::time::timeout(timeout, client::connect_stream(config, stream, handler))
        .await
        .map_err(|_| format!("The SSH server {host}:{port} didn't answer in {} seconds.", timeout.as_secs()))?;
    result.map_err(|e| {
        let check = std::mem::take(&mut *check.lock().unwrap());
        match check {
            KeyCheck::Unknown(fp) => format!("{UNKNOWN_HOST}{fp} {host}:{port}"),
            KeyCheck::Changed(fp) => format!(
                "The host key of {host} has CHANGED since it was saved in known_hosts; now {fp}. \
                 This can mean someone is intercepting the connection. If the server was reinstalled, \
                 remove its old line from known_hosts and connect again."
            ),
            KeyCheck::Failed(msg) => msg,
            _ => match e {
                russh::Error::IO(io) => format!("Couldn't reach the SSH server {host}:{port}: {io}"),
                other => format!("The SSH connection to {host}:{port} failed: {other}"),
            },
        }
    })
}

/// Opens a TCP connection to `host:port` and starts SSH on it.
async fn connect_tcp(host: &str, port: u16, trust: &[String], timeout: Duration) -> Result<Handle<Client>, String> {
    let tcp = tokio::time::timeout(timeout, TcpStream::connect((host, port)))
        .await
        .map_err(|_| format!("The SSH server {host}:{port} didn't answer in {} seconds.", timeout.as_secs()))?
        .map_err(|e| format!("Couldn't reach the SSH server {host}:{port}: {e}"))?;
    let _ = tcp.set_nodelay(true);
    handshake(tcp, host, port, trust, None, timeout).await
}

/// Opens and signs in to the SSH server, through the jump host if there is one.
async fn sign_in(cfg: &SshConfig, timeout: Duration) -> Result<Handle<Client>, String> {
    let host = cfg.host.trim().to_string();
    if host.is_empty() {
        return Err("The SSH tunnel needs a host.".into());
    }
    let port = ssh_port(cfg);
    let user = cfg.user.trim().to_string();
    let trust = &cfg.trust_host_keys;
    let mut handle = match parse_jump(&cfg.jump, &user)? {
        None => connect_tcp(&host, port, trust, timeout).await?,
        Some(jump) => {
            let mut first = connect_tcp(&jump.host, jump.port, trust, timeout).await?;
            authenticate(&mut first, &jump.user, &format!("{}@{}", jump.user, jump.host), cfg).await?;
            let channel = first
                .channel_open_direct_tcpip(host.clone(), port as u32, "127.0.0.1", 0)
                .await
                .map_err(|e| format!("The jump host {} couldn't reach {host}:{port}: {e}", jump.host))?;
            handshake(channel.into_stream(), &host, port, trust, Some(first), timeout).await?
        }
    };
    authenticate(&mut handle, &user, &user, cfg).await?;
    Ok(handle)
}

/// Signs in as `user` the way `cfg` says; `who` names the account in messages.
async fn authenticate(handle: &mut Handle<Client>, user: &str, who: &str, cfg: &SshConfig) -> Result<(), String> {
    let auth = match cfg.auth {
        SshAuth::Agent => return agent_sign_in(handle, user, who).await,
        SshAuth::Password => handle.authenticate_password(user, &cfg.password).await,
        SshAuth::Key => {
            let path = cfg.key_file.trim();
            if path.is_empty() {
                return Err("Choose the private key file for the SSH tunnel.".into());
            }
            let pass = (!cfg.passphrase.is_empty()).then_some(cfg.passphrase.as_str());
            let key = keys::load_secret_key(path, pass).map_err(|e| match e {
                keys::Error::KeyIsEncrypted => "The SSH key is protected by a passphrase. Enter it to continue.".to_string(),
                other => format!("Couldn't read the SSH key {path}: {other}"),
            })?;
            let hash = handle.best_supported_rsa_hash().await.ok().flatten().flatten();
            handle
                .authenticate_publickey(user, PrivateKeyWithHashAlg::new(Arc::new(key), hash))
                .await
        }
    };
    match auth {
        Ok(r) if r.success() => Ok(()),
        Ok(_) => Err(if cfg.auth == SshAuth::Password {
            format!("The SSH server didn't accept the password for {who}.")
        } else {
            format!("The SSH server didn't accept the key for {who}.")
        }),
        Err(e) => Err(format!("SSH sign-in failed: {e}")),
    }
}

type Agent = AgentClient<Box<dyn AgentStream + Send + Unpin>>;

/// The SSH agents that answer: on Windows the one `SSH_AUTH_SOCK` names, the OpenSSH Authentication
/// Agent service and Pageant; elsewhere the one `SSH_AUTH_SOCK` names.
async fn agents() -> Vec<Agent> {
    let mut out = Vec::new();
    #[cfg(windows)]
    {
        const OPENSSH: &str = r"\\.\pipe\openssh-ssh-agent";
        let wait = Duration::from_secs(2);
        let mut pipes: Vec<std::ffi::OsString> = std::env::var_os("SSH_AUTH_SOCK").into_iter().collect();
        if !pipes.iter().any(|p| p.eq_ignore_ascii_case(OPENSSH)) {
            pipes.push(OPENSSH.into());
        }
        for pipe in pipes {
            if let Ok(Ok(agent)) = tokio::time::timeout(wait, AgentClient::connect_named_pipe(&pipe)).await {
                out.push(agent.dynamic());
            }
        }
        if let Ok(Ok(agent)) = tokio::time::timeout(wait, AgentClient::connect_pageant()).await {
            out.push(agent.dynamic());
        }
    }
    #[cfg(unix)]
    if let Ok(agent) = AgentClient::connect_env().await {
        out.push(agent.dynamic());
    }
    out
}

/// Tries every key the SSH agents hold until the server accepts one.
async fn agent_sign_in(handle: &mut Handle<Client>, user: &str, who: &str) -> Result<(), String> {
    let mut agents = agents().await;
    if agents.is_empty() {
        return Err("No SSH agent is running. Start the OpenSSH Authentication Agent service or Pageant, and add your key to it.".into());
    }
    let mut tried = 0;
    for agent in agents.iter_mut() {
        let Ok(identities) = agent.request_identities().await else { continue };
        for identity in identities {
            tried += 1;
            let result = match identity {
                AgentIdentity::PublicKey { key, .. } => {
                    let hash = if key.algorithm().is_rsa() {
                        handle.best_supported_rsa_hash().await.ok().flatten().flatten()
                    } else {
                        None
                    };
                    handle.authenticate_publickey_with(user, key, hash, agent).await
                }
                AgentIdentity::Certificate { certificate, .. } => {
                    let hash = if certificate.algorithm().is_rsa() {
                        handle.best_supported_rsa_hash().await.ok().flatten().flatten()
                    } else {
                        None
                    };
                    handle.authenticate_certificate_with(user, certificate, hash, agent).await
                }
            };
            if matches!(result, Ok(ref r) if r.success()) {
                return Ok(());
            }
        }
    }
    Err(if tried == 0 {
        "The SSH agent holds no keys. Add yours with ssh-add, or load it in Pageant.".into()
    } else {
        format!("The SSH server didn't accept any of the SSH agent's keys for {who}.")
    })
}

/// A running tunnel. Dropping it closes the local port and the SSH session.
pub struct Tunnel {
    pub local_port: u16,
    task: tauri::async_runtime::JoinHandle<()>,
}

impl Drop for Tunnel {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Signs in to the SSH server and starts forwarding a local port to `target:port`.
pub async fn open(cfg: &SshConfig, target: &str, target_port: u16, timeout_secs: u64) -> Result<Tunnel, String> {
    let timeout = Duration::from_secs(timeout_secs.max(1));
    let first = sign_in(cfg, timeout).await?;
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Couldn't open a local port for the tunnel: {e}"))?;
    let local_port = listener.local_addr().map_err(|e| e.to_string())?.port();

    let cfg = cfg.clone();
    let target = if target.trim().is_empty() { "localhost".to_string() } else { target.trim().to_string() };
    let session = Arc::new(tokio::sync::Mutex::new(first));
    let task = tauri::async_runtime::spawn(async move {
        loop {
            let Ok((mut socket, peer)) = listener.accept().await else { continue };
            let _ = socket.set_nodelay(true);
            let (session, cfg, target) = (session.clone(), cfg.clone(), target.clone());
            tauri::async_runtime::spawn(async move {
                let channel = {
                    let mut handle = session.lock().await;
                    if handle.is_closed() {
                        // The SSH session dropped: sign in again for this and later connections.
                        match sign_in(&cfg, timeout).await {
                            Ok(fresh) => *handle = fresh,
                            Err(_) => return,
                        }
                    }
                    handle
                        .channel_open_direct_tcpip(target.clone(), target_port as u32, peer.ip().to_string(), peer.port() as u32)
                        .await
                };
                let Ok(channel) = channel else { return };
                let mut stream = channel.into_stream();
                let _ = tokio::io::copy_bidirectional(&mut socket, &mut stream).await;
            });
        }
    });
    Ok(Tunnel { local_port, task })
}
