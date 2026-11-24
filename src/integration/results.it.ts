import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Family } from "../lib/types";
import { servers, type World } from "./servers";

// 900 rows: MySQL's recursive queries stop at 1,000 by default.
const ROWS: Record<Family, string> = {
  postgres: "SELECT g FROM generate_series(1, 900) g",
  mysql: "WITH RECURSIVE s(g) AS (SELECT 1 UNION ALL SELECT g + 1 FROM s WHERE g < 900) SELECT g FROM s",
  mssql: "SELECT TOP (900) ROW_NUMBER() OVER (ORDER BY (SELECT NULL)) AS g FROM sys.all_columns",
  sqlite: "WITH RECURSIVE s(g) AS (SELECT 1 UNION ALL SELECT g + 1 FROM s WHERE g < 900) SELECT g FROM s",
  duckdb: "SELECT g FROM range(1, 901) t(g)",
};

for (const server of servers) {
  describe.skipIf(!!server.skip)(`query results on ${server.label}${server.skip ? ` (${server.skip})` : ""}`, () => {
    let world: World;
    beforeAll(async () => {
      world = await server.open();
    });
    afterAll(() => world?.close());

    it("stop at the row limit, and the connection carries on as before", async () => {
      const { client, d, place } = world.work;
      const sql = ROWS[d.family];
      const target = { database: place.database };

      const cut = await client.run([sql, "SELECT 1 AS one"], target, { maxRows: 100 });
      expect(cut.results.map((r) => [r.rows.length, r.rowCount, r.truncated, r.error?.message ?? null])).toEqual([
        [100, 100, true, null],
        [1, 1, false, null],
      ]);

      // Every row is counted when asked for; only the limit's worth are kept.
      const counted = await client.run([sql], target, { maxRows: 100, readAll: true });
      expect([counted.results[0].rows.length, counted.results[0].rowCount, counted.results[0].truncated]).toEqual([100, 900, true]);

      // A higher limit on the same connection gets them all (MySQL's limit doesn't linger).
      const all = await client.run([sql], target, { maxRows: 1000 });
      expect([all.results[0].rows.length, all.results[0].truncated]).toEqual([900, false]);
      expect(all.results[0].rows[899][0]).toBe("900");
    });
  });
}
