import { afterEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isValidElement } from "react";
import { de } from "./de";
import { es } from "./es";
import { fr } from "./fr";
import { BACKEND_TEXT } from "./backendText";
import { setLanguage, t, te, tx } from "./i18n";

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    if (statSync(p).isDirectory()) return n === "integration" ? [] : files(p);
    return /\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n) && !/^(de|es|fr|mock)\.ts$/.test(n) ? [p] : [];
  });
}

/** Every text the interface shows: what goes to t() and tx(), the words plural() counts, and the backend's sentences. */
function interfaceStrings(): Set<string> {
  const keys = new Set<string>(BACKEND_TEXT);
  for (const f of files("src")) {
    const src = readFileSync(f, "utf8");
    for (const m of src.matchAll(/\btx?\(\s*"((?:[^"\\]|\\.)*)"/g)) keys.add(JSON.parse(`"${m[1]}"`));
    for (const m of src.matchAll(/\bplural\((?:[^,()]|\([^()]*\))*,\s*"([^"]+)"(?:,\s*"([^"]+)")?\)/g)) keys.add(m[1]).add(m[2] ?? `${m[1]}s`);
  }
  return keys;
}

const TABLES = { German: de, Spanish: es, French: fr };

describe.each(Object.entries(TABLES))("%s", (_name, table) => {
  it("translates every interface string", () => {
    const missing = [...interfaceStrings()].filter((k) => !(k in table));
    expect(missing).toEqual([]);
  });

  it("keeps placeholders, and the ellipsis of commands that ask for more", () => {
    for (const [en, tr] of Object.entries(table)) {
      const want = (en.match(/\{\d\}/g) ?? []).sort().join();
      expect((tr.match(/\{\d\}/g) ?? []).sort().join(), en).toBe(want);
      expect(tr.endsWith("…"), en).toBe(en.endsWith("…"));
      expect(tr.trim().length, en).toBeGreaterThan(0);
    }
  });

  it("has nothing the interface no longer uses", () => {
    const used = interfaceStrings();
    expect(Object.keys(table).filter((k) => !used.has(k))).toEqual([]);
  });
});

describe("translation", () => {
  afterEach(() => setLanguage("en"));

  it("fills in placeholders, in the order the language puts them", () => {
    expect(t("Rows {0}–{1}", 1, 100)).toBe("Rows 1–100");
    setLanguage("de");
    expect(t("Delete the table {0}?", "orders")).toBe(de["Delete the table {0}?"].replace("{0}", "orders"));
  });

  it("keeps elements in a translated sentence", () => {
    setLanguage("de");
    const node = tx("{0} is a SQL Server address.", "host\\INSTANCE");
    expect(isValidElement(node)).toBe(true);
  });

  it("translates the backend's messages, with their names and causes put back", () => {
    setLanguage("de");
    const key = "Couldn't read the SSH key {0}: {1}";
    expect(te("Couldn't read the SSH key C:\\keys\\id: access denied")).toBe(de[key].replace("{0}", "C:\\keys\\id").replace("{1}", "access denied"));
    // The longer sentence wins over the shorter one it starts with.
    const long = "Couldn't set up encryption: {0}. If the server uses a self-signed certificate, set Encryption to “Prefer” or “Require”.";
    expect(te(long.replace("{0}", "bad cert"))).toBe(de[long].replace("{0}", "bad cert"));
    // A server's own message stays as it is.
    expect(te('ERROR: relation "x" does not exist')).toBe('ERROR: relation "x" does not exist');
  });
});
