import { describe, expect, it } from "vitest";
import { buildLevels, priceAction, swingMarks, type LevelInputs } from "./levels";
import { planFor, type PlanCtx } from "./strategy-plans";
import { volumeZones } from "./movers";

const base: LevelInputs = {
  spot: 25259,
  channels: [{ label: "Intraday", low: 25085, mid: 25182, up: 25280 }],
  bars: [],
  pdh: 25275,
  pdl: 25150,
  oi: { ceWalls: [25300], peWalls: [25150] },
  sigma: null,
  volZones: [{ price: 25187.5, share: 0.6 }, { price: 25262.5, share: 0.1 }],
  reach: 300,
  prevWord: "Today's",
};

describe("buildLevels", () => {
  it("clusters signals and keeps levels with 2+ kinds", () => {
    const ls = buildLevels(base);
    const r = ls.find((l) => l.kind === "Resistance")!;
    expect(Math.abs(r.price - 25285)).toBeLessThan(15);
    expect(r.sources.map((s) => s.src)).toEqual(expect.arrayContaining(["Channel", "S/R", "OI"]));
    const s = ls.find((l) => l.price < 25200 && l.price > 25170)!;
    expect(s.sources.map((x) => x.src)).toEqual(["Channel", "Volume"]);
    expect(ls.map((l) => l.n)).toEqual(ls.map((_, i) => i + 1));
    expect([...ls].sort((a, b) => b.price - a.price)).toEqual(ls);
  });
  it("keeps a level on each side even when only one signal backs it", () => {
    const ls = buildLevels({ ...base, pdh: null, oi: null, volZones: null, pdl: null });
    expect(ls.some((l) => l.kind === "Resistance")).toBe(true);
    expect(ls.some((l) => l.kind === "Support")).toBe(true);
  });
});

describe("priceAction", () => {
  it("reads higher highs and higher lows", () => {
    const bars = Array.from({ length: 60 }, (_, i) => {
      const c = 100 + i + 8 * Math.sin(i / 2);
      return { day: "d", time: "t", high: c + 1, low: c - 1, close: c };
    });
    expect(priceAction(bars)).toBe("higher highs and higher lows");
  });
});

describe("planFor", () => {
  const ctx: PlanCtx = { spot: 25259, lean: "flat", levels: buildLevels(base), day: "2027-01-01", time: "09:15", vol: 11, lotSize: 65, candle15: 40, adr: 200 };
  it("gives one credit spread, at the level nearest spot unless another is chosen", () => {
    const p = planFor("spread", ctx);
    expect(p.trades.map((t) => t.title)).toEqual(["BEAR CALL SPREAD"]);
    expect(p.trades[0].legs).toMatch(/Sell 25300 CE · Buy 25500 CE/);
    // Stop sits the usual buffer past the level, and the sold strike is past the stop.
    const stop = Number(p.trades[0].rows.find(([k]) => k === "Stop loss")![1].replace(/,/g, ""));
    expect(stop - Number(p.trades[0].rows[0][1].replace(/[^\d]/g, "").slice(0, 5))).toBeGreaterThanOrEqual(20);
    expect(Number(p.trades[0].legs.match(/Sell (\d+)/)![1])).toBeGreaterThan(stop);
    const sup = ctx.levels.find((l) => l.kind === "Support")!;
    const q = planFor("spread", { ...ctx, at: sup.n });
    expect(q.trades.map((t) => t.title)).toEqual(["BULL PUT SPREAD"]);
    expect(q.trades[0].rows.find(([k]) => k === "Entry")![1]).toContain(String(sup.price).replace(/(\d{2})(\d{3})$/, "$1,$2"));
  });
  it("sells the CE past the stop, with stop past the level", () => {
    const p = planFor("sell", { ...ctx, lean: "negative" });
    expect(p.trades[0].title).toBe("SELL CE");
    expect(p.trades[0].legs).toMatch(/Sell NIFTY 25300 CE/);
  });
  it("buy gives the lean's side only, both on a flat day", () => {
    expect(planFor("buy", { ...ctx, lean: "positive" }).trades.map((t) => t.title)).toEqual(["BUY CE"]);
    expect(planFor("buy", ctx).trades.map((t) => t.title)).toEqual(["BUY CE", "BUY PE"]);
    expect(planFor("condor", ctx).trades[0].legs).toMatch(/Sell 25300 CE.*Sell \d+ PE/);
  });
});

describe("volumeZones", () => {
  it("puts weighted relative volume into Nifty price bins", () => {
    const nifty = [0, 5, 10].map((min, i) => ({ t: i, day: "d", min, o: 0, h: 0, l: 0, c: [25010, 25012, 25060][i], v: 0 }));
    const bars = [0, 5, 10].map((min, i) => ({ t: i, day: "d", min, o: 0, h: 0, l: 0, c: 1, v: [100, 100, 400][i] }));
    const z = volumeZones(nifty, [{ code: "RELIANCE", bars }]);
    expect(z[0].price).toBe(25062.5);
    expect(z.reduce((a, b) => a + b.share, 0)).toBeCloseTo(1);
  });
});

describe("plan entries need a touch of the level", () => {
  it("every plan has Entry, Target 1, Target 2, Stop loss and a touch-then-close note", () => {
    const ctx: PlanCtx = { spot: 25259, lean: "flat", levels: buildLevels(base), day: "2027-01-01", time: "09:15", vol: 11, lotSize: 65, candle15: 40, adr: 200, funds: 300000, maxLots: 10 };
    for (const id of ["buy", "sell", "spread"] as const)
      for (const t of planFor(id, ctx).trades) {
        expect(t.rows.map(([k]) => k)).toEqual(["Entry", "Target 1", "Target 2", "Stop loss"]);
        expect(t.size.text).toMatch(/lots|qty/);
        expect(t.note).toMatch(/^(Rise|Dip) to .*, then a (red|green) 15m close/);
      }
  });
});

describe("plan sizing", () => {
  const ctx: PlanCtx = { spot: 25259, lean: "flat", levels: buildLevels(base), day: "2027-01-01", time: "09:15", vol: 11, lotSize: 65, candle15: 40, adr: 200, funds: 300000, maxLots: 10 };
  it("sizes buys by 1% risk and spreads by the 8–10 lot rule capped by margin", () => {
    const buy = planFor("buy", { ...ctx, lean: "positive" }).trades[0].size;
    expect(buy.lots).toBeGreaterThan(0);
    expect(buy.why).toMatch(/1% of ₹3,00,000/);
    expect(planFor("spread", ctx).trades[0].size.lots).toBe(10);
    expect(planFor("spread", { ...ctx, funds: 30000 }).trades[0].size.lots).toBe(2);
    expect(planFor("spread", { ...ctx, funds: 5000 }).trades[0].size.lots).toBe(0);
  });
});

describe("swingMarks", () => {
  it("tags the last swings HH/HL in an uptrend and LH/LL in a downtrend", () => {
    const wave = (dir: 1 | -1) =>
      Array.from({ length: 60 }, (_, i) => {
        const c = 100 + dir * i * 0.5 + 5 * Math.sin(i / 2);
        return { day: String(i), time: "09:15", high: c + 1, low: c - 1, close: c };
      });
    const up = swingMarks(wave(1)).map((m) => m.label);
    expect(up).toContain("HH");
    expect(up).toContain("HL");
    expect(up.every((l) => l === "HH" || l === "HL")).toBe(true);
    const down = swingMarks(wave(-1)).map((m) => m.label);
    expect(down.every((l) => l === "LH" || l === "LL")).toBe(true);
    expect(priceAction(wave(-1))).toBe("lower highs and lower lows");
  });
});
