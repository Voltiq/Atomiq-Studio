import { describe, expect, it } from "vitest";
import { dialectFor } from "./dialects";
import { cleanDdl, compareSnapshots, migrationScript, retarget, type Snapshot } from "./schemaDiff";
import type { ColumnInfo, Engine, ForeignKeyInfo, TableDetails } from "./types";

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

function table(database: string, schema: string | null, name: string, columns: ColumnInfo[], foreignKeys: ForeignKeyInfo[] = []): TableDetails {
  const pk = columns.filter((c) => c.primaryKey).map((c) => c.name);
  return {
    ref: { database, schema, name },
    type: "table",
    columns,
    indexes: pk.length ? [{ name: "PRIMARY", columns: pk, kind: "unique", primary: true }] : [],
    foreignKeys,
    options: {},
  };
}

const fk = (name: string, columns: string[], refTable: string): ForeignKeyInfo => ({
  name,
  columns,
  refSchema: null,
  refTable,
  refColumns: ["id"],
  onUpdate: "NO ACTION",
  onDelete: "NO ACTION",
});

function snap(_engine: Engine, database: string, schema: string | null, tables: (db: string, sc: string | null) => TableDetails[]): Snapshot {
  return {
    place: { database, schema },
    tables: tables(database, schema),
    views: [],
    items: [],
  };
}

const id = col("id", "int", {
  nullable: false,
  primaryKey: true,
  autoIncrement: true,
});

