import { t } from "../i18n";
import type { DbClient } from "../client";
import type {
  CellValue,
  ColumnInfo,
  DatabaseInfo,
  Engine,
  Family,
  ForeignKeyInfo,
  IndexInfo,
  IndexKind,
  ObjectRef,
  ObjectType,
  ReferentialAction,
  SchemaInfo,
  TableDetails,
  TableSummary,
} from "../types";

// ---------------------------------------------------------------------------
// Table designs: what the structure editor edits
// ---------------------------------------------------------------------------

export type DefaultValue =
  | { kind: "none" }
  | { kind: "null" }
  | { kind: "value"; value: string }
  | { kind: "expression"; sql: string };

export interface ColumnDesign {
  /** Stable id while editing; indexes and keys refer to columns by it. */
  key: string;
  /** The column as it is on the server; null for new columns. */
  original: ColumnInfo | null;
  name: string;
  type: string;
  nullable: boolean;
  default: DefaultValue;
  autoIncrement: boolean;
  primaryKey: boolean;
  comment: string;
  collation: string;
  onUpdate: string;
  /** Generated column expression; kept as is. */
  generated: string | null;
}

export interface IndexDesign {
  key: string;
  original: IndexInfo | null;
  name: string;
  /** Column keys. */
  columns: string[];
  kind: IndexKind;
  /** MySQL prefix lengths by column key. */
  lengths: Record<string, number>;
}

export interface ForeignKeyDesign {
  key: string;
  original: ForeignKeyInfo | null;
  name: string;
  /** Column keys. */
  columns: string[];
  refSchema: string | null;
  refTable: string;
  /** Column names in the referenced table. */
  refColumns: string[];
  onUpdate: ReferentialAction;
  onDelete: ReferentialAction;
}

export interface TableDesign {
  name: string;
  comment: string;
  engine: string;
  collation: string;
  columns: ColumnDesign[];
  indexes: IndexDesign[];
  foreignKeys: ForeignKeyDesign[];
}

/** Statements that carry out a change, with anything worth knowing first. */
export interface Plan {
  statements: string[];
  /**
   * The statements as shown to people, when they differ from what runs:
   * passwords are masked here, so they never reach the screen, the
   * clipboard or a query tab.
   */
  display?: string[];
  /** All or nothing: run inside a transaction. */
  transactional: boolean;
  /** Run before and after the transaction, e.g. SQLite pragmas. */
  before: string[];
  after: string[];
  warnings: string[];
  /** Where it must run, when that isn't the connection's own database (Postgres grants on tables). */
  database?: string;
}

// ---------------------------------------------------------------------------
// Browsing and editing rows
// ---------------------------------------------------------------------------

export interface SortSpec {
  column: string;
  dir: "asc" | "desc";
}

export interface PageQuery {
  where: string;
  orderBy: SortSpec[];
  limit: number;
  offset: number;
  /** Also select the row's physical id (Postgres ctid, SQLite rowid). */
  rowId: string | null;
}

/** Identifies one row for UPDATE and DELETE. */
export interface RowKey {
  values: { column: string; value: CellValue; type: string }[];
  /** No unique key, so match every column and touch one row at most. */
  limitOne: boolean;
}

/** A value to write: SQL literal text, or a raw expression. */
export type WriteValue = { kind: "value"; value: CellValue; type: string } | { kind: "sql"; sql: string };

// ---------------------------------------------------------------------------
// Server administration
// ---------------------------------------------------------------------------

export interface GridData {
  columns: string[];
  rows: (string | null)[][];
}

export interface CreateDatabaseOptions {
  charset?: string;
  collation?: string;
  owner?: string;
  template?: string;
  encoding?: string;
}

export interface Maintenance {
  id: string;
  label: string;
  description: string;
  sql: (ref: ObjectRef) => string[];
}

export interface TypeGroup {
  label: string;
  types: string[];
}

export type Runner = DbClient;

// ---------------------------------------------------------------------------
// Functions, procedures, sequences, triggers, types and events
// ---------------------------------------------------------------------------

export type SchemaItemKind = "function" | "procedure" | "trigger" | "sequence" | "type" | "event" | "macro";

/** Something in a schema (or MySQL database) besides tables and views. */
export interface SchemaItem {
  kind: SchemaItemKind;
  name: string;
  /** Unique among items of its kind here: a signature for overloaded functions, the table for a trigger. */
  id: string;
  /** Shown after the name: arguments, "on orders", "enum"… */
  detail: string | null;
  /** The table a trigger belongs to. */
  table?: string | null;
}

