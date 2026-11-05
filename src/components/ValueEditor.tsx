import { useEffect, useMemo, useState } from "react";
import { Braces, Binary, Check, Eraser, Text, WrapText, X } from "lucide-react";
import { Button, IconButton } from "./ui/Button";
import { Spinner } from "./ui/Feedback";
import type { CellValue, ValueKind } from "../lib/types";
import { cellText } from "../lib/client";
import { formatBytes, formatCount } from "../lib/format";
import { cx, MOD } from "../lib/utils";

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
  if (hex.length / 2 > maxBytes) lines.push(`… ${formatCount(hex.length / 2 - maxBytes)} more bytes`);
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
      <aside className="inspector" aria-label="Value">
        <div className="inspector-head">
          <span className="inspector-title">Value</span>
          <IconButton icon={X} label="Close value panel" spacing="compact" onClick={onClose} />
        </div>
        <p className="inspector-empty">Select a cell to see its whole value.</p>
      </aside>
    );
  }

  const bytes = binary ? shown.len : shown === null || shown === undefined ? 0 : new TextEncoder().encode(cellText(shown) ?? "").length;
  const totalLen = shown && typeof shown === "object" ? shown.len : bytes;

  return (
    <aside className="inspector" aria-label={`Value of ${column.name}`}>
      <div className="inspector-head">
        <div className="inspector-col">
          <span className="inspector-title">{column.name}</span>
          <span className="inspector-type">{column.typeName.toLowerCase() || column.kind}</span>
        </div>
        <IconButton icon={X} label="Close value panel" spacing="compact" onClick={onClose} />
      </div>

      <div className="inspector-modes">
        <div className="segmented" role="radiogroup" aria-label="View as">
          {(
            [
              ["text", "Text", Text],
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
          <IconButton icon={WrapText} label={wrap ? "Don't wrap lines" : "Wrap lines"} selected={wrap} spacing="compact" onClick={() => setWrap(!wrap)} />
        )}
      </div>

      {truncated && (
        <div className="inspector-note">
          <span>
            Showing the first {formatBytes(binary ? shown.hex.length / 2 : (cellText(shown) ?? "").length)} of {formatBytes(totalLen)}.
          </span>
          {loadFull && (
            <Button spacing="compact" appearance="subtle" loading={loading} onClick={() => void fetchFull()}>
              Load all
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
                Write a value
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
            aria-label={`Value of ${column.name}`}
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
          {shown === null ? "NULL" : binary ? formatBytes(totalLen) : `${formatCount(draft.length)} chars · ${formatBytes(bytes)}`}
        </span>
        {mode === "json" && !jsonError && draft.trim() && (
          <>
            <Button spacing="compact" appearance="subtle" onClick={() => setDraft(JSON.stringify(JSON.parse(draft), null, 2))}>
              Pretty
            </Button>
            {canEdit && (
              <Button spacing="compact" appearance="subtle" onClick={() => setDraft(JSON.stringify(JSON.parse(draft)))}>
                Compact
              </Button>
            )}
          </>
        )}
        <span className="toolbar-spacer" />
        {canEdit && column.nullable !== false && shown !== null && (
          <IconButton icon={Eraser} label="Set NULL" spacing="compact" onClick={() => onApply?.(null)} />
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
            Stage
          </Button>
        )}
      </div>
    </aside>
  );
}
