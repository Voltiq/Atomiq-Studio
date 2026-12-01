import type { Engine } from "./types";
import { t } from "./i18n";

/**
 * Query plans from every engine, read into one tree the plan view can draw:
 * Postgres `EXPLAIN (FORMAT JSON)`, MySQL / MariaDB `EXPLAIN FORMAT=JSON`
 * (and MariaDB's `ANALYZE FORMAT=JSON`), MySQL's `EXPLAIN ANALYZE` tree
 * text, SQLite's `EXPLAIN QUERY PLAN` rows, DuckDB's JSON plans and
 * SQL Server's XML showplans.
 */

export interface PlanNode {
  /** What the step does: "Seq Scan", "Index lookup", "Sort"… */
  label: string;
  /** On what: table, index, condition. */
  details: string[];
  /** Estimated rows and cost, where the engine gives them. */
  rows: number | null;
  cost: number | null;
  /** Measured, when the statement was actually run (ANALYZE). */
  actualRows: number | null;
  /** Total time of this step including its children, in ms. */
  timeMs: number | null;
  loops: number | null;
  /** Reads every row of a table. */
  fullScan: boolean;
  children: PlanNode[];
}

export interface Plan {
  root: PlanNode;
  analyzed: boolean;
  /** Planning + execution time where reported. */
  totalMs: number | null;
}

function node(label: string, partial: Partial<PlanNode> = {}): PlanNode {
  return {
    label,
    details: [],
    rows: null,
    cost: null,
    actualRows: null,
    timeMs: null,
    loops: null,
    fullScan: false,
    children: [],
    ...partial,
  };
}

const num = (v: unknown): number | null => {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[^\d.eE+-]/g, ""));
  return Number.isFinite(n) ? n : null;
};

// ---------------------------------------------------------------------------
// The statement to run
// ---------------------------------------------------------------------------

export function explainSql(engine: Engine, statement: string, analyze: boolean): string {
  const stmt = statement.trim().replace(/;\s*$/, "");
  switch (engine) {
    case "postgres":
      return `EXPLAIN (FORMAT JSON${analyze ? ", ANALYZE, BUFFERS" : ""}) ${stmt}`;
    case "mariadb":
      return analyze ? `ANALYZE FORMAT=JSON ${stmt}` : `EXPLAIN FORMAT=JSON ${stmt}`;
    case "mysql":
      return analyze ? `EXPLAIN ANALYZE ${stmt}` : `EXPLAIN FORMAT=JSON ${stmt}`;
    case "sqlite":
      return `EXPLAIN QUERY PLAN ${stmt}`;
    case "duckdb":
      return `EXPLAIN ${analyze ? "ANALYZE " : ""}(FORMAT JSON) ${stmt}`;
    case "mssql":
      // Wrapped in SET SHOWPLAN_XML / STATISTICS XML by mssqlPlanStatements.
      return stmt;
  }
}

/**
 * SQL Server returns plans as XML when SHOWPLAN_XML (estimated, without running)
 * or STATISTICS XML (measured) is on. Each SET must be a batch of its own.
 */
export function mssqlPlanStatements(analyze: boolean): { before: string; after: string } {
  const option = analyze ? "STATISTICS XML" : "SHOWPLAN_XML";
  return { before: `SET ${option} ON`, after: `SET ${option} OFF` };
}

export function canAnalyze(engine: Engine): boolean {
  return engine !== "sqlite";
}

// ---------------------------------------------------------------------------
// Postgres
// ---------------------------------------------------------------------------

interface PgPlan {
  "Node Type": string;
  "Relation Name"?: string;
  Alias?: string;
  "Index Name"?: string;
  "Join Type"?: string;
  Strategy?: string;
  "Sort Key"?: string[];
  "Group Key"?: string[];
  "Index Cond"?: string;
  "Hash Cond"?: string;
  "Merge Cond"?: string;
  "Join Filter"?: string;
  Filter?: string;
  "Rows Removed by Filter"?: number;
  "CTE Name"?: string;
  "Subplan Name"?: string;
  "Total Cost"?: number;
  "Plan Rows"?: number;
  "Actual Rows"?: number;
  "Actual Total Time"?: number;
  "Actual Loops"?: number;
  Plans?: PgPlan[];
}

