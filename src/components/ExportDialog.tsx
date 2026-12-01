import { useState } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { Download } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { Segmented, Select, TextField, Toggle } from "./ui/Field";
import { useServices } from "../app/services";
import { api, errorText } from "../lib/api";
import { newId } from "../lib/storage";
import type { ExportFormat } from "../lib/types";
import type { OpenSession } from "../lib/workspace";
import { formatCount } from "../lib/format";
import { t } from "../lib/i18n";

export interface ExportSource {
  /** What's being exported, for the title: a table name or "query results". */
  label: string;
  /** Suggested file name without extension. */
  baseName: string;
  /** The rows to export. A table offers the whole table or just the filtered rows. */
  choices: { id: string; label: string; sql: string }[];
  database: string | null;
  /** Quoted table name for INSERT statements. */
  table: string;
}

interface Props {
  session: OpenSession;
  source: ExportSource;
  onClose: () => void;
}

const FORMATS: { value: ExportFormat; label: string }[] = [
  { value: "csv", label: "CSV" },
  { value: "tsv", label: "TSV" },
  { value: "json", label: "JSON" },
  { value: "sql", label: "SQL" },
];

const EXTENSIONS: Record<ExportFormat, string> = { csv: "csv", tsv: "tsv", json: "json", sql: "sql" };

export function ExportDialog({ session, source, onClose }: Props) {
  const services = useServices();
  const [format, setFormat] = useState<ExportFormat>("csv");
  const [choice, setChoice] = useState(source.choices[0].id);
  const [header, setHeader] = useState(true);
  const [excel, setExcel] = useState(false);
  const [nullText, setNullText] = useState("");
  const [rowsPerInsert, setRowsPerInsert] = useState("100");
  const [table, setTable] = useState(source.table);
  const [running, setRunning] = useState<string | null>(null);

  const delimited = format === "csv" || format === "tsv";

  async function run() {
    const ext = EXTENSIONS[format];
    const path = await saveDialog({
      defaultPath: `${source.baseName}.${ext}`,
      filters: [{ name: format.toUpperCase(), extensions: [ext] }],
    });
    if (typeof path !== "string") return;
    const sql = source.choices.find((c) => c.id === choice)?.sql ?? source.choices[0].sql;
    const queryId = newId();
    setRunning(queryId);
    try {
      const res = await api.exportQuery(
        session.client.sessionId,
        { database: source.database },
        sql,
        {
          format,
          path,
          header,
          bom: delimited && excel,
          nullText,
          table,
          rowsPerInsert: Math.max(1, Number(rowsPerInsert) || 100),
        },
        queryId,
      );
      onClose();
      services.toast({
        appearance: "success",
        title: t("Exported {0} rows", formatCount(res.rows)),
        description: res.path,
        actions: [{ label: t("Show in folder"), onClick: () => void revealItemInDir(res.path).catch(() => {}) }],
      });
    } catch (e) {
      services.toast({ appearance: "error", title: t("The export failed"), description: errorText(e) });
    } finally {
      setRunning(null);
    }
  }

  return (
    <Modal
      title={t("Export {0}", source.label)}
      titleIcon={<Download size={16} aria-hidden="true" />}
      width="medium"
      onClose={() => !running && onClose()}
      footer={
        <>
          {running && (
            <Button appearance="danger" onClick={() => void api.cancel(session.client.sessionId, running)}>
              {t("Stop")}
            </Button>
          )}
          <Button appearance="subtle" onClick={onClose} disabled={!!running}>
            {t("Cancel")}
          </Button>
          <Button appearance="primary" loading={!!running} onClick={() => void run()}>
            {t("Choose file and export")}
          </Button>
        </>
      }
    >
      <div className="settings">
        <Segmented label={t("Format")} value={format} options={FORMATS} onChange={setFormat} />
        {source.choices.length > 1 && (
          <Select label={t("Rows")} value={choice} options={source.choices.map((c) => ({ value: c.id, label: c.label }))} onChange={setChoice} />
        )}
        {delimited && (
          <>
            <Toggle checked={header} onChange={setHeader} label={t("Column names in the first line")} />
            <Toggle
              checked={excel}
              onChange={setExcel}
              label={t("For Excel")}
              description={t("Starts the file with a byte order mark, so Excel reads accents and symbols correctly.")}
            />
            <TextField label={t("Write NULL as")} value={nullText} placeholder={t("(empty)")} mono onChange={(e) => setNullText(e.target.value)} />
          </>
        )}
        {format === "sql" && (
          <div className="settings-row">
            <TextField label={t("Insert into")} value={table} mono onChange={(e) => setTable(e.target.value)} />
            <TextField
              label={t("Rows per INSERT")}
              value={rowsPerInsert}
              mono
              inputMode="numeric"
              onChange={(e) => setRowsPerInsert(e.target.value.replace(/\D/g, ""))}
            />
          </div>
        )}
        <p className="field-message">{t("Rows stream straight to the file, so even very large tables export without filling memory.")}</p>
      </div>
    </Modal>
  );
}
