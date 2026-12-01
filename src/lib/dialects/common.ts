import { isNumericLiteral, quoteString } from "../sql";
import type { CellValue, Family, IndexInfo, ObjectRef, TableDetails } from "../types";
import type {
  ColumnDesign,
  DefaultValue,
  Dialect,
  ForeignKeyDesign,
  IndexDesign,
  Plan,
  RowKey,
  SortSpec,
  TableDesign,
  WriteValue,
} from "./types";
import { t } from "../i18n";

let counter = 0;
export function newKey(): string {
  counter += 1;
  return `k${counter}_${Math.random().toString(36).slice(2, 8)}`;
}

export function emptyPlan(): Plan {
  return { statements: [], transactional: false, before: [], after: [], warnings: [] };
}

export function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}

const NUMERIC_TYPE = /^\s*(tiny|small|medium|big)?int|^\s*integer|^\s*(decimal|numeric|dec|fixed|float|double|real|bit|serial|bigserial|smallserial|year|money|number)\b/i;
const TEXT_TYPE = /^\s*(var)?char|^\s*(tiny|medium|long)?text|^\s*(enum|set|character|nchar|nvarchar|clob|citext|json)\b/i;

export function isNumericType(type: string): boolean {
  return NUMERIC_TYPE.test(type);
}

export function isTextType(type: string): boolean {
  return TEXT_TYPE.test(type);
}

export function binaryLiteral(hex: string, family: Family): string {
  if (family === "duckdb") return `'${hex.replace(/(..)/g, "\\x$1")}'::BLOB`;
  if (family === "mssql") return `0x${hex}`;
  return family === "postgres" ?`'\\x${hex}'::bytea` : `X'${hex}'`;
}

export function valueSqlFor(family: Family, value: CellValue, type: string): string {
  if (value === null) return "NULL";
  if (typeof value === "string") {
    return isNumericType(type) && isNumericLiteral(value) ? value.trim() : quoteString(value, family);
  }
  if ("hex" in value) return binaryLiteral(value.hex, family);
  return quoteString(value.text, family);
}

export function writeSql(d: Dialect, v: WriteValue): string {
  if (v.kind === "sql") return v.sql;
  return d.valueSql(v.value, v.type);
}

export function whereKey(d: Dialect, key: RowKey): string {
  return key.values
    .map(({ column, value, type }) =>
      value === null ? `${d.quote(column)} IS NULL` : `${d.quote(column)} = ${d.valueSql(value, type)}`,
    )
    .join(" AND ");
}

/**
 * Reads a default written as SQL — a quoted literal, a number, NULL or an
 * expression — as the structure editor shows it.
 */
