import type { ImportKind, ImportSource } from "./connectionImport";
import { invoke } from "@tauri-apps/api/core";
import { te } from "./i18n";
import type {
  ConnectConfig,
  ConnectResult,
  ExportOptions,
  RunOptions,
  RunResponse,
  Target,
} from "./types";

export const api = {
  /** The database file this copy was started with (from Explorer), if any. */
  startupFile: () => invoke<string | null>("startup_file"),
  /** "sqlite" or "duckdb" from the file's first bytes; rejects anything else. */
  databaseKind: (path: string) => invoke<"sqlite" | "duckdb">("database_kind", { path }),
  connect: (config: ConnectConfig) => invoke<ConnectResult>("db_connect", { config }),
  test: (config: ConnectConfig) => invoke<ConnectResult>("db_test", { config }),
  disconnect: (sessionId: string) => invoke<void>("db_disconnect", { sessionId }),
  disconnectAll: () => invoke<void>("db_disconnect_all"),
  release: (sessionId: string, pin: string) => invoke<void>("db_release", { sessionId, pin }),
  run: (
    sessionId: string,
    target: Target,
    statements: string[],
    options?: RunOptions,
    queryId?: string,
  ) =>
    invoke<RunResponse>("db_run", {
      sessionId,
      target,
      statements,
      options: options ?? null,
      queryId: queryId ?? null,
    }),
  cancel: (sessionId: string, queryId: string) => invoke<void>("db_cancel", { sessionId, queryId }),
  exportQuery: (sessionId: string, target: Target, sql: string, options: ExportOptions, queryId?: string) =>
    invoke<{ rows: number; path: string }>("db_export", {
      sessionId,
      target,
      sql,
      options,
      queryId: queryId ?? null,
    }),

  secretSet: (key: string, value: string) => invoke<void>("secret_set", { key, value }),
  secretGet: (key: string) => invoke<string | null>("secret_get", { key }),
  secretDelete: (key: string) => invoke<void>("secret_delete", { key }),

  readTextFile: (path: string) => invoke<string>("read_text_file", { path }),
  writeTextFile: (path: string, contents: string, append = false) =>
    invoke<void>("write_text_file", { path, contents, append }),
  writeBinaryFile: (path: string, contents: Uint8Array) => invoke<void>("write_binary_file", { path, contents: Array.from(contents) }),
  fileInfo: (path: string) => invoke<{ exists: boolean; size: number }>("file_info", { path }),

  /** Another client's saved connections: its usual place, or a chosen file. Null when there's nothing there. */
  importSource: (kind: ImportKind, path: string | null) => invoke<ImportSource | null>("import_source", { kind, path }),

  /** The Windows account Windows sign-in presents, e.g. "AzureAD\\Name". */
  windowsUser: () => invoke<string | null>("windows_user"),
};

/** Tauri rejects with plain strings; normalise anything else. */
/** An error as text for the interface; the backend's own sentences are translated (see backendText.ts). */
export function errorText(e: unknown): string {
  if (typeof e === "string") return te(e);
  if (e instanceof Error) return te(e.message);
  if (e && typeof e === "object" && "message" in e && typeof e.message === "string") {
    return te(e.message);
  }
  return String(e);
}
