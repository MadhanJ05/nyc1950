// Request validation of the page reader. Pure: no I/O, never throws, touches no store.
// Spec: .kiro/specs/page-reader/design.md section 2 and decision D3; requirements 1.1, 1.2, 6.9.
//
// Every validator runs all of its checks, so `invalid_fields` names every failing field
// (requirement 1.2). Nothing here issues a Lookup_Id or changes any state.

import { normalize } from "../resolver/streetKey";
import type { PageIndex } from "./pageIndex";
import type { CoveredCity, LookupRecord, LookupRequest, ReadRequest, ScanRequest } from "./types";

export type LookupField = "house_number" | "street" | "city" | "eds";
export type ScanField = "lookup_id" | "pages";

export type Validation<T, F extends string> =
  | { ok: true; value: T }
  | { ok: false; invalid_fields: F[] };

export const MAX_EDS = 6;
export const MAX_SCAN_PAGES = 16;
export const MAX_READ_PAGES = 4;

/** A server-issued Lookup_Id: 128 random bits as base64url, 22 characters. */
const LOOKUP_ID_RE = /^[A-Za-z0-9_-]{22}$/;
/** 1 to 6 digits, optionally one letter or a `1/2` fraction. */
const HOUSE_RE = /^\d{1,6}(?:[A-Za-z]|\s?1\/2|½)?$/;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Street text with ordinal suffixes removed (decision D3): `W 61st St` becomes `W 61 St`.
 * An ordinal suffix (`st`, `nd`, `rd`, `th`, any case) directly after digits is dropped.
 * The reader applies this to both sides of every street comparison and to validation.
 * The result is not normalized: pass it to the resolver's `normalize`.
 */
export function canonicalStreet(street: string): string {
  return street.replace(/\b(\d+)(?:st|nd|rd|th)\b/gi, "$1");
}

const codePoints = (s: string): number => [...s].length;

function validHouse(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const h = v.trim();
  return HOUSE_RE.test(h) ? h : null;
}

/** The street name when valid: 2 to 100 characters, a letter, and a Street_Key with a core name. */
function validStreet(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const n = codePoints(v);
  if (n < 2 || n > 100 || !/\p{L}/u.test(v)) return null;
  const key = normalize(canonicalStreet(v));
  return key !== null && key.core !== "" ? v.trim() : null;
}

/**
 * Validate a raw Lookup_Request body against the Page_Index (requirement 1.1).
 * `invalid_fields` lists, in the order house_number, street, city, eds, every field that fails.
 * The ED check needs a valid city: with an invalid city, `eds` is judged on its shape only
 * (1 to 4 distinct strings), and the city is the reported cause.
 */
/** A Place_ID: 1 to 64 characters of letters, digits, `:`, `_`, `-` and `.`. */
const PLACE_ID_RE = /^[A-Za-z0-9:_.-]{1,64}$/;

export function validateLookupRequest(
  body: unknown,
  pageIndex: PageIndex,
): Validation<LookupRequest, LookupField> {
  if (!isRecord(body)) return { ok: false, invalid_fields: ["house_number", "street", "city", "eds"] };
  const bad: LookupField[] = [];

  const house_number = validHouse(body.house_number);
  if (house_number === null) bad.push("house_number");

  const street = validStreet(body.street);
  if (street === null) bad.push("street");

  const city: CoveredCity | null =
    body.city === "manhattan" || body.city === "boston" ? body.city : null;
  if (city === null) bad.push("city");

  let eds: string[] | null = null;
  const list = body.eds;
  if (
    Array.isArray(list) &&
    list.length >= 1 &&
    list.length <= MAX_EDS &&
    list.every((e) => typeof e === "string") &&
    new Set(list).size === list.length &&
    (city === null || list.every((e) => pageIndex.has(city, e as string)))
  ) {
    eds = [...(list as string[])];
  }
  if (eds === null) bad.push("eds");

  // Place tags (zero-choice lookup, design 24.9): optional, one per ED in the same order, a short token or null.
  let places: (string | null)[] | undefined;
  if (body.places !== undefined) {
    const pl = body.places;
    if (
      Array.isArray(pl) &&
      eds !== null &&
      pl.length === eds.length &&
      pl.every((p) => p === null || (typeof p === "string" && PLACE_ID_RE.test(p)))
    ) {
      places = [...(pl as (string | null)[])];
    } else bad.push("eds");
  }

  if (bad.length > 0 || house_number === null || street === null || city === null || eds === null) {
    return { ok: false, invalid_fields: [...new Set(bad)] };
  }
  return { ok: true, value: places === undefined ? { house_number, street, city, eds } : { house_number, street, city, eds, places } };
}

