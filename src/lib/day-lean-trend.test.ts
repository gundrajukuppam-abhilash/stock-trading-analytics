import { describe, expect, it } from "vitest";
import { type Bar15, NIFTY_15M } from "./nifty-channels";
import { dayLean, intradayTrend, withToday } from "./day-lean";

const hm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
/** A session of 15-min candles closing at `closes`, starting 09:15. */
function day(d: string, closes: number[], open = closes[0]): Bar15[] {
  let prev = open;
  return closes.map((c, k) => {
    const b = { t: Date.parse(`${d}T09:15:00+05:30`) / 1000 + k * 900, day: d, time: hm(555 + k * 15), open: prev, high: Math.max(prev, c) + 5, low: Math.min(prev, c) - 5, close: c };
    prev = c;
    return b;
  });
}
// Two quiet days with a 200-point range, then today.
const history = [...day("2026-12-22", [25500, 25600, 25700, 25600, 25500]), ...day("2026-12-23", [25500, 25600, 25700, 25600, 25500])];

describe("intradayTrend", () => {
  it("calls a falling trend day once price is well below the open and the day's average", () => {
    const bars = [...history, ...day("2026-12-24", [25480, 25450, 25420, 25400], 25500)];
    const v = intradayTrend(bars, NIFTY_15M, 200);
    expect(v?.vote).toBe(-2);
    expect(withToday({ lean: "flat", score: 0, votes: [] }, v).lean).toBe("negative");
  });
  it("calls a rising trend day the same way", () => {
    const bars = [...history, ...day("2026-12-24", [25520, 25550, 25580, 25600], 25500)];
    expect(intradayTrend(bars, NIFTY_15M, 200)?.vote).toBe(2);
  });
  it("stays quiet on a small move or in the first 45 minutes", () => {
    expect(intradayTrend([...history, ...day("2026-12-24", [25490, 25480, 25470, 25470], 25500)], NIFTY_15M, 200)).toBeNull();
    expect(intradayTrend([...history, ...day("2026-12-24", [25450, 25400], 25500)], NIFTY_15M, 200)).toBeNull();
  });
  it("doesn't change the pre-session lean when there's no trend", () => {
    const read = dayLean([], "2026-12-24");
    expect(withToday(read, null)).toBe(read);
  });
});
