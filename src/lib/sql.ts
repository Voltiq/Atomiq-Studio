import type { Family } from "./types";

// ---------------------------------------------------------------------------
// Quoting
// ---------------------------------------------------------------------------

export function quoteIdent(name: string, family: Family): string {
  return family === "mysql" ? `\`${name.replace(/`/g, "``")}\`` : `"${name.replace(/"/g, '""')}"`;
}

/** A string literal. MySQL also escapes backslashes, like mysqldump. */
export function quoteString(value: string, family: Family): string {
  if (family === "mysql") {
    const escaped = value.replace(/[\\'\0\n\r\x1a]/g, (ch) => {
      switch (ch) {
        case "\\":
          return "\\\\";
        case "'":
          return "\\'";
        case "\0":
          return "\\0";
        case "\n":
          return "\\n";
        case "\r":
          return "\\r";
        default:
          return "\\Z";
      }
    });
    return `'${escaped}'`;
  }
  return `'${value.replace(/'/g, "''")}'`;
}

export function isNumericLiteral(text: string): boolean {
  return /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(text.trim());
}

// ---------------------------------------------------------------------------
// Splitting scripts into statements
// ---------------------------------------------------------------------------

export interface StatementSpan {
  text: string;
  /** Offsets into the script, in UTF-16 code units. */
  start: number;
  end: number;
}

const IDENT = /[A-Za-z0-9_$]/;
const WORD = /[A-Za-z_]/;

function readWord(sql: string, i: number): string {
  let j = i;
  while (j < sql.length && /[A-Za-z0-9_]/.test(sql[j])) j++;
  return sql.slice(i, j);
}

const ROUTINES = new Set(["PROCEDURE", "FUNCTION", "TRIGGER", "EVENT"]);
const NOT_ROUTINES = new Set(["TABLE", "VIEW", "INDEX", "DATABASE", "SCHEMA", "USER", "ROLE", "SEQUENCE", "TYPE", "EXTENSION", "SERVER"]);

/**
 * Whether a statement is a routine or trigger whose body contains
 * semicolons, judged from its first words. Null while still unclear.
 */
function compoundFrom(words: string[], family: Family): boolean | null {
  if (family === "postgres" || family === "duckdb" || words.length === 0) return false;
  if (words[0] === "BEGIN") {
    if (family !== "mysql") return false;
    if (words.length < 3) return null;
    return words[1] === "NOT" && words[2] === "ATOMIC";
  }
  if (words[0] !== "CREATE") return false;
  const last = words[words.length - 1];
  if (ROUTINES.has(last)) return family === "mysql" || last === "TRIGGER";
  if (NOT_ROUTINES.has(last)) return false;
  return words.length > 8 ? false : null;
}

/**
 * Splits a script into statements, keeping comments inside statements.
 * Understands quotes, comments, Postgres dollar quoting, the MySQL client's
 * DELIMITER command, and BEGIN…END bodies of routines and triggers.
 */
