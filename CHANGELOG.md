# Changelog

## 1.4.0 — 2026-12-01

### Added
- **SSH agent**: an SSH tunnel can sign in with the keys in the OpenSSH Authentication Agent or Pageant (or
  the agent `SSH_AUTH_SOCK` names), so no key file or passphrase is kept in Atomiq Studio. Connections
  imported from DBeaver with agent sign-in keep it.
- **Jump host**: an SSH tunnel can pass through another SSH server first (`user@host:port`, like OpenSSH's
  `-J`), signed in to the same way. Each host's key is checked against `known_hosts`, and the first time
  you're asked about each one.
- CI now tests the tunnels against real OpenSSH servers and `ssh-agent`: a password, a key and the agent,
  directly and through a jump host, to a MySQL server behind them.

## 1.3.0 — 2026-12-01

### Added
- **German, French and Spanish**: the whole interface, its messages and the errors Atomiq Studio writes itself
  are translated (about 1,400 texts), as in Inq and Logiq Studio. It starts in Windows' display language, or
  English when that isn't one of the four; **Settings › Language** chooses another, and *Restart now* applies
  it straight away. Key names follow the keyboard too (*Strg*, *Entf* in German).
- The manual opens in the interface's language, and the German, French and Spanish manuals name buttons and
  menus the way the interface now shows them.
- The installer speaks English, German, Spanish or French, following Windows.

### Fixed
- Two warnings in the account editor still said “DB Studio”.

## 1.2.0 — 2026-11-30

### Added
- **Update window**: when a newer version is out, Atomiq Studio asks at start and shows what's new in it.
  *Update now* downloads it with a progress bar, installs it and restarts; *Later* asks again next start;
  *Skip this version* waits for the one after it. *Don't ask at start*, or *Ask about updates at start* in
  Settings › Updates, turns it into a short notice instead.

### Changed
- Installed copies look for a new version at every start, not once a day.

## 1.1.0 — 2026-11-30

### Added
- **SQL Server named instances**: a server written as `host\INSTANCE` (or `.\INSTANCE`, `(local)\INSTANCE`) with
  no port connects through SQL Server Browser, which tells the instance's port, so a dynamic port no longer has
  to be looked up and typed in. A port you enter still wins. HeidiSQL and DBeaver imports keep the instance name.
- The connection dialog notices a `host\INSTANCE` address while another database is chosen, and offers to switch
  to SQL Server.

## 1.0.0 — 2026-11-30

The first public release: everything on the v1.0 roadmap is done.

### Added
- **Manual**: the whole app explained in English, German, Spanish and French, inside it with `F1` (or the book
  in the top bar), and in `docs/` on GitHub. It opens in your system's language; you can switch.
- **Keyboard shortcuts**: every one of them on a single sheet, `Shift+F1`.
- **Screen readers**: grids are labelled and announce the cell you move to, whether they can be edited, and
  multiple selection; a query's outcome and a table's row count are read out when they change.
- Integration tests: schema diff, data compare and the table designer run against MariaDB, MySQL, PostgreSQL and
  SQL Server (in Docker on CI) and against SQLite and DuckDB files.
- README screenshots, CONTRIBUTING and SECURITY.

### Changed
- `F1` opens the manual instead of the command palette (`Ctrl+Shift+P` still finds commands).
- Queries stop reading at the row limit, so `SELECT *` on a large table no longer fetches every row: 18× faster on
  SQL Server, about 9× on MariaDB and PostgreSQL. A cut-off result shows its count as "1,000+". The row limit
  goes up to 250,000.
- The grid draws only the columns in view and only the rows that changed, so wide results scroll smoothly.

### Fixed
- A new query result opened at the previous result's scroll position.
- The grid's top-left corner scrolled away sideways with the column headers.
- Schema diff on DuckDB created sequences in the schema the script ran in, not the target schema.
- Schema diff on SQLite kept showing a change for a column declared UNIQUE after the script had run.
- The table designer on DuckDB couldn't rename, retype or drop columns, or change NOT NULL, on a table with
  indexes; it now drops the indexes first and makes them again.

## 0.5.0 — 2026-11-24

The first release with an installer.

### Added
- **Installer and updates**: a Windows installer (no administrator rights needed) in the Graphiq style.
  Installed copies check GitHub Releases once a day and offer new versions, which install on their own; only
  versions signed with the project's key install. Settings › Updates checks on demand.
- **Open database files from Explorer**: "Open with Atomiq Studio" on SQLite and DuckDB files (`.db`,
  `.sqlite`, `.sqlite3`, `.db3`, `.duckdb`, `.ddb`) and in their "Open with" list. An app already chosen for
  those files stays the default; where there's none, Windows uses Atomiq Studio. The file's kind is read from its first bytes, so a DuckDB file named `.db` opens as DuckDB. A file
  that already has a saved connection opens with it.
- **One window**: starting Atomiq Studio again (or opening another file) brings the open window to the front
  and opens the file there.
- **Schema diff** between two schemas or databases, with a migration script that makes the target match:
  tables, views, routines, triggers, sequences and types, in an order that runs, in one transaction where
  the engine allows.
- **Data compare** between two tables: rows matched by a key and compared as data, with an INSERT / UPDATE /
  DELETE script that syncs the target.
- **Charts** from query results: bar, line and scatter, with hover read-outs and SVG / PNG export.
- **ER diagrams** of a schema, laid out automatically, with draggable tables and SVG / PNG export.
- **Explorer**: functions, procedures, triggers, sequences, types and events under each schema.
- **Own title bar**, as in Logiq, Inq and Disq Studio.

## 0.4.0 — 2026-11-19

### Added
- **SQL Server** (2012 and later, Azure SQL Database), with Windows sign-in, logins, roles and permissions.
- **DuckDB** files, with attached databases.
- **SSH tunnels**, client certificates and custom CA files.
- **Connection groups**, and importing connections from DBeaver, HeidiSQL and `pgpass`.
- Reconnecting after a dropped connection.

## 0.3.0 — 2026-11-06

### Added
- **Table designer**: columns, indexes and foreign keys, previewed as SQL before saving.
- Create, drop and rename databases, schemas, tables and views; truncate, copy and maintain tables.
- **Server overview**: databases, activity (with kill), users and roles, server settings.

## 0.2.0 — 2026-11-05

### Added
- Value panel for long text, binary values, JSON and dates; export and import (CSV, TSV, JSON, SQL).
- Query history, Explain and Analyze with a plan view, SQL formatting, open and save `.sql` files.

## 0.1.0 — 2026-11-05

### Added
- MariaDB, MySQL, PostgreSQL and SQLite; explorer, data grid with staged edits committed in one transaction,
  SQL editor with autocomplete, Graphite and Porcelain themes.
