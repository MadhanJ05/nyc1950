// Lookup_Orchestrator (experience spec, design section 5; Requirements 5.1-5.8, 5.11, 16.4).
// Browser-safe: no Node imports. Every effect is injected (`fetch`, `sleep`, `now`), so the tests run it without a
// DOM, a network or a real timer.
//
//   const search = createSearch({ address: "74 E 7th St", city: "Manhattan" }, { fetch, sleep, now }, (s) => render(s));
//   search.cancel();            // Req 5.8
//   const last = await search.done;
//
// Sequence (one request in flight at a time):
//   POST /api/resolve
//   POST /api/reader/lookup          house + street from the address, resolve.city, every top-level Candidate in order (1 to 6)
//                                    with its Place_ID tag; no visitor action between EDs or Places (zero-choice lookup)
//   POST /api/reader/scan            exactly `next.pages`, repeated while the response holds `next`
//   POST /api/reader/read            slices of at most 4 pages of `read_plan`, then of `remaining`, until it is empty
//
// Rules for every request: one retry after 2 s on a network error or HTTP 500, then `network_error`; a 65 s client
// timeout; no retry on 429. The orchestrator writes nothing to localStorage, sessionStorage, cookies or any
// analytics: all state lives in the object that `onState` receives.

import type {
  LookupRequest,
  LookupResult,
  LookupStarted,
  Notice,
  Progress,
  ReadRequest,
  ReadResponse,
  ScanRequest,
  ScanResponse,
} from "../reader/types";
import type { ResolveRequest, ResolveResponse } from "../resolver/types";
import { ledgerOf, type Ledger, type LedgerTiming } from "./ledger";
import { HOUSE_RE } from "./suggest";

export type { Ledger };

// ---------- public types ----------

export type Phase = "resolving" | "starting" | "scanning" | "reading" | "done" | "cancelled" | "failed";

/** The Service_States that an HTTP or network failure can cause (Req 16). `budget_exhausted` can also come with a result. */
export type ServiceKind =
  | "budget_exhausted"
  | "rate_limited"
  | "reader_unavailable"
  | "source_unavailable"
  | "geocoder_unavailable"
  | "network_error";

export interface SearchInput {
  address: string;
  city?: string;
  zip?: string;
}

export interface SearchState {
  /** Unique per `createSearch` call. A consumer drops every state whose id is not the id of the Search it shows. */
  searchId: number;
  phase: Phase;
  input: SearchInput;
  /** `deps.now()` at the moment this state was emitted. */
  at: number;
  resolve: ResolveResponse | null;
  started: LookupStarted | null;
  progress: Progress | null;
  /** The Pages of the scan request in flight (the reel highlight, Req 6.2); [] otherwise. */
  inFlight: string[];
  result: LookupResult | null;
  /** Notices of every response, without duplicates, in order of arrival. */
  notices: Notice[];
  service: ServiceKind | null;
  ledger: Ledger | null;
}

export interface FetchInit {
  method: "POST";
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal;
}
export type FetchFn = (url: string, init: FetchInit) => Promise<Response>;

export interface SearchDeps {
  fetch: FetchFn;
  /** Resolves after `ms`. Must resolve or reject early when `signal` aborts (a real one clears its timer). */
  sleep: (ms: number, signal?: AbortSignal) => Promise<void>;
  now: () => number;
}

export interface SearchHandle {
  readonly searchId: number;
  /** Stops the Search: no further request, the response of a request in flight is ignored. Emits one `cancelled` state. */
  cancel(): void;
  /** The latest state. */
  state(): SearchState;
  /** Resolves with the last state (done, failed or cancelled). Never rejects. */
  readonly done: Promise<SearchState>;
}

// ---------- constants ----------

export const REQUEST_TIMEOUT_MS = 65_000;
export const RETRY_DELAY_MS = 2_000;
/** The most Candidates a Resolve_Response holds (multi_place: 6). The orchestrator sends every one of them. */
export const MAX_EDS = 6;
export const READ_SLICE = 4;

