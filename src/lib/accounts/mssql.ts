import { t } from "../i18n";
import { emptyPlan, newKey } from "../dialects/common";
import type { Plan, Runner } from "../dialects/types";
import { quoteIdent, quoteString } from "../sql";
import { MASK, type AccountSummary, type AccountsApi } from "./types";

/**
 * SQL Server accounts come in two layers: server logins (a SQL password, or a
 * Windows account or group) with server roles and permissions, and in each
 * database a user mapped to the login, with database roles there.
 */

const qi = (name: string) => quoteIdent(name, "mssql");
const lit = (value: string) => quoteString(value, "mssql");
const bool = (v: string | null | undefined) => v === "1" || v === "true";
const lines = (v: string | null | undefined) => (v ? v.split("\n") : []);

/** Rows joined by newlines, in a way SQL Server 2012 understands. */
const joined = (select: string) => `STUFF((${select} FOR XML PATH(''), TYPE).value('.', 'nvarchar(max)'), 1, 1, '')`;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type LoginKind = "sql" | "windows" | "group" | "role";

export const SERVER_ROLES: Record<string, string> = {
  sysadmin: t("Can do anything on the server"),
  securityadmin: t("Manages logins and their permissions; can make itself sysadmin"),
  serveradmin: t("Changes server settings and can shut the server down"),
  setupadmin: t("Adds and removes linked servers"),
  processadmin: t("Ends sessions running on the server"),
  diskadmin: t("Manages disk files"),
  dbcreator: t("Creates, changes, drops and restores databases"),
  bulkadmin: t("Runs BULK INSERT"),
  "##MS_DatabaseConnector##": t("Connects to every database without a user there"),
  "##MS_DatabaseManager##": t("Creates and changes databases"),
  "##MS_DefinitionReader##": t("Sees the definition of everything on the server"),
  "##MS_LoginManager##": t("Creates, changes and drops logins"),
  "##MS_PerformanceDefinitionReader##": t("Sees performance-related definitions"),
  "##MS_SecurityDefinitionReader##": t("Sees security-related definitions"),
  "##MS_ServerPerformanceStateReader##": t("Reads performance statistics"),
  "##MS_ServerSecurityStateReader##": t("Reads security state"),
  "##MS_ServerStateManager##": t("Reads server state and clears statistics"),
  "##MS_ServerStateReader##": t("Reads server-wide activity and statistics"),
};

export const DATABASE_ROLES: Record<string, string> = {
  db_owner: t("Can do anything in the database"),
  db_datareader: t("Reads every table and view"),
  db_datawriter: t("Inserts, updates and deletes in every table"),
  db_ddladmin: t("Creates, changes and drops tables and other objects"),
  db_securityadmin: t("Manages roles and permissions in the database"),
  db_accessadmin: t("Adds and removes database users"),
  db_backupoperator: t("Backs up the database"),
  db_denydatareader: t("Can't read any table, whatever else is granted"),
  db_denydatawriter: t("Can't change any table, whatever else is granted"),
};

/** Server-wide permissions worth granting directly, with what they allow. */
export const SERVER_PERMISSIONS: { name: string; description: string }[] = [
  { name: "CONNECT SQL", description: t("Sign in to the server. Every login gets it when it's created.") },
  { name: "VIEW SERVER STATE", description: t("See server-wide activity, sessions and statistics.") },
  { name: "VIEW ANY DEFINITION", description: t("See the definition of everything on the server.") },
  { name: "VIEW ANY DATABASE", description: t("See every database in the list (not what's inside).") },
  { name: "CREATE ANY DATABASE", description: t("Create databases.") },
  { name: "ALTER ANY DATABASE", description: t("Change any database's settings.") },
  { name: "ALTER ANY LOGIN", description: t("Create, change and drop logins.") },
  { name: "ALTER ANY CONNECTION", description: t("End other sessions.") },
  { name: "ALTER TRACE", description: t("Run traces and Extended Events sessions.") },
  { name: "ADMINISTER BULK OPERATIONS", description: t("Run BULK INSERT.") },
  { name: "SHUTDOWN", description: t("Shut the server down.") },
  { name: "CONTROL SERVER", description: t("Everything a sysadmin can do, as a permission.") },
];

