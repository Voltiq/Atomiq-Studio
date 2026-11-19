import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import type { SchemaItem } from "../lib/dialects/types";
import type { Services } from "./services";
import { errorText } from "../lib/api";
import { cellText, SqlFailure } from "../lib/client";
import type { Maintenance } from "../lib/dialects/types";
import type { ObjectRef, ObjectType } from "../lib/types";
import type { OpenSession } from "../lib/workspace";
import { plural } from "../lib/format";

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

async function run(ctx: Ctx, statements: string[], database: string | null, what: string): Promise<boolean> {
  try {
    await ctx.session.client.exec(statements, database, { maxRows: 0 });
    return true;
  } catch (e) {
    ctx.services.toast({
      appearance: "error",
      title: `Couldn't ${what}`,
      description: e instanceof SqlFailure ? `${e.message}\n${e.statement}` : errorText(e),
    });
    return false;
  }
}

const validName = (v: string) => (v.trim() ? null : "Enter a name.");

/** Deleting needs the exact name typed, so a slip of the mouse can't do it. */
async function confirmByName(ctx: Ctx, title: string, name: string, consequence: string, confirmLabel: string) {
  const typed = await ctx.services.prompt({
    title,
    label: `Type ${name} to confirm`,
    confirmLabel,
    helper: consequence,
    validate: (v) => (v === name ? null : `Type ${name} exactly.`),
    appearance: "danger",
  });
  return typed === name;
}

// ----- Tables and views -----

export async function renameObject(ctx: Ctx, ref: ObjectRef, type: ObjectType): Promise<ObjectRef | null> {
  const d = ctx.session.dialect;
  if (type === "view" && !d.supports.renameView) {
    ctx.services.toast({ appearance: "info", title: `${d.label} can't rename views`, description: "Recreate it under the new name instead." });
    return null;
  }
  const name = await ctx.services.prompt({
    title: `Rename ${ref.name}`,
    label: "New name",
    initial: ref.name,
    confirmLabel: "Rename",
    validate: (v) => validName(v) ?? (v.trim() === ref.name ? "That's the current name." : null),
  });
  if (name === null) return null;
  const next = { ...ref, name: name.trim() };
  if (!(await run(ctx, d.rename(ref, type, next.name), ref.database, `rename ${ref.name}`))) return null;
  ctx.services.toast({ appearance: "success", title: `Renamed to ${next.name}` });
  return next;
}

export async function duplicateTable(ctx: Ctx, ref: ObjectRef, withData: boolean): Promise<ObjectRef | null> {
  const d = ctx.session.dialect;
  const name = await ctx.services.prompt({
    title: withData ? `Duplicate ${ref.name}` : `Copy the structure of ${ref.name}`,
    label: "Name of the copy",
    initial: `${ref.name}_copy`,
    confirmLabel: withData ? "Duplicate" : "Create copy",
    helper: withData ? "Copies the columns, indexes and every row." : "Copies the columns and indexes, without rows.",
    validate: validName,
  });
  if (name === null) return null;
  let statements: string[];
  try {
    statements = await d.copyTable(ctx.session.client, ref, name.trim(), withData);
  } catch (e) {
    ctx.services.toast({ appearance: "error", title: `Couldn't copy ${ref.name}`, description: errorText(e) });
    return null;
  }
  if (!(await run(ctx, statements, ref.database, `copy ${ref.name}`))) return null;
  ctx.services.toast({ appearance: "success", title: `Created ${name.trim()}` });
  return { ...ref, name: name.trim() };
}

export async function emptyTable(ctx: Ctx, ref: ObjectRef): Promise<boolean> {
  const ok = await confirmByName(
    ctx,
    `Empty ${ref.name}?`,
    ref.name,
    "Every row is deleted. The table and its structure stay. This can't be undone.",
    "Delete all rows",
  );
  if (!ok) return false;
  if (!(await run(ctx, ctx.session.dialect.truncate(ref), ref.database, `empty ${ref.name}`))) return false;
  ctx.services.toast({ appearance: "success", title: `Emptied ${ref.name}` });
  return true;
}

export async function dropObject(ctx: Ctx, ref: ObjectRef, type: ObjectType): Promise<boolean> {
  const ok = await confirmByName(
    ctx,
    `Delete the ${type} ${ref.name}?`,
    ref.name,
    type === "table" ? "The table and all its rows are deleted. This can't be undone." : "The view is deleted. Its tables are not touched.",
    `Delete ${type}`,
  );
  if (!ok) return false;
  if (!(await run(ctx, ctx.session.dialect.dropObject(ref, type), ref.database, `delete ${ref.name}`))) return false;
  ctx.services.toast({ appearance: "success", title: `Deleted ${ref.name}` });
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
    `Delete the ${what} ${label}?`,
    item.name,
    item.kind === "type" || item.kind === "sequence" || item.kind === "function"
      ? `Anything that still uses it makes this fail. This can't be undone.`
      : "This can't be undone.",
    `Delete ${what}`,
  );
  if (!ok) return false;
  if (!(await run(ctx, statements, database, `delete ${item.name}`))) return false;
  ctx.services.toast({ appearance: "success", title: `Deleted ${item.name}` });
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
      description: lines.length ? [...new Set(lines)].join(" · ") : "Done.",
    });
  } catch (e) {
    ctx.services.toast({ appearance: "error", title: `${job.label} failed`, description: errorText(e) });
  }
}

