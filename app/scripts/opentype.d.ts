// The part of the opentype.js 2.0.0 API the Glyph_Builder (scripts/build-glyphs.ts) uses. opentype.js ships no type
// declarations and @types/opentype.js describes 1.x, so this file declares only what the builder calls.
declare module "opentype.js" {
  export interface PathCommand {
    type: "M" | "L" | "Q" | "C" | "Z";
    x?: number;
    y?: number;
    x1?: number;
    y1?: number;
    x2?: number;
    y2?: number;
  }
  export interface Glyph {
    advanceWidth?: number;
    path: { commands: PathCommand[] };
  }
  export interface Font {
    unitsPerEm: number;
    ascender: number;
    descender: number;
    charToGlyphIndex(s: string): number;
    charToGlyph(s: string): Glyph;
  }
  const opentype: { parse(buffer: ArrayBuffer): Font };
  export default opentype;
}
