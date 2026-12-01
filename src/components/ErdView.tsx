import { t } from "../lib/i18n";

const FOREIGN_KEY = t("foreign key");
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { Download, KeyRound, LayoutGrid, Maximize, Minus, Plus, RefreshCw, Network } from "lucide-react";
import { Button, IconButton } from "./ui/Button";
import { Spinner } from "./ui/Feedback";
import { Toggle } from "./ui/Field";
import { useServices } from "../app/services";
import { api, errorText } from "../lib/api";
import { rasterize, standaloneSvg } from "../lib/svgExport";
import { bounds, buildModel, columnY, edgePath, ERD, layout, shownColumns, type Box, type ErdModel, type ErdTable } from "../lib/erd";
import type { ObjectRef, TableDetails } from "../lib/types";
import type { OpenSession, Tab } from "../lib/workspace";
import { plural } from "../lib/format";
import { cx } from "../lib/utils";

type DiagramTab = Extract<Tab, { kind: "diagram" }>;

/** More than this, and the diagram asks to be narrowed down instead of reading every table. */
const MAX_TABLES = 250;
/** Tables read at once. */
const PARALLEL = 6;

const storageKey = (tab: DiagramTab) => `atomiq-studio:erd:${tab.connId}|${tab.database}|${tab.schema ?? ""}`;

interface Saved {
  keysOnly: boolean;
  /** Tables moved by hand, by table key. */
  moved: Record<string, { x: number; y: number }>;
}

function loadSaved(tab: DiagramTab): Saved {
  try {
    const raw = localStorage.getItem(storageKey(tab));
    if (raw) return { keysOnly: false, moved: {}, ...JSON.parse(raw) };
  } catch {
    /* no storage: start fresh */
  }
  return { keysOnly: false, moved: {} };
}

function storeSaved(tab: DiagramTab, saved: Saved) {
  try {
    localStorage.setItem(storageKey(tab), JSON.stringify(saved));
  } catch {
    /* not kept; the diagram still works */
  }
}

