// Record_URL slug (experience spec, design section 6; Requirements 5.9, 17.1).
// Browser-safe: no imports at runtime.
//
//   recordUrl("manhattan", "74 E 7th St")  ->  "/record/manhattan/74-E-7th-St"
//
// The URL carries the city and the address as submitted, and nothing else: no Lookup_Id, no person value.
//
// Encoding, per character of the address after trimming and collapsing whitespace to single spaces:
//   space              -> "-"
//   "-"                -> "--"
//   "-" next to space  -> "_h"   (refinement 1, see below)
//   "_"                -> "__"   (refinement 2)
//   "%"                -> "_p"   (refinement 2)
//   anything else      -> encodeURIComponent(char)
// Case is kept, so the decoded heading reads as the visitor typed it.
//
// How Next.js 16.4.6 delivers the slug (observed with `next start`, not documented): the page component receives the
// URL segment as written (`a%20b` stays `a%20b`) while `generateMetadata` receives it percent-decoded once (`a b`).
// `decodeSlug` is called in both places, so it must give the same address for the segment as written and for the
// segment decoded once. That holds because the slug of encodeSlug never lets a "%" survive decoding as a "%": the
// only characters that need a "%" escape are the ones encodeURIComponent writes, and the three characters that would
// clash with the escapes (hyphen beside a space, "_" and "%") use the unreserved escape character "_", which
// decodeURIComponent leaves alone.
//
// Refinement 1 of the design rule: with "-" -> "--" and space -> "-" alone, a hyphen beside a space ("a -b" and
// "a- b") would both give "a---b", and the round trip of Property 5 would fail. A hyphen that touches a space is
// therefore written "_h". Refinement 2: "_" starts an escape, so a literal "_" is written "__"; "%" is written "_p"
// so that an address containing "%2D" is never read as an escape after Next's decoding.
// Every address without hyphens beside spaces, "_" and "%" gives exactly the slug the design rule gives.

import type { CoveredCity } from "../reader/types";

/** Trim and collapse every run of whitespace to one space: the form of the address that a slug can carry. */
export function normalizeAddress(address: string): string {
  return address.trim().replace(/\s+/g, " ");
}

/** encodeURIComponent throws on a lone surrogate; such text is not an address, so it becomes U+FFFD. */
const wellFormed = (s: string): string => s.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "\uFFFD");

/** The URL path segment for an address. */
export function encodeSlug(address: string): string {
  const chars = Array.from(wellFormed(normalizeAddress(address)));
  let out = "";
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (ch === " ") out += "-";
    else if (ch === "-") out += chars[i - 1] === " " || chars[i + 1] === " " ? "_h" : "--";
    else if (ch === "_") out += "__";
    else if (ch === "%") out += "_p";
    else out += encodeURIComponent(ch);
  }
  return out;
}

const safeDecode = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

const ESCAPES: ReadonlyMap<string, string> = new Map([
  ["--", "-"],
  ["-", " "],
  ["_h", "-"],
  ["__", "_"],
  ["_p", "%"],
]);

/**
 * The inverse of encodeSlug, for the slug as written in the URL or percent-decoded once (see above): "--" is a hyphen,
 * a single "-" is a space, "_h" is a hyphen beside a space, "__" is "_" and "_p" is "%". The text between them is
 * percent-decoded after the split (a no-op on a slug that was already decoded, because such text holds no "%"). An
 * unknown "_x" and a malformed percent escape are kept as written. The result is the address with its whitespace
 * collapsed.
 */
export function decodeSlug(slug: string): string {
  return slug.replace(/--|-|_[hp_]|[^-_]+|_/g, (tok) => ESCAPES.get(tok) ?? safeDecode(tok));
}

export function recordUrl(city: CoveredCity, address: string): string {
  return `/record/${city}/${encodeSlug(address)}`;
}
