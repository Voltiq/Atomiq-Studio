import { quoteIdent, quoteString } from "../sql";
import type { Family } from "../types";
import { mssqlType } from "./mssql";
import type { Dialect, SchemaItem, SchemaItemKind } from "./types";

/**
 * Functions, procedures, triggers, sequences, types and events, per engine:
 * listing them, their definitions (written to replace the object when run
 * again) and dropping them.
 */

type Items = Pick<Dialect, "listSchemaItems" | "schemaItemDdl" | "dropSchemaItem">;

const ITEM_KINDS = new Set<SchemaItemKind>(["function", "procedure", "trigger", "sequence", "type", "event", "macro"]);

function items(rows: Record<string, string | null>[]): SchemaItem[] {
  return rows
    .filter((r) => ITEM_KINDS.has(r.kind as SchemaItemKind))
    .map((r) => ({
      kind: r.kind as SchemaItemKind,
      name: r.name ?? "",
      id: r.id ?? r.name ?? "",
      detail: r.detail || null,
      table: r.tbl ?? null,
    }));
}

/** The first column whose name matches, for SHOW CREATE results. */
function column(row: Record<string, string | null> | undefined, pattern: RegExp): string | null {
  if (!row) return null;
  const key = Object.keys(row).find((k) => pattern.test(k));
  return key ? row[key] : null;
}

// ---------------------------------------------------------------------------
// PostgreSQL
// ---------------------------------------------------------------------------

