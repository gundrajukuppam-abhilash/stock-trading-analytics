import { describe, expect, it } from "vitest";
import {
  type Bar,
  type Check,
  type Level,
  type OiSnap,
  blocks,
  confirmations,
  levelTriggers,
  mergeLevels,
  nextLevel,
  oiSnap,
  TOP5,
  trimTargets,
  verdict,
  wallInWay,
} from "./confirm";
import type { StockMove } from "./movers";
import type { StrikeRow } from "./option-oi";

const snap = (o: Partial<OiSnap> = {}): OiSnap => ({
  spot: 25164,
  floor: { strike: 25000, oi: 71e5 },
  ceiling: { strike: 25300, oi: 62e5 },
  ceWalls: [25300],
  peWalls: [25000],
  bias: { label: "Bullish", ceSide: 68, peSide: 32, pct: 68 },
  window: "last 15 min",
  range: false,
  lead: "Put short buildup +18 L at 25,100",
  ...o,
});

const stock = (code: string, change: number): StockMove => ({ code, price: 100, prevClose: 100, change, points: 0, weight: 0, volRatio: null, volume: 0, aboveVwap: null });
const market = (upCount: number, heavyUp: number, top5Share = 0.4, volRatio: number | null = 1.3) => {
  const stocks: StockMove[] = [];
  TOP5.forEach((c, i) => stocks.push(stock(c, i < heavyUp ? 0.01 : -0.01)));
  let ups = heavyUp;
  for (let i = 0; stocks.length < 50; i++) {
    stocks.push(stock(`S${i}`, ups < upCount ? 0.01 : -0.01));
    if (ups < upCount) ups++;
  }
  return { stocks, top5Share, volRatio };
};

describe("confirmations", () => {
  it("passes all three on a broad bullish day", () => {
    const c = confirmations("up", snap(), market(34, 4));
    expect(c.map((x) => x.ok)).toEqual([true, true, true]);
    expect(c[1].detail).toContain("34 of 50 up");
  });
  it("fails market strength when only a few heavyweights pull Nifty", () => {
    const c = confirmations("up", snap(), market(34, 4, 0.75));
    expect(c[1].ok).toBe(false);
  });
  it("reads PE from a bearish bias", () => {
    const c = confirmations("down", snap({ bias: { label: "Bearish", ceSide: 30, peSide: 70, pct: 30 } }), market(10, 1));
    expect(c[0].ok).toBe(true);
    expect(c[0].detail).toContain("70% for PE");
    expect(c[1].ok).toBe(true); // 40 down, 4 of top 5 down
  });
  it("marks missing data as unknown, not failed", () => {
    const c = confirmations("up", null, null);
    expect(c.map((x) => x.ok)).toEqual([null, null, null]);
  });
});

describe("blocks and verdict", () => {
  it("blocks a CE when a call wall sits before T1", () => {
    const b = blocks("up", 25164, 25320, snap(), { ret: 0.0057, sd: 0.0098 }, false);
    expect(b[0].ok).toBe(false);
    expect(b[0].label).toBe("CE wall at 25,300 before T1");
    const v = verdict("Breakout", true, [{ ok: true }, { ok: true }, { ok: true }] as Check[], b);
    expect(v.state).toBe("WAIT");
    expect(v.text).toBe("CE wall at 25,300 before T1");
  });
  it("is READY with 2 of 3 and no blocks; the event tick only warns", () => {
    const b = blocks("up", 25164, 25208, snap(), { ret: 0.0057, sd: 0.0098 }, false);
    const v = verdict("Breakout", true, [{ ok: true }, { ok: true }, { ok: false }] as Check[], b);
    expect(v).toMatchObject({ state: "READY", text: "Breakout · 2/3 confirm · no blocks" });
  });
  it("blocks once the day has moved 1σ", () => {
    const b = blocks("up", 25164, 25208, snap(), { ret: 0.011, sd: 0.0098 }, true);
    expect(b[1].ok).toBe(false);
    expect(verdict("Support", true, [{ ok: true }, { ok: true }, { ok: true }] as Check[], b).text).toBe("Day move used up (1σ)");
  });
  it("watches a setup that hasn't fired, and waits on weak confirmation once it has", () => {
    const b = blocks("down", 25100, 25050, snap(), null, false);
    const one = [{ ok: true }, { ok: false }, { ok: null }] as Check[];
    expect(verdict("Rejection", false, one, b).state).toBe("WATCH");
    expect(verdict("Rejection", true, one, b)).toMatchObject({ state: "WAIT", text: "Rejection · 1/3 confirm" });
  });
});

