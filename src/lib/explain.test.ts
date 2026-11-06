import { describe, expect, it } from "vitest";
import { explainSql, hottest, misestimated, parseMysqlJson, parseMysqlTree, parsePostgres, parseSqlite, selfTime } from "./explain";

describe("explainSql", () => {
  it("uses each engine's form and drops a trailing semicolon", () => {
    expect(explainSql("postgres", "SELECT 1;", true)).toBe("EXPLAIN (FORMAT JSON, ANALYZE, BUFFERS) SELECT 1");
    expect(explainSql("mariadb", "SELECT 1", true)).toBe("ANALYZE FORMAT=JSON SELECT 1");
    expect(explainSql("mysql", "SELECT 1", false)).toBe("EXPLAIN FORMAT=JSON SELECT 1");
    expect(explainSql("sqlite", "SELECT 1", false)).toBe("EXPLAIN QUERY PLAN SELECT 1");
  });
});

describe("Postgres", () => {
  const json = JSON.stringify([
    {
      Plan: {
        "Node Type": "Hash Join",
        "Join Type": "Inner",
        "Hash Cond": "(o.customer_id = c.id)",
        "Total Cost": 120.5,
        "Plan Rows": 1200,
        "Actual Rows": 1200,
        "Actual Total Time": 4.2,
        "Actual Loops": 1,
        Plans: [
          {
            "Node Type": "Seq Scan",
            "Relation Name": "orders",
            Alias: "o",
            "Total Cost": 80,
            "Plan Rows": 1200,
            "Actual Rows": 1200,
            "Actual Total Time": 1.1,
            "Actual Loops": 1,
          },
          {
            "Node Type": "Hash",
            "Total Cost": 30,
            "Plan Rows": 10,
            "Actual Rows": 240,
            "Actual Total Time": 0.5,
            "Actual Loops": 1,
            Plans: [
              {
                "Node Type": "Index Scan",
                "Relation Name": "customers",
                Alias: "c",
                "Index Name": "customers_pkey",
                "Total Cost": 25,
                "Plan Rows": 10,
                "Actual Rows": 240,
                "Actual Total Time": 0.4,
                "Actual Loops": 1,
              },
            ],
          },
        ],
      },
      "Planning Time": 0.3,
      "Execution Time": 4.5,
    },
  ]);

  it("builds the tree with joins, tables, indexes and timings", () => {
    const p = parsePostgres(json);
    expect(p.analyzed).toBe(true);
    expect(p.totalMs).toBeCloseTo(4.8);
    expect(p.root.label).toBe("Inner Hash Join");
    expect(p.root.details).toContain("hash cond: (o.customer_id = c.id)");
    const [scan, hash] = p.root.children;
    expect(scan.label).toBe("Seq Scan");
    expect(scan.details[0]).toBe("on orders o");
    expect(scan.fullScan).toBe(true);
    expect(hash.children[0].details).toEqual(["on customers c", "using customers_pkey"]);
  });

  it("finds the slowest step and bad estimates", () => {
    const p = parsePostgres(json);
    expect(selfTime(p.root)).toBeCloseTo(2.6);
    expect(hottest(p.root)?.label).toBe("Inner Hash Join");
    expect(misestimated(p.root.children[1])).toBe(true);
    expect(misestimated(p.root.children[0])).toBe(false);
  });
});

