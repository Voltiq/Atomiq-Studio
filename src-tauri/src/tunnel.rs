//! SSH tunnels: a local port on 127.0.0.1 that forwards every connection
//! through an SSH server to the database host.
//!
//! The host key is checked against the user's `~/.ssh/known_hosts` (the file
//! OpenSSH uses). An unknown key fails with `ssh-unknown-host:` and its
//! fingerprint, so the page can ask; once accepted, it's added to that file.
//! A changed key always fails. If the SSH session drops, the next database
//! connection through the tunnel opens a new one on the same local port.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use russh::client::{self, Handle};
use russh::keys::{self, HashAlg, PrivateKeyWithHashAlg, PublicKey, PublicKeyOrCertificate};
use tokio::net::TcpListener;

use crate::model::{SshAuth, SshConfig};

/// Prefix of the error for a host key the user hasn't accepted yet; the
/// fingerprint follows it.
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
    trust: Option<String>,
    check: Arc<Mutex<KeyCheck>>,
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
            Ok(false) if self.trust.as_deref() == Some(fingerprint.as_str()) => {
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

/// Opens and signs in to the SSH server.
async fn sign_in(cfg: &SshConfig, timeout: Duration) -> Result<Handle<Client>, String> {
    let host = cfg.host.trim().to_string();
    if host.is_empty() {
        return Err("The SSH tunnel needs a host.".into());
    }
    let port = ssh_port(cfg);
    let check = Arc::new(Mutex::new(KeyCheck::default()));
    let handler = Client {
        host: host.clone(),
        port,
        trust: cfg.trust_host_key.clone(),
        check: check.clone(),
    };
    let config = Arc::new(client::Config {
        keepalive_interval: Some(Duration::from_secs(30)),
        keepalive_max: 3,
        ..Default::default()
    });
    let connecting = client::connect(config, (host.as_str(), port), handler);
    let result = tokio::time::timeout(timeout, connecting)
        .await
        .map_err(|_| format!("The SSH server {host}:{port} didn't answer in {} seconds.", timeout.as_secs()))?;
    let mut handle = match result {
        Ok(h) => h,
        Err(e) => {
            let check = std::mem::take(&mut *check.lock().unwrap());
            return Err(match check {
                KeyCheck::Unknown(fp) => format!("{UNKNOWN_HOST}{fp}"),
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
            });
        }
    };

    let user = cfg.user.trim().to_string();
    let auth = match cfg.auth {
        SshAuth::Password => handle.authenticate_password(&user, &cfg.password).await,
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
                .authenticate_publickey(&user, PrivateKeyWithHashAlg::new(Arc::new(key), hash))
                .await
        }
    };
    match auth {
        Ok(r) if r.success() => Ok(handle),
        Ok(_) => Err(format!(
            "The SSH server didn't accept the {} for {user}.",
            if cfg.auth == SshAuth::Password { "password" } else { "key" }
        )),
        Err(e) => Err(format!("SSH sign-in failed: {e}")),
    }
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
