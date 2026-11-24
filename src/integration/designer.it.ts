import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { designFromDetails, emptyDesign, newColumn, newKey } from "../lib/dialects/common";
import type { Plan, TableDesign } from "../lib/dialects/types";
import type { Family } from "../lib/types";
import { servers, type Side, type World } from "./servers";

const TYPES: Record<Family, { text: string; money: string; wider: string; int: string }> = {
  postgres: { text: "varchar(100)", money: "numeric(10,2)", wider: "numeric(12,3)", int: "integer" },
  mysql: { text: "varchar(100)", money: "decimal(10,2)", wider: "decimal(12,3)", int: "int" },
  mssql: { text: "nvarchar(100)", money: "decimal(10,2)", wider: "decimal(12,3)", int: "int" },
  sqlite: { text: "TEXT", money: "NUMERIC", wider: "REAL", int: "INTEGER" },
  duckdb: { text: "VARCHAR", money: "DECIMAL(10,2)", wider: "DECIMAL(12,3)", int: "INTEGER" },
};

/** As the designer's Save runs it: setup, the statements (in one transaction where it can), cleanup. */
async function apply(side: Side, plan: Plan) {
  await side.exec(plan.before);
  try {
    await side.exec(plan.statements, { transaction: plan.transactional, maxRows: 0 });
  } finally {
    await side.exec(plan.after).catch(() => {});
  }
}

async function details(side: Side, name: string) {
  return side.d.describe(side.client, side.ref(name), "table");
}

/** Opening the table in the designer and saving without changes does nothing. */
async function expectSettled(side: Side, name: string) {
  const now = await details(side, name);
  const plan = side.d.alterTable(side.ref(name), designFromDetails(now, side.d), now);
  expect(plan.statements, `${name} without changes`).toEqual([]);
}

for (const server of servers) {
  describe.skipIf(!!server.skip)(`table designer on ${server.label}${server.skip ? ` (${server.skip})` : ""}`, () => {
    let world: World;
    beforeAll(async () => {
      world = await server.open();
    });
    afterAll(() => world?.close());

    it("creates tables, then changes them in place", async () => {
      const side = world.work;
      const d = side.d;
      const t = TYPES[d.family];
      await side.dropTables(["it_children", "it_parents"]);

      const parents: TableDesign = { ...emptyDesign(d), name: "it_parents" };
      parents.columns.push(newColumn(d, { name: "label", type: t.text, nullable: false }));
      await apply(side, d.createTable(side.ref("it_parents"), parents));
      await expectSettled(side, "it_parents");

      const children: TableDesign = { ...emptyDesign(d), name: "it_children" };
      const name = newColumn(d, { name: "name", type: t.text, nullable: false });
      const price = newColumn(d, { name: "price", type: t.money, default: { kind: "value", value: "0" } });
      // Of the parent's id type, as a foreign key needs.
      const parentId = newColumn(d, { name: "parent_id", type: parents.columns[0].type });
      const obsolete = newColumn(d, { name: "obsolete", type: t.int });
      children.columns.push(name, price, parentId, obsolete);
      children.indexes.push({ key: newKey(), original: null, name: "it_children_name", columns: [name.key], kind: "index", lengths: {} });
      children.foreignKeys.push({
        key: newKey(),
        original: null,
        name: "it_children_parent",
        columns: [parentId.key],
        refSchema: side.place.schema,
        refTable: "it_parents",
        refColumns: ["id"],
        onUpdate: "NO ACTION",
        onDelete: d.family === "duckdb" ? "NO ACTION" : "CASCADE",
      });
      await apply(side, d.createTable(side.ref("it_children"), children));
      await expectSettled(side, "it_children");
      await side.setup([
        d.family === "duckdb" ? "INSERT INTO {it_parents} (id, label) VALUES (1, 'one')" : "INSERT INTO {it_parents} (label) VALUES ('one')",
        d.family === "duckdb"
          ? "INSERT INTO {it_children} (id, name, price, parent_id) VALUES (1, 'kept', 2.5, 1)"
          : "INSERT INTO {it_children} (name, price, parent_id) VALUES ('kept', 2.5, 1)",
      ]);

      // Rename a column, widen another, drop one, add one with a default, and index two columns.
      const before = await details(side, "it_children");
      const design = designFromDetails(before, d);
      const col = (n: string) => design.columns.find((c) => c.name === n)!;
      col("name").name = "title";
      col("price").type = t.wider;
      design.columns = design.columns.filter((c) => c.name !== "obsolete");
      const added = newColumn(d, { name: "added", type: t.text, nullable: false, default: { kind: "value", value: "x" } });
      design.columns.push(added);
      design.indexes.push({
        key: newKey(),
        original: null,
        name: "it_children_title_price",
        columns: [col("title").key, col("price").key],
        kind: "unique",
        lengths: {},
      });
      await apply(side, d.alterTable(side.ref("it_children"), design, before));

      const after = await details(side, "it_children");
      expect(after.columns.map((c) => c.name)).toEqual(["id", "title", "price", "parent_id", "added"]);
      expect(after.columns.find((c) => c.name === "price")!.type.toLowerCase()).toBe(t.wider.toLowerCase());
      // InnoDB indexes a foreign key's columns itself.
      const fkIndex = d.family === "mysql" ? ["index parent_id"] : [];
      expect(
        after.indexes
          .filter((i) => !i.primary)
          .map((i) => `${i.kind} ${i.columns.join(",")}`)
          .sort(),
      ).toEqual([...fkIndex, "index title", "unique title,price"]);
      expect(after.foreignKeys.map((f) => `${f.columns.join(",")} → ${f.refTable}(${f.refColumns.join(",")})`)).toEqual([
        "parent_id → it_parents(id)",
      ]);
      expect(await side.rows("SELECT title, added FROM {it_children}")).toEqual([{ title: "kept", added: "x" }]);
      await expectSettled(side, "it_children");
      await side.dropTables(["it_children", "it_parents"]);
    });
  });
}
