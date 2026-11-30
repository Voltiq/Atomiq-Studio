import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { CloudDownload, Monitor, Moon, RefreshCw, Sun } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { Segmented, Select, Toggle } from "./ui/Field";
import type { Settings, ThemePreference } from "../lib/types";
import { errorText } from "../lib/api";
import { findUpdate, installUpdate, type Update } from "../lib/updates";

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

  async function check() {
    setState("checking");
    setNote(null);
    try {
      const found = await findUpdate();
      setUpdate(found);
      setState(found ? "found" : "none");
    } catch (e) {
      setState("failed");
      setNote(`Couldn't check: ${errorText(e)}`);
    }
  }

  async function install() {
    if (!update) return;
    setState("installing");
    try {
      await installUpdate(update, (f) => setNote(f == null ? "Downloading…" : `Downloading… ${Math.round(f * 100)}%`));
    } catch (e) {
      setState("failed");
      setNote(`Couldn't install: ${errorText(e)}`);
    }
  }

  return (
    <Modal
      title="Settings"
      width="medium"
      onClose={onClose}
      footer={
        <Button appearance="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <div className="settings">
        <section className="settings-group">
          <h3 className="settings-title">Appearance</h3>
          <Segmented<ThemePreference>
            label="Theme"
            value={settings.theme}
            onChange={(theme) => onChange({ theme })}
            options={[
              { value: "system", label: "System", icon: Monitor },
              { value: "dark", label: "Graphite", icon: Moon },
              { value: "light", label: "Porcelain", icon: Sun },
            ]}
          />
          <Select
            label="Editor font size"
            value={String(settings.editorFontSize) as (typeof FONT_SIZES)[number]}
            options={FONT_SIZES.map((v) => ({ value: v, label: `${v} px` }))}
            onChange={(v) => onChange({ editorFontSize: Number(v) })}
          />
        </section>

        <section className="settings-group">
          <h3 className="settings-title">Data</h3>
          <div className="settings-row">
            <Select
              label="Rows per page"
              value={String(settings.pageSize) as (typeof PAGE_SIZES)[number]}
              options={PAGE_SIZES.map((v) => ({ value: v, label: Number(v).toLocaleString() }))}
              onChange={(v) => onChange({ pageSize: Number(v) })}
            />
            <Select
              label="Most rows a query returns"
              value={String(settings.maxResultRows) as (typeof MAX_ROWS)[number]}
              options={MAX_ROWS.map((v) => ({ value: v, label: Number(v).toLocaleString() }))}
              onChange={(v) => onChange({ maxResultRows: Number(v) })}
            />
          </div>
          <Toggle
            checked={settings.showSystemObjects}
            onChange={(showSystemObjects) => onChange({ showSystemObjects })}
            label="Show system databases and schemas"
            description="information_schema, pg_catalog, mysql and friends."
          />
        </section>

        <section className="settings-group">
          <h3 className="settings-title">SQL</h3>
          <Toggle
            checked={settings.uppercaseKeywords}
            onChange={(uppercaseKeywords) => onChange({ uppercaseKeywords })}
            label="Uppercase keywords"
            description="Autocomplete and Format write SELECT, not select."
          />
        </section>

        <section className="settings-group">
          <h3 className="settings-title">Updates</h3>
          <div className="settings-update">
            <span className="settings-update-text">
              <span className="settings-update-label">
                {state === "found" && update
                  ? `Atomiq Studio ${update.version} is available`
                  : state === "none"
                    ? "Atomiq Studio is up to date"
                    : state === "installing"
                      ? "Installing the update…"
                      : `Atomiq Studio ${version ?? ""}`.trim()}
              </span>
              <span className="settings-update-hint">
                {state === "found"
                  ? "It installs on its own and Atomiq Studio starts again. Open tabs come back; connections are opened again when you use them."
                  : (note ??
                    "Checks for a new version at start. Updates come from the project's releases on GitHub, signed so only real ones install.")}
              </span>
            </span>
            {state === "found" ? (
              <Button spacing="compact" appearance="primary" iconBefore={CloudDownload} onClick={() => void install()}>
                Install and restart
              </Button>
            ) : (
              <Button spacing="compact" iconBefore={RefreshCw} loading={state === "checking" || state === "installing"} onClick={() => void check()}>
                Check now
              </Button>
            )}
          </div>
          <Toggle
            checked={settings.updatePrompt}
            onChange={(updatePrompt) => onChange({ updatePrompt })}
            label="Ask about updates at start"
            description="When a newer version is out, Atomiq Studio asks whether to install it and shows what's new. Off, it only shows a short notice."
          />
        </section>
      </div>
    </Modal>
  );
}
