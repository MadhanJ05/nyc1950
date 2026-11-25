// Reader_Cache: the key-value interface and the cache of Page_Scans, Household_Readings and Page_Headers.
// Spec: .kiro/specs/page-reader/design.md, sections 11, 17 and 22.8; requirements 10.1, 10.2, 10.6-10.9, 7.13, 18.7, 19.11.
//
// Every key starts with `rd:v1:`, which no geocode key uses (Req 10.4). Values are canonical JSON with a
// fixed field order, `{ kind, v: 1, ... }`. A stored value counts as valid only when parsing it changes
// nothing, so a damaged value is a miss and the next good result overwrites it (Req 10.9).
// The cache logs only keys, never values (Req 10.8, 12.7).

import { consoleLogger, type LogEvent } from "./log";
import { isCanonicalHeader } from "./header";
import { GEOMETRY_VERSION, LINE_COUNT } from "./lineGeometry";
import {
  canonicalJson,
  HEADER_MODEL,
  HEADER_PROMPT_VERSION,
  READ_MODEL,
  READ_PROMPT_VERSION,
  SCAN_MODEL,
  SCAN_PROMPT_VERSION,
} from "./prompts";
import { parseCachedReadingValue } from "./read";
import { parseScan } from "./scan";
import type { HouseholdReading, PageGeometry, PageHeader, PageScan } from "./types";

/** The store commands the reader needs, nothing more. Bindings: MemoryKv, UpstashKv, FileKv. */
export interface KvStore {
  get(key: string): Promise<string | null>;
  mget(keys: string[]): Promise<(string | null)[]>;
  /** With `ttlSec` the key expires after that many seconds; without it the key never expires. */
  set(key: string, value: string, ttlSec?: number): Promise<void>;
  /** Integer add. Throws when the stored value is not an integer. `ttlSec` (re)sets the expiry. */
  incrBy(key: string, by: number, ttlSec?: number): Promise<number>;
  /** Integer add on one hash field. Throws when the field is not an integer. `ttlSec` (re)sets the expiry. */
  hincrBy(key: string, field: string, by: number, ttlSec?: number): Promise<number>;
  hgetall(key: string): Promise<Record<string, string>>;
}

/** The part of a Page that identifies it in cache keys. */
export interface PageRef {
  ed: string;
  file: string;
}

export const KEY_PREFIX = "rd:v1:";

// Percent-encoding keeps `:` out of every component, so joining with `:` is injective (Property 16).
const enc = (s: string): string => encodeURIComponent(s);

/** `rd:v1:scan:<SCAN_MODEL>:<SCAN_PROMPT_VERSION>:<ed>:<file>` (Req 10.1). */
export function scanKey(page: PageRef, model = SCAN_MODEL, version = SCAN_PROMPT_VERSION): string {
  return `${KEY_PREFIX}scan:${enc(model)}:${enc(version)}:${enc(page.ed)}:${enc(page.file)}`;
}

/** `rd:v1:read:<READ_MODEL>:<READ_PROMPT_VERSION>:<ed>:<file>` (Req 10.1). */
export function readKey(page: PageRef, model = READ_MODEL, version = READ_PROMPT_VERSION): string {
  return `${KEY_PREFIX}read:${enc(model)}:${enc(version)}:${enc(page.ed)}:${enc(page.file)}`;
}

/** `rd:v1:hd:<HEADER_MODEL>:<HEADER_PROMPT_VERSION>:<ed>:<file>` (Req 18.7). The file is percent-encoded. */
export function headerKey(page: PageRef, model = HEADER_MODEL, version = HEADER_PROMPT_VERSION): string {
  return `${KEY_PREFIX}hd:${enc(model)}:${enc(version)}:${enc(page.ed)}:${enc(page.file)}`;
}

/**
 * `rd:v1:pg:<GEOMETRY_VERSION>:<ed>:<file>` (Req 19.11). The file is percent-encoded. The prefix is `pg`, not `geo`,
 * so that no key can be mistaken for a geocode cache key (`geo:v1:`, Req 10.4).
 */
export function geometryKey(page: PageRef, version = GEOMETRY_VERSION): string {
  return `${KEY_PREFIX}pg:${enc(version)}:${enc(page.ed)}:${enc(page.file)}`;
}

