"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { SidesText } from "@/components/SidesText/SidesText";
import type { Candidate, MapPosition } from "@/lib/resolver/types";
import {
  framePoints,
  makeFrame,
  outlinePath,
  positionPoints,
  streetPaths,
  VIEW_W,
  type Frame,
  type LonLat,
  type MapTile,
  type StreetClass,
} from "@/lib/ui/mapGeometry";
import { placeLabels, type Obstacle } from "@/lib/ui/mapLabels";
import { loadTile } from "@/lib/ui/mapTiles";
import { MAP_TEXT, VANISHED_ADDRESS_LABEL, mapLabel } from "@/lib/ui/messages";
import styles from "./ThenAndNowMap.module.css";

export interface MapDistrict {
  ed: string;
  sides: readonly string[];
  geometry: Candidate["geometry"];
}

/** The size the SVG is drawn at; the viewBox is 1000 wide and the CSS scales it down on a phone. */
const DISPLAY_W = 720;
/** Water first, then rail, other roads, local roads, and the main roads on top. */
const DRAW_ORDER: StreetClass[] = [4, 3, 2, 1, 0];

type Align = "start" | "end" | "center";
const alignOf = (xPct: number): Align => (xPct > 62 ? "end" : xPct < 38 ? "start" : "center");

/**
 * The Then_And_Now_Map (design section 10, Req 13): today's TIGER streets from the Map_Tile as etched hairlines, the
 * 1950 district outline from the Candidate geometry, and the address. It draws its own SVG: no tile provider, no
 * brand, no request except its own `/map/` files, and it shows no person.
 *
 * The SVG has its final size from the first render, since the frame comes from the outlines and the address, not from
 * the tile; the streets fade in when the tile arrives. A tile that cannot be loaded leaves the outline and the
 * address on the plate with a note.
 *
 * - `mapPosition` a point: a dot and the address as submitted.
 * - `mapPosition` a segment with `addressExistsToday === false`: the Vanished_Segment, dashed in oxblood, with the
 *   Vanished_Address_Label. A segment of an address that does exist is not drawn.
 * - `addressExistsToday === false` without a segment: the Vanished_Address_Label alone, over the map.
 * - A district with null geometry: no outline; the Sides and the fixed sentence as text instead of the SVG.
 */