/** Shortens text to roughly fit a width, at the diagram's font size. */
function fit(text: string, width: number): string {
  const max = Math.max(3, Math.floor(width / ERD.char));
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function ErdView({
  tab,
  session,
  onOpenTable,
}: {
  tab: DiagramTab;
  session: OpenSession;
  onOpenTable: (ref: ObjectRef) => void;
}) {
  const { client, dialect: d } = session;
  const services = useServices();
  const [model, setModel] = useState<ErdModel | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<Saved>(() => loadSaved(tab));
  const [view, setView] = useState({ x: 40, y: 40, k: 1 });
  const [hover, setHover] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const fitted = useRef(false);

  const update = (patch: Partial<Saved>) =>
    setSaved((s) => {
      const next = { ...s, ...patch };
      storeSaved(tab, next);
      return next;
    });

  const load = useCallback(async () => {
    setError(null);
    setModel(null);
    try {
      const objects = await d.listObjects(client, tab.database, tab.schema, false);
      const tables = objects.filter((o) => o.type === "table");
      if (tables.length > MAX_TABLES) {
        throw new Error((d.hasSchemas ? t("This schema has {0} tables; the diagram draws up to {1}.", tables.length, MAX_TABLES) : t("This database has {0} tables; the diagram draws up to {1}.", tables.length, MAX_TABLES)));
      }
      setProgress({ done: 0, total: tables.length });
      const details: TableDetails[] = [];
      let next = 0;
      let done = 0;
      const worker = async () => {
        while (next < tables.length) {
          const t = tables[next++];
          details.push(await d.describe(client, { database: tab.database, schema: tab.schema, name: t.name }, "table"));
          done++;
          setProgress({ done, total: tables.length });
        }
      };
      await Promise.all(Array.from({ length: Math.min(PARALLEL, tables.length) }, worker));
      details.sort((a, b) => a.ref.name.localeCompare(b.ref.name));
      fitted.current = false;
      setModel(buildModel(details));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setProgress(null);
    }
  }, [client, d, tab.database, tab.schema]);

  useEffect(() => {
    void load();
  }, [load]);

  const byKey = useMemo(() => new Map((model?.tables ?? []).map((t) => [t.key, t])), [model]);
  const auto = useMemo(() => (model ? layout(model, saved.keysOnly) : {}), [model, saved.keysOnly]);
  const boxes = useMemo(() => {
    const out: Record<string, Box> = {};
    for (const [k, b] of Object.entries(auto)) out[k] = saved.moved[k] ? { ...b, ...saved.moved[k] } : b;
    return out;
  }, [auto, saved.moved]);

  const fitView = useCallback(() => {
    const el = canvasRef.current;
    if (!el) return;
    const b = bounds(Object.values(boxes));
    const k = Math.min(1.2, Math.max(0.15, Math.min(el.clientWidth / b.w, el.clientHeight / b.h)));
    setView({ k, x: (el.clientWidth - b.w * k) / 2 - b.x * k, y: (el.clientHeight - b.h * k) / 2 - b.y * k });
  }, [boxes]);

  // Fit once when a diagram first appears.
  useEffect(() => {
    if (model && !fitted.current && Object.keys(boxes).length) {
      fitted.current = true;
      fitView();
    }
  }, [model, boxes, fitView]);

  // ----- Pan, zoom and moving tables -----
  const drag = useRef<{ kind: "pan" | "move"; key?: string; sx: number; sy: number; ox: number; oy: number; moved: boolean } | null>(null);

  const zoomAt = (factor: number, cx: number, cy: number) =>
    setView((v) => {
      const k = Math.min(2.5, Math.max(0.15, v.k * factor));
      return { k, x: cx - ((cx - v.x) * k) / v.k, y: cy - ((cy - v.y) * k) / v.k };
    });

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    // Not a React handler: wheel must not be passive, or the page scrolls instead.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [model]);

  const onPointerDown = (e: React.PointerEvent, key?: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    if (key) {
      const b = boxes[key];
      drag.current = { kind: "move", key, sx: e.clientX, sy: e.clientY, ox: b.x, oy: b.y, moved: false };
    } else {
      drag.current = { kind: "pan", sx: e.clientX, sy: e.clientY, ox: view.x, oy: view.y, moved: false };
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const g = drag.current;
    if (!g) return;
    const dx = e.clientX - g.sx;
    const dy = e.clientY - g.sy;
    if (Math.abs(dx) + Math.abs(dy) > 3) g.moved = true;
    if (g.kind === "pan") setView((v) => ({ ...v, x: g.ox + dx, y: g.oy + dy }));
    else if (g.key && g.moved) {
      const pos = { x: Math.round(g.ox + dx / view.k), y: Math.round(g.oy + dy / view.k) };
      setSaved((s) => ({ ...s, moved: { ...s.moved, [g.key!]: pos } }));
    }
  };
  const onPointerUp = () => {
    const g = drag.current;
    drag.current = null;
    if (!g) return;
    if (g.kind === "move" && g.moved) storeSaved(tab, saved);
    if (!g.moved) setSelected(g.kind === "move" ? (g.key ?? null) : null);
  };
  // Keep what was dragged once the drag is over.
  useEffect(() => {
    if (!drag.current) storeSaved(tab, saved);
  }, [saved, tab]);

  // ----- Export -----
  async function exportAs(format: "svg" | "png") {
    const svg = svgRef.current;
    if (!svg || !model) return;
    const name = `${tab.schema ?? tab.database}-diagram.${format}`;
    const path = await saveDialog({ defaultPath: name, filters: [{ name: format.toUpperCase(), extensions: [format] }] });
    if (!path) return;
    try {
      const b = bounds(Object.values(boxes));
      const text = standaloneSvg(svg, b, getComputedStyle(canvasRef.current ?? svg).backgroundColor);
      if (format === "svg") {
        await api.writeTextFile(path, text);
      } else {
        await api.writeBinaryFile(path, await rasterize(text, b, 2));
      }
      services.toast({ appearance: "success", title: t("Saved the diagram as {0}", format.toUpperCase()), description: path });
    } catch (e) {
      services.toast({ appearance: "error", title: t("Couldn't save the diagram"), description: errorText(e) });
    }
  }

  const where = [d.hasDatabases ? tab.database : null, tab.schema].filter(Boolean).join(" · ");
  const relations = model?.edges.length ?? 0;
  const ownTables = model?.tables.filter((t) => !t.external).length ?? 0;
  const active = hover ?? selected;

  return (
    <section className="erd" aria-label={t("Diagram of {0}", where)}>
      <header className="view-header">
        <div className="view-title">
          <Network size={16} aria-hidden="true" />
          <h1 className="view-name">{tab.schema ?? tab.database}</h1>
          <span className="view-where">
            {where}
            {model && ` · ${plural(ownTables, "table")}, ${plural(relations, "relation")}`}
          </span>
        </div>
        <Toggle checked={saved.keysOnly} onChange={(keysOnly) => update({ keysOnly })} label={t("Keys only")} />
        <div className="erd-zoom">
          <IconButton icon={Minus} label={t("Zoom out")} spacing="compact" onClick={() => zoomAt(1 / 1.2, (canvasRef.current?.clientWidth ?? 0) / 2, (canvasRef.current?.clientHeight ?? 0) / 2)} />
          <span className="erd-zoom-value">{Math.round(view.k * 100)}%</span>
          <IconButton icon={Plus} label={t("Zoom in")} spacing="compact" onClick={() => zoomAt(1.2, (canvasRef.current?.clientWidth ?? 0) / 2, (canvasRef.current?.clientHeight ?? 0) / 2)} />
          <IconButton icon={Maximize} label={t("Fit to window")} spacing="compact" onClick={fitView} />
        </div>
        <IconButton
          icon={LayoutGrid}
          label={t("Lay out again")}
          spacing="compact"
          disabled={Object.keys(saved.moved).length === 0}
          onClick={() => update({ moved: {} })}
        />
        <IconButton icon={RefreshCw} label={t("Reload")} spacing="compact" onClick={() => void load()} />
        <Button spacing="compact" appearance="subtle" iconBefore={Download} disabled={!model} onClick={() => void exportAs("svg")}>
          SVG
        </Button>
        <Button spacing="compact" appearance="subtle" iconBefore={Download} disabled={!model} onClick={() => void exportAs("png")}>
          PNG
        </Button>
      </header>

      {error ? (
        <div className="inline-error" role="alert">
          <p className="inline-error-title">{t("The diagram couldn't be drawn")}</p>
          <p className="inline-error-body">{error}</p>
          <Button spacing="compact" onClick={() => void load()}>
            {t("Try again")}
          </Button>
        </div>
      ) : !model ? (
        <div className="view-loading">
          <Spinner size={20} label={progress ? t("Reading {0} of {1}", progress.done, plural(progress.total, "table")) : t("Reading tables")} />
          {progress && progress.total > 0 && (
            <p className="erd-progress">
              {t("Reading {0} of {1}", progress.done, plural(progress.total, "table"))}
            </p>
          )}
        </div>
      ) : ownTables === 0 ? (
        <div className="view-loading">
          <p className="erd-progress">{t("No tables here yet.")}</p>
        </div>
      ) : (
        <div
          ref={canvasRef}
          className={cx("erd-canvas", drag.current?.kind === "pan" && "is-panning")}
          onPointerDown={(e) => onPointerDown(e)}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
        >
          <svg ref={svgRef} className="erd-svg" width="100%" height="100%">
            <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`} data-root="">
              {model.edges.map((e) => {
                const from = byKey.get(e.from);
                const fb = boxes[e.from];
                if (!from || !fb) return null;
                const on = active != null && (active === e.from || active === e.to);
                const fy = columnY(from, fb, e.fromColumns[0] ?? "", saved.keysOnly);
                if (!e.to) {
                  // Points at a table outside this diagram.
                  const x = fb.x + fb.w;
                  return (
                    <g key={e.key} className={cx("erd-edge", "is-external", on && "is-active")}>
                      <path d={`M ${x} ${fy} h 28`} />
                      <text x={x + 32} y={fy + 4} className="erd-external">
                        → {e.toLabel}
                      </text>
                    </g>
                  );
                }
                const to = byKey.get(e.to)!;
                const tb = boxes[e.to];
                if (!tb) return null;
                const ty = columnY(to, tb, e.toColumns[0] ?? "", saved.keysOnly);
                const p = edgePath(fb, fy, tb, ty);
                const s = p.start;
                const t = p.end;
                return (
                  <g key={e.key} className={cx("erd-edge", e.optional && "is-optional", on && "is-active")}>
                    <title>{`${e.name || FOREIGN_KEY}: ${e.from.replace(/^\./, "")} (${e.fromColumns.join(", ")}) → ${e.toLabel} (${e.toColumns.join(", ")})`}</title>
                    <path d={p.d} />
                    {/* Many: a crow's foot at the referencing table. */}
                    <path className="erd-mark" d={`M ${s.x + s.dir * 12} ${s.y} L ${s.x} ${s.y - 6} M ${s.x + s.dir * 12} ${s.y} L ${s.x} ${s.y + 6} M ${s.x + s.dir * 12} ${s.y} L ${s.x} ${s.y}`} />
                    {/* One: a bar at the referenced table. */}
                    <path className="erd-mark" d={`M ${t.x + t.dir * 8} ${t.y - 6} L ${t.x + t.dir * 8} ${t.y + 6}`} />
                  </g>
                );
              })}
              {model.tables.map((t) => (
                <TableBox
                  key={t.key}
                  table={t}
                  box={boxes[t.key]}
                  keysOnly={saved.keysOnly}
                  active={active === t.key}
                  onPointerDown={(e) => onPointerDown(e, t.key)}
                  onEnter={() => setHover(t.key)}
                  onLeave={() => setHover((h) => (h === t.key ? null : h))}
                  onOpen={() => onOpenTable(t.ref)}
                />
              ))}
            </g>
          </svg>
          <p className="erd-hint">
            <KeyRound size={12} aria-hidden="true" />{" "}{t("Drag tables to arrange them, the background to move around, and scroll to zoom. Double-click a table to open it.")}
          </p>
        </div>
      )}
    </section>
  );
}

function TableBox({
  table,
  box,
  keysOnly,
  active,
  onPointerDown,
  onEnter,
  onLeave,
  onOpen,
}: {
  table: ErdTable;
  box: Box | undefined;
  keysOnly: boolean;
  active: boolean;
  onPointerDown: (e: React.PointerEvent) => void;
  onEnter: () => void;
  onLeave: () => void;
  onOpen: () => void;
}) {
  if (!box) return null;
  const cols = shownColumns(table, keysOnly);
  const hidden = table.columns.length - cols.length;
  const half = box.w - ERD.pad * 2;
  return (
    <g
      className={cx("erd-table", active && "is-active", table.external && "is-external")}
      transform={`translate(${box.x} ${box.y})`}
      onPointerDown={onPointerDown}
      onPointerEnter={onEnter}
      onPointerLeave={onLeave}
      onDoubleClick={onOpen}
    >
      <rect className="erd-box" width={box.w} height={box.h} rx={8} />
      <path className="erd-head" d={`M 0 8 a 8 8 0 0 1 8 -8 h ${box.w - 16} a 8 8 0 0 1 8 8 v ${ERD.header - 8} h ${-box.w} z`} />
      <text className="erd-name" x={ERD.pad + 2} y={ERD.header / 2 + 4}>
        {fit(table.external ? `${table.ref.schema ? `${table.ref.schema}.` : ""}${table.ref.name}` : table.ref.name, box.w - ERD.pad * 2)}
      </text>
      {table.external && <title>{t("In another schema; only the columns pointed at are shown.")}</title>}
      {cols.map((c, i) => {
        const y = ERD.header + i * ERD.row + ERD.row / 2 + 4;
        // The name keeps what it needs (up to 60%); the type gets the rest of the row.
        const nameRoom = Math.min((half - 22) * 0.6, c.name.length * ERD.char);
        const typeRoom = Math.max(40, Math.min(c.type.length * ERD.char, half - 22 - nameRoom - 8));
        return (
          <g key={c.name}>
            {c.pk ? (
              <text className="erd-pk" x={ERD.pad} y={y}>
                PK
              </text>
            ) : c.fk ? (
              <text className="erd-fk" x={ERD.pad} y={y}>
                FK
              </text>
            ) : null}
            <text className={cx("erd-col", c.pk && "is-pk", !c.nullable && "is-required")} x={ERD.pad + 22} y={y}>
              {fit(c.name, half - 22 - typeRoom - 8)}
            </text>
            <text className="erd-type" x={box.w - ERD.pad} y={y} textAnchor="end">
              {fit(c.type, typeRoom)}
            </text>
          </g>
        );
      })}
      {hidden > 0 && (
        <text className="erd-more" x={ERD.pad + 22} y={ERD.header + cols.length * ERD.row + ERD.row / 2 + 4}>
          {plural(hidden, "more column")}
        </text>
      )}
      {cols.length === 0 && hidden === 0 && (
        <text className="erd-more" x={ERD.pad + 22} y={ERD.header + ERD.row / 2 + 4}>
          {t("No columns")}
        </text>
      )}
    </g>
  );
}
