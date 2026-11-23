// File-backed GeocodeCache over tests/fixtures/geocode_cache.json.
// Spec: .kiro/specs/district-resolver/design.md section 3.3 and "Geocode_Cache" data model.
//
// The harness opens it read-only (`put` throws). The Geocode_Refresh_Command opens it writable,
// calls `put`, then `save()`, which writes `schema_version: 2` with sorted keys, 1-space indent
// and LF. Only `geographies` entries are written; legacy entries are not carried over (they were
// migrated to data/ref/corner_cache.json by pipeline/migrate_corner_cache.py).
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  canonicalEntry,
  isGeographiesEntry,
  type GeocodeCache,
  type GeographiesEntry,
} from "../geocodeCache";

/** <repo>/tests/fixtures/geocode_cache.json, resolved from this file's location. */
export const DEFAULT_GEOCODE_CACHE_PATH = fileURLToPath(
  new URL("../../../../../tests/fixtures/geocode_cache.json", import.meta.url),
);

/**
 * What the file holds for a key:
 * - `missing`: no such key;
 * - `geographies`: a valid GeographiesEntry;
 * - `not_geographies`: present, but not a valid GeographiesEntry (for example the legacy
 *   `[{lat, lon, matched, pre}]` shape of the pre-v2 file).
 */
export type EntryShape = "missing" | "geographies" | "not_geographies";

export class FileCacheError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FileCacheError";
  }
}

export interface FileGeocodeCacheOptions {
  /** Defaults to DEFAULT_GEOCODE_CACHE_PATH. */
  path?: string;
  /** Default true. When true, `put` and `save` throw. */
  readOnly?: boolean;
}

interface Loaded {
  entries: Map<string, GeographiesEntry>;
  /** Keys present in the file whose value is not a valid GeographiesEntry. */
  other: Set<string>;
}

export class FileGeocodeCache implements GeocodeCache {
  readonly path: string;
  readonly readOnly: boolean;
  private loading: Promise<Loaded> | null = null;

  constructor(opts: FileGeocodeCacheOptions = {}) {
    this.path = opts.path ?? DEFAULT_GEOCODE_CACHE_PATH;
    this.readOnly = opts.readOnly ?? true;
  }

  /** Reads the file once; a failed read is not retained, so the next call retries. */
  private load(): Promise<Loaded> {
    if (this.loading === null) {
      const p = this.read();
      this.loading = p;
      p.catch(() => {
        if (this.loading === p) this.loading = null;
      });
    }
    return this.loading;
  }

  private async read(): Promise<Loaded> {
    const loaded: Loaded = { entries: new Map(), other: new Set() };
    let text: string;
    try {
      text = await readFile(this.path, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT" && !this.readOnly) return loaded;
      throw new FileCacheError(`cannot read geocode cache file ${this.path}`);
    }
    let doc: unknown;
    try {
      doc = JSON.parse(text);
    } catch {
      throw new FileCacheError(`geocode cache file ${this.path} is not valid JSON`);
    }
    if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
      throw new FileCacheError(`geocode cache file ${this.path} is not a JSON object`);
    }
    const root = doc as Record<string, unknown>;
    let table: Record<string, unknown>;
    if ("schema_version" in root) {
      const entries = root.entries;
      if (root.schema_version !== 2 || typeof entries !== "object" || entries === null || Array.isArray(entries)) {
        throw new FileCacheError(`geocode cache file ${this.path} has an unsupported schema_version`);
      }
      table = entries as Record<string, unknown>;
    } else {
      // Pre-v2 file: a flat map of raw address -> locations. Every value is "not geographies".
      table = root;
    }
    for (const [key, value] of Object.entries(table)) {
      if (isGeographiesEntry(value)) loaded.entries.set(key, canonicalEntry(value));
      else loaded.other.add(key);
    }
    return loaded;
  }

  async get(key: string): Promise<GeographiesEntry | null> {
    const { entries } = await this.load();
    const e = entries.get(key);
    return e === undefined ? null : canonicalEntry(e);
  }

  /** Reports whether `key` is missing, a valid geographies entry, or some other shape. */
  async shapeOf(key: string): Promise<EntryShape> {
    const { entries, other } = await this.load();
    if (entries.has(key)) return "geographies";
    return other.has(key) ? "not_geographies" : "missing";
  }

  async put(key: string, entry: GeographiesEntry): Promise<void> {
    if (this.readOnly) throw new FileCacheError("geocode cache file is open read-only");
    if (!isGeographiesEntry(entry)) throw new FileCacheError("entry is not a valid geographies entry");
    const loaded = await this.load();
    loaded.entries.set(key, canonicalEntry(entry));
    loaded.other.delete(key);
  }

  /** Serialized file content: schema_version 2, entries sorted by key, 1-space indent, LF. */
  async serialize(): Promise<string> {
    const { entries } = await this.load();
    const sorted: Record<string, GeographiesEntry> = {};
    for (const key of [...entries.keys()].sort()) sorted[key] = entries.get(key)!;
    return JSON.stringify({ schema_version: 2, entries: sorted }, null, 1) + "\n";
  }

  /** Writes the serialized cache (temp file, then rename). Throws when read-only. */
  async save(): Promise<void> {
    if (this.readOnly) throw new FileCacheError("geocode cache file is open read-only");
    const text = await this.serialize();
    await mkdir(path.dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    await writeFile(tmp, text, "utf8");
    await rename(tmp, this.path);
  }
}