describe("schema diff", () => {
  it("finds nothing between identical schemas", () => {
    const d = dialectFor("mysql");
    const tables = (db: string) => [table(db, null, "customers", [id, col("name", "varchar(100)")])];
    expect(compareSnapshots(snap("mysql", "shop", null, tables), snap("mysql", "shop_test", null, tables), d, d)).toEqual([]);
  });

  it("alters a changed table with the engine's own ALTER TABLE", () => {
    const d = dialectFor("mysql");
    const source = snap("mysql", "shop", null, (db) => [
      table(db, null, "customers", [id, col("name", "varchar(200)", { nullable: false }), col("email", "varchar(255)")]),
    ]);
    const target = snap("mysql", "shop_test", null, (db) => [
      table(db, null, "customers", [id, col("name", "varchar(100)"), col("phone", "varchar(30)")]),
    ]);
    const [diff] = compareSnapshots(source, target, d, d);
    expect(diff).toMatchObject({
      kind: "table",
      name: "customers",
      change: "alter",
    });
    expect(diff.notes).toEqual(["Change column name: varchar(100) → varchar(200), NOT NULL", "Add column email varchar(255)", "Drop column phone"]);
    const script = migrationScript([diff], d);
    expect(script).toContain("ALTER TABLE `shop_test`.`customers`");
    expect(script).toContain("DROP COLUMN `phone`");
    expect(script).toContain("MODIFY COLUMN `name` varchar(200) NOT NULL");
    expect(script).toContain("ADD COLUMN `email` varchar(255)");
    // MySQL commits DDL anyway, so no transaction around it.
    expect(script).not.toContain("START TRANSACTION");
  });

  it("creates tables in an order their foreign keys allow, and drops in reverse", () => {
    const d = dialectFor("postgres");
    const source = snap("postgres", "app", "public", (db, sc) => [
      table(db, sc, "order_items", [id, col("order_id", "integer")], [fk("order_items_order_fk", ["order_id"], "orders")]),
      table(db, sc, "orders", [id, col("customer_id", "integer")], [fk("orders_customer_fk", ["customer_id"], "customers")]),
      table(db, sc, "customers", [id]),
    ]);
    const target = snap("postgres", "app", "staging", (db, sc) => [
      table(db, sc, "customers", [id]),
      table(db, sc, "old_lines", [id, col("old_id", "integer")], [fk("old_lines_old_fk", ["old_id"], "old")]),
      table(db, sc, "old", [id]),
    ]);
    const diffs = compareSnapshots(source, target, d, d);
    expect(diffs.map((x) => `${x.change} ${x.name}`)).toEqual(["drop old", "drop old_lines", "create order_items", "create orders"]);
    const script = migrationScript(diffs, d);
    expect(script.indexOf('CREATE TABLE "staging"."orders"')).toBeLessThan(script.indexOf('CREATE TABLE "staging"."order_items"'));
    expect(script.indexOf('DROP TABLE "staging"."old_lines"')).toBeLessThan(script.indexOf('DROP TABLE "staging"."old"'));
    // Postgres rolls DDL back, so it's all or nothing.
    expect(script.startsWith("BEGIN;")).toBe(true);
    expect(script.trim().endsWith("COMMIT;")).toBe(true);
  });

  it("recreates views that differ, written for the target schema", () => {
    const d = dialectFor("postgres");
    const view = (sc: string, where: string) => ({
      name: "big_orders",
      ddl: `CREATE OR REPLACE VIEW "${sc}"."big_orders" AS\n SELECT id FROM ${sc}.orders WHERE total > ${where};`,
    });
    const source: Snapshot = {
      place: { database: "app", schema: "public" },
      tables: [],
      views: [view("public", "100")],
      items: [],
    };
    const same: Snapshot = {
      place: { database: "app", schema: "staging" },
      tables: [],
      views: [view("staging", "100")],
      items: [],
    };
    const other: Snapshot = { ...same, views: [view("staging", "50")] };
    expect(compareSnapshots(source, same, d, d)).toEqual([]);
    const [diff] = compareSnapshots(source, other, d, d);
    expect(diff.change).toBe("alter");
    const script = migrationScript([diff], d);
    expect(script).toContain('DROP VIEW "staging"."big_orders"');
    expect(script).toContain("FROM staging.orders WHERE total > 100");
  });

  it("ignores who defined a MySQL routine and a sequence's current value", () => {
    const my = dialectFor("mysql");
    expect(cleanDdl("CREATE DEFINER=`root`@`localhost` PROCEDURE `p`() BEGIN SELECT 1; END;", my)).toBe("CREATE PROCEDURE `p`() BEGIN SELECT 1; END");
    const pg = dialectFor("postgres");
    expect(cleanDdl(`CREATE SEQUENCE "public"."n" AS bigint START WITH 1;\n\nSELECT setval('"public"."n"', 42);`, pg)).toBe(
      'CREATE SEQUENCE "public"."n" AS bigint START WITH 1',
    );
    expect(retarget("SELECT * FROM `shop`.`orders` JOIN shop.items", my, "shop", "shop_test")).toBe(
      "SELECT * FROM `shop_test`.`orders` JOIN shop_test.items",
    );
    expect(retarget("SELECT myshop.x, shop.y", my, "shop", "t")).toBe("SELECT myshop.x, t.y");
  });

  it("keeps SQLite's pragmas outside the transaction, once", () => {
    const d = dialectFor("sqlite");
    // A changed type rebuilds the table, which needs foreign keys off.
    const tables = (type: string) => (db: string) => [table(db, null, "a", [id, col("x", type)]), table(db, null, "b", [id, col("x", type)])];
    const diffs = compareSnapshots(snap("sqlite", "main", null, tables("INTEGER")), snap("sqlite", "main", null, tables("TEXT")), d, d);
    const script = migrationScript(diffs, d);
    expect(script.match(/PRAGMA foreign_keys = OFF/g)).toHaveLength(1);
    expect(script.indexOf("PRAGMA foreign_keys = OFF")).toBeLessThan(script.indexOf("BEGIN"));
    expect(script.lastIndexOf("PRAGMA foreign_keys = ON")).toBeGreaterThan(script.indexOf("COMMIT"));
  });
});