// ----- Databases and schemas -----

/** DuckDB: a "database" is an attached file, new or existing. */
async function attachDuckdbFile(ctx: Ctx): Promise<string | null> {
  const path = await saveDialog({
    title: "Attach a DuckDB file (pick an existing one, or name a new one)",
    filters: [
      { name: "DuckDB database", extensions: ["duckdb", "ddb", "db"] },
      { name: "All files", extensions: ["*"] },
    ],
  });
  if (!path) return null;
  const stem = (path.split(/[\\/]/).pop() ?? "db").replace(/\.[^.]*$/, "");
  const name = await ctx.services.prompt({
    title: "Attach database file",
    label: "Name in this connection",
    initial: stem.replace(/[^A-Za-z0-9_]/g, "_"),
    helper: path,
    confirmLabel: "Attach",
    validate: validName,
  });
  if (name === null) return null;
  const n = name.trim();
  const d = ctx.session.dialect;
  if (!(await run(ctx, [`ATTACH ${d.literal(path)} AS ${d.quote(n)}`], homeDatabase(ctx.session), `attach ${n}`))) return null;
  ctx.services.toast({ appearance: "success", title: `Attached ${n}`, description: "It stays attached until this connection closes." });
  return n;
}

export async function createDatabase(ctx: Ctx): Promise<string | null> {
  const d = ctx.session.dialect;
  if (d.family === "duckdb") return attachDuckdbFile(ctx);
  const name = await ctx.services.prompt({
    title: "New database",
    label: "Name",
    confirmLabel: "Create database",
    helper: d.family === "mysql" ? "Uses the server's default character set and collation." : undefined,
    validate: validName,
  });
  if (name === null) return null;
  const n = name.trim();
  if (!(await run(ctx, d.createDatabase(n, {}), homeDatabase(ctx.session), `create ${n}`))) return null;
  ctx.services.toast({ appearance: "success", title: `Created database ${n}` });
  return n;
}

export async function dropDatabase(ctx: Ctx, name: string): Promise<boolean> {
  if (ctx.session.dialect.family === "duckdb") {
    const yes = await ctx.services.confirm({
      title: `Detach ${name}?`,
      body: "It disappears from this connection. Its file stays on disk and can be attached again.",
      confirmLabel: "Detach",
    });
    if (!yes) return false;
    if (!(await run(ctx, ctx.session.dialect.dropDatabase(name, ""), homeDatabase(ctx.session, name), `detach ${name}`))) return false;
    ctx.services.toast({ appearance: "success", title: `Detached ${name}` });
    return true;
  }
  const ok = await confirmByName(
    ctx,
    `Delete the database ${name}?`,
    name,
    "Every table, view and row in it is deleted. This can't be undone.",
    "Delete database",
  );
  if (!ok) return false;
  const d = ctx.session.dialect;
  const statements = d.dropDatabase(name, ctx.session.info.serverVersion);
  if (!(await run(ctx, statements, homeDatabase(ctx.session, name), `delete ${name}`))) return false;
  ctx.services.toast({ appearance: "success", title: `Deleted database ${name}` });
  return true;
}

export async function createSchema(ctx: Ctx, database: string): Promise<string | null> {
  const name = await ctx.services.prompt({ title: `New schema in ${database}`, label: "Name", confirmLabel: "Create schema", validate: validName });
  if (name === null) return null;
  const n = name.trim();
  if (!(await run(ctx, ctx.session.dialect.createSchema(n), database, `create ${n}`))) return null;
  ctx.services.toast({ appearance: "success", title: `Created schema ${n}` });
  return n;
}

export async function dropSchema(ctx: Ctx, database: string, schema: string, objects: number): Promise<boolean> {
  const ok = await confirmByName(
    ctx,
    `Delete the schema ${schema}?`,
    schema,
    objects
      ? `${plural(objects, "table or view", "tables and views")} in it ${objects === 1 ? "is" : "are"} deleted too. This can't be undone.`
      : "This can't be undone.",
    "Delete schema",
  );
  if (!ok) return false;
  if (!(await run(ctx, ctx.session.dialect.dropSchema(schema, true), database, `delete ${schema}`))) return false;
  ctx.services.toast({ appearance: "success", title: `Deleted schema ${schema}` });
  return true;
}
