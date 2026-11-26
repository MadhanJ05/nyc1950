// The card's way back (nyc-map Req 24.9, 18.14). Pure; imported by the lazy card chunks only.

import { decodeSlug } from "../ui/recordUrl";
import { addressPhrase } from "../ui/summary";

/** The card's way back (Req 24.9, 18.14): to San Juan Hill on the exhibition, to the address on a Map_Record. */
export function backLabel(segments: readonly string[] | null | undefined): string | undefined {
  const s = (segments ?? []).filter((x) => x !== "" && !x.startsWith("(") && !x.startsWith("__"));
  if (s[0] === "erased") return "Back to San Juan Hill";
  if (s[0] === "record" && s[2]) return `Back to ${addressPhrase(decodeSlug(s[2]))}`;
  return undefined;
}
