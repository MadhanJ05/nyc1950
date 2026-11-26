// Performance marks of the map's first live frame (nyc-map Req 29.13; design section 21). Pure constants, shared by the
// MapIslandLoader (first-load JS, marks the first Map_Intent) and the MapIsland (Map_Chunk, marks the first frame), so
// the E2E_Suite can read `performance.getEntriesByName(MEASURE_FIRST_FRAME)`.

export const MARK_INTENT = "po-map-intent";
export const MARK_FIRST_FRAME = "po-map-first-frame";
export const MEASURE_FIRST_FRAME = "po-map-intent-to-first-frame";
