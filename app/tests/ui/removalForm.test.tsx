// @vitest-environment jsdom
// The Removal_Form (experience spec task 9.4). Mocked fetch only: no network.
// Validates: Requirements 8.18, 20.1, 20.2, 20.3, 20.4, 20.5, 20.6, 20.7.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RemovalForm } from "../../src/components/RemovalForm/RemovalForm";
import { ReportLink } from "../../src/components/ReportLink/ReportLink";
import { MAX_CONTACT, MAX_MESSAGE, MAX_URL } from "../../src/lib/removal/validate";
import { FORM_ERRORS, REMOVAL_TEXT } from "../../src/lib/ui/removalForm";

const PREFILL = { url: "/record/manhattan/100-west-64th-street", ed: "31-533", file: "4607890_01234.jpg", line: "7" };
let fetchSpy: ReturnType<typeof vi.fn>;

function reply(status: number, body: unknown) {
  fetchSpy = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }));
  vi.stubGlobal("fetch", fetchSpy);
}

beforeEach(() => reply(202, { ok: true }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Removal_Form", () => {
  it("shows a visible label for every field and native controls", () => {
    const { container } = render(<RemovalForm />);
    for (const name of [/Record page or address/, /District/, /Page file/, /Line/, /Message/, /Contact \(optional\)/]) {
      expect(screen.getByLabelText(name)).toBeTruthy();
    }
    expect(screen.getAllByRole("radio")).toHaveLength(2);
    expect(container.querySelector("fieldset legend")).toBeTruthy();
    expect(container.querySelector("textarea")).toBeTruthy();
  });

  it("limits the fields with the route's own maxLength values", () => {
    render(<RemovalForm />);
    expect(screen.getByLabelText(/Record page or address/).getAttribute("maxlength")).toBe(String(MAX_URL));
    expect(screen.getByLabelText(/Message/).getAttribute("maxlength")).toBe(String(MAX_MESSAGE));
    expect(screen.getByLabelText(/Contact/).getAttribute("maxlength")).toBe(String(MAX_CONTACT));
  });

  it("prefills the record page, district, file and line from searchParams", () => {
    render(<RemovalForm prefill={PREFILL} />);
    expect((screen.getByLabelText(/Record page or address/) as HTMLInputElement).value).toBe(PREFILL.url);
    expect((screen.getByLabelText(/District/) as HTMLInputElement).value).toBe("31-533");
    expect((screen.getByLabelText(/Page file/) as HTMLInputElement).value).toBe(PREFILL.file);
    expect((screen.getByLabelText(/Line/) as HTMLInputElement).value).toBe("7");
  });

  it("builds the prefilled link of a person's report action", () => {
    render(<ReportLink target={{ url: PREFILL.url, ed: PREFILL.ed, file: PREFILL.file, line: 7 }}>Report this line</ReportLink>);
    const href = screen.getByRole("link").getAttribute("href") ?? "";
    const q = new URL(href, "http://x").searchParams;
    expect(href.startsWith("/report?")).toBe(true);
    expect([q.get("url"), q.get("ed"), q.get("file"), q.get("line")]).toEqual([PREFILL.url, "31-533", PREFILL.file, "7"]);
  });

  it("hides the honeypot from sight, the tab order and assistive technology", () => {
    const { container } = render(<RemovalForm />);
    const input = container.querySelector<HTMLInputElement>('input[name="website"]')!;
    const wrap = input.closest("[data-honeypot]")!;
    expect(wrap.getAttribute("aria-hidden")).toBe("true");
    expect(wrap.classList.contains("visually-hidden")).toBe(true);
    expect(input.tabIndex).toBe(-1);
    expect(input.getAttribute("autocomplete")).toBe("off");
    expect(input.value).toBe("");
  });

  it("puts the 90-day statement before the submit button", () => {
    const { container } = render(<RemovalForm />);
    const statement = container.querySelector("[data-retention]")!;
    const button = screen.getByRole("button", { name: REMOVAL_TEXT.submit });
    expect(statement.textContent).toMatch(/90 days/);
    expect(statement.textContent).toMatch(/district, the page file and the line number/);
    expect(statement.textContent).toMatch(/National Archives/);
    expect(statement.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("contains no email address or mailto link", () => {
    const { container } = render(<RemovalForm prefill={PREFILL} />);
    expect(container.innerHTML).not.toMatch(/@|mailto:/i);
    expect(container.querySelector("a")).toBeNull();
  });

  it("asks for a type and an address before sending anything", async () => {
    const user = userEvent.setup();
    render(<RemovalForm />);
    await user.click(screen.getByRole("button", { name: REMOVAL_TEXT.submit }));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(screen.getByText("Choose one of the two options.")).toBeTruthy();
    expect(screen.getByLabelText(/Record page or address/).getAttribute("aria-invalid")).toBe("true");
  });

  it("posts JSON to the Removal_Route only, with the honeypot and the page triple", async () => {
    const user = userEvent.setup();
    render(<RemovalForm prefill={PREFILL} />);
    await user.click(screen.getByLabelText(REMOVAL_TEXT.typeRemove));
    await user.type(screen.getByLabelText(/Message/), "Please hide this line.");
    await user.click(screen.getByRole("button", { name: REMOVAL_TEXT.submit }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/removal");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      type: "remove",
      url: PREFILL.url,
      ed: "31-533",
      file: PREFILL.file,
      line: "7",
      message: "Please hide this line.",
      website: "",
    });
  });

  it("thanks without an identifier or any digit", async () => {
    const user = userEvent.setup();
    render(<RemovalForm />);
    await user.click(screen.getByLabelText(REMOVAL_TEXT.typeError));
    await user.type(screen.getByLabelText(/Record page or address/), "100 West 64th Street");
    await user.click(screen.getByRole("button", { name: REMOVAL_TEXT.submit }));
    const thanks = await screen.findByRole("status");
    expect(thanks.textContent).toContain(REMOVAL_TEXT.thanks);
    expect(thanks.textContent).not.toMatch(/\d/);
    expect(screen.queryByRole("button", { name: REMOVAL_TEXT.submit })).toBeNull();
  });

  it("shows an inline error on each rejected field and keeps the input", async () => {
    reply(400, { error: "invalid_request", message: "x", invalid_fields: ["line", "contact"] });
    const user = userEvent.setup();
    render(<RemovalForm prefill={PREFILL} />);
    await user.click(screen.getByLabelText(REMOVAL_TEXT.typeRemove));
    await user.type(screen.getByLabelText(/Message/), "Keep this text");
    await user.click(screen.getByRole("button", { name: REMOVAL_TEXT.submit }));
    const line = screen.getByLabelText(/Line/);
    await waitFor(() => expect(line.getAttribute("aria-invalid")).toBe("true"));
    expect(screen.getByText(/line must be a number from 1 to 30/)).toBeTruthy();
    expect(screen.getByLabelText(/Contact/).getAttribute("aria-invalid")).toBe("true");
    expect((screen.getByLabelText(/Message/) as HTMLTextAreaElement).value).toBe("Keep this text");
    expect((screen.getByLabelText(/Record page or address/) as HTMLInputElement).value).toBe(PREFILL.url);
    expect((screen.getByLabelText(REMOVAL_TEXT.typeRemove) as HTMLInputElement).checked).toBe(true);
  });

  it.each([
    [429, { error: "rate_limited", message: "m" }, FORM_ERRORS.rate_limited],
    [503, { error: "removal_unavailable", message: "m" }, FORM_ERRORS.removal_unavailable],
  ])("shows a calm form-level message for HTTP %i and keeps the input", async (status, body, text) => {
    reply(status, body);
    const user = userEvent.setup();
    render(<RemovalForm prefill={PREFILL} />);
    await user.click(screen.getByLabelText(REMOVAL_TEXT.typeError));
    await user.type(screen.getByLabelText(/Message/), "Keep this text");
    await user.click(screen.getByRole("button", { name: REMOVAL_TEXT.submit }));
    expect((await screen.findByRole("alert")).textContent).toBe(text);
    expect((screen.getByLabelText(/Message/) as HTMLTextAreaElement).value).toBe("Keep this text");
  });

  it("keeps the input when the network fails", async () => {
    fetchSpy = vi.fn(async () => {
      throw new TypeError("offline");
    });
    vi.stubGlobal("fetch", fetchSpy);
    const user = userEvent.setup();
    render(<RemovalForm prefill={PREFILL} />);
    await user.click(screen.getByLabelText(REMOVAL_TEXT.typeError));
    await user.click(screen.getByRole("button", { name: REMOVAL_TEXT.submit }));
    expect((await screen.findByRole("alert")).textContent).toBe(FORM_ERRORS.network);
    expect((screen.getByLabelText(/Record page or address/) as HTMLInputElement).value).toBe(PREFILL.url);
  });
});

describe("report page and person action", () => {
  const src = (p: string) => readFileSync(join(__dirname, "..", "..", "src", p), "utf8");

  it("the page source names no email address", () => {
    expect(src("app/report/page.tsx")).not.toMatch(/@\w|mailto:/);
    expect(src("lib/ui/removalForm.ts")).not.toMatch(/\w@\w|mailto:/);
  });

  it("Person_Row links its report action through ReportLink to /report", () => {
    const row = src("components/PersonRow/PersonRow.tsx");
    expect(row).toMatch(/<ReportLink[\s\S]*ed: evidence\.ed, file: evidence\.file, line: evidence\.line/);
  });
});
