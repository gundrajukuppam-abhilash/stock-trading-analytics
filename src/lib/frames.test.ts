import { describe, expect, it } from "vitest";
import {
  BROAD_LOOKBACK,
  type Bar15,
  backtest,
  candleEnd,
  candleOf,
  candlesLeft,
  completed,
  frameOf,
  intradayChannel,
  NIFTY_15M,
  parseYahooBars,
  px,
  readSignals,
  risingChannel,
  scaleFor,
} from "./nifty-channels";
import { monthlyExpiry, planCall, stockStrikeStep } from "./nifty-options";
import { realisedVol } from "./nifty-data-math";
import { NIFTY50_STOCKS, SYMBOLS, symbolOf } from "./symbols";

const ist = (day: string, hm: string) => Date.parse(`${day}T${hm}:00+05:30`) / 1000;

describe("frames", () => {
  it("Nifty 15-min is the rules as written", () => {
    expect(NIFTY_15M.scale).toBe(1);
    expect(candleOf(NIFTY_15M, "09:30")).toBe(1);
    expect(candleOf(frameOf("5m"), "09:30")).toBe(3);
    expect(candleOf(frameOf("1h"), "10:15")).toBe(1);
    expect(candlesLeft(NIFTY_15M, "14:00")).toBe(5);
    expect(candlesLeft(frameOf("1h"), "13:15")).toBe(2);
  });

  it("an hourly candle ends at the 15:30 close, a daily one after the session, a weekly one on Friday", () => {
    const h: Bar15 = { t: ist("2026-12-18", "15:15"), day: "2026-12-18", time: "15:15", open: 1, high: 1, low: 1, close: 1 };
    expect(candleEnd(h, frameOf("1h"))).toBe(ist("2026-12-18", "15:30"));
    const d: Bar15 = { t: ist("2026-12-18", "09:15"), day: "2026-12-18", time: "09:15", open: 1, high: 1, low: 1, close: 1 };
    expect(candleEnd(d, frameOf("1d"))).toBe(ist("2026-12-18", "15:30"));
    const w: Bar15 = { t: ist("2026-12-14", "09:15"), day: "2026-12-14", time: "09:15", open: 1, high: 1, low: 1, close: 1 };
    expect(candleEnd(w, frameOf("1wk"))).toBe(ist("2026-12-18", "15:30"));
    expect(completed([w], ist("2026-12-18", "15:00"), frameOf("1wk"))).toHaveLength(0);
    expect(completed([w], ist("2026-12-18", "15:31"), frameOf("1wk"))).toHaveLength(1);
  });

  it("parses daily and weekly candles by date and by Monday", () => {
    const json = {
      chart: {
        result: [
          {
            timestamp: [ist("2026-12-16", "09:15"), ist("2026-12-17", "09:15"), ist("2026-12-18", "15:39")],
            indicators: { quote: [{ open: [10, 11, 12], high: [11, 12, 13], low: [9, 10, 11], close: [10.5, 11.5, 12.5] }] },
          },
        ],
      },
    };
    const d = parseYahooBars(json, frameOf("1d"));
    expect(d.map((b) => b.day)).toEqual(["2026-12-16", "2026-12-17", "2026-12-18"]);
    expect(d[2].t).toBe(ist("2026-12-18", "09:15"));
    const w = parseYahooBars(json, frameOf("1wk"));
    // All three fall in the week of Monday 14 Dec; the last one wins.
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ day: "2026-12-14", close: 12.5 });
  });

  it("scale is the median candle range against Nifty's 40-point 15-min candle", () => {
    const bars = Array.from({ length: 10 }, (_, i) => ({ t: i, day: "d", time: "09:15", open: 100, high: 101 + (i % 3), low: 100, close: 100 }));
    expect(scaleFor(bars)).toBeCloseTo(2 / 40);
  });

  it("scaling prices and the frame together gives the same signals", () => {
    const k = 0.04;
    const base: Bar15[] = [];
    for (let i = 0; i < 25; i++) {
      const m = 9 * 60 + 15 + i * 15;
      const time = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
      const c = 1000 + (i === 10 ? 40 : 0);
      base.push({ t: ist("2026-12-18", time), day: "2026-12-18", time, open: i === 10 ? 995 : c - 2, high: c + 5, low: (i === 10 ? 990 : c - 6), close: c });
    }
    const ch = { kind: "rising" as const, i0: 0, m: 0, at: 10, low: 900, up: 1100 };
    const small = base.map((b) => ({ ...b, open: b.open * k, high: b.high * k, low: b.low * k, close: b.close * k }));
    const chSmall = { ...ch, low: ch.low * k, up: ch.up * k };
    const a = readSignals(base, 10, ch);
    const b = readSignals(small, 10, chSmall, frameOf("15m", k));
    expect(a.map((s) => s.name)).toEqual(["MIDDLE BREAK UP"]);
    expect(b.map((s) => s.name)).toEqual(a.map((s) => s.name));
    expect(b[0].stop).toBeCloseTo(a[0].stop * k);
    expect(b[0].tradable).toBe(a[0].tradable);
  });

  it("daily trades are held for up to 5 candles, not closed at 15:15", () => {
    // A steady climb with dips: channels form and setups play out over days.
    const bars: Bar15[] = Array.from({ length: 300 }, (_, i) => {
      const day = new Date(Date.UTC(2025, 0, 1) + i * 86400000).toISOString().slice(0, 10);
      const c = 1000 + i * 2 + 30 * Math.sin(i / 4);
      return { t: ist(day, "09:15"), day, time: "09:15", open: c - 3, high: c + 8, low: c - 8, close: c };
    });
    const f = frameOf("1d", scaleFor(bars));
    const { trades } = backtest(bars, (b, n) => risingChannel(b, n, f) ?? intradayChannel(b, n, f), 60, f);
    expect(trades.length).toBeGreaterThan(0);
    for (const t of trades) expect(["target", "stop", "day end"]).toContain(t.result);
  });

  it("prints prices with the decimals they need", () => {
    expect(px(25808.4)).toBe("25,808");
    expect(px(1246)).toBe("1,246.0");
    expect(px(163.04)).toBe("163.04");
  });
});

