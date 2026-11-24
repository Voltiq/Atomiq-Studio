import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compareRows, dataScript, defaultKey, matchColumns, readRows } from "../lib/dataCompare";
import type { Family } from "../lib/types";
import { servers, type Side, type World } from "./servers";

const TABLE: Record<Family, string> = {
  postgres:
    "CREATE TABLE {t} (id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY, name varchar(100) NOT NULL, price numeric(10,2), happened timestamp, active boolean NOT NULL DEFAULT true, meta jsonb, note text)",
  mysql:
    "CREATE TABLE {t} (id int NOT NULL AUTO_INCREMENT PRIMARY KEY, name varchar(100) NOT NULL, price decimal(10,2), happened datetime, active boolean NOT NULL DEFAULT true, meta json, note text)",
  mssql:
    "CREATE TABLE {t} (id int IDENTITY(1,1) PRIMARY KEY, name nvarchar(100) NOT NULL, price decimal(10,2), happened datetime2, active bit NOT NULL DEFAULT 1, meta nvarchar(max), note nvarchar(max))",
  sqlite:
    "CREATE TABLE {t} (id INTEGER PRIMARY KEY, name TEXT NOT NULL, price NUMERIC, happened TEXT, active INTEGER NOT NULL DEFAULT 1, meta TEXT, note TEXT)",
  duckdb:
    "CREATE TABLE {t} (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, price DECIMAL(10,2), happened TIMESTAMP, active BOOLEAN NOT NULL DEFAULT true, meta JSON, note VARCHAR)",
};

type Row = [number, string, string | null, string | null, boolean, string | null, string | null];

const SAME: Row[] = [
  [1, "Widget", "9.99", "2026-01-02 03:04:05", true, '{"a": 1}', null],
  [5, "Thing", null, null, true, null, null],
];
const SOURCE: Row[] = [
  ...SAME,
  [2, "Gadget", "19.50", "2026-02-03 04:05:06", true, null, "first"],
  [3, "O'Brien's ünïcödé", "0.10", null, false, '{"tags": ["x", "y"]}', "two\nlines"],
];
const TARGET: Row[] = [
  ...SAME,
  [2, "Gadget", "21.00", "2026-02-03 04:05:06", false, null, "changed"],
  [4, "Leftover", "1.00", null, true, null, null],
];

function inserts(side: Side, table: string, rows: Row[]): string[] {
  const f = side.d.family;
  const text = (v: string | null) => (v === null ? "NULL" : `${f === "mssql" ? "N" : ""}'${v.replace(/'/g, "''")}'`);
  const bool = (v: boolean) => (f === "mssql" || f === "sqlite" ? (v ? "1" : "0") : v ? "TRUE" : "FALSE");
  const values = rows.map(([id, name, price, happened, active, meta, note]) =>
    [id, text(name), price ?? "NULL", text(happened), bool(active), text(meta), text(note)].join(", "),
  );
  const t = `{${table}}`;
  const head = `INSERT INTO ${t} (id, name, price, happened, active, meta, note)${f === "postgres" ? " OVERRIDING SYSTEM VALUE" : ""} VALUES`;
  const body = values.map((v) => `${head} (${v})`);
  return f === "mssql" ? [`SET IDENTITY_INSERT ${t} ON`, ...body, `SET IDENTITY_INSERT ${t} OFF`] : body;
}

async function compare(side: Side) {
  const { d, client } = side;
  const [src, dst] = [side.ref("items_src"), side.ref("items_dst")];
  const [sd, td] = await Promise.all([d.describe(client, src, "table"), d.describe(client, dst, "table")]);
  const { pairs } = matchColumns(sd, td);
  const key = defaultKey(sd, td, pairs);
  const [a, b] = await Promise.all([readRows(d, client, src, "", key), readRows(d, client, dst, "", key)]);
  return { cmp: compareRows(pairs, key, a, b), target: td };
}

for (const server of servers) {
  describe.skipIf(!!server.skip)(`data compare on ${server.label}${server.skip ? ` (${server.skip})` : ""}`, () => {
    let world: World;
    beforeAll(async () => {
      world = await server.open();
    });
    afterAll(() => world?.close());

    it("finds the differences, and its script makes the target match", async () => {
      const side = world.work;
      const table = TABLE[side.d.family];
      await side.dropTables(["items_src", "items_dst"]);
      await side.setup([
        table.replace("{t}", "{items_src}"),
        table.replace("{t}", "{items_dst}"),
        ...inserts(side, "items_src", SOURCE),
        ...inserts(side, "items_dst", TARGET),
      ]);

      const before = await compare(side);
      expect(before.cmp.key.map((i) => before.cmp.pairs[i].source)).toEqual(["id"]);
      expect(before.cmp.counts).toMatchObject({ same: 2, different: 1, source: 1, target: 1 });
      const changed = before.cmp.rows.find((r) => r.status === "different")!;
      expect(changed.changed.map((i) => before.cmp.pairs[i].source).sort()).toEqual(["active", "note", "price"]);

      const script = dataScript(side.d, side.ref("items_dst"), before.target, before.cmp, { insert: true, update: true, delete: true });
      expect(script.statements).toBe(3);
      expect(script.skipped).toBe(0);
      await side.runScript(script.sql);

      const after = await compare(side);
      expect(after.cmp.counts).toMatchObject({ same: 4, different: 0, source: 0, target: 0 });
      const text = await side.rows("SELECT name, note FROM {items_dst} WHERE id = 3");
      expect(text).toEqual([{ name: "O'Brien's ünïcödé", note: "two\nlines" }]);
      // Rows added afterwards get new ids that don't collide with the copied ones.
      if (side.d.family !== "duckdb") await side.setup(["INSERT INTO {items_dst} (name) VALUES ('after')"]);
      await side.dropTables(["items_src", "items_dst"]);
    });
  });
}
