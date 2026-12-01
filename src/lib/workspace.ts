import type { DbClient } from "./client";
import type { Dialect } from "./dialects";
import { ENGINES, usesWindowsSignIn, displayUser } from "./engines";
import type { ConnectConfig, Connection, ConnectResult, ObjectRef, ObjectType, SshSettings } from "./types";
import { t } from "./i18n";

/** A saved connection that is open right now. */
export interface OpenSession {
  connection: Connection;
  client: DbClient;
  dialect: Dialect;
  info: ConnectResult;
}

export type TableSection = "data" | "structure" | "ddl";
export type ServerSection = "databases" | "activity" | "users" | "settings";

export type Tab =
  | {
      id: string;
      kind: "table";
      connId: string;
      ref: ObjectRef;
      objectType: ObjectType;
      section: TableSection;
      /** A WHERE filter to apply, e.g. from following a foreign key. A new nonce applies it again. */
      filter?: { where: string; nonce: number };
    }
  | {
      id: string;
      kind: "query";
      connId: string;
      title: string;
      sql: string;
      database: string | null;
      /** The .sql file this tab was opened from or saved to. */
      path?: string | null;
      /** The text as last saved, to tell whether there are unsaved changes. */
      savedSql?: string;
    }
  | {
      id: string;
      kind: "new-table";
      connId: string;
      database: string;
      schema: string | null;
    }
  | {
      id: string;
      kind: "server";
      connId: string;
      section: ServerSection;
    }
  | {
      id: string;
      kind: "diagram";
      connId: string;
      database: string;
      schema: string | null;
    }
  | {
      id: string;
      kind: "schema-diff";
      /** The source: how the schema should be. */
      connId: string;
      database: string;
      schema: string | null;
      /** The target the script changes; chosen in the tab. */
      target: { connId: string; database: string; schema: string | null } | null;
    }
  | {
      id: string;
      kind: "data-compare";
      /** The source table: the rows as they should be. */
      connId: string;
      database: string;
      schema: string | null;
      table: string;
      /** The table the script changes; chosen in the tab. */
      target: { connId: string; database: string; schema: string | null; table?: string } | null;
    };

/** A file-backed query with changes that aren't saved yet. */
export function isDirty(tab: Tab): boolean {
  return tab.kind === "query" && !!tab.path && tab.sql !== (tab.savedSql ?? "");
}

export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

export function tabTitle(tab: Tab): string {
  if (tab.kind === "query") return tab.title;
  if (tab.kind === "new-table") return t("New table");
  if (tab.kind === "server") return t("Server");
  if (tab.kind === "diagram") return `Diagram · ${tab.schema ?? tab.database}`;
  if (tab.kind === "schema-diff") return `Diff · ${tab.schema ?? tab.database}`;
  if (tab.kind === "data-compare") return `Compare · ${tab.table || "data"}`;
  return tab.ref.schema && tab.ref.schema !== "public" ? `${tab.ref.schema}.${tab.ref.name}` : tab.ref.name;
}

export function sameRef(a: ObjectRef, b: ObjectRef): boolean {
  return a.database === b.database && a.schema === b.schema && a.name === b.name;
}

export function secretKey(connId: string): string {
  return `connection:${connId}`;
}

/** Where the SSH password or key passphrase is kept. */
export function sshSecretKey(connId: string): string {
  return `connection:${connId}:ssh`;
}

export function tunnelOn(c: Connection): boolean {
  return ENGINES[c.engine].network && !!c.ssh?.enabled;
}

/** The database a SQLite file exposes; the dialects call it "main". */
export const SQLITE_MAIN = "main";

export interface SshSecret {
  /** SSH password, or the key's passphrase. */
  secret: string;
  /** Host key fingerprints the user just accepted. */
  trust?: string[];
}

export function connectConfig(c: Connection, password: string, createFile = false, ssh: SshSecret = { secret: "" }): ConnectConfig {
  const tunnel = tunnelOn(c) ? c.ssh! : null;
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
    sslCa: c.ssl === "disable" ? "" : (c.sslCa ?? "").trim(),
    sslCert: c.ssl === "disable" ? "" : (c.sslCert ?? "").trim(),
    sslKey: c.ssl === "disable" ? "" : (c.sslKey ?? "").trim(),
    ssh: tunnel
      ? {
          host: tunnel.host.trim(),
          port: tunnel.port || 22,
          user: tunnel.user.trim(),
          auth: tunnel.auth,
          password: tunnel.auth === "password" ? ssh.secret : "",
          keyFile: tunnel.auth === "key" ? tunnel.keyFile.trim() : "",
          passphrase: tunnel.auth === "key" ? ssh.secret : "",
          jump: (tunnel.jump ?? "").trim(),
          trustHostKeys: ssh.trust ?? [],
        }
      : null,
    windowsAuth: c.engine === "mssql" && usesWindowsSignIn(c),
  };
}

/** The fingerprint and `host:port` in an "unknown SSH host key" error, if it is one. */
export function unknownHostKey(error: string): { fingerprint: string; host: string } | null {
  const m = /ssh-unknown-host:(\S+) (\S+)/.exec(error);
  return m ? { fingerprint: m[1], host: m[2] } : null;
}

/** A new connection's tunnel settings. */
export function blankSsh(): SshSettings {
  return { enabled: false, host: "", port: 22, user: "", auth: "password", keyFile: "", savePassword: true };
}

/** A readable name for a connection that has none. */
export function connectionLabel(c: Connection): string {
  if (c.name.trim()) return c.name.trim();
  if (!ENGINES[c.engine].network) return c.file.split(/[\\/]/).pop() || `${ENGINES[c.engine].label} file`;
  return displayUser(c) ? `${displayUser(c)}@${c.host}` : c.host || t("New connection");
}
