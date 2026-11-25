// The versions that every page-derived image URL carries (experience design section 8 "Asset versions").
// Server only: reads the committed Suppression_List and the geometry constant.
//
//   g  the Geometry_Version, so a new line geometry gets new URLs.
//   s  the first 8 hex digits of the SHA-256 of `data/suppressions.json`, so a new removal gets new URLs and a
//      cached image of a person who asked to be removed is never served from a stale immutable URL.
//
// When the file cannot be read, `s` is "unknown": the image routes answer 503 for an unreadable Suppression_List
// anyway, and "unknown" never equals a real hash, so no URL of this page can be cached as current.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { GEOMETRY_VERSION } from "../reader/lineGeometry";
import type { AssetVersions } from "../ui/evidence";

export async function assetVersions(cwd: string = process.cwd()): Promise<AssetVersions> {
  try {
    const text = await readFile(path.join(cwd, "data", "suppressions.json"), "utf8");
    return { g: GEOMETRY_VERSION, s: createHash("sha256").update(text).digest("hex").slice(0, 8) };
  } catch {
    return { g: GEOMETRY_VERSION, s: "unknown" };
  }
}
