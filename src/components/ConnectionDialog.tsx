import { useEffect, useState } from "react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { CircleAlert, CircleCheck, FilePlus2, FolderOpen, Plug, ShieldCheck, Waypoints, type LucideIcon } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { Segmented, Select, TextField, Toggle } from "./ui/Field";
import { EngineMark } from "./EngineMark";
import { api, errorText } from "../lib/api";
import { COLORS, ENGINE_ORDER, ENGINES, SSL_MODES, hasWindowsSignIn, shortVersion, usesWindowsSignIn } from "../lib/engines";
import type { Connection, Engine, SshSettings, SslMode } from "../lib/types";
import { blankSsh, connectConfig, secretKey, tunnelOn } from "../lib/workspace";
import { useServices } from "../app/services";
import { initialSshSecret, withSshPrompts } from "../app/sshPrompts";
import { cx } from "../lib/utils";
import { SshSection, TlsSection } from "./ConnectionSections";

interface Props {
  initial: Connection;
  isNew: boolean;
  /** Groups other connections use, offered as suggestions. */
  groups: string[];
  onCancel: () => void;
  /** `password` and `sshSecret` are null when they weren't changed. */
  onSave: (c: Connection, password: string | null, connect: boolean, createFile: boolean, sshSecret: string | null) => void;
}

type Section = "server" | "ssh" | "tls";

/** A SQL Server address like `host\SQLEXPRESS`: SQL Server Browser tells its port, so none is needed. */
const namedInstance = (c: Pick<Connection, "engine" | "host">) => c.engine === "mssql" && /\\\s*\S/.test(c.host);

