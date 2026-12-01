import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { Code2, CopyPlus, Database, KeyRound, Lock, MonitorSmartphone, Plus, RefreshCw, Search, ShieldCheck, Trash2, UserRound, Users, Wand2 } from "lucide-react";
import { Button, IconButton } from "./ui/Button";
import { Lozenge, Spinner } from "./ui/Feedback";
import { Modal } from "./ui/Modal";
import { runPlan } from "./Designer";
import { useServices } from "../app/services";
import { errorText } from "../lib/api";
import { SqlFailure } from "../lib/client";
import { newKey } from "../lib/dialects/common";
import type { Plan } from "../lib/dialects/types";
import { mssqlAccountsFor, mysqlAccountsFor, postgresAccountsFor, type AccountSummary } from "../lib/accounts";
import { generatePassword, MASK, sortAccounts } from "../lib/accounts/types";
import {
  DATABASE_PRESETS,
  PRIVILEGE_GROUPS,
  readPattern,
  patternFor,
  type MyAccountDesign,
  type MyCatalog,
} from "../lib/accounts/mysql";
import {
  DATABASE_PRIVILEGES,
  PREDEFINED_ROLES,
  ROLE_ATTRIBUTES,
  SCHEMA_PRIVILEGES,
  SEQUENCE_PRIVILEGES,
  tablePrivileges,
  type PgCatalog,
  type PgObjects,
  type PgRoleDesign,
} from "../lib/accounts/postgres";
import {
  DATABASE_ROLES,
  OBJECT_PERMISSIONS,
  PERMISSIONS_FOR,
  SERVER_PERMISSIONS,
  SERVER_ROLES,
  type GrantState,
  type LoginKind,
  type MsCatalog,
  type MsDatabaseRow,
  type MsLoginDesign,
  type MsObjectGrant,
  type ObjectPermission,
} from "../lib/accounts/mssql";
import type { OpenSession } from "../lib/workspace";
import { plural } from "../lib/format";
import { cx } from "../lib/utils";
import { t, tx } from "../lib/i18n";
import { kindName } from "../lib/kindNames";

type Selection =
  | { kind: "existing"; account: AccountSummary }
  | { kind: "new"; role: boolean; copyOf?: AccountSummary; login?: LoginKind }
  | null;

/**
 * Accounts and their privileges: MySQL / MariaDB users and roles, Postgres
 * roles, SQL Server logins and server roles. A list on the left, the selected account's editor on the right; every
 * change is reviewed as SQL (passwords masked) before it runs.
 */
