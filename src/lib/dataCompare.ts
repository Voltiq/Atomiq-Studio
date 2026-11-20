import { cellText, type DbClient } from "./client";
import type { Dialect } from "./dialects";
import { primaryKeyOf, selectAllSql } from "./dialects/common";
import type { RowKey } from "./dialects/types";
import { beginSql } from "./sql";
import type { CellValue, ObjectRef, ResultColumn, TableDetails, ValueKind } from "./types";

/**
 * Data compare: the rows of two tables matched by a key, what differs, and the
 * INSERT / UPDATE / DELETE script that makes the target's rows match the source's.
 * Both sides are read whole, so it's for tables up to MAX_ROWS rows (or a filter).
 */

/** Rows read from each side at most. */
export const MAX_ROWS = 200_000;
/** Longer values arrive cut off; rows with one are compared but can't be written. */
const TEXT_LIMIT = 1024 * 1024;

export interface ColumnPair {
  name: string;
  source: string;
  target: string;
}

/** Columns on both sides, matched by name (exact first, then ignoring case). */
export function matchColumns(source: TableDetails, target: TableDetails): { pairs: ColumnPair[]; onlySource: string[]; onlyTarget: string[] } {
  const taken = new Set<string>();
  const pairs: ColumnPair[] = [];
  const onlySource: string[] = [];
  for (const c of source.columns) {
    const t =
      target.columns.find((x) => !taken.has(x.name) && x.name === c.name) ??
      target.columns.find((x) => !taken.has(x.name) && x.name.toLowerCase() === c.name.toLowerCase());
    if (!t) {
      onlySource.push(c.name);
      continue;
    }
    taken.add(t.name);
    pairs.push({ name: c.name, source: c.name, target: t.name });
  }
  return { pairs, onlySource, onlyTarget: target.columns.filter((c) => !taken.has(c.name)).map((c) => c.name) };
}

/** A key both sides have: the primary key, else a unique index, by source column names. */
export function defaultKey(source: TableDetails, target: TableDetails, pairs: ColumnPair[]): string[] {
  const bySource = new Map(pairs.map((p) => [p.source, p]));
  const byTarget = new Map(pairs.map((p) => [p.target, p]));
  const fromSource = (cols: string[]) => (cols.length && cols.every((c) => bySource.has(c)) ? cols : null);
  const fromTarget = (cols: string[]) => (cols.length && cols.every((c) => byTarget.has(c)) ? cols.map((c) => byTarget.get(c)!.source) : null);
  const unique = (d: TableDetails) => d.indexes.filter((i) => !i.primary && i.kind === "unique").map((i) => i.columns);
  return (
    fromSource(primaryKeyOf(source)) ??
    fromTarget(primaryKeyOf(target)) ??
    unique(source).map(fromSource).find(Boolean) ??
    unique(target).map(fromTarget).find(Boolean) ??
    []
  );
}

// ---------------------------------------------------------------------------
// Reading and comparing
// ---------------------------------------------------------------------------

export interface SideRows {
  columns: ResultColumn[];
  rows: CellValue[][];
  /** More rows than MAX_ROWS. */
  truncated: boolean;
}

export async function readRows(d: Dialect, r: DbClient, ref: ObjectRef, where: string, orderBy: string[]): Promise<SideRows> {
  const sql = selectAllSql(
    d,
    ref,
    where,
    orderBy.map((column) => ({ column, dir: "asc" })),
  );
  const [res] = await r.exec([sql], ref.database, { maxRows: MAX_ROWS, textLimit: TEXT_LIMIT });
  return { columns: res?.columns ?? [], rows: res?.rows ?? [], truncated: !!res?.truncated };
}

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

