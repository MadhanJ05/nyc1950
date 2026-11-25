// The Share_Card layout (1200 x 630), drawn by Satori through `next/og` (experience design section 12; design-direction
// signature moment 6). Satori takes only flexbox, explicit fonts and no CSS variables, so the palette tokens are
// copied into `shareCardTokens.ts` (a test compares them with `styles/tokens.css`).
//
// Two cards, one family. The found card is a museum print: the crop mounted on a paper mat, lit from one side, with a
// plate caption (the ED and the lines it was cut from, never a person). The text-only card is the Reading_Room
// surface with the title alone. Neither shows a typed person name (Req 17.3), and neither has any effect other than a
// soft lamp vignette and a hairline rule.

import { CARD_COLORS } from "./shareCardTokens";

export const CARD_SIZE = { width: 1200, height: 630 } as const;
export const PRODUCT_NAME = "The Previous Occupants";
export const FONT_NAME = "Instrument Serif";

export { CARD_COLORS };

const C = CARD_COLORS;

/** The title of a Record_URL: "Who lived at ADDRESS in 1950?". The page and metadata title keep ordinary spaces. */
export const cardTitle = (address: string): string => `Who lived at ${address} in 1950?`;

/** No-break space (U+00A0): Satori does not break a line at it. */
export const NBSP = "\u00A0";

/**
 * The title as drawn on the card. The address, with the " in 1950?" that follows it, is joined with no-break spaces,
 * so the title wraps only after "at": "Who lived at / 74 E 7th St in 1950?". The address never breaks inside itself;
 * `titleSize` makes the unbroken line fit instead.
 */
export const cardDisplayTitle = (address: string): string => `Who lived at ${`${address.trim()} in 1950?`.replace(/\s+/g, NBSP)}`;

/** Display copy of a title for the card: very long addresses are cut with an ellipsis (the page title keeps all of it). */
export function displayTitle(title: string, max = 84): string {
  const chars = Array.from(title);
  return chars.length <= max ? title : `${chars.slice(0, max - 1).join("").trimEnd()}\u2026`;
}

/** The average advance of Instrument Serif per em, rounded up (the face is condensed, about 0.38 in measured text). */
export const AVG_ADVANCE_EM = 0.44;
/** The text width, in px, of the title on the text-only card and in the left column of the found card. */
export const TITLE_WIDTH = { wide: 960, narrow: 340 } as const;

/**
 * Font size by title: the tier by length keeps a short address large; the size then shrinks until the longest line
 * that cannot break (a run with no ordinary space, which is the address) fits the width. Never below 24 px.
 */
export function titleSize(title: string, narrow: boolean): number {
  const n = Array.from(title).length;
  const tier = narrow ? (n <= 30 ? 64 : n <= 46 ? 54 : n <= 62 ? 46 : 40) : n <= 30 ? 96 : n <= 46 ? 80 : n <= 62 ? 68 : 56;
  const run = Math.max(1, ...title.split(" ").map((w) => Array.from(w).length));
  const fit = Math.floor((narrow ? TITLE_WIDTH.narrow : TITLE_WIDTH.wide) / (AVG_ADVANCE_EM * run));
  return Math.max(24, Math.min(tier, fit));
}

export interface CardCrop {
  /** `data:image/jpeg;base64,...` of the crop. */
  src: string;
  width: number;
  height: number;
  /** The plate caption lines (ED and line numbers). */
  caption: string[];
}

/** The plate caption: the source of the crop, as ED and line numbers. */
export function plateCaption(ed: string, first: number, last: number): string[] {
  return [`1950 census, enumeration district ${ed}`, first === last ? `Line ${first}, as written` : `Lines ${first}\u2013${last}, as written`];
}

/** The size the crop is drawn at inside the mat, keeping its proportions. */
export function printSize(width: number, height: number, maxW = 630, maxH = 400): { width: number; height: number } {
  const k = Math.min(maxW / width, maxH / height);
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

const label = {
  display: "flex",
  fontSize: 18,
  letterSpacing: 5,
  textTransform: "uppercase" as const,
  color: C.smoke,
};

const hairline = { display: "flex", height: 1, width: "100%", background: C.rule };

/** The text-only card (Reading_Room surface), or the found card when `crop` is given. */
export function ShareCardView({ title, crop }: { title: string; crop: CardCrop | null }) {
  const shown = displayTitle(title);
  if (crop === null) {
    return (
      <div
        style={{
          width: CARD_SIZE.width,
          height: CARD_SIZE.height,
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "88px 96px 72px",
          background: `radial-gradient(ellipse at 22% 8%, ${C.lampSoft} 0%, ${C.inkClear} 60%), ${C.ink}`,
          color: C.paper,
          fontFamily: FONT_NAME,
        }}
      >
        <div style={label}>{PRODUCT_NAME}</div>
        <div style={{ display: "flex", fontSize: titleSize(shown, false), lineHeight: 1.04, letterSpacing: -1, maxWidth: 960 }}>{shown}</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
          <div style={hairline} />
          <div style={{ display: "flex", fontSize: 24, color: C.smoke }}>Read from the original handwritten 1950 census pages</div>
        </div>
      </div>
    );
  }
  const print = printSize(crop.width, crop.height);
  return (
    <div
      style={{
        width: CARD_SIZE.width,
        height: CARD_SIZE.height,
        display: "flex",
        flexDirection: "row",
        padding: "72px 72px 64px",
        background: `radial-gradient(ellipse at 74% 48%, ${C.lampSoft} 0%, ${C.inkClear} 62%), ${C.ink}`,
        color: C.paper,
        fontFamily: FONT_NAME,
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", justifyContent: "space-between", width: 360, paddingRight: 20 }}>
        <div style={label}>{PRODUCT_NAME}</div>
        <div style={{ display: "flex", fontSize: titleSize(shown, true), lineHeight: 1.06, letterSpacing: -0.5 }}>{shown}</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          <div style={hairline} />
          {crop.caption.map((line) => (
            <div key={line} style={{ display: "flex", fontSize: 22, color: C.paper2 }}>
              {line}
            </div>
          ))}
        </div>
      </div>
      <div style={{ display: "flex", flex: 1, alignItems: "center", justifyContent: "center" }}>
        <div
          style={{
            display: "flex",
            padding: 20,
            background: C.paper,
            boxShadow: C.shadow,
          }}
        >
          <div style={{ display: "flex", padding: 1, background: C.sepia }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={crop.src} width={print.width} height={print.height} alt="" style={{ display: "flex" }} />
          </div>
        </div>
      </div>
    </div>
  );
}