function pgNode(p: PgPlan): PlanNode {
  const label = [p["Join Type"] && /Join|Nested Loop/.test(p["Node Type"]) ? p["Join Type"] : null, p.Strategy && p.Strategy !== "Plain" ? p.Strategy : null, p["Node Type"]]
    .filter(Boolean)
    .join(" ");
  const details: string[] = [];
  if (p["Relation Name"]) details.push(`on ${p["Relation Name"]}${p.Alias && p.Alias !== p["Relation Name"] ? ` ${p.Alias}` : ""}`);
  if (p["Index Name"]) details.push(`using ${p["Index Name"]}`);
  if (p["CTE Name"]) details.push(`CTE ${p["CTE Name"]}`);
  if (p["Subplan Name"]) details.push(p["Subplan Name"]);
  for (const k of ["Index Cond", "Hash Cond", "Merge Cond", "Join Filter", "Filter"] as const) if (p[k]) details.push(`${k.toLowerCase()}: ${p[k]}`);
  if (p["Sort Key"]?.length) details.push(`sort: ${p["Sort Key"].join(", ")}`);
  if (p["Group Key"]?.length) details.push(`group: ${p["Group Key"].join(", ")}`);
  if (p["Rows Removed by Filter"]) details.push(t("{0} rows removed by filter", p["Rows Removed by Filter"].toLocaleString()));
  const loops = p["Actual Loops"] ?? null;
  return node(label, {
    details,
    rows: num(p["Plan Rows"]),
    cost: num(p["Total Cost"]),
    // Postgres reports rows and time per loop; show the totals.
    actualRows: p["Actual Rows"] != null ? p["Actual Rows"] * (loops ?? 1) : null,
    timeMs: p["Actual Total Time"] != null ? p["Actual Total Time"] * (loops ?? 1) : null,
    loops,
    fullScan: p["Node Type"] === "Seq Scan",
    children: (p.Plans ?? []).map(pgNode),
  });
}

export function parsePostgres(text: string): Plan {
  const doc = JSON.parse(text) as { Plan: PgPlan; "Planning Time"?: number; "Execution Time"?: number }[];
  const top = doc[0];
  const analyzed = top["Execution Time"] != null;
  return {
    root: pgNode(top.Plan),
    analyzed,
    totalMs: analyzed ? (top["Planning Time"] ?? 0) + (top["Execution Time"] ?? 0) : null,
  };
}

// ---------------------------------------------------------------------------
// MySQL / MariaDB JSON
// ---------------------------------------------------------------------------

type Json = Record<string, unknown>;

const WRAPPERS: Record<string, string> = {
  ordering_operation: t("Sort"),
  grouping_operation: t("Group"),
  duplicates_removal: t("Distinct"),
  filesort: t("Sort"),
  temporary_table: t("Temporary table"),
  window_functions_computation: t("Window functions"),
  materialized_from_subquery: t("Materialized subquery"),
  union_result: t("Union"),
  read_sorted_file: t("Read sorted file"),
};

const ACCESS: Record<string, string> = {
  ALL: t("Full table scan"),
  index: t("Full index scan"),
  range: t("Index range scan"),
  ref: t("Index lookup"),
  eq_ref: t("Unique index lookup"),
  const: t("Single row (constant)"),
  system: t("Single row (system)"),
  ref_or_null: t("Index lookup (or NULL)"),
  index_merge: t("Index merge"),
  fulltext: t("Full-text search"),
  hash_ALL: t("Hash join scan"),
};

