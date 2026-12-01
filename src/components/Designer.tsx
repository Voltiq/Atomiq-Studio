import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CircleAlert,
  KeyRound,
  Link2,
  ListTree,
  Plus,
  RotateCcw,
  Trash2,
  Undo2,
  Zap,
} from "lucide-react";
import { Button, IconButton } from "./ui/Button";
import { Lozenge } from "./ui/Feedback";
import { Modal } from "./ui/Modal";
import { useServices } from "../app/services";
import { api, errorText } from "../lib/api";
import { SqlFailure } from "../lib/client";
import { designFromDetails, emptyDesign, newColumn, newKey, validateDesign } from "../lib/dialects/common";
import type {
  ColumnDesign,
  DefaultValue,
  ForeignKeyDesign,
  IndexDesign,
  Plan,
  TableDesign,
} from "../lib/dialects/types";
import type { IndexKind, ObjectRef, ReferentialAction, RunResponse, TableDetails } from "../lib/types";
import type { OpenSession } from "../lib/workspace";
import { newId } from "../lib/storage";
import { plural } from "../lib/format";
import { cx, MOD } from "../lib/utils";
import { t } from "../lib/i18n";

interface Props {
  session: OpenSession;
  /** Where the table lives (or will). */
  database: string;
  schema: string | null;
  /** The table as it is; null when creating one. */
  details: TableDetails | null;
  readOnly: boolean;
  /** The changes ran; `name` is the table's name now. */
  onApplied: (name: string) => void;
}

/** A row of the designer. Removed rows of existing objects stay until applied, so they can be undone. */
interface Row<T> {
  item: T;
  removed: boolean;
}

const INDEX_LABELS: Record<IndexKind, string> = {
  index: t("Index"),
  unique: t("Unique"),
  fulltext: t("Full text"),
  spatial: t("Spatial"),
};

const DEFAULT_KINDS: { value: DefaultValue["kind"]; label: string }[] = [
  { value: "none", label: t("No default") },
  { value: "null", label: "NULL" },
  { value: "value", label: t("Value") },
  { value: "expression", label: t("Expression") },
];

function defaultText(d: DefaultValue): string {
  return d.kind === "value" ? d.value : d.kind === "expression" ? d.sql : "";
}

/** Runs a plan on a connection of its own: setup, the statements (in one transaction where the engine allows), cleanup. */
export async function runPlan(session: OpenSession, plan: Plan, database: string | null) {
  const pin = `designer-${newId()}`;
  const target = { database, pin };
  const expectOk = async (res: Promise<RunResponse>, shown: string[]) => {
    const out = await res;
    const failed = out.results.find((r) => r.error);
    if (failed?.error) throw new SqlFailure(failed.error, shown[failed.index] ?? "", failed.index);
  };
  try {
    if (plan.before.length) await expectOk(session.client.run(plan.before, target), plan.before);
    await expectOk(
      session.client.run(plan.statements, target, { transaction: plan.transactional, maxRows: 0 }),
      plan.display ?? plan.statements,
    );
  } finally {
    if (plan.after.length) await session.client.run(plan.after, target).catch(() => {});
    await api.release(session.client.sessionId, pin).catch(() => {});
  }
}

