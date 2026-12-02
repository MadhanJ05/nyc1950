// The Photo_Token (nyc-map task 27, 1 Dec 2026): why the Photo_Route looks up a lot outside Manhattan.
//
// Manhattan's photo lots are checked against the committed Lot_Index; the other four boroughs have no such list in the
// app. So the Here_Route, which found the lot from a tap (GeoSearch), signs its BBL, and the Photo_Route answers a
// lot outside Manhattan only with that signature. Nobody can walk the BBLs of Brooklyn and spend the day's archive
// lookups (the cap of 800 is shared). Stateless: no store write per tap, and it holds across Vercel instances.
//
//   photoToken("3012020041", secret) -> 16 hex digits of HMAC-SHA256(secret, "lot-photo:v1:3012020041")
//
// The key is `PHOTO_TOKEN_SECRET`, else `REMOVAL_HASH_SECRET` (the reader already keys its Client_Key HMAC with it;
// the "lot-photo:v1:" prefix keeps the two uses apart). Fixture_Mode with neither uses a fixed test key: it serves
// recorded photos only. With no key outside Fixture_Mode no token is made and lots outside Manhattan show no photo.
// The key is never logged or returned.

import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { fixtureMode, type FixtureEnv } from "../fixtures/mode";
import { PHOTO_TOKEN_RE } from "./archive";

const FIXTURE_KEY = "fixture-photo-token-key";

/** The signing key for this environment, or null (no lots outside Manhattan get a photo). */
export function photoTokenSecret(env: FixtureEnv): string | null {
  for (const k of ["PHOTO_TOKEN_SECRET", "REMOVAL_HASH_SECRET"] as const) {
    const v = env[k]?.trim();
    if (v) return v;
  }
  return fixtureMode(env) === "on" ? FIXTURE_KEY : null;
}

export function photoToken(bbl: string, secret: string): string {
  return createHmac("sha256", secret).update(`lot-photo:v1:${bbl}`).digest("hex").slice(0, 16);
}

/** True when `token` is the lot's Photo_Token under `secret` (constant-time compare). */
export function verifyPhotoToken(bbl: string, token: string | null, secret: string | null): boolean {
  if (!secret || !token || !PHOTO_TOKEN_RE.test(token)) return false;
  const want = Buffer.from(photoToken(bbl, secret), "utf8");
  const got = Buffer.from(token, "utf8");
  return want.length === got.length && timingSafeEqual(want, got);
}

/** Sign an IO uuid for the Thumb_Route (nyc-map task 30.1). */
export function thumbToken(io: string, secret: string): string {
  return createHmac("sha256", secret).update(`lot-thumb:v1:${io}`).digest("hex").slice(0, 16);
}

/** True when `token` is the io's Thumb_Token under `secret` (constant-time compare). */
export function verifyThumbToken(io: string, token: string | null, secret: string | null): boolean {
  if (!secret || !token || !PHOTO_TOKEN_RE.test(token)) return false;
  const want = Buffer.from(thumbToken(io, secret), "utf8");
  const got = Buffer.from(token, "utf8");
  return want.length === got.length && timingSafeEqual(want, got);
}
