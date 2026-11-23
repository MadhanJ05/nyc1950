// Request validation (Requirement 10.1, 10.2). Pure: no I/O, never throws.
import type { ResolveResponse } from "./types";

export type InvalidField = "address" | "city" | "zip";

export interface ValidRequest {
  /** Trimmed address, 1 to 200 characters. */
  address: string;
  /** House number as written: 1 to 6 digits, optionally one letter. */
  house_number: string;
  /** Street part of the address (everything after the house number), trimmed. */
  street: string;
  /** Trimmed city, or null when absent or blank. */
  city: string | null;
  /** ZIP exactly as given (`12345` or `12345-6789`), or null when absent or blank. */
  zip: string | null;
}

export type ValidationResult =
  | { ok: true; request: ValidRequest }
  | { ok: false; invalid_fields: InvalidField[] };

const ADDRESS_RE = /^(\d{1,6}[A-Za-z]?)\s+(\S.*)$/;
const ZIP_RE = /^\d{5}(?:-\d{4})?$/;

/** Envelope shared by the responses built in this slice. Key order follows `ResolveResponse`. */
export function emptyResponse(
  status: "invalid_request" | "not_covered",
  message: string,
): ResolveResponse {
  return {
    status,
    city: null,
    candidates: [],
    candidate_total: 0,
    side_point: null,
    tie_break: "none",
    address_exists_today: null,
    map_position: null,
    message,
  };
}

function isAbsent(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === "string" && v.trim() === "");
}

/**
 * Validate a raw Resolve_Request (10.1). Returns the failing fields in the fixed order
 * address, city, zip. A blank (empty or whitespace-only) city or ZIP counts as absent.
 * When neither city nor ZIP is present, both `city` and `zip` are reported.
 */
export function validate(raw: unknown): ValidationResult {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return { ok: false, invalid_fields: ["address", "city", "zip"] };
  }
  const body = raw as Record<string, unknown>;
  const bad = new Set<InvalidField>();

  let address = "";
  let houseNumber = "";
  let street = "";
  if (typeof body.address !== "string") {
    bad.add("address");
  } else {
    address = body.address.trim();
    const m = address.length >= 1 && address.length <= 200 ? ADDRESS_RE.exec(address) : null;
    const st = m ? m[2].trim() : "";
    if (!m || st.length < 2 || !/\p{L}/u.test(st)) {
      bad.add("address");
    } else {
      houseNumber = m[1];
      street = st;
    }
  }

  let city: string | null = null;
  if (!isAbsent(body.city)) {
    if (typeof body.city !== "string") {
      bad.add("city");
    } else {
      const c = body.city.trim();
      if (c.length < 1 || c.length > 100) bad.add("city");
      else city = c;
    }
  }

  let zip: string | null = null;
  if (!isAbsent(body.zip)) {
    if (typeof body.zip !== "string" || !ZIP_RE.test(body.zip)) bad.add("zip");
    else zip = body.zip;
  }

  if (city === null && zip === null && !bad.has("city") && !bad.has("zip")) {
    bad.add("city");
    bad.add("zip");
  }

  if (bad.size > 0) {
    const order: InvalidField[] = ["address", "city", "zip"];
    return { ok: false, invalid_fields: order.filter((f) => bad.has(f)) };
  }
  return { ok: true, request: { address, house_number: houseNumber, street, city, zip } };
}

/** `invalid_request` response naming each failing field, with no candidates (10.2). */
export function invalidRequestResponse(fields: InvalidField[]): ResolveResponse {
  return {
    ...emptyResponse("invalid_request", `Invalid request: ${fields.join(", ")}`),
    invalid_fields: [...fields],
  };
}
