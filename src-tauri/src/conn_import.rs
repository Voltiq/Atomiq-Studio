//! Reading the saved connections of other clients, so they can be imported.
//!
//! This only gathers the raw settings; the page turns them into connections.
//! - DBeaver: every `data-sources*.json` in the workspace's `.dbeaver` folder,
//!   plus `credentials-config.json` decrypted (DBeaver encrypts it with a fixed,
//!   published AES key, so this is obfuscation rather than protection).
//! - HeidiSQL: its sessions in the registry, or a settings file (an export, or
//!   `portable_settings.txt`), both given to the page in the settings file format.
//! - pgpass: `%APPDATA%\postgresql\pgpass.conf` or `~/.pgpass`.

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::off_thread;

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportSource {
    /// Where it was read from, to show.
    path: String,
    /// The files' contents.
    texts: Vec<String>,
    /// DBeaver's decrypted credentials, as JSON.
    credentials: Option<String>,
    /// Why the credentials couldn't be read, when there were some.
    credentials_error: Option<String>,
}

/// DBeaver's key for `credentials-config.json` (from its source code).
const DBEAVER_KEY: [u8; 16] = [
    0xba, 0xbb, 0x4a, 0x9f, 0x77, 0x4a, 0xb8, 0x53, 0xc9, 0x6c, 0x2d, 0x65, 0x3d, 0xfe, 0x54, 0x4a,
];

/// Reads a source. `path` is a file the user chose; without it the usual
/// location is used, and `None` comes back when there's nothing there.
#[tauri::command]
pub async fn import_source(kind: String, path: Option<String>) -> Result<Option<ImportSource>, String> {
    off_thread(move || match kind.as_str() {
        "dbeaver" => dbeaver(path.map(PathBuf::from)),
        "heidisql" => heidisql(path.map(PathBuf::from)),
        "pgpass" => pgpass(path.map(PathBuf::from)),
        other => Err(format!("Unknown import source {other}.")),
    })
    .await?
}

fn read_text(path: &Path) -> Result<String, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("Couldn't read {}: {e}", path.display()))?;
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes);
    Ok(String::from_utf8_lossy(bytes).into_owned())
}

fn appdata() -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(PathBuf::from)
}

// ----- DBeaver -----

fn dbeaver(chosen: Option<PathBuf>) -> Result<Option<ImportSource>, String> {
    let (dir, files) = match chosen {
        Some(file) => {
            let dir = file.parent().map(Path::to_path_buf).unwrap_or_default();
            (dir, vec![file])
        }
        None => {
            let Some(dir) = dbeaver_dir() else { return Ok(None) };
            let mut files: Vec<PathBuf> = std::fs::read_dir(&dir)
                .map_err(|e| format!("Couldn't read {}: {e}", dir.display()))?
                .filter_map(|e| e.ok().map(|e| e.path()))
                .filter(|p| {
                    let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
                    name.starts_with("data-sources") && name.ends_with(".json")
                })
                .collect();
            if files.is_empty() {
                return Ok(None);
            }
            files.sort();
            (dir, files)
        }
    };
    let texts = files.iter().map(|f| read_text(f)).collect::<Result<Vec<_>, _>>()?;
    let mut source = ImportSource {
        path: if files.len() == 1 { files[0].display().to_string() } else { dir.display().to_string() },
        texts,
        ..Default::default()
    };
    let creds = dir.join("credentials-config.json");
    if creds.is_file() {
        match std::fs::read(&creds).map_err(|e| e.to_string()).and_then(|d| decrypt_dbeaver(&d)) {
            Ok(json) => source.credentials = Some(json),
            Err(e) => source.credentials_error = Some(format!("Couldn't read DBeaver's saved passwords: {e}")),
        }
    }
    Ok(Some(source))
}

