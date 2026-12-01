/**
 * Turns other clients' saved connections into Atomiq Studio connections.
 * The Rust side reads the files (and DBeaver's encrypted passwords); the
 * formats are parsed here.
 */
import { ENGINES } from "./engines";
import { emptyConnection } from "./storage";
import type { Connection, ConnectionColor, Engine } from "./types";
import { blankSsh } from "./workspace";
import { t } from "./i18n";

export type ImportKind = "dbeaver" | "heidisql" | "pgpass";

export interface ImportSource {
  path: string;
  texts: string[];
  credentials: string | null;
  credentialsError: string | null;
}

export interface ImportCandidate {
  /** Stable within one source, for the checklist. */
  key: string;
  connection: Connection;
  /** The database password, when the source had it. */
  password: string | null;
  /** The SSH password, when the source had it. */
  sshSecret: string | null;
  /** Things to know about this one, e.g. a key file to convert. */
  notes: string[];
  /** Why it can't be imported (an engine Atomiq Studio doesn't support yet). */
  unsupported?: string;
}

export const IMPORT_KINDS: { value: ImportKind; label: string; where: string }[] = [
  { value: "dbeaver", label: "DBeaver", where: t("data-sources.json in DBeaver's workspace") },
  { value: "heidisql", label: "HeidiSQL", where: t("HeidiSQL's sessions in the registry, or an exported settings file") },
  { value: "pgpass", label: "pgpass", where: t("PostgreSQL's password file (pgpass.conf or .pgpass)") },
];

function base(engine: Engine, name: string): Connection {
  const c = emptyConnection();
  const info = ENGINES[engine];
  return { ...c, name, engine, port: info.defaultPort, user: info.defaultUser, host: info.network ? "localhost" : "" };
}

/** A SQL Server named instance (`host\SQLEXPRESS`) on the default port: leave the port to SQL Server Browser. */
function autoInstancePort(c: Connection) {
  if (c.engine === "mssql" && /\\\s*\S/.test(c.host) && c.port === ENGINES.mssql.defaultPort) c.port = 0;
}

function toPort(value: unknown, fallback: number): number {
  const n = Number(String(value ?? "").trim());
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : fallback;
}

const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

// ---------------------------------------------------------------------------
// DBeaver
// ---------------------------------------------------------------------------

type Json = Record<string, any>;

function dbeaverEngine(provider: string, driver: string): Engine | null {
  const p = provider.toLowerCase();
  const d = driver.toLowerCase();
  if (d.includes("maria") || p === "mariadb") return "mariadb";
  if (p === "mysql") return "mysql";
  if (p === "postgresql" || p === "postgres") return "postgres";
  if (d.includes("sqlite")) return "sqlite";
  if (d.includes("duckdb") || p === "duckdb") return "duckdb";
  if (p === "sqlserver" || p === "mssql" || /^(mssql|sqlserver)/.test(d)) return "mssql";
  return null;
}

/** DBeaver's names for the other engines, for the "not supported yet" note. */
function dbeaverEngineName(provider: string, driver: string): string {
  const names: Record<string, string> = {
    mssql: "SQL Server",
    sqlserver: "SQL Server",
    oracle: "Oracle",
    clickhouse: "ClickHouse",
    db2: "Db2",
    mongodb: "MongoDB",
    redis: "Redis",
    snowflake: "Snowflake",
  };
  for (const [k, v] of Object.entries(names)) if (provider.toLowerCase().includes(k) || driver.toLowerCase().includes(k)) return v;
  return driver || provider || t("this engine");
}

function jdbcFilePath(url: string): string {
  const m = /^jdbc:(?:sqlite|duckdb):(.*)$/i.exec(url.trim());
  return m ? m[1] : "";
}

