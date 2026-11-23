// In-memory GeocodeCache: unit tests and local dev without Upstash env.
import { canonicalEntry, type GeocodeCache, type GeographiesEntry } from "../geocodeCache";

export class MemoryGeocodeCache implements GeocodeCache {
  private readonly map = new Map<string, GeographiesEntry>();

  async get(key: string): Promise<GeographiesEntry | null> {
    const e = this.map.get(key);
    return e === undefined ? null : canonicalEntry(e);
  }

  async put(key: string, entry: GeographiesEntry): Promise<void> {
    this.map.set(key, canonicalEntry(entry));
  }

  get size(): number {
    return this.map.size;
  }
}
