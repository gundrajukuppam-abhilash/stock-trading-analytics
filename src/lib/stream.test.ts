import { describe, expect, it } from "vitest";
import { type Bar15, frameOf } from "./nifty-channels";
import { candleStartAt, withTick } from "./stream";

const f = frameOf("15m");
// 2026-12-21 10:00 IST = 04:30 UTC.
const at = (hm: string, sec = 0) => Date.UTC(2026, 11, 21, Number(hm.slice(0, 2)) - 5, Number(hm.slice(3)) - 30, sec) / 1000;
const bar = (time: string, c: number): Bar15 => ({ t: at(time), day: "2026-12-21", time, open: c, high: c + 1, low: c - 1, close: c });

describe("live ticks", () => {
  it("finds the forming candle", () => {
    expect(candleStartAt(f, "10:07")).toBe("10:00");
    expect(candleStartAt(f, "15:29")).toBe("15:15");
    expect(candleStartAt(f, "09:00")).toBeNull();
  });
  it("updates the forming candle", () => {
    const out = withTick([bar("09:45", 100), bar("10:00", 100)], 105, at("10:07", 20), f);
    expect(out).toHaveLength(2);
    expect(out[1]).toMatchObject({ time: "10:00", high: 105, low: 99, close: 105 });
  });
  it("starts a new candle the download doesn't have", () => {
    const out = withTick([bar("09:45", 100)], 98, at("10:03", 5), f);
    expect(out[1]).toMatchObject({ time: "10:00", t: at("10:00"), open: 98, close: 98 });
  });
});
