// @vitest-environment jsdom
// Basic jsdom checks of the Combobox, Address_Form and Try_Chips (experience spec task 2.7). The fuller component
// suite is the optional task 2.8. The fetch stub serves the committed Suggestion_Index from disk.
//
// Validates: Requirements 2.2, 2.4, 2.5, 2.6, 2.7, 4.1, 4.6, 4.7, 4.8, 4.9, 4.10, 4.11.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AddressForm, type AddressInput } from "../../src/components/AddressForm/AddressForm";
import { matchKeyOf } from "../../src/lib/ui/suggestIndex";
import { cityHintOf, cityParam, VANISHED_LABEL } from "../../src/lib/ui/messages";

const suggestDir = join(__dirname, "..", "..", "public", "suggest") + "/";
const pointerText = readFileSync(`${suggestDir}current.json`, "utf8");
const pointer = JSON.parse(pointerText) as { file: string };
const indexText = readFileSync(`${suggestDir}${pointer.file}`, "utf8");

let fetchSpy: ReturnType<typeof vi.fn>;

function serveIndex() {
  fetchSpy = vi.fn(async (url: string) => {
    if (url === "/suggest/current.json") return new Response(pointerText);
    if (url === `/suggest/${pointer.file}`) return new Response(indexText);
    return new Response("not found", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchSpy);
}

function reducedMotion(matches: boolean) {
  vi.stubGlobal(
    "matchMedia",
    (q: string) => ({ matches, media: q, addEventListener() {}, removeEventListener() {} }),
  );
}

beforeEach(() => {
  reducedMotion(false);
  serveIndex();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const streetInput = () => screen.getByRole("combobox", { name: "Street address" });
const cityInput = () => screen.getByLabelText("City or neighborhood");

describe("cityParam and cityHintOf (Req 2.3, 2.6)", () => {
  it("maps five digits to zip, other text to city, empty to nothing", () => {
    expect(cityParam("10003")).toEqual({ zip: "10003" });
    expect(cityParam(" East Boston ")).toEqual({ city: "East Boston" });
    expect(cityParam("   ")).toEqual({});
    expect(cityParam("1000")).toEqual({ city: "1000" });
  });

  it("points a place name or ZIP at its index city", () => {
    expect(cityHintOf("east boston")).toBe("boston");
    expect(cityHintOf("NYC")).toBe("manhattan");
    expect(cityHintOf("10003")).toBe("manhattan");
    expect(cityHintOf("02118")).toBe("boston");
    expect(cityHintOf("Chicago")).toBeUndefined();
  });
});

describe("Combobox", () => {
  it("makes no request before focus, then only the two static paths, whatever is typed (Req 4.1)", async () => {
    const user = userEvent.setup();
    render(<AddressForm onSubmit={() => {}} />);
    expect(fetchSpy).not.toHaveBeenCalled();
    await user.click(streetInput());
    await user.keyboard("74 e 7");
    await screen.findAllByRole("option");
    await user.keyboard("th st");
    expect(fetchSpy.mock.calls.map((c) => c[0])).toEqual(["/suggest/current.json", `/suggest/${pointer.file}`]);
  });

  it("exposes the combobox pattern and a polite count (Req 4.7)", async () => {
    const user = userEvent.setup();
    render(<AddressForm onSubmit={() => {}} />);
    const input = streetInput();
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(input.getAttribute("aria-autocomplete")).toBe("list");
    await user.click(input);
    await user.keyboard("74 e 7");
    const options = await screen.findAllByRole("option");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    const list = screen.getByRole("listbox");
    expect(input.getAttribute("aria-controls")).toBe(list.id);
    expect(options.length).toBeGreaterThan(0);
    expect(options.length).toBeLessThanOrEqual(8);
    expect(screen.getByRole("status")?.textContent).toMatch(new RegExp(`^${options.length} suggestions?$`));
    // The typed house number is kept at the start of every option (Req 4.3).
    for (const o of options) expect(o.getAttribute("aria-label")).toMatch(/^74 /);
    await user.keyboard("{ArrowDown}");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0].id);
    expect(options[0].getAttribute("aria-selected")).toBe("true");
  });

  it("wraps the active option at both ends (Req 4.8)", async () => {
    const user = userEvent.setup();
    render(<AddressForm onSubmit={() => {}} />);
    const input = streetInput();
    await user.click(input);
    await user.keyboard("74 e 7");
    const options = await screen.findAllByRole("option");
    const last = options[options.length - 1];
    await user.keyboard("{ArrowUp}");
    expect(input.getAttribute("aria-activedescendant")).toBe(last.id);
    await user.keyboard("{ArrowDown}");
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0].id);
    await user.keyboard("{ArrowUp}");
    expect(input.getAttribute("aria-activedescendant")).toBe(last.id);
  });

  it("fills both fields on Enter, closes the list and keeps focus (Req 4.9)", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<AddressForm onSubmit={onSubmit} />);
    const input = streetInput();
    // The city text ranks that city's streets first (the "74 e 7" query alone lists Boston's E 7th St first).
    await user.type(cityInput(), "Manhattan");
    await user.click(input);
    await user.keyboard("74 e 7");
    await screen.findAllByRole("option");
    await user.keyboard("{ArrowDown}{Enter}");
    expect((input as HTMLInputElement).value).toBe("74 E 7th St");
    expect((cityInput() as HTMLInputElement).value).toBe("Manhattan");
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("closes the list when Enter submits the typed text with no option active (found on the live site, 29 Nov 2026)", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<AddressForm onSubmit={onSubmit} />);
    const input = streetInput();
    await user.click(input);
    await user.keyboard("74 E 7th St");
    await screen.findAllByRole("option");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    await user.keyboard("{Enter}");
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    // Typing again reopens it.
    await user.keyboard("{Backspace}");
    await screen.findAllByRole("option");
    expect(input.getAttribute("aria-expanded")).toBe("true");
  });

  it("closes on Escape and keeps the typed text (Req 4.10)", async () => {
    const user = userEvent.setup();
    render(<AddressForm onSubmit={() => {}} />);
    const input = streetInput();
    await user.click(input);
    await user.keyboard("74 e 7");
    await screen.findAllByRole("option");
    await user.keyboard("{Escape}");
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect((input as HTMLInputElement).value).toBe("74 e 7");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
  });

  it("shows the Vanished_Label on a vanished street (Req 4.6)", async () => {
    // The committed index has no vanished flags until the Map_Tiles exist (task 6.3), so this test serves a
    // hand-built index with one Vanished_Street and one alias pair.
    const tiny = {
      v: 1,
      cities: {
        manhattan: { label: "Manhattan", streets: [["Amsterdam Ave", matchKeyOf("Amsterdam Ave"), 0, ""]] },
        boston: {
          label: "Boston",
          streets: [
            ["Chambers St", matchKeyOf("Chambers St"), 1, ""],
            ["Charles St", matchKeyOf("Charles St"), 0, ""],
          ],
        },
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url === "/suggest/current.json" ? new Response(pointerText) : new Response(JSON.stringify(tiny)),
      ),
    );
    const user = userEvent.setup();
    render(<AddressForm onSubmit={() => {}} />);
    await user.click(streetInput());
    await user.keyboard("21 Ch");
    const options = await screen.findAllByRole("option");
    const vanished = options.filter((o) => o.textContent?.includes(VANISHED_LABEL));
    expect(vanished).toHaveLength(1);
    expect(vanished[0].getAttribute("aria-label")).toBe(`21 Chambers St, Boston, ${VANISHED_LABEL}`);
    expect(options.filter((o) => !o.textContent?.includes(VANISHED_LABEL))).toHaveLength(1);
  });

  it("is a plain text field that still submits when the index cannot be loaded (Req 4.11)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("no", { status: 500 })));
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<AddressForm onSubmit={onSubmit} />);
    await user.click(streetInput());
    await user.keyboard("12 Nowhere St");
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    await user.type(cityInput(), "Boston");
    await user.click(screen.getByRole("button", { name: /Read 1950/ }));
    expect(onSubmit).toHaveBeenCalledWith({ address: "12 Nowhere St", city: "Boston" });
  });
});

