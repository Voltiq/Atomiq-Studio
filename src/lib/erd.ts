import type { ObjectRef, TableDetails } from "./types";

/**
 * Entity–relationship diagrams: the tables of one schema (or database), their
 * columns and the foreign keys between them, laid out automatically.
 */

export interface ErdColumn {
  name: string;
  type: string;
  nullable: boolean;
  pk: boolean;
  fk: boolean;
}

export interface ErdTable {
  /** Stable id: schema.name. */
  key: string;
  ref: ObjectRef;
  view: boolean;
  /** In another schema: drawn as a placeholder, with only the columns pointed at. */
  external?: boolean;
  columns: ErdColumn[];
}

export interface ErdEdge {
  key: string;
  name: string;
  from: string;
  fromColumns: string[];
  /** The referenced table: one in the diagram, or a placeholder for one in another schema. */
  to: string | null;
  toLabel: string;
  toColumns: string[];
  /** Every referencing column allows NULL, so the relation is optional. */
  optional: boolean;
}

export interface ErdModel {
  tables: ErdTable[];
  edges: ErdEdge[];
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const ERD = {
  header: 30,
  row: 20,
  pad: 8,
  minWidth: 170,
  maxWidth: 340,
  /** Rough width of one character at the diagram's 12px font. */
  char: 7,
  gapX: 90,
  gapY: 28,
};

export const tableKey = (ref: { schema: string | null; name: string }) => `${ref.schema ?? ""}.${ref.name}`;

export function buildModel(details: TableDetails[]): ErdModel {
  const keys = new Set(details.map((d) => tableKey(d.ref)));
  const tables: ErdTable[] = details.map((d) => {
    const fkCols = new Set(d.foreignKeys.flatMap((f) => f.columns));
    return {
      key: tableKey(d.ref),
      ref: d.ref,
      view: d.type === "view",
      columns: d.columns.map((c) => ({ name: c.name, type: c.type, nullable: c.nullable, pk: c.primaryKey, fk: fkCols.has(c.name) })),
    };
  });
  const edges: ErdEdge[] = details.flatMap((d) =>
    d.foreignKeys.map((f, i) => {
      const target = tableKey({ schema: f.refSchema ?? d.ref.schema, name: f.refTable });
      const nullable = new Map(d.columns.map((c) => [c.name, c.nullable]));
      return {
        key: `${tableKey(d.ref)}#${f.name || i}`,
        name: f.name,
        from: tableKey(d.ref),
        fromColumns: f.columns,
        // Tables outside the diagram get a placeholder below, so this always has a box to point at.
        to: target,
        toLabel: f.refSchema ? `${f.refSchema}.${f.refTable}` : f.refTable,
        toColumns: f.refColumns,
        optional: f.columns.length > 0 && f.columns.every((c) => nullable.get(c) !== false),
      };
    }),
  );
  // Tables in other schemas that these point at: placeholders, so their lines have somewhere to go.
  const outside = new Map<string, ErdTable>();
  for (const d of details) {
    for (const f of d.foreignKeys) {
      const schema = f.refSchema ?? d.ref.schema;
      const key = tableKey({ schema, name: f.refTable });
      if (keys.has(key)) continue;
      const t = outside.get(key) ?? {
        key,
        ref: { database: d.ref.database, schema, name: f.refTable },
        view: false,
        external: true,
        columns: [],
      };
      for (const c of f.refColumns) {
        if (!t.columns.some((x) => x.name === c)) t.columns.push({ name: c, type: "", nullable: false, pk: true, fk: false });
      }
      outside.set(key, t);
    }
  }
  return { tables: [...tables, ...outside.values()], edges };
}

/** The columns a table shows: all of them, or only keys (with a count of the rest). */
export function shownColumns(t: ErdTable, keysOnly: boolean): ErdColumn[] {
  return keysOnly ? t.columns.filter((c) => c.pk || c.fk) : t.columns;
}

export function boxSize(t: ErdTable, keysOnly: boolean): { w: number; h: number } {
  const cols = shownColumns(t, keysOnly);
  const hidden = t.columns.length - cols.length;
  const widest = Math.max(
    t.ref.name.length + 4,
    ...cols.map((c) => c.name.length + c.type.length + 5),
  );
  const w = Math.min(ERD.maxWidth, Math.max(ERD.minWidth, widest * ERD.char + ERD.pad * 2));
  const rows = cols.length + (hidden > 0 ? 1 : 0);
  return { w, h: ERD.header + Math.max(1, rows) * ERD.row + ERD.pad };
}

/**
 * Lays tables out in columns: referenced tables on the left, the tables that
 * point at them to their right, each column ordered to keep lines short.
 * Tables with no relations go in a grid below.
 */
export function layout(model: ErdModel, keysOnly: boolean): Record<string, Box> {
  const out: Record<string, Box> = {};
  const parents = new Map<string, Set<string>>();
  const related = new Set<string>();
  for (const e of model.edges) {
    if (!e.to || e.to === e.from) continue;
    if (!parents.has(e.from)) parents.set(e.from, new Set());
    parents.get(e.from)!.add(e.to);
    related.add(e.from);
    related.add(e.to);
  }

  // Rank: 0 for tables that point at nothing; otherwise one more than their highest parent. Cycles stop at the visit.
  const rank = new Map<string, number>();
  const visiting = new Set<string>();
  const rankOf = (key: string): number => {
    const known = rank.get(key);
    if (known != null) return known;
    if (visiting.has(key)) return 0;
    visiting.add(key);
    let r = 0;
    for (const p of parents.get(key) ?? []) r = Math.max(r, rankOf(p) + 1);
    visiting.delete(key);
    rank.set(key, r);
    return r;
  };
  const connected = model.tables.filter((t) => related.has(t.key));
  const loose = model.tables.filter((t) => !related.has(t.key));
  for (const t of connected) rankOf(t.key);

  // Pull referenced tables right, next to the nearest table that uses them, so lines stay short:
  // products sits beside order_items, not two columns away at the far left.
  const children = new Map<string, string[]>();
  for (const [child, ps] of parents) for (const p of ps) children.set(p, [...(children.get(p) ?? []), child]);
  for (let pass = 0; pass < connected.length; pass++) {
    let changed = false;
    for (const t of [...connected].sort((a, b) => (rank.get(b.key) ?? 0) - (rank.get(a.key) ?? 0))) {
      const kids = (children.get(t.key) ?? []).filter((k) => k !== t.key);
      if (!kids.length) continue;
      const want = Math.min(...kids.map((k) => rank.get(k) ?? 0)) - 1;
      if (want > (rank.get(t.key) ?? 0)) {
        rank.set(t.key, want);
        changed = true;
      }
    }
    if (!changed) break;
  }

  const layers: string[][] = [];
  for (const t of connected) (layers[rank.get(t.key) ?? 0] ??= []).push(t.key);
  for (const layer of layers) layer?.sort();

  // Order each layer by where its neighbours sit, a few sweeps each way.
  const neighbours = new Map<string, string[]>();
  for (const e of model.edges) {
    if (!e.to || e.to === e.from) continue;
    neighbours.set(e.from, [...(neighbours.get(e.from) ?? []), e.to]);
    neighbours.set(e.to, [...(neighbours.get(e.to) ?? []), e.from]);
  }
  const position = new Map<string, number>();
  const index = () => layers.forEach((l) => l?.forEach((k, i) => position.set(k, i)));
  index();
  for (let sweep = 0; sweep < 4; sweep++) {
    const order = sweep % 2 === 0 ? layers.map((_, i) => i) : layers.map((_, i) => layers.length - 1 - i);
    for (const li of order) {
      const layer = layers[li];
      if (!layer) continue;
      const score = (k: string) => {
        const ns = (neighbours.get(k) ?? []).filter((n) => rank.get(n) !== li);
        return ns.length ? ns.reduce((s, n) => s + (position.get(n) ?? 0), 0) / ns.length : (position.get(k) ?? 0);
      };
      layer.sort((a, b) => score(a) - score(b));
      index();
    }
  }

  const byKey = new Map(model.tables.map((t) => [t.key, t]));
  let x = 0;
  let bottom = 0;
  for (const layer of layers) {
    if (!layer) continue;
    const sizes = layer.map((k) => boxSize(byKey.get(k)!, keysOnly));
    const width = Math.max(...sizes.map((s) => s.w));
    let y = 0;
    layer.forEach((k, i) => {
      out[k] = { x, y, ...sizes[i] };
      y += sizes[i].h + ERD.gapY;
    });
    bottom = Math.max(bottom, y);
    x += width + ERD.gapX;
  }

  // Tables without relations: a grid under the rest, as wide as the diagram (or four across).
  if (loose.length) {
    const top = connected.length ? bottom + ERD.gapY * 2 : 0;
    const maxRow = Math.max(x - ERD.gapX, 4 * (ERD.minWidth + ERD.gapX));
    let cx = 0;
    let cy = top;
    let rowH = 0;
    for (const t of [...loose].sort((a, b) => a.key.localeCompare(b.key))) {
      const s = boxSize(t, keysOnly);
      if (cx > 0 && cx + s.w > maxRow) {
        cx = 0;
        cy += rowH + ERD.gapY;
        rowH = 0;
      }
      out[t.key] = { x: cx, y: cy, ...s };
      cx += s.w + ERD.gapX / 2;
      rowH = Math.max(rowH, s.h);
    }
  }
  return out;
}

/** Where a column's row is, for attaching lines: its vertical middle. */
export function columnY(t: ErdTable, box: Box, column: string, keysOnly: boolean): number {
  const cols = shownColumns(t, keysOnly);
  const i = cols.findIndex((c) => c.name === column);
  if (i < 0) return box.y + ERD.header / 2;
  return box.y + ERD.header + i * ERD.row + ERD.row / 2;
}

/**
 * The path of a relation line, from the referencing column to the referenced
 * one, leaving and entering on the sides that face each other.
 */
export function edgePath(from: Box, fromY: number, to: Box, toY: number): { d: string; start: { x: number; y: number; dir: 1 | -1 }; end: { x: number; y: number; dir: 1 | -1 } } {
  const self = from === to;
  if (self) {
    const x = from.x + from.w;
    const d = `M ${x} ${fromY} C ${x + 50} ${fromY}, ${x + 50} ${toY}, ${x} ${toY}`;
    return { d, start: { x, y: fromY, dir: 1 }, end: { x, y: toY, dir: 1 } };
  }
  const toRight = to.x + to.w / 2 >= from.x + from.w / 2;
  const sx = toRight ? from.x + from.w : from.x;
  const ex = toRight ? to.x : to.x + to.w;
  const dir: 1 | -1 = toRight ? 1 : -1;
  // Boxes stacked in one column: go out and back on the same side.
  if (Math.abs(sx - ex) < 40 || (toRight && ex < sx) || (!toRight && ex > sx)) {
    const x1 = from.x + from.w;
    const x2 = to.x + to.w;
    const bend = Math.max(x1, x2) + 60;
    const d = `M ${x1} ${fromY} C ${bend} ${fromY}, ${bend} ${toY}, ${x2} ${toY}`;
    return { d, start: { x: x1, y: fromY, dir: 1 }, end: { x: x2, y: toY, dir: 1 } };
  }
  const mid = Math.max(40, Math.abs(ex - sx) / 2);
  const d = `M ${sx} ${fromY} C ${sx + dir * mid} ${fromY}, ${ex - dir * mid} ${toY}, ${ex} ${toY}`;
  return { d, start: { x: sx, y: fromY, dir }, end: { x: ex, y: toY, dir: (-dir) as 1 | -1 } };
}

/** The smallest box around every table, with a margin. */
export function bounds(boxes: Box[], margin = 40): Box {
  if (boxes.length === 0) return { x: 0, y: 0, w: 400, h: 300 };
  const x = Math.min(...boxes.map((b) => b.x)) - margin;
  const y = Math.min(...boxes.map((b) => b.y)) - margin;
  const r = Math.max(...boxes.map((b) => b.x + b.w)) + margin;
  const b = Math.max(...boxes.map((b) => b.y + b.h)) + margin;
  return { x, y, w: r - x, h: b - y };
}
