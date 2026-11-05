import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { ServicesProvider, useServices } from "./app/services";
import { TooltipLayer } from "./components/ui/Tooltip";
import { TopBar, TabStrip } from "./components/Chrome";
import { Explorer, objectKey } from "./components/Explorer";
import { ConnectionDialog } from "./components/ConnectionDialog";
import { SettingsDialog } from "./components/SettingsDialog";
import { TableView } from "./components/TableView";
import { QueryView } from "./components/QueryView";
import { Welcome } from "./components/Welcome";
import { api, errorText } from "./lib/api";
import { DbClient } from "./lib/client";
import { dialectFor } from "./lib/dialects";
import { ENGINES } from "./lib/engines";
import {
  emptyConnection,
  loadConnections,
  loadPrefs,
  loadSettings,
  newId,
  saveConnections,
  savePrefs,
  saveSettings,
} from "./lib/storage";
import { applyTheme, resolveTheme, watchSystemTheme, type Theme } from "./lib/theme";
import type { Connection, ObjectRef, ObjectType, Settings } from "./lib/types";
import {
  connectConfig,
  connectionLabel,
  sameRef,
  secretKey,
  type OpenSession,
  type Tab,
  type TableSection,
} from "./lib/workspace";
import { clamp, isEditableTarget } from "./lib/utils";

type Dialog = { kind: "connection"; conn: Connection; isNew: boolean } | { kind: "settings" } | null;

