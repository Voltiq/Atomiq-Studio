import { useEffect, useMemo, useState } from "react";
import { Braces, Binary, CalendarClock, Check, Eraser, Text, WrapText, X } from "lucide-react";
import { Button, IconButton } from "./ui/Button";
import { Spinner } from "./ui/Feedback";
import type { CellValue, ValueKind } from "../lib/types";
import { cellText } from "../lib/client";
import { formatBytes, formatCount } from "../lib/format";
import { cx, MOD } from "../lib/utils";
import { t } from "../lib/i18n";

export interface InspectedColumn {
  name: string;
  typeName: string;
  kind: ValueKind;
  nullable?: boolean;
}

type Mode = "text" | "json" | "hex";

interface Props {
  column: InspectedColumn | null;
  value: CellValue | undefined;
  /** False for query results, views and read-only connections. */
  editable: boolean;
  onApply?: (value: CellValue) => void;
  /** Fetches the whole value when only a preview arrived. */
  loadFull?: () => Promise<CellValue>;
  onClose: () => void;
}

function isBinary(v: CellValue | undefined): v is { hex: string; len: number; truncated: boolean } {
  return v !== null && v !== undefined && typeof v === "object" && "hex" in v;
}

function looksLikeJson(text: string): boolean {
  const t = text.trim();
  if (!/^[[{]/.test(t)) return false;
  try {
    JSON.parse(t);
    return true;
  } catch {
    return false;
  }
}

type DateKind = "date" | "time" | "datetime-local";

/** Which picker suits a column type, if any. */
function dateKind(type: string): DateKind | null {
  const t = type.toLowerCase();
  if (/^(timestamp|datetime)/.test(t)) return "datetime-local";
  if (/^date(\s|\(|$)/.test(t)) return "date";
  if (/^time(\s|\(|$)/.test(t)) return "time";
  return null;
}

const ZONE = /(\s*(?:[+-]\d{2}(?::?\d{2})?|Z|UTC))$/i;

/** The picker's value for a stored text such as "2025-09-19 11:40:36+02". */
function toPicker(kind: DateKind, text: string): string {
  const t = text.trim().replace(ZONE, "");
  if (kind === "date") return /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : "";
  if (kind === "time") return /^\d{2}:\d{2}/.test(t) ? t.slice(0, 8) : "";
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)/.exec(t);
  return m ? `${m[1]}T${m[2]}` : "";
}

/** Back to the database's text, keeping a time zone the old value had. */
function fromPicker(kind: DateKind, value: string, previous: string): string {
  const zone = ZONE.exec(previous.trim())?.[1] ?? "";
  const withSeconds = (v: string) => (/^\d{2}:\d{2}$/.test(v) ? `${v}:00` : v);
  if (kind === "date") return value;
  if (kind === "time") return withSeconds(value) + zone;
  const [d, t = "00:00"] = value.split("T");
  return `${d} ${withSeconds(t)}${zone}`;
}

function nowFor(kind: DateKind): string {
  const n = new Date();
  const p = (x: number) => String(x).padStart(2, "0");
  const date = `${n.getFullYear()}-${p(n.getMonth() + 1)}-${p(n.getDate())}`;
  const time = `${p(n.getHours())}:${p(n.getMinutes())}:${p(n.getSeconds())}`;
  return kind === "date" ? date : kind === "time" ? time : `${date} ${time}`;
}

function utf8Hex(text: string): string {
  return Array.from(new TextEncoder().encode(text), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Hex dump: offset, 8 bytes (to fit the panel), and the printable characters. */
function hexDump(hex: string, maxBytes = 4096): string {
  const lines: string[] = [];
  const bytes = Math.min(hex.length / 2, maxBytes);
  for (let off = 0; off < bytes; off += 8) {
    const chunk: number[] = [];
    for (let i = off; i < Math.min(off + 8, bytes); i++) chunk.push(parseInt(hex.slice(i * 2, i * 2 + 2), 16));
    const hexPart = chunk.map((b) => b.toString(16).padStart(2, "0")).join(" ").padEnd(23, " ");
    const ascii = chunk.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : "·")).join("");
    lines.push(`${off.toString(16).padStart(8, "0")}  ${hexPart}  ${ascii}`);
  }
  if (hex.length / 2 > maxBytes) lines.push(t("… {0} more bytes", formatCount(hex.length / 2 - maxBytes)));
  return lines.join("\n");
}

export function ValueEditor({ column, value, editable, onApply, loadFull, onClose }: Props) {
  const [full, setFull] = useState<CellValue | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const shown = full !== undefined ? full : value;
  const truncated = shown !== null && shown !== undefined && typeof shown === "object" && shown.truncated;
  const binary = isBinary(shown);
  const initialText = shown === undefined ? "" : binary ? shown.hex : (cellText(shown) ?? "");

  const [draft, setDraft] = useState(initialText);
  const [mode, setMode] = useState<Mode>("text");
  const [wrap, setWrap] = useState(true);

  // A new cell: start over in the mode that suits its value.
  useEffect(() => {
    setFull(undefined);
  }, [column?.name, value]);
  useEffect(() => {
    setDraft(initialText);
    setMode(binary ? "hex" : looksLikeJson(initialText) ? "json" : "text");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown]);

  const jsonError = useMemo(() => {
    if (mode !== "json" || !draft.trim()) return null;
    try {
      JSON.parse(draft);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    }
  }, [draft, mode]);

  const canEdit = editable && !truncated && shown !== undefined;
  const changed = draft !== initialText;

  function apply() {
    if (!canEdit || !onApply) return;
    if (binary) {
      const hex = draft.replace(/\s+/g, "").replace(/^0x/i, "").toLowerCase();
      if (!/^([0-9a-f]{2})*$/.test(hex)) return;
      onApply({ hex, len: hex.length / 2, truncated: false });
    } else onApply(draft);
  }

  async function fetchFull() {
    if (!loadFull) return;
    setLoading(true);
    try {
      setFull(await loadFull());
    } finally {
      setLoading(false);
    }
  }

  if (!column) {
    return (
      <aside className="inspector" aria-label={t("Value")}>
        <div className="inspector-head">
          <span className="inspector-title">{t("Value")}</span>
          <IconButton icon={X} label={t("Close value panel")} spacing="compact" onClick={onClose} />
        </div>
        <p className="inspector-empty">{t("Select a cell to see its whole value.")}</p>
      </aside>
    );
  }

  const bytes = binary ? shown.len : shown === null || shown === undefined ? 0 : new TextEncoder().encode(cellText(shown) ?? "").length;
  const totalLen = shown && typeof shown === "object" ? shown.len : bytes;

  return (
    <aside className="inspector" aria-label={t("Value of {0}", column.name)}>
      <div className="inspector-head">
        <div className="inspector-col">
          <span className="inspector-title">{column.name}</span>
          <span className="inspector-type">{column.typeName.toLowerCase() || column.kind}</span>
        </div>
        <IconButton icon={X} label={t("Close value panel")} spacing="compact" onClick={onClose} />
      </div>

      <div className="inspector-modes">
        <div className="segmented" role="radiogroup" aria-label={t("View as")}>
          {(
            [
              ["text", t("Text"), Text],
              ["json", "JSON", Braces],
              ["hex", "Hex", Binary],
            ] as const
          ).map(([m, label, Icon]) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              className={cx("segment", mode === m && "is-selected")}
              disabled={binary && m !== "hex"}
              onClick={() => setMode(m)}
            >
              <Icon size={14} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
        {mode !== "hex" && (
          <IconButton icon={WrapText} label={wrap ? t("Don't wrap lines") : t("Wrap lines")} selected={wrap} spacing="compact" onClick={() => setWrap(!wrap)} />
        )}
      </div>

      {(() => {
        const kind = canEdit && mode === "text" ? dateKind(column.typeName) : null;
        if (!kind) return null;
        return (
          <div className="inspector-date">
            <CalendarClock size={14} aria-hidden="true" />
            <input
              type={kind}
              step={kind === "date" ? undefined : 1}
              aria-label={kind === "date" ? t("Pick a date") : kind === "time" ? t("Pick a time") : t("Pick a date and time")}
              value={toPicker(kind, draft)}
              onChange={(e) => e.target.value && setDraft(fromPicker(kind, e.target.value, draft))}
            />
            <Button spacing="compact" appearance="subtle" onClick={() => setDraft(nowFor(kind))}>
              {t("Now")}
            </Button>
          </div>
        );
      })()}

      {truncated && (
        <div className="inspector-note">
          <span>
            {t("Showing the first {0} of {1}.", formatBytes(binary ? shown.hex.length / 2 : (cellText(shown) ?? "").length), formatBytes(totalLen))}
          </span>
          {loadFull && (
            <Button spacing="compact" appearance="subtle" loading={loading} onClick={() => void fetchFull()}>
              {t("Load all")}
            </Button>
          )}
        </div>
      )}

      <div className="inspector-body">
        {shown === undefined ? (
          <div className="view-loading">
            <Spinner size={16} />
          </div>
        ) : shown === null && !changed ? (
          <div className="inspector-null">
            <span>NULL</span>
            {canEdit && (
              <Button spacing="compact" onClick={() => setDraft(" ")}>
                {t("Write a value")}
              </Button>
            )}
          </div>
        ) : mode === "hex" && !binary ? (
          <pre className="inspector-hex">{hexDump(utf8Hex(draft))}</pre>
        ) : mode === "hex" && binary && !canEdit ? (
          <pre className="inspector-hex">{hexDump(draft)}</pre>
        ) : (
          <textarea
            className={cx("inspector-text", !wrap && "is-nowrap", jsonError && "is-invalid")}
            value={draft}
            readOnly={!canEdit}
            spellCheck={false}
            aria-label={t("Value of {0}", column.name)}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                apply();
              }
            }}
          />
        )}
      </div>

      {jsonError && <p className="inspector-error">{jsonError}</p>}

      <div className="inspector-foot">
        <span className="inspector-stat">
          {shown === null ? "NULL" : binary ? formatBytes(totalLen) : t("{0} chars · {1}", formatCount(draft.length), formatBytes(bytes))}
        </span>
        {mode === "json" && !jsonError && draft.trim() && (
          <>
            <Button spacing="compact" appearance="subtle" onClick={() => setDraft(JSON.stringify(JSON.parse(draft), null, 2))}>
              {t("Pretty")}
            </Button>
            {canEdit && (
              <Button spacing="compact" appearance="subtle" onClick={() => setDraft(JSON.stringify(JSON.parse(draft)))}>
                {t("Compact")}
              </Button>
            )}
          </>
        )}
        <span className="toolbar-spacer" />
        {canEdit && column.nullable !== false && shown !== null && (
          <IconButton icon={Eraser} label={t("Set NULL")} spacing="compact" onClick={() => onApply?.(null)} />
        )}
        {canEdit && (
          <Button
            appearance="primary"
            spacing="compact"
            iconBefore={Check}
            disabled={!changed || !!jsonError}
            onClick={apply}
            shortcut={`${MOD}+Enter`}
          >
            {t("Stage")}
          </Button>
        )}
      </div>
    </aside>
  );
}
