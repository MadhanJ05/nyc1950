// Page header reading: parsing, cache validity and `readHeader`.
// Spec: .kiro/specs/page-reader/design.md, section 17; requirements 18.1-18.11, 18.16.
//
// One small Haiku call per matched Page, from the Header_Crop only (Req 18.3). A header is the printed block at
// the top right of a Page: three handwritten entries, each returned exactly as written or null.
// Nothing here invents, completes, trims or normalizes a value (Req 18.5, 18.6).
//
// A header never changes a page state or an outcome, so there is no attempt ledger for it: a failed header is
// simply tried again by a later request, bounded by the daily budget and the `calls` cap (Req 18.9, 18.10).
// Header calls go through the same CallGuard as every other call, but reserve `calls` only: `admitPage` is
// never called for a header, so a header never counts against `READER_MAX_PAGES`.
//
// This file reads no environment variable. All I/O (fetch, model, store, clock) is injected.

import { BOX_HEADER, ImageDecodeError, makeCrop } from "./images";
import { callOutcome, callStructured } from "./model";
import type { Page } from "./pageIndex";
import {
  HEADER_CALL_NOMINAL_MS,
  attemptTimeout,
  canStart,
  loadPageImage,
  type Deadline,
  type ImageMemo,
  type PageOpDeps,
  type PageStop,
} from "./pageOps";
import { HEADER_REQUEST } from "./prompts";
import type { PageHeader } from "./types";

/** Model calls per Page and request: the first try and one retry (Req 18.9). */
export const HEADER_MAX_TRIES = 2;

const FIELDS = ["date_started", "sheet_number", "enumerator_name"] as const;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** A string that holds at least one non-whitespace character is kept unchanged. Anything else is null. */
function fieldOf(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

/**
 * Rebuilds a Page_Header from exactly its three fields (Req 18.6). Returns null only when the value is not a
 * JSON object. Per field: a missing field, a value that is neither a string nor null, and a string that is
 * empty or only whitespace become null; every other string is kept unchanged (not trimmed). Every other key
 * is discarded.
 */
export function parseHeaderValue(value: unknown): PageHeader | null {
  if (!isObject(value)) return null;
  return {
    v: 1,
    date_started: fieldOf(value.date_started),
    sheet_number: fieldOf(value.sheet_number),
    enumerator_name: fieldOf(value.enumerator_name),
  };
}

/**
 * Parses the text of a Header_Model reply. Returns null (a failed attempt) for a reply cut off at the output
 * token limit, text that is not JSON, or a value that is not an object. A header whose three fields are all
 * null is valid: it records that the header was blank or illegible.
 */
export function parseHeader(text: string | null, stopReason?: string | null): PageHeader | null {
  if (text === null || stopReason === "max_tokens") return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  return parseHeaderValue(value);
}

/**
 * Strict validity of a value read back from the Reader_Cache (Req 10.9 style): `{kind: "header", v: 1}` plus
 * exactly the three fields, each a string with a non-whitespace character or null. Parsing it must change
 * nothing, so an extra key, a wrong type or a whitespace-only string makes it a miss. Returns the header or
 * null.
 */
export function isCanonicalHeader(value: unknown): PageHeader | null {
  if (!isObject(value) || value.kind !== "header" || value.v !== 1) return null;
  const keys = Object.keys(value);
  if (keys.length !== FIELDS.length + 2 || !FIELDS.every((f) => Object.prototype.hasOwnProperty.call(value, f))) {
    return null;
  }
  const parsed = parseHeaderValue(value);
  if (parsed === null) return null;
  return FIELDS.every((f) => parsed[f] === value[f]) ? parsed : null;
}

// ---------- readHeader ----------

export type ReadHeaderResult =
  | { state: "read"; header: PageHeader; cached: boolean }
  /** Two failed tries, an unusable image, or the deadline stopped the retry. Nothing was cached. */
  | { state: "failed" }
  /** Not tried or not finished: the guard refused, there is no model client, or the deadline came first. */
  | { state: "unread"; stop: PageStop };

/**
 * cache check -> model present -> fetch (shared per request) -> crop (BOX_HEADER only) -> guarded call (1 retry)
 * -> parse -> put. Never throws for model, fetch or decode failures.
 *
 * - A cached Page_Header is returned with no S3 request, no model call and no spend (Req 18.8).
 * - The guard is asked before every call, retries included (`admitCall`, kind `header`), after the crop is made
 *   because its worst-case estimate needs the crop size. `admitPage` is not called (Req 18.10).
 * - The page image comes from the per-request `imageMemo` (`deps.imageMemo`, or the argument when given), so a
 *   Page that `readPage` also needs is fetched once per request. The attempt ledger is used for the fetch only,
 *   which is shared with the household read; a failed header call writes no ledger entry (Req 18.9).
 * - A decode error of the header crop is a failed header, never a failed Page: it is not written to the
 *   ledger, so it cannot change the household read.
 * - A valid header, one with three null fields included, is cached before this returns (Req 18.7). A failed or
 *   refused header writes nothing.
 */
export async function readHeader(
  page: Page,
  deps: PageOpDeps,
  deadline: Deadline,
  imageMemo?: ImageMemo,
): Promise<ReadHeaderResult> {
  const cached = await deps.cache.getHeader(page);
  if (cached !== null) return { state: "read", header: cached, cached: true };

  if (!canStart(deadline, deps.now())) return { state: "unread", stop: "deadline" };
  const model = deps.model;
  if (model === null) return { state: "unread", stop: "unavailable" };

  const img = await loadPageImage(page, imageMemo ? { ...deps, imageMemo } : deps, deadline);
  if (!img.ok) return img.reason === "deadline" ? { state: "unread", stop: "deadline" } : { state: "failed" };

  let crop: Awaited<ReturnType<typeof makeCrop>>;
  try {
    crop = await makeCrop(img.bytes, BOX_HEADER);
  } catch (e) {
    if (e instanceof ImageDecodeError) return { state: "failed" };
    throw e;
  }

  for (let attempt = 0; attempt < HEADER_MAX_TRIES; attempt++) {
    if (!canStart(deadline, deps.now())) return attempt === 0 ? { state: "unread", stop: "deadline" } : { state: "failed" };

    const admission = await deps.guard.admitCall({
      kind: "header",
      model: HEADER_REQUEST.model,
      maxTokens: HEADER_REQUEST.maxTokens,
      imageWidth: crop.width,
      imageHeight: crop.height,
    });
    if (!admission.ok) return { state: "unread", stop: admission.stop };

    const timeoutMs = attemptTimeout(deadline, deps.now(), HEADER_CALL_NOMINAL_MS);
    const result = await callStructured(model, HEADER_REQUEST, [crop.jpeg], timeoutMs);
    const header = result.error ? null : parseHeader(result.text, result.stopReason);
    try {
      await deps.guard.settle(admission.ticket, {
        kind: "header",
        model: HEADER_REQUEST.model,
        usage: result.usage,
        outcome: callOutcome(result, header !== null),
      });
    } catch {
      /* the worst case stays reserved when a settlement fails */
    }
    if (header !== null) {
      await deps.cache.putHeader(page, header);
      return { state: "read", header, cached: false };
    }
  }
  return { state: "failed" };
}
