import { describe, expect, it } from "vitest";
import { connectionForFile } from "./openFile";
import { emptyConnection } from "./storage";
import { blankSsh, connectConfig, unknownHostKey } from "./workspace";

describe("connectConfig", () => {
  it("sends the tunnel with the right secret for each sign-in", () => {
    const c = { ...emptyConnection(), ssh: { ...blankSsh(), enabled: true, host: " jump ", user: "me" } };
    const pw = connectConfig(c, "db", false, { secret: "s3cret", trust: ["SHA256:abc"] });
    expect(pw.ssh).toMatchObject({ host: "jump", port: 22, auth: "password", password: "s3cret", passphrase: "", jump: "", trustHostKeys: ["SHA256:abc"] });

    const key = connectConfig({ ...c, ssh: { ...c.ssh, auth: "key", keyFile: "C:\k" } }, "db", false, { secret: "pass" });
    expect(key.ssh).toMatchObject({ auth: "key", keyFile: "C:\k", password: "", passphrase: "pass", trustHostKeys: [] });

    const agent = connectConfig({ ...c, ssh: { ...c.ssh, auth: "agent", keyFile: "C:\k", jump: " me@bastion:2222 " } }, "db", false, { secret: "x" });
    expect(agent.ssh).toMatchObject({ auth: "agent", keyFile: "", password: "", passphrase: "", jump: "me@bastion:2222" });
  });

  it("leaves the tunnel out when it's off or for SQLite", () => {
    const on = { ...blankSsh(), enabled: true, host: "jump" };
    expect(connectConfig({ ...emptyConnection(), ssh: { ...on, enabled: false } }, "").ssh).toBeNull();
    expect(connectConfig({ ...emptyConnection(), engine: "sqlite", ssh: on }, "").ssh).toBeNull();
  });

  it("drops certificate files when encryption is off", () => {
    const c = { ...emptyConnection(), sslCa: " ca.pem ", sslCert: "c.pem", sslKey: "k.pem" };
    expect(connectConfig(c, "")).toMatchObject({ sslCa: "ca.pem", sslCert: "c.pem", sslKey: "k.pem" });
    expect(connectConfig({ ...c, ssl: "disable" }, "")).toMatchObject({ sslCa: "", sslCert: "", sslKey: "" });
  });
});

describe("unknownHostKey", () => {
  it("finds the fingerprint and host in the backend's error", () => {
    expect(unknownHostKey("ssh-unknown-host:SHA256:Zm9vYmFy+/= bastion:2222")).toEqual({ fingerprint: "SHA256:Zm9vYmFy+/=", host: "bastion:2222" });
    expect(unknownHostKey("Couldn't reach the SSH server")).toBeNull();
  });
});

describe("opening a database file from Explorer", () => {
  it("reuses the saved connection for that file, or makes one named after it", () => {
    const saved = { ...emptyConnection(), engine: "sqlite" as const, name: "Shop", file: "C:/Data/shop.db" };
    expect(connectionForFile([saved], "c:\\data\\SHOP.db", "sqlite")).toEqual({ connection: saved, isNew: false });
    const made = connectionForFile([saved], "C:\\Data\\stats.duckdb", "duckdb");
    expect(made.isNew).toBe(true);
    expect(made.connection).toMatchObject({ engine: "duckdb", name: "stats.duckdb", file: "C:\\Data\\stats.duckdb" });
  });
});