export const API = {
  resolve: "/api/resolve",
  lookup: "/api/reader/lookup",
  scan: "/api/reader/scan",
  read: "/api/reader/read",
} as const;

let lastSearchId = 0;

// ---------- request layer ----------

type Reply =
  | { kind: "ok"; status: number; body: unknown }
  | { kind: "network" }
  | { kind: "cancelled" };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** `74 1/2` is the only spacing the reader accepts before the fraction. */
const cleanHouse = (h: string): string => h.replace(/\s*1\/2$/, " 1/2");

/** The house number and street of an address, or null when the address has no leading house number (Req 5.2). */
export function parseAddress(address: string): { house: string; street: string } | null {
  const m = HOUSE_RE.exec(address);
  if (m === null) return null;
  const street = m[2].trim();
  return street === "" ? null : { house: cleanHouse(m[1]), street };
}

// ---------- createSearch ----------

export function createSearch(input: SearchInput, deps: SearchDeps, onState: (s: SearchState) => void): SearchHandle {
  const searchId = ++lastSearchId;
  const life = new AbortController();
  let cancelled = false;
  let ended = false;
  let s: SearchState = {
    searchId,
    phase: "resolving",
    input: { ...input },
    at: deps.now(),
    resolve: null,
    started: null,
    progress: null,
    inFlight: [],
    result: null,
    notices: [],
    service: null,
    ledger: null,
  };

  const alive = (): boolean => !cancelled;

  function emit(patch: Partial<SearchState>): void {
    if (!alive()) return; // a late response never reaches the screen
    s = { ...s, ...patch, at: deps.now() };
    onState(s);
  }

  function end(phase: "done" | "failed", patch: Partial<SearchState> = {}): void {
    if (!alive()) return;
    ended = true;
    emit({ ...patch, phase, inFlight: [] });
  }

  function fail(service: ServiceKind): void {
    end("failed", { service });
  }

  /** One request attempt with the 65 s timeout (Req 5.7). */
  async function attempt(url: string, payload: unknown): Promise<Reply> {
    const ac = new AbortController();
    const timer = new AbortController();
    const onCancel = (): void => ac.abort();
    life.signal.addEventListener("abort", onCancel, { once: true });
    void deps.sleep(REQUEST_TIMEOUT_MS, timer.signal).then(
      () => {
        if (!timer.signal.aborted) ac.abort();
      },
      () => undefined,
    );
    const aborted = new Promise<never>((_, reject) => {
      ac.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
    });
    aborted.catch(() => undefined);
    try {
      const res = await Promise.race([
        deps.fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
          signal: ac.signal,
        }),
        aborted,
      ]);
      let body: unknown = null;
      try {
        body = await Promise.race([res.json() as Promise<unknown>, aborted]);
      } catch {
        if (ac.signal.aborted) throw new Error("aborted");
        body = null; // not JSON
      }
      return { kind: "ok", status: res.status, body };
    } catch {
      return life.signal.aborted ? { kind: "cancelled" } : { kind: "network" };
    } finally {
      timer.abort();
      life.signal.removeEventListener("abort", onCancel);
    }
  }

  /** One retry after 2 s on a network error or HTTP 500; never on 429 (Req 5.6, 16.4). */
  async function call(url: string, payload: unknown): Promise<Reply> {
    let r = await attempt(url, payload);
    if (r.kind === "cancelled") return r;
    if (r.kind === "network" || (r.kind === "ok" && r.status === 500)) {
      try {
        await deps.sleep(RETRY_DELAY_MS, life.signal);
      } catch {
        // an aborted sleep: the cancel check below decides
      }
      if (!alive()) return { kind: "cancelled" };
      r = await attempt(url, payload);
      if (r.kind === "ok" && r.status === 500) return { kind: "network" };
    }
    return r;
  }

  /** The Service_State of a reply that is not a usable 200, or null for a 200. */
  function serviceOf(r: Reply, route: "resolver" | "reader"): ServiceKind | null {
    if (r.kind !== "ok") return "network_error";
    if (r.status === 200) return null;
    if (r.status === 429) return "rate_limited";
    if (r.status === 502) return "source_unavailable";
    if (r.status === 503 && route === "reader") return "reader_unavailable";
    return "network_error";
  }

  const mergeNotices = (more: readonly Notice[] | undefined): Notice[] => {
    const out = [...s.notices];
    for (const n of more ?? []) if (!out.includes(n)) out.push(n);
    return out;
  };

  /** `budget_exhausted` and `reader_unavailable` can arrive with a result that is still shown (Req 16.1, 16.5). */
  const serviceOfResult = (notices: readonly Notice[], result: LookupResult | null): ServiceKind | null => {
    if (s.service !== null) return s.service;
    if (notices.includes("budget_exhausted") || result?.outcome === "budget_exhausted") return "budget_exhausted";
    if (notices.includes("reader_unavailable")) return "reader_unavailable";
    return null;
  };

  // Measured instants for the Duration_Estimate (Req 40.5): the first scan request sent, the last scan response received.
  const timing: LedgerTiming = { firstScanSentAt: null, lastScanAt: null };

  function ledgerFor(ed: string, progress: Progress | null, from: LookupStarted | null = s.started): Ledger {
    const sides = s.resolve?.candidates.find((c) => c.ed === ed)?.sides ?? [];
    const place = s.resolve?.places?.find((p) => p.eds.includes(ed));
    return ledgerOf(from, progress, ed, sides, place?.label ?? null, timing);
  }

  // ---------- the run ----------

  async function run(): Promise<void> {
    // 1. resolve (Req 5.1)
    const resolveBody: ResolveRequest = { address: input.address };
    if (input.city !== undefined && input.city !== "") resolveBody.city = input.city;
    if (input.zip !== undefined && input.zip !== "") resolveBody.zip = input.zip;
    const rr = await call(API.resolve, resolveBody);
    if (!alive()) return;
    // The resolver answers 400 (invalid_request) and 503 (geocoder_unavailable) with a ResolveResponse body.
    const resolved =
      rr.kind === "ok" && isRecord(rr.body) && typeof rr.body.status === "string" && Array.isArray(rr.body.candidates)
        ? (rr.body as unknown as ResolveResponse)
        : null;
    if (resolved === null) return fail(serviceOf(rr, "resolver") ?? "network_error");
    // Fixture_Mode (Req 24.7): the address is not recorded. This is the Offline_Demo screen, not a Service_State.
    if (resolved.fixture_miss === true) return end("done", { resolve: resolved });
    if (resolved.status === "geocoder_unavailable") return end("failed", { resolve: resolved, service: "geocoder_unavailable" });
    // Every status that starts a Lookup; any other (not_placed, not_covered, invalid_request, or one this build does not
    // know) ends here and the screen is chosen by `placementFor` (Req 36.5).
    const status: string = resolved.status;
    if (status !== "confident" && status !== "candidates" && status !== "multi_place" && status !== "street_position") {
      return end("done", { resolve: resolved });
    }

    // 2. lookup (Req 5.2)
    const parsed = parseAddress(input.address);
    const eds = resolved.candidates.map((c) => c.ed);
    if (parsed === null || resolved.city === null || eds.length === 0) return end("done", { resolve: resolved });
    emit({ phase: "starting", resolve: resolved });
    const lookupBody: LookupRequest = { house_number: parsed.house, street: parsed.street, city: resolved.city, eds };
    // Place tags (page-reader design 24.9): `places[i]` is the Place_ID of `eds[i]`, sent only for a multi_place answer.
    if (resolved.places !== undefined && resolved.places.length > 0) {
      lookupBody.places = eds.map((ed) => resolved.places!.find((p) => p.eds.includes(ed))?.id ?? null);
    }
    const lr = await call(API.lookup, lookupBody);
    if (!alive()) return;
    const bad = serviceOf(lr, "reader");
    if (bad !== null) return fail(bad);
    const started = (lr.kind === "ok" ? lr.body : null) as LookupStarted | null;
    if (!isRecord(started) || typeof started.lookup_id !== "string" || !Array.isArray(started.eds)) return fail("network_error");
    // A Lookup with nothing to scan cannot end honestly with a result.
    if (started.next === null || started.next === undefined) return fail("reader_unavailable");
    emit({ phase: "scanning", started, ledger: ledgerFor(started.next.ed, null, started) });

    // 3. scan, one request at a time, exactly the pages of `next` (Req 5.3)
    let next: { ed: string; pages: string[] } = started.next;
    let scanned: ScanResponse | null = null;
    for (;;) {
      const pages = [...next.pages];
      emit({ inFlight: pages, ledger: ledgerFor(next.ed, s.progress) });
      const body: ScanRequest = { lookup_id: started.lookup_id, pages };
      timing.firstScanSentAt ??= deps.now();
      const sr = await call(API.scan, body);
      if (!alive()) return;
      timing.lastScanAt = deps.now();
      const sbad = serviceOf(sr, "reader");
      if (sbad !== null) return fail(sbad);
      const res = (sr.kind === "ok" ? sr.body : null) as ScanResponse | null;
      if (!isRecord(res) || !isRecord(res.progress)) return fail("network_error");
      const notices = mergeNotices(res.notices);
      const result = res.result ?? s.result;
      emit({
        inFlight: [],
        progress: res.progress,
        notices,
        result,
        service: serviceOfResult(notices, result),
        ledger: ledgerFor(res.next?.ed ?? next.ed, res.progress),
      });
      if (res.result !== undefined) {
        scanned = res;
        break;
      }
      // Not finished: the server must name the next batch, and it must differ from the one just scanned,
      // or the loop would never end (a guard against a server that stops making progress).
      if (res.next === null || res.next === undefined) return fail("reader_unavailable");
      if (res.next.ed === next.ed && res.next.pages.length === pages.length && res.next.pages.every((p, i) => p === pages[i])) {
        return fail("reader_unavailable");
      }
      next = res.next;
    }

    // 4. read (Req 5.4, 5.5)
    let remaining = scanned.read_plan ?? [];
    if (remaining.length === 0) return end("done");
    emit({ phase: "reading" });
    while (remaining.length > 0) {
      const body: ReadRequest = { lookup_id: started.lookup_id, pages: remaining.slice(0, READ_SLICE) };
      const rd = await call(API.read, body);
      if (!alive()) return;
      const rbad = serviceOf(rd, "reader");
      if (rbad !== null) return fail(rbad);
      const res = (rd.kind === "ok" ? rd.body : null) as ReadResponse | null;
      if (!isRecord(res) || !isRecord(res.result) || !Array.isArray(res.remaining)) return fail("network_error");
      const notices = mergeNotices(res.notices);
      emit({ result: res.result, notices, service: serviceOfResult(notices, res.result) });
      // A server that keeps the same pages pending would loop forever: end with what we have.
      if (res.remaining.length >= remaining.length) break;
      remaining = res.remaining;
    }
    end("done");
  }

  const done: Promise<SearchState> = (async () => {
    emit({}); // the initial `resolving` state
    try {
      await run();
    } catch {
      // An unexpected error (never a message shown to the visitor): the honest generic state.
      try {
        if (!ended) fail("network_error");
      } catch {
        // onState itself threw; nothing more to do
      }
    }
    return s;
  })();

  return {
    searchId,
    cancel(): void {
      if (cancelled || ended) return;
      // Emitted by hand: `emit` drops everything once `cancelled` is set.
      s = { ...s, phase: "cancelled", inFlight: [], at: deps.now() };
      cancelled = true;
      life.abort();
      onState(s);
    },
    state: () => s,
    done,
  };
}
