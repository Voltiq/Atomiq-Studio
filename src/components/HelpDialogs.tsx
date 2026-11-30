import { useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, Keyboard } from "lucide-react";
import { marked } from "marked";
import { Modal } from "./ui/Modal";
import { Shortcut } from "./ui/Feedback";
import { SHORTCUTS } from "../lib/shortcuts";
import { cx } from "../lib/utils";
import english from "../../docs/GUIDE.md?raw";
import german from "../../docs/ANLEITUNG.md?raw";
import spanish from "../../docs/GUIA.md?raw";
import french from "../../docs/MANUEL.md?raw";

/*
 * The manual inside the app (F1). It shows the same files that are in the repository
 * (docs/GUIDE.md and its translations), so the two can't drift apart: the chapters on
 * the left, the text on the right.
 */

const MANUALS = {
  en: { label: "English", text: english },
  de: { label: "Deutsch", text: german },
  es: { label: "Español", text: spanish },
  fr: { label: "Français", text: french },
};
type Language = keyof typeof MANUALS;

const LANGUAGE_KEY = "atomiq-studio.manual-language";

function startLanguage(): Language {
  try {
    const saved = localStorage.getItem(LANGUAGE_KEY);
    if (saved && saved in MANUALS) return saved as Language;
  } catch {
    // No storage: go by the system's language.
  }
  const system = (navigator.language || "en").slice(0, 2).toLowerCase();
  return system in MANUALS ? (system as Language) : "en";
}

export interface Chapter {
  title: string;
  html: string;
}

/** Splits a manual at its `## ` headings; what comes before the first is the introduction. */
export function chapters(source: string): { title: string; intro: string; chapters: Chapter[] } {
  const text = source.replace(/\r/g, "");
  const title = /^# (.+)$/m.exec(text)?.[1] ?? "";
  const parts = text.replace(/^# .+\n/m, "").split(/^## /m);
  const html = (md: string) => marked.parse(md, { gfm: true, async: false }) as string;
  return {
    title,
    intro: html(parts[0]),
    chapters: parts.slice(1).map((p) => {
      const nl = p.indexOf("\n");
      return { title: p.slice(0, nl < 0 ? p.length : nl).trim(), html: html(nl < 0 ? "" : p.slice(nl + 1)) };
    }),
  };
}

export function ManualDialog({ onClose }: { onClose: () => void }) {
  const [language, setLanguage] = useState<Language>(startLanguage);
  const manual = useMemo(() => chapters(MANUALS[language].text), [language]);
  const [current, setCurrent] = useState(0);
  const body = useRef<HTMLDivElement>(null);

  const choose = (l: Language) => {
    setLanguage(l);
    try {
      localStorage.setItem(LANGUAGE_KEY, l);
    } catch {
      // Not remembered; nothing else depends on it.
    }
  };

  // The chapter in view is the one marked in the list.
  useEffect(() => {
    const el = body.current;
    if (!el) return;
    el.scrollTop = 0;
    setCurrent(0);
    const onScroll = () => {
      const sections = [...el.querySelectorAll<HTMLElement>("section")];
      const at = sections.findIndex((s) => s.offsetTop + s.offsetHeight > el.scrollTop + 24);
      if (at >= 0) setCurrent(at);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [language]);

  const go = (i: number) => {
    const section = body.current?.querySelectorAll<HTMLElement>("section")[i];
    if (section && body.current) body.current.scrollTop = section.offsetTop - 8;
    setCurrent(i);
  };

  return (
    <Modal title={manual.title} titleIcon={<BookOpen size={18} aria-hidden="true" />} width="large" className="manual" onClose={onClose}>
      <div className="manual-layout">
        <nav className="manual-nav" aria-label="Chapters">
          <div className="manual-languages" role="group" aria-label="Language">
            {(Object.keys(MANUALS) as Language[]).map((l) => (
              <button
                key={l}
                type="button"
                lang={l}
                className={cx("manual-language", l === language && "is-current")}
                aria-pressed={l === language}
                title={MANUALS[l].label}
                onClick={() => choose(l)}
              >
                {l.toUpperCase()}
              </button>
            ))}
          </div>
          {manual.chapters.map((c, i) => (
            <button
              key={i}
              type="button"
              className={cx("manual-link", i === current && "is-current")}
              aria-current={i === current ? "true" : undefined}
              onClick={() => go(i)}
            >
              {c.title}
            </button>
          ))}
        </nav>
        <div ref={body} className="manual-text" tabIndex={0} lang={language}>
          <div dangerouslySetInnerHTML={{ __html: manual.intro }} />
          {manual.chapters.map((c, i) => (
            <section key={i} aria-label={c.title}>
              <h2>{c.title}</h2>
              <div dangerouslySetInnerHTML={{ __html: c.html }} />
            </section>
          ))}
        </div>
      </div>
    </Modal>
  );
}

/** Every keyboard shortcut, grouped by where it works (Shift+F1). */
export function ShortcutsDialog({ onClose, onManual }: { onClose: () => void; onManual: () => void }) {
  return (
    <Modal
      title="Keyboard shortcuts"
      titleIcon={<Keyboard size={18} aria-hidden="true" />}
      width="large"
      className="shortcut-sheet"
      onClose={onClose}
    >
      <div className="shortcut-groups">
        {SHORTCUTS.map((g) => (
          <section key={g.title} className="shortcut-group" aria-labelledby={`sc-${g.title}`}>
            <h3 id={`sc-${g.title}`} className="shortcut-group-title">
              {g.title}
            </h3>
            <dl className="shortcut-list">
              {g.items.map((item) => (
                <div key={item.label} className="shortcut-row">
                  <dt className="shortcut-keys">
                    {item.keys.map((k, i) => (
                      <span key={k} className="shortcut-alt">
                        {i > 0 && <span className="shortcut-or">or</span>}
                        <Shortcut keys={k} />
                      </span>
                    ))}
                  </dt>
                  <dd className="shortcut-label">{item.label}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <p className="shortcut-foot">
        The{" "}
        <button type="button" className="link-button" onClick={onManual}>
          manual
        </button>{" "}
        (F1) explains what they do.
      </p>
    </Modal>
  );
}