describe("stock options", () => {
  it("monthly expiry is the month's last Tuesday, at least 2 days away", () => {
    expect(monthlyExpiry("2026-12-18")).toBe("2026-12-29");
    expect(monthlyExpiry("2026-12-28")).toBe("2027-01-26");
  });

  it("strike steps grow with price", () => {
    expect(stockStrikeStep(163)).toBe(2.5);
    expect(stockStrikeStep(1246)).toBe(20);
    expect(stockStrikeStep(13576)).toBe(100);
  });

  it("no lot size, no call plan; with one, a monthly ATM call", () => {
    const opt = { strikeStep: 20, monthly: true };
    const s = { capital: 30000, maxLots: 3, lotSize: 0, dailyLoss: 4000 };
    expect(planCall(s, 1246, "2026-12-18", "10:00", 22, 10, 20, opt)).toBeNull();
    const p = planCall({ ...s, lotSize: 500 }, 1246, "2026-12-18", "10:00", 22, 10, 20, opt)!;
    expect(p.strike).toBe(1240);
    expect(p.expiry).toBe("2026-12-29");
    expect(p.premium * 500 * p.lots).toBeLessThanOrEqual(30000);
  });

  it("realised volatility annualises daily returns", () => {
    const flat = Array.from({ length: 21 }, () => 100);
    expect(realisedVol(flat)).toBe(0);
    const zig = Array.from({ length: 21 }, (_, i) => (i % 2 ? 101 : 100));
    expect(realisedVol(zig)!).toBeGreaterThan(10);
    expect(realisedVol([1, 2])).toBeNull();
  });
});

describe("symbols", () => {
  it("lists the index and 50 stocks, each once", () => {
    expect(NIFTY50_STOCKS).toHaveLength(50);
    expect(new Set(SYMBOLS.map((s) => s.code)).size).toBe(51);
    expect(symbolOf("M&M")?.yahoo).toBe("M&M.NS");
    expect(symbolOf("nope")).toBeUndefined();
  });
});

describe("broad channel lookback per timeframe", () => {
  it("keeps Nifty 15-min at 20 sessions and sizes the others to their chart", () => {
    expect(BROAD_LOOKBACK["15m"]).toBe(500);
    expect(BROAD_LOOKBACK["1d"]).toBeLessThan(500);
    expect(BROAD_LOOKBACK["1wk"]).toBeLessThan(BROAD_LOOKBACK["1d"]);
  });
});
