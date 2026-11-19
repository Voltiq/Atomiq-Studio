import type { Engine } from "../types";
import { duckdbDialect } from "./duckdb";
import { mssqlDialect } from "./mssql";
import { mysqlDialect } from "./mysql";
import { postgresDialect } from "./postgres";
import { schemaItemsFor } from "./schemaItems";
import { sqliteDialect } from "./sqlite";
import type { Dialect } from "./types";

const cache = new Map<Engine, Dialect>();

export function dialectFor(engine: Engine): Dialect {
  let d = cache.get(engine);
  if (!d) {
    d =
      engine === "postgres"
        ? postgresDialect()
        : engine === "sqlite"
          ? sqliteDialect()
          : engine === "duckdb"
            ? duckdbDialect()
            : engine === "mssql"
              ? mssqlDialect()
              : mysqlDialect(engine);
    Object.assign(d, schemaItemsFor(d.family));
    cache.set(engine, d);
  }
  return d;
}

export type { Dialect } from "./types";
