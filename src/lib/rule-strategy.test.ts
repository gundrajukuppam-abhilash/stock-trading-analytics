import { describe, expect, it } from "vitest";
import type { Candle } from "./candles";
import { DEFAULT_RULE_STRATEGIES, type RuleStrategy, parseRule, simulateRules, validateStrategy } from "./rule-strategy";
import { DEFAULT_CONFIG } from "./strategy";

const c = (date: string, hhmm: string, o: number, h: number, l: number, cl: number): Candle => ({
  time: new Date(`${date}T${hhmm}:00+05:30`).toISOString(),
  open: o,
  high: h,
  low: l,
  close: cl,
  volume: 1000,
});
const cfg = { ...DEFAULT_CONFIG, useWeeklyBias: false, useDailyBias: false, riskPerTrade: 100 };
const daily = [c("2026-03-12", "09:15", 100, 105, 99, 104), c("2026-03-13", "09:15", 104, 106, 103, 105)];
const m15 = [
  c("2026-03-16", "09:15", 105, 105.5, 104.8, 105.2),
  c("2026-03-16", "09:30", 105.2, 105.8, 105.1, 105.7),
  c("2026-03-16", "09:45", 105.7, 106.6, 105.6, 106.5), // first close above PDH 106
  c("2026-03-16", "10:00", 106.5, 108.8, 106.4, 108.6), // target 106.5 + 2 × 0.9 = 108.3
];

describe("rule parser", () => {
  it("reads rules and rejects bad ones", () => {
    expect(parseRule("close > ema(20) and rsi(14) > 55")).not.toBeNull();
    expect(parseRule("")).toBeNull();
    expect(() => parseRule("close >")).toThrow();
    expect(() => parseRule("foo > 1")).toThrow(/Unknown word/);
    expect(() => parseRule("ema(close) > 1")).toThrow(/whole number/);
    expect(validateStrategy({ ce: "", pe: "" })).toMatch(/at least one/);
    for (const s of DEFAULT_RULE_STRATEGIES) expect(validateStrategy(s)).toBeNull();
  });
  it("never runs code", () => {
    expect(() => parseRule("alert(1)")).toThrow();
    expect(() => parseRule("close; process.exit()")).toThrow();
  });
});

describe("simulateRules", () => {
  const strat: RuleStrategy = { id: "t", name: "PDH break", ce: "close > pdh and prev(close) <= pdh", pe: "", stop: "candle" };
  it("fires a Buy CE on the rule and hits the target", () => {
    const [t, ...rest] = simulateRules("NSE:TEST", daily, m15, strat, cfg);
    expect(rest).toHaveLength(0);
    expect(t).toMatchObject({ direction: "LONG", entryPrice: 106.5, stop: 105.6, target: 108.3, exitReason: "target" });
  });
  it("leaves today's trade open while live", () => {
    const [t] = simulateRules("NSE:TEST", daily, m15.slice(0, 3), strat, cfg, { liveDate: "2026-03-16" });
    expect(t.exitReason).toBe("open");
  });
  it("supports crosses and the bias filter", () => {
    const cross: RuleStrategy = { ...strat, ce: "crosses_above(close, 106)" };
    expect(simulateRules("NSE:TEST", daily, m15, cross, cfg)).toHaveLength(1);
    // Daily bias here is neutral (0), so a rule asking for a bearish bias never fires.
    const bearOnly: RuleStrategy = { ...strat, ce: "close > pdh and daily_bias == -1" };
    expect(simulateRules("NSE:TEST", daily, m15, bearOnly, cfg)).toHaveLength(0);
  });
});