function mysqlTable(tb: Json): PlanNode {
  const access = String(tb.access_type ?? "");
  const details: string[] = [];
  if (tb.table_name) details.push(`on ${tb.table_name}`);
  if (tb.key) details.push(`using ${tb.key}`);
  else if (Array.isArray(tb.possible_keys) && tb.possible_keys.length) details.push(t("could use {0}", (tb.possible_keys as string[]).join(", ")));
  if (tb.attached_condition) details.push(`filter: ${tb.attached_condition}`);
  if (tb.using_index) details.push("index only");
  const cost = tb.cost_info as Json | undefined;
  const children: PlanNode[] = [];
  for (const [k, v] of Object.entries(tb)) {
    if ((k === "materialized_from_subquery" || k === "attached_subqueries") && v) children.push(...mysqlAny(v));
  }
  return node(ACCESS[access] ?? (access ? `${access} access` : t("Table")), {
    details,
    rows: num(tb.rows_examined_per_scan ?? tb.rows),
    cost: num(cost?.prefix_cost ?? cost?.read_cost ?? tb.cost),
    // MariaDB ANALYZE: r_rows per loop, r_total_time_ms in total.
    actualRows: tb.r_rows != null ? (num(tb.r_rows) ?? 0) * (num(tb.r_loops) ?? 1) : null,
    timeMs: num(tb.r_total_time_ms),
    // MariaDB 11+ also estimates how often the table is read ("loops"), e.g. once per joined row.
    loops: num(tb.r_loops ?? tb.loops),
    fullScan: access === "ALL",
    children,
  });
}

/** Any part of a MySQL / MariaDB plan, as zero or more nodes. */
function mysqlAny(v: unknown): PlanNode[] {
  if (Array.isArray(v)) return v.flatMap(mysqlAny);
  if (!v || typeof v !== "object") return [];
  const o = v as Json;
  const parts: PlanNode[] = [];
  let known = false;
  for (const [k, val] of Object.entries(o)) {
    if (!val || typeof val !== "object") continue;
    const inner = val as Json;
    if (k === "table") {
      known = true;
      parts.push(mysqlTable(inner));
    } else if (WRAPPERS[k]) {
      known = true;
      const details = inner.using_filesort ? ["using filesort"] : inner.using_temporary_table ? ["using a temporary table"] : [];
      if (typeof inner.sort_key === "string") details.push(`sort: ${inner.sort_key}`);
      parts.push(node(WRAPPERS[k], { details, timeMs: num(inner.r_total_time_ms), children: mysqlAny(val) }));
    } else if (k === "nested_loop") {
      known = true;
      const joined = mysqlAny(val);
      if (joined.length > 1) parts.push(node(t("Nested loop join"), { children: joined }));
      else parts.push(...joined);
    } else if (
      k === "query_block" ||
      k === "query_specifications" ||
      k === "subqueries" ||
      k === "select_list_subqueries" ||
      k === "having_subqueries" ||
      k === "attached_subqueries"
    ) {
      known = true;
      parts.push(...mysqlAny(val));
    }
  }
  if (o.select_id != null) {
    const cost = o.cost_info as Json | undefined;
    return [node(t("Query block #{0}", String(o.select_id)), { cost: num(cost?.query_cost), timeMs: num(o.r_total_time_ms), children: parts })];
  }
  // Something we don't model: look inside for the parts we do.
  return known ? parts : Object.values(o).flatMap(mysqlAny);
}

export function parseMysqlJson(text: string): Plan {
  const doc = JSON.parse(text) as Json;
  const nodes = mysqlAny(doc);
  const root = nodes.length === 1 ? nodes[0] : node(t("Query"), { children: nodes });
  const block = doc.query_block as Json | undefined;
  const analyzed = block?.r_total_time_ms != null || /"r_rows"/.test(text);
  return { root, analyzed, totalMs: num(block?.r_total_time_ms) };
}

// ---------------------------------------------------------------------------
// MySQL EXPLAIN ANALYZE / FORMAT=TREE text
// ---------------------------------------------------------------------------

