// FileKv: a KvStore kept in one local JSON file. Only offline tools use it (the Paid_Eval script), with files under
// `tests/results/` (gitignored). The route handlers and the Showcase_Preread never bind it.
// Spec: .kiro/specs/page-reader/design.md, section 11 ("Bindings").
//
// File format: `{ "schema_version": 1, "entries": { "<key>": <value> } }`, keys sorted, written to a temp file and
// renamed into place. A string value is stored as a JSON string, a hash as a JSON object of strings.
//
// Expiry is not kept: an offline run is short and its file is scratch, so `ttlSec` is accepted and ignored.
// The file is read once, when the first command runs. A missing file is an empty store. A file that cannot be parsed
// throws on first use instead of being replaced, so a damaged file is never silently overwritten.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import type { KvStore } from "../cache";

const SCHEMA_VERSION = 1;
const INTEGER = /^-?\d+$/;

type Stored = string | Record<string, string>;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export class FileKv implements KvStore {
  /** One shared load, so commands that start together read the file once and share one map. */
  private loading: Promise<Map<string, Stored>> | null = null;
  /** Writes run one after another, so two commands never write the file at the same time. */
  private queue: Promise<void> = Promise.resolve();
  private counter = 0;

  constructor(private readonly file: string) {}

  private load(): Promise<Map<string, Stored>> {
    this.loading ??= this.read();
    return this.loading;
  }

  private async read(): Promise<Map<string, Stored>> {
    let text: string | null = null;
    try {
      text = await readFile(this.file, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    const map = new Map<string, Stored>();
    if (text !== null) {
      const raw: unknown = JSON.parse(text);
      if (!isRecord(raw) || raw.schema_version !== SCHEMA_VERSION || !isRecord(raw.entries)) {
        throw new Error("FileKv: unsupported file layout");
      }
      for (const [k, v] of Object.entries(raw.entries)) {
        if (typeof v === "string") map.set(k, v);
        else if (isRecord(v) && Object.values(v).every((x) => typeof x === "string")) map.set(k, v as Record<string, string>);
        else throw new Error("FileKv: unsupported value in the file");
      }
    }
    return map;
  }

  private persist(map: Map<string, Stored>): Promise<void> {
    const entries = Object.fromEntries([...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    const body = JSON.stringify({ schema_version: SCHEMA_VERSION, entries }, null, 2) + "\n";
    const tmp = `${this.file}.${process.pid}.${this.counter++}.tmp`;
    const run = this.queue.then(async () => {
      await mkdir(path.dirname(this.file), { recursive: true });
      await writeFile(tmp, body);
      await rename(tmp, this.file);
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  async get(key: string): Promise<string | null> {
    const v = (await this.load()).get(key);
    if (v === undefined) return null;
    if (typeof v !== "string") throw new Error("WRONGTYPE");
    return v;
  }

  async mget(keys: string[]): Promise<(string | null)[]> {
    const map = await this.load();
    return keys.map((k) => {
      const v = map.get(k);
      return typeof v === "string" ? v : null;
    });
  }

  async set(key: string, value: string, _ttlSec?: number): Promise<void> {
    const map = await this.load();
    map.set(key, value);
    await this.persist(map);
  }

  async incrBy(key: string, by: number, _ttlSec?: number): Promise<number> {
    if (!Number.isInteger(by)) throw new Error("ERR value is not an integer");
    const map = await this.load();
    const cur = map.get(key);
    if (cur !== undefined && typeof cur !== "string") throw new Error("WRONGTYPE");
    if (cur !== undefined && !INTEGER.test(cur)) throw new Error("ERR value is not an integer");
    const next = (cur === undefined ? 0 : Number(cur)) + by;
    map.set(key, String(next));
    await this.persist(map);
    return next;
  }

  async hincrBy(key: string, field: string, by: number, _ttlSec?: number): Promise<number> {
    if (!Number.isInteger(by)) throw new Error("ERR value is not an integer");
    const map = await this.load();
    const cur = map.get(key);
    if (cur !== undefined && typeof cur === "string") throw new Error("WRONGTYPE");
    const hash: Record<string, string> = cur === undefined ? {} : { ...cur };
    const old = hash[field];
    if (old !== undefined && !INTEGER.test(old)) throw new Error("ERR hash value is not an integer");
    const next = (old === undefined ? 0 : Number(old)) + by;
    hash[field] = String(next);
    map.set(key, hash);
    await this.persist(map);
    return next;
  }

  async hgetall(key: string): Promise<Record<string, string>> {
    const v = (await this.load()).get(key);
    if (v === undefined) return {};
    if (typeof v === "string") throw new Error("WRONGTYPE");
    return { ...v };
  }
}
