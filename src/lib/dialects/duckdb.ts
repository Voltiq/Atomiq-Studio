import { isNumericLiteral, quoteIdent, quoteString } from "../sql";
import type { ColumnInfo, ForeignKeyInfo, IndexInfo, ObjectRef, TableDetails, TableSummary } from "../types";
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
  parseSqlDefault,
  primaryKeyChanged,
  sameDefault,
  valueSqlFor,
  whereKey,
  writeSql,
} from "./common";
import { ROWID_ALIAS } from "./rowid";
import type { ColumnDesign, DefaultValue, Dialect, ForeignKeyDesign, IndexDesign, Plan, TableDesign } from "./types";
import { t } from "../i18n";

const q = (name: string) => quoteIdent(name, "duckdb");
const lit = (value: string) => quoteString(value, "duckdb");
const num = (v: string | null | undefined) => (v == null || v === "" ? null : Number(v));
const bool = (v: string | null | undefined) => v === "true" || v === "t" || v === "1";
const lines = (v: string | null | undefined) => (v ? v.split("\n") : []);

/** A list column as newline-separated text. */
const joined = (expr: string) => `array_to_string(${expr}, chr(10))`;

/** The sequence a designed auto-increment column numbers from. */
const sequenceName = (table: string, column: string) => `${table}_${column}_seq`;

const NEXTVAL = /^nextval\('(.+)'\)$/i;

