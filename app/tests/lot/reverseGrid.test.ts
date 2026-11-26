// nyc-map task 2.12: the Reverse_Grid (build, query, brute-force reference).
// Requirements 43.2, 43.3, 43.7, 43.8; design section 16.2.
import { describe, expect, it } from "vitest";
import type { LotPoint } from "@/lib/lot/lotPoints";
import {
  buildGrid,
  CELL_M,
  GRID_COLS,
  GRID_ROWS,
  groundDistanceM,
  METRES_PER_DEGREE_LAT,
  nearestLot,
  nearestLotBrute,
  PROJECTION_LAT_DEG,
  REVERSE_RADIUS_M,
} from "@/lib/lot/reverseGrid";
import { MANHATTAN_TILE_BOUNDS, METRES_PER_DEGREE } from "@/lib/tiles/bounds";

const [LON0, LAT0] = MANHATTAN_TILE_BOUNDS;
const KX = METRES_PER_DEGREE * Math.cos((PROJECTION_LAT_DEG * Math.PI) / 180);

/** Position `x` metres east and `y` metres north of the bounds' south-west corner. */
const at = (x: number, y: number): { lat: number; lon: number } => ({
  lat: LAT0 + y / METRES_PER_DEGREE_LAT,
  lon: LON0 + x / KX,
});

const point = (bbl: string, x: number, y: number): LotPoint => {
  const { lat, lon } = at(x, y);
  return {
    bbl,
    lat,
    lon,
    keys: [`1|e ${bbl} st`],
    address: `1 E ${bbl} St`,
    searchAddress: `1 E ${bbl} St, Manhattan`,
    isRange: false,
    lowest: "1",
    entry: { bbl, year: 1900, approximate: false, conflict: false, lat, lon },
  };
};

const query = (pts: LotPoint[], x: number, y: number) => {
  const { lat, lon } = at(x, y);
  const got = nearestLot(buildGrid(pts), lat, lon);
  expect(got).toBe(nearestLotBrute(pts, lat, lon));
  return got;
};

describe("groundDistanceM", () => {
  it("measures local metres with cos fixed at 40.79° and 110,574 m per degree of latitude", () => {
    const a = at(1000, 2000);
    const b = at(1030, 2040);
    expect(groundDistanceM(a.lat, a.lon, b.lat, b.lon)).toBeCloseTo(50, 6);
    expect(groundDistanceM(40.79, -73.95, 40.79 + 1 / 110_574, -73.95)).toBeCloseTo(1, 9);
  });

  it("is symmetric and zero on the same position", () => {
    expect(groundDistanceM(40.72, -73.98, 40.73, -73.99)).toBe(groundDistanceM(40.73, -73.99, 40.72, -73.98));
    expect(groundDistanceM(40.72, -73.98, 40.72, -73.98)).toBe(0);
  });
});

describe("buildGrid", () => {
  it("covers the Manhattan_Tile_Bounds with 100 m cells in CSR form", () => {
    expect(CELL_M).toBe(100);
    expect(GRID_COLS).toBe(112);
    expect(GRID_ROWS).toBe(214);
    const pts = [point("1000010001", 50, 50), point("1000010002", 150, 50), point("1000010003", 60, 40)];
    const g = buildGrid(pts);
    expect(g.cellStart).toBeInstanceOf(Int32Array);
    expect(g.cellStart.length).toBe(GRID_COLS * GRID_ROWS + 1);
    expect(g.cellStart[g.cellStart.length - 1]).toBe(3);
    // Cell 0 holds points 0 and 2 in input order, cell 1 holds point 1.
    expect(Array.from(g.pointIdx.subarray(g.cellStart[0], g.cellStart[1]))).toEqual([0, 2]);
    expect(Array.from(g.pointIdx.subarray(g.cellStart[1], g.cellStart[2]))).toEqual([1]);
    expect(g.x[1]).toBeCloseTo(150, 6);
  });
});

describe("nearestLot", () => {
  it("returns null on an empty grid", () => {
    expect(query([], 500, 500)).toBeNull();
  });

  it("finds a centroid across a cell border and a cell corner", () => {
    // The position is in cell (1, 1); the centroids sit in the cells west, south-west and south of it.
    const west = point("1000020001", 99.0, 130);
    expect(query([west], 101, 130)?.bbl).toBe("1000020001");
    const corner = point("1000020002", 99.5, 99.5);
    expect(query([corner], 100.5, 100.5)?.bbl).toBe("1000020002");
    // Nearest wins over a farther one in the position's own cell.
    const own = point("1000020003", 140, 140);
    expect(query([own, corner], 100.5, 100.5)?.bbl).toBe("1000020002");
  });

  it("takes the lowest BBL when two centroids are equally near", () => {
    // Exactly equal distances need coincident centroids: offsets through lat/lon are not bit-symmetric.
    const pts = [point("1000030009", 520, 500), point("1000030002", 520, 500), point("1000030001", 480, 470)];
    const p = at(500, 500);
    expect(groundDistanceM(p.lat, p.lon, pts[0].lat, pts[0].lon)).toBe(groundDistanceM(p.lat, p.lon, pts[1].lat, pts[1].lon));
    expect(query(pts, 500, 500)?.bbl).toBe("1000030002");
    // The same answer whatever the input order.
    const same = [point("1000040007", 700, 700), point("1000040003", 700, 700)];
    expect(query(same, 710, 700)?.bbl).toBe("1000040003");
    expect(query([...same].reverse(), 710, 700)?.bbl).toBe("1000040003");
  });

  it("keeps a centroid just inside 50 m and drops one just outside", () => {
    expect(REVERSE_RADIUS_M).toBe(50);
    expect(query([point("1000050001", 1000, 1049.9)], 1000, 1000)?.bbl).toBe("1000050001");
    expect(query([point("1000050002", 1000, 1050.1)], 1000, 1000)).toBeNull();
    // Diagonal: 35.3 m on each axis is 49.92 m; 35.4 m is 50.06 m.
    expect(query([point("1000050003", 1035.3, 1035.3)], 1000, 1000)?.bbl).toBe("1000050003");
    expect(query([point("1000050004", 1035.4, 1035.4)], 1000, 1000)).toBeNull();
  });

  it("does not throw outside the bounds and agrees with the brute force there", () => {
    const edge = point("1000060001", 10, 10);
    expect(query([edge], -30, 10)?.bbl).toBe("1000060001");
    expect(query([edge], -500, -500)).toBeNull();
    const far = at(GRID_COLS * CELL_M + 400, GRID_ROWS * CELL_M + 400);
    expect(nearestLot(buildGrid([edge]), far.lat, far.lon)).toBeNull();
    // A centroid outside the bounds is clamped into an edge cell and still found from nearby.
    const outside = point("1000060002", -1000, 500);
    expect(query([outside], -1020, 500)?.bbl).toBe("1000060002");
    expect(nearestLot(buildGrid([edge]), Number.NaN, -73.98)).toBeNull();
  });
});
