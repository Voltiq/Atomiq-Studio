# Vendored `mysql` 28.0.4

This is the [`mysql`](https://crates.io/crates/mysql) crate, version 28.0.4 (MIT / Apache-2.0, see the license
files here), patched into Atomiq Studio through `[patch.crates-io]` in `src-tauri/Cargo.toml`.

The only change: MariaDB's Windows sign-in, the `auth_gssapi_client` authentication plugin, which upstream
doesn't support.

- `src/conn/sspi.rs` (new): an SSPI client context (Negotiate or Kerberos) for the signed-in Windows user
- `src/conn/mod.rs`: `perform_auth_switch` hands `auth_gssapi_client` to `perform_gssapi_auth`, which trades
  one token per packet with the server and then reads its OK, error, or a switch to the next method
- `Cargo.toml`: `windows-sys` on Windows, `Cargo.lock` removed

Every change in `src/` is marked with an "Atomiq Studio" comment. To move to a newer upstream version, copy it
here and apply those changes again.

## Client certificates as PEM

`src/conn/opts/native_tls_opts.rs`: `ClientIdentity::new_pem(cert, key)` takes a PEM certificate and its
PKCS#8 key (native-tls `Identity::from_pkcs8`) besides the PKCS#12 archive upstream supports.