/** The order and names of the explorer's groups. */
export const SCHEMA_ITEM_GROUPS: { kind: SchemaItemKind; label: string }[] = [
  { kind: "function", label: t("Functions") },
  { kind: "procedure", label: t("Procedures") },
  { kind: "macro", label: t("Macros") },
  { kind: "trigger", label: t("Triggers") },
  { kind: "event", label: t("Events") },
  { kind: "sequence", label: t("Sequences") },
  { kind: "type", label: t("Types") },
];

export interface Dialect {
  engine: Engine;
  family: Family;
  label: string;
  /** False for SQLite, where the file is the database. DuckDB lists its attached files. */
  hasDatabases: boolean;
  /** Postgres, DuckDB and SQL Server. */
  hasSchemas: boolean;
  defaultSchema: string | null;
  systemDatabases: string[];
  supports: {
    columnOrder: boolean;
    comments: boolean;
    engines: boolean;
    collations: boolean;
    transactionalDdl: boolean;
    onUpdate: boolean;
    renameDatabase: boolean;
    renameView: boolean;
    processes: boolean;
    variables: boolean;
    users: boolean;
  };
  typeGroups: TypeGroup[];
  indexKinds: IndexKind[];
  referentialActions: ReferentialAction[];
  maintenance: Maintenance[];
  /** CodeMirror dialect and sql-formatter language. */
  editorDialect: "MySQL" | "MariaSQL" | "PostgreSQL" | "SQLite" | "MSSQL";
  formatterLanguage: "mysql" | "mariadb" | "postgresql" | "sqlite" | "duckdb" | "transactsql";

  quote(name: string): string;
  qualify(ref: ObjectRef): string;
  literal(value: string): string;
  /** A cell value as SQL: NULL, a number, a quoted string or a binary literal. */
  valueSql(value: CellValue, type: string): string;
  defaultSql(d: DefaultValue, type: string): string | null;
  parseDefault(column: ColumnInfo): DefaultValue;

  // Introspection
  listDatabases(r: Runner, withStats: boolean): Promise<DatabaseInfo[]>;
  listSchemas(r: Runner, database: string): Promise<SchemaInfo[]>;
  /** Tables and views; sizes and row estimates only when `withStats`, as they can be slow. */
  listObjects(r: Runner, database: string, schema: string | null, withStats?: boolean): Promise<TableSummary[]>;
  describe(r: Runner, ref: ObjectRef, type: ObjectType): Promise<TableDetails>;
  ddl(r: Runner, ref: ObjectRef, type: ObjectType): Promise<string>;
  /** Functions, procedures, triggers, sequences, types and events in a schema (or MySQL database). */
  listSchemaItems?(r: Runner, database: string, schema: string | null): Promise<SchemaItem[]>;
  /**
   * The statement that creates it. Functions, procedures, triggers and events are written to replace
   * the old one when run again; sequences and types aren't, as most engines can't replace them.
   */
  schemaItemDdl?(r: Runner, database: string, schema: string | null, item: SchemaItem): Promise<string>;
  dropSchemaItem?(database: string, schema: string | null, item: SchemaItem): string[];
  /** Tables and their columns, for autocomplete. */
  completion(r: Runner, database: string): Promise<Record<string, string[]>>;
  charsets?(r: Runner): Promise<{ charset: string; collations: string[]; defaultCollation: string }[]>;
  engines?(r: Runner): Promise<string[]>;

  // Rows
  selectPage(ref: ObjectRef, q: PageQuery): string;
  count(ref: ObjectRef, where: string): string;
  /** Rough row count from the server's statistics; null when unknown. */
  estimateRows(r: Runner, ref: ObjectRef): Promise<number | null>;
  insertRow(ref: ObjectRef, values: { column: string; value: WriteValue }[]): string;
  updateRow(ref: ObjectRef, values: { column: string; value: WriteValue }[], key: RowKey): string;
  deleteRow(ref: ObjectRef, key: RowKey): string;
  /** Column to select as the physical row id when there's no key. */
  rowIdColumn(details: TableDetails): string | null;

  // Structure
  createDatabase(name: string, options: CreateDatabaseOptions): string[];
  dropDatabase(name: string, serverVersion: string): string[];
  createSchema(name: string): string[];
  dropSchema(name: string, cascade: boolean): string[];
  createTable(ref: ObjectRef, design: TableDesign): Plan;
  alterTable(ref: ObjectRef, design: TableDesign, details: TableDetails): Plan;
  dropObject(ref: ObjectRef, type: ObjectType): string[];
  truncate(ref: ObjectRef): string[];
  rename(ref: ObjectRef, type: ObjectType, newName: string): string[];
  copyTable(r: Runner, ref: ObjectRef, newName: string, withData: boolean): Promise<string[]>;

  // Server
  processes?(r: Runner): Promise<GridData & { idColumn: number }>;
  killProcess?(id: string, queryOnly: boolean): string;
  variables?(r: Runner): Promise<GridData>;
}
