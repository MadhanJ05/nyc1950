// The Colour_Tone CPU budget (nyc-map task 6A.8; Requirement 56.8; design 23.7).
// A fixed, evenly spread sample of 20 Fixture_Tile_Set tiles of both historic layers and all zooms, best of three runs
// each, decode, Class_Masks, colour and encode included: at most 60 ms CPU per tile at the 95th percentile. It runs only
// with TONE_BUDGET=1, as its own step of scripts/e2e.sh: under the regression check's parallel load the CPU time of a
// tile is not its own cost. TONE_BUDGET_FULL=1 times the whole set into tests/results/tmp/tone-budget.json.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadColourMasks } from "../../src/lib/tiles/masks";
import { toneTile } from "../../src/lib/tiles/tone";

const ROOT = path.join(import.meta.dirname, "..", "fixtures", "map-tiles");
const BUDGET_MS = 60;
const FULL = process.env.TONE_BUDGET_FULL === "1";

function tiles(): { layer: "1951" | "1924"; z: number; x: number; y: number; file: string }[] {
  const out: { layer: "1951" | "1924"; z: number; x: number; y: number; file: string }[] = [];
  for (const layer of ["1951", "1924"] as const) {
    for (const z of readdirSync(path.join(ROOT, layer)).sort()) {
      for (const x of readdirSync(path.join(ROOT, layer, z)).sort()) {
        for (const f of readdirSync(path.join(ROOT, layer, z, x)).sort()) {
          if (f.endsWith(".jpg")) out.push({ layer, z: +z, x: +x, y: +f.replace(".jpg", ""), file: path.join(ROOT, layer, z, x, f) });
        }
      }
    }
  }
  return out;
}

const cpuMs = (): number => {
  const u = process.cpuUsage();
  return (u.user + u.system) / 1000;
};

describe.skipIf(process.env.TONE_BUDGET !== "1")("Colour_Tone CPU budget (Req 56.8)", () => {
  it(`colours a recorded tile within ${BUDGET_MS} ms CPU at the 95th percentile`, async () => {
    loadColourMasks(path.join(import.meta.dirname, "..", "..", "..", "data", "ref", "colour_masks.json"));
    const all = tiles();
    const step = FULL ? 1 : Math.max(1, Math.floor(all.length / 20));
    const sample = all.filter((_, i) => i % step === 0).slice(0, FULL ? all.length : 20);
    // Per tile, the best of three runs: the scheduler noise of a loaded machine (the regression check runs every test
    // file in parallel) only ever adds time, so the minimum is the tile's own cost.
    const times: number[] = [];
    for (const t of sample) {
      const bytes = new Uint8Array(readFileSync(t.file));
      let best = Infinity;
      for (let run = 0; run < 3; run++) {
        const c0 = cpuMs();
        await toneTile(bytes, t.layer, t);
        best = Math.min(best, cpuMs() - c0);
      }
      times.push(best);
    }
    times.sort((a, b) => a - b);
    const p95 = times[Math.min(times.length - 1, Math.floor(times.length * 0.95))];
    if (FULL) {
      const out = path.join(import.meta.dirname, "..", "..", "..", "tests", "results", "tmp", "tone-budget.json");
      writeFileSync(out, JSON.stringify({ tiles: sample.length, p50: times[Math.floor(times.length / 2)], p95, max: times.at(-1) }, null, 2));
    }
    expect(p95, `p95 ${p95.toFixed(1)} ms over ${times.length} runs`).toBeLessThanOrEqual(BUDGET_MS);
  }, 120_000);
});
