import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpRight, KeyRound } from "lucide-react";
import type { CellValue, ValueKind } from "../lib/types";
import type { SortSpec } from "../lib/dialects/types";
import { cellText } from "../lib/client";
import { clamp, cx, isEditableTarget } from "../lib/utils";
import { t } from "../lib/i18n";

export interface GridColumn {
  name: string;
  typeName: string;
  kind: ValueKind;
  primary?: boolean;
}

export type RowState = "deleted" | "inserted" | null;

export interface Cell {
  row: number;
  col: number;
}

interface Props {
  /** What the grid holds, for screen readers, e.g. "Rows of orders". */
  label?: string;
  columns: GridColumn[];
  rows: CellValue[][];
  /** Number shown in the gutter for the first row. */
  firstRowNumber?: number;
  sort?: SortSpec[];
  onSort?: (column: string, additive: boolean) => void;
  /** Staged value for a cell, if it was edited. */
  editedValue?: (row: number, col: number) => CellValue | undefined;
  rowState?: (row: number) => RowState;
  editable?: boolean;
  onEdit?: (row: number, col: number, value: CellValue) => void;
  onDeleteRows?: (rows: number[]) => void;
  onCellMenu?: (e: React.MouseEvent, cell: Cell, selectedRows: number[]) => void;
  /** Shown over the empty body. */
  empty?: ReactNode;
  /** The focused cell changed (null when the grid is cleared). */
  onActiveChange?: (cell: Cell | null) => void;
  /** Shift+Enter on a cell: show its whole value. */
  onInspect?: (cell: Cell) => void;
  /** Columns whose values lead somewhere, such as a foreign key. */
  linkColumns?: Set<number>;
  onFollow?: (cell: Cell) => void;
}

const ROW_H = 28;
const HEADER_H = 34;
const GUTTER_W = 56;
/** Rows and columns drawn beyond the visible ones, so scrolling doesn't show gaps. */
const OVERSCAN = 8;
const OVERSCAN_COLS = 2;

const rowNumber = new Intl.NumberFormat();

/** The columns that cross the visible width, plus a few either side. */
function columnWindow(lefts: number[], scrollLeft: number, width: number): [number, number] {
  const count = lefts.length - 1;
  let c0 = 0;
  while (c0 < count && lefts[c0 + 1] <= scrollLeft + GUTTER_W) c0++;
  let c1 = c0;
  while (c1 < count && lefts[c1] < scrollLeft + width) c1++;
  return [Math.max(0, c0 - OVERSCAN_COLS), Math.min(count, c1 + OVERSCAN_COLS)];
}

const NUMERIC: ValueKind[] = ["number"];

function estimateWidth(col: GridColumn, rows: CellValue[][], index: number): number {
  // Header: name, type and room for the key and sort marks.
  let longest = col.name.length + col.typeName.length * 0.8 + (col.primary ? 3 : 0) + 4;
  for (let r = 0; r < Math.min(rows.length, 60); r++) {
    const text = cellText(rows[r][index]);
    if (text) longest = Math.max(longest, Math.min(text.length, 48));
  }
  return clamp(Math.round(longest * 7.4 + 28), 96, 380);
}

/** A cell as one line of text, the way the grid shows it. */
export function displayText(v: CellValue): string {
  if (v === null) return "NULL";
  if (typeof v === "string") return v.length > 400 ? v.slice(0, 400) : v.replace(/\r?\n/g, " ↵ ");
  if ("hex" in v) return v.len === 0 ? "0x" : `0x${v.hex}${v.truncated ? "…" : ""}`;
  return `${v.text.slice(0, 400)}…`;
}

