//! Reading and writing SQL files and dumps.

use std::fs::OpenOptions;
use std::io::Write;

use serde::Serialize;

use crate::off_thread;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileInfo {
    exists: bool,
    size: u64,
}

#[tauri::command]
pub async fn read_text_file(path: String) -> Result<String, String> {
    off_thread(move || {
        let bytes = std::fs::read(&path).map_err(|e| format!("Couldn't read {path}: {e}"))?;
        let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(&bytes);
        Ok(String::from_utf8_lossy(bytes).into_owned())
    })
    .await?
}

#[tauri::command]
pub async fn write_text_file(path: String, contents: String, append: Option<bool>) -> Result<(), String> {
    off_thread(move || {
        let append = append.unwrap_or(false);
        let mut file = OpenOptions::new()
            .create(true)
            .write(true)
            .append(append)
            .truncate(!append)
            .open(&path)
            .map_err(|e| format!("Couldn't open {path} for writing: {e}"))?;
        file.write_all(contents.as_bytes())
            .map_err(|e| format!("Couldn't write {path}: {e}"))
    })
    .await?
}

#[tauri::command]
pub fn file_info(path: String) -> FileInfo {
    match std::fs::metadata(&path) {
        Ok(m) => FileInfo {
            exists: true,
            size: m.len(),
        },
        Err(_) => FileInfo { exists: false, size: 0 },
    }
}

/// Writes bytes, e.g. a PNG export.
#[tauri::command]
pub async fn write_binary_file(path: String, contents: Vec<u8>) -> Result<(), String> {
    off_thread(move || std::fs::write(&path, contents).map_err(|e| format!("Couldn't write {path}: {e}"))).await?
}
