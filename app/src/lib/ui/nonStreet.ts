// The non-street rules, shared by the Suggestion_Builder (scripts/suggest-build.ts) and the Exhibition_Page street list.
// Browser-safe, no imports.

/**
 * Names that are not streets, tested on every name (Current_Street, alias or 1950). The first matching rule gives the
 * reason. Written to be narrow: "E Boundary Rd" and "Charles River Ave" are streets and do not match.
 */
export const NON_STREET_RULES: readonly { reason: string; re: RegExp }[] = [
  // River, bay, channel, harbor, pond or brook as the last word, ignoring a trailing "(...)": "East River (West Channel)"
  { reason: "water", re: /\b(river|bay|channel|harbor|pond|brook)\s*(\([^)]*\)\s*)?$/i },
  { reason: "limits", re: /\b(borough|city|town|county|state)\s+(limits?|line)\b|\bward\s+line\b/i },
  { reason: "boundary", re: /\b(north|south|east|west|northern|southern|eastern|western)\s+boundary\b|\bboundary\s+(of|line)\b|\bboundary$/i },
  { reason: "greenway", re: /\bgreenway\b/i },
  { reason: "extended", re: /\b(extended|extensions?)\b/i },
  // Transcription junk in the 1950 names: a bracketed note, an illegible mark, two or more names joined by " . ", ".." or a comma.
  { reason: "bracket", re: /\[/ },
  { reason: "illegible", re: /illegible/i },
  { reason: "joined", re: /\s\.\s|\.\.|,/ },
  // Highways and numbered roads, not streets a household lived on: "I- 278", "I-95", "Rd 3".
  { reason: "interstate", re: /^I-\s*\d+/i },
  { reason: "numbered_road", re: /^Rd\s+\d+$/i },
];

/** Why `name` is not a street, or null. */
export function nonStreetReason(name: string): string | null {
  for (const r of NON_STREET_RULES) if (r.re.test(name)) return r.reason;
  return null;
}
