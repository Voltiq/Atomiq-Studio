import { describe, expect, it } from "vitest";
import { postgresAccounts, type PgCatalog, type PgRoleDetails } from "./postgres";

const api = postgresAccounts();

const cat: PgCatalog = {
  roles: [{ name: "analyst", canLogin: true, system: false, description: null }],
  databases: [{ name: "shop", everyone: ["CONNECT", "TEMPORARY"] }],
  current: "postgres",
  version: 17,
};

function analyst(): PgRoleDetails {
  return {
    name: "analyst",
    canLogin: true,
    superuser: false,
    createdb: false,
    createrole: false,
    inherit: true,
    replication: false,
    bypassrls: false,
    connectionLimit: -1,
    validUntil: null,
    hasPassword: true,
    comment: "",
    memberOf: [],
    databases: [],
    owns: [],
  };
}

describe("Postgres privileges on schemas and tables", () => {
  it("grants and revokes, and runs in the database the tables are in", () => {
    const dz = api.design(analyst(), cat);
    dz.objects = {
      database: "shop",
      schemas: [
        { name: "sales", privileges: ["USAGE"], original: [] },
        { name: "public", privileges: [], original: ["CREATE"] },
      ],
      objects: [
        { key: "a", schema: "sales", name: "orders", kind: "table", privileges: ["SELECT", "INSERT"], original: ["SELECT", "DELETE"] },
        { key: "b", schema: "sales", name: "orders_id_seq", kind: "sequence", privileges: ["USAGE"], original: [] },
        { key: "c", schema: "public", name: "v", kind: "view", privileges: ["SELECT"], original: ["SELECT"] },
      ],
    };
    const plan = api.plan(dz, cat);
    expect(plan.database).toBe("shop");
    expect(plan.statements).toEqual([
      'GRANT USAGE ON SCHEMA "sales" TO "analyst"',
      'REVOKE CREATE ON SCHEMA "public" FROM "analyst"',
      'REVOKE DELETE ON TABLE "sales"."orders" FROM "analyst"',
      'GRANT INSERT ON TABLE "sales"."orders" TO "analyst"',
      'GRANT USAGE ON SEQUENCE "sales"."orders_id_seq" TO "analyst"',
    ]);
    expect(plan.warnings).toEqual([]);
  });

  it("warns when a table's schema isn't usable", () => {
    const dz = api.design(analyst(), cat);
    dz.objects = {
      database: "shop",
      schemas: [{ name: "hr", privileges: [], original: [] }],
      objects: [
        { key: "a", schema: "hr", name: "staff", kind: "table", privileges: ["SELECT"], original: [] },
        { key: "b", schema: "public", name: "t", kind: "table", privileges: ["SELECT"], original: [] },
      ],
    };
    const plan = api.plan(dz, cat);
    expect(plan.warnings.join(" ")).toMatch(/“hr”.*USAGE/);
    expect(plan.warnings.join(" ")).not.toMatch(/“public”/);
  });

  it("leaves the database alone when no tables changed", () => {
    const dz = api.design(analyst(), cat);
    dz.createdb = true;
    expect(api.plan(dz, cat).database).toBeUndefined();
  });
});
