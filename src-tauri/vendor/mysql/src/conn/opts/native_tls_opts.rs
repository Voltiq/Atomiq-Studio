#![cfg(feature = "native-tls")]

use native_tls::Identity;

use std::{borrow::Cow, path::Path};

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct ClientIdentity {
    pkcs12_path: Cow<'static, Path>,
    password: Option<Cow<'static, str>>,
    /// Atomiq: with a key file, `pkcs12_path` is a PEM certificate and this its PKCS#8 key.
    key_path: Option<Cow<'static, Path>>,
}

impl ClientIdentity {
    /// Creates new identity with the given path to the pkcs12 archive.
    pub fn new<T>(pkcs12_path: T) -> Self
    where
        T: Into<Cow<'static, Path>>,
    {
        Self {
            pkcs12_path: pkcs12_path.into(),
            password: None,
            key_path: None,
        }
    }

    /// Atomiq: a PEM certificate and its PKCS#8 key instead of a PKCS#12 archive.
    pub fn new_pem<C, K>(cert_path: C, key_path: K) -> Self
    where
        C: Into<Cow<'static, Path>>,
        K: Into<Cow<'static, Path>>,
    {
        Self {
            pkcs12_path: cert_path.into(),
            password: None,
            key_path: Some(key_path.into()),
        }
    }

    /// Sets the archive password.
    pub fn with_password<T>(mut self, pass: T) -> Self
    where
        T: Into<Cow<'static, str>>,
    {
        self.password = Some(pass.into());
        self
    }

    /// Returns the pkcs12 archive path.
    pub fn pkcs12_path(&self) -> &Path {
        self.pkcs12_path.as_ref()
    }

    /// Returns the archive password.
    pub fn password(&self) -> Option<&str> {
        self.password.as_ref().map(AsRef::as_ref)
    }

    pub(crate) fn load(&self) -> crate::Result<Identity> {
        if let Some(key_path) = &self.key_path {
            let cert = std::fs::read(self.pkcs12_path.as_ref())?;
            let key = std::fs::read(key_path.as_ref())?;
            return Ok(Identity::from_pkcs8(&cert, &key)?);
        }
        let der = std::fs::read(self.pkcs12_path.as_ref())?;
        Ok(Identity::from_pkcs12(
            &der,
            self.password.as_deref().unwrap_or(""),
        )?)
    }
}
