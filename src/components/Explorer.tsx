import { sampleQuery } from "../lib/dialects/common";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ChevronRight,
  Code2,
  Copy,
  Database,
  Eye,
  Folder,
  FolderOpen as FolderOpenIcon,
  FolderTree,
  ListTree,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Rows3,
  Search,
  SquareTerminal,
  Table2,
  Server as ServerIcon,
  Eraser,
  FolderPlus,
  PencilLine,
  Wrench,
  DatabaseZap,
  TableProperties as TablePlus,
  Trash2,
  Unplug,
  X,
  CopyPlus,
  FileInput,
  SquareFunction,
  Workflow,
  Zap,
  ListOrdered,
  Shapes,
  CalendarClock,
  Braces,
  Network,
  GitCompareArrows,
} from "lucide-react";
import { IconButton } from "./ui/Button";
import { Spinner } from "./ui/Feedback";
import { EngineMark } from "./EngineMark";
import { useServices } from "../app/services";
import { errorText } from "../lib/api";
import { objectsKey, schemasKey, SEP, type Catalog, type Load } from "../app/catalog";
import * as actions from "../app/objectActions";
import type { MenuItem } from "./ui/Menu";
import type { Connection, ObjectRef, ObjectType } from "../lib/types";
import { SCHEMA_ITEM_GROUPS, type SchemaItem, type SchemaItemKind } from "../lib/dialects/types";
import { connectionLabel, SQLITE_MAIN, type OpenSession, type TableSection } from "../lib/workspace";
import { formatBytes, formatCompact, formatCount } from "../lib/format";
import { loadCollapsedGroups, loadTree, saveCollapsedGroups, saveTree } from "../lib/storage";
import { cx } from "../lib/utils";
import { t } from "../lib/i18n";

interface Props {
  catalog: Catalog;
  connections: Connection[];
  sessions: Record<string, OpenSession>;
  connecting: Set<string>;
  showSystemObjects: boolean;
  activeKey: string | null;
  onConnect: (c: Connection) => void;
  onDisconnect: (connId: string) => void;
  onNewConnection: () => void;
  onImportConnections: () => void;
  onEditConnection: (c: Connection) => void;
  onDuplicateConnection: (c: Connection) => void;
  /** Put a connection in a group; empty to take it out. */
  onSetGroup: (c: Connection, group: string) => void;
  onDeleteConnection: (c: Connection) => void;
  onOpenObject: (connId: string, ref: ObjectRef, type: ObjectType, section: TableSection) => void;
  onNewQuery: (connId: string, database: string | null, sql?: string, title?: string) => void;
  onNewTable: (connId: string, database: string, schema: string | null) => void;
  onServerOverview: (connId: string) => void;
  onDiagram: (connId: string, database: string, schema: string | null) => void;
  onCompare: (connId: string, database: string, schema: string | null) => void;
  onCompareData: (connId: string, ref: ObjectRef) => void;
  /** A table or view was renamed here, so open tabs can follow it. */
  onRenamed: (connId: string, from: ObjectRef, to: ObjectRef) => void;
  /** Something was deleted; tabs on anything inside `scope` should close. */
  onDropped: (connId: string, scope: { database: string; schema?: string | null; name?: string }) => void;
}

interface Row {
  key: string;
  depth: number;
  label: string;
  icon: ReactNode;
  meta?: ReactNode;
  expandable: boolean;
  expanded: boolean;
  loading?: boolean;
  error?: string;
  muted?: boolean;
  onToggle?: () => void;
  onOpen?: () => void;
  onMenu?: (e: React.MouseEvent) => void;
}

export const ITEM_ICONS: Record<SchemaItemKind, ReactNode> = {
  function: <SquareFunction size={14} aria-hidden="true" />,
  procedure: <Workflow size={14} aria-hidden="true" />,
  macro: <Braces size={14} aria-hidden="true" />,
  trigger: <Zap size={14} aria-hidden="true" />,
  event: <CalendarClock size={14} aria-hidden="true" />,
  sequence: <ListOrdered size={14} aria-hidden="true" />,
  type: <Shapes size={14} aria-hidden="true" />,
};

