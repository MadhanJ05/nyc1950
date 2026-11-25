// The Exhibition_Text of the two erased-neighborhood pages, parsed from docs/content/erased-neighborhoods.md (copied to
// `<cwd>/data/` by copy-data). Pure parser plus a small file loader. Requirements 18.1, 18.2, 18.9, 18.10, 18.11.
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { CoveredCity } from "@/lib/reader/types";

export const HOODS = ["west-end", "san-juan-hill"] as const;
export type Hood = (typeof HOODS)[number];

export interface HoodInfo {
  slug: Hood;
  /** The `##` heading of the neighborhood's section in the markdown file. */
  heading: string;
  /** Name and city as the Home door and the page heading show them. */
  name: string;
  cityName: string;
  city: CoveredCity;
  /** The `showcase` value of the neighborhood's EDs in data/ref/showcases.json. */
  showcase: string;
}

export const HOOD_INFO: Readonly<Record<Hood, HoodInfo>> = {
  "west-end": { slug: "west-end", heading: "The West End, Boston", name: "West End", cityName: "Boston", city: "boston", showcase: "West End" },
  "san-juan-hill": {
    slug: "san-juan-hill",
    heading: "San Juan Hill, Manhattan",
    name: "San Juan Hill",
    cityName: "Manhattan",
    city: "manhattan",
    showcase: "San Juan Hill",
  },
};

export const isHood = (s: string): s is Hood => (HOODS as readonly string[]).includes(s);

/**
 * The Slum_Label_Sentence (glossary): an attributed statement with no quotation, as the coordinator verified it. It is
 * shown only while Content_Flags `slum_label_verified` is `true`.
 */
export const SLUM_LABEL_SENTENCE = "In the 1940s the New York City Housing Authority labelled it a slum.";

export interface ContentFlags {
  slum_label_verified?: unknown;
}

/** A run of paragraph text, or a footnote marker (`n` is the displayed number, from 1). */
export type Seg = { t: "text"; text: string } | { t: "note"; n: number };
export interface Footnote {
  n: number;
  /** The citation without its URL. */
  text: string;
  url: string;
}
export interface FurtherItem {
  parts: { text: string; em: boolean }[];
  url: string | null;
}
export interface Exhibition {
  hood: Hood;
  info: HoodInfo;
  paragraphs: Seg[][];
  footnotes: Footnote[];
  further: FurtherItem[];
  /** One sourced sentence of the text, without its markers, for the Home door. */
  door: string;
}

const MARKER = /\[\^([^\]\s]+)\]/g;
const stripMarkers = (s: string): string => s.replace(MARKER, "");

/** Sentence boundary: after a full stop and any footnote markers, before a capital letter. */
const SENTENCE_BREAK = /(?<=[.!?](?:\[\^[^\]\s]+\])*)\s+(?=[A-Z])/;
export const splitSentences = (paragraph: string): string[] => paragraph.split(SENTENCE_BREAK).map((s) => s.trim()).filter(Boolean);

const URL_AT_END = /\s*(https?:\/\/\S+)\s*$/;

function sectionOf(lines: string[], heading: string): string[] | null {
  const start = lines.findIndex((l) => l.trim() === `## ${heading}`);
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && l.startsWith("## "));
  if (end < 0) end = lines.length;
  return lines.slice(start + 1, end);
}

function paragraphsOf(section: string[]): string[] {
  const out: string[] = [];
  let cur: string[] = [];
  for (const l of section) {
    if (!l.startsWith(">")) continue;
    const body = l.replace(/^>\s?/, "").trim();
    if (body === "") {
      if (cur.length) out.push(cur.join(" "));
      cur = [];
    } else cur.push(body);
  }
  if (cur.length) out.push(cur.join(" "));
  return out;
}

function furtherOf(section: string[]): FurtherItem[] {
  const items: FurtherItem[] = [];
  for (const l of section) {
    const m = /^-\s+(.*)$/.exec(l);
    if (!m) continue;
    let text = m[1]!.trim();
    let url: string | null = null;
    const u = URL_AT_END.exec(text);
    if (u) {
      url = u[1]!.replace(/[.,;]+$/, "");
      text = text.slice(0, u.index).trim();
    }
    const parts: FurtherItem["parts"] = [];
    text.split(/(\*[^*]+\*)/).forEach((p) => {
      if (p === "") return;
      if (/^\*[^*]+\*$/.test(p)) parts.push({ text: p.slice(1, -1), em: true });
      else parts.push({ text: p, em: false });
    });
    items.push({ parts, url });
  }
  return items;
}

