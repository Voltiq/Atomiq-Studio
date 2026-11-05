import { describe, expect, it } from "vitest";
import { mysqlAccounts, patternFor, readPattern, type MyAccountDetails, type MyCatalog } from "./mysql";
import { postgresAccounts, type PgCatalog, type PgRoleDetails } from "./postgres";
import { MASK } from "./types";

const PRIVILEGES = ["SELECT", "INSERT", "UPDATE", "DELETE", "CREATE", "DROP", "PROCESS", "RELOAD", "SHOW DATABASES"];

function myCatalog(maria: boolean): MyCatalog {
  return {
    maria,
    privileges: PRIVILEGES.map((name) => ({ name, context: "", description: "" })),
    databaseLevel: ["SELECT", "INSERT", "UPDATE", "DELETE", "CREATE", "DROP"],
    tableLevel: ["SELECT", "INSERT", "UPDATE", "DELETE"],
    roles: [],
    databases: ["shop"],
    current: { name: "root", host: "localhost" },
  };
}

function myUser(patch: Partial<MyAccountDetails> = {}): MyAccountDetails {
  return {
    name: "app",
    host: "%",
    kind: "user",
    plugin: "mysql_native_password",
    hasPassword: true,
    multiAuth: false,
    locked: false,
    passwordExpired: false,
    ssl: "NONE",
    limits: { queries: 0, updates: 0, connections: 0, userConnections: 0 },
    global: { privileges: [], grantOption: false },
    databases: [],
    objects: [],
    roles: [],
    defaultRole: null,
    sql: "",
    ...patch,
  };
}

describe("database patterns", () => {
  it("escapes and reads back names", () => {
    expect(patternFor("my_db")).toBe("my\\_db");
    expect(readPattern(patternFor("my_db%x"))).toEqual({ name: "my_db%x", wildcard: false });
    expect(readPattern("app\\_%")).toEqual({ name: "app_%", wildcard: true });
  });
});

describe("MySQL and MariaDB account plans", () => {
  it("creates a user with the password hidden on screen", () => {
    const acc = mysqlAccounts("mariadb");
    const dz = acc.design(null);
    dz.name = "app";
    dz.password = "s3cret'pw";
    dz.global.privileges = ["PROCESS"];
    dz.databases.push({ key: "a", pattern: patternFor("shop"), privileges: ["SELECT"], grantOption: false, original: null });
    dz.limits.userConnections = 5;
    dz.locked = true;
    const plan = acc.plan(dz, myCatalog(true));
    expect(plan.statements).toEqual([
      "CREATE USER 'app'@'%' IDENTIFIED BY 's3cret\\'pw'",
      // MariaDB wants WITH before ACCOUNT LOCK.
      "ALTER USER 'app'@'%' WITH MAX_USER_CONNECTIONS 5 ACCOUNT LOCK",
      "GRANT PROCESS ON *.* TO 'app'@'%'",
      "GRANT SELECT ON `shop`.* TO 'app'@'%'",
    ]);
    expect(plan.display?.[0]).toBe(`CREATE USER 'app'@'%' IDENTIFIED BY '${MASK}'`);
    expect(plan.display?.join("\n")).not.toContain("s3cret");
    expect(plan.transactional).toBe(false);
  });

  it("changes passwords the way each server keeps other sign-in methods", () => {
    for (const [engine, expected] of [
      ["mariadb", "SET PASSWORD FOR 'app'@'%' = PASSWORD('new')"],
      ["mysql", "ALTER USER 'app'@'%' IDENTIFIED BY 'new'"],
    ] as const) {
      const acc = mysqlAccounts(engine);
      const dz = acc.design(myUser());
      dz.password = "new";
      expect(acc.plan(dz, myCatalog(engine === "mariadb")).statements).toEqual([expected]);
    }
  });

  it("does nothing when nothing changed", () => {
    const acc = mysqlAccounts("mysql");
    const d = myUser({
      global: { privileges: ["PROCESS"], grantOption: true },
      databases: [{ pattern: "shop", privileges: ["SELECT", "INSERT"], grantOption: false }],
      roles: [{ name: "readers", host: "%" }],
      defaultRole: { name: "readers", host: "%" },
    });
    expect(acc.plan(acc.design(d), myCatalog(false)).statements).toEqual([]);
  });

  it("revokes column grants before table grants, and what the server has", () => {
    const acc = mysqlAccounts("mysql");
    const d = myUser({
      objects: [
        {
          key: "t",
          kind: "table",
          database: "shop",
          name: "orders",
          privileges: ["SELECT", "INSERT"],
          columns: [],
          grantOption: false,
          original: { privileges: ["SELECT", "INSERT"], grantOption: false },
          removed: false,
        },
        {
          key: "c",
          kind: "column",
          database: "shop",
          name: "orders",
          privileges: [],
          columns: [{ privilege: "UPDATE", columns: ["status", "note"] }],
          grantOption: false,
          original: { privileges: [], grantOption: false },
          removed: false,
        },
      ],
    });
    const dz = acc.design(d);
    dz.objects[0].privileges = ["DELETE"];
    for (const o of dz.objects) o.removed = true;
    expect(acc.plan(dz, myCatalog(false)).statements).toEqual([
      "REVOKE UPDATE (`status`, `note`) ON `shop`.`orders` FROM 'app'@'%'",
      "REVOKE SELECT, INSERT ON `shop`.`orders` FROM 'app'@'%'",
    ]);
  });

  it("grants everything as ALL PRIVILEGES and uses MariaDB's role syntax", () => {
    const acc = mysqlAccounts("mariadb");
    const cat = { ...myCatalog(true), roles: [{ name: "readers", host: null }] };
    const dz = acc.design(myUser());
    dz.global.privileges = [...PRIVILEGES];
    dz.roles = [{ name: "readers", host: null }];
    dz.defaultRole = { name: "readers", host: null };
    expect(acc.plan(dz, cat).statements).toEqual([
      "GRANT ALL PRIVILEGES ON *.* TO 'app'@'%'",
      "GRANT `readers` TO 'app'@'%'",
      "SET DEFAULT ROLE `readers` FOR 'app'@'%'",
    ]);
  });

  it("checks designs before they become SQL", () => {
    const acc = mysqlAccounts("mysql");
    const dz = acc.design(null);
    dz.host = "";
    dz.limits.queries = -1;
    dz.databases.push({ key: "a", pattern: "shop", privileges: [], grantOption: false, original: null });
    expect(acc.validate(dz)).toHaveLength(4);
  });
});

