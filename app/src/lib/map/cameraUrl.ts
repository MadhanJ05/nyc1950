// The Base in the Camera_URL (nyc-map task 6B.7; Req 60.3; design 24.5). Pure.
//
// `base=map` while the Base is Map, no `base` otherwise. Task 9.11 builds the whole Camera_URL grammar (`at`, `place`,
// `landmark`) in this module and keeps these two functions: it formats `base` after `at` and before a card.

import type { MapBase } from "./controller";

/** The Base a query string asks for: "map" only for exactly `base=map` (one value); anything else is the default. */
export function parseBase(search: string): MapBase {
  const all = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).getAll("base");
  return all.length === 1 && all[0] === "map" ? "map" : "photo";
}

/** The query string with `base` set for a Base (removed for Photo), other parameters kept in order. */
export function withBase(search: string, base: MapBase): string {
  const p = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  p.delete("base");
  if (base === "map") p.append("base", "map");
  const s = p.toString().replace(/%2C/gi, ",");
  return s ? `?${s}` : "";
}