export function Designer({ session, database, schema, details, readOnly, onApplied }: Props) {
  const { dialect: d, client } = session;
  const services = useServices();
  const typeListId = useId();

  const initial = useMemo(() => (details ? designFromDetails(details, d) : emptyDesign(d)), [details, d]);
  const [name, setName] = useState(initial.name);
  const [comment, setComment] = useState(initial.comment);
  const [engine, setEngine] = useState(initial.engine);
  const [collation, setCollation] = useState(initial.collation);
  const [columns, setColumns] = useState<Row<ColumnDesign>[]>([]);
  const [indexes, setIndexes] = useState<Row<IndexDesign>[]>([]);
  const [keys, setKeys] = useState<Row<ForeignKeyDesign>[]>([]);
  const [engines, setEngines] = useState<string[]>([]);
  const [collations, setCollations] = useState<string[]>([]);
  const [tables, setTables] = useState<string[]>([]);
  const [refColumns, setRefColumns] = useState<Record<string, string[]>>({});
  const [review, setReview] = useState<Plan | null>(null);
  const [applying, setApplying] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [showProblems, setShowProblems] = useState(false);

  // Start over whenever the table on the server changes (e.g. after applying).
  useEffect(() => {
    setName(initial.name);
    setComment(initial.comment);
    setEngine(initial.engine);
    setCollation(initial.collation);
    setColumns(initial.columns.map((item) => ({ item, removed: false })));
    setIndexes(initial.indexes.map((item) => ({ item, removed: false })));
    setKeys(initial.foreignKeys.map((item) => ({ item, removed: false })));
    setShowProblems(false);
  }, [initial]);

  useEffect(() => {
    if (d.supports.engines) d.engines?.(client).then(setEngines).catch(() => {});
    if (d.supports.collations)
      d.charsets?.(client)
        .then((cs) => setCollations(cs.flatMap((c) => c.collations).sort()))
        .catch(() => {});
    d.listObjects(client, database, schema)
      .then((objs) => setTables(objs.filter((o) => o.type === "table").map((o) => o.name)))
      .catch(() => {});
  }, [client, d, database, schema]);

  const design: TableDesign = useMemo(
    () => ({
      name,
      comment,
      engine,
      collation,
      columns: columns.filter((r) => !r.removed).map((r) => r.item),
      indexes: indexes.filter((r) => !r.removed).map((r) => r.item),
      foreignKeys: keys.filter((r) => !r.removed).map((r) => r.item),
    }),
    [collation, columns, comment, engine, indexes, keys, name],
  );

  const ref: ObjectRef = { database, schema, name: details?.ref.name ?? name };
  const problems = useMemo(() => validateDesign(design, d), [d, design]);
  const plan = useMemo(() => {
    if (problems.length) return null;
    try {
      return details ? d.alterTable(ref, design, details) : d.createTable(ref, design);
    } catch {
      return null;
    }
    // ref is rebuilt each render from the values listed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [d, design, details, problems.length, database, schema]);

  const changed = JSON.stringify(design) !== JSON.stringify(initial) || columns.some((r) => r.removed);
  const pendingCount = plan?.statements.length ?? 0;

  // Columns of the tables foreign keys point to, for picking referenced columns.
  useEffect(() => {
    for (const k of design.foreignKeys) {
      const t = k.refTable;
      if (!t || refColumns[t]) continue;
      d.describe(client, { database, schema: k.refSchema ?? schema, name: t }, "table")
        .then((info) => setRefColumns((all) => ({ ...all, [t]: info.columns.map((c) => c.name) })))
        .catch(() => setRefColumns((all) => ({ ...all, [t]: [] })));
    }
  }, [client, d, database, design.foreignKeys, refColumns, schema]);

  // ----- Editing -----
  const updateColumn = (key: string, patch: Partial<ColumnDesign>) =>
    setColumns((all) => all.map((r) => (r.item.key === key ? { ...r, item: { ...r.item, ...patch } } : r)));

  const removeColumn = (key: string) => {
    setColumns((all) => all.flatMap((r) => (r.item.key !== key ? [r] : r.item.original ? [{ ...r, removed: true }] : [])));
    // Indexes and keys can't use a column that's gone.
    const drop = <T extends { columns: string[] }>(rows: Row<T>[]) =>
      rows.map((r) => ({ ...r, item: { ...r.item, columns: r.item.columns.filter((c) => c !== key) } }));
    setIndexes(drop);
    setKeys(drop);
  };

  const restoreColumn = (key: string) =>
    setColumns((all) => all.map((r) => (r.item.key === key ? { ...r, removed: false } : r)));

  const moveColumn = (key: string, step: number) =>
    setColumns((all) => {
      const i = all.findIndex((r) => r.item.key === key);
      const j = i + step;
      if (i < 0 || j < 0 || j >= all.length) return all;
      const next = [...all];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  const addColumn = () => {
    const col = newColumn(d);
    setColumns((all) => [...all, { item: col, removed: false }]);
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>(`[data-col-name="${col.key}"]`)?.focus());
  };

  const liveColumns = design.columns;
  const columnName = (key: string) => liveColumns.find((c) => c.key === key)?.name || "(unnamed)";

  function discard() {
    setName(initial.name);
    setComment(initial.comment);
    setEngine(initial.engine);
    setCollation(initial.collation);
    setColumns(initial.columns.map((item) => ({ item, removed: false })));
    setIndexes(initial.indexes.map((item) => ({ item, removed: false })));
    setKeys(initial.foreignKeys.map((item) => ({ item, removed: false })));
    setShowProblems(false);
  }

  function openReview() {
    if (problems.length) {
      setShowProblems(true);
      return;
    }
    if (plan && plan.statements.length) {
      setFailure(null);
      setReview(plan);
    }
  }

  async function apply() {
    if (!review) return;
    setApplying(true);
    setFailure(null);
    try {
      await runPlan(session, review, database);
      setReview(null);
      services.toast({
        appearance: "success",
        title: details ? t("Changed {0}", name) : t("Created {0}", name),
        description: plural(review.statements.length, "statement") + (review.transactional ? t(", in one transaction") : ""),
      });
      onApplied(name);
    } catch (e) {
      const sql = e instanceof SqlFailure ? `\n\n${e.statement}` : "";
      setFailure(errorText(e) + sql);
    } finally {
      setApplying(false);
    }
  }

  const reviewRef = useRef(openReview);
  reviewRef.current = openReview;

  const disabled = readOnly;

  return (
    <div
      className="designer"
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
          e.preventDefault();
          reviewRef.current();
        }
      }}
    >
      <datalist id={typeListId}>
        {d.typeGroups.flatMap((g) => g.types).map((t) => (
          <option key={t} value={t} />
        ))}
      </datalist>

      <div className="designer-scroll">
        <section className="struct-card dz-card">
          <div className="dz-table-props">
            <label className="dz-field dz-grow">
              <span className="field-label">{t("Table name")}</span>
              <input
                className="dz-input dz-name"
                value={name}
                disabled={disabled}
                spellCheck={false}
                placeholder="orders"
                autoFocus={!details}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            {d.supports.engines && engines.length > 0 && (
              <label className="dz-field">
                <span className="field-label">{t("Engine")}</span>
                <select className="dz-input" value={engine} disabled={disabled} onChange={(e) => setEngine(e.target.value)}>
                  <option value="">{t("Server default")}</option>
                  {engines.map((x) => (
                    <option key={x} value={x}>
                      {x}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {d.supports.collations && collations.length > 0 && (
              <label className="dz-field">
                <span className="field-label">{t("Collation")}</span>
                <select className="dz-input" value={collation} disabled={disabled} onChange={(e) => setCollation(e.target.value)}>
                  <option value="">{t("Database default")}</option>
                  {collations.map((x) => (
                    <option key={x} value={x}>
                      {x}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {d.supports.comments && (
              <label className="dz-field dz-grow">
                <span className="field-label">{t("Comment")}</span>
                <input className="dz-input" value={comment} disabled={disabled} onChange={(e) => setComment(e.target.value)} />
              </label>
            )}
          </div>
        </section>

        {/* ----- Columns ----- */}
        <section className="struct-card dz-card">
          <h2 className="struct-title">
            <ListTree size={14} aria-hidden="true" />
            {t("Columns")}{" "}<span className="struct-count">{liveColumns.length}</span>
            <span className="toolbar-spacer" />
            {!disabled && (
              <Button spacing="compact" appearance="subtle" iconBefore={Plus} onClick={addColumn}>
                {t("Add column")}
              </Button>
            )}
          </h2>
          <div className="struct-table-wrap">
            <table className="struct-table dz-table">
              <thead>
                <tr>
                  <th className="dz-move" aria-label={t("Order")} />
                  <th>{t("Name")}</th>
                  <th>{t("Type")}</th>
                  <th className="dz-check" data-tooltip={t("Can be NULL")}>
                    {t("Null")}
                  </th>
                  <th>{t("Default")}</th>
                  <th className="dz-check" data-tooltip={t("Primary key")}>
                    <KeyRound size={12} aria-label={t("Primary key")} />
                  </th>
                  <th className="dz-check" data-tooltip={t("Auto increment")}>
                    <Zap size={12} aria-label={t("Auto increment")} />
                  </th>
                  {d.supports.comments && <th>{t("Comment")}</th>}
                  <th aria-label={t("Actions")} />
                </tr>
              </thead>
              <tbody>
                {columns.map(({ item: c, removed }, i) => (
                  <tr key={c.key} className={cx(removed && "is-removed", !c.original && "is-new")}>
                    <td className="dz-move">
                      {!disabled && !removed && (
                        <span className="dz-move-buttons">
                          <IconButton icon={ArrowUp} label={t("Move up")} spacing="compact" disabled={i === 0} onClick={() => moveColumn(c.key, -1)} />
                          <IconButton
                            icon={ArrowDown}
                            label={t("Move down")}
                            spacing="compact"
                            disabled={i === columns.length - 1}
                            onClick={() => moveColumn(c.key, 1)}
                          />
                        </span>
                      )}
                    </td>
                    <td>
                      <input
                        className="dz-input dz-mono"
                        data-col-name={c.key}
                        value={c.name}
                        disabled={disabled || removed}
                        spellCheck={false}
                        placeholder="column_name"
                        aria-label={t("Column name")}
                        onChange={(e) => updateColumn(c.key, { name: e.target.value })}
                      />
                    </td>
                    <td>
                      <input
                        className="dz-input dz-mono dz-type"
                        list={typeListId}
                        value={c.type}
                        disabled={disabled || removed || !!c.generated}
                        spellCheck={false}
                        aria-label={t("Type")}
                        onChange={(e) => updateColumn(c.key, { type: e.target.value })}
                      />
                    </td>
                    <td className="dz-check">
                      <input
                        type="checkbox"
                        checked={c.nullable}
                        disabled={disabled || removed || c.primaryKey}
                        aria-label={t("Can be NULL")}
                        onChange={(e) => updateColumn(c.key, { nullable: e.target.checked })}
                      />
                    </td>
                    <td>
                      <div className="dz-default">
                        <select
                          className="dz-input"
                          value={c.default.kind}
                          disabled={disabled || removed || !!c.generated}
                          aria-label={t("Default")}
                          onChange={(e) => {
                            const kind = e.target.value as DefaultValue["kind"];
                            const text = defaultText(c.default);
                            updateColumn(c.key, {
                              default:
                                kind === "value" ? { kind, value: text } : kind === "expression" ? { kind, sql: text } : { kind },
                            });
                          }}
                        >
                          {DEFAULT_KINDS.map((k) => (
                            <option key={k.value} value={k.value}>
                              {k.label}
                            </option>
                          ))}
                        </select>
                        {(c.default.kind === "value" || c.default.kind === "expression") && (
                          <input
                            className="dz-input dz-mono"
                            value={defaultText(c.default)}
                            disabled={disabled || removed}
                            spellCheck={false}
                            placeholder={c.default.kind === "expression" ? "CURRENT_TIMESTAMP" : t("value")}
                            aria-label={t("Default value")}
                            onChange={(e) =>
                              updateColumn(c.key, {
                                default:
                                  c.default.kind === "expression"
                                    ? { kind: "expression", sql: e.target.value }
                                    : { kind: "value", value: e.target.value },
                              })
                            }
                          />
                        )}
                      </div>
                    </td>
                    <td className="dz-check">
                      <input
                        type="checkbox"
                        checked={c.primaryKey}
                        disabled={disabled || removed}
                        aria-label={t("Primary key")}
                        onChange={(e) => updateColumn(c.key, { primaryKey: e.target.checked, nullable: e.target.checked ? false : c.nullable })}
                      />
                    </td>
                    <td className="dz-check">
                      <input
                        type="checkbox"
                        checked={c.autoIncrement}
                        disabled={disabled || removed}
                        aria-label={t("Auto increment")}
                        onChange={(e) => updateColumn(c.key, { autoIncrement: e.target.checked })}
                      />
                    </td>
                    {d.supports.comments && (
                      <td>
                        <input
                          className="dz-input"
                          value={c.comment}
                          disabled={disabled || removed}
                          aria-label={t("Comment")}
                          onChange={(e) => updateColumn(c.key, { comment: e.target.value })}
                        />
                      </td>
                    )}
                    <td className="dz-actions">
                      {c.generated && <Lozenge appearance="discovery">{t("generated")}</Lozenge>}
                      {!disabled &&
                        (removed ? (
                          <IconButton icon={Undo2} label={t("Keep this column")} spacing="compact" onClick={() => restoreColumn(c.key)} />
                        ) : (
                          <IconButton icon={Trash2} label={t("Remove column")} spacing="compact" onClick={() => removeColumn(c.key)} />
                        ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* ----- Indexes ----- */}
        <section className="struct-card dz-card">
          <h2 className="struct-title">
            {t("Indexes")}{" "}<span className="struct-count">{design.indexes.length}</span>
            <span className="toolbar-spacer" />
            {!disabled && (
              <Button
                spacing="compact"
                appearance="subtle"
                iconBefore={Plus}
                onClick={() =>
                  setIndexes((all) => [
                    ...all,
                    { item: { key: newKey(), original: null, name: "", columns: [], kind: "index", lengths: {} }, removed: false },
                  ])
                }
              >
                {t("Add index")}
              </Button>
            )}
          </h2>
          <p className="dz-hint">{t("The primary key comes from the key column above.")}</p>
          {indexes.length > 0 && (
            <div className="struct-table-wrap">
              <table className="struct-table dz-table">
                <thead>
                  <tr>
                    <th>{t("Name")}</th>
                    <th>{t("Kind")}</th>
                    <th>{t("Columns")}</th>
                    <th aria-label={t("Actions")} />
                  </tr>
                </thead>
                <tbody>
                  {indexes.map(({ item: ix, removed }) => {
                    const set = (patch: Partial<IndexDesign>) =>
                      setIndexes((all) => all.map((r) => (r.item.key === ix.key ? { ...r, item: { ...r.item, ...patch } } : r)));
                    return (
                      <tr key={ix.key} className={cx(removed && "is-removed", !ix.original && "is-new")}>
                        <td>
                          <input
                            className="dz-input dz-mono"
                            value={ix.name}
                            disabled={disabled || removed}
                            placeholder={t("Named automatically")}
                            aria-label={t("Index name")}
                            onChange={(e) => set({ name: e.target.value })}
                          />
                        </td>
                        <td>
                          <select
                            className="dz-input"
                            value={ix.kind}
                            disabled={disabled || removed}
                            aria-label={t("Index kind")}
                            onChange={(e) => set({ kind: e.target.value as IndexKind })}
                          >
                            {d.indexKinds.map((k) => (
                              <option key={k} value={k}>
                                {INDEX_LABELS[k]}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <ColumnList
                            all={liveColumns.map((c) => ({ key: c.key, name: c.name }))}
                            value={ix.columns}
                            disabled={disabled || removed}
                            nameOf={columnName}
                            onChange={(cols) => set({ columns: cols })}
                          />
                        </td>
                        <td className="dz-actions">
                          {!disabled && (
                            <IconButton
                              icon={removed ? Undo2 : Trash2}
                              label={removed ? t("Keep this index") : t("Remove index")}
                              spacing="compact"
                              onClick={() =>
                                setIndexes((all) =>
                                  all.flatMap((r) =>
                                    r.item.key !== ix.key ? [r] : r.item.original ? [{ ...r, removed: !r.removed }] : [],
                                  ),
                                )
                              }
                            />
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* ----- Foreign keys ----- */}
        <section className="struct-card dz-card">
          <h2 className="struct-title">
            <Link2 size={14} aria-hidden="true" />
            {t("Foreign keys")}{" "}<span className="struct-count">{design.foreignKeys.length}</span>
            <span className="toolbar-spacer" />
            {!disabled && (
              <Button
                spacing="compact"
                appearance="subtle"
                iconBefore={Plus}
                onClick={() =>
                  setKeys((all) => [
                    ...all,
                    {
                      item: {
                        key: newKey(),
                        original: null,
                        name: "",
                        columns: [],
                        refSchema: null,
                        refTable: "",
                        refColumns: [],
                        onUpdate: "NO ACTION",
                        onDelete: "NO ACTION",
                      },
                      removed: false,
                    },
                  ])
                }
              >
                {t("Add foreign key")}
              </Button>
            )}
          </h2>
          {keys.length > 0 && (
            <div className="struct-table-wrap">
              <table className="struct-table dz-table">
                <thead>
                  <tr>
                    <th>{t("Name")}</th>
                    <th>{t("Columns")}</th>
                    <th>{t("References")}</th>
                    <th>{t("Their columns")}</th>
                    <th>{t("On update")}</th>
                    <th>{t("On delete")}</th>
                    <th aria-label={t("Actions")} />
                  </tr>
                </thead>
                <tbody>
                  {keys.map(({ item: fk, removed }) => {
                    const set = (patch: Partial<ForeignKeyDesign>) =>
                      setKeys((all) => all.map((r) => (r.item.key === fk.key ? { ...r, item: { ...r.item, ...patch } } : r)));
                    const theirs = refColumns[fk.refTable] ?? [];
                    return (
                      <tr key={fk.key} className={cx(removed && "is-removed", !fk.original && "is-new")}>
                        <td>
                          <input
                            className="dz-input dz-mono"
                            value={fk.name}
                            disabled={disabled || removed}
                            placeholder={t("Named automatically")}
                            aria-label={t("Foreign key name")}
                            onChange={(e) => set({ name: e.target.value })}
                          />
                        </td>
                        <td>
                          <ColumnList
                            all={liveColumns.map((c) => ({ key: c.key, name: c.name }))}
                            value={fk.columns}
                            disabled={disabled || removed}
                            nameOf={columnName}
                            onChange={(cols) => set({ columns: cols })}
                          />
                        </td>
                        <td>
                          <select
                            className="dz-input dz-mono"
                            value={fk.refTable}
                            disabled={disabled || removed}
                            aria-label={t("Referenced table")}
                            onChange={(e) => set({ refTable: e.target.value, refColumns: [] })}
                          >
                            <option value="">{t("Choose a table")}</option>
                            {[...new Set([...tables, ...(fk.refTable ? [fk.refTable] : [])])].map((t) => (
                              <option key={t} value={t}>
                                {t}
                              </option>
                            ))}
                          </select>
                        </td>
                        <td>
                          <ColumnList
                            all={theirs.map((n) => ({ key: n, name: n }))}
                            value={fk.refColumns}
                            disabled={disabled || removed || !fk.refTable}
                            nameOf={(n) => n}
                            onChange={(cols) => set({ refColumns: cols })}
                          />
                        </td>
                        {(["onUpdate", "onDelete"] as const).map((field) => (
                          <td key={field}>
                            <select
                              className="dz-input"
                              value={fk[field]}
                              disabled={disabled || removed}
                              aria-label={field === "onUpdate" ? t("On update") : t("On delete")}
                              onChange={(e) => set({ [field]: e.target.value as ReferentialAction })}
                            >
                              {d.referentialActions.map((a) => (
                                <option key={a} value={a}>
                                  {a}
                                </option>
                              ))}
                            </select>
                          </td>
                        ))}
                        <td className="dz-actions">
                          {!disabled && (
                            <IconButton
                              icon={removed ? Undo2 : Trash2}
                              label={removed ? t("Keep this key") : t("Remove foreign key")}
                              spacing="compact"
                              onClick={() =>
                                setKeys((all) =>
                                  all.flatMap((r) =>
                                    r.item.key !== fk.key ? [r] : r.item.original ? [{ ...r, removed: !r.removed }] : [],
                                  ),
                                )
                              }
                            />
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {!disabled && (changed || !details) && (
        <div className={cx("commit-bar", "dz-bar", problems.length > 0 && showProblems && "has-problems")} role="region" aria-label={t("Unsaved structure changes")}>
          <span className="commit-dot" aria-hidden="true" />
          <span className="commit-summary">
            <b>{details ? t("Unsaved structure changes") : t("New table")}</b>
            <span className="commit-detail">
              {problems.length
                ? showProblems
                  ? problems[0] + (problems.length > 1 ? t(" (and {0} more)", problems.length - 1) : "")
                  : t("{0} to fix", plural(problems.length, "thing"))
                : pendingCount
                  ? plural(pendingCount, "statement")
                  : t("Nothing to change yet")}
            </span>
          </span>
          <div className="commit-actions">
            {details && (
              <Button appearance="subtle" spacing="compact" iconBefore={RotateCcw} onClick={discard}>
                {t("Discard")}
              </Button>
            )}
            <Button appearance="primary" spacing="compact" shortcut={`${MOD}+S`} onClick={openReview} disabled={!problems.length && !pendingCount}>
              {t("Review and apply")}
            </Button>
          </div>
        </div>
      )}

      {review && (
        <Modal
          title={details ? t("Change {0}", details.ref.name) : t("Create {0}", name)}
          width="large"
          closeOnBlanket={false}
          onClose={() => !applying && setReview(null)}
          footer={
            <>
              <div className="modal-footer-start">
                <span className="dz-tx">
                  {review.transactional
                    ? t("Runs in one transaction: all of it, or none of it.")
                    : t("This engine can't undo structure changes, so they run one by one.")}
                </span>
              </div>
              <Button appearance="subtle" disabled={applying} onClick={() => setReview(null)}>
                {t("Cancel")}
              </Button>
              <Button appearance="primary" loading={applying} onClick={() => void apply()}>
                {details ? t("Apply changes") : t("Create table")}
              </Button>
            </>
          }
        >
          <div className="dz-review">
            {review.warnings.map((w) => (
              <div key={w} className="inline-error dz-warning" role="note">
                <p className="inline-error-body">{w}</p>
              </div>
            ))}
            <pre className="confirm-sql dz-sql">
              {[...review.before, ...(review.display ?? review.statements), ...review.after].map((s) => `${s};`).join("\n\n")}
            </pre>
            {failure && (
              <div className="inline-error conn-error" role="alert">
                <p className="inline-error-title">
                  <CircleAlert size={14} aria-hidden="true" />{" "}{t("Nothing was changed")}
                </p>
                <p className="inline-error-body">{failure}</p>
              </div>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}

/** Columns of an index or key, in order: chips plus a picker for the next one. */
function ColumnList({
  all,
  value,
  disabled,
  nameOf,
  onChange,
}: {
  all: { key: string; name: string }[];
  value: string[];
  disabled: boolean;
  nameOf: (key: string) => string;
  onChange: (keys: string[]) => void;
}) {
  const rest = all.filter((c) => !value.includes(c.key));
  return (
    <div className="dz-cols">
      {value.map((k) => (
        <span key={k} className="dz-col-chip">
          {nameOf(k)}
          {!disabled && (
            <button type="button" aria-label={t("Remove {0}", nameOf(k))} onClick={() => onChange(value.filter((x) => x !== k))}>
              ×
            </button>
          )}
        </span>
      ))}
      {!disabled && rest.length > 0 && (
        <select
          className="dz-input dz-add-col"
          value=""
          aria-label={t("Add a column")}
          onChange={(e) => e.target.value && onChange([...value, e.target.value])}
        >
          <option value="">{t("+ column")}</option>
          {rest.map((c) => (
            <option key={c.key} value={c.key}>
              {c.name || t("(unnamed)")}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
