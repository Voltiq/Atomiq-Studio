import type { DbClient } from "./client";
import type { Dialect } from "./dialects";
import type { ObjectRef } from "./types";

/** A foreign key in another table that points at this one. */
export interface IncomingKey {
  ref: ObjectRef;
  name: string;
  /** Columns in the referencing table. */
  columns: string[];
  /** Columns in this table they point at. */
  refColumns: string[];
}

function sql(d: Dialect, ref: ObjectRef): string {
  if (d.family === "mysql") {
    return `SELECT TABLE_SCHEMA AS db, TABLE_NAME AS tbl, CONSTRAINT_NAME AS name, COLUMN_NAME AS col, REFERENCED_COLUMN_NAME AS refcol
FROM information_schema.KEY_COLUMN_USAGE
WHERE REFERENCED_TABLE_SCHEMA = ${d.literal(ref.database)} AND REFERENCED_TABLE_NAME = ${d.literal(ref.name)}
ORDER BY TABLE_SCHEMA, TABLE_NAME, CONSTRAINT_NAME, ORDINAL_POSITION`;
  }
  if (d.family === "postgres") {
    return `SELECT n.nspname AS db, c.relname AS tbl, con.conname AS name, a.attname AS col, ra.attname AS refcol
FROM pg_constraint con
JOIN pg_class c ON c.oid = con.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN LATERAL unnest(con.conkey, con.confkey) WITH ORDINALITY AS k(attnum, refnum, ord) ON true
JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
JOIN pg_attribute ra ON ra.attrelid = con.confrelid AND ra.attnum = k.refnum
WHERE con.contype = 'f' AND con.confrelid = ${d.literal(d.qualify(ref))}::regclass
ORDER BY 1, 2, 3, k.ord`;
  }
  if (d.family === "mssql") {
    return `SELECT OBJECT_SCHEMA_NAME(fk.parent_object_id) AS db, OBJECT_NAME(fk.parent_object_id) AS tbl, fk.name,
  COL_NAME(fkc.parent_object_id, fkc.parent_column_id) AS col, COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) AS refcol
FROM sys.foreign_keys fk JOIN sys.foreign_key_columns fkc ON fkc.constraint_object_id = fk.object_id
WHERE fk.referenced_object_id = OBJECT_ID(${d.literal(d.qualify(ref))})
ORDER BY 1, 2, 3, fkc.constraint_column_id`;
  }
  return `SELECT 'main' AS db, m.name AS tbl, 'fk_' || f.id AS name, f."from" AS col, f."to" AS refcol
FROM sqlite_master m JOIN pragma_foreign_key_list(m.name) f
WHERE m.type = 'table' AND f."table" = ${d.literal(ref.name)} COLLATE NOCASE
ORDER BY m.name, f.id, f.seq`;
}

/**
 * Foreign keys elsewhere that point at `ref`. `primaryKey` fills in SQLite
 * keys that leave out the referenced column (they mean the primary key).
 */
export async function incomingKeys(d: Dialect, client: DbClient, ref: ObjectRef, primaryKey: string[]): Promise<IncomingKey[]> {
  const rows = await client.rows(sql(d, ref), ref.database);
  const byKey = new Map<string, IncomingKey>();
  for (const r of rows) {
    const key = [r.db, r.tbl, r.name].join("\u0001");
    let k = byKey.get(key);
    if (!k) {
      k = {
        ref:
          d.family === "postgres" || d.family === "mssql"
            ? { database: ref.database, schema: r.db, name: r.tbl ?? "" }
            : { database: d.family === "mysql" ? (r.db ?? ref.database) : ref.database, schema: null, name: r.tbl ?? "" },
        name: r.name ?? "",
        columns: [],
        refColumns: [],
      };
      byKey.set(key, k);
    }
    k.columns.push(r.col ?? "");
    k.refColumns.push(r.refcol ?? primaryKey[k.refColumns.length] ?? "");
  }
  return [...byKey.values()];
}
