// The `.meta` and `.body` reservations belong to the client flow only (experience 11.11, 11.15; Req 8.20, 33.2).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(__dirname, "..", "..", "src", "components", "RecordView", "RecordView.module.css"), "utf8");
const tsx = readFileSync(join(__dirname, "..", "..", "src", "components", "RecordView", "RecordView.tsx"), "utf8");

describe("Record reservations", () => {
  it("applies min-height to .meta and .body only when the record is not server-rendered", () => {
    expect(css).toMatch(/\.record:not\(\[data-rendering="server"\]\) \.meta\s*{\s*min-height: 21\.75rem;/);
    expect(css).toMatch(/\.record:not\(\[data-rendering="server"\]\) \.body\s*{\s*min-height: min\(70vh, 640px\);/);
    // No other rule of the file reserves a height for either.
    const withoutScoped = css.replace(/\.record:not\(\[data-rendering="server"\]\) \.(meta|body)\s*{[^}]*}/g, "");
    expect(withoutScoped.match(/\.(meta|body)\s*{[^}]*min-height/g) ?? []).toEqual([]);
  });

  it("marks its rendering on the root, `client` by default", () => {
    expect(tsx).toContain('rendering = "client"');
    expect(tsx).toContain("data-rendering={rendering}");
  });
});
