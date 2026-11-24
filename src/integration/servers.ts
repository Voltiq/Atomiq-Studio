// The servers and files the integration tests run against, and the places in them they work in.
//
// Each server is named by a variable, "user:password@host:port" (SQL Server also takes
// "windows@host:port" for Windows sign-in); a server without one is skipped:
//   ATOMIQ_TEST_MARIADB   MariaDB
//   ATOMIQ_TEST_MYSQL     MySQL
//   ATOMIQ_TEST_PG        PostgreSQL
//   ATOMIQ_TEST_MSSQL     SQL Server
// The tests make databases of their own and drop them afterwards. For an account that can't,
// <variable>_DB names an existing database to work in (on MariaDB and MySQL, comparing two
// schemas then can't be tested). SQLite and DuckDB always run, in temporary files.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { api } from "../lib/api";
import { DbClient, SqlFailure } from "../lib/client";
import { dialectFor, type Dialect } from "../lib/dialects";
import { splitStatements } from "../lib/sql";
import type { ConnectConfig, Engine, ObjectRef, RunOptions } from "../lib/types";

export interface Place {
  database: string;
  schema: string | null;
}

/** A place on an open connection. */
export class Side {
  constructor(
    readonly client: DbClient,
    readonly d: Dialect,
    readonly place: Place,
  ) {}

  ref(name: string): ObjectRef {
    return { database: this.place.database, schema: this.place.schema, name };
  }

  /** `{name}` becomes the object's name in this place. SQLite names stay unqualified, as triggers need. */
  sql(text: string): string {
    return text.replace(/\{(\w+)\}/g, (_, name: string) => (this.d.family === "sqlite" ? this.d.quote(name) : this.d.qualify(this.ref(name))));
  }

  /** Runs statements on one connection, in order, and throws on the first that fails. */
  async exec(statements: string[], options: RunOptions = {}): Promise<void> {
    if (statements.length === 0) return;
    const pin = `it-${Math.random().toString(36).slice(2)}`;
    try {
      const res = await this.client.run(statements, { database: this.place.database, pin }, { maxRows: 1000, ...options });
      const failed = res.results.find((r) => r.error);
      if (failed?.error) throw new SqlFailure(failed.error, statements[failed.index] ?? "", failed.index);
    } finally {
      await api.release(this.client.sessionId, pin).catch(() => {});
    }
  }

  /** Fixture statements, with `{name}` filled in. */
  setup(statements: string[]): Promise<void> {
    return this.exec(statements.map((s) => this.sql(s)));
  }

  /** Drops the tables if they're there, for places a test shares with others (an existing database). */
  dropTables(names: string[]): Promise<void> {
    return this.exec(names.map((n) => `DROP TABLE IF EXISTS ${this.d.qualify(this.ref(n))}`));
  }

  /** A script as a query tab runs it: split into statements, then run one after another. */
  runScript(script: string): Promise<void> {
    const statements = splitStatements(script, this.d.family)
      .map((s) => s.text.trim())
      .filter((s) => s && !/^go$/i.test(s));
    return this.exec(statements);
  }

  rows(sql: string) {
    return this.client.rows(this.sql(sql), this.place.database);
  }
}

export interface World {
  /** Where tests that need one place work. */
  work: Side;
  /** Two places to compare (source, target), or why there aren't. */
  pair: [Side, Side] | string;
  close(): Promise<void>;
}

export interface Server {
  label: string;
  engine: Engine;
  /** Why it's skipped, when it is. */
  skip: string | null;
  open(): Promise<World>;
}

function baseConfig(engine: Engine): ConnectConfig {
  return {
    engine,
    host: "",
    port: 0,
    user: "",
    password: "",
    database: "",
    ssl: "prefer",
    file: "",
    createFile: false,
    readOnly: false,
    timeoutSecs: 10,
    sslCa: "",
    sslCert: "",
    sslKey: "",
    ssh: null,
    windowsAuth: false,
  };
}

function parse(spec: string, engine: Engine): ConnectConfig {
  const at = spec.lastIndexOf("@");
  const auth = spec.slice(0, at);
  const [host, port] = [spec.slice(at + 1, spec.lastIndexOf(":")), Number(spec.slice(spec.lastIndexOf(":") + 1))];
  if (at < 0 || !host || !port) throw new Error(`Expected user:password@host:port, got ${spec}`);
  if (auth === "windows") return { ...baseConfig(engine), host, port, windowsAuth: true };
  const colon = auth.indexOf(":");
  return { ...baseConfig(engine), host, port, user: auth.slice(0, colon), password: auth.slice(colon + 1) };
}

async function connect(config: ConnectConfig): Promise<DbClient> {
  const hello = await api.connect(config);
  return new DbClient(hello.sessionId, config.engine);
}

async function tryExec(side: Side, statements: string[]): Promise<boolean> {
  try {
    await side.exec(statements);
    return true;
  } catch {
    return false;
  }
}

function fromEnv(label: string, engine: Engine, variable: string, open: (config: ConnectConfig, existing: string | null) => Promise<World>): Server {
  const spec = process.env[variable];
  return {
    label,
    engine,
    skip: spec ? null : `${variable} isn't set`,
    open: () => open(parse(spec!, engine), process.env[`${variable}_DB`] || null),
  };
}

