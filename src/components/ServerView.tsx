import { t } from "../lib/i18n";
import { kindName } from "../lib/kindNames";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Activity, UserRound, CircleStop, Database, Pause, Play, RefreshCw, Search, Settings2, SquareTerminal, Unplug } from "lucide-react";
import { Button, IconButton } from "./ui/Button";
import { Lozenge, Spinner } from "./ui/Feedback";
import { EngineMark } from "./EngineMark";
import { DataGrid } from "./DataGrid";
import { UsersSection } from "./UsersSection";
import { useServices } from "../app/services";
import { api, errorText } from "../lib/api";
import type { GridData } from "../lib/dialects/types";
import type { DatabaseInfo, TableSummary } from "../lib/types";
import { ENGINES, shortVersion, displayUser } from "../lib/engines";
import { connectionLabel, SQLITE_MAIN, type OpenSession, type ServerSection, type Tab } from "../lib/workspace";
import { formatBytes, formatCount } from "../lib/format";
import { cx } from "../lib/utils";

type ServerTab = Extract<Tab, { kind: "server" }>;

interface Props {
  tab: ServerTab;
  session: OpenSession;
  showSystemObjects: boolean;
  onSection: (section: ServerSection) => void;
  onNewQuery: (database: string | null) => void;
}

interface Summary {
  uptime: string | null;
  sessions: number | null;
  fileBytes: number | null;
}

/** Uptime and session count, from whatever each engine offers. */
async function loadSummary(s: OpenSession): Promise<Summary> {
  const { client, dialect: d, connection } = s;
  if (d.family === "sqlite" || d.family === "duckdb") {
    const info = await api.fileInfo(connection.file).catch(() => null);
    return { uptime: null, sessions: null, fileBytes: info?.exists ? info.size : null };
  }
  const sql =
    d.family === "mssql"
      ? "SELECT DATEDIFF(second, sqlserver_start_time, GETDATE()) AS uptime, (SELECT COUNT(*) FROM sys.dm_exec_sessions WHERE is_user_process = 1) AS sessions FROM sys.dm_os_sys_info"
      : d.family === "mysql"
      ? "SELECT (SELECT VARIABLE_VALUE FROM information_schema.GLOBAL_STATUS WHERE VARIABLE_NAME = 'UPTIME') AS uptime, (SELECT COUNT(*) FROM information_schema.PROCESSLIST) AS sessions"
      : "SELECT EXTRACT(EPOCH FROM now() - pg_postmaster_start_time())::bigint AS uptime, (SELECT COUNT(*) FROM pg_stat_activity WHERE backend_type = 'client backend') AS sessions";
  const [row] = await client.rows(sql, d.hasDatabases ? s.info.database : null).catch(() => [] as Record<string, string | null>[]);
  const secs = Number(row?.uptime);
  return {
    uptime: Number.isFinite(secs) && row?.uptime != null ? formatUptime(secs) : null,
    sessions: row?.sessions != null ? Number(row.sessions) : null,
    fileBytes: null,
  };
}

function formatUptime(secs: number): string {
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}