function postgres(): Items {
  const q = (n: string) => quoteIdent(n, "postgres");
  const lit = (v: string) => quoteString(v, "postgres");
  const nsp = (schema: string | null) => `(SELECT oid FROM pg_namespace WHERE nspname = ${lit(schema ?? "public")})`;
  /** Not part of an extension. */
  const own = (catalog: string, oid: string) =>
    `NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = '${catalog}'::regclass AND d.objid = ${oid} AND d.deptype = 'e')`;

  return {
    async listSchemaItems(r, database, schema) {
      const n = nsp(schema);
      return items(
        await r.rows(
          `SELECT CASE p.prokind WHEN 'p' THEN 'procedure' ELSE 'function' END AS kind, p.proname AS name,
             p.oid::regprocedure::text AS id, pg_get_function_identity_arguments(p.oid) AS detail, NULL AS tbl
           FROM pg_proc p WHERE p.pronamespace = ${n} AND p.prokind IN ('f', 'p') AND ${own("pg_proc", "p.oid")}
           UNION ALL
           SELECT 'sequence', c.relname, c.relname,
             (SELECT 'owned by ' || t.relname || '.' || a.attname FROM pg_depend d
                JOIN pg_class t ON t.oid = d.refobjid JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
              WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'a' LIMIT 1), NULL
           FROM pg_class c WHERE c.relkind = 'S' AND c.relnamespace = ${n} AND ${own("pg_class", "c.oid")}
             -- Identity columns' sequences belong to the column.
             AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'i')
           UNION ALL
           SELECT 'trigger', t.tgname, t.tgname || ' ON ' || c.relname, 'on ' || c.relname, c.relname
           FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid WHERE NOT t.tgisinternal AND c.relnamespace = ${n}
           UNION ALL
           SELECT 'type', ty.typname, ty.typname, CASE ty.typtype WHEN 'e' THEN 'enum' WHEN 'd' THEN 'domain' ELSE 'composite' END, NULL
           FROM pg_type ty WHERE ty.typnamespace = ${n} AND ${own("pg_type", "ty.oid")}
             AND (ty.typtype IN ('e', 'd') OR (ty.typtype = 'c' AND (SELECT relkind FROM pg_class WHERE oid = ty.typrelid) = 'c'))
           ORDER BY 1, 2`,
          database,
        ),
      );
    },

    async schemaItemDdl(r, database, schema, item) {
      const n = nsp(schema);
      const qualified = `${q(schema ?? "public")}.${q(item.name)}`;
      switch (item.kind) {
        case "function":
        case "procedure":
          // pg_get_functiondef already writes CREATE OR REPLACE.
          return `${((await r.value(`SELECT pg_get_functiondef(${lit(item.id)}::regprocedure)`, database)) ?? "").trim()};`;
        case "trigger": {
          const def = await r.value(
            `SELECT pg_get_triggerdef(t.oid, true) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
             WHERE t.tgname = ${lit(item.name)} AND c.relname = ${lit(item.table ?? "")} AND c.relnamespace = ${n}`,
            database,
          );
          return `DROP TRIGGER IF EXISTS ${q(item.name)} ON ${q(schema ?? "public")}.${q(item.table ?? "")};\n\n${def ?? ""};`;
        }
        case "sequence": {
          const [s] = await r.rows(
            `SELECT data_type, start_value, min_value, max_value, increment_by, cycle, cache_size, last_value
             FROM pg_sequences WHERE schemaname = ${lit(schema ?? "public")} AND sequencename = ${lit(item.name)}`,
            database,
          );
          if (!s) return "";
          const out = [
            `CREATE SEQUENCE ${qualified} AS ${s.data_type} INCREMENT BY ${s.increment_by} MINVALUE ${s.min_value} MAXVALUE ${s.max_value} START WITH ${s.start_value} CACHE ${s.cache_size}${s.cycle === "t" || s.cycle === "true" ? " CYCLE" : ""};`,
          ];
          if (s.last_value != null) out.push(`SELECT setval(${lit(qualified)}, ${s.last_value});`);
          return out.join("\n\n");
        }
        case "type": {
          if (item.detail === "enum") {
            const labels = await r.value(
              `SELECT string_agg(quote_literal(e.enumlabel), ', ' ORDER BY e.enumsortorder) FROM pg_enum e
               WHERE e.enumtypid = (SELECT oid FROM pg_type WHERE typname = ${lit(item.name)} AND typnamespace = ${n})`,
              database,
            );
            return `CREATE TYPE ${qualified} AS ENUM (${labels ?? ""});`;
          }
          if (item.detail === "domain") {
            const [d] = await r.rows(
              `SELECT format_type(t.typbasetype, t.typtypmod) AS base, t.typnotnull AS notnull, t.typdefault AS def,
                 (SELECT string_agg('CONSTRAINT ' || quote_ident(c.conname) || ' ' || pg_get_constraintdef(c.oid), ' ') FROM pg_constraint c WHERE c.contypid = t.oid) AS checks
               FROM pg_type t WHERE t.typname = ${lit(item.name)} AND t.typnamespace = ${n}`,
              database,
            );
            const parts = [`CREATE DOMAIN ${qualified} AS ${d?.base ?? "text"}`];
            if (d?.def) parts.push(`DEFAULT ${d.def}`);
            if (d?.notnull === "t" || d?.notnull === "true") parts.push("NOT NULL");
            if (d?.checks) parts.push(d.checks);
            return `${parts.join(" ")};`;
          }
          const attrs = await r.rows(
            `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type FROM pg_attribute a
             WHERE a.attrelid = (SELECT typrelid FROM pg_type WHERE typname = ${lit(item.name)} AND typnamespace = ${n})
               AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`,
            database,
          );
          return `CREATE TYPE ${qualified} AS (\n${attrs.map((a) => `  ${q(a.name ?? "")} ${a.type}`).join(",\n")}\n);`;
        }
        default:
          return "";
      }
    },

    dropSchemaItem(_database, schema, item) {
      const qualified = `${q(schema ?? "public")}.${q(item.name)}`;
      switch (item.kind) {
        case "function":
          return [`DROP FUNCTION ${item.id}`];
        case "procedure":
          return [`DROP PROCEDURE ${item.id}`];
        case "trigger":
          return [`DROP TRIGGER ${q(item.name)} ON ${q(schema ?? "public")}.${q(item.table ?? "")}`];
        case "sequence":
          return [`DROP SEQUENCE ${qualified}`];
        case "type":
          return [`DROP ${item.detail === "domain" ? "DOMAIN" : "TYPE"} ${qualified}`];
        default:
          return [];
      }
    },
  };
}

// ---------------------------------------------------------------------------
// MySQL and MariaDB: routines, triggers, events and MariaDB sequences
// ---------------------------------------------------------------------------

