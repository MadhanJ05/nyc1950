// The Removal_Form's fixed texts, prefill and error mapping (experience spec Requirement 20, design "/report page").
// Browser-safe and pure. The limits come from the Removal_Route's own rules, so the form and the route cannot drift apart.
import { MAX_CONTACT, MAX_MESSAGE, MAX_URL, type RemovalFieldName, type RemovalType } from "../removal/validate";

export { MAX_CONTACT, MAX_MESSAGE, MAX_URL };
export type { RemovalFieldName, RemovalType };

/** The longest ED ("999-9999A"), file name and line number the route accepts (see `validate.ts`). */
export const MAX_ED = 9;
export const MAX_FILE = 128;
export const MAX_LINE = 2;

export const REMOVAL_TEXT = {
  title: "Report an error or request removal",
  lede: "No account is needed. Tell us what is wrong, or ask for a person to be hidden from the results.",
  typeLegend: "What would you like to do?",
  typeRemove: "Remove a person from the results",
  typeError: "Report an error in a reading",
  urlLabel: "Record page or address",
  urlHint: "The address of the page you were on, or the address you looked up.",
  pageLegend: "Page and line (optional)",
  pageHint: "Filled in for you when you come from a person's line. Give all three or none.",
  edLabel: "District",
  fileLabel: "Page file",
  lineLabel: "Line (1 to 30)",
  messageLabel: "Message",
  messageHint: "Say which person or reading you mean, and what should change.",
  contactLabel: "Contact (optional)",
  contactHint: "Only if you want a reply. An email address or a phone number.",
  honeypotLabel: "Leave this field empty",
  retention:
    "We delete this request, and your contact if you gave one, 90 days after you send it. If a removal is approved, we keep only the district, the page file and the line number, so that the person stays hidden. The original page stays public at the U.S. National Archives.",
  submit: "Send request",
  sending: "Sending",
  thanks: "Thank you. We'll review this request, and removals are applied to all results.",
  home: "Back to the search",
} as const;

/** The inline text of each field the route can reject. */
export const FIELD_ERRORS: Record<RemovalFieldName, string> = {
  type: "Choose one of the two options.",
  url: `Give the record page or address, up to ${MAX_URL} characters.`,
  ed: "The district looks wrong. It reads like 31-533.",
  file: "The page file looks wrong.",
  line: "The line must be a number from 1 to 30.",
  message: `The message can be up to ${MAX_MESSAGE} characters.`,
  contact: `The contact can be up to ${MAX_CONTACT} characters.`,
};

/** The form-level text of the other outcomes. Calm, and always says the input is still there. */
export const FORM_ERRORS = {
  invalid: "Something in the form needs another look. Your text is still here.",
  rate_limited: "Too many requests came in from this connection. Please try again in a little while. Your text is still here.",
  removal_unavailable: "Requests cannot be received right now. Please try again later. Your text is still here.",
  network: "The request did not go through. Please check your connection and try again. Your text is still here.",
} as const;

const FIELD_NAMES: readonly RemovalFieldName[] = ["type", "url", "ed", "file", "line", "message", "contact"];

export interface RemovalValues {
  type: RemovalType | "";
  url: string;
  ed: string;
  file: string;
  line: string;
  message: string;
  contact: string;
}

export type RemovalPrefill = Partial<Record<"url" | "ed" | "file" | "line", string | string[] | undefined>>;

const first = (v: string | string[] | undefined): string => (Array.isArray(v) ? (v[0] ?? "") : (v ?? ""));

/** The prefilled values from the page's `searchParams`: the first value of each, cut to the field's limit. */
export function prefillValues(q: RemovalPrefill): RemovalValues {
  return {
    type: "",
    url: first(q.url).slice(0, MAX_URL),
    ed: first(q.ed).slice(0, MAX_ED),
    file: first(q.file).slice(0, MAX_FILE),
    line: first(q.line).slice(0, MAX_LINE),
    message: "",
    contact: "",
  };
}

/** The request body. The page triple is sent only when any of it is filled in, as the route requires all or none. */
export function removalBody(v: RemovalValues, honeypot: string): Record<string, string> {
  const body: Record<string, string> = { type: v.type, url: v.url.trim(), message: v.message, website: honeypot };
  if (v.contact.trim() !== "") body.contact = v.contact;
  if ([v.ed, v.file, v.line].some((s) => s.trim() !== "")) {
    body.ed = v.ed.trim();
    body.file = v.file.trim();
    body.line = v.line.trim();
  }
  return body;
}

/** Checks the two fields that have no sensible empty value, before anything is sent. */
export function localErrors(v: RemovalValues): Partial<Record<RemovalFieldName, string>> {
  const out: Partial<Record<RemovalFieldName, string>> = {};
  if (v.type === "") out.type = FIELD_ERRORS.type;
  if (v.url.trim() === "") out.url = FIELD_ERRORS.url;
  return out;
}

export type RemovalOutcome =
  | { kind: "sent" }
  | { kind: "fields"; errors: Partial<Record<RemovalFieldName, string>> }
  | { kind: "form"; text: string };

/** Maps a Removal_Route response (or a network failure, `null`) to what the form shows. */
export async function outcomeOf(res: Response | null): Promise<RemovalOutcome> {
  if (res === null) return { kind: "form", text: FORM_ERRORS.network };
  if (res.status === 202) return { kind: "sent" };
  let body: { error?: unknown; invalid_fields?: unknown } = {};
  try {
    body = (await res.json()) as typeof body;
  } catch {
    // A body that is not JSON falls through to the status.
  }
  if (res.status === 400 || body.error === "invalid_request") {
    const named = Array.isArray(body.invalid_fields)
      ? FIELD_NAMES.filter((f) => (body.invalid_fields as unknown[]).includes(f))
      : [];
    if (named.length === 0) return { kind: "form", text: FORM_ERRORS.invalid };
    return { kind: "fields", errors: Object.fromEntries(named.map((f) => [f, FIELD_ERRORS[f]])) };
  }
  if (res.status === 429 || body.error === "rate_limited") return { kind: "form", text: FORM_ERRORS.rate_limited };
  return { kind: "form", text: FORM_ERRORS.removal_unavailable };
}
