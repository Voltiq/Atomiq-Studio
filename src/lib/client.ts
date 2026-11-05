import { api } from "./api";
import type { CellValue, Engine, RunOptions, RunResponse, SqlError, StatementResult, Target } from "./types";

/** A statement failed. Carries the server's error and which statement it was. */
export class SqlFailure extends Error {
  constructor(
    readonly error: SqlError,
    readonly statement: string,
    readonly index: number,
  ) {
    super(error.message);
  }
}

export type Row = Record<string, string | null>;

/** A cell as plain text: hex for binary values, the preview for cut-off text. */
export function cellText(v: CellValue): string | null {
  if (v === null) return null;
  if (typeof v === "string") return v;
  if ("hex" in v) return v.hex;
  return v.text;
}

/** Runs SQL on one open session. */
export class DbClient {
  constructor(
    readonly sessionId: string,
    readonly engine: Engine,
  ) {}

  run(statements: string[], target: Target = {}, options?: RunOptions, queryId?: string): Promise<RunResponse> {
    return api.run(this.sessionId, target, statements, options, queryId);
  }

  /** Runs statements and throws on the first error. */
  async exec(statements: string[], database?: string | null, options?: RunOptions): Promise<StatementResult[]> {
    if (statements.length === 0) return [];
    const res = await this.run(statements, { database: database ?? null }, options);
    const failed = res.results.find((r) => r.error);
    if (failed?.error) throw new SqlFailure(failed.error, statements[failed.index] ?? "", failed.index);
    return res.results;
  }

  /** The first result set as objects keyed by column name. */
  async rows(sql: string, database?: string | null): Promise<Row[]> {
    const [first] = await this.exec([sql], database, { maxRows: 200_000, textLimit: 4 * 1024 * 1024 });
    if (!first) return [];
    return first.rows.map((r) => Object.fromEntries(first.columns.map((c, i) => [c.name, cellText(r[i])])));
  }

  async value(sql: string, database?: string | null): Promise<string | null> {
    const rows = await this.rows(sql, database);
    const first = rows[0];
    return first ? (Object.values(first)[0] ?? null) : null;
  }
}
