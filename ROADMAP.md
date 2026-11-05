# Atomiq Studio — Roadmap

A fast, professional database client for Windows, built with Tauri 2, Rust and React, in the Graphiq design
language. *Atomiq* because every change you make in a grid is staged, reviewed and committed **atomically**: all
of it, or none of it.

`[x]` = done, `[ ]` = to do. Work top to bottom: each milestone builds on the one before it.

---

## v0.1 — Foundation (this build, 2026-11-05)

### Backend (Rust)
- [x] Tauri 2 app, `com.voltiq.atomiq-studio`, window starts hidden and shows once themed (no white flash)
- [x] Engine layer brought over from DB Studio and renamed: MariaDB / MySQL (`mysql`, text protocol),
      PostgreSQL (`tokio-postgres`), SQLite (`rusqlite`, bundled — nothing to install)
- [x] Sessions with a pool of idle connections per database; query tabs pin their own connection so
      transactions and session variables survive between runs
- [x] Run several statements in one call, optionally inside one transaction that rolls back on the first error
- [x] Cancel a running statement (MySQL `KILL QUERY`, Postgres cancel token, SQLite interrupt)
- [x] TLS modes Off / Prefer / Require / Verify, read-only connections enforced by the server
- [x] Passwords in Windows Credential Manager (`Atomiq Studio/…`), never in settings
- [x] Values cross to the UI as text (no precision loss); long text and binary sent as previews
- [x] Streaming export command (CSV / TSV / JSON / SQL) — backend only, no UI yet
- [x] `cargo test`: SQLite and Credential Manager round trips always run; MariaDB/MySQL and PostgreSQL round
      trips run when `ATOMIQ_TEST_MYSQL` / `ATOMIQ_TEST_PG` are set to `user:password@host:port`

### Frontend (React + Graphiq)
- [x] Graphite (dark) / Porcelain (light) / System themes from the shared Graphiq tokens, Geist + Geist Mono
- [x] Shined panels, glass HUD in the top bar showing engine, version, database, encryption and read-only state
- [x] App icon: a database cylinder with an orbit (`src-tauri/icons/icon.svg`)
- [x] Welcome screen with recent connections and shortcut hints
- [x] Connection dialog: engine cards, colour tag, paste a `postgres://` / `mysql://` address into Host to fill
      everything, password + "remember", encryption, read-only, SQLite open / create file, **Test**
- [x] Explorer tree: connections → databases → schemas → tables / views, lazy-loaded, filter box, keyboard
      navigation (arrows, Enter, ←/→), context menus (open data / structure / DDL, new query, copy names,
      refresh, edit / duplicate / delete connection, disconnect)
- [x] Tabs for tables and queries, colour-tagged by connection, middle-click to close, `Ctrl+Tab` cycling
- [x] Virtualised data grid: sticky header and row numbers, resizable columns, sort (Shift for multi-column),
      keyboard navigation, multi-row selection, `Ctrl+C` copies a cell or rows as TSV, NULL / binary rendering
- [x] `WHERE` filter bar, paging, exact row count in the status bar
- [x] **Staged editing**: edit in place (type or `Enter`/`F2`), set NULL, add rows, delete rows (`Del`),
      revert; edited cells, new and deleted rows are highlighted
- [x] **Commit atomically** (`Ctrl+S`): every staged change runs in one transaction; one failure rolls back all
- [x] Review the commit's SQL in a new query tab before running it
- [x] Rows found by primary key, a NOT NULL unique key, Postgres `ctid` / SQLite `rowid`, or all columns (MySQL)
- [x] "Show rows where…" filter from any cell
- [x] Structure view: columns (types, NULL, defaults, auto-increment / identity / generated), indexes, foreign keys
- [x] DDL view with copy
- [x] SQL editor (CodeMirror 6): dialect highlighting, autocomplete of tables and columns, `Ctrl+Enter` runs the
      statement at the cursor or the selection, `Ctrl+Shift+Enter` / `F5` runs all, `Shift+Alt+F` formats
