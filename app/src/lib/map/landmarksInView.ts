// The Landmarks_In_View (nyc-map task 7.14; Req 51.1 to 51.4). Pure.
//
// From the Landmarks the map renders in view (each with its screen point nearest the visible-area centre), the list
// the Panel shows: at most 12, nearest the centre first (then by id), each once; how many more; or the off and none
// states.

export const IN_VIEW_MAX = 12;
export const IN_VIEW_EVENT = "po:landmarks-in-view";
export const OPEN_LANDMARK_EVENT = "po:open-landmark";

export interface InViewFeature {
  id: string;
  name: string;
  fate: string | null;
  /** Screen px of the feature's point nearest the visible-area centre. */
  x: number;
  y: number;
}

export type InView = { kind: "off" } | { kind: "none" } | { kind: "list"; items: { id: string; name: string; fate: string | null }[]; more: number };

export function landmarksInView(features: readonly InViewFeature[], centre: { x: number; y: number }, on: boolean): InView {
  if (!on) return { kind: "off" };
  const best = new Map<string, { f: InViewFeature; d: number }>();
  for (const f of features) {
    if (typeof f.id !== "string" || !f.id || typeof f.name !== "string") continue;
    const d = Math.hypot(f.x - centre.x, f.y - centre.y);
    const had = best.get(f.id);
    if (!had || d < had.d) best.set(f.id, { f, d });
  }
  if (best.size === 0) return { kind: "none" };
  const sorted = [...best.values()].sort((a, b) => a.d - b.d || (a.f.id < b.f.id ? -1 : a.f.id > b.f.id ? 1 : 0));
  return {
    kind: "list",
    items: sorted.slice(0, IN_VIEW_MAX).map(({ f }) => ({ id: f.id, name: f.name, fate: f.fate })),
    more: Math.max(0, sorted.length - IN_VIEW_MAX),
  };
}

/** The point of a rendered geometry nearest a screen point, through `project` ([lon, lat] -> screen px). */
export function nearestScreenPoint(
  geometry: { type: string; coordinates: unknown },
  project: (c: [number, number]) => { x: number; y: number },
  centre: { x: number; y: number },
): { x: number; y: number } | null {
  const coords: [number, number][] = [];
  const walk = (v: unknown): void => {
    if (Array.isArray(v) && v.length >= 2 && typeof v[0] === "number" && typeof v[1] === "number") coords.push([v[0], v[1]]);
    else if (Array.isArray(v)) v.forEach(walk);
  };
  walk(geometry.coordinates);
  let best: { x: number; y: number } | null = null;
  let bd = Infinity;
  for (const c of coords) {
    const p = project(c);
    const d = Math.hypot(p.x - centre.x, p.y - centre.y);
    if (d < bd) {
      bd = d;
      best = p;
    }
  }
  return best;
}