export function ServerView({ tab, session, showSystemObjects, onSection, onNewQuery }: Props) {
  const { dialect: d, connection, info } = session;
  const [summary, setSummary] = useState<Summary | null>(null);
  const hasActivity = !!d.processes;
  const sections = [
    { id: "databases" as const, label: d.hasDatabases ? t("Databases") : t("Tables"), icon: Database },
    ...(hasActivity ? [{ id: "activity" as const, label: t("Activity"), icon: Activity }] : []),
    ...(d.supports.users ? [{ id: "users" as const, label: d.family === "postgres" ? t("Roles") : d.family === "mssql" ? t("Logins") : t("Users"), icon: UserRound }] : []),
    ...(d.variables ? [{ id: "settings" as const, label: t("Settings"), icon: Settings2 }] : []),
  ];
  const section = sections.some((x) => x.id === tab.section) ? tab.section : "databases";

  useEffect(() => {
    void loadSummary(session).then(setSummary);
  }, [session]);

  const where = !ENGINES[connection.engine].network ? connection.file : `${displayUser(connection) ? `${displayUser(connection)}@` : ""}${connection.host}${connection.port ? `:${connection.port}` : ""}`;

  return (
    <section className="server-view" aria-label={t("Server overview")}>
      <header className="server-head">
        <EngineMark engine={connection.engine} color={connection.color} size="large" />
        <div className="server-id">
          <h1 className="view-name">{connectionLabel(connection)}</h1>
          <p className="server-where">{where}</p>
        </div>
        <dl className="server-facts">
          <div>
            <dt>{t("Version")}</dt>
            <dd>
              {ENGINES[connection.engine].short} {shortVersion(info.serverVersion)}
            </dd>
          </div>
          {summary?.uptime && (
            <div>
              <dt>{t("Up for")}</dt>
              <dd>{summary.uptime}</dd>
            </div>
          )}
          {summary?.sessions != null && (
            <div>
              <dt>{t("Sessions")}</dt>
              <dd>{formatCount(summary.sessions)}</dd>
            </div>
          )}
          {summary?.fileBytes != null && (
            <div>
              <dt>{t("File size")}</dt>
              <dd>{formatBytes(summary.fileBytes)}</dd>
            </div>
          )}
          <div>
            <dt>{t("Connection")}</dt>
            <dd className="server-flags">
              {!ENGINES[connection.engine].network ? t("Local file") : info.encrypted ? t("Encrypted") : t("Not encrypted")}
              {connection.readOnly && <Lozenge appearance="warning">{t("read-only")}</Lozenge>}
            </dd>
          </div>
        </dl>
      </header>

      <div className="server-tabs">
        <div className="segmented" role="tablist" aria-label={t("Server sections")}>
          {sections.map((x) => (
            <button
              key={x.id}
              type="button"
              role="tab"
              aria-selected={section === x.id}
              className={cx("segment", section === x.id && "is-selected")}
              onClick={() => onSection(x.id)}
            >
              <x.icon size={14} aria-hidden="true" />
              {x.label}
            </button>
          ))}
        </div>
      </div>

      {section === "databases" ? (
        d.hasDatabases ? (
          <DatabasesSection session={session} showSystemObjects={showSystemObjects} onNewQuery={onNewQuery} />
        ) : (
          <TablesSection session={session} />
        )
      ) : section === "activity" ? (
        <ActivitySection session={session} />
      ) : section === "users" ? (
        <UsersSection session={session} />
      ) : (
        <SettingsSection session={session} />
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------

function DatabasesSection({
  session,
  showSystemObjects,
  onNewQuery,
}: {
  session: OpenSession;
  showSystemObjects: boolean;
  onNewQuery: (database: string | null) => void;
}) {
  const { client, dialect: d } = session;
  const [list, setList] = useState<DatabaseInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    d.listDatabases(client, true)
      .then(setList)
      .catch((e) => setError(errorText(e)));
  }, [client, d]);
  useEffect(load, [load]);

  if (error) return <SectionError text={error} onRetry={load} />;
  if (!list) return <Loading />;
  const shown = list.filter((db) => showSystemObjects || !db.isSystem);
  const total = shown.reduce((sum, db) => sum + (db.sizeBytes ?? 0), 0);
  const biggest = Math.max(1, ...shown.map((db) => db.sizeBytes ?? 0));

  return (
    <div className="server-body">
      <div className="server-bar">
        <span className="status-item">
          {t("{0} databases · {1}", formatCount(shown.length), formatBytes(total))}
        </span>
        <span className="toolbar-spacer" />
        <IconButton icon={RefreshCw} label={t("Reload")} spacing="compact" onClick={load} />
      </div>
      <div className="struct-card">
        <table className="struct-table">
          <thead>
            <tr>
              <th>{t("Database")}</th>
              <th className="is-num">{t("Size")}</th>
              <th aria-label={t("Share")} />
              {d.family === "mysql" && <th className="is-num">{t("Tables")}</th>}
              {(d.family === "postgres" || d.family === "mssql") && <th>{t("Owner")}</th>}
              {d.family !== "mssql" && <th>{d.family === "postgres" ? t("Encoding") : t("Character set")}</th>}
              <th>{t("Collation")}</th>
              <th aria-label={t("Actions")} />
            </tr>
          </thead>
          <tbody>
            {shown.map((db) => (
              <tr key={db.name} className={cx(db.isSystem && "is-muted")}>
                <td className="is-name">
                  {db.name}
                  {db.isSystem && <Lozenge>{t("system")}</Lozenge>}
                </td>
                <td className="is-num is-mono">{db.sizeBytes != null ? formatBytes(db.sizeBytes) : "—"}</td>
                <td className="server-share">
                  <span className="share-bar" style={{ width: `${Math.round(((db.sizeBytes ?? 0) / biggest) * 100)}%` }} />
                </td>
                {d.family === "mysql" && <td className="is-num is-mono">{formatCount(db.tables ?? null)}</td>}
                {(d.family === "postgres" || d.family === "mssql") && <td>{db.owner ?? "—"}</td>}
                {d.family !== "mssql" && <td className="is-mono">{db.charset ?? "—"}</td>}
                <td className="is-mono is-muted">{db.collation ?? "—"}</td>
                <td className="dz-actions">
                  <IconButton icon={SquareTerminal} label={t("New query in {0}", db.name)} spacing="compact" onClick={() => onNewQuery(db.name)} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function TablesSection({ session }: { session: OpenSession }) {
  const { client, dialect: d } = session;
  const [list, setList] = useState<TableSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => {
    setError(null);
    // Counting every table is fine here: this is the page that asks for it.
    d.listObjects(client, SQLITE_MAIN, null, true)
      .then(setList)
      .catch((e) => setError(errorText(e)));
  }, [client, d]);
  useEffect(load, [load]);

  if (error) return <SectionError text={error} onRetry={load} />;
  if (!list) return <Loading />;
  const biggest = Math.max(1, ...list.map((t) => t.dataBytes ?? 0));
  return (
    <div className="server-body">
      <div className="server-bar">
        <span className="status-item">{formatCount(list.length)}{" "}{t("tables and views")}</span>
        <span className="toolbar-spacer" />
        <IconButton icon={RefreshCw} label={t("Reload")} spacing="compact" onClick={load} />
      </div>
      <div className="struct-card">
        <table className="struct-table">
          <thead>
            <tr>
              <th>{t("Name")}</th>
              <th>{t("Kind")}</th>
              <th className="is-num">{t("Rows")}</th>
              <th className="is-num">{t("Size")}</th>
              <th aria-label={t("Share")} />
            </tr>
          </thead>
          <tbody>
            {list.map((t) => (
              <tr key={t.name}>
                <td className="is-name">{t.name}</td>
                <td className="is-muted">{kindName(t.type)}</td>
                <td className="is-num is-mono">{formatCount(t.rows)}</td>
                <td className="is-num is-mono">{t.dataBytes != null ? formatBytes(t.dataBytes) : "—"}</td>
                <td className="server-share">
                  <span className="share-bar" style={{ width: `${Math.round(((t.dataBytes ?? 0) / biggest) * 100)}%` }} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ActivitySection({ session }: { session: OpenSession }) {
  const { client, dialect: d, connection } = session;
  const services = useServices();
  const [data, setData] = useState<(GridData & { idColumn: number }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(true);
  const busy = useRef(false);

  const load = useCallback(async () => {
    if (busy.current || !d.processes) return;
    busy.current = true;
    try {
      setData(await d.processes(client));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      busy.current = false;
    }
  }, [client, d]);

  useEffect(() => {
    void load();
    if (!live) return;
    const timer = window.setInterval(() => void load(), 2000);
    return () => window.clearInterval(timer);
  }, [live, load]);

  async function kill(id: string, queryOnly: boolean) {
    if (!d.killProcess) return;
    const ok = await services.confirm({
      title: queryOnly ? t("Stop the statement in session {0}?", id) : t("Disconnect session {0}?", id),
      body: queryOnly
        ? t("The running statement is cancelled; the session stays connected.")
        : t("The session is closed. Anything it hasn't committed is rolled back."),
      confirmLabel: queryOnly ? t("Stop statement") : t("Disconnect"),
      appearance: "danger",
    });
    if (!ok) return;
    try {
      await client.exec([d.killProcess(id, queryOnly)], d.hasDatabases ? session.info.database : null);
      services.toast({ appearance: "success", title: queryOnly ? t("Statement stopped") : t("Session disconnected") });
      void load();
    } catch (e) {
      services.toast({ appearance: "error", title: t("That didn't work"), description: errorText(e) });
    }
  }

  if (error && !data) return <SectionError text={error} onRetry={() => void load()} />;
  if (!data) return <Loading />;
  const columns = data.columns.map((name) => ({ name, typeName: "", kind: /^(id|pid|time)$/i.test(name) ? ("number" as const) : ("text" as const) }));

  return (
    <div className="server-body is-grid">
      <div className="server-bar">
        <span className="status-item">
          {t("{0} sessions", formatCount(data.rows.length))}{live && <span className="live-dot" aria-label={t("Updating every 2 seconds")} />}
        </span>
        {error && <span className="status-item is-error">{error}</span>}
        <span className="toolbar-spacer" />
        <Button spacing="compact" appearance="subtle" iconBefore={live ? Pause : Play} onClick={() => setLive(!live)}>
          {live ? t("Pause") : t("Resume")}
        </Button>
        <IconButton icon={RefreshCw} label={t("Reload")} spacing="compact" onClick={() => void load()} />
      </div>
      <div className="server-grid">
        <DataGrid
          columns={columns}
          rows={data.rows}
          empty={<span>{t("No sessions")}</span>}
          onCellMenu={(e, cell) => {
            e.preventDefault();
            const id = data.rows[cell.row]?.[data.idColumn];
            if (id == null) return;
            services.openMenu({
              x: e.clientX,
              y: e.clientY,
              items: [
                { type: "heading", label: t("Session {0}", id) },
                // SQL Server's KILL always ends the whole session.
                ...(d.family === "mssql"
                  ? []
                  : [{ label: t("Stop statement"), icon: CircleStop, disabled: connection.readOnly || !d.killProcess, onSelect: () => void kill(id, true) }]),
                { label: t("Disconnect session"), icon: Unplug, danger: true, disabled: connection.readOnly || !d.killProcess, onSelect: () => void kill(id, false) },
              ],
            });
          }}
        />
      </div>
    </div>
  );
}

function SettingsSection({ session }: { session: OpenSession }) {
  const { client, dialect: d } = session;
  const [data, setData] = useState<GridData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const load = useCallback(() => {
    setError(null);
    d.variables?.(client)
      .then(setData)
      .catch((e) => setError(errorText(e)));
  }, [client, d]);
  useEffect(load, [load]);

  const rows = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    return (data?.rows ?? []).filter((r) => words.every((w) => r.some((v) => (v ?? "").toLowerCase().includes(w))));
  }, [data, filter]);

  if (error) return <SectionError text={error} onRetry={load} />;
  if (!data) return <Loading />;
  return (
    <div className="server-body is-grid">
      <div className="server-bar">
        <div className="explorer-filter server-filter">
          <Search size={14} aria-hidden="true" />
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t("Filter settings")} aria-label={t("Filter settings")} spellCheck={false} />
        </div>
        <span className="status-item">
          {t("{0} of {1}", formatCount(rows.length), formatCount(data.rows.length))}
        </span>
      </div>
      <div className="server-grid">
        <DataGrid columns={data.columns.map((name) => ({ name, typeName: "", kind: "text" as const }))} rows={rows} empty={<span>{t("Nothing matches")}</span>} />
      </div>
    </div>
  );
}

function Loading() {
  return (
    <div className="view-loading">
      <Spinner size={20} label={t("Loading")} />
    </div>
  );
}

function SectionError({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div className="inline-error" role="alert">
      <p className="inline-error-title">{t("This couldn't be read")}</p>
      <p className="inline-error-body">{text}</p>
      <Button spacing="compact" onClick={onRetry}>
        {t("Try again")}
      </Button>
    </div>
  );
}