/** Compared as data, not as text: 10.50 = 10.5, t = true = 1, JSON regardless of key order or spacing. */
export function normalize(v: CellValue, kind: ValueKind): string | null {
  if (v === null) return null;
  if (typeof v !== "string") return "hex" in v ? `0x${v.hex.toLowerCase()}${v.truncated ? `…${v.len}` : ""}` : `${v.text}…${v.len}`;
  const s = v.trim();
  if (kind === "bool") {
    if (/^(t|true|1|yes|on)$/i.test(s)) return "true";
    if (/^(f|false|0|no|off)$/i.test(s)) return "false";
  }
  if ((kind === "number" || kind === "bool") && NUMBER.test(s)) {
    if (/[eE]/.test(s)) return String(Number(s));
    let [int, frac = ""] = s.replace(/^\+/, "").split(".");
    const neg = int.startsWith("-");
    int = int.replace(/^-/, "").replace(/^0+(?=\d)/, "") || "0";
    frac = frac.replace(/0+$/, "");
    const out = frac ? `${int}.${frac}` : int;
    return neg && out !== "0" ? `-${out}` : out;
  }
  if (kind === "date")
    return s
      .replace("T", " ")
      .replace(/(\.\d*?)0+(?=$|[-+Z])/, "$1")
      .replace(/\.(?=$|[-+Z])/, "");
  if (kind === "json") {
    try {
      return JSON.stringify(sortKeys(JSON.parse(s)));
    } catch {
      return s;
    }
  }
  return v;
}

function sortKeys(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(sortKeys);
  if (x && typeof x === "object") {
    return Object.fromEntries(
      Object.keys(x as object)
        .sort()
        .map((k) => [k, sortKeys((x as Record<string, unknown>)[k])]),
    );
  }
  return x;
}

/** The kind both sides agree on, so a number compares as a number when either side knows it's one. */
function kindOf(a: ResultColumn | undefined, b: ResultColumn | undefined): ValueKind {
  for (const k of ["json", "bool", "number", "date"] as ValueKind[]) if (a?.kind === k || b?.kind === k) return k;
  return a?.kind ?? b?.kind ?? "text";
}

export type RowStatus = "same" | "different" | "source" | "target";

export interface RowDiff {
  status: RowStatus;
  /** Values in `pairs` order. */
  source: CellValue[] | null;
  target: CellValue[] | null;
  /** Indexes into `pairs` of the values that differ. */
  changed: number[];
}

export interface Comparison {
  pairs: ColumnPair[];
  /** Indexes into `pairs`. */
  key: number[];
  rows: RowDiff[];
  counts: Record<RowStatus, number>;
  /** Keys that more than one row has, on either side. */
  duplicates: number;
}

export function compareRows(pairs: ColumnPair[], key: string[], source: SideRows, target: SideRows): Comparison {
  const sIdx = pairs.map((p) => source.columns.findIndex((c) => c.name === p.source));
  const tIdx = pairs.map((p) => target.columns.findIndex((c) => c.name === p.target));
  const kinds = pairs.map((_, i) => kindOf(source.columns[sIdx[i]], target.columns[tIdx[i]]));
  const keyIdx = key.map((k) => pairs.findIndex((p) => p.source === k)).filter((i) => i >= 0);
  const pick = (row: CellValue[], idx: number[]) => idx.map((i) => (i >= 0 ? row[i] : null));
  const keyOf = (values: CellValue[]) => JSON.stringify(keyIdx.map((i) => normalize(values[i], kinds[i])));

  let duplicates = 0;
  const targets = new Map<string, CellValue[]>();
  for (const row of target.rows) {
    const values = pick(row, tIdx);
    const k = keyOf(values);
    if (targets.has(k)) duplicates++;
    else targets.set(k, values);
  }
  const seen = new Set<string>();
  const rows: RowDiff[] = [];
  const counts: Record<RowStatus, number> = { same: 0, different: 0, source: 0, target: 0 };
  for (const row of source.rows) {
    const values = pick(row, sIdx);
    const k = keyOf(values);
    if (seen.has(k)) {
      duplicates++;
      continue;
    }
    seen.add(k);
    const t = targets.get(k);
    if (!t) {
      rows.push({ status: "source", source: values, target: null, changed: [] });
      counts.source++;
      continue;
    }
    const changed = pairs.flatMap((_, i) => (normalize(values[i], kinds[i]) === normalize(t[i], kinds[i]) ? [] : [i]));
    const status: RowStatus = changed.length ? "different" : "same";
    rows.push({ status, source: values, target: t, changed });
    counts[status]++;
  }
  for (const [k, values] of targets) {
    if (seen.has(k)) continue;
    rows.push({ status: "target", source: null, target: values, changed: [] });
    counts.target++;
  }
  return { pairs, key: keyIdx, rows, counts, duplicates };
}

// ---------------------------------------------------------------------------
// The script
// ---------------------------------------------------------------------------

