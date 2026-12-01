import { lazy, Suspense, useMemo, useState } from "react";
import { ArrowLeftRight, ArrowRight, Copy, Eye, GitCompareArrows, SquareTerminal, Table2 } from "lucide-react";
import { Button, IconButton } from "./ui/Button";
import { Checkbox, Segmented } from "./ui/Field";
import { EmptyState, Lozenge, ProgressBar, SectionMessage, Spinner } from "./ui/Feedback";
import { ITEM_ICONS } from "./Explorer";
import { PlacePicker } from "./PlacePicker";
import { useServices } from "../app/services";
import { errorText } from "../lib/api";
import { compareSnapshots, countChanges, migrationScript, readSnapshot, type DiffChange, type ObjectDiff } from "../lib/schemaDiff";
import { connectionLabel, type OpenSession, type Tab } from "../lib/workspace";
import type { Connection } from "../lib/types";
import { plural } from "../lib/format";
import { cx } from "../lib/utils";
import { t } from "../lib/i18n";

const SqlEditor = lazy(() => import("./SqlEditor").then((m) => ({ default: m.SqlEditor })));

type DiffTab = Extract<Tab, { kind: "schema-diff" }>;
export interface DiffPlace {
  connId: string;
  database: string;
  schema: string | null;
}

const CHANGE: Record<DiffChange, { label: string; appearance: "success" | "information" | "danger" }> = {
  create: { label: t("Create"), appearance: "success" },
  alter: { label: t("Change"), appearance: "information" },
  drop: { label: t("Drop"), appearance: "danger" },
};

const KIND_LABEL: Record<ObjectDiff["kind"], string> = {
  table: t("Table"),
  view: t("View"),
  function: t("Function"),
  procedure: t("Procedure"),
  macro: t("Macro"),
  trigger: t("Trigger"),
  event: t("Event"),
  sequence: t("Sequence"),
  type: t("Type"),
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
      t("Makes {0} match {1}.", placeText(result.target, rs, connections), placeText(result.source, sessions[result.source.connId], connections)),
      t("Read it through before running it: dropped tables and columns take their data with them."),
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
    <section className="schema-diff" aria-label={t("Schema diff")}>
      <header className="view-header">
        <div className="view-title">
          <GitCompareArrows size={16} aria-hidden="true" />
          <h1 className="view-name">{t("Schema diff")}</h1>
          {result && counts && !stale && (
            <span className="view-where">
              {result.diffs.length === 0
                ? t("no differences")
                : [
                    counts.create && t("{0} to create", counts.create),
                    counts.alter && t("{0} to change", counts.alter),
                    counts.drop && t("{0} to drop", counts.drop),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
            </span>
          )}
        </div>
      </header>

      <div className="diff-places">
        <PlacePicker
          label={t("Source: how it should be")}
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
            label={t("Swap source and target")}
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
          label={t("Target: what the script changes")}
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
            {result ? t("Compare again") : t("Compare")}
          </Button>
        </div>
      </div>

      {running ? (
        <div className="view-loading">
          <div className="diff-progress">
            <Spinner size={20} label={t("Reading both schemas")} />
            {running.total > 0 && <ProgressBar value={running.done / running.total} />}
            <span>{running.total > 0 ? t("Read {0} of {1} objects", running.done, running.total) : t("Listing objects")}</span>
          </div>
        </div>
      ) : error ? (
        <div className="diff-message">
          <SectionMessage appearance="danger" title={t("Couldn't compare")}>
            {error}
          </SectionMessage>
        </div>
      ) : !result ? (
        <div className="diff-empty">
          <EmptyState
            icon={GitCompareArrows}
            title={same ? t("Choose a different target") : target ? t("Ready to compare") : t("Choose what to compare with")}
          >
            {same
              ? t("The source and target are the same schema.")
              : target && !ts
                ? t("Connect to the target's connection first.")
                : t("Atomiq Studio reads tables, views, routines, triggers, sequences and types on both sides, then writes the script that makes the target match the source. Nothing runs until you run the script.")}
          </EmptyState>
        </div>
      ) : result.diffs.length === 0 ? (
        <div className="diff-empty">
          <EmptyState icon={GitCompareArrows} title={t("No differences")}>
            {t("{0} has the same structure as {1}.", placeText(result.target, rs, connections), placeText(result.source, sessions[result.source.connId], connections))}
          </EmptyState>
        </div>
      ) : (
        <div className={cx("diff-body", stale && "is-stale")}>
          <div className="diff-list" role="list" aria-label={t("Differences")}>
            <div className="diff-list-head">
              <Checkbox
                checked={allOn}
                indeterminate={checked.size > 0 && !allOn}
                onChange={toggleAll}
                label={t("{0} of {1} in the script", checked.size, plural(result.diffs.length, "difference"))}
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
                    label={<span className="visually-hidden">{t("Include")}{" "}{x.name}</span>}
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
                label={t("Show")}
                value={pane}
                onChange={setPane}
                options={[
                  { value: "script", label: t("Migration script") },
                  { value: "object", label: current ? current.name : t("Object") },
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
                        title: t("Copied the migration script"),
                      });
                    }}
                  >
                    {t("Copy")}
                  </Button>
                  <Button
                    appearance="primary"
                    spacing="compact"
                    iconBefore={SquareTerminal}
                    disabled={!script || !rs}
                    onClick={() => onOpenQuery(result.target.connId, rs?.dialect.hasDatabases ? result.target.database : null, script)}
                  >
                    {t("Open in query tab")}
                  </Button>
                </>
              )}
            </div>
            {stale && (
              <SectionMessage appearance="warning" title={t("The places changed since this comparison")}>
                {t("Compare again to see the differences for what's chosen now.")}
              </SectionMessage>
            )}
            {pane === "script" ? (
              <div className="diff-script">
                {(drops > 0 || uniqueWarnings.length > 0) && (
                  <SectionMessage appearance="warning">
                    {drops > 0 && <p>{t("The script drops {0} on the target, and their rows with them.", plural(drops, "table"))}</p>}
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
                  <EmptyState icon={GitCompareArrows} title={t("Nothing chosen")} compact>
                    {t("Tick the differences the script should take care of.")}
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
              <h3 className="diff-side-label">{t("Source")}</h3>
              {diff.source != null ? (
                <SqlEditor value={diff.source} readOnly dialect={d} lineNumbers={false} className="sql-editor ddl-editor" />
              ) : (
                <p className="diff-side-none">{t("Not in the source")}</p>
              )}
            </div>
            <div className="diff-side">
              <h3 className="diff-side-label">{t("Target")}</h3>
              {diff.target != null ? (
                <SqlEditor value={diff.target} readOnly dialect={d} lineNumbers={false} className="sql-editor ddl-editor" />
              ) : (
                <p className="diff-side-none">{t("Not in the target")}</p>
              )}
            </div>
          </div>
        )}
        <h3 className="diff-side-label">{t("Statements")}</h3>
        <div className="diff-own">
          <SqlEditor value={own} readOnly dialect={d} className="sql-editor ddl-editor" />
        </div>
      </Suspense>
    </div>
  );
}
