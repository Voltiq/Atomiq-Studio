/**
 * Browser preview backend. `npm run dev` outside Tauri has no Rust side, so
 * this answers the same commands with a real SQLite engine compiled to WASM
 * and a small demo database. Only loaded in development, never shipped.
 */
import initSqlJs, { type Database } from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import type { CellValue, ResultColumn, StatementResult, ValueKind } from "./types";

const SEED = `
CREATE TABLE customers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  country TEXT,
  plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro', 'team')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  sku TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  stock INTEGER NOT NULL DEFAULT 0,
  attributes TEXT
);
CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  customer_id INTEGER NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending',
  total_cents INTEGER NOT NULL,
  placed_at TEXT NOT NULL
);
CREATE TABLE order_items (
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL,
  PRIMARY KEY (order_id, product_id)
);
CREATE INDEX idx_orders_customer ON orders(customer_id);
CREATE INDEX idx_orders_status ON orders(status, placed_at);
CREATE VIEW revenue_by_country AS
  SELECT c.country, COUNT(o.id) AS orders, SUM(o.total_cents) / 100.0 AS revenue
  FROM customers c JOIN orders o ON o.customer_id = c.id
  GROUP BY c.country ORDER BY revenue DESC;
`;

const FIRST = [
  "Ada",
  "Linus",
  "Grace",
  "Ken",
  "Margaret",
  "Dennis",
  "Barbara",
  "Edsger",
  "Frances",
  "Donald",
  "Radia",
  "Tim",
  "Anita",
  "Guido",
  "Sophie",
  "Bjarne",
];
const LAST = [
  "Lovelace",
  "Torvalds",
  "Hopper",
  "Thompson",
  "Hamilton",
  "Ritchie",
  "Liskov",
  "Dijkstra",
  "Allen",
  "Knuth",
  "Perlman",
  "Berners-Lee",
  "Borg",
  "van Rossum",
  "Wilson",
  "Stroustrup",
];
const COUNTRIES = ["DE", "US", "GB", "FR", "NL", "SE", "JP", "CA", null];
const PLANS = ["free", "pro", "team"];
const STATUSES = ["pending", "paid", "shipped", "delivered", "refunded"];

function seed(db: Database) {
  db.run(SEED);
  let rnd = 42;
  const next = () => (rnd = (rnd * 1103515245 + 12345) % 2147483648) / 2147483648;
  const pick = <T>(list: T[]) => list[Math.floor(next() * list.length)];
  db.run("BEGIN");
  for (let i = 0; i < 240; i++) {
    const first = pick(FIRST);
    const last = pick(LAST);
    db.run("INSERT INTO customers (name, email, country, plan, created_at) VALUES (?, ?, ?, ?, ?)", [
      `${first} ${last}`,
      `${first}.${last}.${i}@example.com`.toLowerCase().replace(/\s/g, ""),
      pick(COUNTRIES),
      pick(PLANS),
      new Date(Date.UTC(2025, 0, 1) + next() * 3e10).toISOString().replace("T", " ").slice(0, 19),
    ]);
  }
  for (let i = 1; i <= 60; i++) {
    db.run("INSERT INTO products VALUES (?, ?, ?, ?, ?, ?)", [
      i,
      `SKU-${String(1000 + i)}`,
      `${pick(["Graphite", "Porcelain", "Violet", "Quiet", "Atomic"])} ${pick(["Mug", "Notebook", "Keyboard", "Lamp", "Hoodie", "Poster"])}`,
      Math.round(500 + next() * 15000),
      Math.floor(next() * 400),
      next() > 0.5 ? JSON.stringify({ colour: pick(["black", "white", "violet"]), size: pick(["S", "M", "L"]) }) : null,
    ]);
  }
  for (let i = 1; i <= 1200; i++) {
    const total = Math.round(800 + next() * 40000);
    db.run("INSERT INTO orders (customer_id, status, total_cents, placed_at) VALUES (?, ?, ?, ?)", [
      1 + Math.floor(next() * 240),
      pick(STATUSES),
      total,
      new Date(Date.UTC(2025, 3, 1) + next() * 2.2e10).toISOString().replace("T", " ").slice(0, 19),
    ]);
    const n = 1 + Math.floor(next() * 3);
    const used = new Set<number>();
    for (let k = 0; k < n; k++) {
      const p = 1 + Math.floor(next() * 60);
      if (used.has(p)) continue;
      used.add(p);
      db.run("INSERT INTO order_items VALUES (?, ?, ?)", [i, p, 1 + Math.floor(next() * 4)]);
    }
  }
  db.run("COMMIT");
}

