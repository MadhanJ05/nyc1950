// Search_Report (page-reader design 24.6, Req 24 to 27): what was read, what was not, the nearby households and the
// reasons the pages give. Pure except for the lookups the caller passes in. No S3 request, no model call.
import { buildEvidence, validEvidence } from "./evidence";
import { calibratedGeometry } from "./lineGeometry";
import { interpretPages, type AliasIndex, type PageSlot } from "./match";
import { absenceReasons, nearbyPlan, reasonFragment, selectNearby, type EdPages, type NearbyChoice } from "./nearby";
import type { Page } from "./pageIndex";
import type { KnownStreetSet } from "./streets";
import {
  NEARBY_LABEL,
  UNREAD_CAUSES,
  type LookupRecord,
  type NearbyHousehold,
  type SearchReport,
  type UnreadCause,
} from "./types";
import { buildSegment, slotState, type AssembleContext, type LookupInputs, type LookupStop, type PageRead } from "./lookup";

type Known = ReadonlyMap<string, KnownStreetSet | null>;

/** Every candidate ED's scanned Pages, interpreted (not only the EDs the scan walked, because cached scans count). */
export function interpretAll(
  record: LookupRecord,
  inputs: Pick<LookupInputs, "scans" | "attempts">,
  aliases: AliasIndex,
  known?: Known,
): EdPages[] {
  return record.eds.map((e) => {
    const slots: PageSlot[] = e.pages.map((p) => {
      const st = slotState(e.ed, p.file, inputs);
      return st === "scanned"
        ? { state: "scanned", file: p.file, image_index: p.image_index, scan: inputs.scans.get(`${e.ed}|${p.file}`)! }
        : { state: st, file: p.file, image_index: p.image_index };
    });
    return { ed: e.ed, pages: interpretPages(slots, { city: record.request.city, aliases, known: known?.get(e.ed) ?? null }) };
  });
}

/** The nearby choices and the (at most 4) Pages to read for them. */
export function nearbyOf(record: LookupRecord, inputs: Pick<LookupInputs, "scans" | "attempts">, aliases: AliasIndex, known?: Known) {
  const eds = interpretAll(record, inputs, aliases, known);
  const choices = selectNearby(eds, record.request, aliases);
  return { eds, choices, plan: nearbyPlan(choices) };
}

const DISTRICT_PHRASE = (n: number): string => (n === 1 ? "the 1950 district" : n === 2 ? "the two 1950 districts" : `the ${n} 1950 districts`);
const CAUSE_PHRASE: Readonly<Record<UnreadCause, string>> = {
  fetch_failed: "could not be loaded",
  scan_failed: "could not be read",
  cap_pages: "were beyond the page limit of one search",
  cap_calls: "were beyond the call limit of one search",
  daily_budget: "were not read because today's reading limit was reached",
};

export interface ReportArgs {
  record: LookupRecord;
  inputs: Pick<LookupInputs, "scans" | "attempts">;
  stop: LookupStop | null;
  kind: "not_found" | "partial" | "budget_exhausted";
  aliases: AliasIndex;
  known?: Known;
  /** Pages of the nearby plan (and only those) that may carry a reading. */
  pages: ReadonlyMap<string, PageRead>;
  pageOf: (ed: string, file: string) => Page | undefined;
  ctx: AssembleContext;
  budgetMessage: string;
}

export function buildSearchReport(a: ReportArgs): SearchReport {
  const { record } = a;
  const req = record.request;
  const stop: SearchReport["stop"] = a.stop === "budget" ? "daily_budget" : a.stop === "cap_pages" || a.stop === "cap_calls" ? a.stop : null;
  const stopCause: UnreadCause = stop ?? "scan_failed";
  const counts: Record<UnreadCause, number> = { fetch_failed: 0, scan_failed: 0, cap_pages: 0, cap_calls: 0, daily_budget: 0 };
  const districts = record.eds.map((e, i) => {
    const unread: { file: string; cause: UnreadCause }[] = [];
    for (const p of e.pages) {
      const st = slotState(e.ed, p.file, a.inputs);
      if (st === "scanned") continue;
      const cause: UnreadCause = st === "unscanned" ? stopCause : st;
      counts[cause] += 1;
      unread.push({ file: p.file, cause });
    }
    return { ed: e.ed, place_id: req.places?.[i] ?? null, total_pages: e.pages.length, pages_read: e.pages.length - unread.length, unread };
  });
  const total = districts.reduce((n, d) => n + d.total_pages, 0);
  const read = districts.reduce((n, d) => n + d.pages_read, 0);

  const { eds, choices, plan } = nearbyOf(record, a.inputs, a.aliases, a.known);
  const planSet = new Set(plan.map((p) => `${p.ed}|${p.file}`));
  const nearby = choices.map((c) => nearbyHousehold(c, planSet, a));
  const reasons = a.kind === "not_found" ? absenceReasons(eds, req, a.aliases) : [];

  const places = new Set(districts.map((d) => d.place_id).filter((p): p is string => p !== null));
  const phrase = DISTRICT_PHRASE(districts.length) + (places.size === 2 || places.size === 3 ? ` in ${places.size} neighbourhoods` : "");
  const h = req.house_number.trim();
  const s = req.street.trim();
  let message: string;
  if (a.kind === "budget_exhausted") message = a.budgetMessage;
  else if (a.kind === "not_found") message = `We read all ${total} pages of ${phrase} around ${h} ${s} and didn't find number ${h}.`;
  else {
    const causes = UNREAD_CAUSES.filter((c) => counts[c] > 0).map((c) => `${counts[c]} ${CAUSE_PHRASE[c]}`).join(", ");
    message = `We read ${read} of the ${total} pages of ${phrase} around ${h} ${s} and didn't find number ${h} on the pages we read. ${total - read} pages couldn't be read: ${causes}.`;
  }
  return {
    house_number: req.house_number, street: req.street, districts, pages_read: read, total_pages: total, stop,
    unread_by_cause: counts, nearby, reasons, retry: a.kind === "not_found" ? "none" : "same_search", message,
  };
}

