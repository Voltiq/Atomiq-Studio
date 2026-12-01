import type { Dialect } from "./dialects";
import { t } from "./i18n";

/**
 * Column filters, the point-and-click alternative to typing a WHERE clause.
 * Each one becomes a condition; they're joined with AND, together with
 * whatever is in the WHERE box.
 */

export type FilterOp = "=" | "!=" | "<" | ">" | "<=" | ">=" | "contains" | "starts" | "ends" | "in" | "null" | "notnull";

export interface ColumnFilter {
  id: string;
  column: string;
  op: FilterOp;
  value: string;
}

export const FILTER_OPS: { op: FilterOp; label: string; short: string; needsValue: boolean }[] = [
  { op: "=", label: t("equals"), short: "=", needsValue: true },
  { op: "!=", label: t("is not"), short: "≠", needsValue: true },
  { op: "contains", label: t("contains"), short: t("contains"), needsValue: true },
  { op: "starts", label: t("starts with"), short: t("starts with"), needsValue: true },
  { op: "ends", label: t("ends with"), short: t("ends with"), needsValue: true },
  { op: "<", label: t("less than"), short: "<", needsValue: true },
  { op: "<=", label: t("at most"), short: "≤", needsValue: true },
  { op: ">", label: t("greater than"), short: ">", needsValue: true },
  { op: ">=", label: t("at least"), short: "≥", needsValue: true },
  { op: "in", label: t("is one of (comma separated)"), short: t("in"), needsValue: true },
  { op: "null", label: t("is NULL"), short: t("is NULL"), needsValue: false },
  { op: "notnull", label: t("is not NULL"), short: t("is not NULL"), needsValue: false },
];

export function opInfo(op: FilterOp) {
  return FILTER_OPS.find((o) => o.op === op) ?? FILTER_OPS[0];
}

/** LIKE with '!' as the escape character, which every engine accepts. */
function like(d: Dialect, column: string, pattern: (v: string) => string, value: string): string {
  const escaped = value.replace(/[!%_]/g, (c) => `!${c}`);
  // Postgres won't LIKE a number or a date; compare their text instead.
  const target = d.family === "postgres" ? `CAST(${column} AS TEXT)` : column;
  return `${target} LIKE ${d.literal(pattern(escaped))} ESCAPE '!'`;
}

export function filterSql(d: Dialect, f: ColumnFilter, type: string): string {
  const col = d.quote(f.column);
  switch (f.op) {
    case "null":
      return `${col} IS NULL`;
    case "notnull":
      return `${col} IS NOT NULL`;
    case "contains":
      return like(d, col, (v) => `%${v}%`, f.value);
    case "starts":
      return like(d, col, (v) => `${v}%`, f.value);
    case "ends":
      return like(d, col, (v) => `%${v}`, f.value);
    case "in": {
      const items = f.value
        .split(",")
        .map((v) => v.trim())
        .filter((v) => v.length > 0);
      if (items.length === 0) return "1 = 0";
      return `${col} IN (${items.map((v) => d.valueSql(v, type)).join(", ")})`;
    }
    case "!=":
      return `${col} <> ${d.valueSql(f.value, type)}`;
    default:
      return `${col} ${f.op} ${d.valueSql(f.value, type)}`;
  }
}

/** The WHERE box and the column filters as one condition. */
export function combineWhere(d: Dialect, raw: string, filters: ColumnFilter[], typeOf: (column: string) => string): string {
  const parts = filters.map((f) => filterSql(d, f, typeOf(f.column)));
  const text = raw.trim();
  if (parts.length === 0) return text;
  return [...(text ? [`(${text})`] : []), ...parts].join(" AND ");
}

export function describeFilter(f: ColumnFilter): string {
  const info = opInfo(f.op);
  return info.needsValue ? `${f.column} ${info.short} ${f.value}` : `${f.column} ${info.short}`;
}
