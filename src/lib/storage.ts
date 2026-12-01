import { ENGINES } from "./engines";
import type { Connection, HistoryEntry, Prefs, Settings } from "./types";
import type { Tab } from "./workspace";

const CONNECTIONS_KEY = "atomiq-studio.connections.v1";
const SETTINGS_KEY = "atomiq-studio.settings.v1";
const PREFS_KEY = "atomiq-studio.prefs.v1";
const HISTORY_KEY = "atomiq-studio.history.v1";
const TABS_KEY = "atomiq-studio.tabs.v1";

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or unavailable: settings just won't persist.
  }
}

export function newId(): string {
  return crypto.randomUUID();
}

export function emptyConnection(): Connection {
  return {
    id: newId(),
    name: "",
    engine: "mariadb",
    host: "localhost",
    port: 3306,
    user: "root",
    savePassword: true,
    database: "",
    ssl: "prefer",
    file: "",
    readOnly: false,
    color: "none",
  };
}

export function normaliseConnection(raw: Partial<Connection>): Connection {
  const c = { ...emptyConnection(), ...raw, id: raw.id || newId() };
  if (!(c.engine in ENGINES)) c.engine = "mariadb";
  return c;
}

export function loadConnections(): Connection[] {
  const list = read<Partial<Connection>[]>(CONNECTIONS_KEY);
  return Array.isArray(list) ? list.map(normaliseConnection) : [];
}

export function saveConnections(list: Connection[]) {
  write(CONNECTIONS_KEY, list);
}

export const DEFAULT_SETTINGS: Settings = {
  language: "system",
  theme: "system",
  pageSize: 100,
  maxResultRows: 1000,
  confirmDataChanges: false,
  showSystemObjects: true,
  uppercaseKeywords: true,
  editorFontSize: 13,
  updatePrompt: true,
};

export function loadSettings(): Settings {
  const settings = { ...DEFAULT_SETTINGS, ...(read<Partial<Settings>>(SETTINGS_KEY) ?? {}) };
  if (!["system", "light", "dark"].includes(settings.theme)) settings.theme = "system";
  return settings;
}

export function saveSettings(settings: Settings) {
  write(SETTINGS_KEY, settings);
}

export const DEFAULT_PREFS: Prefs = {
  sidebarOpen: true,
  sidebarWidth: 272,
  resultsHeight: 320,
};

export function loadPrefs(): Prefs {
  return { ...DEFAULT_PREFS, ...(read<Partial<Prefs>>(PREFS_KEY) ?? {}) };
}

export function savePrefs(prefs: Prefs) {
  write(PREFS_KEY, prefs);
}

// ----- Query history, per connection -----

const HISTORY_LIMIT = 200;

export function loadHistory(connectionId: string): HistoryEntry[] {
  return read<Record<string, HistoryEntry[]>>(HISTORY_KEY)?.[connectionId] ?? [];
}

export function addHistory(connectionId: string, entry: HistoryEntry) {
  const all = read<Record<string, HistoryEntry[]>>(HISTORY_KEY) ?? {};
  const list = (all[connectionId] ?? []).filter((e) => e.sql !== entry.sql);
  all[connectionId] = [entry, ...list].slice(0, HISTORY_LIMIT);
  write(HISTORY_KEY, all);
}

export function clearHistory(connectionId: string) {
  const all = read<Record<string, HistoryEntry[]>>(HISTORY_KEY) ?? {};
  delete all[connectionId];
  write(HISTORY_KEY, all);
}

// ----- Open tabs, restored on the next start -----

export interface SavedTabs {
  tabs: Tab[];
  activeId: string | null;
}

export function loadTabs(connectionIds: Set<string>): SavedTabs {
  const saved = read<SavedTabs>(TABS_KEY);
  if (!saved || !Array.isArray(saved.tabs)) return { tabs: [], activeId: null };
  const seen = new Set<string>();
  const tabs = saved.tabs.filter((t) => {
    if (!t || (t.kind !== "table" && t.kind !== "query" && t.kind !== "server" && t.kind !== "diagram" && t.kind !== "schema-diff" && t.kind !== "data-compare") || !connectionIds.has(t.connId)) return false;
    if (t.kind !== "table") return true;
    // One tab per table, even if an older version saved two.
    const key = [t.connId, t.ref.database, t.ref.schema ?? "", t.ref.name].join("\u0001");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  // A filter from last time was already applied; don't apply it again.
  const clean = tabs.map((t) => (t.kind === "table" ? { ...t, filter: undefined } : t));
  return { tabs: clean, activeId: clean.some((t) => t.id === saved.activeId) ? saved.activeId : (clean[0]?.id ?? null) };
}

export function saveTabs(saved: SavedTabs) {
  write(TABS_KEY, saved);
}

// ----- Snippets: saved statements, shared by every connection -----

export interface Snippet {
  id: string;
  name: string;
  sql: string;
  createdAt: number;
}

const SNIPPETS_KEY = "atomiq-studio.snippets.v1";

export function loadSnippets(): Snippet[] {
  const list = read<Snippet[]>(SNIPPETS_KEY);
  return Array.isArray(list) ? list.filter((s) => s && typeof s.sql === "string") : [];
}

export function saveSnippets(list: Snippet[]) {
  write(SNIPPETS_KEY, list);
}

// ----- Expanded explorer nodes, restored when a connection opens again -----

const TREE_KEY = "atomiq-studio.tree.v1";

export function loadTree(): string[] {
  const list = read<string[]>(TREE_KEY);
  return Array.isArray(list) ? list.filter((k) => typeof k === "string") : [];
}

export function saveTree(keys: string[]) {
  write(TREE_KEY, keys.slice(0, 2000));
}

// ----- Connection groups folded away in the explorer -----

const GROUPS_KEY = "atomiq-studio.collapsed-groups.v1";

export function loadCollapsedGroups(): string[] {
  const list = read<string[]>(GROUPS_KEY);
  return Array.isArray(list) ? list.filter((k) => typeof k === "string") : [];
}

export function saveCollapsedGroups(names: string[]) {
  write(GROUPS_KEY, names);
}
