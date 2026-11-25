// Logger of the page reader: a closed event type and one `console.info` sink.
// Spec: .kiro/specs/page-reader/design.md, section 16; requirements 10.8 and 12.7.
//
// A LogEvent can hold only a code, the Lookup_Id, an ED ID, a Page file name, a cache key, the Geometry_Source
// (`detected` or `calibrated`), counts,
// timings and an estimated cost. It has no field for a person value, a house number, a street or an error
// message, so such a value cannot be logged by accident. As a second line of defence `formatLogEvent` copies
// only these fields and only values of the expected shape: an extra property (for example one added through
// a cast) and a value of the wrong shape are dropped, never written.

/** Every code the reader can log. Closed: adding a code is a code change. */
export const LOG_CODES = [
  // Reader_Cache (cache.ts): the key only.
  "cache_write_failed",
  "cache_value_rejected",
  // Request handlers (handlers.ts).
  "lookup_started",
  // The page cap is below the candidate EDs' Pages (zero-choice lookup, Req 23.7): lookup_id, count (cap), total.
  "cap_below_candidates",
  "scan_request",
  "read_request",
  "line_crop",
  "header_crop",
  "strip",
  "page_image",
  // A Withheld_Page was asked for an image and none was served (experience Req 7.7). Carries nothing else.
  "withheld",
  // Line_Geometry computation (geometryOps.ts, later the Line_Crop route): ED, file, source, rules located, ms (Req 19.16).
  "line_geometry",
  "evidence_invalid",
  "invalid_request",
  "reader_unavailable",
  // A New_Lookup was refused by the per-client limit (experience Req 29.1). Carries nothing else.
  "rate_limited",
  // Fixture_Mode was requested in production and refused (experience Req 24.2). Carries nothing else.
  "fixture_refused",
  "source_unavailable",
  "not_found",
  "internal_error",
  // Cost guard (cost.ts): a refused model call. Carries the lookup only, never a value.
  "call_refused",
  // Known_Street_Set of an ED could not be loaded (streetNames.ts, Req 22.10): the ED only, once per ED per Lookup.
  "street_names_unavailable",
] as const;

export type LogCode = (typeof LOG_CODES)[number];

export interface LogEvent {
  code: LogCode;
  lookup_id?: string;
  ed?: string;
  /** A Page image file name. */
  file?: string;
  /** A Reader_Cache key (`rd:v1:...`): model, prompt version, ED and file name only. Never a value. */
  key?: string;
  /** Geometry_Source of a `line_geometry` event. The only free-standing value besides the numbers; closed to two strings. */
  source?: "detected" | "calibrated";
  count?: number;
  total?: number;
  ms?: number;
  cost_micro?: number;
}

export interface ReaderLogger {
  event(e: LogEvent): void;
}

const CODE_SET: ReadonlySet<string> = new Set(LOG_CODES);
const LOOKUP_ID_RE = /^[A-Za-z0-9_-]{22}$/;
const ED_RE = /^\d{1,3}-\d{1,4}[A-Za-z]?$/;
const FILE_RE = /^[\w.-]{1,128}$/;
const KEY_RE = /^rd:v1:[\w.:%~!*'()-]{1,400}$/;

/**
 * One JSON line holding the whitelisted fields of `e`, in a fixed order. A field whose value does not have
 * the expected shape is left out. A code that is not in `LOG_CODES` is written as `invalid_log_code`.
 * Never throws.
 */
export function formatLogEvent(e: LogEvent): string {
  const out: Record<string, string | number> = {};
  out.code = typeof e.code === "string" && CODE_SET.has(e.code) ? e.code : "invalid_log_code";
  if (typeof e.lookup_id === "string" && LOOKUP_ID_RE.test(e.lookup_id)) out.lookup_id = e.lookup_id;
  if (typeof e.ed === "string" && ED_RE.test(e.ed)) out.ed = e.ed;
  if (typeof e.file === "string" && FILE_RE.test(e.file)) out.file = e.file;
  if (typeof e.key === "string" && KEY_RE.test(e.key)) out.key = e.key;
  if (e.source === "detected" || e.source === "calibrated") out.source = e.source;
  for (const f of ["count", "total", "ms", "cost_micro"] as const) {
    const v = e[f];
    if (typeof v === "number" && Number.isFinite(v)) out[f] = Math.round(v);
  }
  return JSON.stringify(out);
}

/** The default sink: one `console.info` line per event. */
export const consoleLogger: ReaderLogger = {
  event(e) {
    console.info(formatLogEvent(e));
  },
};

/** A sink that drops every event. For tests that do not look at logs. */
export const silentLogger: ReaderLogger = { event() {} };

/** Calls `logger.event` and swallows anything it throws: logging must never fail a request. */
export function safeLog(logger: ReaderLogger, e: LogEvent): void {
  try {
    logger.event(e);
  } catch {
    /* a broken sink must not change the response */
  }
}
