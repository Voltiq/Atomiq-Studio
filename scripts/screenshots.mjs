// README screenshots, taken from the interface in the browser (`npm run dev`, on the SQLite demo
// database) with headless Edge:
//   npm run dev            (in another terminal)
//   node scripts/screenshots.mjs
// Writes docs/screenshots/*.png. Uses the DevTools protocol directly, so it needs nothing installed.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const URL = process.env.ATOMIQ_URL || "http://localhost:1420";
const EDGE = process.env.EDGE || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
const OUT = "docs/screenshots";
const PORT = 9333;
const WIDTH = 1440;
const HEIGHT = 900;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function browser() {
  const profile = mkdtempSync(join(tmpdir(), "atomiq-shots-"));
  const edge = spawn(EDGE, [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    "--hide-scrollbars",
    "--force-color-profile=srgb",
    "about:blank",
  ]);
  let targets;
  for (let i = 0; i < 50 && !targets; i++) {
    await sleep(200);
    targets = await fetch(`http://127.0.0.1:${PORT}/json/list`).then(
      (r) => r.json(),
      () => null,
    );
  }
  const page = targets.find((t) => t.type === "page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0;
  const waiting = new Map();
  ws.addEventListener("message", (e) => {
    const msg = JSON.parse(e.data);
    if (msg.id && waiting.has(msg.id)) {
      const { resolve, reject } = waiting.get(msg.id);
      waiting.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const n = ++id;
      waiting.set(n, { resolve, reject });
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  const close = () => {
    ws.close();
    edge.kill();
    setTimeout(() => rmSync(profile, { recursive: true, force: true }), 500);
  };
  return { send, close };
}

const { send, close } = await browser();

const evaluate = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
};
const key = async (k, modifiers = 0, code = k) => {
  const vk = { Enter: 13, Escape: 27, ArrowDown: 40, ArrowRight: 39, Delete: 46, F1: 112, F2: 113 }[k] ?? k.toUpperCase().charCodeAt(0);
  const text = k === "Enter" ? "\r" : undefined;
  await send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, modifiers, text });
  await send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, modifiers });
};
const CTRL = 2;
const type = (text) => send("Input.insertText", { text });
const click = (selector, index = 0) =>
  evaluate(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].filter((e) => e.offsetParent)[${index}];
    if (!el) throw new Error("Nothing matches ${selector.replace(/"/g, "'")}");
    el.scrollIntoView({ block: "nearest" });
    el.click();
  })()`);
const clickText = (selector, text) =>
  evaluate(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((e) => e.offsetParent && e.textContent.trim() === ${JSON.stringify(text)});
    if (!el) throw new Error("No ${selector} reads ${text}");
    el.click();
  })()`);
const dblclickCell = (row, col) =>
  evaluate(`(() => {
    const cell = document.querySelector('.grid [aria-rowindex="${row + 2}"] [aria-colindex="${col + 1}"]');
    cell.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  })()`);
const waitFor = async (expression, ms = 8000) => {
  for (let t = 0; t < ms; t += 100) {
    if (await evaluate(`!!(${expression})`)) return;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${expression}`);
};
const shot = async (name) => {
  await sleep(400);
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, "base64"));
  console.log(`wrote ${OUT}/${name}.png`);
};
const setTheme = async (theme) => {
  await evaluate(`(() => {
    const s = JSON.parse(localStorage.getItem("atomiq-studio.settings.v1") || "{}");
    s.theme = ${JSON.stringify(theme)};
    s.maxResultRows = 1000;
    localStorage.setItem("atomiq-studio.settings.v1", JSON.stringify(s));
    localStorage.removeItem("atomiq-studio.tabs.v1");
  })()`);
  await send("Page.reload");
  await waitFor(`document.querySelector(".welcome")`);
  await sleep(500);
};
const connect = async () => {
  await click(".welcome .conn-card, .welcome button");
  await waitFor(`document.querySelector(".tree [role=treeitem][aria-level='2']")`);
};
const openTable = async (name) => {
  await key("p", CTRL, "KeyP");
  await type(name);
  await sleep(300);
  await key("Enter");
  await waitFor(`document.querySelector(".grid .grid-cell")`);
  await sleep(300);
};

try {
  mkdirSync(OUT, { recursive: true });
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: WIDTH, height: HEIGHT, deviceScaleFactor: 1, mobile: false });
  await send("Page.navigate", { url: URL });
  await waitFor(`document.querySelector(".app")`, 20000);

  // 1. A table with staged edits, in the dark theme.
  await setTheme("dark");
  await connect();
  await openTable("orders");
  await dblclickCell(1, 2);
  await key("a", CTRL, "KeyA");
  await type("cancelled");
  await key("Enter");
  await dblclickCell(4, 2);
  await key("a", CTRL, "KeyA");
  await type("refunded");
  await key("Enter");
  await evaluate(
    `document.querySelector('.grid [aria-rowindex="9"] .grid-gutter').dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }))`,
  );
  await key("Delete", 0, "Delete");
  await click(".grid [aria-rowindex='4'] [aria-colindex='3']");
  await shot("table-edits");

  // 2. A query with its result, in the light theme.
  await setTheme("light");
  await connect();
  await key("t", CTRL, "KeyT");
  await waitFor(`document.querySelector(".cm-content")`);
  await evaluate(`document.querySelector(".cm-content").focus()`);
  await type(
    "SELECT c.name, count(o.id) AS orders, round(sum(o.total_cents) / 100.0, 2) AS spent\nFROM customers c\nJOIN orders o ON o.customer_id = c.id\nGROUP BY c.id\nORDER BY spent DESC\nLIMIT 50",
  );
  await key("Escape", 0, "Escape");
  await key("Enter", CTRL, "Enter");
  await waitFor(`document.querySelector(".results .grid .grid-cell")`);
  await clickText(".results button", "Chart");
  await waitFor(`document.querySelector(".chart svg")`);
  // Plot what the query sorts by.
  await clickText(".chart-controls button", "spent");
  await clickText(".chart-controls button", "orders");
  await shot("query");

  // 3. The ER diagram, dark again.
  await setTheme("dark");
  await connect();
  await key("p", CTRL | 8, "KeyP");
  await type("ER diagram");
  await sleep(300);
  await key("Enter");
  await waitFor(`document.querySelector(".erd svg, svg.erd")`);
  await sleep(800);
  await shot("er-diagram");

  // 4. The manual.
  await key("F1", 0, "F1");
  await waitFor(`document.querySelector(".manual-text")`);
  await evaluate(`document.activeElement?.blur()`);
  await shot("manual");
} catch (e) {
  await shot("failed").catch(() => {});
  throw e;
} finally {
  close();
}
