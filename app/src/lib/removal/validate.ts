// Field rules of the Removal_Route (experience Req 21.3, 21.4). Pure: no store, no environment, no logging.
import type { PageIndex } from "../reader/pageIndex";

export const MAX_URL = 300;
export const MAX_MESSAGE = 2000;
export const MAX_CONTACT = 200;
export const LINE_MIN = 1;
export const LINE_MAX = 30;

export type RemovalType = "remove" | "error";

/** The submitted fields of a valid request. `ed`, `file` and `line` are all null or all set. */
export interface RemovalFields {
  type: RemovalType;
  url: string;
  ed: string | null;
  file: string | null;
  line: number | null;
  message: string;
  contact: string;
}

export type RemovalFieldName = "type" | "url" | "ed" | "file" | "line" | "message" | "contact";

export type Validation =
  | { kind: "honeypot" }
  | { kind: "invalid"; fields: RemovalFieldName[] }
  | { kind: "ok"; fields: RemovalFields };

const ED_RE = /^\d{1,3}-\d{1,4}[A-Za-z]?$/;
const FILE_RE = /^[\w.-]{1,128}$/;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const absent = (v: unknown): boolean => v === undefined || v === null || v === "";

/** A non-empty honeypot of any type. The form's `website` field. */
function honeypotFilled(v: unknown): boolean {
  return !absent(v) && !(typeof v === "string" && v.trim() === "");
}

/**
 * Checks the body of a request. A non-empty honeypot wins over every other rule (Req 21.4). Otherwise every invalid
 * field is named, in a fixed order. Whether the ED, file and line exist in the Page_Index is `checkPage`'s job.
 */
export function validateRemoval(body: unknown): Validation {
  if (!isObject(body)) return { kind: "invalid", fields: ["type", "url", "message"] };
  if (honeypotFilled(body.website)) return { kind: "honeypot" };

  const bad: RemovalFieldName[] = [];

  const type = body.type === "remove" || body.type === "error" ? body.type : null;
  if (type === null) bad.push("type");

  const url = typeof body.url === "string" ? body.url.trim() : "";
  if (url.length < 1 || url.length > MAX_URL) bad.push("url");

  const anyPage = !absent(body.ed) || !absent(body.file) || !absent(body.line);
  let ed: string | null = null;
  let file: string | null = null;
  let line: number | null = null;
  if (anyPage) {
    if (typeof body.ed === "string" && ED_RE.test(body.ed.trim())) ed = body.ed.trim();
    else bad.push("ed");
    if (typeof body.file === "string" && FILE_RE.test(body.file.trim())) file = body.file.trim();
    else bad.push("file");
    const n =
      typeof body.line === "number" ? body.line : typeof body.line === "string" && /^\d{1,2}$/.test(body.line.trim()) ? Number(body.line.trim()) : NaN;
    if (Number.isInteger(n) && n >= LINE_MIN && n <= LINE_MAX) line = n;
    else bad.push("line");
  }

  if (typeof body.message !== "string" || body.message.length > MAX_MESSAGE) bad.push("message");

  let contact = "";
  if (!absent(body.contact)) {
    if (typeof body.contact === "string" && body.contact.length <= MAX_CONTACT) contact = body.contact;
    else bad.push("contact");
  }

  if (bad.length > 0 || type === null) return { kind: "invalid", fields: bad };
  return { kind: "ok", fields: { type, url, ed, file, line, message: body.message as string, contact } };
}

/** True when the fields name no page, or a page of the Page_Index (line 1 to 30 is already checked by `validateRemoval`). */
export function checkPage(fields: RemovalFields, index: PageIndex): boolean {
  if (fields.ed === null || fields.file === null) return true;
  return index.page(fields.ed, fields.file) !== undefined;
}
