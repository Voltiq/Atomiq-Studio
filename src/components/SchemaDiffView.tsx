import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { ArrowLeftRight, ArrowRight, Copy, Eye, GitCompareArrows, SquareTerminal, Table2 } from "lucide-react";
import { Button, IconButton } from "./ui/Button";
import { Checkbox, Segmented, Select } from "./ui/Field";
import { EmptyState, Lozenge, ProgressBar, SectionMessage, Spinner } from "./ui/Feedback";
import { ITEM_ICONS } from "./Explorer";
import { useServices } from "../app/services";
import { errorText } from "../lib/api";
import { compareSnapshots, countChanges, migrationScript, readSnapshot, type DiffChange, type ObjectDiff } from "../lib/schemaDiff";
import { connectionLabel, SQLITE_MAIN, type OpenSession, type Tab } from "../lib/workspace";
import type { Connection } from "../lib/types";
import { plural } from "../lib/format";
import { cx } from "../lib/utils";

const SqlEditor = lazy(() => import("./SqlEditor").then((m) => ({ default: m.SqlEditor })));

type DiffTab = Extract<Tab, { kind: "schema-diff" }>;
export interface DiffPlace {
  connId: string;
  database: string;
  schema: string | null;
}

const CHANGE: Record<DiffChange, { label: string; appearance: "success" | "information" | "danger" }> = {
  create: { label: "Create", appearance: "success" },
  alter: { label: "Change", appearance: "information" },
  drop: { label: "Drop", appearance: "danger" },
};

const KIND_LABEL: Record<ObjectDiff["kind"], string> = {
  table: "Table",
  view: "View",
  function: "Function",
  procedure: "Procedure",
  macro: "Macro",
  trigger: "Trigger",
  event: "Event",
  sequence: "Sequence",
  type: "Type",
};

function kindIcon(kind: ObjectDiff["kind"]) {
  if (kind === "table") return <Table2 size={14} aria-hidden="true" />;
  if (kind === "view") return <Eye size={14} aria-hidden="true" />;
  return ITEM_ICONS[kind];
}

const placeText = (p: DiffPlace, s: OpenSession | undefined, connections: Connection[]) => {
  const conn = connections.find((c) => c.id === p.connId);
  const where = [s?.dialect.hasDatabases ? p.database : null, p.schema].filter(Boolean).join(".");
  return `${conn ? connectionLabel(conn) : "?"}${where ? ` · ${where}` : ""}`;
};

