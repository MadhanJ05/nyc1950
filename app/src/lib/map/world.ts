// Which Map_App screen a `(map)` route is (nyc-map design "Route layout", Req 14.1).
//
// Pure: the MapBackdrop picks its ground from this. `segments` are the active segments below `app/src/app/(map)/`, as
// `useSelectedLayoutSegments()` returns them from that layout: `[]` on `/`, `["record", "manhattan", slug]` on a
// Map_Record, `["erased", "san-juan-hill"]` on the Map_Exhibition. Route groups and Next's internal keys are ignored.

export type MapWorld = "home" | "record" | "exhibition";

export function mapWorld(segments: readonly string[] | null | undefined): MapWorld {
  const s = (segments ?? []).filter((x) => x !== "" && !x.startsWith("(") && !x.startsWith("__"));
  if (s.length === 0) return "home";
  if (s[0] === "erased") return "exhibition";
  return "record";
}
