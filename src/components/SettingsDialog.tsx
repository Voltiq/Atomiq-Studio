import { useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { CloudDownload, Monitor, Moon, RefreshCw, Sun } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { Segmented, Select, Toggle } from "./ui/Field";
import type { Settings, ThemePreference } from "../lib/types";
import { errorText } from "../lib/api";
import { findUpdate, installUpdate, type Update } from "../lib/updates";
import { LANGUAGE_NAMES, LANGUAGES, language, systemLanguage, t } from "../lib/i18n";

interface Props {
  settings: Settings;
  onChange: (patch: Partial<Settings>) => void;
  onClose: () => void;
}

const PAGE_SIZES = ["50", "100", "250", "500", "1000"] as const;
const MAX_ROWS = ["500", "1000", "5000", "10000", "50000", "100000", "250000"] as const;
const FONT_SIZES = ["12", "13", "14", "15", "16"] as const;

export function SettingsDialog({ settings, onChange, onClose }: Props) {
  const [version, setVersion] = useState<string | null>(null);
  const [update, setUpdate] = useState<Update | null>(null);
  const [state, setState] = useState<"idle" | "checking" | "none" | "found" | "installing" | "failed">("idle");
  const [note, setNote] = useState<string | null>(null);

  useEffect(() => {
    getVersion().then(setVersion).catch(() => {});
  }, []);

  // The language is set when the app starts; a change shows once it starts again.
  const startLanguage = useRef(language());
  const chosenLanguage = settings.language === "system" ? systemLanguage() : settings.language;
  const restartNeeded = chosenLanguage !== startLanguage.current;
  // Reloading the window is enough: connections close and open tabs come back, as after a restart.
  const restart = () => window.location.reload();

  async function check() {
    setState("checking");
    setNote(null);
    try {
      const found = await findUpdate();
      setUpdate(found);
      setState(found ? "found" : "none");
    } catch (e) {
      setState("failed");
      setNote(t("Couldn't check: {0}", errorText(e)));
    }
  }

  async function install() {
    if (!update) return;
    setState("installing");
    try {
      await installUpdate(update, (f) => setNote(f == null ? t("Downloading…") : `Downloading… ${Math.round(f * 100)}%`));
    } catch (e) {
      setState("failed");
      setNote(t("Couldn't install: {0}", errorText(e)));
    }
  }

  return (
    <Modal
      title={t("Settings")}
      width="medium"
      onClose={onClose}
      footer={
        <Button appearance="primary" onClick={onClose}>
          {t("Done")}
        </Button>
      }
    >
      <div className="settings">
        <section className="settings-group">
          <h3 className="settings-title">{t("Appearance")}</h3>
          <Select<Settings["language"]>
            label={t("Language")}
            value={settings.language}
            options={[
              { value: "system", label: t("Match Windows ({0})", LANGUAGE_NAMES[systemLanguage()]) },
              ...LANGUAGES.map((l) => ({ value: l, label: LANGUAGE_NAMES[l] })),
            ]}
            onChange={(language) => onChange({ language })}
            helper={
              restartNeeded ? (
                <span className="settings-restart">
                  {t("Applies when Atomiq Studio starts again.")}
                  <Button spacing="compact" onClick={restart}>
                    {t("Restart now")}
                  </Button>
                </span>
              ) : undefined
            }
          />
          <Segmented<ThemePreference>
            label={t("Theme")}
            value={settings.theme}
            onChange={(theme) => onChange({ theme })}
            options={[
              { value: "system", label: t("System"), icon: Monitor },
              { value: "dark", label: "Graphite", icon: Moon },
              { value: "light", label: "Porcelain", icon: Sun },
            ]}
          />
          <Select
            label={t("Editor font size")}
            value={String(settings.editorFontSize) as (typeof FONT_SIZES)[number]}
            options={FONT_SIZES.map((v) => ({ value: v, label: t("{0} px", v) }))}
            onChange={(v) => onChange({ editorFontSize: Number(v) })}
          />
        </section>

        <section className="settings-group">
          <h3 className="settings-title">{t("Data")}</h3>
          <div className="settings-row">
            <Select
              label={t("Rows per page")}
              value={String(settings.pageSize) as (typeof PAGE_SIZES)[number]}
              options={PAGE_SIZES.map((v) => ({ value: v, label: Number(v).toLocaleString() }))}
              onChange={(v) => onChange({ pageSize: Number(v) })}
            />
            <Select
              label={t("Most rows a query returns")}
              value={String(settings.maxResultRows) as (typeof MAX_ROWS)[number]}
              options={MAX_ROWS.map((v) => ({ value: v, label: Number(v).toLocaleString() }))}
              onChange={(v) => onChange({ maxResultRows: Number(v) })}
            />
          </div>
          <Toggle
            checked={settings.showSystemObjects}
            onChange={(showSystemObjects) => onChange({ showSystemObjects })}
            label={t("Show system databases and schemas")}
            description={t("information_schema, pg_catalog, mysql and friends.")}
          />
        </section>

        <section className="settings-group">
          <h3 className="settings-title">SQL</h3>
          <Toggle
            checked={settings.uppercaseKeywords}
            onChange={(uppercaseKeywords) => onChange({ uppercaseKeywords })}
            label={t("Uppercase keywords")}
            description={t("Autocomplete and Format write SELECT, not select.")}
          />
        </section>

        <section className="settings-group">
          <h3 className="settings-title">{t("Updates")}</h3>
          <div className="settings-update">
            <span className="settings-update-text">
              <span className="settings-update-label">
                {state === "found" && update
                  ? t("Atomiq Studio {0} is available", update.version)
                  : state === "none"
                    ? t("Atomiq Studio is up to date")
                    : state === "installing"
                      ? t("Installing the update…")
                      : t("Atomiq Studio {0}", version ?? "").trim()}
              </span>
              <span className="settings-update-hint">
                {state === "found"
                  ? t("It installs on its own and Atomiq Studio starts again. Open tabs come back; connections are opened again when you use them.")
                  : (note ??
                    t("Checks for a new version at start. Updates come from the project's releases on GitHub, signed so only real ones install."))}
              </span>
            </span>
            {state === "found" ? (
              <Button spacing="compact" appearance="primary" iconBefore={CloudDownload} onClick={() => void install()}>
                {t("Install and restart")}
              </Button>
            ) : (
              <Button spacing="compact" iconBefore={RefreshCw} loading={state === "checking" || state === "installing"} onClick={() => void check()}>
                {t("Check now")}
              </Button>
            )}
          </div>
          <Toggle
            checked={settings.updatePrompt}
            onChange={(updatePrompt) => onChange({ updatePrompt })}
            label={t("Ask about updates at start")}
            description={t("When a newer version is out, Atomiq Studio asks whether to install it and shows what's new. Off, it only shows a short notice.")}
          />
        </section>
      </div>
    </Modal>
  );
}
