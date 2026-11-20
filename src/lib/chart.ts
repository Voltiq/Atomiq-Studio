import { cellText } from "./client";
import type { CellValue, ResultColumn } from "./types";

/**
 * Charts from query results: which columns to plot, the values read as
 * numbers or dates, and axis ticks. Drawing lives in ResultChart.
 */

export type ChartKind = "bar" | "line" | "scatter";

export interface ChartConfig {
  kind: ChartKind;
  /** Column index for the x axis (categories, dates or numbers). */
  x: number;
  /** Column indexes plotted as series. */
  y: number[];
}

/** Categorical slots in order (validated against the app's surfaces, both themes). */
export const MAX_SERIES = 8;
/** Scatter puts every pair of colours side by side, and only the first three stay apart. */
export const MAX_SCATTER_SERIES = 3;
/** Bars past this many categories stop being readable. */
export const MAX_BARS = 60;

export function toNumber(v: CellValue): number | null {
  const t = cellText(v);
  if (t == null || t.trim() === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

/** Dates and timestamps as milliseconds; plain years or numbers aren't dates. */
export function toTime(v: CellValue): number | null {
  const t = cellText(v);
  if (t == null || !/^\d{4}-\d{2}(-\d{2})?([ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?\s*(Z|[+-]\d{2}(:?\d{2})?)?$/.test(t.trim())) return null;
  // "+01" offsets (Postgres) need minutes for Date.parse; only after a time of day, so "2025-01-01" is left alone.
  const s = t
    .trim()
    .replace(" ", "T")
    .replace(/(\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s*([+-]\d{2})$/, "$1$2:00");
  // A plain date is local midnight (Date.parse would make it UTC, i.e. 01:00 or 02:00 here).
  const plain = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(s);
  if (plain) return new Date(Number(plain[1]), Number(plain[2]) - 1, Number(plain[3] ?? 1)).getTime();
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : ms;
}

function share(rows: CellValue[][], col: number, test: (v: CellValue) => boolean): number {
  const present = rows.filter((r) => r[col] != null);
  if (present.length === 0) return 0;
  return present.filter((r) => test(r[col])).length / present.length;
}

export const isNumericColumn = (c: ResultColumn, rows: CellValue[][], i: number) =>
  c.kind === "number" || (c.kind !== "date" && c.kind !== "binary" && share(rows, i, (v) => toNumber(v) != null) > 0.95);

export const isTimeColumn = (c: ResultColumn, rows: CellValue[][], i: number) =>
  c.kind === "date" ? share(rows, i, (v) => toTime(v) != null) > 0.95 : share(rows, i, (v) => toTime(v) != null) > 0.95 && !isNumericColumn(c, rows, i);

/**
 * A sensible first chart: dates on x make a line, labels on x make bars,
 * numbers against numbers make a scatter. Null when there's nothing to plot.
 */
export function defaultChart(columns: ResultColumn[], rows: CellValue[][]): ChartConfig | null {
  if (columns.length < 2 || rows.length === 0) return null;
  const numeric = columns.map((c, i) => isNumericColumn(c, rows, i));
  const time = columns.map((c, i) => isTimeColumn(c, rows, i));
  const xTime = time.findIndex(Boolean);
  const xLabel = columns.findIndex((_, i) => !numeric[i] && !time[i]);
  // An id-like first numeric column (unique, increasing) is a label, not a measure.
  const x = xTime >= 0 ? xTime : xLabel >= 0 ? xLabel : 0;
  const candidates = columns.map((_, i) => i).filter((i) => i !== x && numeric[i]);
  if (candidates.length === 0) return null;
  // One axis for everything, so only columns of a similar size to the first one start on;
  // 240 orders beside 49,000 in revenue would be an invisible sliver. The rest are a click away.
  const size = (i: number) => Math.max(0, ...rows.map((r) => Math.abs(toNumber(r[i]) ?? 0)));
  const anchor = size(candidates[0]) || 1;
  const y = candidates.filter((i) => {
    const s = size(i);
    return s === 0 || (s / anchor <= 10 && anchor / s <= 10);
  }).slice(0, 4);
  const kind: ChartKind = xTime >= 0 ? "line" : xLabel >= 0 ? "bar" : "scatter";
  return { kind, x, y: kind === "scatter" ? y.slice(0, MAX_SCATTER_SERIES) : y };
}

/** Ticks at round numbers covering [min, max], about `count` of them. */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (min === max) {
    const pad = Math.abs(min) || 1;
    return niceTicks(min - pad, max + pad, count);
  }
  const span = max - min;
  const rough = span / Math.max(1, count);
  const mag = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) ?? 10 * mag;
  const start = Math.floor(min / step) * step;
  const end = Math.ceil(max / step) * step;
  const out: number[] = [];
  for (let v = start; v <= end + step / 2; v += step) out.push(Number(v.toPrecision(12)));
  return out;
}

/** Axis labels: in full under 10,000, compact past it (12K, 3.4M), one style per axis. */
export function tickFormatter(ticks: number[]): (v: number) => string {
  const big = Math.max(...ticks.map(Math.abs)) >= 10_000;
  const full = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 });
  const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
  return (v) => (big ? compact.format(v) : full.format(v));
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Calendar steps for a time axis, finest first. */
const TIME_UNITS: { span: number; months?: number; ms?: number; label: Intl.DateTimeFormatOptions }[] = [
  { span: HOUR, ms: HOUR, label: { hour: "2-digit", minute: "2-digit" } },
  { span: 6 * HOUR, ms: 6 * HOUR, label: { month: "short", day: "numeric", hour: "2-digit" } },
  { span: DAY, ms: DAY, label: { month: "short", day: "numeric" } },
  { span: 7 * DAY, ms: 7 * DAY, label: { month: "short", day: "numeric" } },
  { span: 30 * DAY, months: 1, label: { month: "short", year: "2-digit" } },
  { span: 91 * DAY, months: 3, label: { month: "short", year: "2-digit" } },
  { span: 182 * DAY, months: 6, label: { month: "short", year: "2-digit" } },
  { span: 365 * DAY, months: 12, label: { year: "numeric" } },
  { span: 5 * 365 * DAY, months: 60, label: { year: "numeric" } },
];

/**
 * Ticks on calendar boundaries (whole hours, days, Mondays, months,
 * quarters, years), at most `count` of them, with how to label them.
 */
export function timeTicks(min: number, max: number, count = 6): { ticks: number[]; format: (ms: number) => string } {
  const unit = TIME_UNITS.find((u) => (max - min) / u.span <= count) ?? TIME_UNITS[TIME_UNITS.length - 1];
  const fmt = new Intl.DateTimeFormat(undefined, unit.label);
  const ticks: number[] = [];
  if (unit.months) {
    const d = new Date(min);
    const start = new Date(d.getFullYear(), Math.ceil((d.getMonth() + (d.getDate() > 1 ? 1 : 0)) / unit.months) * unit.months, 1);
    for (let t = start; t.getTime() <= max; t = new Date(t.getFullYear(), t.getMonth() + unit.months, 1)) ticks.push(t.getTime());
  } else {
    const d = new Date(min);
    // Weeks start on Monday; days and hours at local midnight / the hour.
    let t =
      unit.ms === 7 * DAY
        ? new Date(d.getFullYear(), d.getMonth(), d.getDate() + ((8 - d.getDay()) % 7)).getTime()
        : unit.ms! >= DAY
          ? new Date(d.getFullYear(), d.getMonth(), d.getDate() + (d.getHours() || d.getMinutes() ? 1 : 0)).getTime()
          : Math.ceil(min / unit.ms!) * unit.ms!;
    for (; t <= max; t += unit.ms!) ticks.push(t);
  }
  return { ticks: ticks.length ? ticks : [min], format: (ms) => fmt.format(new Date(ms)) };
}

/** A whole date when every value is at midnight, otherwise date and time. */
export function timeLabel(values: number[]): (ms: number) => string {
  const dateOnly = values.every((v) => {
    const d = new Date(v);
    return d.getHours() === 0 && d.getMinutes() === 0 && d.getSeconds() === 0;
  });
  return (ms) => (dateOnly ? new Date(ms).toLocaleDateString() : new Date(ms).toLocaleString());
}

export interface Point {
  /** Row the point came from. */
  row: number;
  x: number | string;
  y: number;
}

export interface Series {
  column: number;
  name: string;
  points: Point[];
}

/** How the x axis reads its column: as labels in row order, dates, or numbers. */
export type XMode = "category" | "time" | "number";

export function xModeFor(config: ChartConfig, columns: ResultColumn[], rows: CellValue[][]): XMode {
  const c = columns[config.x];
  if (!c || config.kind === "bar") return "category";
  if (isTimeColumn(c, rows, config.x)) return "time";
  if (isNumericColumn(c, rows, config.x)) return "number";
  return "category";
}

/**
 * The plotted data: one series per y column, rows without a usable x or y
 * left out. Points on a time or number axis are sorted along it.
 */
export function buildSeries(columns: ResultColumn[], rows: CellValue[][], config: ChartConfig, mode: XMode): Series[] {
  return config.y.map((col) => {
    const points: Point[] = [];
    rows.forEach((r, row) => {
      const y = toNumber(r[col]);
      if (y == null) return;
      let x: number | string | null;
      if (mode === "category") x = cellText(r[config.x]) ?? "NULL";
      else x = mode === "time" ? toTime(r[config.x]) : toNumber(r[config.x]);
      if (x == null) return;
      points.push({ row, x, y });
    });
    if (mode !== "category") points.sort((a, b) => (a.x as number) - (b.x as number));
    return { column: col, name: columns[col]?.name ?? `column ${col + 1}`, points };
  });
}
