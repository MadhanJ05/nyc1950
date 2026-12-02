// The Fixture_Photo_Set (nyc-map Req 62.9): the Photo_Route's answers in Fixture_Mode, with no network.
//
//   app/tests/fixtures/photos/<bbl>.jpg     the resized photo, as the Photo_Route serves it
//   app/tests/fixtures/photos/manifest.json { "photos": { "<bbl>": { "bytes", "sha256", "title"? } | { "none": true } } }
//
// Lots of the five boroughs (nyc-map task 27); `title` is the Archives' 1940 title, served by the meta answer.
//
// Written by `scripts/record-photos.ts` (sorted keys, no timestamp). A lot is served only when the manifest lists it, the
// file exists and its size and SHA-256 match; a `none` entry and an unlisted lot are both "no photo" (HTTP 404).

import "server-only";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { CITY_PHOTO_BBL_RE } from "./archive";

export type FixturePhotoEntry = { bytes: number; sha256: string; title?: string } | { none: true };

export interface FixturePhotoManifest {
  photos: Record<string, FixturePhotoEntry>;
}

export type FixturePhotoResult = { ok: true; bytes: Uint8Array; title: string | null } | { ok: false; reason: "none" | "not_listed" | "no_manifest" | "no_file" | "mismatch" };

/** Larger than any resized photo; a bigger file is not one the recorder wrote. */
export const FIXTURE_PHOTO_MAX_BYTES = 1024 * 1024;

export function defaultFixturePhotoRoot(): string {
  return path.join(/*turbopackIgnore: true*/ process.cwd(), "tests", "fixtures", "photos");
}

export function isFixturePhotoManifest(v: unknown): v is FixturePhotoManifest {
  if (typeof v !== "object" || v === null) return false;
  const photos = (v as { photos?: unknown }).photos;
  if (typeof photos !== "object" || photos === null || Array.isArray(photos)) return false;
  return Object.entries(photos as Record<string, unknown>).every(([k, e]) => {
    if (!CITY_PHOTO_BBL_RE.test(k) || typeof e !== "object" || e === null) return false;
    const r = e as Record<string, unknown>;
    if (r.none === true) return Object.keys(r).length === 1;
    const titled = "title" in r;
    if (titled && (typeof r.title !== "string" || r.title.trim() === "")) return false;
    return Number.isInteger(r.bytes) && typeof r.sha256 === "string" && /^[0-9a-f]{64}$/.test(r.sha256) && Object.keys(r).length === (titled ? 3 : 2);
  });
}

export async function readFixturePhoto(bbl: string, root: string = defaultFixturePhotoRoot()): Promise<FixturePhotoResult> {
  let manifest: unknown;
  try {
    manifest = JSON.parse(await readFile(path.join(root, "manifest.json"), "utf8"));
  } catch {
    return { ok: false, reason: "no_manifest" };
  }
  if (!isFixturePhotoManifest(manifest)) return { ok: false, reason: "no_manifest" };
  const e = manifest.photos[bbl];
  if (!e) return { ok: false, reason: "not_listed" };
  if ("none" in e) return { ok: false, reason: "none" };
  let bytes: Buffer;
  try {
    bytes = await readFile(path.join(root, `${bbl}.jpg`));
  } catch {
    return { ok: false, reason: "no_file" };
  }
  if (bytes.byteLength > FIXTURE_PHOTO_MAX_BYTES) return { ok: false, reason: "no_file" };
  if (bytes.byteLength !== e.bytes || createHash("sha256").update(bytes).digest("hex") !== e.sha256) return { ok: false, reason: "mismatch" };
  return { ok: true, bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), title: "title" in e && e.title ? e.title : null };
}
