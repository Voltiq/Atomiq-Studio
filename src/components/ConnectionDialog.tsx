import { useEffect, useState } from "react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { CircleAlert, CircleCheck, FilePlus2, FolderOpen, Plug } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { Select, TextField, Toggle } from "./ui/Field";
import { EngineMark } from "./EngineMark";
import { api, errorText } from "../lib/api";
import { COLORS, ENGINE_ORDER, ENGINES, SSL_MODES, shortVersion } from "../lib/engines";
import type { Connection, Engine, SslMode } from "../lib/types";
import { connectConfig, secretKey } from "../lib/workspace";
import { cx } from "../lib/utils";

interface Props {
  initial: Connection;
  isNew: boolean;
  onCancel: () => void;
  /** `password` is null when it wasn't changed. */
  onSave: (c: Connection, password: string | null, connect: boolean, createFile: boolean) => void;
}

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

export function ConnectionDialog({ initial, isNew, onCancel, onSave }: Props) {
  const [c, setC] = useState<Connection>(initial);
  const [password, setPassword] = useState<string | null>(null);
  const [createFile, setCreateFile] = useState(false);
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const info = ENGINES[c.engine];
  const [windowsAccount, setWindowsAccount] = useState<string | null>(null);
  const windowsSignIn = c.engine === "mariadb" && !!c.windowsAuth;

  useEffect(() => {
    api.windowsUser().then(setWindowsAccount).catch(() => {});
  }, []);

  const set = (patch: Partial<Connection>) => {
    setC((prev) => ({ ...prev, ...patch }));
    setTest(null);
  };

  function setEngine(engine: Engine) {
    const was = ENGINES[c.engine];
    const next = ENGINES[engine];
    set({
      engine,
      port: c.port === was.defaultPort || !c.port ? next.defaultPort : c.port,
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
      const res = await api.test(connectConfig(c, await effectivePassword(), createFile));
      setTest({
        ok: true,
        text: `Connected to ${ENGINES[c.engine].label} ${shortVersion(res.serverVersion)}${res.encrypted ? ", encrypted" : ""}.`,
      });
    } catch (e) {
      setTest({ ok: false, text: errorText(e) });
    } finally {
      setTesting(false);
    }
  }

  async function browse(create: boolean) {
    const filters = [
      { name: "SQLite database", extensions: ["db", "sqlite", "sqlite3", "db3"] },
      { name: "All files", extensions: ["*"] },
    ];
    const path = create
      ? await saveDialog({ filters, defaultPath: "database.db" })
      : await openDialog({ filters, multiple: false, directory: false });
    if (typeof path === "string") {
      set({ file: path, name: c.name || path.split(/[\\/]/).pop() || "" });
      setCreateFile(create);
    }
  }

  const missing = info.network ? !c.host.trim() : !c.file.trim();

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
          <Button disabled={missing} onClick={() => onSave(c, password, false, createFile)}>
            Save
          </Button>
          <Button appearance="primary" disabled={missing} onClick={() => onSave(c, password, true, createFile)}>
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

        {info.network ? (
          <>
            <div className="conn-row">
              <TextField
                label="Host"
                value={c.host}
                mono
                placeholder="localhost or paste postgres://user@host/db"
                containerClassName="grow"
                onChange={(e) => {
                  const parsed = parseAddress(e.target.value);
                  if (parsed) {
                    const { password: pw, ...rest } = parsed;
                    set(rest);
                    if (pw !== undefined) setPassword(pw);
                  } else set({ host: e.target.value });
                }}
              />
              <TextField
                label="Port"
                value={String(c.port || "")}
                mono
                inputMode="numeric"
                containerClassName="port"
                onChange={(e) => set({ port: Number(e.target.value.replace(/\D/g, "")) || 0 })}
              />
            </div>
            <div className="conn-row">
              <TextField
                label="User"
                value={c.user}
                autoComplete="off"
                containerClassName="grow"
                onChange={(e) => set({ user: e.target.value })}
              />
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
            {c.engine === "mariadb" && windowsAccount && (
              <Toggle
                checked={windowsSignIn}
                onChange={(windowsAuth) => set({ windowsAuth })}
                label="Sign in with Windows"
                description={`Uses your Windows account (${windowsAccount}) through MariaDB's GSSAPI plugin, so no password is stored or sent.`}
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
              placeholder={"C:\\path\\to\\database.db"}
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
        <Toggle
          checked={c.readOnly}
          onChange={(readOnly) => set({ readOnly })}
          label="Read-only"
          description="The database refuses every write. Safe for production."
        />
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
