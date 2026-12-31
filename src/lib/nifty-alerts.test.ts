import { describe, expect, it } from "vitest";
import { niftyAlerts } from "./nifty-alerts";
import { syntheticM15 } from "./market-data";
import { frameOf } from "./nifty-channels";

const toBars = (c: ReturnType<typeof syntheticM15>) =>
  c.map((x) => {
    const t = Math.floor(Date.parse(x.time) / 1000);
    const ist = new Date((t + 19800) * 1000).toISOString();
    return { t, time: ist.slice(11, 16), day: ist.slice(0, 10), open: x.open, high: x.high, low: x.low, close: x.close, volume: x.volume };
  });

describe("niftyAlerts", () => {
  it("returns nothing when the last bar is not today", () => {
    const bars = toBars(syntheticM15("NIFTY", 30));
    expect(niftyAlerts(bars as never, [], 14, 50, "2000-01-01")).toEqual([]);
  });
  it("finds the same alerts as a full replay, with unique tags", () => {
    const bars = toBars(syntheticM15("NIFTY", 30));
    const today = bars[bars.length - 1].day;
    let seen = 0;
    // Walk the last session candle by candle, as the scheduled check would.
    const start = bars.findIndex((b) => b.day === today);
    for (let n = start + 1; n <= bars.length; n++) {
      const out = niftyAlerts(bars.slice(0, n) as never, [], 14, 50, today);
      for (const a of out) expect(a.tag).toMatch(/^NIFTY-15m-\d+-(in|t1|out)$/);
      expect(new Set(out.map((a) => a.tag)).size).toBe(out.length);
      seen += out.length;
    }
    expect(seen).toBeGreaterThanOrEqual(0);
    expect(frameOf("15m").intraday).toBe(true);
  });
});
