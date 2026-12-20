import { describe, expect, it } from "vitest";
import { callPrice, putPrice, DEFAULT_SETTINGS, nextExpiry, planCall, yearsTo } from "./nifty-options";

describe("call pricing", () => {
  it("at the money is about 0.4 × spot × σ√T, with delta a little over 0.5", () => {
    const T = 5 / 365;
    const { price, delta } = callPrice(25800, 25800, T, 0.13);
    expect(price).toBeGreaterThan(0.4 * 25800 * 0.13 * Math.sqrt(T));
    expect(price).toBeLessThan(0.4 * 25800 * 0.13 * Math.sqrt(T) * 1.15);
    expect(delta).toBeGreaterThan(0.5);
    expect(delta).toBeLessThan(0.56);
  });

  it("is worth its intrinsic value at expiry", () => {
    expect(callPrice(25900, 25800, 0, 0.13)).toEqual({ price: 100, delta: 1 });
    expect(callPrice(25700, 25800, 0, 0.13).price).toBe(0);
  });
});

describe("expiry", () => {
  it("is the next Tuesday at least 2 days away", () => {
    expect(nextExpiry("2026-12-18")).toBe("2026-12-22"); // Friday → Tuesday
    expect(nextExpiry("2026-12-20")).toBe("2026-12-22"); // Sunday → Tuesday
    expect(nextExpiry("2026-12-21")).toBe("2026-12-29"); // Monday: skip the 1-day expiry
    expect(nextExpiry("2026-12-22")).toBe("2026-12-29"); // expiry day itself is skipped
  });

  it("measures time to 15:30 IST on expiry day", () => {
    expect(yearsTo("2026-12-22", "2026-12-22", "09:30") * 365 * 24).toBeCloseTo(6, 6);
  });
});

describe("sizing", () => {
  const base = { ...DEFAULT_SETTINGS, premiumOverride: 100 };

  it("buys the most lots allowed when capital and the loss limit both fit", () => {
    const p = planCall(base, 25810, "2026-12-18", "10:00", 13, 30, 60)!;
    expect(p.strike).toBe(25800);
    expect(p.livePremium).toBe(true);
    expect(p.lots).toBe(3);
    expect(p.limitedBy).toBe("max lots");
    expect(p.cost).toBe(3 * 100 * 65);
  });

  it("cuts lots to stay inside capital", () => {
    const p = planCall({ ...base, premiumOverride: 200 }, 25810, "2026-12-18", "10:00", 13, 10, 60)!;
    expect(p.lots).toBe(2); // 3 × 200 × 65 = 39,000 > 30,000
    expect(p.limitedBy).toBe("capital");
  });

  it("cuts lots to stay inside the daily loss limit", () => {
    const p = planCall(base, 25810, "2026-12-18", "10:00", 13, 80, 120)!;
    // ~0.5 delta × 80 points × 65 ≈ ₹2,600 a lot, so only 1 lot fits ₹4,000.
    expect(p.lots).toBe(1);
    expect(p.limitedBy).toBe("daily loss");
    expect(p.risk).toBeLessThanOrEqual(4000);
  });

  it("estimates the premium from VIX when no live price is given", () => {
    const p = planCall(DEFAULT_SETTINGS, 25808, "2026-12-18", "15:15", 13.4, 30, 60)!;
    expect(p.livePremium).toBe(false);
    expect(p.premium).toBeGreaterThan(100);
    expect(p.premium).toBeLessThan(220);
    expect(planCall(DEFAULT_SETTINGS, 25808, "2026-12-18", "15:15", null, 30, 60)).toBeNull();
  });
});

describe("puts", () => {
  it("prices an ATM put by put-call parity, with |delta| under 0.5", () => {
    const T = 5 / 365;
    const c = callPrice(25800, 25800, T, 0.13);
    const p = putPrice(25800, 25800, T, 0.13);
    expect(p.price).toBeGreaterThan(0);
    expect(p.price).toBeLessThan(c.price);
    expect(p.delta).toBeCloseTo(1 - c.delta, 6);
    expect(putPrice(25700, 25800, 0, 0.13)).toEqual({ price: 100, delta: 1 });
  });
  it("sizes a PE plan", () => {
    const p = planCall({ ...DEFAULT_SETTINGS }, 25810, "2026-12-18", "10:00", 13, 30, 60, undefined, "PE")!;
    expect(p.right).toBe("PE");
    expect(p.strike).toBe(25800);
    expect(p.premiumStop).toBeLessThan(p.premium);
    expect(p.premiumTarget).toBeGreaterThan(p.premium);
  });
});