/**
 * Parse one neighborhood. Sentences are kept verbatim. While `flags.slum_label_verified` is not `true`, the sentence that
 * equals the Slum_Label_Sentence (markers aside) is dropped, and so is every footnote that no remaining sentence refers
 * to. Footnotes are numbered by first reference. A reference to an undefined footnote throws (the build fails).
 */
export function parseExhibition(md: string, hood: Hood, flags: ContentFlags): Exhibition {
  const info = HOOD_INFO[hood];
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const section = sectionOf(lines, info.heading);
  if (section === null) throw new Error(`exhibition: no section "${info.heading}"`);
  // Each neighborhood has its own `### Further reading` subsection inside its `##` section.
  const furtherStart = section.findIndex((l) => l.trim() === "### Further reading");
  if (furtherStart < 0) throw new Error(`exhibition: no "Further reading" subsection under "${info.heading}"`);
  const furtherEnd = section.findIndex((l, i) => i > furtherStart && /^#{1,3}\s/.test(l));
  const furtherSection = section.slice(furtherStart + 1, furtherEnd < 0 ? section.length : furtherEnd);

  const defs = new Map<string, string>();
  for (const l of section) {
    const m = /^\[\^([^\]\s]+)\]:\s*(.+)$/.exec(l);
    if (m) defs.set(m[1]!, m[2]!.trim());
  }

  const verified = flags.slum_label_verified === true;
  const raw = paragraphsOf(section).map((p) => splitSentences(p));
  const kept = raw
    .map((sentences) => (verified ? sentences : sentences.filter((s) => stripMarkers(s).trim() !== SLUM_LABEL_SENTENCE)))
    .filter((sentences) => sentences.length > 0);
  if (kept.length === 0) throw new Error(`exhibition: no text for "${info.heading}"`);

  const numbers = new Map<string, number>();
  const paragraphs: Seg[][] = kept.map((sentences) => {
    const text = sentences.join(" ");
    const segs: Seg[] = [];
    let last = 0;
    for (const m of text.matchAll(MARKER)) {
      const key = m[1]!;
      if (!defs.has(key)) throw new Error(`exhibition: footnote [^${key}] is not defined`);
      if (!numbers.has(key)) numbers.set(key, numbers.size + 1);
      if (m.index > last) segs.push({ t: "text", text: text.slice(last, m.index) });
      segs.push({ t: "note", n: numbers.get(key)! });
      last = m.index + m[0].length;
    }
    if (last < text.length) segs.push({ t: "text", text: text.slice(last) });
    return segs;
  });

  const footnotes: Footnote[] = [...numbers.entries()].map(([key, n]) => {
    let text = defs.get(key)!;
    const u = URL_AT_END.exec(text);
    if (!u) throw new Error(`exhibition: footnote [^${key}] has no URL`);
    text = text.slice(0, u.index).trim();
    return { n, text, url: u[1]!.replace(/[.,;]+$/, "") };
  });

  // The door: the last sourced sentence (one with a footnote marker) of the first paragraph, never the label sentence.
  const door = [...kept[0]!]
    .reverse()
    .find((s) => /\[\^[^\]\s]+\]/.test(s) && stripMarkers(s).trim() !== SLUM_LABEL_SENTENCE);
  if (door === undefined) throw new Error(`exhibition: no sourced sentence for the door of "${info.heading}"`);

  return { hood, info, paragraphs, footnotes, further: furtherOf(furtherSection), door: stripMarkers(door).trim() };
}

const dataDir = (): string => path.join(process.cwd(), "data");

/** Content_Flags from `<cwd>/data/content_flags.json`. A missing or unreadable file means nothing is verified. */
export async function loadContentFlags(dir = dataDir()): Promise<ContentFlags> {
  try {
    const v: unknown = JSON.parse(await readFile(path.join(dir, "content_flags.json"), "utf8"));
    return typeof v === "object" && v !== null ? (v as ContentFlags) : {};
  } catch {
    return {};
  }
}

export async function loadExhibition(hood: Hood, dir = dataDir()): Promise<Exhibition> {
  const [md, flags] = await Promise.all([readFile(path.join(dir, "erased-neighborhoods.md"), "utf8"), loadContentFlags(dir)]);
  return parseExhibition(md, hood, flags);
}
