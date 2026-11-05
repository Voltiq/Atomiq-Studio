import { describe, expect, it } from "vitest";
import { combineWhere, filterSql, type ColumnFilter } from "./filters";
import { detectDelimiter, parseCsv } from "./csv";
import { dialectFor } from "./dialects";

const f = (column: string, op: ColumnFilter["op"], value = ""): ColumnFilter => ({ id: column + op, column, op, value });

describe("column filters", () => {
  const pg = dialectFor("postgres");
  const my = dialectFor("mysql");

  it("quotes values by column type", () => {
    expect(filterSql(pg, f("id", "=", "5"), "integer")).toBe(`"id" = 5`);
    expect(filterSql(pg, f("name", "!=", "Ada"), "text")).toBe(`"name" <> 'Ada'`);
    expect(filterSql(my, f("country", "in", "DE, FR"), "varchar(2)")).toBe("`country` IN ('DE', 'FR')");
  });

  it("escapes LIKE wildcards and compares text on Postgres", () => {
    expect(filterSql(pg, f("sku", "contains", "50%_off"), "text")).toBe(
      `CAST("sku" AS TEXT) LIKE '%50!%!_off%' ESCAPE '!'`,
    );
    expect(filterSql(my, f("sku", "starts", "SKU"), "text")).toBe("`sku` LIKE 'SKU%' ESCAPE '!'");
  });

  it("joins the WHERE box and the filters with AND", () => {
    expect(combineWhere(pg, "", [], () => "")).toBe("");
    expect(combineWhere(pg, "a = 1 OR b = 2", [f("c", "null")], () => "")).toBe(`(a = 1 OR b = 2) AND "c" IS NULL`);
  });
});

describe("CSV", () => {
  it("handles quotes, embedded separators and line breaks", () => {
    expect(parseCsv('id,name\r\n1,"Ada, ""the"" first"\n2,"two\nlines"\n', ",")).toEqual([
      ["id", "name"],
      ["1", 'Ada, "the" first'],
      ["2", "two\nlines"],
    ]);
  });

  it("drops a byte order mark and keeps empty fields", () => {
    expect(parseCsv("﻿a;b;c\n1;;3", ";")).toEqual([
      ["a", "b", "c"],
      ["1", "", "3"],
    ]);
  });

  it("detects the separator", () => {
    expect(detectDelimiter("a;b;c\n1;2;3\n")).toBe(";");
    expect(detectDelimiter("a\tb\n1\t2\n")).toBe("\t");
    expect(detectDelimiter("a,b\n1,2\n")).toBe(",");
  });
});
