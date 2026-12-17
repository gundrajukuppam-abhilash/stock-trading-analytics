import { describe, expect, it, vi } from "vitest";
import { type DailyBar, histogram, moveStats, normalWithin, periodMoves, quantile, yearly } from "./nifty-stats";

vi.mock("server-only", () => ({}));
const { parseYahooChart } = await import("./nifty-data");

const bar = (date: string, close: number, high = close, low = close, open = close): DailyBar => ({ date, open, high, low, close });

describe("periodMoves", () => {
  // Mon 2 Dec 2024 .. Fri 13 Dec 2024, then Mon 6 Jan 2025
  const bars = [
    bar("2024-12-02", 100),
    bar("2024-12-03", 102, 103, 99),
    bar("2024-12-06", 101),
    bar("2024-12-09", 99, 101, 97),
    bar("2024-12-13", 110, 111, 98),
    bar("2025-01-06", 121),
  ];

  it("measures each day against the previous close", () => {
    const d = periodMoves(bars, "day");
    expect(d).toHaveLength(5);
    expect(d[0]).toMatchObject({ key: "2024-12-03", prevClose: 100, points: 2 });
    expect(d[0].ret).toBeCloseTo(0.02);
    expect(d[0].range).toBeCloseTo(0.04);
  });

  it("groups Monday–Friday weeks and keeps the week's high/low", () => {
    const w = periodMoves(bars, "week");
    expect(w.map((m) => m.key)).toEqual(["2024-12-09", "2025-01-06"]);
    expect(w[0]).toMatchObject({ start: "2024-12-09", end: "2024-12-13", prevClose: 101, close: 110, high: 111, low: 97 });
    expect(w[0].ret).toBeCloseTo(110 / 101 - 1);
  });

  it("groups calendar months", () => {
    const m = periodMoves(bars, "month");
    expect(m).toHaveLength(1);
    expect(m[0]).toMatchObject({ key: "2025-01", prevClose: 110, close: 121 });
    expect(m[0].ret).toBeCloseTo(0.1);
  });
});

describe("moveStats", () => {
  const closes = [100, 101, 99, 102, 100, 103];
  const bars = closes.map((c, i) => bar(`2025-01-${String(i + 1).padStart(2, "0")}`, c));
  const moves = periodMoves(bars, "day");
  const s = moveStats(moves, "day")!;

  it("uses the sample standard deviation", () => {
    const rets = moves.map((m) => m.ret);
    const mean = rets.reduce((a, b) => a + b) / rets.length;
    const sd = Math.sqrt(rets.reduce((a, r) => a + (r - mean) ** 2, 0) / (rets.length - 1));
    expect(s.mean).toBeCloseTo(mean, 12);
    expect(s.stdev).toBeCloseTo(sd, 12);
    expect(s.annualised).toBeCloseTo(sd * Math.sqrt(252), 12);
  });

  it("finds best/worst, share up and band coverage", () => {
    expect(s.best.close).toBe(102);
    expect(s.worst.close).toBe(99);
    expect(s.upShare).toBeCloseTo(3 / 5);
    expect(s.within2).toBe(1);
    expect(s.beyond3).toBe(0);
  });

  it("returns null with too little data", () => {
    expect(moveStats(moves.slice(0, 2), "day")).toBeNull();
  });
});

describe("helpers", () => {
  it("normalWithin matches the 68–95–99.7 rule", () => {
    expect(normalWithin(1)).toBeCloseTo(0.6827, 3);
    expect(normalWithin(2)).toBeCloseTo(0.9545, 3);
    expect(normalWithin(3)).toBeCloseTo(0.9973, 3);
  });

  it("quantile interpolates", () => {
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    expect(quantile([1, 2, 3, 4], 0)).toBe(1);
  });

  it("histogram counts every move once and its normal counts sum to n", () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296) - 0.5;
    let c = 10000;
    const bars = Array.from({ length: 400 }, (_, i) => bar(new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10), (c *= 1 + rand() * 0.04)));
    const moves = periodMoves(bars, "day");
    const s = moveStats(moves, "day")!;
    const h = histogram(moves, s, 0.005);
    expect(h.reduce((a, b) => a + b.count, 0)).toBe(moves.length);
    expect(h.reduce((a, b) => a + b.normal, 0)).toBeCloseTo(moves.length, 6);
    expect(h[0].label.startsWith("<")).toBe(true);
    expect(h.some((b) => b.label === "0%" && b.range === "−0.25% to +0.25%")).toBe(true);
  });

  it("yearly gives each year's σ and close-to-close return", () => {
    const bars = [bar("2023-12-29", 100), bar("2024-01-02", 110), bar("2024-12-31", 121), bar("2025-01-02", 133.1)];
    const y = yearly(periodMoves(bars, "day"));
    expect(y.map((r) => r.year)).toEqual(["2024", "2025"]);
    expect(y[0].ret).toBeCloseTo(0.21);
    expect(y[1].n).toBe(1);
  });
});

describe("nifty-data", () => {
  it("parses Yahoo's chart format into IST dates and skips null rows", () => {
    const json = {
      chart: {
        result: [
          {
            // 09:15 IST on 2 and 3 Dec 2024, and a null row
            timestamp: [1733111100, 1733197500, 1733283900],
            indicators: { quote: [{ open: [24000, 24200, null], high: [24300, 24500, null], low: [23900, 24100, null], close: [24276.05, 24457.15, null] }] },
          },
        ],
        error: null,
      },
    };
    expect(parseYahooChart(json)).toEqual([
      { date: "2024-12-02", open: 24000, high: 24300, low: 23900, close: 24276.05 },
      { date: "2024-12-03", open: 24200, high: 24500, low: 24100, close: 24457.15 },
    ]);
  });
});