export interface MsCatalog {
  serverRoles: { name: string; fixed: boolean }[];
  /** Databases this connection can open, with the roles in each. */
  databases: { name: string; roles: string[] }[];
  current: string;
  /** The server only accepts Windows sign-in, so SQL logins can't connect. */
  windowsOnly: boolean;
}

export interface MsDatabaseUser {
  database: string;
  user: string;
  roles: string[];
}

export interface MsLoginDetails {
  name: string;
  kind: LoginKind;
  disabled: boolean;
  checkPolicy: boolean;
  checkExpiration: boolean;
  locked: boolean;
  expired: boolean;
  mustChange: boolean;
  defaultDatabase: string;
  /** Null when only a sysadmin could tell. */
  hasPassword: boolean | null;
  memberOf: string[];
  permissions: string[];
  /** Permissions explicitly denied; kept as they are. */
  denied: string[];
  databases: MsDatabaseUser[];
}

export interface MsDatabaseRow {
  key: string;
  database: string;
  user: string;
  roles: string[];
  /** As it is on the server; null for a new mapping. */
  original: MsDatabaseUser | null;
  removed: boolean;
  /** Permissions on schemas and objects, once they've been loaded. */
  objects: MsObjectGrant[] | null;
}

/** The permissions the editor shows, per kind of object. */
export const OBJECT_PERMISSIONS = ["SELECT", "INSERT", "UPDATE", "DELETE", "EXECUTE"] as const;
export type ObjectPermission = (typeof OBJECT_PERMISSIONS)[number];

export type MsObjectKind = "schema" | "table" | "view" | "procedure" | "function" | "table function";

/** Which permissions apply to each kind. */
export const PERMISSIONS_FOR: Record<MsObjectKind, ObjectPermission[]> = {
  schema: ["SELECT", "INSERT", "UPDATE", "DELETE", "EXECUTE"],
  table: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  view: ["SELECT", "INSERT", "UPDATE", "DELETE"],
  procedure: ["EXECUTE"],
  function: ["EXECUTE"],
  "table function": ["SELECT"],
};

/** G: granted, W: granted with grant option, D: denied. */
export type GrantState = "G" | "W" | "D";

export interface MsObjectGrant {
  key: string;
  kind: MsObjectKind;
  schema: string;
  /** Empty for a schema. */
  name: string;
  /** The editor's permissions as they should be. */
  perms: Partial<Record<ObjectPermission, GrantState>>;
  original: Partial<Record<ObjectPermission, GrantState>>;
  /** Other permissions held here (ALTER, CONTROL, column grants…), kept as they are. */
  other: string[];
}

const OBJECT_KIND: Record<string, MsObjectKind> = { U: "table", V: "view", P: "procedure", FN: "function", IF: "table function", TF: "table function" };

/** SCHEMA::[s] or OBJECT::[s].[o], for GRANT / DENY / REVOKE. */
export function securable(x: { kind: MsObjectKind; schema: string; name: string }): string {
  return x.kind === "schema" ? `SCHEMA::${qi(x.schema)}` : `OBJECT::${qi(x.schema)}.${qi(x.name)}`;
}

export interface MsLoginDesign {
  original: MsLoginDetails | null;
  kind: LoginKind;
  name: string;
  /** Null keeps the current password. */
  password: string | null;
  disabled: boolean;
  checkPolicy: boolean;
  checkExpiration: boolean;
  mustChange: boolean;
  unlock: boolean;
  defaultDatabase: string;
  memberOf: string[];
  permissions: string[];
  databases: MsDatabaseRow[];
}

const KIND_OF: Record<string, LoginKind> = { S: "sql", U: "windows", G: "group", R: "role" };
const KIND_LABEL: Record<LoginKind, string> = { sql: t("SQL login"), windows: t("Windows login"), group: t("Windows group"), role: t("Server role") };

/**
 * Built in: ##MS_…## certificate logins, fixed roles, public, and Windows' own accounts
 * (NT SERVICE\…, NT AUTHORITY\…, spelled NT-AUTORITÄT\… and so on in other languages).
 */
