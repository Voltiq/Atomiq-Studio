import { describe, expect, it } from "vitest";
import { isSystem, mssqlAccounts, type MsCatalog, type MsLoginDetails } from "./mssql";
import { MASK, type AccountSummary } from "./types";

const api = mssqlAccounts();

const cat: MsCatalog = {
  serverRoles: [
    { name: "sysadmin", fixed: true },
    { name: "dbcreator", fixed: true },
    { name: "auditors", fixed: false },
  ],
  databases: [
    { name: "shop", roles: ["db_owner", "db_datareader", "db_datawriter", "reporting"] },
    { name: "hr", roles: ["db_owner", "db_datareader"] },
  ],
  current: "CONTOSO\\admin",
  windowsOnly: false,
};

function anna(): MsLoginDetails {
  return {
    name: "anna",
    kind: "sql",
    disabled: false,
    checkPolicy: true,
    checkExpiration: false,
    locked: false,
    expired: false,
    mustChange: false,
    defaultDatabase: "master",
    hasPassword: true,
    memberOf: ["dbcreator"],
    permissions: ["CONNECT SQL"],
    denied: [],
    databases: [{ database: "shop", user: "anna", roles: ["db_datareader"] }],
  };
}

describe("SQL Server logins", () => {
  it("creates a SQL login with a database user, and masks the password", () => {
    const dz = api.design(null, "sql");
    dz.name = "app";
    dz.password = "S3cret!pw";
    dz.defaultDatabase = "shop";
    dz.databases.push(api.newDatabaseRow(dz, "shop"));
    dz.databases[0].roles.push("db_datawriter");
    const plan = api.plan(dz, cat);
    expect(plan.statements[0]).toBe(
      "CREATE LOGIN [app] WITH PASSWORD = N'S3cret!pw', DEFAULT_DATABASE = [shop], CHECK_POLICY = ON, CHECK_EXPIRATION = OFF",
    );
    expect(plan.display?.[0]).toContain(`PASSWORD = N'${MASK}'`);
    expect(plan.display?.join("\n")).not.toContain("S3cret");
    expect(plan.statements.slice(1)).toEqual([
      "EXEC [shop].sys.sp_executesql N'CREATE USER [app] FOR LOGIN [app]'",
      "EXEC [shop].sys.sp_executesql N'ALTER ROLE [db_datareader] ADD MEMBER [app]'",
      "EXEC [shop].sys.sp_executesql N'ALTER ROLE [db_datawriter] ADD MEMBER [app]'",
    ]);
    expect(plan.transactional).toBe(true);
  });

  it("creates a Windows login and checks the DOMAIN\\name form", () => {
    const dz = api.design(null, "windows");
    dz.name = "anna";
    expect(api.validate(dz).join(" ")).toMatch(/DOMAIN\\name/);
    dz.name = "CONTOSO\\anna";
    expect(api.validate(dz)).toEqual([]);
    expect(api.plan(dz, cat).statements).toEqual(["CREATE LOGIN [CONTOSO\\anna] FROM WINDOWS WITH DEFAULT_DATABASE = [master]"]);
  });

  it("changes only what changed", () => {
    const dz = api.design(anna());
    dz.name = "anna.k";
    dz.disabled = true;
    dz.memberOf = ["auditors"];
    dz.permissions = ["CONNECT SQL", "VIEW SERVER STATE"];
    dz.databases[0].roles = ["reporting"];
    dz.databases.push(api.newDatabaseRow(dz, "hr"));
    expect(api.plan(dz, cat).statements).toEqual([
      "ALTER LOGIN [anna] WITH NAME = [anna.k]",
      "ALTER LOGIN [anna.k] DISABLE",
      "ALTER SERVER ROLE [dbcreator] DROP MEMBER [anna.k]",
      "ALTER SERVER ROLE [auditors] ADD MEMBER [anna.k]",
      "GRANT VIEW SERVER STATE TO [anna.k]",
      "EXEC [shop].sys.sp_executesql N'ALTER ROLE [db_datareader] DROP MEMBER [anna]'",
      "EXEC [shop].sys.sp_executesql N'ALTER ROLE [reporting] ADD MEMBER [anna]'",
      "EXEC [hr].sys.sp_executesql N'CREATE USER [anna.k] FOR LOGIN [anna.k]'",
      "EXEC [hr].sys.sp_executesql N'ALTER ROLE [db_datareader] ADD MEMBER [anna.k]'",
    ]);
  });

  it("sets the policy before a new password, and unlocks without one", () => {
    const d = { ...anna(), locked: true };
    const dz = api.design(d);
    dz.checkExpiration = true;
    dz.mustChange = true;
    dz.password = "N3w!pass";
    expect(api.validate(dz)).toEqual([]);
    expect(api.plan(dz, cat).statements).toEqual([
      "ALTER LOGIN [anna] WITH CHECK_EXPIRATION = ON",
      "ALTER LOGIN [anna] WITH PASSWORD = N'N3w!pass' MUST_CHANGE",
    ]);
    const unlock = api.design(d);
    unlock.unlock = true;
    expect(api.plan(unlock, cat).statements).toEqual(["ALTER LOGIN [anna] WITH CHECK_POLICY = OFF", "ALTER LOGIN [anna] WITH CHECK_POLICY = ON"]);
  });

  it("refuses options SQL Server won't take together", () => {
    const dz = api.design(anna());
    dz.checkPolicy = false;
    dz.checkExpiration = true;
    expect(api.validate(dz).join(" ")).toMatch(/expiry needs/);
    const fresh = api.design(null, "sql");
    fresh.name = "x";
    expect(api.validate(fresh).join(" ")).toMatch(/password/);
  });

  it("removes a database user and warns about sysadmin and Windows-only servers", () => {
    const dz = api.design(anna());
    dz.databases[0].removed = true;
    dz.memberOf.push("sysadmin");
    dz.password = "x";
    const plan = api.plan(dz, { ...cat, windowsOnly: true });
    expect(plan.statements).toContain("EXEC [shop].sys.sp_executesql N'DROP USER [anna]'");
    expect(plan.warnings.join(" ")).toMatch(/sysadmin can do anything/);
    expect(plan.warnings.join(" ")).toMatch(/only accepts Windows sign-in/);
  });

  it("drops the database users before the login", () => {
    const a = { kind: "user", name: "o'neil", databases: ["shop"] } as AccountSummary;
    const [user, login] = api.dropStatements(a);
    expect(user).toMatch(/^EXEC \[shop\]\.sys\.sp_executesql N'DECLARE @u sysname/);
    expect(user).toContain("SUSER_SID(N''o''''neil'')");
    expect(login).toBe("DROP LOGIN [o'neil]");
    expect(api.dropStatements({ kind: "role", name: "auditors", databases: [] } as unknown as AccountSummary)).toEqual([
      "DROP SERVER ROLE [auditors]",
    ]);
  });

  it("grants, denies and revokes on tables and schemas", () => {
    const dz = api.design(anna());
    dz.databases[0].objects = [
      { key: "s", kind: "schema", schema: "sales", name: "", perms: { SELECT: "G" }, original: {}, other: [] },
      // Was granted WITH GRANT OPTION: taking it back needs CASCADE.
      { key: "t", kind: "table", schema: "dbo", name: "orders", perms: { INSERT: "D" }, original: { SELECT: "W", INSERT: "G" }, other: ["ALTER"] },
      { key: "p", kind: "procedure", schema: "dbo", name: "top_customers", perms: { EXECUTE: "G" }, original: { EXECUTE: "D" }, other: [] },
      // Unchanged: nothing to do.
      { key: "v", kind: "view", schema: "dbo", name: "v", perms: { SELECT: "G" }, original: { SELECT: "W" }, other: [] },
    ];
    expect(api.plan(dz, cat).statements).toEqual([
      "EXEC [shop].sys.sp_executesql N'GRANT SELECT ON SCHEMA::[sales] TO [anna]'",
      "EXEC [shop].sys.sp_executesql N'REVOKE SELECT ON OBJECT::[dbo].[orders] FROM [anna] CASCADE'",
      "EXEC [shop].sys.sp_executesql N'DENY INSERT ON OBJECT::[dbo].[orders] TO [anna]'",
      "EXEC [shop].sys.sp_executesql N'GRANT EXECUTE ON OBJECT::[dbo].[top_customers] TO [anna]'",
    ]);
  });

  it("grants to a new database user after creating it, and lists grants in its SQL", () => {
    const dz = api.design(anna());
    const row = api.newDatabaseRow(dz, "hr");
    row.roles = [];
    row.objects = [{ key: "t", kind: "table", schema: "dbo", name: "staff", perms: { SELECT: "G" }, original: {}, other: [] }];
    dz.databases.push(row);
    expect(api.plan(dz, cat).statements).toEqual([
      "EXEC [hr].sys.sp_executesql N'CREATE USER [anna] FOR LOGIN [anna]'",
      "EXEC [hr].sys.sp_executesql N'GRANT SELECT ON OBJECT::[dbo].[staff] TO [anna]'",
    ]);
    const sql = api.script(anna(), {
      shop: [{ key: "t", kind: "table", schema: "dbo", name: "o'rders", perms: {}, original: { SELECT: "W", DELETE: "D" }, other: [] }],
    });
    expect(sql).toContain("GRANT SELECT ON OBJECT::[dbo].[o'rders] TO [anna] WITH GRANT OPTION;");
    expect(sql).toContain("DENY DELETE ON OBJECT::[dbo].[o'rders] TO [anna];");
  });

  it("knows Windows' own accounts in any language", () => {
    expect(isSystem("NT AUTHORITY\\SYSTEM", false)).toBe(true);
    expect(isSystem("NT-AUTORITÄT\\SYSTEM", false)).toBe(true);
    expect(isSystem("NT SERVICE\\MSSQLSERVER", false)).toBe(true);
    expect(isSystem("##MS_PolicyTsqlExecutionLogin##", false)).toBe(true);
    expect(isSystem("CONTOSO\\anna", false)).toBe(false);
    expect(isSystem("sa", false)).toBe(false);
  });

  it("writes the login as SQL without its password", () => {
    const sql = api.script(anna());
    expect(sql).toContain(`CREATE LOGIN [anna] WITH PASSWORD = N'${MASK}'`);
    expect(sql).toContain("ALTER SERVER ROLE [dbcreator] ADD MEMBER [anna];");
    expect(sql).toContain("USE [shop];\n\nCREATE USER [anna] FOR LOGIN [anna];");
  });
});