function mysql(): Items {
  const q = (n: string) => quoteIdent(n, "mysql");
  const lit = (v: string) => quoteString(v, "mysql");
  const KEYWORD: Partial<Record<SchemaItemKind, string>> = {
    function: "FUNCTION",
    procedure: "PROCEDURE",
    trigger: "TRIGGER",
    event: "EVENT",
    sequence: "SEQUENCE",
  };
  return {
    async listSchemaItems(r, database) {
      const db = lit(database);
      return items(
        await r.rows(
          `SELECT LOWER(ROUTINE_TYPE) AS kind, ROUTINE_NAME AS name, ROUTINE_NAME AS id, DTD_IDENTIFIER AS detail, NULL AS tbl
             FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ${db}
           UNION ALL
           SELECT 'trigger', TRIGGER_NAME, TRIGGER_NAME, CONCAT(LOWER(ACTION_TIMING), ' ', LOWER(EVENT_MANIPULATION), ' on ', EVENT_OBJECT_TABLE), EVENT_OBJECT_TABLE
             FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ${db}
           UNION ALL
           SELECT 'event', EVENT_NAME, EVENT_NAME, LOWER(STATUS), NULL FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ${db}
           UNION ALL
           SELECT 'sequence', TABLE_NAME, TABLE_NAME, NULL, NULL FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${db} AND TABLE_TYPE = 'SEQUENCE'
           ORDER BY 1, 2`,
        ),
      );
    },

    async schemaItemDdl(r, database, _schema, item) {
      const keyword = KEYWORD[item.kind];
      if (!keyword) return "";
      const target = `${q(database)}.${q(item.name)}`;
      const [row] = await r.rows(`SHOW CREATE ${keyword} ${target}`);
      const sql = column(row, /^(Create|SQL Original)/i);
      if (!sql) {
        return `-- The server didn't return the definition of ${item.name}. Reading it needs SHOW_ROUTINE (MySQL), or to own it.`;
      }
      // MySQL has no CREATE OR REPLACE for these, so the script drops the old one first.
      return item.kind === "sequence" ? `${sql};` : `DROP ${keyword} IF EXISTS ${target};\n\n${sql};`;
    },

    dropSchemaItem(database, _schema, item) {
      const keyword = KEYWORD[item.kind];
      return keyword ? [`DROP ${keyword} ${q(database)}.${q(item.name)}`] : [];
    },
  };
}

// ---------------------------------------------------------------------------
// SQLite: triggers
// ---------------------------------------------------------------------------

function sqlite(): Items {
  const q = (n: string) => quoteIdent(n, "sqlite");
  const lit = (v: string) => quoteString(v, "sqlite");
  return {
    async listSchemaItems(r) {
      return items(
        await r.rows(
          "SELECT 'trigger' AS kind, name, name AS id, 'on ' || tbl_name AS detail, tbl_name AS tbl FROM sqlite_master WHERE type = 'trigger' ORDER BY name",
        ),
      );
    },
    async schemaItemDdl(r, _database, _schema, item) {
      const sql = await r.value(`SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ${lit(item.name)}`);
      return `DROP TRIGGER IF EXISTS ${q(item.name)};\n\n${(sql ?? "").trim()};`;
    },
    dropSchemaItem: (_database, _schema, item) => (item.kind === "trigger" ? [`DROP TRIGGER ${q(item.name)}`] : []),
  };
}

// ---------------------------------------------------------------------------
// DuckDB: macros, sequences and enum types
// ---------------------------------------------------------------------------

