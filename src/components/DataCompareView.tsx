import { useEffect, useMemo, useState } from "react";
import { ArrowLeftRight, ArrowRight, Copy, Rows3, SquareTerminal } from "lucide-react";
import { Button, IconButton } from "./ui/Button";
import { Checkbox, Segmented, TextField } from "./ui/Field";
import { EmptyState, SectionMessage, Spinner } from "./ui/Feedback";
import { PlacePicker, type Place } from "./PlacePicker";
import { useServices } from "../app/services";
import { errorText } from "../lib/api";
import {
  compareRows,
  dataScript,
  defaultKey,
  matchColumns,
  MAX_ROWS,
  readRows,
  shown,
  type Comparison,
  type RowStatus,
  type ScriptChoice,
} from "../lib/dataCompare";
import { connectionLabel, type OpenSession, type Tab } from "../lib/workspace";
import type { Connection, ObjectRef, TableDetails } from "../lib/types";
import { plural } from "../lib/format";
import { cx } from "../lib/utils";
import { t } from "../lib/i18n";

type CompareTab = Extract<Tab, { kind: "data-compare" }>;

/** Rows drawn at once; the script still covers all of them. */
const SHOWN = 500;

const refOf = (p: Place): ObjectRef => ({ database: p.database, schema: p.schema, name: p.table ?? "" });
const samePlace = (a: Place | null | undefined, b: Place | null | undefined) =>
  !!a && !!b && a.connId === b.connId && a.database === b.database && a.schema === b.schema && a.table === b.table;

async function describeAny(s: OpenSession, ref: ObjectRef): Promise<TableDetails> {
  try {
    return await s.dialect.describe(s.client, ref, "table");
  } catch {
    return s.dialect.describe(s.client, ref, "view");
  }
}

interface Result {
  cmp: Comparison;
  source: Place;
  target: Place;
  targetDetails: TableDetails;
  truncated: boolean;
}

const STATUS_LABEL: Record<RowStatus, string> = {
  different: t("Different"),
  source: t("Only in source"),
  target: t("Only in target"),
  same: t("Same"),
};

