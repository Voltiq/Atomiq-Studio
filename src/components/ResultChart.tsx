import { t } from "../lib/i18n";
import { useEffect, useMemo, useRef, useState } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { ChartColumn, ChartLine, ChartScatter, Download } from "lucide-react";
import { Button } from "./ui/Button";
import { useServices } from "../app/services";
import { api, errorText } from "../lib/api";
import { cellText } from "../lib/client";
import {
  buildSeries,
  defaultChart,
  isNumericColumn,
  MAX_BARS,
  MAX_SCATTER_SERIES,
  MAX_SERIES,
  niceTicks,
  tickFormatter,
  timeLabel,
  timeTicks,
  xModeFor,
  type ChartConfig,
  type ChartKind,
  type Series,
} from "../lib/chart";
import { rasterize, standaloneSvg } from "../lib/svgExport";
import type { StatementResult } from "../lib/types";
import { plural } from "../lib/format";
import { cx } from "../lib/utils";

const KINDS: { id: ChartKind; label: string; icon: typeof ChartColumn }[] = [
  { id: "bar", label: t("Bar"), icon: ChartColumn },
  { id: "line", label: t("Line"), icon: ChartLine },
  { id: "scatter", label: t("Scatter"), icon: ChartScatter },
];

const color = (slot: number) => `var(--series-${(slot % MAX_SERIES) + 1})`;

/** Rough text width at the chart's 11px font, for laying out axes without measuring. */
const textWidth = (s: string) => s.length * 6.4;

interface Hover {
  /** Where the tooltip points, in chart pixels. */
  x: number;
  y: number;
  title: string;
  rows: { slot: number; name: string; value: string }[];
  /** Highlighted bar group, or x position of the crosshair. */
  band?: number;
  crosshair?: number;
  point?: { slot: number; x: number; y: number };
}

/**
 * A chart of one result set. Colours follow the column (its slot is fixed by
 * its place among the result's columns), so switching series on and off
 * never repaints the others.
 */
