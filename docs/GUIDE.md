# Atomiq Studio manual

Atomiq Studio is a client for MariaDB, MySQL, PostgreSQL, SQL Server, SQLite and DuckDB. You browse and edit tables in a grid, write and run SQL, change structure, and compare schemas and data. Every change you make in a grid is staged first and then saved in one transaction: all of it, or none of it. This manual goes through the window first, then through the things you do most.

## The window

- **The bar at the top** shows the connection of the tab you're on and, for servers, its database. On the right are the theme switch and the settings.
- **The explorer on the left** lists your connections and, below each open one, its databases, schemas, tables, views and the rest. `Ctrl+B` shows and hides it; drag its edge to make it wider.
- **The middle** holds tabs: tables, queries, diagrams, comparisons and server overviews. `Ctrl+Tab` moves to the next tab and `Ctrl+W` closes one. Open tabs come back the next time you start.
- **The command palette** (`Ctrl+P`) finds any table or view by typing part of its name. Start with `>`, or press `Ctrl+Shift+P`, to find a command instead.

## Connections

Press `Ctrl+N`, or **+** above the explorer, for a new connection. Choose the engine, then fill in the server, port, user and password, or paste a whole address such as `postgres://user@host:5432/shop` into the server field. **Test** tries the connection without saving it.

