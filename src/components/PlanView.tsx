import { t } from "../lib/i18n";
import { useMemo, useState } from "react";
import { ChevronRight, Clock, Flame, FileCode2, ListTree, TriangleAlert } from "lucide-react";
import { Lozenge } from "./ui/Feedback";
import { hottest, misestimated, selfTime, type Plan, type PlanNode } from "../lib/explain";
import { formatCount, formatDuration } from "../lib/format";
import { cx } from "../lib/utils";

interface Props {
  plan: Plan;
  raw: string;
  /** The statement that was explained, shown above the plan. */
  sql: string;
}

/** Engines' costs are often below 1 (MariaDB) or in the thousands (Postgres). */
function formatCost(cost: number): string {
  if (cost >= 100) return formatCount(Math.round(cost));
  return cost.toFixed(cost >= 10 ? 1 : 2);
}

function countWhere(n: PlanNode, test: (n: PlanNode) => boolean): number {
  return (test(n) ? 1 : 0) + n.children.reduce((s, c) => s + countWhere(c, test), 0);
}

function ratio(n: PlanNode): string {
  const a = Math.max(1, n.actualRows ?? 0);
  const e = Math.max(1, (n.rows ?? 0) * (n.loops ?? 1));
  const r = a > e ? a / e : e / a;
  return `${r >= 100 ? Math.round(r) : r.toFixed(r < 10 ? 1 : 0)}×`;
}

export function PlanView({ plan, raw, sql }: Props) {
  const [showRaw, setShowRaw] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<PlanNode>>(new Set());
  const hot = useMemo(() => hottest(plan.root), [plan]);
  const fullScans = useMemo(() => countWhere(plan.root, (n) => n.fullScan), [plan]);
  const offEstimates = useMemo(() => countWhere(plan.root, misestimated), [plan]);
  // Bars compare each step's own share: of the measured time, else of the estimated cost.
  const total = plan.root.timeMs ?? plan.root.cost ?? null;
  const share = (n: PlanNode) => {
    if (!total) return null;
    const own = n.timeMs != null ? selfTime(n) : n.cost != null ? n.cost - n.children.reduce((s, c) => s + (c.cost ?? 0), 0) : null;
    return own == null ? null : Math.max(0, Math.min(1, own / total));
  };

  function toggle(n: PlanNode) {
    setCollapsed((all) => {
      const next = new Set(all);
      if (next.has(n)) next.delete(n);
      else next.add(n);
      return next;
    });
  }

  function render(n: PlanNode, depth: number, path: string): React.ReactNode {
    const open = !collapsed.has(n);
    const s = share(n);
    const off = misestimated(n);
    return (
      <li key={path} className="plan-item">
        <div className={cx("plan-node", n === hot && "is-hot", n.fullScan && "is-scan")} style={{ marginLeft: depth * 22 }}>
          <button
            type="button"
            className={cx("plan-toggle", open && "is-open", !n.children.length && "is-leaf")}
            aria-label={open ? t("Collapse") : t("Expand")}
            onClick={() => toggle(n)}
          >
            <ChevronRight size={12} aria-hidden="true" />
          </button>
          <div className="plan-main">
            <div className="plan-head">
              <span className="plan-label">{n.label}</span>
              {n === hot && (
                <Lozenge appearance="danger" icon={Flame}>
                  {plan.analyzed ? t("slowest step") : t("most expensive")}
                </Lozenge>
              )}
              {n.fullScan && (
                <Lozenge appearance="warning" icon={TriangleAlert}>
                  {t("full scan")}
                </Lozenge>
              )}
              {off && (
                <Lozenge appearance="warning" title={t("The planner's row estimate is far from what happened; ANALYZE the table to refresh its statistics.")}>
                  {t("estimate off {0}", ratio(n))}
                </Lozenge>
              )}
              <span className="toolbar-spacer" />
              <span className="plan-metrics">
                {n.actualRows != null && <span title={t("Rows produced")}>{formatCount(n.actualRows)}{" "}{t("rows")}</span>}
                {n.actualRows == null && n.rows != null && <span title={t("Estimated rows")}>{t("~{0} rows", formatCount(Math.round(n.rows)))}</span>}
                {n.actualRows != null && n.rows != null && <span className="is-muted" title={t("Estimated rows")}>{t("est.")}{" "}{formatCount(Math.round(n.rows * (n.loops ?? 1)))}</span>}
                {n.loops != null && n.loops > 1 && <span className="is-muted">{formatCount(n.loops)}{" "}{t("loops")}</span>}
                {n.timeMs != null && <span title={t("Time including the steps below")}>{formatDuration(n.timeMs)}</span>}
                {n.timeMs == null && n.cost != null && <span className="is-muted" title={t("Estimated cost, in the engine's own units")}>{t("cost")}{" "}{formatCost(n.cost)}</span>}
              </span>
            </div>
            {n.details.length > 0 && (
              <ul className="plan-details">
                {n.details.map((d, i) => (
                  <li key={i}>{d}</li>
                ))}
              </ul>
            )}
            {s != null && (
              <div className="plan-share" title={plan.analyzed ? t("{0}% of the time, in this step alone", Math.round(s * 100)) : t("{0}% of the cost, in this step alone", Math.round(s * 100))}>
                <span style={{ width: `${Math.max(1, s * 100)}%` }} />
              </div>
            )}
          </div>
        </div>
        {open && n.children.length > 0 && <ul className="plan-tree">{n.children.map((c, i) => render(c, depth + 1, `${path}.${i}`))}</ul>}
      </li>
    );
  }

  return (
    <div className="plan-view">
      <div className="plan-summary">
        <span className="plan-kind">
          {plan.analyzed ? <Clock size={14} aria-hidden="true" /> : <ListTree size={14} aria-hidden="true" />}
          {plan.analyzed ? t("Ran in {0}", plan.totalMs != null ? formatDuration(plan.totalMs) : "—") : t("Estimated plan (not run)")}
        </span>
        {fullScans > 0 && <span className="plan-flag">{fullScans === 1 ? t("1 full scan") : t("{0} full scans", fullScans)}</span>}
        {offEstimates > 0 && <span className="plan-flag">{offEstimates === 1 ? t("1 estimate far off") : t("{0} estimates far off", offEstimates)}</span>}
        <code className="plan-sql">{sql.replace(/\s+/g, " ").slice(0, 160)}</code>
        <button type="button" className={cx("results-tab", showRaw && "is-selected")} onClick={() => setShowRaw(!showRaw)}>
          <FileCode2 size={14} aria-hidden="true" />
          {t("Raw")}
        </button>
      </div>
      {showRaw ? <pre className="plan-raw">{raw}</pre> : <ul className="plan-tree plan-root">{render(plan.root, 0, "0")}</ul>}
    </div>
  );
}
