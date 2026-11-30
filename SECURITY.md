# Security

## Reporting a problem

Please don't open a public issue for a security problem. Report it privately on GitHub instead:
**Security → Report a vulnerability** on this repository. Say what you found, how to reproduce it, and which
version you used (Settings › Updates shows it). You'll hear back within a week, and a fix ships as a new
release, which installed copies pick up by themselves.

Only the latest release is supported; older versions don't get fixes.

## What Atomiq Studio does with your data

- **Passwords** for connections and SSH keys are kept in Windows Credential Manager, under your Windows
  account, never in Atomiq Studio's own files. Connections themselves (host, port, user, options) are stored
  in the app's local storage on your computer.
- **Network**: Atomiq Studio connects only to the servers and SSH hosts you set up, and to GitHub once a day
  to look for a new version (`releases/latest/download/latest.json` on this repository). There is no
  telemetry, no account and no analytics.
- **Encryption**: connections use TLS when you choose *Prefer*, *Require* or *Verify*; only *Verify* checks
  the server's certificate and host name. SSH host keys are checked against `known_hosts` and you're asked
  before a new one is trusted.
- **Updates** install only when they're signed with the project's private key, whose public half is built
  into the app. The installer itself isn't code-signed yet, so Windows SmartScreen may warn the first time.
- **Statements that destroy data** (`DROP`, `TRUNCATE`, `UPDATE` or `DELETE` without `WHERE`) ask before
  they run, and read-only connections refuse to change anything.