export function UsersSection({ session }: { session: OpenSession }) {
  const { client, dialect: d, connection } = session;
  const services = useServices();
  const api =
    d.family === "postgres" ? postgresAccountsFor() : d.family === "mssql" ? mssqlAccountsFor() : mysqlAccountsFor(connection.engine);
  const [list, setList] = useState<AccountSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // When the account may not read the user tables: what it can see of itself.
  const [ownGrants, setOwnGrants] = useState<string[] | null>(null);
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState<Selection>(null);
  const [showSystem, setShowSystem] = useState(false);
  const db = d.hasDatabases ? session.info.database : null;

  const load = useCallback(() => {
    setError(null);
    setOwnGrants(null);
    api
      .list(client)
      .then((l) => setList(sortAccounts(l)))
      .catch((e) => {
        const text = errorText(e);
        setError(text);
        // Access denied: MySQL's codes are the same in every server language.
        const code = e instanceof SqlFailure ? (e.error.code ?? "").split(" ")[0] : null;
        if (d.family === "mysql" && (["1044", "1142", "1143", "1227", "1370"].includes(code ?? "") || /denied/i.test(text)))
          client
            .rows("SHOW GRANTS")
            .then((rows) => setOwnGrants(rows.map((r) => Object.values(r)[0] ?? "").filter(Boolean)))
            .catch(() => setOwnGrants(null));
      });
  }, [api, client, d.family]);
  useEffect(load, [load]);

  const shown = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    return (list ?? []).filter(
      (a) => (showSystem || !a.system) && words.every((w) => `${a.name} ${a.host ?? ""} ${a.summary}`.toLowerCase().includes(w)),
    );
  }, [filter, list, showSystem]);

  async function remove(a: AccountSummary) {
    const label = a.host != null && a.host !== "" ? `${a.name}@${a.host}` : a.name;
    const typed = await services.prompt({
      title: a.kind === "role" ? t("Delete the role {0}?", label) : t("Delete the account {0}?", label),
      label: t("Type {0} to confirm", a.name),
      helper: t("It can no longer sign in, and its privileges are gone. This can't be undone."),
      confirmLabel: t("Delete"),
      appearance: "danger",
      validate: (v) => (v === a.name ? null : t("Type {0} exactly.", a.name)),
    });
    if (typed !== a.name) return;
    try {
      await client.exec(api.dropStatements(a), db);
      services.toast({ appearance: "success", title: t("Deleted {0}", label) });
      setSelected(null);
      load();
    } catch (e) {
      // 2BP01: other objects depend on the role. The message is in the server's language, the code isn't.
      const owned =
        d.family === "postgres" && ((e instanceof SqlFailure && e.error.code === "2BP01") || /owned by|depend/i.test(errorText(e)));
      services.toast({
        appearance: "error",
        title: t("Couldn't delete {0}", label),
        description: errorText(e),
        actions: owned
          ? [
              {
                label: t("Hand its objects to me and delete"),
                onClick: async () => {
                  try {
                    await client.exec([...postgresAccountsFor().cleanupStatements(a.name), ...api.dropStatements(a)], db, { transaction: true });
                    services.toast({ appearance: "success", title: t("Deleted {0}", label) });
                    setSelected(null);
                    load();
                  } catch (err) {
                    services.toast({ appearance: "error", title: t("Couldn't delete {0}", label), description: errorText(err) });
                  }
                },
              },
            ]
          : undefined,
      });
    }
  }

  if (error && !list && ownGrants)
    return (
      <div className="users-denied">
        <div className="inline-error dz-warning" role="note">
          <p className="inline-error-title">{t("This account can't manage users")}</p>
          <p className="inline-error-body">
            {tx(
              "Listing accounts needs read access to the {0} system database (or the CREATE USER privilege). Here is what {1} itself is allowed to do.",
              <code>mysql</code>,
              connection.user ? <strong>{connection.user}</strong> : t("this account"),
            )}
          </p>
        </div>
        <p className="users-denied-heading">{t("Your grants")}</p>
        <pre className="plan-raw users-denied-grants">{ownGrants.map((g) => `${g.replace(/(IDENTIFIED (?:BY PASSWORD|VIA \w+ USING)\s+)'[^']*'/gi, `$1'${MASK}'`)};`).join("\n")}</pre>
        <Button spacing="compact" iconBefore={RefreshCw} onClick={load}>
          {t("Try again")}
        </Button>
      </div>
    );
  if (error && !list)
    return (
      <div className="inline-error" role="alert">
        <p className="inline-error-title">{t("The accounts couldn't be read")}</p>
        <p className="inline-error-body">{error}</p>
        <Button spacing="compact" onClick={load}>
          {t("Try again")}
        </Button>
      </div>
    );
  if (!list)
    return (
      <div className="view-loading">
        <Spinner size={20} label={t("Loading accounts")} />
      </div>
    );

  const editable = !connection.readOnly;
  const current =
    selected?.kind === "existing" ? (list.find((a) => a.id === selected.account.id) ? selected : null) : selected;

  return (
    <div className="users">
      <aside className="users-list">
        <div className="users-list-head">
          <div className="explorer-filter users-filter">
            <Search size={14} aria-hidden="true" />
            <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t("Filter accounts")} aria-label={t("Filter accounts")} spellCheck={false} />
          </div>
          <IconButton icon={RefreshCw} label={t("Reload")} spacing="compact" onClick={load} />
        </div>
        {editable && d.family === "mssql" && (
          <div className="users-new">
            <Button spacing="compact" iconBefore={Plus} onClick={() => setSelected({ kind: "new", role: false, login: "sql" })}>
              {t("Login")}
            </Button>
            <Button
              spacing="compact"
              appearance="subtle"
              iconBefore={MonitorSmartphone}
              onClick={() => setSelected({ kind: "new", role: false, login: "windows" })}
            >
              Windows
            </Button>
            <Button spacing="compact" appearance="subtle" iconBefore={Users} onClick={() => setSelected({ kind: "new", role: true, login: "role" })}>
              {t("Role")}
            </Button>
          </div>
        )}
        {editable && d.family !== "mssql" && (
          <div className="users-new">
            <Button spacing="compact" iconBefore={Plus} onClick={() => setSelected({ kind: "new", role: false })}>
              {d.family === "postgres" ? t("Login role") : t("User")}
            </Button>
            <Button spacing="compact" appearance="subtle" iconBefore={Users} onClick={() => setSelected({ kind: "new", role: true })}>
              {d.family === "postgres" ? t("Group role") : t("Role")}
            </Button>
          </div>
        )}
        <ul className="users-items" role="listbox" aria-label={t("Accounts")}>
          {shown.map((a) => (
            <li
              key={a.id}
              role="option"
              aria-selected={current?.kind === "existing" && current.account.id === a.id}
              className={cx("users-item", current?.kind === "existing" && current.account.id === a.id && "is-active", a.system && "is-muted")}
              onClick={() => setSelected({ kind: "existing", account: a })}
            >
              <span className="users-icon">{a.kind === "role" || !a.canLogin ? <Users size={14} /> : <UserRound size={14} />}</span>
              <span className="users-text">
                <span className="users-name">
                  {a.name}
                  {a.host != null && a.host !== "" && <span className="users-host">@{a.host}</span>}
                </span>
                <span className="users-summary">{a.summary || t("No privileges")}</span>
              </span>
              <span className="users-badges">
                {a.you && <Lozenge appearance="information">{t("you")}</Lozenge>}
                {a.superuser && <Lozenge appearance="danger" icon={ShieldCheck}>{t("all")}</Lozenge>}
                {a.locked && <Lozenge appearance="warning" icon={Lock}>{t("locked")}</Lozenge>}
                {a.passwordExpired && <Lozenge appearance="warning">{t("expired")}</Lozenge>}
                {a.hasPassword === false && a.canLogin && <Lozenge appearance="warning">{t("no password")}</Lozenge>}
              </span>
            </li>
          ))}
        </ul>
        <label className="users-system">
          <input type="checkbox" checked={showSystem} onChange={(e) => setShowSystem(e.target.checked)} />
          {t("Show built-in accounts")}
        </label>
      </aside>

      <div className="users-editor">
        {!current ? (
          <div className="users-empty">
            <UserRound size={20} aria-hidden="true" />
            <p>{t("Choose an account to see and change what it can do.")}</p>
            <p className="is-muted">{t("{0} on this server.", plural(list.filter((a) => !a.system).length, "account"))}</p>
          </div>
        ) : d.family === "mssql" ? (
          <MsEditor
            key={current.kind === "existing" ? current.account.id : `new-${current.login ?? "sql"}`}
            session={session}
            account={current.kind === "existing" ? current.account : null}
            newKind={current.kind === "new" ? (current.login ?? "sql") : "sql"}
            readOnly={!editable || (current.kind === "existing" && current.account.system)}
            onDelete={current.kind === "existing" ? () => void remove(current.account) : undefined}
            onSaved={(name) => {
              load();
              setSelected(null);
              services.toast({ appearance: "success", title: t("Saved {0}", name) });
            }}
          />
        ) : d.family === "postgres" ? (
          <PgEditor
            key={current.kind === "existing" ? current.account.id : `new-${current.role}`}
            session={session}
            account={current.kind === "existing" ? current.account : null}
            asGroup={current.kind === "new" && current.role}
            readOnly={!editable || (current.kind === "existing" && current.account.system)}
            onDelete={current.kind === "existing" ? () => void remove(current.account) : undefined}
            onSaved={(name) => {
              load();
              setSelected(null);
              services.toast({ appearance: "success", title: t("Saved {0}", name) });
            }}
          />
        ) : (
          <MyEditor
            key={current.kind === "existing" ? current.account.id : `new-${current.role}-${current.copyOf?.id ?? ""}`}
            session={session}
            account={current.kind === "existing" ? current.account : null}
            copyOf={current.kind === "new" ? (current.copyOf ?? null) : null}
            asRole={current.kind === "new" && current.role}
            readOnly={!editable || (current.kind === "existing" && current.account.system)}
            onDelete={current.kind === "existing" ? () => void remove(current.account) : undefined}
            onCopy={current.kind === "existing" ? () => setSelected({ kind: "new", role: current.account.kind === "role", copyOf: current.account }) : undefined}
            onSaved={(name) => {
              load();
              setSelected(null);
              services.toast({ appearance: "success", title: t("Saved {0}", name) });
            }}
          />
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

function Field({ label, children, grow }: { label: string; children: ReactNode; grow?: boolean }) {
  return (
    <label className={cx("dz-field", grow && "dz-grow")}>
      <span className="field-label">{label}</span>
      {children}
    </label>
  );
}

function Check({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: string; disabled?: boolean }) {
  return (
    <label className={cx("priv", checked && "is-on", disabled && "is-disabled")} data-tooltip={hint}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

function toggle(list: string[], item: string, on: boolean): string[] {
  return on ? (list.includes(item) ? list : [...list, item]) : list.filter((x) => x !== item);
}

function PasswordField({
  value,
  onChange,
  existing,
  disabled,
}: {
  value: string | null;
  onChange: (v: string | null) => void;
  existing: boolean;
  disabled: boolean;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="pw-field">
      <input
        className="dz-input dz-mono"
        type={shown ? "text" : "password"}
        autoComplete="new-password"
        value={value ?? ""}
        disabled={disabled}
        placeholder={existing ? t("Leave empty to keep the current one") : ""}
        onChange={(e) => onChange(existing && e.target.value === "" ? null : e.target.value)}
      />
      <IconButton
        icon={Wand2}
        label={t("Generate a strong password")}
        spacing="compact"
        disabled={disabled}
        onClick={() => {
          onChange(generatePassword());
          setShown(true);
        }}
      />
      <Button spacing="compact" appearance="subtle" disabled={disabled || !value} onClick={() => setShown(!shown)}>
        {shown ? t("Hide") : t("Show")}
      </Button>
    </div>
  );
}

/** The review dialog and apply bar every editor shares. */
function useApply(session: OpenSession, onSaved: (name: string) => void) {
  const [review, setReview] = useState<{ plan: Plan; name: string } | null>(null);
  const [applying, setApplying] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const db = session.dialect.hasDatabases ? session.info.database : null;

  async function apply() {
    if (!review) return;
    setApplying(true);
    setFailure(null);
    try {
      await runPlan(session, review.plan, review.plan.database ?? db);
      const name = review.name;
      setReview(null);
      onSaved(name);
    } catch (e) {
      // Messages quote the statement as shown, so a password never appears.
      setFailure(errorText(e) + (e instanceof SqlFailure ? `\n\n${e.statement}` : ""));
    } finally {
      setApplying(false);
    }
  }

  const dialog = review && (
    <Modal
      title={t("Review changes to {0}", review.name)}
      width="large"
      closeOnBlanket={false}
      onClose={() => !applying && setReview(null)}
      footer={
        <>
          <div className="modal-footer-start">
            <span className="dz-tx">{review.plan.transactional ? t("Runs in one transaction.") : t("Runs statement by statement.")}{" "}{t("Passwords are shown as {0}.", MASK)}</span>
          </div>
          <Button appearance="subtle" disabled={applying} onClick={() => setReview(null)}>
            {t("Cancel")}
          </Button>
          <Button appearance="primary" loading={applying} onClick={() => void apply()}>
            {t("Apply")}
          </Button>
        </>
      }
    >
      <div className="dz-review">
        {review.plan.warnings.map((w) => (
          <div key={w} className="inline-error dz-warning" role="note">
            <p className="inline-error-body">{w}</p>
          </div>
        ))}
        <pre className="confirm-sql dz-sql">{(review.plan.display ?? review.plan.statements).map((s) => `${s};`).join("\n\n")}</pre>
        {failure && (
          <div className="inline-error conn-error" role="alert">
            <p className="inline-error-title">{t("Nothing was changed")}</p>
            <p className="inline-error-body">{failure}</p>
          </div>
        )}
      </div>
    </Modal>
  );
  return { open: (plan: Plan, name: string) => (setFailure(null), setReview({ plan, name })), dialog };
}

function EditorBar({
  problems,
  pending,
  onReview,
  extra,
}: {
  problems: string[];
  pending: number;
  onReview: () => void;
  extra?: ReactNode;
}) {
  const [showProblems, setShowProblems] = useState(false);
  return (
    <div className={cx("commit-bar", "dz-bar", showProblems && problems.length > 0 && "has-problems")}>
      <span className="commit-dot" aria-hidden="true" />
      <span className="commit-summary">
        <b>{pending ? plural(pending, "change") : t("No changes")}</b>
        <span className="commit-detail">{showProblems && problems.length ? problems[0] : problems.length ? t("{0} to fix", plural(problems.length, "thing")) : ""}</span>
      </span>
      <div className="commit-actions">
        {extra}
        <Button
          appearance="primary"
          spacing="compact"
          disabled={!pending && !problems.length}
          onClick={() => (problems.length ? setShowProblems(true) : onReview())}
        >
          {t("Review and apply")}
        </Button>
      </div>
    </div>
  );
}

function SqlButton({ load }: { load: () => Promise<string> }) {
  const [sql, setSql] = useState<string | null>(null);
  return (
    <>
      <Button spacing="compact" appearance="subtle" iconBefore={Code2} onClick={() => void load().then(setSql).catch((e) => setSql(errorText(e)))}>
        SQL
      </Button>
      {sql !== null && (
        <Modal title={t("The account as SQL")} width="large" onClose={() => setSql(null)}>
          <pre className="confirm-sql dz-sql">{sql}</pre>
        </Modal>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// MySQL / MariaDB
// ---------------------------------------------------------------------------

function MyEditor({
  session,
  account,
  copyOf,
  asRole,
  readOnly,
  onDelete,
  onCopy,
  onSaved,
}: {
  session: OpenSession;
  account: AccountSummary | null;
  copyOf: AccountSummary | null;
  asRole: boolean;
  readOnly: boolean;
  onDelete?: () => void;
  onCopy?: () => void;
  onSaved: (name: string) => void;
}) {
  const { client, connection } = session;
  const api = mysqlAccountsFor(connection.engine);
  const [cat, setCat] = useState<MyCatalog | null>(null);
  const [initial, setInitial] = useState<string>("");
  const [dz, setDz] = useState<MyAccountDesign | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newDb, setNewDb] = useState("");
  const { open, dialog } = useApply(session, onSaved);

  useEffect(() => {
    let alive = true;
    (async () => {
      const c = await api.catalog(client);
      const source = account ?? copyOf;
      const details = source ? await api.details(client, source.name, source.host ?? "", source.kind) : null;
      const design = account && details ? api.design(details) : copyOf && details ? api.copyDesign(details) : api.design(null, asRole ? "role" : "user");
      if (!alive) return;
      setCat(c);
      setDz(design);
      setInitial(JSON.stringify(design));
    })().catch((e) => alive && setError(errorText(e)));
    return () => {
      alive = false;
    };
  }, [account, api, asRole, client, copyOf]);

  if (error) return <p className="inline-error-body users-pad">{error}</p>;
  if (!dz || !cat)
    return (
      <div className="view-loading">
        <Spinner size={20} />
      </div>
    );

  const set = (patch: Partial<MyAccountDesign>) => setDz({ ...dz, ...patch });
  const problems = api.validate(dz);
  const changed = JSON.stringify(dz) !== initial;
  let plan: Plan | null = null;
  if (!problems.length && changed) {
    try {
      plan = api.plan(dz, cat);
    } catch {
      plan = null;
    }
  }
  const isRole = dz.kind === "role";
  const grouped = new Set(PRIVILEGE_GROUPS.flatMap((g) => g.privileges));
  const all = cat.privileges.map((p) => p.name);
  const groups = [
    ...PRIVILEGE_GROUPS.map((g) => ({ ...g, privileges: g.privileges.filter((p) => all.includes(p)) })),
    { id: "admin", label: t("Administration"), privileges: all.filter((p) => !grouped.has(p)) },
  ].filter((g) => g.privileges.length);
  const describe = (p: string) => cat.privileges.find((x) => x.name === p)?.description || undefined;
  const everything = all.every((p) => dz.global.privileges.includes(p));
  const free = cat.databases.filter((n) => !dz.databases.some((g) => readPattern(g.pattern).name === n));

  return (
    <div className="designer">
      <div className="designer-scroll users-scroll">
        <section className="struct-card dz-card">
          <h2 className="struct-title">
            {isRole ? <Users size={14} aria-hidden="true" /> : <UserRound size={14} aria-hidden="true" />}
            {dz.original ? `${dz.original.name}${dz.original.host ? `@${dz.original.host}` : ""}` : isRole ? t("New role") : t("New user")}
            <span className="toolbar-spacer" />
            {dz.original && <SqlButton load={async () => dz.original!.sql} />}
            {onCopy && !readOnly && (
              <Button spacing="compact" appearance="subtle" iconBefore={CopyPlus} onClick={onCopy}>
                {t("Copy")}
              </Button>
            )}
            {onDelete && !readOnly && (
              <Button spacing="compact" appearance="subtle" iconBefore={Trash2} onClick={onDelete}>
                {t("Delete")}
              </Button>
            )}
          </h2>
          <div className="dz-table-props">
            <Field label={t("Name")} grow>
              <input className="dz-input dz-mono" value={dz.name} disabled={readOnly} spellCheck={false} onChange={(e) => set({ name: e.target.value })} />
            </Field>
            {!(isRole && cat.maria) && (
              <Field label={t("Signs in from (host)")}>
                <input
                  className="dz-input dz-mono"
                  value={dz.host}
                  disabled={readOnly}
                  spellCheck={false}
                  placeholder={t("% for anywhere")}
                  onChange={(e) => set({ host: e.target.value })}
                />
              </Field>
            )}
            {!isRole && (
              <Field label={dz.original ? t("New password") : t("Password")} grow>
                <PasswordField value={dz.password} existing={!!dz.original} disabled={readOnly} onChange={(password) => set({ password })} />
              </Field>
            )}
          </div>
          {!isRole && (
            <div className="users-flags">
              <Check label={t("Locked (can't sign in)")} checked={dz.locked} disabled={readOnly} onChange={(locked) => set({ locked })} />
              <Check label={t("Must change password at next sign-in")} checked={dz.expirePassword} disabled={readOnly} onChange={(expirePassword) => set({ expirePassword })} />
              <label className="users-inline">
                {t("Encryption")}
                <select className="dz-input" value={dz.ssl} disabled={readOnly || dz.ssl === "SPECIFIED"} onChange={(e) => set({ ssl: e.target.value })}>
                  <option value="NONE">{t("Not required")}</option>
                  <option value="SSL">{t("Required")}</option>
                  <option value="X509">{t("Client certificate")}</option>
                  {dz.ssl === "SPECIFIED" && <option value="SPECIFIED">{t("Specific certificate rules")}</option>}
                </select>
              </label>
              {dz.original?.plugin && <span className="users-plugin">{dz.original.multiAuth ? t("signs in with {0} (and other ways)", dz.original.plugin) : t("signs in with {0}", dz.original.plugin)}</span>}
            </div>
          )}
        </section>

        <section className="struct-card dz-card">
          <h2 className="struct-title">
            <KeyRound size={14} aria-hidden="true" />
            {t("Server-wide privileges")}
            <span className="toolbar-spacer" />
            {!readOnly && (
              <Button
                spacing="compact"
                appearance="subtle"
                onClick={() => set({ global: { ...dz.global, privileges: everything ? [] : [...all] } })}
              >
                {everything ? t("Clear all") : t("Grant all")}
              </Button>
            )}
          </h2>
          <div className="priv-groups">
            {groups.map((g) => (
              <div key={g.id} className="priv-group">
                <p className="settings-title">{g.label}</p>
                <div className="priv-grid">
                  {g.privileges.map((p) => (
                    <Check
                      key={p}
                      label={p}
                      hint={describe(p)}
                      checked={dz.global.privileges.includes(p)}
                      disabled={readOnly}
                      onChange={(on) => set({ global: { ...dz.global, privileges: toggle(dz.global.privileges, p, on) } })}
                    />
                  ))}
                </div>
              </div>
            ))}
            <Check
              label={t("Can grant its privileges to others (GRANT OPTION)")}
              checked={dz.global.grantOption}
              disabled={readOnly}
              onChange={(grantOption) => set({ global: { ...dz.global, grantOption } })}
            />
          </div>
        </section>

        <section className="struct-card dz-card">
          <h2 className="struct-title">
            {t("Databases")}{" "}<span className="struct-count">{dz.databases.length}</span>
            <span className="toolbar-spacer" />
            {!readOnly && (
              <span className="users-add">
                <input
                  className="dz-input dz-mono"
                  list="atomiq-db-names"
                  value={newDb}
                  placeholder={t("database or pattern%")}
                  onChange={(e) => setNewDb(e.target.value)}
                />
                <datalist id="atomiq-db-names">
                  {free.map((n) => (
                    <option key={n} value={n} />
                  ))}
                </datalist>
                <Button
                  spacing="compact"
                  appearance="subtle"
                  iconBefore={Plus}
                  disabled={!newDb.trim()}
                  onClick={() => {
                    const name = newDb.trim();
                    // A known database name means exactly that database; anything else is a pattern as typed.
                    const pattern = cat.databases.includes(name) ? patternFor(name) : name;
                    set({ databases: [...dz.databases, { key: newKey(), pattern, privileges: ["SELECT"], grantOption: false, original: null }] });
                    setNewDb("");
                  }}
                >
                  {t("Add")}
                </Button>
              </span>
            )}
          </h2>
          {dz.databases.length === 0 ? (
            <p className="struct-empty">{t("No privileges on single databases.")}</p>
          ) : (
            dz.databases.map((g) => {
              const { name, wildcard } = readPattern(g.pattern);
              const setG = (patch: Partial<typeof g>) => set({ databases: dz.databases.map((x) => (x.key === g.key ? { ...x, ...patch } : x)) });
              return (
                <div key={g.key} className={cx("db-grant", !g.original && "is-new")}>
                  <div className="db-grant-head">
                    <b className="dz-mono">{name}</b>
                    {wildcard && <Lozenge appearance="information" title={t("Matches every database whose name fits the pattern")}>{t("pattern")}{" "}{g.pattern}</Lozenge>}
                    <span className="toolbar-spacer" />
                    {!readOnly &&
                      DATABASE_PRESETS.map((p) => (
                        <Button key={p.id} spacing="compact" appearance="subtle" onClick={() => setG({ privileges: p.privileges.filter((x) => cat.databaseLevel.includes(x)) })}>
                          {p.label}
                        </Button>
                      ))}
                    {!readOnly && (
                      <IconButton icon={Trash2} label={t("Remove privileges on {0}", name)} spacing="compact" onClick={() => set({ databases: dz.databases.filter((x) => x.key !== g.key) })} />
                    )}
                  </div>
                  <div className="priv-grid">
                    {cat.databaseLevel.map((p) => (
                      <Check key={p} label={p} hint={describe(p)} checked={g.privileges.includes(p)} disabled={readOnly} onChange={(on) => setG({ privileges: toggle(g.privileges, p, on) })} />
                    ))}
                    <Check label="GRANT OPTION" checked={g.grantOption} disabled={readOnly} onChange={(grantOption) => setG({ grantOption })} />
                  </div>
                </div>
              );
            })
          )}
        </section>

        {dz.objects.length > 0 && (
          <section className="struct-card dz-card">
            <h2 className="struct-title">
              {t("Tables, columns and routines")}{" "}<span className="struct-count">{dz.objects.length}</span>
            </h2>
            <table className="struct-table">
              <tbody>
                {dz.objects.map((o) => (
                  <tr key={o.key} className={cx(o.removed && "is-removed")}>
                    <td className="is-name">
                      {o.database}.{o.name}
                      <span className="is-muted"> · {o.kind === "routine" ? (o.routineType ?? "routine").toLowerCase() : o.kind}</span>
                    </td>
                    <td className="is-mono">
                      {o.kind === "column" ? o.columns.map((c) => `${c.privilege} (${c.columns.join(", ")})`).join(", ") : o.privileges.join(", ")}
                    </td>
                    <td className="dz-actions">
                      {!readOnly && (
                        <Button
                          spacing="compact"
                          appearance="subtle"
                          onClick={() => set({ objects: dz.objects.map((x) => (x.key === o.key ? { ...x, removed: !x.removed } : x)) })}
                        >
                          {o.removed ? t("Keep") : t("Revoke")}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {cat.roles.length > 0 && (
          <section className="struct-card dz-card">
            <h2 className="struct-title">
              <Users size={14} aria-hidden="true" />
              {t("Roles")}
            </h2>
            <div className="priv-grid users-pad">
              {cat.roles
                .filter((r) => !(r.name === dz.name && (r.host ?? "") === dz.host))
                .map((r) => {
                  const on = dz.roles.some((x) => x.name === r.name && x.host === r.host);
                  return (
                    <Check
                      key={`${r.name}@${r.host ?? ""}`}
                      label={r.host ? `${r.name}@${r.host}` : r.name}
                      checked={on}
                      disabled={readOnly}
                      onChange={(v) =>
                        set({
                          roles: v ? [...dz.roles, r] : dz.roles.filter((x) => !(x.name === r.name && x.host === r.host)),
                          defaultRole: !v && dz.defaultRole?.name === r.name ? null : dz.defaultRole,
                        })
                      }
                    />
                  );
                })}
            </div>
            {!isRole && dz.roles.length > 0 && (
              <label className="users-inline users-pad">
                {t("Active at sign-in")}
                <select
                  className="dz-input"
                  disabled={readOnly}
                  value={dz.defaultRole ? `${dz.defaultRole.name}@${dz.defaultRole.host ?? ""}` : ""}
                  onChange={(e) => set({ defaultRole: dz.roles.find((r) => `${r.name}@${r.host ?? ""}` === e.target.value) ?? null })}
                >
                  <option value="">{t("None")}</option>
                  {dz.roles.map((r) => (
                    <option key={`${r.name}@${r.host ?? ""}`} value={`${r.name}@${r.host ?? ""}`}>
                      {r.host ? `${r.name}@${r.host}` : r.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </section>
        )}

        {!isRole && (
          <section className="struct-card dz-card">
            <h2 className="struct-title">{t("Limits per hour")}</h2>
            <div className="dz-table-props">
              {(
                [
                  ["queries", t("Queries")],
                  ["updates", t("Updates")],
                  ["connections", t("Connections")],
                  ["userConnections", t("Open at once")],
                ] as const
              ).map(([k, label]) => (
                <Field key={k} label={label}>
                  <input
                    className="dz-input dz-mono"
                    inputMode="numeric"
                    value={dz.limits[k] || ""}
                    placeholder={t("No limit")}
                    disabled={readOnly}
                    onChange={(e) => set({ limits: { ...dz.limits, [k]: Number(e.target.value.replace(/\D/g, "")) || 0 } })}
                  />
                </Field>
              ))}
            </div>
          </section>
        )}
      </div>
      {!readOnly && (
        <EditorBar problems={problems} pending={plan?.statements.length ?? 0} onReview={() => plan && open(plan, dz.name)} />
      )}
      {dialog}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Postgres
// ---------------------------------------------------------------------------

function PgEditor({
  session,
  account,
  asGroup,
  readOnly,
  onDelete,
  onSaved,
}: {
  session: OpenSession;
  account: AccountSummary | null;
  asGroup: boolean;
  readOnly: boolean;
  onDelete?: () => void;
  onSaved: (name: string) => void;
}) {
  const { client } = session;
  const api = postgresAccountsFor();
  const [cat, setCat] = useState<PgCatalog | null>(null);
  const [initial, setInitial] = useState("");
  const [dz, setDz] = useState<PgRoleDesign | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { open, dialog } = useApply(session, onSaved);

  useEffect(() => {
    let alive = true;
    (async () => {
      const c = await api.catalog(client);
      const details = account ? await api.details(client, account.name) : null;
      const design = api.design(details, c, !asGroup);
      if (!alive) return;
      setCat(c);
      setDz(design);
      setInitial(JSON.stringify(design));
    })().catch((e) => alive && setError(errorText(e)));
    return () => {
      alive = false;
    };
  }, [account, api, asGroup, client]);

  if (error) return <p className="inline-error-body users-pad">{error}</p>;
  if (!dz || !cat)
    return (
      <div className="view-loading">
        <Spinner size={20} />
      </div>
    );

  const set = (patch: Partial<PgRoleDesign>) => setDz({ ...dz, ...patch });
  const problems = api.validate(dz);
  const changed = JSON.stringify(dz) !== initial;
  let plan: Plan | null = null;
  if (!problems.length && changed) {
    try {
      plan = api.plan(dz, cat);
    } catch {
      plan = null;
    }
  }
  const others = cat.roles.filter((r) => r.name !== dz.name);
  const predefined = others.filter((r) => r.system && PREDEFINED_ROLES[r.name]);
  const regular = others.filter((r) => !r.system);

  return (
    <div className="designer">
      <div className="designer-scroll users-scroll">
        <section className="struct-card dz-card">
          <h2 className="struct-title">
            {dz.canLogin ? <UserRound size={14} aria-hidden="true" /> : <Users size={14} aria-hidden="true" />}
            {dz.original ? dz.original.name : dz.canLogin ? t("New login role") : t("New group role")}
            <span className="toolbar-spacer" />
            {dz.original && <SqlButton load={async () => api.script(dz.original!)} />}
            {onDelete && !readOnly && (
              <Button spacing="compact" appearance="subtle" iconBefore={Trash2} onClick={onDelete}>
                {t("Delete")}
              </Button>
            )}
          </h2>
          <div className="dz-table-props">
            <Field label={t("Name")} grow>
              <input className="dz-input dz-mono" value={dz.name} disabled={readOnly} spellCheck={false} onChange={(e) => set({ name: e.target.value })} />
            </Field>
            <Field label={dz.original ? t("New password") : t("Password")} grow>
              <PasswordField
                value={dz.password}
                existing={!!dz.original}
                disabled={readOnly || dz.removePassword}
                onChange={(password) => set({ password })}
              />
            </Field>
          </div>
          <div className="users-flags">
            <Check label={t("Can sign in")} checked={dz.canLogin} disabled={readOnly} onChange={(canLogin) => set({ canLogin })} />
            {dz.original?.hasPassword && (
              <Check label={t("Remove the password")} checked={dz.removePassword} disabled={readOnly} onChange={(removePassword) => set({ removePassword, password: null })} />
            )}
            <label className="users-inline">
              {t("Connection limit")}
              <input
                className="dz-input dz-mono users-narrow"
                inputMode="numeric"
                value={dz.connectionLimit < 0 ? "" : String(dz.connectionLimit)}
                placeholder={t("None")}
                disabled={readOnly}
                onChange={(e) => set({ connectionLimit: e.target.value.trim() === "" ? -1 : Number(e.target.value.replace(/\D/g, "")) })}
              />
            </label>
            <label className="users-inline">
              {t("Password expires")}
              <input
                className="dz-input dz-mono"
                type="date"
                value={dz.validUntil.slice(0, 10)}
                disabled={readOnly}
                onChange={(e) => set({ validUntil: e.target.value })}
              />
            </label>
          </div>
          <div className="dz-table-props">
            <Field label={t("Comment")} grow>
              <input className="dz-input" value={dz.comment} disabled={readOnly} onChange={(e) => set({ comment: e.target.value })} />
            </Field>
          </div>
        </section>

        <section className="struct-card dz-card">
          <h2 className="struct-title">
            <ShieldCheck size={14} aria-hidden="true" />
            {t("Attributes")}
          </h2>
          <div className="priv-grid users-pad">
            {ROLE_ATTRIBUTES.map((a) => (
              <Check key={a.key} label={a.label} hint={a.description} checked={dz[a.key]} disabled={readOnly} onChange={(v) => set({ [a.key]: v })} />
            ))}
          </div>
        </section>

        <section className="struct-card dz-card">
          <h2 className="struct-title">
            {t("Databases")}{" "}<span className="struct-count">{dz.databases.length}</span>
          </h2>
          <table className="struct-table">
            <thead>
              <tr>
                <th>{t("Database")}</th>
                {DATABASE_PRIVILEGES.map((p) => (
                  <th key={p} className="dz-check">
                    {p}
                  </th>
                ))}
                <th className="dz-check">{t("Grant")}</th>
                <th>{t("Also for everyone")}</th>
              </tr>
            </thead>
            <tbody>
              {dz.databases.map((row) => {
                const owner = dz.original?.owns.includes(row.name);
                const everyone = cat.databases.find((x) => x.name === row.name)?.everyone ?? [];
                const setRow = (patch: Partial<typeof row>) => set({ databases: dz.databases.map((x) => (x.name === row.name ? { ...x, ...patch } : x)) });
                return (
                  <tr key={row.name}>
                    <td className="is-name">
                      {row.name}
                      {owner && <Lozenge appearance="information">{t("owner")}</Lozenge>}
                    </td>
                    {DATABASE_PRIVILEGES.map((p) => (
                      <td key={p} className="dz-check">
                        <input
                          type="checkbox"
                          checked={owner || row.privileges.includes(p)}
                          disabled={readOnly || owner}
                          aria-label={t("{0} on {1}", p, row.name)}
                          onChange={(e) => setRow({ privileges: toggle(row.privileges, p, e.target.checked) })}
                        />
                      </td>
                    ))}
                    <td className="dz-check">
                      <input
                        type="checkbox"
                        checked={row.grantOption}
                        disabled={readOnly || owner}
                        aria-label={t("Grant option on {0}", row.name)}
                        onChange={(e) => setRow({ grantOption: e.target.checked })}
                      />
                    </td>
                    <td className="is-muted is-mono">{everyone.join(", ") || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <PgObjectGrants
            session={session}
            role={dz.original?.name ?? null}
            cat={cat}
            objects={dz.objects}
            readOnly={readOnly}
            onObjects={(objects) => setDz((prev) => prev && { ...prev, objects })}
          />
        </section>

        {(regular.length > 0 || predefined.length > 0) && (
          <section className="struct-card dz-card">
            <h2 className="struct-title">
              <Users size={14} aria-hidden="true" />
              {t("Member of")}
            </h2>
            {regular.length > 0 && (
              <div className="priv-grid users-pad">
                {regular.map((r) => (
                  <Check
                    key={r.name}
                    label={r.name}
                    hint={r.description ?? undefined}
                    checked={dz.memberOf.includes(r.name)}
                    disabled={readOnly}
                    onChange={(v) => set({ memberOf: toggle(dz.memberOf, r.name, v) })}
                  />
                ))}
              </div>
            )}
            {predefined.length > 0 && (
              <>
                <p className="settings-title users-pad">{t("Built-in roles")}</p>
                <div className="priv-grid users-pad">
                  {predefined.map((r) => (
                    <Check
                      key={r.name}
                      label={r.name}
                      hint={PREDEFINED_ROLES[r.name]}
                      checked={dz.memberOf.includes(r.name)}
                      disabled={readOnly}
                      onChange={(v) => set({ memberOf: toggle(dz.memberOf, r.name, v) })}
                    />
                  ))}
                </div>
              </>
            )}
          </section>
        )}
      </div>
      {!readOnly && <EditorBar problems={problems} pending={plan?.statements.length ?? 0} onReview={() => plan && open(plan, dz.name)} />}
      {dialog}
    </div>
  );
}

// ---------------------------------------------------------------------------
// SQL Server
// ---------------------------------------------------------------------------

const KIND_TITLE: Record<LoginKind, string> = {
  sql: t("New SQL login"),
  windows: t("New Windows login"),
  group: t("New Windows group"),
  role: t("New server role"),
};
const KIND_BADGE: Record<LoginKind, string> = { sql: t("SQL login"), windows: t("Windows login"), group: t("Windows group"), role: t("server role") };

function MsEditor({
  session,
  account,
  newKind,
  readOnly,
  onDelete,
  onSaved,
}: {
  session: OpenSession;
  account: AccountSummary | null;
  newKind: LoginKind;
  readOnly: boolean;
  onDelete?: () => void;
  onSaved: (name: string) => void;
}) {
  const { client } = session;
  const api = mssqlAccountsFor();
  const [cat, setCat] = useState<MsCatalog | null>(null);
  const [initial, setInitial] = useState("");
  const [dz, setDz] = useState<MsLoginDesign | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newDb, setNewDb] = useState("");
  const { open, dialog } = useApply(session, onSaved);

  useEffect(() => {
    let alive = true;
    (async () => {
      const c = await api.catalog(client);
      const details = account ? await api.details(client, account.name) : null;
      const design = api.design(details, newKind);
      if (!alive) return;
      setCat(c);
      setDz(design);
      setInitial(JSON.stringify(design));
    })().catch((e) => alive && setError(errorText(e)));
    return () => {
      alive = false;
    };
  }, [account, api, client, newKind]);

  if (error) return <p className="inline-error-body users-pad">{error}</p>;
  if (!dz || !cat)
    return (
      <div className="view-loading">
        <Spinner size={20} />
      </div>
    );

  const set = (patch: Partial<MsLoginDesign>) => setDz({ ...dz, ...patch });
  const problems = api.validate(dz);
  const changed = JSON.stringify(dz) !== initial;
  let plan: Plan | null = null;
  if (!problems.length && changed) {
    try {
      plan = api.plan(dz, cat);
    } catch {
      plan = null;
    }
  }
  const o = dz.original;
  const isRole = dz.kind === "role";
  const isSql = dz.kind === "sql";
  const windows = dz.kind === "windows" || dz.kind === "group";
  const roles = cat.serverRoles.filter((r) => r.name !== dz.name.trim());
  const fixed = roles.filter((r) => r.fixed && !r.name.startsWith("##"));
  // SQL Server 2022's granular roles, ##MS_ServerStateReader## and the like.
  const granular = roles.filter((r) => r.fixed && r.name.startsWith("##"));
  const custom = roles.filter((r) => !r.fixed);
  const freeDbs = cat.databases.filter((x) => !dz.databases.some((r) => r.database === x.name));
  // sa is always sysadmin; SQL Server won't add it to or remove it from any role.
  const rolesLocked = readOnly || o?.name.toLowerCase() === "sa";

  return (
    <div className="designer">
      <div className="designer-scroll users-scroll">
        <section className="struct-card dz-card">
          <h2 className="struct-title">
            {isRole ? <Users size={14} aria-hidden="true" /> : <UserRound size={14} aria-hidden="true" />}
            {o ? o.name : KIND_TITLE[dz.kind]}
            {o && <Lozenge appearance="default">{KIND_BADGE[o.kind]}</Lozenge>}
            <span className="toolbar-spacer" />
            {o && (
              <SqlButton
                load={async () => {
                  const users = o.databases.filter((u) => u.user !== "dbo");
                  const lists = await Promise.all(users.map((u) => api.objects(client, u.database, u.user)));
                  return api.script(o, Object.fromEntries(users.map((u, i) => [u.database, lists[i]])));
                }}
              />
            )}
            {onDelete && !readOnly && (
              <Button spacing="compact" appearance="subtle" iconBefore={Trash2} onClick={onDelete}>
                {t("Delete")}
              </Button>
            )}
          </h2>
          {isSql && cat.windowsOnly && (
            <div className="inline-error dz-warning users-pad" role="note">
              <p className="inline-error-body">
                {t("This server only accepts Windows sign-in, so SQL logins can't connect until it's switched to “SQL Server and Windows Authentication mode”.")}
              </p>
            </div>
          )}
          <div className="dz-table-props">
            <Field label={windows ? t("Windows account (DOMAIN\\name)") : t("Name")} grow>
              <input
                className="dz-input dz-mono"
                value={dz.name}
                disabled={readOnly}
                spellCheck={false}
                placeholder={windows ? "CONTOSO\\anna" : ""}
                onChange={(e) => set({ name: e.target.value })}
              />
            </Field>
            {isSql && (
              <Field label={o ? t("New password") : t("Password")} grow>
                <PasswordField value={dz.password} existing={!!o} disabled={readOnly} onChange={(password) => set({ password })} />
              </Field>
            )}
            {!isRole && (
              <Field label={t("Default database")}>
                <select className="dz-input" value={dz.defaultDatabase} disabled={readOnly} onChange={(e) => set({ defaultDatabase: e.target.value })}>
                  {[...new Set(["master", dz.defaultDatabase, ...cat.databases.map((x) => x.name)])].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </Field>
            )}
          </div>
          {!isRole && (
            <div className="users-flags">
              <Check label={t("Disabled (can't sign in)")} checked={dz.disabled} disabled={readOnly} onChange={(disabled) => set({ disabled })} />
              {isSql && (
                <>
                  <Check
                    label={t("Windows password policy")}
                    hint={t("Passwords must meet the Windows rules for length and complexity, and repeated wrong passwords lock the login.")}
                    checked={dz.checkPolicy}
                    disabled={readOnly}
                    onChange={(checkPolicy) =>
                      set({ checkPolicy, checkExpiration: checkPolicy && dz.checkExpiration, mustChange: checkPolicy && dz.mustChange })
                    }
                  />
                  <Check
                    label={t("Password expires")}
                    checked={dz.checkExpiration}
                    disabled={readOnly || !dz.checkPolicy}
                    onChange={(checkExpiration) => set({ checkExpiration, mustChange: checkExpiration && dz.mustChange })}
                  />
                  <Check
                    label={t("Must change password at next sign-in")}
                    checked={dz.mustChange}
                    disabled={readOnly || !dz.checkExpiration}
                    onChange={(mustChange) => set({ mustChange })}
                  />
                  {o?.locked && <Check label={t("Unlock")} checked={dz.unlock} disabled={readOnly} onChange={(unlock) => set({ unlock })} />}
                </>
              )}
              {o?.locked && (
                <Lozenge appearance="warning" icon={Lock}>
                  {t("locked after wrong passwords")}
                </Lozenge>
              )}
              {o?.expired && <Lozenge appearance="warning">{t("password expired")}</Lozenge>}
            </div>
          )}
        </section>

        <section className="struct-card dz-card">
          <h2 className="struct-title">
            <ShieldCheck size={14} aria-hidden="true" />
            {t("Server roles")}
          </h2>
          <div className="priv-grid users-pad">
            {fixed.map((r) => (
              <Check
                key={r.name}
                label={r.name}
                hint={SERVER_ROLES[r.name]}
                checked={dz.memberOf.includes(r.name)}
                disabled={rolesLocked}
                onChange={(v) => set({ memberOf: toggle(dz.memberOf, r.name, v) })}
              />
            ))}
          </div>
          {granular.length > 0 && (
            <>
              <p className="settings-title users-pad">{t("Granular roles")}</p>
              <div className="priv-grid users-pad">
                {granular.map((r) => (
                  <Check
                    key={r.name}
                    label={r.name.replace(/^##MS_|##$/g, "")}
                    hint={SERVER_ROLES[r.name] ? `${r.name}: ${SERVER_ROLES[r.name]}` : r.name}
                    checked={dz.memberOf.includes(r.name)}
                    disabled={rolesLocked}
                    onChange={(v) => set({ memberOf: toggle(dz.memberOf, r.name, v) })}
                  />
                ))}
              </div>
            </>
          )}
          {custom.length > 0 && (
            <>
              <p className="settings-title users-pad">{t("Your server roles")}</p>
              <div className="priv-grid users-pad">
                {custom.map((r) => (
                  <Check
                    key={r.name}
                    label={r.name}
                    checked={dz.memberOf.includes(r.name)}
                    disabled={rolesLocked}
                    onChange={(v) => set({ memberOf: toggle(dz.memberOf, r.name, v) })}
                  />
                ))}
              </div>
            </>
          )}
        </section>

        <section className="struct-card dz-card">
          <h2 className="struct-title">
            <KeyRound size={14} aria-hidden="true" />
            {t("Server permissions")}
          </h2>
          <div className="priv-grid users-pad">
            {SERVER_PERMISSIONS.filter((x) => !(isRole && x.name === "CONNECT SQL")).map((x) => (
              <Check
                key={x.name}
                label={x.name}
                hint={x.description}
                checked={dz.permissions.includes(x.name)}
                disabled={readOnly}
                onChange={(v) => set({ permissions: toggle(dz.permissions, x.name, v) })}
              />
            ))}
          </div>
          {o && o.denied.length > 0 && <p className="dz-hint users-hint">{t("Denied, and left as it is: {0}.", o.denied.join(", "))}</p>}
        </section>

        {!isRole && (
          <section className="struct-card dz-card">
            <h2 className="struct-title">
              <Database size={14} aria-hidden="true" />
              {t("Databases")}{" "}<span className="struct-count">{dz.databases.filter((r) => !r.removed).length}</span>
              <span className="toolbar-spacer" />
              {!readOnly && freeDbs.length > 0 && (
                <span className="users-add">
                  <select className="dz-input" value={newDb} aria-label={t("Database to add")} onChange={(e) => setNewDb(e.target.value)}>
                    <option value="">{t("Choose a database")}</option>
                    {freeDbs.map((x) => (
                      <option key={x.name} value={x.name}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                  <Button
                    spacing="compact"
                    appearance="subtle"
                    iconBefore={Plus}
                    disabled={!newDb}
                    onClick={() => {
                      set({ databases: [...dz.databases, api.newDatabaseRow(dz, newDb)] });
                      setNewDb("");
                    }}
                  >
                    {t("Add")}
                  </Button>
                </span>
              )}
            </h2>
            {dz.databases.length === 0 ? (
              <p className="struct-empty">{t("No user in any database yet. Without one, the login can sign in but only reaches master and tempdb.")}</p>
            ) : (
              dz.databases.map((row) => {
                const owner = row.original?.user === "dbo";
                const available = cat.databases.find((x) => x.name === row.database)?.roles ?? Object.keys(DATABASE_ROLES);
                const setRow = (patch: Partial<typeof row>) =>
                  set({ databases: dz.databases.map((x) => (x.key === row.key ? { ...x, ...patch } : x)) });
                return (
                  <div key={row.key} className={cx("db-grant", !row.original && "is-new", row.removed && "is-removed")}>
                    <div className="db-grant-head">
                      <b className="dz-mono">{row.database}</b>
                      {owner ? (
                        <Lozenge appearance="information" title={t("The login owns this database and is its dbo user")}>
                          {t("owner")}
                        </Lozenge>
                      ) : (
                        <label className="users-inline">
                          {t("as user")}
                          <input
                            className="dz-input dz-mono"
                            value={row.user}
                            disabled={readOnly || row.removed}
                            spellCheck={false}
                            onChange={(e) => setRow({ user: e.target.value })}
                          />
                        </label>
                      )}
                      <span className="toolbar-spacer" />
                      {!readOnly && !owner && (
                        <Button
                          spacing="compact"
                          appearance="subtle"
                          onClick={() =>
                            row.original ? setRow({ removed: !row.removed }) : set({ databases: dz.databases.filter((x) => x.key !== row.key) })
                          }
                        >
                          {row.removed ? t("Keep") : t("Remove")}
                        </Button>
                      )}
                    </div>
                    {!row.removed && !owner && (
                      <div className="priv-grid">
                        {available.map((r) => (
                          <Check
                            key={r}
                            label={r}
                            hint={DATABASE_ROLES[r]}
                            checked={row.roles.includes(r)}
                            disabled={readOnly}
                            onChange={(on) => setRow({ roles: toggle(row.roles, r, on) })}
                          />
                        ))}
                      </div>
                    )}
                    {!row.removed && !owner && (
                      <MsObjectGrants
                        session={session}
                        row={row}
                        readOnly={readOnly}
                        onObjects={(objects) =>
                          setDz((prev) => prev && { ...prev, databases: prev.databases.map((x) => (x.key === row.key ? { ...x, objects } : x)) })
                        }
                      />
                    )}
                  </div>
                );
              })
            )}
          </section>
        )}
      </div>
      {!readOnly && (
        <EditorBar problems={problems} pending={plan?.statements.length ?? 0} onReview={() => plan && open(plan, dz.name.trim())} />
      )}
      {dialog}
    </div>
  );
}

/** Most rows drawn at once; the filter narrows the rest down. */
const OBJECT_ROWS = 300;

const GRANT_LABEL: Record<GrantState, string> = { G: t("granted"), W: t("granted, and can grant it on"), D: t("denied") };

/**
 * Permissions on schemas, tables, views, procedures and functions for one
 * database user. Loaded when first opened; each cell cycles through not set,
 * granted and denied.
 */
function MsObjectGrants({
  session,
  row,
  readOnly,
  onObjects,
}: {
  session: OpenSession;
  row: MsDatabaseRow;
  readOnly: boolean;
  onObjects: (objects: MsObjectGrant[]) => void;
}) {
  const api = mssqlAccountsFor();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [onlySet, setOnlySet] = useState(false);
  const items = row.objects;
  const granted = (items ?? []).filter((x) => Object.keys(x.original).length > 0 || x.other.length > 0).length;

  async function toggleOpen() {
    const next = !open;
    setOpen(next);
    if (next && !items && !loading) {
      setLoading(true);
      setError(null);
      try {
        const list = await api.objects(session.client, row.database, row.original?.user ?? null);
        onObjects(list);
        // Start with what's already granted when there is some.
        setOnlySet(list.some((x) => Object.keys(x.original).length > 0 || x.other.length > 0));
      } catch (e) {
        setError(errorText(e));
      } finally {
        setLoading(false);
      }
    }
  }

  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = (items ?? []).filter(
    (x) =>
      (!onlySet || Object.keys(x.perms).length > 0 || Object.keys(x.original).length > 0 || x.other.length > 0) &&
      words.every((w) => `${x.schema}.${x.name} ${x.kind}`.toLowerCase().includes(w)),
  );

  const cycle = (x: MsObjectGrant, perm: ObjectPermission) => {
    const now = x.perms[perm];
    const next: GrantState | undefined = !now ? "G" : now === "D" ? undefined : "D";
    const perms = { ...x.perms };
    if (next) perms[perm] = next;
    else delete perms[perm];
    onObjects((items ?? []).map((y) => (y.key === x.key ? { ...y, perms } : y)));
  };

  return (
    <div className="obj-grants">
      <div className="obj-grants-bar">
        <Button spacing="compact" appearance="subtle" onClick={() => void toggleOpen()}>
          {open ? t("Hide tables and schemas") : t("Tables and schemas")}
        </Button>
        {items && granted > 0 && <span className="dz-hint">{t("{0} with permissions", plural(granted, "object"))}</span>}
        {loading && <Spinner size={14} label={t("Loading objects")} />}
      </div>
      {error && <p className="inline-error-body">{error}</p>}
      {open && items && (
        <>
          <div className="obj-grants-bar">
            <input
              className="dz-input"
              value={filter}
              placeholder={t("Filter tables, views, procedures…")}
              aria-label={t("Filter objects in {0}", row.database)}
              onChange={(e) => setFilter(e.target.value)}
            />
            <label className="users-inline">
              <input type="checkbox" checked={onlySet} onChange={(e) => setOnlySet(e.target.checked)} />
              {t("Only with permissions")}
            </label>
            <span className="toolbar-spacer" />
            <span className="dz-hint">{t("✓ granted · ✕ denied. A schema's permissions cover everything in it.")}</span>
          </div>
          {shown.length === 0 ? (
            <p className="struct-empty">{items.length === 0 ? t("This database has no tables, views or procedures yet.") : t("Nothing matches.")}</p>
          ) : (
            <div className="obj-grants-scroll">
              <table className="struct-table">
                <thead>
                  <tr>
                    <th>{t("Object")}</th>
                    {OBJECT_PERMISSIONS.map((p) => (
                      <th key={p} className="dz-check">
                        {p}
                      </th>
                    ))}
                    <th>{t("Also")}</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.slice(0, OBJECT_ROWS).map((x) => (
                    <tr key={x.key}>
                      <td className="is-name">
                        {x.kind === "schema" ? (
                          <>
                            <b>{x.schema}</b> <span className="obj-kind">{t("schema")}</span>
                          </>
                        ) : (
                          <>
                            {x.schema}.{x.name} <span className="obj-kind">{kindName(x.kind)}</span>
                          </>
                        )}
                      </td>
                      {OBJECT_PERMISSIONS.map((perm) => {
                        if (!PERMISSIONS_FOR[x.kind].includes(perm)) return <td key={perm} className="dz-check" />;
                        const state = x.perms[perm];
                        const changed = state !== x.original[perm] && !(state === "G" && x.original[perm] === "W");
                        const what = state ? GRANT_LABEL[state] : t("not set");
                        const target = x.kind === "schema" ? t("schema {0}", x.schema) : `${x.schema}.${x.name}`;
                        return (
                          <td key={perm} className="dz-check">
                            <button
                              type="button"
                              className={cx("perm-cell", state === "D" && "is-deny", state && state !== "D" && "is-grant", changed && "is-changed")}
                              disabled={readOnly}
                              title={`${perm}: ${what}`}
                              aria-label={t("{0} on {1}: {2}", perm, target, what)}
                              onClick={() => cycle(x, perm)}
                            >
                              {state === "D" ? "✕" : state ? "✓" : ""}
                            </button>
                          </td>
                        );
                      })}
                      <td className="is-muted is-mono">{x.other.join(", ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {shown.length > OBJECT_ROWS && (
            <p className="dz-hint">
              {t("Showing {0} of {1}. Filter to find the rest.", OBJECT_ROWS, shown.length)}
            </p>
          )}
        </>
      )}
    </div>
  );
}

/** Every privilege column the Postgres panel can show, in order. */
const PG_COLUMNS = ["USAGE", "CREATE", "SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER", "MAINTAIN"];

/**
 * Privileges on schemas, tables, views and sequences, in one database at a
 * time (Postgres keeps them per database). Loaded when a database is picked.
 */
function PgObjectGrants({
  session,
  role,
  cat,
  objects,
  readOnly,
  onObjects,
}: {
  session: OpenSession;
  /** Null for a role that doesn't exist yet. */
  role: string | null;
  cat: PgCatalog;
  objects: PgObjects | null;
  readOnly: boolean;
  onObjects: (objects: PgObjects | null) => void;
}) {
  const api = postgresAccountsFor();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [onlySet, setOnlySet] = useState(false);
  const tablePrivs = tablePrivileges(cat.version);
  const columns = PG_COLUMNS.filter((c) => c !== "MAINTAIN" || tablePrivs.includes("MAINTAIN"));
  const changed =
    !!objects &&
    (objects.schemas.some((s) => !sameItems(s.privileges, s.original)) || objects.objects.some((x) => !sameItems(x.privileges, x.original)));

  async function pick(database: string) {
    if (!database) return onObjects(null);
    setLoading(true);
    setError(null);
    try {
      const loaded = await api.objects(session.client, role, database);
      onObjects(loaded);
      setOnlySet(loaded.schemas.some((s) => s.original.length > 0) || loaded.objects.some((x) => x.original.length > 0));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLoading(false);
    }
  }

  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (text: string, has: boolean) => (!onlySet || has) && words.every((w) => text.toLowerCase().includes(w));
  const schemas = (objects?.schemas ?? []).filter((s) => matches(`${s.name} schema`, s.privileges.length > 0 || s.original.length > 0));
  const rows = (objects?.objects ?? []).filter((x) => matches(`${x.schema}.${x.name} ${x.kind}`, x.privileges.length > 0 || x.original.length > 0));
  const allowed = (kind: "schema" | "table" | "view" | "sequence") =>
    kind === "schema" ? SCHEMA_PRIVILEGES : kind === "sequence" ? SEQUENCE_PRIVILEGES : tablePrivs;

  const setSchema = (name: string, privileges: string[]) =>
    objects && onObjects({ ...objects, schemas: objects.schemas.map((s) => (s.name === name ? { ...s, privileges } : s)) });
  const setObject = (key: string, privileges: string[]) =>
    objects && onObjects({ ...objects, objects: objects.objects.map((x) => (x.key === key ? { ...x, privileges } : x)) });

  const cell = (kind: "schema" | "table" | "view" | "sequence", label: string, held: string[], original: string[], set: (p: string[]) => void) =>
    columns.map((p) => {
      if (!allowed(kind).includes(p)) return <td key={p} className="dz-check" />;
      const on = held.includes(p);
      return (
        <td key={p} className="dz-check">
          <input
            type="checkbox"
            className={cx(on !== original.includes(p) && "is-changed")}
            checked={on}
            disabled={readOnly}
            aria-label={t("{0} on {1}", p, label)}
            onChange={(e) => set(toggle(held, p, e.target.checked))}
          />
        </td>
      );
    });

  return (
    <div className="obj-grants users-pad">
      <div className="obj-grants-bar">
        <span className="field-label">{t("Tables and schemas in")}</span>
        <select
          className="dz-input"
          value={objects?.database ?? ""}
          disabled={loading || changed}
          aria-label={t("Database to show tables and schemas from")}
          title={changed ? t("Apply or undo the changes in this database first") : undefined}
          onChange={(e) => void pick(e.target.value)}
        >
          <option value="">{t("Choose a database")}</option>
          {cat.databases.map((d) => (
            <option key={d.name} value={d.name}>
              {d.name}
            </option>
          ))}
        </select>
        {loading && <Spinner size={14} label={t("Loading objects")} />}
        {changed && <span className="dz-hint">{t("Apply these changes before switching database.")}</span>}
      </div>
      {error && <p className="inline-error-body">{error}</p>}
      {objects && (
        <>
          <div className="obj-grants-bar">
            <input
              className="dz-input"
              value={filter}
              placeholder={t("Filter schemas, tables, sequences…")}
              aria-label={t("Filter objects in {0}", objects.database)}
              onChange={(e) => setFilter(e.target.value)}
            />
            <label className="users-inline">
              <input type="checkbox" checked={onlySet} onChange={(e) => setOnlySet(e.target.checked)} />
              {t("Only with privileges")}
            </label>
            <span className="toolbar-spacer" />
            <span className="dz-hint">{t("Tables need USAGE on their schema too.")}</span>
          </div>
          {schemas.length + rows.length === 0 ? (
            <p className="struct-empty">
              {objects.schemas.length + objects.objects.length === 0 ? t("This database has no schemas or tables of its own yet.") : t("Nothing matches.")}
            </p>
          ) : (
            <div className="obj-grants-scroll">
              <table className="struct-table">
                <thead>
                  <tr>
                    <th>{t("Object")}</th>
                    {columns.map((p) => (
                      <th key={p} className="dz-check">
                        {p}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {schemas.map((s) => (
                    <tr key={`schema:${s.name}`}>
                      <td className="is-name">
                        <b>{s.name}</b> <span className="obj-kind">{t("schema")}</span>
                      </td>
                      {cell("schema", `schema ${s.name}`, s.privileges, s.original, (p) => setSchema(s.name, p))}
                    </tr>
                  ))}
                  {rows.slice(0, OBJECT_ROWS).map((x) => (
                    <tr key={x.key}>
                      <td className="is-name">
                        {x.schema}.{x.name} <span className="obj-kind">{kindName(x.kind)}</span>
                      </td>
                      {cell(x.kind, `${x.schema}.${x.name}`, x.privileges, x.original, (p) => setObject(x.key, p))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {rows.length > OBJECT_ROWS && (
            <p className="dz-hint">
              {t("Showing {0} of {1}. Filter to find the rest.", OBJECT_ROWS, rows.length)}
            </p>
          )}
        </>
      )}
    </div>
  );
}

function sameItems(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}
