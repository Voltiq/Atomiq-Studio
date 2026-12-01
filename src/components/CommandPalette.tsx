import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CornerDownLeft, Search } from "lucide-react";
import { Shortcut } from "./ui/Feedback";
import { cx } from "../lib/utils";
import { t } from "../lib/i18n";

const GROUP_NAMES: Record<PaletteItem["group"], string> = {
  Tables: t("Tables"),
  Commands: t("Commands"),
  Connections: t("Connections"),
  Snippets: t("Snippets"),
};

export interface PaletteItem {
  id: string;
  label: string;
  /** Where it lives, shown after the label and searched too. */
  detail?: string;
  icon: ReactNode;
  group: "Tables" | "Commands" | "Connections" | "Snippets";
  shortcut?: string;
  run: () => void;
}

interface Props {
  items: PaletteItem[];
  onClose: () => void;
  /** Starts in command mode, as if ">" had been typed. */
  commands?: boolean;
}

const LIMIT = 80;

/**
 * Scores how well `query` matches `text`: a substring beats letters in order,
 * the start of a word beats the middle, and shorter text wins ties.
 * Returns -1 when the letters don't all appear in order.
 */
export function fuzzyScore(query: string, text: string): number {
  if (!query) return 1;
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  const at = t.indexOf(q);
  if (at >= 0) {
    const wordStart = at === 0 || /[\s._\-/]/.test(t[at - 1]);
    return 1000 - at * 2 + (wordStart ? 200 : 0) - t.length * 0.5;
  }
  let score = 0;
  let ti = 0;
  let streak = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return -1;
    streak = found === ti ? streak + 1 : 0;
    score += 10 + streak * 5 - (found - ti);
    ti = found + 1;
  }
  return score - t.length * 0.5;
}

/** Splits a label into matched and unmatched runs, for highlighting. */
function highlight(query: string, text: string): ReactNode {
  if (!query) return text;
  const t = text.toLowerCase();
  const q = query.toLowerCase();
  const at = t.indexOf(q);
  if (at >= 0)
    return (
      <>
        {text.slice(0, at)}
        <mark>{text.slice(at, at + q.length)}</mark>
        {text.slice(at + q.length)}
      </>
    );
  const out: ReactNode[] = [];
  let ti = 0;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return text;
    if (found > ti) out.push(text.slice(ti, found));
    out.push(<mark key={found}>{text[found]}</mark>);
    ti = found + 1;
  }
  out.push(text.slice(ti));
  return out;
}

export function CommandPalette({ items, onClose, commands = false }: Props) {
  const [query, setQuery] = useState(commands ? "> " : "");
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    input.current?.focus();
  }, []);

  const commandMode = query.startsWith(">");
  const needle = (commandMode ? query.slice(1) : query).trim();

  const results = useMemo(() => {
    const pool = commandMode ? items.filter((i) => i.group !== "Tables") : items;
    const scored = pool
      .map((item) => {
        const label = fuzzyScore(needle, item.label);
        const detail = item.detail ? fuzzyScore(needle, `${item.detail} ${item.label}`) - 100 : -1;
        return { item, score: Math.max(label, detail) };
      })
      .filter((r) => r.score >= 0);
    if (needle) scored.sort((a, b) => b.score - a.score);
    else {
      const order = { Commands: 0, Snippets: 1, Connections: 2, Tables: 3 };
      scored.sort((a, b) => order[a.item.group] - order[b.item.group]);
    }
    return scored.slice(0, LIMIT).map((r) => r.item);
  }, [commandMode, items, needle]);

  useEffect(() => setActive(0), [query]);

  function go(i: number) {
    const next = Math.max(0, Math.min(results.length - 1, i));
    setActive(next);
    list.current?.querySelector<HTMLElement>(`[data-index="${next}"]`)?.scrollIntoView({ block: "nearest" });
  }

  function choose(item: PaletteItem | undefined) {
    if (!item) return;
    onClose();
    item.run();
  }

  let lastGroup = "";
  return createPortal(
    <div className="blanket palette-blanket" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-modal="true" aria-label={t("Go to anything")}>
        <div className="palette-input">
          <Search size={16} aria-hidden="true" />
          <input
            ref={input}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t("Go to a table or view…   (type > for commands)")}
            spellCheck={false}
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={results[active] ? `palette-${results[active].id}` : undefined}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                go(active + 1);
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                go(active - 1);
              } else if (e.key === "PageDown") {
                e.preventDefault();
                go(active + 8);
              } else if (e.key === "PageUp") {
                e.preventDefault();
                go(active - 8);
              } else if (e.key === "Enter") {
                e.preventDefault();
                choose(results[active]);
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onClose();
              }
            }}
          />
        </div>
        <div ref={list} className="palette-list" id="palette-list" role="listbox">
          {results.length === 0 && (
            <p className="palette-empty">
              {items.some((i) => i.group === "Tables") || commandMode
                ? t("Nothing matches.")
                : t("Connect to a database to search its tables.")}
            </p>
          )}
          {results.map((item, i) => {
            const heading = item.group !== lastGroup && !needle ? item.group : null;
            lastGroup = item.group;
            return (
              <div key={item.id}>
                {heading && <p className="palette-group">{GROUP_NAMES[heading]}</p>}
                <div
                  id={`palette-${item.id}`}
                  data-index={i}
                  role="option"
                  aria-selected={i === active}
                  className={cx("palette-item", i === active && "is-active")}
                  onMouseMove={() => i !== active && setActive(i)}
                  onClick={() => choose(item)}
                >
                  <span className="palette-icon">{item.icon}</span>
                  <span className="palette-label">{highlight(needle, item.label)}</span>
                  {item.detail && <span className="palette-detail">{item.detail}</span>}
                  {item.shortcut && <Shortcut keys={item.shortcut} />}
                  {i === active && <CornerDownLeft size={14} className="palette-enter" aria-hidden="true" />}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}
