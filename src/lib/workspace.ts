import type { DbClient } from "./client";
import type { Dialect } from "./dialects";
import type { ConnectConfig, Connection, ConnectResult, ObjectRef, ObjectType } from "./types";

/** A saved connection that is open right now. */
export interface OpenSession {
  connection: Connection;
  client: DbClient;
  dialect: Dialect;
  info: ConnectResult;
}

export type TableSection = "data" | "structure" | "ddl";

export type Tab =
  | {
      id: string;
      kind: "table";
      connId: string;
      ref: ObjectRef;
      objectType: ObjectType;
      section: TableSection;
    }
  | {
      id: string;
      kind: "query";
      connId: string;
      title: string;
      sql: string;
      database: string | null;
    };

export function tabTitle(tab: Tab): string {
  if (tab.kind === "query") return tab.title;
  return tab.ref.schema && tab.ref.schema !== "public" ? `${tab.ref.schema}.${tab.ref.name}` : tab.ref.name;
}

export function sameRef(a: ObjectRef, b: ObjectRef): boolean {
  return a.database === b.database && a.schema === b.schema && a.name === b.name;
}

export function secretKey(connId: string): string {
  return `connection:${connId}`;
}

/** The database a SQLite file exposes; the dialects call it "main". */
export const SQLITE_MAIN = "main";

export function connectConfig(c: Connection, password: string, createFile = false): ConnectConfig {
  return {
    engine: c.engine,
    host: c.host.trim(),
    port: c.port,
    user: c.user,
    password,
    database: c.database.trim(),
    ssl: c.ssl,
    file: c.file.trim(),
    createFile,
    readOnly: c.readOnly,
    timeoutSecs: 10,
  };
}

/** A readable name for a connection that has none. */
export function connectionLabel(c: Connection): string {
  if (c.name.trim()) return c.name.trim();
  if (c.engine === "sqlite") return c.file.split(/[\\/]/).pop() || "SQLite file";
  return c.user ? `${c.user}@${c.host}` : c.host || "New connection";
}
