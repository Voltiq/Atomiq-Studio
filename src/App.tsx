import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  BookOpen,
  Bookmark,
  Keyboard,
  Eye,
  FileCode2,
  FileInput,
  Moon,
  PanelLeft,
  Plug,
  Plus,
  Settings as SettingsIcon,
  SquareTerminal,
  Table2,
  Server as ServerIcon,
  Network,
  Unplug,
  GitCompareArrows,
  Rows3,
} from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { ServicesProvider, useServices } from "./app/services";
import { objectsKey, schemasKey, useCatalog } from "./app/catalog";
import { TooltipLayer } from "./components/ui/Tooltip";
import { TopBar, TabStrip } from "./components/Chrome";
import { Explorer, objectKey } from "./components/Explorer";
import { ConnectionDialog } from "./components/ConnectionDialog";
import { ConnectionImportDialog, type ImportedConnection } from "./components/ConnectionImportDialog";
import { uniqueName } from "./lib/connectionImport";
import { initialSshSecret, withSshPrompts } from "./app/sshPrompts";
import { SettingsDialog } from "./components/SettingsDialog";
import { ManualDialog, ShortcutsDialog } from "./components/HelpDialogs";
import { TableView } from "./components/TableView";
import { Designer } from "./components/Designer";
import { ServerView } from "./components/ServerView";
import { ErdView } from "./components/ErdView";
import { SchemaDiffView } from "./components/SchemaDiffView";
import { connectionForFile } from "./lib/openFile";
import { findUpdateQuietly, type Update } from "./lib/updates";
import { UpdateDialog } from "./components/UpdateDialog";
import { DataCompareView } from "./components/DataCompareView";
import { TitleBar } from "./components/TitleBar";
import { Welcome } from "./components/Welcome";
import { CommandPalette, type PaletteItem } from "./components/CommandPalette";
import { EngineMark } from "./components/EngineMark";
import { Button } from "./components/ui/Button";
import { Spinner } from "./components/ui/Feedback";
import { api, errorText } from "./lib/api";
import { DbClient } from "./lib/client";
import { dialectFor } from "./lib/dialects";
import { ENGINES, usesWindowsSignIn } from "./lib/engines";
import {
  emptyConnection,
  loadConnections,
  loadPrefs,
  loadSettings,
  loadSnippets,
  loadTabs,
  newId,
  saveConnections,
  savePrefs,
  saveSettings,
  saveTabs,
} from "./lib/storage";
import { applyTheme, resolveTheme, watchSystemTheme, type Theme } from "./lib/theme";
import type { Connection, ObjectRef, ObjectType, Settings } from "./lib/types";
import {
  connectConfig,
  connectionLabel,
  fileName,
  isDirty,
  sameRef,
  secretKey,
  SQLITE_MAIN,
  sshSecretKey,
  tabTitle,
  tunnelOn,
  type OpenSession,
  type Tab,
  type TableSection,
} from "./lib/workspace";
import { clamp } from "./lib/utils";
import { t } from "./lib/i18n";

// The SQL editor and formatter are big; load them when the first query tab opens.
const QueryView = lazy(() => import("./components/QueryView").then((m) => ({ default: m.QueryView })));

const SQL_FILTERS = [
  { name: "SQL", extensions: ["sql"] },
  { name: t("All files"), extensions: ["*"] },
];

type Dialog =
  | { kind: "connection"; conn: Connection; isNew: boolean }
  | { kind: "settings" }
  | { kind: "import" }
  | { kind: "manual" }
  | { kind: "shortcuts" }
  | null;

