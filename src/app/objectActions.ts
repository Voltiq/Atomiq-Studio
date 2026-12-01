import { t } from "../lib/i18n";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import type { SchemaItem } from "../lib/dialects/types";
import type { Services } from "./services";
import { errorText } from "../lib/api";
import { cellText, SqlFailure } from "../lib/client";
import type { Maintenance } from "../lib/dialects/types";
import type { ObjectRef, ObjectType } from "../lib/types";
import type { OpenSession } from "../lib/workspace";

/**
 * Creating, renaming, copying, emptying and deleting databases, schemas,
 * tables and views. Each action asks first (deleting asks for the name to be
 * typed), runs the dialect's SQL, and says what happened. They return what
 * changed so the caller can update tabs and the explorer, or null if nothing did.
 */

interface Ctx {
  session: OpenSession;
  services: Services;
}

/** Where statements about a database run. Postgres can't drop the database it's connected to. */
function homeDatabase(s: OpenSession, avoid?: string): string | null {
  if (!s.dialect.hasDatabases) return "main";
  const home = s.info.database || s.connection.database || null;
  if (s.dialect.family === "postgres" && (!home || home === avoid)) return "postgres";
  if (s.dialect.family === "mssql" && (!home || home === avoid)) return "master";
  return home;
}

async function run(ctx: Ctx, statements: string[], database: string | null, failed: string): Promise<boolean> {
  try {
    await ctx.session.client.exec(statements, database, { maxRows: 0 });
    return true;
  } catch (e) {
    ctx.services.toast({
      appearance: "error",
      title: failed,
      description: e instanceof SqlFailure ? `${e.message}\n${e.statement}` : errorText(e),
    });
    return false;
  }
}

const validName = (v: string) => (v.trim() ? null : t("Enter a name."));

/** Deleting needs the exact name typed, so a slip of the mouse can't do it. */
async function confirmByName(ctx: Ctx, title: string, name: string, consequence: string, confirmLabel: string) {
  const typed = await ctx.services.prompt({
    title,
    label: t("Type {0} to confirm", name),
    confirmLabel,
    helper: consequence,
    validate: (v) => (v === name ? null : t("Type {0} exactly.", name)),
    appearance: "danger",
  });
  return typed === name;
}

// ----- Tables and views -----

export async function renameObject(ctx: Ctx, ref: ObjectRef, type: ObjectType): Promise<ObjectRef | null> {
  const d = ctx.session.dialect;
  if (type === "view" && !d.supports.renameView) {
    ctx.services.toast({ appearance: "info", title: t("{0} can't rename views", d.label), description: t("Recreate it under the new name instead.") });
    return null;
  }
  const name = await ctx.services.prompt({
    title: t("Rename {0}", ref.name),
    label: t("New name"),
    initial: ref.name,
    confirmLabel: t("Rename"),
    validate: (v) => validName(v) ?? (v.trim() === ref.name ? t("That's the current name.") : null),
  });
  if (name === null) return null;
  const next = { ...ref, name: name.trim() };
  if (!(await run(ctx, d.rename(ref, type, next.name), ref.database, t("Couldn't rename {0}", ref.name)))) return null;
  ctx.services.toast({ appearance: "success", title: t("Renamed to {0}", next.name) });
  return next;
}

export async function duplicateTable(ctx: Ctx, ref: ObjectRef, withData: boolean): Promise<ObjectRef | null> {
  const d = ctx.session.dialect;
  const name = await ctx.services.prompt({
    title: withData ? t("Duplicate {0}", ref.name) : t("Copy the structure of {0}", ref.name),
    label: t("Name of the copy"),
    initial: `${ref.name}_copy`,
    confirmLabel: withData ? t("Duplicate") : t("Create copy"),
    helper: withData ? t("Copies the columns, indexes and every row.") : t("Copies the columns and indexes, without rows."),
    validate: validName,
  });
  if (name === null) return null;
  let statements: string[];
  try {
    statements = await d.copyTable(ctx.session.client, ref, name.trim(), withData);
  } catch (e) {
    ctx.services.toast({ appearance: "error", title: t("Couldn't copy {0}", ref.name), description: errorText(e) });
    return null;
  }
  if (!(await run(ctx, statements, ref.database, t("Couldn't copy {0}", ref.name)))) return null;
  ctx.services.toast({ appearance: "success", title: t("Created {0}", name.trim()) });
  return { ...ref, name: name.trim() };
}