/** "-> Filter: (t.a > 1)  (cost=10.2 rows=33) (actual time=0.05..0.3 rows=12 loops=1)" with indentation. */
export function parseMysqlTree(text: string): Plan {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().startsWith("->"));
  const root = node(t("Query"));
  const stack: { depth: number; n: PlanNode }[] = [{ depth: -1, n: root }];
  let analyzed = false;
  for (const line of lines) {
    const depth = line.indexOf("->");
    const body = line.slice(depth + 2).trim();
    const est = /\(cost=([\d.e+]+)(?:\.\.[\d.e+]+)? rows=([\d.e+]+)\)/.exec(body);
    const act = /\(actual time=([\d.]+)\.\.([\d.]+) rows=([\d.e+]+) loops=(\d+)\)/.exec(body);
    if (act) analyzed = true;
    const head = body.replace(/\s*\((cost|actual time)=[^)]*\)/g, "").trim();
    const [label, ...rest] = head.split(/:\s(.+)/s);
    const loops = act ? Number(act[4]) : null;
    const n = node(label.trim(), {
      details: rest[0] ? [rest[0].trim()] : [],
      cost: est ? Number(est[1]) : null,
      rows: est ? Number(est[2]) : null,
      actualRows: act ? Number(act[3]) * (loops ?? 1) : null,
      timeMs: act ? Number(act[2]) * (loops ?? 1) : null,
      loops,
      fullScan: /^Table scan/i.test(label),
    });
    while (stack.length > 1 && stack[stack.length - 1].depth >= depth) stack.pop();
    stack[stack.length - 1].n.children.push(n);
    stack.push({ depth, n });
  }
  const top = root.children.length === 1 ? root.children[0] : root;
  return { root: top, analyzed, totalMs: analyzed ? top.timeMs : null };
}

// ---------------------------------------------------------------------------
// SQLite EXPLAIN QUERY PLAN
// ---------------------------------------------------------------------------

export function parseSqlite(rows: { id: number; parent: number; detail: string }[]): Plan {
  const root = node(t("Query"));
  const byId = new Map<number, PlanNode>([[0, root]]);
  for (const r of rows) {
    const d = r.detail.trim();
    const scan = /^SCAN (\S+)(.*)$/i.exec(d);
    const search = /^SEARCH (\S+)(.*)$/i.exec(d);
    let n: PlanNode;
    if (search) {
      n = node(t("Index search"), { details: [`on ${search[1]}`, ...(search[2].trim() ? [search[2].trim().replace(/^USING /i, "using ")] : [])] });
    } else if (scan) {
      const viaIndex = /USING (COVERING )?INDEX/i.test(scan[2]);
      n = node(viaIndex ? t("Full index scan") : t("Full table scan"), {
        details: [`on ${scan[1]}`, ...(scan[2].trim() ? [scan[2].trim().replace(/^USING /i, "using ")] : [])],
        fullScan: !viaIndex && !/^CONSTANT ROW$/i.test(scan[1]),
      });
    } else if (/^USE TEMP B-TREE FOR (.*)$/i.test(d)) {
      n = node(t("Temporary sort"), { details: [d.replace(/^USE TEMP B-TREE FOR /i, "for ")] });
    } else {
      n = node(d.charAt(0) + d.slice(1).toLowerCase());
    }
    (byId.get(r.parent) ?? root).children.push(n);
    byId.set(r.id, n);
  }
  return { root: root.children.length === 1 ? root.children[0] : root, analyzed: false, totalMs: null };
}

// ---------------------------------------------------------------------------
// DuckDB EXPLAIN (FORMAT JSON) and EXPLAIN ANALYZE (FORMAT JSON)
// ---------------------------------------------------------------------------

/** Steps that only wrap the query when it's measured. */
const DUCK_WRAPPERS = new Set(["RESULT_COLLECTOR", "EXECUTE", "EXPLAIN_ANALYZE", "QUERY"]);

type DuckNode = {
  name?: string;
  type?: string;
  operator_type?: string;
  operator_name?: string;
  extra_info?: Record<string, unknown>;
  children?: DuckNode[];
  timing?: number;
  operator_timing?: number;
  operator_cardinality?: number;
  cardinality?: number;
  /** DuckDB 2: rows out of this step, and rows a scan read. */
  intermediate_rows?: number;
  rows_scanned?: number;
};

