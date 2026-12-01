import { isNumericLiteral, quoteIdent, quoteString } from "../sql";
import type { ColumnInfo, ForeignKeyInfo, IndexInfo, ObjectRef, ReferentialAction, TableDetails } from "../types";
import {
  columnChanged,
  designPrimaryKey,
  emptyPlan,
  foreignKeyChanged,
  indexChanged,
  isNumericType,
  nameOf,
  originalKeyMap,
  parseSqlDefault,
  primaryKeyChanged,
  valueSqlFor,
  whereKey,
  writeSql,
  copyExpression,
} from "./common";
import { ROWID_ALIAS } from "./rowid";
import type { ColumnDesign, DefaultValue, Dialect, IndexDesign, Plan, TableDesign } from "./types";
import { t } from "../i18n";

const q = (name: string) => quoteIdent(name, "sqlite");
const lit = (value: string) => quoteString(value, "sqlite");

/**
 * Splits the body of a CREATE TABLE statement into its top-level items:
 * column definitions and table constraints.
 */
export function tableItems(sql: string): string[] {
  const open = sql.indexOf("(");
  if (open < 0) return [];
  const items: string[] = [];
  let depth = 0;
  let start = open + 1;
  let i = open + 1;
  while (i < sql.length) {
    const ch = sql[i];
    if (ch === "'" || ch === '"' || ch === "`" || ch === "[") {
      const close = ch === "[" ? "]" : ch;
      i = sql.indexOf(close, i + 1);
      if (i < 0) break;
      if (close !== "]" && sql[i + 1] === close) {
        i += 2;
        continue;
      }
    } else if (ch === "-" && sql[i + 1] === "-") {
      i = sql.indexOf("\n", i);
      if (i < 0) break;
    } else if (ch === "/" && sql[i + 1] === "*") {
      i = sql.indexOf("*/", i + 2) + 1;
      if (i <= 0) break;
    } else if (ch === "(") {
      depth++;
    } else if (ch === ")") {
      if (depth === 0) {
        items.push(sql.slice(start, i).trim());
        break;
      }
      depth--;
    } else if (ch === "," && depth === 0) {
      items.push(sql.slice(start, i).trim());
      start = i + 1;
    }
    i++;
  }
  return items.filter(Boolean);
}

