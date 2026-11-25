// Tests for the reader logger (page-reader task 5.11): the closed event type, the whitelist and the
// consistency with the Reader_Cache's own log events. No network.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createReaderCache, scanKey } from "../../src/lib/reader/cache";
import { MemoryKv } from "../../src/lib/reader/kv/memory";
import { LOG_CODES, consoleLogger, formatLogEvent, safeLog, type LogEvent } from "../../src/lib/reader/log";
import { entry } from "./helpers/mocks";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("formatLogEvent", () => {
  it("writes the whitelisted fields in a fixed order", () => {
    const e: LogEvent = {
      code: "scan_request",
      lookup_id: "A".repeat(22),
      ed: "31-1450",
      file: "Massachusetts-061177-0023.jpg",
      count: 16,
      ms: 1234.4,
      cost_micro: 720,
    };
    expect(formatLogEvent(e)).toBe(
      '{"code":"scan_request","lookup_id":"AAAAAAAAAAAAAAAAAAAAAA","ed":"31-1450","file":"Massachusetts-061177-0023.jpg","count":16,"ms":1234,"cost_micro":720}',
    );
  });

  it("drops a field that is not in the type, and a value of the wrong shape", () => {
    const sneaky = {
      code: "internal_error",
      surname: "Quigley",
      house_number: "145",
      street: "W 61st St",
      message: "boom",
      lookup_id: "145 W 61st St",
      ed: "Quigley",
      file: "Quigley Richard.jpg",
      key: "145 W 61st St",
      count: "145",
      ms: Number.NaN,
    } as unknown as LogEvent;
    expect(JSON.parse(formatLogEvent(sneaky))).toEqual({ code: "internal_error" });
  });

  it("writes a code outside the closed list as `invalid_log_code`", () => {
    expect(JSON.parse(formatLogEvent({ code: "Quigley at 145" } as unknown as LogEvent))).toEqual({
      code: "invalid_log_code",
    });
  });

  it("takes on the two cache codes and no code that could name a person or the address", () => {
    expect(LOG_CODES).toContain("cache_write_failed");
    expect(LOG_CODES).toContain("cache_value_rejected");
    // `street_names_unavailable` (Req 22.10) is the one code with those words: it names a missing file, and its event
    // can hold only the ED (LogEvent has no street field).
    for (const c of LOG_CODES.filter((x) => x !== "street_names_unavailable")) {
      expect(c).not.toMatch(/person|name|address|street|house|race|color/i);
    }
    expect(LOG_CODES).toContain("street_names_unavailable");
  });
});

describe("sinks", () => {
  it("consoleLogger writes one console.info line", () => {
    const spy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    consoleLogger.event({ code: "lookup_started", count: 2 });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('{"code":"lookup_started","count":2}');
  });

  it("safeLog swallows a throwing sink", () => {
    expect(() =>
      safeLog(
        {
          event() {
            throw new Error("down");
          },
        },
        { code: "internal_error" },
      ),
    ).not.toThrow();
  });
});

describe("Reader_Cache uses the same logger", () => {
  it("the default cache sink prints the code and the key only", async () => {
    const spy = vi.spyOn(console, "info").mockImplementation(() => undefined);
    const kv = new MemoryKv();
    kv.set = () => Promise.reject(new Error("boom Quigley 145 W 61 St"));
    const cache = createReaderCache(kv);
    const page = { ed: "31-1450", file: "Massachusetts-061177-0023.jpg" };
    await cache.putScan(page, { v: 1, entries: [entry(1, "145")] });
    expect(spy).toHaveBeenCalledTimes(1);
    const line = String(spy.mock.calls[0][0]);
    expect(JSON.parse(line)).toEqual({ code: "cache_write_failed", key: scanKey(page) });
    expect(line).not.toMatch(/Quigley|145 W|boom/);
  });

  it("a ReaderLogger can be passed as the cache logger", async () => {
    const events: LogEvent[] = [];
    const logger = { event: (e: LogEvent) => void events.push(e) };
    const kv = new MemoryKv();
    kv.set = () => Promise.reject(new Error("x"));
    await createReaderCache(kv, logger).putScan({ ed: "31-1450", file: "a.jpg" }, { v: 1, entries: [] });
    expect(events).toEqual([{ code: "cache_write_failed", key: scanKey({ ed: "31-1450", file: "a.jpg" }) }]);
  });
});
