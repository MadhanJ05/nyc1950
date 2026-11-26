// Build-output secret scan, app/scripts/secret-scan.mjs (nyc-map task 3.14, Req 10.9).
//
// Runs the script on a hand-made `.next` tree under tests/results/tmp/ (deleted after each test). No build, no network.
// The key is an obvious fake; the script must never print it.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { makeTmpDir } from "../ui/tmpDir";

const SCRIPT = fileURLToPath(new URL("../../scripts/secret-scan.mjs", import.meta.url));
const FAKE = "fake-nyc-key-DO-NOT-USE";

function put(root: string, rel: string, text: string): void {
  const file = path.join(root, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

/** A clean build tree; the tile route bundle holds the host, as the real one does, and must not count. */
function cleanTree(): string {
  const next = makeTmpDir("secret-scan-");
  put(next, "static/chunks/app/page-abc.js", 'fetch("/api/tiles/1951/16/19300/24640")');
  put(next, "static/chunks/app/page-abc.js.map", '{"version":3,"sources":["map.tsx"]}');
  put(next, "static/css/app.css", "body{color:#111}");
  put(next, "server/app/index.html", "<html><body>© City of New York, CC BY 4.0</body></html>");
  put(next, "server/app/index.rsc", "0:[]");
  put(next, "server/app/api/tiles/route.js", 'const UPSTREAM_ROOT="https://api.nyc.gov/geoserver/"');
  return next;
}

function scan(nextDir: string, key: string | undefined = FAKE) {
  const env: NodeJS.ProcessEnv = { ...process.env, NYC_API_KEY: key ?? "" };
  const r = spawnSync(process.execPath, [SCRIPT, nextDir], { encoding: "utf8", env, timeout: 30_000 });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe("secret-scan.mjs", () => {
  it("passes a clean tree, ignoring the server route bundle", () => {
    const r = scan(cleanTree());
    expect(r.out).toContain("PASS");
    expect(r.status).toBe(0);
  });

  it("fails on the key value in a client chunk, naming the file and pattern but never the value", () => {
    const next = cleanTree();
    put(next, "static/chunks/leak.js", `const k="${FAKE}";`);
    const r = scan(next);
    expect(r.status).toBe(1);
    expect(r.out).toContain(`HIT ${path.join("static", "chunks", "leak.js")} (key value)`);
    expect(r.out).not.toContain(FAKE);
  });

  it("fails on api.nyc.gov in any case in a source map or prerendered HTML", () => {
    const next = cleanTree();
    put(next, "static/chunks/app/page-abc.js.map", '{"sourcesContent":["https://API.NYC.GOV/x"]}');
    put(next, "server/app/map.html", '<img src="https://api.nyc.gov/tile.jpeg">');
    const r = scan(next);
    expect(r.status).toBe(1);
    expect(r.out).toContain(`HIT ${path.join("static", "chunks", "app", "page-abc.js.map")} (api.nyc.gov)`);
    expect(r.out).toContain(`HIT ${path.join("server", "app", "map.html")} (api.nyc.gov)`);
    expect(r.out).not.toContain("key value");
  });

  it("fails when .next/static is missing", () => {
    const next = makeTmpDir("secret-scan-");
    put(next, "server/app/index.html", "<html></html>");
    const r = scan(next);
    expect(r.status).toBe(1);
    expect(r.out).toContain("missing");
  });

  it("fails without a key to look for", () => {
    const r = scan(cleanTree(), "");
    expect(r.status).toBe(1);
    expect(r.out).toContain("NYC_API_KEY is not set");
  });
});
