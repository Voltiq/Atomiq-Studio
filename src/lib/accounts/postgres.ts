import { t } from "../i18n";
import { emptyPlan, newKey } from "../dialects/common";
import type { Plan, Runner } from "../dialects/types";
import { quoteIdent, quoteString } from "../sql";
import { MASK, type AccountSummary, type AccountsApi } from "./types";

const qi = (name: string) => quoteIdent(name, "postgres");
const lit = (value: string) => quoteString(value, "postgres");
const bool = (v: string | null | undefined) => v === "t" || v === "true";
const lines = (v: string | null | undefined) => (v ? v.split("\n") : []);
/** 'infinity' is the same as no expiry. */
const expiry = (v: string | null | undefined) => (v && v !== "infinity" ? v : null);

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type AttributeKey = "superuser" | "createdb" | "createrole" | "inherit" | "replication" | "bypassrls";

export const ROLE_ATTRIBUTES: { key: AttributeKey; sql: string; label: string; description: string }[] = [
  { key: "superuser", sql: "SUPERUSER", label: t("Superuser"), description: t("Can do anything on the server. Every permission check is skipped.") },
  { key: "createdb", sql: "CREATEDB", label: t("Create databases"), description: t("Can create new databases.") },
  { key: "createrole", sql: "CREATEROLE", label: t("Manage roles"), description: t("Can create roles, and change or drop the ones it created.") },
  { key: "inherit", sql: "INHERIT", label: t("Inherit privileges"), description: t("Gets the privileges of the roles it's a member of without SET ROLE.") },
  { key: "replication", sql: "REPLICATION", label: t("Replication"), description: t("Can stream replication and take base backups.") },
  { key: "bypassrls", sql: "BYPASSRLS", label: t("Bypass row-level security"), description: t("Row-level security policies don't apply to it.") },
];

/** Built-in roles worth granting, with what they allow. */
export const PREDEFINED_ROLES: Record<string, string> = {
  pg_read_all_data: t("Read every table, view and sequence in every database"),
  pg_write_all_data: t("Insert, update and delete in every table in every database"),
  pg_monitor: t("Read monitoring views and statistics"),
  pg_read_all_settings: t("Read every configuration setting"),
  pg_read_all_stats: t("Read every statistics view"),
  pg_stat_scan_tables: t("Run monitoring functions that may lock tables"),
  pg_signal_backend: t("Cancel queries and end other sessions"),
  pg_maintain: t("Run VACUUM, ANALYZE, REINDEX and more on every table"),
  pg_checkpoint: t("Run CHECKPOINT"),
  pg_create_subscription: t("Create logical replication subscriptions"),
  pg_use_reserved_connections: t("Use the connection slots kept in reserve"),
  pg_read_server_files: t("Read files on the database server"),
  pg_write_server_files: t("Write files on the database server"),
  pg_execute_server_program: t("Run programs on the database server"),
};

export const DATABASE_PRIVILEGES = ["CONNECT", "CREATE", "TEMPORARY"];
export const SCHEMA_PRIVILEGES = ["USAGE", "CREATE"];
export const SEQUENCE_PRIVILEGES = ["USAGE", "SELECT", "UPDATE"];

export function tablePrivileges(version: number): string[] {
  const base = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"];
  return version >= 17 ? [...base, "MAINTAIN"] : base;
}

export interface PgCatalog {
  roles: { name: string; canLogin: boolean; system: boolean; description: string | null }[];
  /** `everyone`: what PUBLIC may do there. By default, connect and create temporary tables. */
  databases: { name: string; everyone: string[] }[];
  current: string;
  /** Major version, e.g. 18. */
  version: number;
}

export interface PgRoleDetails {
  name: string;
  canLogin: boolean;
  superuser: boolean;
  createdb: boolean;
  createrole: boolean;
  inherit: boolean;
  replication: boolean;
  bypassrls: boolean;
  /** -1 for no limit. */
  connectionLimit: number;
  validUntil: string | null;
  /** Null when only a superuser could tell. */
  hasPassword: boolean | null;
  comment: string;
  memberOf: string[];
  databases: { name: string; privileges: string[]; grantOption: boolean }[];
  /** Databases it owns. Owners have every privilege on them. */
  owns: string[];
}