function dbeaverSsl(props: Json, sslHandler: boolean): Partial<Connection> {
  const get = (...keys: string[]) => {
    for (const k of keys) if (str(props[k]).trim()) return str(props[k]).trim();
    return "";
  };
  const out: Partial<Connection> = {};
  const ca = get("ssl.ca.cert", "sslrootcert", "ssl.root.cert", "sslRootCert");
  const cert = get("ssl.client.cert", "sslcert", "sslCert");
  const key = get("ssl.client.key", "sslkey", "sslKey");
  if (ca) out.sslCa = ca;
  if (cert) out.sslCert = cert;
  if (key) out.sslKey = key;
  const mode = get("ssl.mode", "sslmode", "sslMode").toLowerCase();
  const verify = get("ssl.verify.server").toLowerCase() === "true";
  const required = get("ssl.require").toLowerCase() === "true";
  if (mode === "disable" || mode === "allow") out.ssl = "disable";
  else if (mode === "verify-full" || mode === "verify-ca" || verify) out.ssl = "verify-full";
  else if (mode === "require" || required) out.ssl = "require";
  else if (sslHandler) out.ssl = "require";
  return out;
}

export function parseDbeaver(source: ImportSource): ImportCandidate[] {
  let creds: Json = {};
  try {
    if (source.credentials) creds = JSON.parse(source.credentials) ?? {};
  } catch {
    creds = {};
  }
  const out: ImportCandidate[] = [];
  for (const text of source.texts) {
    let doc: Json;
    try {
      doc = JSON.parse(text);
    } catch {
      throw new Error(t("This doesn't look like DBeaver's data-sources.json (it isn't valid JSON)."));
    }
    const conns: Json = doc?.connections;
    if (!conns || typeof conns !== "object") throw new Error(t("This file has no DBeaver connections in it."));
    for (const [id, raw] of Object.entries<Json>(conns)) {
      const provider = str(raw.provider);
      const driver = str(raw.driver);
      const cfg: Json = raw.configuration ?? {};
      const name = str(raw.name) || id;
      const engine = dbeaverEngine(provider, driver);
      const notes: string[] = [];
      if (!engine) {
        out.push({
          key: `dbeaver:${id}`,
          connection: { ...base("postgres", name), host: str(cfg.host) },
          password: null,
          sshSecret: null,
          notes,
          unsupported: t("{0} isn't supported yet", dbeaverEngineName(provider, driver)),
        });
        continue;
      }
      const c = base(engine, name);
      const secret: Json = creds[id] ?? {};
      const login: Json = secret["#connection"] ?? {};
      if (!ENGINES[engine].network) {
        c.file = str(cfg.database) || jdbcFilePath(str(cfg.url));
      } else {
        c.host = str(cfg.host) || "localhost";
        c.port = toPort(cfg.port, c.port);
        c.database = str(cfg.database);
        c.user = str(login.user) || str(cfg.user) || c.user;
        if (!str(cfg.host) && str(cfg.url)) notes.push(t("Set up with a URL in DBeaver; check the host and port"));
        // DBeaver's SQL Server sign-in models: database (SQL login), Windows / NTLM / Kerberos.
        if (engine === "mssql" && /windows|ntlm|kerberos|integrated/i.test(str(cfg["auth-model"]))) c.windowsAuth = true;
        autoInstancePort(c);
      }
      const password = str(login.password) || str(cfg.password) || null;
      c.savePassword = raw["save-password"] !== false;
      c.readOnly = raw["read-only"] === true || cfg["read-only"] === true;
      c.group = str(raw.folder).trim() || undefined;
      const type = str(cfg.type).toLowerCase();
      const color: ConnectionColor = type === "prod" ? "red" : type === "test" ? "yellow" : "none";
      c.color = color;

      let sshSecret: string | null = null;
      const handlers: Json = cfg.handlers ?? {};
      for (const [hid, h] of Object.entries<Json>(handlers)) {
        if (!h || h.enabled === false) continue;
        const props: Json = h.properties ?? {};
        if (hid === "ssh_tunnel") {
          const sshCreds: Json = secret["network/ssh_tunnel"] ?? {};
          const keyAuth = /key/i.test(str(props.authType));
          const agentAuth = /agent/i.test(str(props.authType));
          c.ssh = {
            ...blankSsh(),
            enabled: true,
            host: str(props.host),
            port: toPort(props.port, 22),
            user: str(sshCreds.user) || str(props.user),
            auth: agentAuth ? "agent" : keyAuth ? "key" : "password",
            keyFile: str(props.keyPath),
            savePassword: h["save-password"] !== false,
          };
          sshSecret = str(sshCreds.password) || null;
          if (keyAuth && /\.ppk$/i.test(c.ssh.keyFile)) notes.push(t("The SSH key is in PuTTY format; convert it with PuTTYgen"));
        } else if (/ssl/i.test(hid)) {
          Object.assign(c, dbeaverSsl(props, true));
        } else if (/proxy|socks/i.test(hid)) {
          notes.push(t("Uses a proxy in DBeaver, which isn't supported"));
        } else if (hid.startsWith("ssh_")) {
          notes.push(t("Uses a chain of SSH tunnels in DBeaver; only one is supported"));
        }
      }
      const auth = str(cfg["auth-model"]);
      if (auth && auth !== "native") notes.push(t("Signs in with \"{0}\" in DBeaver; set it up again here", auth));
      if (source.credentialsError && c.savePassword) notes.push(t("Password not imported"));
      out.push({ key: `dbeaver:${id}`, connection: c, password, sshSecret, notes });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// HeidiSQL
// ---------------------------------------------------------------------------

/** HeidiSQL's password obfuscation: hex bytes shifted by the trailing digit. */
export function decodeHeidiPassword(encoded: string): string {
  const s = encoded.trim();
  if (s.length < 3 || s.length % 2 === 0 || !/^[0-9a-f]+$/i.test(s)) return "";
  const shift = Number(s[s.length - 1]);
  let out = "";
  for (let i = 0; i + 1 < s.length - 1; i += 2) {
    let code = parseInt(s.slice(i, i + 2), 16) - shift;
    if (code < 0) code += 255;
    out += String.fromCharCode(code);
  }
  return out;
}

/**
 * HeidiSQL's network types. 2 and 9 are its old built-in SSH variants; newer
 * versions keep the type and set SSHtunnelActive instead.
 */
function heidiEngine(netType: number, library: string): { engine: Engine | null; ssh: boolean; name: string } {
  switch (netType) {
    case 0:
    case 1:
    case 11:
      return { engine: /maria/i.test(library) ? "mariadb" : "mysql", ssh: false, name: "MySQL" };
    case 2:
      return { engine: /maria/i.test(library) ? "mariadb" : "mysql", ssh: true, name: "MySQL" };
    case 8:
      return { engine: "postgres", ssh: false, name: "PostgreSQL" };
    case 9:
      return { engine: "postgres", ssh: true, name: "PostgreSQL" };
    case 10:
      return { engine: "sqlite", ssh: false, name: "SQLite" };
    case 4:
      return { engine: "mssql", ssh: false, name: "SQL Server" };
    // Named pipes, SPX, VINES and RPC: Atomiq Studio connects over TCP/IP.
    case 3:
    case 5:
    case 6:
    case 7:
      return { engine: "mssql", ssh: false, name: "SQL Server" };
    case 12:
    case 13:
      return { engine: null, ssh: false, name: "Interbase" };
    case 14:
    case 15:
      return { engine: null, ssh: false, name: "Firebird" };
    default:
      return { engine: null, ssh: false, name: t("HeidiSQL network type {0}", netType) };
  }
}

/** Parses HeidiSQL's settings file format (`Servers\Folder\Name\Value<|||>type<|||>data`). */
export function parseHeidi(text: string): ImportCandidate[] {
  const sessions = new Map<string, Map<string, string>>();
  let sawServers = false;
  for (const line of text.split(/\r?\n/)) {
    const parts = line.split("<|||>");
    if (parts.length < 3) continue;
    const path = parts[0];
    if (!path.startsWith("Servers\\")) continue;
    sawServers = true;
    const cut = path.lastIndexOf("\\");
    const key = path.slice("Servers\\".length, cut);
    if (!key) continue;
    const value = parts.slice(2).join("<|||>").replace(/<\{\{\{><\}\}\}>/g, "\n");
    if (!sessions.has(key)) sessions.set(key, new Map());
    sessions.get(key)!.set(path.slice(cut + 1), value);
  }
  if (!sawServers) throw new Error(t("This file has no HeidiSQL sessions in it."));

  const out: ImportCandidate[] = [];
  for (const [key, v] of sessions) {
    if (v.get("Folder") === "1") continue;
    // Sessions in folders are "Folder\Sub\Name".
    const segments = key.split("\\");
    const name = segments[segments.length - 1];
    const group = segments.slice(0, -1).join("/") || undefined;
    const netType = Number(v.get("NetType") ?? "0");
    const kind = heidiEngine(netType, v.get("LibraryOrProvider") ?? "");
    const notes: string[] = [];
    if (!kind.engine) {
      out.push({
        key: `heidisql:${key}`,
        connection: { ...base("postgres", name), host: v.get("Hostname") ?? v.get("Host") ?? "", group },
        password: null,
        sshSecret: null,
        notes,
        unsupported: t("{0} isn't supported yet", kind.name),
      });
      continue;
    }
    const c = base(kind.engine, name);
    c.group = group;
    const host = v.get("Hostname") ?? v.get("Host") ?? "";
    let password: string | null = null;
    if (kind.engine === "sqlite") {
      // HeidiSQL keeps SQLite file names in Hostname, several separated by semicolons.
      const files = host.split(";").filter(Boolean);
      c.file = files[0] ?? "";
      if (files.length > 1) notes.push(t("Only the first of its database files is imported"));
    } else {
      c.host = host || "localhost";
      c.port = toPort(v.get("Port"), c.port);
      c.user = v.get("User") ?? c.user;
      const dbs = (v.get("Databases") ?? "").split(";").filter(Boolean);
      c.database = dbs.length === 1 ? dbs[0] : "";
      c.windowsAuth = v.get("WindowsAuth") === "1" && (c.engine === "mariadb" || c.engine === "mssql") ? true : undefined;
      if (v.get("WindowsAuth") === "1" && !c.windowsAuth) notes.push(t("Uses Windows sign-in, which works for MariaDB and SQL Server only"));
      if (c.engine === "mssql") {
        if (netType !== 4) notes.push(t("Connected through a named pipe in HeidiSQL; Atomiq Studio uses TCP/IP"));
        // SQL Server hosts can carry the port ("host,1433") or an instance name ("host\SQLEXPRESS").
        const [h, port] = c.host.split(",");
        if (port) {
          c.host = h.trim();
          c.port = toPort(port.trim(), c.port);
        }
        if (!port) autoInstancePort(c);
      }
      const promptLogin = v.get("LoginPrompt") === "1";
      const pw = v.get("Password") ?? "";
      password = pw ? decodeHeidiPassword(pw) : null;
      c.savePassword = !promptLogin && password !== null;
      if (v.get("SSL_Active") === "1") {
        c.ssl = v.get("SSL_VerifyServerCertificate") === "1" ? "verify-full" : "require";
        if (v.get("SSL_CA")) c.sslCa = v.get("SSL_CA");
        if (v.get("SSL_Cert")) c.sslCert = v.get("SSL_Cert");
        if (v.get("SSL_Key")) c.sslKey = v.get("SSL_Key");
      }
    }
    let sshSecret: string | null = null;
    if (kind.engine !== "sqlite" && (kind.ssh || v.get("SSHtunnelActive") === "1")) {
      const keyFile = v.get("SSHtunnelPrivateKey") ?? v.get("SSHtunnelPrivateKeyFile") ?? "";
      const sshPw = v.get("SSHtunnelPassword") ?? "";
      sshSecret = sshPw ? decodeHeidiPassword(sshPw) : null;
      c.ssh = {
        ...blankSsh(),
        enabled: true,
        host: v.get("SSHtunnelHost") ?? "",
        port: toPort(v.get("SSHtunnelHostPort"), 22),
        user: v.get("SSHtunnelUser") ?? "",
        auth: keyFile ? "key" : "password",
        keyFile,
        savePassword: !!sshSecret,
      };
      if (/\.ppk$/i.test(keyFile)) notes.push(t("The SSH key is in PuTTY format; convert it with PuTTYgen"));
    }
    out.push({ key: `heidisql:${key}`, connection: c, password, sshSecret, notes });
  }
  return out;
}

// ---------------------------------------------------------------------------
// pgpass
// ---------------------------------------------------------------------------

/** Splits a pgpass line on unescaped colons. */
function pgpassFields(line: string): string[] {
  const fields: string[] = [];
  let cur = "";
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\" && i + 1 < line.length) cur += line[++i];
    else if (ch === ":" && fields.length < 4) {
      fields.push(cur);
      cur = "";
    } else cur += ch;
  }
  fields.push(cur);
  return fields;
}

export function parsePgpass(text: string): ImportCandidate[] {
  const out: ImportCandidate[] = [];
  let lineNo = 0;
  let malformed = 0;
  for (const raw of text.split(/\r?\n/)) {
    lineNo++;
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const f = pgpassFields(line);
    if (f.length !== 5) {
      malformed++;
      continue;
    }
    const [host, port, database, user, password] = f;
    const notes: string[] = [];
    if (user === "*") continue; // A password for any user isn't a connection.
    const c = base("postgres", "");
    c.host = host === "*" ? "localhost" : host;
    c.port = port === "*" ? 5432 : toPort(port, 5432);
    c.database = database === "*" ? "" : database;
    c.user = user;
    if (host === "*") notes.push(t("Any host in pgpass; set to localhost"));
    c.name = `${user}@${c.host}${c.port === 5432 ? "" : `:${c.port}`}${c.database ? `/${c.database}` : ""}`;
    out.push({ key: `pgpass:${lineNo}`, connection: c, password, sshSecret: null, notes });
  }
  if (out.length === 0 && malformed > 0) throw new Error(t("This file has no pgpass entries in it (host:port:database:user:password)."));
  return out;
}

export function parseSource(kind: ImportKind, source: ImportSource): ImportCandidate[] {
  if (kind === "dbeaver") return parseDbeaver(source);
  if (kind === "heidisql") return source.texts.flatMap(parseHeidi);
  return source.texts.flatMap(parsePgpass);
}

// ---------------------------------------------------------------------------
// Duplicates
// ---------------------------------------------------------------------------

const norm = (s: string | undefined) => (s ?? "").trim().toLowerCase();
const isLocal = (h: string) => ["localhost", "127.0.0.1", "::1", ""].includes(norm(h));

/** Whether two connections reach the same database as the same user. */
export function sameTarget(a: Connection, b: Connection): boolean {
  if (ENGINES[a.engine].family !== ENGINES[b.engine].family) return false;
  if (!ENGINES[a.engine].network) return norm(a.file).replace(/\//g, "\\") === norm(b.file).replace(/\//g, "\\");
  const host = (c: Connection) => (isLocal(c.host) ? "localhost" : norm(c.host));
  const via = (c: Connection) => (c.ssh?.enabled ? `${norm(c.ssh.host)}:${c.ssh.port || 22}` : "");
  return (
    host(a) === host(b) &&
    a.port === b.port &&
    norm(a.user) === norm(b.user) &&
    norm(a.database) === norm(b.database) &&
    via(a) === via(b)
  );
}

/** Imported names that clash with existing ones get " (2)", " (3)" … */
export function uniqueName(name: string, taken: Set<string>): string {
  const base = name.trim() || t("Imported connection");
  let n = base;
  for (let i = 2; taken.has(n.toLowerCase()); i++) n = `${base} (${i})`;
  taken.add(n.toLowerCase());
  return n;
}
