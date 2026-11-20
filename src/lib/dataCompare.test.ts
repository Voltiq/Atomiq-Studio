import { describe, expect, it } from "vitest";
import { dialectFor } from "./dialects";
import { compareRows, dataScript, defaultKey, matchColumns, normalize, type SideRows } from "./dataCompare";
import type { CellValue, ColumnInfo, ResultColumn, TableDetails } from "./types";

const col = (name: string, type: string, extra: Partial<ColumnInfo> = {}): ColumnInfo => ({
  name,
  type,
  nullable: true,
  default: null,
  autoIncrement: false,
  comment: "",
  primaryKey: false,
  ...extra,
});

function details(name: string, columns: ColumnInfo[]): TableDetails {
  const pk = columns.filter((c) => c.primaryKey).map((c) => c.name);
  return {
    ref: { database: "shop", schema: "public", name },
    type: "table",
    columns,
    indexes: pk.length ? [{ name: `${name}_pkey`, columns: pk, kind: "unique", primary: true }] : [],
    foreignKeys: [],
    options: {},
  };
}

const rc = (name: string, kind: ResultColumn["kind"] = "text"): ResultColumn => ({ name, typeName: "", kind });
const side = (columns: ResultColumn[], rows: CellValue[][]): SideRows => ({ columns, rows, truncated: false });

describe("data compare", () => {
  it("reads values as data: numbers, booleans, dates and JSON", () => {
    expect(normalize("10.50", "number")).toBe(normalize("10.5", "number"));
    expect(normalize("007", "number")).toBe("7");
    expect(normalize("007", "text")).toBe("007");
    expect(normalize("-0.00", "number")).toBe("0");
    expect(normalize("t", "bool")).toBe(normalize("1", "bool"));
    expect(normalize("2025-01-02T10:00:00.000", "date")).toBe(normalize("2025-01-02 10:00:00", "date"));
    expect(normalize('{"b":1, "a":[1,2]}', "json")).toBe(normalize('{"a": [1, 2], "b": 1}', "json"));
  });

  it("matches columns by name and finds a key both sides have", () => {
    const s = details("customers", [col("id", "int", { primaryKey: true }), col("Name", "text"), col("email", "text")]);
    const t = details("customers", [col("id", "int", { primaryKey: true }), col("name", "text"), col("phone", "text")]);
    const m = matchColumns(s, t);
    expect(m.pairs.map((p) => `${p.source}→${p.target}`)).toEqual(["id→id", "Name→name"]);
    expect(m.onlySource).toEqual(["email"]);
    expect(m.onlyTarget).toEqual(["phone"]);
    expect(defaultKey(s, t, m.pairs)).toEqual(["id"]);
  });

  it("sorts rows into same, different, only in the source and only in the target", () => {
    const pairs = [
      { name: "id", source: "id", target: "id" },
      { name: "total", source: "total", target: "total" },
    ];
    const cols = [rc("id", "number"), rc("total", "number")];
    const cmp = compareRows(
      pairs,
      ["id"],
      side(cols, [
        ["1", "10.50"],
        ["2", "20"],
        ["3", "30"],
      ]),
      side(cols, [
        ["1", "10.5"],
        ["2", "25"],
        ["4", "40"],
      ]),
    );
    expect(cmp.counts).toEqual({ same: 1, different: 1, source: 1, target: 1 });
    expect(cmp.rows.find((r) => r.status === "different")!.changed).toEqual([1]);
  });

  it("writes deletes, then updates, then inserts, in one transaction", () => {
    const d = dialectFor("postgres");
    const t = details("orders", [col("id", "integer", { primaryKey: true, autoIncrement: true, identity: "always" }), col("total", "numeric(10,2)")]);
    const pairs = matchColumns(t, t).pairs;
    const cols = [rc("id", "number"), rc("total", "number")];
    const cmp = compareRows(
      pairs,
      ["id"],
      side(cols, [
        ["2", "20"],
        ["3", "30"],
      ]),
      side(cols, [
        ["2", "25"],
        ["4", "40"],
      ]),
    );
    const { sql, statements } = dataScript(d, t.ref, t, cmp, { insert: true, update: true, delete: true });
    expect(statements).toBe(3);
    const lines = sql.trim().split(";\n");
    expect(lines[0]).toBe("BEGIN");
    expect(lines[1]).toBe(`DELETE FROM "public"."orders" WHERE "id" = 4`);
    expect(lines[2]).toBe(`UPDATE "public"."orders" SET "total" = 20 WHERE "id" = 2`);
    expect(lines[3]).toBe(`INSERT INTO "public"."orders" ("id", "total") OVERRIDING SYSTEM VALUE VALUES (3, 30)`);
    expect(lines[4]).toContain("setval(pg_get_serial_sequence");
    expect(lines[5]).toBe("COMMIT;");
  });

  it("turns on IDENTITY_INSERT around SQL Server inserts, and leaves out what wasn't chosen", () => {
    const d = dialectFor("mssql");
    const t = {
      ...details("orders", [col("id", "int", { primaryKey: true, autoIncrement: true }), col("note", "nvarchar(50)")]),
      ref: { database: "shop", schema: "dbo", name: "orders" },
    };
    const pairs = matchColumns(t, t).pairs;
    const cols = [rc("id", "number"), rc("note")];
    const cmp = compareRows(pairs, ["id"], side(cols, [["1", "new"]]), side(cols, [["9", "old"]]));
    const { sql } = dataScript(d, t.ref, t, cmp, { insert: true, update: true, delete: false });
    expect(sql).toContain(
      "SET IDENTITY_INSERT [dbo].[orders] ON;\nINSERT INTO [dbo].[orders] ([id], [note]) VALUES (1, N'new');\nSET IDENTITY_INSERT [dbo].[orders] OFF",
    );
    expect(sql).not.toContain("DELETE");
  });

  it("skips rows with values cut off on the way, and counts keys that aren't unique", () => {
    const d = dialectFor("mysql");
    const t = details("docs", [col("id", "int", { primaryKey: true }), col("body", "longtext")]);
    const pairs = matchColumns(t, t).pairs;
    const cols = [rc("id", "number"), rc("body")];
    const long: CellValue = { text: "x".repeat(10), len: 5_000_000, truncated: true };
    const cmp = compareRows(
      pairs,
      ["id"],
      side(cols, [
        ["1", long],
        ["1", "dup"],
      ]),
      side(cols, []),
    );
    expect(cmp.duplicates).toBe(1);
    const out = dataScript(d, t.ref, t, cmp, { insert: true, update: true, delete: true });
    expect(out.skipped).toBe(1);
    expect(out.sql).toBe("");
  });
});