/**
 * The lookup_id of a scan or read body when it has the shape of an issued id, else null.
 * A handler calls this before it loads the Lookup record from the store.
 */
export function peekLookupId(body: unknown): string | null {
  if (!isRecord(body)) return null;
  const id = body.lookup_id;
  return typeof id === "string" && LOOKUP_ID_RE.test(id) ? id : null;
}

/** A list of 1..max distinct strings that all pass `allowed`, or null. */
function validPageList(v: unknown, max: number, allowed: (file: string) => boolean): string[] | null {
  if (!Array.isArray(v) || v.length < 1 || v.length > max) return null;
  if (!v.every((f) => typeof f === "string")) return null;
  const files = v as string[];
  if (new Set(files).size !== files.length) return null;
  return files.every(allowed) ? [...files] : null;
}

export interface ScanContext {
  /** The record stored under the body's lookup_id, or null when the server issued no such id. */
  record: LookupRecord | null;
  /** The Lookup's current ED (the first candidate not yet complete), or null when none is left. */
  currentEd: string | null;
}

/**
 * Validate a scan request (requirement 6.9): the lookup_id resolves to a record, and `pages`
 * holds 1 to 16 distinct file names, all Pages of the Lookup's current ED.
 */
export function validateScanRequest(body: unknown, ctx: ScanContext): Validation<ScanRequest, ScanField> {
  const bad: ScanField[] = [];
  const id = peekLookupId(body);
  const record = id !== null && ctx.record !== null && ctx.record.id === id ? ctx.record : null;
  if (record === null || id === null) bad.push("lookup_id");

  // With no resolved Lookup the file names cannot be judged: `pages` is checked by shape only.
  const edPages = record?.eds.find((e) => e.ed === ctx.currentEd)?.pages ?? [];
  const known = new Set(edPages.map((p) => p.file));
  const pages = validPageList(
    isRecord(body) ? body.pages : undefined,
    MAX_SCAN_PAGES,
    (f) => record === null || known.has(f),
  );
  if (pages === null) bad.push("pages");

  if (bad.length > 0 || id === null || pages === null) return { ok: false, invalid_fields: bad };
  return { ok: true, value: { lookup_id: id, pages } };
}

export interface ReadContext {
  record: LookupRecord | null;
  /** File names of the Lookup's read plan, or null when the scan has not finished with matches. */
  readPlan: readonly string[] | null;
}

/** Validate a read request: a known lookup_id and 1 to 4 distinct file names from the read plan. */
export function validateReadRequest(body: unknown, ctx: ReadContext): Validation<ReadRequest, ScanField> {
  const bad: ScanField[] = [];
  const id = peekLookupId(body);
  const record = id !== null && ctx.record !== null && ctx.record.id === id ? ctx.record : null;
  if (record === null || id === null) bad.push("lookup_id");

  const plan = new Set(ctx.readPlan ?? []);
  const pages = validPageList(
    isRecord(body) ? body.pages : undefined,
    MAX_READ_PAGES,
    (f) => record === null || plan.has(f),
  );
  if (pages === null) bad.push("pages");

  if (bad.length > 0 || id === null || pages === null) return { ok: false, invalid_fields: bad };
  return { ok: true, value: { lookup_id: id, pages } };
}
