import { describe, expect, it } from "vitest";
import { dialectFor } from ".";
import { designFromDetails } from "./common";
import type { Engine, TableDetails } from "../types";

function products(engine: Engine): TableDetails {
  const database = engine === "sqlite" ? "main" : "shop";
  return {
    ref: { database, schema: engine === "postgres" ? "public" : null, name: "products" },
    type: "table",
    columns: [
      { name: "id", type: "integer", nullable: false, default: null, autoIncrement: false, comment: "", primaryKey: true },
      { name: "weight", type: "integer", nullable: true, default: null, autoIncrement: false, comment: "", primaryKey: false },
    ],
    indexes: [{ name: "PRIMARY", columns: ["id"], kind: "unique", primary: true }],
    foreignKeys: [],
    options: {},
    hasRowId: true,
    sql: 'CREATE TABLE "products" ("id" integer NOT NULL PRIMARY KEY, "weight" integer)',
    triggers: [],
  };
}

/** The design with `weight` made NOT NULL DEFAULT 0. */
function plan(engine: Engine) {
  const d = dialectFor(engine);
  const details = products(engine);
  const design = designFromDetails(details, d);
  const weight = design.columns.find((c) => c.name === "weight")!;
  weight.nullable = false;
  weight.default = { kind: "value", value: "0" };
  return d.alterTable(details.ref, design, details).statements;
}

describe("making a column NOT NULL with a default", () => {
  it("SQLite fills NULLs while copying into the rebuilt table", () => {
    const copy = plan("sqlite").find((s) => s.startsWith("INSERT INTO"));
    expect(copy).toContain('COALESCE("weight", 0)');
  });

  it("Postgres fills NULLs before SET NOT NULL", () => {
    const s = plan("postgres");
    const fill = s.findIndex((x) => x === `UPDATE "public"."products" SET "weight" = 0 WHERE "weight" IS NULL`);
    const notNull = s.findIndex((x) => x.includes("SET NOT NULL"));
    expect(fill).toBeGreaterThanOrEqual(0);
    expect(fill).toBeLessThan(notNull);
  });

  it("MySQL fills NULLs before MODIFY COLUMN", () => {
    const s = plan("mysql");
    expect(s[0]).toBe("UPDATE `shop`.`products` SET `weight` = 0 WHERE `weight` IS NULL");
    expect(s.slice(1).some((x) => x.includes("MODIFY COLUMN `weight` int"))).toBe(true);
  });
});
