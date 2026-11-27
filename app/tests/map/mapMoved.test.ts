// "Map moved to …" (nyc-map task 8.3; Requirement 17.13): the polite announcement of a Search's arrival, once, with
// the EDs joined by "and"; the Fly_Request carries it and the MapShell renders the polite region it is said in.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { mapMovedText } from "@/lib/map/overlay";

const SRC = join(__dirname, "..", "..", "src");

describe("mapMovedText", () => {
  it("names the address and its district, the EDs joined by and, or the address alone", () => {
    expect(mapMovedText("74 E 7th St", ["31-533"])).toBe("Map moved to 74 E 7th St, district 31-533");
    expect(mapMovedText("200 W 63rd St", ["31-321", "31-337"])).toBe("Map moved to 200 W 63rd St, districts 31-321 and 31-337");
    expect(mapMovedText("200 W 63rd St", ["31-321", "31-337", "31-338"])).toBe("Map moved to 200 W 63rd St, districts 31-321, 31-337 and 31-338");
    expect(mapMovedText(" 1 Gone Ave ", [])).toBe("Map moved to 1 Gone Ave");
  });

  it("is sent with the Search's flight and said in a polite region of the MapShell", () => {
    expect(readFileSync(join(SRC, "components", "map", "useSearchOnMap.ts"), "utf8")).toMatch(/announce: m\.mapMovedText\(/);
    const shell = readFileSync(join(SRC, "components", "map", "MapShell.tsx"), "utf8");
    expect(shell).toMatch(/role="status" aria-live="polite" data-map-moved=""/);
    expect(readFileSync(join(SRC, "components", "map", "MapIsland.tsx"), "utf8")).toMatch(/sayOnArrival\(r\.options\.announce\)/);
  });
});
