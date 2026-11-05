import { describe, expect, it } from "vitest";
import { copyRows, type CopyColumn } from "./copyAs";
import { dialectFor } from "./dialects";
import { fuzzyScore } from "../components/CommandPalette";

const columns: CopyColumn[] = [
  { name: "id", typeName: "INTEGER", kind: "number" },
  { name: "name", typeName: "TEXT", kind: "text" },
  { name: "data", typeName: "BLOB", kind: "binary" },
];
const rows = [
  ["1", "Ada, \"the\" first", { hex: "cafe", len: 2, truncated: false }],
  ["2", null, null],
];

describe("copyRows", () => {
  it("quotes CSV fields that need it", () => {
    expect(copyRows("csv", columns, rows)).toBe('id,name,data\r\n1,"Ada, ""the"" first",cafe\r\n2,,');
  });

  it("keeps numbers as numbers in JSON", () => {
    expect(JSON.parse(copyRows("json", columns, rows))).toEqual([
      { id: 1, name: 'Ada, "the" first', data: "0xcafe" },
      { id: 2, name: null, data: null },
    ]);
  });

  it("writes a Markdown table with NULLs marked", () => {
    const md = copyRows("markdown", columns, rows).split("\n");
    expect(md[1]).toBe("| ---: | --- | --- |");
    expect(md[3]).toBe("| 2 | *NULL* | *NULL* |");
  });

  it("writes INSERTs in the table's dialect", () => {
    const sql = copyRows("insert", columns, rows, {
      dialect: dialectFor("postgres"),
      table: { database: "shop", schema: "public", name: "people" },
    });
    expect(sql.split("\n")[0]).toBe(
      `INSERT INTO "public"."people" ("id", "name", "data") VALUES (1, 'Ada, "the" first', '\\xcafe'::bytea);`,
    );
    expect(sql.split("\n")[1]).toContain("VALUES (2, NULL, NULL)");
  });
});

describe("fuzzyScore", () => {
  it("prefers substrings, then word starts, then shorter names", () => {
    expect(fuzzyScore("ordit", "order_items")).toBeGreaterThan(0);
    expect(fuzzyScore("xyz", "order_items")).toBe(-1);
    expect(fuzzyScore("items", "order_items")).toBeGreaterThan(fuzzyScore("ordit", "order_items"));
    expect(fuzzyScore("orders", "orders")).toBeGreaterThan(fuzzyScore("orders", "orders_archive"));
  });
});
