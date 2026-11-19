import { useCallback, useMemo, useRef, useState } from "react";
import { errorText } from "../lib/api";
import type { SchemaItem } from "../lib/dialects/types";
import type { DatabaseInfo, ObjectRef, SchemaInfo, TableSummary } from "../lib/types";
import type { OpenSession } from "../lib/workspace";
import { compareNames } from "../lib/utils";

/**
 * What each open connection holds: databases, schemas and their tables and
 * views, loaded on demand. Shared by the explorer, the command palette and
 * anything else that needs to know which objects exist.
 */

export type Load<T> = { status: "loading" } | { status: "ok"; items: T } | { status: "error"; message: string };

export const SEP = "\u0001";

export function schemasKey(connId: string, db: string): string {
  return connId + SEP + db;
}

export function objectsKey(connId: string, db: string, schema: string | null): string {
  return [connId, db, schema ?? ""].join(SEP);
}

export interface CatalogObject {
  connId: string;
  ref: ObjectRef;
  summary: TableSummary;
}

export interface Catalog {
  databases: Record<string, Load<DatabaseInfo[]>>;
  schemas: Record<string, Load<SchemaInfo[]>>;
  objects: Record<string, Load<TableSummary[]>>;
  /** Functions, procedures, triggers, sequences and types, by the same key as `objects`. */
  items: Record<string, Load<SchemaItem[]>>;
  loadDatabases: (connId: string) => Promise<void>;
  loadSchemas: (connId: string, db: string) => Promise<void>;
  loadObjects: (connId: string, db: string, schema: string | null) => Promise<void>;
  /** Drops everything known about a connection, e.g. when it closes. */
  forget: (connId: string) => void;
  /** Every table and view loaded so far. */
  allObjects: CatalogObject[];
}

const bySystemThenName = <T extends { isSystem: boolean; name: string }>(a: T, b: T) =>
  Number(a.isSystem) - Number(b.isSystem) || compareNames(a.name, b.name);

export function useCatalog(sessions: Record<string, OpenSession>): Catalog {
  const [databases, setDatabases] = useState<Record<string, Load<DatabaseInfo[]>>>({});
  const [schemas, setSchemas] = useState<Record<string, Load<SchemaInfo[]>>>({});
  const [objects, setObjects] = useState<Record<string, Load<TableSummary[]>>>({});
  const [items, setItems] = useState<Record<string, Load<SchemaItem[]>>>({});
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;

  const loadDatabases = useCallback(async (connId: string) => {
    const s = sessionsRef.current[connId];
    if (!s) return;
    setDatabases((all) => ({ ...all, [connId]: { status: "loading" } }));
    try {
      const items = await s.dialect.listDatabases(s.client, false);
      items.sort(bySystemThenName);
      setDatabases((all) => ({ ...all, [connId]: { status: "ok", items } }));
    } catch (e) {
      setDatabases((all) => ({ ...all, [connId]: { status: "error", message: errorText(e) } }));
    }
  }, []);

  const loadSchemas = useCallback(async (connId: string, db: string) => {
    const s = sessionsRef.current[connId];
    if (!s) return;
    const key = schemasKey(connId, db);
    setSchemas((all) => ({ ...all, [key]: { status: "loading" } }));
    try {
      const items = await s.dialect.listSchemas(s.client, db);
      items.sort(bySystemThenName);
      setSchemas((all) => ({ ...all, [key]: { status: "ok", items } }));
    } catch (e) {
      setSchemas((all) => ({ ...all, [key]: { status: "error", message: errorText(e) } }));
    }
  }, []);

  const loadObjects = useCallback(async (connId: string, db: string, schema: string | null) => {
    const s = sessionsRef.current[connId];
    if (!s) return;
    const key = objectsKey(connId, db, schema);
    setObjects((all) => ({ ...all, [key]: { status: "loading" } }));
    // The other objects load alongside; failing to read them doesn't hide the tables.
    if (s.dialect.listSchemaItems) {
      setItems((all) => ({ ...all, [key]: { status: "loading" } }));
      s.dialect
        .listSchemaItems(s.client, db, schema)
        .then((list) => setItems((all) => ({ ...all, [key]: { status: "ok", items: list } })))
        .catch((e) => setItems((all) => ({ ...all, [key]: { status: "error", message: errorText(e) } })));
    }
    try {
      // MySQL and Postgres estimate rows from their statistics; SQLite would have to count every table.
      const items = await s.dialect.listObjects(s.client, db, schema, s.dialect.family !== "sqlite");
      items.sort((a, b) => compareNames(a.name, b.name));
      setObjects((all) => ({ ...all, [key]: { status: "ok", items } }));
    } catch (e) {
      setObjects((all) => ({ ...all, [key]: { status: "error", message: errorText(e) } }));
    }
  }, []);

  const forget = useCallback((connId: string) => {
    const drop = <T,>(rec: Record<string, T>) =>
      Object.fromEntries(Object.entries(rec).filter(([k]) => k !== connId && !k.startsWith(connId + SEP)));
    setDatabases(drop);
    setSchemas(drop);
    setObjects(drop);
    setItems(drop);
  }, []);

  const allObjects = useMemo(() => {
    const out: CatalogObject[] = [];
    for (const [key, load] of Object.entries(objects)) {
      if (load.status !== "ok") continue;
      const [connId, db, schema] = key.split(SEP);
      for (const summary of load.items) {
        out.push({ connId, ref: { database: db, schema: schema || null, name: summary.name }, summary });
      }
    }
    return out;
  }, [objects]);

  return { databases, schemas, objects, items, loadDatabases, loadSchemas, loadObjects, forget, allObjects };
}