export function DataCompareView({
  tab,
  sessions,
  connections,
  onChange,
  onOpenQuery,
}: {
  tab: CompareTab;
  sessions: Record<string, OpenSession>;
  connections: Connection[];
  onChange: (patch: Partial<CompareTab>) => void;
  onOpenQuery: (connId: string, database: string | null, sql: string) => void;
}) {
  const services = useServices();
  const source: Place = { connId: tab.connId, database: tab.database, schema: tab.schema, table: tab.table };
  const target = tab.target;
  const ss = sessions[source.connId];
  const ts = target ? sessions[target.connId] : undefined;
  const [details, setDetails] = useState<{ source: TableDetails; target: TableDetails } | null>(null);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [key, setKey] = useState<string[]>([]);
  const [where, setWhere] = useState("");
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [show, setShow] = useState<RowStatus>("different");
  const [choice, setChoice] = useState<ScriptChoice>({ insert: true, update: true, delete: true });

  const ready = !!source.table && !!target?.table && !!ts;
  const same = samePlace(source, target);

  // Read both tables' columns and keys once both are chosen.
  useEffect(() => {
    let live = true;
    setDetails(null);
    setDetailsError(null);
    if (!ready || !target || !ts || same) return;
    Promise.all([describeAny(ss, refOf(source)), describeAny(ts, refOf(target))])
      .then(([s, t]) => {
        if (!live) return;
        setDetails({ source: s, target: t });
        setKey(defaultKey(s, t, matchColumns(s, t).pairs));
      })
      .catch((e) => live && setDetailsError(errorText(e)));
    return () => {
      live = false;
    };
  }, [ss, ts, source.database, source.schema, source.table, target?.connId, target?.database, target?.schema, target?.table]); // eslint-disable-line react-hooks/exhaustive-deps

  const match = useMemo(() => (details ? matchColumns(details.source, details.target) : null), [details]);

  async function compare() {
    if (!details || !match || !target || !ts) return;
    setError(null);
    setRunning(true);
    try {
      const targetKey = key.map((k) => match.pairs.find((p) => p.source === k)?.target ?? k);
      const [a, b] = await Promise.all([
        readRows(ss.dialect, ss.client, refOf(source), where, key),
        readRows(ts.dialect, ts.client, refOf(target), where, targetKey),
      ]);
      const cmp = compareRows(match.pairs, key, a, b);
      setResult({ cmp, source, target, targetDetails: details.target, truncated: a.truncated || b.truncated });
      setShow(cmp.counts.different ? "different" : cmp.counts.source ? "source" : cmp.counts.target ? "target" : "same");
    } catch (e) {
      setError(errorText(e));
    } finally {
      setRunning(false);
    }
  }

  const stale = !!result && (!samePlace(result.source, source) || !samePlace(result.target, target));
  const rs = result ? sessions[result.target.connId] : undefined;
  const placeText = (p: Place) => {
    const conn = connections.find((c) => c.id === p.connId);
    const s = sessions[p.connId];
    const where = [s?.dialect.hasDatabases ? p.database : null, p.schema, p.table].filter(Boolean).join(".");
    return `${conn ? connectionLabel(conn) : "?"} · ${where}`;
  };

  const script = useMemo(() => {
    if (!result || !rs || result.truncated) return null;
    return dataScript(rs.dialect, refOf(result.target), result.targetDetails, result.cmp, choice, [
      t("Makes the rows of {0} match {1}.", placeText(result.target), placeText(result.source)),
      t("Read it through before running it: deleted rows are gone once it commits."),
    ]);
  }, [result, rs, choice]); // eslint-disable-line react-hooks/exhaustive-deps

  const rows = result ? result.cmp.rows.filter((r) => r.status === show) : [];
  const keySet = new Set(result?.cmp.key ?? []);

  return (
    <section className="schema-diff data-compare" aria-label={t("Data compare")}>
      <header className="view-header">
        <div className="view-title">
          <Rows3 size={16} aria-hidden="true" />
          <h1 className="view-name">{t("Data compare")}</h1>
          {result && !stale && (
            <span className="view-where">
              {result.cmp.counts.different + result.cmp.counts.source + result.cmp.counts.target === 0
                ? t("{0}, all the same", plural(result.cmp.counts.same, "row"))
                : t("{0} different · {1} only in source · {2} only in target · {3} same", result.cmp.counts.different, result.cmp.counts.source, result.cmp.counts.target, result.cmp.counts.same)}
            </span>
          )}
        </div>
      </header>

      <div className="diff-places">
        <PlacePicker
          label={t("Source: the rows as they should be")}
          place={source}
          sessions={sessions}
          connections={connections}
          table="any"
          onChange={(p) => onChange({ connId: p.connId, database: p.database, schema: p.schema, table: p.table ?? "" })}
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
              onChange({ connId: target.connId, database: target.database, schema: target.schema, table: target.table ?? "", target: source })
            }
          />
        </div>
        <PlacePicker
          label={t("Target: the table the script changes")}
          place={target}
          sessions={sessions}
          connections={connections}
          table="table"
          onChange={(p) => onChange({ target: p })}
        />
      </div>

      {details && match && (
        <div className="dc-options">
          <div className="dc-key" role="group" aria-label={t("Key columns")}>
            <span className="diff-place-label">{t("Match rows by")}</span>
            <div className="dc-chips">
              {match.pairs.map((p) => (
                <button
                  key={p.source}
                  type="button"
                  className={cx("dc-chip", key.includes(p.source) && "is-on")}
                  aria-pressed={key.includes(p.source)}
                  onClick={() => setKey((k) => (k.includes(p.source) ? k.filter((x) => x !== p.source) : [...k, p.source]))}
                >
                  {p.source}
                </button>
              ))}
            </div>
          </div>
          <div className="dc-where">
            <TextField label={t("Filter, both sides")} placeholder={t("WHERE … (optional)")} value={where} onChange={(e) => setWhere(e.target.value)} />
          </div>
          <Button appearance="primary" iconBefore={Rows3} disabled={key.length === 0 || same} loading={running} onClick={() => void compare()}>
            {result ? t("Compare again") : t("Compare")}
          </Button>
        </div>
      )}
      {match && (match.onlySource.length > 0 || match.onlyTarget.length > 0) && (
        <p className="dc-note">
          {t("Not compared: {0}", [
            match.onlySource.length ? `${match.onlySource.join(", ")} (only in the source)` : null,
            match.onlyTarget.length ? `${match.onlyTarget.join(", ")} (only in the target)` : null,
          ]
            .filter(Boolean)
            .join("; "))}
        </p>
      )}

      {running ? (
        <div className="view-loading">
          <Spinner size={20} label={t("Reading both tables")} />
        </div>
      ) : error || detailsError ? (
        <div className="diff-message">
          <SectionMessage appearance="danger" title={error ? t("Couldn't compare") : t("Couldn't read the tables")}>
            {error ?? detailsError}
          </SectionMessage>
        </div>
      ) : !result ? (
        <div className="diff-empty">
          <EmptyState
            icon={Rows3}
            title={
              same
                ? t("Choose a different target")
                : ready
                  ? details
                    ? key.length
                      ? t("Ready to compare")
                      : t("Choose a key")
                    : t("Reading the tables")
                  : t("Choose two tables")
            }
          >
            {same
              ? t("The source and target are the same table.")
              : ready && details && key.length === 0
                ? t("Neither table has a primary key or unique index on columns both have. Choose the columns that identify a row.")
                : t("Rows are matched by their key and compared column by column, then a script of INSERT, UPDATE and DELETE statements makes the target's rows match the source's. Up to {0} rows a side; a filter narrows both.", MAX_ROWS.toLocaleString())}
          </EmptyState>
        </div>
      ) : result.truncated ? (
        <div className="diff-message">
          <SectionMessage appearance="warning" title={t("More than {0} rows", MAX_ROWS.toLocaleString())}>
            {t("A side has more rows than are compared at once. Add a filter, for example on a range of the key, and compare the table in parts.")}
          </SectionMessage>
        </div>
      ) : (
        <div className={cx("dc-body", stale && "is-stale")}>
          {stale && (
            <SectionMessage appearance="warning" title={t("The tables changed since this comparison")}>
              {t("Compare again to see the differences for what's chosen now.")}
            </SectionMessage>
          )}
          {result.cmp.duplicates > 0 && (
            <SectionMessage appearance="warning" title={t("The key isn't unique")}>
              {t("{0} share a key with another row and were left out. Match rows by more columns.", plural(result.cmp.duplicates, "row"))}
            </SectionMessage>
          )}
          <div className="dc-toolbar">
            <Segmented
              label={t("Show")}
              value={show}
              onChange={setShow}
              options={(["different", "source", "target", "same"] as RowStatus[]).map((s) => ({
                value: s,
                label: `${STATUS_LABEL[s]} (${result.cmp.counts[s].toLocaleString()})`,
              }))}
            />
          </div>
          <div className="dc-grid-wrap">
            {rows.length === 0 ? (
              <EmptyState icon={Rows3} title={t("No rows here")} compact />
            ) : (
              <table className="dc-grid">
                <thead>
                  <tr>
                    {result.cmp.pairs.map((p, i) => (
                      <th key={p.source} className={cx(keySet.has(i) && "is-key")}>
                        {p.source}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, SHOWN).map((r, n) => {
                    const values = r.source ?? r.target!;
                    const changed = new Set(r.changed);
                    return (
                      <tr key={n} className={`is-${r.status}`}>
                        {values.map((v, i) => (
                          <td key={i} className={cx(keySet.has(i) && "is-key", changed.has(i) && "is-changed")}>
                            {changed.has(i) ? (
                              <>
                                <span className="dc-old">{shown(r.target![i])}</span>
                                <span className="dc-new">{shown(v)}</span>
                              </>
                            ) : (
                              <span className={cx(v === null && "dc-null")}>{shown(v)}</span>
                            )}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            {rows.length > SHOWN && (
              <p className="dc-note">
                {t("Showing the first {0} of {1}; the script covers them all.", SHOWN.toLocaleString(), rows.length.toLocaleString())}
              </p>
            )}
          </div>
          <footer className="dc-footer">
            <Checkbox
              checked={choice.insert}
              onChange={(insert) => setChoice((c) => ({ ...c, insert }))}
              label={t("Insert {0} only in source", plural(result.cmp.counts.source, "row"))}
            />
            <Checkbox
              checked={choice.update}
              onChange={(update) => setChoice((c) => ({ ...c, update }))}
              label={t("Update {0}", plural(result.cmp.counts.different, "different row"))}
            />
            <Checkbox
              checked={choice.delete}
              onChange={(del) => setChoice((c) => ({ ...c, delete: del }))}
              label={t("Delete {0} only in target", plural(result.cmp.counts.target, "row"))}
            />
            <span className="diff-pane-spacer" />
            {script && script.skipped > 0 && (
              <span className="dc-skipped" data-tooltip={t("Values too long to read here whole can't be written back")}>
                {t("{0} left out", plural(script.skipped, "row"))}
              </span>
            )}
            <Button
              appearance="subtle"
              spacing="compact"
              iconBefore={Copy}
              disabled={!script?.sql || stale}
              onClick={() => {
                void navigator.clipboard.writeText(script!.sql);
                services.toast({ appearance: "success", title: t("Copied the script"), description: plural(script!.statements, "statement") });
              }}
            >
              {t("Copy script")}
            </Button>
            <Button
              appearance="primary"
              spacing="compact"
              iconBefore={SquareTerminal}
              disabled={!script?.sql || stale || !rs}
              onClick={() => onOpenQuery(result.target.connId, rs?.dialect.hasDatabases ? result.target.database : null, script!.sql)}
            >
              {t("Open in query tab")}
            </Button>
          </footer>
        </div>
      )}
    </section>
  );
}
