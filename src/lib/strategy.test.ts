import { describe, expect, it } from "vitest";
import { type Candle, istTime, toDaily, toWeekly, weekKey } from "./candles";
import { syntheticM15 } from "./market-data";
import { DEFAULT_CONFIG, biasSeries, simulate, toFills, type StrategyConfig } from "./strategy";
import { analyze } from "./analytics";

/** Candle at IST date + HH:MM. */
const c = (date: string, hhmm: string, o: number, h: number, l: number, cl: number): Candle => ({
  time: new Date(`${date}T${hhmm}:00+05:30`).toISOString(),
  open: o,
  high: h,
  low: l,
  close: cl,
  volume: 1000,
});
const day = (date: string, o: number, h: number, l: number, cl: number) => c(date, "09:15", o, h, l, cl);

/** Two bullish weeks of daily candles ending Fri 2026-03-13, so weekly + daily bias are bullish on Mon 16th. */
const bullishDaily: Candle[] = [
  day("2026-03-02", 100, 102, 99, 101),
  day("2026-03-03", 101, 103, 100, 102),
  day("2026-03-04", 102, 104, 101, 103),
  day("2026-03-05", 103, 105, 102, 104),
  day("2026-03-06", 104, 106, 103, 105), // week 1: H 106 L 99
  day("2026-03-09", 105, 108, 104, 107),
  day("2026-03-10", 107, 110, 106, 109),
  day("2026-03-11", 109, 111, 108, 110),
  day("2026-03-12", 110, 112, 109, 111.5),
  day("2026-03-13", 111.5, 113, 110, 112.5), // week 2 closes 112.5 > 106 → weekly bull; 112.5 > 112 → daily bull
];

const cfg = (over: Partial<StrategyConfig> = {}): StrategyConfig => ({ ...DEFAULT_CONFIG, riskPerTrade: 100, ...over });

describe("candles", () => {
  it("computes IST time and Monday week keys", () => {
    expect(istTime("2026-03-16T03:45:00.000Z")).toBe("09:15");
    expect(weekKey("2026-03-15")).toBe("2026-03-09"); // Sunday → previous Monday
    expect(weekKey("2026-03-16")).toBe("2026-03-16");
  });
  it("aggregates daily → weekly", () => {
    const w = toWeekly(bullishDaily);
    expect(w).toHaveLength(2);
    expect(w[0]).toMatchObject({ open: 100, high: 106, low: 99, close: 105 });
    expect(w[1]).toMatchObject({ high: 113, low: 104, close: 112.5 });
  });
  it("aggregates 15m → daily", () => {
    const d = toDaily([c("2026-03-16", "09:15", 10, 12, 9, 11), c("2026-03-16", "09:30", 11, 14, 10, 13)]);
    expect(d).toEqual([expect.objectContaining({ open: 10, high: 14, low: 9, close: 13, volume: 2000 })]);
  });
});

describe("biasSeries", () => {
  it("flips on closes beyond the prior range and carries otherwise", () => {
    expect(
      biasSeries([day("2026-01-01", 10, 11, 9, 10), day("2026-01-02", 10, 12, 10, 11.5), day("2026-01-05", 11, 11.8, 10.5, 11), day("2026-01-06", 11, 11, 8, 8.5)]),
    ).toEqual(["neutral", "bull", "bull", "bear"]);
  });
});

