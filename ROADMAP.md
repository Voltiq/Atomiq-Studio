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
- [x] Query history saved per connection (UI added in v0.2)
- [x] Settings: theme, rows per page, max query rows, system objects, uppercase keywords, editor font size
- [x] Browser preview backend: `npm run dev` runs the whole UI against a real SQLite (WASM) demo shop database
- [x] `vitest`: 14 tests for statement splitting and quoting

### Known gaps in v0.1
- [x] Tried against a live MariaDB 13.0.2 (2026-11-06, see "Live MariaDB pass" under v0.3); MySQL and
      PostgreSQL still only through DB Studio's engine code
- [x] Binary and cut-off long text cells are read-only in the grid → editable in the value panel (v0.2)
- [x] No big-cell editor yet → value panel (v0.2)
- [x] Main bundle was 1.1 MB → 293 KB; the SQL editor (419 KB) and formatter (402 KB) load on demand (v0.2)

---

## v0.2 — Daily driver (2026-11-05)

### Done
- [x] Command palette (`Ctrl+P` / `Ctrl+K`, `F1` or `Ctrl+Shift+P` for commands): fuzzy search across every
      loaded table and view of every open connection (it loads them when opened), connect / disconnect,
      new query, open file, theme, explorer, settings, close tab; match highlighting, keyboard only
- [x] Shared schema catalog (`src/app/catalog.ts`) used by both the explorer and the palette
- [x] Value panel beside the grid (`Shift+Enter` or the panel button) for tables and query results:
      Text / JSON / Hex views, JSON validation with Pretty and Compact, line wrap, hex dump, character and
      byte counts, Set NULL, **Stage** (`Ctrl+Enter`) into the pending changes
- [x] Cut-off long text and binary values: "Load all" reads the whole value again by the row's key
      (binary through `hex()` / `encode(…, 'hex')`), then it can be edited; binary is edited as hex
- [x] Foreign key navigation: single-column foreign keys get a link button in their cells (and a context
      menu item) that opens the referenced table filtered to that row, reusing an open tab
- [x] Export dialog for tables (whole table, or the current filter and sort) and for query results:
      CSV, TSV, JSON, SQL INSERT; header, "for Excel" byte order mark, NULL text, rows per INSERT; streams
      to the file, can be stopped, then "Show in folder"
- [x] Copy rows as TSV, CSV, JSON, Markdown table or INSERT statements (grid context menu and result toolbar)
- [x] Query history dialog (`Ctrl+H`): search, preview, replace editor text, insert at cursor, open in a new
      tab, clear
- [x] Open `.sql` files (`Ctrl+O`, toolbar, palette), Save (`Ctrl+S`) and Save as (`Ctrl+Shift+S`); file
      tabs are named after the file and show a dot while unsaved; closing asks first
- [x] Open tabs (and query text) are restored on the next start; tabs wait with a Connect button until their
      connection is open
- [x] `vitest`: 19 tests (copy formats, fuzzy matching)

### Finished later the same day (checked in the desktop app against `demo-shop.db`)
- [x] Column filter chips: "+ Filter" picks a column, a condition (equals, is not, contains, starts / ends
      with, <, ≤, >, ≥, is one of, is / is not NULL) and a value; chips combine with AND and with the WHERE
      box; click a chip to change it. "Show rows where … = this" from a cell now adds a chip.
      `LIKE` escapes `%` and `_` the same way on every engine, and Postgres compares numbers and dates as text
- [x] Rows that reference this row: the cell menu lists every foreign key elsewhere that points at the
      table ("Rows in orders that point here (customer_id)"), multi-column keys included, and opens that
      table filtered to them. Read from `information_schema` (MySQL), `pg_constraint` (Postgres),
      `pragma_foreign_key_list` (SQLite)
- [x] CSV import (toolbar button): pick a file; separator detected (comma, semicolon, tab, pipe) and
      changeable; quoted fields, embedded separators, line breaks and doubled quotes; first line as names;
      empty cells as NULL; columns mapped by name automatically, any of them can be changed or skipped
      (skipped ones get their default); preview. Inserts 200 rows per statement on a connection of its own,
      all in one transaction; a **dry run** does the whole import and rolls it back. Failures name the
      line of the file and import nothing. Tested: a dry run stopped at a NOT NULL column, then 3 rows imported
- [x] Snippets: "Save as snippet" in the history dialog, a Snippets list there (replace, insert, open in
      a new tab, delete), and snippets in the command palette. Shared by every connection
- [x] The explorer remembers expanded nodes per connection and reopens them, loading what they show, when
      the connection opens again
