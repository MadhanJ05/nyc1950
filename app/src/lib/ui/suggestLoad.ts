// Loads the Suggestion_Index from the app's own origin: the pointer first, then the hashed file it names.
// These are the only two requests the Combobox ever makes (Req 4.1); no typed text is sent anywhere.
// Browser-safe: no Node imports.

import type { SuggestIndex } from "./suggestIndex";

export const SUGGEST_POINTER_PATH = "/suggest/current.json";
const FILE_RE = /^index\.[0-9a-f]{8}\.json$/;

async function getJson(fetchFn: typeof fetch, url: string): Promise<unknown> {
  const res = await fetchFn(url, { credentials: "omit" });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

export async function loadSuggestIndex(fetchFn: typeof fetch = (...a) => fetch(...a)): Promise<SuggestIndex> {
  const pointer = (await getJson(fetchFn, SUGGEST_POINTER_PATH)) as { file?: unknown };
  if (typeof pointer?.file !== "string" || !FILE_RE.test(pointer.file)) throw new Error("bad suggest pointer");
  const index = (await getJson(fetchFn, `/suggest/${pointer.file}`)) as Partial<SuggestIndex>;
  if (index?.v !== 1 || typeof index.cities !== "object" || index.cities === null) throw new Error("bad suggest index");
  return index as SuggestIndex;
}
