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
    description: "MariaDB 10.2 and later.",
  },
  mysql: {
    label: "MySQL",
    short: "MySQL",
    family: "mysql",
    defaultPort: 3306,
    defaultUser: "root",
    network: true,
    description: "MySQL 5.7 and 8, and compatible servers such as Percona, TiDB and Aurora MySQL.",
  },
  postgres: {
    label: "PostgreSQL",
    short: "Postgres",
    family: "postgres",
    defaultPort: 5432,
    defaultUser: "postgres",
    network: true,
    description: "PostgreSQL 12 and later, and compatible servers such as CockroachDB, Supabase and Aurora PostgreSQL.",
  },
  sqlite: {
    label: "SQLite",
    short: "SQLite",
    family: "sqlite",
    defaultPort: 0,
    defaultUser: "",
    network: false,
    description: "A database in a single file on this PC. Nothing to install.",
  },
  duckdb: {
    label: "DuckDB",
    short: "DuckDB",
    family: "duckdb",
    defaultPort: 0,
    defaultUser: "",
    network: false,
    description: "Fast analytics in a single file on this PC, and queries over CSV and Parquet files. Nothing to install.",
  },
};

export const ENGINE_ORDER: Engine[] = ["mariadb", "mysql", "postgres", "sqlite", "duckdb"];

export const SSL_MODES: { value: SslMode; label: string; description: string }[] = [
  { value: "prefer", label: "Prefer", description: "Encrypts when the server supports it, without checking its certificate." },
  { value: "require", label: "Require", description: "Always encrypts, without checking the server's certificate." },
  { value: "verify-full", label: "Verify", description: "Always encrypts and checks the certificate and host name." },
  { value: "disable", label: "Off", description: "Never encrypts. Only use this on a trusted network." },
];

export const COLORS: { value: ConnectionColor; label: string }[] = [
  { value: "none", label: "No colour" },
  { value: "red", label: "Red" },
  { value: "orange", label: "Orange" },
  { value: "yellow", label: "Yellow" },
  { value: "green", label: "Green" },
  { value: "teal", label: "Teal" },
  { value: "blue", label: "Blue" },
  { value: "purple", label: "Purple" },
];

/** "10.11.6-MariaDB-log" → "10.11.6". */
export function shortVersion(version: string): string {
  return /^[\d.]+/.exec(version.trim())?.[0] ?? version;
}