export async function emptyTable(ctx: Ctx, ref: ObjectRef): Promise<boolean> {
  const ok = await confirmByName(
    ctx,
    `Empty ${ref.name}?`,
    ref.name,
    t("Every row is deleted. The table and its structure stay. This can't be undone."),
    t("Delete all rows"),
  );
  if (!ok) return false;
  if (!(await run(ctx, ctx.session.dialect.truncate(ref), ref.database, t("Couldn't empty {0}", ref.name)))) return false;
  ctx.services.toast({ appearance: "success", title: t("Emptied {0}", ref.name) });
  return true;
}

const DELETE_TITLE: Record<string, string> = {
  table: t("Delete the table {0}?"),
  view: t("Delete the view {0}?"),
  function: t("Delete the function {0}?"),
  procedure: t("Delete the procedure {0}?"),
  macro: t("Delete the macro {0}?"),
  trigger: t("Delete the trigger {0}?"),
  event: t("Delete the event {0}?"),
  sequence: t("Delete the sequence {0}?"),
  type: t("Delete the type {0}?"),
};
const DELETE_LABEL: Record<string, string> = {
  table: t("Delete table"),
  view: t("Delete view"),
  function: t("Delete function"),
  procedure: t("Delete procedure"),
  macro: t("Delete macro"),
  trigger: t("Delete trigger"),
  event: t("Delete event"),
  sequence: t("Delete sequence"),
  type: t("Delete type"),
};

/** The explorer's menu item for deleting each kind of object. */
export const DELETE_MENU: Record<string, string> = {
  table: t("Delete table…"),
  view: t("Delete view…"),
  function: t("Delete function…"),
  procedure: t("Delete procedure…"),
  macro: t("Delete macro…"),
  trigger: t("Delete trigger…"),
  event: t("Delete event…"),
  sequence: t("Delete sequence…"),
  type: t("Delete type…"),
};

export async function dropObject(ctx: Ctx, ref: ObjectRef, type: ObjectType): Promise<boolean> {
  const ok = await confirmByName(
    ctx,
    DELETE_TITLE[type].replace("{0}", ref.name),
    ref.name,
    type === "table" ? t("The table and all its rows are deleted. This can't be undone.") : t("The view is deleted. Its tables are not touched."),
    DELETE_LABEL[type],
  );
  if (!ok) return false;
  if (!(await run(ctx, ctx.session.dialect.dropObject(ref, type), ref.database, t("Couldn't delete {0}", ref.name)))) return false;
  ctx.services.toast({ appearance: "success", title: t("Deleted {0}", ref.name) });
  return true;
}

/** Deletes a function, procedure, trigger, sequence, type or event. */
export async function dropSchemaItem(ctx: Ctx, database: string, schema: string | null, item: SchemaItem): Promise<boolean> {
  const statements = ctx.session.dialect.dropSchemaItem?.(database, schema, item) ?? [];
  if (!statements.length) return false;
  const what = item.kind === "macro" ? "macro" : item.kind;
  // Overloaded functions share a name; the arguments say which one.
  const label = (item.kind === "function" || item.kind === "procedure") && item.detail != null ? `${item.name}(${item.detail})` : item.name;
  const ok = await confirmByName(
    ctx,
    DELETE_TITLE[what].replace("{0}", label),
    item.name,
    item.kind === "type" || item.kind === "sequence" || item.kind === "function"
      ? t("Anything that still uses it makes this fail. This can't be undone.")
      : t("This can't be undone."),
    DELETE_LABEL[what],
  );
  if (!ok) return false;
  if (!(await run(ctx, statements, database, t("Couldn't delete {0}", item.name)))) return false;
  ctx.services.toast({ appearance: "success", title: t("Deleted {0}", item.name) });
  return true;
}

/** Runs a maintenance job and shows what the server said about it. */
export async function runMaintenance(ctx: Ctx, ref: ObjectRef, job: Maintenance): Promise<void> {
  try {
    const results = await ctx.session.client.exec(job.sql(ref), ref.database, { maxRows: 50 });
    // MySQL answers with Table / Op / Msg_type / Msg_text rows; SQLite's checks with one column ("ok").
    const lines = results.flatMap((r) => {
      const msg = r.columns.findIndex((c) => /msg_text/i.test(c.name));
      if (msg >= 0) return r.rows.map((row) => cellText(row[msg]) ?? "");
      if (r.hasRows && r.columns.length === 1) return r.rows.slice(0, 5).map((row) => cellText(row[0]) ?? "");
      return r.message ? [r.message] : [];
    });
    ctx.services.toast({
      appearance: "success",
      title: `${job.label}: ${ref.name}`,
      description: lines.length ? [...new Set(lines)].join(" · ") : t("Done."),
    });
  } catch (e) {
    ctx.services.toast({ appearance: "error", title: t("{0} failed", job.label), description: errorText(e) });
  }
}

