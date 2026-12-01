import type { Dialect } from "./dialects";
import {
  columnChanged,
  designFromDetails,
  designPrimaryKey,
  foreignKeyChanged,
  indexChanged,
  nameOf,
  originalKeyMap,
  primaryKeyChanged,
  primaryKeyOf,
  sameList,
} from "./dialects/common";
import type { ForeignKeyDesign, IndexDesign, Runner, SchemaItem, SchemaItemKind, TableDesign } from "./dialects/types";
import { beginSql } from "./sql";
import type { ObjectRef, TableDetails } from "./types";
import { t } from "./i18n";

/**
 * Schema diff: what differs between two schemas (or databases) of the same
 * kind of server, and the script that makes the target match the source.
 * Table changes reuse each engine's own ALTER TABLE builder, the one the
 * structure editor uses, so the script is what saving those edits would run.
 */

export interface SchemaPlace {
  database: string;
  schema: string | null;
}

export interface Snapshot {
  place: SchemaPlace;
  tables: TableDetails[];
  views: { name: string; ddl: string }[];
  items: { item: SchemaItem; ddl: string }[];
}

export type DiffKind = "table" | "view" | SchemaItemKind;
/** What the script does to the target: create what only the source has, drop what only the target has, or change it. */
export type DiffChange = "create" | "drop" | "alter";

export interface ObjectDiff {
  /** Stable among the results: kind and id. */
  key: string;
  kind: DiffKind;
  name: string;
  /** Shown after the name, e.g. a function's arguments. */
  detail: string | null;
  change: DiffChange;
  /** What differs, one line each. */
  notes: string[];
  /** Statements by step of the script, so everything runs in an order that works. */
  steps: { phase: Phase; sql: string[] }[];
  /** Where it goes within its step: tables are created and dropped in an order their foreign keys allow. */
  rank?: number;
  /** Run outside the transaction, before and after everything (SQLite's pragmas). */
  before?: string[];
  after?: string[];
  warnings: string[];
  /** Definitions on both sides, for reading side by side. */
  source: string | null;
  target: string | null;
}

/**
 * The order of the script. Things that depend on others are dropped first and
 * created last: triggers and views go before the tables they read and come
 * back after; types and sequences come before the tables that use them.
 */
export enum Phase {
  DropTriggers,
  DropViews,
  DropRoutines,
  CreateTypes,
  CreateTables,
  AlterTables,
  DropTables,
  DropTypes,
  CreateRoutines,
  CreateViews,
  CreateTriggers,
}

// ---------------------------------------------------------------------------
// Reading a schema
// ---------------------------------------------------------------------------

/** Tables read at once. */
const PARALLEL = 6;

async function inParallel<T, R>(list: T[], work: (t: T) => Promise<R>, onDone: () => void): Promise<R[]> {
  const out: R[] = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await work(list[i]);
      onDone();
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, list.length) }, worker));
  return out;
}

export async function readSnapshot(d: Dialect, r: Runner, place: SchemaPlace, onProgress?: (done: number, total: number) => void): Promise<Snapshot> {
  const { database, schema } = place;
  const objects = await d.listObjects(r, database, schema, false);
  const items = d.listSchemaItems ? await d.listSchemaItems(r, database, schema) : [];
  // Serial columns' sequences come with their tables.
  const kept = items.filter((i) => !(i.kind === "sequence" && i.detail?.startsWith("owned by")));
  const tables = objects.filter((o) => o.type === "table");
  const views = objects.filter((o) => o.type === "view");
  const total = tables.length + views.length + kept.length;
  let done = 0;
  const tick = () => onProgress?.(++done, total);
  onProgress?.(0, total);
  const ref = (name: string): ObjectRef => ({ database, schema, name });
  const [t, v, i] = await Promise.all([
    inParallel(tables, (o) => d.describe(r, ref(o.name), "table"), tick),
    inParallel(views, async (o) => ({ name: o.name, ddl: await d.ddl(r, ref(o.name), "view") }), tick),
    inParallel(
      kept,
      async (item) => ({
        item,
        ddl: d.schemaItemDdl ? await d.schemaItemDdl(r, database, schema, item) : "",
      }),
      tick,
    ),
  ]);
  return { place, tables: t, views: v, items: i };
}

