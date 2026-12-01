import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ListFilter, Plus, X } from "lucide-react";
import { Button } from "./ui/Button";
import { FILTER_OPS, opInfo, type ColumnFilter, type FilterOp } from "../lib/filters";
import { newId } from "../lib/storage";
import { cx } from "../lib/utils";
import { t } from "../lib/i18n";

interface Props {
  columns: { name: string; typeName: string }[];
  filters: ColumnFilter[];
  onChange: (filters: ColumnFilter[]) => void;
}

/** One filter being added or changed, shown in a popover under its chip. */
function FilterEditor({
  columns,
  initial,
  anchor,
  onSave,
  onClose,
}: {
  columns: { name: string; typeName: string }[];
  initial: ColumnFilter;
  anchor: HTMLElement;
  onSave: (f: ColumnFilter) => void;
  onClose: () => void;
}) {
  const [f, setF] = useState(initial);
  const box = useRef<HTMLFormElement>(null);
  const valueRef = useRef<HTMLInputElement>(null);
  const rect = anchor.getBoundingClientRect();
  const needsValue = opInfo(f.op).needsValue;

  useEffect(() => {
    (needsValue ? valueRef.current : box.current?.querySelector("select"))?.focus();
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose();
    };
    window.addEventListener("pointerdown", away);
    return () => window.removeEventListener("pointerdown", away);
    // Focus once, when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return createPortal(
    <form
      ref={box}
      className="filter-editor"
      style={{ left: Math.min(rect.left, window.innerWidth - 380), top: rect.bottom + 6 }}
      onSubmit={(e) => {
        e.preventDefault();
        if (needsValue && !f.value.trim() && f.op !== "=" && f.op !== "!=") return;
        onSave(f);
      }}
      onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), onClose())}
    >
      <div className="filter-editor-row">
        <select
          aria-label={t("Column")}
          value={f.column}
          onChange={(e) => setF({ ...f, column: e.target.value })}
        >
          {columns.map((c) => (
            <option key={c.name} value={c.name}>
              {c.name}
            </option>
          ))}
        </select>
        <select aria-label={t("Condition")} value={f.op} onChange={(e) => setF({ ...f, op: e.target.value as FilterOp })}>
          {FILTER_OPS.map((o) => (
            <option key={o.op} value={o.op}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      {needsValue && (
        <input
          ref={valueRef}
          className="filter-editor-value"
          aria-label={t("Value")}
          value={f.value}
          spellCheck={false}
          placeholder={f.op === "in" ? "DE, FR, GB" : t("Value")}
          onChange={(e) => setF({ ...f, value: e.target.value })}
        />
      )}
      <div className="filter-editor-actions">
        <Button appearance="subtle" spacing="compact" onClick={onClose}>
          {t("Cancel")}
        </Button>
        <Button appearance="primary" spacing="compact" type="submit">
          {t("Apply")}
        </Button>
      </div>
    </form>,
    document.body,
  );
}

export function FilterChips({ columns, filters, onChange }: Props) {
  const [editing, setEditing] = useState<{ filter: ColumnFilter; anchor: HTMLElement; isNew: boolean } | null>(null);

  if (columns.length === 0) return null;

  return (
    <div className="filter-chips" role="group" aria-label={t("Column filters")}>
      <ListFilter size={14} className="filter-chips-icon" aria-hidden="true" />
      {filters.map((f) => {
        const info = opInfo(f.op);
        return (
          <span key={f.id} className={cx("chip", editing?.filter.id === f.id && "is-open")}>
            <button
              type="button"
              className="chip-body"
              onClick={(e) => setEditing({ filter: f, anchor: e.currentTarget, isNew: false })}
            >
              <b>{f.column}</b> <span className="chip-op">{info.short}</span>
              {info.needsValue && <span className="chip-value">{f.value || "''"}</span>}
            </button>
            <button
              type="button"
              className="chip-remove"
              aria-label={t("Remove filter on {0}", f.column)}
              onClick={() => onChange(filters.filter((x) => x.id !== f.id))}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </span>
        );
      })}
      <button
        type="button"
        className="chip-add"
        onClick={(e) =>
          setEditing({
            filter: { id: newId(), column: columns[0].name, op: "=", value: "" },
            anchor: e.currentTarget,
            isNew: true,
          })
        }
      >
        <Plus size={12} aria-hidden="true" />
        {t("Filter")}
      </button>
      {filters.length > 1 && (
        <button type="button" className="link-button chip-clear" onClick={() => onChange([])}>
          {t("Clear all")}
        </button>
      )}
      {editing && (
        <FilterEditor
          key={editing.filter.id}
          columns={columns}
          initial={editing.filter}
          anchor={editing.anchor}
          onClose={() => setEditing(null)}
          onSave={(f) => {
            onChange(editing.isNew ? [...filters, f] : filters.map((x) => (x.id === f.id ? f : x)));
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}