export function isSystem(name: string, fixedRole: boolean): boolean {
  return fixedRole || name === "public" || /^##.*##$/.test(name) || /^NT[ -][^\\]+\\/i.test(name);
}

/** Runs `sql` inside another database without switching this connection. */
function inDatabase(database: string, sql: string): string {
  return `EXEC ${qi(database)}.sys.sp_executesql ${lit(sql)}`;
}

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------

export function mssqlAccounts() {
  const ROLES_OF = (who: string) =>
    joined(`SELECT CHAR(10) + r.name FROM sys.server_role_members m JOIN sys.server_principals r ON r.principal_id = m.role_principal_id
      WHERE m.member_principal_id = ${who} ORDER BY r.name`);

  /** Accessible, online databases. */
  async function databaseNames(r: Runner): Promise<string[]> {
    const rows = await r.rows("SELECT name FROM sys.databases WHERE state = 0 AND HAS_DBACCESS(name) = 1 ORDER BY name");
    return rows.map((row) => row.name ?? "");
  }

  async function list(r: Runner): Promise<AccountSummary[]> {
    const [logins, current, names] = await Promise.all([
      r.rows(
        `SELECT p.name, p.type, p.is_disabled, p.is_fixed_role, CONVERT(varchar(200), p.sid, 1) AS sid,
           CAST(LOGINPROPERTY(p.name, 'IsLocked') AS int) AS locked,
           CAST(LOGINPROPERTY(p.name, 'IsExpired') AS int) AS expired,
           CASE WHEN p.type = 'S' AND IS_SRVROLEMEMBER('sysadmin') = 1
             THEN CASE WHEN LOGINPROPERTY(p.name, 'PasswordHash') IS NULL THEN 0 ELSE 1 END END AS haspw,
           ${ROLES_OF("p.principal_id")} AS roles
         FROM sys.server_principals p WHERE p.type IN ('S', 'U', 'G', 'R') ORDER BY p.name`,
      ),
      r.value("SELECT SUSER_SNAME()"),
      databaseNames(r),
    ]);
    // Which databases each login has a user in, by the login's security id.
    const mapped = new Map<string, string[]>();
    await Promise.all(
      names.map(async (db) => {
        const users = await r
          .rows(
            "SELECT CONVERT(varchar(200), sid, 1) AS sid FROM sys.database_principals WHERE type IN ('S', 'U', 'G') AND sid IS NOT NULL AND sid <> 0x00",
            db,
          )
          .catch(() => []);
        for (const u of users) mapped.set(u.sid ?? "", [...(mapped.get(u.sid ?? "") ?? []), db]);
      }),
    );
    return logins.map((row): AccountSummary => {
      const name = row.name ?? "";
      const kind = KIND_OF[(row.type ?? "").trim()] ?? "sql";
      const roles = lines(row.roles);
      const databases = kind === "role" ? [] : (mapped.get(row.sid ?? "") ?? []).sort();
      return {
        id: name,
        name,
        host: null,
        kind: kind === "role" ? "role" : "user",
        // A disabled login is still a login; "disabled" shows in its summary.
        canLogin: kind !== "role",
        locked: bool(row.locked),
        passwordExpired: bool(row.expired),
        hasPassword: kind === "sql" && row.haspw != null ? bool(row.haspw) : null,
        plugin: kind === "role" ? null : KIND_LABEL[kind],
        superuser: roles.includes("sysadmin"),
        system: isSystem(name, bool(row.is_fixed_role)),
        summary: [kind === "role" ? KIND_LABEL.role : KIND_LABEL[kind], bool(row.is_disabled) && "disabled", roles.join(", ")]
          .filter(Boolean)
          .join(" · "),
        databases,
        memberOf: roles,
        you: name.toLowerCase() === (current ?? "").toLowerCase(),
      };
    });
  }

  async function catalog(r: Runner): Promise<MsCatalog> {
    const [roles, names, info] = await Promise.all([
      r.rows("SELECT name, is_fixed_role FROM sys.server_principals WHERE type = 'R' AND name <> 'public' ORDER BY is_fixed_role DESC, name"),
      databaseNames(r),
      r.rows("SELECT SUSER_SNAME() AS me, CAST(SERVERPROPERTY('IsIntegratedSecurityOnly') AS int) AS winonly"),
    ]);
    const databases = await Promise.all(
      names.map(async (name) => {
        const rows = await r
          .rows("SELECT name FROM sys.database_principals WHERE type = 'R' AND name <> 'public' ORDER BY is_fixed_role DESC, name", name)
          .catch(() => [] as Record<string, string | null>[]);
        return { name, roles: rows.map((x) => x.name ?? "") };
      }),
    );
    return {
      serverRoles: roles.map((x) => ({ name: x.name ?? "", fixed: bool(x.is_fixed_role) })),
      databases,
      current: info[0]?.me ?? "",
      windowsOnly: bool(info[0]?.winonly),
    };
  }

  async function details(r: Runner, name: string): Promise<MsLoginDetails> {
    const who = `(SELECT principal_id FROM sys.server_principals WHERE name = ${lit(name)})`;
    const [rows, perms, names] = await Promise.all([
      r.rows(
        `SELECT p.type, p.is_disabled, p.default_database_name AS defdb, l.is_policy_checked AS policy, l.is_expiration_checked AS expiration,
           CAST(LOGINPROPERTY(p.name, 'IsLocked') AS int) AS locked,
           CAST(LOGINPROPERTY(p.name, 'IsExpired') AS int) AS expired,
           CAST(LOGINPROPERTY(p.name, 'IsMustChange') AS int) AS mustchange,
           CASE WHEN p.type = 'S' AND IS_SRVROLEMEMBER('sysadmin') = 1
             THEN CASE WHEN LOGINPROPERTY(p.name, 'PasswordHash') IS NULL THEN 0 ELSE 1 END END AS haspw,
           ${ROLES_OF("p.principal_id")} AS roles
         FROM sys.server_principals p LEFT JOIN sys.sql_logins l ON l.principal_id = p.principal_id
         WHERE p.name = ${lit(name)}`,
      ),
      r.rows(`SELECT permission_name AS p, state FROM sys.server_permissions WHERE class = 100 AND grantee_principal_id = ${who}`),
      databaseNames(r),
    ]);
    const row = rows[0];
    if (!row) throw new Error(t("The login “{0}” doesn't exist any more.", name));
    const kind = KIND_OF[(row.type ?? "").trim()] ?? "sql";
    const databases: MsDatabaseUser[] = [];
    if (kind !== "role") {
      const found = await Promise.all(
        names.map(async (db) => {
          const users = await r
            .rows(
              `SELECT u.name, ${joined(`SELECT CHAR(10) + rl.name FROM sys.database_role_members m JOIN sys.database_principals rl ON rl.principal_id = m.role_principal_id
                 WHERE m.member_principal_id = u.principal_id ORDER BY rl.name`)} AS roles
               FROM sys.database_principals u WHERE u.sid = (SELECT sid FROM master.sys.server_principals WHERE name = ${lit(name)})`,
              db,
            )
            .catch(() => [] as Record<string, string | null>[]);
          return users[0] ? { database: db, user: users[0].name ?? "", roles: lines(users[0].roles) } : null;
        }),
      );
      for (const f of found) if (f) databases.push(f);
    }
    const state = (s: string | null) => (s ?? "").trim();
    return {
      name,
      kind,
      disabled: bool(row.is_disabled),
      checkPolicy: bool(row.policy),
      checkExpiration: bool(row.expiration),
      locked: bool(row.locked),
      expired: bool(row.expired),
      mustChange: bool(row.mustchange),
      defaultDatabase: row.defdb ?? "master",
      hasPassword: kind === "sql" && row.haspw != null ? bool(row.haspw) : null,
      memberOf: lines(row.roles),
      permissions: perms.filter((x) => state(x.state) === "G" || state(x.state) === "W").map((x) => x.p ?? ""),
      denied: perms.filter((x) => state(x.state) === "D").map((x) => x.p ?? ""),
      databases,
    };
  }

  function design(d: MsLoginDetails | null, kind: LoginKind = "sql"): MsLoginDesign {
    const rows = (d?.databases ?? []).map(
      (u): MsDatabaseRow => ({
        key: newKey(),
        database: u.database,
        user: u.user,
        roles: [...u.roles],
        original: u,
        removed: false,
        objects: null,
      }),
    );
    if (!d) {
      return {
        original: null,
        kind,
        name: "",
        password: kind === "sql" ? "" : null,
        disabled: false,
        checkPolicy: true,
        checkExpiration: false,
        mustChange: false,
        unlock: false,
        defaultDatabase: "master",
        memberOf: [],
        // Every new login gets CONNECT SQL from the server.
        permissions: kind === "role" ? [] : ["CONNECT SQL"],
        databases: [],
      };
    }
    return {
      original: d,
      kind: d.kind,
      name: d.name,
      password: null,
      disabled: d.disabled,
      checkPolicy: d.checkPolicy,
      checkExpiration: d.checkExpiration,
      mustChange: d.mustChange,
      unlock: false,
      defaultDatabase: d.defaultDatabase,
      memberOf: [...d.memberOf],
      permissions: [...d.permissions],
      databases: rows,
    };
  }

  /** A new database user for the login, named like it (without the domain for Windows accounts). */
  function newDatabaseRow(dz: MsLoginDesign, database: string): MsDatabaseRow {
    const base = dz.name.trim();
    return { key: newKey(), database, user: base, roles: ["db_datareader"], original: null, removed: false, objects: null };
  }

  /**
   * Schemas, tables, views, procedures and functions in one database, with what
   * `user` may do on each. `user` is null for a user that doesn't exist yet.
   */
  async function objects(r: Runner, database: string, user: string | null): Promise<MsObjectGrant[]> {
    const who = user == null ? "NULL" : `USER_ID(${lit(user)})`;
    const [schemas, objs, perms] = await Promise.all([
      r.rows(
        "SELECT name FROM sys.schemas WHERE schema_id < 16384 AND name NOT IN ('sys', 'INFORMATION_SCHEMA', 'guest') ORDER BY name",
        database,
      ),
      r.rows(
        `SELECT SCHEMA_NAME(o.schema_id) AS sch, o.name, RTRIM(o.type) AS type FROM sys.objects o
         WHERE o.type IN ('U', 'V', 'P', 'FN', 'IF', 'TF') AND o.is_ms_shipped = 0 ORDER BY 1, 2`,
        database,
      ),
      r.rows(
        `SELECT p.class, CASE p.class WHEN 3 THEN SCHEMA_NAME(p.major_id) ELSE OBJECT_SCHEMA_NAME(p.major_id) END AS sch,
           CASE p.class WHEN 1 THEN OBJECT_NAME(p.major_id) ELSE N'' END AS name,
           p.minor_id AS col, p.permission_name AS perm, p.state
         FROM sys.database_permissions p WHERE p.grantee_principal_id = ${who} AND p.class IN (1, 3)`,
        database,
      ),
    ]);
    const items: MsObjectGrant[] = [
      ...schemas.map((s): MsObjectGrant => ({ key: newKey(), kind: "schema", schema: s.name ?? "", name: "", perms: {}, original: {}, other: [] })),
      ...objs.map(
        (o): MsObjectGrant => ({
          key: newKey(),
          kind: OBJECT_KIND[o.type ?? ""] ?? "table",
          schema: o.sch ?? "",
          name: o.name ?? "",
          perms: {},
          original: {},
          other: [],
        }),
      ),
    ];
    const byName = new Map(items.map((x) => [`${x.schema}\u0001${x.name}`, x]));
    for (const p of perms) {
      const item = byName.get(`${p.sch ?? ""}\u0001${p.name ?? ""}`);
      if (!item) continue;
      const perm = (p.perm ?? "") as ObjectPermission;
      const state = (p.state ?? "").trim() as GrantState;
      const shown = (PERMISSIONS_FOR[item.kind] as string[]).includes(perm) && Number(p.col ?? 0) === 0;
      if (shown && (state === "G" || state === "W" || state === "D")) {
        item.perms[perm] = state;
        item.original[perm] = state;
      } else {
        const label = `${state === "D" ? "DENY " : ""}${p.perm}${Number(p.col ?? 0) ? t(" on columns") : ""}`;
        if (!item.other.includes(label)) item.other.push(label);
      }
    }
    return items;
  }

  /** GRANT / DENY / REVOKE statements that turn `original` into `perms`, for one database user. */
  function objectStatements(x: MsObjectGrant, user: string): string[] {
    const out: string[] = [];
    const on = securable(x);
    for (const perm of PERMISSIONS_FOR[x.kind]) {
      const before = x.original[perm];
      const after = x.perms[perm];
      const same = before === after || (after === "G" && before === "W");
      if (same) continue;
      // A permission that could be passed on (WITH GRANT OPTION) is taken back with CASCADE.
      const cascade = before === "W" ? " CASCADE" : "";
      if (!after) out.push(`REVOKE ${perm} ON ${on} FROM ${user}${cascade}`);
      else if (after === "D") out.push(`DENY ${perm} ON ${on} TO ${user}${cascade}`);
      else out.push(`GRANT ${perm} ON ${on} TO ${user}`);
    }
    return out;
  }

  function validate(dz: MsLoginDesign): string[] {
    const problems: string[] = [];
    const name = dz.name.trim();
    if (!name) problems.push(dz.kind === "role" ? t("Give the role a name.") : t("Give the login a name."));
    else if (name.length > 128) problems.push(t("Names can be at most 128 characters long."));
    if ((dz.kind === "windows" || dz.kind === "group") && name && !name.includes("\\") && !dz.original) {
      problems.push(t("Windows accounts are written DOMAIN\\name, e.g. CONTOSO\\anna or the computer's name for a local account."));
    }
    if (dz.kind === "sql" && !dz.original && !dz.password) problems.push(t("Give the login a password."));
    if (dz.kind === "sql" && dz.checkExpiration && !dz.checkPolicy) problems.push(t("Password expiry needs the Windows password policy."));
    if (dz.kind === "sql" && dz.mustChange && !(dz.checkPolicy && dz.checkExpiration)) {
      problems.push(t("“Must change password” needs the password policy and expiry."));
    }
    if (dz.kind === "sql" && dz.mustChange && !dz.original?.mustChange && !dz.password) {
      problems.push(t("“Must change password” is set together with a new password."));
    }
    for (const row of dz.databases) {
      if (!row.removed && !row.user.trim()) problems.push(t("Give the user in {0} a name.", row.database));
    }
    return problems;
  }

  /**
   * The login as SQL, for the SQL button. Passwords can't be read back.
   * `grants`: permissions on schemas and objects, by database, where they were loaded.
   */
  function script(d: MsLoginDetails, grants: Record<string, MsObjectGrant[]> = {}): string {
    const out: string[] = [];
    const login = qi(d.name);
    if (d.kind === "role") {
      out.push(`CREATE SERVER ROLE ${login}`);
    } else if (d.kind === "sql") {
      const opts = [
        `PASSWORD = N'${MASK}'`,
        `DEFAULT_DATABASE = ${qi(d.defaultDatabase)}`,
        `CHECK_POLICY = ${d.checkPolicy ? "ON" : "OFF"}`,
        `CHECK_EXPIRATION = ${d.checkExpiration ? "ON" : "OFF"}`,
      ];
      out.push(`-- The password can't be read back.\nCREATE LOGIN ${login} WITH ${opts.join(", ")}`);
    } else {
      out.push(`CREATE LOGIN ${login} FROM WINDOWS WITH DEFAULT_DATABASE = ${qi(d.defaultDatabase)}`);
    }
    if (d.disabled) out.push(`ALTER LOGIN ${login} DISABLE`);
    for (const r of d.memberOf) out.push(`ALTER SERVER ROLE ${qi(r)} ADD MEMBER ${login}`);
    for (const p of d.permissions) if (p !== "CONNECT SQL") out.push(`GRANT ${p} TO ${login}`);
    for (const p of d.denied) out.push(`DENY ${p} TO ${login}`);
    for (const u of d.databases) {
      out.push(`USE ${qi(u.database)}`);
      if (u.user !== "dbo") out.push(`CREATE USER ${qi(u.user)} FOR LOGIN ${login}`);
      for (const r of u.roles) out.push(`ALTER ROLE ${qi(r)} ADD MEMBER ${qi(u.user)}`);
      for (const x of grants[u.database] ?? []) {
        for (const perm of PERMISSIONS_FOR[x.kind]) {
          const state = x.original[perm];
          if (state === "D") out.push(`DENY ${perm} ON ${securable(x)} TO ${qi(u.user)}`);
          else if (state) out.push(`GRANT ${perm} ON ${securable(x)} TO ${qi(u.user)}${state === "W" ? " WITH GRANT OPTION" : ""}`);
        }
      }
    }
    return out.map((s) => `${s};`).join("\n\n");
  }

  function plan(dz: MsLoginDesign, cat: MsCatalog): Plan {
    const p = emptyPlan();
    // Logins, server roles and users can all be created and changed inside a transaction.
    p.transactional = true;
    const shown: string[] = [];
    const push = (sql: string, display = sql) => {
      p.statements.push(sql);
      shown.push(display);
    };
    const o = dz.original;
    const name = dz.name.trim();
    const login = qi(name);
    const sql = dz.kind === "sql";

    if (dz.kind === "role") {
      if (!o) push(`CREATE SERVER ROLE ${login}`);
      else if (name !== o.name) push(`ALTER SERVER ROLE ${qi(o.name)} WITH NAME = ${login}`);
    } else if (!o) {
      if (sql) {
        const opts = (pw: string) =>
          [
            `PASSWORD = ${pw}${dz.mustChange ? " MUST_CHANGE" : ""}`,
            `DEFAULT_DATABASE = ${qi(dz.defaultDatabase)}`,
            `CHECK_POLICY = ${dz.checkPolicy ? "ON" : "OFF"}`,
            `CHECK_EXPIRATION = ${dz.checkExpiration ? "ON" : "OFF"}`,
          ].join(", ");
        push(`CREATE LOGIN ${login} WITH ${opts(lit(dz.password ?? ""))}`, `CREATE LOGIN ${login} WITH ${opts(`N'${MASK}'`)}`);
      } else {
        push(`CREATE LOGIN ${login} FROM WINDOWS WITH DEFAULT_DATABASE = ${qi(dz.defaultDatabase)}`);
      }
      if (dz.disabled) push(`ALTER LOGIN ${login} DISABLE`);
    } else {
      if (name !== o.name) push(`ALTER LOGIN ${qi(o.name)} WITH NAME = ${login}`);
      if (sql) {
        // The policy goes first: a new password is checked against it, and MUST_CHANGE needs it on.
        const policy: string[] = [];
        if (dz.checkPolicy !== o.checkPolicy) policy.push(`CHECK_POLICY = ${dz.checkPolicy ? "ON" : "OFF"}`);
        if (dz.checkExpiration !== o.checkExpiration) policy.push(`CHECK_EXPIRATION = ${dz.checkExpiration ? "ON" : "OFF"}`);
        if (policy.length) push(`ALTER LOGIN ${login} WITH ${policy.join(", ")}`);
        if (dz.password) {
          const tail = `${dz.mustChange && !o.mustChange ? " MUST_CHANGE" : ""}${dz.unlock ? " UNLOCK" : ""}`;
          push(`ALTER LOGIN ${login} WITH PASSWORD = ${lit(dz.password)}${tail}`, `ALTER LOGIN ${login} WITH PASSWORD = N'${MASK}'${tail}`);
        } else if (dz.unlock && dz.checkPolicy) {
          // Without a new password, turning the policy off and on again unlocks the login.
          push(`ALTER LOGIN ${login} WITH CHECK_POLICY = OFF`);
          push(`ALTER LOGIN ${login} WITH CHECK_POLICY = ON`);
        }
      }
      if (dz.defaultDatabase !== o.defaultDatabase) push(`ALTER LOGIN ${login} WITH DEFAULT_DATABASE = ${qi(dz.defaultDatabase)}`);
      if (dz.disabled !== o.disabled) push(`ALTER LOGIN ${login} ${dz.disabled ? "DISABLE" : "ENABLE"}`);
    }

    const before = o?.memberOf ?? [];
    for (const r of before) if (!dz.memberOf.includes(r)) push(`ALTER SERVER ROLE ${qi(r)} DROP MEMBER ${login}`);
    for (const r of dz.memberOf) if (!before.includes(r)) push(`ALTER SERVER ROLE ${qi(r)} ADD MEMBER ${login}`);

    const granted = o?.permissions ?? (dz.kind === "role" ? [] : ["CONNECT SQL"]);
    for (const x of granted) if (!dz.permissions.includes(x)) push(`REVOKE ${x} FROM ${login}`);
    for (const x of dz.permissions) if (!granted.includes(x)) push(`GRANT ${x} TO ${login}`);

    for (const row of dz.databases) {
      const user = qi(row.user.trim());
      const run = (stmt: string) => push(inDatabase(row.database, stmt));
      const u = row.original;
      if (row.removed) {
        if (u && u.user !== "dbo") run(`DROP USER ${qi(u.user)}`);
        continue;
      }
      if (!u) {
        run(`CREATE USER ${user} FOR LOGIN ${login}`);
        for (const r of row.roles) run(`ALTER ROLE ${qi(r)} ADD MEMBER ${user}`);
      } else {
        if (u.user !== "dbo" && row.user.trim() !== u.user) run(`ALTER USER ${qi(u.user)} WITH NAME = ${user}`);
        for (const r of u.roles) if (!row.roles.includes(r)) run(`ALTER ROLE ${qi(r)} DROP MEMBER ${user}`);
        for (const r of row.roles) if (!u.roles.includes(r)) run(`ALTER ROLE ${qi(r)} ADD MEMBER ${user}`);
      }
      if (u?.user === "dbo") continue;
      for (const x of row.objects ?? []) for (const stmt of objectStatements(x, user)) run(stmt);
    }

    p.display = shown;
    if (dz.memberOf.includes("sysadmin") && !before.includes("sysadmin")) {
      p.warnings.push(t("A sysadmin can do anything on the server: read and change every database, manage every login and run programs on the server."));
    }
    if (dz.memberOf.includes("securityadmin") && !before.includes("securityadmin")) {
      p.warnings.push(t("A securityadmin can grant itself sysadmin, so treat it like one."));
    }
    if (sql && cat.windowsOnly && (!o || dz.password)) {
      p.warnings.push(
        t("This server only accepts Windows sign-in, so SQL logins can't connect yet. Switch it to “SQL Server and Windows Authentication mode” in the server's properties and restart it."),
      );
    }
    if (o && o.name.toLowerCase() === cat.current.toLowerCase() && dz.disabled && !o.disabled) {
      p.warnings.push(t("Atomiq Studio is signed in with this login. Once it's disabled, new connections with it will fail."));
    }
    if (o && o.name.toLowerCase() === cat.current.toLowerCase() && before.includes("sysadmin") && !dz.memberOf.includes("sysadmin")) {
      p.warnings.push(t("Atomiq Studio is signed in with this login. Without sysadmin it may not be able to manage logins any more."));
    }
    if (dz.databases.some((r) => r.removed && r.original)) {
      p.warnings.push(t("Removing a database user fails if it owns a schema or other objects there; hand them to another user first."));
    }
    return p;
  }

  /**
   * Deleting a login leaves its database users behind as orphans, so they're
   * dropped first, in every database it was mapped into.
   */
  function dropStatements(a: AccountSummary): string[] {
    if (a.kind === "role") return [`DROP SERVER ROLE ${qi(a.name)}`];
    const users = a.databases.map((db) =>
      inDatabase(
        db,
        `DECLARE @u sysname = (SELECT name FROM sys.database_principals WHERE sid = SUSER_SID(${lit(a.name)}) AND name <> N'dbo');
DECLARE @drop nvarchar(max) = N'DROP USER ' + QUOTENAME(@u);
IF @drop IS NOT NULL EXEC(@drop)`,
      ),
    );
    return [...users, `DROP LOGIN ${qi(a.name)}`];
  }

  const api: AccountsApi = {
    family: "mssql",
    list,
    dropStatements,
  };

  return { ...api, catalog, details, design, newDatabaseRow, objects, objectStatements, validate, plan, script };
}

export type MssqlAccounts = ReturnType<typeof mssqlAccounts>;
