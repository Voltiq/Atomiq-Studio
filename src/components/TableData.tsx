import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  ArrowDownLeft,
  ArrowUpRight,
  ClipboardCopy,
  Copy,
  Download,
  Eraser,
  Filter,
  PanelRight,
  Plus,
  Upload,
  RefreshCw,
  RotateCcw,
  Trash2,
  Undo2,
  X,
} from "lucide-react";
import { Button, IconButton } from "./ui/Button";
import { Spinner } from "./ui/Feedback";
import { DataGrid, type Cell, type GridColumn } from "./DataGrid";
import { ValueEditor } from "./ValueEditor";
import { ExportDialog } from "./ExportDialog";
import { ImportDialog } from "./ImportDialog";
import { FilterChips } from "./FilterChips";
import { combineWhere, type ColumnFilter } from "../lib/filters";
import { incomingKeys, type IncomingKey } from "../lib/references";
import { useServices } from "../app/services";
import { cellText } from "../lib/client";
import { newId } from "../lib/storage";
import { errorText } from "../lib/api";
import { ROWID_ALIAS } from "../lib/dialects/rowid";
import type { RowKey, SortSpec } from "../lib/dialects/types";
import { selectAllSql, whereKey } from "../lib/dialects/common";
import { COPY_FORMATS, copyRows } from "../lib/copyAs";
import type { MenuItem } from "./ui/Menu";
import type { CellValue, ForeignKeyInfo, ObjectRef, ResultColumn, TableDetails } from "../lib/types";
import type { OpenSession } from "../lib/workspace";
import { formatCount, formatDuration, plural } from "../lib/format";
import { cx } from "../lib/utils";
import { t } from "../lib/i18n";

interface Page {
  columns: ResultColumn[];
  rows: CellValue[][];
  rowIdIndex: number;
  hasMore: boolean;
  durationMs: number;
}

type KeyPlan = { kind: "columns"; columns: string[] } | { kind: "rowid"; expr: string } | { kind: "all" } | null;

interface Change {
  edits: Map<number, CellValue>;
  deleted: boolean;
}

/** Floating point values can't be matched exactly, so they never identify a row. */
const INEXACT = /float|double|real/i;

interface Props {
  session: OpenSession;
  details: TableDetails;
  pageSize: number;
  onOpenQuery: (sql: string) => void;
  /** A filter to apply now, e.g. after following a foreign key here. */
  filter?: { where: string; nonce: number };
  /** Opens another table filtered to the rows a value points to. */
  onFollow: (ref: ObjectRef, where: string) => void;
  inspectorOpen: boolean;
  onInspectorOpen: (open: boolean) => void;
}