/**
 * The events the cache logs: a code and the key, nothing else. This is a narrowing of `LogEvent` (log.ts),
 * so a `ReaderLogger` is accepted wherever a `CacheLogger` is.
 */
export interface CacheLogEvent extends LogEvent {
  code: "cache_write_failed" | "cache_value_rejected";
  key: string;
}
export interface CacheLogger {
  event(e: CacheLogEvent): void;
}

/** Default sink: the reader's console logger (one JSON line with the code and the key only). */
export const consoleCacheLogger: CacheLogger = consoleLogger;

export interface ReaderCache {
  /** Invalid or unreadable value, or a store error: null (a miss). */
  getScan(page: PageRef): Promise<PageScan | null>;
  getScans(pages: PageRef[]): Promise<(PageScan | null)[]>;
  /** Never throws. Logs the key only when the write fails or the value is not valid. */
  putScan(page: PageRef, scan: PageScan): Promise<void>;
  getReading(page: PageRef): Promise<HouseholdReading | null>;
  putReading(page: PageRef, reading: HouseholdReading): Promise<void>;
  /** Invalid or unreadable value, or a store error: null (a miss). */
  getHeader(page: PageRef): Promise<PageHeader | null>;
  /** Never throws. Logs the key only when the write fails or the value is not valid. */
  putHeader(page: PageRef, header: PageHeader): Promise<void>;
  /** Invalid or unreadable value, a value of another Geometry_Version, or a store error: null (a miss). */
  getGeometry(page: PageRef): Promise<PageGeometry | null>;
  /** Never throws. Logs the key only when the write fails or the value is not valid. */
  putGeometry(page: PageRef, geometry: PageGeometry): Promise<void>;
}

// ---------- serialization (fixed field order) ----------

/** The canonical stored form of a Page_Scan. */
export function serializeScan(scan: PageScan): string {
  return JSON.stringify({
    kind: "scan",
    v: 1,
    entries: scan.entries.map((e) => ({
      line: e.line,
      house_number: e.house_number,
      unit: e.unit,
      street: e.street,
      confidence: e.confidence,
    })),
  });
}

/** The canonical stored form of a Household_Reading. */
export function serializeReading(reading: HouseholdReading): string {
  return JSON.stringify({
    kind: "reading",
    v: 1,
    persons: reading.persons.map((p) => ({
      line: p.line,
      surname: p.surname,
      given_name: p.given_name,
      surname_from_ditto: p.surname_from_ditto,
      relationship: p.relationship,
      sex: p.sex,
      age_as_written: p.age_as_written,
      birthplace: p.birthplace,
      occupation: p.occupation,
      industry: p.industry,
      legibility: p.legibility,
    })),
  });
}

/** The canonical stored form of a Page_Header. */
export function serializeHeader(header: PageHeader): string {
  return JSON.stringify({
    kind: "header",
    v: 1,
    date_started: header.date_started,
    sheet_number: header.sheet_number,
    enumerator_name: header.enumerator_name,
  });
}

/**
 * The canonical stored form of a Page_Geometry (Req 19.11). Never throws: a value that cannot be serialized comes
 * out as text that `isCanonicalGeometry` rejects.
 */