- [x] Explorer row estimates (e.g. "1.2k") with exact count and size in the tooltip, from server statistics
      on MySQL and Postgres (SQLite would have to count every table, so it doesn't)
- [x] Date / time picker in the value panel for `date`, `time`, `datetime` and `timestamp` columns, with
      "Now"; a time zone on the old value is kept. Not tried in the app yet: the demo database stores dates as text
- [x] `vitest`: 25 tests (filters, CSV parsing, separator detection added)
- Fixed during the check: the explorer forgot expanded nodes when the connection opened (save ran before
  restore); a failed import message ran two sentences together; Import stayed enabled after a successful
  import, inviting a double import

### Still to do
- [x] Explorer: routines, sequences, triggers and enums (done in v0.4, 2026-11-19)
- [x] Export from the desktop app hasn't been tried yet → tested, see below

### Desktop test pass (2026-11-05, `npm run tauri dev`, Windows 11)
Against `test-data/demo-shop.db` (built by `scripts/make-demo-db.py`, git-ignored):
- [x] Window starts hidden and appears themed; native Open / Save As dialogs work
- [x] SQLite connection: Open… picker, Test ("Connected to SQLite 3.53.2"), Save and connect
- [x] Grid through the Rust backend, binary previews, value panel "Load all" on a 600-byte blob
- [x] Edit + `Ctrl+S` commit, checked in the file afterwards
- [x] Export 240 rows to CSV (binary written as hex), checked in the file
- [x] Query run, Save as `plans.sql`, unsaved dot appears on edit and clears on `Ctrl+S`
- [x] Tabs restored after the app restarted
- Fixed during the pass:
  - [x] Enter in the explorer opened a second tab for a table that was already open (stale callbacks in
        memoised tree rows); restored tabs are now de-duplicated too
  - [x] Colour swatches in the connection dialog were empty
  - [x] SQLite path placeholder showed doubled backslashes
  - [x] `Ctrl+N` didn't work while the SQL editor had focus
  - [x] Hex dump rows were wider than the value panel (now 8 bytes per row)
  - [x] Raw `DriverError { Unknown authentication protocol … }` → a plain explanation, shown in full in the
        dialog
  - [x] Welcome screen showed two "new connection" buttons

### MariaDB Windows sign-in (2026-11-05)
- [x] `mysql` 28.0.4 vendored in `src-tauri/vendor/mysql` (patched in through `[patch.crates-io]`, changes
      listed in its `ATOMIQ.md`) with a client for MariaDB's `auth_gssapi_client` plugin over Windows SSPI:
      reads the server's principal and package (Negotiate / Kerberos), trades tokens until the context is
      complete (stripping the server's `0x01` "more data" marker), then reads OK, error, or a switch to the
      next sign-in method
- [x] "Sign in with Windows" option for MariaDB connections: shows the Windows account it will use, hides
      the password, never prompts for or stores one
- [x] When the server refuses a password-less sign-in, the message names the Windows account that was
      presented and the `CREATE USER … IDENTIFIED VIA gssapi AS '…'` that allows it
- [x] Checked against the local MariaDB 13.0.2: the SSPI exchange completes, the server rejects the identity
      because its `root` isn't tied to `AzureAD\Name`, exactly as MariaDB's own `mariadb.exe` client
      does with the same login
- [ ] A successful Windows sign-in still needs an account tied to the Windows identity on the server
- [x] Live MariaDB browsing checked (2026-11-06); MySQL still untested from this UI
- [x] Live PostgreSQL 18 pass (2026-11-19) on `scripts/demo-shop.postgres.sql` (two schemas, identity, an enum,
      arrays, jsonb, bytea, comments, a materialized view): connect, explorer with row counts, grid, Structure,
      DDL, a join query, Analyze, a keyless row edit by `ctid`, adding a column with a comment in the designer,
      server overview, Activity, Settings, and the Roles page (create a login role with database, schema and
      table privileges, change them, delete it); `cargo test postgres_roundtrip` passes against it
  - fixed: deleting a role that still holds privileges only offered "hand its objects to me" when the server
    spoke English; it now goes by the error code (2BP01), and MySQL's "access denied" check by error number
  - fixed: a table's DDL now starts with `CREATE TYPE … AS ENUM` for enum columns, so it runs on an empty
    database (checked)
  - fixed: login roles with only database privileges read "No privileges" in the list

## v0.3 — Structure and server
- [x] Visual table designer (2026-11-05), in a table's Structure section and as a "New table" tab (explorer
      menu on a Tables group or database, or the command palette):
  - table name, engine, collation and comment where the engine has them
  - columns: name, type (suggestions per engine), NULL, default (none / NULL / value / expression), primary
    key, auto increment, comment; reorder, add, remove (removed ones stay struck through until applied, with
    undo); new rows are tinted
  - indexes (kind, ordered columns) and foreign keys (columns, referenced table and its columns, on update /
    on delete)
  - problems are listed before anything runs; `Ctrl+S` / "Review and apply" shows the exact SQL, the engine's
    warnings (e.g. SQLite rebuilds), and whether it runs in one transaction; Discard returns to the table as it is
  - applying runs on a connection of its own; a failure shows the statement that failed and changes nothing;
    renames retitle the tab, and the explorer and palette reload the table list
  - making a column NOT NULL with a default now fills existing NULLs first on every engine (`UPDATE` before
    the `ALTER` on MySQL and Postgres, `COALESCE` in the SQLite copy), where it used to fail
  - checked in the desktop app on SQLite: add a column; a rebuild (NOT NULL + default + rename) that first failed
    and rolled back cleanly, then went through with rows, foreign keys and integrity intact; a new table
  - not yet tried against MySQL / Postgres servers (the plans are covered by unit tests)
- [x] Create / drop / rename databases, schemas, tables and views; truncate and copy tables (2026-11-05), from
      the explorer's right-click menus (hidden on read-only connections):
  - tables and views: Rename…, Duplicate… (with rows), Copy structure only…, Empty table…, Delete…; open tabs
    follow a rename and close when their table is deleted
  - databases: New database… (connection and database menus), Delete database…; Postgres schemas: New schema…,
    Delete schema… (says how many tables and views go with it)
  - emptying and deleting ask for the exact name to be typed, with a red confirm button
  - a failure shows the server's message and the statement
  - checked on SQLite: rename (tab and explorer followed), duplicate (rows and indexes), empty, delete, and the
    wrong-name refusal. Database and schema actions need MySQL / Postgres and aren't tried yet
  - fixed: SQLite copies lost indexes created with `CREATE INDEX` (only the table's own SQL was copied); they
    are now recreated under the copy's name
- [x] Maintenance actions in the table menu, per engine (MySQL optimize / analyze / check / repair; Postgres
      vacuum / vacuum full / analyze / reindex; SQLite analyze / reindex / vacuum / integrity check); the toast
      shows what the server answered
- [x] Explorer: routines, sequences, triggers and enums (from v0.2; done 2026-11-19, see v0.4)
- [x] Server overview (2026-11-05), a "Server" tab from the connection menu or the palette, restored on start:
  - header: version, uptime, session count (MySQL / Postgres), file size (SQLite), encryption, read-only
  - Databases: size with a share bar, tables (MySQL), owner (Postgres), character set and collation, total,
    "New query" per database; SQLite shows its tables and views with exact row counts and sizes instead
  - Activity (MySQL / Postgres): live session list refreshed every 2 seconds (pause / resume); right-click a
    session to stop its statement or disconnect it, after confirming
  - Settings: server variables / `pg_settings` / SQLite pragmas, with a filter
  - checked on SQLite (tables, sizes, settings); Activity and the database list need a server and aren't tried yet
- [x] Users and privileges (2026-11-05): a "Users" (MySQL / MariaDB) or "Roles" (Postgres) section in the
      server tab. DB Studio's account logic came over unchanged (`src/lib/accounts`, with its 10 tests); the
      editors are new, in Graphiq:
  - account list with filter, built-in accounts hidden unless asked, badges for you, all privileges, locked,
    expired and no password; New user / role (MySQL) or login / group role (Postgres); Copy (MySQL); Delete
    after typing the name (Postgres offers to hand owned objects to you first)
  - MySQL / MariaDB: name, host, new password (generate, show), locked, expire password, required encryption,
    how it signs in; server-wide privileges grouped into data, structure and administration with the server's
    own descriptions, Grant all, GRANT OPTION; per-database grants (exact name or pattern) with "Read only" /
    "Read and write" presets; table, column and routine grants that can be revoked; roles and the role active
    at sign-in; hourly limits
  - Postgres: name, password (or remove it), can sign in, connection limit, password expiry, comment;
    attributes (superuser, create databases, manage roles…); database privileges, owners marked, with what
    everyone may do; membership in roles and built-in roles like `pg_read_all_data`
  - every change is reviewed as SQL with passwords masked, then runs on its own connection; "SQL" shows the
    account as the server writes it
  - on MariaDB with an account that may not read `mysql.*`, the section explains why and shows the
    account's own `SHOW GRANTS` (hash masked); editing accounts still **not tried live** (needs CREATE USER)
  - Postgres schema, table, view and sequence privileges (2026-11-06): pick a database under the role's
    database privileges; USAGE / CREATE on schemas, the table privileges (MAINTAIN on 17+) and sequence
    privileges as checkboxes, filterable. The plan then runs in that database (Postgres can't reach another
    database's tables; roles are cluster-wide), one database per apply; warns when a table's schema lacks
    USAGE. `postgres.test.ts`; tried live on PostgreSQL 18 (see the v0.2 live pass)
- [x] EXPLAIN / EXPLAIN ANALYZE viewer (2026-11-05): **Explain** (`Ctrl+Shift+E`) and **Analyze**
      (`Ctrl+Shift+Alt+E`, not on SQLite) in query tabs, for the statement at the cursor; the plan opens in a
      "Plan" results tab:
  - one tree for every engine, read from Postgres `EXPLAIN (FORMAT JSON)`, MySQL / MariaDB `EXPLAIN FORMAT=JSON`,
    MariaDB `ANALYZE FORMAT=JSON`, MySQL `EXPLAIN ANALYZE` text, and SQLite `EXPLAIN QUERY PLAN`
  - each step: what it does, on which table / index, conditions, sort and group keys, estimated vs. actual rows,
    loops, time or cost, and a bar for its own share; collapsible; a Raw view of the server's output
  - flags: the slowest (or most expensive) step, full table scans, and row estimates off by 10× or more
  - Analyze runs the statement; statements that change data are run in a transaction on a separate connection
    and rolled back (after a warning; MySQL can't roll back structure changes)
  - checked on SQLite and live MariaDB 13 (Explain and Analyze on a join); the Postgres and MySQL readers are
    covered by unit tests with real plan output

### Live MariaDB pass (2026-11-06, local MariaDB 13.0.2, an account with all privileges on `testdb` only)
- [x] `scripts/demo-shop.mariadb.sql`: the demo shop for MariaDB (enum, blob, JSON, date/datetime, foreign keys,
      a view), 240 customers / 60 products / 1,200 orders / 2,400 items
- [x] `cargo test` MariaDB round trip: `ATOMIQ_TEST_MYSQL_DB` uses an existing database instead of creating one
- [x] Connect (encrypted), explorer with row estimates, grid types (unsigned, enum, blob, datetime), date
      picker → stage → commit, designer (add column AFTER), filter chips, rows that point here
- [x] Explain and Analyze; table duplicate / rename / optimize / empty / delete; server overview databases,
      activity (own sessions without PROCESS), settings
- [x] Fixed on the way: Ctrl+S didn't commit after editing in the value panel (focus had left the grid);
      MariaDB 11+ plans showed no loops and costs rounded to 0 / 1; Users showed a bare "SELECT command
      denied" for accounts without access to `mysql.*`
- [ ] Not covered by this account: creating / dropping databases, user editing, killing other sessions

## v0.4 — Connections everywhere

### Done (2026-11-06)
- [x] SSH tunnels: a "SSH tunnel" section in the connection dialog (host, port, user, password or key file
      with optional passphrase, remembered in Credential Manager)
  - pure Rust (`russh` with `ring`), no `ssh.exe` needed; a local port on 127.0.0.1 forwards each database
    connection over the SSH session; if the session drops, the next connection signs in again on the same port
  - host keys are checked against `~/.ssh/known_hosts` (the file OpenSSH uses): an unknown key shows its SHA256
    fingerprint to accept, then it's saved there; a changed key is refused with a warning
  - an encrypted key asks for its passphrase only when it needs one
  - Postgres through a tunnel still checks the certificate against the real host name (`hostaddr`)
  - `cargo test ssh_tunnel`: an in-process SSH server checks unknown / accepted host keys, password and key
    sign-in, a wrong password, and a real MariaDB query through the tunnel
- [x] Client certificates and custom CA files: a "Certificates" section (CA file, client certificate as PEM +
      PKCS#8 key or a .p12 / .pfx bundle without a password)
  - with a CA file, "Require" also checks the chain (like libpq's verify-ca); "Verify" checks the host name too
  - the vendored mysql driver takes a PEM certificate and key (`ClientIdentity::new_pem`, see its ATOMIQ.md);
    files are checked first, so a missing file or a PKCS#1 key gets a clear message with the fix
- [x] Reconnect after drops
  - a pooled connection idle for 10 s is pinged before use; a dead one is replaced
  - a browsing read that fails because its connection died is run once more on a new connection (only
    SELECT / SHOW / EXPLAIN-style statements, so nothing runs twice)
  - a query tab whose connection dropped gets a new one and a "Reconnected" warning: session variables,
    temporary tables and any open transaction are gone
  - TCP keep-alive on MariaDB / MySQL (Postgres already had it), SSH keep-alive every 30 s
  - `cargo test mysql_reconnect` kills the connections from another session and checks all three paths
- [x] Connection groups: a "Group" field in the dialog (suggests existing groups), "Add to group…" in the
      connection menu; groups are folders at the top of the explorer with a connected/total count, and stay
      folded between runs; filtering looks inside folded groups
- [x] Import connections from DBeaver, HeidiSQL and `pgpass` (Explorer's import button, the welcome screen,
      or "Import connections…" in the command palette)
  - each source is found in its usual place (DBeaver's workspace, HeidiSQL's registry sessions,
    `%APPDATA%\postgresql\pgpass.conf` / `~/.pgpass` / `PGPASSFILE`), or a file can be chosen (a HeidiSQL
    settings export or `portable_settings.txt`, any `data-sources.json`)
  - brings folders as groups, SSH tunnels, certificate files, read-only, and DBeaver's prod / test colours;
    passwords go to Credential Manager (DBeaver's `credentials-config.json` is decrypted with its published
    key; HeidiSQL's obfuscation is undone), with a switch to leave them out
  - connections that are already here are shown and unticked; engines that aren't supported yet (Oracle…) are listed but can't be ticked; notes for PuTTY keys, proxies and other sign-in methods
  - names that clash get " (2)"; parsers tested in `connectionImport.test.ts`, the decryption and file reading in
    `cargo test dbeaver_credentials`. Not tried against a real DBeaver / HeidiSQL install (neither is on this PC)
- [x] DuckDB (2.0, compiled in with the `duckdb` crate's `bundled` feature, like SQLite)
  - a file connection; its catalog and any `ATTACH`ed files are databases (system / temp shown muted), with schemas
  - results stream as Arrow batches and are formatted by `arrow-cast`: decimals, HUGEINT, timestamps, lists,
    structs and maps show as text, BLOBs as binary; changed-row counts for INSERT / UPDATE / DELETE
  - every connection to one file is cloned from one shared instance (DuckDB allows one per process); it closes
    with the last connection. `USE` follows the database picked in a tab; transactions are tracked by hand
    (duckdb-rs's `is_autocommit` always says true)
  - dialect: `duckdb_tables/columns/constraints/indexes()` for browsing and structure, the table's own SQL for DDL,
    `rowid` for keyless rows, sequences for auto-increment columns; DuckDB can't change keys on an existing
    table, so the designer warns and leaves them out
  - EXPLAIN / EXPLAIN ANALYZE in FORMAT JSON in the plan view (estimated and measured rows, time per step)
  - cancel interrupts the running statement; export streams batches; DBeaver DuckDB connections import too
  - `cargo test duckdb_roundtrip`, `duckdb.test.ts`; checked in the desktop app on a demo file: connect, explorer,
    grid, structure, DDL, a query with lists and structs, Analyze
- [x] SQL Server (2012 and later, Azure SQL Database) with `tiberius`, vendored: upstream panics on `sql_variant`
      and CLR-type columns (SERVERPROPERTY, table descriptions, geometry…); `vendor/tiberius/ATOMIQ.md` lists the changes
  - Windows sign-in (SSPI, no password stored) or a SQL login; encryption Off / Prefer / Require / Verify with an
    optional CA file; SSH tunnels; Azure's redirect is followed once
  - statements run as plain batches, so `USE`, temp tables and SET options last; the tab's database is switched with
    `USE`; `@@TRANCOUNT` says whether a transaction is open; changed-row counts come from `@@ROWCOUNT`
  - scripts split on `GO` and `;`; procedure bodies run to `GO`, `BEGIN … END` / `IF` / `WHILE` blocks stay whole,
    and a batch that uses `@variables` runs as one, so they survive
  - values: decimals, money, every date / time type (to SQL Server's 7 digits), GUIDs, XML, binary, `sql_variant`;
    a procedure's several result sets each get a tab
  - dialect: `sys.*` catalog views for browsing and structure (FOR XML PATH, so 2012 works), DDL built from them,
    descriptions as `MS_Description` extended properties, `IDENTITY`, defaults unwrapped from their brackets,
    OFFSET / FETCH paging, keyless rows matched on every column with `UPDATE TOP (1)`, `sp_rename`
  - plans from SHOWPLAN_XML / STATISTICS XML on a connection of their own, read into the plan view
  - server overview: sizes, owners, uptime, sessions, `sys.dm_exec_sessions` activity, `sys.configurations`
  - Logins page (server overview): SQL logins, Windows logins and groups, and server roles
    - per login: password (generated if wanted, masked in the review), Windows password policy / expiry /
      must-change, unlock, disabled, default database; server roles (classic, SQL Server 2022's granular
      `##MS_…##` ones and your own); server permissions (VIEW SERVER STATE, CONTROL SERVER…; denies are kept)
    - per database: the user the login maps to and its database roles; changes there run through
      `EXEC [db].sys.sp_executesql`, so the connection never switches database; owners show as dbo
    - per database user, "Tables and schemas": every schema, table, view, procedure and function with
      SELECT / INSERT / UPDATE / DELETE / EXECUTE as it applies; each cell cycles not set → granted → denied, and
      becomes GRANT / DENY / REVOKE (CASCADE where it was granted WITH GRANT OPTION); other permissions
      (ALTER, column grants…) are shown and kept; loaded when opened, filterable, first 300 rows drawn
    - every change is reviewed as SQL and applied in one transaction; deleting a login drops its database users
      first so none are left orphaned; the SQL button writes the login out without its password
    - warns about sysadmin / securityadmin, about SQL logins on a Windows-only server, and about disabling or
      demoting the login you're signed in with; `sa`'s roles are locked (SQL Server refuses them)
    - `mssql.test.ts` in accounts; created, changed and deleted logins in the desktop app, including schema and
      object grants and a deny, and checked `sys.database_permissions` on the server after each step
  - Stop ends the statement with `KILL` from a second connection (SQL Server has no other way), so the tab
    reconnects; Activity offers only "Disconnect session" for the same reason
  - imports from DBeaver (incl. its Windows sign-in models) and HeidiSQL (`host,port`, named instances noted)
  - `cargo test mssql_roundtrip` (types, `sql_variant`, row counts, transactions, several result sets, Stop,
    export), `mssql.test.ts`; checked in the desktop app against SQL Server 2025 with Windows sign-in: connect,
    explorer, grid, structure, DDL, a `GO` script with variables and a procedure, Explain / Analyze, a keyless
    row edit, server overview and activity
- [x] Checked in the browser preview: dialog sections, Browse alignment, groups. The desktop window wasn't
      driven this time (Windows was locked); the Rust paths are covered by the tests above

### Still to do
- [x] SSH tunnels against real OpenSSH servers (1.4.0, on CI)
- [ ] Client certificates against a server that asks for them; MySQL `verify-full` through a tunnel checks the
      name against 127.0.0.1
- [x] SSH agent (Pageant / OpenSSH agent) and jump hosts (1.4.0, 2026-12-01): tried on CI against OpenSSH
      servers in Docker and `ssh-agent`, directly and through a jump host, to MySQL behind them
- [ ] Try the import against real DBeaver and HeidiSQL installs; HeidiSQL's newer network types (e.g. its
      ProxySQL / RDS variants) are guessed from its source
- [ ] More engines: ClickHouse, libSQL / Turso (each needs a server to test against)
- [ ] SQL Server: column-level permissions are shown but not edited;
      read-only can't be enforced (no read-only session), so the app only stops its own edits; client
      certificates don't apply; `IF … ELSE` without `BEGIN … END` and without variables is split at its `;`
- [ ] DuckDB: no SSH or remote (MotherDuck) connections; the first build compiles DuckDB (~10 min)

### Explorer: functions, procedures, triggers, sequences, types, events (2026-11-19)
- [x] Under each schema (or MySQL database), after Tables and Views, a group per kind the engine has:
      Functions, Procedures, Macros (DuckDB), Triggers, Events (MySQL), Sequences, Types; arguments, the table a
      trigger is on, or the kind of type show after the name. MariaDB sequences moved out of Tables
- [x] Clicking one opens its definition in a query tab named after it, ready to change and run: Postgres
      `CREATE OR REPLACE` (pg_get_functiondef), SQL Server `CREATE OR ALTER`, MySQL / MariaDB and SQLite
      `DROP … IF EXISTS` + `SHOW CREATE` / the stored SQL, DuckDB `CREATE OR REPLACE MACRO`; sequences and types
      are rebuilt from the catalog (DuckDB enums from `enum_range`)
- [x] Right-click: open definition, copy name, delete (overloaded functions by their signature)
- [x] Checked live on PostgreSQL 18, SQL Server 2025, MariaDB 13, SQLite and DuckDB 2.0, including running
      definitions again and deleting one Postgres overload; `schemaItems.test.ts`
- [x] DuckDB's database menu: **Attach database file…** (pick a new or existing file, name it) and
      **Detach database…** (the file stays on disk), instead of an in-memory "New database"
- [x] Statements that change no rows (CREATE, ALTER, SET…) no longer report "0 rows affected" (Postgres, MySQL,
      SQLite; SQL Server already didn't)
- [x] `scripts/demo-shop.postgres.sql` loads twice in a row, and has functions, a procedure, a trigger, a
      sequence, a domain and a composite type; the SQL Server demo (`mssql_demo`) gets the same kinds

## v0.5 — Insight
- [x] ER diagram of a schema (2026-11-19): **ER diagram** in a schema's menu (a database's on MySQL, the
      connection's on SQLite) or the command palette opens a Diagram tab
  - every table with its columns (PK / FK marked, required columns brighter, types on the right), relations as
    lines from the foreign key column to the referenced one: a crow's foot on the many side, a bar on the one
    side, dashed when the foreign key may be NULL; tables in another schema appear as dashed placeholders
  - auto-layout in columns, referenced tables left of the tables that use them and pulled next to them,
    ordered to keep lines short; unrelated tables in a grid below; written for this app (no library)
  - drag tables (kept per diagram), drag the background to pan, scroll to zoom, fit, lay out again; hover or
    click a table to highlight its relations; double-click opens it; "Keys only" hides the other columns
  - export as SVG (colours written out, so it stands alone) or PNG at twice the size; reads up to 250 tables,
    six at a time, with progress
  - `erd.test.ts`; checked in the desktop app on SQLite, PostgreSQL (two schemas) and SQL Server, including
    both exports
- [x] Charts from query results (2026-11-20): a **Grid / Chart** switch on every result set
  - starts sensibly: dates on x make a line, labels make bars, numbers against numbers a scatter; series of a
    similar size to the first start on (no second axis, so 240 orders beside 49,000 in revenue would be a
    sliver); every numeric column is a chip to switch on or off, x is a picker
  - eight series colours validated with the dataviz checker against the app's own surfaces, both themes
    (CVD ΔE ≥ 9.1 light / 8.4 dark); a colour belongs to its column, so turning series on and off never
    repaints the rest; scatter is capped at three series, where the colours stay distinguishable
  - marks per the dataviz spec: bars ≤ 24px with rounded data ends and a 2px gap, 2px lines with ringed dots,
    hairline grid, round-number ticks (compact from 10,000, in the system language), date ticks on calendar
    boundaries, legend for two or more series, text never in series colours
  - hover: crosshair snapping to the nearest x with every series' value (the server's own text), the whole bar
    group for bars, the nearest point within 24px for scatter
  - export as SVG or PNG; the grid is the chart's table view, one click away
  - `chart.test.ts`; checked in the desktop app on PostgreSQL (weekly revenue as a line, revenue by country as
    bars, scatter) including the PNG export
- [x] Schema diff with a migration script (2026-11-20): **Compare schema…** on a schema, database or SQLite file
  - any two schemas (or databases) of the same kind of server: two schemas of one database, two databases, two
    connections; source and target are picked in the tab and can be swapped
  - compares tables (columns, primary key, indexes, foreign keys, comment, engine, collation), views, functions,
    procedures, triggers, events, sequences and types; MySQL's DEFINER and sequences' current values don't count
  - the script reuses each engine's ALTER TABLE builder from the structure editor, so it's what saving those
    edits would run (SQLite rebuilds included); names are rewritten for the target's schema or database
  - ordered so it runs: triggers, views and routines are dropped first; types and sequences come before tables;
    new tables are created in an order their foreign keys allow and dropped ones in reverse; views and triggers
    come back last. On Postgres, triggers and views that use a column whose type changes are dropped and
    created again around the change
  - all or nothing where the engine rolls DDL back (Postgres, SQL Server, SQLite, DuckDB); SQLite's pragmas stay
    outside the transaction; T-SQL batches are split with GO
  - tick which differences go into the script; each one shows what differs, both definitions side by side and
    its own statements; **Open in query tab** puts the script on the target, nothing runs before that
  - `schemaDiff.test.ts`; checked in the desktop app on PostgreSQL (two schemas: tables, an index with DESC, a
    view, a materialized view, a procedure, a trigger) and SQLite (two files): after running the script,
    comparing again finds no differences
- [x] Data compare between two tables (2026-11-20): **Compare data…** on a table
  - any two tables, on the same connection or two, of the same or different kinds of server; columns are
    matched by name, and those on one side only are listed and left out
  - rows are matched by the primary key, else a unique index both sides have; any columns can be chosen
    instead; a WHERE filter narrows both sides; up to 200,000 rows a side
  - values compared as data: 10.50 = 10.5, t = true = 1, dates with or without a T, JSON regardless of key
    order and spacing
  - different / only in source / only in target / same, each with a count; changed cells show the old value
    struck through above the new one
  - the script: deletes, then updates (only the columns that differ), then inserts, in one transaction; tick
    which of the three to include. SQL Server gets IDENTITY_INSERT around inserts; Postgres gets OVERRIDING
    SYSTEM VALUE for GENERATED ALWAYS columns and its sequences moved past the inserted ids; generated columns
    are left to the server; rows with values too long to read whole are left out and counted
  - `dataCompare.test.ts`; checked in the desktop app on PostgreSQL (two copies of orders: 38 different, 12 and
    2 on one side only): after running the script, comparing again finds all 1,200 rows the same

- [x] Own title bar (2026-11-20), as in Logiq, Inq and Disq Studio: the native frame is off; icon and name on the
      left, the connection and tab in view in the middle, minimise / maximise / close on the right; the bar
      drags the window and a double click maximises it. Checked in the desktop app

## v1.0 — Release
- [x] NSIS installer with header / sidebar art, signed updates from GitHub Releases (2026-11-24, like Disq Studio)
  - `installer/make-images.ps1` draws the Graphiq sidebar and header with the app's glyph; per-user install, no
    administrator rights; `npm run installer` builds `release\Atomiq Studio Setup <version>.exe`
  - updates: the updater plugin reads `latest.json` from the latest GitHub release, installs only versions
    signed with the project's key (`%USERPROFILE%\.tauri\atomiq-studio.key`), passively, then restarts; a quiet
    check at start at most once a day (a toast offers it), and Settings › Updates checks on demand
  - `.github/workflows/release.yml` builds, signs and publishes on a `v*` tag with notes from `CHANGELOG.md`;
    `ci.yml` type-checks, tests and builds every push
- [x] Single instance; open SQLite and DuckDB files with Atomiq Studio from Explorer (2026-11-24)
  - "Open with Atomiq Studio" on `.db`, `.sqlite`, `.sqlite3`, `.db3`, `.duckdb` and `.ddb` files and in their
    "Open with" list, all under HKCU and removed on uninstall; an app already chosen for those files stays the default (where
    there's none, Windows uses Atomiq Studio). Checked with a real install: Explorer shows the icon and the
    "Database file" type
  - the kind comes from the file's first bytes (a DuckDB file named `.db` opens as DuckDB); a file with a
    saved connection opens with it, otherwise a connection named after the file is added
  - a second launch hands its file to the open window and brings it to the front
- [x] Keyboard shortcut sheet and full screen-reader pass (grid roles, live regions) (2026-11-30)
  - `Shift+F1` lists every shortcut by where it works (`src/lib/shortcuts.ts`); `F1` opens the manual, which shows
    `docs/GUIDE.md` and its German, Spanish and French translations in the app, in the system's language
  - grids: a label, `aria-activedescendant` on the active cell (so moving with the arrows is read out),
    `aria-selected`, `aria-readonly`, `aria-multiselectable`, and row and column indexes on the cells drawn;
    a query's outcome and a table's row count are live regions
- [x] Integration tests against MariaDB, MySQL, PostgreSQL and SQL Server in Docker on CI (2026-11-24)
  - a Linux CI job starts MariaDB 11.4, MySQL 8.4, PostgreSQL 17 and SQL Server 2022 as service containers and
    runs the backend's tests against each, then `npm run test:integration`
  - `src-tauri/examples/bridge.rs` serves the app's database commands over stdin / stdout, so the interface's
    own schema diff, data compare and table designer code runs against real servers (and SQLite and DuckDB files)
  - schema diff: an old shop schema is migrated to the new one and diffed again, which must find nothing; data
    compare: two tables are synced and compared again; the designer: tables are made, then columns renamed,
    retyped, dropped and added and indexes added, and opening the result again must plan nothing
  - found and fixed: DuckDB sequences were created in the wrong schema; SQLite's indexes for UNIQUE columns
    showed as a difference forever; DuckDB refused designer changes on tables with indexes
- [x] Performance targets: 1M-row tables page instantly, 100k-row result sets scroll at 60 fps (2026-11-24)
  - measured with `ATOMIQ_PERF=1 npm run test:integration -- perf` on a 1M-row table, optimized build: the first
    page 0–4 ms on every engine, a sorted first page 1–6 ms by key and 10–180 ms by an unindexed column, the
    count 2–50 ms; pages deep into the table cost the server's OFFSET (up to 0.3 s on MariaDB at the very end)
  - a query stops reading at the row limit instead of reading every row to count it: `SELECT *` on a 1M-row
    table with the limit at 100k went from 18 s to 1 s on SQL Server and from 2 s to 0.23 s on MariaDB and
    PostgreSQL. MariaDB and MySQL are told to send no more (`sql_select_limit`, which leaves subqueries,
    INSERT ... SELECT and routines alone); a cut-off result shows "1,000+" rows. "Most rows a query returns"
    now goes up to 250,000
  - the grid draws only the columns in view and redraws a row only when it changes: a scroll step on a 100k-row,
    40-column result went from 16–25 ms (p95 up to 42 ms) to 3–7 ms (p95 under 16 ms) in a development build
  - also: a new result opens scrolled to its top-left corner, and the header's corner stays put when scrolling
    sideways
- [x] README screenshots, CHANGELOG, CONTRIBUTING, SECURITY (2026-11-30)
  - `scripts/screenshots.mjs` takes the README's screenshots from the interface in the browser with headless
    Edge, so they can be taken again after a change
- [x] Released as 1.0.0 (2026-11-30): public repository, signed installer and updates on GitHub Releases
- [x] 1.1.0 (2026-11-30): SQL Server named instances (`host\INSTANCE`) through SQL Server Browser
- [x] 1.2.0 (2026-11-30): update window at start with the release notes, *Update now* / *Later* / *Skip this
  version*, and a setting to get a short notice instead (as in Inq and Logiq Studio)
- [x] 1.3.0 (2026-12-01): the interface in German, French and Spanish, following Windows' language or the one
  chosen in Settings; the backend's own error messages too; the installer in the same four languages
- [x] 1.4.0 (2026-12-01): SSH tunnels sign in with an SSH agent (OpenSSH agent, Pageant) and pass through a
  jump host; tested on CI against real OpenSSH servers
