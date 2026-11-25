// @vitest-environment jsdom
// The Page_Viewer's opening and closing motion (experience Req 11.7): a FLIP zoom of the page layer from the crop's box,
// 450 ms with the design easing, a darkening backdrop; instant under prefers-reduced-motion. Offline: the browser's
// layout and animation are stood in for by recorded calls.
//
// Validates: Requirements 11.7, 26.3.
import { cleanup, render } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageViewer, type ViewerHandle } from "../../src/components/PageViewer/PageViewer";
import { FLIP_MS, flipFrom, openRequest } from "../../src/lib/ui/pageViewer";
import { VERSIONS } from "./recordFixture";
import { evidence } from "./recordHelpers";

const box = (x: number, y: number, width: number, height: number) =>
  ({ x, y, width, height, left: x, top: y, right: x + width, bottom: y + height, toJSON: () => ({}) }) as DOMRect;
const CROP = box(100, 500, 240, 36);
const OUTLINE = box(400, 300, 480, 30);
const STAGE = box(0, 60, 1000, 700);

let animate: ReturnType<typeof vi.fn>;

function stubLayout(reduced: boolean) {
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: reduced, media: q, addEventListener() {}, removeEventListener() {} }));
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    if (this.hasAttribute("data-line-outline")) return OUTLINE;
    if (this.getAttribute("role") === "group") return STAGE;
    if (this.tagName === "BUTTON" && this.hasAttribute("data-crop")) return CROP;
    return box(0, 0, 0, 0);
  });
  animate = vi.fn(() => ({ finished: Promise.resolve(), cancel() {} }));
  Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
}

beforeEach(() => {
  // The preview never loads in jsdom: the open starts after its 700 ms limit.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (HTMLElement.prototype as { animate?: unknown }).animate;
});

async function openViewer() {
  const handle = createRef<ViewerHandle>();
  const { container } = render(<PageViewer ref={handle} versions={VERSIONS} />);
  const opener = document.createElement("button");
  opener.setAttribute("data-crop", "");
  document.body.append(opener);
  const done = handle.current!.open(openRequest(opener, evidence(3), "9"));
  await vi.advanceTimersByTimeAsync(800);
  await done;
  return { handle: handle.current!, container, opener };
}

describe("flipFrom", () => {
  it("puts the centre of the band on the centre of the crop, as wide as the crop", () => {
    const layer = box(0, 60, 1000, 700);
    const f = flipFrom(CROP, OUTLINE, layer);
    expect(f.scale).toBeCloseTo(240 / 480, 6);
    // A point at the centre of the band lands at the centre of the crop: origin + scale * (p - origin) + t.
    const cx = 400 + 240;
    const cy = 300 + 15;
    expect(layer.x + f.scale * (cx - layer.x) + f.tx).toBeCloseTo(100 + 120, 6);
    expect(layer.y + f.scale * (cy - layer.y) + f.ty).toBeCloseTo(500 + 18, 6);
    expect(f.css).toMatch(/^translate\(.+px, .+px\) scale\(0\.5/);
  });

  it("keeps the scale within bounds for a degenerate band", () => {
    expect(flipFrom(CROP, box(0, 0, 0, 0), STAGE).scale).toBe(1);
    expect(flipFrom(box(0, 0, 1, 1), box(0, 0, 1000, 10), STAGE).scale).toBe(0.02);
  });
});

describe("Page_Viewer opening", () => {
  it("zooms the page layer from the crop for 450 ms with the design easing, while the backdrop darkens", async () => {
    stubLayout(false);
    await openViewer();
    expect(FLIP_MS).toBe(450);
    const calls = animate.mock.calls as [Keyframe[], KeyframeAnimationOptions][];
    const stage = calls.find(([kf]) => kf[0]?.transform !== undefined);
    expect(stage).toBeTruthy();
    const [kf, opts] = stage!;
    expect(kf[0]!.transform).toBe(flipFrom(CROP, OUTLINE, STAGE).css);
    expect(kf[1]!.transform).toBe("none");
    expect(opts).toMatchObject({ duration: 450, easing: "cubic-bezier(.2,.7,.1,1)", fill: "backwards" });
    const backdrop = calls.find(([, o]) => o.pseudoElement === "::backdrop");
    expect(backdrop![0]).toEqual([{ opacity: 0 }, { opacity: 1 }]);
    // The bar and the footer fade in with it.
    expect(calls.filter(([k]) => k[0]?.opacity === 0 && k[0]?.transform === undefined).length).toBeGreaterThanOrEqual(3);
  });

  it("is shown and focused when the zoom is done, and runs it backwards on close", async () => {
    stubLayout(false);
    const { handle, container } = await openViewer();
    const dialog = container.querySelector("dialog")!;
    expect(dialog.hasAttribute("open")).toBe(true);
    expect(dialog.hasAttribute("data-pending")).toBe(false);
    animate.mockClear();
    await handle.close();
    const calls = animate.mock.calls as [Keyframe[], KeyframeAnimationOptions][];
    const stage = calls.find(([kf]) => kf[1]?.transform !== undefined)!;
    expect(stage[0][0]!.transform).toBe("none");
    expect(stage[1]).toMatchObject({ duration: 450, fill: "forwards" });
    expect(dialog.hasAttribute("open")).toBe(false);
  });

  it("opens and closes instantly under prefers-reduced-motion", async () => {
    stubLayout(true);
    const { handle, container } = await openViewer();
    expect(container.querySelector("dialog")!.hasAttribute("open")).toBe(true);
    await handle.close();
    expect(container.querySelector("dialog")!.hasAttribute("open")).toBe(false);
    expect(animate).not.toHaveBeenCalled();
  });
});
