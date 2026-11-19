import { describe, expect, it } from "vitest";
import { bounds, buildModel, edgePath, layout, shownColumns } from "./erd";
import type { ColumnInfo, ForeignKeyInfo, TableDetails } from "./types";

const col = (name: string, pk = false, nullable = !pk): ColumnInfo => ({
  name,
  type: "integer",
  nullable,
  default: null,
  autoIncrement: false,
  comment: "",
  primaryKey: pk,
});

const fk = (columns: string[], refTable: string, refSchema: string | null = null): ForeignKeyInfo => ({
  name: `${columns.join("_")}_fk`,
  columns,
  refSchema,
  refTable,
  refColumns: ["id"],
  onUpdate: "NO ACTION",
  onDelete: "NO ACTION",
});

function table(name: string, columns: ColumnInfo[], foreignKeys: ForeignKeyInfo[] = []): TableDetails {
  return { ref: { database: "shop", schema: "public", name }, type: "table", columns, indexes: [], foreignKeys, options: {} };
}

const shop = () =>
  buildModel([
    table("customers", [col("id", true), col("name")]),
    table("products", [col("id", true)]),
    table("orders", [col("id", true), col("customer_id", false, false)], [fk(["customer_id"], "customers")]),
    table("order_items", [col("order_id", true), col("product_id", true)], [fk(["order_id"], "orders"), fk(["product_id"], "products")]),
    table("audit_log", [col("at"), col("what")]),
    table("invoices", [col("id", true), col("vendor_id")], [fk(["vendor_id"], "vendors", "billing")]),
  ]);

describe("ER diagram model", () => {
  it("links foreign keys, with a placeholder for tables in another schema", () => {
    const m = shop();
    expect(m.edges.find((e) => e.from === "public.orders")).toMatchObject({ to: "public.customers", optional: false });
    expect(m.edges.find((e) => e.from === "public.invoices")).toMatchObject({ to: "billing.vendors", toLabel: "billing.vendors", optional: true });
    expect(m.tables.find((t) => t.key === "billing.vendors")).toMatchObject({ external: true, columns: [{ name: "id", pk: true }] });
    expect(m.tables.find((t) => t.key === "public.order_items")!.columns.every((c) => c.pk && c.fk)).toBe(true);
  });

  it("shows only keys when asked", () => {
    const orders = shop().tables.find((t) => t.ref.name === "customers")!;
    expect(shownColumns(orders, true).map((c) => c.name)).toEqual(["id"]);
    expect(shownColumns(orders, false)).toHaveLength(2);
  });

  it("puts referenced tables left of the tables that point at them, loose tables below", () => {
    const m = shop();
    const b = layout(m, false);
    expect(b["public.customers"].x).toBeLessThan(b["public.orders"].x);
    expect(b["public.orders"].x).toBeLessThan(b["public.order_items"].x);
    // products is only used by order_items, so it sits one column left of it, beside orders.
    expect(b["public.products"].x).toBe(b["public.orders"].x);
    const related = ["public.customers", "public.orders", "public.order_items", "public.products"];
    const bottom = Math.max(...related.map((k) => b[k].y + b[k].h));
    expect(b["public.audit_log"].y).toBeGreaterThan(bottom);
    // invoices points at a placeholder, so it's laid out with the related tables.
    expect(b["billing.vendors"].x).toBeLessThan(b["public.invoices"].x);
  });

  it("doesn't overlap tables in a column, and survives cycles", () => {
    const m = buildModel([
      table("a", [col("id", true), col("b_id")], [fk(["b_id"], "b")]),
      table("b", [col("id", true), col("a_id")], [fk(["a_id"], "a")]),
      table("c", [col("id", true), col("parent")], [fk(["parent"], "c")]),
    ]);
    const b = layout(m, false);
    expect(Object.keys(b)).toHaveLength(3);
    const all = Object.values(b);
    for (const x of all) {
      for (const y of all) {
        if (x === y) continue;
        const overlap = x.x < y.x + y.w && y.x < x.x + x.w && x.y < y.y + y.h && y.y < x.y + x.h;
        expect(overlap).toBe(false);
      }
    }
  });

  it("draws lines between the facing sides", () => {
    const left = { x: 0, y: 0, w: 100, h: 80 };
    const right = { x: 300, y: 0, w: 100, h: 80 };
    const p = edgePath(right, 40, left, 40);
    expect(p.start).toMatchObject({ x: 300, dir: -1 });
    expect(p.end).toMatchObject({ x: 100, dir: 1 });
    expect(bounds([left, right], 10)).toEqual({ x: -10, y: -10, w: 420, h: 100 });
  });
});