describe("targets and walls", () => {
  it("finds the nearest wall in the way", () => {
    expect(wallInWay("up", 25164, 25400, snap({ ceWalls: [25350, 25300] }))).toBe(25300);
    expect(wallInWay("down", 25164, 25050, snap())).toBe(null);
    expect(wallInWay("down", 25164, 24950, snap())).toBe(25000);
  });
  it("pulls T2 in short of a wall and moves T1 halfway if it is past it", () => {
    expect(trimTargets("up", 25164, 25208, 25263, snap())).toEqual({ t1: 25208, t2: 25263, by: null });
    expect(trimTargets("up", 25164, 25208, 25340, snap())).toEqual({ t1: 25208, t2: 25295, by: 25300 });
    expect(trimTargets("up", 25164, 25310, 25340, snap())).toEqual({ t1: 25229.5, t2: 25295, by: 25300 });
    expect(trimTargets("down", 25100, 25050, 24950, snap())).toEqual({ t1: 25050, t2: 25005, by: 25000 });
  });
});

describe("level triggers", () => {
  const bar = (i: number, o: number, h: number, l: number, c: number): Bar => ({ t: i, time: `10:${String(i * 5).padStart(2, "0")}`, open: o, high: h, low: l, close: c });
  const floor: Level = { price: 25000, name: "PE floor", kind: "floor" };
  const ceil: Level = { price: 25300, name: "CE wall", kind: "ceiling" };
  it("finds a support bounce, a rejection and a breakout", () => {
    const bars = [bar(0, 25040, 25045, 25010, 25015), bar(1, 25012, 25030, 24995, 25026), bar(2, 25290, 25305, 25255, 25270), bar(3, 25280, 25330, 25275, 25320)];
    const t = levelTriggers(bars, [floor, ceil]);
    expect(t.map((x) => [x.family, x.side, x.level.price, x.index])).toEqual([
      ["Support", "up", 25000, 1],
      ["Rejection", "down", 25300, 2],
      ["Breakout", "up", 25300, 3],
    ]);
    expect(t[0].stop).toBe(24990);
  });
  it("fires each level once per kind", () => {
    const bars = [bar(0, 25040, 25045, 25010, 25015), bar(1, 25012, 25030, 24995, 25026), bar(2, 25020, 25030, 24998, 25028)];
    expect(levelTriggers(bars, [floor]).length).toBe(1);
  });
  it("merges stacked levels and picks the next one to wait for", () => {
    const lv = mergeLevels([floor, { price: 25008, name: "PDL", kind: "floor" }, { price: 24900, name: "Day −1σ", kind: "floor" }, ceil]);
    expect(lv.map((l) => l.name)).toEqual(["Day −1σ", "PE floor + PDL", "CE wall"]);
    expect(nextLevel("up", 25164, lv)?.name).toBe("PE floor + PDL");
    expect(nextLevel("down", 25164, lv)?.name).toBe("CE wall");
  });
});

describe("oiSnap", () => {
  const q = (token: number, oi: number) => ({ symbol: "", token, last: 100, prevClose: 100, volume: 0, oi, prevOi: null });
  const rows: StrikeRow[] = [24900, 24950, 25000, 25050, 25100, 25150, 25200, 25250, 25300].map((k, i) => ({
    strike: k,
    ce: q(1000 + i, k === 25300 ? 62e5 : 20e5),
    pe: q(2000 + i, k === 25000 ? 71e5 : 20e5),
  }));
  it("finds walls, floor and ceiling, and a bullish bias from put writing near spot", () => {
    // 25150 PE (index 5): OI up 20 L with the premium down = short buildup → favours CE.
    const series = { 2005: { prevOi: 30e5, prevClose: 100, today: [{ time: "12:45", close: 95, volume: 1, oi: 40e5 }, { time: "12:50", close: 90, volume: 1, oi: 50e5 }] } };
    const s = oiSnap(rows, 25164, series, 15);
    expect(s.floor?.strike).toBe(25000);
    expect(s.ceiling?.strike).toBe(25300);
    expect(s.ceWalls).toEqual([25300]);
    expect(s.bias?.label).toBe("Bullish");
    expect(s.lead).toBe("Put short buildup +20 L at 25,150");
  });
});