// ---------------------------------------------------------------------------
// Comparing
// ---------------------------------------------------------------------------

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Rewrites names qualified with the source's schema (or database) to the target's. */
export function retarget(sql: string, d: Dialect, from: string | null, to: string | null): string {
  if (!from || !to || from === to) return sql;
  let out = sql.split(`${d.quote(from)}.`).join(`${d.quote(to)}.`);
  // Unquoted, as Postgres writes names that need no quotes: shop.orders.
  if (/^[A-Za-z_][A-Za-z0-9_$]*$/.test(from)) {
    out = out.replace(
      new RegExp(`(?<![\\w"\`\\]$.])${escape(from)}\\.(?=["\`\\[A-Za-z_])`, "g"),
      `${/^[a-z_][a-z0-9_$]*$/.test(to) ? to : d.quote(to)}.`,
    );
  }
  return out;
}

/** The qualifier names are written with: the schema, or for MySQL the database. */
const qualifier = (d: Dialect, p: SchemaPlace) => (d.hasSchemas ? p.schema : d.family === "mysql" ? p.database : null);

/**
 * A definition without what doesn't belong to the schema: who defined it
 * (MySQL's DEFINER), a sequence's current value, trailing semicolons.
 */
export function cleanDdl(sql: string, d: Dialect): string {
  let s = sql.replace(/^\s*SELECT setval\(.*\);?\s*$/gim, "").replace(/^\s*-- Current value:.*$/gim, "");
  if (d.family === "mysql") s = s.replace(/\s+DEFINER\s*=\s*(`[^`]*`|'[^']*'|\S+?)@(`[^`]*`|'[^']*'|\S+)/gi, "");
  return s.trim().replace(/;\s*$/, "").trim();
}

/** Compared ignoring spacing and case of keywords' surroundings: only the words matter. */
const comparable = (sql: string) =>
  sql
    .replace(/\s+/g, " ")
    .replace(/\s*([(),;=])\s*/g, "$1")
    .trim();

/** Splits a definition that holds more than one statement (a DROP … IF EXISTS before the CREATE). */
function statementsOf(sql: string, family: Dialect["family"]): string[] {
  if (family === "mssql") return [sql];
  // The DDL builders put two newlines between statements; routine bodies never end a line in ";\n\n" at depth 0 before the CREATE.
  const parts = sql.split(/;\s*\n\s*\n(?=\s*(?:DROP|CREATE|SELECT setval)\b)/i);
  return parts.map((p) => p.trim().replace(/;\s*$/, "")).filter(Boolean);
}

/** True when the design and the table it came from match. */
function tableNotes(design: TableDesign, target: TableDetails, d: Dialect): string[] {
  const notes: string[] = [];
  const map = originalKeyMap(design);
  const kept = new Set(design.columns.flatMap((c) => (c.original ? [c.original.name] : [])));
  for (const c of design.columns) {
    if (!c.original) {
      notes.push(t("Add column {0} {1}", c.name, c.type));
      continue;
    }
    if (!columnChanged(c, d)) continue;
    const o = c.original;
    const parts: string[] = [];
    if (c.type.replace(/\s+/g, " ").toLowerCase() !== o.type.replace(/\s+/g, " ").toLowerCase()) parts.push(`${o.type} → ${c.type}`);
    if (c.nullable !== o.nullable) parts.push(c.nullable ? t("allow NULL") : "NOT NULL");
    const before = d.defaultSql(d.parseDefault(o), o.type);
    const after = d.defaultSql(c.default, c.type);
    if (before !== after) parts.push(after == null ? t("no default") : t("default {0}", after));
    if (c.autoIncrement !== o.autoIncrement) parts.push(c.autoIncrement ? t("auto-increment") : t("no auto-increment"));
    if (c.comment !== (o.comment ?? "")) parts.push(t("comment"));
    if ((c.collation || "") !== (o.collation ?? "")) parts.push(c.collation ? t("collation {0}", c.collation) : t("default collation"));
    if ((c.onUpdate || "") !== (o.onUpdate ?? "")) parts.push(c.onUpdate ? t("on update {0}", c.onUpdate) : t("no on update"));
    notes.push(t("Change column {0}: {1}", c.name, parts.join(", ") || t("definition")));
  }
  for (const c of target.columns) if (!kept.has(c.name)) notes.push(t("Drop column {0}", c.name));
  if (d.supports.columnOrder) {
    const before = target.columns.filter((c) => kept.has(c.name)).map((c) => c.name);
    const after = design.columns.filter((c) => c.original).map((c) => c.original!.name);
    if (!sameList(before, after)) notes.push(t("Reorder columns"));
  }
  if (primaryKeyChanged(design, target)) {
    const pk = designPrimaryKey(design, target).map((k) => nameOf(design, k));
    const was = primaryKeyOf(target);
    notes.push(pk.length ? (was.length ? t("Primary key ({0}), was ({1})", pk.join(", "), was.join(", ")) : t("Primary key ({0})", pk.join(", "))) : t("Drop primary key"));
  }
  const cols = (i: { columns: string[] }) => i.columns.map((k) => nameOf(design, k)).join(", ");
  const keptIdx = new Set(design.indexes.flatMap((i) => (i.original ? [i.original.name] : [])));
  for (const i of design.indexes) {
    if (!i.original) notes.push(i.kind === "unique" ? t("Add unique index {0} ({1})", i.name, cols(i)) : t("Add index {0} ({1})", i.name, cols(i)));
    else if (indexChanged(i, map)) notes.push(t("Change index {0}{1} ({2})", i.original.name, i.name !== i.original.name ? ` → ${i.name}` : "", cols(i)));
  }
  for (const i of target.indexes) if (!i.primary && !keptIdx.has(i.name)) notes.push(t("Drop index {0}", i.name));
  const keptFk = new Set(design.foreignKeys.flatMap((f) => (f.original ? [f.original.name] : [])));
  for (const f of design.foreignKeys) {
    const to = `${f.refTable} (${f.refColumns.join(", ")})`;
    if (!f.original) notes.push(t("Add foreign key {0} → {1}", f.name || `(${cols(f)})`, to));
    else if (foreignKeyChanged(f, map)) notes.push(t("Change foreign key {0} → {1}", f.original.name, to));
  }
  for (const f of target.foreignKeys) if (!keptFk.has(f.name)) notes.push(t("Drop foreign key {0}", f.name));
  if (d.supports.comments && design.comment !== (target.options.comment ?? "")) notes.push(t("Table comment"));
  if (d.supports.engines && design.engine && design.engine !== (target.options.engine ?? "")) notes.push(t("Engine {0}", design.engine));
  if (d.supports.collations && design.collation && design.collation !== (target.options.collation ?? "")) notes.push(t("Collation {0}", design.collation));
  return notes;
}

/** Index names the engine gives and nobody can choose. */
const ENGINE_NAMED = /^sqlite_autoindex_/;

/**
 * The source table's structure as an edit of the target table: columns,
 * indexes and keys that exist on both sides keep the target's originals, so
 * the engine's ALTER builder sees exactly what changes.
 */
export function designAgainst(source: TableDetails, target: TableDetails, sd: Dialect, td: Dialect): TableDesign {
  const base = designFromDetails(target, td);
  const src = designFromDetails(source, sd);
  const byName = new Map(base.columns.map((c) => [c.name, c]));
  const keyFor = new Map<string, string>();
  const columns = src.columns.map((c) => {
    const t = byName.get(c.name);
    const key = t ? t.key : c.key;
    keyFor.set(c.key, key);
    return { ...c, key, original: t ? t.original : null };
  });
  const remap = (keys: string[]) => keys.map((k) => keyFor.get(k) ?? k);
  const taken = new Set<string>();
  const indexes: IndexDesign[] = src.indexes.map((i) => {
    const cols = remap(i.columns);
    const lengths: Record<string, number> = {};
    for (const [k, v] of Object.entries(i.lengths)) lengths[keyFor.get(k) ?? k] = v;
    const match =
      base.indexes.find((b) => !taken.has(b.key) && b.name === i.name) ??
      base.indexes.find(
        (b) => !taken.has(b.key) && b.kind === i.kind && sameList(b.columns, cols) && !(b.name && src.indexes.some((s) => s.name === b.name)),
      );
    if (match) taken.add(match.key);
    return {
      ...i,
      // A name the engine made up (SQLite's for UNIQUE columns) can't be given to an index, so the
      // target's own name for the same index is as good.
      name: match && ENGINE_NAMED.test(i.name) ? match.name : i.name,
      columns: cols,
      lengths,
      key: match?.key ?? i.key,
      original: match?.original ?? null,
    };
  });
  const takenFk = new Set<string>();
  const foreignKeys: ForeignKeyDesign[] = src.foreignKeys.map((f) => {
    const cols = remap(f.columns);
    const match =
      base.foreignKeys.find((b) => !takenFk.has(b.key) && !!f.name && b.name === f.name) ??
      base.foreignKeys.find(
        (b) =>
          !takenFk.has(b.key) &&
          b.refTable === f.refTable &&
          sameList(b.columns, cols) &&
          !(b.name && src.foreignKeys.some((s) => s.name === b.name)),
      );
    if (match) takenFk.add(match.key);
    return {
      ...f,
      columns: cols,
      key: match?.key ?? f.key,
      original: match?.original ?? null,
    };
  });
  return { ...src, name: target.ref.name, columns, indexes, foreignKeys };
}

/**
 * New indexes written from the server's own definition where it gives one (Postgres), which keeps
 * what the structure editor doesn't model: DESC, expressions, partial indexes and index methods.
 */
function exactIndexes(statements: string[], source: TableDetails, d: Dialect, from: string | null, to: string | null): string[] {
  const defs = new Map(source.indexes.filter((i) => i.definition && !i.primary && !i.constraint).map((i) => [i.name, i.definition!]));
  if (defs.size === 0) return statements;
  return statements.map((sql) => {
    const m = /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+("(?:[^"]|"")+"|\[[^\]]+\]|`[^`]+`|\S+)\s+ON\b/i.exec(sql.trim());
    if (!m) return sql;
    const raw = m[1];
    const name = /^["[`]/.test(raw) ? raw.slice(1, -1).replace(/""/g, '"') : raw;
    const def = defs.get(name);
    return def ? retarget(def, d, from, to) : sql;
  });
}

/** Orders tables so the ones a table points at come first. */
function byDependency(tables: TableDetails[]): TableDetails[] {
  const byName = new Map(tables.map((t) => [t.ref.name, t]));
  const out: TableDetails[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (t: TableDetails) => {
    if (state.get(t.ref.name)) return;
    state.set(t.ref.name, "visiting");
    for (const f of t.foreignKeys) {
      const dep = f.refSchema ? null : byName.get(f.refTable);
      if (dep && dep !== t) visit(dep);
    }
    state.set(t.ref.name, "done");
    out.push(t);
  };
  [...tables].sort((a, b) => a.ref.name.localeCompare(b.ref.name)).forEach(visit);
  return out;
}

const ITEM_CREATE: Record<SchemaItemKind, Phase> = {
  type: Phase.CreateTypes,
  sequence: Phase.CreateTypes,
  function: Phase.CreateRoutines,
  procedure: Phase.CreateRoutines,
  macro: Phase.CreateRoutines,
  trigger: Phase.CreateTriggers,
  event: Phase.CreateTriggers,
};
const ITEM_DROP: Record<SchemaItemKind, Phase> = {
  type: Phase.DropTypes,
  sequence: Phase.DropTypes,
  function: Phase.DropRoutines,
  procedure: Phase.DropRoutines,
  macro: Phase.DropRoutines,
  trigger: Phase.DropTriggers,
  event: Phase.DropTriggers,
};
/** Their definitions replace the old one when run again; types and sequences have to be dropped first. */
const REPLACEABLE = new Set<SchemaItemKind>(["function", "procedure", "macro", "trigger", "event"]);

const KIND_ORDER: DiffKind[] = ["table", "view", "type", "sequence", "function", "procedure", "macro", "trigger", "event"];

export function compareSnapshots(source: Snapshot, target: Snapshot, sd: Dialect, td: Dialect): ObjectDiff[] {
  const from = qualifier(sd, source.place);
  const to = qualifier(td, target.place);
  const tref = (name: string): ObjectRef => ({
    database: target.place.database,
    schema: target.place.schema,
    name,
  });
  const out: ObjectDiff[] = [];

  // Tables
  const targetTables = new Map(target.tables.map((t) => [t.ref.name, t]));
  const sourceNames = new Set(source.tables.map((t) => t.ref.name));
  const created = byDependency(source.tables.filter((t) => !targetTables.has(t.ref.name)));
  created.forEach((s, rank) => {
    const design = designFromDetails(s, sd);
    const plan = td.createTable(tref(s.ref.name), design);
    plan.statements = exactIndexes(plan.statements, s, td, from, to);
    out.push({
      key: `table:${s.ref.name}`,
      kind: "table",
      name: s.ref.name,
      detail: null,
      change: "create",
      rank,
      notes: [`${s.columns.length} column${s.columns.length === 1 ? "" : "s"}`],
      steps: [{ phase: Phase.CreateTables, sql: plan.statements }],
      before: plan.before,
      after: plan.after,
      warnings: plan.warnings,
      source: null,
      target: null,
    });
  });
  for (const s of source.tables) {
    const t = targetTables.get(s.ref.name);
    if (!t) continue;
    const design = designAgainst(s, t, sd, td);
    const plan = td.alterTable(t.ref, design, t);
    plan.statements = exactIndexes(plan.statements, s, td, from, to);
    if (plan.statements.length === 0) continue;
    out.push({
      key: `table:${s.ref.name}`,
      kind: "table",
      name: s.ref.name,
      detail: null,
      change: "alter",
      notes: tableNotes(design, t, td),
      steps: [{ phase: Phase.AlterTables, sql: plan.statements }],
      before: plan.before,
      after: plan.after,
      warnings: plan.warnings,
      source: null,
      target: null,
    });
  }
  // Dropped in reverse order of dependency: tables that point at others go first.
  const dropped = byDependency(target.tables.filter((t) => !sourceNames.has(t.ref.name))).reverse();
  dropped.forEach((tb, rank) => {
    out.push({
      key: `table:${tb.ref.name}`,
      kind: "table",
      name: tb.ref.name,
      detail: null,
      change: "drop",
      rank,
      notes: [t("Its rows are deleted with it")],
      steps: [{ phase: Phase.DropTables, sql: td.dropObject(tb.ref, "table") }],
      warnings: [],
      source: null,
      target: null,
    });
  });

  // Views: dropped and created again when they differ, as their columns may change.
  const targetViews = new Map(target.views.map((v) => [v.name, v]));
  const sourceViews = new Map(source.views.map((v) => [v.name, v]));
  for (const s of source.views) {
    const tb = targetViews.get(s.name);
    const want = retarget(cleanDdl(s.ddl, sd), sd, from, to);
    if (tb && comparable(want) === comparable(cleanDdl(tb.ddl, td))) continue;
    const steps: ObjectDiff["steps"] = [];
    if (tb)
      steps.push({
        phase: Phase.DropViews,
        sql: td.dropObject(tref(s.name), "view"),
      });
    steps.push({
      phase: Phase.CreateViews,
      sql: statementsOf(want, td.family),
    });
    out.push({
      key: `view:${s.name}`,
      kind: "view",
      name: s.name,
      detail: null,
      change: tb ? "alter" : "create",
      notes: [tb ? t("Definition differs") : t("Only in the source")],
      steps,
      warnings: [],
      source: want,
      target: tb ? cleanDdl(tb.ddl, td) : null,
    });
  }
  for (const tb of target.views) {
    if (sourceViews.has(tb.name)) continue;
    out.push({
      key: `view:${tb.name}`,
      kind: "view",
      name: tb.name,
      detail: null,
      change: "drop",
      notes: [t("Only in the target")],
      steps: [{ phase: Phase.DropViews, sql: td.dropObject(tref(tb.name), "view") }],
      warnings: [],
      source: null,
      target: cleanDdl(tb.ddl, td),
    });
  }

  // Functions, procedures, triggers, sequences, types, events
  // Postgres writes the schema into a function's signature, so the source's is read as the target's.
  const id = (i: SchemaItem) => `${i.kind}:${i.id}`;
  const sourceId = (i: SchemaItem) => `${i.kind}:${retarget(i.id, sd, from, to)}`;
  const targetItems = new Map(target.items.map((x) => [id(x.item), x]));
  const sourceItems = new Map(source.items.map((x) => [sourceId(x.item), x]));
  for (const s of source.items) {
    const tb = targetItems.get(sourceId(s.item));
    const want = retarget(cleanDdl(s.ddl, sd), sd, from, to);
    if (!want || want.startsWith("--")) continue; // A definition this login can'tb read.
    if (tb && comparable(want) === comparable(cleanDdl(tb.ddl, td))) continue;
    const steps: ObjectDiff["steps"] = [];
    const warnings: string[] = [];
    if (tb && !REPLACEABLE.has(s.item.kind)) {
      steps.push({
        phase: ITEM_DROP[s.item.kind],
        sql: td.dropSchemaItem?.(target.place.database, target.place.schema, tb.item) ?? [],
      });
      if (s.item.kind === "type") warnings.push(t("Type {0} is dropped and created again, which fails while columns use it.", s.item.name));
      if (s.item.kind === "sequence") warnings.push(t("Sequence {0} starts again from its first value.", s.item.name));
    }
    steps.push({
      phase: ITEM_CREATE[s.item.kind],
      sql: statementsOf(want, td.family),
    });
    out.push({
      key: id(s.item),
      kind: s.item.kind,
      name: s.item.name,
      detail: s.item.detail,
      change: tb ? "alter" : "create",
      notes: [tb ? t("Definition differs") : t("Only in the source")],
      steps,
      warnings,
      source: want,
      target: tb ? cleanDdl(tb.ddl, td) : null,
    });
  }
  for (const tb of target.items) {
    if (sourceItems.has(id(tb.item))) continue;
    // A table's triggers go with it when it's dropped.
    if (tb.item.kind === "trigger" && tb.item.table && !sourceNames.has(tb.item.table) && targetTables.has(tb.item.table)) continue;
    const sql = td.dropSchemaItem?.(target.place.database, target.place.schema, tb.item) ?? [];
    if (!sql.length) continue;
    out.push({
      key: id(tb.item),
      kind: tb.item.kind,
      name: tb.item.name,
      detail: tb.item.detail,
      change: "drop",
      notes: [t("Only in the target")],
      steps: [{ phase: ITEM_DROP[tb.item.kind], sql }],
      warnings: [],
      source: null,
      target: cleanDdl(tb.ddl, td),
    });
  }

  // Postgres won't change a column's type, or drop it, while a trigger or view uses it. Those
  // that stay are dropped before the table changes and created again after it.
  if (td.family === "postgres") {
    const reshaping = /\bALTER COLUMN\s+\S+\s+(SET DATA\s+)?TYPE\b|\bDROP COLUMN\b|\bRENAME COLUMN\b/i;
    const handled = new Set(out.map((x) => x.key));
    const recreate = (ddl: string) => statementsOf(retarget(cleanDdl(ddl, sd), sd, from, to), td.family);
    for (const x of out) {
      if (x.kind !== "table" || x.change !== "alter" || !x.steps.some((s) => s.sql.some((q) => reshaping.test(q)))) continue;
      const around: string[] = [];
      for (const t of target.items) {
        if (t.item.kind !== "trigger" || t.item.table !== x.name) continue;
        const s = sourceItems.get(id(t.item));
        if (!s) continue; // Dropped anyway, before the tables change.
        x.steps.unshift({ phase: Phase.DropTriggers, sql: td.dropSchemaItem?.(target.place.database, target.place.schema, t.item) ?? [] });
        // A changed trigger is created again by its own entry.
        if (!handled.has(id(t.item))) x.steps.push({ phase: Phase.CreateTriggers, sql: recreate(s.ddl) });
        around.push(`trigger ${t.item.name}`);
      }
      const uses = new RegExp(`(^|[^\\w$])"?${escape(x.name)}"?([^\\w$]|$)`);
      for (const v of target.views) {
        const s = sourceViews.get(v.name);
        if (!s || handled.has(`view:${v.name}`) || !uses.test(v.ddl)) continue;
        handled.add(`view:${v.name}`);
        x.steps.unshift({ phase: Phase.DropViews, sql: td.dropObject(tref(v.name), "view") });
        x.steps.push({ phase: Phase.CreateViews, sql: recreate(s.ddl) });
        around.push(`view ${v.name}`);
      }
      if (around.length) x.notes.push(t("Drops {0} for the change, and creates {1} again after", around.join(", "), around.length === 1 ? "it" : "them"));
    }
  }

  const rank = (x: ObjectDiff) => KIND_ORDER.indexOf(x.kind);
  return out.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------
// The script
// ---------------------------------------------------------------------------

/** `transaction: false` for showing one object's statements on their own. */
export function migrationScript(diffs: ObjectDiff[], d: Dialect, header: string[] = [], transaction = true): string {
  const byPhase = new Map<Phase, string[]>();
  const before = new Set<string>();
  const after = new Set<string>();
  // The list is sorted by name for reading; within a step, dependency order wins.
  const ordered = [...diffs].sort((a, b) => (a.rank ?? 0) - (b.rank ?? 0));
  for (const x of ordered) {
    for (const s of x.steps) byPhase.set(s.phase, [...(byPhase.get(s.phase) ?? []), ...s.sql]);
    x.before?.forEach((s) => before.add(s));
    x.after?.forEach((s) => after.add(s));
  }
  const statements: string[] = [];
  const phases = Object.values(Phase).filter((p): p is Phase => typeof p === "number");
  for (const phase of phases.sort((a, b) => a - b)) {
    for (const sql of byPhase.get(phase) ?? []) statements.push(sql.trim().replace(/;\s*$/, ""));
  }
  if (statements.length === 0) return "";
  // All or nothing where the engine can roll DDL back; MySQL commits each statement on its own.
  const tx = transaction && d.supports.transactionalDdl ? [beginSql(d.family), ...statements, "COMMIT"] : statements;
  const sep = d.family === "mssql" ? "\nGO\n\n" : ";\n\n";
  const end = d.family === "mssql" ? "\nGO\n" : ";\n";
  const lines = header.map((h) => `-- ${h}`);
  const body = [...before, ...tx, ...after];
  return `${lines.length ? `${lines.join("\n")}\n\n` : ""}${body.join(sep)}${end}`;
}

/** Counts by change, for the summary line. */
export function countChanges(diffs: ObjectDiff[]): Record<DiffChange, number> {
  const out: Record<DiffChange, number> = { create: 0, drop: 0, alter: 0 };
  for (const x of diffs) out[x.change]++;
  return out;
}
