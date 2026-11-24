//! Opening database files from Explorer: "Open with Atomiq Studio", or a file
//! dropped on the shortcut. The first launch reads its own arguments; later
//! launches hand theirs to the window that's already open (see lib.rs).

use std::io::Read;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

/// The file a launch was asked to open: the first argument that is an existing file.
pub fn file_arg(args: &[String], cwd: Option<&Path>) -> Option<String> {
    args.iter().skip(1).find_map(|a| {
        let a = a.trim().trim_matches('"');
        if a.is_empty() || a.starts_with('-') {
            return None;
        }
        let mut path = PathBuf::from(a);
        if path.is_relative() {
            path = cwd?.join(path);
        }
        path.is_file().then(|| std::path::absolute(&path).unwrap_or(path).to_string_lossy().into_owned())
    })
}

/// What kind of database a file is, from its first bytes; None for anything else.
pub fn sniff(path: &Path) -> Option<&'static str> {
    let mut head = [0u8; 16];
    let mut f = std::fs::File::open(path).ok()?;
    let n = f.read(&mut head).ok()?;
    if n >= 16 && &head[..16] == b"SQLite format 3\0" {
        return Some("sqlite");
    }
    // DuckDB writes "DUCK" after an 8-byte checksum.
    if n >= 12 && &head[8..12] == b"DUCK" {
        return Some("duckdb");
    }
    // An empty file: go by the name.
    if n == 0 {
        let ext = path.extension()?.to_string_lossy().to_lowercase();
        return match ext.as_str() {
            "duckdb" | "ddb" => Some("duckdb"),
            "db" | "sqlite" | "sqlite3" | "db3" | "s3db" => Some("sqlite"),
            _ => None,
        };
    }
    None
}

/// The file this copy was started with, if any (asked once by the page when it starts).
#[tauri::command]
pub fn startup_file() -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    file_arg(&args, std::env::current_dir().ok().as_deref())
}

/// "sqlite", "duckdb", or an error saying the file isn't a database this app opens.
#[tauri::command]
pub fn database_kind(path: String) -> Result<String, String> {
    let p = Path::new(&path);
    if !p.is_file() {
        return Err(format!("{path} isn't a file that can be opened."));
    }
    sniff(p)
        .map(str::to_string)
        .ok_or_else(|| format!("{} isn't a SQLite or DuckDB database.", p.file_name().map(|n| n.to_string_lossy()).unwrap_or_default()))
}

/// Shows the main window and puts it in front of whatever has focus.
pub fn bring_to_front(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else { return };
    let _ = window.unminimize();
    let _ = window.show();
    // Windows only lets a process take the foreground in some cases; briefly
    // going always-on-top gets the window above Explorer even when it doesn't.
    let _ = window.set_always_on_top(true);
    let _ = window.set_focus();
    let _ = window.set_always_on_top(false);
}

/// Lets whichever process ends up drawing the window take the foreground: a
/// launch from Explorer has that right and passes it on to the open window.
#[cfg(windows)]
pub fn allow_foreground_handoff() {
    use windows_sys::Win32::UI::WindowsAndMessaging::{AllowSetForegroundWindow, ASFW_ANY};
    unsafe { AllowSetForegroundWindow(ASFW_ANY) };
}

#[cfg(not(windows))]
pub fn allow_foreground_handoff() {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognises_sqlite_and_duckdb_files_by_their_header() {
        let dir = std::env::temp_dir().join(format!("atomiq-sniff-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let sqlite = dir.join("a.bin");
        std::fs::write(&sqlite, b"SQLite format 3\0rest").unwrap();
        let duck = dir.join("b.bin");
        std::fs::write(&duck, b"\0\0\0\0\0\0\0\0DUCK\0\0\0\0").unwrap();
        let text = dir.join("c.db");
        std::fs::write(&text, b"hello, not a database").unwrap();
        let empty = dir.join("d.duckdb");
        std::fs::write(&empty, b"").unwrap();
        assert_eq!(sniff(&sqlite), Some("sqlite"));
        assert_eq!(sniff(&duck), Some("duckdb"));
        assert_eq!(sniff(&text), None);
        assert_eq!(sniff(&empty), Some("duckdb"));
        let args = vec!["atomiq.exe".to_string(), "--flag".to_string(), "a.bin".to_string()];
        assert_eq!(file_arg(&args, Some(&dir)).map(PathBuf::from), Some(dir.join("a.bin")));
        assert_eq!(file_arg(&args[..2], Some(&dir)), None);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
