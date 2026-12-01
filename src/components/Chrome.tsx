import {
  Eye,
  Lock,
  Moon,
  PanelLeft,
  Plus,
  Settings as SettingsIcon,
  BookOpen,
  ShieldCheck,
  SquareTerminal,
  Sun,
  Table2,
  Server as ServerIcon,
  Network,
  TableProperties as TablePlus,
  X,
  GitCompareArrows,
  Rows3,
} from "lucide-react";
import { IconButton } from "./ui/Button";
import { Lozenge } from "./ui/Feedback";
import { EngineMark } from "./EngineMark";
import { ENGINES, shortVersion } from "../lib/engines";
import { connectionLabel, isDirty, tabTitle, type OpenSession, type Tab } from "../lib/workspace";
import type { Connection } from "../lib/types";
import { cx, MOD } from "../lib/utils";
import { t } from "../lib/i18n";

// ---------------------------------------------------------------------------
// Top bar
// ---------------------------------------------------------------------------

export function TopBar({
  session,
  database,
  theme,
  sidebarOpen,
  onToggleSidebar,
  onToggleTheme,
  onSettings,
  onNewQuery,
  onManual,
}: {
  session: OpenSession | null;
  database: string | null;
  theme: "light" | "dark";
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  onToggleTheme: () => void;
  onSettings: () => void;
  onNewQuery: () => void;
  onManual: () => void;
}) {
  return (
    <header className="topbar">
      <div className="topbar-start">
        <IconButton
          icon={PanelLeft}
          label={sidebarOpen ? t("Hide explorer") : t("Show explorer")}
          shortcut={`${MOD}+B`}
          selected={sidebarOpen}
          onClick={onToggleSidebar}
        />
      </div>

      <div className="hud" aria-live="polite">
        {session ? (
          <>
            <EngineMark engine={session.connection.engine} color={session.connection.color} />
            <span className="hud-name">{connectionLabel(session.connection)}</span>
            <span className="hud-sep" aria-hidden="true" />
            <span className="hud-stat">
              {ENGINES[session.connection.engine].short} {shortVersion(session.info.serverVersion)}
            </span>
            {database && database !== "main" && (
              <>
                <span className="hud-sep" aria-hidden="true" />
                <span className="hud-db">{database}</span>
              </>
            )}
            {session.info.encrypted && <ShieldCheck size={14} className="hud-icon" aria-label={t("Encrypted")} />}
            {session.connection.readOnly && (
              <Lozenge appearance="warning" icon={Lock}>
                {t("read-only")}
              </Lozenge>
            )}
          </>
        ) : (
          <span className="hud-idle">{t("Not connected")}</span>
        )}
      </div>

      <div className="topbar-end">
        <IconButton icon={SquareTerminal} label={t("New query")} shortcut={`${MOD}+T`} disabled={!session} onClick={onNewQuery} />
        <IconButton icon={theme === "dark" ? Sun : Moon} label={theme === "dark" ? t("Light theme") : t("Dark theme")} onClick={onToggleTheme} />
        <IconButton icon={BookOpen} label={t("Manual")} shortcut="F1" onClick={onManual} />
        <IconButton icon={SettingsIcon} label={t("Settings")} shortcut={`${MOD}+,`} onClick={onSettings} />
      </div>
    </header>
  );
}

// ---------------------------------------------------------------------------
// Tabs
// ---------------------------------------------------------------------------

export function TabStrip({
  tabs,
  activeId,
  connections,
  onSelect,
  onClose,
  onNewQuery,
  canQuery,
}: {
  tabs: Tab[];
  activeId: string | null;
  connections: Connection[];
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onNewQuery: () => void;
  canQuery: boolean;
}) {
  const colorOf = (connId: string) => connections.find((c) => c.id === connId)?.color ?? "none";
  return (
    <div className="tabstrip" role="tablist" aria-label={t("Open tabs")}>
      {tabs.map((tab) => {
        const Icon =
          tab.kind === "query"
            ? SquareTerminal
            : tab.kind === "new-table"
              ? TablePlus
              : tab.kind === "server"
                ? ServerIcon
                : tab.kind === "diagram"
                  ? Network
                  : tab.kind === "schema-diff"
                    ? GitCompareArrows
                    : tab.kind === "data-compare"
                      ? Rows3
                      : tab.objectType === "view"
                        ? Eye
                        : Table2;
        const active = tab.id === activeId;
        return (
          <div
            key={tab.id}
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            className={cx("tab", active && "is-active")}
            onClick={() => onSelect(tab.id)}
            onAuxClick={(e) => e.button === 1 && onClose(tab.id)}
            onKeyDown={(e) => e.key === "Enter" && onSelect(tab.id)}
          >
            <span className={cx("tab-tag", `tag-${colorOf(tab.connId)}`)} aria-hidden="true" />
            <Icon size={14} className="tab-icon" aria-hidden="true" />
            <span className="tab-title">{tabTitle(tab)}</span>
            {isDirty(tab) && <span className="tab-dirty" aria-label={t("Unsaved changes")} />}
            <button
              type="button"
              className="tab-close"
              aria-label={t("Close {0}", tabTitle(tab))}
              onClick={(e) => {
                e.stopPropagation();
                onClose(tab.id);
              }}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>
        );
      })}
      {canQuery && <IconButton icon={Plus} label={t("New query")} shortcut={`${MOD}+T`} spacing="compact" onClick={onNewQuery} />}
    </div>
  );
}