export function duckdbDialect(): Dialect {
  const qualify = (ref: ObjectRef) => (ref.schema ? `${q(ref.schema)}.${q(ref.name)}` : q(ref.name));
  /** The catalog functions' filter for one table. */
  const where = (ref: ObjectRef) =>
    `database_name = ${lit(ref.database)} AND schema_name = ${lit(ref.schema ?? "main")} AND table_name = ${lit(ref.name)}`;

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

  function sequenceRef(ref: ObjectRef, table: string, column: string): string {
    const name = q(sequenceName(table, column));
    return ref.schema ? `${q(ref.schema)}.${name}` : name;
  }

  function columnDef(c: ColumnDesign, ref: ObjectRef, table: string): string {
    const parts = [q(c.name.trim()), c.type.trim()];
    if (c.collation) parts.push(`COLLATE ${c.collation}`);
    if (c.generated) parts.push(`GENERATED ALWAYS AS ${c.generated}`);
    if (!c.nullable) parts.push("NOT NULL");
    const def = c.autoIncrement
      ? `nextval(${lit(sequenceRef(ref, table, c.name.trim()).replace(/"/g, ""))})`
      : c.generated
        ? null
        : defaultSql(c.default, c.type);
    if (def != null) parts.push(`DEFAULT ${def}`);
    return parts.join(" ");
  }

  function indexStatement(design: TableDesign, idx: IndexDesign, table: string, tableName: string): string {
    const cols = idx.columns.map((k) => (design.columns.some((c) => c.key === k) ? q(nameOf(design, k)) : k)).join(", ");
    // DuckDB needs a name for every index.
    const name = idx.name.trim() || `${tableName}_${idx.columns.map((k) => nameOf(design, k)).join("_")}_idx`;
    return `CREATE ${idx.kind === "unique" ? "UNIQUE " : ""}INDEX ${q(name)} ON ${table} (${cols})`;
  }

  function fkClause(design: TableDesign, fk: ForeignKeyDesign, schema: string | null): string {
    const cols = fk.columns.map((k) => q(nameOf(design, k))).join(", ");
    const refSchema = fk.refSchema ?? schema;
    const target = refSchema ? `${q(refSchema)}.${q(fk.refTable)}` : q(fk.refTable);
    return `FOREIGN KEY (${cols}) REFERENCES ${target} (${fk.refColumns.map(q).join(", ")})`;
  }

  function commentStatements(table: string, design: TableDesign, onlyChanged: boolean): string[] {
    const out: string[] = [];
    for (const c of design.columns) {
      const before = c.original?.comment ?? "";
      if (onlyChanged ? c.comment !== before : c.comment) {
        out.push(`COMMENT ON COLUMN ${table}.${q(c.name.trim())} IS ${c.comment ? lit(c.comment) : "NULL"}`);
      }
    }
    return out;
  }

  const dialect: Dialect = {
    engine: "duckdb",
    family: "duckdb",
    label: "DuckDB",
    hasDatabases: true,
    hasSchemas: true,
    defaultSchema: "main",
    systemDatabases: ["system", "temp"],
    supports: {
      columnOrder: false,
      comments: true,
      engines: false,
      collations: false,
      transactionalDdl: true,
      onUpdate: false,
      renameDatabase: false,
      renameView: true,
      processes: false,
      variables: true,
      users: false,
    },
    typeGroups: [
      { label: t("Numbers"), types: ["INTEGER", "BIGINT", "SMALLINT", "HUGEINT", "DECIMAL(18,3)", "DOUBLE", "FLOAT"] },
      { label: t("Text"), types: ["VARCHAR", "UUID", "JSON"] },
      { label: t("Date and time"), types: ["TIMESTAMP", "TIMESTAMPTZ", "DATE", "TIME", "INTERVAL"] },
      { label: t("Nested"), types: ["VARCHAR[]", "INTEGER[]", "STRUCT(a INTEGER, b VARCHAR)", "MAP(VARCHAR, INTEGER)"] },
      { label: t("Other"), types: ["BOOLEAN", "BLOB", "BIT"] },
    ],
    indexKinds: ["index", "unique"],
    referentialActions: ["NO ACTION"],
    maintenance: [
      {
        id: "analyze",
        label: t("Analyze"),
        description: t("Refreshes the statistics the planner uses."),
        sql: (ref) => [`ANALYZE ${qualify(ref)}`],
      },
      {
        id: "checkpoint",
        label: t("Checkpoint"),
        description: t("Writes pending changes from the write-ahead log into the database file."),
        sql: (ref) => [`CHECKPOINT ${q(ref.database)}`],
      },
    ],
    editorDialect: "PostgreSQL",
    formatterLanguage: "duckdb",

    quote: q,
    qualify,
    literal: lit,
    valueSql: (value, type) => valueSqlFor("duckdb", value, type),
    defaultSql,
    parseDefault: (c: ColumnInfo) => (c.identity === "serial" ? { kind: "none" } : parseSqlDefault(c.default)),

    async listDatabases(r, withStats) {
      const rows = await r.rows(
        withStats
          ? `SELECT d.database_name AS name, d.path, d.internal, d.readonly,
               s.used_blocks * s.block_size AS size
             FROM duckdb_databases() d LEFT JOIN pragma_database_size() s ON s.database_name = d.database_name
             ORDER BY d.internal, d.database_name`
          : "SELECT database_name AS name, internal FROM duckdb_databases() ORDER BY internal, database_name",
      );
      return rows.map((row) => ({
        name: row.name ?? "",
        owner: null,
        charset: null,
        collation: null,
        sizeBytes: num(row.size),
        isSystem: bool(row.internal),
      }));
    },

    async listSchemas(r, database) {
      const rows = await r.rows(
        `SELECT schema_name AS name, internal FROM duckdb_schemas() WHERE database_name = ${lit(database)} ORDER BY schema_name`,
        database,
      );
      return rows.map((row) => ({
        name: row.name ?? "",
        owner: null,
        isSystem: bool(row.internal) || ["information_schema", "pg_catalog"].includes(row.name ?? ""),
      }));
    },

    async listObjects(r, database, schema, withStats = false) {
      const filter = `database_name = ${lit(database)} AND schema_name = ${lit(schema ?? "main")}`;
      const rows = await r.rows(
        `SELECT table_name AS name, 'table' AS kind, ${withStats ? "estimated_size" : "NULL"} AS row_count, comment
           FROM duckdb_tables() WHERE ${filter} AND NOT internal
         UNION ALL
         SELECT view_name, 'view', NULL, comment FROM duckdb_views() WHERE ${filter} AND NOT internal
         ORDER BY 1`,
        database,
      );
      return rows.map((row): TableSummary => ({
        name: row.name ?? "",
        schema,
        type: row.kind === "view" ? "view" : "table",
        rows: num(row.row_count),
        dataBytes: null,
        indexBytes: null,
        engine: null,
        comment: row.comment,
      }));
    },

    async describe(r, ref, type) {
      const filter = where(ref);
      const [cols, cons, idx, info] = await Promise.all([
        r.rows(
          `SELECT column_name AS name, data_type AS type, is_nullable AS nullable, column_default AS def, comment
           FROM duckdb_columns() WHERE ${filter} ORDER BY column_index`,
          ref.database,
        ),
        type === "table"
          ? r.rows(
              `SELECT constraint_type AS kind, constraint_name AS name, ${joined("constraint_column_names")} AS cols,
                 referenced_table AS ref_table, ${joined("referenced_column_names")} AS ref_cols
               FROM duckdb_constraints() WHERE ${filter} AND constraint_type IN ('PRIMARY KEY', 'UNIQUE', 'FOREIGN KEY')
               ORDER BY constraint_index`,
              ref.database,
            )
          : Promise.resolve([]),
        type === "table"
          ? r.rows(
              `SELECT index_name AS name, is_unique, is_primary, ${joined("expressions")} AS cols, sql
               FROM duckdb_indexes() WHERE ${filter} ORDER BY index_name`,
              ref.database,
            )
          : Promise.resolve([]),
        r.rows(
          type === "view"
            ? `SELECT comment FROM duckdb_views() WHERE database_name = ${lit(ref.database)} AND schema_name = ${lit(ref.schema ?? "main")} AND view_name = ${lit(ref.name)}`
            : `SELECT comment FROM duckdb_tables() WHERE ${filter}`,
          ref.database,
        ),
      ]);

      const indexes: IndexInfo[] = [];
      for (const row of cons) {
        if (row.kind === "FOREIGN KEY") continue;
        indexes.push({
          name: row.name ?? (row.kind === "PRIMARY KEY" ? "PRIMARY KEY" : `unique (${lines(row.cols).join(", ")})`),
          columns: lines(row.cols),
          kind: "unique",
          primary: row.kind === "PRIMARY KEY",
          constraint: true,
          method: null,
          definition: null,
        });
      }
      for (const row of idx) {
        indexes.push({
          name: row.name ?? "",
          // Expressions come back quoted when they need it.
          columns: lines(row.cols).map((c) => c.replace(/^"(.*)"$/, "$1").replace(/""/g, '"')),
          kind: bool(row.is_unique) ? "unique" : "index",
          primary: bool(row.is_primary),
          constraint: false,
          method: "ART",
          definition: row.sql,
        });
      }
      const primary = indexes.find((i) => i.primary);
      const pk = new Set(primary?.columns ?? []);

      const columns: ColumnInfo[] = cols.map((row) => {
        const def = row.def;
        const serial = !!def && NEXTVAL.test(def.trim());
        return {
          name: row.name ?? "",
          type: row.type ?? "",
          nullable: bool(row.nullable),
          default: def,
          autoIncrement: serial,
          identity: serial ? "serial" : null,
          comment: row.comment ?? "",
          collation: null,
          generated: null,
          primaryKey: pk.has(row.name ?? ""),
        };
      });

      const foreignKeys: ForeignKeyInfo[] = cons
        .filter((row) => row.kind === "FOREIGN KEY")
        .map((row) => ({
          name: row.name ?? `fk (${lines(row.cols).join(", ")})`,
          columns: lines(row.cols),
          refSchema: null,
          refTable: row.ref_table ?? "",
          refColumns: lines(row.ref_cols),
          onUpdate: "NO ACTION",
          onDelete: "NO ACTION",
        }));

      return {
        ref,
        type,
        columns,
        indexes,
        foreignKeys,
        options: { comment: info[0]?.comment ?? "" },
        primaryKeyName: null,
      } satisfies TableDetails;
    },

    async ddl(r, ref, type) {
      if (type === "view") {
        const sql = await r.value(
          `SELECT sql FROM duckdb_views() WHERE database_name = ${lit(ref.database)} AND schema_name = ${lit(ref.schema ?? "main")} AND view_name = ${lit(ref.name)}`,
          ref.database,
        );
        return (sql ?? "").trim();
      }
      const filter = where(ref);
      const [table] = await r.rows(`SELECT sql, comment FROM duckdb_tables() WHERE ${filter}`, ref.database);
      const indexes = await r.rows(`SELECT sql FROM duckdb_indexes() WHERE ${filter} AND sql IS NOT NULL ORDER BY index_name`, ref.database);
      const out = [(table?.sql ?? "").trim()];
      for (const i of indexes) if (i.sql) out.push(i.sql.trim());
      if (table?.comment) out.push(`COMMENT ON TABLE ${qualify(ref)} IS ${lit(table.comment)};`);
      return out.filter(Boolean).join("\n\n");
    },

    async completion(r, database) {
      const rows = await r.rows(
        `SELECT schema_name AS s, table_name AS t, column_name AS c FROM duckdb_columns()
         WHERE database_name = ${lit(database)} AND NOT internal ORDER BY schema_name, table_name, column_index`,
        database,
      );
      const out: Record<string, string[]> = {};
      for (const row of rows) (out[row.s === "main" ? (row.t ?? "") : `${row.s}.${row.t}`] ??= []).push(row.c ?? "");
      return out;
    },

    selectPage(ref, p) {
      const whereSql = p.where.trim() ? ` WHERE ${p.where.trim()}` : "";
      const order = p.orderBy.length ? ` ORDER BY ${p.orderBy.map((s) => `${q(s.column)} ${s.dir.toUpperCase()}`).join(", ")}` : "";
      const rowId = p.rowId ? `${p.rowId} AS ${q(ROWID_ALIAS)}, ` : "";
      return `SELECT ${rowId}* FROM ${qualify(ref)}${whereSql}${order} LIMIT ${p.limit} OFFSET ${p.offset}`;
    },

    async estimateRows(r, ref) {
      return num(await r.value(`SELECT estimated_size FROM duckdb_tables() WHERE ${where(ref)}`, ref.database));
    },

    count(ref, whereSql) {
      return `SELECT COUNT(*) FROM ${qualify(ref)}${whereSql.trim() ? ` WHERE ${whereSql.trim()}` : ""}`;
    },

    insertRow(ref, values) {
      if (values.length === 0) return `INSERT INTO ${qualify(ref)} DEFAULT VALUES`;
      return `INSERT INTO ${qualify(ref)} (${values.map((v) => q(v.column)).join(", ")}) VALUES (${values
        .map((v) => writeSql(dialect, v.value))
        .join(", ")})`;
    },

    updateRow(ref, values, key) {
      const set = values.map((v) => `${q(v.column)} = ${writeSql(dialect, v.value)}`).join(", ");
      return `UPDATE ${qualify(ref)} SET ${set} WHERE ${whereKey(dialect, key)}`;
    },

    deleteRow(ref, key) {
      return `DELETE FROM ${qualify(ref)} WHERE ${whereKey(dialect, key)}`;
    },

    rowIdColumn: (details) => (details.type === "table" ? "rowid" : null),

    // A DuckDB "database" is an attached file; a new one starts in memory.
    createDatabase: (name) => [`ATTACH ':memory:' AS ${q(name)}`],
    dropDatabase: (name) => [`DETACH ${q(name)}`],

    createSchema: (name) => [`CREATE SCHEMA ${q(name)}`],
    dropSchema: (name, cascade) => [`DROP SCHEMA ${q(name)}${cascade ? " CASCADE" : ""}`],

    createTable(ref, design): Plan {
      const plan = emptyPlan();
      plan.transactional = true;
      const name = design.name.trim();
      const target = { ...ref, name };
      const table = qualify(target);
      for (const c of design.columns) {
        if (c.autoIncrement) plan.statements.push(`CREATE SEQUENCE IF NOT EXISTS ${sequenceRef(ref, name, c.name.trim())}`);
      }
      const body = design.columns.map((c) => `  ${columnDef(c, ref, name)}`);
      const pk = designPrimaryKey(design, null);
      if (pk.length) body.push(`  PRIMARY KEY (${pk.map((k) => q(nameOf(design, k))).join(", ")})`);
      for (const fk of design.foreignKeys) body.push(`  ${fkClause(design, fk, ref.schema)}`);
      plan.statements.push(`CREATE TABLE ${table} (\n${body.join(",\n")}\n)`);
      for (const idx of design.indexes) plan.statements.push(indexStatement(design, idx, table, name));
      if (design.comment) plan.statements.push(`COMMENT ON TABLE ${table} IS ${lit(design.comment)}`);
      plan.statements.push(...commentStatements(table, design, false));
      return plan;
    },

    alterTable(ref, design, details): Plan {
      const plan = emptyPlan();
      plan.transactional = true;
      const s = plan.statements;
      s.push(...fillNullsFirst(dialect, ref, design));
      const map = originalKeyMap(design);
      const table = qualify(ref);
      // DuckDB refuses most ALTERs (all but adding columns and setting defaults) while the table has an
      // index, so the table's indexes are dropped first and made again at the end.
      let restructure = false;
      const alter = (clause: string, blockedByIndexes = false) => {
        restructure ||= blockedByIndexes;
        s.push(`ALTER TABLE ${table} ${clause}`);
      };
      const schemaPrefix = ref.schema ? `${q(ref.schema)}.` : "";

      // DuckDB can't add or drop constraints on an existing table.
      const keptFks = new Set(design.foreignKeys.flatMap((f) => (f.original ? [f.original.name] : [])));
      const fkChanged =
        details.foreignKeys.some((f) => !keptFks.has(f.name)) || design.foreignKeys.some((f) => !f.original || foreignKeyChanged(f, map));
      const uniqueChanged =
        details.indexes.some((i) => i.constraint && !i.primary && !design.indexes.some((d) => d.original?.name === i.name)) ||
        design.indexes.some((i) => i.original?.constraint && indexChanged(i, map));
      if (primaryKeyChanged(design, details) || fkChanged || uniqueChanged) {
        plan.warnings.push(
          t("DuckDB can't change the primary key, foreign keys or UNIQUE constraints of an existing table, so those changes are left out. Copy the table into a new one to change them."),
        );
      }

      const keptIdx = new Set(design.indexes.flatMap((i) => (i.original ? [i.original.name] : [])));
      for (const i of details.indexes) if (!i.constraint && !keptIdx.has(i.name)) s.push(`DROP INDEX ${schemaPrefix}${q(i.name)}`);
      for (const i of design.indexes) {
        if (i.original && !i.original.constraint && indexChanged(i, map)) s.push(`DROP INDEX ${schemaPrefix}${q(i.original.name)}`);
      }
      const dropKeptAt = s.length;

      const kept = new Set(design.columns.flatMap((c) => (c.original ? [c.original.name] : [])));
      const dropped = details.columns.filter((c) => !kept.has(c.name));
      for (const c of dropped) alter(`DROP COLUMN ${q(c.name)}`, true);

      for (const c of design.columns) {
        const o = c.original;
        if (!o || !columnChanged(c, dialect)) continue;
        const name = q(c.name.trim());
        if (c.name.trim() !== o.name) alter(`RENAME COLUMN ${q(o.name)} TO ${name}`, true);
        if (c.type.trim().toLowerCase() !== o.type.toLowerCase()) {
          alter(`ALTER COLUMN ${name} TYPE ${c.type.trim()} USING ${name}::${c.type.trim()}`, true);
        }
        if (c.nullable !== o.nullable) alter(`ALTER COLUMN ${name} ${c.nullable ? "DROP" : "SET"} NOT NULL`, true);
        if (c.autoIncrement !== o.autoIncrement) {
          if (c.autoIncrement) {
            const seq = sequenceRef(ref, ref.name, c.name.trim());
            s.push(`CREATE SEQUENCE IF NOT EXISTS ${seq}`);
            alter(`ALTER COLUMN ${name} SET DEFAULT nextval(${lit(seq.replace(/"/g, ""))})`);
          } else {
            alter(`ALTER COLUMN ${name} DROP DEFAULT`);
          }
        } else if (!c.autoIncrement && !c.generated && !sameDefault(c.default, dialect.parseDefault(o))) {
          const def = defaultSql(c.default, c.type);
          alter(def == null ? `ALTER COLUMN ${name} DROP DEFAULT` : `ALTER COLUMN ${name} SET DEFAULT ${def}`);
        }
      }

      for (const c of design.columns) {
        if (c.original) continue;
        if (c.autoIncrement) s.push(`CREATE SEQUENCE IF NOT EXISTS ${sequenceRef(ref, ref.name, c.name.trim())}`);
        alter(`ADD COLUMN ${columnDef(c, ref, ref.name)}`);
      }

      s.push(...commentStatements(table, design, true));
      if (design.comment !== (details.options.comment ?? "")) {
        s.push(`COMMENT ON TABLE ${table} IS ${design.comment ? lit(design.comment) : "NULL"}`);
      }
      const finalName = design.name.trim() || ref.name;
      if (finalName !== ref.name) alter(`RENAME TO ${q(finalName)}`, true);

      const untouched = design.indexes.filter((i) => i.original && !i.original.constraint && !indexChanged(i, map));
      if (restructure) s.splice(dropKeptAt, 0, ...untouched.map((i) => `DROP INDEX ${schemaPrefix}${q(i.original!.name)}`));
      const finalTable = qualify({ ...ref, name: finalName });
      for (const i of design.indexes) {
        if (i.original?.constraint) continue;
        if (!i.original || indexChanged(i, map) || (restructure && untouched.includes(i))) s.push(indexStatement(design, i, finalTable, finalName));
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
    truncate: (ref) => [`TRUNCATE ${qualify(ref)}`],
    rename: (ref, type, newName) => [`ALTER ${type === "view" ? "VIEW" : "TABLE"} ${qualify(ref)} RENAME TO ${q(newName)}`],
    async copyTable(_r, ref, newName, withData) {
      const target = qualify({ ...ref, name: newName });
      return [`CREATE TABLE ${target} AS SELECT * FROM ${qualify(ref)}${withData ? "" : " LIMIT 0"}`];
    },

    async variables(r) {
      const rows = await r.rows("SELECT name, value, description FROM duckdb_settings() ORDER BY name");
      return {
        columns: [t("Setting"), t("Value"), t("Description")],
        rows: rows.map((row) => [row.name ?? "", row.value, row.description]),
      };
    },
  };
  return dialect;
}
