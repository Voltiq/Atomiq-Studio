import { describe, expect, it } from "vitest";
import { dialectFor } from ".";
import type { Runner, SchemaItem } from "./types";

/** A runner that answers every query with the same rows, and remembers what it was asked. */
function fake(rows: Record<string, string | null>[]): Runner & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    rows: async (sql: string) => {
      asked.push(sql);
      return rows;
    },
    value: async (sql: string) => {
      asked.push(sql);
      return rows[0] ? (Object.values(rows[0])[0] ?? null) : null;
    },
  } as unknown as Runner & { asked: string[] };
}

const item = (partial: Partial<SchemaItem>): SchemaItem => ({ kind: "function", name: "f", id: "f", detail: null, table: null, ...partial });

describe("functions, procedures, triggers… in the explorer", () => {
  it("lists only kinds it knows, with their detail and table", async () => {
    const d = dialectFor("postgres");
    const list = await d.listSchemaItems!(
      fake([
        { kind: "trigger", name: "audit", id: "audit ON orders", detail: "on orders", tbl: "orders" },
        { kind: "aggregate", name: "x", id: "x", detail: null, tbl: null },
      ]),
      "shop",
      "sales",
    );
    expect(list).toEqual([{ kind: "trigger", name: "audit", id: "audit ON orders", detail: "on orders", table: "orders" }]);
  });

  it("drops an overloaded Postgres function by its signature", () => {
    const d = dialectFor("postgres");
    expect(d.dropSchemaItem!("shop", "public", item({ name: "order_count", id: "order_count(integer,timestamp with time zone)" }))).toEqual([
      "DROP FUNCTION order_count(integer,timestamp with time zone)",
    ]);
    expect(d.dropSchemaItem!("shop", "sales", item({ kind: "trigger", name: "audit", table: "orders" }))).toEqual([
      'DROP TRIGGER "audit" ON "sales"."orders"',
    ]);
    expect(d.dropSchemaItem!("shop", "public", item({ kind: "type", name: "email", detail: "domain" }))).toEqual(['DROP DOMAIN "public"."email"']);
  });

  it("writes SQL Server definitions as CREATE OR ALTER", async () => {
    const d = dialectFor("mssql");
    const sql = await d.schemaItemDdl!(
      fake([{ def: "-- keeps comments\nCREATE   PROCEDURE dbo.p AS SELECT 1" }]),
      "shop",
      "dbo",
      item({ kind: "procedure", name: "p" }),
    );
    expect(sql).toBe("-- keeps comments\nCREATE OR ALTER   PROCEDURE dbo.p AS SELECT 1");
  });

  it("drops the old MySQL routine before creating it again", async () => {
    const d = dialectFor("mariadb");
    const r = fake([{ Procedure: "p", "Create Procedure": "CREATE DEFINER=`a`@`%` PROCEDURE `p`() BEGIN SELECT 1; END" }]);
    const sql = await d.schemaItemDdl!(r, "shop", null, item({ kind: "procedure", name: "p" }));
    expect(r.asked[0]).toBe("SHOW CREATE PROCEDURE `shop`.`p`");
    expect(sql).toBe("DROP PROCEDURE IF EXISTS `shop`.`p`;\n\nCREATE DEFINER=`a`@`%` PROCEDURE `p`() BEGIN SELECT 1; END;");
  });

  it("says so when MySQL won't show a routine", async () => {
    const d = dialectFor("mysql");
    const sql = await d.schemaItemDdl!(fake([{ Procedure: "p", "Create Procedure": null }]), "shop", null, item({ kind: "procedure", name: "p" }));
    expect(sql).toMatch(/^-- The server didn't return the definition/);
  });

  it("rebuilds a DuckDB enum from its values", async () => {
    const d = dialectFor("duckdb");
    const r = fake([{ labels: "'happy', 'sad'" }]);
    const sql = await d.schemaItemDdl!(r, "shop", "main", item({ kind: "type", name: "mood", detail: "enum" }));
    expect(sql).toBe(`CREATE TYPE "shop"."main"."mood" AS ENUM ('happy', 'sad');`);
    expect(r.asked[0]).toContain("lambda x:");
  });
});
