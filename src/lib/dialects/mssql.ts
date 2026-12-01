import { t } from "../i18n";
import { isNumericLiteral, quoteIdent, quoteString } from "../sql";
import type { ColumnInfo, ForeignKeyInfo, IndexInfo, ObjectRef, ReferentialAction, TableDetails, TableSummary } from "../types";
import {
  columnChanged,
  designPrimaryKey,
  emptyPlan,
  fillNullsFirst,
  foreignKeyChanged,
  indexChanged,
  isNumericType,
  nameOf,
  originalKeyMap,
  primaryKeyChanged,
  primaryKeyOf,
  sameDefault,
  valueSqlFor,
  whereKey,
  writeSql,
} from "./common";
import type { ColumnDesign, DefaultValue, Dialect, ForeignKeyDesign, IndexDesign, Plan, TableDesign } from "./types";

const q = (name: string) => quoteIdent(name, "mssql");
const lit = (value: string) => quoteString(value, "mssql");
const num = (v: string | null | undefined) => (v == null || v === "" ? null : Number(v));
const bool = (v: string | null | undefined) => v === "1" || v === "true";
const lines = (v: string | null | undefined) => (v ? v.split("\n") : []);

/** Rows joined by newlines, in a way SQL Server 2012 understands (STRING_AGG came in 2017). */
const joined = (select: string) => `STUFF((${select} FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 1, '')`;

const ACTIONS: Record<string, ReferentialAction> = {
  NO_ACTION: "NO ACTION",
  CASCADE: "CASCADE",
  SET_NULL: "SET NULL",
  SET_DEFAULT: "SET DEFAULT",
};

/** The table's description, kept as the MS_Description extended property like SSMS does. */
const DESCRIPTION = "N'MS_Description'";

/**
 * SQL Server stores defaults wrapped in brackets: ((0)), (N'abc'), (getdate()).
 * Unwraps them and reads literals as values.
 */
export function parseMssqlDefault(raw: string | null): DefaultValue {
  if (raw == null) return { kind: "none" };
  let text = raw.trim();
  while (/^\(.*\)$/s.test(text) && balanced(text.slice(1, -1))) text = text.slice(1, -1).trim();
  if (/^NULL$/i.test(text)) return { kind: "null" };
  const quoted = /^N?'((?:[^']|'')*)'$/s.exec(text);
  if (quoted) return { kind: "value", value: quoted[1].replace(/''/g, "'") };
  if (isNumericLiteral(text)) return { kind: "value", value: text };
  return { kind: "expression", sql: text };
}

function balanced(text: string): boolean {
  let depth = 0;
  let quoted = false;
  for (const ch of text) {
    if (ch === "'") quoted = !quoted;
    if (quoted) continue;
    if (ch === "(") depth++;
    if (ch === ")" && --depth < 0) return false;
  }
  return depth === 0;
}

/** A column's type as written in DDL, from sys.columns. */
export function mssqlType(name: string, maxLength: number, precision: number, scale: number): string {
  const t = name.toLowerCase();
  if (["varchar", "char", "varbinary", "binary"].includes(t)) return `${t}(${maxLength === -1 ? "max" : maxLength})`;
  if (t === "nvarchar" || t === "nchar") return `${t}(${maxLength === -1 ? "max" : maxLength / 2})`;
  if (t === "decimal" || t === "numeric") return `${t}(${precision},${scale})`;
  if ((t === "datetime2" || t === "time" || t === "datetimeoffset") && scale !== 7) return `${t}(${scale})`;
  if (t === "float" && precision !== 53) return `float(${precision})`;
  return t;
}