/** Picks a connection, database and schema. Only open connections of the same kind can be compared. */
function PlacePicker({
  label,
  place,
  sessions,
  connections,
  family,
  onChange,
}: {
  label: string;
  place: DiffPlace | null;
  sessions: Record<string, OpenSession>;
  connections: Connection[];
  family: OpenSession["dialect"]["family"];
  onChange: (p: DiffPlace) => void;
}) {
  const open = connections.filter((c) => sessions[c.id]?.dialect.family === family);
  const s = place ? sessions[place.connId] : undefined;
  const [databases, setDatabases] = useState<string[]>([]);
  const [schemas, setSchemas] = useState<string[]>([]);

  useEffect(() => {
    let live = true;
    setDatabases([]);
    if (!s || !s.dialect.hasDatabases) return;
    s.dialect
      .listDatabases(s.client, false)
      .then((list) => live && setDatabases(list.map((x) => x.name).filter((n) => !s.dialect.systemDatabases.includes(n))))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [s]);

  useEffect(() => {
    let live = true;
    setSchemas([]);
    if (!s || !place || !s.dialect.hasSchemas) return;
    s.dialect
      .listSchemas(s.client, place.database)
      .then((list) => live && setSchemas(list.map((x) => x.name)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [s, place?.database]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickConnection = (connId: string) => {
    const t = sessions[connId];
    if (!t) return;
    const d = t.dialect;
    const database = d.hasDatabases ? t.info.database || t.connection.database || "" : SQLITE_MAIN;
    onChange({
      connId,
      database,
      schema: d.hasSchemas ? (d.defaultSchema ?? "public") : null,
    });
  };
  const withCurrent = (list: string[], v: string | null | undefined) => (v && !list.includes(v) ? [v, ...list] : list);

  return (
    <div className="diff-place" role="group" aria-label={label}>
      <span className="diff-place-label">{label}</span>
      <div className="diff-place-fields">
        <Select
          label="Connection"
          value={place?.connId ?? ""}
          options={[...(place ? [] : [{ value: "", label: "Choose…" }]), ...open.map((c) => ({ value: c.id, label: connectionLabel(c) }))]}
          onChange={pickConnection}
        />
        {s?.dialect.hasDatabases && place && (
          <Select
            label="Database"
            value={place.database}
            options={withCurrent(databases, place.database).map((n) => ({
              value: n,
              label: n,
            }))}
            onChange={(database) =>
              onChange({
                ...place,
                database,
                schema: s.dialect.hasSchemas ? (s.dialect.defaultSchema ?? "public") : null,
              })
            }
          />
        )}
        {s?.dialect.hasSchemas && place && (
          <Select
            label="Schema"
            value={place.schema ?? ""}
            options={withCurrent(schemas, place.schema).map((n) => ({
              value: n,
              label: n,
            }))}
            onChange={(schema) => onChange({ ...place, schema })}
          />
        )}
      </div>
    </div>
  );
}

interface Result {
  diffs: ObjectDiff[];
  source: DiffPlace;
  target: DiffPlace;
}

export function SchemaDiffView({
  tab,
  sessions,
  connections,
  onChange,
  onOpenQuery,
}: {
  tab: DiffTab;
  sessions: Record<string, OpenSession>;
  connections: Connection[];
  onChange: (patch: Partial<DiffTab>) => void;
  onOpenQuery: (connId: string, database: string | null, sql: string) => void;
}) {
  const services = useServices();
  const source: DiffPlace = {
    connId: tab.connId,
    database: tab.database,
    schema: tab.schema,
  };
  const target = tab.target;
  const ss = sessions[source.connId];
  const ts = target ? sessions[target.connId] : undefined;
  const family = ss.dialect.family;
  const [result, setResult] = useState<Result | null>(null);
  const [running, setRunning] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [pane, setPane] = useState<"object" | "script">("script");

  const same = !!target && target.connId === source.connId && target.database === source.database && target.schema === source.schema;

  async function compare() {
    if (!target || !ts) return;
    setError(null);
    setRunning({ done: 0, total: 0 });
    try {
      const progress = [
        { done: 0, total: 0 },
        { done: 0, total: 0 },
      ];
      const report = (i: number) => (done: number, total: number) => {
        progress[i] = { done, total };
        setRunning({
          done: progress[0].done + progress[1].done,
          total: progress[0].total + progress[1].total,
        });
      };
      const [a, b] = await Promise.all([
        readSnapshot(ss.dialect, ss.client, { database: source.database, schema: source.schema }, report(0)),
        readSnapshot(ts.dialect, ts.client, { database: target.database, schema: target.schema }, report(1)),
      ]);
      const diffs = compareSnapshots(a, b, ss.dialect, ts.dialect);
      setResult({ diffs, source, target });
      setChecked(new Set(diffs.map((x) => x.key)));
      setSelected(diffs[0]?.key ?? null);
      setPane("script");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setRunning(null);
    }
  }

  // A result belongs to the places it was made for.
  const stale =
    !!result &&
    (result.source.connId !== source.connId ||
      result.source.database !== source.database ||
      result.source.schema !== source.schema ||
      result.target.connId !== target?.connId ||
      result.target.database !== target?.database ||
      result.target.schema !== target?.schema);

  const rs = result ? sessions[result.target.connId] : undefined;
  const script = useMemo(() => {
    if (!result || !rs) return "";
    const chosen = result.diffs.filter((x) => checked.has(x.key));
    return migrationScript(chosen, rs.dialect, [
      `Makes ${placeText(result.target, rs, connections)} match ${placeText(result.source, sessions[result.source.connId], connections)}.`,
      "Read it through before running it: dropped tables and columns take their data with them.",
    ]);
  }, [result, checked, rs, connections, sessions]);

  const current = result?.diffs.find((x) => x.key === selected) ?? null;
  const counts = result ? countChanges(result.diffs) : null;
  const warnings = result ? result.diffs.filter((x) => checked.has(x.key)).flatMap((x) => x.warnings) : [];
  const uniqueWarnings = [...new Set(warnings)];
  const drops = result ? result.diffs.filter((x) => checked.has(x.key) && x.change === "drop" && x.kind === "table").length : 0;

  const toggleAll = (on: boolean) => setChecked(on ? new Set(result?.diffs.map((x) => x.key)) : new Set());
  const allOn = !!result && result.diffs.length > 0 && checked.size === result.diffs.length;

  return (
    <section className="schema-diff" aria-label="Schema diff">
      <header className="view-header">
        <div className="view-title">
          <GitCompareArrows size={16} aria-hidden="true" />
          <h1 className="view-name">Schema diff</h1>
          {result && counts && !stale && (
            <span className="view-where">
              {result.diffs.length === 0
                ? "no differences"
                : [
                    counts.create && `${counts.create} to create`,
                    counts.alter && `${counts.alter} to change`,
                    counts.drop && `${counts.drop} to drop`,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
            </span>
          )}
        </div>
      </header>

      <div className="diff-places">
        <PlacePicker
          label="Source: how it should be"
          place={source}
          sessions={sessions}
          connections={connections}
          family={family}
          onChange={(p) =>
            onChange({
              connId: p.connId,
              database: p.database,
              schema: p.schema,
            })
          }
        />
        <div className="diff-places-middle">
          <ArrowRight size={16} aria-hidden="true" className="diff-arrow" />
          <IconButton
            icon={ArrowLeftRight}
            label="Swap source and target"
            spacing="compact"
            disabled={!target || !ts}
            onClick={() =>
              target &&
              onChange({
                connId: target.connId,
                database: target.database,
                schema: target.schema,
                target: source,
              })
            }
          />
        </div>
        <PlacePicker
          label="Target: what the script changes"
          place={target}
          sessions={sessions}
          connections={connections}
          family={family}
          onChange={(p) => onChange({ target: p })}
        />
        <div className="diff-places-run">
          <Button
            appearance="primary"
            iconBefore={GitCompareArrows}
            disabled={!target || !ts || same}
            loading={!!running}
            onClick={() => void compare()}
          >
            {result ? "Compare again" : "Compare"}
          </Button>
        </div>
      </div>

      {running ? (
        <div className="view-loading">
          <div className="diff-progress">
            <Spinner size={20} label="Reading both schemas" />
            {running.total > 0 && <ProgressBar value={running.done / running.total} />}
            <span>{running.total > 0 ? `Read ${running.done} of ${running.total} objects` : "Listing objects"}</span>
          </div>
        </div>
      ) : error ? (
        <div className="diff-message">
          <SectionMessage appearance="danger" title="Couldn't compare">
            {error}
          </SectionMessage>
        </div>
      ) : !result ? (
        <div className="diff-empty">
          <EmptyState
            icon={GitCompareArrows}
            title={same ? "Choose a different target" : target ? "Ready to compare" : "Choose what to compare with"}
          >
            {same
              ? "The source and target are the same schema."
              : target && !ts
                ? "Connect to the target's connection first."
                : "Atomiq Studio reads tables, views, routines, triggers, sequences and types on both sides, then writes the script that makes the target match the source. Nothing runs until you run the script."}
          </EmptyState>
        </div>
      ) : result.diffs.length === 0 ? (
        <div className="diff-empty">
          <EmptyState icon={GitCompareArrows} title="No differences">
            {placeText(result.target, rs, connections)} has the same structure as{" "}
            {placeText(result.source, sessions[result.source.connId], connections)}.
          </EmptyState>
        </div>
      ) : (
        <div className={cx("diff-body", stale && "is-stale")}>
          <div className="diff-list" role="list" aria-label="Differences">
            <div className="diff-list-head">
              <Checkbox
                checked={allOn}
                indeterminate={checked.size > 0 && !allOn}
                onChange={toggleAll}
                label={`${checked.size} of ${plural(result.diffs.length, "difference")} in the script`}
              />
            </div>
            {result.diffs.map((x) => (
              <div
                key={x.key}
                role="listitem"
                className={cx("diff-row", selected === x.key && pane === "object" && "is-selected")}
                onClick={() => {
                  setSelected(x.key);
                  setPane("object");
                }}
              >
                <span onClick={(e) => e.stopPropagation()}>
                  <Checkbox
                    checked={checked.has(x.key)}
                    onChange={(on) =>
                      setChecked((all) => {
                        const next = new Set(all);
                        if (on) next.add(x.key);
                        else next.delete(x.key);
                        return next;
                      })
                    }
                    label={<span className="visually-hidden">Include {x.name}</span>}
                  />
                </span>
                <span className="diff-row-icon" data-tooltip={KIND_LABEL[x.kind]}>
                  {kindIcon(x.kind)}
                </span>
                <span className="diff-row-name">
                  {x.name}
                  {x.detail && <span className="diff-row-detail">{x.detail}</span>}
                </span>
                <Lozenge appearance={CHANGE[x.change].appearance}>{CHANGE[x.change].label}</Lozenge>
              </div>
            ))}
          </div>

          <div className="diff-pane">
            <div className="diff-pane-head">
              <Segmented
                label="Show"
                value={pane}
                onChange={setPane}
                options={[
                  { value: "script", label: "Migration script" },
                  { value: "object", label: current ? current.name : "Object" },
                ]}
              />
              <span className="diff-pane-spacer" />
              {pane === "script" && (
                <>
                  <Button
                    appearance="subtle"
                    spacing="compact"
                    iconBefore={Copy}
                    disabled={!script}
                    onClick={() => {
                      void navigator.clipboard.writeText(script);
                      services.toast({
                        appearance: "success",
                        title: "Copied the migration script",
                      });
                    }}
                  >
                    Copy
                  </Button>
                  <Button
                    appearance="primary"
                    spacing="compact"
                    iconBefore={SquareTerminal}
                    disabled={!script || !rs}
                    onClick={() => onOpenQuery(result.target.connId, rs?.dialect.hasDatabases ? result.target.database : null, script)}
                  >
                    Open in query tab
                  </Button>
                </>
              )}
            </div>
            {stale && (
              <SectionMessage appearance="warning" title="The places changed since this comparison">
                Compare again to see the differences for what's chosen now.
              </SectionMessage>
            )}
            {pane === "script" ? (
              <div className="diff-script">
                {(drops > 0 || uniqueWarnings.length > 0) && (
                  <SectionMessage appearance="warning">
                    {drops > 0 && <p>The script drops {plural(drops, "table")} on the target, and their rows with them.</p>}
                    {uniqueWarnings.map((w, i) => (
                      <p key={i}>{w}</p>
                    ))}
                  </SectionMessage>
                )}
                {script ? (
                  <Suspense
                    fallback={
                      <div className="view-loading">
                        <Spinner size={20} />
                      </div>
                    }
                  >
                    <SqlEditor value={script} readOnly dialect={rs!.dialect} className="sql-editor ddl-editor" />
                  </Suspense>
                ) : (
                  <EmptyState icon={GitCompareArrows} title="Nothing chosen" compact>
                    Tick the differences the script should take care of.
                  </EmptyState>
                )}
              </div>
            ) : current && rs ? (
              <ObjectPane diff={current} session={rs} />
            ) : null}
          </div>
        </div>
      )}
    </section>
  );
}

function ObjectPane({ diff, session }: { diff: ObjectDiff; session: OpenSession }) {
  const d = session.dialect;
  const own = useMemo(() => migrationScript([{ ...diff, before: [], after: [] }], d, [], false), [diff, d]);
  return (
    <div className="diff-object">
      <div className="diff-object-head">
        <span className="diff-row-icon">{kindIcon(diff.kind)}</span>
        <h2 className="diff-object-name">{diff.name}</h2>
        <Lozenge appearance={CHANGE[diff.change].appearance}>{CHANGE[diff.change].label}</Lozenge>
        <span className="diff-object-kind">{KIND_LABEL[diff.kind]}</span>
      </div>
      <ul className="diff-notes">
        {diff.notes.map((n, i) => (
          <li key={i}>{n}</li>
        ))}
      </ul>
      {diff.warnings.map((w, i) => (
        <SectionMessage key={i} appearance="warning">
          {w}
        </SectionMessage>
      ))}
      <Suspense
        fallback={
          <div className="view-loading">
            <Spinner size={20} />
          </div>
        }
      >
        {(diff.source != null || diff.target != null) && (
          <div className="diff-sides">
            <div className="diff-side">
              <h3 className="diff-side-label">Source</h3>
              {diff.source != null ? (
                <SqlEditor value={diff.source} readOnly dialect={d} lineNumbers={false} className="sql-editor ddl-editor" />
              ) : (
                <p className="diff-side-none">Not in the source</p>
              )}
            </div>
            <div className="diff-side">
              <h3 className="diff-side-label">Target</h3>
              {diff.target != null ? (
                <SqlEditor value={diff.target} readOnly dialect={d} lineNumbers={false} className="sql-editor ddl-editor" />
              ) : (
                <p className="diff-side-none">Not in the target</p>
              )}
            </div>
          </div>
        )}
        <h3 className="diff-side-label">Statements</h3>
        <div className="diff-own">
          <SqlEditor value={own} readOnly dialect={d} className="sql-editor ddl-editor" />
        </div>
      </Suspense>
    </div>
  );
}