function duckdb(): Items {
  const q = (n: string) => quoteIdent(n, "duckdb");
  const lit = (v: string) => quoteString(v, "duckdb");
  const where = (database: string, schema: string | null) => `database_name = ${lit(database)} AND schema_name = ${lit(schema ?? "main")}`;
  return {
    async listSchemaItems(r, database, schema) {
      const w = where(database, schema);
      return items(
        await r.rows(
          `SELECT DISTINCT 'macro' AS kind, function_name AS name, function_name AS id,
             CASE function_type WHEN 'table_macro' THEN 'table macro' END AS detail, NULL AS tbl
             FROM duckdb_functions() WHERE ${w} AND function_type IN ('macro', 'table_macro') AND NOT internal
           UNION ALL
           SELECT 'sequence', sequence_name, sequence_name, NULL, NULL FROM duckdb_sequences() WHERE ${w}
           UNION ALL
           SELECT 'type', type_name, type_name, lower(logical_type), NULL FROM duckdb_types() WHERE ${w} AND NOT internal
           ORDER BY 1, 2`,
          database,
        ),
      );
    },
    async schemaItemDdl(r, database, schema, item) {
      const w = `${where(database, schema)}`;
      const qualified = `${q(database)}.${q(schema ?? "main")}.${q(item.name)}`;
      if (item.kind === "sequence") {
        const sql = ((await r.value(`SELECT sql FROM duckdb_sequences() WHERE ${w} AND sequence_name = ${lit(item.name)}`, database)) ?? "").trim();
        // DuckDB keeps the bare name, which would make it in whichever schema runs the statement.
        return sql.replace(/^CREATE\s+SEQUENCE\s+("(?:[^"]|"")+"|\S+)/i, `CREATE SEQUENCE ${qualified}`);
      }
      if (item.kind === "macro") {
        const rows = await r.rows(
          `SELECT function_type AS type, array_to_string(parameters, ', ') AS params, macro_definition AS body
           FROM duckdb_functions() WHERE ${w} AND function_name = ${lit(item.name)} AND function_type IN ('macro', 'table_macro')`,
          database,
        );
        // Overloads of a macro are separate rows; each gets its own statement.
        return rows
          .map((m) => `CREATE OR REPLACE MACRO ${qualified}(${m.params ?? ""}) AS ${m.type === "table_macro" ? "TABLE " : ""}${m.body ?? ""};`)
          .join("\n\n");
      }
      if (item.kind === "type") {
        // DuckDB doesn't keep the statement; an enum is rebuilt from its values.
        if (item.detail === "enum") {
          const labels = await r.value(
            `SELECT array_to_string(list_transform(enum_range(NULL::${qualified}), lambda x: '''' || replace(x, '''', '''''') || ''''), ', ')`,
            database,
          );
          return `CREATE TYPE ${qualified} AS ENUM (${labels ?? ""});`;
        }
        return `-- DuckDB doesn't show how ${item.name} was created.`;
      }
      return "";
    },
    dropSchemaItem(database, schema, item) {
      const qualified = `${q(database)}.${q(schema ?? "main")}.${q(item.name)}`;
      const keyword = { sequence: "SEQUENCE", type: "TYPE", macro: "MACRO" }[item.kind as "sequence" | "type" | "macro"];
      return keyword ? [`DROP ${keyword} ${qualified}`] : [];
    },
  };
}

// ---------------------------------------------------------------------------
// SQL Server
// ---------------------------------------------------------------------------