export function ResultChart({ result }: { result: StatementResult }) {
  const services = useServices();
  const { columns, rows } = result;
  const numeric = useMemo(() => columns.map((c, i) => isNumericColumn(c, rows, i)), [columns, rows]);
  const [config, setConfig] = useState<ChartConfig | null>(() => defaultChart(columns, rows));
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [hover, setHover] = useState<Hover | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, [config != null]);

  // A colour slot per numeric column, in column order, so a column keeps its colour.
  const slotOf = useMemo(() => {
    const map = new Map<number, number>();
    columns.forEach((_, i) => {
      if (numeric[i]) map.set(i, map.size);
    });
    return (col: number) => map.get(col) ?? 0;
  }, [columns, numeric]);

  if (!config) {
    return (
      <div className="chart-empty">
        <p>{t("Nothing to chart here.")}</p>
        <p className="is-muted">{t("A chart needs a column of numbers and one more column to plot them against.")}</p>
      </div>
    );
  }

  const mode = xModeFor(config, columns, rows);
  const series = buildSeries(columns, rows, config, mode);
  const set = (patch: Partial<ChartConfig>) => {
    setHover(null);
    setConfig((c) => {
      if (!c) return c;
      const next = { ...c, ...patch };
      const cap = next.kind === "scatter" ? MAX_SCATTER_SERIES : MAX_SERIES;
      next.y = next.y.filter((y) => y !== next.x).slice(0, cap);
      return next;
    });
  };
  const toggleSeries = (col: number) => {
    const on = config.y.includes(col);
    if (on && config.y.length === 1) return;
    const cap = config.kind === "scatter" ? MAX_SCATTER_SERIES : MAX_SERIES;
    if (!on && config.y.length >= cap) {
      services.toast({
        appearance: "info",
        title: config.kind === "scatter" ? t("Up to {0} series in a scatter chart", cap) : t("Up to {0} series in a {1} chart", cap, config.kind === "bar" ? t("bar") : t("line")),
        description: config.kind === "scatter" ? t("Past three, the colours of overlapping points are too easy to confuse.") : undefined,
      });
      return;
    }
    set({ y: on ? config.y.filter((y) => y !== col) : [...config.y, col].sort((a, b) => a - b) });
  };
  const scatterNeedsNumbers = config.kind === "scatter" && mode === "category";

  async function exportAs(format: "svg" | "png") {
    const svg = svgRef.current;
    if (!svg) return;
    const path = await saveDialog({ defaultPath: `chart.${format}`, filters: [{ name: format.toUpperCase(), extensions: [format] }] });
    if (!path) return;
    try {
      const b = { x: 0, y: 0, w: size.w, h: size.h };
      const text = standaloneSvg(svg, b, getComputedStyle(boxRef.current ?? svg).backgroundColor);
      if (format === "svg") await api.writeTextFile(path, text);
      else await api.writeBinaryFile(path, await rasterize(text, b, 2));
      services.toast({ appearance: "success", title: t("Saved the chart as {0}", format.toUpperCase()), description: path });
    } catch (e) {
      services.toast({ appearance: "error", title: t("Couldn't save the chart"), description: errorText(e) });
    }
  }

  return (
    <div className="chart">
      <div className="chart-controls">
        <div className="segmented" role="radiogroup" aria-label={t("Chart type")}>
          {KINDS.map((k) => (
            <button
              key={k.id}
              type="button"
              role="radio"
              aria-checked={config.kind === k.id}
              className={cx("segment", config.kind === k.id && "is-selected")}
              onClick={() => set({ kind: k.id })}
            >
              <k.icon size={14} aria-hidden="true" />
              {k.label}
            </button>
          ))}
        </div>
        <label className="chart-field">
          <span>x</span>
          <select className="dz-input" value={config.x} onChange={(e) => set({ x: Number(e.target.value) })}>
            {columns.map((c, i) => (
              <option key={i} value={i}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <div className="chart-series" role="group" aria-label={t("Series")}>
          {columns.map((c, i) =>
            numeric[i] && i !== config.x ? (
              <button
                key={i}
                type="button"
                aria-pressed={config.y.includes(i)}
                className={cx("chart-chip", config.y.includes(i) && "is-on")}
                onClick={() => toggleSeries(i)}
              >
                <span className="chart-chip-key" style={{ background: config.y.includes(i) ? color(slotOf(i)) : undefined }} aria-hidden="true" />
                {c.name}
              </button>
            ) : null,
          )}
        </div>
        <span className="toolbar-spacer" />
        <Button spacing="compact" appearance="subtle" iconBefore={Download} onClick={() => void exportAs("svg")}>
          SVG
        </Button>
        <Button spacing="compact" appearance="subtle" iconBefore={Download} onClick={() => void exportAs("png")}>
          PNG
        </Button>
      </div>
      <div ref={boxRef} className="chart-box" onPointerLeave={() => setHover(null)}>
        {scatterNeedsNumbers ? (
          <div className="chart-empty">
            <p>{t("A scatter chart needs numbers or dates on x.")}</p>
            <p className="is-muted">{t("“{0}” holds text; pick another column, or a bar chart.", columns[config.x]?.name)}</p>
          </div>
        ) : size.w > 0 && size.h > 0 ? (
          <Plot
            svgRef={svgRef}
            width={size.w}
            height={size.h}
            kind={config.kind}
            mode={mode}
            series={series}
            slotOf={slotOf}
            rawY={(row, col) => cellText(rows[row]?.[col] ?? null) ?? ""}
            hover={hover}
            onHover={setHover}
          />
        ) : null}
        {hover && (
          <div className="chart-tip" style={{ left: hover.x, top: hover.y }} role="status">
            <div className="chart-tip-title">{hover.title}</div>
            {hover.rows.map((r) => (
              <div key={r.name} className="chart-tip-row">
                <span className="chart-tip-key" style={{ background: color(r.slot) }} aria-hidden="true" />
                <b>{r.value}</b>
                <span>{r.name}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      {result.truncated && <p className="chart-note">{t("Charting the first {0} the query returned.", plural(rows.length, "row"))}</p>}
    </div>
  );
}

function Plot({
  svgRef,
  width,
  height,
  kind,
  mode,
  series,
  slotOf,
  rawY,
  hover,
  onHover,
}: {
  svgRef: React.RefObject<SVGSVGElement | null>;
  width: number;
  height: number;
  kind: ChartKind;
  mode: "category" | "time" | "number";
  series: Series[];
  slotOf: (col: number) => number;
  rawY: (row: number, col: number) => string;
  hover: Hover | null;
  onHover: (h: Hover | null) => void;
}) {
  const legendH = series.length >= 2 ? 26 : 6;
  const all = series.flatMap((s) => s.points);
  if (all.length === 0) {
    return (
      <svg ref={svgRef} width={width} height={height} className="chart-svg">
        <text x={width / 2} y={height / 2} textAnchor="middle" className="chart-axis">
          {t("No values to plot")}
        </text>
      </svg>
    );
  }

  // ----- y scale: bars grow from zero; lines and scatter fit the data -----
  const ys = all.map((p) => p.y);
  let lo = Math.min(...ys);
  let hi = Math.max(...ys);
  if (kind === "bar") {
    lo = Math.min(0, lo);
    hi = Math.max(0, hi);
  }
  const yTicks = niceTicks(lo, hi, Math.max(2, Math.min(6, Math.floor(height / 60))));
  const fmtY = tickFormatter(yTicks);
  const yMin = yTicks[0];
  const yMax = yTicks[yTicks.length - 1];
  const left = Math.max(...yTicks.map((t) => textWidth(fmtY(t)))) + 22;
  // Room for the last x label, centred on the plot's right edge.
  const right = 30;
  const top = legendH + 10;
  const bottom = 26;
  const plotW = Math.max(40, width - left - right);
  const plotH = Math.max(40, height - top - bottom);
  const yPx = (v: number) => top + plotH - ((v - yMin) / (yMax - yMin || 1)) * plotH;
  const baseline = yPx(Math.max(yMin, Math.min(0, yMax)));

  // ----- x scale -----
  const categories: string[] = [];
  if (mode === "category") {
    const seen = new Set<string>();
    for (const s of series) for (const p of s.points) if (!seen.has(p.x as string)) (seen.add(p.x as string), categories.push(p.x as string));
  }
  const shownCats = categories.slice(0, MAX_BARS);
  const xs = mode === "category" ? [] : all.map((p) => p.x as number);
  const xLo = xs.length ? Math.min(...xs) : 0;
  const xHi = xs.length ? Math.max(...xs) : 1;
  const xNumTicks = mode === "number" ? niceTicks(xLo, xHi, Math.max(2, Math.floor(plotW / 90))) : [];
  const xMin = mode === "number" ? xNumTicks[0] : xLo;
  const xMax = mode === "number" ? xNumTicks[xNumTicks.length - 1] : xHi;
  const band = shownCats.length ? plotW / shownCats.length : plotW;
  const xPx = (x: number | string) =>
    mode === "category"
      ? left + band * shownCats.indexOf(x as string) + band / 2
      : left + ((((x as number) - xMin) / (xMax - xMin || 1)) * plotW);
  const time = mode === "time" ? timeTicks(xMin, xMax, Math.max(2, Math.floor(plotW / 110))) : null;
  const fullTime = timeLabel(xs);
  const fmtXNum = tickFormatter(xNumTicks.length ? xNumTicks : [0]);
  const xLabel = (x: number | string) => (mode === "category" ? String(x) : mode === "time" ? time!.format(x as number) : fmtXNum(x as number));

  // Category labels: as many as fit side by side, shortened to their band.
  const labelEvery = mode === "category" ? Math.max(1, Math.ceil((shownCats.length * 64) / plotW)) : 1;
  const maxChars = Math.max(3, Math.floor((band * labelEvery - 8) / 6.4));
  const xTickValues: (number | string)[] =
    mode === "category"
      ? shownCats.filter((_, i) => i % labelEvery === 0)
      : mode === "time"
        ? time!.ticks
        : xNumTicks;

  // ----- bars -----
  const k = series.length;
  const barW = Math.max(3, Math.min(24, (band * 0.72 - (k - 1) * 2) / k));
  const groupW = k * barW + (k - 1) * 2;
  const barPath = (x: number, w: number, y0: number, y1: number) => {
    // Rounded at the data end, square at the baseline.
    const up = y1 < y0;
    const h = Math.abs(y1 - y0);
    const r = Math.min(4, w / 2, h);
    if (h < 0.5) return "";
    return up
      ? `M ${x} ${y0} V ${y1 + r} Q ${x} ${y1} ${x + r} ${y1} H ${x + w - r} Q ${x + w} ${y1} ${x + w} ${y1 + r} V ${y0} Z`
      : `M ${x} ${y0} V ${y1 - r} Q ${x} ${y1} ${x + r} ${y1} H ${x + w - r} Q ${x + w} ${y1} ${x + w} ${y1 - r} V ${y0} Z`;
  };

  // ----- hover -----
  const tipAt = (px: number, py: number) => ({ x: Math.min(px + 14, width - 200), y: Math.max(4, Math.min(py, height - 80)) });
  function onMove(e: React.PointerEvent<SVGRectElement>) {
    const r = (e.currentTarget.ownerSVGElement ?? e.currentTarget).getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    if (kind === "scatter") {
      let best: { d: number; slot: number; s: Series; p: Series["points"][number] } | null = null;
      for (const s of series) {
        for (const p of s.points) {
          const d = Math.hypot(xPx(p.x) - px, yPx(p.y) - py);
          if (d <= 24 && (!best || d < best.d)) best = { d, slot: slotOf(s.column), s, p };
        }
      }
      if (!best) return onHover(null);
      const bx = xPx(best.p.x);
      const by = yPx(best.p.y);
      return onHover({
        ...tipAt(bx, by),
        title: mode === "time" ? fullTime(best.p.x as number) : xLabel(best.p.x),
        rows: [{ slot: best.slot, name: best.s.name, value: rawY(best.p.row, best.s.column) }],
        point: { slot: best.slot, x: bx, y: by },
      });
    }
    if (mode === "category") {
      const i = Math.floor((px - left) / band);
      const cat = shownCats[i];
      if (cat == null) return onHover(null);
      return onHover({
        ...tipAt(left + band * i + band / 2 + groupW / 2, py),
        title: cat,
        rows: series.map((s) => {
          const p = s.points.find((q) => q.x === cat);
          return { slot: slotOf(s.column), name: s.name, value: p ? rawY(p.row, s.column) : "—" };
        }),
        band: i,
      });
    }
    // Lines on a time or number axis: snap to the nearest x any series has.
    let nearest = xs[0];
    for (const x of xs) if (Math.abs(xPx(x) - px) < Math.abs(xPx(nearest) - px)) nearest = x;
    const cx = xPx(nearest);
    onHover({
      ...tipAt(cx, py),
      title: mode === "time" ? fullTime(nearest) : xLabel(nearest),
      rows: series.map((s) => {
        const p = s.points.find((q) => q.x === nearest);
        return { slot: slotOf(s.column), name: s.name, value: p ? rawY(p.row, s.column) : "—" };
      }),
      crosshair: cx,
    });
  }

  return (
    <svg ref={svgRef} width={width} height={height} className="chart-svg" role="img" aria-label={t("Chart of {0}", series.map((s) => s.name).join(", "))}>
      <g data-root="">
        {/* Legend: always for two or more series, keyed like the marks. */}
        {series.length >= 2 && (
          <g className="chart-legend">
            {(() => {
              let x = left;
              return series.map((s) => {
                const slot = slotOf(s.column);
                const item = (
                  <g key={s.column} transform={`translate(${x} 8)`}>
                    {kind === "line" ? (
                      <line x1={0} y1={6} x2={14} y2={6} style={{ stroke: color(slot) }} strokeWidth={2} strokeLinecap="round" />
                    ) : kind === "scatter" ? (
                      <circle cx={6} cy={6} r={4} style={{ fill: color(slot) }} />
                    ) : (
                      <rect x={0} y={1} width={10} height={10} rx={2} style={{ fill: color(slot) }} />
                    )}
                    <text x={kind === "line" ? 20 : 16} y={10} className="chart-legend-text">
                      {s.name}
                    </text>
                  </g>
                );
                x += (kind === "line" ? 20 : 16) + textWidth(s.name) + 18;
                return item;
              });
            })()}
          </g>
        )}

        {/* Grid and y axis: hairlines, recessive. */}
        {yTicks.map((t) => (
          <g key={t}>
            <line x1={left} x2={left + plotW} y1={yPx(t)} y2={yPx(t)} className={t === 0 && yMin < 0 ? "chart-zero" : "chart-grid"} />
            <text x={left - 8} y={yPx(t) + 4} textAnchor="end" className="chart-axis">
              {fmtY(t)}
            </text>
          </g>
        ))}
        <line x1={left} x2={left + plotW} y1={top + plotH} y2={top + plotH} className="chart-baseline" />
        {xTickValues.map((t, i) => {
          const label = xLabel(t);
          return (
            <text key={i} x={xPx(t)} y={top + plotH + 17} textAnchor="middle" className="chart-axis">
              {label.length > maxChars && mode === "category" ? `${label.slice(0, maxChars - 1)}…` : label}
            </text>
          );
        })}

        {/* Marks */}
        {kind === "bar" &&
          shownCats.map((cat, ci) => {
            const gx = left + band * ci + band / 2 - groupW / 2;
            const dim = hover?.band != null && hover.band !== ci;
            return (
              <g key={ci} className={cx("chart-bars", dim && "is-dim")}>
                {series.map((s, si) => {
                  const p = s.points.find((q) => q.x === cat);
                  if (!p) return null;
                  return <path key={si} d={barPath(gx + si * (barW + 2), barW, baseline, yPx(p.y))} style={{ fill: color(slotOf(s.column)) }} />;
                })}
              </g>
            );
          })}

        {kind === "line" &&
          series.map((s) => {
            const slot = slotOf(s.column);
            const pts = s.points.filter((p) => mode !== "category" || shownCats.includes(p.x as string));
            if (!pts.length) return null;
            const d = pts.map((p, i) => `${i ? "L" : "M"} ${xPx(p.x).toFixed(1)} ${yPx(p.y).toFixed(1)}`).join(" ");
            const last = pts[pts.length - 1];
            return (
              <g key={s.column}>
                <path d={d} fill="none" style={{ stroke: color(slot) }} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                {(pts.length <= 40 ? pts : [last]).map((p, i) => (
                  <circle key={i} cx={xPx(p.x)} cy={yPx(p.y)} r={4} style={{ fill: color(slot) }} className="chart-dot" />
                ))}
              </g>
            );
          })}

        {kind === "scatter" &&
          series.map((s) => (
            <g key={s.column}>
              {s.points.map((p, i) => (
                <circle key={i} cx={xPx(p.x)} cy={yPx(p.y)} r={4} style={{ fill: color(slotOf(s.column)) }} className="chart-dot" />
              ))}
            </g>
          ))}

        {hover?.crosshair != null && <line x1={hover.crosshair} x2={hover.crosshair} y1={top} y2={top + plotH} className="chart-crosshair" />}
        {hover?.point && <circle cx={hover.point.x} cy={hover.point.y} r={6} style={{ fill: color(hover.point.slot) }} className="chart-dot is-hover" />}

        {/* The hover layer covers the whole plot, so the reader aims at a position, not a 2px line. */}
        <rect
          x={left}
          y={top}
          width={plotW}
          height={plotH}
          fill="transparent"
          onPointerMove={onMove}
          onPointerLeave={() => onHover(null)}
          data-export-skip=""
        />
      </g>
      {mode === "category" && categories.length > MAX_BARS && (
        <text x={left + plotW} y={legendH} textAnchor="end" className="chart-axis">
          {t("first {0} of {1}", MAX_BARS, categories.length)}
        </text>
      )}
    </svg>
  );
}

