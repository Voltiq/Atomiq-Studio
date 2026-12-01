import { t } from "./i18n";

/** Object kinds as small labels ("table", "view") in the language in use; anything else as the engine names it. */
const KIND_NAMES: Record<string, string> = {
  table: t("table"),
  view: t("view"),
  "materialized view": t("materialized view"),
  "foreign table": t("foreign table"),
  "system view": t("system view"),
  schema: t("schema"),
  procedure: t("procedure"),
  function: t("function"),
  "table function": t("table function"),
  sequence: t("sequence"),
  trigger: t("trigger"),
  event: t("event"),
  macro: t("macro"),
  type: t("type"),
};

export function kindName(kind: string): string {
  return KIND_NAMES[kind.toLowerCase()] ?? kind;
}
