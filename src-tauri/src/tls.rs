//! Certificate files for encrypted connections: a custom CA to trust, and a
//! client certificate for servers that ask for one.

use native_tls::{Certificate, Identity, TlsConnectorBuilder};

use crate::model::{ConnectConfig, SslMode};

/// Reads a file the connection settings point at, with a message that says which one.
fn read(path: &str, what: &str) -> Result<Vec<u8>, String> {
    std::fs::read(path.trim()).map_err(|e| format!("Couldn't read the {what} file {path}: {e}"))
}

/// Every certificate in a PEM file (or the one in a DER file).
pub fn load_ca(path: &str) -> Result<Vec<Certificate>, String> {
    let data = read(path, "CA certificate")?;
    if let Ok(cert) = Certificate::from_der(&data) {
        return Ok(vec![cert]);
    }
    let text = String::from_utf8_lossy(&data);
    let mut certs = Vec::new();
    let mut rest = text.as_ref();
    while let Some(start) = rest.find("-----BEGIN CERTIFICATE-----") {
        let Some(len) = rest[start..].find("-----END CERTIFICATE-----") else { break };
        let end = start + len + "-----END CERTIFICATE-----".len();
        let cert = Certificate::from_pem(rest[start..end].as_bytes())
            .map_err(|e| format!("The CA file {path} has a certificate that couldn't be read: {e}"))?;
        certs.push(cert);
        rest = &rest[end..];
    }
    if certs.is_empty() {
        return Err(format!("The CA file {path} has no certificates in it (expected PEM or DER)."));
    }
    Ok(certs)
}

fn is_pkcs12(path: &str) -> bool {
    let lower = path.trim().to_ascii_lowercase();
    lower.ends_with(".p12") || lower.ends_with(".pfx")
}

/// The client certificate: a PKCS#12 bundle (.p12 / .pfx, no password), or a PEM
/// certificate with its PKCS#8 key.
pub fn load_identity(cert: &str, key: &str) -> Result<Identity, String> {
    if is_pkcs12(cert) {
        let data = read(cert, "client certificate")?;
        return Identity::from_pkcs12(&data, "")
            .map_err(|e| format!("The client certificate {cert} couldn't be opened (only bundles without a password work): {e}"));
    }
    if key.trim().is_empty() {
        return Err("A PEM client certificate needs its key file too.".into());
    }
    let cert_pem = read(cert, "client certificate")?;
    let key_pem = read(key, "client key")?;
    if String::from_utf8_lossy(&key_pem).contains("BEGIN RSA PRIVATE KEY")
        || String::from_utf8_lossy(&key_pem).contains("BEGIN EC PRIVATE KEY")
    {
        return Err(format!(
            "The key {key} is in the older PKCS#1 / SEC1 format. Convert it to PKCS#8 with \
             `openssl pkcs8 -topk8 -nocrypt -in {key} -out key.pk8.pem`, or use a .p12 bundle."
        ));
    }
    Identity::from_pkcs8(&cert_pem, &key_pem).map_err(|e| format!("The client certificate couldn't be used: {e}"))
}

/// Whether the server's certificate chain is checked: always for verify-full,
/// and for "require" once a CA file is given (like libpq's verify-ca).
pub fn verify_chain(cfg: &ConnectConfig) -> bool {
    cfg.ssl == SslMode::VerifyFull || (cfg.ssl == SslMode::Require && !cfg.ssl_ca.trim().is_empty())
}

/// Applies the CA, client certificate and checks to a native-tls builder.
pub fn configure(builder: &mut TlsConnectorBuilder, cfg: &ConnectConfig) -> Result<(), String> {
    if !cfg.ssl_ca.trim().is_empty() {
        for cert in load_ca(&cfg.ssl_ca)? {
            builder.add_root_certificate(cert);
        }
    }
    if !cfg.ssl_cert.trim().is_empty() {
        builder.identity(load_identity(&cfg.ssl_cert, &cfg.ssl_key)?);
    }
    builder.danger_accept_invalid_certs(!verify_chain(cfg));
    builder.danger_accept_invalid_hostnames(cfg.ssl != SslMode::VerifyFull);
    Ok(())
}