/** Fills the form from an address like postgres://user:pass@host:5432/db?sslmode=require. */
function parseAddress(text: string): Partial<Connection> & { password?: string } | null {
  const m = /^(postgres(?:ql)?|mysql|mariadb):\/\//i.exec(text.trim());
  if (!m) return null;
  try {
    const url = new URL(text.trim().replace(/^[a-z]+:/i, "http:"));
    const scheme = m[1].toLowerCase();
    const engine: Engine = scheme.startsWith("postgres") ? "postgres" : scheme === "mariadb" ? "mariadb" : "mysql";
    const ssl = url.searchParams.get("sslmode") ?? url.searchParams.get("ssl-mode");
    const sslMap: Record<string, SslMode> = {
      disable: "disable",
      prefer: "prefer",
      require: "require",
      "verify-full": "verify-full",
      "verify-ca": "verify-full",
      required: "require",
      disabled: "disable",
      preferred: "prefer",
      verify_identity: "verify-full",
    };
    return {
      engine,
      host: url.hostname,
      port: url.port ? Number(url.port) : ENGINES[engine].defaultPort,
      user: decodeURIComponent(url.username),
      password: url.password ? decodeURIComponent(url.password) : undefined,
      database: decodeURIComponent(url.pathname.replace(/^\//, "")),
      ...(ssl && sslMap[ssl.toLowerCase()] ? { ssl: sslMap[ssl.toLowerCase()] } : {}),
    };
  } catch {
    return null;
  }
}

export function ConnectionDialog({ initial, isNew, groups, onCancel, onSave }: Props) {
  const services = useServices();
  const [c, setC] = useState<Connection>(initial);
  const [password, setPassword] = useState<string | null>(null);
  const [sshSecret, setSshSecret] = useState<string | null>(null);
  const [section, setSection] = useState<Section>("server");
  const ssh: SshSettings = c.ssh ?? blankSsh();
  const [createFile, setCreateFile] = useState(false);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const info = ENGINES[c.engine];
  const [windowsAccount, setWindowsAccount] = useState<string | null>(null);
  const windowsSignIn = usesWindowsSignIn(c);

  useEffect(() => {
    api.windowsUser().then(setWindowsAccount).catch(() => {});
  }, []);

  const set = (patch: Partial<Connection>) => {
    setC((prev) => ({ ...prev, ...patch }));
    setTest(null);
  };
  const setSsh = (patch: Partial<SshSettings>) => {
    setC((prev) => ({ ...prev, ssh: { ...(prev.ssh ?? blankSsh()), ...patch } }));
    setTest(null);
  };

  async function pickFile(name: string, extensions: string[]): Promise<string | null> {
    const path = await openDialog({
      filters: [
        { name, extensions },
        { name: "All files", extensions: ["*"] },
      ],
      multiple: false,
      directory: false,
    });
    return typeof path === "string" ? path : null;
  }

  function setEngine(engine: Engine) {
    const was = ENGINES[c.engine];
    const next = ENGINES[engine];
    const port = c.port === was.defaultPort || !c.port ? next.defaultPort : c.port;
    set({
      engine,
      port: namedInstance({ ...c, engine }) && port === next.defaultPort ? 0 : port,
      user: c.user === was.defaultUser || !c.user ? next.defaultUser : c.user,
    });
  }

  async function effectivePassword(): Promise<string> {
    if (windowsSignIn) return "";
    if (password !== null) return password;
    if (!c.savePassword) return "";
    return (await api.secretGet(secretKey(c.id)).catch(() => null)) ?? "";
  }

  async function runTest() {
    setTesting(true);
    setTest(null);
    try {
      const pw = await effectivePassword();
      // A new connection has nothing saved yet; an edited one may.
      const secret = sshSecret ?? (await initialSshSecret({ ...c, ssh: { ...ssh, savePassword: !isNew && ssh.savePassword } }, services));
      if (secret === null) return;
      const res = await withSshPrompts(c, services, secret, (s) => api.test(connectConfig(c, pw, createFile, s)));
      if (!res) return;
      const extras = [res.encrypted && "encrypted", res.tunneled && "through the SSH tunnel"].filter(Boolean).join(", ");
      setTest({
        ok: true,
        text: `Connected to ${ENGINES[c.engine].label} ${shortVersion(res.serverVersion)}${extras ? `, ${extras}` : ""}.`,
      });
    } catch (e) {
      setTest({ ok: false, text: errorText(e) });
    } finally {
      setTesting(false);
    }
  }

  async function browse(create: boolean) {
    const duck = c.engine === "duckdb";
    const filters = [
      duck
        ? { name: "DuckDB database", extensions: ["duckdb", "ddb", "db"] }
        : { name: "SQLite database", extensions: ["db", "sqlite", "sqlite3", "db3"] },
      { name: "All files", extensions: ["*"] },
    ];
    const path = create
      ? await saveDialog({ filters, defaultPath: duck ? "database.duckdb" : "database.db" })
      : await openDialog({ filters, multiple: false, directory: false });
    if (typeof path === "string") {
      set({ file: path, name: c.name || path.split(/[\\/]/).pop() || "" });
      setCreateFile(create);
    }
  }

  const missing =
    (info.network ? !c.host.trim() : !c.file.trim()) ||
    (tunnelOn(c) && (!ssh.host.trim() || !ssh.user.trim() || (ssh.auth === "key" && !ssh.keyFile.trim())));
  const save = (connect: boolean) =>
    onSave({ ...c, group: c.group?.trim() || undefined }, password, connect, createFile, sshSecret);
  const sectionTabs: { value: Section; label: string; icon: LucideIcon }[] = [
    { value: "server", label: "Server", icon: Plug },
    { value: "ssh", label: tunnelOn(c) ? "SSH tunnel · on" : "SSH tunnel", icon: Waypoints },
    { value: "tls", label: c.ssl !== "disable" && (c.sslCa || c.sslCert) ? "Certificates · set" : "Certificates", icon: ShieldCheck },
  ];

  return (
    <Modal
      title={isNew ? "New connection" : "Edit connection"}
      width="large"
      onClose={onCancel}
      closeOnBlanket={false}
      className="connection-dialog"
      footer={
        <>
          <div className="modal-footer-start">
            <Button iconBefore={Plug} loading={testing} disabled={missing} onClick={() => void runTest()}>
              Test
            </Button>
            {test && (
              <span className={cx("test-result", test.ok ? "is-ok" : "is-error")} role="status">
                {test.ok ? <CircleCheck size={14} aria-hidden="true" /> : <CircleAlert size={14} aria-hidden="true" />}
                <span>{test.ok ? test.text : "Couldn't connect"}</span>
              </span>
            )}
          </div>
          <Button appearance="subtle" onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={missing} onClick={() => save(false)}>
            Save
          </Button>
          <Button appearance="primary" disabled={missing} onClick={() => save(true)}>
            Save and connect
          </Button>
        </>
      }
    >
      <div className="conn-form">
        <fieldset className="engine-picker">
          <legend className="field-label">Database</legend>
          <div className="engine-grid" role="radiogroup" aria-label="Database engine">
            {ENGINE_ORDER.map((engine) => (
              <button
                key={engine}
                type="button"
                role="radio"
                aria-checked={c.engine === engine}
                className={cx("engine-card", c.engine === engine && "is-selected")}
                onClick={() => setEngine(engine)}
              >
                <EngineMark engine={engine} size="large" />
                <span className="engine-card-label">{ENGINES[engine].label}</span>
              </button>
            ))}
          </div>
          <p className="field-message">{info.description}</p>
        </fieldset>

        <div className="conn-row">
          <TextField
            label="Name"
            value={c.name}
            placeholder={info.network ? "Production, staging, local…" : "My database"}
            onChange={(e) => set({ name: e.target.value })}
            containerClassName="grow"
          />
          <TextField
            label="Group"
            value={c.group ?? ""}
            placeholder="None"
            list="connection-groups"
            autoComplete="off"
            containerClassName="group-field"
            onChange={(e) => set({ group: e.target.value })}
          />
          <datalist id="connection-groups">
            {groups.map((g) => (
              <option key={g} value={g} />
            ))}
          </datalist>
          <fieldset className="color-picker">
            <legend className="field-label">Colour</legend>
            <div className="swatches" role="radiogroup" aria-label="Colour tag">
              {COLORS.map((col) => (
                <button
                  key={col.value}
                  type="button"
                  role="radio"
                  aria-checked={c.color === col.value}
                  aria-label={col.label}
                  data-tooltip={col.label}
                  className={cx("swatch", `swatch-${col.value}`, `tag-${col.value}`, c.color === col.value && "is-selected")}
                  onClick={() => set({ color: col.value })}
                />
              ))}
            </div>
          </fieldset>
        </div>

        {info.network && (
          <Segmented label="Connection settings" value={section} options={sectionTabs} onChange={setSection} />
        )}
        {info.network && section === "ssh" ? (
          <SshSection
            ssh={ssh}
            isNew={isNew}
            secret={sshSecret}
            onChange={setSsh}
            onSecret={(v) => {
              setSshSecret(v);
              setTest(null);
            }}
            onBrowse={async () => {
              const path = await pickFile("Private key", ["pem", "key"]);
              if (path) setSsh({ keyFile: path });
            }}
          />
        ) : info.network && section === "tls" ? (
          <TlsSection
            c={c}
            onChange={set}
            pick={async (field) => {
              const path =
                field === "sslCert"
                  ? await pickFile("Certificate", ["pem", "crt", "cer", "p12", "pfx"])
                  : field === "sslKey"
                    ? await pickFile("Private key", ["pem", "key"])
                    : await pickFile("CA certificate", ["pem", "crt", "cer"]);
              if (path) set({ [field]: path });
            }}
          />
        ) : info.network ? (
          <>
            <div className="conn-row">
              <TextField
                label="Host"
                value={c.host}
                mono
                placeholder={c.engine === "mssql" ? "localhost or host\\INSTANCE" : "localhost or paste postgres://user@host/db"}
                containerClassName="grow"
                helper={
                  c.engine !== "mssql" && namedInstance({ engine: "mssql", host: c.host }) ? (
                    <>
                      <code>host\INSTANCE</code> is a SQL Server address.{" "}
                      <button type="button" className="link-button" onClick={() => setEngine("mssql")}>
                        Switch to SQL Server
                      </button>
                    </>
                  ) : undefined
                }
                onChange={(e) => {
                  const parsed = parseAddress(e.target.value);
                  if (parsed) {
                    const { password: pw, ...rest } = parsed;
                    set(rest);
                    if (pw !== undefined) setPassword(pw);
                  } else {
                    const host = e.target.value;
                    // Typing a named instance empties the default port, so SQL Server Browser is asked.
                    set(namedInstance({ engine: c.engine, host }) && c.port === info.defaultPort ? { host, port: 0 } : { host });
                  }
                }}
              />
              <TextField
                label="Port"
                value={String(c.port || "")}
                placeholder={namedInstance(c) ? "Auto" : undefined}
                mono
                inputMode="numeric"
                containerClassName="port"
                onChange={(e) => set({ port: Number(e.target.value.replace(/\D/g, "")) || 0 })}
              />
            </div>
            <div className="conn-row">
              {!(windowsSignIn && c.engine === "mssql") && (
                <TextField
                  label="User"
                  value={c.user}
                  autoComplete="off"
                  containerClassName="grow"
                  onChange={(e) => set({ user: e.target.value })}
                />
              )}
              {windowsSignIn ? (
                <div className="grow field">
                  <span className="field-label">Password</span>
                  <p className="winauth-note">
                    None needed: signs in as <b>{windowsAccount ?? "your Windows account"}</b>
                  </p>
                </div>
              ) : (
              <TextField
                label="Password"
                type="password"
                autoComplete="new-password"
                containerClassName="grow"
                value={password ?? ""}
                placeholder={!isNew && c.savePassword && password === null ? "Saved — leave empty to keep" : ""}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setTest(null);
                }}
              />
              )}
            </div>
            <div className="conn-row">
              <TextField
                label="Database"
                value={c.database}
                placeholder="Server default"
                containerClassName="grow"
                onChange={(e) => set({ database: e.target.value })}
              />
              <div className="grow">
                <Select
                  label="Encryption"
                  value={c.ssl}
                  options={SSL_MODES.map((m) => ({ value: m.value, label: m.label }))}
                  onChange={(ssl) => set({ ssl })}
                  helper={SSL_MODES.find((m) => m.value === c.ssl)?.description}
                />
              </div>
            </div>
            {hasWindowsSignIn(c.engine) && windowsAccount && (
              <Toggle
                checked={windowsSignIn}
                onChange={(windowsAuth) => set({ windowsAuth })}
                label="Sign in with Windows"
                description={
                  c.engine === "mssql"
                    ? `Uses your Windows account (${windowsAccount}), so no password is stored or sent.`
                    : `Uses your Windows account (${windowsAccount}) through MariaDB's GSSAPI plugin, so no password is stored or sent.`
                }
              />
            )}
            {!windowsSignIn && (
              <Toggle
                checked={c.savePassword}
                onChange={(savePassword) => set({ savePassword })}
                label="Remember password"
                description="Kept in Windows Credential Manager, never in the app's settings."
              />
            )}
          </>
        ) : (
          <div className="conn-row is-end">
            <TextField
              label="Database file"
              value={c.file}
              mono
              placeholder={c.engine === "duckdb" ? "C:\\path\\to\\database.duckdb" : "C:\\path\\to\\database.db"}
              containerClassName="grow"
              onChange={(e) => {
                set({ file: e.target.value });
                setCreateFile(false);
              }}
            />
            <Button iconBefore={FolderOpen} onClick={() => void browse(false)}>
              Open…
            </Button>
            <Button iconBefore={FilePlus2} onClick={() => void browse(true)}>
              New…
            </Button>
          </div>
        )}
        {(section === "server" || !info.network) && (
          <Toggle
            checked={c.readOnly}
            onChange={(readOnly) => set({ readOnly })}
            label="Read-only"
            description={
              c.engine === "mssql"
                ? "Atomiq Studio won't change rows or structure. SQL Server has no read-only session, so statements you run in a query tab still go through; use a login with read-only permissions for that."
                : "The database refuses every write. Safe for production."
            }
          />
        )}
        {test && !test.ok && (
          <div className="inline-error conn-error" role="alert">
            <p className="inline-error-title">The connection test failed</p>
            <p className="inline-error-body">{test.text}</p>
          </div>
        )}
      </div>
    </Modal>
  );
}