function unquoteName(text: string): string {
  const m = /^("(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|[^\s(]+)/.exec(text.trim());
  if (!m) return "";
  const raw = m[1];
  if (raw.startsWith('"')) return raw.slice(1, -1).replace(/""/g, '"');
  if (raw.startsWith("`") || raw.startsWith("[")) return raw.slice(1, -1);
  return raw;
}

const CONSTRAINT_ITEM = /^(CONSTRAINT\s+\S+\s+)?(PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY)\b/i;

/** The expression of a generated column, from its definition. */
function generatedExpression(item: string): string | null {
  const m = /\bAS\s*\(/i.exec(item);
  if (!m) return null;
  let depth = 0;
  const start = m.index + m[0].length - 1;
  for (let i = start; i < item.length; i++) {
    if (item[i] === "(") depth++;
    else if (item[i] === ")") {
      depth--;
      if (depth === 0) {
        const expr = item.slice(start, i + 1);
        const kind = /\bSTORED\b/i.test(item.slice(i)) ? "STORED" : "VIRTUAL";
        return `${expr} ${kind}`;
      }
    }
  }
  return null;
}

/** CHECK constraints written inside a column definition. */
function columnChecks(item: string): string[] {
  const out: string[] = [];
  const re = /\b(CONSTRAINT\s+("(?:[^"]|"")+"|\S+)\s+)?CHECK\s*\(/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(item))) {
    let depth = 0;
    const open = m.index + m[0].length - 1;
    for (let i = open; i < item.length; i++) {
      if (item[i] === "(") depth++;
      else if (item[i] === ")" && --depth === 0) {
        out.push(item.slice(m.index, i + 1));
        re.lastIndex = i + 1;
        break;
      }
    }
  }
  return out;
}

const TIME_KEYWORD = /^(CURRENT_TIME|CURRENT_DATE|CURRENT_TIMESTAMP)$/i;

export function sqliteDialect(): Dialect {
  const qualify = (ref: ObjectRef) => q(ref.name);

  function defaultSql(d: DefaultValue, type: string): string | null {
    switch (d.kind) {
      case "none":
        return null;
      case "null":
        return "NULL";
      case "value":
        return isNumericType(type) && isNumericLiteral(d.value) ? d.value.trim() : lit(d.value);
      case "expression": {
        const sql = d.sql.trim();
        if (TIME_KEYWORD.test(sql) || /^\(.*\)$/s.test(sql) || isNumericLiteral(sql) || /^'.*'$/s.test(sql) || /^X'[0-9a-f]*'$/i.test(sql)) {
          return sql;
        }
        return `(${sql})`;
      }
    }
  }

  /** A single INTEGER key that auto-increments is written inline. */
  function inlineKey(design: TableDesign): string | null {
    const pk = design.columns.filter((c) => c.primaryKey);
    if (pk.length === 1 && pk[0].autoIncrement && /^integer$/i.test(pk[0].type.trim())) return pk[0].key;
    return null;
  }

  function columnDef(c: ColumnDesign, inline: boolean, checks: string[] = []): string {
    const parts = [q(c.name.trim()), c.type.trim()].filter(Boolean);
    if (inline) parts.push("PRIMARY KEY AUTOINCREMENT");
    if (!c.nullable && !inline) parts.push("NOT NULL");
    const def = inline || c.generated ? null : defaultSql(c.default, c.type);
    if (def != null) parts.push(`DEFAULT ${def}`);
    if (c.collation) parts.push(`COLLATE ${c.collation}`);
    if (c.generated) parts.push(`GENERATED ALWAYS AS ${c.generated}`);
    parts.push(...checks);
    return parts.join(" ");
  }

  /** `columnChecks` maps design keys to CHECK clauses carried over from the old table. */
  function tableBody(design: TableDesign, keepChecks: string[], columnChecks = new Map<string, string[]>()): string {
    const inline = inlineKey(design);
    const body = design.columns.map((c) => `  ${columnDef(c, c.key === inline, columnChecks.get(c.key))}`);
    const pk = designPrimaryKey(design, null);
    if (pk.length && !inline) body.push(`  PRIMARY KEY (${pk.map((k) => q(nameOf(design, k))).join(", ")})`);
    for (const check of keepChecks) body.push(`  ${check}`);
    for (const fk of design.foreignKeys) {
      const cols = fk.columns.map((k) => q(nameOf(design, k))).join(", ");
      const name = fk.name.trim() ? `CONSTRAINT ${q(fk.name.trim())} ` : "";
      body.push(
        `  ${name}FOREIGN KEY (${cols}) REFERENCES ${q(fk.refTable)} (${fk.refColumns.map(q).join(", ")}) ON UPDATE ${fk.onUpdate} ON DELETE ${fk.onDelete}`,
      );
    }
    return body.join(",\n");
  }

  function indexName(table: string, design: TableDesign, idx: IndexDesign): string {
    if (idx.name.trim() && !idx.name.startsWith("sqlite_autoindex_")) return idx.name.trim();
    const cols = idx.columns.map((k) => nameOf(design, k).replace(/\W+/g, "_")).join("_");
    return `${table}_${cols}_${idx.kind === "unique" ? "key" : "idx"}`;
  }

  function createIndex(table: string, design: TableDesign, idx: IndexDesign): string {
    const cols = idx.columns.map((k) => (design.columns.some((c) => c.key === k) ? q(nameOf(design, k)) : k)).join(", ");
    return `CREATE ${idx.kind === "unique" ? "UNIQUE " : ""}INDEX ${q(indexName(table, design, idx))} ON ${q(table)} (${cols})`;
  }

  const dialect: Dialect = {
    engine: "sqlite",
    family: "sqlite",
    label: "SQLite",
    hasDatabases: false,
    hasSchemas: false,
    defaultSchema: null,
    systemDatabases: [],
    supports: {
      columnOrder: false,
      comments: false,
      engines: false,
      collations: false,
      transactionalDdl: true,
      onUpdate: false,
      renameDatabase: false,
      renameView: false,
      processes: false,
      variables: true,
      users: false,
    },
    typeGroups: [
      { label: t("Storage classes"), types: ["INTEGER", "REAL", "TEXT", "BLOB", "NUMERIC"] },
      { label: t("Common names"), types: ["VARCHAR(255)", "BOOLEAN", "DATETIME", "DATE", "DECIMAL(10,2)", "JSON"] },
    ],
    indexKinds: ["index", "unique"],
    referentialActions: ["NO ACTION", "RESTRICT", "CASCADE", "SET NULL", "SET DEFAULT"],
    maintenance: [
      {
        id: "analyze",
        label: t("Analyze"),
        description: t("Refreshes the statistics the query planner uses."),
        sql: (ref) => [`ANALYZE ${qualify(ref)}`],
      },
      {
        id: "reindex",
        label: t("Reindex"),
        description: t("Rebuilds every index on the table."),
        sql: (ref) => [`REINDEX ${qualify(ref)}`],
      },
      {
        id: "vacuum",
        label: t("Vacuum database"),
        description: t("Rebuilds the whole database file to reclaim unused space."),
        sql: () => ["VACUUM"],
      },
      {
        id: "integrity",
        label: t("Check integrity"),
        description: t("Checks the whole database file for damage."),
        sql: () => ["PRAGMA integrity_check"],
      },
    ],
    editorDialect: "SQLite",
    formatterLanguage: "sqlite",

    quote: q,
    qualify,
    literal: lit,
    valueSql: (value, type) => valueSqlFor("sqlite", value, type),
    defaultSql,
    parseDefault: (c: ColumnInfo) => parseSqlDefault(c.default),

    async listDatabases() {
      return [{ name: "main", isSystem: false }];
    },

    async listSchemas() {
      return [];
    },

    async listObjects(r, _database, _schema, withStats = false) {
      const rows = await r.rows(
        "SELECT name, type FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name",
      );
      const counts = new Map<string, number>();
      const sizes = new Map<string, number>();
      if (withStats) {
        const tables = rows.filter((row) => row.type === "table").slice(0, 200);
        if (tables.length) {
          const union = tables.map((row) => `SELECT ${lit(row.name ?? "")} AS name, COUNT(*) AS n FROM ${q(row.name ?? "")}`).join(" UNION ALL ");
          try {
            for (const row of await r.rows(union)) counts.set(row.name ?? "", Number(row.n));
          } catch {
            // Counting is a nicety; a broken table shouldn't hide the list.
          }
        }
        try {
          for (const row of await r.rows("SELECT name, SUM(pgsize) AS size FROM dbstat GROUP BY name")) {
            sizes.set(row.name ?? "", Number(row.size));
          }
        } catch {
          // dbstat isn't available in every build.
        }
      }
      return rows.map((row) => ({
        name: row.name ?? "",
        schema: null,
        type: row.type === "view" ? "view" : "table",
        rows: counts.get(row.name ?? "") ?? null,
        dataBytes: sizes.get(row.name ?? "") ?? null,
        indexBytes: null,
      }));
    },

    async describe(r, ref, type) {
      const name = lit(ref.name);
      const [master, cols, idx, fks, triggers] = await Promise.all([
        r.rows(`SELECT sql FROM sqlite_master WHERE name = ${name}`),
        r.rows(`SELECT name, type, "notnull" AS not_null, dflt_value AS def, pk, hidden FROM pragma_table_xinfo(${name}) ORDER BY cid`),
        r.rows(
          `SELECT il.name AS name, il."unique" AS is_unique, il.origin AS origin, m.sql AS sql,
             (SELECT group_concat(coalesce(ii.name, '(expression)'), char(10))
                FROM (SELECT name FROM pragma_index_info(il.name) ORDER BY seqno) ii) AS cols
           FROM pragma_index_list(${name}) il
           LEFT JOIN sqlite_master m ON m.type = 'index' AND m.name = il.name
           ORDER BY il.name`,
        ),
        r.rows(
          `SELECT id, "table" AS ref_table, "from" AS col, "to" AS ref_col, on_update, on_delete
           FROM pragma_foreign_key_list(${name}) ORDER BY id, seq`,
        ),
        r.rows(`SELECT sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = ${name} AND sql IS NOT NULL`),
      ]);

      const sql = master[0]?.sql ?? "";
      const items = tableItems(sql);
      const itemFor = (col: string) => items.find((it) => !CONSTRAINT_ITEM.test(it) && unquoteName(it) === col) ?? "";
      const pkCols = cols
        .filter((c) => Number(c.pk) > 0)
        .sort((a, b) => Number(a.pk) - Number(b.pk))
        .map((c) => c.name ?? "");
      const autoinc = /\bAUTOINCREMENT\b/i.test(sql);

      const columns: ColumnInfo[] = cols.map((row) => {
        const hidden = Number(row.hidden);
        const generated = hidden === 2 || hidden === 3 ? generatedExpression(itemFor(row.name ?? "")) : null;
        const isPk = pkCols.includes(row.name ?? "");
        return {
          name: row.name ?? "",
          type: row.type ?? "",
          // An INTEGER PRIMARY KEY never holds NULL, whatever it says.
          nullable: row.not_null !== "1" && !(isPk && pkCols.length === 1 && /^integer$/i.test(row.type ?? "")),
          default: row.def,
          autoIncrement: isPk && pkCols.length === 1 && autoinc && /^integer$/i.test(row.type ?? ""),
          comment: "",
          collation: /\bCOLLATE\s+(\w+)/i.exec(itemFor(row.name ?? ""))?.[1] ?? null,
          generated,
          primaryKey: isPk,
        };
      });

      const indexes: IndexInfo[] = idx.map((row) => ({
        name: row.name ?? "",
        columns: (row.cols ?? "").split("\n").filter(Boolean),
        kind: row.is_unique === "1" ? "unique" : "index",
        primary: row.origin === "pk",
        constraint: row.origin !== "c",
        definition: row.sql,
      }));
      if (pkCols.length && !indexes.some((i) => i.primary)) {
        indexes.unshift({ name: "PRIMARY", columns: pkCols, kind: "unique", primary: true, constraint: true });
      }

      const foreignKeys: ForeignKeyInfo[] = [];
      const fkById = new Map<string, ForeignKeyInfo>();
      for (const row of fks) {
        let fk = fkById.get(row.id ?? "");
        if (!fk) {
          fk = {
            // SQLite keeps no usable names for foreign keys.
            name: "",
            columns: [],
            refSchema: null,
            refTable: row.ref_table ?? "",
            refColumns: [],
            onUpdate: (row.on_update ?? "NO ACTION") as ReferentialAction,
            onDelete: (row.on_delete ?? "NO ACTION") as ReferentialAction,
          };
          foreignKeys.push(fk);
          fkById.set(row.id ?? "", fk);
        }
        fk.columns.push(row.col ?? "");
        fk.refColumns.push(row.ref_col ?? "");
      }
      // A missing target column means "the referenced table's primary key".
      for (const fk of foreignKeys) {
        if (fk.refColumns.some((c) => !c)) {
          const target = await r.rows(`SELECT name FROM pragma_table_info(${lit(fk.refTable)}) WHERE pk > 0 ORDER BY pk`);
          fk.refColumns = target.map((t) => t.name ?? "");
        }
      }
      return {
        ref,
        type,
        columns,
        indexes,
        foreignKeys,
        options: {},
        hasRowId: type === "table" && !/\bWITHOUT\s+ROWID\b/i.test(sql),
        sql,
        triggers: triggers.map((t) => t.sql ?? ""),
      } satisfies TableDetails;
    },

    async ddl(r, ref) {
      const rows = await r.rows(
        `SELECT sql FROM sqlite_master WHERE (name = ${lit(ref.name)} OR tbl_name = ${lit(ref.name)}) AND sql IS NOT NULL
         ORDER BY CASE type WHEN 'table' THEN 0 WHEN 'view' THEN 0 WHEN 'index' THEN 1 ELSE 2 END, name`,
      );
      return rows.map((row) => `${(row.sql ?? "").trim()};`).join("\n\n");
    },

    async completion(r) {
      const rows = await r.rows(
        `SELECT m.name AS t, p.name AS c FROM sqlite_master m JOIN pragma_table_info(m.name) p
         WHERE m.type IN ('table', 'view') AND m.name NOT LIKE 'sqlite_%' ORDER BY m.name, p.cid`,
      );
      const out: Record<string, string[]> = {};
      for (const row of rows) (out[row.t ?? ""] ??= []).push(row.c ?? "");
      return out;
    },

    selectPage(ref, p) {
      const where = p.where.trim() ? ` WHERE ${p.where.trim()}` : "";
      const order = p.orderBy.length
        ? ` ORDER BY ${p.orderBy.map((s) => `${q(s.column)} ${s.dir.toUpperCase()}`).join(", ")}`
        : "";
      const rowId = p.rowId ? `${p.rowId} AS ${q(ROWID_ALIAS)}, ` : "";
      return `SELECT ${rowId}* FROM ${qualify(ref)}${where}${order} LIMIT ${p.limit} OFFSET ${p.offset}`;
    },

    estimateRows: async () => null,

    count(ref, where) {
      return `SELECT COUNT(*) FROM ${qualify(ref)}${where.trim() ? ` WHERE ${where.trim()}` : ""}`;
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

    rowIdColumn: (details) => (details.type === "table" && details.hasRowId ? "rowid" : null),

    createDatabase: () => [],
    dropDatabase: () => [],
    createSchema: () => [],
    dropSchema: () => [],

    createTable(_ref, design): Plan {
      const plan = emptyPlan();
      plan.transactional = true;
      const name = design.name.trim();
      plan.statements.push(`CREATE TABLE ${q(name)} (\n${tableBody(design, [])}\n)`);
      for (const idx of design.indexes) plan.statements.push(createIndex(name, design, idx));
      return plan;
    },

    alterTable(ref, design, details): Plan {
      const plan = emptyPlan();
      plan.transactional = true;
      const map = originalKeyMap(design);
      const newName = design.name.trim() || ref.name;
      const kept = new Set(design.columns.flatMap((c) => (c.original ? [c.original.name] : [])));
      const dropped = details.columns.filter((c) => !kept.has(c.name));
      const keptIdx = new Set(design.indexes.flatMap((i) => (i.original ? [i.original.name] : [])));
      const droppedIdx = details.indexes.filter((i) => !i.primary && !keptIdx.has(i.name));
      const changedIdx = design.indexes.filter((i) => i.original && indexChanged(i, map));

      const usedByKeys = new Set(
        [...details.indexes.flatMap((i) => i.columns), ...details.foreignKeys.flatMap((f) => f.columns)].map((c) => c),
      );
      const fkChanged =
        design.foreignKeys.length !== details.foreignKeys.length || design.foreignKeys.some((f) => foreignKeyChanged(f, map));
      const rebuild =
        primaryKeyChanged(design, details) ||
        fkChanged ||
        design.columns.some((c) => {
          if (!c.original) {
            // ADD COLUMN can't add keys, required columns without a default, or expression defaults.
            return (
              c.primaryKey ||
              !!c.generated ||
              (!c.nullable && (c.default.kind === "none" || c.default.kind === "null")) ||
              c.default.kind === "expression"
            );
          }
          const renamedOnly = { ...c, name: c.original.name };
          return columnChanged(renamedOnly, dialect);
        }) ||
        dropped.some((c) => c.primaryKey || usedByKeys.has(c.name)) ||
        [...droppedIdx, ...changedIdx.map((i) => i.original!)].some((i) => i.constraint);

      if (!rebuild) {
        const s = plan.statements;
        for (const c of design.columns) {
          if (c.original && c.name.trim() !== c.original.name) {
            s.push(`ALTER TABLE ${q(ref.name)} RENAME COLUMN ${q(c.original.name)} TO ${q(c.name.trim())}`);
          }
        }
        for (const c of dropped) s.push(`ALTER TABLE ${q(ref.name)} DROP COLUMN ${q(c.name)}`);
        for (const c of design.columns) if (!c.original) s.push(`ALTER TABLE ${q(ref.name)} ADD COLUMN ${columnDef(c, false)}`);
        for (const i of [...droppedIdx, ...changedIdx.map((x) => x.original!)]) s.push(`DROP INDEX ${q(i.name)}`);
        for (const i of design.indexes) if (!i.original || indexChanged(i, map)) s.push(createIndex(ref.name, design, i));
        if (newName !== ref.name) s.push(`ALTER TABLE ${q(ref.name)} RENAME TO ${q(newName)}`);
      } else {
        // SQLite can't change most of a table in place: build a new one,
        // copy the rows across and swap it in.
        const temp = `_atomiq_new_${newName}`;
        const items = tableItems(details.sql ?? "");
        const checks = items.filter((it) => /^(CONSTRAINT\s+\S+\s+)?CHECK\b/i.test(it));
        const perColumn = new Map<string, string[]>();
        for (const c of design.columns) {
          const item = c.original && items.find((it) => !CONSTRAINT_ITEM.test(it) && unquoteName(it) === c.original!.name);
          if (item) perColumn.set(c.key, columnChecks(item));
        }
        plan.before = ["PRAGMA foreign_keys = OFF", "PRAGMA legacy_alter_table = ON"];
        plan.after = ["PRAGMA legacy_alter_table = OFF", "PRAGMA foreign_keys = ON"];
        const s = plan.statements;
        s.push(`CREATE TABLE ${q(temp)} (\n${tableBody(design, checks, perColumn)}\n)`);
        const copied = design.columns.filter((c) => c.original && !c.generated && !c.original.generated);
        if (copied.length) {
          s.push(
            `INSERT INTO ${q(temp)} (${copied.map((c) => q(c.name.trim())).join(", ")})\n  SELECT ${copied
              .map((c) => copyExpression(dialect, c))
              .join(", ")} FROM ${q(ref.name)}`,
          );
        }
        s.push(`DROP TABLE ${q(ref.name)}`);
        s.push(`ALTER TABLE ${q(temp)} RENAME TO ${q(newName)}`);
        for (const i of design.indexes) s.push(createIndex(newName, design, i));
        const triggers = details.triggers ?? [];
        if (newName === ref.name) s.push(...triggers);
        plan.warnings.push(
          t("SQLite can't make this change in place, so the table is rebuilt: a new table is created, the rows are copied across, and it replaces the old one. It all happens in one transaction."),
        );
        if (triggers.length && newName !== ref.name) {
          plan.warnings.push(t("The table's triggers mention its old name, so they are removed. Recreate them afterwards."));
        }
      }
      if (dropped.length) {
        plan.warnings.push(
          dropped.length === 1 ? t("Deleting the column {0} also deletes the data in it.", dropped.map((c) => `“${c.name}”`).join(", ")) : t("Deleting the columns {0} also deletes the data in them.", dropped.map((c) => `“${c.name}”`).join(", ")),
        );
      }
      return plan;
    },

    dropObject: (ref, type) => [`DROP ${type === "view" ? "VIEW" : "TABLE"} ${qualify(ref)}`],
    truncate: (ref) => [`DELETE FROM ${qualify(ref)}`],
    rename: (ref, _type, newName) => [`ALTER TABLE ${qualify(ref)} RENAME TO ${q(newName)}`],

    async copyTable(r, ref, newName, withData) {
      const sql = (await r.value(`SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ${lit(ref.name)}`)) ?? "";
      const create = sql.replace(
        /^\s*CREATE\s+TABLE\s+(IF\s+NOT\s+EXISTS\s+)?("(?:[^"]|"")+"|`[^`]+`|\[[^\]]+\]|[\w$]+)/i,
        `CREATE TABLE ${q(newName)}`,
      );
      const out = [create];
      if (withData) out.push(`INSERT INTO ${q(newName)} SELECT * FROM ${qualify(ref)}`);
      // Indexes made with CREATE INDEX live outside the table's SQL; recreate them under new names.
      const indexes = await r.rows(
        `SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ${lit(ref.name)} AND sql IS NOT NULL`,
      );
      for (const ix of indexes) {
        const old = ix.name ?? "";
        const name = old.startsWith(ref.name) ? newName + old.slice(ref.name.length) : `${newName}_${old}`;
        const m = /^\s*CREATE\s+(UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"(?:[^"]|"")+"|`[^`]+`|\[[^\]]+\]|[\w$]+)\s+ON\s+(?:"(?:[^"]|"")+"|`[^`]+`|\[[^\]]+\]|[\w$]+)\s*(\([\s\S]*)$/i.exec(
          ix.sql ?? "",
        );
        if (m) out.push(`CREATE ${m[1] ?? ""}INDEX ${q(name)} ON ${q(newName)} ${m[2]}`);
      }
      return out;
    },

    async variables(r) {
      const pragmas = ["journal_mode", "synchronous", "foreign_keys", "encoding", "page_size", "page_count", "freelist_count", "cache_size", "auto_vacuum", "user_version", "application_id"];
      const rows = await r.rows(pragmas.map((p) => `SELECT '${p}' AS name, * FROM pragma_${p}`).join(" UNION ALL "));
      return { columns: [t("Setting"), t("Value")], rows: rows.map((row) => [row.name ?? "", Object.values(row)[1] ?? null]) };
    },
  };
  return dialect;
}