export function DataGrid({
  label,
  columns,
  rows,
  firstRowNumber = 1,
  sort = [],
  onSort,
  editedValue,
  rowState,
  editable = false,
  onEdit,
  onDeleteRows,
  onCellMenu,
  empty,
  onActiveChange,
  onInspect,
  linkColumns,
  onFollow,
}: Props) {
  const scroller = useRef<HTMLDivElement>(null);
  const gridId = useId();
  // What's in view: the first visible row and the columns drawn. It changes only when the view crosses
  // a row or a column, so scrolling within one draws nothing new.
  const [view, setView] = useState({ row: 0, c0: 0, c1: 0 });
  const [viewport, setViewport] = useState(600);
  const [viewportW, setViewportW] = useState(1200);
  const [active, setActive] = useState<Cell | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  const [editing, setEditing] = useState<{ cell: Cell; text: string } | null>(null);
  const [widths, setWidths] = useState<number[]>([]);
  const onActiveRef = useRef(onActiveChange);
  onActiveRef.current = onActiveChange;
  useEffect(() => onActiveRef.current?.(active), [active]);

  // New column set: measure again, and forget the selection.
  const columnKey = columns.map((c) => c.name).join("\u0001");
  useEffect(() => {
    setWidths(columns.map((c, i) => estimateWidth(c, rows, i)));
    setActive(null);
    setSelected(new Set());
    // A different result starts at its top-left corner.
    if (scroller.current) {
      scroller.current.scrollTop = 0;
      scroller.current.scrollLeft = 0;
    }
    // Only when the columns change, not on every page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columnKey]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => {
      setViewport(el.clientHeight);
      setViewportW(el.clientWidth);
    };
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    measure();
    return () => ro.disconnect();
  }, []);

  const lefts = useMemo(() => {
    const out: number[] = [];
    let x = GUTTER_W;
    for (let i = 0; i < columns.length; i++) {
      out.push(x);
      x += widths[i] ?? 120;
    }
    out.push(x);
    return out;
  }, [columns.length, widths]);
  const totalWidth = lefts[lefts.length - 1] ?? GUTTER_W;

  const updateView = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const row = Math.floor(el.scrollTop / ROW_H);
    const [c0, c1] = columnWindow(lefts, el.scrollLeft, el.clientWidth);
    setView((v) => (v.row === row && v.c0 === c0 && v.c1 === c1 ? v : { row, c0, c1 }));
  }, [lefts]);
  useLayoutEffect(updateView, [updateView, viewport, viewportW, columns.length]);

  const first = Math.max(0, view.row - OVERSCAN);
  const last = Math.min(rows.length, view.row + Math.ceil(viewport / ROW_H) + OVERSCAN);

  const valueAt = (r: number, c: number): CellValue => {
    const staged = editedValue?.(r, c);
    return staged !== undefined ? staged : (rows[r]?.[c] ?? null);
  };

  function scrollIntoView(cell: Cell) {
    const el = scroller.current;
    if (!el) return;
    const top = cell.row * ROW_H;
    const bodyH = el.clientHeight - HEADER_H;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_H > el.scrollTop + bodyH) el.scrollTop = top + ROW_H - bodyH;
    const left = lefts[cell.col] - GUTTER_W;
    const right = lefts[cell.col + 1];
    if (left < el.scrollLeft) el.scrollLeft = left;
    else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth;
  }

  function moveTo(cell: Cell, extend = false) {
    const next = { row: clamp(cell.row, 0, rows.length - 1), col: clamp(cell.col, 0, columns.length - 1) };
    if (rows.length === 0 || columns.length === 0) return;
    setActive(next);
    if (extend && anchor !== null) {
      const [a, b] = [Math.min(anchor, next.row), Math.max(anchor, next.row)];
      setSelected(new Set(Array.from({ length: b - a + 1 }, (_, i) => a + i)));
    } else {
      setAnchor(next.row);
      setSelected(new Set([next.row]));
    }
    scrollIntoView(next);
  }

  function canEdit(cell: Cell): boolean {
    if (!editable || !onEdit) return false;
    if (rowState?.(cell.row) === "deleted") return false;
    const v = valueAt(cell.row, cell.col);
    return !(v !== null && typeof v === "object");
  }

  function startEdit(cell: Cell, initial?: string) {
    if (!canEdit(cell)) return;
    const v = valueAt(cell.row, cell.col);
    setEditing({ cell, text: initial ?? (typeof v === "string" ? v : "") });
  }

  function finishEdit(save: boolean, move?: "down" | "right") {
    if (!editing) return;
    const { cell, text } = editing;
    setEditing(null);
    if (save) {
      const before = valueAt(cell.row, cell.col);
      if (before !== text) onEdit?.(cell.row, cell.col, text);
    }
    if (move === "down") moveTo({ row: cell.row + 1, col: cell.col });
    else if (move === "right") moveTo({ row: cell.row, col: cell.col + 1 });
    scroller.current?.focus();
  }

  function selectedRows(): number[] {
    if (selected.size) return [...selected].sort((a, b) => a - b);
    return active ? [active.row] : [];
  }

  function copy() {
    const list = selectedRows();
    if (!list.length) return;
    let text: string;
    if (list.length === 1 && active) {
      text = cellText(valueAt(active.row, active.col)) ?? "";
    } else {
      text = list.map((r) => columns.map((_, c) => (cellText(valueAt(r, c)) ?? "").replace(/[\t\n\r]/g, " ")).join("\t")).join("\n");
    }
    void navigator.clipboard.writeText(text);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (editing || isEditableTarget(e.target)) return;
    const mod = e.ctrlKey || e.metaKey;
    const cur = active ?? { row: 0, col: 0 };
    const page = Math.max(1, Math.floor((viewport - HEADER_H) / ROW_H) - 1);
    const keys: Record<string, () => void> = {
      ArrowDown: () => moveTo({ ...cur, row: active ? cur.row + 1 : 0 }, e.shiftKey),
      ArrowUp: () => moveTo({ ...cur, row: cur.row - 1 }, e.shiftKey),
      ArrowRight: () => moveTo({ ...cur, col: cur.col + 1 }),
      ArrowLeft: () => moveTo({ ...cur, col: cur.col - 1 }),
      PageDown: () => moveTo({ ...cur, row: cur.row + page }, e.shiftKey),
      PageUp: () => moveTo({ ...cur, row: cur.row - page }, e.shiftKey),
      Home: () => moveTo(mod ? { row: 0, col: 0 } : { ...cur, col: 0 }),
      End: () => moveTo(mod ? { row: rows.length - 1, col: columns.length - 1 } : { ...cur, col: columns.length - 1 }),
      Enter: () => active && (e.shiftKey ? onInspect?.(active) : startEdit(active)),
      F2: () => active && startEdit(active),
      Delete: () => {
        const list = selectedRows();
        if (list.length && editable) onDeleteRows?.(list);
      },
    };
    if (mod && e.key.toLowerCase() === "c") {
      e.preventDefault();
      copy();
      return;
    }
    if (mod && e.key.toLowerCase() === "a") {
      e.preventDefault();
      setSelected(new Set(rows.map((_, i) => i)));
      return;
    }
    const action = keys[e.key];
    if (action) {
      e.preventDefault();
      action();
      return;
    }
    // Typing starts editing, like a spreadsheet.
    if (active && !mod && !e.altKey && e.key.length === 1 && canEdit(active)) {
      e.preventDefault();
      startEdit(active, e.key);
    }
  }

  function onRowPointerDown(e: React.MouseEvent, row: number, col: number | null) {
    if (e.button === 2 && selected.has(row)) {
      if (col !== null) setActive({ row, col });
      return;
    }
    if (col !== null) setActive({ row, col });
    if (e.shiftKey && anchor !== null) {
      const [a, b] = [Math.min(anchor, row), Math.max(anchor, row)];
      setSelected(new Set(Array.from({ length: b - a + 1 }, (_, i) => a + i)));
    } else if (e.ctrlKey || e.metaKey) {
      const next = new Set(selected);
      if (next.has(row)) next.delete(row);
      else next.add(row);
      setSelected(next);
      setAnchor(row);
    } else {
      setSelected(new Set([row]));
      setAnchor(row);
    }
  }

  function startResize(e: React.PointerEvent, col: number) {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startW = widths[col] ?? 120;
    const move = (ev: PointerEvent) => {
      const w = clamp(startW + ev.clientX - startX, 48, 1200);
      setWidths((all) => all.map((x, i) => (i === col ? w : x)));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  const sortOf = (name: string) => {
    const i = sort.findIndex((s) => s.column === name);
    return i < 0 ? null : { dir: sort[i].dir, order: sort.length > 1 ? i + 1 : null };
  };

  // Rows call back through a ref, so their props stay the same between scrolls and React can skip them.
  const actions = useRef<RowActions>(null!);
  actions.current = {
    pointerDown: onRowPointerDown,
    startEdit,
    finishEdit,
    setEditingText: (text) => setEditing((e) => (e ? { ...e, text } : e)),
    menu: (e, cell) => {
      const r = cell.row;
      const rowsForMenu = selected.has(r) ? selectedRows() : [r];
      if (!selected.has(r)) {
        setSelected(new Set([r]));
        setActive(cell);
      }
      onCellMenu?.(e, cell, rowsForMenu);
    },
    gutterMenu: (e, r) => onCellMenu?.(e, { row: r, col: active?.col ?? 0 }, selected.has(r) ? selectedRows() : [r]),
    follow: (cell) => onFollow?.(cell),
  };

  const visible: ReactNode[] = [];
  for (let r = first; r < last; r++) {
    const state = rowState?.(r) ?? null;
    visible.push(
      <GridRow
        key={r}
        r={r}
        values={rows[r]}
        label={state === "inserted" ? "+" : rowNumber.format(firstRowNumber + r)}
        state={state}
        selected={selected.has(r)}
        activeCol={active?.row === r ? active.col : null}
        editing={editing?.cell.row === r ? editing : null}
        editedValue={editedValue}
        columns={columns}
        c0={view.c0}
        c1={view.c1}
        lefts={lefts}
        widths={widths}
        totalWidth={totalWidth}
        links={onFollow ? linkColumns : undefined}
        actions={actions}
        gridId={gridId}
      />,
    );
  }

  return (
    <div
      ref={scroller}
      className="grid"
      tabIndex={0}
      role="grid"
      aria-label={label}
      aria-rowcount={rows.length + 1}
      aria-colcount={columns.length}
      aria-multiselectable="true"
      aria-readonly={!editable || !onEdit}
      // The focus stays on the grid; screen readers follow the active cell through this.
      aria-activedescendant={active && active.row >= first && active.row < last ? cellId(gridId, active) : undefined}
      onScroll={updateView}
      onKeyDown={onKeyDown}
    >
      <div className="grid-inner" style={{ width: totalWidth, height: HEADER_H + rows.length * ROW_H }}>
        <div className="grid-header" style={{ width: totalWidth, height: HEADER_H }} role="row">
          <div className="grid-gutter grid-corner" aria-hidden="true" />
          {columns.slice(view.c0, view.c1).map((col, i) => {
            const c = view.c0 + i;
            const s = sortOf(col.name);
            return (
              <div
                key={c}
                role="columnheader"
                aria-colindex={c + 1}
                aria-sort={s ? (s.dir === "asc" ? "ascending" : "descending") : undefined}
                className={cx("grid-head", onSort && "is-sortable", NUMERIC.includes(col.kind) && "is-number")}
                style={{ left: lefts[c], width: widths[c] }}
                onClick={(e) => onSort?.(col.name, e.shiftKey)}
                data-tooltip={`${col.name} · ${col.typeName || col.kind}`}
              >
                {col.primary && <KeyRound size={12} className="grid-key" aria-label={t("Primary key")} />}
                <span className="grid-head-name">{col.name}</span>
                <span className="grid-head-type">{col.typeName.toLowerCase()}</span>
                {s && (
                  <span className="grid-sort">
                    {s.dir === "asc" ? <ArrowUp size={12} aria-hidden="true" /> : <ArrowDown size={12} aria-hidden="true" />}
                    {s.order}
                  </span>
                )}
                <span className="grid-resize" onPointerDown={(e) => startResize(e, c)} onClick={(e) => e.stopPropagation()} />
              </div>
            );
          })}
        </div>
        {visible}
      </div>
      {rows.length === 0 && empty && <div className="grid-empty">{empty}</div>}
    </div>
  );
}

interface RowActions {
  pointerDown: (e: React.MouseEvent, row: number, col: number | null) => void;
  startEdit: (cell: Cell) => void;
  finishEdit: (save: boolean, move?: "down" | "right") => void;
  setEditingText: (text: string) => void;
  menu: (e: React.MouseEvent, cell: Cell) => void;
  gutterMenu: (e: React.MouseEvent, row: number) => void;
  follow: (cell: Cell) => void;
}

interface RowProps {
  r: number;
  values: CellValue[];
  label: string;
  state: RowState;
  selected: boolean;
  /** The active cell's column, when it's in this row. */
  activeCol: number | null;
  editing: { cell: Cell; text: string } | null;
  editedValue?: (row: number, col: number) => CellValue | undefined;
  columns: GridColumn[];
  /** The columns drawn: c0 up to (not including) c1. */
  c0: number;
  c1: number;
  lefts: number[];
  widths: number[];
  totalWidth: number;
  links?: Set<number>;
  actions: MutableRefObject<RowActions>;
  gridId: string;
}

const cellId = (gridId: string, cell: Cell) => `${gridId}-${cell.row}-${cell.col}`;

/** One row of cells. Only drawn again when something it shows changes. */
const GridRow = memo(function GridRow({
  r,
  values,
  label,
  state,
  selected,
  activeCol,
  editing,
  editedValue,
  columns,
  c0,
  c1,
  lefts,
  widths,
  totalWidth,
  links,
  actions,
  gridId,
}: RowProps) {
  const cells: ReactNode[] = [];
  for (let c = c0; c < c1; c++) {
    const col = columns[c];
    const staged = editedValue?.(r, c);
    const v = staged !== undefined ? staged : (values?.[c] ?? null);
    const isEditing = editing?.cell.col === c;
    cells.push(
      <div
        key={c}
        id={cellId(gridId, { row: r, col: c })}
        role="gridcell"
        aria-colindex={c + 1}
        aria-selected={activeCol === c}
        className={cx(
          "grid-cell",
          v === null && "is-null",
          NUMERIC.includes(col.kind) && "is-number",
          v !== null && typeof v === "object" && "is-special",
          staged !== undefined && "is-edited",
          activeCol === c && "is-active",
        )}
        style={{ left: lefts[c], width: widths[c] }}
        onPointerDown={(e) => actions.current.pointerDown(e, r, c)}
        onDoubleClick={() => actions.current.startEdit({ row: r, col: c })}
        onContextMenu={(e) => actions.current.menu(e, { row: r, col: c })}
      >
        {isEditing && editing ? (
          <input
            className="grid-editor"
            autoFocus
            spellCheck={false}
            value={editing.text}
            onChange={(e) => actions.current.setEditingText(e.target.value)}
            onBlur={() => actions.current.finishEdit(true)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") {
                e.preventDefault();
                actions.current.finishEdit(true, "down");
              } else if (e.key === "Tab") {
                e.preventDefault();
                actions.current.finishEdit(true, "right");
              } else if (e.key === "Escape") {
                e.preventDefault();
                actions.current.finishEdit(false);
              }
            }}
          />
        ) : (
          <>
            <span className="grid-text">{displayText(v)}</span>
            {v !== null && links?.has(c) && state !== "inserted" && (
              <button
                type="button"
                className="grid-link"
                tabIndex={-1}
                aria-label={t("Open the row this {0} points to", col.name)}
                data-tooltip={t("Open the referenced row")}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  actions.current.follow({ row: r, col: c });
                }}
              >
                <ArrowUpRight size={12} aria-hidden="true" />
              </button>
            )}
          </>
        )}
      </div>,
    );
  }
  return (
    <div
      className={cx("grid-row", selected && "is-selected", state && `is-${state}`, r % 2 === 1 && "is-odd")}
      style={{ transform: `translateY(${HEADER_H + r * ROW_H}px)`, width: totalWidth }}
      role="row"
      aria-rowindex={r + 2}
      aria-selected={selected}
    >
      <div
        className="grid-gutter"
        role="rowheader"
        onPointerDown={(e) => actions.current.pointerDown(e, r, null)}
        onContextMenu={(e) => actions.current.gutterMenu(e, r)}
      >
        {label}
      </div>
      {cells}
    </div>
  );
});
