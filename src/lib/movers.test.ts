import { describe, expect, it } from "vitest";
import { type Bar5, analyseStock, callFor, summarise } from "./movers";

const bar = (day: string, min: number, o: number, c: number, v: number): Bar5 => ({ t: Date.parse(`${day}T00:00:00Z`) / 1000 + min * 60, day, min, o, h: Math.max(o, c), l: Math.min(o, c), c, v });

describe("movers", () => {
  const prior = [555, 560, 565].map((m) => bar("2026-12-30", m, 100, 100, 1000));
  it("measures change, points and spikes against the earlier day", () => {
    const today = [bar("2026-12-31", 555, 100, 101, 1000), bar("2026-12-31", 560, 101, 103, 5000)];
    const r = analyseStock("HDFCBANK", [...prior, ...today], "2026-12-31", 25000);
    expect(r.move?.change).toBeCloseTo(0.03);
    expect(r.move?.points).toBeCloseTo(0.129 * 0.03 * 25000);
    expect(r.move?.volRatio).toBeCloseTo(6000 / 2000);
    expect(r.spikes).toHaveLength(1);
    expect(r.spikes[0]).toMatchObject({ ratio: 5, call: "Buy CE", vwap: "above" });
  });
  it("calls PE only when the bar falls below VWAP", () => {
    expect(callFor(-0.01, "below")).toBe("Buy PE");
    expect(callFor(-0.01, "above")).toBe("Watch");
  });
  it("summarises breadth and concentration", () => {
    const s = summarise([
      { code: "A", price: 1, prevClose: 1, change: 0.01, points: 30, weight: 0.1, volRatio: 2, volume: 1, aboveVwap: true },
      { code: "B", price: 1, prevClose: 1, change: -0.01, points: -10, weight: 0.1, volRatio: 1, volume: 1, aboveVwap: false },
    ]);
    expect(s.breadth).toEqual({ up: 1, down: 1 });
    expect(s.top5Share).toBe(1);
    expect(s.volRatio).toBeCloseTo(1.5);
  });
});