function mssql(): Items {
  const q = (n: string) => quoteIdent(n, "mssql");
  const lit = (v: string) => quoteString(v, "mssql");
  const KEYWORD: Partial<Record<SchemaItemKind, string>> = {
    function: "FUNCTION",
    procedure: "PROCEDURE",
    trigger: "TRIGGER",
    sequence: "SEQUENCE",
    type: "TYPE",
  };
  return {
    async listSchemaItems(r, database, schema) {
      const sid = `SCHEMA_ID(${lit(schema ?? "dbo")})`;
      return items(
        await r.rows(
          `SELECT CASE o.type WHEN 'P' THEN 'procedure' WHEN 'TR' THEN 'trigger' WHEN 'SO' THEN 'sequence' ELSE 'function' END AS kind,
             o.name, o.name AS id,
             CASE WHEN o.type = 'TR' THEN N'on ' + OBJECT_NAME(o.parent_object_id) WHEN o.type IN ('IF', 'TF') THEN N'table-valued' END AS detail,
             CASE WHEN o.type = 'TR' THEN OBJECT_NAME(o.parent_object_id) END AS tbl
           FROM sys.objects o WHERE o.schema_id = ${sid} AND o.type IN ('P', 'FN', 'IF', 'TF', 'TR', 'SO') AND o.is_ms_shipped = 0
           UNION ALL
           SELECT 'type', t.name, t.name, CASE WHEN t.is_table_type = 1 THEN N'table type' ELSE TYPE_NAME(t.system_type_id) END, NULL
           FROM sys.types t WHERE t.is_user_defined = 1 AND t.schema_id = ${sid}
           ORDER BY 1, 2`,
          database,
        ),
      );
    },

    async schemaItemDdl(r, database, schema, item) {
      const qualified = `${q(schema ?? "dbo")}.${q(item.name)}`;
      if (item.kind === "sequence") {
        const [s] = await r.rows(
          `SELECT TYPE_NAME(user_type_id) AS type, CAST(start_value AS nvarchar(40)) AS start, CAST(increment AS nvarchar(40)) AS step,
             CAST(minimum_value AS nvarchar(40)) AS lo, CAST(maximum_value AS nvarchar(40)) AS hi, is_cycling AS cycles,
             CAST(current_value AS nvarchar(40)) AS now_at
           FROM sys.sequences WHERE object_id = OBJECT_ID(${lit(qualified)})`,
          database,
        );
        if (!s) return "";
        return [
          `CREATE SEQUENCE ${qualified} AS ${s.type} START WITH ${s.start} INCREMENT BY ${s.step} MINVALUE ${s.lo} MAXVALUE ${s.hi} ${s.cycles === "1" ? "CYCLE" : "NO CYCLE"};`,
          `-- Current value: ${s.now_at}`,
        ].join("\n");
      }
      if (item.kind === "type") {
        const [t] = await r.rows(
          `SELECT TYPE_NAME(t.system_type_id) AS base, t.max_length, t.precision, t.scale, t.is_nullable, t.is_table_type,
             tt.type_table_object_id AS tid
           FROM sys.types t LEFT JOIN sys.table_types tt ON tt.user_type_id = t.user_type_id
           WHERE t.name = ${lit(item.name)} AND t.schema_id = SCHEMA_ID(${lit(schema ?? "dbo")})`,
          database,
        );
        if (!t) return "";
        if (t.is_table_type === "1") {
          const cols = await r.rows(
            `SELECT c.name, TYPE_NAME(c.user_type_id) AS type, c.max_length, c.precision, c.scale, c.is_nullable
             FROM sys.columns c WHERE c.object_id = ${Number(t.tid)} ORDER BY c.column_id`,
            database,
          );
          const body = cols.map(
            (c) =>
              `  ${q(c.name ?? "")} ${mssqlType(c.type ?? "", Number(c.max_length), Number(c.precision), Number(c.scale))} ${c.is_nullable === "1" ? "NULL" : "NOT NULL"}`,
          );
          return `CREATE TYPE ${qualified} AS TABLE (\n${body.join(",\n")}\n);`;
        }
        const base = mssqlType(t.base ?? "", Number(t.max_length), Number(t.precision), Number(t.scale));
        return `CREATE TYPE ${qualified} FROM ${base} ${t.is_nullable === "1" ? "NULL" : "NOT NULL"};`;
      }
      const def = await r.value(`SELECT OBJECT_DEFINITION(OBJECT_ID(${lit(qualified)}))`, database);
      if (def == null) return `-- The definition of ${item.name} is encrypted, or this login may not see it (VIEW DEFINITION).`;
      // CREATE OR ALTER (SQL Server 2016 SP1 and later) replaces it when run again.
      return def.trim().replace(/\bCREATE(\s+)(PROCEDURE|PROC|FUNCTION|TRIGGER)\b/i, "CREATE OR ALTER$1$2");
    },

    dropSchemaItem(_database, schema, item) {
      const keyword = KEYWORD[item.kind];
      return keyword ? [`DROP ${keyword} ${q(schema ?? "dbo")}.${q(item.name)}`] : [];
    },
  };
}

export function schemaItemsFor(family: Family): Items {
  switch (family) {
    case "postgres":
      return postgres();
    case "mysql":
      return mysql();
    case "sqlite":
      return sqlite();
    case "duckdb":
      return duckdb();
    case "mssql":
      return mssql();
  }
}
