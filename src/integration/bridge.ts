// Talks to the bridge example (src-tauri/src/bridge.rs): the app's database commands without a
// window. setup.ts points Tauri's `invoke` here, so the interface's own code runs against real servers.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
}

let child: ChildProcessWithoutNullStreams | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();

function bridgePath(): string {
  if (process.env.ATOMIQ_BRIDGE) return process.env.ATOMIQ_BRIDGE;
  const target = process.env.CARGO_TARGET_DIR || join("src-tauri", "target");
  return join(target, "debug", "examples", process.platform === "win32" ? "bridge.exe" : "bridge");
}

function start(): ChildProcessWithoutNullStreams {
  const path = bridgePath();
  if (!existsSync(path)) throw new Error(`No test bridge at ${path}. Build it: cargo build --manifest-path src-tauri/Cargo.toml --example bridge`);
  const c = spawn(path, [], { stdio: ["pipe", "pipe", "pipe"] });
  createInterface({ input: c.stdout }).on("line", (line) => {
    const msg = JSON.parse(line) as { id: number; ok: boolean; value?: unknown; error?: string };
    const p = pending.get(msg.id);
    if (!p) return;
    pending.delete(msg.id);
    if (msg.ok) p.resolve(msg.value ?? null);
    else p.reject(msg.error);
  });
  c.stderr.on("data", (d) => process.stderr.write(d));
  c.on("exit", (code) => {
    for (const p of pending.values()) p.reject(`The test bridge stopped (${code})`);
    pending.clear();
    child = null;
  });
  return c;
}

/** What Tauri's `invoke` does in the app. Errors come back as the command's message, as there. */
export function invoke<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  child ??= start();
  const id = nextId++;
  const line = JSON.stringify({ id, cmd, args });
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    child!.stdin.write(`${line}\n`);
  });
}

/** Closes every session and lets the bridge exit. */
export async function stopBridge(): Promise<void> {
  const c = child;
  if (!c) return;
  await new Promise<void>((resolve) => {
    c.once("exit", () => resolve());
    c.stdin.end();
  });
}
