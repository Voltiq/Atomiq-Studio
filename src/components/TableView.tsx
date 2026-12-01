import { t } from "../lib/i18n";
import { kindName } from "../lib/kindNames";
import { sampleQuery } from "../lib/dialects/common";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { Code2, Copy, KeyRound, Link2, ListTree, Rows3, SquareTerminal } from "lucide-react";
import { Button } from "./ui/Button";
import { Lozenge, Spinner } from "./ui/Feedback";
import { TableData } from "./TableData";
import { Designer } from "./Designer";
import { useServices } from "../app/services";
import { errorText } from "../lib/api";
import type { ObjectRef, TableDetails } from "../lib/types";
import type { OpenSession, TableSection, Tab } from "../lib/workspace";
import { cx } from "../lib/utils";

type TableTab = Extract<Tab, { kind: "table" }>;

const SqlEditor = lazy(() => import("./SqlEditor").then((m) => ({ default: m.SqlEditor })));

interface Props {
  tab: TableTab;
  session: OpenSession;
  pageSize: number;
  onSection: (section: TableSection) => void;
  onOpenQuery: (sql: string, database: string | null) => void;
  onFollow: (ref: ObjectRef, where: string) => void;
  /** The structure was changed here; `ref` is the table's new address if it was renamed. */
  onStructureChanged: (ref: ObjectRef) => void;
}

const SECTIONS: { id: TableSection; label: string; icon: typeof Rows3 }[] = [
  { id: "data", label: t("Data"), icon: Rows3 },
  { id: "structure", label: t("Structure"), icon: ListTree },
  { id: "ddl", label: "DDL", icon: Code2 },
];

