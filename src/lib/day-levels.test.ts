import { describe, expect, it } from "vitest";
import { dayLevels, levelSignals } from "./day-levels";
import type { Bar15 } from "./nifty-channels";
import { buyerBlock, DEFAULT_SETTINGS, planCall } from "./nifty-options";
import { playDay } from "./nifty-plan";
import { gradeCall, scorecard, sessionAverage } from "./signal-grade";

const TIMES = Array.from({ length: 25 }, (_, i) => {
  const m = 9 * 60 + 15 + i * 15;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
});
type OHLC = [number, number, number, number];
function session(date: string, k0: number, o: Record<number, OHLC>, base = 1100, upTo = 25): Bar15[] {
  return TIMES.slice(0, upTo).map((time, k) => {
    const [open, high, low, close] = o[k] ?? [base, base + 2, base - 2, base];
    return { t: (k0 + k) * 900, day: date, time, open, high, low, close };
  });
}
// Yesterday: range 1050–1150, closing 1100.
const yday = session("2026-12-01", 0, { 5: [1100, 1150, 1098, 1120], 10: [1100, 1102, 1050, 1080] });

describe("day levels", () => {
  it("reads yesterday's range, the opening range and the gap", () => {
    const bars = [...yday, ...session("2026-12-02", 25, { 0: [1100, 1110, 1095, 1105] }, 1100, 3)];
    const L = dayLevels(bars, bars.length - 1)!;
    expect(L).toMatchObject({ pdh: 1150, pdl: 1050, prevClose: 1100, orh: 1110, orl: 1095, gap: null });
  });

  it("flags a failed breakdown below yesterday's low once", () => {
    const today = session("2026-12-02", 25, {
      0: [1060, 1062, 1052, 1055],
      1: [1055, 1056, 1035, 1040], // trades below PDL 1050
      2: [1040, 1062, 1038, 1060], // green close back above: trap → CE
      3: [1060, 1061, 1040, 1045],
      4: [1045, 1065, 1044, 1062], // second one the same day doesn't count
    }, 1062);
    const bars = [...yday, ...today];
    const at2 = levelSignals(bars, 25 + 2);
    expect(at2.map((s) => s.name)).toEqual(["PDL TRAP"]);
    expect(at2[0]).toMatchObject({ side: "up", entry: 1060, target: 1150 });
    expect(at2[0].stop).toBeLessThan(1035);
    expect(levelSignals(bars, 25 + 4).map((s) => s.name)).not.toContain("PDL TRAP");
  });

  it("flags the first opening range break", () => {
    const today = session("2026-12-02", 25, { 0: [1100, 1110, 1095, 1105], 2: [1104, 1125, 1103, 1120], 3: [1120, 1122, 1100, 1104], 4: [1104, 1126, 1103, 1124] }, 1104);
    const bars = [...yday, ...today];
    expect(levelSignals(bars, 25 + 2).map((s) => s.name)).toEqual(["OR BREAK UP"]);
    expect(levelSignals(bars, 25 + 4).map((s) => s.name)).toEqual([]);
  });

  it("trades a trap in the day replay as a CE", () => {
    const today = session("2026-12-02", 25, { 0: [1060, 1062, 1052, 1055], 1: [1055, 1056, 1035, 1040], 2: [1040, 1062, 1038, 1060] }, 1062);
    const bars = [...yday, ...today];
    const d = playDay(bars, "2026-12-02", bars.length - 1, [], { ...DEFAULT_SETTINGS, premiumOverride: 50 }, null);
    expect(d.trades[0]).toMatchObject({ channel: "levels", name: "PDL TRAP", side: "up", entryIndex: 27 });
    expect(d.trades[0].plan!.right).toBe("CE");
  });
});

describe("option-buyer checks", () => {
  const plan = (day: string, time: string) => planCall(DEFAULT_SETTINGS, 24000, day, time, 14, 30, 60, undefined, "CE", 30)!;
  it("blocks late buys a session before expiry, not earlier in the week", () => {
    // 2026-12-07 is a Monday: the weekly contract expires Tuesday the 8th.
    expect(buyerBlock(plan("2026-12-07", "14:00"), 24000, 30, "2026-12-07", "14:00", 14)).toMatch(/13:30/);
    expect(buyerBlock(plan("2026-12-03", "14:00"), 24000, 30, "2026-12-03", "14:00", 14)).toBeNull();
  });
  it("blocks a T1 too small to beat an hour of decay", () => {
    expect(buyerBlock(plan("2026-12-07", "10:00"), 24000, 1, "2026-12-07", "10:00", 14)).toMatch(/decay/);
  });
});

describe("grade", () => {
  it("grades by how many checks disagree", () => {
    const base = { side: "up" as const, daily: "bull" as const, weekly: "bull" as const, price: 100, avg: 99, volRank: 40 };
    expect(gradeCall(base)).toEqual({ grade: "A", misses: [] });
    expect(gradeCall({ ...base, weekly: "bear", volRank: 85 }).grade).toBe("B");
    const c = gradeCall({ ...base, side: "down", volRank: 85 });
    expect(c.grade).toBe("C");
    expect(c.misses).toContain("IV high (85% rank)");
  });
  it("averages the session's typical price", () => {
    const bars = session("2026-12-02", 0, { 0: [100, 103, 97, 100], 1: [100, 106, 100, 103] }, 100, 2);
    expect(sessionAverage(bars, 1)).toBeCloseTo((100 + 103) / 2);
  });
  it("scores setups by rupees per trade", () => {
    const t = (name: "PDL TRAP" | "OR BREAK UP", rupees: number) => ({ channel: "levels", name, side: "up" as const, entryIndex: 0, entry: 0, stop: 0, t1: 0, target: 0, plan: null, result: "stop" as const, rupees });
    const sc = scorecard([{ day: "d", trades: [t("PDL TRAP", 300), t("PDL TRAP", -100), t("OR BREAK UP", -50)], open: null, blocked: null }]);
    expect(sc[0]).toMatchObject({ name: "PDL TRAP", trades: 2, wins: 1, expectancy: 100, avgWin: 300, avgLoss: -100 });
    expect(sc[1]).toMatchObject({ name: "OR BREAK UP", expectancy: -50 });
  });
});

describe("flat day", () => {
  it("takes no trades when the day's side is none", () => {
    const today = session("2026-12-02", 25, { 0: [1060, 1062, 1052, 1055], 1: [1055, 1056, 1035, 1040], 2: [1040, 1062, 1038, 1060] }, 1062);
    const bars = [...yday, ...today];
    const d = playDay(bars, "2026-12-02", bars.length - 1, [], { ...DEFAULT_SETTINGS, premiumOverride: 50 }, null, undefined, undefined, "none");
    expect(d.trades).toEqual([]);
  });
});
