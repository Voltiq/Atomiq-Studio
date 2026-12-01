import { t } from "../lib/i18n";
import { useEffect, useMemo, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { FileSearch, FolderOpen } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { Checkbox, Segmented, Toggle } from "./ui/Field";
import { Lozenge, SectionMessage, Spinner } from "./ui/Feedback";
import { EngineMark } from "./EngineMark";
import { api, errorText } from "../lib/api";
import {
  IMPORT_KINDS,
  parseSource,
  sameTarget,
  type ImportCandidate,
  type ImportKind,
  type ImportSource,
} from "../lib/connectionImport";
import { ENGINES, displayUser } from "../lib/engines";
import type { Connection } from "../lib/types";

export interface ImportedConnection {
  connection: Connection;
  password: string | null;
  sshSecret: string | null;
}

interface Props {
  existing: Connection[];
  onCancel: () => void;
  onImport: (items: ImportedConnection[]) => void;
}

type Loaded =
  | { status: "loading" }
  | { status: "none" }
  | { status: "error"; error: string; path?: string }
  | { status: "ready"; source: ImportSource; candidates: ImportCandidate[] };

const FILE_FILTERS: Record<ImportKind, { name: string; extensions: string[] }> = {
  dbeaver: { name: t("DBeaver data sources"), extensions: ["json"] },
  heidisql: { name: t("HeidiSQL settings"), extensions: ["txt"] },
  pgpass: { name: "pgpass", extensions: ["conf", "pgpass", "txt"] },
};

function where(c: Connection): string {
  if (!ENGINES[c.engine].network) return c.file || t("No file");
  const port = c.port && c.port !== ENGINES[c.engine].defaultPort ? `:${c.port}` : "";
  const db = c.database ? `/${c.database}` : "";
  const via = c.ssh?.enabled ? ` via ${c.ssh.host}` : "";
  return `${displayUser(c) ? `${displayUser(c)}@` : ""}${c.host}${port}${db}${via}`;
}

export function ConnectionImportDialog({ existing, onCancel, onImport }: Props) {
  const [kind, setKind] = useState<ImportKind>("dbeaver");
  const [loaded, setLoaded] = useState<Partial<Record<ImportKind, Loaded>>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [withPasswords, setWithPasswords] = useState(true);

  async function load(k: ImportKind, path: string | null) {
    setLoaded((m) => ({ ...m, [k]: { status: "loading" } }));
    let next: Loaded;
    try {
      const source = await api.importSource(k, path);
      if (!source) next = { status: "none" };
      else next = { status: "ready", source, candidates: parseSource(k, source) };
    } catch (e) {
      next = { status: "error", error: errorText(e), path: path ?? undefined };
    }
    setLoaded((m) => ({ ...m, [k]: next }));
    if (next.status === "ready") {
      // Everything new is ticked; what's already here or can't be opened isn't.
      const picks = next.candidates.filter((c) => !c.unsupported && !existing.some((e) => sameTarget(e, c.connection)));
      setSelected((s) => {
        const keep = [...s].filter((key) => !key.startsWith(`${k}:`));
        return new Set([...keep, ...picks.map((c) => c.key)]);
      });
    }
  }

  useEffect(() => {
    if (!loaded[kind]) void load(kind, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  async function chooseFile() {
    const path = await openDialog({
      filters: [FILE_FILTERS[kind], { name: t("All files"), extensions: ["*"] }],
      multiple: false,
      directory: false,
    });
    if (typeof path === "string") await load(kind, path);
  }

  const state = loaded[kind] ?? { status: "loading" };
  const candidates = state.status === "ready" ? state.candidates : [];
  const usable = candidates.filter((c) => !c.unsupported);
  const chosen = useMemo(
    () => Object.values(loaded).flatMap((l) => (l?.status === "ready" ? l.candidates.filter((c) => selected.has(c.key)) : [])),
    [loaded, selected],
  );
  const hereChosen = usable.filter((c) => selected.has(c.key)).length;
  const anyPasswords = chosen.some((c) => c.password || c.sshSecret);

  const toggle = (key: string, on: boolean) =>
    setSelected((s) => {
      const n = new Set(s);
      if (on) n.add(key);
      else n.delete(key);
      return n;
    });

  function submit() {
    onImport(
      chosen.map((c) => ({
        connection: withPasswords
          ? c.connection
          : { ...c.connection, savePassword: false, ssh: c.connection.ssh && { ...c.connection.ssh, savePassword: false } },
        password: withPasswords ? c.password : null,
        sshSecret: withPasswords ? c.sshSecret : null,
      })),
    );
  }

  const info = IMPORT_KINDS.find((k) => k.value === kind)!;

  return (
    <Modal
      title={t("Import connections")}
      width="large"
      onClose={onCancel}
      className="conn-import-dialog"
      footer={
        <>
          <div className="modal-footer-start">
            {anyPasswords && (
              <Toggle checked={withPasswords} onChange={setWithPasswords} label={t("Import saved passwords")} />
            )}
          </div>
          <Button appearance="subtle" onClick={onCancel}>
            {t("Cancel")}
          </Button>
          <Button appearance="primary" disabled={chosen.length === 0} onClick={submit}>
            {chosen.length === 1 ? t("Import 1 connection") : t("Import {0} connections", chosen.length)}
          </Button>
        </>
      }
    >
      <div className="conn-import">
        <div className="conn-import-head">
          <Segmented
            label={t("Import from")}
            value={kind}
            options={IMPORT_KINDS.map((k) => ({ value: k.value, label: k.label }))}
            onChange={setKind}
          />
          <Button iconBefore={FolderOpen} onClick={() => void chooseFile()}>
            {t("Choose file…")}
          </Button>
        </div>

        {state.status === "loading" && (
          <div className="conn-import-empty">
            <Spinner size={16} label={t("Looking for connections")} />
          </div>
        )}
        {state.status === "none" && (
          <div className="conn-import-empty">
            <FileSearch size={20} aria-hidden="true" />
            <p>
              {t("No {0} connections found on this PC. Looked for {1}.", info.label, info.where)}
            </p>
            {kind === "heidisql" && <p className="field-message">{t("In HeidiSQL, File › Export settings writes a file you can choose here.")}</p>}
          </div>
        )}
        {state.status === "error" && (
          <SectionMessage appearance="danger" title={state.path ? t("Couldn't read {0}", state.path) : t("Couldn't read {0}'s connections", info.label)}>
            {state.error}
          </SectionMessage>
        )}
        {state.status === "ready" && (
          <>
            <p className="field-message conn-import-path">
              {t("From")}{" "}<span className="is-mono">{state.source.path}</span>
            </p>
            {state.source.credentialsError && <SectionMessage appearance="warning">{state.source.credentialsError}</SectionMessage>}
            {candidates.length === 0 ? (
              <div className="conn-import-empty">
                <p>{t("There are no connections in it.")}</p>
              </div>
            ) : (
              <>
                <div className="conn-import-all">
                  <Checkbox
                    checked={hereChosen > 0 && hereChosen === usable.length}
                    indeterminate={hereChosen > 0 && hereChosen < usable.length}
                    disabled={usable.length === 0}
                    onChange={(on) => usable.forEach((c) => toggle(c.key, on))}
                    label={`${candidates.length} ${candidates.length === 1 ? "connection" : "connections"}`}
                  />
                </div>
                <ul className="conn-import-list">
                  {candidates.map((cand) => {
                    const c = cand.connection;
                    const dup = !cand.unsupported && existing.some((e) => sameTarget(e, c));
                    return (
                      <li key={cand.key} className={cand.unsupported ? "is-disabled" : undefined}>
                        <Checkbox
                          checked={selected.has(cand.key)}
                          disabled={!!cand.unsupported}
                          onChange={(on) => toggle(cand.key, on)}
                          label={
                            <span className="conn-import-row">
                              {!cand.unsupported && <EngineMark engine={c.engine} color={c.color} />}
                              <span className="conn-import-text">
                                <span className="conn-import-name">
                                  {c.name}
                                  {c.group && <span className="conn-import-group">{c.group}</span>}
                                </span>
                                <span className="conn-import-where is-mono">{cand.unsupported ? c.host : where(c)}</span>
                                {(cand.unsupported || cand.notes.length > 0) && (
                                  <span className="conn-import-notes">{cand.unsupported ?? cand.notes.join(" · ")}</span>
                                )}
                              </span>
                              <span className="conn-import-tags">
                                {dup && <Lozenge appearance="default">{t("Already added")}</Lozenge>}
                                {(cand.password || cand.sshSecret) && <Lozenge appearance="success">{t("Password")}</Lozenge>}
                                {c.readOnly && <Lozenge appearance="default">{t("Read-only")}</Lozenge>}
                              </span>
                            </span>
                          }
                        />
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
