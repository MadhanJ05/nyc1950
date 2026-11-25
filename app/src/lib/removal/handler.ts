// POST /api/removal logic (experience Req 21). The route file binds the dependencies; this file never reads the
// environment. Answers: 202 `{ ok: true }` (no identifier), 400 `invalid_request` with `invalid_fields`, 429
// `rate_limited`, 503 `removal_unavailable`. Every response is `no-store`.
//
// Order: unavailable (no secret, no store) -> content type and size -> JSON -> honeypot (202) -> field rules ->
// Page_Index -> limits -> store. The log line is `{ code, ms }`: no field value, IP, key or error message.
import { randomUUID } from "node:crypto";
import { MAX_BODY_BYTES } from "../reader/handlers";
import type { KvStore } from "../reader/cache";
import type { PageIndex } from "../reader/pageIndex";
import { clientIp, clientKey } from "./clientKey";
import { admitRemoval, saveRemoval, type RemovalRequest } from "./store";
import { checkPage, validateRemoval, type RemovalFieldName } from "./validate";

export type RemovalLogCode = "accepted" | "honeypot" | "invalid_request" | "rate_limited" | "removal_unavailable";

export interface RemovalDeps {
  store: KvStore;
  /** `REMOVAL_HASH_SECRET`, trimmed; undefined when unset or blank (the route answers 503). */
  secret: string | undefined;
  pageIndex: () => Promise<PageIndex>;
  now: () => number;
  randomId: () => string;
  log: (e: { code: RemovalLogCode; ms: number }) => void;
}

export const defaultRemovalLog: RemovalDeps["log"] = (e) => {
  console.info(JSON.stringify({ code: e.code, ms: Math.round(e.ms) }));
};
export const defaultRandomId = (): string => randomUUID();

const MESSAGES = {
  invalid_request: "The request has a missing or invalid field.",
  rate_limited: "Too many requests. Try again later.",
  removal_unavailable: "Removal requests can't be taken right now.",
} as const;

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
const accepted = (): Response => json({ ok: true }, 202);
const invalid = (fields: RemovalFieldName[]): Response =>
  json({ error: "invalid_request", message: MESSAGES.invalid_request, invalid_fields: fields }, 400);

async function readLimited(req: Request): Promise<Uint8Array | null> {
  const declared = req.headers.get("content-length");
  if (declared !== null && /^\d+$/.test(declared) && Number(declared) > MAX_BODY_BYTES) return null;
  if (req.body === null) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** The parsed JSON body, or undefined when the content type, size, encoding or syntax is wrong. */
async function parseBody(req: Request): Promise<unknown> {
  if (req.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") return undefined;
  try {
    const bytes = await readLimited(req);
    if (bytes === null) return undefined;
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
  } catch {
    return undefined;
  }
}

/** `deps` is null when the route could not bind a store (misconfigured, or refused): 503. */
export async function handleRemoval(req: Request, deps: RemovalDeps | null): Promise<Response> {
  const start = deps?.now() ?? Date.now();
  const done = (code: RemovalLogCode, res: Response): Response => {
    try {
      (deps?.log ?? defaultRemovalLog)({ code, ms: Math.max(0, (deps?.now() ?? Date.now()) - start) });
    } catch {
      /* a broken sink must not change the response */
    }
    return res;
  };
  const unavailable = (): Response => done("removal_unavailable", json({ error: "removal_unavailable", message: MESSAGES.removal_unavailable }, 503));

  if (deps === null || deps.secret === undefined) return unavailable();

  const body = await parseBody(req);
  if (body === undefined) return done("invalid_request", invalid([]));

  const v = validateRemoval(body);
  if (v.kind === "honeypot") return done("honeypot", accepted());
  if (v.kind === "invalid") return done("invalid_request", invalid(v.fields));

  try {
    if (!checkPage(v.fields, await deps.pageIndex())) return done("invalid_request", invalid(["ed", "file", "line"]));

    const nowMs = deps.now();
    const key = clientKey(clientIp(req), deps.secret);
    const admitted = await admitRemoval(deps.store, key, nowMs);
    if (admitted.admission !== "ok") {
      return done("rate_limited", json({ error: "rate_limited", message: MESSAGES.rate_limited }, 429));
    }
    const request: RemovalRequest = { v: 1, id: deps.randomId(), created: new Date(nowMs).toISOString(), ...v.fields };
    await saveRemoval(deps.store, request, admitted.n, nowMs);
    return done("accepted", accepted());
  } catch {
    return unavailable(); // store or Page_Index failure: nothing about it is reported
  }
}