export function TableView({ tab, session, pageSize, onSection, onOpenQuery, onFollow, onStructureChanged }: Props) {
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const { client, dialect: d } = session;
  const [details, setDetails] = useState<TableDetails | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refKey = `${tab.ref.database}\u0001${tab.ref.schema}\u0001${tab.ref.name}`;
  const loadDetails = useCallback(async () => {
    setError(null);
    try {
      setDetails(await d.describe(client, tab.ref, tab.objectType));
    } catch (e) {
      setError(errorText(e));
    }
    // refKey stands in for tab.ref, which is a new object on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, d, refKey, tab.objectType]);

  useEffect(() => {
    setDetails(null);
    void loadDetails();
  }, [loadDetails]);

  const where = [tab.ref.database !== "main" ? tab.ref.database : null, tab.ref.schema].filter(Boolean).join(" · ");

  return (
    <section className="table-view" aria-label={tab.ref.name}>
      <header className="view-header">
        <div className="view-title">
          <h1 className="view-name">{tab.ref.name}</h1>
          <Lozenge appearance={tab.objectType === "view" ? "discovery" : "default"}>{kindName(tab.objectType)}</Lozenge>
          {where && <span className="view-where">{where}</span>}
        </div>
        <div className="segmented" role="tablist" aria-label={t("Table sections")}>
          {SECTIONS.map((s) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={tab.section === s.id}
              className={cx("segment", tab.section === s.id && "is-selected")}
              onClick={() => onSection(s.id)}
            >
              <s.icon size={14} aria-hidden="true" />
              {s.label}
            </button>
          ))}
        </div>
        <Button
          appearance="subtle"
          spacing="compact"
          iconBefore={SquareTerminal}
          onClick={() => onOpenQuery(sampleQuery(d, tab.ref), tab.ref.database)}
        >
          {t("Query")}
        </Button>
      </header>

      {error ? (
        <div className="inline-error" role="alert">
          <p className="inline-error-title">{tab.objectType === "view" ? t("This view couldn't be opened") : t("This table couldn't be opened")}</p>
          <p className="inline-error-body">{error}</p>
          <Button spacing="compact" onClick={() => void loadDetails()}>
            {t("Try again")}
          </Button>
        </div>
      ) : !details ? (
        <div className="view-loading">
          <Spinner size={20} label={t("Reading structure")} />
        </div>
      ) : tab.section === "data" ? (
        <TableData
          key={refKey}
          session={session}
          details={details}
          pageSize={pageSize}
          onOpenQuery={(sql) => onOpenQuery(sql, tab.ref.database)}
          filter={tab.filter}
          onFollow={onFollow}
          inspectorOpen={inspectorOpen}
          onInspectorOpen={setInspectorOpen}
        />
      ) : tab.section === "structure" ? (
        details.type === "table" ? (
          <Designer
            session={session}
            database={tab.ref.database}
            schema={tab.ref.schema}
            details={details}
            readOnly={session.connection.readOnly}
            onApplied={(name) => {
              const next = { ...tab.ref, name };
              onStructureChanged(next);
              if (name === tab.ref.name) void loadDetails();
            }}
          />
        ) : (
          <StructureView details={details} />
        )
      ) : (
        <DdlView session={session} details={details} />
      )}
    </section>
  );
}

function StructureView({ details }: { details: TableDetails }) {
  const pk = new Set(details.indexes.find((i) => i.primary)?.columns ?? []);
  return (
    <div className="structure">
      <section className="struct-card">
        <h2 className="struct-title">
          {t("Columns")}{" "}<span className="struct-count">{details.columns.length}</span>
        </h2>
        <div className="struct-table-wrap">
          <table className="struct-table">
            <thead>
              <tr>
                <th className="is-num">#</th>
                <th>{t("Name")}</th>
                <th>{t("Type")}</th>
                <th>{t("Null")}</th>
                <th>{t("Default")}</th>
                <th>{t("Extra")}</th>
                <th>{t("Comment")}</th>
              </tr>
            </thead>
            <tbody>
              {details.columns.map((c, i) => (
                <tr key={c.name}>
                  <td className="is-num is-muted">{i + 1}</td>
                  <td className="is-name">
                    {pk.has(c.name) && <KeyRound size={12} className="struct-key" aria-label={t("Primary key")} />}
                    {c.name}
                  </td>
                  <td className="is-mono is-type">{c.type}</td>
                  <td>{c.nullable ? <span className="is-muted">{t("yes")}</span> : <b>NOT NULL</b>}</td>
                  <td className="is-mono">{c.default ?? <span className="is-muted">—</span>}</td>
                  <td>
                    <div className="struct-tags">
                      {c.autoIncrement && <Lozenge appearance="information">{t("auto increment")}</Lozenge>}
                      {c.identity && <Lozenge appearance="information">{t("identity")}{" "}{c.identity}</Lozenge>}
                      {c.generated && <Lozenge appearance="discovery">{t("generated")}</Lozenge>}
                      {c.onUpdate && <Lozenge>{t("on update")}{" "}{c.onUpdate}</Lozenge>}
                    </div>
                  </td>
                  <td className="is-muted">{c.comment}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="struct-card">
        <h2 className="struct-title">
          {t("Indexes")}{" "}<span className="struct-count">{details.indexes.length}</span>
        </h2>
        {details.indexes.length === 0 ? (
          <p className="struct-empty">{t("No indexes. Lookups on this table scan every row.")}</p>
        ) : (
          <div className="struct-table-wrap">
            <table className="struct-table">
              <thead>
                <tr>
                  <th>{t("Name")}</th>
                  <th>{t("Kind")}</th>
                  <th>{t("Columns")}</th>
                  <th>{t("Method")}</th>
                </tr>
              </thead>
              <tbody>
                {details.indexes.map((ix) => (
                  <tr key={ix.name}>
                    <td className="is-name">{ix.name}</td>
                    <td>
                      <Lozenge appearance={ix.primary ? "success" : ix.kind === "unique" ? "information" : "default"}>
                        {ix.primary ? t("primary") : ix.kind}
                      </Lozenge>
                    </td>
                    <td className="is-mono">{ix.columns.join(", ")}</td>
                    <td className="is-muted">{ix.method ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="struct-card">
        <h2 className="struct-title">
          {t("Foreign keys")}{" "}<span className="struct-count">{details.foreignKeys.length}</span>
        </h2>
        {details.foreignKeys.length === 0 ? (
          <p className="struct-empty">{t("This table doesn't reference other tables.")}</p>
        ) : (
          <div className="struct-table-wrap">
            <table className="struct-table">
              <thead>
                <tr>
                  <th>{t("Name")}</th>
                  <th>{t("Columns")}</th>
                  <th>{t("References")}</th>
                  <th>{t("On update")}</th>
                  <th>{t("On delete")}</th>
                </tr>
              </thead>
              <tbody>
                {details.foreignKeys.map((fk) => (
                  <tr key={fk.name}>
                    <td className="is-name">
                      <Link2 size={12} className="struct-key" aria-hidden="true" />
                      {fk.name}
                    </td>
                    <td className="is-mono">{fk.columns.join(", ")}</td>
                    <td className="is-mono">
                      {fk.refSchema ? `${fk.refSchema}.` : ""}
                      {fk.refTable} ({fk.refColumns.join(", ")})
                    </td>
                    <td className="is-muted">{fk.onUpdate}</td>
                    <td className="is-muted">{fk.onDelete}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function DdlView({ session, details }: { session: OpenSession; details: TableDetails }) {
  const { client, dialect: d } = session;
  const services = useServices();
  const [ddl, setDdl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    d.ddl(client, details.ref, details.type)
      .then((text) => alive && setDdl(text))
      .catch((e) => alive && setError(errorText(e)));
    return () => {
      alive = false;
    };
  }, [client, d, details]);

  if (error)
    return (
      <div className="inline-error" role="alert">
        <p className="inline-error-title">{t("The definition couldn't be read")}</p>
        <p className="inline-error-body">{error}</p>
      </div>
    );
  if (ddl === null)
    return (
      <div className="view-loading">
        <Spinner size={20} label={t("Reading definition")} />
      </div>
    );
  return (
    <div className="ddl-view">
      <div className="ddl-actions">
        <Button
          appearance="subtle"
          spacing="compact"
          iconBefore={Copy}
          onClick={() => {
            void navigator.clipboard.writeText(ddl);
            services.toast({ appearance: "success", title: t("Copied the definition") });
          }}
        >
          {t("Copy")}
        </Button>
      </div>
      <Suspense fallback={<div className="view-loading"><Spinner size={20} /></div>}>
        <SqlEditor value={ddl} readOnly dialect={d} className="sql-editor ddl-editor" />
      </Suspense>
    </div>
  );
}
