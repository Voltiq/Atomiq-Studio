import { describe, expect, it } from "vitest";
import { buildSeries, defaultChart, niceTicks, tickFormatter, timeTicks, toTime, xModeFor } from "./chart";
import type { ResultColumn } from "./types";

const col = (name: string, kind: ResultColumn["kind"] = "text"): ResultColumn => ({ name, typeName: "", kind });

describe("charts from results", () => {
  it("draws dates as a line, labels as bars, numbers against numbers as a scatter", () => {
    expect(defaultChart([col("day", "date"), col("orders", "number"), col("revenue", "number")], [["2025-01-01", "3", "10.5"]])).toEqual({
      kind: "line",
      x: 0,
      y: [1, 2],
    });
    expect(defaultChart([col("orders", "number"), col("country"), col("revenue", "number")], [["3", "DE", "9"]])).toEqual({
      kind: "bar",
      x: 1,
      y: [0, 2],
    });
    expect(defaultChart([col("a", "number"), col("b", "number"), col("c", "number"), col("d", "number"), col("e", "number")], [["1", "2", "3", "4", "5"]])).toEqual({
      kind: "scatter",
      x: 0,
      y: [1, 2, 3],
    });
    expect(defaultChart([col("name"), col("email")], [["a", "b"]])).toBeNull();
  });

  it("reads numbers that arrive as text, and dates in the forms servers send", () => {
    // DuckDB and SQL Server send some numbers as text kinds; MySQL sends DATETIME with a space.
    expect(defaultChart([col("country"), col("total", "other")], [["DE", "12.50"], ["US", "7"]])).toMatchObject({ kind: "bar", y: [1] });
    expect(toTime("2025-03-04 10:20:30")).toBe(Date.parse("2025-03-04T10:20:30"));
    expect(toTime("2025-03-04 10:20:30.5+01")).toBe(Date.parse("2025-03-04T10:20:30.5+01:00"));
    expect(toTime("2025-03")).toBe(new Date(2025, 2, 1).getTime());
    expect(toTime("2025-07-28")).toBe(new Date(2025, 6, 28).getTime());
    expect(toTime("2025")).toBeNull();
    expect(toTime("hello")).toBeNull();
  });

  it("builds series, skipping rows without a value, sorted along a time axis", () => {
    const columns = [col("day", "date"), col("n", "number")];
    const rows = [["2025-01-03", "3"], ["2025-01-01", "1"], ["2025-01-02", null], [null, "9"]];
    const config = { kind: "line" as const, x: 0, y: [1] };
    const mode = xModeFor(config, columns, rows);
    expect(mode).toBe("time");
    const [s] = buildSeries(columns, rows, config, mode);
    expect(s.points.map((p) => p.y)).toEqual([1, 3]);
    expect(s.points.map((p) => p.row)).toEqual([1, 0]);
  });

  it("keeps bar categories in row order, NULL included", () => {
    const columns = [col("status"), col("n", "number")];
    const rows = [["paid", "5"], [null, "1"], ["new", "2"]];
    const [s] = buildSeries(columns, rows, { kind: "bar", x: 0, y: [1] }, "category");
    expect(s.points.map((p) => p.x)).toEqual(["paid", "NULL", "new"]);
  });

  it("puts axis ticks on round numbers, compact from 10,000", () => {
    expect(niceTicks(0, 87, 5)).toEqual([0, 20, 40, 60, 80, 100]);
    expect(niceTicks(-3, 7, 5)).toEqual([-4, -2, 0, 2, 4, 6, 8]);
    expect(niceTicks(5, 5)[0]).toBeLessThan(5);
    // Compact labels follow the system language: "2M" in English, "2 Mio." in German.
    const big = tickFormatter([0, 2_000_000, 4_000_000]);
    expect(big(2_000_000)).toMatch(/^2\s?(M|Mio\.?)$/);
    expect(tickFormatter([0, 2000])(2000)).toMatch(/^2[,.\s]?000$/);
  });

  it("puts date ticks on calendar boundaries, each label once", () => {
    const min = new Date(2025, 2, 31).getTime();
    const max = new Date(2025, 11, 1).getTime();
    const { ticks, format } = timeTicks(min, max, 10);
    const labels = ticks.map(format);
    expect(new Set(labels).size).toBe(labels.length);
    expect(ticks.every((t) => new Date(t).getDate() === 1)).toBe(true);
    expect(ticks[0]).toBeGreaterThanOrEqual(min);
    const days = timeTicks(new Date(2025, 0, 1, 9).getTime(), new Date(2025, 0, 4).getTime(), 6);
    expect(days.ticks.map((t) => new Date(t).getHours())).toEqual(days.ticks.map(() => 0));
  });

  it("starts with series of a similar size, so none is a sliver on the shared axis", () => {
    const cfg = defaultChart(
      [col("country"), col("orders", "number"), col("revenue", "number"), col("average", "number")],
      [["DE", "240", "49218.00", "205.07"], ["FR", "238", "48834.80", "203.48"]],
    );
    expect(cfg).toMatchObject({ kind: "bar", x: 0, y: [1, 3] });
  });
});