/** Key of the object row, shared with the tab strip to highlight the open table. */
export function objectKey(connId: string, ref: ObjectRef): string {
  return ["o", connId, ref.database, ref.schema ?? "", ref.name].join(SEP);
}

export function Explorer(props: Props) {
  // Rows are memoised, so their handlers call through this to reach the latest callbacks.
  const live = useRef(props);
  live.current = props;
  const { connections, sessions, connecting, showSystemObjects, activeKey } = props;
  const services = useServices();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set(loadCollapsedGroups()));
  const toggleGroup = (name: string) =>
    setCollapsedGroups((all) => {
      const next = new Set(all);
      if (!next.delete(name)) next.add(name);
      saveCollapsedGroups([...next]);
      return next;
    });
  const [focus, setFocus] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLInputElement>(null);

  const { databases, schemas, objects, items: schemaItems, loadDatabases, loadSchemas, loadObjects } = props.catalog;


  // What was expanded last time, kept for connections that aren't open right now.
  const savedTree = useRef(new Set(loadTree()));

  // A new session opens its connection, its default database and schema.
  const seen = useRef(new Set<string>());
  useEffect(() => {
    for (const [connId, s] of Object.entries(sessions)) {
      if (seen.current.has(connId)) continue;
      seen.current.add(connId);
      const open = new Set<string>(["c" + SEP + connId]);
      if (!s.dialect.hasDatabases) {
        void loadObjects(connId, SQLITE_MAIN, null);
        open.add(["g", connId, SQLITE_MAIN, "", "table"].join(SEP));
      } else {
        void loadDatabases(connId);
        const db = s.info.database || s.connection.database;
        if (db) {
          open.add(["d", connId, db].join(SEP));
          if (s.dialect.hasSchemas) {
            void loadSchemas(connId, db);
            const schema = s.dialect.defaultSchema ?? "public";
            open.add(["s", connId, db, schema].join(SEP));
            void loadObjects(connId, db, schema);
            open.add(["g", connId, db, schema, "table"].join(SEP));
          } else {
            void loadObjects(connId, db, null);
            open.add(["g", connId, db, "", "table"].join(SEP));
          }
        }
      }
      // Then whatever was open last time, loading what it shows.
      for (const key of savedTree.current) {
        const [kind, id, db, schema] = key.split(SEP);
        if (id !== connId) continue;
        open.add(key);
        if (kind === "d" && db) {
          if (s.dialect.hasSchemas) void loadSchemas(connId, db);
          else void loadObjects(connId, db, null);
        } else if (kind === "s" && db && schema) void loadObjects(connId, db, schema);
      }
      setExpanded((all) => new Set([...all, ...open]));
    }
    // Closed sessions load fresh next time.
    for (const connId of [...seen.current]) {
      if (sessions[connId]) continue;
      seen.current.delete(connId);
      setExpanded((all) => new Set([...all].filter((k) => !k.split(SEP).includes(connId) || k === "c" + SEP + connId)));
    }
  }, [sessions, loadDatabases, loadObjects, loadSchemas]);

  // Remember what's expanded. Runs after the restore above, so a connection that just
  // opened gets its saved nodes back before they're replaced by what's on screen.
  useEffect(() => {
    const openIds = new Set(Object.keys(sessions));
    const kept = [...savedTree.current].filter((k) => !openIds.has(k.split(SEP)[1] ?? ""));
    const current = [...expanded].filter((k) => openIds.has(k.split(SEP)[1] ?? ""));
    savedTree.current = new Set([...kept, ...current]);
    saveTree([...savedTree.current]);
  }, [expanded, sessions]);

  function toggle(key: string, load?: () => void) {
    setExpanded((all) => {
      const next = new Set(all);
      if (next.has(key)) next.delete(key);
      else {
        next.add(key);
        load?.();
      }
      return next;
    });
  }

  // ----- Menus -----
  function objectMenu(e: React.MouseEvent, connId: string, ref: ObjectRef, type: ObjectType) {
    e.preventDefault();
    const s = sessions[connId];
    if (!s) return;
    const q = s.dialect.qualify(ref);
    services.openMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: t("Open data"), icon: Rows3, onSelect: () => live.current.onOpenObject(connId, ref, type, "data") },
        { label: t("Structure"), icon: ListTree, onSelect: () => live.current.onOpenObject(connId, ref, type, "structure") },
        { label: "DDL", icon: Code2, onSelect: () => live.current.onOpenObject(connId, ref, type, "ddl") },
        { type: "separator" },
        {
          label: type === "view" ? t("New query on this view") : t("New query on this table"),
          icon: SquareTerminal,
          onSelect: () => live.current.onNewQuery(connId, s.dialect.hasDatabases ? ref.database : null, sampleQuery(s.dialect, ref)),
        },
        { label: t("Compare data…"), icon: Rows3, onSelect: () => live.current.onCompareData(connId, ref) },
        { label: t("Copy name"), icon: Copy, onSelect: () => void navigator.clipboard.writeText(ref.name) },
        { label: t("Copy qualified name"), onSelect: () => void navigator.clipboard.writeText(q) },
        ...changeItems(connId, ref, type),
      ],
    });
  }

  /** Rename, copy, empty, delete and maintenance; hidden on read-only connections. */
  function changeItems(connId: string, ref: ObjectRef, type: ObjectType): MenuItem[] {
    const s = sessions[connId];
    if (!s || s.connection.readOnly) return [];
    const ctx = { session: s, services };
    const reload = () => void loadObjects(connId, ref.database, s.dialect.hasSchemas ? ref.schema : null);
    const items: MenuItem[] = [
      { type: "separator" },
      {
        label: t("Rename…"),
        icon: PencilLine,
        onSelect: async () => {
          const to = await actions.renameObject(ctx, ref, type);
          if (!to) return;
          reload();
          live.current.onRenamed(connId, ref, to);
        },
      },
    ];
    if (type === "table") {
      items.push(
        {
          label: t("Duplicate…"),
          icon: CopyPlus,
          onSelect: async () => (await actions.duplicateTable(ctx, ref, true)) && reload(),
        },
        {
          label: t("Copy structure only…"),
          onSelect: async () => (await actions.duplicateTable(ctx, ref, false)) && reload(),
        },
        {
          label: t("Empty table…"),
          icon: Eraser,
          danger: true,
          onSelect: async () => {
            if (await actions.emptyTable(ctx, ref)) reload();
          },
        },
      );
    }
    items.push({
      label: actions.DELETE_MENU[type],
      icon: Trash2,
      danger: true,
      onSelect: async () => {
        if (!(await actions.dropObject(ctx, ref, type))) return;
        reload();
        live.current.onDropped(connId, { database: ref.database, schema: ref.schema, name: ref.name });
      },
    });
    if (type === "table" && s.dialect.maintenance.length) {
      items.push({ type: "heading", label: t("Maintenance") });
      for (const job of s.dialect.maintenance) {
        items.push({ label: job.label, icon: Wrench, onSelect: () => void actions.runMaintenance(ctx, ref, job) });
      }
    }
    return items;
  }

  /** Opens a function, procedure, trigger… as SQL in a query tab, ready to change and run again. */
  async function openSchemaItem(connId: string, db: string, schema: string | null, item: SchemaItem) {
    const s = sessions[connId];
    if (!s?.dialect.schemaItemDdl) return;
    try {
      const sql = await s.dialect.schemaItemDdl(s.client, db, schema, item);
      live.current.onNewQuery(connId, s.dialect.hasDatabases ? db : null, sql, item.name);
    } catch (e) {
      services.toast({ appearance: "error", title: t("Couldn't read {0}", item.name), description: errorText(e) });
    }
  }

  function schemaItemMenu(e: React.MouseEvent, connId: string, db: string, schema: string | null, item: SchemaItem) {
    e.preventDefault();
    const s = sessions[connId];
    if (!s) return;
    const reload = () => void loadObjects(connId, db, schema);
    services.openMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        { label: t("Open definition"), icon: Code2, onSelect: () => void openSchemaItem(connId, db, schema, item) },
        { label: t("Copy name"), icon: Copy, onSelect: () => void navigator.clipboard.writeText(item.name) },
        ...(s.connection.readOnly || !s.dialect.dropSchemaItem
          ? []
          : ([
              { type: "separator" },
              {
                label: actions.DELETE_MENU[item.kind],
                icon: Trash2,
                danger: true,
                onSelect: async () => {
                  if (await actions.dropSchemaItem({ session: s, services }, db, schema, item)) reload();
                },
              },
            ] as MenuItem[])),
      ],
    });
  }

  function connectionMenu(e: React.MouseEvent, c: Connection) {
    e.preventDefault();
    const open = !!sessions[c.id];
    services.openMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        open
          ? { label: t("Disconnect"), icon: Unplug, onSelect: () => live.current.onDisconnect(c.id) }
          : { label: t("Connect"), icon: Plug, onSelect: () => live.current.onConnect(c) },
        {
          label: t("New query"),
          icon: SquareTerminal,
          shortcut: "Ctrl+T",
          disabled: !open,
          onSelect: () => live.current.onNewQuery(c.id, null),
        },
        { label: t("Server overview"), icon: ServerIcon, disabled: !open, onSelect: () => live.current.onServerOverview(c.id) },
        ...(open && !sessions[c.id]?.dialect.hasDatabases
          ? ([
              { label: t("ER diagram"), icon: Network, onSelect: () => live.current.onDiagram(c.id, SQLITE_MAIN, null) },
              { label: t("Compare schema…"), icon: GitCompareArrows, onSelect: () => live.current.onCompare(c.id, SQLITE_MAIN, null) },
            ] as MenuItem[])
          : []),
        {
          label: t("Refresh"),
          icon: RefreshCw,
          disabled: !open,
          onSelect: () => {
            const s = sessions[c.id];
            if (!s) return;
            if (s.dialect.hasDatabases) void loadDatabases(c.id);
            else void loadObjects(c.id, SQLITE_MAIN, null);
          },
        },
        ...(open && sessions[c.id]?.dialect.hasDatabases && !c.readOnly
          ? ([
              {
                label: sessions[c.id]?.dialect.family === "duckdb" ? t("Attach database file…") : t("New database…"),
                icon: DatabaseZap,
                onSelect: async () => {
                  const s = sessions[c.id];
                  if (s && (await actions.createDatabase({ session: s, services }))) void loadDatabases(c.id);
                },
              },
            ] as MenuItem[])
          : []),
        { type: "separator" },
        { label: t("Edit connection…"), icon: Pencil, onSelect: () => live.current.onEditConnection(c) },
        { label: t("Duplicate"), icon: CopyPlus, onSelect: () => live.current.onDuplicateConnection(c) },
        {
          label: c.group ? t("Move to group…") : t("Add to group…"),
          icon: Folder,
          onSelect: async () => {
            const group = await services.prompt({
              title: t("Group for {0}", connectionLabel(c)),
              label: t("Group"),
              initial: c.group ?? "",
              helper: t("Connections with the same group share a folder. Leave empty for none."),
              confirmLabel: t("Save"),
            });
            if (group !== null) live.current.onSetGroup(c, group.trim());
          },
        },
        { label: t("Delete"), icon: Trash2, danger: true, onSelect: () => live.current.onDeleteConnection(c) },
      ],
    });
  }

  // ----- Flattening the tree into rows -----
  const needle = filter.trim().toLowerCase();
  const rows = useMemo(() => {
    const out: Row[] = [];
    const statusRow = (key: string, depth: number, load: Load<unknown> | undefined, retry: () => void) => {
      if (!load || load.status === "loading") {
        out.push({ key: key + SEP + "loading", depth, label: t("Loading…"), icon: <Spinner size={14} />, expandable: false, expanded: false, muted: true });
        return true;
      }
      if (load.status === "error") {
        out.push({
          key: key + SEP + "error",
          depth,
          label: t("Couldn't load. Retry"),
          error: load.message,
          icon: <RefreshCw size={14} aria-hidden="true" />,
          expandable: false,
          expanded: false,
          onOpen: retry,
        });
        return true;
      }
      return false;
    };

    const pushObjects = (connId: string, db: string, schema: string | null, depth: number) => {
      const key = objectsKey(connId, db, schema);
      const load = objects[key];
      if (statusRow(key, depth, load, () => void loadObjects(connId, db, schema))) return;
      if (load?.status !== "ok") return;
      for (const type of ["table", "view"] as const) {
        const items = load.items.filter((o) => o.type === type && (!needle || o.name.toLowerCase().includes(needle)));
        if (items.length === 0 && (needle || type === "view")) continue;
        const gKey = ["g", connId, db, schema ?? "", type].join(SEP);
        const open = expanded.has(gKey) || !!needle;
        out.push({
          key: gKey,
          depth,
          label: type === "table" ? t("Tables") : t("Views"),
          icon: <FolderTree size={14} aria-hidden="true" />,
          meta: <span className="tree-count">{items.length}</span>,
          expandable: true,
          expanded: open,
          muted: true,
          onToggle: () => toggle(gKey),
          onMenu:
            type === "table"
              ? (e) => {
                  e.preventDefault();
                  services.openMenu({
                    x: e.clientX,
                    y: e.clientY,
                    items: [
                      { label: t("New table…"), icon: TablePlus, onSelect: () => live.current.onNewTable(connId, db, schema) },
                      { label: t("Refresh"), icon: RefreshCw, onSelect: () => void loadObjects(connId, db, schema) },
                    ],
                  });
                }
              : undefined,
        });
        if (!open) continue;
        for (const o of items) {
          const ref: ObjectRef = { database: db, schema, name: o.name };
          const oKey = objectKey(connId, ref);
          out.push({
            key: oKey,
            depth: depth + 1,
            label: o.name,
            icon: type === "table" ? <Table2 size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />,
            meta:
              o.rows != null ? (
                <span
                  className="tree-count"
                  data-tooltip={t("About {0} rows{1}", formatCount(o.rows), o.dataBytes != null ? ` · ${formatBytes(o.dataBytes + (o.indexBytes ?? 0))}` : "")}
                >
                  {formatCompact(o.rows)}
                </span>
              ) : undefined,
            expandable: false,
            expanded: false,
            onOpen: () => live.current.onOpenObject(connId, ref, type, "data"),
            onMenu: (e) => objectMenu(e, connId, ref, type),
          });
        }
      }
      pushSchemaItems(connId, db, schema, depth);
    };

    /** Functions, procedures, triggers, sequences, types, events: a group each, when there are any. */
    const pushSchemaItems = (connId: string, db: string, schema: string | null, depth: number) => {
      const load = schemaItems[objectsKey(connId, db, schema)];
      if (load?.status !== "ok") return;
      for (const group of SCHEMA_ITEM_GROUPS) {
        const list = load.items.filter((x) => x.kind === group.kind && (!needle || x.name.toLowerCase().includes(needle)));
        if (list.length === 0) continue;
        const gKey = ["g", connId, db, schema ?? "", group.kind].join(SEP);
        const open = expanded.has(gKey) || !!needle;
        out.push({
          key: gKey,
          depth,
          label: group.label,
          icon: <FolderTree size={14} aria-hidden="true" />,
          meta: <span className="tree-count">{list.length}</span>,
          expandable: true,
          expanded: open,
          muted: true,
          onToggle: () => toggle(gKey),
        });
        if (!open) continue;
        for (const item of list) {
          out.push({
            key: ["i", connId, db, schema ?? "", item.kind, item.id].join(SEP),
            depth: depth + 1,
            label: item.name,
            icon: ITEM_ICONS[item.kind],
            meta: item.detail ? (
              <span className="tree-detail" data-tooltip={item.detail}>
                {item.detail}
              </span>
            ) : undefined,
            expandable: false,
            expanded: false,
            onOpen: () => void openSchemaItem(connId, db, schema, item),
            onMenu: (e) => schemaItemMenu(e, connId, db, schema, item),
          });
        }
      }
    };

    // Groups first, alphabetically, then connections without one. A group folds away unless
    // the filter is looking inside it.
    const groupOf = (c: Connection) => c.group?.trim() ?? "";
    const ordered = [...connections].sort((x, y) => {
      const gx = groupOf(x);
      const gy = groupOf(y);
      if (!gx !== !gy) return gx ? -1 : 1;
      return gx.localeCompare(gy);
    });
    let currentGroup: string | null = null;
    for (const c of ordered) {
      const group = groupOf(c);
      const b = group ? 1 : 0;
      if (group && group !== currentGroup) {
        currentGroup = group;
        const gOpen = !collapsedGroups.has(group) || !!needle;
        const members = ordered.filter((x) => groupOf(x) === group);
        const live_ = members.filter((x) => sessions[x.id]).length;
        out.push({
          key: "g" + SEP + group,
          depth: 0,
          label: group,
          icon: gOpen ? <FolderOpenIcon size={16} /> : <Folder size={16} />,
          meta: <span className="tree-count">{live_ ? `${live_}/${members.length}` : members.length}</span>,
          expandable: true,
          expanded: gOpen,
          onToggle: () => toggleGroup(group),
          onOpen: () => toggleGroup(group),
        });
      }
      if (group && collapsedGroups.has(group) && !needle) continue;
      const s = sessions[c.id];
      const cKey = "c" + SEP + c.id;
      const open = !!s && expanded.has(cKey);
      const busy = connecting.has(c.id);
      out.push({
        key: cKey,
        depth: b,
        label: connectionLabel(c),
        icon: <EngineMark engine={c.engine} color={c.color} />,
        meta: busy ? (
          <Spinner size={12} label={t("Connecting")} />
        ) : s ? (
          <span className="tree-online" aria-label={t("Connected")} />
        ) : null,
        expandable: true,
        expanded: open,
        onToggle: () => (s ? toggle(cKey) : live.current.onConnect(c)),
        onOpen: () => (s ? toggle(cKey) : live.current.onConnect(c)),
        onMenu: (e) => connectionMenu(e, c),
      });
      if (!s || !open) continue;

      if (!s.dialect.hasDatabases) {
        pushObjects(c.id, SQLITE_MAIN, null, b + 1);
        continue;
      }
      const dbLoad = databases[c.id];
      if (statusRow(cKey, b + 1, dbLoad, () => void loadDatabases(c.id))) continue;
      if (dbLoad?.status !== "ok") continue;
      for (const db of dbLoad.items) {
        if (db.isSystem && !showSystemObjects) continue;
        const dKey = ["d", c.id, db.name].join(SEP);
        const dOpen = expanded.has(dKey);
        out.push({
          key: dKey,
          depth: b + 1,
          label: db.name,
          icon: <Database size={14} aria-hidden="true" />,
          expandable: true,
          expanded: dOpen,
          muted: db.isSystem,
          onToggle: () =>
            toggle(dKey, () => (s.dialect.hasSchemas ? void loadSchemas(c.id, db.name) : void loadObjects(c.id, db.name, null))),
          onMenu: (e) => {
            e.preventDefault();
            services.openMenu({
              x: e.clientX,
              y: e.clientY,
              items: [
                { label: t("New query here"), icon: SquareTerminal, onSelect: () => live.current.onNewQuery(c.id, db.name) },
                ...(s.dialect.hasSchemas
                  ? []
                  : [
                      { label: t("New table…"), icon: TablePlus, onSelect: () => live.current.onNewTable(c.id, db.name, null) },
                      { label: t("ER diagram"), icon: Network, onSelect: () => live.current.onDiagram(c.id, db.name, null) },
                      { label: t("Compare schema…"), icon: GitCompareArrows, onSelect: () => live.current.onCompare(c.id, db.name, null) },
                    ]),
                {
                  label: t("Refresh"),
                  icon: RefreshCw,
                  onSelect: () => (s.dialect.hasSchemas ? void loadSchemas(c.id, db.name) : void loadObjects(c.id, db.name, null)),
                },
                { label: t("Copy name"), icon: Copy, onSelect: () => void navigator.clipboard.writeText(db.name) },
                ...(c.readOnly
                  ? []
                  : ([
                      { type: "separator" },
                      ...(s.dialect.hasSchemas
                        ? [
                            {
                              label: t("New schema…"),
                              icon: FolderPlus,
                              onSelect: async () => {
                                if (await actions.createSchema({ session: s, services }, db.name)) void loadSchemas(c.id, db.name);
                              },
                            },
                          ]
                        : []),
                      {
                        label: sessions[c.id]?.dialect.family === "duckdb" ? t("Attach database file…") : t("New database…"),
                        icon: DatabaseZap,
                        onSelect: async () => {
                          if (await actions.createDatabase({ session: s, services })) void loadDatabases(c.id);
                        },
                      },
                      {
                        label: s.dialect.family === "duckdb" ? t("Detach database…") : t("Delete database…"),
                        icon: Trash2,
                        danger: true,
                        disabled: db.isSystem,
                        onSelect: async () => {
                          if (!(await actions.dropDatabase({ session: s, services }, db.name))) return;
                          void loadDatabases(c.id);
                          live.current.onDropped(c.id, { database: db.name });
                        },
                      },
                    ] as MenuItem[])),
              ],
            });
          },
        });
        if (!dOpen) continue;
        if (!s.dialect.hasSchemas) {
          pushObjects(c.id, db.name, null, b + 2);
          continue;
        }
        const sKey0 = schemasKey(c.id, db.name);
        const schemaLoad = schemas[sKey0];
        if (statusRow(dKey, b + 2, schemaLoad, () => void loadSchemas(c.id, db.name))) continue;
        if (schemaLoad?.status !== "ok") continue;
        for (const sc of schemaLoad.items) {
          if (sc.isSystem && !showSystemObjects) continue;
          const sKey = ["s", c.id, db.name, sc.name].join(SEP);
          const sOpen = expanded.has(sKey);
          out.push({
            key: sKey,
            depth: b + 2,
            label: sc.name,
            icon: <FolderTree size={14} aria-hidden="true" />,
            expandable: true,
            expanded: sOpen,
            muted: sc.isSystem,
            onToggle: () => toggle(sKey, () => void loadObjects(c.id, db.name, sc.name)),
            onMenu: (e) => {
              e.preventDefault();
              const load = objects[objectsKey(c.id, db.name, sc.name)];
              const count = load?.status === "ok" ? load.items.length : 0;
              services.openMenu({
                x: e.clientX,
                y: e.clientY,
                items: [
                  { label: t("New table…"), icon: TablePlus, disabled: c.readOnly, onSelect: () => live.current.onNewTable(c.id, db.name, sc.name) },
                  { label: t("ER diagram"), icon: Network, onSelect: () => live.current.onDiagram(c.id, db.name, sc.name) },
                  { label: t("Compare schema…"), icon: GitCompareArrows, onSelect: () => live.current.onCompare(c.id, db.name, sc.name) },
                  { label: t("Refresh"), icon: RefreshCw, onSelect: () => void loadObjects(c.id, db.name, sc.name) },
                  { label: t("Copy name"), icon: Copy, onSelect: () => void navigator.clipboard.writeText(sc.name) },
                  { type: "separator" },
                  {
                    label: t("Delete schema…"),
                    icon: Trash2,
                    danger: true,
                    disabled: c.readOnly || sc.isSystem,
                    onSelect: async () => {
                      if (!(await actions.dropSchema({ session: s, services }, db.name, sc.name, count))) return;
                      void loadSchemas(c.id, db.name);
                      live.current.onDropped(c.id, { database: db.name, schema: sc.name });
                    },
                  },
                ],
              });
            },
          });
          if (sOpen) pushObjects(c.id, db.name, sc.name, b + 3);
        }
      }
    }
    return out;
    // Menus and handlers read the latest props; rows only need to follow the data.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connections, sessions, connecting, expanded, databases, schemas, objects, schemaItems, needle, showSystemObjects, collapsedGroups]);

  const focusIndex = Math.min(focus, Math.max(0, rows.length - 1));

  function onKeyDown(e: React.KeyboardEvent) {
    const row = rows[focusIndex];
    const go = (i: number) => {
      e.preventDefault();
      const next = Math.max(0, Math.min(rows.length - 1, i));
      setFocus(next);
      listRef.current?.querySelector<HTMLElement>(`[data-index="${next}"]`)?.scrollIntoView({ block: "nearest" });
    };
    switch (e.key) {
      case "ArrowDown":
        return go(focusIndex + 1);
      case "ArrowUp":
        return go(focusIndex - 1);
      case "Home":
        return go(0);
      case "End":
        return go(rows.length - 1);
      case "ArrowRight":
        e.preventDefault();
        if (row?.expandable && !row.expanded) row.onToggle?.();
        else if (row?.expanded) go(focusIndex + 1);
        return;
      case "ArrowLeft": {
        e.preventDefault();
        if (row?.expandable && row.expanded) return row.onToggle?.();
        for (let i = focusIndex - 1; i >= 0; i--) if (rows[i].depth < (row?.depth ?? 0)) return go(i);
        return;
      }
      case "Enter":
        e.preventDefault();
        return (row?.onOpen ?? row?.onToggle)?.();
    }
  }

  return (
    <aside className="explorer panel" aria-label={t("Explorer")}>
      <div className="explorer-head">
        <h2 className="explorer-title">{t("Explorer")}</h2>
        <div className="explorer-actions">
          <IconButton icon={FileInput} label={t("Import connections")} spacing="compact" onClick={() => live.current.onImportConnections()} />
          <IconButton icon={Plus} label={t("New connection")} shortcut="Ctrl+N" spacing="compact" onClick={live.current.onNewConnection} />
        </div>
      </div>
      <div className="explorer-filter">
        <Search size={14} aria-hidden="true" />
        <input
          ref={filterRef}
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder={t("Filter tables")}
          aria-label={t("Filter tables")}
          spellCheck={false}
          onKeyDown={(e) => {
            if (e.key === "Escape") setFilter("");
            if (e.key === "ArrowDown") {
              e.preventDefault();
              listRef.current?.focus();
            }
          }}
        />
        {filter && <IconButton icon={X} label={t("Clear filter")} spacing="compact" onClick={() => setFilter("")} />}
      </div>
      <div ref={listRef} className="tree" role="tree" tabIndex={0} onKeyDown={onKeyDown} aria-label={t("Connections")}>
        {connections.length === 0 && (
          <div className="tree-empty">
            <p>{t("No connections yet.")}</p>
            <button type="button" className="link-button" onClick={live.current.onNewConnection}>
              {t("Add your first connection")}
            </button>
            <button type="button" className="link-button" onClick={() => live.current.onImportConnections()}>
              {t("Import from DBeaver, HeidiSQL or pgpass")}
            </button>
          </div>
        )}
        {rows.map((row, i) => (
          <div
            key={row.key}
            data-index={i}
            role="treeitem"
            aria-level={row.depth + 1}
            aria-expanded={row.expandable ? row.expanded : undefined}
            aria-selected={row.key === activeKey}
            className={cx(
              "tree-row",
              row.depth === 0 && "is-root",
              row.muted && "is-muted",
              row.key === activeKey && "is-active",
              i === focusIndex && "is-focused",
            )}
            style={{ paddingLeft: 8 + row.depth * 14 }}
            onClick={() => {
              setFocus(i);
              if (row.expandable) row.onToggle?.();
              else row.onOpen?.();
            }}
            onContextMenu={(e) => {
              setFocus(i);
              row.onMenu?.(e);
            }}
            data-tooltip={row.error}
          >
            <span className={cx("tree-chevron", row.expanded && "is-open", !row.expandable && "is-leaf")} aria-hidden="true">
              <ChevronRight size={12} />
            </span>
            <span className="tree-icon">{row.icon}</span>
            <span className="tree-label" data-tooltip={row.label} data-tooltip-overflow="">
              {row.label}
            </span>
            {row.meta}
          </div>
        ))}
      </div>
    </aside>
  );
}
