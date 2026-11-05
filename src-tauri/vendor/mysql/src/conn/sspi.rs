//! Client side of MariaDB's `auth_gssapi_client` plugin on Windows, using SSPI.
//!
//! Added for Atomiq Studio. The server's auth switch request carries the
//! service principal name and the security package ("Negotiate" or
//! "Kerberos"), separated by a NUL. The client then trades SSPI tokens with
//! the server, one packet each way, until the security context is complete,
//! the same exchange MariaDB Connector/C's `sspi_client.c` performs. The
//! signed-in Windows user's own credentials are used; no password is sent.

use std::ptr::{null, null_mut};

use windows_sys::Win32::Foundation::{
    SEC_E_OK, SEC_I_COMPLETE_AND_CONTINUE, SEC_I_COMPLETE_NEEDED, SEC_I_CONTINUE_NEEDED,
};
use windows_sys::Win32::Security::Authentication::Identity::{
    AcquireCredentialsHandleW, CompleteAuthToken, DeleteSecurityContext, FreeContextBuffer,
    FreeCredentialsHandle, InitializeSecurityContextW, SecBuffer, SecBufferDesc,
    ISC_REQ_ALLOCATE_MEMORY, SECBUFFER_TOKEN, SECBUFFER_VERSION, SECPKG_CRED_OUTBOUND,
    SECURITY_NETWORK_DREP,
};
use windows_sys::Win32::Security::Credentials::SecHandle;

/// What the server asked for: whose service ticket to get, and how.
pub struct Target {
    pub principal: String,
    pub mechanism: String,
}

impl Target {
    /// Reads `principal\0mechanism` from the auth switch request.
    pub fn parse(plugin_data: &[u8]) -> Target {
        let mut parts = plugin_data.split(|b| *b == 0);
        let principal = String::from_utf8_lossy(parts.next().unwrap_or_default()).into_owned();
        let mechanism = parts
            .next()
            .map(|m| String::from_utf8_lossy(m).into_owned())
            .filter(|m| !m.is_empty())
            .unwrap_or_else(|| "Negotiate".to_string());
        Target {
            principal,
            mechanism,
        }
    }
}

pub struct Step {
    /// Token to send to the server; may be empty.
    pub token: Vec<u8>,
    /// The context is established: nothing more to read from the server.
    pub done: bool,
}

/// One SSPI client context, freed on drop.
pub struct Client {
    cred: SecHandle,
    ctx: SecHandle,
    have_ctx: bool,
    target: Vec<u16>,
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn failed(what: &str, status: i32) -> String {
    format!("{what} failed (SSPI status 0x{:08x})", status as u32)
}

impl Client {
    pub fn new(target: &Target) -> Result<Client, String> {
        let package = wide(&target.mechanism);
        let mut cred = SecHandle {
            dwLower: 0,
            dwUpper: 0,
        };
        let mut expiry = 0i64;
        let status = unsafe {
            AcquireCredentialsHandleW(
                null(),
                package.as_ptr(),
                SECPKG_CRED_OUTBOUND,
                null(),
                null(),
                None,
                null(),
                &mut cred,
                &mut expiry,
            )
        };
        if status != SEC_E_OK {
            return Err(failed(
                &format!("Getting Windows credentials for {}", target.mechanism),
                status,
            ));
        }
        Ok(Client {
            cred,
            ctx: SecHandle {
                dwLower: 0,
                dwUpper: 0,
            },
            have_ctx: false,
            target: wide(&target.principal),
        })
    }

    /// Feeds the server's last token (none on the first call) and returns the next one to send.
    pub fn step(&mut self, input: Option<&[u8]>) -> Result<Step, String> {
        let mut in_buf = SecBuffer {
            cbBuffer: input.map_or(0, |i| i.len() as u32),
            BufferType: SECBUFFER_TOKEN,
            pvBuffer: input.map_or(null_mut(), |i| i.as_ptr() as *mut _),
        };
        let in_desc = SecBufferDesc {
            ulVersion: SECBUFFER_VERSION,
            cBuffers: 1,
            pBuffers: &mut in_buf,
        };
        let mut out_buf = SecBuffer {
            cbBuffer: 0,
            BufferType: SECBUFFER_TOKEN,
            pvBuffer: null_mut(),
        };
        let mut out_desc = SecBufferDesc {
            ulVersion: SECBUFFER_VERSION,
            cBuffers: 1,
            pBuffers: &mut out_buf,
        };
        let mut attrs = 0u32;
        let mut expiry = 0i64;
        let status = unsafe {
            InitializeSecurityContextW(
                &self.cred,
                if self.have_ctx { &self.ctx } else { null() },
                self.target.as_ptr(),
                ISC_REQ_ALLOCATE_MEMORY,
                0,
                SECURITY_NETWORK_DREP,
                if input.is_some() { &in_desc } else { null() },
                0,
                &mut self.ctx,
                &mut out_desc,
                &mut attrs,
                &mut expiry,
            )
        };
        let ok = matches!(
            status,
            SEC_E_OK | SEC_I_CONTINUE_NEEDED | SEC_I_COMPLETE_NEEDED | SEC_I_COMPLETE_AND_CONTINUE
        );
        if ok {
            self.have_ctx = true;
        }
        // Some packages need the token finished before it's sent; do that while the buffer still exists.
        let completed = if ok && (status == SEC_I_COMPLETE_NEEDED || status == SEC_I_COMPLETE_AND_CONTINUE) {
            unsafe { CompleteAuthToken(&self.ctx, &out_desc) }
        } else {
            SEC_E_OK
        };
        let token = if out_buf.cbBuffer > 0 && !out_buf.pvBuffer.is_null() {
            let bytes = unsafe {
                std::slice::from_raw_parts(out_buf.pvBuffer as *const u8, out_buf.cbBuffer as usize)
            }
            .to_vec();
            unsafe { FreeContextBuffer(out_buf.pvBuffer) };
            bytes
        } else {
            Vec::new()
        };
        if !ok {
            return Err(failed("Windows sign-in", status));
        }
        if completed != SEC_E_OK {
            return Err(failed("Completing the Windows sign-in", completed));
        }
        Ok(Step {
            token,
            done: status == SEC_E_OK || status == SEC_I_COMPLETE_NEEDED,
        })
    }
}

impl Drop for Client {
    fn drop(&mut self) {
        unsafe {
            if self.have_ctx {
                DeleteSecurityContext(&self.ctx);
            }
            FreeCredentialsHandle(&self.cred);
        }
    }
}