export interface PgSchemaRow {
  name: string;
  privileges: string[];
  original: string[];
}

export interface PgObjectRow {
  key: string;
  schema: string;
  name: string;
  kind: "table" | "view" | "sequence";
  privileges: string[];
  original: string[];
}

/** Privileges on schemas, tables and sequences, in one database. */
export interface PgObjects {
  database: string;
  schemas: PgSchemaRow[];
  objects: PgObjectRow[];
}

export interface PgDatabaseRow {
  name: string;
  privileges: string[];
  grantOption: boolean;
  original: { privileges: string[]; grantOption: boolean };
}

export interface PgRoleDesign {
  original: PgRoleDetails | null;
  name: string;
  /** Null keeps the current password. */
  password: string | null;
  removePassword: boolean;
  canLogin: boolean;
  superuser: boolean;
  createdb: boolean;
  createrole: boolean;
  inherit: boolean;
  replication: boolean;
  bypassrls: boolean;
  connectionLimit: number;
  /** Empty for no expiry. */
  validUntil: string;
  comment: string;
  memberOf: string[];
  databases: PgDatabaseRow[];
  objects: PgObjects | null;
}

function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}

/** The role's oid, or NULL when it doesn't exist yet, so nothing matches. */
function roleOid(name: string | null): string {
  return name == null ? "NULL::oid" : `(SELECT oid FROM pg_roles WHERE rolname = ${lit(name)})`;
}

function connects(databases: string[]): string {
  if (databases.length === 0) return "";
  return t("Privileges on {0}", databases.length <= 2 ? databases.join(" and ") : `${databases.length} databases`);
}

// ---------------------------------------------------------------------------
// The engine
// ---------------------------------------------------------------------------