/// The default workspace; DBeaver 6 and later.
fn dbeaver_dir() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Some(a) = appdata() {
        candidates.push(a.join("DBeaverData").join("workspace6").join("General").join(".dbeaver"));
    }
    if let Some(home) = std::env::home_dir() {
        candidates.push(home.join(".local/share/DBeaverData/workspace6/General/.dbeaver"));
        candidates.push(home.join("Library/DBeaverData/workspace6/General/.dbeaver"));
    }
    candidates.into_iter().find(|d| d.is_dir())
}

/// AES-128-CBC with the IV in the first 16 bytes and PKCS#7 padding.
pub(crate) fn decrypt_dbeaver(data: &[u8]) -> Result<String, String> {
    use cbc::cipher::{block_padding::Pkcs7, BlockDecryptMut, KeyIvInit};
    if data.len() < 32 || data.len() % 16 != 0 {
        return Err("the file isn't in the expected format".into());
    }
    let (iv, body) = data.split_at(16);
    let mut buf = body.to_vec();
    let plain = cbc::Decryptor::<aes::Aes128>::new(&DBEAVER_KEY.into(), iv.into())
        .decrypt_padded_mut::<Pkcs7>(&mut buf)
        .map_err(|_| "it couldn't be decrypted (a custom secure storage or master password?)".to_string())?;
    Ok(String::from_utf8_lossy(plain).into_owned())
}

// ----- HeidiSQL -----

fn heidisql(chosen: Option<PathBuf>) -> Result<Option<ImportSource>, String> {
    if let Some(file) = chosen {
        return Ok(Some(ImportSource {
            path: file.display().to_string(),
            texts: vec![read_text(&file)?],
            ..Default::default()
        }));
    }
    #[cfg(windows)]
    {
        Ok(heidi_registry())
    }
    #[cfg(not(windows))]
    {
        Ok(None)
    }
}

/// The registry sessions, written out as HeidiSQL's settings file does:
/// `Servers\Folder\Session\Value<|||>type<|||>data`, 1 for text and 3 for numbers.
#[cfg(windows)]
fn heidi_registry() -> Option<ImportSource> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::types::FromRegValue;
    use winreg::RegKey;

    fn walk(key: &RegKey, prefix: &str, out: &mut String) {
        for (name, value) in key.enum_values().flatten() {
            let (kind, data) = match value.vtype {
                winreg::enums::REG_DWORD => (3, u32::from_reg_value(&value).map(|n| n.to_string()).unwrap_or_default()),
                _ => (1, String::from_reg_value(&value).unwrap_or_default()),
            };
            let data = data.replace("\r\n", "<{{{><}}}>").replace('\n', "<{{{><}}}>");
            out.push_str(&format!("{prefix}\\{name}<|||>{kind}<|||>{data}\n"));
        }
        for sub in key.enum_keys().flatten() {
            if let Ok(child) = key.open_subkey(&sub) {
                walk(&child, &format!("{prefix}\\{sub}"), out);
            }
        }
    }
    let servers = RegKey::predef(HKEY_CURRENT_USER).open_subkey("Software\\HeidiSQL\\Servers").ok()?;
    let mut text = String::new();
    walk(&servers, "Servers", &mut text);
    Some(ImportSource {
        path: "HKEY_CURRENT_USER\\Software\\HeidiSQL\\Servers".into(),
        texts: vec![text],
        ..Default::default()
    })
}

// ----- pgpass -----

fn pgpass(chosen: Option<PathBuf>) -> Result<Option<ImportSource>, String> {
    let file = match chosen {
        Some(f) => f,
        None => {
            let mut candidates = Vec::new();
            if let Some(p) = std::env::var_os("PGPASSFILE") {
                candidates.push(PathBuf::from(p));
            }
            if let Some(a) = appdata() {
                candidates.push(a.join("postgresql").join("pgpass.conf"));
            }
            if let Some(home) = std::env::home_dir() {
                candidates.push(home.join(".pgpass"));
            }
            match candidates.into_iter().find(|p| p.is_file()) {
                Some(f) => f,
                None => return Ok(None),
            }
        }
    };
    Ok(Some(ImportSource {
        path: file.display().to_string(),
        texts: vec![read_text(&file)?],
        ..Default::default()
    }))
}
