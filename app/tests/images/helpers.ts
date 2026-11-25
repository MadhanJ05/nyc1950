// Shared rig for the strip, header-crop and privacy property tests: one page, an in-memory Reader_Cache, a fetch spy.
// Offline: the "S3" fetcher answers the bytes it is given and counts calls. No network, no model.
import sharp from "sharp";
import { createReaderCache } from "../../src/lib/reader/cache";
import { suppressionKey, headerSuppressionKey } from "../../src/lib/reader/evidence";
import type { ReaderDeps } from "../../src/lib/reader/handlers";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { EMPTY_ALIASES } from "../../src/lib/reader/match";
import { parsePageIndex } from "../../src/lib/reader/pageIndex";
import { GEOMETRY_VERSION } from "../../src/lib/reader/lineGeometry";
import type { PageGeometry } from "../../src/lib/reader/types";
import { FakeClock, createRecordingGuard } from "../reader/helpers/mocks";

export const ED = "31-1450";
export const FILE = "strip_00001.jpg";
export const PAGE = { ed: ED, file: FILE };
export const CURRENT = { g: "geo-test", s: "abcd1234" } as const;

export interface StripRig {
  deps: ReaderDeps;
  kv: MemoryKv;
  fetchUrls: string[];
}

export interface RigOptions {
  image: Uint8Array;
  /** Suppression keys: `lineKey(n)` or `headerKey()`. */
  suppress?: readonly string[];
  geometry?: PageGeometry | null;
  /** HTTP status to answer instead of the image. */
  fetchStatus?: number;
  suppressionsFail?: boolean;
}

export const lineKey = (n: number): string => suppressionKey(ED, FILE, n);
export const headerKey = (): string => headerSuppressionKey(ED, FILE);

export async function makeRig(o: RigOptions): Promise<StripRig> {
  const clock = new FakeClock();
  const kv = new MemoryKv(clock.now);
  const cache = createReaderCache(kv, { event: () => undefined });
  if (o.geometry) await cache.putGeometry(PAGE, o.geometry);
  const index = parsePageIndex(
    JSON.stringify({
      schema_version: 1,
      cities: { boston: {}, manhattan: { [ED]: [{ folder: "1950census/00000001-NewYork/x", prefix: "", files: ["cover.jpg", FILE] }] } },
    }),
  );
  const fetchUrls: string[] = [];
  const deps: ReaderDeps = {
    pageIndex: async () => index,
    aliases: async () => EMPTY_ALIASES,
    suppressions: async () => {
      if (o.suppressionsFail) throw new Error("boom");
      return new Set(o.suppress ?? []);
    },
    cache,
    store: kv,
    model: null,
    createGuard: () => createRecordingGuard(),
    fetch: async (url) => {
      fetchUrls.push(url);
      return o.fetchStatus ? new Response(null, { status: o.fetchStatus }) : new Response(o.image as BodyInit, { status: 200 });
    },
    now: clock.now,
    log: { event: () => undefined },
  };
  return { deps, kv, fetchUrls };
}

/** A W x H page: black left of `limit` (default the Name_Side_Limit, 52.5%), pure white beyond it. */
export async function splitPage(W: number, H: number, limit = 0.525): Promise<Uint8Array> {
  const edge = Math.floor(W * limit);
  const raw = Buffer.alloc(W * H * 3, 255);
  for (let y = 0; y < H; y++) raw.fill(0, y * W * 3, (y * W + edge) * 3);
  return new Uint8Array(await sharp(raw, { raw: { width: W, height: H, channels: 3 } }).png().toBuffer());
}

/** 30 equal bands from 10% to 70% of the height, over x 6% to 52.5%. */
export function detectedGeometry(source: "detected" | "calibrated" = "detected"): PageGeometry {
  const bands = Array.from({ length: 30 }, (_, i) => ({
    left: 0.06,
    right: 0.525,
    top: 0.1 + (i * 0.6) / 30,
    bottom: 0.1 + ((i + 1) * 0.6) / 30,
  }));
  return { v: 1, version: GEOMETRY_VERSION, source, bands };
}
