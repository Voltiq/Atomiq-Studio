//! Windows sign-in: the account MariaDB's GSSAPI plugin sees when a
//! connection signs in with the user's Windows credentials.

/// "DOMAIN\user" (e.g. "AzureAD\NicolasBehan"), or None off Windows.
pub fn windows_account() -> Option<String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Security::Authentication::Identity::{GetUserNameExW, NameSamCompatible};
        let mut len = 0u32;
        unsafe { GetUserNameExW(NameSamCompatible, std::ptr::null_mut(), &mut len) };
        if len == 0 {
            return None;
        }
        let mut buf = vec![0u16; len as usize];
        if !unsafe { GetUserNameExW(NameSamCompatible, buf.as_mut_ptr(), &mut len) } {
            return None;
        }
        buf.truncate(len as usize);
        Some(String::from_utf16_lossy(&buf))
    }
    #[cfg(not(windows))]
    {
        None
    }
}

#[tauri::command]
pub fn windows_user() -> Option<String> {
    windows_account()
}
