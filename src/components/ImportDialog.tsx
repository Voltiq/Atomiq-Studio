import { useMemo, useState } from "react";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { FileUp, FlaskConical, Upload } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { ProgressBar } from "./ui/Feedback";
import { Select, Toggle } from "./ui/Field";
import { useServices } from "../app/services";
import { api, errorText } from "../lib/api";
import { DELIMITERS, detectDelimiter, parseCsv, type Delimiter } from "../lib/csv";
import { newId } from "../lib/storage";
import type { TableDetails } from "../lib/types";
import type { OpenSession } from "../lib/workspace";
import { fileName } from "../lib/workspace";
import { formatCount, plural } from "../lib/format";
import { beginSql } from "../lib/sql";
import { t } from "../lib/i18n";

interface Props {
  session: OpenSession;
  details: TableDetails;
  onClose: () => void;
  /** Rows were imported; reload the grid. */
  onImported: () => void;
}

const SKIP = "";
const ROWS_PER_INSERT = 200;
const STATEMENTS_PER_CALL = 10;

type Outcome = { ok: boolean; text: string; dryRun: boolean };

export function ImportDialog({ session, details, onClose, onImported }: Props) {
  const { client, dialect: d } = session;
  const services = useServices();
  const [path, setPath] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [delimiter, setDelimiter] = useState<Delimiter>(",");
  const [header, setHeader] = useState(true);
  const [emptyIsNull, setEmptyIsNull] = useState(true);
  const [mapping, setMapping] = useState<string[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);

  const all = useMemo(() => (text ? parseCsv(text, delimiter) : []), [text, delimiter]);
  const width = all.reduce((m, r) => Math.max(m, r.length), 0);
  const headings = header && all[0] ? all[0] : Array.from({ length: width }, (_, i) => t("Column {0}", i + 1));
  const rows = header ? all.slice(1) : all;
  const target = details.columns;

  function autoMap(heads: string[]) {
    const byName = new Map(target.map((c) => [c.name.toLowerCase().replace(/[\s_-]/g, ""), c.name]));
    setMapping(heads.map((h) => byName.get(h.trim().toLowerCase().replace(/[\s_-]/g, "")) ?? SKIP));
  }

  async function chooseFile() {
    const picked = await openDialog({
      multiple: false,
      directory: false,
      filters: [
        { name: "CSV, TSV", extensions: ["csv", "tsv", "txt"] },
        { name: t("All files"), extensions: ["*"] },
      ],
    });
    if (typeof picked !== "string") return;
    try {
      const content = await api.readTextFile(picked);
      const delim = picked.toLowerCase().endsWith(".tsv") ? "\t" : detectDelimiter(content);
      setPath(picked);
      setText(content);
      setDelimiter(delim);
      setOutcome(null);
      const parsed = parseCsv(content, delim);
      autoMap(header && parsed[0] ? parsed[0] : []);
    } catch (e) {
      services.toast({ appearance: "error", title: t("The file couldn't be read"), description: errorText(e) });
    }
  }

  const used = mapping.map((m, i) => ({ target: m, source: i })).filter((m) => m.target !== SKIP);
  const duplicates = used.filter((m, i) => used.findIndex((x) => x.target === m.target) !== i).map((m) => m.target);
  const typeOf = (name: string) => target.find((c) => c.name === name)?.type ?? "";

  function statements(): string[] {
    const cols = used.map((m) => d.quote(m.target)).join(", ");
    const table = d.qualify(details.ref);
    const out: string[] = [];
    for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
      const values = rows.slice(i, i + ROWS_PER_INSERT).map((r) => {
        const cells = used.map((m) => {
          const v = r[m.source] ?? "";
          return d.valueSql(emptyIsNull && v === "" ? null : v, typeOf(m.target));
        });
        return `(${cells.join(", ")})`;
      });
      out.push(`INSERT INTO ${table} (${cols}) VALUES ${values.join(", ")}`);
    }
    return out;
  }

  /** Every insert in one transaction on its own connection; a dry run always rolls back. */
  async function run(dryRun: boolean) {
    const batch = statements();
    const pin = `import-${newId()}`;
    const target = { database: details.ref.database, pin };
    const begin = beginSql(d.family);
    setOutcome(null);
    setProgress(0);
    try {
      const opened = await client.run([begin], target);
      if (opened.results[0]?.error) throw new Error(opened.results[0].error.message);
      for (let i = 0; i < batch.length; i += STATEMENTS_PER_CALL) {
        const res = await client.run(batch.slice(i, i + STATEMENTS_PER_CALL), target, { maxRows: 0 });
        const failed = res.results.find((r) => r.error);
        if (failed?.error) {
          const firstRow = (i + failed.index) * ROWS_PER_INSERT + (header ? 2 : 1);
          throw new Error(
            t("{0} (in the batch starting at line {1} of the file)", failed.error.message, formatCount(firstRow)),
          );
        }
        setProgress(Math.min(1, (i + STATEMENTS_PER_CALL) / batch.length));
      }
      const end = await client.run([dryRun ? "ROLLBACK" : "COMMIT"], target);
      if (end.results[0]?.error) throw new Error(end.results[0].error.message);
      setOutcome({
        ok: true,
        dryRun,
        text: dryRun
          ? t("All {0} would import. Nothing was changed.", plural(rows.length, "row"))
          : t("Imported {0} in one transaction.", plural(rows.length, "row")),
      });
      if (!dryRun) {
        onImported();
        services.toast({ appearance: "success", title: t("Imported {0}", plural(rows.length, "row")), description: details.ref.name });
      }
    } catch (e) {
      await client.run(["ROLLBACK"], target).catch(() => {});
      const message = errorText(e).replace(/[\s.]*$/, "");
      setOutcome({ ok: false, dryRun, text: t("{0}. Nothing was imported.", message) });
    } finally {
      await api.release(client.sessionId, pin).catch(() => {});
      setProgress(null);
    }
  }

  const busy = progress !== null;
  // Once rows are in, importing the same file again would add them twice.
  const imported = !!outcome?.ok && !outcome.dryRun;
  const ready = rows.length > 0 && used.length > 0 && duplicates.length === 0 && !imported;

  return (
    <Modal
      title={t("Import into {0}", details.ref.name)}
      titleIcon={<Upload size={16} aria-hidden="true" />}
      width="large"
      closeOnBlanket={false}
      onClose={() => !busy && onClose()}
      footer={
        <>
          <div className="modal-footer-start">
            {busy && <ProgressBar value={progress ?? 0} />}
          </div>
          <Button appearance="subtle" disabled={busy} onClick={onClose}>
            {outcome?.ok && !outcome.dryRun ? t("Done") : t("Cancel")}
          </Button>
          <Button iconBefore={FlaskConical} disabled={!ready || busy} onClick={() => void run(true)}>
            {t("Dry run")}
          </Button>
          <Button appearance="primary" disabled={!ready || busy} loading={busy} onClick={() => void run(false)}>
            {t("Import")}{" "}{rows.length ? formatCount(rows.length) : ""}{" "}{t("rows")}
          </Button>
        </>
      }
    >
      <div className="import">
        <div className="import-file">
          <Button iconBefore={FileUp} onClick={() => void chooseFile()} disabled={busy}>
            {path ? t("Choose another file…") : t("Choose a CSV file…")}
          </Button>
          {path && (
            <span className="import-path" data-tooltip={path}>
              {fileName(path)} · {plural(rows.length, "row")} · {plural(width, "column")}
            </span>
          )}
        </div>

        {path && (
          <>
            <div className="settings-row">
              <Select
                label={t("Separator")}
                value={delimiter}
                options={DELIMITERS}
                onChange={(v) => {
                  setDelimiter(v);
                  const parsed = parseCsv(text, v);
                  autoMap(header && parsed[0] ? parsed[0] : []);
                }}
              />
              <div className="import-toggles">
                <Toggle
                  checked={header}
                  onChange={(h) => {
                    setHeader(h);
                    autoMap(h && all[0] ? all[0] : []);
                  }}
                  label={t("First line has column names")}
                />
                <Toggle checked={emptyIsNull} onChange={setEmptyIsNull} label={t("Empty cells are NULL")} />
              </div>
            </div>

            <div className="import-table-wrap">
              <table className="struct-table import-table">
                <thead>
                  <tr>
                    {headings.slice(0, width).map((h, i) => (
                      <th key={i}>
                        <span className="import-heading">{h || t("Column {0}", i + 1)}</span>
                        <select
                          className="import-map"
                          aria-label={t("Import {0} into", h || `column ${i + 1}`)}
                          value={mapping[i] ?? SKIP}
                          onChange={(e) => setMapping((m) => Object.assign([...m], { [i]: e.target.value }))}
                        >
                          <option value={SKIP}>{t("Skip")}</option>
                          {target.map((c) => (
                            <option key={c.name} value={c.name}>
                              → {c.name}
                            </option>
                          ))}
                        </select>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.slice(0, 6).map((r, ri) => (
                    <tr key={ri}>
                      {Array.from({ length: width }, (_, ci) => (
                        <td key={ci} className={mapping[ci] ? "is-mono" : "is-mono is-muted"}>
                          {r[ci] === "" || r[ci] === undefined ? (emptyIsNull ? <i className="is-muted">NULL</i> : "") : r[ci]}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {duplicates.length > 0 && (
              <p className="field-message is-error">{t("Two file columns go into {0}. Choose one.", duplicates[0])}</p>
            )}
            {used.length === 0 && <p className="field-message is-error">{t("Choose at least one column to import.")}</p>}
            <p className="field-message">
              {t("Columns that are left out get their default. Everything runs in one transaction: if one row fails, none are imported. A dry run does the whole import and then rolls it back.")}
            </p>
          </>
        )}

        {outcome && (
          <div className={outcome.ok ? "import-outcome is-ok" : "inline-error conn-error"} role="status">
            {outcome.ok ? (
              <p>{outcome.text}</p>
            ) : (
              <>
                <p className="inline-error-title">{outcome.dryRun ? t("The dry run found a problem") : t("The import failed")}</p>
                <p className="inline-error-body">{outcome.text}</p>
              </>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
