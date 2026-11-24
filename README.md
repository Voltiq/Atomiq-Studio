# Atomiq Studio

**A fast, professional database client for Windows.** MariaDB, MySQL, PostgreSQL, SQL Server, SQLite and DuckDB in one app, built
with **Tauri 2**, **Rust** and **React**.

Every edit you make in a grid is staged, highlighted and committed **atomically** — in one transaction, all of it
or none of it. That's the name.

The look follows the Graphiq design language shared with Disq Studio and FTP Studio: a graphite neutral ramp
with a porcelain light twin, one violet accent, Geist and Geist Mono, and depth from light (soft shadows and a
1px edge shine) rather than lines.

## Databases

| Engine | Driver | Notes |
| --- | --- | --- |
| MariaDB 10.2+ | [`mysql`](https://crates.io/crates/mysql), vendored | Text protocol, so values arrive exactly as the server formats them; Windows sign-in (GSSAPI over SSPI) |
| MySQL 5.7 / 8 (Percona, TiDB, Aurora MySQL) | `mysql` | |
| PostgreSQL 12+ (CockroachDB, Supabase, Aurora PostgreSQL) | [`tokio-postgres`](https://crates.io/crates/tokio-postgres) | Databases and schemas |
| SQL Server 2012+ (Azure SQL Database) | [`tiberius`](https://crates.io/crates/tiberius), vendored | Windows sign-in or a SQL login; `GO` batches; reads `sql_variant` and CLR types |
| SQLite | [`rusqlite`](https://crates.io/crates/rusqlite), compiled in | Open or create a file; nothing to install |
| DuckDB 2 | [`duckdb`](https://crates.io/crates/duckdb), compiled in | Open or create a file; attached files are databases |

## Features

- Connection manager with colour tags, `postgres://…` address pasting, TLS modes, read-only connections, and
  passwords in Windows Credential Manager
- SSH tunnels (password or key, checked against `known_hosts`), CA and client certificates, connection groups,
  and automatic reconnects after network drops
- Import connections from DBeaver, HeidiSQL and pgpass, with their folders, tunnels and saved passwords
- ER diagrams of a schema with auto-layout, draggable tables and SVG / PNG export
- Charts of query results (bar, line, scatter) with hover read-outs and SVG / PNG export
- Schema diff between two schemas or databases, with a migration script that makes the target match
- Data compare between two tables, with an INSERT / UPDATE / DELETE script that syncs the target
- Explorer tree of databases, schemas, tables and views, plus functions, procedures, triggers, sequences,
  types and events (definitions open as runnable SQL), with filter and keyboard control
- Virtualised data grid with sorting, `WHERE` filters, paging, resizable columns and copy as TSV
- Staged editing — edit, add, delete and set NULL — then **Commit atomically** (`Ctrl+S`) or review the SQL first
- Structure (columns, indexes, foreign keys) and DDL views; follow foreign keys from any cell
- Command palette (`Ctrl+P`), value panel with JSON and hex views, export to CSV / TSV / JSON / SQL, copy rows
  as JSON / Markdown / INSERT, query history, `.sql` files, and tabs restored on the next start
- SQL editor with dialect highlighting, autocomplete, run-at-cursor, formatting, result tabs, a message log,
  cancel, and open-transaction Commit / Roll back
- Confirmation before destructive statements

See [ROADMAP.md](ROADMAP.md) for what's done and what's next.

## Install

Download `Atomiq.Studio_<version>_x64-setup.exe` from the
[latest release](https://github.com/Voltiq/Atomiq-Studio/releases/latest) and run it. It installs for your
Windows account only, so it needs no administrator rights. It isn't code-signed yet: if SmartScreen warns,
choose *More info › Run anyway*. Installed copies check for new versions once a day and update themselves.

The installer adds **Open with Atomiq Studio** to the right-click menu of SQLite and DuckDB files (`.db`,
`.sqlite`, `.sqlite3`, `.db3`, `.duckdb`, `.ddb`) and to their "Open with" list. An app you've already chosen for
those files stays the default; for files with no default app yet, Windows opens them with Atomiq Studio and
shows its icon.

## Development

```bash
npm install
npm run tauri dev      # the desktop app
npm run dev            # UI only, at http://localhost:1420, against a SQLite (WASM) demo database
npm test               # TypeScript unit tests
python scripts/make-demo-db.py test-data/demo-shop.db   # a SQLite database to try things on
cd src-tauri && cargo test
```

`cargo test` always runs the SQLite, DuckDB, Credential Manager and SSH tunnel tests (against an SSH server it starts
itself). Set `ATOMIQ_TEST_MYSQL=user:password@127.0.0.1:3306` (and `ATOMIQ_TEST_MYSQL_DB` to work in an existing
database) or `ATOMIQ_TEST_PG` to also test against real servers; `scripts/demo-shop.mariadb.sql` fills a MariaDB
database with the demo shop, `scripts/demo-shop.postgres.sql` a PostgreSQL one. `ATOMIQ_DUCKDB_DEMO=path cargo test duckdb_demo -- --ignored` writes a DuckDB demo file.
`ATOMIQ_TEST_MSSQL=windows@localhost:1433` (or `user:password@host:port`) tests against SQL Server, and
`ATOMIQ_MSSQL_DEMO=windows@localhost:1433 cargo test mssql_demo -- --ignored` creates an `atomiq_demo` database there.
SQL Server needs TCP/IP turned on in SQL Server Configuration Manager.

`npm run test:integration` runs the interface's own SQL against real servers: schema diff (migrating an old
version of a shop schema to the new one, then diffing again to find nothing left), data compare (syncing two
tables and comparing again) and the table designer (create, then rename, retype, drop and add columns and
indexes). It builds `src-tauri/examples/bridge.rs`, which serves the app's database commands without a window,
and runs `src/integration/*.it.ts` through it. SQLite and DuckDB always run; set `ATOMIQ_TEST_MARIADB`,
`ATOMIQ_TEST_MYSQL`, `ATOMIQ_TEST_PG` and `ATOMIQ_TEST_MSSQL` (`user:password@host:port`, or
`windows@host:port` for SQL Server) for the servers. The tests make databases of their own and drop them
afterwards; for an account that can't, `<variable>_DB` names an existing database to work in. CI runs everything
against MariaDB, MySQL, PostgreSQL and SQL Server in Docker on every push.
`ATOMIQ_PERF=1 npm run test:integration -- perf` times paging, counting, sorting and a 100k-row query on a
1M-row table in each engine (set `ATOMIQ_BRIDGE` to a `--release` build of the bridge for the app's speed).

The app icon's source is `src-tauri/icons/icon.svg`; regenerate the sizes with `npx tauri icon src-tauri/icons/icon.svg`.

### Releases

```bash
npm run installer      # release\Atomiq Studio Setup <version>.exe, signed for updates when the key is there
```

Update files are signed with the key in `%USERPROFILE%\.tauri\atomiq-studio.key` (never in the repository).
To publish, add `CHANGELOG.md`'s section for the version, set the same version in `package.json`,
`src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`, and push a tag `v<version>`:
`.github/workflows/release.yml` builds the installer, signs the update files with the repository secrets
`TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, and publishes the release with
`latest.json`, which installed copies read.

## Project layout

```
src/
  App.tsx                 Workspace: connections, sessions, tabs, shortcuts
  app/services.tsx        Toasts, confirm / prompt dialogs, menus
  components/
    Explorer.tsx          Connection / database / schema / table tree
    DataGrid.tsx          Virtualised, keyboard-driven grid
    TableData.tsx         Paging, filtering, staged edits, atomic commit
    TableView.tsx         Data / Structure / DDL
    QueryView.tsx         SQL editor, results, transactions
    ConnectionDialog.tsx, SettingsDialog.tsx, Chrome.tsx (top bar, tabs), Welcome.tsx
    ui/                   Graphiq buttons, fields, menus, modal, tooltip, feedback
  lib/
    dialects/             Per-engine SQL: introspection, quoting, paging, row edits, DDL plans
    api.ts, client.ts     Tauri command bindings
  integration/            Integration tests against real servers, through the test bridge
    mock.ts               Browser preview backend (dev only)
  styles/                 tokens.css (Graphiq), components.css, forms.css, app.css
installer/                 NSIS artwork (make-images.ps1), Explorer menu entries (hooks.nsh), build.ps1
src-tauri/src/
  bridge.rs               The database commands over stdin / stdout, for the integration tests
  launch.rs               Opening database files from Explorer, single instance
  session.rs              Pooled and pinned connections, run / cancel / export commands
  mysql_db.rs, pg_db.rs, sqlite_db.rs
  secrets.rs              Windows Credential Manager
  export.rs, files.rs, model.rs
```

## License

MIT © 2026 Voltiq
