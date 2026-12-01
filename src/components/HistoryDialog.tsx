import { useMemo, useState } from "react";
import { Bookmark, BookmarkPlus, CircleAlert, CircleCheck, History, Search, Trash2 } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { Segmented } from "./ui/Field";
import { useServices } from "../app/services";
import { clearHistory, loadHistory, loadSnippets, newId, saveSnippets, type Snippet } from "../lib/storage";
import { formatDuration } from "../lib/format";
import { summarize } from "../lib/sql";
import { cx } from "../lib/utils";
import { t } from "../lib/i18n";

interface Props {
  connectionId: string;
  connectionName: string;
  /** `replace`: put it in this tab; `insert`: at the cursor; `tab`: a new query tab. */
  onPick: (pick: { sql: string; database: string | null }, how: "insert" | "replace" | "tab") => void;
  onClose: () => void;
  initialMode?: Mode;
}

type Mode = "history" | "snippets";

interface Item {
  key: string;
  sql: string;
  title: string | null;
  database: string | null;
  at: number;
  ok: boolean | null;
  durationMs: number | null;
  snippet: Snippet | null;
}

function when(at: number): string {
  const d = new Date(at);
  const today = new Date();
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : d.toLocaleDateString([], { month: "short", day: "numeric" }) + " " + d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function HistoryDialog({ connectionId, connectionName, onPick, onClose, initialMode = "history" }: Props) {
  const services = useServices();
  const [mode, setMode] = useState<Mode>(initialMode);
  const [entries, setEntries] = useState(() => loadHistory(connectionId));
  const [snippets, setSnippets] = useState(loadSnippets);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  const items: Item[] = useMemo(
    () =>
      mode === "history"
        ? entries.map((e) => ({
            key: `${e.at}${e.sql}`,
            sql: e.sql,
            title: null,
            database: e.database,
            at: e.at,
            ok: e.ok,
            durationMs: e.durationMs,
            snippet: null,
          }))
        : snippets.map((s) => ({
            key: s.id,
            sql: s.sql,
            title: s.name,
            database: null,
            at: s.createdAt,
            ok: null,
            durationMs: null,
            snippet: s,
          })),
    [entries, mode, snippets],
  );

  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter((i) => words.every((w) => `${i.title ?? ""} ${i.sql}`.toLowerCase().includes(w)));
  }, [items, query]);

  const current = shown[Math.min(active, shown.length - 1)];

  function pick(item: Item | undefined, how: "insert" | "replace" | "tab") {
    if (item) onPick({ sql: item.sql, database: item.database }, how);
  }

  async function saveAsSnippet(item: Item) {
    const name = await services.prompt({
      title: t("Save as snippet"),
      label: t("Name"),
      initial: summarize(item.sql, 48),
      confirmLabel: t("Save snippet"),
      helper: t("Snippets work with every connection. Find them here and in the command palette (Ctrl+P)."),
      validate: (v) => (v.trim() ? null : t("Give the snippet a name.")),
    });
    if (name === null) return;
    const next = [{ id: newId(), name: name.trim(), sql: item.sql, createdAt: Date.now() }, ...snippets];
    setSnippets(next);
    saveSnippets(next);
    services.toast({ appearance: "success", title: t("Snippet saved"), description: name.trim() });
  }

  function deleteSnippet(s: Snippet) {
    const next = snippets.filter((x) => x.id !== s.id);
    setSnippets(next);
    saveSnippets(next);
  }

  return (
    <Modal
      title={mode === "history" ? t("History · {0}", connectionName) : t("Snippets")}
      titleIcon={mode === "history" ? <History size={16} aria-hidden="true" /> : <Bookmark size={16} aria-hidden="true" />}
      width="large"
      onClose={onClose}
      className="history-dialog"
      footer={
        <>
          <div className="modal-footer-start">
            {mode === "history" ? (
              <>
                <Button
                  appearance="subtle"
                  iconBefore={BookmarkPlus}
                  disabled={!current}
                  onClick={() => current && void saveAsSnippet(current)}
                >
                  {t("Save as snippet")}
                </Button>
                <Button
                  appearance="subtle"
                  iconBefore={Trash2}
                  disabled={entries.length === 0}
                  onClick={() => {
                    clearHistory(connectionId);
                    setEntries([]);
                  }}
                >
                  {t("Clear history")}
                </Button>
              </>
            ) : (
              <Button
                appearance="subtle"
                iconBefore={Trash2}
                disabled={!current?.snippet}
                onClick={() => current?.snippet && deleteSnippet(current.snippet)}
              >
                {t("Delete snippet")}
              </Button>
            )}
          </div>
          <Button appearance="subtle" disabled={!current} onClick={() => pick(current, "tab")}>
            {t("Open in new tab")}
          </Button>
          <Button disabled={!current} onClick={() => pick(current, "insert")}>
            {t("Insert at cursor")}
          </Button>
          <Button appearance="primary" disabled={!current} onClick={() => pick(current, "replace")}>
            {t("Replace editor text")}
          </Button>
        </>
      }
    >
      <div className="history">
        <div className="history-top">
          <Segmented<Mode>
            label={t("Show")}
            value={mode}
            onChange={(m) => {
              setMode(m);
              setActive(0);
            }}
            options={[
              { value: "history", label: t("History"), icon: History },
              { value: "snippets", label: t("Snippets{0}", snippets.length ? ` (${snippets.length})` : ""), icon: Bookmark },
            ]}
          />
          <div className="explorer-filter history-search">
            <Search size={14} aria-hidden="true" />
            <input
              autoFocus
              value={query}
              placeholder={mode === "history" ? t("Search statements") : t("Search snippets")}
              aria-label={t("Search")}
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
                  pick(current, "replace");
                }
              }}
            />
          </div>
        </div>
        <div className="history-split">
          <div className="history-list" role="listbox" aria-label={mode === "history" ? t("Statements") : t("Snippets")}>
            {shown.length === 0 && (
              <p className="log-empty">
                {items.length
                  ? t("Nothing matches.")
                  : mode === "history"
                    ? t("Statements you run show up here.")
                    : t("No snippets yet. Pick a statement in History and choose “Save as snippet”.")}
              </p>
            )}
            {shown.map((item, i) => (
              <div
                key={item.key}
                role="option"
                aria-selected={item === current}
                className={cx("history-item", item === current && "is-active")}
                onClick={() => setActive(i)}
                onDoubleClick={() => pick(item, "replace")}
              >
                {item.snippet ? (
                  <Bookmark size={13} className="log-icon" aria-hidden="true" />
                ) : item.ok ? (
                  <CircleCheck size={13} className="log-icon" aria-label={t("Succeeded")} />
                ) : (
                  <CircleAlert size={13} className="log-icon is-error" aria-label={t("Failed")} />
                )}
                <code className="history-sql">{item.title ?? item.sql.replace(/\s+/g, " ").slice(0, 160)}</code>
                <span className="history-when">{when(item.at)}</span>
              </div>
            ))}
          </div>
          <div className="history-preview">
            {current ? (
              <>
                <pre className="history-full">{current.sql}</pre>
                <p className="history-meta">
                  {current.database && <span>{current.database} · </span>}
                  {current.durationMs != null && <span>{formatDuration(current.durationMs)} · </span>}
                  {new Date(current.at).toLocaleString()}
                </p>
              </>
            ) : null}
          </div>
        </div>
      </div>
    </Modal>
  );
}