export function splitStatements(sql: string, family: Family): StatementSpan[] {
  const out: StatementSpan[] = [];
  let delimiter = ";";
  let start = 0;
  let significant = false;
  let depth = 0; // BEGIN…END nesting inside a routine or trigger
  let compound: boolean | null = null; // decided from the statement's first words
  let words: string[] = [];
  let i = 0;

  const push = (end: number, next: number) => {
    const raw = sql.slice(start, end);
    const leading = raw.length - raw.trimStart().length;
    const text = raw.trim();
    if (significant && text) {
      out.push({ text, start: start + leading, end: start + leading + text.length });
    }
    start = next;
    significant = false;
    depth = 0;
    compound = null;
    words = [];
  };

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    // The MySQL client's DELIMITER command, at the start of a line.
    if (family === "mysql" && !significant && (ch === "d" || ch === "D")) {
      const lineStart = sql.lastIndexOf("\n", i - 1) + 1;
      if (sql.slice(lineStart, i).trim() === "" && /^delimiter\s/i.test(sql.slice(i, i + 10))) {
        const lineEnd = sql.indexOf("\n", i);
        const line = sql.slice(i, lineEnd === -1 ? sql.length : lineEnd);
        const value = line.slice(9).trim();
        if (value) delimiter = value;
        i = lineEnd === -1 ? sql.length : lineEnd + 1;
        start = i;
        continue;
      }
    }

    // Comments
    if (ch === "-" && next === "-" && (family !== "mysql" || /\s/.test(sql[i + 2] ?? "\n"))) {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end + 1;
      continue;
    }
    if (ch === "#" && family === "mysql") {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? sql.length : end + 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      const executable = sql[i + 2] === "!" && family === "mysql";
      const end = sql.indexOf("*/", i + 2);
      if (executable) significant = true;
      i = end === -1 ? sql.length : end + 2;
      continue;
    }

    // Quoted strings and identifiers
    if (ch === "'" || ch === '"' || ch === "`" || (ch === "[" && family === "sqlite")) {
      significant = true;
      const close = ch === "[" ? "]" : ch;
      const backslash =
        (family === "mysql" && ch !== "`") ||
        ((family === "postgres" || family === "duckdb") && ch === "'" && /[eE]/.test(sql[i - 1] ?? "") && !IDENT.test(sql[i - 2] ?? ""));
      let j = i + 1;
      while (j < sql.length) {
        if (backslash && sql[j] === "\\") {
          j += 2;
          continue;
        }
        if (sql[j] === close) {
          if (close !== "]" && sql[j + 1] === close) {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      i = j + 1;
      continue;
    }

    // Postgres dollar quoting: $$…$$ or $tag$…$tag$
    if ((family === "postgres" || family === "duckdb") && ch === "$" && !IDENT.test(sql[i - 1] ?? "")) {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        significant = true;
        const tag = m[0];
        const end = sql.indexOf(tag, i + tag.length);
        i = end === -1 ? sql.length : end + tag.length;
        continue;
      }
    }

    // Statement delimiter. Inside a routine body, semicolons end the
    // body's own statements, not the routine.
    if (sql.startsWith(delimiter, i)) {
      if (delimiter === ";" && compound && depth > 0) {
        i += 1;
        continue;
      }
      push(i, i + delimiter.length);
      i += delimiter.length;
      continue;
    }

    if (WORD.test(ch) && !IDENT.test(sql[i - 1] ?? "")) {
      const word = readWord(sql, i);
      const upper = word.toUpperCase();
      significant = true;
      if (compound === null) {
        words.push(upper);
        compound = compoundFrom(words, family);
      }
      if (compound) {
        if (upper === "BEGIN" || upper === "CASE") depth++;
        else if (upper === "END") {
          // END IF, END LOOP… close blocks that were never counted.
          const rest = sql.slice(i + 3);
          const after = readWord(rest, rest.search(/\S|$/)).toUpperCase();
          if (!["IF", "LOOP", "WHILE", "REPEAT"].includes(after)) depth = Math.max(0, depth - 1);
        }
      }
      i += word.length;
      continue;
    }

    if (!/\s/.test(ch)) significant = true;
    i++;
  }
  push(sql.length, sql.length);
  return out;
}

/**
 * The statement the cursor is in, or the closest one before it on
 * the same stretch of text.
 */
export function statementAt(spans: StatementSpan[], cursor: number): StatementSpan | null {
  if (spans.length === 0) return null;
  for (const s of spans) {
    // Include the delimiter right after the statement.
    if (cursor >= s.start && cursor <= s.end + 1) return s;
  }
  let best: StatementSpan | null = null;
  for (const s of spans) {
    if (s.end <= cursor) best = s;
  }
  return best ?? spans[0];
}

/** First keyword, e.g. "SELECT", ignoring comments and brackets. */
export function firstKeyword(sql: string): string {
  const stripped = sql.replace(/\/\*[\s\S]*?\*\/|--[^\n]*|#[^\n]*/g, " ").replace(/^[\s(]+/, "");
  const m = /^[A-Za-z]+/.exec(stripped);
  return m ? m[0].toUpperCase() : "";
}

const WRITES = new Set([
  "INSERT",
  "UPDATE",
  "DELETE",
  "REPLACE",
  "MERGE",
  "UPSERT",
  "TRUNCATE",
  "DROP",
  "ALTER",
  "CREATE",
  "RENAME",
  "GRANT",
  "REVOKE",
  "LOAD",
  "COPY",
  "VACUUM",
  "REINDEX",
  "CALL",
  "DO",
]);

/** Statements that change data or schema. WITH is judged by its body. */
export function isWriteStatement(sql: string): boolean {
  const kw = firstKeyword(sql);
  if (kw === "WITH") return /\b(INSERT|UPDATE|DELETE|MERGE)\b/i.test(sql);
  return WRITES.has(kw);
}

/** Statements that remove data and deserve a warning. */
export function isDestructive(sql: string): boolean {
  const kw = firstKeyword(sql);
  if (kw === "DROP" || kw === "TRUNCATE") return true;
  if (kw === "DELETE" || kw === "UPDATE") return !/\bWHERE\b/i.test(sql);
  return false;
}

/** Short one-line summary of a statement for lists and messages. */
export function summarize(sql: string, max = 90): string {
  const flat = sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n]*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
