import { emptyPlan, newKey } from "../dialects/common";
import type { Plan, Runner } from "../dialects/types";
import { quoteIdent, quoteString } from "../sql";
import { MASK, summarizeList, type AccountSummary, type AccountsApi } from "./types";
import { t } from "../i18n";

const q = (name: string) => quoteIdent(name, "mysql");
const lit = (value: string) => quoteString(value, "mysql");
const num = (v: string | null | undefined) => (v == null || v === "" ? 0 : Number(v) || 0);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PrivilegeInfo {
  /** As written in GRANT, e.g. "CREATE TEMPORARY TABLES". */
  name: string;
  context: string;
  description: string;
}

/** A role that can be granted. MariaDB roles have no host. */
export interface RoleRef {
  name: string;
  host: string | null;
}

export interface Limits {
  queries: number;
  updates: number;
  connections: number;
  userConnections: number;
}

export interface MyCatalog {
  maria: boolean;
  /** Every privilege the server knows, except USAGE, PROXY and GRANT OPTION. */
  privileges: PrivilegeInfo[];
  /** The ones that also work on a single database. */
  databaseLevel: string[];
  /** The ones that also work on a single table. */
  tableLevel: string[];
  roles: RoleRef[];
  databases: string[];
  current: { name: string; host: string };
}

export interface PrivilegeSet {
  privileges: string[];
  grantOption: boolean;
}

/** Privileges on one database, or on several through a pattern like `app\_%`. */
export interface DatabaseGrant extends PrivilegeSet {
  key: string;
  /** As the server stores it: `_` and `%` are wildcards unless escaped. */
  pattern: string;
  original: PrivilegeSet | null;
}

/** Privileges on a single table (can be added and changed), some columns or a routine (can be removed). */
export interface ObjectGrant {
  key: string;
  kind: "table" | "column" | "routine";
  database: string;
  name: string;
  routineType?: string;
  /** Table and routine privileges. */
  privileges: string[];
  /** Column privileges: which columns each privilege covers. */
  columns: { privilege: string; columns: string[] }[];
  grantOption: boolean;
  /** As on the server; null for a table grant added here. */
  original: PrivilegeSet | null;
  removed: boolean;
}

export interface MyAccountDetails {
  name: string;
  host: string;
  kind: "user" | "role";
  plugin: string | null;
  hasPassword: boolean;
  /** Signs in more than one way, e.g. a password or Windows (MariaDB "OR"). */
  multiAuth: boolean;
  locked: boolean;
  passwordExpired: boolean;
  /** NONE, SSL, X509, or SPECIFIED for detailed certificate rules. */
  ssl: string;
  limits: Limits;
  global: PrivilegeSet;
  databases: { pattern: string; privileges: string[]; grantOption: boolean }[];
  objects: ObjectGrant[];
  roles: RoleRef[];
  defaultRole: RoleRef | null;
  /** SHOW CREATE USER and SHOW GRANTS, as the server writes them. */
  sql: string;
}

export interface MyAccountDesign {
  original: MyAccountDetails | null;
  kind: "user" | "role";
  name: string;
  host: string;
  /** Null keeps the current password. */
  password: string | null;
  locked: boolean;
  expirePassword: boolean;
  ssl: string;
  limits: Limits;
  global: PrivilegeSet;
  databases: DatabaseGrant[];
  objects: ObjectGrant[];
  roles: RoleRef[];
  defaultRole: RoleRef | null;
}

// ---------------------------------------------------------------------------
// Names and patterns
// ---------------------------------------------------------------------------

/** Privileges that make sense on a whole database (`db.*`). */
const DATABASE_LEVEL = [
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
  "CREATE",
  "DROP",
  "REFERENCES",
  "INDEX",
  "ALTER",
  "CREATE TEMPORARY TABLES",
  "LOCK TABLES",
  "EXECUTE",
  "CREATE VIEW",
  "SHOW VIEW",
  "CREATE ROUTINE",
  "ALTER ROUTINE",
  "EVENT",
  "TRIGGER",
  "DELETE HISTORY",
  "SHOW CREATE ROUTINE",
];

