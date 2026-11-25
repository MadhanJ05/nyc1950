// Removal_List_Script (experience Req 22; design "scripts/removals.ts").
//
//   npm run removals                  list every stored Removal_Request of the last 91 UTC days, oldest first
//   npm run removals -- --approve ID  print the Suppression_List entry {"ed","file","line"} for request ID, nothing else
//   npm run removals -- --delete ID   expire request ID at once
//
// Credentials: the Upstash pair of the resolver, read from the environment in main() only (app/.env.local is
// loaded through Next's own env loader). No value is ever printed. The script makes no model call and imports no
// model or reader code, only the KvStore interface and the Upstash store.
// `--approve` edits no file: the owner pastes the printed entry into data/ref/suppressions.json and commits it.
// `--delete` does `set(key, "", 1)`: KvStore has no delete, and the empty value expires after one second.
import path from "node:path";
import { fileURLToPath } from "node:url";
import nextEnv from "@next/env";
import { UpstashKv } from "../src/lib/reader/kv/upstash";
import type { KvStore } from "../src/lib/reader/cache";
import { upstashCredentials } from "../src/lib/resolver/cache/upstash";
import { dayKey, parseRemovalRequest, requestKey, utcDay, type RemovalRequest } from "../src/lib/removal/store";

/** Today and the 90 days before it: a request lives 90 days and the day counter one day more. */
export const LIST_DAYS = 91;

export interface StoredRequest {
  key: string;
  request: RemovalRequest;
}

export interface RemovalsIo {
  out: (line: string) => void;
  err: (line: string) => void;
}

const DAY_MS = 86_400_000;

/** The UTC days of the window, oldest first. */
export function windowDays(nowMs: number): string[] {
  const days: string[] = [];
  for (let i = LIST_DAYS - 1; i >= 0; i--) days.push(utcDay(nowMs - i * DAY_MS));
  return days;
}

/** Every stored request of the window, oldest day first and by sequence number within a day. Deleted requests are skipped. */
export async function listRequests(kv: KvStore, nowMs: number): Promise<StoredRequest[]> {
  const found: StoredRequest[] = [];
  for (const day of windowDays(nowMs)) {
    const counter = Number(await kv.get(dayKey(day)));
    if (!Number.isSafeInteger(counter) || counter < 1) continue;
    const keys = Array.from({ length: counter }, (_, i) => requestKey(day, i + 1));
    const values = await kv.mget(keys);
    keys.forEach((key, i) => {
      const request = parseRemovalRequest(values[i] ?? null);
      if (request !== null) found.push({ key, request });
    });
  }
  return found;
}

/** The Suppression_List entry for a request: ED, file and line only. Null when the request names no line. */
export function suppressionEntry(r: RemovalRequest): { ed: string; file: string; line: number } | null {
  if (r.ed === null || r.file === null || r.line === null) return null;
  return { ed: r.ed, file: r.file, line: r.line };
}

export type Command = { kind: "list" } | { kind: "approve"; id: string } | { kind: "delete"; id: string };

/** The command of an argument list, or an error text. */
export function parseArgs(argv: readonly string[]): Command | string {
  if (argv.length === 0) return { kind: "list" };
  const [flag, id, ...rest] = argv;
  if ((flag === "--approve" || flag === "--delete") && id !== undefined && id !== "" && !id.startsWith("--") && rest.length === 0) {
    return { kind: flag === "--approve" ? "approve" : "delete", id };
  }
  return "usage: removals [--approve <id> | --delete <id>]";
}

/** Runs one command against `kv`. Returns the exit code: 0 done, 1 failed, 2 bad usage. */
export async function runRemovals(kv: KvStore, argv: readonly string[], io: RemovalsIo, nowMs: number = Date.now()): Promise<number> {
  const cmd = parseArgs(argv);
  if (typeof cmd === "string") {
    io.err(cmd);
    return 2;
  }
  let requests: StoredRequest[];
  try {
    requests = await listRequests(kv, nowMs);
  } catch {
    io.err("cannot read the removal requests from the store");
    return 1;
  }

  if (cmd.kind === "list") {
    for (const { request: r } of requests) {
      io.out(
        JSON.stringify({
          id: r.id,
          created: r.created,
          type: r.type,
          url: r.url,
          ed: r.ed,
          file: r.file,
          line: r.line,
          message: r.message,
          contact: r.contact,
        }),
      );
    }
    return 0;
  }

  const hit = requests.find((s) => s.request.id === cmd.id);
  if (hit === undefined) {
    io.err(`no removal request with id ${cmd.id} in the last ${LIST_DAYS} days`);
    return 1;
  }
  if (cmd.kind === "approve") {
    const entry = suppressionEntry(hit.request);
    if (entry === null) {
      io.err(`request ${cmd.id} names no ED, file and line: nothing to suppress`);
      return 1;
    }
    io.out(JSON.stringify(entry));
    return 0;
  }
  try {
    await kv.set(hit.key, "", 1);
  } catch {
    io.err("cannot delete the request from the store");
    return 1;
  }
  io.out(`deleted ${cmd.id}`);
  return 0;
}

export async function main(argv: readonly string[] = process.argv.slice(2)): Promise<number> {
  const io: RemovalsIo = { out: (l) => console.log(l), err: (l) => console.error(l) };
  const parsed = parseArgs(argv);
  if (typeof parsed === "string") {
    io.err(parsed);
    return 2;
  }
  nextEnv.loadEnvConfig(fileURLToPath(new URL("../", import.meta.url)));
  const creds = upstashCredentials(process.env);
  if (creds === null) {
    io.err("the Upstash credentials are not set in the environment");
    return 1;
  }
  let kv: KvStore;
  try {
    kv = new UpstashKv(creds.url, creds.token);
  } catch {
    io.err("the Upstash credentials are not valid");
    return 1;
  }
  return runRemovals(kv, argv, io);
}

// Runs only when this file is the entry point, never on import.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    () => {
      console.error("removals failed");
      process.exitCode = 1;
    },
  );
}