- [x] Results in tabs plus a message log with timings and row counts; the failing statement / position is
      selected in the editor
- [x] Confirmation before `DROP`, `TRUNCATE`, or `UPDATE` / `DELETE` without `WHERE`
- [x] Open transaction indicator with **Commit** and **Roll back** in query tabs
- [x] Stop a running query; switch database per query tab (MySQL `USE` is followed)
- [x] Query history saved per connection (stored, no UI yet)
- [x] Settings: theme, rows per page, max query rows, system objects, uppercase keywords, editor font size
- [x] Browser preview backend: `npm run dev` runs the whole UI against a real SQLite (WASM) demo shop database
- [x] `vitest`: 14 tests for statement splitting and quoting

### Known gaps in v0.1
- [ ] Not yet tried against live MariaDB / MySQL / PostgreSQL servers from this UI (the engine code is DB
      Studio's and was used there; the browser preview only covers SQLite)
- [ ] Binary and cut-off long text cells are read-only in the grid
- [ ] No big-cell editor yet (multi-line text, JSON formatting, hex)
- [ ] Main bundle is 1.1 MB (CodeMirror + sql-formatter); split the editor into its own chunk

---

## v0.2 — Daily driver
- [ ] Command palette / quick open (`Ctrl+P`) for tables, views, databases and commands
- [ ] Value editor side panel: multi-line text, JSON pretty-print and validation, hex view, date pickers
- [ ] Foreign key navigation: jump from a value to the referenced row, and back
- [ ] Export UI for grids and queries (CSV, TSV, JSON, SQL INSERT, Excel-friendly CSV), using `db_export`
- [ ] Import CSV into a table with column mapping and a dry run
- [ ] Copy rows as JSON / INSERT / Markdown
- [ ] Query history panel with search, re-run and pin as snippet
- [ ] Save and open `.sql` files; remember unsaved query tabs between launches
- [ ] Restore open tabs and expanded tree on start
- [ ] Explorer: show row estimates and sizes, refresh per node, routines / sequences / triggers / enums
- [ ] Column filter chips (per-column operators) as an alternative to the raw `WHERE` box

## v0.3 — Structure and server
- [ ] Visual table designer (create / alter tables, indexes, foreign keys) using the dialect plans already in
      `src/lib/dialects` (SQLite rebuilds included), with SQL preview
- [ ] Create / drop / rename databases, schemas, tables and views; truncate and copy tables
- [ ] Maintenance actions (analyze, optimize, vacuum, reindex)
- [ ] Server overview: databases with sizes, live sessions (kill query / connection), variables
- [ ] Users and privileges (port DB Studio's MySQL and PostgreSQL account editors to Graphiq)
- [ ] EXPLAIN / EXPLAIN ANALYZE viewer with a visual plan tree and cost hot spots

## v0.4 — Connections everywhere
- [ ] SSH tunnels (password and key, with known-hosts checking)
- [ ] Client certificates and custom CA files for TLS
- [ ] Connection groups / folders, import from DBeaver, HeidiSQL and `pgpass`
- [ ] Reconnect automatically after network drops, keep-alive
- [ ] More engines: SQL Server (tiberius), ClickHouse, DuckDB, libSQL / Turso

## v0.5 — Insight
- [ ] ER diagram of a schema (auto-layout, export as SVG/PNG)
- [ ] Charts from query results (bar, line, scatter) in the Graphiq dataviz palette
- [ ] Schema diff between two databases with a migration script
- [ ] Data compare between two tables

## v1.0 — Release
- [ ] NSIS installer with header / sidebar art, signed updates from GitHub Releases (like Disq Studio)
- [ ] Single instance; open `.db` / `.sqlite` files with Atomiq Studio from Explorer
- [ ] Keyboard shortcut sheet and full screen-reader pass (grid roles, live regions)
- [ ] Integration tests against MariaDB, MySQL and PostgreSQL in Docker on CI
- [ ] Performance targets: 1M-row tables page instantly, 100k-row result sets scroll at 60 fps
- [ ] README screenshots, CHANGELOG, CONTRIBUTING, SECURITY
