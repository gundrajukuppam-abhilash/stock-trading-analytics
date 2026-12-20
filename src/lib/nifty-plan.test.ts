import { describe, expect, it } from "vitest";
import type { Bar15, Channel } from "./nifty-channels";
import { DEFAULT_SETTINGS } from "./nifty-options";
import { avgDailyRange, playDay, playSessions, t1Lots, targets, trendSide } from "./nifty-plan";

// Flat channel: bottom 1000, middle 1100, top 1200.
const flat: Channel = { kind: "yours", i0: 0, m: 0, at: 0, low: 1000, up: 1200 };
const sources = [{ key: "flat", label: "Flat", find: () => flat }];
const s = { ...DEFAULT_SETTINGS, premiumOverride: 50 };
const TIMES = Array.from({ length: 25 }, (_, i) => {
  const m = 9 * 60 + 15 + i * 15;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
});
const quiet = (c = 1090): [number, number, number, number] => [c, c + 2, c - 2, c];
/** A session from per-candle [open, high, low, close]; unspecified candles sit quietly at 1090. */
function day(date: string, overrides: Record<number, [number, number, number, number]>, upTo = 25): Bar15[] {
  return TIMES.slice(0, upTo).map((time, k) => {
    const [open, high, low, close] = overrides[k] ?? quiet();
    return { t: k * 900, day: date, time, open, high, low, close };
  });
}
// Candle 3 (10:00) breaks the middle upward: from 1090 to a green close at 1115.
const BREAK: [number, number, number, number] = [1092, 1120, 1091, 1115];

describe("day replay", () => {
  it("buys on a long setup and exits at the target", () => {
    const bars = day("2026-12-01", { 3: BREAK, 4: [1115, 1118, 1112, 1116], 5: [1116, 1205, 1110, 1190], 6: [1190, 1192, 1185, 1188] });
    for (let k = 7; k < 25; k++) bars[k] = { ...bars[k], open: 1188, high: 1190, low: 1186, close: 1188 };
    const d = playDay(bars, "2026-12-01", bars.length - 1, sources, s, null);
    expect(d.trades[0]).toMatchObject({ side: "up", entryIndex: 3, entry: 1115, result: "target", exitIndex: 5, exitPrice: 1200 });
    expect(d.trades[0].plan!.right).toBe("CE");
    // The red candle under the top after it is a top rejection: a PE.
    expect(d.trades[1]).toMatchObject({ side: "down", name: "TOP REJECTION", entryIndex: 6 });
    expect(d.trades[0].plan!.lots).toBeGreaterThan(0);
    expect(d.trades[0].rupees).toBeGreaterThan(0);
    expect(d.open).toBeNull();
  });

  it("buys a PE on a bearish setup and exits at the target", () => {
    // Above the middle, then a red candle closes below it at 1085; price falls to the bottom (1000).
    const bars = day("2026-12-01", { 2: [1110, 1112, 1108, 1110], 3: [1108, 1109, 1080, 1085], 4: [1085, 1088, 1060, 1062], 5: [1062, 1064, 995, 1005] });
    for (let k = 6; k < 25; k++) bars[k] = { ...bars[k], open: 1005, high: 1007, low: 1003, close: 1005 };
    const d = playDay(bars, "2026-12-01", bars.length - 1, sources, s, null);
    expect(d.trades[0]).toMatchObject({ side: "down", name: "MIDDLE BREAK DOWN", entryIndex: 3, entry: 1085, result: "target", exitPrice: 1000, t1: 1042.5 });
    // T1 halfway (no line in between): 2 of 3 lots book 42.5 points there, the last lot 85 at T2.
    expect(d.trades[0].points).toBeCloseTo((2 * 42.5 + 85) / 3, 6);
    expect(d.trades[0].plan!.right).toBe("PE");
    expect(d.trades[0].rupees).toBeGreaterThan(0);
  });

  it("skips a setup whose R:R from the lines is 1:1 or worse", () => {
    // Breaks the middle but closes at 1180: 20 points to the top against a 94-point stop.
    const bars = day("2026-12-01", { 3: [1092, 1185, 1091, 1180] }, 8);
    expect(playDay(bars, "2026-12-01", bars.length - 1, sources, s, null).trades).toHaveLength(0);
  });

  it("keeps the trade open while the session is still running", () => {
    const bars = day("2026-12-01", { 3: BREAK }, 8);
    const d = playDay(bars, "2026-12-01", bars.length - 1, sources, s, null);
    expect(d.open).toMatchObject({ entryIndex: 3 });
    expect(d.open!.result).toBeUndefined();
  });

  it("exits at the 15:15 close if neither stop nor target is hit", () => {
    const bars = day("2026-12-01", { 3: BREAK, 24: [1116, 1118, 1114, 1117] });
    for (let k = 4; k < 24; k++) bars[k] = { ...bars[k], open: 1116, high: 1118, low: 1114, close: 1116 };
    const t = playDay(bars, "2026-12-01", 24, sources, s, null).trades[0];
    expect(t).toMatchObject({ result: "day end", exitIndex: 24, points: 2 });
  });

  it("takes at most 2 trades and stops after the daily loss limit", () => {
    // Break up, then stopped out (−), repeatedly.
    const o: Record<number, [number, number, number, number]> = {};
    for (const k of [3, 7, 11, 15]) {
      o[k] = BREAK;
      o[k + 1] = [1100, 1101, 1040, 1090];
    }
    const bars = day("2026-12-01", o);
    const two = playDay(bars, "2026-12-01", 24, sources, { ...s, dailyLoss: 1e9 }, null);
    expect(two.trades).toHaveLength(2);
    expect(two.blocked).toMatch(/2 trades/);
    // A gap below the stop fills at the open, so the loss can pass the limit: then no more trades.
    const gap = day("2026-12-01", { 3: BREAK, 4: [1000, 1001, 990, 995], 7: BREAK, 8: [1100, 1101, 1040, 1090] });
    const blocked = playDay(gap, "2026-12-01", 24, sources, { ...s, dailyLoss: 1000 }, null);
    expect(blocked.trades).toHaveLength(1);
    expect(blocked.trades[0]).toMatchObject({ result: "stop", exitPrice: 1000 });
    expect(blocked.blocked).toMatch(/loss limit/);
  });

  it("replays each session separately", () => {
    const bars = [...day("2026-12-01", { 3: BREAK }), ...day("2026-12-02", { 3: BREAK })].map((b, i) => ({ ...b, t: i * 900 }));
    const days = playSessions(bars, 0, bars.length - 1, sources, s, null);
    expect(days.map((d) => d.day)).toEqual(["2026-12-01", "2026-12-02"]);
    expect(days[1].trades[0].entryIndex).toBe(28);
  });
});