- **Passwords** are kept in Windows Credential Manager, not in a file. Leave the password empty to be asked each time.
- **Encryption**: *Prefer* uses TLS when the server offers it, *Require* insists on it, and *Verify* also checks the server's certificate. Certificate files (a CA, or a client certificate and key) go in the same section.
- **SSH tunnel**: reach a server that is only visible from another machine. Sign in with a password, a key file, or the keys in your **SSH agent** (the OpenSSH Authentication Agent or Pageant, whichever is running). A **Jump host** (`user@host:port`, like OpenSSH's `-J`) is passed through first and signed in to the same way. The first time, Atomiq Studio shows each host's fingerprint and remembers it in `known_hosts`.
- **SQL Server** can sign you in as your Windows account, and so can **MariaDB** where the server allows it.
- **SQL Server named instances**: write the server as `host\INSTANCE`, for example `sql01\SQLEXPRESS`, and leave the port empty. Atomiq Studio asks SQL Server Browser for the instance's port each time it connects, so it still works after the port changes. A port you enter wins; through an SSH tunnel you have to enter it.
- **Read-only** connections refuse anything that would change data or structure.
- **Colour and group**: a colour marks the connection everywhere it appears, so a production server is hard to mistake. Groups fold connections into folders in the explorer.

**Import connections** (in the palette, or the button above the explorer) reads DBeaver, HeidiSQL and `pgpass`, with their folders, tunnels and saved passwords.

If the network drops, the next statement reconnects by itself. A query tab that had a transaction open says so, because that transaction is gone.

## SQLite and DuckDB files

A SQLite or DuckDB connection is a file. Choose an existing one, or a new name to create it. Right-click a `.db`, `.sqlite`, `.sqlite3`, `.db3`, `.duckdb` or `.ddb` file in Explorer and choose **Open with Atomiq Studio** (on Windows 11, under *Show more options*). The kind of file is read from its first bytes, so a DuckDB file named `.db` still opens as DuckDB. A file that already has a connection opens with it; otherwise a connection named after the file is added. If Atomiq Studio is already running, the file opens in that window.

## The explorer

Click a connection to connect, and click again on the arrow to fold it. Under a database or schema you find its tables and views, then functions, procedures, triggers, sequences, types and events. Opening one of those shows its definition as SQL you can change and run.

Type in **Filter tables** to narrow the tree; `↓` moves from the filter into the tree, and `Esc` clears it. Right-click anything for what you can do with it: open its data, structure or DDL, start a query, copy its name, rename, duplicate, empty or delete it, run maintenance, compare it, or draw an ER diagram.

## Browsing a table

Opening a table shows its rows a page at a time; the status bar shows which rows you see, how many there are, and how long it took. **Structure** shows the columns, indexes and foreign keys, and **DDL** the statement that creates the table.

- **Sort**: click a column header; `Shift`+click adds a second column to the sort.
- **Filter**: type a condition in the **WHERE** box, such as `total > 100 AND status = 'paid'`, and press `Enter`. The filter chips below it build the same thing without typing.
- **Pages**: the arrows at the bottom right. **Settings → Rows per page** sets how many.
- **Follow a foreign key**: a cell that points to another table has a small arrow; click it to open the row it points to.
- **Look at a value**: `Shift+Enter` opens the value panel with the whole text, JSON laid out, binary as hex, or a date.
- **Copy**: `Ctrl+C` copies the cell, or the selected rows as tab-separated text. Right-click a row to copy it as JSON, Markdown or `INSERT` statements.

## Editing data

Edits are staged, not saved straight away. Double-click a cell, press `F2` or `Enter`, or just start typing. `Enter` keeps the new value and moves down, `Tab` moves right, and `Esc` drops the edit. Edited cells turn orange; new rows have a `+` in the margin, and rows to delete are crossed out.

- **Add a row** with **Add row** above the grid.
- **Delete rows**: select them in the margin (`Shift` and `Ctrl` add to the selection) and press `Del`.
- **NULL**: right-click a cell and choose *Set to NULL*.

When you're done, **Commit** (`Ctrl+S`) saves every change in one transaction. If one of them fails, none is saved and you see which one and why. **Review SQL** shows the statements before they run, and **Discard** forgets the changes. A row is found by its primary key, or by a unique key without NULLs. Without either, SQLite, PostgreSQL and DuckDB use their internal row id, and MariaDB, MySQL and SQL Server match the row by all its values. Views, and tables on read-only connections, can't be edited.

## Running queries

`Ctrl+T` opens a query tab on the current connection and database. The editor colours SQL in your engine's dialect and suggests tables, columns and keywords as you type (`Ctrl+Space` asks for suggestions).

- `Ctrl+Enter` runs the statement at the cursor, or the selection.
- `Ctrl+Shift+Enter` or `F5` runs everything in the tab, one statement after another.
- `Shift+Alt+F` formats the SQL.
- **Explain** (`Ctrl+Shift+E`) shows how the server will run the statement, as a plan you can unfold. **Analyze** (`Ctrl+Shift+Alt+E`) runs it to measure it; statements that change data run inside a transaction that's rolled back.

Each statement that returns rows gets a result tab; **Messages** lists what every statement did and how long it took. A query returns at most 1,000 rows unless you raise that in **Settings → Data**; a result that was cut off says so, with a `+` after its count. **Stop** cancels a running statement.

Statements that drop, truncate, or change rows without a `WHERE` ask before they run. `BEGIN` in a query tab keeps that tab's transaction open, and the toolbar then shows **Commit** and **Roll back**.

Results can be copied, exported, or shown as a **chart** (bar, line or scatter), which saves as SVG or PNG. `Ctrl+O` opens a `.sql` file and `Ctrl+S` saves the tab to one. **History** (`Ctrl+H`) lists the statements you've run, to run them again.

## Changing structure

**Structure** on a table, or **New table** in the palette or the explorer's menu, opens the table designer: columns with their types, defaults and NULLs, indexes, and foreign keys. **Review** shows the SQL it will run, and saving runs it in one transaction where the engine allows. The explorer's menus also create, rename and delete databases, schemas, tables and views, duplicate a table (with or without its rows), empty one, and run maintenance such as `ANALYZE` or `VACUUM`.

**Server overview** (on a server connection's menu) shows its databases with their sizes, the sessions running now (and can end one), users and roles with their permissions, and the server's settings.

## Comparing schemas and data

**Compare schema…** (on a database or schema, or in the palette) compares two schemas or databases, on the same server or on two. Pick the source and the target, then **Compare**: the list shows every table, view, routine, trigger, sequence and type that would be created, changed or dropped, and the script that makes the target match the source. Untick what you want to leave alone. **Open in query tab** puts the script in an editor to read and run. Read it first: a dropped table or column takes its data with it.

**Compare data…** (on a table) compares the rows of two tables, matched by their primary key or a unique key you choose. Rows are compared as data, so `1.50` and `1.5`, or the same JSON in another order, are equal. The script inserts, updates and deletes what's needed to make the target's rows match.

## ER diagrams

**ER diagram** (on a schema, or in the palette) draws the tables of a schema and the foreign keys between them, laid out automatically. Drag tables to arrange them, scroll to zoom, and save the diagram as SVG or PNG.

## Exporting and importing

**Export** (on a table, or on a result) writes rows to CSV, TSV, JSON or SQL `INSERT` statements; for a table, either all of it or only the rows the filter lets through. **Import** reads a CSV or TSV file into a table: choose the separator, whether the first line has column names and whether empty cells are NULL, then which table column each file column goes into.

## Settings and updates

`Ctrl+,` opens the settings: the theme (Graphite, dark, or Porcelain, light), the editor's font size, whether formatting writes keywords in capitals, rows per page, the most rows a query returns, and whether system databases and schemas show in the explorer.

The interface is in English, German, Spanish or French. It follows Windows' display language unless you choose one under **Settings → Language**; the change shows when the app starts again, and **Restart now** does that at once.

Installed copies look for a new version each time they start. When there is one, a window says so and shows what's new: **Update now** installs it and restarts the app, **Later** asks again next start, and **Skip this version** stops asking until the one after it. Tick **Don't ask at start**, or switch off *Ask about updates at start* in the settings, to get a short notice instead. **Settings → Updates** looks right away and installs too. Only versions signed with the project's key are installed.

## Keyboard shortcuts

`Shift+F1` shows all of them in the app. The ones you'll use most:

| Key | What it does |
| --- | --- |
| `Ctrl+P` | Go to a table or view |
| `Ctrl+Shift+P` | Find a command |
| `Ctrl+N` | New connection |
| `Ctrl+T` | New query |
| `Ctrl+Enter` | Run the statement at the cursor |
| `Ctrl+Shift+Enter`, `F5` | Run everything in the query tab |
| `Ctrl+S` | Commit staged changes, or save the query to a file |
| `F5` | Reload a table |
| `F2`, `Enter` | Edit the cell |
| `Shift+Enter` | Show the whole value |
| `Del` | Mark the selected rows for deletion |
| `Ctrl+W` | Close the tab |
| `Ctrl+B` | Show or hide the explorer |
| `F1` | This manual |
