// ---------------------------------------------------------------------------
// Connections
// ---------------------------------------------------------------------------

export type Engine = "mariadb" | "mysql" | "postgres" | "sqlite" | "duckdb" | "mssql";

/** Engines that share a dialect. */
export type Family = "mysql" | "postgres" | "sqlite" | "duckdb" | "mssql";

/** libpq-style: "prefer" and "require" don't check the certificate. */
export type SslMode = "disable" | "prefer" | "require" | "verify-full";

export type ConnectionColor = "none" | "red" | "orange" | "yellow" | "green" | "teal" | "blue" | "purple";

/** "agent": the keys held by the OpenSSH Authentication Agent or Pageant. */
export type SshAuth = "password" | "key" | "agent";

/** Reaching the database through an SSH server. The password or key passphrase lives in Credential Manager. */
export interface SshSettings {
  enabled: boolean;
  host: string;
  port: number;
  user: string;
  auth: SshAuth;
  /** Private key file, for `auth: "key"`. */
  keyFile: string;
  /** Reach the SSH host through this server first (OpenSSH's `-J`): `user@host:port`, empty for none. */
  jump?: string;
  /** Remember the SSH password or key passphrase. */
  savePassword: boolean;
}

/** A saved connection. Passwords live in Windows Credential Manager. */
export interface Connection {
  id: string;
  name: string;
  engine: Engine;
  host: string;
  port: number;
  user: string;
  savePassword: boolean;
  /** Database to open first; empty for the server default. */
  database: string;
  ssl: SslMode;
  /** SQLite or DuckDB database file. */
  file: string;
  readOnly: boolean;
  /** MariaDB and SQL Server: sign in with the Windows account instead of a password. */
  windowsAuth?: boolean;
  color: ConnectionColor;
  lastUsed?: number;
  /** Folder in the explorer; empty or missing for none. */
  group?: string;
  /** CA certificate file to check the server against. */
  sslCa?: string;
  /** Client certificate: .p12 / .pfx, or PEM with `sslKey`. */
  sslCert?: string;
  sslKey?: string;
  ssh?: SshSettings;
}

export interface SshConfig {
  host: string;
  port: number;
  user: string;
  auth: SshAuth;
  password: string;
  keyFile: string;
  passphrase: string;
  jump: string;
  /** Host key fingerprints the user accepted (not yet in known_hosts). */
  trustHostKeys: string[];
}

export interface ConnectConfig {
  engine: Engine;
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  ssl: SslMode;
  file: string;
  createFile: boolean;
  readOnly: boolean;
  timeoutSecs: number;
  sslCa: string;
  sslCert: string;
  sslKey: string;
  ssh: SshConfig | null;
  /** SQL Server: sign in as the Windows user. */
  windowsAuth: boolean;
}

export interface ConnectResult {
  sessionId: string;
  serverVersion: string;
  database: string | null;
  encrypted: boolean;
  /** Connected through an SSH tunnel. */
  tunneled: boolean;
}

// ---------------------------------------------------------------------------
// Running statements
// ---------------------------------------------------------------------------

export type ValueKind = "number" | "text" | "binary" | "bool" | "date" | "json" | "other";

export interface ResultColumn {
  name: string;
  typeName: string;
  kind: ValueKind;
}

export interface BinaryCell {
  hex: string;
  len: number;
  truncated: boolean;
}

export interface LongTextCell {
  text: string;
  len: number;
  truncated: true;
}

/** Numbers arrive as text so nothing loses precision. */
export type CellValue = null | string | BinaryCell | LongTextCell;

export interface SqlError {
  message: string;
  code: string | null;
  /** 1-based character position in the statement. */
  position: number | null;
  detail: string | null;
  hint: string | null;
}

export interface StatementResult {
  index: number;
  columns: ResultColumn[];
  rows: CellValue[][];
  hasRows: boolean;
  truncated: boolean;
  rowCount: number;
  affectedRows: number | null;
  lastInsertId: number | null;
  warnings: number;
  message: string | null;
  durationMs: number;
  error: SqlError | null;
}

export interface RunResponse {
  results: StatementResult[];
  database: string | null;
  inTransaction: boolean;
  /** The tab's own connection had dropped and was reopened (session state is gone). */
  reconnected?: boolean;
}

export interface Target {
  database?: string | null;
  /** A dedicated connection kept under this key, one per query tab. */
  pin?: string | null;
}

