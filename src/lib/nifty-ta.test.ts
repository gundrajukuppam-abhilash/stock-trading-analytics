import { describe, expect, it } from "vitest";
import type { DailyBar } from "./nifty-stats";
import { baseOdds, buildContext, fan, findAnalogues, SETUPS, setupOdds, trackRecord, WARMUP } from "./nifty-patterns";
import { aggregateBars, candlePatterns, keyLevels, type OhlcBar, pivots, rsi, sma, streaks, trendStructure } from "./nifty-ta";

const ohlc = (o: number, h: number, l: number, c: number, i = 0): OhlcBar => {
  const date = new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10);
  return { key: date, date, end: date, open: o, high: h, low: l, close: c };
};
const flat = (n: number, p = 100) => Array.from({ length: n }, (_, i) => ohlc(p, p + 1, p - 1, p, i));

describe("indicators", () => {
  it("sma", () => {
    expect(sma([1, 2, 3, 4], 2)).toEqual([null, 1.5, 2.5, 3.5]);
  });

  it("rsi is 100 when prices only rise, ~0 when they only fall, and 50 for alternating equal moves", () => {
    const up = Array.from({ length: 30 }, (_, i) => 100 + i);
    expect(rsi(up).at(-1)).toBe(100);
    expect(rsi(up.slice().reverse()).at(-1)).toBeCloseTo(0, 6);
    const alt = Array.from({ length: 31 }, (_, i) => (i % 2 ? 101 : 100));
    expect(rsi(alt, 14)[14]).toBeCloseTo(50, 6);
    expect(rsi(up)[13]).toBeNull();
  });

  it("streaks", () => {
    expect(streaks([1, 2, 3, 2, 1, 1, 2])).toEqual([0, 1, 2, -1, -2, 0, 1]);
  });

  it("aggregates daily bars into weeks", () => {
    const daily: DailyBar[] = [
      { date: "2024-12-09", open: 10, high: 12, low: 9, close: 11 },
      { date: "2024-12-13", open: 11, high: 15, low: 8, close: 14 },
      { date: "2024-12-16", open: 14, high: 14, low: 13, close: 13 },
    ];
    const w = aggregateBars(daily, "week");
    expect(w).toHaveLength(2);
    expect(w[0]).toMatchObject({ key: "2024-12-09", date: "2024-12-09", end: "2024-12-13", open: 10, high: 15, low: 8, close: 14 });
  });
});

describe("price action", () => {
  // Zig-zag rising: swing lows 90, 95; swing highs 110, 115
  const closes = [100, 105, 110, 105, 100, 95, 90, 95, 100, 105, 110, 115, 110, 105, 100, 95, 100, 105, 110, 115, 120];
  const bars = closes.map((c, i) => ohlc(c, c, c, c, i));

  it("finds confirmed swing highs and lows", () => {
    const pv = pivots(bars, 2);
    expect(pv.map((p) => `${p.kind}:${p.price}`)).toEqual(["high:110", "low:90", "high:115", "low:95"]);
  });

  it("reads higher highs and higher lows as an uptrend", () => {
    const t = trendStructure(pivots(bars, 2));
    expect(t.structure).toBe("uptrend");
    const down = trendStructure(pivots(bars.map((b, i) => ohlc(200 - b.close, 200 - b.close, 200 - b.close, 200 - b.close, i)), 2));
    expect(down.structure).toBe("downtrend");
  });

  it("clusters pivots into support and resistance around the price", () => {
    const pv = [
      { index: 1, date: "2024-01-01", price: 100, kind: "low" as const },
      { index: 2, date: "2024-02-01", price: 100.5, kind: "low" as const },
      { index: 3, date: "2024-03-01", price: 120, kind: "high" as const },
      { index: 4, date: "2024-04-01", price: 90, kind: "low" as const },
    ];
    const { supports, resistances } = keyLevels(pv, 110);
    expect(supports.map((l) => [l.price, l.touches])).toEqual([
      [100, 2],
      [90, 1],
    ]);
    expect(supports[0].lastDate).toBe("2024-02-01");
    expect(resistances.map((l) => l.price)).toEqual([120]);
  });

  it("detects engulfing, inside bars, dojis and hammers", () => {
    const base = flat(6);
    const engulf = [...base.slice(0, 5), ohlc(101, 101.5, 99, 99.5, 5), ohlc(99, 102.5, 98.5, 102, 6)];
    expect(candlePatterns(engulf, 6).map((p) => p.id)).toContain("bullish_engulfing");

    const inside = [...base, ohlc(100, 100.5, 99.5, 100.2, 6)];
    expect(candlePatterns(inside, 6).map((p) => p.id)).toEqual(expect.arrayContaining(["inside_bar"]));

    const doji = [...base, ohlc(100, 103, 97, 100.1, 6)];
    expect(candlePatterns(doji, 6).map((p) => p.id)).toEqual(expect.arrayContaining(["doji", "outside_bar"]));

    const falling = Array.from({ length: 6 }, (_, i) => ohlc(110 - i * 2, 111 - i * 2, 109 - i * 2, 110 - i * 2, i));
    const hammer = [...falling, ohlc(99, 99.6, 95, 99.5, 6)];
    expect(candlePatterns(hammer, 6).map((p) => p.id)).toContain("hammer");
  });
});

