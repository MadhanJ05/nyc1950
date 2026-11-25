// Req 11.11: the viewer preload starts only after a 150 ms hover or focus dwell, with at most one preload in flight.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDwellPreloader, PRELOAD_DWELL_MS } from "../../src/lib/ui/dwellPreload";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("dwell-gated preload", () => {
  it("starts nothing before 150 ms, and starts once at 150 ms", async () => {
    const run = vi.fn(async (_item: string) => undefined);
    const p = createDwellPreloader<string>(run);
    p.request("a");
    await vi.advanceTimersByTimeAsync(PRELOAD_DWELL_MS - 1);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("a");
  });

  it("starts nothing when the pointer or focus leaves before the dwell is over", async () => {
    const run = vi.fn(async (_item: string) => undefined);
    const p = createDwellPreloader<string>(run);
    p.request("a");
    await vi.advanceTimersByTimeAsync(100);
    p.request(null);
    await vi.advanceTimersByTimeAsync(500);
    expect(run).not.toHaveBeenCalled();
  });

  it("moving to another opener restarts the dwell for that one only", async () => {
    const run = vi.fn(async (_item: string) => undefined);
    const p = createDwellPreloader<string>(run);
    p.request("a");
    await vi.advanceTimersByTimeAsync(100);
    p.request("b");
    await vi.advanceTimersByTimeAsync(149);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run.mock.calls).toEqual([["b"]]);
  });

  it("runs at most one preload at a time: a dwell that ends while one is in flight is dropped", async () => {
    let finish: () => void = () => undefined;
    const run = vi.fn((_item: string) => new Promise<void>((r) => (finish = r)));
    const p = createDwellPreloader<string>(run);
    p.request("a");
    await vi.advanceTimersByTimeAsync(150);
    expect(p.busy).toBe(true);
    p.request("b");
    await vi.advanceTimersByTimeAsync(150);
    expect(run).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(p.busy).toBe(false);
    p.request("b");
    await vi.advanceTimersByTimeAsync(150);
    expect(run.mock.calls.map((c) => c[0])).toEqual(["a", "b"]);
  });

  it("gives up on a preload that never settles, so the next one can start", async () => {
    const run = vi.fn((_item: string) => new Promise<void>(() => undefined));
    const p = createDwellPreloader<string>(run, { giveUpMs: 1000 });
    p.request("a");
    await vi.advanceTimersByTimeAsync(150);
    expect(p.busy).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(p.busy).toBe(false);
  });
});
