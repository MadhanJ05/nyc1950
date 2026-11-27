// @vitest-environment jsdom
// The Layers_Control (nyc-map task 7.18; Requirements 53.1, 53.2, 53.4, 34.8, 14.7): its markup and names, Space on a
// checkbox, Tab through it, Escape and an outside press closing it with focus back on the button, "not loading right
// now" beside a failed layer, and no storage, cookie or URL write.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LayersControl } from "@/components/map/BaseSwitch";
import { createMapController } from "@/lib/map/controller";

afterEach(cleanup);

const setup = () => {
  const controller = createMapController({ camera: { lon: -73.98, lat: 40.75, zoom: 14 } });
  render(
    <>
      <LayersControl controller={controller} />
      <button type="button">elsewhere</button>
    </>,
  );
  return { controller, button: screen.getByRole("button", { name: "Layers" }) };
};

describe("the Layers_Control", () => {
  it("is a Layers button with aria-expanded and aria-controls, opening the Map layers fieldset of four checkboxes, all on", () => {
    const { button } = setup();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("group", { name: "Map layers" })).toBeNull();
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const group = screen.getByRole("group", { name: "Map layers" });
    expect(group.id).toBe(button.getAttribute("aria-controls"));
    const boxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((b) => b.closest("label")?.textContent)).toEqual(["1950 districts", "Landmarks", "Street names", "Neighbourhoods"]);
    expect(boxes.every((b) => b.checked)).toBe(true);
  });

  it("turns a layer off and on with its checkbox (Space reaches the native click), keeping the state in the controller", () => {
    const { controller, button } = setup();
    fireEvent.click(button);
    const landmarks = screen.getByRole("checkbox", { name: "Landmarks" }) as HTMLInputElement;
    landmarks.focus();
    fireEvent.keyDown(landmarks, { key: " " });
    fireEvent.click(landmarks); // what the browser does on Space
    expect(controller.getState().toggles.landmarks).toBe(false);
    expect(landmarks.checked).toBe(false);
    fireEvent.click(landmarks);
    expect(controller.getState().toggles.landmarks).toBe(true);
  });

  it("keeps its checkboxes in the Tab order after the button", () => {
    const { button } = setup();
    fireEvent.click(button);
    const focusable = [...document.querySelectorAll<HTMLElement>("button, input")].filter((el) => el.tabIndex >= 0);
    const names = focusable.map((el) => el.getAttribute("aria-label") ?? el.closest("label")?.textContent ?? el.textContent);
    expect(names).toEqual(["Layers", "1950 districts", "Landmarks", "Street names", "Neighbourhoods", "elsewhere"]);
  });

  it("closes on Escape and on a press outside it, returning focus to the button", () => {
    const { button } = setup();
    fireEvent.click(button);
    const box = screen.getByRole("checkbox", { name: "Street names" });
    box.focus();
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Map layers" })).toBeNull();
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    fireEvent.pointerDown(screen.getByRole("checkbox", { name: "Landmarks" }));
    expect(screen.getByRole("group", { name: "Map layers" })).toBeTruthy(); // a press inside keeps it open
    fireEvent.pointerDown(screen.getByRole("button", { name: "elsewhere" }));
    expect(screen.queryByRole("group", { name: "Map layers" })).toBeNull();
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });

  it('says "not loading right now" beside a layer whose data failed', () => {
    const { controller, button } = setup();
    fireEvent.click(button);
    expect(screen.queryByText("not loading right now")).toBeNull();
    act(() => controller.setHealth("streets", "unavailable"));
    expect(screen.getByText("not loading right now").closest("label")?.textContent).toContain("Street names");
  });

  it("writes no localStorage, sessionStorage, cookie or URL", () => {
    const writes: string[] = [];
    const store = (name: string) => ({ setItem: (k: string) => void writes.push(`${name}:${k}`), getItem: () => null, removeItem: () => {}, clear: () => {}, key: () => null, length: 0 });
    vi.stubGlobal("localStorage", store("local"));
    vi.stubGlobal("sessionStorage", store("session"));
    const cookie = Object.getOwnPropertyDescriptor(Document.prototype, "cookie")!;
    Object.defineProperty(document, "cookie", { configurable: true, get: () => "", set: (v: string) => void writes.push(`cookie:${v}`) });
    const url = window.location.href;
    const { button } = setup();
    fireEvent.click(button);
    for (const name of ["1950 districts", "Landmarks", "Street names", "Neighbourhoods"]) fireEvent.click(screen.getByRole("checkbox", { name }));
    fireEvent.keyDown(screen.getByRole("checkbox", { name: "Landmarks" }), { key: "Escape" });
    expect(writes).toEqual([]);
    expect(window.location.href).toBe(url);
    Object.defineProperty(document, "cookie", cookie);
    vi.unstubAllGlobals();
  });
});
