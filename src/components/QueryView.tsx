import { useEffect, useMemo, useRef, useState } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  CircleAlert,
  CircleCheck,
  ClipboardCopy,
  Copy,
  Database,
  Download,
  FolderOpen,
  History,
  PanelRight,
  Save,
  ListChecks,
  Gauge,
  Network,
  Play,
  PlayCircle,
  Square,
  Undo2,
  Check,
  WandSparkles,
  ChartColumn,
  Table2,
} from "lucide-react";
import { Button, IconButton } from "./ui/Button";
import { Lozenge } from "./ui/Feedback";
import { SqlEditor, type EditorApi } from "./SqlEditor";
import { DataGrid, type Cell } from "./DataGrid";
import { ResultChart } from "./ResultChart";

/** A stable id per result object, so a chart's settings belong to the result they were made for. */
const resultIds = new WeakMap<object, number>();
let nextResultId = 1;
function resultKey(r: object): number {
  let id = resultIds.get(r);
  if (id == null) {
    id = nextResultId++;
    resultIds.set(r, id);
  }
  return id;
}
import { ValueEditor } from "./ValueEditor";
import { ExportDialog } from "./ExportDialog";
import { HistoryDialog } from "./HistoryDialog";
import { PlanView } from "./PlanView";
import {
  canAnalyze,
  explainSql,
  mssqlPlanStatements,
  parseMssql,
  parseMysqlJson,
  parseMysqlTree,
  parseDuckdb,
  parsePostgres,
  parseSqlite,
  type Plan,
} from "../lib/explain";
import { useServices } from "../app/services";
import { api, errorText } from "../lib/api";
import { beginSql, isDestructive, isWriteStatement, splitStatements, statementAt, summarize, type StatementSpan } from "../lib/sql";
import { addHistory, newId } from "../lib/storage";
import type { Settings, StatementResult } from "../lib/types";
import type { OpenSession, Tab } from "../lib/workspace";
import { connectionLabel, fileName, SQLITE_MAIN } from "../lib/workspace";
import { COPY_FORMATS, copyRows } from "../lib/copyAs";
import { cellText } from "../lib/client";
import { formatCount, formatDuration, plural } from "../lib/format";
import { clamp, cx, MOD } from "../lib/utils";
import { t } from "../lib/i18n";

type QueryTab = Extract<Tab, { kind: "query" }>;

interface LogEntry {
  id: number;
  ok: boolean;
  text: string;
  sql: string;
  at: number;
}

interface Props {
  tab: QueryTab;
  session: OpenSession;
  settings: Settings;
  onChange: (patch: Partial<QueryTab>) => void;
  onOpenFile: () => void;
  onNewTab: (sql: string, database: string | null) => void;
}

let logId = 1;