describe("AddressForm", () => {
  it("shows an inline error linked by aria-describedby and starts no Search on an empty street (Req 2.4)", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<AddressForm onSubmit={onSubmit} />);
    await user.click(screen.getByRole("button", { name: /Read 1950/ }));
    expect(onSubmit).not.toHaveBeenCalled();
    const input = streetInput();
    const message = document.getElementById(input.getAttribute("aria-describedby") ?? "");
    expect(message?.textContent).toMatch(/street address/i);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(input);
    await user.type(input, "7");
    expect(input.hasAttribute("aria-describedby")).toBe(false);
  });

  it("sends a ZIP as zip and a place name as city (Req 2.6)", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn<(i: AddressInput) => void>();
    render(<AddressForm onSubmit={onSubmit} />);
    await user.type(streetInput(), "74 E 7th St");
    await user.type(cityInput(), "10003");
    await user.keyboard("{Enter}");
    expect(onSubmit).toHaveBeenLastCalledWith({ address: "74 E 7th St", zip: "10003" });
  });

  it("takes the city of the selected Suggestion when the city field is emptied (Req 2.5)", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn<(i: AddressInput) => void>();
    render(<AddressForm onSubmit={onSubmit} />);
    await user.click(streetInput());
    await user.keyboard("74 e 7");
    await user.click(await screen.findByRole("option", { name: "74 E 7th St, Manhattan" }));
    expect((cityInput() as HTMLInputElement).value).toBe("Manhattan");
    await user.clear(cityInput());
    await user.click(screen.getByRole("button", { name: /Read 1950/ }));
    expect(onSubmit).toHaveBeenLastCalledWith({ address: "74 E 7th St", city: "Manhattan" });
  });

  it("fills both fields from a Try_Chip and moves focus to submit (Req 2.2)", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn<(i: AddressInput) => void>();
    render(<AddressForm onSubmit={onSubmit} />);
    await user.click(screen.getByRole("button", { name: "200 Bremen St, East Boston" }));
    expect((streetInput() as HTMLInputElement).value).toBe("200 Bremen St");
    expect((cityInput() as HTMLInputElement).value).toBe("East Boston");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /Read 1950/ }));
    await user.keyboard("{Enter}");
    expect(onSubmit).toHaveBeenCalledWith({ address: "200 Bremen St", city: "East Boston" });
  });

  it("cycles the placeholder every 4 s, and keeps it fixed under reduced motion (Req 2.7)", () => {
    vi.useFakeTimers();
    const first = "74 E 7th St, Manhattan";
    const second = "200 Bremen St, East Boston";
    render(<AddressForm onSubmit={() => {}} />);
    expect(streetInput().getAttribute("placeholder")).toBe(first);
    act(() => void vi.advanceTimersByTime(3900));
    expect(streetInput().getAttribute("placeholder")).toBe(first);
    act(() => void vi.advanceTimersByTime(100));
    expect(streetInput().getAttribute("placeholder")).toBe(second);
    act(() => void vi.advanceTimersByTime(4000));
    expect(streetInput().getAttribute("placeholder")).toBe(first);

    cleanup();
    reducedMotion(true);
    render(<AddressForm onSubmit={() => {}} />);
    act(() => void vi.advanceTimersByTime(20000));
    expect(streetInput().getAttribute("placeholder")).toBe(first);
  });
});