/** Privileges that make sense on a single table. */
const TABLE_LEVEL = [
  "SELECT",
  "INSERT",
  "UPDATE",
  "DELETE",
  "CREATE",
  "DROP",
  "REFERENCES",
  "INDEX",
  "ALTER",
  "CREATE VIEW",
  "SHOW VIEW",
  "TRIGGER",
  "DELETE HISTORY",
];

/** How the checkboxes are grouped. Anything not listed is administration. */
export const PRIVILEGE_GROUPS: { id: string; label: string; privileges: string[] }[] = [
  { id: "data", label: t("Data"), privileges: ["SELECT", "INSERT", "UPDATE", "DELETE", "DELETE HISTORY", "FILE"] },
  {
    id: "structure",
    label: t("Structure"),
    privileges: [
      "CREATE",
      "ALTER",
      "INDEX",
      "DROP",
      "REFERENCES",
      "CREATE TEMPORARY TABLES",
      "CREATE VIEW",
      "SHOW VIEW",
      "CREATE ROUTINE",
      "ALTER ROUTINE",
      "EXECUTE",
      "SHOW CREATE ROUTINE",
      "EVENT",
      "TRIGGER",
      "LOCK TABLES",
      "CREATE TABLESPACE",
    ],
  },
];

/** Presets for a database's privileges. */
export const DATABASE_PRESETS: { id: string; label: string; privileges: string[] }[] = [
  { id: "read", label: t("Read only"), privileges: ["SELECT", "SHOW VIEW", "EXECUTE"] },
  { id: "write", label: t("Read and write"), privileges: ["SELECT", "SHOW VIEW", "EXECUTE", "INSERT", "UPDATE", "DELETE", "LOCK TABLES", "CREATE TEMPORARY TABLES"] },
];

const SYSTEM_ACCOUNTS = new Set(["mariadb.sys", "mysql.sys", "mysql.session", "mysql.infoschema", "PUBLIC"]);

/** Reads a stored database pattern: `my\_db` is the database my_db. */
export function readPattern(pattern: string): { name: string; wildcard: boolean } {
  let name = "";
  let wildcard = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "\\" && i + 1 < pattern.length) {
      name += pattern[++i];
    } else {
      if (ch === "%" || ch === "_") wildcard = true;
      name += ch;
    }
  }
  return { name, wildcard };
}

/** The pattern that matches exactly one database. */
export function patternFor(database: string): string {
  return database.replace(/([\\_%])/g, "\\$1");
}

/** `'user'@'host'` as it appears in information_schema. */
function grantee(name: string, host: string): string {
  return `'${name}'@'${host}'`;
}

function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}

/** "root@localhost" → name and host. */
function splitAccount(text: string | null): { name: string; host: string } {
  const value = text ?? "";
  const at = value.lastIndexOf("@");
  return at < 0 ? { name: value, host: "" } : { name: value.slice(0, at), host: value.slice(at + 1) };
}

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------

