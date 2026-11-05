//! Saved passwords live in Windows Credential Manager, not in the app's
//! settings, so they're protected by the user's Windows login.

const PREFIX: &str = "Atomiq Studio/";

#[cfg(windows)]
mod imp {
    use std::ptr::null_mut;

    use windows_sys::Win32::Foundation::{GetLastError, ERROR_NOT_FOUND, FILETIME};
    use windows_sys::Win32::Security::Credentials::{
        CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE, CRED_TYPE_GENERIC,
    };

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn last_error(action: &str) -> String {
        let code = unsafe { GetLastError() };
        format!("Couldn't {action} the saved password (Windows error {code}).")
    }

    pub fn set(target: &str, secret: &str) -> Result<(), String> {
        let target = wide(target);
        let user = wide("Atomiq Studio");
        let blob = secret.as_bytes();
        let cred = CREDENTIALW {
            Flags: 0,
            Type: CRED_TYPE_GENERIC,
            TargetName: target.as_ptr() as *mut u16,
            Comment: null_mut(),
            LastWritten: FILETIME {
                dwLowDateTime: 0,
                dwHighDateTime: 0,
            },
            CredentialBlobSize: blob.len() as u32,
            CredentialBlob: blob.as_ptr() as *mut u8,
            Persist: CRED_PERSIST_LOCAL_MACHINE,
            AttributeCount: 0,
            Attributes: null_mut(),
            TargetAlias: null_mut(),
            UserName: user.as_ptr() as *mut u16,
        };
        if unsafe { CredWriteW(&cred, 0) } == 0 {
            return Err(last_error("save"));
        }
        Ok(())
    }

    pub fn get(target: &str) -> Result<Option<String>, String> {
        let target = wide(target);
        let mut cred: *mut CREDENTIALW = null_mut();
        if unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut cred) } == 0 {
            if unsafe { GetLastError() } == ERROR_NOT_FOUND {
                return Ok(None);
            }
            return Err(last_error("read"));
        }
        let secret = unsafe {
            let c = &*cred;
            let bytes = if c.CredentialBlob.is_null() {
                &[][..]
            } else {
                std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize)
            };
            let text = String::from_utf8_lossy(bytes).into_owned();
            CredFree(cred as *const _);
            text
        };
        Ok(Some(secret))
    }

    pub fn delete(target: &str) -> Result<(), String> {
        let target = wide(target);
        if unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) } == 0 {
            if unsafe { GetLastError() } == ERROR_NOT_FOUND {
                return Ok(());
            }
            return Err(last_error("delete"));
        }
        Ok(())
    }
}

#[cfg(not(windows))]
mod imp {
    use std::collections::HashMap;
    use std::sync::{LazyLock, Mutex};

    // Elsewhere passwords only last until the app closes.
    static STORE: LazyLock<Mutex<HashMap<String, String>>> = LazyLock::new(Default::default);

    pub fn set(target: &str, secret: &str) -> Result<(), String> {
        STORE.lock().unwrap().insert(target.into(), secret.into());
        Ok(())
    }

    pub fn get(target: &str) -> Result<Option<String>, String> {
        Ok(STORE.lock().unwrap().get(target).cloned())
    }

    pub fn delete(target: &str) -> Result<(), String> {
        STORE.lock().unwrap().remove(target);
        Ok(())
    }
}

#[tauri::command]
pub fn secret_set(key: String, value: String) -> Result<(), String> {
    imp::set(&format!("{PREFIX}{key}"), &value)
}

#[tauri::command]
pub fn secret_get(key: String) -> Result<Option<String>, String> {
    imp::get(&format!("{PREFIX}{key}"))
}

#[tauri::command]
pub fn secret_delete(key: String) -> Result<(), String> {
    imp::delete(&format!("{PREFIX}{key}"))
}