describe("PostgreSQL role plans", () => {
  const cat: PgCatalog = {
    roles: [{ name: "pg_read_all_data", canLogin: false, system: true, description: "Read everything" }],
    databases: [{ name: "shop", everyone: ["CONNECT", "TEMPORARY"] }],
    current: "postgres",
    version: 18,
  };

  function pgRole(patch: Partial<PgRoleDetails> = {}): PgRoleDetails {
    return {
      name: "app",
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
      databases: [{ name: "shop", privileges: ["CONNECT", "TEMPORARY"], grantOption: true }],
      owns: [],
      ...patch,
    };
  }

  it("creates a role in one transaction with the password hidden", () => {
    const acc = postgresAccounts();
    const dz = acc.design(null, cat, true);
    dz.name = "app";
    dz.password = "pw";
    dz.createdb = true;
    dz.memberOf = ["pg_read_all_data"];
    dz.databases[0].privileges = ["CONNECT"];
    const plan = acc.plan(dz, cat);
    expect(plan.transactional).toBe(true);
    expect(plan.statements).toEqual([
      `CREATE ROLE "app" WITH LOGIN CREATEDB PASSWORD 'pw'`,
      `GRANT "pg_read_all_data" TO "app"`,
      `GRANT CONNECT ON DATABASE "shop" TO "app"`,
    ]);
    expect(plan.display?.[0]).toBe(`CREATE ROLE "app" WITH LOGIN CREATEDB PASSWORD '${MASK}'`);
  });

  it("renames first, then changes attributes and privileges", () => {
    const acc = postgresAccounts();
    const dz = acc.design(pgRole({ validUntil: "2030-01-01 00:00:00+01" }), cat);
    dz.name = "app2";
    dz.removePassword = true;
    dz.validUntil = "";
    dz.databases[0].privileges = ["CONNECT"];
    dz.databases[0].grantOption = false;
    expect(acc.plan(dz, cat).statements).toEqual([
      `ALTER ROLE "app" RENAME TO "app2"`,
      `ALTER ROLE "app2" WITH VALID UNTIL 'infinity' PASSWORD NULL`,
      `REVOKE GRANT OPTION FOR CONNECT ON DATABASE "shop" FROM "app2"`,
      `REVOKE TEMPORARY ON DATABASE "shop" FROM "app2"`,
    ]);
  });

  it("does nothing when nothing changed", () => {
    const acc = postgresAccounts();
    const dz = acc.design(pgRole({ memberOf: ["pg_read_all_data"], comment: "Hi" }), cat);
    expect(acc.plan(dz, cat).statements).toEqual([]);
  });
});
