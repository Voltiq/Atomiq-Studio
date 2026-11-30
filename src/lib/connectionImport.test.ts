import { describe, expect, it } from "vitest";
import { decodeHeidiPassword, parseDbeaver, parseHeidi, parsePgpass, sameTarget, uniqueName } from "./connectionImport";
import { emptyConnection } from "./storage";

const DBEAVER = JSON.stringify({
  folders: { Production: {}, "Production/EU": { parent: "Production" } },
  connections: {
    "mariadb-1": {
      provider: "mysql",
      driver: "mariaDB",
      name: "Shop (prod)",
      folder: "Production/EU",
      "save-password": true,
      "read-only": true,
      configuration: {
        host: "db.internal",
        port: "3307",
        database: "shop",
        type: "prod",
        "auth-model": "native",
        handlers: {
          ssh_tunnel: {
            type: "TUNNEL",
            enabled: true,
            "save-password": true,
            properties: { host: "bastion.example.com", port: 2222, authType: "PUBLIC_KEY", keyPath: "C:\\keys\\id.ppk" },
          },
          mysql_ssl: { enabled: true, properties: { "ssl.ca.cert": "C:\\certs\\ca.pem", "ssl.verify.server": "true" } },
        },
      },
    },
    "postgres-jdbc-2": {
      provider: "postgresql",
      driver: "postgres-jdbc",
      name: "Analytics",
      configuration: { host: "pg.local", port: "5432", database: "analytics", type: "dev", user: "old-user" },
    },
    "sqlite-3": {
      provider: "generic",
      driver: "sqlite_jdbc",
      name: "Notes",
      configuration: { url: "jdbc:sqlite:C:/data/notes.db" },
    },
    "mssql-4": {
      provider: "sqlserver",
      driver: "mssql_jdbc_ms_new",
      name: "Legacy",
      configuration: { host: "sql01", port: "1433", "auth-model": "sqlserver_windows" },
    },
    "ora-5": { provider: "oracle", driver: "oracle_thin", name: "Ledger", configuration: { host: "ora01" } },
  },
});

const CREDS = JSON.stringify({
  "mariadb-1": { "#connection": { user: "shop", password: "pw1" }, "network/ssh_tunnel": { user: "deploy", password: "kp" } },
  "postgres-jdbc-2": { "#connection": { user: "analyst", password: "pw2" } },
});

describe("DBeaver", () => {
  const list = parseDbeaver({ path: "x", texts: [DBEAVER], credentials: CREDS, credentialsError: null });

  it("reads servers, folders, tunnels and certificates", () => {
    const shop = list[0];
    expect(shop.connection).toMatchObject({
      name: "Shop (prod)",
      engine: "mariadb",
      host: "db.internal",
      port: 3307,
      database: "shop",
      user: "shop",
      group: "Production/EU",
      readOnly: true,
      color: "red",
      ssl: "verify-full",
      sslCa: "C:\\certs\\ca.pem",
    });
    expect(shop.connection.ssh).toMatchObject({ enabled: true, host: "bastion.example.com", port: 2222, user: "deploy", auth: "key" });
    expect(shop.password).toBe("pw1");
    expect(shop.sshSecret).toBe("kp");
    expect(shop.notes.join()).toMatch(/PuTTY/);
  });

  it("prefers the saved credentials and reads SQLite URLs", () => {
    expect(list[1].connection).toMatchObject({ engine: "postgres", user: "analyst", database: "analytics", color: "none" });
    expect(list[1].password).toBe("pw2");
    expect(list[2].connection).toMatchObject({ engine: "sqlite", file: "C:/data/notes.db" });
  });

  it("reads SQL Server, with Windows sign-in", () => {
    expect(list[3].unsupported).toBeUndefined();
    expect(list[3].connection).toMatchObject({ engine: "mssql", host: "sql01", port: 1433, windowsAuth: true });
  });

  it("marks engines it can't open", () => {
    expect(list[4].unsupported).toMatch(/Oracle/);
  });

  it("rejects other files", () => {
    expect(() => parseDbeaver({ path: "x", texts: ["{}"], credentials: null, credentialsError: null })).toThrow(/no DBeaver/);
  });
});