describe("simulate — PDH breakout", () => {
  // Mon 16th: PDH = 113. 09:30 candle closes through it.
  const m15 = [
    c("2026-03-16", "09:15", 112.5, 112.9, 112.2, 112.8),
    c("2026-03-16", "09:30", 112.8, 113.6, 112.6, 113.5), // signal: close 113.5 > 113, stop 112.6, risk 0.9
    c("2026-03-16", "09:45", 113.5, 114.0, 113.2, 113.9),
    c("2026-03-16", "10:00", 113.9, 115.4, 113.8, 115.2), // target 113.5 + 1.8 = 115.3 hit
  ];

  it("enters long with bullish weekly + daily bias and exits at 2R", () => {
    const [t, ...rest] = simulate("TEST", bullishDaily, m15, cfg());
    expect(rest).toHaveLength(0);
    expect(t).toMatchObject({ direction: "LONG", entryPrice: 113.5, stop: 112.6, target: 115.3, exitReason: "target", exitPrice: 115.3, quantity: 111, weeklyBias: "bull", dailyBias: "bull" });
    expect(t.pnl).toBeCloseTo(1.8 * 111, 2);
  });

  it("takes no trade when bias filters disagree with the direction", () => {
    expect(simulate("TEST", bullishDaily, m15, cfg({ direction: "short" }))).toHaveLength(0);
  });

  it("stops out (stop checked before target when both are touched)", () => {
    const both = [...m15.slice(0, 2), c("2026-03-16", "09:45", 113.5, 116, 112, 114)];
    expect(simulate("TEST", bullishDaily, both, cfg())[0]).toMatchObject({ exitReason: "stop", exitPrice: 112.6 });
  });

  it("squares off at the square-off time, or leaves it open on the live date", () => {
    const flat = [...m15.slice(0, 2), c("2026-03-16", "15:15", 113.5, 113.7, 113.3, 113.6)];
    expect(simulate("TEST", bullishDaily, flat, cfg())[0]).toMatchObject({ exitReason: "square_off", exitPrice: 113.6 });
    expect(simulate("TEST", bullishDaily, m15.slice(0, 3), cfg(), { liveDate: "2026-03-16" })[0]).toMatchObject({ exitReason: "open", pnl: null });
  });

  it("never uses the same day's daily candle (no look-ahead)", () => {
    // A daily candle for the 16th itself with a much higher high must not change PDH.
    const withToday = [...bullishDaily, day("2026-03-16", 112.5, 130, 112, 129)];
    expect(simulate("TEST", withToday, m15, cfg())[0]).toMatchObject({ entryPrice: 113.5 });
  });

  it("respects the entry window", () => {
    expect(simulate("TEST", bullishDaily, m15, cfg({ entryFrom: "10:00" }))).toHaveLength(0);
  });
});

describe("simulate — inside bar", () => {
  it("enters on a close beyond the mother bar", () => {
    const m15 = [
      c("2026-03-16", "09:30", 112, 113, 111, 112.5), // mother
      c("2026-03-16", "09:45", 112.5, 112.8, 111.5, 112.2), // inside
      c("2026-03-16", "10:00", 112.2, 113.4, 112.1, 113.3), // breakout, stop = min(111.5, 112.1)
    ];
    const [t] = simulate("TEST", bullishDaily, m15, cfg({ entry: "inside_bar" }));
    expect(t).toMatchObject({ direction: "LONG", entryPrice: 113.3, stop: 111.5 });
  });
});

describe("backtest on synthetic data", () => {
  it("is deterministic and scores through the P&L analytics", () => {
    const m15 = syntheticM15("NSE:DEMO", 200, new Date("2026-12-11T00:00:00Z"));
    const daily = toDaily(m15);
    const a = simulate("DEMO", daily, m15, cfg({ useWeeklyBias: false }));
    const b = simulate("DEMO", daily, m15, cfg({ useWeeklyBias: false }));
    expect(a).toEqual(b);
    expect(a.length).toBeGreaterThan(10);
    expect(a.every((t) => t.exitReason !== "open")).toBe(true);
    const stats = analyze(toFills(a));
    expect(stats.summary.trades).toBe(a.length);
    expect(stats.summary.grossPnl).toBeCloseTo(a.reduce((s, t) => s + (t.pnl ?? 0), 0), 0);
  });
});

describe("trap and opening range entries", () => {
  // Bullish context on Mon 2026-03-16: PDH 113, PDL 110 (Fri 13th).
  it("buys a failed breakdown of PDL", () => {
    const m15 = [
      c("2026-03-16", "09:15", 111, 111.5, 110.2, 110.5),
      c("2026-03-16", "09:30", 110.5, 110.6, 109.2, 109.5), // below PDL 110
      c("2026-03-16", "09:45", 109.5, 110.9, 109.4, 110.8), // green close back above
      c("2026-03-16", "10:00", 110.8, 111, 110.7, 110.9),
    ];
    const trades = simulate("X", bullishDaily, m15, cfg({ entry: "pdhl_trap" }));
    expect(trades[0]).toMatchObject({ direction: "LONG", entryPrice: 110.8, stop: 109.2 });
    expect(trades[0].signal).toMatch(/Failed breakdown/);
  });
  it("buys the first close above the opening range", () => {
    const m15 = [
      c("2026-03-16", "09:15", 112.5, 113.2, 112.2, 113),
      c("2026-03-16", "09:30", 113, 113.6, 112.9, 113.5), // above OR high 113.2
      c("2026-03-16", "09:45", 113.5, 113.7, 113.4, 113.6),
    ];
    const trades = simulate("X", bullishDaily, m15, cfg({ entry: "orb" }));
    expect(trades[0]).toMatchObject({ direction: "LONG", entryPrice: 113.5 });
    expect(trades[0].signal).toMatch(/opening range break above 113.20/);
  });
});
