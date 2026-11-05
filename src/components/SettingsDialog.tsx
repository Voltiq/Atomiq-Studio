import { Monitor, Moon, Sun } from "lucide-react";
import { Modal } from "./ui/Modal";
import { Button } from "./ui/Button";
import { Segmented, Select, Toggle } from "./ui/Field";
import type { Settings, ThemePreference } from "../lib/types";

interface Props {
  settings: Settings;
  onChange: (patch: Partial<Settings>) => void;
  onClose: () => void;
}

const PAGE_SIZES = ["50", "100", "250", "500", "1000"] as const;
const MAX_ROWS = ["500", "1000", "5000", "10000", "50000"] as const;
const FONT_SIZES = ["12", "13", "14", "15", "16"] as const;

export function SettingsDialog({ settings, onChange, onClose }: Props) {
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
      </div>
    </Modal>
  );
}
