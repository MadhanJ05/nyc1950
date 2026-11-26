// The Record_Panel's Summary_Heading and Address_Phrase (nyc-map task 10.1; Req 18.2, 18.3). Pure.
//
//   summaryHeading(10, "74 E 7th St")                    -> "Ten people lived at 74 East 7th Street."
//   summaryHeading(1, "74 E 7th St")                     -> "One person lived at 74 East 7th Street."
//   summaryHeading(21, "74 E 7th St")                    -> "21 people lived at 74 East 7th Street."
//   summaryHeading(3, "74 E 8th St", { unconfirmed: "74" }) -> "Three people were recorded at number 74."
//
// The Address_Phrase spells out the street's direction (the token after the house number) and type (the last token)
// and leaves every other token as typed, so a name is never "corrected".

const WORDS = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen",
  "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty",
] as const;

const DIRECTIONS: Readonly<Record<string, string>> = Object.freeze({
  e: "East", w: "West", n: "North", s: "South", ne: "Northeast", nw: "Northwest", se: "Southeast", sw: "Southwest",
});
const TYPES: Readonly<Record<string, string>> = Object.freeze({
  st: "Street", ave: "Avenue", av: "Avenue", pl: "Place", blvd: "Boulevard", dr: "Drive", rd: "Road", sq: "Square",
  ter: "Terrace", ct: "Court", ln: "Lane", pkwy: "Parkway", hwy: "Highway", cir: "Circle", aly: "Alley",
});

/** "Ten", "One", or digits above twenty. */
export function countWord(n: number): string {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(`countWord: ${n}`);
  if (n > 20) return String(n);
  const w = WORDS[n];
  return w.charAt(0).toUpperCase() + w.slice(1);
}

const bare = (t: string): string => t.toLowerCase().replace(/\.$/, "");

/** "74 E 7th St" -> "74 East 7th Street": the direction after a leading house number and the final type, spelled out. */
export function addressPhrase(address: string): string {
  const tokens = address.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return "";
  const startsWithNumber = /\d/.test(tokens[0]);
  const dirAt = startsWithNumber ? 1 : 0;
  return tokens
    .map((t, i) => {
      if (i === dirAt && i < tokens.length - 1 && Object.hasOwn(DIRECTIONS, bare(t))) return DIRECTIONS[bare(t)];
      if (i === tokens.length - 1 && i > dirAt && Object.hasOwn(TYPES, bare(t))) return TYPES[bare(t)];
      return t;
    })
    .join(" ");
}

/** The Summary_Heading (Req 18.2, 18.3), counting only the Person_Rows shown. */
export function summaryHeading(count: number, address: string, opts: { unconfirmed?: string } = {}): string {
  const people = count === 1 ? "person" : "people";
  if (opts.unconfirmed !== undefined) return `${countWord(count)} ${people} ${count === 1 ? "was" : "were"} recorded at number ${opts.unconfirmed}.`;
  return `${countWord(count)} ${people} lived at ${addressPhrase(address)}.`;
}

/** The fixed sub line under the Summary_Heading (Req 18.1). */
export const RECORD_SUBLINE = "Read from the census taker's handwriting. Every name sits beside its line of ink.";