export interface RunOptions {
  maxRows?: number;
  continueOnError?: boolean;
  textLimit?: number;
  transaction?: boolean;
  /**
   * Read every row even past maxRows, so all are counted and later result sets still arrive
   * (SQL Server sends a measured plan after the rows). Otherwise reading stops at maxRows and
   * `truncated` says there were more.
   */
  readAll?: boolean;
}

export type ExportFormat = "csv" | "tsv" | "json" | "sql";

export interface ExportOptions {
  format: ExportFormat;
  path: string;
  append?: boolean;
  header?: boolean;
  bom?: boolean;
  nullText?: string;
  /** For SQL: the quoted table name to insert into. */
  table?: string;
  rowsPerInsert?: number;
}

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------

/** Points at a table or view. `schema` is null where there are no schemas. */
export interface ObjectRef {
  database: string;
  schema: string | null;
  name: string;
}

export type ObjectType = "table" | "view";

export interface DatabaseInfo {
  name: string;
  isSystem: boolean;
  charset?: string | null;
  collation?: string | null;
  owner?: string | null;
  sizeBytes?: number | null;
  tables?: number | null;
}

export interface SchemaInfo {
  name: string;
  isSystem: boolean;
  owner?: string | null;
}

export interface TableSummary {
  name: string;
  schema: string | null;
  type: ObjectType;
  /** Estimate from the server's statistics. */
  rows: number | null;
  dataBytes: number | null;
  indexBytes: number | null;
  engine?: string | null;
  collation?: string | null;
  comment?: string | null;
  updated?: string | null;
}

export interface ColumnInfo {
  name: string;
  /** Full type as written in DDL, e.g. "varchar(255)" or "int(10) unsigned". */
  type: string;
  nullable: boolean;
  /** The default as a SQL expression, or null when there is none. */
  default: string | null;
  autoIncrement: boolean;
  comment: string;
  collation?: string | null;
  /** MySQL: ON UPDATE expression. */
  onUpdate?: string | null;
  /** Generated column: the part after GENERATED ALWAYS AS, e.g. "(a + b) STORED". */
  generated?: string | null;
  primaryKey: boolean;
  /** Postgres: how the column auto-increments. */
  identity?: "always" | "by default" | "serial" | null;
}

export type IndexKind = "index" | "unique" | "fulltext" | "spatial";

export interface IndexInfo {
  name: string;
  columns: string[];
  kind: IndexKind;
  primary: boolean;
  /** Postgres: backed by a UNIQUE constraint rather than a plain index. */
  constraint?: boolean;
  method?: string | null;
  /** MySQL prefix lengths, per column. */
  lengths?: (number | null)[];
  /** Exact CREATE INDEX statement, where the server provides one. */
  definition?: string | null;
}

export type ReferentialAction = "NO ACTION" | "RESTRICT" | "CASCADE" | "SET NULL" | "SET DEFAULT";

export interface ForeignKeyInfo {
  name: string;
  columns: string[];
  refSchema: string | null;
  refTable: string;
  refColumns: string[];
  onUpdate: ReferentialAction;
  onDelete: ReferentialAction;
}

export interface TableOptions {
  engine?: string | null;
  collation?: string | null;
  comment?: string | null;
  autoIncrement?: number | null;
}

export interface TableDetails {
  ref: ObjectRef;
  type: ObjectType;
  columns: ColumnInfo[];
  indexes: IndexInfo[];
  foreignKeys: ForeignKeyInfo[];
  options: TableOptions;
  /** Postgres: name of the primary key constraint. */
  primaryKeyName?: string | null;
  /** SQLite: table has an implicit rowid. */
  hasRowId?: boolean;
  /** SQLite: the CREATE TABLE statement and the table's triggers. */
  sql?: string | null;
  triggers?: string[];
}

// ---------------------------------------------------------------------------
// App state
// ---------------------------------------------------------------------------

export type ThemePreference = "system" | "light" | "dark";

export interface Settings {
  /** "system" follows Windows' display language. */
  language: "system" | "en" | "de" | "es" | "fr";
  theme: ThemePreference;
  pageSize: number;
  maxResultRows: number;
  confirmDataChanges: boolean;
  showSystemObjects: boolean;
  uppercaseKeywords: boolean;
  editorFontSize: number;
  /** Ask at start whether to install a newer version (off: a short notice only). */
  updatePrompt: boolean;
}

export interface Prefs {
  sidebarOpen: boolean;
  sidebarWidth: number;
  resultsHeight: number;
}

export interface HistoryEntry {
  sql: string;
  database: string | null;
  at: number;
  ok: boolean;
  durationMs: number;
}