// ----- Databases and schemas -----

/** DuckDB: a "database" is an attached file, new or existing. */
async function attachDuckdbFile(ctx: Ctx): Promise<string | null> {
  const path = await saveDialog({
    title: t("Attach a DuckDB file (pick an existing one, or name a new one)"),
    filters: [
      { name: t("DuckDB database"), extensions: ["duckdb", "ddb", "db"] },
      { name: t("All files"), extensions: ["*"] },
    ],
  });
  if (!path) return null;
  const stem = (path.split(/[\\/]/).pop() ?? "db").replace(/\.[^.]*$/, "");
  const name = await ctx.services.prompt({
    title: t("Attach database file"),
    label: t("Name in this connection"),
    initial: stem.replace(/[^A-Za-z0-9_]/g, "_"),
    helper: path,
    confirmLabel: t("Attach"),
    validate: validName,
  });
  if (name === null) return null;
  const n = name.trim();
  const d = ctx.session.dialect;
  if (!(await run(ctx, [`ATTACH ${d.literal(path)} AS ${d.quote(n)}`], homeDatabase(ctx.session), t("Couldn't attach {0}", n)))) return null;
  ctx.services.toast({ appearance: "success", title: t("Attached {0}", n), description: t("It stays attached until this connection closes.") });
  return n;
}

export async function createDatabase(ctx: Ctx): Promise<string | null> {
  const d = ctx.session.dialect;
  if (d.family === "duckdb") return attachDuckdbFile(ctx);
  const name = await ctx.services.prompt({
    title: t("New database"),
    label: t("Name"),
    confirmLabel: t("Create database"),
    helper: d.family === "mysql" ? t("Uses the server's default character set and collation.") : undefined,
    validate: validName,
  });
  if (name === null) return null;
  const n = name.trim();
  if (!(await run(ctx, d.createDatabase(n, {}), homeDatabase(ctx.session), t("Couldn't create {0}", n)))) return null;
  ctx.services.toast({ appearance: "success", title: t("Created database {0}", n) });
  return n;
}

export async function dropDatabase(ctx: Ctx, name: string): Promise<boolean> {
  if (ctx.session.dialect.family === "duckdb") {
    const yes = await ctx.services.confirm({
      title: t("Detach {0}?", name),
      body: t("It disappears from this connection. Its file stays on disk and can be attached again."),
      confirmLabel: t("Detach"),
    });
    if (!yes) return false;
    if (!(await run(ctx, ctx.session.dialect.dropDatabase(name, ""), homeDatabase(ctx.session, name), t("Couldn't detach {0}", name)))) return false;
    ctx.services.toast({ appearance: "success", title: t("Detached {0}", name) });
    return true;
  }
  const ok = await confirmByName(
    ctx,
    t("Delete the database {0}?", name),
    name,
    t("Every table, view and row in it is deleted. This can't be undone."),
    t("Delete database"),
  );
  if (!ok) return false;
  const d = ctx.session.dialect;
  const statements = d.dropDatabase(name, ctx.session.info.serverVersion);
  if (!(await run(ctx, statements, homeDatabase(ctx.session, name), t("Couldn't delete {0}", name)))) return false;
  ctx.services.toast({ appearance: "success", title: t("Deleted database {0}", name) });
  return true;
}

export async function createSchema(ctx: Ctx, database: string): Promise<string | null> {
  const name = await ctx.services.prompt({ title: t("New schema in {0}", database), label: t("Name"), confirmLabel: t("Create schema"), validate: validName });
  if (name === null) return null;
  const n = name.trim();
  if (!(await run(ctx, ctx.session.dialect.createSchema(n), database, t("Couldn't create {0}", n)))) return null;
  ctx.services.toast({ appearance: "success", title: t("Created schema {0}", n) });
  return n;
}

export async function dropSchema(ctx: Ctx, database: string, schema: string, objects: number): Promise<boolean> {
  const ok = await confirmByName(
    ctx,
    t("Delete the schema {0}?", schema),
    schema,
    objects
      ? objects === 1
        ? t("One table or view in it is deleted too. This can't be undone.")
        : t("{0} tables and views in it are deleted too. This can't be undone.", objects.toLocaleString())
      : t("This can't be undone."),
    t("Delete schema"),
  );
  if (!ok) return false;
  if (!(await run(ctx, ctx.session.dialect.dropSchema(schema, true), database, t("Couldn't delete {0}", schema)))) return false;
  ctx.services.toast({ appearance: "success", title: t("Deleted schema {0}", schema) });
  return true;
}
