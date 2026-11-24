import type { Connection, Engine } from "./types";
import { emptyConnection } from "./storage";

/** Windows paths compare without case and either slash. */
const samePath = (a: string, b: string) => a.replace(/\//g, "\\").toLowerCase() === b.replace(/\//g, "\\").toLowerCase();

/**
 * The connection to open a database file with: the saved one for that file
 * when there is one, otherwise a new one named after the file.
 */
export function connectionForFile(connections: Connection[], path: string, engine: Engine): { connection: Connection; isNew: boolean } {
  const existing = connections.find((c) => (c.engine === "sqlite" || c.engine === "duckdb") && c.file && samePath(c.file, path));
  if (existing) return { connection: existing, isNew: false };
  const name = path.split(/[\\/]/).pop() || path;
  return { connection: { ...emptyConnection(), engine, name, host: "", port: 0, user: "", file: path }, isNew: true };
}
