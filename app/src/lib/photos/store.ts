// The Photo_Store (nyc-map Req 62.7, 62.8; design "Lot_Photo"): which Archives record a lot's photo is, and how many
// archive fetches today. Upstash Redis over the REST API when the store is configured (the same credentials as the
// resolver's cache, `upstashCredentials`), else one process's memory. No npm dependency, `fetch` only.
//
// Keys (`ph:v2:` since 1 Dec 2026, so the "none" answers of lettered-file lots under `ph:v1:` are forgotten; never
// another module's prefix):
//   ph:v2:io:<bbl>    the record (`IO_<uuid>`), no expiry; or "none", 30 days (the Archives may add photos)
//   ph:v2:day:<date>  the archive fetches of one UTC day, INCR then EXPIRE 2 days
// Failure rules: a failed read is a miss, a failed write is dropped, a failed count falls back to the memory count.
// Secrets: the URL and token appear in no log line, error or return value.

export const PHOTO_KEY_PREFIX = "ph:v2:";
export const NONE = "none";
/** How long a lot with no photo stays "none" before the Archives are asked again. */
export const NONE_TTL_S = 30 * 24 * 3600;
const DAY_TTL_S = 2 * 24 * 3600;

export interface PhotoStore {
  /** The cached record of a lot: an `IO_…` reference, NONE, or null when unknown. */
  getRecord(bbl: string): Promise<string | null>;
  putRecord(bbl: string, value: string): Promise<void>;
  /** Counts one archive fetch on `day` (YYYY-MM-DD) and returns the day's count so far. */
  countFetch(day: string): Promise<number>;
  /** Generic value store with TTL. */
  putValue(key: string, value: string, ttlSeconds: number): Promise<void>;
  getValue(key: string): Promise<string | null>;
}

export class MemoryPhotoStore implements PhotoStore {
  private readonly records = new Map<string, { value: string; until: number }>();
  private readonly days = new Map<string, number>();
  private readonly values = new Map<string, { value: string; until: number }>();
  constructor(private readonly now: () => number = Date.now) {}

  async getRecord(bbl: string): Promise<string | null> {
    const r = this.records.get(bbl);
    if (!r) return null;
    if (r.until <= this.now()) {
      this.records.delete(bbl);
      return null;
    }
    return r.value;
  }

  async putRecord(bbl: string, value: string): Promise<void> {
    this.records.set(bbl, { value, until: value === NONE ? this.now() + NONE_TTL_S * 1000 : Number.POSITIVE_INFINITY });
  }

  async countFetch(day: string): Promise<number> {
    const n = (this.days.get(day) ?? 0) + 1;
    this.days.set(day, n);
    // Older days of the same counter only: the thumbnail counter (`thumb:<date>`) and the photo counter (`<date>`) live
    // side by side, and a text comparison across the two would drop one of them.
    const prefix = day.slice(0, day.length - 10);
    for (const d of this.days.keys()) if (d.length === day.length && d.startsWith(prefix) && d < day) this.days.delete(d);
    return n;
  }

  async putValue(key: string, value: string, ttlSeconds: number): Promise<void> {
    this.values.set(key, { value, until: this.now() + ttlSeconds * 1000 });
  }

  async getValue(key: string): Promise<string | null> {
    const r = this.values.get(key);
    if (!r) return null;
    if (r.until <= this.now()) {
      this.values.delete(key);
      return null;
    }
    return r.value;
  }
}

export interface UpstashPhotoStoreOptions {
  fetch: typeof fetch;
  timeoutMs?: number;
  /** Used when a count can't be moved in the store, so the cap still holds on this instance. */
  fallback?: PhotoStore;
}

export class UpstashPhotoStore implements PhotoStore {
  private readonly base: string;
  private readonly fallback: PhotoStore;
  constructor(
    url: string,
    private readonly token: string,
    private readonly opts: UpstashPhotoStoreOptions,
  ) {
    this.base = url.trim().replace(/\/+$/, "");
    this.fallback = opts.fallback ?? new MemoryPhotoStore();
  }

  private async post(path: string, body: unknown): Promise<unknown> {
    const res = await this.opts.fetch(this.base + path, {
      method: "POST",
      headers: { Authorization: `Bearer ${this.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.opts.timeoutMs ?? 2000),
      cache: "no-store",
    });
    if (!res.ok) throw new Error("store_http");
    return res.json();
  }

  async getRecord(bbl: string): Promise<string | null> {
    try {
      const r = (await this.post("", ["GET", `${PHOTO_KEY_PREFIX}io:${bbl}`])) as { result?: unknown };
      return typeof r?.result === "string" ? r.result : null;
    } catch {
      return null;
    }
  }

  async putRecord(bbl: string, value: string): Promise<void> {
    const key = `${PHOTO_KEY_PREFIX}io:${bbl}`;
    try {
      await this.post("", value === NONE ? ["SET", key, value, "EX", String(NONE_TTL_S)] : ["SET", key, value]);
    } catch {
      /* a lost write only costs one more archive search later */
    }
  }

  async countFetch(day: string): Promise<number> {
    const key = `${PHOTO_KEY_PREFIX}day:${day}`;
    try {
      const r = (await this.post("/pipeline", [["INCR", key], ["EXPIRE", key, String(DAY_TTL_S)]])) as { result?: unknown }[];
      const n = Array.isArray(r) ? r[0]?.result : undefined;
      if (typeof n === "number" && Number.isFinite(n)) return n;
      throw new Error("store_reply");
    } catch {
      return this.fallback.countFetch(day);
    }
  }

  async putValue(key: string, value: string, ttlSeconds: number): Promise<void> {
    try {
      await this.post("", ["SET", `${PHOTO_KEY_PREFIX}${key}`, value, "EX", String(ttlSeconds)]);
    } catch {
      /* lost writes are acceptable */
    }
  }

  async getValue(key: string): Promise<string | null> {
    try {
      const r = (await this.post("", ["GET", `${PHOTO_KEY_PREFIX}${key}`])) as { result?: unknown };
      return typeof r?.result === "string" ? r.result : null;
    } catch {
      return null;
    }
  }
}
