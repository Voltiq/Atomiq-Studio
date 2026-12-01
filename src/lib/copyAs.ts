import { cellText } from "./client";
import type { Dialect } from "./dialects";
import type { CellValue, ObjectRef, ValueKind } from "./types";
import { t } from "./i18n";

export type CopyFormat = "tsv" | "csv" | "json" | "markdown" | "insert";

export const COPY_FORMATS: { id: CopyFormat; label: string }[] = [
  { id: "tsv", label: t("Copy as TSV (spreadsheets)") },
  { id: "csv", label: t("Copy as CSV") },
  { id: "json", label: t("Copy as JSON") },
  { id: "markdown", label: t("Copy as Markdown table") },
  { id: "insert", label: t("Copy as INSERT statements") },
];

export interface CopyColumn {
  name: string;
  typeName: string;
  kind: ValueKind;
}

function csvField(text: string | null, sep: string): string {
  if (text === null) return "";
  return /["\r\n]/.test(text) || text.includes(sep) ? `"${text.replace(/"/g, '""')}"` : text;
}

function jsonValue(v: CellValue, kind: ValueKind): unknown {
  if (v === null) return null;
  if (typeof v === "object") return "hex" in v ? `0x${v.hex}` : v.text;
  if (kind === "number" && /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(v) && Number.isSafeInteger(Math.trunc(Number(v)))) return Number(v);
  if (kind === "bool") return v === "1" || v === "t" || v === "true";
  if (kind === "json") {
    try {
      return JSON.parse(v);
    } catch {
      return v;
    }
  }
  return v;
}

/**
 * Rows as text to paste elsewhere. `insert` needs the dialect and the table
 * the rows belong to (or a placeholder name for query results).
 */
export function copyRows(
  format: CopyFormat,
  columns: CopyColumn[],
  rows: CellValue[][],
  opts: { dialect?: Dialect; table?: ObjectRef | null } = {},
): string {
  switch (format) {
    case "tsv":
      return [columns.map((c) => c.name).join("\t"), ...rows.map((r) => r.map((v) => (cellText(v) ?? "").replace(/[\t\r\n]+/g, " ")).join("\t"))].join("\n");
    case "csv":
      return [
        columns.map((c) => csvField(c.name, ",")).join(","),
        ...rows.map((r) => r.map((v) => csvField(cellText(v), ",")).join(",")),
      ].join("\r\n");
    case "json":
      return JSON.stringify(
        rows.map((r) => Object.fromEntries(columns.map((c, i) => [c.name, jsonValue(r[i], c.kind)]))),
        null,
        2,
      );
    case "markdown": {
      const esc = (t: string) => t.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
      const head = `| ${columns.map((c) => esc(c.name)).join(" | ")} |`;
      const rule = `| ${columns.map((c) => (c.kind === "number" ? "---:" : "---")).join(" | ")} |`;
      const body = rows.map((r) => `| ${r.map((v) => (v === null ? "*NULL*" : esc(cellText(v) ?? ""))).join(" | ")} |`);
      return [head, rule, ...body].join("\n");
    }
    case "insert": {
      const d = opts.dialect;
      if (!d) return "";
      const table = opts.table ? d.qualify(opts.table) : d.quote("table_name");
      const cols = columns.map((c) => d.quote(c.name)).join(", ");
      return rows
        .map((r) => `INSERT INTO ${table} (${cols}) VALUES (${r.map((v, i) => d.valueSql(v, columns[i].typeName)).join(", ")});`)
        .join("\n");
    }
  }
}