export function mysqlAccounts(engine: "mariadb" | "mysql") {
  const maria = engine === "mariadb";

  /** An account in a statement. MariaDB roles are plain names. */
  function accountSql(name: string, host: string, kind: "user" | "role"): string {
    if (kind === "role" && maria) return q(name);
    return `${lit(name)}@${lit(host)}`;
  }

  function roleSql(r: RoleRef): string {
    return maria ? q(r.name) : `${lit(r.name)}@${lit(r.host ?? "%")}`;
  }

  async function privilegeCatalog(r: Runner): Promise<PrivilegeInfo[]> {
    const rows = await r.rows("SHOW PRIVILEGES");
    return rows
      .map((row) => ({
        name: (row.Privilege ?? "").toUpperCase(),
        context: row.Context ?? "",
        description: row.Comment ?? "",
      }))
      .filter((p) => p.name && !["USAGE", "PROXY", "GRANT OPTION"].includes(p.name));
  }

  async function lockedAccounts(r: Runner): Promise<Set<string>> {
    if (!maria) return new Set();
    try {
      // MariaDB 10.4+ keeps the lock in the JSON of mysql.global_priv.
      const rows = await r.rows("SELECT User AS u, Host AS h, JSON_VALUE(Priv, '$.account_locked') AS locked FROM mysql.global_priv");
      return new Set(rows.filter((row) => row.locked === "1" || row.locked === "true").map((row) => grantee(row.u ?? "", row.h ?? "")));
    } catch {
      return new Set();
    }
  }

  /** Which roles each account has: grantee → roles. */
  async function roleEdges(r: Runner): Promise<Map<string, RoleRef[]>> {
    const map = new Map<string, RoleRef[]>();
    try {
      if (maria) {
        for (const row of await r.rows("SELECT User AS u, Host AS h, Role AS role FROM mysql.roles_mapping")) {
          const key = grantee(row.u ?? "", row.h ?? "");
          map.set(key, [...(map.get(key) ?? []), { name: row.role ?? "", host: null }]);
        }
      } else {
        for (const row of await r.rows("SELECT FROM_USER AS fu, FROM_HOST AS fh, TO_USER AS tu, TO_HOST AS th FROM mysql.role_edges")) {
          const key = grantee(row.tu ?? "", row.th ?? "");
          map.set(key, [...(map.get(key) ?? []), { name: row.fu ?? "", host: row.fh ?? "%" }]);
        }
      }
    } catch {
      // Older servers have no roles.
    }
    return map;
  }

  function isRole(row: Record<string, string | null>, grantedAsRole: Set<string>): boolean {
    if (maria) return row.is_role === "Y";
    // MySQL roles are accounts made by CREATE ROLE: locked, expired, no password.
    if (grantedAsRole.has(grantee(row.User ?? "", row.Host ?? ""))) return true;
    return row.account_locked === "Y" && row.password_expired === "Y" && !row.authentication_string;
  }

  async function list(r: Runner): Promise<AccountSummary[]> {
    const [users, globalRows, dbRows, edges, current, catalog, locked] = await Promise.all([
      r.rows("SELECT * FROM mysql.user"),
      r.rows("SELECT GRANTEE AS g, PRIVILEGE_TYPE AS p FROM information_schema.USER_PRIVILEGES"),
      r.rows("SELECT GRANTEE AS g, TABLE_SCHEMA AS db FROM information_schema.SCHEMA_PRIVILEGES GROUP BY GRANTEE, TABLE_SCHEMA"),
      roleEdges(r),
      r.value("SELECT CURRENT_USER()"),
      privilegeCatalog(r),
      lockedAccounts(r),
    ]);
    const me = splitAccount(current);
    const all = catalog.map((p) => p.name);
    const grantedAsRole = new Set<string>();
    for (const roles of edges.values()) for (const role of roles) grantedAsRole.add(grantee(role.name, role.host ?? ""));

    return users.map((row): AccountSummary => {
      const name = row.User ?? "";
      const host = row.Host ?? "";
      const key = grantee(name, host);
      const role = isRole(row, grantedAsRole);
      const privileges = globalRows.filter((g) => g.g === key && g.p !== "USAGE").map((g) => g.p ?? "");
      const superuser = all.length > 0 && all.every((p) => privileges.includes(p));
      const isLocked = maria ? locked.has(key) : row.account_locked === "Y";
      return {
        id: key,
        name,
        host: role && maria ? null : host,
        kind: role ? "role" : "user",
        canLogin: !role && !isLocked,
        locked: isLocked,
        passwordExpired: row.password_expired === "Y",
        hasPassword: !!(row.authentication_string || row.Password),
        plugin: row.plugin || null,
        superuser,
        system: SYSTEM_ACCOUNTS.has(name),
        summary: superuser ? t("All privileges") : summarizeList(privileges),
        databases: dbRows.filter((d) => d.g === key).map((d) => readPattern(d.db ?? "").name),
        memberOf: (edges.get(key) ?? []).map((x) => x.name),
        you: name === me.name && host === me.host,
      };
    });
  }

  async function catalog(r: Runner): Promise<MyCatalog> {
    const [privileges, current, databases, roleRows] = await Promise.all([
      privilegeCatalog(r),
      r.value("SELECT CURRENT_USER()"),
      r.rows("SELECT SCHEMA_NAME AS name FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME"),
      (maria
        ? r.rows("SELECT User AS name, NULL AS host FROM mysql.user WHERE is_role = 'Y' AND User <> 'PUBLIC' ORDER BY User")
        : r.rows(
            `SELECT User AS name, Host AS host FROM mysql.user
             WHERE account_locked = 'Y' AND password_expired = 'Y' AND authentication_string = ''
             UNION SELECT FROM_USER, FROM_HOST FROM mysql.role_edges ORDER BY 1, 2`,
          )
      ).catch(() => [] as Record<string, string | null>[]),
    ]);
    const known = new Set(privileges.map((p) => p.name));
    return {
      maria,
      privileges,
      databaseLevel: DATABASE_LEVEL.filter((p) => known.has(p)),
      tableLevel: TABLE_LEVEL.filter((p) => known.has(p)),
      roles: roleRows.map((row) => ({ name: row.name ?? "", host: maria ? null : (row.host ?? "%") })),
      databases: databases.map((row) => row.name ?? ""),
      current: splitAccount(current),
    };
  }

  async function details(r: Runner, name: string, host: string, kind: "user" | "role"): Promise<MyAccountDetails> {
    const g = lit(grantee(name, host));
    const who = `User = ${lit(name)} AND Host = ${lit(host)}`;
    const acct = accountSql(name, host, kind);
    const [userRows, globalRows, dbRows, tableRows, columnRows, procRows, edges, defaultRows, locked, createRows, grantRows] =
      await Promise.all([
        r.rows(`SELECT * FROM mysql.user WHERE ${who}`),
        r.rows(`SELECT PRIVILEGE_TYPE AS p, IS_GRANTABLE AS g FROM information_schema.USER_PRIVILEGES WHERE GRANTEE = ${g}`),
        r.rows(`SELECT TABLE_SCHEMA AS db, PRIVILEGE_TYPE AS p, IS_GRANTABLE AS g FROM information_schema.SCHEMA_PRIVILEGES WHERE GRANTEE = ${g}`),
        r.rows(
          `SELECT TABLE_SCHEMA AS db, TABLE_NAME AS t, PRIVILEGE_TYPE AS p, IS_GRANTABLE AS g FROM information_schema.TABLE_PRIVILEGES WHERE GRANTEE = ${g}`,
        ),
        r.rows(`SELECT TABLE_SCHEMA AS db, TABLE_NAME AS t, COLUMN_NAME AS c, PRIVILEGE_TYPE AS p FROM information_schema.COLUMN_PRIVILEGES WHERE GRANTEE = ${g}`),
        r.rows(`SELECT Db AS db, Routine_name AS n, Routine_type AS t, Proc_priv AS p FROM mysql.procs_priv WHERE ${who}`).catch(() => []),
        roleEdges(r),
        maria
          ? Promise.resolve([] as Record<string, string | null>[])
          : r.rows(`SELECT DEFAULT_ROLE_USER AS n, DEFAULT_ROLE_HOST AS h FROM mysql.default_roles WHERE USER = ${lit(name)} AND HOST = ${lit(host)}`).catch(() => []),
        lockedAccounts(r),
        kind === "role" && maria ? Promise.resolve([] as Record<string, string | null>[]) : r.rows(`SHOW CREATE USER ${acct}`).catch(() => []),
        r.rows(`SHOW GRANTS FOR ${acct}`).catch(() => []),
      ]);
    const row = userRows[0];
    if (!row) throw new Error(t("The account {0}@{1} doesn't exist any more.", name, host));

    const createSql = createRows.map((x) => Object.values(x)[0] ?? "");
    const grantSql = grantRows.map((x) => Object.values(x)[0] ?? "");
    const global = globalRows.filter((x) => x.p !== "USAGE");

    const databases = new Map<string, { pattern: string; privileges: string[]; grantOption: boolean }>();
    for (const x of dbRows) {
      const pattern = x.db ?? "";
      const entry = databases.get(pattern) ?? { pattern, privileges: [], grantOption: false };
      entry.privileges.push(x.p ?? "");
      if (x.g === "YES") entry.grantOption = true;
      databases.set(pattern, entry);
    }

    const objects: ObjectGrant[] = [];
    const tables = new Map<string, ObjectGrant>();
    for (const x of tableRows) {
      const key = `${x.db}\u0000${x.t}`;
      let entry = tables.get(key);
      if (!entry) {
        entry = { key: newKey(), kind: "table", database: x.db ?? "", name: x.t ?? "", privileges: [], columns: [], grantOption: false, original: null, removed: false };
        tables.set(key, entry);
        objects.push(entry);
      }
      entry.privileges.push(x.p ?? "");
      if (x.g === "YES") entry.grantOption = true;
    }
    const columnGrants = new Map<string, ObjectGrant>();
    for (const x of columnRows) {
      const key = `${x.db}\u0000${x.t}`;
      let entry = columnGrants.get(key);
      if (!entry) {
        entry = { key: newKey(), kind: "column", database: x.db ?? "", name: x.t ?? "", privileges: [], columns: [], grantOption: false, original: null, removed: false };
        columnGrants.set(key, entry);
        objects.push(entry);
      }
      const privilege = x.p ?? "";
      const slot = entry.columns.find((c) => c.privilege === privilege);
      if (slot) slot.columns.push(x.c ?? "");
      else entry.columns.push({ privilege, columns: [x.c ?? ""] });
    }
    for (const x of procRows) {
      const privileges = (x.p ?? "").split(",").map((p) => p.trim()).filter(Boolean);
      objects.push({
        key: newKey(),
        kind: "routine",
        database: x.db ?? "",
        name: x.n ?? "",
        routineType: (x.t ?? "PROCEDURE").toUpperCase(),
        privileges: privileges.filter((p) => p !== "Grant").map((p) => p.toUpperCase()),
        columns: [],
        grantOption: privileges.includes("Grant"),
        original: null,
        removed: false,
      });
    }
    for (const o of objects) o.original = { privileges: [...o.privileges], grantOption: o.grantOption };

    const roles = edges.get(grantee(name, host)) ?? [];
    let defaultRole: RoleRef | null = null;
    if (maria && row.default_role) defaultRole = { name: row.default_role, host: null };
    if (!maria && defaultRows[0]) defaultRole = { name: defaultRows[0].n ?? "", host: defaultRows[0].h ?? "%" };

    const sslType = (row.ssl_type ?? "").toUpperCase();
    return {
      name,
      host,
      kind,
      plugin: row.plugin || null,
      hasPassword: !!(row.authentication_string || row.Password),
      multiAuth: createSql.some((s) => /\bIDENTIFIED\s+VIA\b.*\bOR\b/i.test(s)),
      locked: maria ? locked.has(grantee(name, host)) : row.account_locked === "Y",
      passwordExpired: row.password_expired === "Y",
      ssl: sslType === "" ? "NONE" : sslType === "ANY" ? "SSL" : sslType,
      limits: {
        queries: num(row.max_questions),
        updates: num(row.max_updates),
        connections: num(row.max_connections),
        userConnections: num(row.max_user_connections),
      },
      global: { privileges: global.map((x) => x.p ?? ""), grantOption: globalRows.some((x) => x.g === "YES") },
      databases: [...databases.values()],
      objects,
      roles,
      defaultRole,
      sql: [...createSql, ...grantSql].map((s) => `${s.trim().replace(/;$/, "")};`).join("\n\n"),
    };
  }

  function design(d: MyAccountDetails | null, kind: "user" | "role" = "user"): MyAccountDesign {
    if (!d) {
      return {
        original: null,
        kind,
        name: "",
        host: kind === "role" && maria ? "" : "%",
        password: kind === "role" ? null : "",
        locked: false,
        expirePassword: false,
        ssl: "NONE",
        limits: { queries: 0, updates: 0, connections: 0, userConnections: 0 },
        global: { privileges: [], grantOption: false },
        databases: [],
        objects: [],
        roles: [],
        defaultRole: null,
      };
    }
    return {
      original: d,
      kind: d.kind,
      name: d.name,
      host: d.host,
      password: null,
      locked: d.locked,
      expirePassword: d.passwordExpired,
      ssl: d.ssl,
      limits: { ...d.limits },
      global: { privileges: [...d.global.privileges], grantOption: d.global.grantOption },
      databases: d.databases.map((x) => ({
        key: newKey(),
        pattern: x.pattern,
        privileges: [...x.privileges],
        grantOption: x.grantOption,
        original: { privileges: [...x.privileges], grantOption: x.grantOption },
      })),
      objects: d.objects.map((o) => ({ ...o, privileges: [...o.privileges], removed: false })),
      roles: [...d.roles],
      defaultRole: d.defaultRole,
    };
  }

  /** A new account with the same privileges as an existing one. */
  function copyDesign(d: MyAccountDetails): MyAccountDesign {
    const base = design(null, d.kind);
    return {
      ...base,
      name: `${d.name}_copy`,
      host: d.host,
      ssl: d.ssl === "SPECIFIED" ? "NONE" : d.ssl,
      limits: { ...d.limits },
      global: { privileges: [...d.global.privileges], grantOption: d.global.grantOption },
      databases: d.databases.map((x) => ({ key: newKey(), pattern: x.pattern, privileges: [...x.privileges], grantOption: x.grantOption, original: null })),
      // Column and routine grants can't be made here, so only tables come along.
      objects: d.objects
        .filter((o) => o.kind === "table")
        .map((o) => ({ ...o, key: newKey(), privileges: [...o.privileges], original: null, removed: false })),
      roles: [...d.roles],
      defaultRole: d.defaultRole,
    };
  }

  function validate(dz: MyAccountDesign): string[] {
    const problems: string[] = [];
    if (!dz.name.trim() && !dz.original) problems.push(dz.kind === "role" ? t("Give the role a name.") : t("Enter a user name."));
    if (dz.kind === "user" && !dz.host.trim()) problems.push(t("Enter the host the user connects from, or % for any host."));
    const seen = new Set<string>();
    for (const row of dz.databases) {
      if (!row.pattern.trim()) problems.push(t("Choose a database for every row under Databases."));
      else if (seen.has(row.pattern)) problems.push(t("“{0}” is listed twice under Databases.", readPattern(row.pattern).name));
      seen.add(row.pattern);
      if (!row.original && row.privileges.length === 0 && !row.grantOption) {
        problems.push(t("Choose at least one privilege for “{0}”.", readPattern(row.pattern).name || "the new database"));
      }
    }
    const tables = new Set<string>();
    for (const x of dz.objects) {
      if (x.kind !== "table" || x.removed) continue;
      const id = `${x.database}.${x.name}`;
      if (!x.database || !x.name) problems.push(t("Choose a table for every row under Tables."));
      else if (tables.has(id)) problems.push(t("“{0}” is listed twice under Tables.", id));
      tables.add(id);
      if (!x.original && x.privileges.length === 0 && !x.grantOption) problems.push(t("Choose at least one privilege for “{0}”.", id));
    }
    for (const [label, value] of Object.entries(dz.limits)) {
      if (!Number.isInteger(value) || value < 0) problems.push(t("The {0} limit must be a whole number, 0 or more.", label));
    }
    return problems;
  }

  function plan(dz: MyAccountDesign, cat: MyCatalog): Plan {
    const p = emptyPlan();
    const shown: string[] = [];
    const push = (sql: string, display = sql) => {
      p.statements.push(sql);
      shown.push(display);
    };
    const o = dz.original;
    const role = dz.kind === "role";
    // Roles keep their name: MariaDB can't rename them.
    const name = role && o ? o.name : dz.name.trim() || o?.name || "";
    const host = role && maria ? "" : dz.host.trim();
    const target = accountSql(name, host, dz.kind);

    if (!o) {
      if (role) push(maria ? `CREATE ROLE ${q(name)}` : `CREATE ROLE ${target}`);
      else if (dz.password) push(`CREATE USER ${target} IDENTIFIED BY ${lit(dz.password)}`, `CREATE USER ${target} IDENTIFIED BY '${MASK}'`);
      else push(`CREATE USER ${target}`);
    } else {
      if (!role && (name !== o.name || host !== o.host)) push(`RENAME USER ${accountSql(o.name, o.host, o.kind)} TO ${target}`);
      if (!role && dz.password !== null) {
        if (maria) {
          // SET PASSWORD keeps other ways of signing in, like Windows (gssapi).
          push(`SET PASSWORD FOR ${target} = PASSWORD(${lit(dz.password)})`, `SET PASSWORD FOR ${target} = PASSWORD('${MASK}')`);
        } else {
          push(`ALTER USER ${target} IDENTIFIED BY ${lit(dz.password)}`, `ALTER USER ${target} IDENTIFIED BY '${MASK}'`);
        }
      }
    }

    if (!role) {
      // The order matters to MariaDB: REQUIRE, WITH, the lock, then expiry.
      const before = o ?? { ssl: "NONE", limits: { queries: 0, updates: 0, connections: 0, userConnections: 0 }, locked: false, passwordExpired: false };
      const parts: string[] = [];
      if (dz.ssl !== before.ssl && dz.ssl !== "SPECIFIED") parts.push(`REQUIRE ${dz.ssl}`);
      const limits: string[] = [];
      if (dz.limits.queries !== before.limits.queries) limits.push(`MAX_QUERIES_PER_HOUR ${dz.limits.queries}`);
      if (dz.limits.updates !== before.limits.updates) limits.push(`MAX_UPDATES_PER_HOUR ${dz.limits.updates}`);
      if (dz.limits.connections !== before.limits.connections) limits.push(`MAX_CONNECTIONS_PER_HOUR ${dz.limits.connections}`);
      if (dz.limits.userConnections !== before.limits.userConnections) limits.push(`MAX_USER_CONNECTIONS ${dz.limits.userConnections}`);
      if (limits.length) parts.push(`WITH ${limits.join(" ")}`);
      if (dz.locked !== before.locked) parts.push(dz.locked ? "ACCOUNT LOCK" : "ACCOUNT UNLOCK");
      if (dz.expirePassword && !before.passwordExpired) parts.push("PASSWORD EXPIRE");
      if (parts.length) push(`ALTER USER ${target} ${parts.join(" ")}`);
    }

    const all = cat.privileges.map((x) => x.name);
    const grants = (on: string, before: PrivilegeSet, after: PrivilegeSet, everything: string[]) => {
      const removed = before.privileges.filter((x) => !after.privileges.includes(x));
      const added = after.privileges.filter((x) => !before.privileges.includes(x));
      if (removed.length) push(`REVOKE ${removed.join(", ")} ON ${on} FROM ${target}`);
      if (before.grantOption && !after.grantOption) push(`REVOKE GRANT OPTION ON ${on} FROM ${target}`);
      const grantOption = after.grantOption && !before.grantOption;
      if (added.length || grantOption) {
        const list = !added.length ? "USAGE" : before.privileges.length === 0 && sameSet(after.privileges, everything) ? "ALL PRIVILEGES" : added.join(", ");
        push(`GRANT ${list} ON ${on} TO ${target}${grantOption || (after.grantOption && added.length) ? " WITH GRANT OPTION" : ""}`);
      }
    };

    grants("*.*", o?.global ?? { privileges: [], grantOption: false }, dz.global, all);

    const kept = new Set(dz.databases.filter((x) => x.original).map((x) => x.pattern));
    for (const x of o?.databases ?? []) {
      if (kept.has(x.pattern)) continue;
      const on = `${q(x.pattern)}.*`;
      if (x.privileges.length) push(`REVOKE ALL PRIVILEGES ON ${on} FROM ${target}`);
      if (x.grantOption) push(`REVOKE GRANT OPTION ON ${on} FROM ${target}`);
    }
    for (const x of dz.databases) {
      grants(`${q(x.pattern)}.*`, x.original ?? { privileges: [], grantOption: false }, x, cat.databaseLevel);
    }

    // Columns first: revoking a privilege on a table also revokes it on the table's columns.
    const order = { column: 0, table: 1, routine: 2 };
    const removedObjects = dz.objects.filter((x) => x.removed).sort((a, b) => order[a.kind] - order[b.kind]);
    for (const x of removedObjects) {
      const on = `${q(x.database)}.${q(x.name)}`;
      const was = x.original ?? { privileges: [], grantOption: false };
      if (x.kind === "table") {
        if (was.privileges.length) push(`REVOKE ${was.privileges.join(", ")} ON ${on} FROM ${target}`);
        if (was.grantOption) push(`REVOKE GRANT OPTION ON ${on} FROM ${target}`);
      } else if (x.kind === "column") {
        const list = x.columns.map((c) => `${c.privilege} (${c.columns.map(q).join(", ")})`).join(", ");
        push(`REVOKE ${list} ON ${on} FROM ${target}`);
      } else {
        const what = `${x.routineType ?? "PROCEDURE"} ${on}`;
        if (was.privileges.length) push(`REVOKE ${was.privileges.join(", ")} ON ${what} FROM ${target}`);
        if (was.grantOption) push(`REVOKE GRANT OPTION ON ${what} FROM ${target}`);
      }
    }
    for (const x of dz.objects) {
      if (x.kind === "table" && !x.removed) {
        grants(`${q(x.database)}.${q(x.name)}`, x.original ?? { privileges: [], grantOption: false }, x, cat.tableLevel);
      }
    }

    const sameRole = (a: RoleRef, b: RoleRef) => a.name === b.name && (a.host ?? "") === (b.host ?? "");
    const rolesBefore = o?.roles ?? [];
    for (const x of rolesBefore) if (!dz.roles.some((y) => sameRole(x, y))) push(`REVOKE ${roleSql(x)} FROM ${target}`);
    for (const x of dz.roles) if (!rolesBefore.some((y) => sameRole(x, y))) push(`GRANT ${roleSql(x)} TO ${target}`);

    if (!role) {
      const before = o?.defaultRole ?? null;
      const after = dz.defaultRole;
      if ((before === null) !== (after === null) || (before && after && !sameRole(before, after))) {
        push(`SET DEFAULT ROLE ${after ? roleSql(after) : "NONE"} ${maria ? "FOR" : "TO"} ${target}`);
      }
    }

    p.display = shown;
    p.transactional = false;
    if (!o && !role && !dz.password) {
      p.warnings.push(t("Anyone who can reach the server can sign in as “{0}” without a password.", name));
    }
    if (o && cat.current.name === o.name && cat.current.host === o.host) {
      p.warnings.push(t("Atomiq Studio is signed in as this account. If you take away privileges it needs, you may lose access until you reconnect as another user."));
    }
    for (const x of dz.objects) {
      if (x.kind !== "table" || !x.original) continue;
      const revoked = x.removed ? x.original.privileges : x.original.privileges.filter((p) => !x.privileges.includes(p));
      const kept = dz.objects.find((c) => c.kind === "column" && !c.removed && c.database === x.database && c.name === x.name);
      const lost = kept?.columns.filter((c) => revoked.includes(c.privilege)).map((c) => c.privilege) ?? [];
      if (lost.length) {
        p.warnings.push(t("Revoking {0} on “{1}” also revokes {2} on its columns.", lost.join(", "), x.name, lost.length === 1 ? "it" : "them"));
      }
    }
    if (p.statements.length > 1) {
      p.warnings.push(t("Account changes take effect one statement at a time. If one fails, the ones before it stay applied."));
    }
    return p;
  }

  const api: AccountsApi = {
    family: "mysql",
    list,
    dropStatements: (a) => [a.kind === "role" && maria ? `DROP ROLE ${q(a.name)}` : `DROP USER ${lit(a.name)}@${lit(a.host ?? "%")}`],
    lockStatements: (a, locked) =>
      a.kind === "user" ? [`ALTER USER ${lit(a.name)}@${lit(a.host ?? "%")} ACCOUNT ${locked ? "LOCK" : "UNLOCK"}`] : [],
  };

  return { ...api, maria, catalog, details, design, copyDesign, validate, plan, accountSql };
}

export type MysqlAccounts = ReturnType<typeof mysqlAccounts>;
