import { describe, expect, it } from "vitest";
import { chapters } from "./HelpDialogs";
import english from "../../docs/GUIDE.md?raw";
import german from "../../docs/ANLEITUNG.md?raw";
import spanish from "../../docs/GUIA.md?raw";
import french from "../../docs/MANUEL.md?raw";

describe("the manual", () => {
  it("splits at its chapters, with the text before the first as the introduction", () => {
    const m = chapters("# Title\n\nIntro.\n\n## One\n\nFirst.\n\n## Two\n\n- a\n- b\n");
    expect(m.title).toBe("Title");
    expect(m.intro).toContain("Intro.");
    expect(m.chapters.map((c) => c.title)).toEqual(["One", "Two"]);
    expect(m.chapters[1].html).toContain("<li>a</li>");
  });

  it("has the same chapters and shortcuts in every language", () => {
    const all = [english, german, spanish, french].map(chapters);
    const count = all[0].chapters.length;
    expect(count).toBeGreaterThan(10);
    for (const m of all) expect(m.chapters).toHaveLength(count);
    // The shortcut table has a row per key in each translation.
    const rows = (s: string) => s.split("\n").filter((l) => /^\| `/.test(l)).length;
    for (const s of [german, spanish, french]) expect(rows(s)).toBe(rows(english));
  });
});