/** "HASH_GROUP_BY" → "Hash group by". */
function duckLabel(raw: string): string {
  const words = raw.trim().replace(/_/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function duckNodes(n: DuckNode, analyzed: boolean): PlanNode[] {
  const raw = n.name ?? n.operator_name ?? n.operator_type ?? n.type ?? "Step";
  const kids = (n.children ?? []).flatMap((c) => duckNodes(c, analyzed));
  if (DUCK_WRAPPERS.has(raw.trim().toUpperCase())) return kids;
  const info = n.extra_info ?? {};
  const details: string[] = [];
  for (const [k, v] of Object.entries(info)) {
    if (k === "Estimated Cardinality") continue;
    const text = Array.isArray(v) ? v.join(", ") : String(v ?? "");
    if (text.trim()) details.push(`${k}: ${text.length > 160 ? `${text.slice(0, 157)}…` : text}`);
  }
  if (analyzed && n.rows_scanned != null) details.push(t("Rows read: {0}", n.rows_scanned));
  const self = n.operator_timing ?? n.timing;
  const timeMs = analyzed && self != null ? self * 1000 + kids.reduce((sum, c) => sum + (c.timeMs ?? 0), 0) : null;
  const scan = /^(SEQ_SCAN|TABLE_SCAN)/i.test(raw.trim());
  return [
    node(duckLabel(raw), {
      details,
      rows: num(info["Estimated Cardinality"]),
      actualRows: analyzed ? num(n.operator_cardinality ?? n.cardinality ?? n.intermediate_rows) : null,
      timeMs,
      fullScan: scan && !("Filters" in info) && !("Filter" in info),
      children: kids,
    }),
  ];
}

export function parseDuckdb(text: string): Plan {
  const doc = JSON.parse(text) as DuckNode[] | (DuckNode & { operator?: DuckNode[]; latency?: number; query?: { latency?: number } });
  const analyzed = !Array.isArray(doc);
  const tops: DuckNode[] = Array.isArray(doc) ? doc : (doc.operator ?? doc.children ?? []);
  const nodes = tops.flatMap((t) => duckNodes(t, analyzed));
  const root = nodes.length === 1 ? nodes[0] : node(t("Query"), { children: nodes });
  const latency = Array.isArray(doc) ? null : num(doc.latency ?? doc.query?.latency);
  return { root, analyzed, totalMs: latency != null ? latency * 1000 : analyzed ? root.timeMs : null };
}

// ---------------------------------------------------------------------------
// Reading a plan
// ---------------------------------------------------------------------------

/** Time spent in this step alone, without its children. */
export function selfTime(n: PlanNode): number | null {
  if (n.timeMs == null) return null;
  const kids = n.children.reduce((sum, c) => sum + (c.timeMs ?? 0), 0);
  return Math.max(0, n.timeMs - kids);
}

/** Estimates off by 10x or more: the planner is working from bad statistics. */
export function misestimated(n: PlanNode): boolean {
  if (n.rows == null || n.actualRows == null) return false;
  const a = Math.max(1, n.actualRows);
  const e = Math.max(1, n.rows * (n.loops ?? 1));
  return a / e >= 10 || e / a >= 10;
}

/** The step that costs the most on its own: by measured time, else by estimated cost. */
export function hottest(root: PlanNode): PlanNode | null {
  let best: PlanNode | null = null;
  let bestScore = 0;
  const visit = (n: PlanNode) => {
    const score = selfTime(n) ?? (n.cost != null ? n.cost - n.children.reduce((s, c) => s + (c.cost ?? 0), 0) : 0);
    if (score > bestScore) {
      best = n;
      bestScore = score;
    }
    n.children.forEach(visit);
  };
  visit(root);
  return best;
}

// ---------------------------------------------------------------------------
// SQL Server: showplan XML
// ---------------------------------------------------------------------------

interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

function decodeXml(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
    if (e[0] === "#") return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENTITIES[e] ?? m;
  });
}