function nearbyHousehold(c: NearbyChoice, planSet: ReadonlySet<string>, a: ReportArgs): NearbyHousehold {
  const seg = buildSegment(
    c.ed,
    { file: c.file, image_index: c.image_index, first_line: c.first_line, last_line: c.last_line },
    planSet,
    a.pages.get(`${c.ed}|${c.file}`),
    a.ctx,
    undefined,
  );
  const page = a.pageOf(c.ed, c.file);
  const geometry = a.pages.get(`${c.ed}|${c.file}`)?.geometry ?? calibratedGeometry();
  const line_evidence = [];
  if (page !== undefined) {
    for (let line = c.first_line; line <= c.last_line; line++) {
      if (seg.suppressed_lines.includes(line)) continue;
      const ev = buildEvidence(page, line, geometry);
      if (validEvidence(ev)) line_evidence.push(ev);
    }
  }
  return {
    relation: c.relation, house_number_as_written: c.house, numeric_distance: c.distance, same_parity: c.samePar,
    ed: c.ed, file: c.file, first_line: c.first_line, last_line: c.last_line, written_streets: c.written_streets,
    street_snapped_to: c.street_snapped_to, line_status: seg.status, persons: seg.persons, line_evidence,
    suppressed_lines: seg.suppressed_lines, header: seg.header, covered_lines: seg.covered_lines ?? null, also_on: c.also_on, label: NEARBY_LABEL,
  };
}

export { reasonFragment };

// ---------- strict validator (Req 27.9) ----------
const KEYS = ["house_number", "street", "districts", "pages_read", "total_pages", "stop", "unread_by_cause", "nearby", "reasons", "retry", "message"];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Returns the report when it has exactly the keys and the counts of Req 27.3, else null. */
export function parseSearchReport(v: unknown): SearchReport | null {
  if (!isObj(v)) return null;
  const keys = Object.keys(v);
  if (keys.length !== KEYS.length || !KEYS.every((k) => keys.includes(k))) return null;
  if (typeof v.house_number !== "string" || typeof v.street !== "string" || typeof v.message !== "string") return null;
  if (v.retry !== "none" && v.retry !== "same_search") return null;
  if (!(v.stop === null || v.stop === "cap_pages" || v.stop === "cap_calls" || v.stop === "daily_budget")) return null;
  if (!Array.isArray(v.districts) || !Array.isArray(v.nearby) || !Array.isArray(v.reasons)) return null;
  const per: Record<UnreadCause, number> = { fetch_failed: 0, scan_failed: 0, cap_pages: 0, cap_calls: 0, daily_budget: 0 };
  let read = 0;
  let total = 0;
  for (const d of v.districts) {
    if (!isObj(d) || typeof d.ed !== "string" || !(d.place_id === null || typeof d.place_id === "string")) return null;
    if (!Number.isInteger(d.total_pages) || !Number.isInteger(d.pages_read) || !Array.isArray(d.unread)) return null;
    if ((d.pages_read as number) + d.unread.length !== d.total_pages) return null;
    for (const u of d.unread) {
      if (!isObj(u) || typeof u.file !== "string" || !UNREAD_CAUSES.includes(u.cause as UnreadCause)) return null;
      per[u.cause as UnreadCause] += 1;
    }
    read += d.pages_read as number;
    total += d.total_pages as number;
  }
  if (v.pages_read !== read || v.total_pages !== total) return null;
  if (!isObj(v.unread_by_cause) || !UNREAD_CAUSES.every((c) => (v.unread_by_cause as Record<string, unknown>)[c] === per[c])) return null;
  return v as unknown as SearchReport;
}
