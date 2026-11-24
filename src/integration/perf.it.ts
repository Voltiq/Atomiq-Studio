// Timings for a 1M-row table, run as the table view and the query tab run them:
//   ATOMIQ_PERF=1 npm run test:integration -- perf
// Prints a table; nothing is asserted, as timings depend on the machine.

import { afterAll, beforeAll, describe, it } from "vitest";
import { selectAllSql } from "../lib/dialects/common";
import type { Family } from "../lib/types";
import { servers, type Side, type World } from "./servers";

const ROWS = Number(process.env.ATOMIQ_PERF_ROWS || 1_000_000);
const PAGE = 100;

const TABLE: Record<Family, string> = {
  postgres:
    "CREATE TABLE {perf} (id integer PRIMARY KEY, name varchar(100) NOT NULL, amount numeric(10,2), created timestamp, category integer, note text)",
  mysql: "CREATE TABLE {perf} (id int PRIMARY KEY, name varchar(100) NOT NULL, amount decimal(10,2), created datetime, category int, note text)",
  mssql:
    "CREATE TABLE {perf} (id int PRIMARY KEY, name nvarchar(100) NOT NULL, amount decimal(10,2), created datetime2, category int, note nvarchar(max))",
  sqlite: "CREATE TABLE {perf} (id INTEGER PRIMARY KEY, name TEXT NOT NULL, amount NUMERIC, created TEXT, category INTEGER, note TEXT)",
  duckdb:
    "CREATE TABLE {perf} (id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, amount DECIMAL(10,2), created TIMESTAMP, category INTEGER, note VARCHAR)",
};

function fill(f: Family): string[] {
  const n = ROWS;
  switch (f) {
    case "postgres":
      return [
        `INSERT INTO {perf} SELECT g, 'name ' || g, (g % 100000) / 100.0, timestamp '2020-01-01' + g * interval '1 minute', g % 50, md5(g::text) FROM generate_series(1, ${n}) g`,
        "ANALYZE {perf}",
      ];
    case "mysql":
      return [
        "DROP TABLE IF EXISTS {perf_digits}",
        "CREATE TABLE {perf_digits} (d int)",
        "INSERT INTO {perf_digits} VALUES (0),(1),(2),(3),(4),(5),(6),(7),(8),(9)",
        `INSERT INTO {perf} SELECT g, CONCAT('name ', g), (g % 100000) / 100.0, TIMESTAMP '2020-01-01 00:00:00' + INTERVAL g MINUTE, g % 50, MD5(g)
           FROM (SELECT a.d + 10 * b.d + 100 * c.d + 1000 * e.d + 10000 * h.d + 100000 * k.d + 1 AS g
                 FROM {perf_digits} a, {perf_digits} b, {perf_digits} c, {perf_digits} e, {perf_digits} h, {perf_digits} k) s WHERE g <= ${n}`,
        "DROP TABLE {perf_digits}",
        "ANALYZE TABLE {perf}",
      ];
    case "mssql":
      return [
        `INSERT INTO {perf} SELECT g, CONCAT('name ', g), (g % 100000) / 100.0, DATEADD(minute, g, '2020-01-01'), g % 50, CONVERT(nvarchar(32), HASHBYTES('MD5', CAST(g AS varchar(10))), 2)
           FROM (SELECT TOP (${n}) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS g FROM sys.all_columns a CROSS JOIN sys.all_columns b CROSS JOIN sys.all_columns c) s`,
      ];
    case "sqlite":
      return [
        `WITH RECURSIVE s(g) AS (SELECT 1 UNION ALL SELECT g + 1 FROM s WHERE g < ${n})
         INSERT INTO {perf} SELECT g, 'name ' || g, (g % 100000) / 100.0, datetime('2020-01-01', '+' || g || ' minutes'), g % 50, hex(randomblob(16)) FROM s`,
      ];
    case "duckdb":
      return [
        `INSERT INTO {perf} SELECT g, 'name ' || g, (g % 100000) / 100.0, TIMESTAMP '2020-01-01' + g * INTERVAL 1 MINUTE, g % 50, md5(g::VARCHAR) FROM range(1, ${n} + 1) t(g)`,
      ];
  }
}

async function time<T>(f: () => Promise<T>): Promise<number> {
  const start = performance.now();
  await f();
  return performance.now() - start;
}

/** The table view's page query, timed as the view sees it: from asking to having the rows. */
async function page(side: Side, opts: { offset?: number; where?: string; sort?: { column: string; dir: "asc" | "desc" }[] }) {
  const ref = side.ref("perf");
  // The table has a primary key, so no row id is read alongside.
  const sql = side.d.selectPage(ref, { where: opts.where ?? "", orderBy: opts.sort ?? [], offset: opts.offset ?? 0, limit: PAGE + 1, rowId: null });
  return time(() => side.client.run([sql], { database: ref.database }, { maxRows: PAGE + 1 }));
}

const results: Record<string, Record<string, string>> = {};

for (const server of servers) {
  describe.skipIf(!process.env.ATOMIQ_PERF || !!server.skip)(`performance on ${server.label}`, () => {
    let world: World;
    beforeAll(async () => {
      world = await server.open();
    }, 600_000);
    afterAll(async () => {
      await world?.work.dropTables(["perf"]).catch(() => {});
      await world?.close();
    });

    it(`pages through ${ROWS.toLocaleString()} rows`, { timeout: 900_000 }, async () => {
      const side = world.work;
      const f = side.d.family;
      await side.dropTables(["perf"]);
      const fillMs = await time(() => side.setup([TABLE[f], ...fill(f)]));
      const ref = side.ref("perf");
      const r: Record<string, string> = { fill: `${(fillMs / 1000).toFixed(1)} s` };
      const ms = (v: number) => `${Math.round(v)} ms`;
      await page(side, {}); // warm up
      r["first page"] = ms(await page(side, {}));
      r["page at 50%"] = ms(await page(side, { offset: Math.floor(ROWS / 2) }));
      r["last page"] = ms(await page(side, { offset: ROWS - PAGE }));
      r["count"] = ms(await time(() => side.client.value(side.d.count(ref, ""), ref.database)));
      r["estimate"] = side.d.estimateRows ? ms(await time(() => side.d.estimateRows!(side.client, ref))) : "–";
      r["sort by key desc"] = ms(await page(side, { sort: [{ column: "id", dir: "desc" }] }));
      r["sort by other column"] = ms(await page(side, { sort: [{ column: "amount", dir: "desc" }] }));
      r["filter"] = ms(await page(side, { where: `${side.d.quote("category")} = 7` }));
      r["100k rows in a query"] = ms(
        await time(() => side.client.run([selectAllSql(side.d, ref, "", [])], { database: ref.database }, { maxRows: 100_000 })),
      );
      results[server.label] = r;
    });
  });
}

afterAll(() => {
  const labels = Object.keys(results);
  if (!labels.length) return;
  const rows = Object.keys(results[labels[0]]);
  const w = Math.max(...rows.map((x) => x.length));
  const lines = [`${"".padEnd(w)}  ${labels.map((l) => l.padStart(12)).join("")}`];
  for (const row of rows) lines.push(`${row.padEnd(w)}  ${labels.map((l) => (results[l][row] ?? "").padStart(12)).join("")}`);
  console.log(`\n${lines.join("\n")}\n`);
});
