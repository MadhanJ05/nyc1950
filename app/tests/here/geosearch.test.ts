// The Borough_Lot lookup (nyc-map task 27): GeoSearch's reverse answer, injected; the noNycApi guard blocks the host.
import { writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { fixtureBoroughLot, geosearchReverseUrl, lookUpBoroughLot, lotOfAnswer } from "@/lib/here/geosearch";
import { makeTmpDir } from "../ui/tmpDir";

const answer = (bbl: string, km: number) => ({ features: [{ properties: { label: "58 ANNA BLINN AVENUE, Brooklyn, NY, USA", distance: km, addendum: { pad: { bbl } } } }] });

describe("the Borough_Lot lookup", () => {
  it("asks for the one address nearest the tapped point", () => {
    expect(geosearchReverseUrl(40.6782, -73.9442)).toBe("https://geosearch.planninglabs.nyc/v2/reverse?point.lat=40.6782&point.lon=-73.9442&size=1");
  });

  it("takes a lot within 50 m in the tapped borough only", () => {
    expect(lotOfAnswer(answer("3012020041", 0.03), "Brooklyn")).toEqual({ bbl: "3012020041" });
    expect(lotOfAnswer(answer("3012020041", 0.06), "Brooklyn")).toBeNull();
    expect(lotOfAnswer(answer("4005910020", 0.01), "Brooklyn")).toBeNull();
    expect(lotOfAnswer(answer("1004480021", 0.01), "Manhattan")).toBeNull();
    expect(lotOfAnswer(answer("30120200", 0.01), "Brooklyn")).toBeNull();
    expect(lotOfAnswer({ features: [] }, "Brooklyn")).toBeNull();
    expect(lotOfAnswer(null, "Queens")).toBeNull();
  });

  it("is 'failed' on an error or a timeout, so the answer is cached briefly", async () => {
    const ok = vi.fn(async () => new Response(JSON.stringify(answer("2040340038", 0.006)), { status: 200 }));
    expect(await lookUpBoroughLot(40.8448, -73.8648, "Bronx", ok as unknown as typeof fetch)).toEqual({ bbl: "2040340038" });
    const headers = new Headers((ok.mock.calls[0] as unknown as [string, RequestInit])[1].headers);
    expect(headers.get("user-agent")).not.toMatch(/@|madhan|northeastern/i);
    const down = vi.fn(async () => new Response("err", { status: 503 }));
    expect(await lookUpBoroughLot(40.8448, -73.8648, "Bronx", down as unknown as typeof fetch)).toBe("failed");
    const slow = vi.fn((_u: string, init?: RequestInit) => new Promise<Response>((_r, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("abort")))));
    expect(await lookUpBoroughLot(40.8448, -73.8648, "Bronx", slow as unknown as typeof fetch, 20)).toBe("failed");
  });

  it("answers from the recorded points in Fixture_Mode, the nearest within 50 m in the borough", async () => {
    const file = path.join(makeTmpDir("geosearch"), "points.json");
    writeFileSync(file, JSON.stringify({ points: [{ lat: 40.6782, lon: -73.9442, bbl: "3012020041" }, { lat: 40.67825, lon: -73.9443, bbl: "3012020042" }] }));
    expect(await fixtureBoroughLot(40.67821, -73.94421, "Brooklyn", file)).toEqual({ bbl: "3012020041" });
    expect(await fixtureBoroughLot(40.6795, -73.9442, "Brooklyn", file)).toBeNull();
    expect(await fixtureBoroughLot(40.6782, -73.9442, "Queens", file)).toBeNull();
    expect(await fixtureBoroughLot(40.6782, -73.9442, "Brooklyn", path.join(path.dirname(file), "missing.json"))).toBeNull();
  });
});