describe("price-action side", () => {
  const dayBars = (date: string, o: number, h: number, l: number, c: number): Bar15[] => [{ t: 0, day: date, time: "09:15", open: o, high: h, low: l, close: c }];
  it("follows the daily break of structure: CE after a close above the prior high, PE after one below the low", () => {
    const bars = [...dayBars("2026-12-01", 100, 110, 90, 105), ...dayBars("2026-12-02", 105, 120, 104, 118), ...dayBars("2026-12-03", 118, 119, 80, 85)];
    const side = trendSide(bars);
    expect(side("2026-12-03")).toBe("up");
    expect(side("2026-12-04")).toBe("down");
  });
  it("takes only that side's setups", () => {
    const bars = day("2026-12-01", { 3: BREAK }, 8);
    expect(playDay(bars, "2026-12-01", bars.length - 1, sources, s, null, undefined, undefined, "down").trades).toHaveLength(0);
    expect(playDay(bars, "2026-12-01", bars.length - 1, sources, s, null, undefined, undefined, "up").trades).toHaveLength(1);
  });
});

describe("targets", () => {
  it("caps T2 within the average daily range and puts T1 on the nearest line at least 1R away", () => {
    // CE from 1110, 20-point risk, channel top 1400; typical day 300 → T2 at most 150 from entry (1260).
    const t = targets("up", 1110, 20, 1400, { low: 1080, high: 1115, adr: 300 }, [1100, 1120, 1200, 1400]);
    expect(t.t2).toBe(1260);
    expect(t.t1).toBe(1200); // 1120 is under 1R away
    expect(t.reward).toBe(150);
    // Late in a day that already ran: low 1000 + range 200 caps the CE at 1200, under the half-range cap.
    expect(targets("up", 1150, 20, 1400, { low: 1000, high: 1160, adr: 200 }, []).t2).toBe(1200);
    const pe = targets("down", 1190, 30, 900, { low: 1150, high: 1200, adr: 300 }, []);
    expect(pe.t2).toBe(1040);
    expect(pe.t1).toBe(1115); // halfway
  });

  it("averages the daily high–low range of earlier sessions", () => {
    const bars: Bar15[] = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"].flatMap((d, k) => [
      { t: 0, day: d, time: "09:15", open: 100, high: 110 + k * 10, low: 100, close: 105 },
      { t: 0, day: d, time: "09:30", open: 100, high: 105, low: 90, close: 95 },
    ]);
    expect(avgDailyRange(bars, "2026-12-04")).toBeCloseTo((20 + 30 + 40) / 3, 6);
    expect(avgDailyRange(bars, "2026-12-03")).toBeNull();
  });
});

describe("rupees", () => {
  it("are the premium change on the lots, after Zerodha charges", () => {
    const bars = day("2026-12-01", { 3: BREAK, 4: [1115, 1118, 1112, 1116], 5: [1116, 1205, 1110, 1190], 6: [1190, 1192, 1185, 1188] });
    const t = playDay(bars, "2026-12-01", bars.length - 1, sources, s, null).trades[0];
    // Live premium given (50): premium moves by delta; the gross is reduced by charges.
    const p = t.plan!;
    const gross = p.delta * ((t.t1 - t.entry) * t1Lots(p.lots) + (t.target - t.entry) * (p.lots - t1Lots(p.lots))) * s.lotSize;
    expect(t.rupees!).toBeLessThan(gross);
    expect(t.rupees!).toBeGreaterThan(gross - 300);
  });
});