export function ThenAndNowMap({
  districts,
  address,
  mapPosition,
  addressExistsToday,
  selectedEd = null,
  labelled,
  fetchTile = loadTile,
}: {
  districts: readonly MapDistrict[];
  /** The address as submitted (Req 13.7). */
  address: string;
  mapPosition: MapPosition;
  addressExistsToday: boolean | null;
  /** The outline drawn thicker (District_Picker). */
  selectedEd?: string | null;
  /** Writes the ED ID on each outline; the default is on when there are several districts (Req 14.2). */
  labelled?: boolean;
  /** For tests: where a tile comes from. */
  fetchTile?: (ed: string) => Promise<MapTile>;
}) {
  const vanished = addressExistsToday === false;
  const drawn = useMemo(() => districts.filter((d) => d.geometry !== null), [districts]);
  const textOnly = districts.filter((d) => d.geometry === null);
  const showLabels = labelled ?? districts.length > 1;

  // No outline to draw means no SVG at all (Req 13.10): the text block takes its place.
  const frame = useMemo(
    () => (drawn.length === 0 ? null : makeFrame(framePoints(drawn.map((d) => d.geometry), mapPosition))),
    [drawn, mapPosition],
  );

  const edKey = drawn.map((d) => d.ed).join("|");
  const [tiles, setTiles] = useState<{ key: string; tiles: MapTile[]; failed: boolean; done: boolean }>({
    key: "",
    tiles: [],
    failed: false,
    done: false,
  });
  useEffect(() => {
    if (edKey === "") return;
    let live = true;
    Promise.allSettled(edKey.split("|").map((ed) => fetchTile(ed))).then((results) => {
      if (!live) return;
      setTiles({
        key: edKey,
        tiles: results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : [])),
        failed: results.some((r) => r.status === "rejected"),
        done: true,
      });
    });
    return () => {
      live = false;
    };
  }, [edKey, fetchTile]);
  const current = tiles.key === edKey && tiles.done ? tiles : null;

  const streets = useMemo(() => {
    const merged: Partial<Record<StreetClass, string>> = {};
    if (frame === null || current === null) return merged;
    for (const t of current.tiles) {
      for (const [c, d] of Object.entries(streetPaths(t, frame))) {
        merged[Number(c) as StreetClass] = (merged[Number(c) as StreetClass] ?? "") + d;
      }
    }
    return merged;
  }, [frame, current]);

  const segment = mapPosition?.kind === "segment" && vanished ? mapPosition : null;
  const point = mapPosition?.kind === "point" ? mapPosition : null;
  const mapped = point !== null || segment !== null;

  // The shown width of the plate, so that the street labels keep their size on screen (a phone shows the plate smaller).
  const plateRef = useRef<HTMLDivElement>(null);
  const [plateW, setPlateW] = useState(DISPLAY_W);
  const hasFrame = frame !== null;
  useEffect(() => {
    const el = plateRef.current;
    if (el === null || typeof ResizeObserver === "undefined") return;
    const read = () => {
      const w = el.clientWidth;
      if (w > 0) setPlateW((prev) => (Math.abs(prev - w) > 6 ? w : prev));
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasFrame]);

  const sidesKey = drawn.flatMap((d) => d.sides).join("\n");
  // One collision list for the address mark, its callout, the district labels and the street labels (see `collisions`).
  const placed = useMemo(() => {
    if (frame === null) return null;
    return collisions(frame, plateW, { point, segment, showLabels, drawn });
  }, [frame, plateW, point, segment, showLabels, drawn]);
  const labels = useMemo(() => {
    if (frame === null || current === null || placed === null) return [];
    return placeLabels(current.tiles, frame, { sides: sidesKey === "" ? [] : sidesKey.split("\n"), plateWidthPx: plateW, obstacles: placed.obstacles });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame, current, plateW, sidesKey, placed]);

  return (
    <div className={styles.root} data-map-root="">
      {frame !== null && (
        <figure className={styles.map} data-map="" aria-busy={current === null}>
          <div ref={plateRef} className={styles.plate} style={{ aspectRatio: `${frame.w} / ${frame.h}` }}>
            <svg
              className={styles.svg}
              role="img"
              aria-label={mapLabel(drawn, address, mapped, vanished)}
              viewBox={`0 0 ${frame.w} ${frame.h}`}
              width={DISPLAY_W}
              height={Math.round((DISPLAY_W * frame.h) / frame.w)}
            >
              <g className={styles.streets} data-loaded={current !== null}>
                {DRAW_ORDER.map((c) =>
                  streets[c] ? <path key={c} className={styles[`c${c}`]} d={streets[c]} data-class={c} /> : null,
                )}
              </g>
              {drawn.map((d) => {
                const path = outlinePath(d.geometry, frame);
                return (
                  <g key={d.ed} className={styles.outline} data-ed={d.ed} data-selected={d.ed === selectedEd ? "" : undefined}>
                    <path className={styles.districtOutlineUnder} d={path} />
                    <path className={styles.fill} d={path} />
                    <path className={styles.edge} d={path} />
                  </g>
                );
              })}
              {segment !== null && (
                <path className={styles.vanishedSegment} data-vanished-segment="" d={segmentPath(segment, frame)} />
              )}
              <g className={styles.streetLabels} aria-hidden="true" data-street-labels="">
                {labels.map((l) => (
                  <text
                    key={l.text}
                    className={styles.streetLabel}
                    data-street-label=""
                    data-bounding={l.bounding ? "" : undefined}
                    transform={`translate(${l.x.toFixed(1)} ${l.y.toFixed(1)}) rotate(${l.angle.toFixed(1)})`}
                    fontSize={l.fontSize.toFixed(2)}
                    textAnchor="middle"
                    dominantBaseline="central"
                  >
                    {l.text}
                  </text>
                ))}
              </g>
            </svg>
            <div className={styles.marks} aria-hidden="true">
              {placed?.districtLabels.map((d) => (
                <span key={d.ed} className={`ref ${styles.edLabel}`} data-ed-label="" style={{ left: `${d.xPct}%`, top: `${d.yPct}%` }}>
                  {d.ed}
                </span>
              ))}
              {point !== null && (
                <Mark frame={frame} at={[point.lon, point.lat]} kind="point">
                  <AddressLabel address={address} vanished={vanished} />
                </Mark>
              )}
              {segment !== null && (
                <Mark frame={frame} at={midpoint(positionPoints(segment))} kind="segment">
                  <AddressLabel address={address} vanished />
                </Mark>
              )}
              {vanished && !mapped && (
                <span className={styles.corner} data-vanished-label="">
                  <AddressLabel address={address} vanished />
                </span>
              )}
            </div>
          </div>
          {current?.failed === true && (
            <p className={styles.note} role="status">
              {MAP_TEXT.fetchFailure}
            </p>
          )}
          <ul className={styles.legend} aria-label="Map key">
            <li>
              <span className={styles.swatchDistrictOutline} aria-hidden="true" />
              {MAP_TEXT.legendOutline}
            </li>
            <li>
              <span className={styles.swatchStreets} aria-hidden="true" />
              {MAP_TEXT.legendStreets}
            </li>
            {mapped && (
              <li>
                <span className={styles.swatchDot} aria-hidden="true" />
                {MAP_TEXT.legendAddress}
              </li>
            )}
            {segment !== null && (
              <li>
                <span className={styles.swatchVanished} aria-hidden="true" />
                {MAP_TEXT.legendVanished}
              </li>
            )}
          </ul>
        </figure>
      )}
      {textOnly.length > 0 && (
        <div className={styles.nullBlock} data-map-null="">
          <p className={styles.nullSentence}>{MAP_TEXT.nullGeometry}</p>
          <SidesText districts={textOnly} />
          {vanished && frame === null && (
            <p className={styles.vanishedText} data-vanished-label="">
              <AddressLabel address={address} vanished />
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/** Where a district label sits, in percent of the plate. */
export interface DistrictLabelAt {
  ed: string;
  xPct: number;
  yPct: number;
}

const overlaps = (a: Obstacle, b: Obstacle): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * The ONE collision list of the map (viewBox units), built in this order: the address mark with its callout (the callout is
 * HTML, so its size is in CSS pixels), then the district labels, each moved off everything already in the list (they try
 * their centre, then rings around it, and are left out when no spot is free), then, by the caller, the street labels, which
 * avoid all of it. So no district label sits on the mark or its callout, nor on another district label.
 */
export function collisions(
  frame: Frame,
  plateW: number,
  m: {
    point: Extract<MapPosition, { kind: "point" }> | null;
    segment: Extract<MapPosition, { kind: "segment" }> | null;
    showLabels: boolean;
    drawn: readonly MapDistrict[];
  },
): { obstacles: Obstacle[]; districtLabels: DistrictLabelAt[] } {
  const u = VIEW_W / Math.max(plateW, 1);
  const obstacles: Obstacle[] = [];
  if (m.point !== null) {
    const [x, y] = frame.project([m.point.lon, m.point.lat]);
    const end = alignOf((x / frame.w) * 100) === "end";
    const w = 250 * u;
    obstacles.push({ x: end ? x - 14 * u - w : x - 8 * u, y: y - 30 * u, w: w + 22 * u, h: 60 * u });
  }
  if (m.segment !== null) {
    const [x, y] = frame.project(midpoint(positionPoints(m.segment)));
    obstacles.push({ x: x - 130 * u, y: y - 60 * u, w: 260 * u, h: 70 * u });
  }
  const districtLabels: DistrictLabelAt[] = [];
  if (m.showLabels) {
    const W = 72 * u;
    const H = 24 * u;
    const rings = [0, 30, 60, 90, 130].map((r) => r * u);
    for (const d of m.drawn) {
      const c = centre(d.geometry, frame);
      if (c === null) continue;
      const cx = (c[0] / 100) * frame.w;
      const cy = (c[1] / 100) * frame.h;
      let spot: [number, number] | null = null;
      search: for (const r of rings) {
        for (let k = 0; k < (r === 0 ? 1 : 8); k++) {
          const a = (k * Math.PI) / 4;
          const x = cx + r * Math.cos(a);
          const y = cy + r * Math.sin(a);
          const box = { x: x - W / 2, y: y - H / 2, w: W, h: H };
          if (box.x < 0 || box.y < 0 || box.x + W > frame.w || box.y + H > frame.h) continue;
          if (obstacles.some((o) => overlaps(box, o))) continue;
          spot = [x, y];
          obstacles.push(box);
          break search;
        }
      }
      if (spot !== null) districtLabels.push({ ed: d.ed, xPct: (spot[0] / frame.w) * 100, yPct: (spot[1] / frame.h) * 100 });
    }
  }
  return { obstacles, districtLabels };
}

function AddressLabel({ address, vanished }: { address: string; vanished: boolean }) {
  return (
    <>
      <span className={styles.addr}>{address}</span>
      {vanished && <span className={styles.vanishedLabel}>{VANISHED_ADDRESS_LABEL}</span>}
    </>
  );
}

/** A mark at a place of the map, positioned in percent of the plate so that its text keeps its own size. */
function Mark({
  frame,
  at,
  kind,
  children,
}: {
  frame: Frame;
  at: LonLat;
  kind: "point" | "segment";
  children: ReactNode;
}) {
  const [x, y] = frame.project(at);
  const xPct = (x / frame.w) * 100;
  return (
    <span
      className={styles.mark}
      data-kind={kind}
      data-align={alignOf(xPct)}
      style={{ left: `${xPct}%`, top: `${(y / frame.h) * 100}%` }}
    >
      {kind === "point" && <span className={styles.dot} />}
      <span className={styles.label}>{children}</span>
    </span>
  );
}

function midpoint(pts: readonly LonLat[]): LonLat {
  const a = pts[0]!;
  const b = pts[1] ?? a;
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

function segmentPath(seg: Extract<MapPosition, { kind: "segment" }>, frame: Frame): string {
  const [a, b] = positionPoints(seg).map(frame.project);
  return `M${a![0].toFixed(1)} ${a![1].toFixed(1)}L${b![0].toFixed(1)} ${b![1].toFixed(1)}`;
}

/** The middle of an outline's box, in percent of the plate. */
function centre(g: Candidate["geometry"], frame: Frame): [number, number] | null {
  const ring = g?.coordinates[0];
  if (!ring || ring.length === 0) return null;
  const pts = ring.map((p) => frame.project([p[0]!, p[1]!]));
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [
    ((Math.min(...xs) + Math.max(...xs)) / 2 / frame.w) * 100,
    ((Math.min(...ys) + Math.max(...ys)) / 2 / frame.h) * 100,
  ];
}
