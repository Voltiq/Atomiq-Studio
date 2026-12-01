import { t } from "../i18n";
import { isNumericLiteral, quoteIdent, quoteString } from "../sql";
import type {
  ColumnInfo,
  ForeignKeyInfo,
  IndexInfo,
  IndexKind,
  ObjectRef,
  ReferentialAction,
  TableDetails,
  TableSummary,
} from "../types";
import {
  columnChanged,
  designPrimaryKey,
  emptyPlan,
  foreignKeyChanged,
  indexChanged,
  isNumericType,
  isTextType,
  nameOf,
  originalKeyMap,
  parseSqlDefault,
  primaryKeyChanged,
  primaryKeyOf,
  sameList,
  valueSqlFor,
  whereKey,
  writeSql,
  fillNullsFirst,
} from "./common";
import type { ColumnDesign, DefaultValue, Dialect, ForeignKeyDesign, IndexDesign, Plan, TableDesign } from "./types";

const q = (name: string) => quoteIdent(name, "mysql");
const lit = (value: string) => quoteString(value, "mysql");
const num = (v: string | null | undefined) => (v == null || v === "" ? null : Number(v));

const INDEX_WORD: Record<IndexKind, string> = {
  index: "INDEX",
  unique: "UNIQUE INDEX",
  fulltext: "FULLTEXT INDEX",
  spatial: "SPATIAL INDEX",
};

/** CURRENT_TIMESTAMP and friends work without brackets everywhere. */
const TIME_FUNCTION = /^(current_timestamp|now|localtime|localtimestamp|current_date|current_time|curdate|curtime)(\(\d*\))?$/i;

