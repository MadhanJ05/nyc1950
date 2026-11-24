// In-memory KvStore. Used by every test, including the Showcase_Preread tests (Req 10.5).
// Spec: .kiro/specs/page-reader/design.md, section 11.

import type { KvStore } from "../cache";

type Entry =
  | { type: "string"; value: string; expiresAt: number | null }
  | { type: "hash"; value: Map<string, string>; expiresAt: number | null };

const INTEGER = /^-?\d+$/;

export class MemoryKv implements KvStore {
  private readonly data = new Map<string, Entry>();

  /** `now` returns milliseconds. Tests pass a fake clock to check expiry. */
  constructor(private readonly now: () => number = Date.now) {}

  /** Live entry, or undefined when missing or expired (an expired entry is removed). */
  private live(key: string): Entry | undefined {
    const e = this.data.get(key);
    if (e === undefined) return undefined;
    if (e.expiresAt !== null && e.expiresAt <= this.now()) {
      this.data.delete(key);
      return undefined;
    }
    return e;
  }

  private expiry(ttlSec?: number): number | null {
    return ttlSec === undefined ? null : this.now() + ttlSec * 1000;
  }

  private str(key: string): string | null {
    const e = this.live(key);
    if (e === undefined) return null;
    if (e.type !== "string") throw new Error("WRONGTYPE");
    return e.value;
  }

  async get(key: string): Promise<string | null> {
    return this.str(key);
  }

  async mget(keys: string[]): Promise<(string | null)[]> {
    // Like Redis MGET, a key that holds another type reads as missing instead of failing.
    return keys.map((k) => {
      const e = this.live(k);
      return e !== undefined && e.type === "string" ? e.value : null;
    });
  }

  async set(key: string, value: string, ttlSec?: number): Promise<void> {
    // Like Redis SET: replaces any type and clears any earlier expiry.
    this.data.set(key, { type: "string", value, expiresAt: this.expiry(ttlSec) });
  }

  async incrBy(key: string, by: number, ttlSec?: number): Promise<number> {
    if (!Number.isInteger(by)) throw new Error("ERR value is not an integer");
    const current = this.str(key);
    if (current !== null && !INTEGER.test(current)) throw new Error("ERR value is not an integer");
    const next = (current === null ? 0 : Number(current)) + by;
    const old = this.live(key);
    this.data.set(key, {
      type: "string",
      value: String(next),
      expiresAt: ttlSec !== undefined ? this.expiry(ttlSec) : (old?.expiresAt ?? null),
    });
    return next;
  }

  async hincrBy(key: string, field: string, by: number, ttlSec?: number): Promise<number> {
    if (!Number.isInteger(by)) throw new Error("ERR value is not an integer");
    const e = this.live(key);
    if (e !== undefined && e.type !== "hash") throw new Error("WRONGTYPE");
    const hash = e?.type === "hash" ? e.value : new Map<string, string>();
    const current = hash.get(field);
    if (current !== undefined && !INTEGER.test(current)) throw new Error("ERR hash value is not an integer");
    const next = (current === undefined ? 0 : Number(current)) + by;
    hash.set(field, String(next));
    this.data.set(key, {
      type: "hash",
      value: hash,
      expiresAt: ttlSec !== undefined ? this.expiry(ttlSec) : (e?.expiresAt ?? null),
    });
    return next;
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    const e = this.live(key);
    if (e === undefined) return {};
    if (e.type !== "hash") throw new Error("WRONGTYPE");
    return Object.fromEntries(e.value);
  }
}