describe("HeidiSQL", () => {
  it("decodes its passwords", () => {
    expect(decodeHeidiPassword("7668667568773")).toBe("secret");
    expect(decodeHeidiPassword("")).toBe("");
  });

  it("reads sessions, folders and tunnels", () => {
    const text = [
      "Servers\\Work\\Folder<|||>3<|||>1",
      "Servers\\Work\\Shop\\Host<|||>1<|||>10.0.0.5",
      "Servers\\Work\\Shop\\Port<|||>1<|||>3306",
      "Servers\\Work\\Shop\\User<|||>1<|||>app",
      "Servers\\Work\\Shop\\Password<|||>1<|||>7668667568773",
      "Servers\\Work\\Shop\\NetType<|||>3<|||>2",
      "Servers\\Work\\Shop\\LibraryOrProvider<|||>1<|||>libmariadb.dll",
      "Servers\\Work\\Shop\\Databases<|||>1<|||>shop",
      "Servers\\Work\\Shop\\SSHtunnelHost<|||>1<|||>jump.example.com",
      "Servers\\Work\\Shop\\SSHtunnelUser<|||>1<|||>me",
      "Servers\\Work\\Shop\\SSHtunnelHostPort<|||>3<|||>22",
      "Servers\\Local PG\\Host<|||>1<|||>localhost",
      "Servers\\Local PG\\NetType<|||>3<|||>8",
      "Servers\\Local PG\\User<|||>1<|||>postgres",
      "Servers\\Local PG\\SSL_Active<|||>3<|||>1",
      "Servers\\Old MSSQL\\NetType<|||>3<|||>4",
      "Servers\\Old MSSQL\\Host<|||>1<|||>sql01,1500",
      "Servers\\Old MSSQL\\WindowsAuth<|||>3<|||>1",
      "Servers\\Files\\NetType<|||>3<|||>10",
      "Servers\\Files\\Host<|||>1<|||>C:\\a.db;C:\\b.db",
      "Servers\\Files\\Comment<|||>1<|||>two<{{{><}}}>lines",
    ].join("\r\n");
    const [shop, pg, mssql, files] = parseHeidi(text);
    expect(shop.connection).toMatchObject({ name: "Shop", engine: "mariadb", host: "10.0.0.5", user: "app", database: "shop", group: "Work" });
    expect(shop.password).toBe("secret");
    expect(shop.connection.ssh).toMatchObject({ enabled: true, host: "jump.example.com", user: "me", auth: "password" });
    expect(pg.connection).toMatchObject({ engine: "postgres", port: 5432, ssl: "require", group: undefined });
    expect(mssql.unsupported).toBeUndefined();
    expect(mssql.connection).toMatchObject({ engine: "mssql", host: "sql01", port: 1500, windowsAuth: true });
    expect(mssql.notes).toEqual([]);
    expect(files.connection.file).toBe("C:\\a.db");
    expect(files.notes.join()).toMatch(/first/);
  });

  it("keeps a SQL Server named instance and leaves its port to SQL Server Browser", () => {
    const text = [
      "Servers\\Express\\NetType<|||>3<|||>4",
      "Servers\\Express\\Host<|||>1<|||>sql01\\SQLEXPRESS",
      "Servers\\Express\\Port<|||>1<|||>1433",
      "Servers\\Fixed\\NetType<|||>3<|||>4",
      "Servers\\Fixed\\Host<|||>1<|||>sql01\\SQLEXPRESS,1500",
    ].join("\r\n");
    const [express, fixed] = parseHeidi(text);
    expect(express.connection).toMatchObject({ host: "sql01\\SQLEXPRESS", port: 0 });
    expect(express.notes).toEqual([]);
    expect(fixed.connection).toMatchObject({ host: "sql01\\SQLEXPRESS", port: 1500 });
  });

  it("rejects other files", () => {
    expect(() => parseHeidi("hello")).toThrow(/no HeidiSQL/);
  });
});

describe("pgpass", () => {
  it("reads entries with wildcards and escapes", () => {
    const list = parsePgpass("# comment\n*:*:*:postgres:pa\\:ss\npg.example.com:6432:sales:rep:x\n*:*:*:*:any\n");
    expect(list).toHaveLength(2);
    expect(list[0].connection).toMatchObject({ host: "localhost", port: 5432, database: "", user: "postgres", name: "postgres@localhost" });
    expect(list[0].password).toBe("pa:ss");
    expect(list[1].connection.name).toBe("rep@pg.example.com:6432/sales");
  });

  it("rejects other files", () => {
    expect(() => parsePgpass("not a pgpass file")).toThrow(/no pgpass/);
  });
});

describe("duplicates", () => {
  it("matches the same server and user", () => {
    const a = { ...emptyConnection(), host: "127.0.0.1", user: "root" };
    const b = { ...emptyConnection(), engine: "mysql" as const, host: "localhost", user: "ROOT" };
    expect(sameTarget(a, b)).toBe(true);
    expect(sameTarget(a, { ...b, database: "x" })).toBe(false);
    expect(sameTarget(a, { ...b, engine: "postgres" })).toBe(false);
  });

  it("numbers clashing names", () => {
    const taken = new Set(["shop"]);
    expect(uniqueName("Shop", taken)).toBe("Shop (2)");
    expect(uniqueName("Shop", taken)).toBe("Shop (3)");
  });
});