function mysqlLike(label: string, engine: Engine, variable: string): Server {
  return fromEnv(label, engine, variable, async (config, existing) => {
    const d = dialectFor(engine);
    const client = await connect(config);
    const made: string[] = [];
    const at = (database: string) => new Side(client, d, { database, schema: null });
    const make = async (name: string) => {
      const ok = await tryExec(at("information_schema"), [`DROP DATABASE IF EXISTS ${d.quote(name)}`, `CREATE DATABASE ${d.quote(name)}`]);
      if (ok) made.push(name);
      return ok;
    };
    let work = existing;
    if (!work) {
      if (!(await make("atomiq_it"))) throw new Error(`${label}: this account can't create databases; set ${variable}_DB to one it can use`);
      work = "atomiq_it";
    }
    const pair: World["pair"] =
      (await make("atomiq_it_a")) && (await make("atomiq_it_b")) ? [at("atomiq_it_a"), at("atomiq_it_b")] : "this account can't create databases";
    return {
      work: at(work),
      pair,
      async close() {
        for (const name of made) await tryExec(at("information_schema"), [`DROP DATABASE IF EXISTS ${d.quote(name)}`]);
        await api.disconnect(client.sessionId);
      },
    };
  });
}

const SCHEMAS = ["it_work", "it_a", "it_b"];

const postgres = fromEnv("PostgreSQL", "postgres", "ATOMIQ_TEST_PG", async (config, existing) => {
  const d = dialectFor("postgres");
  const client = await connect({ ...config, database: existing ?? "postgres" });
  const admin = new Side(client, d, { database: existing ?? "postgres", schema: null });
  const database = existing ?? "atomiq_it";
  if (!existing) await admin.exec(["DROP DATABASE IF EXISTS atomiq_it WITH (FORCE)", "CREATE DATABASE atomiq_it"]);
  const at = (schema: string) => new Side(client, d, { database, schema });
  for (const s of SCHEMAS) await at("public").exec([`DROP SCHEMA IF EXISTS ${s} CASCADE`, `CREATE SCHEMA ${s}`]);
  return {
    work: at("it_work"),
    pair: [at("it_a"), at("it_b")],
    async close() {
      if (existing) await at("public").exec(SCHEMAS.map((s) => `DROP SCHEMA IF EXISTS ${s} CASCADE`));
      else await tryExec(admin, ["DROP DATABASE IF EXISTS atomiq_it WITH (FORCE)"]);
      await api.disconnect(client.sessionId);
    },
  };
});

const mssql = fromEnv("SQL Server", "mssql", "ATOMIQ_TEST_MSSQL", async (config, existing) => {
  const d = dialectFor("mssql");
  const client = await connect(config);
  const master = new Side(client, d, { database: "master", schema: null });
  const database = existing ?? "atomiq_it";
  const drop = `IF DB_ID('atomiq_it') IS NOT NULL BEGIN ALTER DATABASE atomiq_it SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE atomiq_it END`;
  if (!existing) await master.exec([drop, "CREATE DATABASE atomiq_it"]);
  const at = (schema: string) => new Side(client, d, { database, schema });
  if (existing)
    await at("dbo").exec(SCHEMAS.map((s) => `IF SCHEMA_ID('${s}') IS NOT NULL THROW 50000, 'Schema ${s} is already there; drop it first.', 1`));
  for (const s of SCHEMAS) await at("dbo").exec([`CREATE SCHEMA ${s}`]);
  return {
    work: at("it_work"),
    pair: [at("it_a"), at("it_b")],
    async close() {
      if (!existing) await tryExec(master, [drop]);
      await api.disconnect(client.sessionId);
    },
  };
});

function fileEngine(label: string, engine: "sqlite" | "duckdb"): Server {
  return {
    label,
    engine,
    skip: null,
    async open() {
      const d = dialectFor(engine);
      const dir = mkdtempSync(join(tmpdir(), `atomiq-it-${engine}-`));
      const open = (name: string) => connect({ ...baseConfig(engine), file: join(dir, name), createFile: true });
      if (engine === "sqlite") {
        const [work, a, b] = await Promise.all([open("work.db"), open("a.db"), open("b.db")]);
        const at = (c: DbClient) => new Side(c, d, { database: "main", schema: null });
        return {
          work: at(work),
          pair: [at(a), at(b)],
          async close() {
            for (const c of [work, a, b]) await api.disconnect(c.sessionId);
            rmSync(dir, { recursive: true, force: true });
          },
        };
      }
      const client = await open("it.duckdb");
      const database = (await client.value("SELECT current_database()")) ?? "it";
      const at = (schema: string) => new Side(client, d, { database, schema });
      await at("main").exec(SCHEMAS.map((s) => `CREATE SCHEMA ${s}`));
      return {
        work: at("it_work"),
        pair: [at("it_a"), at("it_b")],
        async close() {
          await api.disconnect(client.sessionId);
          rmSync(dir, { recursive: true, force: true });
        },
      };
    },
  };
}

export const servers: Server[] = [
  mysqlLike("MariaDB", "mariadb", "ATOMIQ_TEST_MARIADB"),
  mysqlLike("MySQL", "mysql", "ATOMIQ_TEST_MYSQL"),
  postgres,
  mssql,
  fileEngine("SQLite", "sqlite"),
  fileEngine("DuckDB", "duckdb"),
];
