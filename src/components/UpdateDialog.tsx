import { useMemo, useState } from "react";
import { CloudDownload, TriangleAlert } from "lucide-react";
import { marked } from "marked";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { Checkbox } from "./ui/Field";
import { ProgressBar } from "./ui/Feedback";
import { errorText } from "../lib/api";
import { installUpdate, skipVersion, type Update } from "../lib/updates";
import { t } from "../lib/i18n";

/** The release notes as HTML: the changelog section the release was published with. */
export function releaseNotes(body: string | undefined): string {
  const text = (body ?? "").replace(/\r/g, "").trim();
  return text ? (marked.parse(text, { gfm: true, async: false }) as string) : "";
}

/** Asked at start when a newer version is out (Inq and Logiq Studio ask the same way). */
export function UpdateDialog({
  update,
  onQuiet,
  onClose,
}: {
  update: Update;
  /** The user ticked that the question shouldn't come at start any more. */
  onQuiet: () => void;
  onClose: () => void;
}) {
  const [quiet, setQuiet] = useState(false);
  const [installing, setInstalling] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const notes = useMemo(() => releaseNotes(update.body), [update.body]);

  const leave = (skip: boolean) => {
    if (skip) skipVersion(update.version);
    if (quiet) onQuiet();
    onClose();
  };

  const install = async () => {
    if (quiet) onQuiet();
    setInstalling(true);
    setProgress(null);
    setError(null);
    try {
      await installUpdate(update, setProgress);
    } catch (e) {
      setInstalling(false);
      setError(errorText(e));
    }
  };

  return (
    <Modal
      title={t("Atomiq Studio {0} is available", update.version)}
      titleIcon={<CloudDownload size={18} aria-hidden="true" />}
      width="medium"
      className="update-dialog"
      required={installing}
      closeOnBlanket={false}
      onClose={() => leave(false)}
      footer={
        <>
          <Button appearance="subtle" disabled={installing} onClick={() => leave(true)}>
            {t("Skip this version")}
          </Button>
          <Button disabled={installing} onClick={() => leave(false)}>
            {t("Later")}
          </Button>
          <Button appearance="primary" iconBefore={CloudDownload} loading={installing} onClick={() => void install()} data-autofocus>
            {t("Update now")}
          </Button>
        </>
      }
    >
      <p className="update-intro">
        {t("You have version {0}. The update downloads, installs on its own, and Atomiq Studio starts again. Open tabs come back; connections open again when you use them.", update.currentVersion)}
      </p>
      <p className="update-warning">
        <TriangleAlert size={15} aria-hidden="true" />
        {t("Save table edits first: changes you haven't saved to the database are lost when the app restarts.")}
      </p>
      {notes && <div className="update-notes manual-text" tabIndex={0} aria-label={t("What's new")} dangerouslySetInnerHTML={{ __html: notes }} />}
      {installing ? (
        <div className="update-progress">
          <ProgressBar value={progress ?? 0} indeterminate={progress == null} label={t("Downloading the update")} />
          <span>{progress == null ? t("Downloading…") : t("Downloading… {0}%", Math.round(progress * 100))}</span>
        </div>
      ) : (
        <Checkbox checked={quiet} onChange={setQuiet} label={t("Don't ask at start")} />
      )}
      {error && (
        <p className="update-warning" role="alert">
          <TriangleAlert size={15} aria-hidden="true" />
          {t("Couldn't install the update: {0}", error)}
        </p>
      )}
    </Modal>
  );
}
