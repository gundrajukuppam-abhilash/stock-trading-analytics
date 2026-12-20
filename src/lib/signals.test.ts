import { describe, expect, it } from "vitest";
import type { Candle } from "./candles";
import { SCAN_UNIVERSE, shortSymbol } from "./nifty50";
import { marketIsOpen, nextWeekday, scanRank, scanSymbol } from "./signals";
import { DEFAULT_CONFIG } from "./strategy";

const c = (date: string, hhmm: string, o: number, h: number, l: number, cl: number): Candle => ({
  time: new Date(`${date}T${hhmm}:00+05:30`).toISOString(),
  open: o,
  high: h,
  low: l,
  close: cl,
  volume: 1000,
});
const day = (date: string, o: number, h: number, l: number, cl: number) => c(date, "09:15", o, h, l, cl);
const at = (date: string, hhmm: string) => new Date(`${date}T${hhmm}:00+05:30`);

// Two bullish weeks → weekly + daily bias bullish for Mon 2026-03-16. PDH for the 16th = 113.
const bullishDaily: Candle[] = [
  day("2026-03-02", 100, 102, 99, 101),
  day("2026-03-03", 101, 103, 100, 102),
  day("2026-03-04", 102, 104, 101, 103),
  day("2026-03-05", 103, 105, 102, 104),
  day("2026-03-06", 104, 106, 103, 105),
  day("2026-03-09", 105, 108, 104, 107),
  day("2026-03-10", 107, 110, 106, 109),
  day("2026-03-11", 109, 111, 108, 110),
  day("2026-03-12", 110, 112, 109, 111.5),
  day("2026-03-13", 111.5, 113, 110, 112.5),
];
const cfg = { ...DEFAULT_CONFIG, riskPerTrade: 100 };

describe("universe", () => {
  it("has the index plus 50 unique constituents", () => {
    expect(SCAN_UNIVERSE).toHaveLength(51);
    expect(SCAN_UNIVERSE[0]).toMatchObject({ symbol: "NSE:NIFTY 50", isIndex: true });
    expect(new Set(SCAN_UNIVERSE.map((u) => u.symbol)).size).toBe(51);
    expect(shortSymbol("NSE:M&M")).toBe("M&M");
  });
});

describe("market clock", () => {
  it("knows market hours and weekends", () => {
    expect(marketIsOpen(at("2026-03-16", "10:00"))).toBe(true);
    expect(marketIsOpen(at("2026-03-16", "15:30"))).toBe(false);
    expect(marketIsOpen(at("2026-03-15", "10:00"))).toBe(false); // Sunday
    expect(nextWeekday("2026-03-13")).toBe("2026-03-16"); // Fri → Mon
  });
});

describe("scanSymbol", () => {
  const m15 = [
    c("2026-03-16", "09:15", 112.5, 112.9, 112.2, 112.8),
    c("2026-03-16", "09:30", 112.8, 113.0, 112.6, 112.9),
    c("2026-03-16", "09:45", 112.9, 113.6, 112.7, 113.5), // closes above PDH 113 → long, stop 112.7
    c("2026-03-16", "10:00", 113.5, 113.8, 113.3, 113.7),
  ];

  it("reports a live long while the session is open", () => {
    const r = scanSymbol("NSE:TEST", bullishDaily, m15, cfg, "pdhl_breakout", at("2026-03-16", "10:20"))!;
    expect(r.live).toBe(true);
    expect(r.contextFor).toBe("today");
    expect(r.context).toMatchObject({ pdh: 113, pdl: 110, weeklyBias: "bull", dailyBias: "bull" });
    expect(r.setup).toBe("long_active");
    expect(r.latest).toMatchObject({ direction: "LONG", entryPrice: 113.5, stop: 112.7, exitReason: "open" });
    expect(r.position).toBe("above_pdh");
    expect(r.changePct).toBeCloseTo(((113.7 - 112.5) / 112.5) * 100);
    expect(scanRank(r)).toBe(0);
  });

  it("after the close, squares off and shows the next session's setup", () => {
    const daily = [...bullishDaily, day("2026-03-16", 112.5, 113.8, 112.2, 113.7)];
    const r = scanSymbol("NSE:TEST", daily, m15, cfg, "pdhl_breakout", at("2026-03-16", "18:00"))!;
    expect(r.live).toBe(false);
    expect(r.contextFor).toBe("next");
    expect(r.context).toMatchObject({ pdh: 113.8, pdl: 112.2 }); // levels for Tue 17th
    expect(r.latest?.exitReason).toBe("square_off");
    expect(r.setup).toBe("watch_long");
    expect(scanRank(r)).toBe(1); // signal fired in the latest session
  });

  it("stays out when weekly and daily bias disagree", () => {
    const daily = [...bullishDaily, day("2026-03-16", 112, 112.4, 108, 108.5)]; // daily flips bearish, week still bull
    const r = scanSymbol("NSE:TEST", daily, m15, cfg, "pdhl_breakout", at("2026-03-16", "18:00"))!;
    expect(r.context).toMatchObject({ weeklyBias: "bull", dailyBias: "bear" });
    expect(r.setup).toBe("none");
  });

  it("returns null without data", () => {
    expect(scanSymbol("NSE:TEST", [], [], cfg, "both")).toBeNull();
  });
});