export function mssqlDialect(): Dialect {
  const qualify = (ref: ObjectRef) => (ref.schema ? `${q(ref.schema)}.${q(ref.name)}` : q(ref.name));
  /** OBJECT_ID(N'[schema].[name]') */
  const objectId = (ref: ObjectRef) => `OBJECT_ID(${lit(qualify(ref))})`;

  function defaultSql(d: DefaultValue, type: string): string | null {
    switch (d.kind) {
      case "none":
        return null;
      case "null":
        return "NULL";
      case "value":
        return isNumericType(type) && isNumericLiteral(d.value) ? d.value.trim() : lit(d.value);
      case "expression":
        return d.sql.trim();
    }
  }

  function columnDef(c: ColumnDesign): string {
    const parts = [q(c.name.trim())];
    if (c.generated) {
      parts.push(`AS ${c.generated}`);
      return parts.join(" ");
    }
    parts.push(c.type.trim());
    if (c.collation) parts.push(`COLLATE ${c.collation}`);
    if (c.autoIncrement) parts.push("IDENTITY(1,1)");
    parts.push(c.nullable ? "NULL" : "NOT NULL");
    const def = c.autoIncrement ? null : defaultSql(c.default, c.type);
    if (def != null) parts.push(`DEFAULT ${def}`);
    return parts.join(" ");
  }

  function indexStatement(design: TableDesign, idx: IndexDesign, table: string, tableName: string): string {
    const cols = idx.columns.map((k) => (design.columns.some((c) => c.key === k) ? q(nameOf(design, k)) : k)).join(", ");
    // SQL Server needs a name for every index.
    const name = idx.name.trim() || `IX_${tableName}_${idx.columns.map((k) => nameOf(design, k)).join("_")}`;
    return `CREATE ${idx.kind === "unique" ? "UNIQUE " : ""}INDEX ${q(name)} ON ${table} (${cols})`;
  }

  function fkClause(design: TableDesign, fk: ForeignKeyDesign, schema: string | null): string {
    const cols = fk.columns.map((k) => q(nameOf(design, k))).join(", ");
    const refSchema = fk.refSchema ?? schema;
    const target = refSchema ? `${q(refSchema)}.${q(fk.refTable)}` : q(fk.refTable);
    const name = fk.name.trim() ? `CONSTRAINT ${q(fk.name.trim())} ` : "";
    return `${name}FOREIGN KEY (${cols}) REFERENCES ${target} (${fk.refColumns.map(q).join(", ")}) ON UPDATE ${fk.onUpdate} ON DELETE ${fk.onDelete}`;
  }

  /** Adds, changes or removes a description on the table or one of its columns. */
  function describeStatement(ref: ObjectRef, column: string | null, before: string, after: string): string | null {
    if (before === after) return null;
    const target = [`N'SCHEMA', ${lit(ref.schema ?? "dbo")}`, `N'TABLE', ${lit(ref.name)}`];
    if (column) target.push(`N'COLUMN', ${lit(column)}`);
    if (!after) return `EXEC sp_dropextendedproperty ${DESCRIPTION}, ${target.join(", ")}`;
    const proc = before ? "sp_updateextendedproperty" : "sp_addextendedproperty";
    return `EXEC ${proc} ${DESCRIPTION}, ${lit(after)}, ${target.join(", ")}`;
  }

  /** Drops whatever default constraint a column has; its name is generated, so it's looked up. */
  function dropDefault(ref: ObjectRef, column: string): string {
    return `DECLARE @df sysname = (SELECT d.name FROM sys.default_constraints d WHERE d.parent_object_id = ${objectId(ref)} AND d.parent_column_id = COLUMNPROPERTY(${objectId(ref)}, ${lit(column)}, 'ColumnId'));
DECLARE @drop nvarchar(max) = N'ALTER TABLE ${qualify(ref).replace(/'/g, "''")} DROP CONSTRAINT ' + QUOTENAME(@df);
IF @drop IS NOT NULL EXEC(@drop)`;
  }

  /** sp_rename takes the old name as one string: N'schema.table' or N'schema.table.column'. */
  const renameTarget = (ref: ObjectRef, column?: string) => lit([qualify(ref), column ? q(column) : null].filter(Boolean).join("."));

  const dialect: Dialect = {
    engine: "mssql",
    family: "mssql",
    label: "SQL Server",
    hasDatabases: true,
    hasSchemas: true,
    defaultSchema: "dbo",
    systemDatabases: ["master", "model", "msdb", "tempdb"],
    supports: {
      columnOrder: false,
      comments: true,
      engines: false,
      collations: false,
      transactionalDdl: true,
      onUpdate: false,
      renameDatabase: false,
      renameView: true,
      processes: true,
      variables: true,
      users: true,
    },
    typeGroups: [
      { label: t("Numbers"), types: ["int", "bigint", "smallint", "tinyint", "decimal(18,2)", "float", "real", "money"] },
      { label: t("Text"), types: ["nvarchar(255)", "nvarchar(max)", "varchar(255)", "nchar(10)", "uniqueidentifier", "xml"] },
      { label: t("Date and time"), types: ["datetime2", "date", "time", "datetimeoffset", "datetime"] },
      { label: t("Other"), types: ["bit", "varbinary(max)", "binary(16)", "sql_variant", "rowversion"] },
    ],
    indexKinds: ["index", "unique"],
    referentialActions: ["NO ACTION", "CASCADE", "SET NULL", "SET DEFAULT"],
    maintenance: [
      {
        id: "statistics",
        label: t("Update statistics"),
        description: t("Refreshes the statistics the query optimizer uses."),
        sql: (ref) => [`UPDATE STATISTICS ${qualify(ref)}`],
      },
      {
        id: "rebuild",
        label: t("Rebuild indexes"),
        description: t("Rebuilds every index on the table, removing fragmentation. Can lock the table while it runs."),
        sql: (ref) => [`ALTER INDEX ALL ON ${qualify(ref)} REBUILD`],
      },
      {
        id: "reorganize",
        label: t("Reorganize indexes"),
        description: t("Defragments the indexes in place, without long locks."),
        sql: (ref) => [`ALTER INDEX ALL ON ${qualify(ref)} REORGANIZE`],
      },
      {
        id: "check",
        label: t("Check"),
        description: t("Checks the table and its indexes for corruption."),
        sql: (ref) => [`DBCC CHECKTABLE (${lit(qualify(ref))})`],
      },
    ],
    editorDialect: "MSSQL",
    formatterLanguage: "transactsql",

    quote: q,
    qualify,
    literal: lit,
    valueSql: (value, type) => valueSqlFor("mssql", value, type),
    defaultSql,
    parseDefault: (c: ColumnInfo) => (c.autoIncrement ? { kind: "none" } : parseMssqlDefault(c.default)),

    async listDatabases(r, withStats) {
      const rows = await r.rows(
        withStats
          ? `SELECT d.name, SUSER_SNAME(d.owner_sid) AS owner, d.collation_name AS collation,
               (SELECT CAST(SUM(CAST(f.size AS bigint)) * 8192 AS bigint) FROM sys.master_files f WHERE f.database_id = d.database_id) AS size,
               CASE WHEN d.database_id <= 4 THEN 1 ELSE 0 END AS sys
             FROM sys.databases d WHERE d.state = 0 AND HAS_DBACCESS(d.name) = 1 ORDER BY d.name`
          : `SELECT name, CASE WHEN database_id <= 4 THEN 1 ELSE 0 END AS sys
             FROM sys.databases WHERE state = 0 AND HAS_DBACCESS(name) = 1 ORDER BY name`,
      );
      return rows.map((row) => ({
        name: row.name ?? "",
        owner: row.owner,
        charset: null,
        collation: row.collation,
        sizeBytes: num(row.size),
        isSystem: bool(row.sys),
      }));
    },

    async listSchemas(r, database) {
      const rows = await r.rows(
        `SELECT s.name, USER_NAME(s.principal_id) AS owner,
           CASE WHEN s.schema_id >= 16384 OR s.name IN ('sys', 'INFORMATION_SCHEMA', 'guest') THEN 1 ELSE 0 END AS sys
         FROM sys.schemas s ORDER BY s.name`,
        database,
      );
      return rows.map((row) => ({ name: row.name ?? "", owner: row.owner, isSystem: bool(row.sys) }));
    },

    async listObjects(r, database, schema, withStats = false) {
      const stats = withStats
        ? `, (SELECT SUM(p.rows) FROM sys.partitions p WHERE p.object_id = o.object_id AND p.index_id IN (0, 1)) AS row_count,
             (SELECT SUM(a.used_pages) * 8192 FROM sys.partitions p JOIN sys.allocation_units a ON a.container_id = p.partition_id
                WHERE p.object_id = o.object_id AND p.index_id IN (0, 1)) AS data_bytes,
             (SELECT SUM(a.used_pages) * 8192 FROM sys.partitions p JOIN sys.allocation_units a ON a.container_id = p.partition_id
                WHERE p.object_id = o.object_id AND p.index_id > 1) AS index_bytes,
             CAST(ep.value AS nvarchar(max)) AS comment`
        : "";
      const join = withStats
        ? "LEFT JOIN sys.extended_properties ep ON ep.class = 1 AND ep.major_id = o.object_id AND ep.minor_id = 0 AND ep.name = N'MS_Description'"
        : "";
      const rows = await r.rows(
        `SELECT o.name, o.type AS kind${stats}
         FROM sys.objects o ${join}
         WHERE o.schema_id = SCHEMA_ID(${lit(schema ?? "dbo")}) AND o.type IN ('U', 'V') AND o.is_ms_shipped = 0
         ORDER BY o.name`,
        database,
      );
      return rows.map(
        (row): TableSummary => ({
          name: row.name ?? "",
          schema,
          type: (row.kind ?? "").trim() === "V" ? "view" : "table",
          rows: num(row.row_count),
          dataBytes: num(row.data_bytes),
          indexBytes: num(row.index_bytes),
          engine: null,
          comment: row.comment,
        }),
      );
    },

    async describe(r, ref, type) {
      const id = objectId(ref);
      const [cols, idx, fks, info] = await Promise.all([
        r.rows(
          `SELECT c.name, TYPE_NAME(c.user_type_id) AS type_name, c.max_length, c.precision, c.scale, c.is_nullable, c.is_identity,
             OBJECT_DEFINITION(c.default_object_id) AS def, cc.definition AS computed, cc.is_persisted,
             CASE WHEN c.collation_name <> CAST(DATABASEPROPERTYEX(DB_NAME(), 'Collation') AS sysname) THEN c.collation_name END AS collation,
             CAST(ep.value AS nvarchar(max)) AS comment
           FROM sys.columns c
           LEFT JOIN sys.computed_columns cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id
           LEFT JOIN sys.extended_properties ep ON ep.class = 1 AND ep.major_id = c.object_id AND ep.minor_id = c.column_id AND ep.name = N'MS_Description'
           WHERE c.object_id = ${id}
           ORDER BY c.column_id`,
          ref.database,
        ),
        r.rows(
          `SELECT i.name, i.is_unique, i.is_primary_key, i.is_unique_constraint, i.type_desc,
             ${joined(`SELECT CHAR(10) + c.name FROM sys.index_columns ic JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
               WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND ic.is_included_column = 0 ORDER BY ic.key_ordinal`)} AS cols
           FROM sys.indexes i
           WHERE i.object_id = ${id} AND i.type > 0 AND i.is_hypothetical = 0
           ORDER BY i.is_primary_key DESC, i.name`,
          ref.database,
        ),
        r.rows(
          `SELECT fk.name, OBJECT_SCHEMA_NAME(fk.referenced_object_id) AS ref_schema, OBJECT_NAME(fk.referenced_object_id) AS ref_table,
             fk.update_referential_action_desc AS on_update, fk.delete_referential_action_desc AS on_delete,
             ${joined(`SELECT CHAR(10) + COL_NAME(fkc.parent_object_id, fkc.parent_column_id) FROM sys.foreign_key_columns fkc
               WHERE fkc.constraint_object_id = fk.object_id ORDER BY fkc.constraint_column_id`)} AS cols,
             ${joined(`SELECT CHAR(10) + COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) FROM sys.foreign_key_columns fkc
               WHERE fkc.constraint_object_id = fk.object_id ORDER BY fkc.constraint_column_id`)} AS ref_cols
           FROM sys.foreign_keys fk WHERE fk.parent_object_id = ${id} ORDER BY fk.name`,
          ref.database,
        ),
        r.rows(
          `SELECT CAST(value AS nvarchar(max)) AS comment FROM sys.extended_properties
           WHERE class = 1 AND major_id = ${id} AND minor_id = 0 AND name = N'MS_Description'`,
          ref.database,
        ),
      ]);

      const indexes: IndexInfo[] = idx.map((row) => ({
        name: row.name ?? "",
        columns: lines(row.cols),
        kind: bool(row.is_unique) ? "unique" : "index",
        primary: bool(row.is_primary_key),
        constraint: bool(row.is_primary_key) || bool(row.is_unique_constraint),
        method: (row.type_desc ?? "").toLowerCase().replace(/_/g, " ") || null,
        definition: null,
      }));
      const primary = indexes.find((i) => i.primary);
      const pk = new Set(primary?.columns ?? []);

      const columns: ColumnInfo[] = cols.map((row) => {
        const identity = bool(row.is_identity);
        const computed = row.computed ? `${row.computed}${bool(row.is_persisted) ? " PERSISTED" : ""}` : null;
        return {
          name: row.name ?? "",
          type: mssqlType(row.type_name ?? "", Number(row.max_length), Number(row.precision), Number(row.scale)),
          nullable: bool(row.is_nullable),
          default: row.def,
          autoIncrement: identity,
          identity: identity ? "by default" : null,
          comment: row.comment ?? "",
          collation: row.collation,
          generated: computed,
          primaryKey: pk.has(row.name ?? ""),
        };
      });

      const foreignKeys: ForeignKeyInfo[] = fks.map((row) => ({
        name: row.name ?? "",
        columns: lines(row.cols),
        refSchema: row.ref_schema === ref.schema ? null : row.ref_schema,
        refTable: row.ref_table ?? "",
        refColumns: lines(row.ref_cols),
        onUpdate: ACTIONS[row.on_update ?? ""] ?? "NO ACTION",
        onDelete: ACTIONS[row.on_delete ?? ""] ?? "NO ACTION",
      }));

      return {
        ref,
        type,
        columns,
        indexes,
        foreignKeys,
        options: { comment: info[0]?.comment ?? "" },
        primaryKeyName: primary?.name ?? null,
      } satisfies TableDetails;
    },

    async ddl(r, ref, type) {
      if (type === "view") {
        return ((await r.value(`SELECT OBJECT_DEFINITION(${objectId(ref)})`, ref.database)) ?? "").trim();
      }
      const details = await dialect.describe(r, ref, type);
      const seeds = await r.rows(
        `SELECT c.name, CAST(ic.seed_value AS nvarchar(40)) AS seed, CAST(ic.increment_value AS nvarchar(40)) AS step
         FROM sys.identity_columns ic JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
         WHERE ic.object_id = ${objectId(ref)}`,
        ref.database,
      );
      const seed = new Map(seeds.map((s) => [s.name ?? "", `IDENTITY(${s.seed ?? 1},${s.step ?? 1})`]));
      const table = qualify(ref);
      const body = details.columns.map((c) => {
        if (c.generated) return `  ${q(c.name)} AS ${c.generated}`;
        const parts = [q(c.name), c.type];
        if (c.collation) parts.push(`COLLATE ${c.collation}`);
        if (c.autoIncrement) parts.push(seed.get(c.name) ?? "IDENTITY(1,1)");
        parts.push(c.nullable ? "NULL" : "NOT NULL");
        if (c.default) parts.push(`DEFAULT ${c.default}`);
        return `  ${parts.join(" ")}`;
      });
      for (const i of details.indexes) {
        if (!i.constraint) continue;
        const kind = i.primary ? "PRIMARY KEY" : "UNIQUE";
        const clustered = i.method === "clustered" || i.method === "nonclustered" ? ` ${i.method.toUpperCase()}` : "";
        body.push(`  CONSTRAINT ${q(i.name)} ${kind}${clustered} (${i.columns.map(q).join(", ")})`);
      }
      for (const f of details.foreignKeys) {
        const target = f.refSchema ? `${q(f.refSchema)}.${q(f.refTable)}` : `${q(ref.schema ?? "dbo")}.${q(f.refTable)}`;
        body.push(
          `  CONSTRAINT ${q(f.name)} FOREIGN KEY (${f.columns.map(q).join(", ")}) REFERENCES ${target} (${f.refColumns.map(q).join(", ")})` +
            (f.onUpdate !== "NO ACTION" ? ` ON UPDATE ${f.onUpdate}` : "") +
            (f.onDelete !== "NO ACTION" ? ` ON DELETE ${f.onDelete}` : ""),
        );
      }
      const out = [`CREATE TABLE ${table} (\n${body.join(",\n")}\n);`];
      for (const i of details.indexes) {
        if (i.constraint) continue;
        const kind = i.method === "clustered" ? "CLUSTERED " : "";
        out.push(`CREATE ${i.kind === "unique" ? "UNIQUE " : ""}${kind}INDEX ${q(i.name)} ON ${table} (${i.columns.map(q).join(", ")});`);
      }
      const describeSql = describeStatement(ref, null, "", details.options.comment ?? "");
      if (describeSql) out.push(`${describeSql};`);
      for (const c of details.columns) {
        const s = describeStatement(ref, c.name, "", c.comment);
        if (s) out.push(`${s};`);
      }
      return out.join("\n\n");
    },

    async completion(r, database) {
      const rows = await r.rows(
        `SELECT s.name AS s, o.name AS t, c.name AS c
         FROM sys.columns c JOIN sys.objects o ON o.object_id = c.object_id JOIN sys.schemas s ON s.schema_id = o.schema_id
         WHERE o.type IN ('U', 'V') AND o.is_ms_shipped = 0
         ORDER BY s.name, o.name, c.column_id`,
        database,
      );
      const out: Record<string, string[]> = {};
      for (const row of rows) (out[row.s === "dbo" ? (row.t ?? "") : `${row.s}.${row.t}`] ??= []).push(row.c ?? "");
      return out;
    },

    selectPage(ref, p) {
      const where = p.where.trim() ? ` WHERE ${p.where.trim()}` : "";
      // OFFSET … FETCH needs an ORDER BY; (SELECT NULL) keeps the server's order.
      const order = p.orderBy.length ? p.orderBy.map((s) => `${q(s.column)} ${s.dir.toUpperCase()}`).join(", ") : "(SELECT NULL)";
      return `SELECT * FROM ${qualify(ref)}${where} ORDER BY ${order} OFFSET ${p.offset} ROWS FETCH NEXT ${p.limit} ROWS ONLY`;
    },

    async estimateRows(r, ref) {
      return num(
        await r.value(`SELECT SUM(rows) FROM sys.partitions WHERE object_id = ${objectId(ref)} AND index_id IN (0, 1)`, ref.database),
      );
    },

    count(ref, where) {
      return `SELECT COUNT_BIG(*) FROM ${qualify(ref)}${where.trim() ? ` WHERE ${where.trim()}` : ""}`;
    },

    insertRow(ref, values) {
      if (values.length === 0) return `INSERT INTO ${qualify(ref)} DEFAULT VALUES`;
      return `INSERT INTO ${qualify(ref)} (${values.map((v) => q(v.column)).join(", ")}) VALUES (${values
        .map((v) => writeSql(dialect, v.value))
        .join(", ")})`;
    },

    updateRow(ref, values, key) {
      const set = values.map((v) => `${q(v.column)} = ${writeSql(dialect, v.value)}`).join(", ");
      return `UPDATE${key.limitOne ? " TOP (1)" : ""} ${qualify(ref)} SET ${set} WHERE ${whereKey(dialect, key)}`;
    },

    deleteRow(ref, key) {
      return `DELETE${key.limitOne ? " TOP (1)" : ""} FROM ${qualify(ref)} WHERE ${whereKey(dialect, key)}`;
    },

    // SQL Server has no stable row id; rows without a key are matched on every column.
    rowIdColumn: () => null,

    createDatabase(name, o) {
      return [`CREATE DATABASE ${q(name)}${o.collation ? ` COLLATE ${o.collation}` : ""}`];
    },

    // Other connections would keep the database in use; this closes them first.
    dropDatabase: (name) => [`ALTER DATABASE ${q(name)} SET SINGLE_USER WITH ROLLBACK IMMEDIATE`, `DROP DATABASE ${q(name)}`],

    createSchema: (name) => [`CREATE SCHEMA ${q(name)}`],
    dropSchema: (name) => [`DROP SCHEMA ${q(name)}`],

    createTable(ref, design): Plan {
      const plan = emptyPlan();
      plan.transactional = true;
      const name = design.name.trim();
      const target = { ...ref, name };
      const table = qualify(target);
      const body = design.columns.map((c) => `  ${columnDef(c)}`);
      const pk = designPrimaryKey(design, null);
      if (pk.length) body.push(`  CONSTRAINT ${q(`PK_${name}`)} PRIMARY KEY (${pk.map((k) => q(nameOf(design, k))).join(", ")})`);
      for (const fk of design.foreignKeys) body.push(`  ${fkClause(design, fk, ref.schema)}`);
      plan.statements.push(`CREATE TABLE ${table} (\n${body.join(",\n")}\n)`);
      for (const idx of design.indexes) plan.statements.push(indexStatement(design, idx, table, name));
      const tableComment = describeStatement(target, null, "", design.comment);
      if (tableComment) plan.statements.push(tableComment);
      for (const c of design.columns) {
        const s = describeStatement(target, c.name.trim(), "", c.comment);
        if (s) plan.statements.push(s);
      }
      return plan;
    },

    alterTable(ref, design, details): Plan {
      const plan = emptyPlan();
      plan.transactional = true;
      const s = plan.statements;
      s.push(...fillNullsFirst(dialect, ref, design));
      const map = originalKeyMap(design);
      const table = qualify(ref);
      const alter = (clause: string) => s.push(`ALTER TABLE ${table} ${clause}`);

      const keptFks = new Set(design.foreignKeys.flatMap((f) => (f.original ? [f.original.name] : [])));
      for (const f of details.foreignKeys) if (!keptFks.has(f.name)) alter(`DROP CONSTRAINT ${q(f.name)}`);
      for (const f of design.foreignKeys) if (f.original && foreignKeyChanged(f, map)) alter(`DROP CONSTRAINT ${q(f.original.name)}`);

      const dropIndex = (i: IndexInfo) => {
        if (i.constraint) alter(`DROP CONSTRAINT ${q(i.name)}`);
        else s.push(`DROP INDEX ${q(i.name)} ON ${table}`);
      };
      const keptIdx = new Set(design.indexes.flatMap((i) => (i.original ? [i.original.name] : [])));
      for (const i of details.indexes) if (!i.primary && !keptIdx.has(i.name)) dropIndex(i);
      for (const i of design.indexes) if (i.original && indexChanged(i, map)) dropIndex(i.original);

      const pkChanged = primaryKeyChanged(design, details);
      if (pkChanged && primaryKeyOf(details).length && details.primaryKeyName) {
        alter(`DROP CONSTRAINT ${q(details.primaryKeyName)}`);
      }

      const kept = new Set(design.columns.flatMap((c) => (c.original ? [c.original.name] : [])));
      const dropped = details.columns.filter((c) => !kept.has(c.name));
      for (const c of dropped) {
        if (c.default) s.push(dropDefault(ref, c.name));
        alter(`DROP COLUMN ${q(c.name)}`);
      }

      let identityChanged = false;
      for (const c of design.columns) {
        const o = c.original;
        if (!o || !columnChanged(c, dialect)) continue;
        const name = c.name.trim();
        if (name !== o.name) s.push(`EXEC sp_rename ${renameTarget(ref, o.name)}, ${lit(name)}, N'COLUMN'`);
        if (c.autoIncrement !== o.autoIncrement) identityChanged = true;
        if (o.generated) continue;
        const typeChanged = c.type.trim().toLowerCase() !== o.type.toLowerCase();
        const collationChanged = (c.collation || "") !== (o.collation ?? "");
        if (typeChanged || collationChanged || c.nullable !== o.nullable) {
          const collate = c.collation ? ` COLLATE ${c.collation}` : "";
          alter(`ALTER COLUMN ${q(name)} ${c.type.trim()}${collate} ${c.nullable ? "NULL" : "NOT NULL"}`);
        }
        if (!c.autoIncrement && !sameDefault(c.default, dialect.parseDefault(o))) {
          if (o.default) s.push(dropDefault({ ...ref }, name));
          const def = defaultSql(c.default, c.type);
          if (def != null) alter(`ADD DEFAULT ${def} FOR ${q(name)}`);
        }
      }

      for (const c of design.columns) if (!c.original) alter(`ADD ${columnDef(c)}`);

      if (pkChanged) {
        const pk = designPrimaryKey(design, details);
        const pkName = details.primaryKeyName ?? `PK_${design.name.trim() || ref.name}`;
        if (pk.length) alter(`ADD CONSTRAINT ${q(pkName)} PRIMARY KEY (${pk.map((k) => q(nameOf(design, k))).join(", ")})`);
      }
      for (const i of design.indexes) if (!i.original || indexChanged(i, map)) s.push(indexStatement(design, i, table, design.name.trim() || ref.name));
      for (const f of design.foreignKeys) if (!f.original || foreignKeyChanged(f, map)) alter(`ADD ${fkClause(design, f, ref.schema)}`);

      for (const c of design.columns) {
        const st = describeStatement(ref, c.name.trim(), c.original?.comment ?? "", c.comment);
        if (st) s.push(st);
      }
      const tableComment = describeStatement(ref, null, details.options.comment ?? "", design.comment);
      if (tableComment) s.push(tableComment);
      if (design.name.trim() && design.name.trim() !== ref.name) s.push(`EXEC sp_rename ${renameTarget(ref)}, ${lit(design.name.trim())}`);

      if (identityChanged) {
        plan.warnings.push(
          t("SQL Server can't turn IDENTITY on or off for an existing column, so that change is left out. Add a new column, or copy the table, instead."),
        );
      }
      if (dropped.length) {
        plan.warnings.push(
          dropped.length === 1 ? t("Deleting the column {0} also deletes the data in it.", dropped.map((c) => `“${c.name}”`).join(", ")) : t("Deleting the columns {0} also deletes the data in them.", dropped.map((c) => `“${c.name}”`).join(", ")),
        );
      }
      if (design.columns.some((c) => c.original && c.type.trim().toLowerCase() !== c.original.type.toLowerCase())) {
        plan.warnings.push(t("Changing a column's type converts every value. If one can't be converted, nothing is changed."));
      }
      return plan;
    },

    dropObject: (ref, type) => [`DROP ${type === "view" ? "VIEW" : "TABLE"} ${qualify(ref)}`],
    truncate: (ref) => [`TRUNCATE TABLE ${qualify(ref)}`],
    rename: (ref, _type, newName) => [`EXEC sp_rename ${renameTarget(ref)}, ${lit(newName)}`],
    async copyTable(_r, ref, newName, withData) {
      // Copies the columns (and IDENTITY), not keys or indexes.
      return [`SELECT * INTO ${qualify({ ...ref, name: newName })} FROM ${qualify(ref)}${withData ? "" : " WHERE 1 = 0"}`];
    },

    async processes(r) {
      const rows = await r.rows(
        `SELECT s.session_id AS id, s.login_name AS [user], DB_NAME(s.database_id) AS [database], s.host_name AS client,
           s.program_name AS application, COALESCE(r.status, s.status) AS state,
           CONVERT(varchar(8), DATEADD(second, DATEDIFF(second, COALESCE(r.start_time, s.last_request_start_time), GETDATE()), 0), 108) AS duration,
           r.wait_type AS waiting, t.text AS query
         FROM sys.dm_exec_sessions s
         LEFT JOIN sys.dm_exec_requests r ON r.session_id = s.session_id
         OUTER APPLY sys.dm_exec_sql_text(r.sql_handle) t
         WHERE s.is_user_process = 1
         ORDER BY s.session_id`,
      );
      const columns = ["id", "user", "database", "client", "application", "state", "duration", "waiting", "query"];
      return { columns, rows: rows.map((row) => columns.map((c) => row[c] ?? null)), idColumn: 0 };
    },

    // SQL Server can only end the whole session.
    killProcess: (id) => `KILL ${Number(id)}`,

    async variables(r) {
      const rows = await r.rows(
        "SELECT name, CAST(value_in_use AS nvarchar(100)) AS value, description FROM sys.configurations ORDER BY name",
      );
      return {
        columns: [t("Setting"), t("Value"), t("Description")],
        rows: rows.map((row) => [row.name ?? "", row.value, row.description]),
      };
    },
  };
  return dialect;
}
