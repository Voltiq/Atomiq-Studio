import type { Engine } from "../types";
import { mysqlAccounts, type MysqlAccounts } from "./mysql";
import { postgresAccounts, type PostgresAccounts } from "./postgres";

const mysqlCache = new Map<string, MysqlAccounts>();
let pgCache: PostgresAccounts | null = null;

/** Account management for an engine. SQLite has no accounts. */
export function accountsFor(engine: Engine): MysqlAccounts | PostgresAccounts | null {
  if (engine === "sqlite" || engine === "duckdb" || engine === "mssql") return null;
  if (engine === "postgres") return (pgCache ??= postgresAccounts());
  let api = mysqlCache.get(engine);
  if (!api) {
    api = mysqlAccounts(engine);
    mysqlCache.set(engine, api);
  }
  return api;
}

export function mysqlAccountsFor(engine: Engine): MysqlAccounts {
  return accountsFor(engine) as MysqlAccounts;
}

export function postgresAccountsFor(): PostgresAccounts {
  return accountsFor("postgres") as PostgresAccounts;
}

const CHANGED = "atomiq-studio:accounts-changed";

/** Tells open account lists on a connection to reload. */
export function announceAccountsChanged(connectionId: string) {
  window.dispatchEvent(new CustomEvent(CHANGED, { detail: connectionId }));
}

export function onAccountsChanged(connectionId: string, fn: () => void): () => void {
  const handler = (e: Event) => {
    if ((e as CustomEvent<string>).detail === connectionId) fn();
  };
  window.addEventListener(CHANGED, handler);
  return () => window.removeEventListener(CHANGED, handler);
}

export type { AccountSummary, AccountsApi } from "./types";