export function serializeGeometry(geometry: PageGeometry): string {
  try {
    return JSON.stringify({
      kind: "geometry",
      v: 1,
      version: geometry.version,
      source: geometry.source,
      bands: geometry.bands.map((b) => ({ left: b.left, top: b.top, right: b.right, bottom: b.bottom })),
    });
  } catch {
    return "null";
  }
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function hasExactKeys(o: Record<string, unknown>, keys: string[]): boolean {
  const own = Object.keys(o);
  return own.length === keys.length && keys.every((k) => Object.prototype.hasOwnProperty.call(o, k));
}

function parseJson(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const BAND_KEYS = ["left", "top", "right", "bottom"];

const inUnit = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 1;

/**
 * The Page_Geometry held by a stored value, or null when it is not valid and canonical (Req 19.11, 10.9): `kind`
 * `"geometry"`, `v` 1, `version` equal to the current Geometry_Version, `source` `detected` or `calibrated`, exactly
 * 30 bands with exactly the four fields, finite numbers with 0 <= left < right <= 1 and 0 <= top < bottom <= 1,
 * the same `left` and `right` in every band, strictly increasing centres, and no extra key. Nothing is repaired.
 */
export function isCanonicalGeometry(value: unknown): PageGeometry | null {
  if (!isRecord(value) || value.kind !== "geometry" || value.v !== 1) return null;
  if (!hasExactKeys(value, ["kind", "v", "version", "source", "bands"])) return null;
  if (value.version !== GEOMETRY_VERSION) return null;
  if (value.source !== "detected" && value.source !== "calibrated") return null;
  const raw = value.bands;
  if (!Array.isArray(raw) || raw.length !== LINE_COUNT) return null;
  const bands: PageGeometry["bands"] = [];
  let prevCentre = -Infinity;
  for (const b of raw) {
    if (!isRecord(b) || !hasExactKeys(b, BAND_KEYS)) return null;
    const { left, top, right, bottom } = b;
    if (!inUnit(left) || !inUnit(right) || !inUnit(top) || !inUnit(bottom)) return null;
    if (!(left < right) || !(top < bottom)) return null;
    if (bands.length > 0 && (left !== bands[0].left || right !== bands[0].right)) return null;
    const centre = (top + bottom) / 2;
    if (!(centre > prevCentre)) return null;
    prevCentre = centre;
    bands.push({ left, top, right, bottom });
  }
  return { v: 1, version: value.version, source: value.source, bands };
}

/** The Page_Scan held by a stored value, or null when the value is not valid and canonical. */
export function validScan(value: unknown): PageScan | null {
  if (!isRecord(value) || value.kind !== "scan" || value.v !== 1) return null;
  if (!hasExactKeys(value, ["kind", "v", "entries"]) || !Array.isArray(value.entries)) return null;
  const parsed = parseScan(JSON.stringify({ entries: value.entries }));
  if (parsed === null) return null;
  return canonicalJson(parsed.entries) === canonicalJson(value.entries) ? parsed : null;
}

/** The Household_Reading held by a stored value, or null when it is not valid and canonical (Req 7.13, 10.9). */
export function validReading(value: unknown): HouseholdReading | null {
  if (!isRecord(value) || value.kind !== "reading" || value.v !== 1) return null;
  if (!hasExactKeys(value, ["kind", "v", "persons"])) return null;
  return parseCachedReadingValue(value);
}

// ---------- ReaderCache ----------

export function createReaderCache(kv: KvStore, logger: CacheLogger = consoleCacheLogger): ReaderCache {
  async function readOne<T>(key: string, valid: (v: unknown) => T | null): Promise<T | null> {
    let text: string | null;
    try {
      text = await kv.get(key);
    } catch {
      return null; // an unreadable store is a miss (Req 10.7)
    }
    const value = parseJson(text);
    return value === undefined ? null : valid(value);
  }

  async function write(key: string, json: string, isValid: boolean): Promise<void> {
    if (!isValid) {
      logger.event({ code: "cache_value_rejected", key });
      return;
    }
    try {
      await kv.set(key, json); // no expiry (Req 10.2)
    } catch {
      logger.event({ code: "cache_write_failed", key }); // key only (Req 10.8)
    }
  }

  return {
    getScan: (page) => readOne(scanKey(page), validScan),

    async getScans(pages) {
      if (pages.length === 0) return [];
      let texts: (string | null)[];
      try {
        texts = await kv.mget(pages.map((p) => scanKey(p)));
      } catch {
        return pages.map(() => null);
      }
      return pages.map((_, i) => {
        const value = parseJson(texts[i] ?? null);
        return value === undefined ? null : validScan(value);
      });
    },

    async putScan(page, scan) {
      const json = serializeScan(scan);
      await write(scanKey(page), json, validScan(parseJson(json)) !== null);
    },

    getReading: (page) => readOne(readKey(page), validReading),

    async putReading(page, reading) {
      const json = serializeReading(reading);
      await write(readKey(page), json, validReading(parseJson(json)) !== null);
    },

    getHeader: (page) => readOne(headerKey(page), isCanonicalHeader),

    async putHeader(page, header) {
      const json = serializeHeader(header);
      await write(headerKey(page), json, isCanonicalHeader(parseJson(json)) !== null);
    },

    getGeometry: (page) => readOne(geometryKey(page), isCanonicalGeometry),

    async putGeometry(page, geometry) {
      const json = serializeGeometry(geometry);
      await write(geometryKey(page), json, isCanonicalGeometry(parseJson(json)) !== null);
    },
  };
}
