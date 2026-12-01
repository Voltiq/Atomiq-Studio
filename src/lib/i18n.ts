/*
 * Translation, as in Inq and Logiq Studio. The interface is written in English
 * and the English text is the key: `t('Run query')` gives the text in the
 * language in use, or the English when a translation is missing.
 * Placeholders are numbered: t('{0} of {1} rows', 3, 12).
 *
 * The language is fixed when the app starts (from Settings, or from Windows),
 * because some labels are built once when modules load. Changing it in
 * Settings applies when the app starts again.
 */

import { createElement, Fragment, type ReactNode } from "react";
import { de } from "./de";
import { es } from "./es";
import { fr } from "./fr";
import { BACKEND_TEXT } from "./backendText";

export type Language = "en" | "de" | "es" | "fr";
export type LanguagePreference = Language | "system";
export const LANGUAGES: Language[] = ["en", "de", "es", "fr"];
export const LANGUAGE_NAMES: Record<Language, string> = { en: "English", de: "Deutsch", es: "Español", fr: "Français" };

const SETTINGS_KEY = "atomiq-studio.settings.v1";

/** Windows' display language, as WebView2 reports it; English when it isn't one of ours. */
export function systemLanguage(): Language {
  const system = (typeof navigator === "undefined" ? "en" : navigator.language || "en").slice(0, 2).toLowerCase();
  return LANGUAGES.includes(system as Language) ? (system as Language) : "en";
}

function detect(): Language {
  // Tests read the interface in English, whatever the computer's language.
  if (import.meta.env?.MODE === "test") return "en";
  let preference = "system";
  try {
    preference = (JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "{}") as { language?: string }).language ?? "system";
  } catch {
    // No settings yet: follow Windows.
  }
  return LANGUAGES.includes(preference as Language) ? (preference as Language) : systemLanguage();
}

let current: Language = detect();
const tables: Record<Language, Record<string, string>> = { en: {}, de, es, fr };

// Screen readers pronounce the interface in its language.
if (typeof document !== "undefined") document.documentElement.lang = current;

/** The language the interface is shown in. */
export function language(): Language {
  return current;
}

/** For tests. */
export function setLanguage(l: Language) {
  current = l;
}

export function t(text: string, ...args: (string | number | null | undefined)[]): string {
  const found = tables[current][text] ?? text;
  return args.length ? found.replace(/\{(\d+)\}/g, (m, i) => (args[Number(i)] != null ? String(args[Number(i)]) : m)) : found;
}

/**
 * A sentence with elements in it (bold names, code, links): the whole sentence is the key, so
 * translations can move the parts. tx('Trust {0} from now on?', <b>{host}</b>)
 */
export function tx(text: string, ...parts: ReactNode[]): ReactNode {
  const found = tables[current][text] ?? text;
  const out: ReactNode[] = [];
  let last = 0;
  for (const m of found.matchAll(/\{(\d+)\}/g)) {
    if (m.index > last) out.push(found.slice(last, m.index));
    out.push(parts[Number(m[1])] ?? m[0]);
    last = m.index + m[0].length;
  }
  if (last < found.length) out.push(found.slice(last));
  return createElement(Fragment, null, ...out);
}

// The Rust side's sentences as patterns, the most specific first: "Couldn't set up encryption: {0}. If…"
// must win over "Couldn't set up encryption: {0}".
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const BACKEND = BACKEND_TEXT.map((key) => ({
  key,
  order: [...key.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1])),
  re: new RegExp(`^${escape(key).replace(/\\\{\d+\\\}/g, "([\\s\\S]+?)")}$`),
})).sort((a, b) => b.key.replace(/\{\d+\}/g, "").length - a.key.replace(/\{\d+\}/g, "").length);

/** A message from the Rust side (errors), in the language in use when it's one of ours; other text as it is. */
export function te(text: string): string {
  if (current === "en" || !text) return text;
  const table = tables[current];
  if (table[text]) return table[text];
  for (const p of BACKEND) {
    const m = p.re.exec(text);
    if (!m || !table[p.key]) continue;
    const args: string[] = [];
    p.order.forEach((n, i) => (args[n] = m[i + 1]));
    return table[p.key].replace(/\{(\d+)\}/g, (s, i) => args[Number(i)] ?? s);
  }
  return text;
}