function Workspace() {
  const services = useServices();
  const [connections, setConnections] = useState<Connection[]>(loadConnections);
  const groups = useMemo(
    () => [...new Set(connections.map((c) => c.group?.trim() ?? "").filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [connections],
  );
  const [sessions, setSessions] = useState<Record<string, OpenSession>>({});
  const [connecting, setConnecting] = useState<Set<string>>(new Set());
  const [restored] = useState(() => loadTabs(new Set(loadConnections().map((c) => c.id))));
  const [tabs, setTabs] = useState<Tab[]>(restored.tabs);
  const [activeId, setActiveId] = useState<string | null>(restored.activeId);
  const [palette, setPalette] = useState<{ commands: boolean } | null>(null);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  const [focusConn, setFocusConn] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [prefs, setPrefs] = useState(loadPrefs);
  const [theme, setTheme] = useState<Theme>(() => resolveTheme(loadSettings().theme));
  const [dialog, setDialog] = useState<Dialog>(null);
  // "Query 3" in any language (the title may have been made in another one): the number goes on.
  const queryCounter = useRef(
    1 + Math.max(0, ...restored.tabs.map((t) => (t.kind === "query" && !t.path ? Number(/^\S+ (\d+)$/.exec(t.title)?.[1] ?? 0) : 0))),
  );
  const catalog = useCatalog(sessions);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;
  const connectionsRef = useRef(connections);
  connectionsRef.current = connections;

  // ----- Persistence, theme and window -----
  useEffect(() => saveConnections(connections), [connections]);
  useEffect(() => saveSettings(settings), [settings]);
  useEffect(() => savePrefs(prefs), [prefs]);
  useEffect(() => {
    const timer = window.setTimeout(() => saveTabs({ tabs, activeId }), 400);
    return () => window.clearTimeout(timer);
  }, [tabs, activeId]);

  useEffect(() => {
    void applyTheme(settings.theme).then(setTheme);
    if (settings.theme !== "system") return;
    return watchSystemTheme(() => void applyTheme("system").then(setTheme));
  }, [settings.theme]);

  useEffect(() => {
    document.documentElement.style.setProperty("--editor-font-size", `${settings.editorFontSize}px`);
  }, [settings.editorFontSize]);

  useEffect(() => {
    // The window starts hidden so it never flashes white; show it once painted.
    requestAnimationFrame(
      () =>
        void getCurrentWebviewWindow()
          .show()
          .catch(() => {}),
    );
    const closeAll = () => void api.disconnectAll().catch(() => {});
    window.addEventListener("beforeunload", closeAll);
    return () => window.removeEventListener("beforeunload", closeAll);
  }, []);

  // ----- Connections -----
  const connect = useCallback(
    async (c: Connection, opts: { password?: string | null; createFile?: boolean; sshSecret?: string | null } = {}) => {
      if (sessionsRef.current[c.id]) {
        setFocusConn(c.id);
        return;
      }
      let password = opts.password ?? "";
      // Windows sign-in sends no password, so there's nothing to look up or ask for.
      if (ENGINES[c.engine].network && opts.password == null && !usesWindowsSignIn(c)) {
        if (c.savePassword) {
          password = (await api.secretGet(secretKey(c.id)).catch(() => null)) ?? "";
        } else {
          const typed = await services.prompt({
            title: t("Connect to {0}", connectionLabel(c)),
            label: t("Password for {0}", c.user || "this user"),
            password: true,
            confirmLabel: t("Connect"),
          });
          if (typed === null) return;
          password = typed;
        }
      }
      const sshSecret = await initialSshSecret(c, services, opts.sshSecret);
      if (sshSecret === null) return;
      setConnecting((all) => new Set(all).add(c.id));
      try {
        const info = await withSshPrompts(c, services, sshSecret, (ssh) => api.connect(connectConfig(c, password, opts.createFile ?? false, ssh)));
        if (!info) return;
        const session: OpenSession = {
          connection: c,
          client: new DbClient(info.sessionId, c.engine),
          dialect: dialectFor(c.engine),
          info,
        };
        setSessions((all) => ({ ...all, [c.id]: session }));
        setConnections((all) => all.map((x) => (x.id === c.id ? { ...x, lastUsed: Date.now() } : x)));
        setFocusConn(c.id);
      } catch (e) {
        services.toast({
          appearance: "error",
          title: t("Couldn't connect to {0}", connectionLabel(c)),
          description: errorText(e),
          actions: [{ label: t("Edit connection"), onClick: () => setDialog({ kind: "connection", conn: c, isNew: false }) }],
        });
      } finally {
        setConnecting((all) => {
          const next = new Set(all);
          next.delete(c.id);
          return next;
        });
      }
    },
    [services],
  );

  const disconnect = useCallback(
    (connId: string) => {
      const s = sessionsRef.current[connId];
      if (!s) return;
      void api.disconnect(s.client.sessionId).catch(() => {});
      setSessions((all) => {
        const next = { ...all };
        delete next[connId];
        return next;
      });
      setTabs((all) => all.filter((t) => t.connId !== connId));
      setFocusConn((f) => (f === connId ? null : f));
      catalog.forget(connId);
    },
    [catalog],
  );

  async function saveConnection(c: Connection, password: string | null, andConnect: boolean, createFile: boolean, sshSecret: string | null) {
    try {
      if (!c.savePassword) await api.secretDelete(secretKey(c.id)).catch(() => {});
      else if (password !== null) await api.secretSet(secretKey(c.id), password);
      if (!tunnelOn(c) || !c.ssh?.savePassword || c.ssh.auth === "agent") await api.secretDelete(sshSecretKey(c.id)).catch(() => {});
      else if (sshSecret !== null) await api.secretSet(sshSecretKey(c.id), sshSecret);
    } catch (e) {
      services.toast({ appearance: "warning", title: t("The password wasn't saved"), description: errorText(e) });
    }
    setConnections((all) => (all.some((x) => x.id === c.id) ? all.map((x) => (x.id === c.id ? c : x)) : [...all, c]));
    setDialog(null);
    if (sessionsRef.current[c.id]) {
      disconnect(c.id);
      if (!andConnect) {
        services.toast({ appearance: "info", title: t("Disconnected"), description: t("Connect again to use the new settings.") });
        return;
      }
    }
    if (andConnect) await connect(c, { password: password ?? (c.savePassword ? null : ""), createFile, sshSecret });
  }

  async function importConnections(items: ImportedConnection[]) {
    setDialog(null);
    const taken = new Set(connections.map((c) => c.name.trim().toLowerCase()));
    const added = items.map((it) => ({ ...it, connection: { ...it.connection, name: uniqueName(it.connection.name, taken) } }));
    let unsaved = 0;
    for (const { connection: c, password, sshSecret } of added) {
      try {
        if (c.savePassword && password !== null) await api.secretSet(secretKey(c.id), password);
        if (tunnelOn(c) && c.ssh?.savePassword && sshSecret !== null) await api.secretSet(sshSecretKey(c.id), sshSecret);
      } catch {
        unsaved++;
      }
    }
    setConnections((all) => [...all, ...added.map((a) => a.connection)]);
    services.toast({
      appearance: unsaved ? "warning" : "success",
      title: added.length === 1 ? t("Imported 1 connection") : t("Imported {0} connections", added.length),
      description: unsaved ? t("{0} of their passwords couldn't be saved; you'll be asked for them.", unsaved) : undefined,
    });
  }

  async function deleteConnection(c: Connection) {
    const ok = await services.confirm({
      title: t("Delete {0}?", connectionLabel(c)),
      body: t("The saved connection and its password are removed. The database itself is not touched."),
      confirmLabel: t("Delete"),
      appearance: "danger",
    });
    if (!ok) return;
    disconnect(c.id);
    await api.secretDelete(secretKey(c.id)).catch(() => {});
    await api.secretDelete(sshSecretKey(c.id)).catch(() => {});
    setConnections((all) => all.filter((x) => x.id !== c.id));
  }

  // ----- Updates: checked at every start; a newer version is offered in a dialog -----
  const [offered, setOffered] = useState<Update | null>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void findUpdateQuietly().then((update) => {
        if (!update) return;
        if (settingsRef.current.updatePrompt) setOffered(update);
        else
          services.toast({
            appearance: "info",
            title: t("Atomiq Studio {0} is available", update.version),
            description: t("Install it from Settings › Updates."),
            actions: [{ label: t("Open Settings"), onClick: () => setDialog({ kind: "settings" }) }],
          });
      });
    }, 3000);
    return () => window.clearTimeout(timer);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ----- Database files opened from Explorer -----
  const openDatabaseFile = useCallback(
    async (path: string) => {
      let kind: "sqlite" | "duckdb";
      try {
        kind = await api.databaseKind(path);
      } catch (e) {
        services.toast({ appearance: "error", title: t("Couldn't open the file"), description: errorText(e) });
        return;
      }
      const { connection, isNew } = connectionForFile(connectionsRef.current, path, kind);
      if (isNew) setConnections((all) => [...all, connection]);
      await connect(connection);
    },
    [connect, services],
  );

  // The file this copy was started with, and those later launches hand over (single instance).
  useEffect(() => {
    void api
      .startupFile()
      .then((path) => (path ? openDatabaseFile(path) : undefined))
      .catch(() => {});
    const un = listen<string>("open-file", (e) => void openDatabaseFile(e.payload));
    return () => void un.then((f) => f()).catch(() => {});
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ----- Tabs -----
  const activeTab = tabs.find((t) => t.id === activeId) ?? null;
  const currentConnId = activeTab?.connId ?? (focusConn && sessions[focusConn] ? focusConn : null) ?? Object.keys(sessions)[0] ?? null;
  const currentSession = currentConnId ? (sessions[currentConnId] ?? null) : null;

  function openObject(connId: string, ref: ObjectRef, objectType: ObjectType, section: TableSection, where?: string) {
    const filter = where !== undefined ? { where, nonce: Date.now() } : undefined;
    // Read through the ref: palette and explorer callbacks can outlive the render they came from.
    const existing = tabsRef.current.find((t) => t.kind === "table" && t.connId === connId && sameRef(t.ref, ref));
    if (existing) {
      setTabs((all) => all.map((t) => (t.id === existing.id && t.kind === "table" ? { ...t, section, ...(filter ? { filter } : {}) } : t)));
      setActiveId(existing.id);
      return;
    }
    const tab: Tab = { id: newId(), kind: "table", connId, ref, objectType, section, filter };
    setTabs((all) => [...all, tab]);
    setActiveId(tab.id);
  }

  /** Reloads the tables of the schema a table is in, so the explorer and palette see changes. */
  function refreshObjects(connId: string, ref: ObjectRef) {
    const s = sessions[connId];
    if (!s) return;
    void catalog.loadObjects(connId, ref.database, s.dialect.hasSchemas ? ref.schema : null);
  }

  function openServer(connId?: string | null) {
    const id = connId ?? currentConnId;
    if (!id || !sessions[id]) {
      services.toast({ appearance: "info", title: t("Connect to a database first") });
      return;
    }
    const existing = tabsRef.current.find((t) => t.kind === "server" && t.connId === id);
    if (existing) {
      setActiveId(existing.id);
      return;
    }
    const tab: Tab = { id: newId(), kind: "server", connId: id, section: "databases" };
    setTabs((all) => [...all, tab]);
    setActiveId(tab.id);
  }

  /** The ER diagram of a schema (or database), reusing its tab when one is open. */
  function openDiagram(connId?: string | null, database?: string | null, schema?: string | null) {
    const id = connId ?? currentConnId;
    const s = id ? sessions[id] : null;
    if (!id || !s) {
      services.toast({ appearance: "info", title: t("Connect to a database first") });
      return;
    }
    const db = database ?? (s.dialect.hasDatabases ? s.info.database || s.connection.database : SQLITE_MAIN);
    if (!db) {
      services.toast({
        appearance: "info",
        title: t("Choose a database first"),
        description: t("Right-click a schema or database in the explorer and choose ER diagram."),
      });
      return;
    }
    const sc = s.dialect.hasSchemas ? (schema ?? s.dialect.defaultSchema ?? "public") : null;
    const existing = tabsRef.current.find((t) => t.kind === "diagram" && t.connId === id && t.database === db && t.schema === sc);
    if (existing) {
      setActiveId(existing.id);
      return;
    }
    const tab: Tab = { id: newId(), kind: "diagram", connId: id, database: db, schema: sc };
    setTabs((all) => [...all, tab]);
    setActiveId(tab.id);
  }

  /** A schema diff with this schema (or database) as the source; the target is picked in the tab. */
  function openSchemaDiff(connId?: string | null, database?: string | null, schema?: string | null) {
    const id = connId ?? currentConnId;
    const s = id ? sessions[id] : null;
    if (!id || !s) {
      services.toast({ appearance: "info", title: t("Connect to a database first") });
      return;
    }
    const db = database ?? (s.dialect.hasDatabases ? s.info.database || s.connection.database : SQLITE_MAIN);
    if (!db) {
      services.toast({
        appearance: "info",
        title: t("Choose a database first"),
        description: t("Right-click a schema or database in the explorer and choose Compare schema."),
      });
      return;
    }
    const sc = s.dialect.hasSchemas ? (schema ?? s.dialect.defaultSchema ?? "public") : null;
    const tab: Tab = { id: newId(), kind: "schema-diff", connId: id, database: db, schema: sc, target: null };
    setTabs((all) => [...all, tab]);
    setActiveId(tab.id);
  }

  /** A data compare with this table as the source, or an empty one to pick both tables in. */
  function openDataCompare(connId?: string | null, ref?: ObjectRef | null) {
    const id = connId ?? currentConnId;
    const s = id ? sessions[id] : null;
    if (!id || !s) {
      services.toast({ appearance: "info", title: t("Connect to a database first") });
      return;
    }
    const db = ref?.database ?? (s.dialect.hasDatabases ? s.info.database || s.connection.database : SQLITE_MAIN);
    const sc = s.dialect.hasSchemas ? (ref?.schema ?? s.dialect.defaultSchema ?? "public") : null;
    const tab: Tab = { id: newId(), kind: "data-compare", connId: id, database: db ?? "", schema: sc, table: ref?.name ?? "", target: null };
    setTabs((all) => [...all, tab]);
    setActiveId(tab.id);
  }

  function newTable(connId?: string | null, database?: string | null, schema?: string | null) {
    const id = connId ?? currentConnId;
    const s = id ? sessions[id] : null;
    if (!id || !s) {
      services.toast({ appearance: "info", title: t("Connect to a database first") });
      return;
    }
    const db = database ?? (s.dialect.hasDatabases ? s.info.database || s.connection.database : "main");
    if (!db) {
      services.toast({
        appearance: "info",
        title: t("Choose a database first"),
        description: t("Right-click a database in the explorer and choose New table."),
      });
      return;
    }
    const tab: Tab = {
      id: newId(),
      kind: "new-table",
      connId: id,
      database: db,
      schema: s.dialect.hasSchemas ? (schema ?? s.dialect.defaultSchema ?? "public") : null,
    };
    setTabs((all) => [...all, tab]);
    setActiveId(tab.id);
  }

  function newQuery(connId?: string | null, database?: string | null, sql = "", file?: { path: string }, title?: string) {
    const id = connId ?? currentConnId;
    if (!id || !sessions[id]) {
      services.toast({ appearance: "info", title: t("Connect to a database first") });
      return;
    }
    const s = sessions[id];
    const tab: Tab = {
      id: newId(),
      kind: "query",
      connId: id,
      title: file ? fileName(file.path) : (title ?? t("Query {0}", queryCounter.current++)),
      sql,
      database: database !== undefined ? database : s.dialect.hasDatabases ? s.info.database : null,
      ...(file ? { path: file.path, savedSql: sql } : {}),
    };
    setTabs((all) => [...all, tab]);
    setActiveId(tab.id);
  }

  async function openSqlFile() {
    if (!currentConnId) {
      services.toast({ appearance: "info", title: t("Connect to a database first") });
      return;
    }
    const path = await openDialog({ filters: SQL_FILTERS, multiple: false, directory: false });
    if (typeof path !== "string") return;
    const already = tabs.find((t) => t.kind === "query" && t.path === path);
    if (already) {
      setActiveId(already.id);
      return;
    }
    try {
      const text = await api.readTextFile(path);
      newQuery(currentConnId, undefined, text, { path });
    } catch (e) {
      services.toast({ appearance: "error", title: t("The file couldn't be opened"), description: errorText(e) });
    }
  }

  async function closeTab(id: string) {
    const tab = tabs.find((t) => t.id === id);
    if (!tab) return;
    if (isDirty(tab)) {
      const ok = await services.confirm({
        title: tab.kind === "query" ? t("Close {0} without saving?", tab.title) : t("Close this tab without saving?"),
        body: t("Your changes to this file will be lost."),
        confirmLabel: t("Close without saving"),
        appearance: "danger",
      });
      if (!ok) return;
    }
    if (tab.kind === "query") {
      const s = sessions[tab.connId];
      if (s) void api.release(s.client.sessionId, tab.id).catch(() => {});
    }
    const i = tabs.indexOf(tab);
    const rest = tabs.filter((t) => t.id !== id);
    setTabs((all) => all.filter((t) => t.id !== id));
    if (activeId === id) setActiveId(rest[Math.min(i, rest.length - 1)]?.id ?? null);
  }

  function patchTab(id: string, patch: Partial<Tab>) {
    setTabs((all) => all.map((t) => (t.id === id ? ({ ...t, ...patch } as Tab) : t)));
  }

  // ----- Shortcuts -----
  const shortcuts = useRef<(e: KeyboardEvent) => void>(() => {});
  shortcuts.current = (e: KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    // F1: the manual; Shift+F1: the keyboard shortcuts. Either one swaps for the other.
    if (e.key === "F1" && (!dialog || dialog.kind === "manual" || dialog.kind === "shortcuts")) {
      e.preventDefault();
      setPalette(null);
      setDialog({ kind: e.shiftKey ? "shortcuts" : "manual" });
      return;
    }
    if (!mod || dialog || palette) return;
    const key = e.key.toLowerCase();
    if (key === "t") newQuery();
    else if (key === "p" || key === "k") setPalette({ commands: e.shiftKey });
    else if (key === "o") void openSqlFile();
    else if (key === "w" && activeId) void closeTab(activeId);
    else if (key === "b") setPrefs((p) => ({ ...p, sidebarOpen: !p.sidebarOpen }));
    else if (key === "n") setDialog({ kind: "connection", conn: emptyConnection(), isNew: true });
    else if (key === ",") setDialog({ kind: "settings" });
    else if (key === "tab" && tabs.length > 1) {
      const i = tabs.findIndex((t) => t.id === activeId);
      setActiveId(tabs[(i + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length].id);
    } else return;
    e.preventDefault();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => shortcuts.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ----- Sidebar resizing -----
  function startResize(e: React.PointerEvent) {
    e.preventDefault();
    const startX = e.clientX;
    const startW = prefs.sidebarWidth;
    const move = (ev: PointerEvent) => setPrefs((p) => ({ ...p, sidebarWidth: clamp(startW + ev.clientX - startX, 200, 520) }));
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  }

  const activeKey = activeTab?.kind === "table" ? objectKey(activeTab.connId, activeTab.ref) : null;
  const hudDatabase =
    activeTab?.kind === "table" ? activeTab.ref.database : activeTab?.kind === "query" ? activeTab.database : (currentSession?.info.database ?? null);

  const editDialog = (c: Connection) => setDialog({ kind: "connection", conn: c, isNew: false });
  const newConnection = () => setDialog({ kind: "connection", conn: emptyConnection(), isNew: true });
  const openImport = () => setDialog({ kind: "import" });

  // ----- Command palette -----
  // Opening it loads each connection's tables, so they can be found without expanding the tree.
  useEffect(() => {
    if (!palette) return;
    for (const [connId, s] of Object.entries(sessions)) {
      if (!s.dialect.hasDatabases) {
        if (!catalog.objects[objectsKey(connId, "main", null)]) void catalog.loadObjects(connId, "main", null);
        continue;
      }
      const dbs = catalog.databases[connId];
      if (!dbs) {
        void catalog.loadDatabases(connId);
        continue;
      }
      if (dbs.status !== "ok") continue;
      if (s.dialect.hasSchemas) {
        // Postgres reaches other databases through other connections; search the one in use.
        const db = s.info.database || s.connection.database || "postgres";
        const schemas = catalog.schemas[schemasKey(connId, db)];
        if (!schemas) void catalog.loadSchemas(connId, db);
        else if (schemas.status === "ok")
          for (const sc of schemas.items.filter((x) => !x.isSystem).slice(0, 20))
            if (!catalog.objects[objectsKey(connId, db, sc.name)]) void catalog.loadObjects(connId, db, sc.name);
      } else {
        for (const db of dbs.items.filter((x) => !x.isSystem).slice(0, 30))
          if (!catalog.objects[objectsKey(connId, db.name, null)]) void catalog.loadObjects(connId, db.name, null);
      }
    }
  }, [palette, sessions, catalog]);

  const paletteItems = useMemo((): PaletteItem[] => {
    if (!palette) return [];
    const items: PaletteItem[] = [];
    for (const o of catalog.allObjects) {
      const s = sessions[o.connId];
      if (!s) continue;
      const where = [connectionLabel(s.connection), s.dialect.hasDatabases ? o.ref.database : null, o.ref.schema].filter(Boolean).join(" / ");
      const type = o.summary.type;
      items.push({
        id: `o:${o.connId}:${o.ref.database}:${o.ref.schema ?? ""}:${o.ref.name}`,
        label: o.ref.name,
        detail: where,
        group: "Tables",
        icon: type === "view" ? <Eye size={14} /> : <Table2 size={14} />,
        run: () => openObject(o.connId, o.ref, type, "data"),
      });
    }
    if (currentSession) {
      for (const sn of loadSnippets()) {
        items.push({
          id: `s:${sn.id}`,
          label: sn.name,
          detail: sn.sql.replace(/\s+/g, " ").slice(0, 80),
          group: "Snippets",
          icon: <Bookmark size={14} />,
          run: () => newQuery(currentSession.connection.id, undefined, sn.sql),
        });
      }
    }
    for (const c of connections) {
      const open = !!sessions[c.id];
      items.push({
        id: `c:${c.id}`,
        label: `${open ? t("Disconnect from") : t("Connect to")} ${connectionLabel(c)}`,
        group: "Connections",
        icon: open ? <Unplug size={14} /> : <EngineMark engine={c.engine} color={c.color} />,
        run: () => (open ? disconnect(c.id) : void connect(c)),
      });
    }
    const cmd = (id: string, label: string, icon: React.ReactNode, run: () => void, shortcut?: string): PaletteItem => ({
      id: `k:${id}`,
      label,
      icon,
      run,
      shortcut,
      group: "Commands",
    });
    if (currentSession) {
      items.push(cmd("query", t("New query"), <SquareTerminal size={14} />, () => newQuery(), "Ctrl+T"));
      items.push(cmd("open", t("Open SQL file…"), <FileCode2 size={14} />, () => void openSqlFile(), "Ctrl+O"));
      items.push(cmd("table", t("New table…"), <Table2 size={14} />, () => newTable()));
      items.push(cmd("server", t("Server overview"), <ServerIcon size={14} />, () => openServer()));
      items.push(cmd("diagram", t("ER diagram"), <Network size={14} />, () => openDiagram()));
      items.push(cmd("diff", t("Compare schema…"), <GitCompareArrows size={14} />, () => openSchemaDiff()));
      items.push(cmd("compare", t("Compare data…"), <Rows3 size={14} />, () => openDataCompare()));
    }
    items.push(cmd("conn", t("New connection…"), <Plus size={14} />, newConnection, "Ctrl+N"));
    items.push(cmd("import", t("Import connections…"), <FileInput size={14} />, openImport));
    items.push(
      cmd(
        "sidebar",
        prefs.sidebarOpen ? t("Hide explorer") : t("Show explorer"),
        <PanelLeft size={14} />,
        () => setPrefs((p) => ({ ...p, sidebarOpen: !p.sidebarOpen })),
        "Ctrl+B",
      ),
    );
    items.push(
      cmd("theme", theme === "dark" ? t("Switch to Porcelain (light)") : t("Switch to Graphite (dark)"), <Moon size={14} />, () =>
        setSettings((x) => ({ ...x, theme: theme === "dark" ? "light" : "dark" })),
      ),
    );
    items.push(cmd("settings", t("Settings"), <SettingsIcon size={14} />, () => setDialog({ kind: "settings" }), "Ctrl+,"));
    items.push(cmd("manual", t("Manual"), <BookOpen size={14} />, () => setDialog({ kind: "manual" }), "F1"));
    items.push(cmd("shortcuts", t("Keyboard shortcuts"), <Keyboard size={14} />, () => setDialog({ kind: "shortcuts" }), "Shift+F1"));
    if (activeId) items.push(cmd("close", t("Close tab"), <Plug size={14} />, () => void closeTab(activeId), "Ctrl+W"));
    return items;
    // Commands read the latest state when they run; the list follows what's shown.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [palette, catalog.allObjects, sessions, connections, prefs.sidebarOpen, theme, activeId, currentSession]);

  // What the title bar shows in the middle: the active tab and its connection.
  const titleConnection = activeTab ? connections.find((c) => c.id === activeTab.connId) : null;
  const titleLocation = activeTab
    ? [titleConnection ? connectionLabel(titleConnection) : null, tabTitle(activeTab)].filter(Boolean).join("  ·  ")
    : null;

  return (
    <div className="app">
      <TitleBar location={titleLocation} />
      <TopBar
        session={currentSession}
        database={hudDatabase}
        theme={theme}
        sidebarOpen={prefs.sidebarOpen}
        onToggleSidebar={() => setPrefs((p) => ({ ...p, sidebarOpen: !p.sidebarOpen }))}
        onToggleTheme={() => setSettings((s) => ({ ...s, theme: theme === "dark" ? "light" : "dark" }))}
        onSettings={() => setDialog({ kind: "settings" })}
        onManual={() => setDialog({ kind: "manual" })}
        onNewQuery={() => newQuery()}
      />
      <div className="workbench" style={{ gridTemplateColumns: prefs.sidebarOpen ? `${prefs.sidebarWidth}px 8px minmax(0, 1fr)` : "minmax(0, 1fr)" }}>
        {prefs.sidebarOpen && (
          <>
            <Explorer
              catalog={catalog}
              connections={connections}
              sessions={sessions}
              connecting={connecting}
              showSystemObjects={settings.showSystemObjects}
              activeKey={activeKey}
              onConnect={(c) => void connect(c)}
              onDisconnect={disconnect}
              onNewConnection={newConnection}
              onImportConnections={openImport}
              onEditConnection={editDialog}
              onSetGroup={(c, group) => setConnections((all) => all.map((x) => (x.id === c.id ? { ...x, group: group || undefined } : x)))}
              onDuplicateConnection={(c) =>
                setDialog({ kind: "connection", conn: { ...c, id: newId(), name: `${connectionLabel(c)} copy` }, isNew: true })
              }
              onDeleteConnection={(c) => void deleteConnection(c)}
              onOpenObject={openObject}
              onNewQuery={(connId, database, sql, title) => newQuery(connId, database, sql, undefined, title)}
              onNewTable={newTable}
              onServerOverview={openServer}
              onDiagram={(connId, database, schema) => openDiagram(connId, database, schema)}
              onCompare={(connId, database, schema) => openSchemaDiff(connId, database, schema)}
              onCompareData={(connId, ref) => openDataCompare(connId, ref)}
              onRenamed={(connId, from, to) =>
                setTabs((all) => all.map((t) => (t.kind === "table" && t.connId === connId && sameRef(t.ref, from) ? { ...t, ref: to } : t)))
              }
              onDropped={(connId, scope) => {
                const inside = (database: string, schema: string | null, name?: string) =>
                  database === scope.database &&
                  (scope.schema === undefined || schema === scope.schema) &&
                  (scope.name === undefined || name === scope.name);
                const gone = tabs.filter(
                  (t) =>
                    t.connId === connId &&
                    ((t.kind === "table" && inside(t.ref.database, t.ref.schema, t.ref.name)) ||
                      (t.kind === "new-table" && scope.name === undefined && inside(t.database, t.schema))),
                );
                if (!gone.length) return;
                const ids = new Set(gone.map((t) => t.id));
                setTabs((all) => all.filter((t) => !ids.has(t.id)));
                if (activeId && ids.has(activeId)) setActiveId(tabs.find((t) => !ids.has(t.id))?.id ?? null);
              }}
            />
            <div className="resizer" role="separator" aria-orientation="vertical" onPointerDown={startResize} />
          </>
        )}
        <main className="stage panel">
          {tabs.length > 0 && (
            <TabStrip
              tabs={tabs}
              activeId={activeId}
              connections={connections}
              onSelect={setActiveId}
              onClose={closeTab}
              onNewQuery={() => newQuery()}
              canQuery={!!currentSession}
            />
          )}
          <div className="stage-body">
            {tabs.map((tab) => {
              const s = sessions[tab.connId];
              const conn = connections.find((c) => c.id === tab.connId);
              return (
                <div key={tab.id} className="tab-page" hidden={tab.id !== activeId}>
                  {!s ? (
                    tab.id === activeId &&
                    conn && (
                      <div className="tab-offline">
                        <EngineMark engine={conn.engine} color={conn.color} size="large" />
                        <p className="tab-offline-title">{t("{0} isn't connected", connectionLabel(conn))}</p>
                        <p className="tab-offline-body">{t("This tab was open last time. Connect to pick up where you left off.")}</p>
                        <Button appearance="primary" iconBefore={Plug} loading={connecting.has(conn.id)} onClick={() => void connect(conn)}>
                          {t("Connect")}
                        </Button>
                      </div>
                    )
                  ) : tab.kind === "table" ? (
                    <TableView
                      tab={tab}
                      session={s}
                      pageSize={settings.pageSize}
                      onSection={(section) => patchTab(tab.id, { section })}
                      onOpenQuery={(sql, database) => newQuery(tab.connId, s.dialect.hasDatabases ? database : null, sql)}
                      onFollow={(ref, where) => openObject(tab.connId, ref, "table", "data", where)}
                      onStructureChanged={(ref) => {
                        if (!sameRef(ref, tab.ref)) patchTab(tab.id, { ref });
                        refreshObjects(tab.connId, ref);
                      }}
                    />
                  ) : tab.kind === "data-compare" ? (
                    <DataCompareView
                      tab={tab}
                      sessions={sessions}
                      connections={connections}
                      onChange={(patch) => patchTab(tab.id, patch)}
                      onOpenQuery={(connId, database, sql) => newQuery(connId, database, sql, undefined, t("Data sync"))}
                    />
                  ) : tab.kind === "schema-diff" ? (
                    <SchemaDiffView
                      tab={tab}
                      sessions={sessions}
                      connections={connections}
                      onChange={(patch) => patchTab(tab.id, patch)}
                      onOpenQuery={(connId, database, sql) => newQuery(connId, database, sql, undefined, t("Migration"))}
                    />
                  ) : tab.kind === "diagram" ? (
                    <ErdView tab={tab} session={s} onOpenTable={(ref) => openObject(tab.connId, ref, "table", "structure")} />
                  ) : tab.kind === "server" ? (
                    <ServerView
                      tab={tab}
                      session={s}
                      showSystemObjects={settings.showSystemObjects}
                      onSection={(section) => patchTab(tab.id, { section })}
                      onNewQuery={(database) => newQuery(tab.connId, s.dialect.hasDatabases ? database : null)}
                    />
                  ) : tab.kind === "new-table" ? (
                    <section className="table-view" aria-label={t("New table")}>
                      <header className="view-header">
                        <div className="view-title">
                          <h1 className="view-name">{t("New table")}</h1>
                          <span className="view-where">{[s.dialect.hasDatabases ? tab.database : null, tab.schema].filter(Boolean).join(" · ")}</span>
                        </div>
                      </header>
                      <Designer
                        session={s}
                        database={tab.database}
                        schema={tab.schema}
                        details={null}
                        readOnly={s.connection.readOnly}
                        onApplied={(name) => {
                          const ref = { database: tab.database, schema: tab.schema, name };
                          refreshObjects(tab.connId, ref);
                          setTabs((all) =>
                            all.map((t) =>
                              t.id === tab.id ? { id: t.id, kind: "table", connId: tab.connId, ref, objectType: "table", section: "structure" } : t,
                            ),
                          );
                        }}
                      />
                    </section>
                  ) : (
                    <Suspense
                      fallback={
                        <div className="view-loading">
                          <Spinner size={20} label={t("Loading the editor")} />
                        </div>
                      }
                    >
                      <QueryView
                        tab={tab}
                        session={s}
                        settings={settings}
                        onChange={(patch) => patchTab(tab.id, patch)}
                        onOpenFile={() => void openSqlFile()}
                        onNewTab={(sql, database) => newQuery(tab.connId, s.dialect.hasDatabases ? database : null, sql)}
                      />
                    </Suspense>
                  )}
                </div>
              );
            })}
            {!activeTab && (
              <Welcome
                connections={connections}
                sessions={sessions}
                connecting={connecting}
                onConnect={(c) => void connect(c)}
                onNewConnection={newConnection}
                onImportConnections={openImport}
                onNewQuery={(connId) => newQuery(connId)}
              />
            )}
          </div>
        </main>
      </div>

      {dialog?.kind === "connection" && (
        <ConnectionDialog
          initial={dialog.conn}
          isNew={dialog.isNew}
          onCancel={() => setDialog(null)}
          groups={groups}
          onSave={(c, password, andConnect, createFile, sshSecret) => void saveConnection(c, password, andConnect, createFile, sshSecret)}
        />
      )}
      {dialog?.kind === "import" && (
        <ConnectionImportDialog existing={connections} onCancel={() => setDialog(null)} onImport={(items) => void importConnections(items)} />
      )}
      {palette && <CommandPalette items={paletteItems} commands={palette.commands} onClose={() => setPalette(null)} />}
      {dialog?.kind === "settings" && (
        <SettingsDialog settings={settings} onChange={(patch) => setSettings((s) => ({ ...s, ...patch }))} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === "manual" && <ManualDialog onClose={() => setDialog(null)} />}
      {dialog?.kind === "shortcuts" && <ShortcutsDialog onClose={() => setDialog(null)} onManual={() => setDialog({ kind: "manual" })} />}
      {offered && !dialog && (
        <UpdateDialog update={offered} onQuiet={() => setSettings((s) => ({ ...s, updatePrompt: false }))} onClose={() => setOffered(null)} />
      )}
    </div>
  );
}

export default function App() {
  return (
    <ServicesProvider>
      <Workspace />
      <TooltipLayer />
    </ServicesProvider>
  );
}
