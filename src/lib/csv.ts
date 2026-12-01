import { t } from "./i18n";
/** Reading CSV and similar files for import. */

export type Delimiter = "," | ";" | "\t" | "|";

export const DELIMITERS: { value: Delimiter; label: string }[] = [
  { value: ",", label: t("Comma") },
  { value: ";", label: t("Semicolon") },
  { value: "\t", label: t("Tab") },
  { value: "|", label: t("Pipe") },
];

/** The delimiter that splits the first lines most consistently. */
export function detectDelimiter(text: string): Delimiter {
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).slice(0, 10);
  let best: Delimiter = ",";
  let bestScore = -1;
  for (const { value } of DELIMITERS) {
    const counts = lines.map((l) => l.split(value).length - 1);
    const min = Math.min(...counts);
    if (min === 0) continue;
    const consistent = counts.every((c) => c === counts[0]);
    const score = min * (consistent ? 2 : 1);
    if (score > bestScore) {
      best = value;
      bestScore = score;
    }
  }
  return best;
}

/**
 * RFC 4180 style: quoted fields may hold delimiters, line breaks and doubled
 * quotes. A leading byte order mark is dropped; a trailing empty line is not a row.
 */
export function parseCsv(text: string, delimiter: Delimiter): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  for (; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === "") {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}
