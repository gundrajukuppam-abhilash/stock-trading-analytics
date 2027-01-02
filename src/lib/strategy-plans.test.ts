import { describe, expect, it } from "vitest";
import type { Level } from "./levels";
import { planFor, planLevel, type PlanCtx } from "./strategy-plans";

const L = (n: number, price: number, kind: Level["kind"]): Level => ({ n, price, kind, sources: [], strength: 2 });
const levels = [L(1, 25500, "Resistance"), L(2, 25400, "Resistance"), L(3, 25200, "Support"), L(4, 25100, "Support")];
const ctx = (over: Partial<PlanCtx> = {}): PlanCtx => ({
  spot: 25300, lean: "flat", levels, day: "2027-01-04", time: "10:00", vol: 12, lotSize: 65, candle15: 30, adr: 250, funds: 500000, maxLots: 10, ...over,
});

describe("level picker for every strategy", () => {
  it("buy: a picked support gives Buy CE there, a picked resistance Buy PE", () => {
    const ce = planFor("buy", ctx({ at: 4 }));
    expect(ce.trades.map((t) => t.title)).toEqual(["BUY CE"]);
    expect(ce.trades[0].track?.level).toBe(25100);
    expect(ce.fit.text).toContain("25,100");
    const pe = planFor("buy", ctx({ at: 1 }));
    expect(pe.trades.map((t) => t.title)).toEqual(["BUY PE"]);
    expect(pe.trades[0].track?.level).toBe(25500);
  });
  it("buy with no pick on a flat day still shows both sides and highlights none", () => {
    expect(planFor("buy", ctx()).trades.map((t) => t.title)).toEqual(["BUY CE", "BUY PE"]);
    expect(planLevel("buy", ctx())).toBeNull();
  });
  it("sell: picked resistance sells CE there; against the lean it warns", () => {
    const p = planFor("sell", ctx({ at: 2, lean: "positive" }));
    expect(p.trades[0].title).toBe("SELL CE");
    expect(p.trades[0].track?.level).toBe(25400);
    expect(p.fit.ok).toBe(false);
  });
  it("condor and straddle: a picked level sets its side, the other stays nearest", () => {
    const c = planFor("condor", ctx({ at: 1 }));
    expect(c.trades[0].legs).toContain("25550 CE");
    expect(c.trades[0].legs).toContain("25150 PE");
    const s = planFor("straddle", ctx({ at: 4 }));
    expect(s.trades[0].lines.map((l) => l.price)).toEqual([25300, 25400, 25100]);
  });
});