export function postgresAccounts() {
  const ROLE_COLUMNS = `r.rolname AS name, r.rolsuper AS su, r.rolinherit AS inh, r.rolcreaterole AS cr, r.rolcreatedb AS cd,
    r.rolcanlogin AS login, r.rolreplication AS repl, r.rolbypassrls AS bypass, r.rolconnlimit AS connlimit,
    r.rolvaliduntil AS valid, r.rolvaliduntil < now() AS expired,
    shobj_description(r.oid, 'pg_authid') AS comment,
    (SELECT string_agg(b.rolname, E'\\n' ORDER BY b.rolname) FROM pg_auth_members m JOIN pg_roles b ON b.oid = m.roleid
      WHERE m.member = r.oid) AS memberof`;

  async function passwords(r: Runner): Promise<Map<string, boolean> | null> {
    try {
      // Only superusers can read pg_authid.
      const rows = await r.rows("SELECT rolname AS name, rolpassword IS NOT NULL AS has FROM pg_authid");
      return new Map(rows.map((row) => [row.name ?? "", bool(row.has)]));
    } catch {
      return null;
    }
  }

  async function list(r: Runner): Promise<AccountSummary[]> {
    const [roles, dbRows, pw, current] = await Promise.all([
      r.rows(`SELECT ${ROLE_COLUMNS} FROM pg_roles r ORDER BY r.rolname`),
      r.rows(
        `SELECT (SELECT rolname FROM pg_roles WHERE oid = a.grantee) AS role, d.datname AS db
         FROM pg_database d, aclexplode(d.datacl) a WHERE a.grantee <> 0 GROUP BY 1, 2 ORDER BY 2`,
      ),
      passwords(r),
      r.value("SELECT current_user"),
    ]);
    return roles.map((row): AccountSummary => {
      const name = row.name ?? "";
      const attributes = [
        bool(row.su) && t("Superuser"),
        bool(row.cd) && t("Create databases"),
        bool(row.cr) && t("Manage roles"),
        bool(row.repl) && t("Replication"),
        bool(row.bypass) && t("Bypass row security"),
      ].filter(Boolean) as string[];
      const limit = Number(row.connlimit ?? -1);
      return {
        id: name,
        name,
        host: null,
        kind: bool(row.login) ? "user" : "role",
        canLogin: bool(row.login),
        locked: false,
        passwordExpired: bool(row.expired),
        hasPassword: pw ? (pw.get(name) ?? false) : null,
        plugin: null,
        superuser: bool(row.su),
        system: name.startsWith("pg_"),
        // Attributes first; otherwise where it may connect, so a plain login role doesn't read as "No privileges".
        summary: attributes.join(", ") || connects(dbRows.filter((d) => d.role === name).map((d) => d.db ?? "")),
        databases: dbRows.filter((d) => d.role === name).map((d) => d.db ?? ""),
        memberOf: lines(row.memberof),
        validUntil: expiry(row.valid),
        connectionLimit: limit >= 0 ? limit : null,
        you: name === current,
      };
    });
  }

  async function catalog(r: Runner): Promise<PgCatalog> {
    const [roles, databases, current, version] = await Promise.all([
      r.rows("SELECT rolname AS name, rolcanlogin AS login FROM pg_roles WHERE rolname <> 'pg_database_owner' ORDER BY 1"),
      r.rows(
        `SELECT d.datname AS name,
           (SELECT string_agg(DISTINCT a.privilege_type, ',' ORDER BY a.privilege_type)
            FROM aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a WHERE a.grantee = 0) AS everyone
         FROM pg_database d WHERE NOT d.datistemplate AND d.datallowconn ORDER BY 1`,
      ),
      r.value("SELECT current_user"),
      r.value("SHOW server_version_num"),
    ]);
    return {
      roles: roles.map((row) => {
        const name = row.name ?? "";
        return { name, canLogin: bool(row.login), system: name.startsWith("pg_"), description: PREDEFINED_ROLES[name] ?? null };
      }),
      databases: databases.map((row) => ({ name: row.name ?? "", everyone: row.everyone ? row.everyone.split(",") : [] })),
      current: current ?? "",
      version: Math.floor(Number(version ?? 0) / 10000),
    };
  }

  async function details(r: Runner, name: string): Promise<PgRoleDetails> {
    const [rows, dbRows, owned, pw] = await Promise.all([
      r.rows(`SELECT ${ROLE_COLUMNS} FROM pg_roles r WHERE r.rolname = ${lit(name)}`),
      r.rows(
        `SELECT d.datname AS db, a.privilege_type AS p, a.is_grantable AS g
         FROM pg_database d, aclexplode(d.datacl) a WHERE a.grantee = ${roleOid(name)} ORDER BY 1`,
      ),
      r.rows(`SELECT datname AS db FROM pg_database WHERE datdba = ${roleOid(name)} ORDER BY 1`),
      passwords(r),
    ]);
    const row = rows[0];
    if (!row) throw new Error(t("The role “{0}” doesn't exist any more.", name));
    const databases = new Map<string, { name: string; privileges: string[]; grantOption: boolean }>();
    for (const x of dbRows) {
      const entry = databases.get(x.db ?? "") ?? { name: x.db ?? "", privileges: [], grantOption: false };
      if (!entry.privileges.includes(x.p ?? "")) entry.privileges.push(x.p ?? "");
      if (bool(x.g)) entry.grantOption = true;
      databases.set(entry.name, entry);
    }
    return {
      name,
      canLogin: bool(row.login),
      superuser: bool(row.su),
      createdb: bool(row.cd),
      createrole: bool(row.cr),
      inherit: bool(row.inh),
      replication: bool(row.repl),
      bypassrls: bool(row.bypass),
      connectionLimit: Number(row.connlimit ?? -1),
      validUntil: expiry(row.valid),
      hasPassword: pw ? (pw.get(name) ?? false) : null,
      comment: row.comment ?? "",
      memberOf: lines(row.memberof),
      databases: [...databases.values()],
      owns: owned.map((x) => x.db ?? ""),
    };
  }

  /** Privileges in one database. `role` is null for a role that doesn't exist yet. */
  async function objects(r: Runner, role: string | null, database: string): Promise<PgObjects> {
    const oid = roleOid(role);
    const [schemas, rels] = await Promise.all([
      // DISTINCT: the same privilege can come from more than one grantor.
      r.rows(
        `SELECT n.nspname AS name,
           (SELECT string_agg(DISTINCT a.privilege_type, ',' ORDER BY a.privilege_type) FROM aclexplode(n.nspacl) a WHERE a.grantee = ${oid}) AS privs
         FROM pg_namespace n WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' ORDER BY 1`,
        database,
      ),
      r.rows(
        `SELECT n.nspname AS schema, c.relname AS name, c.relkind AS kind,
           (SELECT string_agg(DISTINCT a.privilege_type, ',' ORDER BY a.privilege_type) FROM aclexplode(c.relacl) a WHERE a.grantee = ${oid}) AS privs
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
         ORDER BY 1, 2`,
        database,
      ),
    ]);
    const split = (v: string | null) => (v ? v.split(",") : []);
    return {
      database,
      schemas: schemas.map((row) => ({ name: row.name ?? "", privileges: split(row.privs), original: split(row.privs) })),
      objects: rels.map((row) => ({
        key: newKey(),
        schema: row.schema ?? "",
        name: row.name ?? "",
        kind: row.kind === "S" ? "sequence" : row.kind === "v" || row.kind === "m" ? "view" : "table",
        privileges: split(row.privs),
        original: split(row.privs),
      })),
    };
  }

  function design(d: PgRoleDetails | null, cat: PgCatalog, login = true): PgRoleDesign {
    const databases = cat.databases.map((db): PgDatabaseRow => {
      const found = d?.databases.find((x) => x.name === db.name);
      const privileges = found ? [...found.privileges] : [];
      const grantOption = found?.grantOption ?? false;
      return { name: db.name, privileges, grantOption, original: { privileges: [...privileges], grantOption } };
    });
    if (!d) {
      return {
        original: null,
        name: "",
        password: login ? "" : null,
        removePassword: false,
        canLogin: login,
        superuser: false,
        createdb: false,
        createrole: false,
        inherit: true,
        replication: false,
        bypassrls: false,
        connectionLimit: -1,
        validUntil: "",
        comment: "",
        memberOf: [],
        databases,
        objects: null,
      };
    }
    return {
      original: d,
      name: d.name,
      password: null,
      removePassword: false,
      canLogin: d.canLogin,
      superuser: d.superuser,
      createdb: d.createdb,
      createrole: d.createrole,
      inherit: d.inherit,
      replication: d.replication,
      bypassrls: d.bypassrls,
      connectionLimit: d.connectionLimit,
      validUntil: d.validUntil ?? "",
      comment: d.comment,
      memberOf: [...d.memberOf],
      databases,
      objects: null,
    };
  }

  function validate(dz: PgRoleDesign): string[] {
    const problems: string[] = [];
    const name = dz.name.trim();
    if (!name) problems.push(t("Give the role a name."));
    else if (name.startsWith("pg_") && name !== dz.original?.name) problems.push(t("Names starting with pg_ are reserved for PostgreSQL's own roles."));
    if (!Number.isInteger(dz.connectionLimit) || dz.connectionLimit < -1) problems.push(t("The connection limit must be a whole number, or empty for no limit."));
    if (dz.validUntil && Number.isNaN(Date.parse(dz.validUntil))) problems.push(t("The expiry date isn't a valid date."));
    return problems;
  }

  /** SQL that recreates a role, for the SQL tab. Passwords can't be read back. */
  function script(d: PgRoleDetails): string {
    const attrs = [
      d.canLogin ? "LOGIN" : "NOLOGIN",
      ...ROLE_ATTRIBUTES.map((a) => (d[a.key] ? a.sql : `NO${a.sql}`)),
      `CONNECTION LIMIT ${d.connectionLimit}`,
    ];
    if (d.validUntil) attrs.push(`VALID UNTIL ${lit(d.validUntil)}`);
    const out = [`CREATE ROLE ${qi(d.name)} WITH ${attrs.join(" ")}`];
    if (d.comment) out.push(`COMMENT ON ROLE ${qi(d.name)} IS ${lit(d.comment)}`);
    for (const g of d.memberOf) out.push(`GRANT ${qi(g)} TO ${qi(d.name)}`);
    for (const db of d.databases) {
      out.push(`GRANT ${db.privileges.join(", ")} ON DATABASE ${qi(db.name)} TO ${qi(d.name)}${db.grantOption ? " WITH GRANT OPTION" : ""}`);
    }
    return out.map((s) => `${s};`).join("\n\n");
  }

  function plan(dz: PgRoleDesign, cat: PgCatalog): Plan {
    const p = emptyPlan();
    p.transactional = true;
    const shown: string[] = [];
    const push = (sql: string, display = sql) => {
      p.statements.push(sql);
      shown.push(display);
    };
    const o = dz.original;
    const name = dz.name.trim();
    const role = qi(name);
    const password = dz.password ? lit(dz.password) : null;

    if (!o) {
      const parts: string[] = [];
      if (dz.canLogin) parts.push("LOGIN");
      for (const a of ROLE_ATTRIBUTES) {
        if (a.key === "inherit") {
          if (!dz.inherit) parts.push("NOINHERIT");
        } else if (dz[a.key]) parts.push(a.sql);
      }
      if (dz.connectionLimit >= 0) parts.push(`CONNECTION LIMIT ${dz.connectionLimit}`);
      if (dz.validUntil) parts.push(`VALID UNTIL ${lit(dz.validUntil)}`);
      const shownParts = [...parts];
      if (password) {
        parts.push(`PASSWORD ${password}`);
        shownParts.push(`PASSWORD '${MASK}'`);
      }
      const head = `CREATE ROLE ${role}`;
      push(parts.length ? `${head} WITH ${parts.join(" ")}` : head, shownParts.length ? `${head} WITH ${shownParts.join(" ")}` : head);
    } else {
      if (name !== o.name) push(`ALTER ROLE ${qi(o.name)} RENAME TO ${role}`);
      const parts: string[] = [];
      if (dz.canLogin !== o.canLogin) parts.push(dz.canLogin ? "LOGIN" : "NOLOGIN");
      for (const a of ROLE_ATTRIBUTES) if (dz[a.key] !== o[a.key]) parts.push(dz[a.key] ? a.sql : `NO${a.sql}`);
      if (dz.connectionLimit !== o.connectionLimit) parts.push(`CONNECTION LIMIT ${dz.connectionLimit}`);
      if (dz.validUntil !== (o.validUntil ?? "")) parts.push(`VALID UNTIL ${dz.validUntil ? lit(dz.validUntil) : "'infinity'"}`);
      const shownParts = [...parts];
      if (password) {
        parts.push(`PASSWORD ${password}`);
        shownParts.push(`PASSWORD '${MASK}'`);
      } else if (dz.removePassword) {
        parts.push("PASSWORD NULL");
        shownParts.push("PASSWORD NULL");
      }
      if (parts.length) push(`ALTER ROLE ${role} WITH ${parts.join(" ")}`, `ALTER ROLE ${role} WITH ${shownParts.join(" ")}`);
    }

    if (dz.comment !== (o?.comment ?? "")) push(`COMMENT ON ROLE ${role} IS ${dz.comment ? lit(dz.comment) : "NULL"}`);

    const before = o?.memberOf ?? [];
    for (const g of before) if (!dz.memberOf.includes(g)) push(`REVOKE ${qi(g)} FROM ${role}`);
    for (const g of dz.memberOf) if (!before.includes(g)) push(`GRANT ${qi(g)} TO ${role}`);

    const diff = (on: string, beforeSet: { privileges: string[]; grantOption: boolean }, after: { privileges: string[]; grantOption: boolean }) => {
      const removed = beforeSet.privileges.filter((x) => !after.privileges.includes(x));
      const added = after.privileges.filter((x) => !beforeSet.privileges.includes(x));
      const kept = after.privileges.filter((x) => beforeSet.privileges.includes(x));
      if (beforeSet.grantOption && !after.grantOption && kept.length) push(`REVOKE GRANT OPTION FOR ${kept.join(", ")} ON ${on} FROM ${role}`);
      if (removed.length) push(`REVOKE ${removed.join(", ")} ON ${on} FROM ${role}`);
      const regrant = after.grantOption && !beforeSet.grantOption ? after.privileges : added;
      if (regrant.length) push(`GRANT ${regrant.join(", ")} ON ${on} TO ${role}${after.grantOption ? " WITH GRANT OPTION" : ""}`);
    };

    for (const db of dz.databases) diff(`DATABASE ${qi(db.name)}`, db.original, db);

    if (dz.objects) {
      // Postgres can't reach another database's tables, so the whole plan runs there; roles are cluster-wide.
      p.database = dz.objects.database;
      const usable = new Set(dz.objects.schemas.filter((s) => s.privileges.includes("USAGE")).map((s) => s.name));
      const blocked = new Set(
        dz.objects.objects
          .filter((x) => x.schema !== "public" && !usable.has(x.schema) && x.privileges.some((pr) => !x.original.includes(pr)))
          .map((x) => x.schema),
      );
      if (blocked.size) {
        p.warnings.push(
          t("Privileges on tables in {0} only work with USAGE on the schema, unless the role gets it another way.", [...blocked].map((s) => `“${s}”`).join(", ")),
        );
      }
      for (const s of dz.objects.schemas) {
        if (!sameSet(s.privileges, s.original)) diff(`SCHEMA ${qi(s.name)}`, { privileges: s.original, grantOption: false }, { privileges: s.privileges, grantOption: false });
      }
      for (const x of dz.objects.objects) {
        if (sameSet(x.privileges, x.original)) continue;
        const what = `${x.kind === "sequence" ? "SEQUENCE" : "TABLE"} ${qi(x.schema)}.${qi(x.name)}`;
        diff(what, { privileges: x.original, grantOption: false }, { privileges: x.privileges, grantOption: false });
      }
    }

    p.display = shown;
    if (dz.superuser && !o?.superuser) {
      p.warnings.push(t("A superuser can do anything on the server: read every database, change any role and run programs on the server."));
    }
    if (o && name !== o.name && o.hasPassword !== false) {
      p.warnings.push(t("If the password is stored the old MD5 way, renaming the role clears it. SCRAM passwords (the default) survive."));
    }
    if (o && o.name === cat.current && o.superuser && !dz.superuser) {
      p.warnings.push(t("Atomiq Studio is signed in as this role. Without Superuser it may not be able to manage roles any more."));
    }
    if (o && o.name === cat.current && o.canLogin && !dz.canLogin) {
      p.warnings.push(t("Atomiq Studio is signed in as this role. Without “Can sign in”, new connections as it will fail."));
    }
    if (!o && dz.canLogin && !dz.password) {
      p.warnings.push(t("Without a password, the role can only sign in where the server trusts the connection without one."));
    }
    return p;
  }

  /** Before deleting: hand over what it owns and drop its privileges, in one database. */
  function cleanupStatements(name: string): string[] {
    return [`REASSIGN OWNED BY ${qi(name)} TO CURRENT_USER`, `DROP OWNED BY ${qi(name)}`];
  }

  const api: AccountsApi = {
    family: "postgres",
    list,
    dropStatements: (a) => [`DROP ROLE ${qi(a.name)}`],
  };

  return { ...api, catalog, details, objects, design, validate, plan, script, cleanupStatements };
}

export type PostgresAccounts = ReturnType<typeof postgresAccounts>;