export function QueryView({ tab, session, settings, onChange, onOpenFile, onNewTab }: Props) {
  const { client, dialect: d, connection } = session;
  const services = useServices();
  const editor = useRef<EditorApi | null>(null);
  const spansRef = useRef<StatementSpan[]>([]);
  const [results, setResults] = useState<StatementResult[]>([]);
  // What the last run did, read out by screen readers.
  const [announcement, setAnnouncement] = useState("");
  const [active, setActive] = useState<number | "log" | "plan">("log");
  const [plan, setPlan] = useState<{ plan: Plan; raw: string; sql: string } | null>(null);
  const [log, setLog] = useState<LogEntry[]>([]);
  const [running, setRunning] = useState<string | null>(null);
  const [inTx, setInTx] = useState(false);
  const [databases, setDatabases] = useState<string[]>([]);
  const [schema, setSchema] = useState<Record<string, string[]>>({});
  const [split, setSplit] = useState(0.46);
  const [showHistory, setShowHistory] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [inspector, setInspector] = useState(false);
  // Results as a grid or a chart; the grid stays one click away as the chart's table view.
  const [view, setView] = useState<"grid" | "chart">("grid");
  const [cell, setCell] = useState<Cell | null>(null);
  const body = useRef<HTMLDivElement>(null);

  const database = d.hasDatabases ? tab.database : SQLITE_MAIN;

  useEffect(() => {
    if (!d.hasDatabases) return;
    d.listDatabases(client, false)
      .then((list) => setDatabases(list.filter((db) => settings.showSystemObjects || !db.isSystem).map((db) => db.name)))
      .catch(() => {});
  }, [client, d, settings.showSystemObjects]);

  useEffect(() => {
    if (!database) return;
    let alive = true;
    d.completion(client, database)
      .then((s) => alive && setSchema(s))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [client, d, database]);

  function addLog(ok: boolean, text: string, sql: string) {
    setLog((all) => [...all.slice(-300), { id: logId++, ok, text, sql, at: Date.now() }]);
  }

  /** The selection's statements, else the one at the cursor (or every one, for "all"). */
  function pickStatements(mode: "current" | "all"): StatementSpan[] {
    const api_ = editor.current;
    if (!api_) return [];
    const sel = api_.getSelection();
    let spans: StatementSpan[];
    if (sel.text.trim()) {
      spans = splitStatements(sel.text, d.family).map((s) => ({ ...s, start: s.start + sel.from, end: s.end + sel.from }));
    } else {
      const all = splitStatements(api_.getText(), d.family);
      if (mode === "all") spans = all;
      else {
        const one = statementAt(all, api_.getCursor());
        spans = one ? [one] : [];
      }
    }
    return spans.filter((s) => s.text.trim());
  }

  /**
   * Shows how the engine runs the statement at the cursor. With `analyze` it is
   * actually run, to measure it; statements that change data are run inside a
   * transaction that's rolled back afterwards.
   */
  async function explain(analyze: boolean) {
    if (running) return;
    const [span] = pickStatements("current");
    if (!span) return;
    const write = isWriteStatement(span.text);
    if (analyze && write) {
      const ok = await services.confirm({
        title: t("Run this statement to measure it?"),
        body: (
          <>
            <p>
              {d.family === "mysql"
                ? t(
                    "Explain analyze runs the statement for real. Atomiq Studio runs it inside a transaction and rolls it back, so data changes are undone, but MySQL can't undo structure changes (CREATE, ALTER, DROP).",
                  )
                : t("Explain analyze runs the statement for real. Atomiq Studio runs it inside a transaction and rolls it back, so data changes are undone.")}
            </p>
            <pre className="confirm-sql">{summarize(span.text, 140)}</pre>
          </>
        ),
        confirmLabel: t("Run and roll back"),
        appearance: "warning",
      });
      if (!ok) return;
    }
    const sql = explainSql(connection.engine, span.text, analyze);
    const queryId = newId();
    const mssql = d.family === "mssql";
    // A write is measured on a connection of its own, so the rollback can't touch this tab's transaction.
    // SQL Server's plan options stay on for the session, so its plans always get a connection of their own.
    const pin = (analyze && write) || mssql ? `explain-${queryId}` : tab.id;
    let statements = [sql];
    if (mssql) {
      const { before, after } = mssqlPlanStatements(analyze);
      statements = [before, sql, after];
    }
    if (analyze && write) statements = [beginSql(d.family), ...statements, "ROLLBACK"];
    setRunning(queryId);
    try {
      // SQL Server's measured plan arrives after the statement's rows, so those are read to the end.
      const res = await client.run(
        statements,
        { database, pin },
        { maxRows: 10_000, textLimit: 64 * 1024 * 1024, readAll: mssql && analyze },
        queryId,
      );
      // SQL Server sends the plan as an extra result set after the statement's own rows.
      const out = mssql ? [...res.results].reverse().find((r) => /showplan/i.test(r.columns[0]?.name ?? "")) : res.results[analyze && write ? 1 : 0];
      const failed = res.results.find((r) => r.error);
      if (failed?.error) throw new Error(failed.error.message);
      if (!out) throw new Error(t("The server returned no plan."));
      let parsed: Plan;
      let raw: string;
      if (mssql) {
        const cell = out.rows[0]?.[0];
        raw = typeof cell === "string" ? cell : cell && "text" in cell ? cell.text : "";
        parsed = parseMssql(raw);
      } else if (d.family === "duckdb") {
        raw = String(out.rows[0]?.[1] ?? "");
        parsed = parseDuckdb(raw);
        raw = JSON.stringify(JSON.parse(raw), null, 2);
      } else if (d.family === "sqlite") {
        const col = (name: string) => out.columns.findIndex((c) => c.name === name);
        const [id, parent, detail] = [col("id"), col("parent"), col("detail")];
        const rows = out.rows.map((r) => ({ id: Number(r[id]), parent: Number(r[parent]), detail: String(r[detail] ?? "") }));
        parsed = parseSqlite(rows);
        raw = rows.map((r) => `${r.id}\t${r.parent}\t${r.detail}`).join("\n");
      } else {
        raw = out.rows.map((r) => (typeof r[0] === "string" ? r[0] : r[0] && "text" in r[0] ? r[0].text : "")).join("\n");
        parsed = d.family === "postgres" ? parsePostgres(raw) : raw.trim().startsWith("{") ? parseMysqlJson(raw) : parseMysqlTree(raw);
        if (d.family === "postgres") raw = JSON.stringify(JSON.parse(raw), null, 2);
        else if (raw.trim().startsWith("{")) raw = JSON.stringify(JSON.parse(raw), null, 2);
      }
      setPlan({ plan: parsed, raw, sql: span.text });
      setActive("plan");
      addLog(true, analyze ? t("Measured the plan") : t("Explained the plan"), span.text);
    } catch (e) {
      addLog(false, errorText(e), sql);
      setActive("log");
    } finally {
      if (pin !== tab.id) void api.release(client.sessionId, pin).catch(() => {});
      setRunning(null);
    }
  }

  async function run(mode: "current" | "all") {
    if (running) return;
    const spans = pickStatements(mode);
    if (spans.length === 0) return;

    const risky = spans.filter((s) => isDestructive(s.text));
    if (risky.length) {
      const ok = await services.confirm({
        title: t("Run a destructive statement?"),
        body: (
          <>
            <p>{t("This can delete data or structure and can't be undone outside a transaction:")}</p>
            <pre className="confirm-sql">{risky.map((s) => summarize(s.text, 140)).join("\n")}</pre>
          </>
        ),
        confirmLabel: t("Run anyway"),
        appearance: "danger",
      });
      if (!ok) return;
    }

    spansRef.current = spans;
    const queryId = newId();
    setRunning(queryId);
    const started = performance.now();
    try {
      const res = await client.run(
        spans.map((s) => s.text),
        { database, pin: tab.id },
        { maxRows: settings.maxResultRows },
        queryId,
      );
      setResults(res.results);
      setInTx(res.inTransaction);
      if (res.reconnected) {
        addLog(false, t("The connection had dropped and was reopened: session variables, temporary tables and any open transaction are gone"), "");
        services.toast({
          appearance: "warning",
          title: t("Reconnected"),
          description: t("This tab's connection had dropped. Session variables, temporary tables and any open transaction were lost."),
        });
      }
      if (d.hasDatabases && res.database && res.database !== tab.database) onChange({ database: res.database });
      for (const r of res.results) {
        const sql = spans[r.index]?.text ?? "";
        if (r.error) addLog(false, r.error.message, sql);
        else if (r.hasRows)
          addLog(
            true,
            r.truncated
              ? t("First {0} returned in {1}; there are more (raise the limit in Settings › Data)", plural(r.rows.length, "row"), formatDuration(r.durationMs))
              : t("{0} returned in {1}", plural(r.rowCount, "row"), formatDuration(r.durationMs)),
            sql,
          );
        else
          addLog(
            true,
            r.message ?? `${r.affectedRows != null ? plural(r.affectedRows, "row") + " affected" : t("Done")} in ${formatDuration(r.durationMs)}`,
            sql,
          );
      }
      const failed = res.results.find((r) => r.error);
      const sets = res.results.filter((r) => r.hasRows && !r.error);
      setAnnouncement(
        failed
          ? t("Statement {0} failed: {1}", failed.index + 1, failed.error?.message ?? "")
          : sets.length
            ? t("{0} returned", sets.map((r) => `${plural(r.rows.length, "row")}${r.truncated ? t(" (there are more)") : ""}`).join(", "))
            : t("{0} run", plural(res.results.length, "statement")),
      );
      if (failed) {
        setActive("log");
        const span = spans[failed.index];
        if (span) {
          const pos = failed.error?.position;
          if (pos && pos > 0) editor.current?.select(span.start + pos - 1, Math.min(span.end, span.start + pos + 8));
          else editor.current?.select(span.start, span.end);
        }
      } else {
        const firstSet = res.results.findIndex((r) => r.hasRows);
        setActive(firstSet >= 0 ? firstSet : "log");
      }
      addHistory(connection.id, {
        sql: spans.map((s) => s.text).join(";\n"),
        database,
        at: Date.now(),
        ok: !failed,
        durationMs: performance.now() - started,
      });
    } catch (e) {
      addLog(false, errorText(e), spans.map((s) => s.text).join(";\n"));
      setAnnouncement(`Failed: ${errorText(e)}`);
      setActive("log");
    } finally {
      setRunning(null);
    }
  }

  async function endTransaction(sql: "COMMIT" | "ROLLBACK") {
    try {
      const res = await client.run([sql], { database, pin: tab.id });
      const err = res.results[0]?.error;
      if (err) throw new Error(err.message);
      setInTx(res.inTransaction);
      addLog(true, sql === "COMMIT" ? t("Transaction committed") : t("Transaction rolled back"), sql);
      services.toast({ appearance: sql === "COMMIT" ? "success" : "info", title: sql === "COMMIT" ? t("Committed") : t("Rolled back") });
    } catch (e) {
      services.toast({ appearance: "error", title: t("{0} failed", sql), description: errorText(e) });
    }
  }

  async function save(as = false) {
    let path = as ? null : (tab.path ?? null);
    if (!path) {
      const picked = await saveDialog({
        defaultPath: tab.path ?? `${tab.title.replace(/[\\/:*?"<>|]/g, "_")}.sql`,
        filters: [{ name: "SQL", extensions: ["sql"] }],
      });
      if (typeof picked !== "string") return;
      path = picked;
    }
    const text = editor.current?.getText() ?? tab.sql;
    try {
      await api.writeTextFile(path, text);
      onChange({ path, title: fileName(path), savedSql: text, sql: text });
    } catch (e) {
      services.toast({ appearance: "error", title: t("The file couldn't be saved"), description: errorText(e) });
    }
  }

  async function format() {
    const { format: formatSql } = await import("sql-formatter");
    try {
      const formatted = formatSql(editor.current?.getText() ?? tab.sql, {
        language: d.formatterLanguage,
        keywordCase: settings.uppercaseKeywords ? "upper" : "preserve",
        tabWidth: 2,
      });
      editor.current?.replaceAll(formatted);
    } catch (e) {
      services.toast({ appearance: "warning", title: t("Couldn't format this SQL"), description: errorText(e) });
    }
  }

  function startSplit(e: React.PointerEvent) {
    e.preventDefault();
    const box = body.current?.getBoundingClientRect();
    if (!box) return;
    const move = (ev: PointerEvent) => setSplit(clamp((ev.clientY - box.top) / box.height, 0.15, 0.85));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  const current = typeof active === "number" ? results[active] : null;
  const sets = useMemo(() => results.map((r, i) => ({ r, i })).filter(({ r }) => r.hasRows), [results]);

  return (
    <section
      className="query-view"
      aria-label={tab.title}
      aria-busy={!!running}
      onKeyDown={(e) => {
        const mod = e.ctrlKey || e.metaKey;
        if (mod && e.shiftKey && e.key.toLowerCase() === "s") {
          e.preventDefault();
          void save(true);
        } else if (mod && e.shiftKey && e.key.toLowerCase() === "e") {
          e.preventDefault();
          void explain(e.altKey && canAnalyze(connection.engine));
        } else if (mod && !e.shiftKey && e.key.toLowerCase() === "h") {
          e.preventDefault();
          setShowHistory(true);
        }
      }}
    >
      <div className="visually-hidden" role="status" aria-live="polite">
        {announcement}
      </div>
      <div className="query-toolbar">
        <Button
          appearance="primary"
          spacing="compact"
          iconBefore={Play}
          loading={!!running}
          onClick={() => void run("current")}
          tooltip={t("Run the statement at the cursor, or the selection")}
          shortcut={`${MOD}+Enter`}
        >
          {t("Run")}
        </Button>
        <Button
          spacing="compact"
          iconBefore={PlayCircle}
          disabled={!!running}
          onClick={() => void run("all")}
          tooltip={t("Run every statement")}
          shortcut={`${MOD}+Shift+Enter`}
        >
          {t("Run all")}
        </Button>
        <Button
          spacing="compact"
          appearance="subtle"
          iconBefore={Network}
          disabled={!!running}
          onClick={() => void explain(false)}
          tooltip={t("Show how the statement at the cursor would run")}
          shortcut={`${MOD}+Shift+E`}
        >
          {t("Explain")}
        </Button>
        {canAnalyze(connection.engine) && (
          <Button
            spacing="compact"
            appearance="subtle"
            iconBefore={Gauge}
            disabled={!!running}
            onClick={() => void explain(true)}
            tooltip={t("Run the statement and measure each step")}
            shortcut={`${MOD}+Shift+Alt+E`}
          >
            {t("Analyze")}
          </Button>
        )}
        {running && (
          <Button appearance="danger" spacing="compact" iconBefore={Square} onClick={() => void api.cancel(client.sessionId, running)}>
            {t("Stop")}
          </Button>
        )}
        <span className="toolbar-divider" />
        <Button appearance="subtle" spacing="compact" iconBefore={WandSparkles} onClick={() => void format()} shortcut="Shift+Alt+F">
          {t("Format")}
        </Button>
        <IconButton icon={History} label={t("History")} shortcut={`${MOD}+H`} spacing="compact" onClick={() => setShowHistory(true)} />
        <IconButton icon={FolderOpen} label={t("Open SQL file")} shortcut={`${MOD}+O`} spacing="compact" onClick={onOpenFile} />
        <IconButton
          icon={Save}
          label={tab.path ? t("Save {0}", fileName(tab.path)) : t("Save as .sql file")}
          shortcut={`${MOD}+S`}
          spacing="compact"
          onClick={() => void save()}
        />
        {d.hasDatabases && (
          <label className="db-select">
            <Database size={14} aria-hidden="true" />
            <select value={tab.database ?? ""} onChange={(e) => onChange({ database: e.target.value || null })} aria-label={t("Database")}>
              <option value="">{connection.database || t("Server default")}</option>
              {databases
                .filter((name) => name !== connection.database)
                .map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
            </select>
          </label>
        )}
        <span className="toolbar-spacer" />
        {inTx && (
          <div className="tx-pill" role="status">
            <span className="tx-dot" aria-hidden="true" />
            {t("Transaction open")}
            <Button appearance="subtle" spacing="compact" iconBefore={Undo2} onClick={() => void endTransaction("ROLLBACK")}>
              {t("Roll back")}
            </Button>
            <Button appearance="primary" spacing="compact" iconBefore={Check} onClick={() => void endTransaction("COMMIT")}>
              {t("Commit")}
            </Button>
          </div>
        )}
      </div>

      <div className="query-body" ref={body} style={{ gridTemplateRows: `${split}fr 6px ${1 - split}fr` }}>
        <div className="query-editor">
          <SqlEditor
            value={tab.sql}
            onChange={(sql) => onChange({ sql })}
            dialect={d}
            schema={schema}
            defaultSchema={d.defaultSchema ?? undefined}
            uppercaseKeywords={settings.uppercaseKeywords}
            placeholder={t("Write SQL here. {0}+Enter runs the statement at the cursor.", MOD)}
            onRun={(mode) => void run(mode)}
            onFormat={() => void format()}
            onSave={() => void save()}
            onReady={(a) => {
              editor.current = a;
            }}
          />
        </div>
        <div className="splitter" role="separator" aria-orientation="horizontal" onPointerDown={startSplit} />
        <div className="results">
          <div className="results-tabs" role="tablist">
            {sets.map(({ r, i }, n) => (
              <button
                key={i}
                type="button"
                role="tab"
                aria-selected={active === i}
                className={cx("results-tab", active === i && "is-selected")}
                onClick={() => setActive(i)}
              >
                {t("Result")}{" "}{n + 1}
                <span className="results-tab-count">
                  {formatCount(r.rowCount)}
                  {r.truncated && r.rowCount <= r.rows.length ? "+" : ""}
                </span>
              </button>
            ))}
            {plan && (
              <button
                type="button"
                role="tab"
                aria-selected={active === "plan"}
                className={cx("results-tab", active === "plan" && "is-selected")}
                onClick={() => setActive("plan")}
              >
                <Network size={14} aria-hidden="true" />
                {t("Plan")}
              </button>
            )}
            <button
              type="button"
              role="tab"
              aria-selected={active === "log"}
              className={cx("results-tab", active === "log" && "is-selected")}
              onClick={() => setActive("log")}
            >
              <ListChecks size={14} aria-hidden="true" />
              {t("Messages")}
              {log.some((l) => !l.ok) && <span className="results-tab-alert" aria-label={t("has errors")} />}
            </button>
            <span className="toolbar-spacer" />
            {current && (
              <span className="results-meta">
                {current.truncated && <Lozenge appearance="warning">{t("first {0} rows", formatCount(current.rows.length))}</Lozenge>}
                <span>{formatDuration(current.durationMs)}</span>
                <IconButton
                  icon={Copy}
                  label={t("Copy results")}
                  spacing="compact"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    services.openMenu({
                      x: r.left,
                      y: r.bottom + 4,
                      items: COPY_FORMATS.map((f) => ({
                        label: f.label,
                        icon: ClipboardCopy,
                        onSelect: () => void navigator.clipboard.writeText(copyRows(f.id, current.columns, current.rows, { dialect: d })),
                      })),
                    });
                  }}
                />
                <div className="segmented results-view" role="radiogroup" aria-label={t("Show results as")}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={view === "grid"}
                    className={cx("segment", view === "grid" && "is-selected")}
                    onClick={() => setView("grid")}
                  >
                    <Table2 size={14} aria-hidden="true" />
                    {t("Grid")}
                  </button>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={view === "chart"}
                    className={cx("segment", view === "chart" && "is-selected")}
                    onClick={() => setView("chart")}
                  >
                    <ChartColumn size={14} aria-hidden="true" />
                    {t("Chart")}
                  </button>
                </div>
                <IconButton icon={Download} label={t("Export results…")} spacing="compact" onClick={() => setExporting(true)} />
                <IconButton
                  icon={PanelRight}
                  label={inspector ? t("Hide value panel") : t("Show value panel")}
                  selected={inspector}
                  spacing="compact"
                  onClick={() => setInspector(!inspector)}
                />
              </span>
            )}
          </div>
          {active === "plan" && plan ? (
            <PlanView plan={plan.plan} raw={plan.raw} sql={plan.sql} />
          ) : current && view === "chart" ? (
            // A new run is a new result object, so the chart starts from its own defaults.
            <ResultChart key={resultKey(current)} result={current} />
          ) : current ? (
            <div className="results-body">
              <DataGrid
                key={active}
                label={t("Result {0}", typeof active === "number" ? active + 1 : "")}
                columns={current.columns.map((c) => ({ name: c.name, typeName: c.typeName, kind: c.kind }))}
                rows={current.rows}
                empty={<span>{t("No rows")}</span>}
                onActiveChange={setCell}
                onInspect={() => setInspector(true)}
                onCellMenu={(e, at, rows) => {
                  e.preventDefault();
                  const data = rows.map((r) => current.rows[r]);
                  services.openMenu({
                    x: e.clientX,
                    y: e.clientY,
                    items: [
                      {
                        label: t("Copy value"),
                        icon: Copy,
                        shortcut: "Ctrl+C",
                        onSelect: () => void navigator.clipboard.writeText(cellText(current.rows[at.row][at.col]) ?? ""),
                      },
                      ...COPY_FORMATS.map((f) => ({
                        label: rows.length > 1 ? f.label.replace(t("Copy as"), t("Copy {0} rows as", rows.length)) : f.label,
                        icon: ClipboardCopy,
                        onSelect: () => void navigator.clipboard.writeText(copyRows(f.id, current.columns, data, { dialect: d })),
                      })),
                      { type: "separator" as const },
                      { label: t("Show whole value"), icon: PanelRight, shortcut: "Shift+Enter", onSelect: () => setInspector(true) },
                    ],
                  });
                }}
              />
              {inspector && (
                <ValueEditor
                  column={cell && current.columns[cell.col] ? current.columns[cell.col] : null}
                  value={cell && current.rows[cell.row] ? current.rows[cell.row][cell.col] : undefined}
                  editable={false}
                  onClose={() => setInspector(false)}
                />
              )}
            </div>
          ) : (
            <div className="log" role="log">
              {log.length === 0 ? (
                <p className="log-empty">{t("Results and messages show up here.")}</p>
              ) : (
                [...log].reverse().map((l) => (
                  <div key={l.id} className={cx("log-row", !l.ok && "is-error")}>
                    {l.ok ? (
                      <CircleCheck size={14} className="log-icon" aria-label={t("Succeeded")} />
                    ) : (
                      <CircleAlert size={14} className="log-icon" aria-label={t("Failed")} />
                    )}
                    <span className="log-time">{new Date(l.at).toLocaleTimeString()}</span>
                    <span className="log-text">{l.text}</span>
                    <code className="log-sql">{summarize(l.sql, 120)}</code>
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      </div>
      {showHistory && (
        <HistoryDialog
          connectionId={connection.id}
          connectionName={connectionLabel(connection)}
          onClose={() => setShowHistory(false)}
          onPick={(entry, how) => {
            setShowHistory(false);
            if (how === "tab") onNewTab(entry.sql, entry.database);
            else if (how === "insert") editor.current?.insert(entry.sql);
            else {
              editor.current?.replaceAll(entry.sql);
              editor.current?.focus();
            }
          }}
        />
      )}
      {exporting && current && (
        <ExportDialog
          session={session}
          onClose={() => setExporting(false)}
          source={{
            label: t("query results"),
            baseName: tab.path ? fileName(tab.path).replace(/\.sql$/i, "") : "results",
            database,
            table: d.quote("results"),
            choices: [{ id: "query", label: t("Every row the statement returns"), sql: spansRef.current[current.index]?.text ?? "" }],
          }}
        />
      )}
    </section>
  );
}
