import { useEffect, useState } from "react";
import { Select } from "./ui/Field";
import { connectionLabel, SQLITE_MAIN, type OpenSession } from "../lib/workspace";
import type { Connection, Family } from "../lib/types";
import { t } from "../lib/i18n";

export interface Place {
  connId: string;
  database: string;
  schema: string | null;
  /** With `table`: the table (or view) chosen. */
  table?: string;
}

/**
 * Picks a connection, database, schema and, when asked, a table, for comparing.
 * Only open connections are offered; `family` narrows them to one kind of server.
 */
export function PlacePicker({
  label,
  place,
  sessions,
  connections,
  family,
  table,
  onChange,
}: {
  label: string;
  place: Place | null;
  sessions: Record<string, OpenSession>;
  connections: Connection[];
  family?: Family | null;
  /** Also pick a table: "any" offers views too, "table" only tables. */
  table?: "any" | "table";
  onChange: (p: Place) => void;
}) {
  const open = connections.filter((c) => sessions[c.id] && (!family || sessions[c.id].dialect.family === family));
  const s = place ? sessions[place.connId] : undefined;
  const [databases, setDatabases] = useState<string[]>([]);
  const [schemas, setSchemas] = useState<string[]>([]);
  const [tables, setTables] = useState<string[]>([]);

  useEffect(() => {
    let live = true;
    setDatabases([]);
    if (!s || !s.dialect.hasDatabases) return;
    s.dialect
      .listDatabases(s.client, false)
      .then((list) => live && setDatabases(list.map((x) => x.name).filter((n) => !s.dialect.systemDatabases.includes(n))))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [s]);

  useEffect(() => {
    let live = true;
    setSchemas([]);
    if (!s || !place || !s.dialect.hasSchemas) return;
    s.dialect
      .listSchemas(s.client, place.database)
      .then((list) => live && setSchemas(list.map((x) => x.name)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [s, place?.database]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let live = true;
    setTables([]);
    if (!table || !s || !place) return;
    s.dialect
      .listObjects(s.client, place.database, place.schema, false)
      .then((list) => live && setTables(list.filter((o) => table === "any" || o.type === "table").map((o) => o.name)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [s, place?.database, place?.schema, table]); // eslint-disable-line react-hooks/exhaustive-deps

  const pickConnection = (connId: string) => {
    const t = sessions[connId];
    if (!t) return;
    const d = t.dialect;
    const database = d.hasDatabases ? t.info.database || t.connection.database || "" : SQLITE_MAIN;
    onChange({ connId, database, schema: d.hasSchemas ? (d.defaultSchema ?? "public") : null, ...(table ? { table: place?.table ?? "" } : {}) });
  };
  const withCurrent = (list: string[], v: string | null | undefined) => (v && !list.includes(v) ? [v, ...list] : list);

  return (
    <div className="diff-place" role="group" aria-label={label}>
      <span className="diff-place-label">{label}</span>
      <div className="diff-place-fields">
        <Select
          label={t("Connection")}
          value={place?.connId ?? ""}
          options={[...(place ? [] : [{ value: "", label: t("Choose…") }]), ...open.map((c) => ({ value: c.id, label: connectionLabel(c) }))]}
          onChange={pickConnection}
        />
        {s?.dialect.hasDatabases && place && (
          <Select
            label={t("Database")}
            value={place.database}
            options={withCurrent(databases, place.database).map((n) => ({ value: n, label: n }))}
            onChange={(database) =>
              onChange({
                ...place,
                database,
                schema: s.dialect.hasSchemas ? (s.dialect.defaultSchema ?? "public") : null,
                ...(table ? { table: "" } : {}),
              })
            }
          />
        )}
        {s?.dialect.hasSchemas && place && (
          <Select
            label={t("Schema")}
            value={place.schema ?? ""}
            options={withCurrent(schemas, place.schema).map((n) => ({ value: n, label: n }))}
            onChange={(schema) => onChange({ ...place, schema, ...(table ? { table: "" } : {}) })}
          />
        )}
        {table && place && (
          <Select
            label={t("Table")}
            value={place.table ?? ""}
            options={[
              ...(place.table ? [] : [{ value: "", label: t("Choose…") }]),
              ...withCurrent(tables, place.table).map((n) => ({ value: n, label: n })),
            ]}
            onChange={(name) => onChange({ ...place, table: name })}
          />
        )}
      </div>
    </div>
  );
}
