import { FileInput, Plus, Plug } from "lucide-react";
import { Kbd, Spinner } from "./ui/Feedback";
import { EngineMark } from "./EngineMark";
import { ENGINES, displayUser } from "../lib/engines";
import type { Connection } from "../lib/types";
import { connectionLabel, type OpenSession } from "../lib/workspace";
import { MOD } from "../lib/utils";
import { t } from "../lib/i18n";

interface Props {
  connections: Connection[];
  sessions: Record<string, OpenSession>;
  connecting: Set<string>;
  onConnect: (c: Connection) => void;
  onNewConnection: () => void;
  onImportConnections: () => void;
  onNewQuery: (connId: string) => void;
}

function where(c: Connection): string {
  if (!ENGINES[c.engine].network) return c.file || t("No file chosen");
  const host = c.port && c.port !== ENGINES[c.engine].defaultPort ? `${c.host}:${c.port}` : c.host;
  return [displayUser(c) && `${displayUser(c)}@${host}`, c.database].filter(Boolean).join(" / ") || host;
}

export function Welcome({ connections, sessions, connecting, onConnect, onNewConnection, onImportConnections, onNewQuery }: Props) {
  const recent = [...connections].sort((a, b) => (b.lastUsed ?? 0) - (a.lastUsed ?? 0)).slice(0, 6);
  return (
    <div className="welcome">
      <div className="welcome-hero">
        <p className="eyebrow">Atomiq Studio</p>
        <h1 className="welcome-title">{t("Quiet chrome, loud data.")}</h1>
        <p className="welcome-sub">
          {t("MariaDB, MySQL, PostgreSQL, SQL Server, SQLite and DuckDB in one fast client. Every edit you make in a grid is staged, reviewed and committed in a single transaction — all of it, or none of it.")}
        </p>
      </div>

      <div className="welcome-grid">
        {recent.map((c) => {
          const open = !!sessions[c.id];
          return (
            <button key={c.id} type="button" className="conn-card" onClick={() => (open ? onNewQuery(c.id) : onConnect(c))}>
              <EngineMark engine={c.engine} color={c.color} size="large" />
              <span className="conn-card-text">
                <span className="conn-card-name">{connectionLabel(c)}</span>
                <span className="conn-card-where">{where(c)}</span>
              </span>
              <span className="conn-card-action">
                {connecting.has(c.id) ? <Spinner size={14} label={t("Connecting")} /> : open ? t("New query") : <Plug size={14} aria-label={t("Connect")} />}
              </span>
            </button>
          );
        })}
        <button type="button" className="conn-card is-new" onClick={onNewConnection}>
          <span className="conn-card-plus" aria-hidden="true">
            <Plus size={18} />
          </span>
          <span className="conn-card-text">
            <span className="conn-card-name">{t("New connection")}</span>
            <span className="conn-card-where">{t("Server, SQLite or DuckDB file")}</span>
          </span>
        </button>
        {connections.length === 0 && (
          <button type="button" className="conn-card is-new" onClick={onImportConnections}>
            <span className="conn-card-plus" aria-hidden="true">
              <FileInput size={18} />
            </span>
            <span className="conn-card-text">
              <span className="conn-card-name">{t("Import connections")}</span>
              <span className="conn-card-where">{t("From DBeaver, HeidiSQL or pgpass")}</span>
            </span>
          </button>
        )}
      </div>

      <dl className="shortcuts">
        <div>
          <dt>
            <Kbd>{MOD}</Kbd> <Kbd>Enter</Kbd>
          </dt>
          <dd>{t("Run statement")}</dd>
        </div>
        <div>
          <dt>
            <Kbd>{MOD}</Kbd> <Kbd>T</Kbd>
          </dt>
          <dd>{t("New query")}</dd>
        </div>
        <div>
          <dt>
            <Kbd>{MOD}</Kbd> <Kbd>S</Kbd>
          </dt>
          <dd>{t("Commit grid changes")}</dd>
        </div>
        <div>
          <dt>
            <Kbd>{MOD}</Kbd> <Kbd>B</Kbd>
          </dt>
          <dd>{t("Toggle explorer")}</dd>
        </div>
        <div>
          <dt>
            <Kbd>F1</Kbd>
          </dt>
          <dd>{t("Manual")}</dd>
        </div>
        <div>
          <dt>
            <Kbd>Shift</Kbd> <Kbd>F1</Kbd>
          </dt>
          <dd>{t("All shortcuts")}</dd>
        </div>
      </dl>
    </div>
  );
}