export function TableData({ session, details, pageSize, onOpenQuery, filter, onFollow, inspectorOpen, onInspectorOpen }: Props) {
  const { client, dialect: d, connection } = session;
  const ref = details.ref;
  const services = useServices();

  const [page, setPage] = useState<Page | null>(null);
  const [offset, setOffset] = useState(0);
  const [where, setWhere] = useState(filter?.where ?? "");
  const [whereDraft, setWhereDraft] = useState(filter?.where ?? "");
  const [active, setActive] = useState<Cell | null>(null);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [filters, setFiltersState] = useState<ColumnFilter[]>([]);
  const [incoming, setIncoming] = useState<IncomingKey[]>([]);
  const setFilters = (next: ColumnFilter[]) => {
    setFiltersState(next);
    setOffset(0);
  };
  const [sort, setSort] = useState<SortSpec[]>([]);
  const [total, setTotal] = useState<{ value: number | null; exact: boolean }>({ value: null, exact: false });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [changes, setChanges] = useState<Map<number, Change>>(new Map());
  const [inserts, setInserts] = useState<Map<number, CellValue>[]>([]);
  const [committing, setCommitting] = useState(false);
  const generation = useRef(0);
  const root = useRef<HTMLDivElement>(null);

  // Ctrl+S commits whenever this table is the tab on screen, wherever the focus is
  // (after staging from the value panel it is on nothing in particular).
  const commitRef = useRef<() => void>(() => {});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== "s") return;
      const el = root.current;
      if (!el || el.offsetParent === null || document.querySelector(".blanket")) return;
      e.preventDefault();
      commitRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Following a foreign key into an open tab filters it again.
  const lastNonce = useRef(filter?.nonce);
  useEffect(() => {
    if (!filter || filter.nonce === lastNonce.current) return;
    lastNonce.current = filter.nonce;
    setWhereDraft(filter.where);
    setWhere(filter.where);
    setOffset(0);
  }, [filter]);

  // ----- How rows are identified for UPDATE and DELETE -----
  const keyPlan: KeyPlan = useMemo(() => {
    if (details.type !== "table") return null;
    const pk = details.indexes.find((i) => i.primary)?.columns;
    if (pk?.length) return { kind: "columns", columns: pk };
    const notNull = new Set(details.columns.filter((c) => !c.nullable).map((c) => c.name));
    const unique = details.indexes.find((i) => i.kind === "unique" && i.columns.every((c) => notNull.has(c)));
    if (unique) return { kind: "columns", columns: unique.columns };
    const rowid = d.rowIdColumn(details);
    if (rowid) return { kind: "rowid", expr: rowid };
    if (d.family === "mysql" || d.family === "mssql") return { kind: "all" };
    return null;
  }, [d, details]);

  const editable = !connection.readOnly && keyPlan !== null;
  const rowIdExpr = keyPlan?.kind === "rowid" ? keyPlan.expr : null;
  const columnInfo = useMemo(() => new Map(details.columns.map((c) => [c.name, c])), [details]);
  // The WHERE box and the column filters together: what the rows are actually filtered by.
  const applied = useMemo(() => combineWhere(d, where, filters, (c) => columnInfo.get(c)?.type ?? ""), [d, where, filters, columnInfo]);

  // ----- Loading -----
  const load = useCallback(
    async (opts: { offset: number; where: string; sort: SortSpec[] }) => {
      const gen = ++generation.current;
      setLoading(true);
      setError(null);
      try {
        const sql = d.selectPage(ref, {
          where: opts.where,
          orderBy: opts.sort,
          offset: opts.offset,
          limit: pageSize + 1,
          rowId: rowIdExpr,
        });
        const res = await client.run([sql], { database: ref.database }, { maxRows: pageSize + 1 });
        if (gen !== generation.current) return;
        const r = res.results[0];
        if (r?.error) throw new Error([r.error.message, r.error.detail, r.error.hint].filter(Boolean).join(" "));
        setPage({
          columns: r.columns,
          rows: r.rows.slice(0, pageSize),
          rowIdIndex: r.columns.findIndex((c) => c.name === ROWID_ALIAS),
          hasMore: r.rows.length > pageSize,
          durationMs: r.durationMs,
        });
        setChanges(new Map());
        setInserts([]);
        if (opts.offset === 0 && r.rows.length <= pageSize) {
          setTotal({ value: r.rows.length, exact: true });
        } else {
          setTotal({ value: null, exact: false });
          client
            .value(d.count(ref, opts.where), ref.database)
            .then((n) => gen === generation.current && setTotal({ value: n === null ? null : Number(n), exact: true }))
            .catch(() => {});
        }
      } catch (e) {
        if (gen === generation.current) setError(errorText(e));
      } finally {
        if (gen === generation.current) setLoading(false);
      }
    },
    [client, d, pageSize, ref, rowIdExpr],
  );

  useEffect(() => {
    void load({ offset, where: applied, sort });
  }, [load, offset, applied, sort]);

  // ----- Columns shown in the grid (the hidden row id is left out) -----
  const dataColumns = useMemo(() => (page ? page.columns.map((c, i) => ({ c, i })).filter(({ i }) => i !== page.rowIdIndex) : []), [page]);
  const pk = useMemo(() => new Set(details.indexes.find((i) => i.primary)?.columns ?? []), [details]);
  const gridColumns: GridColumn[] = useMemo(
    () =>
      dataColumns.map(({ c }) => ({
        name: c.name,
        typeName: columnInfo.get(c.name)?.type ?? c.typeName,
        kind: c.kind,
        primary: pk.has(c.name),
      })),
    [columnInfo, dataColumns, pk],
  );
  const pageRows = page?.rows.length ?? 0;
  const gridRows = useMemo(() => {
    if (!page) return [];
    const base = page.rows.map((row) => dataColumns.map(({ i }) => row[i]));
    const blank = dataColumns.map(() => null);
    return [...base, ...inserts.map(() => blank)];
  }, [dataColumns, inserts, page]);

  const pending = useMemo(() => {
    let edits = 0;
    let deletes = 0;
    for (const ch of changes.values()) {
      if (ch.deleted) deletes++;
      else if (ch.edits.size) edits++;
    }
    return { edits, deletes, inserts: inserts.length, total: edits + deletes + inserts.length };
  }, [changes, inserts]);

  // ----- Editing -----
  function onEdit(row: number, col: number, value: CellValue) {
    if (row >= pageRows) {
      const i = row - pageRows;
      setInserts((all) => all.map((m, j) => (j === i ? new Map(m).set(col, value) : m)));
      return;
    }
    setChanges((all) => {
      const next = new Map(all);
      const ch = next.get(row) ?? { edits: new Map(), deleted: false };
      const edits = new Map(ch.edits);
      const original = page?.rows[row][dataColumns[col].i];
      if (original === value) edits.delete(col);
      else edits.set(col, value);
      next.set(row, { ...ch, edits });
      return next;
    });
  }

  function deleteRows(rows: number[]) {
    const insertIdx = new Set(rows.filter((r) => r >= pageRows).map((r) => r - pageRows));
    if (insertIdx.size) setInserts((all) => all.filter((_, i) => !insertIdx.has(i)));
    setChanges((all) => {
      const next = new Map(all);
      for (const r of rows) {
        if (r >= pageRows) continue;
        const ch = next.get(r) ?? { edits: new Map(), deleted: false };
        next.set(r, { ...ch, deleted: !ch.deleted });
      }
      return next;
    });
  }

  function revertRows(rows: number[]) {
    setChanges((all) => {
      const next = new Map(all);
      for (const r of rows) next.delete(r);
      return next;
    });
  }

  function discard() {
    setChanges(new Map());
    setInserts([]);
  }

  // ----- Saving: every change in one transaction -----
  function rowKey(r: number): RowKey | null {
    if (!page || !keyPlan) return null;
    const row = page.rows[r];
    const typeOf = (name: string) => columnInfo.get(name)?.type ?? "";
    if (keyPlan.kind === "rowid") {
      return {
        values: [{ column: keyPlan.expr, value: row[page.rowIdIndex], type: keyPlan.expr === "rowid" ? "INTEGER" : "tid" }],
        limitOne: false,
      };
    }
    if (keyPlan.kind === "columns") {
      const values = keyPlan.columns.map((name) => {
        const i = page.columns.findIndex((c) => c.name === name);
        return { column: name, value: i >= 0 ? row[i] : null, type: typeOf(name) };
      });
      return { values, limitOne: false };
    }
    const values = dataColumns
      .filter(({ c, i }) => {
        const v = row[i];
        const cut = v !== null && typeof v === "object" && v.truncated;
        return !cut && !INEXACT.test(typeOf(c.name) || c.typeName);
      })
      .map(({ c, i }) => ({ column: c.name, value: row[i], type: typeOf(c.name) || c.typeName }));
    return { values, limitOne: true };
  }

  function buildStatements(): string[] {
    const out: string[] = [];
    const typeOf = (c: number) => gridColumns[c].typeName;
    for (const [r, ch] of changes) {
      const key = rowKey(r);
      if (key && ch.deleted) out.push(d.deleteRow(ref, key));
    }
    for (const [r, ch] of changes) {
      const key = rowKey(r);
      if (!key || ch.deleted || ch.edits.size === 0) continue;
      out.push(
        d.updateRow(
          ref,
          [...ch.edits].map(([c, value]) => ({ column: gridColumns[c].name, value: { kind: "value", value, type: typeOf(c) } })),
          key,
        ),
      );
    }
    for (const values of inserts) {
      out.push(
        d.insertRow(
          ref,
          [...values].map(([c, value]) => ({ column: gridColumns[c].name, value: { kind: "value", value, type: typeOf(c) } })),
        ),
      );
    }
    return out;
  }

  async function commit() {
    const statements = buildStatements();
    if (!statements.length) return;
    setCommitting(true);
    try {
      const res = await client.run(statements, { database: ref.database }, { transaction: true, maxRows: 0 });
      const failed = res.results.find((r) => r.error);
      if (failed?.error) {
        services.toast({
          appearance: "error",
          title: t("Nothing was changed"),
          description: t("Statement {0} failed, so the whole commit was rolled back: {1}", failed.index + 1, failed.error.message),
        });
        return;
      }
      services.toast({
        appearance: "success",
        title: t("Committed {0}", plural(statements.length, "change")),
        description: t("Applied together in one transaction."),
      });
      await load({ offset, where: applied, sort });
    } catch (e) {
      services.toast({ appearance: "error", title: t("The changes couldn't be saved"), description: errorText(e) });
    } finally {
      setCommitting(false);
    }
  }

  commitRef.current = () => {
    if (pending.total > 0 && !committing) void commit();
  };

  function reviewSql() {
    onOpenQuery(
      buildStatements()
        .map((s) => `${s};`)
        .join("\n"),
    );
  }

  // ----- Grid callbacks -----
  const editedValue = (row: number, col: number): CellValue | undefined => {
    if (row >= pageRows) return inserts[row - pageRows]?.get(col);
    return changes.get(row)?.edits.get(col);
  };
  const rowState = (row: number) => (row >= pageRows ? "inserted" : changes.get(row)?.deleted ? "deleted" : null);

  // Keys in other tables that point here, for "rows that reference this row".
  useEffect(() => {
    if (details.type !== "table") return;
    let alive = true;
    const pk = details.indexes.find((i) => i.primary)?.columns ?? [];
    incomingKeys(d, client, ref, pk)
      .then((keys) => alive && setIncoming(keys))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [client, d, details, ref]);

  /** Opens the referencing table filtered to the rows that point at this row. */
  function referencingItems(row: number): MenuItem[] {
    if (!page || row >= pageRows || incoming.length === 0) return [];
    return incoming.map((k) => {
      const values = k.refColumns.map((c) => {
        const i = page.columns.findIndex((x) => x.name === c);
        return i >= 0 ? page.rows[row][i] : undefined;
      });
      const usable = values.every((v) => v !== undefined && v !== null && typeof v !== "object");
      const label = t("Rows in {0} that point here{1}", k.ref.name, k.columns.length === 1 ? ` (${k.columns[0]})` : "");
      return {
        label,
        icon: ArrowDownLeft,
        disabled: !usable,
        onSelect: () =>
          onFollow(
            k.ref,
            k.columns.map((c, i) => `${d.quote(c)} = ${d.valueSql(values[i] ?? null, columnInfo.get(k.refColumns[i])?.type ?? "")}`).join(" AND "),
          ),
      };
    });
  }

  // ----- Foreign keys: single-column keys get a link to the row they point to -----
  const fkByColumn = useMemo(() => {
    const map = new Map<string, ForeignKeyInfo>();
    for (const fk of details.foreignKeys) if (fk.columns.length === 1) map.set(fk.columns[0], fk);
    return map;
  }, [details]);
  const linkColumns = useMemo(
    () => new Set(gridColumns.map((c, i) => (fkByColumn.has(c.name) ? i : -1)).filter((i) => i >= 0)),
    [fkByColumn, gridColumns],
  );

  function valueAt(cell: Cell): CellValue {
    return editedValue(cell.row, cell.col) ?? gridRows[cell.row]?.[cell.col] ?? null;
  }

  function follow(cell: Cell) {
    const col = gridColumns[cell.col];
    const fk = fkByColumn.get(col.name);
    const value = valueAt(cell);
    if (!fk || value === null) return;
    const target: ObjectRef = d.hasSchemas
      ? { database: ref.database, schema: fk.refSchema ?? ref.schema, name: fk.refTable }
      : { database: fk.refSchema ?? ref.database, schema: null, name: fk.refTable };
    onFollow(target, `${d.quote(fk.refColumns[0])} = ${d.valueSql(value, col.typeName)}`);
  }

  /** The whole value of a cut-off cell, read again by the row's key. */
  async function loadFull(cell: Cell): Promise<CellValue> {
    const key = rowKey(cell.row);
    if (!key) throw new Error(t("This row can't be identified to read the rest of the value."));
    const col = gridColumns[cell.col];
    const v = gridRows[cell.row][cell.col];
    const binary = v !== null && typeof v === "object" && "hex" in v;
    const hexFn =
      d.family === "postgres"
        ? `encode(${d.quote(col.name)}, 'hex')`
        : d.family === "mssql"
          ? `CONVERT(varchar(max), ${d.quote(col.name)}, 2)`
          : `hex(${d.quote(col.name)})`;
    const sql = `SELECT ${binary ? hexFn : d.quote(col.name)} FROM ${d.qualify(ref)} WHERE ${whereKey(d, key)}`;
    const res = await client.run([sql], { database: ref.database }, { maxRows: 1, textLimit: 64 * 1024 * 1024 });
    const r = res.results[0];
    if (r?.error) throw new Error(r.error.message);
    const full = r.rows[0]?.[0] ?? null;
    if (binary && typeof full === "string") return { hex: full.toLowerCase(), len: full.length / 2, truncated: false };
    return full;
  }

  function copyMenu(rows: number[]): MenuItem[] {
    const data = rows.map((r) => gridColumns.map((_, c) => valueAt({ row: r, col: c })));
    return COPY_FORMATS.map((f) => ({
      label: rows.length > 1 ? `${f.label.replace(t("Copy as"), t("Copy {0} rows as", rows.length))}` : f.label,
      icon: ClipboardCopy,
      onSelect: () => void navigator.clipboard.writeText(copyRows(f.id, gridColumns, data, { dialect: d, table: ref })),
    }));
  }

  function onCellMenu(e: React.MouseEvent, cell: { row: number; col: number }, rows: number[]) {
    e.preventDefault();
    const col = gridColumns[cell.col];
    const value = valueAt(cell);
    const text = cellText(value);
    const changed = rows.some((r) => changes.has(r));
    const fk = fkByColumn.get(col.name);
    services.openMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: t("Copy value"), icon: Copy, shortcut: "Ctrl+C", onSelect: () => void navigator.clipboard.writeText(text ?? "") },
        { label: t("Copy column name"), onSelect: () => void navigator.clipboard.writeText(col.name) },
        ...copyMenu(rows),
        { type: "separator" },
        ...(fk
          ? ([
              {
                label: t("Open {0} where {1} = this", fk.refTable, fk.refColumns[0]),
                icon: ArrowUpRight,
                disabled: value === null || rowState(cell.row) === "inserted",
                onSelect: () => follow(cell),
              },
            ] as MenuItem[])
          : []),
        ...referencingItems(cell.row),
        {
          label: t("Show whole value"),
          icon: PanelRight,
          shortcut: "Shift+Enter",
          onSelect: () => onInspectorOpen(true),
        },
        {
          label: value === null ? t("Show rows where {0} is NULL", col.name) : t("Show rows where {0} = this", col.name),
          icon: Filter,
          disabled: value !== null && typeof value === "object",
          onSelect: () => {
            setFilters([
              ...filters.filter((f) => f.column !== col.name),
              value === null
                ? { id: newId(), column: col.name, op: "null", value: "" }
                : { id: newId(), column: col.name, op: "=", value: cellText(value) ?? "" },
            ]);
          },
        },
        { type: "separator" },
        {
          label: t("Set to NULL"),
          icon: Eraser,
          disabled: !editable || columnInfo.get(col.name)?.nullable === false,
          onSelect: () => onEdit(cell.row, cell.col, null),
        },
        {
          label: rows.length > 1 ? t("Delete {0} rows", rows.length) : t("Delete row"),
          icon: Trash2,
          danger: true,
          shortcut: "Del",
          disabled: !editable,
          onSelect: () => deleteRows(rows),
        },
        { label: t("Revert changes"), icon: Undo2, disabled: !changed, onSelect: () => revertRows(rows) },
      ],
    });
  }

  function onSort(column: string, additive: boolean) {
    setSort((all) => {
      const current = all.find((s) => s.column === column);
      const others = additive ? all.filter((s) => s.column !== column) : [];
      if (!current) return [...others, { column, dir: "asc" }];
      if (current.dir === "asc") return additive ? all.map((s) => (s.column === column ? { column, dir: "desc" } : s)) : [{ column, dir: "desc" }];
      return others;
    });
    setOffset(0);
  }

  const shownFrom = pageRows ? offset + 1 : 0;
  const shownTo = offset + pageRows;
  const reason = connection.readOnly
    ? t("Read-only connection")
    : details.type === "view"
      ? t("Views are read-only")
      : keyPlan === null
        ? t("No key to identify rows")
        : null;

  return (
    <div
      ref={root}
      className="data-view"
      onKeyDown={(e) => {
        if (e.key === "F5") {
          e.preventDefault();
          void load({ offset, where: applied, sort });
        }
      }}
    >
      <div className="data-toolbar">
        <form
          className={cx("where-box", where && "is-active")}
          onSubmit={(e) => {
            e.preventDefault();
            setOffset(0);
            setWhere(whereDraft.trim());
          }}
        >
          <span className="where-label">WHERE</span>
          <input
            className="where-input"
            value={whereDraft}
            spellCheck={false}
            placeholder="id > 100 AND status = 'active'"
            onChange={(e) => setWhereDraft(e.target.value)}
            aria-label={t("Filter rows with a WHERE condition")}
          />
          {where && (
            <IconButton
              icon={X}
              label={t("Clear filter")}
              spacing="compact"
              onClick={() => {
                setWhereDraft("");
                setWhere("");
                setOffset(0);
              }}
            />
          )}
        </form>
        <div className="toolbar-group">
          <IconButton icon={RefreshCw} label={t("Reload")} shortcut="F5" onClick={() => void load({ offset, where: applied, sort })} />
          <IconButton icon={Download} label={t("Export…")} onClick={() => setExporting(true)} />
          <IconButton
            icon={Upload}
            label={reason ?? t("Import CSV…")}
            disabled={!editable || details.type !== "table"}
            onClick={() => setImporting(true)}
          />
          <IconButton
            icon={PanelRight}
            label={inspectorOpen ? t("Hide value panel") : t("Show value panel")}
            selected={inspectorOpen}
            onClick={() => onInspectorOpen(!inspectorOpen)}
          />
          <IconButton icon={Plus} label={reason ?? t("Add row")} disabled={!editable} onClick={() => setInserts((all) => [...all, new Map()])} />
          {sort.length > 0 && (
            <Button appearance="subtle" spacing="compact" iconBefore={RotateCcw} onClick={() => setSort([])}>
              {t("Clear sort")}
            </Button>
          )}
        </div>
      </div>
      <FilterChips columns={gridColumns} filters={filters} onChange={setFilters} />

      <div className="data-body">
        <div className="data-main">
          {error ? (
            <div className="inline-error" role="alert">
              <p className="inline-error-title">{t("The rows couldn't be loaded")}</p>
              <p className="inline-error-body">{error}</p>
              <Button spacing="compact" onClick={() => void load({ offset, where: applied, sort })}>
                {t("Try again")}
              </Button>
            </div>
          ) : (
            <DataGrid
              label={t("Rows of {0}", ref.name)}
              columns={gridColumns}
              rows={gridRows}
              firstRowNumber={offset + 1}
              sort={sort}
              onSort={onSort}
              editable={editable}
              editedValue={editedValue}
              rowState={rowState}
              onEdit={onEdit}
              onDeleteRows={deleteRows}
              onCellMenu={onCellMenu}
              onActiveChange={setActive}
              onInspect={() => onInspectorOpen(true)}
              linkColumns={linkColumns}
              onFollow={follow}
              empty={!loading && <span>{applied ? t("No rows match this filter") : t("This table is empty")}</span>}
            />
          )}
          {loading && (
            <div className="data-loading">
              <Spinner size={20} label={t("Loading rows")} />
            </div>
          )}
        </div>
        {inspectorOpen && (
          <ValueEditor
            column={
              active && gridColumns[active.col]
                ? { ...gridColumns[active.col], nullable: columnInfo.get(gridColumns[active.col].name)?.nullable }
                : null
            }
            value={active && gridRows[active.row] ? valueAt(active) : undefined}
            editable={editable && !!active && rowState(active.row) !== "deleted"}
            onApply={(v) => active && onEdit(active.row, active.col, v)}
            loadFull={active && active.row < pageRows ? () => loadFull(active) : undefined}
            onClose={() => onInspectorOpen(false)}
          />
        )}
      </div>
      {importing && (
        <ImportDialog
          session={session}
          details={details}
          onClose={() => setImporting(false)}
          onImported={() => void load({ offset, where: applied, sort })}
        />
      )}
      {exporting && (
        <ExportDialog
          session={session}
          onClose={() => setExporting(false)}
          source={{
            label: ref.name,
            baseName: ref.name,
            database: ref.database,
            table: d.qualify(ref),
            choices: [
              ...(applied || sort.length
                ? [{ id: "filtered", label: t("Rows matching the current filter and sort"), sql: selectAllSql(d, ref, applied, sort) }]
                : []),
              { id: "all", label: t("The whole table"), sql: selectAllSql(d, ref, "", []) },
            ],
          }}
        />
      )}

      {pending.total > 0 ? (
        <div className="commit-bar" role="region" aria-label={t("Pending changes")}>
          <span className="commit-dot" aria-hidden="true" />
          <span className="commit-summary">
            <b>{plural(pending.total, "pending change")}</b>
            <span className="commit-detail">
              {[
                pending.edits && `${pending.edits} edited`,
                pending.inserts && `${pending.inserts} new`,
                pending.deletes && `${pending.deletes} deleted`,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </span>
          <div className="commit-actions">
            <Button appearance="subtle" spacing="compact" onClick={reviewSql}>
              {t("Review SQL")}
            </Button>
            <Button appearance="subtle" spacing="compact" onClick={discard}>
              {t("Discard")}
            </Button>
            <Button appearance="primary" spacing="compact" loading={committing} onClick={() => void commit()} shortcut="Ctrl+S">
              {t("Commit atomically")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="statusbar">
          <span className="status-item" role="status" aria-live="polite">
            {loading
              ? t("Loading…")
              : total.value !== null
                ? t("Rows {0}–{1} of {2}", formatCount(shownFrom), formatCount(shownTo), formatCount(total.value))
                : t("Rows {0}–{1}", formatCount(shownFrom), formatCount(shownTo))}
          </span>
          {page && <span className="status-item is-mono">{formatDuration(page.durationMs)}</span>}
          {reason && <span className="status-item is-muted">{reason}</span>}
          <span className="status-spacer" />
          <IconButton
            icon={ChevronLeft}
            label={t("Previous page")}
            spacing="compact"
            disabled={offset === 0 || loading}
            onClick={() => setOffset(Math.max(0, offset - pageSize))}
          />
          <span className="status-item is-mono">{t("Page")}{" "}{Math.floor(offset / pageSize) + 1}</span>
          <IconButton
            icon={ChevronRight}
            label={t("Next page")}
            spacing="compact"
            disabled={!page?.hasMore || loading}
            onClick={() => setOffset(offset + pageSize)}
          />
        </div>
      )}
    </div>
  );
}