/** Just enough XML for showplans: elements and attributes; text content is ignored. */
export function parseXml(text: string): XmlNode {
  const root: XmlNode = { name: "#document", attrs: {}, children: [] };
  const stack = [root];
  const tag = /<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g;
  for (const m of text.matchAll(tag)) {
    if (!m[2]) continue;
    const [, closing, name, attrText, selfClosing] = m;
    if (closing) {
      while (stack.length > 1 && stack.pop()!.name !== name) {
        /* unwind to the matching element */
      }
      continue;
    }
    const attrs: Record<string, string> = {};
    for (const a of attrText.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = decodeXml(a[2] ?? a[3] ?? "");
    const el: XmlNode = { name: name.replace(/^\w+:/, ""), attrs, children: [] };
    stack[stack.length - 1].children.push(el);
    if (!selfClosing) stack.push(el);
  }
  return root;
}

function* descendants(n: XmlNode, stopAt?: string): Generator<XmlNode> {
  for (const c of n.children) {
    yield c;
    if (c.name !== stopAt) yield* descendants(c, stopAt);
  }
}

/** RelOps directly under this one, not those nested deeper in a child RelOp. */
function childOps(op: XmlNode): XmlNode[] {
  return [...descendants(op, "RelOp")].filter((n) => n.name === "RelOp");
}

const SCANS = new Set(["Table Scan", "Clustered Index Scan", "Index Scan", "Columnstore Index Scan"]);

function mssqlNode(op: XmlNode): PlanNode {
  const a = op.attrs;
  const physical = a.PhysicalOp ?? "Operator";
  const logical = a.LogicalOp;
  const label = logical && logical !== physical && !physical.includes(logical) ? `${physical} (${logical})` : physical;
  const own = [...descendants(op, "RelOp")].filter((n) => n.name !== "RelOp");
  const details: string[] = [];
  const object = own.find((n) => n.name === "Object" && (n.attrs.Table || n.attrs.Index));
  if (object) {
    const strip = (v?: string) => (v ?? "").replace(/^\[|\]$/g, "");
    if (object.attrs.Table) details.push(`on ${[object.attrs.Schema, object.attrs.Table].filter(Boolean).map(strip).join(".")}`);
    if (object.attrs.Index) details.push(`using ${strip(object.attrs.Index)}`);
  }
  for (const kind of ["SeekPredicates", "Predicate"]) {
    const holder = own.find((n) => n.name === kind);
    const scalar = holder && [...descendants(holder)].find((n) => n.name === "ScalarOperator" && n.attrs.ScalarString);
    if (scalar) details.push(`${kind === "Predicate" ? "filter" : "seek"}: ${scalar.attrs.ScalarString}`);
  }
  const threads = own.filter((n) => n.name === "RunTimeCountersPerThread");
  const sum = (key: string) => (threads.length ? threads.reduce((t, n) => t + (num(n.attrs[key]) ?? 0), 0) : null);
  const max = (key: string) => (threads.length ? Math.max(...threads.map((n) => num(n.attrs[key]) ?? 0)) : null);
  return node(label, {
    details,
    rows: num(a.EstimateRows),
    cost: num(a.EstimatedTotalSubtreeCost),
    actualRows: sum("ActualRows"),
    timeMs: threads.some((n) => n.attrs.ActualElapsedms != null) ? max("ActualElapsedms") : null,
    loops: sum("ActualExecutions"),
    fullScan: SCANS.has(physical),
    children: childOps(op).map(mssqlNode),
  });
}

export function parseMssql(xml: string): Plan {
  const doc = parseXml(xml);
  const statements = [...descendants(doc)].filter((n) => n.name.startsWith("Stmt"));
  const withPlan = statements.find((s) => s.children.some((c) => c.name === "QueryPlan")) ?? statements[0];
  if (!withPlan) throw new Error(t("The server returned no plan."));
  const queryPlan = withPlan.children.find((c) => c.name === "QueryPlan");
  const top = queryPlan ? childOps(queryPlan)[0] : undefined;
  const root = top
    ? mssqlNode(top)
    : node(withPlan.attrs.StatementType ?? "Statement", { details: withPlan.attrs.StatementText ? [withPlan.attrs.StatementText.trim()] : [] });
  const analyzed = [...descendants(doc)].some((n) => n.name === "RunTimeInformation");
  const times = queryPlan && [...descendants(queryPlan, "RelOp")].find((n) => n.name === "QueryTimeStats");
  return { root, analyzed, totalMs: num(times?.attrs.ElapsedTime) ?? (analyzed ? root.timeMs : null) };
}