describe("MariaDB / MySQL JSON", () => {
  it("reads nested loops, sorts and access types (MariaDB ANALYZE)", () => {
    const json = JSON.stringify({
      query_block: {
        select_id: 1,
        r_loops: 1,
        r_total_time_ms: 3.5,
        filesort: {
          sort_key: "o.placed_at",
          r_total_time_ms: 0.8,
          temporary_table: {
            nested_loop: [
              {
                table: {
                  table_name: "o",
                  access_type: "ALL",
                  rows: 1200,
                  r_rows: 1200,
                  r_loops: 1,
                  r_total_time_ms: 1.2,
                  attached_condition: "o.`status` = 'paid'",
                },
              },
              {
                table: {
                  table_name: "c",
                  access_type: "eq_ref",
                  key: "PRIMARY",
                  rows: 1,
                  r_rows: 1,
                  r_loops: 300,
                  r_total_time_ms: 0.9,
                },
              },
            ],
          },
        },
      },
    });
    const p = parseMysqlJson(json);
    expect(p.analyzed).toBe(true);
    expect(p.totalMs).toBe(3.5);
    expect(p.root.label).toBe("Query block #1");
    const sort = p.root.children[0];
    expect(sort.label).toBe("Sort");
    const join = sort.children[0].children[0];
    expect(join.label).toBe("Nested loop join");
    const [orders, customers] = join.children;
    expect(orders.label).toBe("Full table scan");
    expect(orders.fullScan).toBe(true);
    expect(orders.details).toContain("filter: o.`status` = 'paid'");
    expect(customers.label).toBe("Unique index lookup");
    expect(customers.actualRows).toBe(300);
  });

  it("reads MySQL's cost info", () => {
    const p = parseMysqlJson(
      JSON.stringify({
        query_block: {
          select_id: 1,
          cost_info: { query_cost: "125.25" },
          table: { table_name: "orders", access_type: "ref", key: "idx_orders_customer", rows_examined_per_scan: 6, cost_info: { prefix_cost: "7.10" } },
        },
      }),
    );
    expect(p.root.cost).toBe(125.25);
    expect(p.root.children[0].label).toBe("Index lookup");
    expect(p.root.children[0].rows).toBe(6);
  });
});

describe("MySQL EXPLAIN ANALYZE tree", () => {
  it("nests by indentation and reads costs and timings", () => {
    const text = [
      "-> Nested loop inner join  (cost=455.25 rows=1200) (actual time=0.12..3.40 rows=1200 loops=1)",
      "    -> Table scan on o  (cost=125.25 rows=1200) (actual time=0.08..0.90 rows=1200 loops=1)",
      "    -> Single-row index lookup on c using PRIMARY (id=o.customer_id)  (cost=0.25 rows=1) (actual time=0.002..0.002 rows=1 loops=1200)",
    ].join("\n");
    const p = parseMysqlTree(text);
    expect(p.analyzed).toBe(true);
    expect(p.root.label).toBe("Nested loop inner join");
    expect(p.root.children).toHaveLength(2);
    expect(p.root.children[0].fullScan).toBe(true);
    expect(p.root.children[1].timeMs).toBeCloseTo(2.4);
    expect(p.root.children[1].actualRows).toBe(1200);
  });
});

describe("SQLite", () => {
  it("builds the tree from parent ids", () => {
    const p = parseSqlite([
      { id: 3, parent: 0, detail: "SCAN o" },
      { id: 5, parent: 0, detail: "SEARCH c USING INTEGER PRIMARY KEY (rowid=?)" },
      { id: 9, parent: 0, detail: "USE TEMP B-TREE FOR ORDER BY" },
    ]);
    expect(p.root.label).toBe("Query");
    expect(p.root.children.map((c) => c.label)).toEqual(["Full table scan", "Index search", "Temporary sort"]);
    expect(p.root.children[0].fullScan).toBe(true);
    expect(p.root.children[1].details).toEqual(["on c", "using INTEGER PRIMARY KEY (rowid=?)"]);
  });
});

describe("MariaDB 11 estimates", () => {
  it("reads per-table loops so joined lookups show how often they run", () => {
    const p = parseMysqlJson(
      JSON.stringify({
        query_block: {
          select_id: 1,
          cost: 1.21,
          nested_loop: [
            { table: { table_name: "o", access_type: "ALL", loops: 1, rows: 1200, cost: 0.21 } },
            { table: { table_name: "c", access_type: "eq_ref", key: "PRIMARY", loops: 1200, rows: 1, cost: 1.0 } },
          ],
        },
      }),
    );
    const [o, c] = p.root.children[0].children;
    expect(o.loops).toBe(1);
    expect(c.loops).toBe(1200);
    expect(c.cost).toBe(1.0);
  });
});
