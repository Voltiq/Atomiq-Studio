import type { Runner } from "../dialects/types";
import { t } from "../i18n";

/** One row in the list of accounts. */
export interface AccountSummary {
  /** Stable id: `'user'@'host'` for MySQL and MariaDB, the role or login name for Postgres and SQL Server. */
  id: string;
  name: string;
  /** MySQL and MariaDB only. Empty for MariaDB roles. */
  host: string | null;
  kind: "user" | "role";
  canLogin: boolean;
  locked: boolean;
  passwordExpired: boolean;
  /** Null when the server won't say. */
  hasPassword: boolean | null;
  /** How the account signs in, e.g. caching_sha2_password. */
  plugin: string | null;
  /** All privileges (MySQL) or SUPERUSER (Postgres). */
  superuser: boolean;
  /** Built in to the server: mariadb.sys, mysql.session, PUBLIC, pg_read_all_data… */
  system: boolean;
  /** Short description of the account's server-wide privileges. */
  summary: string;
  /** Databases (or MySQL database patterns) it has privileges on. */
  databases: string[];
  memberOf: string[];
  validUntil?: string | null;
  connectionLimit?: number | null;
  /** The account this connection signed in as. */
  you: boolean;
}

/** What the list view needs from each engine. */
export interface AccountsApi {
  family: "mysql" | "postgres" | "mssql";
  list(r: Runner): Promise<AccountSummary[]>;
  /** Statements that delete the account. */
  dropStatements(a: AccountSummary): string[];
  /** Statements that lock or unlock it, where the server supports it. */
  lockStatements?(a: AccountSummary, locked: boolean): string[];
}

/** Masks a password in statements shown on screen. */
export const MASK = "••••••••";

/** A strong random password without characters that are easy to mistype. */
export function generatePassword(length = 20): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_.!";
  const bytes = new Uint32Array(length);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

export function sortAccounts(list: AccountSummary[]): AccountSummary[] {
  return [...list].sort(
    (a, b) =>
      Number(a.system) - Number(b.system) ||
      a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
      (a.host ?? "").localeCompare(b.host ?? ""),
  );
}

/** "SELECT, INSERT, UPDATE and 4 more". */
export function summarizeList(items: string[], max = 4): string {
  if (items.length === 0) return "";
  if (items.length <= max) return items.join(", ");
  return t("{0} and {1} more", items.slice(0, max).join(", "), items.length - max);
}