describe("schema diff between schemas of one database", () => {
  it("matches routines whose signatures name their schema", () => {
    const d = dialectFor("postgres");
    const fn = (sc: string, body: string) => ({
      item: { kind: "function" as const, name: "f", id: `${sc}.f()`, detail: "" },
      ddl: `CREATE OR REPLACE FUNCTION ${sc}.f() RETURNS int LANGUAGE sql AS $$ SELECT ${body} $$;`,
    });
    const source: Snapshot = { place: { database: "app", schema: "sales" }, tables: [], views: [], items: [fn("sales", "1")] };
    const target: Snapshot = { place: { database: "app", schema: "sales_next" }, tables: [], views: [], items: [fn("sales_next", "2")] };
    const diffs = compareSnapshots(source, target, d, d);
    expect(diffs.map((x) => x.change)).toEqual(["alter"]);
    expect(migrationScript(diffs, d)).toContain("FUNCTION sales_next.f()");
  });

  it("creates indexes from the server's own definition, DESC and all", () => {
    const d = dialectFor("postgres");
    const t = (sc: string, withIndex: boolean): TableDetails => ({
      ...table("app", sc, "orders", [id, col("placed_at", "timestamptz")]),
      indexes: withIndex
        ? [
            {
              name: "orders_placed_idx",
              columns: ["placed_at"],
              kind: "index",
              primary: false,
              definition: `CREATE INDEX orders_placed_idx ON ${sc}.orders USING btree (placed_at DESC)`,
            },
          ]
        : [],
    });
    const source: Snapshot = { place: { database: "app", schema: "sales" }, tables: [t("sales", true)], views: [], items: [] };
    const target: Snapshot = { place: { database: "app", schema: "sales_next" }, tables: [t("sales_next", false)], views: [], items: [] };
    const script = migrationScript(compareSnapshots(source, target, d, d), d);
    expect(script).toContain("CREATE INDEX orders_placed_idx ON sales_next.orders USING btree (placed_at DESC)");
  });
});

describe("Postgres columns that triggers and views use", () => {
  it("drops the trigger and view around a type change, then creates them again", () => {
    const d = dialectFor("postgres");
    const orders = (sc: string, type: string) => table("app", sc, "orders", [id, col("status", type)]);
    const trigger = (sc: string) => ({
      item: { kind: "trigger" as const, name: "audit", id: "audit ON orders", detail: "on orders", table: "orders" },
      ddl: `DROP TRIGGER IF EXISTS "audit" ON "${sc}"."orders";\n\nCREATE TRIGGER audit AFTER UPDATE OF status ON ${sc}.orders FOR EACH ROW EXECUTE FUNCTION ${sc}.log();`,
    });
    const view = (sc: string) => ({
      name: "open_orders",
      ddl: `CREATE OR REPLACE VIEW "${sc}"."open_orders" AS\n SELECT id, status FROM ${sc}.orders;`,
    });
    const source: Snapshot = {
      place: { database: "app", schema: "sales" },
      tables: [orders("sales", "varchar(20)")],
      views: [view("sales")],
      items: [trigger("sales")],
    };
    const target: Snapshot = {
      place: { database: "app", schema: "next" },
      tables: [orders("next", "varchar(30)")],
      views: [view("next")],
      items: [trigger("next")],
    };
    const diffs = compareSnapshots(source, target, d, d);
    expect(diffs).toHaveLength(1);
    const script = migrationScript(diffs, d);
    const at = (s: string) => script.indexOf(s);
    expect(at('DROP TRIGGER "audit" ON "next"."orders"')).toBeGreaterThan(0);
    expect(at('DROP TRIGGER "audit"')).toBeLessThan(at("ALTER TABLE"));
    expect(at('DROP VIEW "next"."open_orders"')).toBeLessThan(at("ALTER TABLE"));
    expect(at("CREATE OR REPLACE VIEW")).toBeGreaterThan(at("ALTER TABLE"));
    expect(at("CREATE TRIGGER audit AFTER UPDATE OF status ON next.orders")).toBeGreaterThan(at("CREATE OR REPLACE VIEW"));
  });
});

describe("SQLite's unnamed foreign keys", () => {
  it("pairs them up by their columns, so an unchanged table stays unchanged", () => {
    const d = dialectFor("sqlite");
    const tables = (db: string) => [
      table(db, null, "orders", [id]),
      table(db, null, "order_items", [id, col("order_id", "INTEGER")], [{ ...fk("", ["order_id"], "orders"), onDelete: "CASCADE" }]),
    ];
    expect(compareSnapshots(snap("sqlite", "main", null, tables), snap("sqlite", "main", null, tables), d, d)).toEqual([]);
  });
});

describe("SQLite's indexes for UNIQUE columns", () => {
  it("count as the same index as one the target made with a name of its own", () => {
    const d = dialectFor("sqlite");
    const withIndex = (name: string) => (db: string) => {
      const t = table(db, null, "customers", [id, col("email", "TEXT")]);
      t.indexes.push({ name, columns: ["email"], kind: "unique", primary: false });
      return [t];
    };
    const source = snap("sqlite", "main", null, withIndex("sqlite_autoindex_customers_1"));
    expect(compareSnapshots(source, snap("sqlite", "main", null, withIndex("customers_email_key")), d, d)).toEqual([]);
  });
});