export interface ScriptChoice {
  insert: boolean;
  update: boolean;
  delete: boolean;
}

/** A value cut off on the way here can't be written back. */
const whole = (v: CellValue) => v === null || typeof v === "string" || ("hex" in v && !v.truncated);

export function dataScript(
  d: Dialect,
  ref: ObjectRef,
  target: TableDetails,
  cmp: Comparison,
  choice: ScriptChoice,
  header: string[] = [],
): { sql: string; statements: number; skipped: number } {
  const col = new Map(target.columns.map((c) => [c.name, c]));
  const typeOf = (i: number) => col.get(cmp.pairs[i].target)?.type ?? "";
  // Generated columns are worked out by the server.
  const writable = cmp.pairs.map((_, i) => i).filter((i) => !col.get(cmp.pairs[i].target)?.generated);
  const keyOf = (values: CellValue[]): RowKey => ({
    values: cmp.key.map((i) => ({ column: cmp.pairs[i].target, value: values[i], type: typeOf(i) })),
    limitOne: false,
  });
  let skipped = 0;
  const deletes: string[] = [];
  const updates: string[] = [];
  const inserts: string[] = [];
  for (const r of cmp.rows) {
    if (r.status === "target" && choice.delete) {
      if (!cmp.key.every((i) => whole(r.target![i]))) skipped++;
      else deletes.push(d.deleteRow(ref, keyOf(r.target!)));
    } else if (r.status === "different" && choice.update) {
      const cols = r.changed.filter((i) => writable.includes(i) && !cmp.key.includes(i));
      if (cols.length === 0) continue;
      if (!cols.every((i) => whole(r.source![i])) || !cmp.key.every((i) => whole(r.target![i]))) {
        skipped++;
        continue;
      }
      updates.push(
        d.updateRow(
          ref,
          cols.map((i) => ({ column: cmp.pairs[i].target, value: { kind: "value", value: r.source![i], type: typeOf(i) } })),
          keyOf(r.target!),
        ),
      );
    } else if (r.status === "source" && choice.insert) {
      if (!writable.every((i) => whole(r.source![i]))) {
        skipped++;
        continue;
      }
      let sql = d.insertRow(
        ref,
        writable.map((i) => ({ column: cmp.pairs[i].target, value: { kind: "value", value: r.source![i], type: typeOf(i) } })),
      );
      // Postgres refuses values for GENERATED ALWAYS identity columns unless told to take them.
      if (d.family === "postgres" && writable.some((i) => col.get(cmp.pairs[i].target)?.identity === "always")) {
        sql = sql.replace(/\) VALUES \(/, ") OVERRIDING SYSTEM VALUE VALUES (");
      }
      inserts.push(sql);
    }
  }
  const body = [...deletes, ...updates];
  if (inserts.length) {
    const identity = writable.map((i) => col.get(cmp.pairs[i].target)!).filter((c) => c?.autoIncrement);
    // SQL Server only takes values for an identity column after IDENTITY_INSERT.
    const msIdentity = d.family === "mssql" && identity.length > 0;
    if (msIdentity) body.push(`SET IDENTITY_INSERT ${d.qualify(ref)} ON`);
    body.push(...inserts);
    if (msIdentity) body.push(`SET IDENTITY_INSERT ${d.qualify(ref)} OFF`);
    // Postgres sequences don't see values written past them; move them on so new rows don't collide.
    if (d.family === "postgres") {
      for (const c of identity) {
        body.push(
          `SELECT setval(pg_get_serial_sequence(${d.literal(d.qualify(ref))}, ${d.literal(c.name)}), COALESCE(MAX(${d.quote(c.name)}), 0) + 1, false) FROM ${d.qualify(ref)}`,
        );
      }
    }
  }
  const statements = deletes.length + updates.length + inserts.length;
  if (statements === 0) return { sql: "", statements: 0, skipped };
  const lines = header.map((h) => `-- ${h}`);
  const all = [beginSql(d.family), ...body, "COMMIT"];
  return { sql: `${lines.length ? `${lines.join("\n")}\n\n` : ""}${all.join(";\n")};\n`, statements, skipped };
}

/** A cell for showing: NULL, the text, or a binary value's hex. */
export function shown(v: CellValue): string {
  const t = cellText(v);
  return t === null ? "NULL" : typeof v === "object" && v && "hex" in v ? `0x${t}` : t;
}
