import { useMemo, useState } from "react";
import { CircleAlert, CircleCheck, History, Search, Trash2 } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { clearHistory, loadHistory } from "../lib/storage";
import type { HistoryEntry } from "../lib/types";
import { formatDuration } from "../lib/format";
import { cx } from "../lib/utils";

interface Props {
  connectionId: string;
  connectionName: string;
  /** `replace`: put it in this tab; otherwise insert at the cursor. */
  onPick: (entry: HistoryEntry, how: "insert" | "replace" | "tab") => void;
  onClose: () => void;
}

function when(at: number): string {
  const d = new Date(at);
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric" }) + " " + d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function HistoryDialog({ connectionId, connectionName, onPick, onClose }: Props) {
  const [entries, setEntries] = useState(() => loadHistory(connectionId));
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return entries.filter((e) => words.every((w) => e.sql.toLowerCase().includes(w)));
  }, [entries, query]);

  const current = shown[Math.min(active, shown.length - 1)];

  return (
    <Modal
      title={`History · ${connectionName}`}
      titleIcon={<History size={16} aria-hidden="true" />}
      width="large"
      onClose={onClose}
      className="history-dialog"
      footer={
        <>
          <div className="modal-footer-start">
            <Button
              appearance="subtle"
              iconBefore={Trash2}
              disabled={entries.length === 0}
              onClick={() => {
                clearHistory(connectionId);
                setEntries([]);
              }}
            >
              Clear history
            </Button>
          </div>
          <Button appearance="subtle" disabled={!current} onClick={() => current && onPick(current, "tab")}>
            Open in new tab
          </Button>
          <Button disabled={!current} onClick={() => current && onPick(current, "insert")}>
            Insert at cursor
          </Button>
          <Button appearance="primary" disabled={!current} onClick={() => current && onPick(current, "replace")}>
            Replace editor text
          </Button>
        </>
      }
    >
      <div className="history">
        <div className="explorer-filter history-search">
          <Search size={14} aria-hidden="true" />
          <input
            autoFocus
            value={query}
            placeholder="Search statements"
            aria-label="Search history"
            spellCheck={false}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, shown.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              } else if (e.key === "Enter" && current) {
                e.preventDefault();
                onPick(current, "replace");
              }
            }}
          />
        </div>
        <div className="history-split">
          <div className="history-list" role="listbox" aria-label="Statements">
            {shown.length === 0 && <p className="log-empty">{entries.length ? "Nothing matches." : "Statements you run show up here."}</p>}
            {shown.map((e, i) => (
              <div
                key={e.at + e.sql}
                role="option"
                aria-selected={e === current}
                className={cx("history-item", e === current && "is-active")}
                onClick={() => setActive(i)}
                onDoubleClick={() => onPick(e, "replace")}
              >
                {e.ok ? (
                  <CircleCheck size={13} className="log-icon" aria-label="Succeeded" />
                ) : (
                  <CircleAlert size={13} className="log-icon is-error" aria-label="Failed" />
                )}
                <code className="history-sql">{e.sql.replace(/\s+/g, " ").slice(0, 160)}</code>
                <span className="history-when">{when(e.at)}</span>
              </div>
            ))}
          </div>
          <div className="history-preview">
            {current ? (
              <>
                <pre className="history-full">{current.sql}</pre>
                <p className="history-meta">
                  {current.database && <span>{current.database} · </span>}
                  {formatDuration(current.durationMs)} · {new Date(current.at).toLocaleString()}
                </p>
              </>
            ) : null}
          </div>
        </div>
      </div>
    </Modal>
  );
}