function Workspace() {
  const services = useServices();
  const [connections, setConnections] = useState<Connection[]>(loadConnections);
  const [sessions, setSessions] = useState<Record<string, OpenSession>>({});
  const [connecting, setConnecting] = useState<Set<string>>(new Set());
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [focusConn, setFocusConn] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings>(loadSettings);
  const [prefs, setPrefs] = useState(loadPrefs);
  const [theme, setTheme] = useState<Theme>(() => resolveTheme(loadSettings().theme));
  const [dialog, setDialog] = useState<Dialog>(null);
  const queryCounter = useRef(1);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;

  // ----- Persistence, theme and window -----
  useEffect(() => saveConnections(connections), [connections]);
  useEffect(() => saveSettings(settings), [settings]);
  useEffect(() => savePrefs(prefs), [prefs]);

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
    requestAnimationFrame(() => void getCurrentWebviewWindow().show().catch(() => {}));
    const closeAll = () => void api.disconnectAll().catch(() => {});
    window.addEventListener("beforeunload", closeAll);
    return () => window.removeEventListener("beforeunload", closeAll);
  }, []);

  // ----- Connections -----
  const connect = useCallback(
    async (c: Connection, opts: { password?: string | null; createFile?: boolean } = {}) => {
      if (sessionsRef.current[c.id]) {
        setFocusConn(c.id);
        return;
      }
      let password = opts.password ?? "";
      if (ENGINES[c.engine].network && opts.password == null) {
        if (c.savePassword) {
          password = (await api.secretGet(secretKey(c.id)).catch(() => null)) ?? "";
        } else {
          const typed = await services.prompt({
            title: `Connect to ${connectionLabel(c)}`,
            label: `Password for ${c.user || "this user"}`,
            password: true,
            confirmLabel: "Connect",
          });
          if (typed === null) return;
          password = typed;
        }
      }
      setConnecting((all) => new Set(all).add(c.id));
      try {
        const info = await api.connect(connectConfig(c, password, opts.createFile ?? false));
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
          title: `Couldn't connect to ${connectionLabel(c)}`,
          description: errorText(e),
          actions: [{ label: "Edit connection", onClick: () => setDialog({ kind: "connection", conn: c, isNew: false }) }],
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

  const disconnect = useCallback((connId: string) => {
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
  }, []);

  async function saveConnection(c: Connection, password: string | null, andConnect: boolean, createFile: boolean) {
    try {
      if (!c.savePassword) await api.secretDelete(secretKey(c.id)).catch(() => {});
      else if (password !== null) await api.secretSet(secretKey(c.id), password);
    } catch (e) {
      services.toast({ appearance: "warning", title: "The password wasn't saved", description: errorText(e) });
    }
    setConnections((all) => (all.some((x) => x.id === c.id) ? all.map((x) => (x.id === c.id ? c : x)) : [...all, c]));
    setDialog(null);
    if (sessionsRef.current[c.id]) {
      disconnect(c.id);
      if (!andConnect) {
        services.toast({ appearance: "info", title: "Disconnected", description: "Connect again to use the new settings." });
        return;
      }
    }
    if (andConnect) await connect(c, { password: password ?? (c.savePassword ? null : ""), createFile });
  }

  async function deleteConnection(c: Connection) {
    const ok = await services.confirm({
      title: `Delete ${connectionLabel(c)}?`,
      body: "The saved connection and its password are removed. The database itself is not touched.",
      confirmLabel: "Delete",
      appearance: "danger",
    });
    if (!ok) return;
    disconnect(c.id);
    await api.secretDelete(secretKey(c.id)).catch(() => {});
    setConnections((all) => all.filter((x) => x.id !== c.id));
  }

  // ----- Tabs -----
  const activeTab = tabs.find((t) => t.id === activeId) ?? null;
  const currentConnId = activeTab?.connId ?? (focusConn && sessions[focusConn] ? focusConn : null) ?? Object.keys(sessions)[0] ?? null;
  const currentSession = currentConnId ? (sessions[currentConnId] ?? null) : null;

  function openObject(connId: string, ref: ObjectRef, objectType: ObjectType, section: TableSection) {
    const existing = tabs.find((t) => t.kind === "table" && t.connId === connId && sameRef(t.ref, ref));
    if (existing) {
      setTabs((all) => all.map((t) => (t.id === existing.id && t.kind === "table" ? { ...t, section } : t)));
      setActiveId(existing.id);
      return;
    }
    const tab: Tab = { id: newId(), kind: "table", connId, ref, objectType, section };
    setTabs((all) => [...all, tab]);
    setActiveId(tab.id);
  }

  function newQuery(connId?: string | null, database?: string | null, sql = "") {
    const id = connId ?? currentConnId;
    if (!id || !sessions[id]) {
      services.toast({ appearance: "info", title: "Connect to a database first" });
      return;
    }
    const s = sessions[id];
    const tab: Tab = {
      id: newId(),
      kind: "query",
      connId: id,
      title: `Query ${queryCounter.current++}`,
      sql,
      database: database !== undefined ? database : s.dialect.hasDatabases ? s.info.database : null,
    };
    setTabs((all) => [...all, tab]);
    setActiveId(tab.id);
  }

  function closeTab(id: string) {
    const tab = tabs.find((t) => t.id === id);
    if (!tab) return;
    if (tab.kind === "query") {
      const s = sessions[tab.connId];
      if (s) void api.release(s.client.sessionId, tab.id).catch(() => {});
    }
    const i = tabs.indexOf(tab);
    const rest = tabs.filter((t) => t.id !== id);
    setTabs(rest);
    if (activeId === id) setActiveId(rest[Math.min(i, rest.length - 1)]?.id ?? null);
  }

  function patchTab(id: string, patch: Partial<Tab>) {
    setTabs((all) => all.map((t) => (t.id === id ? ({ ...t, ...patch } as Tab) : t)));
  }

  // ----- Shortcuts -----
  const shortcuts = useRef<(e: KeyboardEvent) => void>(() => {});
  shortcuts.current = (e: KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey;
    if (!mod || dialog) return;
    const key = e.key.toLowerCase();
    if (key === "t") newQuery();
    else if (key === "w" && activeId) closeTab(activeId);
    else if (key === "b") setPrefs((p) => ({ ...p, sidebarOpen: !p.sidebarOpen }));
    else if (key === "n" && !isEditableTarget(e.target)) setDialog({ kind: "connection", conn: emptyConnection(), isNew: true });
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

  return (
    <div className="app">
      <TopBar
        session={currentSession}
        database={hudDatabase}
        theme={theme}
        sidebarOpen={prefs.sidebarOpen}
        onToggleSidebar={() => setPrefs((p) => ({ ...p, sidebarOpen: !p.sidebarOpen }))}
        onToggleTheme={() => setSettings((s) => ({ ...s, theme: theme === "dark" ? "light" : "dark" }))}
        onSettings={() => setDialog({ kind: "settings" })}
        onNewQuery={() => newQuery()}
      />
      <div
        className="workbench"
        style={{ gridTemplateColumns: prefs.sidebarOpen ? `${prefs.sidebarWidth}px 8px minmax(0, 1fr)` : "minmax(0, 1fr)" }}
      >
        {prefs.sidebarOpen && (
          <>
            <Explorer
              connections={connections}
              sessions={sessions}
              connecting={connecting}
              showSystemObjects={settings.showSystemObjects}
              activeKey={activeKey}
              onConnect={(c) => void connect(c)}
              onDisconnect={disconnect}
              onNewConnection={() => setDialog({ kind: "connection", conn: emptyConnection(), isNew: true })}
              onEditConnection={editDialog}
              onDuplicateConnection={(c) =>
                setDialog({ kind: "connection", conn: { ...c, id: newId(), name: `${connectionLabel(c)} copy` }, isNew: true })
              }
              onDeleteConnection={(c) => void deleteConnection(c)}
              onOpenObject={openObject}
              onNewQuery={(connId, database, sql) => newQuery(connId, database, sql)}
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
              if (!s) return null;
              return (
                <div key={tab.id} className="tab-page" hidden={tab.id !== activeId}>
                  {tab.kind === "table" ? (
                    <TableView
                      tab={tab}
                      session={s}
                      pageSize={settings.pageSize}
                      onSection={(section) => patchTab(tab.id, { section })}
                      onOpenQuery={(sql, database) => newQuery(tab.connId, s.dialect.hasDatabases ? database : null, sql)}
                    />
                  ) : (
                    <QueryView tab={tab} session={s} settings={settings} onChange={(patch) => patchTab(tab.id, patch)} />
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
                onNewConnection={() => setDialog({ kind: "connection", conn: emptyConnection(), isNew: true })}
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
          onSave={(c, password, andConnect, createFile) => void saveConnection(c, password, andConnect, createFile)}
        />
      )}
      {dialog?.kind === "settings" && (
        <SettingsDialog
          settings={settings}
          onChange={(patch) => setSettings((s) => ({ ...s, ...patch }))}
          onClose={() => setDialog(null)}
        />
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
