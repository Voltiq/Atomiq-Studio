import { t } from "./i18n";
import type { ConnectionColor, Engine, Family, SslMode } from "./types";

export interface EngineInfo {
  label: string;
  short: string;
  family: Family;
  defaultPort: number;
  defaultUser: string;
  /** Connects over the network; SQLite opens a file. */
  network: boolean;
  description: string;
}

export const ENGINES: Record<Engine, EngineInfo> = {
  mariadb: {
    label: "MariaDB",
    short: "MariaDB",
    family: "mysql",
    defaultPort: 3306,
    defaultUser: "root",
    network: true,
    description: t("MariaDB 10.2 and later."),
  },
  mysql: {
    label: "MySQL",
    short: "MySQL",
    family: "mysql",
    defaultPort: 3306,
    defaultUser: "root",
    network: true,
    description: t("MySQL 5.7 and 8, and compatible servers such as Percona, TiDB and Aurora MySQL."),
  },
  postgres: {
    label: "PostgreSQL",
    short: "Postgres",
    family: "postgres",
    defaultPort: 5432,
    defaultUser: "postgres",
    network: true,
    description: t("PostgreSQL 12 and later, and compatible servers such as CockroachDB, Supabase and Aurora PostgreSQL."),
  },
  sqlite: {
    label: "SQLite",
    short: "SQLite",
    family: "sqlite",
    defaultPort: 0,
    defaultUser: "",
    network: false,
    description: t("A database in a single file on this PC. Nothing to install."),
  },
  duckdb: {
    label: "DuckDB",
    short: "DuckDB",
    family: "duckdb",
    defaultPort: 0,
    defaultUser: "",
    network: false,
    description: t("Fast analytics in a single file on this PC, and queries over CSV and Parquet files. Nothing to install."),
  },

  mssql: {
    label: "SQL Server",
    short: "SQL Server",
    family: "mssql",
    defaultPort: 1433,
    defaultUser: "sa",
    network: true,
    description: t("Microsoft SQL Server 2012 and later, and Azure SQL Database."),
  },
};

export const ENGINE_ORDER: Engine[] = ["mariadb", "mysql", "postgres", "mssql", "sqlite", "duckdb"];

/** Engines that can sign in with the Windows account instead of a password. */
export function hasWindowsSignIn(engine: Engine): boolean {
  return engine === "mariadb" || engine === "mssql";
}

/** The connection signs in with the Windows account, so there's no password. */
export function usesWindowsSignIn(c: { engine: Engine; windowsAuth?: boolean }): boolean {
  return hasWindowsSignIn(c.engine) && !!c.windowsAuth;
}

export const SSL_MODES: { value: SslMode; label: string; description: string }[] = [
  { value: "prefer", label: t("Prefer"), description: t("Encrypts when the server supports it, without checking its certificate.") },
  { value: "require", label: t("Require"), description: t("Always encrypts, without checking the server's certificate.") },
  { value: "verify-full", label: t("Verify"), description: t("Always encrypts and checks the certificate and host name.") },
  { value: "disable", label: t("Off"), description: t("Never encrypts. Only use this on a trusted network.") },
];

export const COLORS: { value: ConnectionColor; label: string }[] = [
  { value: "none", label: t("No colour") },
  { value: "red", label: t("Red") },
  { value: "orange", label: t("Orange") },
  { value: "yellow", label: t("Yellow") },
  { value: "green", label: t("Green") },
  { value: "teal", label: t("Teal") },
  { value: "blue", label: t("Blue") },
  { value: "purple", label: t("Purple") },
];

/** "10.11.6-MariaDB-log" → "10.11.6". */
export function shortVersion(version: string): string {
  return /^[\d.]+/.exec(version.trim())?.[0] ?? version;
}

/** The user name to show for a connection. SQL Server's Windows sign-in doesn't use the saved one. */
export function displayUser(c: { engine: Engine; user: string; windowsAuth?: boolean }): string {
  return c.engine === "mssql" && c.windowsAuth ? "" : c.user;
}
