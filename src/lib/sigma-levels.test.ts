import { describe, expect, it } from "vitest";
import { sigmaLevels } from "@/components/NiftyChannels";
import { moveStats, periodMoves } from "./nifty-stats";

const bars = Array.from({ length: 60 }, (_, i) => {
  const d = new Date(Date.UTC(2026, 9, 1) + i * 86400_000).toISOString().slice(0, 10);
  const c = 25000 + (i % 2 ? 150 : -100) + i;
  return { date: d, open: c, high: c + 50, low: c - 50, close: c };
});

describe("chart σ levels match What's moving", () => {
  it("measures today's day levels from yesterday's close, even before the daily history has today", () => {
    const last = bars[bars.length - 1];
    const s = sigmaLevels(bars, "2026-12-31");
    expect(s.day.ref).toBe(last.close);
    const st = moveStats(periodMoves(bars, "day"), "day")!;
    expect(s.day.avg).toBeCloseTo(st.meanAbs, 10);
    expect(s.day.sd).toBeCloseTo(st.stdev, 10);
  });
  it("uses the day before as the base once today's bar is in", () => {
    expect(sigmaLevels(bars, bars[bars.length - 1].date).day.ref).toBe(bars[bars.length - 2].close);
  });
});