function series(n: number, seed = 3): DailyBar[] {
  let s = seed;
  const rand = () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296) - 0.5;
  let c = 1000;
  return Array.from({ length: n }, (_, i) => {
    const o = c;
    c *= 1 + rand() * 0.03 + 0.0003;
    return { date: new Date(Date.UTC(2010, 0, 1 + i)).toISOString().slice(0, 10), open: o, high: Math.max(o, c) * 1.002, low: Math.min(o, c) * 0.998, close: c };
  });
}

describe("pattern odds", () => {
  const DAILY = series(1400);
  const ctx = buildContext(DAILY);
  const dates = ctx.bars.map((b) => b.date);

  it("52-week high is the max close over the last 252 days", () => {
    const i = 900;
    expect(ctx.high52[i]).toBe(Math.max(...ctx.closes.slice(i - WARMUP + 1, i + 1)));
  });

  it("base odds count every day with a known outcome", () => {
    const b = baseOdds(ctx, 5);
    expect(b.n).toBe(1400 - WARMUP - 5);
    expect(b.independent).toBe(Math.ceil(b.n / 5));
  });

  it("a setup that is always true matches the base odds", () => {
    const b = baseOdds(ctx, 5);
    const r = setupOdds(ctx, { id: "all", group: "", label: "", test: () => true }, 5, b);
    expect(r.upShare).toBeCloseTo(b.upShare, 12);
    expect(r.verdict).toBe("same");
  });

  it("swing points are only used once they are confirmed (no look-ahead)", () => {
    // Rebuilding with data cut at day i must give the same swings on day i as the full history.
    for (const i of [400, 777, 1111]) {
      const cut = buildContext(DAILY.slice(0, i + 1));
      for (const key of ["hiLast", "hiPrev", "loLast", "loPrev"] as const) {
        expect(cut.swings[key][i]).toBe(ctx.swings[key][i]);
        expect(cut.weeklySwings[key][i]).toBe(ctx.weeklySwings[key][i]);
      }
      for (const s of SETUPS) expect(s.test(cut, i)).toBe(s.test(ctx, i));
    }
  });

  it("price-action setups are flagged and indicator ones are not", () => {
    const byId = Object.fromEntries(SETUPS.map((s) => [s.id, s]));
    expect(byId.pa_hh_hl.priceAction).toBe(true);
    expect(byId.candle_doji.priceAction).toBe(true);
    expect(byId.above_both.priceAction).toBe(false);
    expect(byId.rsi_strong.priceAction).toBe(false);
  });

  it("every setup runs and reports a verdict", () => {
    const b = baseOdds(ctx, 20);
    for (const s of SETUPS) expect(["better", "worse", "same", "too_few"]).toContain(setupOdds(ctx, s, 20, b).verdict);
  });

  it("analogues never use the future of the day being predicted", () => {
    const t = 1200;
    const a = findAnalogues(ctx.logs, dates, t, 20, 10, 20);
    expect(a).toHaveLength(20);
    for (const x of a) expect(x.end + 10).toBeLessThanOrEqual(t);
    const ends = a.map((x) => x.end).sort((p, q) => p - q);
    for (let i = 1; i < ends.length; i++) expect(ends[i] - ends[i - 1]).toBeGreaterThanOrEqual(5);
  });

  it("an exact repeat of the recent path is found with distance 0", () => {
    const logs = [...ctx.logs.slice(0, 600), ...ctx.logs.slice(100, 130).map((v) => v - ctx.logs[100] + ctx.logs[599])];
    const t = logs.length - 1;
    const a = findAnalogues(logs, dates, t, 20, 5, 3);
    expect(a[0].end).toBe(129);
    expect(a[0].distance).toBeCloseTo(0, 9);
  });

  it("fan percentiles are ordered and start at zero", () => {
    const f = fan(findAnalogues(ctx.logs, dates, 1300, 20, 10), 10);
    expect(f[0]).toEqual({ step: 0, p10: 0, p25: 0, p50: 0, p75: 0, p90: 0 });
    for (const p of f) expect(p.p10 <= p.p25 && p.p25 <= p.p50 && p.p50 <= p.p75 && p.p75 <= p.p90).toBe(true);
  });

  it("track record on a random walk is close to a coin flip", () => {
    const r = trackRecord(ctx.logs, dates, 20, 5, 10, 600);
    expect(r.tests).toBeGreaterThan(70);
    expect(Math.abs(r.correlation)).toBeLessThan(0.35);
    expect(r.hitRate).toBeGreaterThan(0.3);
    expect(r.hitRate).toBeLessThan(0.7);
  });
});
