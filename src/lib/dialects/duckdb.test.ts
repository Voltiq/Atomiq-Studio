import { describe, expect, it } from "vitest";
import { dialectFor } from ".";
import { designFromDetails, emptyDesign, newColumn } from "./common";
import { parseDuckdb } from "../explain";
import { splitStatements } from "../sql";
import type { TableDetails } from "../types";

const d = dialectFor("duckdb");

function orders(): TableDetails {
  return {
    ref: { database: "shop", schema: "main", name: "orders" },
    type: "table",
    columns: [
      {
        name: "id",
        type: "BIGINT",
        nullable: false,
        default: "nextval('orders_id_seq')",
        autoIncrement: true,
        identity: "serial",
        comment: "",
        primaryKey: true,
      },
      { name: "total", type: "DECIMAL(10,2)", nullable: true, default: null, autoIncrement: false, comment: "", primaryKey: false },
    ],
    indexes: [{ name: "PRIMARY KEY", columns: ["id"], kind: "unique", primary: true, constraint: true }],
    foreignKeys: [],
    options: { comment: "" },
  };
}

describe("DuckDB dialect", () => {
  it("writes blobs as escaped bytes", () => {
    expect(d.valueSql({ hex: "cafe", len: 2, truncated: false }, "BLOB")).toBe("'\\xca\\xfe'::BLOB");
  });

  it("numbers a new table's id from a sequence", () => {
    const design = emptyDesign(d);
    design.name = "events";
    design.columns.push(newColumn(d, { name: "title" }));
    const plan = d.createTable({ database: "shop", schema: "main", name: "" }, design);
    expect(plan.statements[0]).toBe('CREATE SEQUENCE IF NOT EXISTS "main"."events_id_seq"');
    expect(plan.statements[1]).toContain(`"id" BIGINT NOT NULL DEFAULT nextval('main.events_id_seq')`);
    expect(plan.statements[1]).toContain('"title" VARCHAR');
    expect(plan.statements[1]).toContain('PRIMARY KEY ("id")');
  });

  it("reads a sequence default as auto-increment and leaves it alone", () => {
    const details = orders();
    const design = designFromDetails(details, d);
    expect(design.columns[0].autoIncrement).toBe(true);
    design.columns[1].nullable = false;
    expect(d.alterTable(details.ref, design, details).statements).toEqual(['ALTER TABLE "main"."orders" ALTER COLUMN "total" SET NOT NULL']);
  });

  it("drops a table's indexes around changes DuckDB refuses while they're there, then makes them again", () => {
    const details = orders();
    details.indexes.push({ name: "orders_total", columns: ["total"], kind: "index", primary: false });
    const design = designFromDetails(details, d);
    design.columns[1].name = "amount";
    expect(d.alterTable(details.ref, design, details).statements).toEqual([
      'DROP INDEX "main"."orders_total"',
      'ALTER TABLE "main"."orders" RENAME COLUMN "total" TO "amount"',
      'CREATE INDEX "orders_total" ON "main"."orders" ("amount")',
    ]);
    // Adding a column is allowed with indexes in place.
    const added = designFromDetails(details, d);
    added.columns.push(newColumn(d, { name: "note" }));
    expect(d.alterTable(details.ref, added, details).statements).toEqual(['ALTER TABLE "main"."orders" ADD COLUMN "note" VARCHAR']);
  });

  it("warns that keys can't change on an existing table", () => {
    const details = orders();
    const design = designFromDetails(details, d);
    design.columns[1].primaryKey = true;
    const plan = d.alterTable(details.ref, design, details);
    expect(plan.warnings.join(" ")).toMatch(/can't change the primary key/);
    expect(plan.statements.some((s) => /PRIMARY KEY/.test(s))).toBe(false);
  });

  it("splits dollar-quoted strings like Postgres", () => {
    const spans = splitStatements("SELECT $$a;b$$; SELECT 2", "duckdb");
    expect(spans).toHaveLength(2);
  });
});

describe("DuckDB plans", () => {
  it("reads EXPLAIN (FORMAT JSON)", () => {
    const plan = parseDuckdb(
      JSON.stringify([
        {
          name: "PROJECTION",
          extra_info: { Projections: ["code"], "Estimated Cardinality": "48" },
          children: [{ name: "SEQ_SCAN", extra_info: { Table: "shop.main.a", "Estimated Cardinality": "100" }, children: [] }],
        },
      ]),
    );
    expect(plan.analyzed).toBe(false);
    expect(plan.root.label).toBe("Projection");
    expect(plan.root.rows).toBe(48);
    expect(plan.root.children[0]).toMatchObject({ label: "Seq scan", fullScan: true, details: ["Table: shop.main.a"] });
  });

  it("reads EXPLAIN ANALYZE (FORMAT JSON) and skips the wrapper steps", () => {
    const step = (type: string, timing: number, rows: number, children: object[] = [], extra = {}) => ({
      type,
      timing,
      intermediate_rows: rows,
      extra_info: extra,
      children,
    });
    const plan = parseDuckdb(
      JSON.stringify({
        operator: [
          step("RESULT_COLLECTOR", 0, 0, [
            step("EXPLAIN_ANALYZE", 0, 0, [step("HASH_GROUP_BY", 0.002, 48, [step("TABLE_SCAN", 0.001, 98, [], { Filters: "n>1" })])]),
          ]),
        ],
      }),
    );
    expect(plan.analyzed).toBe(true);
    expect(plan.root.label).toBe("Hash group by");
    expect(plan.root.actualRows).toBe(48);
    expect(plan.root.timeMs).toBeCloseTo(3);
    expect(plan.root.children[0]).toMatchObject({ label: "Table scan", fullScan: false, actualRows: 98 });
    expect(plan.totalMs).toBeCloseTo(3);
  });
});