export function parseSqlDefault(raw: string | null): DefaultValue {
  if (raw == null) return { kind: "none" };
  const text = raw.trim();
  if (/^NULL(::[\w\s."[\]()]+)?$/i.test(text)) return { kind: "null" };
  const quoted = /^'((?:[^'\\]|''|\\.)*)'(::[\w\s."[\]()]+)?$/s.exec(text);
  if (quoted) {
    return { kind: "value", value: quoted[1].replace(/''/g, "'").replace(/\\(['\\])/g, "$1") };
  }
  const bare = text.replace(/^\((.*)\)$/s, "$1").replace(/^'(.*)'::\w+$/, "$1");
  if (isNumericLiteral(bare)) return { kind: "value", value: bare.trim() };
  return { kind: "expression", sql: text };
}

export function sameDefault(a: DefaultValue, b: DefaultValue): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "value" && b.kind === "value") return a.value === b.value;
  if (a.kind === "expression" && b.kind === "expression") return a.sql.trim() === b.sql.trim();
  return true;
}

function normType(t: string): string {
  return t.replace(/\s+/g, " ").trim().toLowerCase();
}

export function columnChanged(c: ColumnDesign, d: Dialect): boolean {
  const o = c.original;
  if (!o) return true;
  return (
    c.name !== o.name ||
    normType(c.type) !== normType(o.type) ||
    c.nullable !== o.nullable ||
    !sameDefault(c.default, d.parseDefault(o)) ||
    c.autoIncrement !== o.autoIncrement ||
    c.comment !== (o.comment ?? "") ||
    (c.collation || "") !== (o.collation ?? "") ||
    (c.onUpdate || "") !== (o.onUpdate ?? "")
  );
}

/** Column names by design key; unknown keys (expressions) pass through. */
export function nameOf(design: TableDesign, key: string): string {
  return design.columns.find((c) => c.key === key)?.name ?? key;
}

export function indexChanged(i: IndexDesign, originalKeys: Map<string, string>): boolean {
  const o = i.original;
  if (!o) return true;
  const before = o.columns.map((n) => originalKeys.get(n) ?? n);
  return i.name !== o.name || i.kind !== o.kind || !sameList(i.columns, before);
}

export function foreignKeyChanged(f: ForeignKeyDesign, originalKeys: Map<string, string>): boolean {
  const o = f.original;
  if (!o) return true;
  const before = o.columns.map((n) => originalKeys.get(n) ?? n);
  return (
    f.name !== o.name ||
    !sameList(f.columns, before) ||
    f.refTable !== o.refTable ||
    (f.refSchema ?? null) !== (o.refSchema ?? null) ||
    !sameList(f.refColumns, o.refColumns) ||
    f.onUpdate !== o.onUpdate ||
    f.onDelete !== o.onDelete
  );
}

/** Maps the server's column names to design keys, for comparing. */
export function originalKeyMap(design: TableDesign): Map<string, string> {
  const map = new Map<string, string>();
  for (const c of design.columns) if (c.original) map.set(c.original.name, c.key);
  return map;
}

export function primaryKeyOf(details: TableDetails): string[] {
  const pk = details.indexes.find((i) => i.primary);
  if (pk) return pk.columns;
  return details.columns.filter((c) => c.primaryKey).map((c) => c.name);
}

/**
 * The design's primary key, in the original order when the same columns
 * are still the key, otherwise in column order.
 */
export function designPrimaryKey(design: TableDesign, details: TableDetails | null): string[] {
  const keys = design.columns.filter((c) => c.primaryKey).map((c) => c.key);
  if (details) {
    const map = originalKeyMap(design);
    const before = primaryKeyOf(details).map((n) => map.get(n) ?? n);
    if (before.length === keys.length && before.every((k) => keys.includes(k))) return before;
  }
  return keys;
}

export function primaryKeyChanged(design: TableDesign, details: TableDetails): boolean {
  const map = originalKeyMap(design);
  const before = primaryKeyOf(details).map((n) => map.get(n) ?? n);
  return !sameList(designPrimaryKey(design, details), before);
}

export function designFromDetails(details: TableDetails, d: Dialect): TableDesign {
  const keyByName = new Map<string, string>();
  const columns: ColumnDesign[] = details.columns.map((c) => {
    const key = newKey();
    keyByName.set(c.name, key);
    return {
      key,
      original: c,
      name: c.name,
      type: c.type,
      nullable: c.nullable,
      default: d.parseDefault(c),
      autoIncrement: c.autoIncrement,
      primaryKey: c.primaryKey,
      comment: c.comment ?? "",
      collation: c.collation ?? "",
      onUpdate: c.onUpdate ?? "",
      generated: c.generated ?? null,
    };
  });
  const indexes: IndexDesign[] = details.indexes
    .filter((i) => !i.primary)
    .map((i: IndexInfo) => {
      const cols = i.columns.map((n) => keyByName.get(n) ?? n);
      const lengths: Record<string, number> = {};
      i.lengths?.forEach((len, idx) => {
        if (len) lengths[cols[idx]] = len;
      });
      return { key: newKey(), original: i, name: i.name, columns: cols, kind: i.kind, lengths };
    });
  const foreignKeys: ForeignKeyDesign[] = details.foreignKeys.map((f) => ({
    key: newKey(),
    original: f,
    name: f.name,
    columns: f.columns.map((n) => keyByName.get(n) ?? n),
    refSchema: f.refSchema,
    refTable: f.refTable,
    refColumns: [...f.refColumns],
    onUpdate: f.onUpdate,
    onDelete: f.onDelete,
  }));
  return {
    name: details.ref.name,
    comment: details.options.comment ?? "",
    engine: details.options.engine ?? "",
    collation: details.options.collation ?? "",
    columns,
    indexes,
    foreignKeys,
  };
}

export function newColumn(d: Dialect, partial: Partial<ColumnDesign> = {}): ColumnDesign {
  return {
    key: newKey(),
    original: null,
    name: "",
    type: { postgres: "text", sqlite: "TEXT", duckdb: "VARCHAR", mssql: "nvarchar(255)", mysql: "varchar(255)" }[d.family],
    nullable: true,
    default: { kind: "none" },
    autoIncrement: false,
    primaryKey: false,
    comment: "",
    collation: "",
    onUpdate: "",
    generated: null,
    ...partial,
  };
}

/** A new table starts with an auto-incrementing id. */
export function emptyDesign(d: Dialect): TableDesign {
  const idType = { postgres: "bigint", sqlite: "INTEGER", duckdb: "BIGINT", mssql: "int", mysql: "int unsigned" }[d.family];
  return {
    name: "",
    comment: "",
    engine: "",
    collation: "",
    columns: [newColumn(d, { name: "id", type: idType, nullable: false, autoIncrement: true, primaryKey: true })],
    indexes: [],
    foreignKeys: [],
  };
}

/** Problems that stop a design from being saved. */
export function validateDesign(design: TableDesign, d: Dialect): string[] {
  const problems: string[] = [];
  if (!design.name.trim()) problems.push(t("Give the table a name."));
  if (design.columns.length === 0) problems.push(t("Add at least one column."));
  const seen = new Set<string>();
  for (const [i, c] of design.columns.entries()) {
    const label = c.name.trim() || t("Column {0}", i + 1);
    if (!c.name.trim()) problems.push(t("{0} needs a name.", label));
    else if (seen.has(c.name.toLowerCase())) problems.push(t("There are two columns called “{0}”.", c.name));
    seen.add(c.name.toLowerCase());
    if (!c.type.trim()) problems.push(t("{0} needs a type.", label));
    if (c.default.kind === "null" && !c.nullable) problems.push(t("{0} can't default to NULL when it doesn't allow NULL.", label));
  }
  const autos = design.columns.filter((c) => c.autoIncrement);
  if (autos.length > 1) problems.push(t("Only one column can auto-increment."));
  if (autos.length === 1 && (d.family === "mysql" || d.family === "sqlite") && !autos[0].primaryKey) {
    const inIndex = design.indexes.some((i) => i.columns[0] === autos[0].key);
    if (!inIndex) problems.push(t("The auto-increment column “{0}” must be part of the primary key.", autos[0].name));
  }
  if (d.family === "sqlite" && autos.length === 1) {
    const pk = design.columns.filter((c) => c.primaryKey);
    if (pk.length !== 1 || !/^integer$/i.test(autos[0].type.trim())) {
      problems.push(t("In SQLite, only a single INTEGER primary key column can auto-increment."));
    }
  }
  for (const [i, idx] of design.indexes.entries()) {
    if (idx.columns.length === 0) problems.push(t("Index {0} needs at least one column.", idx.name || i + 1));
  }
  for (const [i, fk] of design.foreignKeys.entries()) {
    const label = fk.name || t("Foreign key {0}", i + 1);
    if (fk.columns.length === 0 || !fk.refTable || fk.refColumns.length === 0) {
      problems.push(t("{0} needs columns, a table and the columns it points to.", label));
    } else if (fk.columns.length !== fk.refColumns.length) {
      problems.push(t("{0} must point to as many columns as it uses.", label));
    }
  }
  return problems;
}

/** Every row, for exporting: the page query without paging. */
export function selectAllSql(d: Dialect, ref: ObjectRef, where: string, orderBy: SortSpec[]): string {
  const w = where.trim() ? ` WHERE ${where.trim()}` : "";
  const o = orderBy.length ? ` ORDER BY ${orderBy.map((s) => `${d.quote(s.column)} ${s.dir.toUpperCase()}`).join(", ")}` : "";
  return `SELECT * FROM ${d.qualify(ref)}${w}${o}`;
}

/**
 * Existing columns that become NOT NULL and have a default: rows that are NULL
 * there now get the default first, or the change would fail on them.
 * Uses the columns' current names, so it runs before any rename.
 */
export function fillNullsFirst(d: Dialect, ref: ObjectRef, design: TableDesign): string[] {
  return design.columns.flatMap((c) => {
    if (!c.original || !c.original.nullable || c.nullable || c.generated) return [];
    const value = d.defaultSql(c.default, c.type);
    if (!value || value === "NULL") return [];
    const col = d.quote(c.original.name);
    return [`UPDATE ${d.qualify(ref)} SET ${col} = ${value} WHERE ${col} IS NULL`];
  });
}

/** For copying rows into a rebuilt table: the old column, or its default where it was NULL and no longer may be. */
export function copyExpression(d: Dialect, c: ColumnDesign): string {
  const col = d.quote(c.original!.name);
  if (!c.original!.nullable || c.nullable) return col;
  const value = d.defaultSql(c.default, c.type);
  return value && value !== "NULL" ? `COALESCE(${col}, ${value})` : col;
}

/** A starting query for a new query tab: the first rows of a table or view. */
export function sampleQuery(d: Dialect, ref: ObjectRef, rows = 100): string {
  return d.family === "mssql" ? `SELECT TOP (${rows}) * FROM ${d.qualify(ref)};` : `SELECT * FROM ${d.qualify(ref)} LIMIT ${rows};`;
}