export function mysqlDialect(engine: "mariadb" | "mysql"): Dialect {
  const maria = engine === "mariadb";

  const qualify = (ref: ObjectRef) => (ref.database ? `${q(ref.database)}.${q(ref.name)}` : q(ref.name));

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
        if (TIME_FUNCTION.test(sql) || /^\(.*\)$/s.test(sql) || /^b'[01]*'$/i.test(sql) || isNumericLiteral(sql)) return sql;
        return `(${sql})`;
      }
    }
  }

  function columnDef(c: ColumnDesign): string {
    const parts = [q(c.name.trim()), c.type.trim()];
    if (c.collation && isTextType(c.type)) parts.push(`COLLATE ${c.collation}`);
    if (c.generated) {
      parts.push(`GENERATED ALWAYS AS ${c.generated}`);
    } else {
      parts.push(c.nullable ? "NULL" : "NOT NULL");
      const def = c.autoIncrement ? null : defaultSql(c.default, c.type);
      if (def != null) parts.push(`DEFAULT ${def}`);
      if (c.onUpdate) parts.push(`ON UPDATE ${c.onUpdate}`);
      if (c.autoIncrement) parts.push("AUTO_INCREMENT");
    }
    if (c.comment) parts.push(`COMMENT ${lit(c.comment)}`);
    return parts.join(" ");
  }

  function indexColumns(design: TableDesign, idx: IndexDesign): string {
    return idx.columns
      .map((k) => {
        const known = design.columns.some((c) => c.key === k);
        if (!known) return k;
        const len = idx.lengths[k];
        return `${q(nameOf(design, k))}${len ? `(${len})` : ""}`;
      })
      .join(", ");
  }

  function indexClause(design: TableDesign, idx: IndexDesign): string {
    const name = idx.name.trim() ? ` ${q(idx.name.trim())}` : "";
    return `${INDEX_WORD[idx.kind]}${name} (${indexColumns(design, idx)})`;
  }

  function fkClause(design: TableDesign, fk: ForeignKeyDesign, database: string): string {
    const cols = fk.columns.map((k) => q(nameOf(design, k))).join(", ");
    const target = fk.refSchema && fk.refSchema !== database ? `${q(fk.refSchema)}.${q(fk.refTable)}` : q(fk.refTable);
    const auto = `${design.name.trim()}_${fk.columns.map((k) => nameOf(design, k)).join("_")}_fk`.slice(0, 64);
    const name = `CONSTRAINT ${q(fk.name.trim() || auto)} `;
    return `${name}FOREIGN KEY (${cols}) REFERENCES ${target} (${fk.refColumns.map(q).join(", ")}) ON DELETE ${fk.onDelete} ON UPDATE ${fk.onUpdate}`;
  }

  function tableOptions(design: TableDesign): string[] {
    const opts: string[] = [];
    if (design.engine) opts.push(`ENGINE=${design.engine}`);
    if (design.collation) opts.push(`COLLATE=${design.collation}`);
    if (design.comment) opts.push(`COMMENT=${lit(design.comment)}`);
    return opts;
  }

  function normaliseDefault(row: Record<string, string | null>): string | null {
    const raw = row.def;
    if (raw == null) return null;
    if (maria) return raw;
    // MySQL reports the bare value; expressions are marked in EXTRA.
    if (/default_generated/i.test(row.extra ?? "")) return raw;
    if (isNumericType(row.type ?? "") && isNumericLiteral(raw)) return raw;
    if (/^b'[01]*'$/i.test(raw)) return raw;
    return lit(raw);
  }

  const dialect: Dialect = {
    engine,
    family: "mysql",
    label: maria ? "MariaDB" : "MySQL",
    hasDatabases: true,
    hasSchemas: false,
    defaultSchema: null,
    systemDatabases: ["information_schema", "mysql", "performance_schema", "sys"],
    supports: {
      columnOrder: true,
      comments: true,
      engines: true,
      collations: true,
      transactionalDdl: false,
      onUpdate: true,
      renameDatabase: false,
      renameView: true,
      processes: true,
      variables: true,
      users: true,
    },
    typeGroups: [
      {
        label: t("Numbers"),
        types: ["int", "int unsigned", "bigint", "bigint unsigned", "tinyint", "tinyint(1)", "smallint", "mediumint", "decimal(10,2)", "float", "double", "bit(1)"],
      },
      {
        label: t("Text"),
        types: ["varchar(255)", "char(36)", "text", "mediumtext", "longtext", "tinytext", "json", "enum('a','b')", "set('a','b')"],
      },
      { label: t("Date and time"), types: ["datetime", "timestamp", "date", "time", "year"] },
      { label: t("Binary"), types: ["blob", "mediumblob", "longblob", "binary(16)", "varbinary(255)"] },
      {
        label: t("Other"),
        types: maria ? ["uuid", "inet4", "inet6", "point", "geometry"] : ["point", "geometry"],
      },
    ],
    indexKinds: ["index", "unique", "fulltext", "spatial"],
    referentialActions: ["RESTRICT", "CASCADE", "SET NULL", "NO ACTION"],
    maintenance: [
      {
        id: "optimize",
        label: t("Optimize"),
        description: t("Reclaims unused space and defragments the table."),
        sql: (ref) => [`OPTIMIZE TABLE ${qualify(ref)}`],
      },
      {
        id: "analyze",
        label: t("Analyze"),
        description: t("Refreshes the statistics the server uses to plan queries."),
        sql: (ref) => [`ANALYZE TABLE ${qualify(ref)}`],
      },
      {
        id: "check",
        label: t("Check"),
        description: t("Looks for errors in the table."),
        sql: (ref) => [`CHECK TABLE ${qualify(ref)}`],
      },
      {
        id: "repair",
        label: t("Repair"),
        description: t("Fixes a damaged MyISAM or Aria table."),
        sql: (ref) => [`REPAIR TABLE ${qualify(ref)}`],
      },
    ],
    editorDialect: maria ? "MariaSQL" : "MySQL",
    formatterLanguage: maria ? "mariadb" : "mysql",

    quote: q,
    qualify,
    literal: lit,
    valueSql: (value, type) => valueSqlFor("mysql", value, type),
    defaultSql,
    parseDefault: (c: ColumnInfo) => parseSqlDefault(c.default),

    async listDatabases(r, withStats) {
      if (!withStats) {
        const rows = await r.rows(
          "SELECT SCHEMA_NAME AS name, DEFAULT_CHARACTER_SET_NAME AS charset, DEFAULT_COLLATION_NAME AS collation FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME",
        );
        return rows.map((row) => ({
          name: row.name ?? "",
          charset: row.charset,
          collation: row.collation,
          isSystem: dialect.systemDatabases.includes((row.name ?? "").toLowerCase()),
        }));
      }
      const rows = await r.rows(
        `SELECT s.SCHEMA_NAME AS name, s.DEFAULT_CHARACTER_SET_NAME AS charset, s.DEFAULT_COLLATION_NAME AS collation,
           COUNT(t.TABLE_NAME) AS tables, SUM(t.DATA_LENGTH + t.INDEX_LENGTH) AS size
         FROM information_schema.SCHEMATA s
         LEFT JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = s.SCHEMA_NAME
         GROUP BY s.SCHEMA_NAME, s.DEFAULT_CHARACTER_SET_NAME, s.DEFAULT_COLLATION_NAME
         ORDER BY s.SCHEMA_NAME`,
      );
      return rows.map((row) => ({
        name: row.name ?? "",
        charset: row.charset,
        collation: row.collation,
        tables: num(row.tables),
        sizeBytes: num(row.size),
        isSystem: dialect.systemDatabases.includes((row.name ?? "").toLowerCase()),
      }));
    },

    async listSchemas() {
      return [];
    },

    async listObjects(r, database, _schema, withStats = false) {
      const stats = withStats
        ? ", TABLE_ROWS AS row_count, DATA_LENGTH AS data_bytes, INDEX_LENGTH AS index_bytes, ENGINE AS engine, TABLE_COLLATION AS collation, TABLE_COMMENT AS comment, COALESCE(UPDATE_TIME, CREATE_TIME) AS updated"
        : "";
      const rows = await r.rows(
        `SELECT TABLE_NAME AS name, TABLE_TYPE AS type${stats} FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${lit(database)} AND TABLE_TYPE <> 'SEQUENCE' ORDER BY TABLE_NAME`,
      );
      return rows.map((row): TableSummary => {
        const view = /view/i.test(row.type ?? "");
        return {
          name: row.name ?? "",
          schema: null,
          type: view ? "view" : "table",
          rows: view ? null : num(row.row_count),
          dataBytes: num(row.data_bytes),
          indexBytes: num(row.index_bytes),
          engine: row.engine,
          collation: row.collation,
          comment: view ? null : row.comment,
          updated: row.updated,
        };
      });
    },

    async describe(r, ref, type) {
      const db = lit(ref.database);
      const tbl = lit(ref.name);
      const [cols, idx, fks, opts] = await Promise.all([
        r.rows(
          `SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS def, EXTRA AS extra,
             COLUMN_COMMENT AS comment, COLLATION_NAME AS collation, GENERATION_EXPRESSION AS gen
           FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ${db} AND TABLE_NAME = ${tbl} ORDER BY ORDINAL_POSITION`,
        ),
        r.rows(
          `SELECT INDEX_NAME AS name, NON_UNIQUE AS non_unique, COLUMN_NAME AS col, SUB_PART AS sub_part, INDEX_TYPE AS type
           FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ${db} AND TABLE_NAME = ${tbl}
           ORDER BY INDEX_NAME = 'PRIMARY' DESC, INDEX_NAME, SEQ_IN_INDEX`,
        ),
        type === "table"
          ? r.rows(
              `SELECT k.CONSTRAINT_NAME AS name, k.COLUMN_NAME AS col, k.REFERENCED_TABLE_SCHEMA AS ref_schema,
                 k.REFERENCED_TABLE_NAME AS ref_table, k.REFERENCED_COLUMN_NAME AS ref_col,
                 r.UPDATE_RULE AS on_update, r.DELETE_RULE AS on_delete
               FROM information_schema.KEY_COLUMN_USAGE k
               JOIN information_schema.REFERENTIAL_CONSTRAINTS r
                 ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME AND r.TABLE_NAME = k.TABLE_NAME
               WHERE k.TABLE_SCHEMA = ${db} AND k.TABLE_NAME = ${tbl} AND k.REFERENCED_TABLE_NAME IS NOT NULL
               ORDER BY k.CONSTRAINT_NAME, k.ORDINAL_POSITION`,
            )
          : Promise.resolve([]),
        r.rows(
          `SELECT ENGINE AS engine, TABLE_COLLATION AS collation, TABLE_COMMENT AS comment, AUTO_INCREMENT AS auto_increment
           FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${db} AND TABLE_NAME = ${tbl}`,
        ),
      ]);

      const indexes: IndexInfo[] = [];
      for (const row of idx) {
        const name = row.name ?? "";
        let entry = indexes.find((i) => i.name === name);
        if (!entry) {
          const type = (row.type ?? "").toUpperCase();
          entry = {
            name,
            columns: [],
            lengths: [],
            primary: name === "PRIMARY",
            kind: type === "FULLTEXT" ? "fulltext" : type === "SPATIAL" ? "spatial" : row.non_unique === "0" ? "unique" : "index",
            method: type || null,
          };
          indexes.push(entry);
        }
        entry.columns.push(row.col ?? "(expression)");
        entry.lengths!.push(num(row.sub_part));
      }
      const pk = new Set(indexes.find((i) => i.primary)?.columns ?? []);

      const columns: ColumnInfo[] = cols.map((row) => {
        const extra = row.extra ?? "";
        const stored = /stored generated|persistent generated/i.test(extra);
        const virtual = /virtual generated/i.test(extra);
        const generated = (stored || virtual) && row.gen ? `(${row.gen}) ${stored ? "STORED" : "VIRTUAL"}` : null;
        return {
          name: row.name ?? "",
          type: row.type ?? "",
          nullable: row.nullable === "YES",
          default: generated ? null : normaliseDefault(row),
          autoIncrement: /auto_increment/i.test(extra),
          comment: row.comment ?? "",
          collation: row.collation,
          onUpdate: /on update ([\w()]+)/i.exec(extra)?.[1] ?? null,
          generated,
          primaryKey: pk.has(row.name ?? ""),
        };
      });

      const foreignKeys: ForeignKeyInfo[] = [];
      for (const row of fks) {
        let fk = foreignKeys.find((f) => f.name === row.name);
        if (!fk) {
          fk = {
            name: row.name ?? "",
            columns: [],
            refSchema: row.ref_schema === ref.database ? null : row.ref_schema,
            refTable: row.ref_table ?? "",
            refColumns: [],
            onUpdate: (row.on_update ?? "RESTRICT") as ReferentialAction,
            onDelete: (row.on_delete ?? "RESTRICT") as ReferentialAction,
          };
          foreignKeys.push(fk);
        }
        fk.columns.push(row.col ?? "");
        fk.refColumns.push(row.ref_col ?? "");
      }

      const o = opts[0] ?? {};
      return {
        ref,
        type,
        columns,
        indexes,
        foreignKeys,
        options: {
          engine: o.engine,
          collation: o.collation,
          comment: type === "view" ? null : o.comment,
          autoIncrement: num(o.auto_increment),
        },
      } satisfies TableDetails;
    },

    async ddl(r, ref, type) {
      const rows = await r.rows(`SHOW CREATE ${type === "view" ? "VIEW" : "TABLE"} ${qualify(ref)}`);
      const row = rows[0] ?? {};
      const text = row["Create Table"] ?? row["Create View"] ?? "";
      return text.endsWith(";") ? text : `${text};`;
    },

    async completion(r, database) {
      const rows = await r.rows(
        `SELECT TABLE_NAME AS t, COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ${lit(database)} ORDER BY TABLE_NAME, ORDINAL_POSITION`,
      );
      const out: Record<string, string[]> = {};
      for (const row of rows) (out[row.t ?? ""] ??= []).push(row.c ?? "");
      return out;
    },

    async charsets(r) {
      let rows: Record<string, string | null>[];
      try {
        // MariaDB 10.10+ keeps full collation names here.
        rows = await r.rows(
          "SELECT CHARACTER_SET_NAME AS charset, FULL_COLLATION_NAME AS collation, IS_DEFAULT AS is_default FROM information_schema.COLLATION_CHARACTER_SET_APPLICABILITY ORDER BY CHARACTER_SET_NAME, FULL_COLLATION_NAME",
        );
      } catch {
        rows = await r.rows(
          "SELECT CHARACTER_SET_NAME AS charset, COLLATION_NAME AS collation, IS_DEFAULT AS is_default FROM information_schema.COLLATIONS WHERE CHARACTER_SET_NAME IS NOT NULL ORDER BY CHARACTER_SET_NAME, COLLATION_NAME",
        );
      }
      const map = new Map<string, { charset: string; collations: string[]; defaultCollation: string }>();
      for (const row of rows) {
        const cs = row.charset ?? "";
        const entry = map.get(cs) ?? { charset: cs, collations: [], defaultCollation: "" };
        entry.collations.push(row.collation ?? "");
        if (/yes/i.test(row.is_default ?? "")) entry.defaultCollation = row.collation ?? "";
        map.set(cs, entry);
      }
      return [...map.values()];
    },

    async engines(r) {
      const rows = await r.rows("SHOW ENGINES");
      return rows
        .filter((row) => /yes|default/i.test(row.Support ?? ""))
        .map((row) => row.Engine ?? "")
        .filter(Boolean);
    },

    selectPage(ref, p) {
      const where = p.where.trim() ? ` WHERE ${p.where.trim()}` : "";
      const order = p.orderBy.length
        ? ` ORDER BY ${p.orderBy.map((s) => `${q(s.column)} ${s.dir.toUpperCase()}`).join(", ")}`
        : "";
      return `SELECT * FROM ${qualify(ref)}${where}${order} LIMIT ${p.limit} OFFSET ${p.offset}`;
    },

    async estimateRows(r, ref) {
      return num(
        await r.value(
          `SELECT TABLE_ROWS FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${lit(ref.database)} AND TABLE_NAME = ${lit(ref.name)}`,
        ),
      );
    },

    count(ref, where) {
      return `SELECT COUNT(*) FROM ${qualify(ref)}${where.trim() ? ` WHERE ${where.trim()}` : ""}`;
    },

    insertRow(ref, values) {
      if (values.length === 0) return `INSERT INTO ${qualify(ref)} () VALUES ()`;
      return `INSERT INTO ${qualify(ref)} (${values.map((v) => q(v.column)).join(", ")}) VALUES (${values
        .map((v) => writeSql(dialect, v.value))
        .join(", ")})`;
    },

    updateRow(ref, values, key) {
      const set = values.map((v) => `${q(v.column)} = ${writeSql(dialect, v.value)}`).join(", ");
      return `UPDATE ${qualify(ref)} SET ${set} WHERE ${whereKey(dialect, key)}${key.limitOne ? " LIMIT 1" : ""}`;
    },

    deleteRow(ref, key) {
      return `DELETE FROM ${qualify(ref)} WHERE ${whereKey(dialect, key)}${key.limitOne ? " LIMIT 1" : ""}`;
    },

    rowIdColumn: () => null,

    createDatabase(name, o) {
      let sql = `CREATE DATABASE ${q(name)}`;
      if (o.charset) sql += ` CHARACTER SET ${o.charset}`;
      if (o.collation) sql += ` COLLATE ${o.collation}`;
      return [sql];
    },

    dropDatabase: (name) => [`DROP DATABASE ${q(name)}`],
    createSchema: () => [],
    dropSchema: () => [],

    createTable(ref, design): Plan {
      const plan = emptyPlan();
      const lines = design.columns.map((c) => `  ${columnDef(c)}`);
      const pk = designPrimaryKey(design, null);
      if (pk.length) lines.push(`  PRIMARY KEY (${pk.map((k) => q(nameOf(design, k))).join(", ")})`);
      for (const idx of design.indexes) lines.push(`  ${indexClause(design, idx)}`);
      for (const fk of design.foreignKeys) lines.push(`  ${fkClause(design, fk, ref.database)}`);
      const opts = tableOptions(design);
      plan.statements.push(
        `CREATE TABLE ${qualify({ ...ref, name: design.name.trim() })} (\n${lines.join(",\n")}\n)${opts.length ? ` ${opts.join(" ")}` : ""}`,
      );
      return plan;
    },

    alterTable(ref, design, details): Plan {
      const plan = emptyPlan();
      const map = originalKeyMap(design);
      const table = qualify(ref);
      const pre: string[] = [...fillNullsFirst(dialect, ref, design)];
      const clauses: string[] = [];
      const post: string[] = [];

      // Foreign keys go first: an index can't be dropped while a key needs it.
      const keptFks = new Set(design.foreignKeys.flatMap((f) => (f.original ? [f.original.name] : [])));
      const fkDrops = [
        ...details.foreignKeys.filter((f) => !keptFks.has(f.name)).map((f) => f.name),
        ...design.foreignKeys.filter((f) => f.original && foreignKeyChanged(f, map)).map((f) => f.original!.name),
      ];
      if (fkDrops.length) pre.push(`ALTER TABLE ${table}\n  ${fkDrops.map((n) => `DROP FOREIGN KEY ${q(n)}`).join(",\n  ")}`);

      const keptIdx = new Set(design.indexes.flatMap((i) => (i.original ? [i.original.name] : [])));
      for (const i of details.indexes) if (!i.primary && !keptIdx.has(i.name)) clauses.push(`DROP INDEX ${q(i.name)}`);
      for (const i of design.indexes) if (i.original && indexChanged(i, map)) clauses.push(`DROP INDEX ${q(i.original.name)}`);

      const pkChanged = primaryKeyChanged(design, details);
      if (pkChanged && primaryKeyOf(details).length) clauses.push("DROP PRIMARY KEY");

      const kept = new Set(design.columns.flatMap((c) => (c.original ? [c.original.name] : [])));
      const dropped = details.columns.filter((c) => !kept.has(c.name));
      for (const c of dropped) clauses.push(`DROP COLUMN ${q(c.name)}`);

      // Existing columns whose neighbour changed get a new position.
      const before = details.columns.filter((c) => kept.has(c.name)).map((c) => map.get(c.name)!);
      const after = design.columns.filter((c) => c.original).map((c) => c.key);
      const moved = new Set<string>();
      if (!sameList(before, after)) {
        after.forEach((k, i) => {
          const prevBefore = before[before.indexOf(k) - 1] ?? null;
          const prevAfter = after[i - 1] ?? null;
          if (prevBefore !== prevAfter) moved.add(k);
        });
      }

      design.columns.forEach((c, i) => {
        const prev = design.columns[i - 1];
        const position = prev ? `AFTER ${q(prev.name.trim())}` : "FIRST";
        if (!c.original) {
          const atEnd = design.columns.slice(i + 1).every((x) => !x.original);
          clauses.push(`ADD COLUMN ${columnDef(c)}${atEnd ? "" : ` ${position}`}`);
        } else if (columnChanged(c, dialect) || moved.has(c.key)) {
          const verb = c.name.trim() === c.original.name ? "MODIFY COLUMN" : `CHANGE COLUMN ${q(c.original.name)}`;
          clauses.push(`${verb} ${columnDef(c)}${moved.has(c.key) ? ` ${position}` : ""}`);
        }
      });

      if (pkChanged) {
        const pk = designPrimaryKey(design, details);
        if (pk.length) clauses.push(`ADD PRIMARY KEY (${pk.map((k) => q(nameOf(design, k))).join(", ")})`);
      }
      for (const i of design.indexes) if (!i.original || indexChanged(i, map)) clauses.push(`ADD ${indexClause(design, i)}`);

      if (design.engine && design.engine !== (details.options.engine ?? "")) clauses.push(`ENGINE=${design.engine}`);
      if (design.collation && design.collation !== (details.options.collation ?? "")) clauses.push(`COLLATE=${design.collation}`);
      if (design.comment !== (details.options.comment ?? "")) clauses.push(`COMMENT=${lit(design.comment)}`);

      if (clauses.length) plan.statements.push(`ALTER TABLE ${table}\n  ${clauses.join(",\n  ")}`);
      for (const f of design.foreignKeys) {
        if (!f.original || foreignKeyChanged(f, map)) post.push(`ALTER TABLE ${table}\n  ADD ${fkClause(design, f, ref.database)}`);
      }
      if (design.name.trim() && design.name.trim() !== ref.name) {
        post.push(`RENAME TABLE ${table} TO ${qualify({ ...ref, name: design.name.trim() })}`);
      }
      plan.statements = [...pre, ...plan.statements, ...post];

      if (dropped.length) {
        plan.warnings.push(
          dropped.length === 1 ? t("Deleting the column {0} also deletes the data in it.", dropped.map((c) => `“${c.name}”`).join(", ")) : t("Deleting the columns {0} also deletes the data in them.", dropped.map((c) => `“${c.name}”`).join(", ")),
        );
      }
      const retyped = design.columns.filter((c) => c.original && c.type.trim().toLowerCase() !== c.original.type.toLowerCase());
      if (retyped.length) {
        plan.warnings.push(t("Changing a column's type converts its values. Values that don't fit can be cut off or rejected."));
      }
      return plan;
    },

    dropObject: (ref, type) => [`DROP ${type === "view" ? "VIEW" : "TABLE"} ${qualify(ref)}`],
    truncate: (ref) => [`TRUNCATE TABLE ${qualify(ref)}`],
    rename: (ref, _type, newName) => [`RENAME TABLE ${qualify(ref)} TO ${qualify({ ...ref, name: newName })}`],
    async copyTable(_r, ref, newName, withData) {
      const target = qualify({ ...ref, name: newName });
      const out = [`CREATE TABLE ${target} LIKE ${qualify(ref)}`];
      if (withData) out.push(`INSERT INTO ${target} SELECT * FROM ${qualify(ref)}`);
      return out;
    },

    async processes(r) {
      const res = await r.exec(["SHOW FULL PROCESSLIST"]);
      const first = res[0];
      const columns = first.columns.map((c) => c.name);
      return {
        columns,
        rows: first.rows.map((row) => row.map((v) => (v == null ? null : typeof v === "string" ? v : "hex" in v ? v.hex : v.text))),
        idColumn: Math.max(0, columns.findIndex((c) => c.toLowerCase() === "id")),
      };
    },

    killProcess: (id, queryOnly) => `KILL ${queryOnly ? "QUERY " : ""}${Number(id)}`,

    async variables(r) {
      const rows = await r.rows("SHOW GLOBAL VARIABLES");
      return {
        columns: [t("Variable"), t("Value")],
        rows: rows.map((row) => [row.Variable_name ?? "", row.Value]),
      };
    },
  };
  return dialect;
}
