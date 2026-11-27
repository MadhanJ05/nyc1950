// @vitest-environment jsdom
// Hydrating a Server_Rendered_Record on the map sends no resolve, lookup, scan or read request (nyc-map task 11.4;
// Req 23.1). The cached record of the fixture world is built from the caches (as the page does), then the server's
// markup is hydrated with the client Record_Panel and MapRecord while a fetch spy records every request.
import { act } from "@testing-library/react";
import { createElement } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MapRecord } from "@/components/map/MapRecord";
import { RecordPanel } from "@/components/map/RecordPanel";
import { resetFixtureStore } from "@/lib/fixtures/bind";
import { getMapController } from "@/lib/map/controller";
import { cachedRecord } from "@/lib/record/cachedRecord";
import { bindCachedRecordDeps } from "@/lib/record/cachedRecordDeps";

vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => createElement("a", { href, ...rest }, children) }));

afterEach(() => {
  vi.unstubAllGlobals();
  resetFixtureStore();
  document.body.innerHTML = "";
});

const ENV = { READER_FIXTURES: "1", READER_FIXTURE_WORLD: "main", NODE_ENV: "test" } as const;
const ADDRESS = "74 E 7th St";
const VERSIONS = { tone: "t", reel: "r" } as never;

describe("Map_Record hydration (Req 23.1)", () => {
  it("sends no resolve, lookup, scan or read request when the record was rendered on the server", async () => {
    const deps = bindCachedRecordDeps(ENV)!;
    const cached = (await cachedRecord("manhattan", ADDRESS, deps))!;
    expect(cached).not.toBeNull();
    const tree = () =>
      createElement("div", null,
        createElement(RecordPanel, { rendering: "server", address: ADDRESS, city: "manhattan", result: cached.result, resolve: cached.resolve, notices: [], service: null, versions: VERSIONS, lot: { year: 1897, approximate: false, conflict: false } }),
        createElement(MapRecord, { address: ADDRESS, resolve: cached.resolve, outcome: cached.result.outcome }),
      );
    const html = renderToString(tree());
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (u: RequestInfo | URL) => {
      urls.push(String(u));
      return new Response("{}", { status: 200 });
    }));
    const host = document.createElement("div");
    host.innerHTML = html;
    document.body.appendChild(host);
    await act(async () => {
      hydrateRoot(host, tree());
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(host.querySelector("[data-person]")).not.toBeNull();
    expect(urls.filter((u) => /\/api\/(resolve|lookup|scan|read)/.test(u))).toEqual([]);
    // The record's overlay reached the map without a Search.
    await vi.waitFor(() => expect(getMapController({ camera: { lon: -73.98, lat: 40.73, zoom: 16 } }).getState().overlay.districts.map((d) => d.ed)).toEqual(["31-533"]));
  });
});
