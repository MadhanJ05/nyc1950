// The Map_Icons (nyc-map task 7.8; Req 42.5, 49.2): one 16 x 16 single-path pictogram per Landmark Point kind, drawn on
// demand (`styleimagemissing`) to a canvas at pixel ratio 2 on a 20 px ground by fate: --oxblood for demolished,
// closed or moved, --sepia for standing or renamed, and a dashed ring with no fill while under construction, each
// with a 1.5 px --paper ring. No sprite, no request. Paths are in a 16 x 16 box and filled `evenodd`, so inner
// shapes are holes. The same paths are in ./icons/*.svg for review.

import { MAP_TOKENS } from "./tokens";

export const ICON_PATHS: Readonly<Record<string, string>> = {
  station: "M4 1h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2l1.5 2h-1.9l-1.4-2H5.8l-1.4 2H2.5L4 13a2 2 0 0 1-2-2V3a2 2 0 0 1 2-2zM4 3v4h8V3zM5 9a1 1 0 1 0 0 2 1 1 0 0 0 0-2zM11 9a1 1 0 1 0 0 2 1 1 0 0 0 0-2z",
  arena: "M8 3c4 0 7 2.2 7 5s-3 5-7 5-7-2.2-7-5 3-5 7-5zM8 5.5c-2.6 0-4.5 1.1-4.5 2.5s1.9 2.5 4.5 2.5 4.5-1.1 4.5-2.5-1.9-2.5-4.5-2.5z",
  stadium: "M1 5l7-2.5L15 5v6l-7 2.5L1 11zM3.5 6.5v3.2L8 11.2l4.5-1.5V6.5L8 5z",
  theatre: "M1 2h14v2.5H1zM2 5h3v10H2zM11 5h3v10h-3zM6 5h4c0 3.5-.8 6-2 7.5C6.8 11 6 8.5 6 5z",
  hotel: "M1 3h2v6h12v5h-2v-2H3v2H1zM4 6.5a1.8 1.8 0 1 1 3.6 0 1.8 1.8 0 0 1-3.6 0zM8.5 5H14a1 1 0 0 1 1 1v2H8.5z",
  market: "M1 2h14l1 4.5H0zM1.5 7.5h13V14h-4v-4h-5v4h-4z",
  pier: "M0 6h16v2.5H0zM2 8.5h2V14H2zM7 8.5h2V14H7zM12 8.5h2V14h-2zM5 2h6l1 3H4z",
  building: "M5 1h6v14H5zM2.5 6H5v9H2.5zM11 8h2.5v7H11zM6.5 3v1.5h1.2V3zM8.3 3v1.5h1.2V3zM6.5 6v1.5h1.2V6zM8.3 6v1.5h1.2V6zM6.5 9v1.5h1.2V9zM8.3 9v1.5h1.2V9z",
  housing: "M0 8l4.5-4.5L9 8v7H0zM3.5 11v4h2v-4zM8.5 6L12 2.5 16 6v9H9.5V8zM11 9v1.6h1.6V9zM11 12v1.6h1.6V12z",
  institution: "M8 .5L15.5 5H.5zM1 6h14v1.5H1zM2 8.5h2.5v4.5H2zM6.75 8.5h2.5v4.5h-2.5zM11.5 8.5H14v4.5h-2.5zM0 13.8h16V16H0z",
  park: "M8 1c3 0 5.2 2.3 5.2 5.2 0 2.6-1.9 4.7-4.2 5.1V15H7v-3.7C4.7 10.9 2.8 8.8 2.8 6.2 2.8 3.3 5 1 8 1z",
  island: "M0 11.2c2 0 2.3-1 4-1s2 1 4 1 2.3-1 4-1 2 1 4 1v2.3c-2 0-2.3-1-4-1s-2 1-4 1-2.3-1-4-1-2 1-4 1zM4.5 9.5C4.5 6.2 6.2 4 8 4s3.5 2.2 3.5 5.5z",
  other: "M8 3.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9z",
};

export const ICON_KINDS = Object.keys(ICON_PATHS);
/** `fate_kind` values, plus "uc" for a Landmark under construction in 1950. */
export const ICON_FATES = ["demolished", "closed", "moved", "standing", "renamed", "uc"] as const;

export const iconName = (kind: string, fate: string): string => `lm-${kind}-${fate}`;

/** The icon-image expression of the landmark marker layer (lib/map/layers.ts). */
export const ICON_IMAGE_EXPRESSION = [
  "case",
  ["==", ["get", "status_1950"], "under_construction"],
  ["concat", "lm-", ["get", "kind"], "-uc"],
  ["concat", "lm-", ["get", "kind"], "-", ["get", "fate_kind"]],
];

/** `lm-<kind>-<fate>` back to its parts, or null for any other image name. */
export function parseIconName(id: string): { kind: string; fate: (typeof ICON_FATES)[number] } | null {
  const m = /^lm-([a-z]+)-([a-z]+)$/.exec(id);
  if (!m || !(m[1] in ICON_PATHS) || !(ICON_FATES as readonly string[]).includes(m[2])) return null;
  return { kind: m[1], fate: m[2] as (typeof ICON_FATES)[number] };
}

export const ICON_PX = 20;
export const ICON_RATIO = 2;

/** The icon drawn on a 40 x 40 canvas (20 CSS px at pixel ratio 2), as ImageData, or null without a 2D context. */
export function drawIcon(kind: string, fate: (typeof ICON_FATES)[number], doc: Document = document): ImageData | null {
  const size = ICON_PX * ICON_RATIO;
  const canvas = doc.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d");
  if (!g || typeof Path2D === "undefined") return null;
  const T = MAP_TOKENS;
  const c = size / 2;
  const ring = 1.5 * ICON_RATIO;
  g.beginPath();
  g.arc(c, c, c - ring / 2, 0, Math.PI * 2);
  if (fate === "uc") {
    // Under construction: a dashed --paper ring over a light --ink wash, no ground colour.
    g.fillStyle = "rgba(14, 13, 11, 0.55)";
    g.fill();
    g.setLineDash([4, 3]);
  } else {
    g.fillStyle = fate === "standing" || fate === "renamed" ? T.sepia : T.oxblood;
    g.fill();
  }
  g.lineWidth = ring;
  g.strokeStyle = T.paper;
  g.stroke();
  g.setLineDash([]);
  const s = (11 * ICON_RATIO) / 16;
  g.translate(c - 8 * s, c - 8 * s);
  g.scale(s, s);
  g.fillStyle = T.paper;
  g.fill(new Path2D(ICON_PATHS[kind] ?? ICON_PATHS.other), "evenodd");
  return g.getImageData(0, 0, size, size);
}