const DEMO_CONNECTION = {
  id: "demo-sqlite",
  name: "Demo shop",
  engine: "sqlite",
  host: "",
  port: 0,
  user: "",
  savePassword: false,
  database: "",
  ssl: "prefer",
  file: "demo-shop.db",
  readOnly: false,
  color: "purple",
};

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function toCell(v: unknown, textLimit: number): CellValue {
  if (v === null || v === undefined) return null;
  if (v instanceof Uint8Array) {
    const shown = v.subarray(0, 256);
    return { hex: hex(shown), len: v.length, truncated: v.length > shown.length };
  }
  const s = String(v);
  return s.length > textLimit ? { text: s.slice(0, textLimit), len: s.length, truncated: true } : s;
}

function kindOf(v: unknown): ValueKind {
  if (typeof v === "number") return "number";
  if (v instanceof Uint8Array) return "binary";
  return "text";
}

interface RunArgs {
  statements: string[];
  options: { maxRows?: number; continueOnError?: boolean; textLimit?: number; transaction?: boolean } | null;
}

export async function installMockBackend() {
  const SQL = await initSqlJs({ locateFile: () => wasmUrl });
  const db = new SQL.Database();
  seed(db);
  let inTx = false;
  const secrets = new Map<string, string>();

  try {
    const key = "atomiq-studio.connections.v1";
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify([DEMO_CONNECTION]));
  } catch {
    // No storage: the preview just starts without the demo connection.
  }

  function runOne(sql: string, index: number, maxRows: number, textLimit: number): StatementResult {
    const started = performance.now();
    const result: StatementResult = {
      index,
      columns: [],
      rows: [],
      hasRows: false,
      truncated: false,
      rowCount: 0,
      affectedRows: null,
      lastInsertId: null,
      warnings: 0,
      message: null,
      durationMs: 0,
      error: null,
    };
    try {
      const stmt = db.prepare(sql);
      const names = stmt.getColumnNames();
      const kinds: (ValueKind | null)[] = names.map(() => null);
      while (stmt.step()) {
        if (result.rows.length >= maxRows) {
          // Like the real backend: stop at the limit.
          result.truncated = true;
          break;
        }
        const row = stmt.get();
        result.rowCount++;
        row.forEach((v, i) => {
          if (kinds[i] === null && v !== null) kinds[i] = kindOf(v);
        });
        result.rows.push(row.map((v) => toCell(v, textLimit)));
      }
      stmt.free();
      result.hasRows = names.length > 0;
      result.columns = names.map((name, i): ResultColumn => ({ name, typeName: "", kind: kinds[i] ?? "text" }));
      if (!result.hasRows) {
        result.affectedRows = db.getRowsModified();
        const word = sql.trim().split(/\s+/)[0]?.toUpperCase();
        if (word === "BEGIN") inTx = true;
        if (word === "COMMIT" || word === "END" || word === "ROLLBACK") inTx = false;
      }
    } catch (e) {
      result.error = { message: e instanceof Error ? e.message : String(e), code: null, position: null, detail: null, hint: null };
    }
    result.durationMs = Math.round((performance.now() - started) * 100) / 100;
    return result;
  }

  const handlers: Record<string, (args: any) => unknown> = {
    db_connect: ({ config }) => {
      if (config.engine !== "sqlite")
        throw "The browser preview can only open the demo SQLite database. Run the desktop app (npm run tauri dev) for servers.";
      return { sessionId: "mock-session", serverVersion: "3.49 (WASM preview)", database: null, encrypted: false, tunneled: false };
    },
    db_test: (args) => handlers.db_connect(args),
    db_disconnect: () => null,
    db_disconnect_all: () => null,
    db_release: () => null,
    db_cancel: () => null,
    db_run: ({ statements, options }: RunArgs) => {
      const maxRows = options?.maxRows ?? 1000;
      const textLimit = options?.textLimit ?? 256 * 1024;
      const results: StatementResult[] = [];
      const tx = !!options?.transaction;
      if (tx) db.run("SAVEPOINT atomiq_run");
      let failed = false;
      statements.forEach((sql, i) => {
        if (failed && !options?.continueOnError) return;
        const r = runOne(sql, i, maxRows, textLimit);
        results.push(r);
        if (r.error) failed = true;
      });
      if (tx) {
        if (failed) db.run("ROLLBACK TO atomiq_run");
        db.run("RELEASE atomiq_run");
      }
      return { results, database: null, inTransaction: inTx };
    },
    db_export: () => {
      throw "Exporting files needs the desktop app.";
    },
    secret_set: ({ key, value }) => void secrets.set(key, value),
    secret_get: ({ key }) => secrets.get(key) ?? null,
    secret_delete: ({ key }) => void secrets.delete(key),
    import_source: ({ kind, path }) => {
      // Sample settings, so the import dialog can be tried in a browser.
      if (kind === "dbeaver")
        return {
          path: path ?? "C:\\Users\\you\\AppData\\Roaming\\DBeaverData\\workspace6\\General\\.dbeaver",
          texts: [
            JSON.stringify({
              connections: {
                "mariadb-1": {
                  provider: "mysql",
                  driver: "mariaDB",
                  name: "Shop (production)",
                  folder: "Production",
                  "read-only": true,
                  configuration: {
                    host: "db.shop.internal",
                    port: "3306",
                    database: "shop",
                    type: "prod",
                    handlers: {
                      ssh_tunnel: { enabled: true, properties: { host: "bastion.shop.example", port: 22, authType: "PASSWORD" } },
                    },
                  },
                },
                "postgres-2": {
                  provider: "postgresql",
                  driver: "postgres-jdbc",
                  name: "Analytics",
                  folder: "Production",
                  configuration: { host: "pg.analytics.internal", port: "5432", database: "warehouse" },
                },
                "sqlite-3": { provider: "generic", driver: "sqlite_jdbc", name: "Demo file", configuration: { url: "jdbc:sqlite:demo.db" } },
                "mssql-4": { provider: "sqlserver", driver: "mssql_jdbc", name: "Old ERP", configuration: { host: "erp01" } },
              },
            }),
          ],
          credentials: JSON.stringify({
            "mariadb-1": { "#connection": { user: "shop_ro", password: "x" }, "network/ssh_tunnel": { user: "deploy", password: "y" } },
            "postgres-2": { "#connection": { user: "analyst", password: "z" } },
          }),
          credentialsError: null,
        };
      if (kind === "heidisql")
        return {
          path: "HKEY_CURRENT_USER\\Software\\HeidiSQL\\Servers",
          texts: [
            [
              "Servers\\Local MariaDB\\Host<|||>1<|||>127.0.0.1",
              "Servers\\Local MariaDB\\User<|||>1<|||>root",
              "Servers\\Local MariaDB\\NetType<|||>3<|||>0",
              "Servers\\Local MariaDB\\LibraryOrProvider<|||>1<|||>libmariadb.dll",
              "Servers\\Local MariaDB\\Password<|||>1<|||>7668667568773",
            ].join("\n"),
          ],
          credentials: null,
          credentialsError: null,
        };
      return path ? { path, texts: ["localhost:5432:*:postgres:secret"], credentials: null, credentialsError: null } : null;
    },
    "plugin:dialog|open": () => null,
    "plugin:dialog|save": () => null,
    // Open the preview with ?update to see the start-up question about a newer version.
    "plugin:updater|check": () =>
      new URLSearchParams(location.search).has("update")
        ? {
            rid: 1,
            currentVersion: "1.0.0",
            version: "9.9.9",
            date: new Date().toISOString(),
            body: "A preview of the update question.\n\n### Added\n- **Something new**: what it does for you.\n- Another change, with `code`.\n\n### Fixed\n- A bug that's gone.",
            rawJson: {},
          }
        : null,
    "plugin:updater|download_and_install": async ({ onEvent }: { onEvent?: { id: number } }) => {
      const send = (index: number, message: unknown) => onEvent && callbacks.get(onEvent.id)?.({ index, message });
      send(0, { event: "Started", data: { contentLength: 100 } });
      for (let i = 1; i <= 10; i++) {
        await new Promise((r) => setTimeout(r, 250));
        send(i, { event: "Progress", data: { chunkLength: 10 } });
      }
      send(11, { event: "Finished" });
    },
  };

  const callbacks = new Map<number, (e: unknown) => void>();
  let nextCb = 1;
  (window as any).__TAURI_INTERNALS__ = {
    transformCallback: (cb: (e: unknown) => void) => {
      const id = nextCb++;
      callbacks.set(id, cb);
      return id;
    },
    unregisterCallback: (id: number) => callbacks.delete(id),
    invoke: async (cmd: string, args: any) => {
      const handler = handlers[cmd];
      // Window plumbing (show, theme, background) has nothing to do in a browser.
      if (!handler) return null;
      return handler(args ?? {});
    },
    metadata: { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } },
  };
  (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
}
