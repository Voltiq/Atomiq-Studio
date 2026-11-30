import { describe, expect, it } from "vitest";
import { releaseNotes } from "./UpdateDialog";

describe("the update question", () => {
  it("shows the release's changelog section as its notes", () => {
    const html = releaseNotes("Intro.\r\n\r\n### Added\r\n- **Manual**: in four languages.\r\n");
    expect(html).toContain("<h3>Added</h3>");
    expect(html).toContain("<li><strong>Manual</strong>: in four languages.</li>");
  });

  it("has nothing to show when the release has no notes", () => {
    expect(releaseNotes(undefined)).toBe("");
    expect(releaseNotes("  \n")).toBe("");
  });
});
