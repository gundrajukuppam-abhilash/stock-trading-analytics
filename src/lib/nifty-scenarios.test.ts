import { describe, expect, it } from "vitest";
import type { Bar15, Channel } from "./nifty-channels";
import { DEFAULT_SETTINGS } from "./nifty-options";
import { gapStats, nextSession, tomorrowPlan } from "./nifty-scenarios";

const bar = (day: string, time: string, open: number, close: number): Bar15 => ({ t: 0, day, time, open, high: Math.max(open, close) + 1, low: Math.min(open, close) - 1, close });

describe("opening gaps", () => {
  it("measures each session's open against the previous close", () => {
    const bars = [
      bar("2026-12-01", "15:15", 1000, 1000),
      bar("2026-12-02", "09:15", 1010, 1010), // +1%
      bar("2026-12-02", "15:15", 1010, 1000),
      bar("2026-12-03", "09:15", 1001, 1001), // +0.1%: flat
      bar("2026-12-03", "15:15", 1001, 1000),
      bar("2026-12-04", "09:15", 995, 995), // −0.5%
    ];
    const g = gapStats(bars);
    expect(g.sessions).toBe(3);
    expect(g.up.share).toBeCloseTo(1 / 3, 9);
    expect(g.up.typical).toBeCloseTo(0.01, 9);
    expect(g.flat.share).toBeCloseTo(1 / 3, 9);
    expect(g.down.typical).toBeCloseTo(-0.005, 9);
  });

  it("finds the next weekday", () => {
    expect(nextSession("2026-12-18")).toBe("2026-12-21"); // Friday → Monday
    expect(nextSession("2026-12-21")).toBe("2026-12-22");
  });
});

describe("tomorrow's plan", () => {
  // Session ends at 25,000 inside a flat channel 24,600–25,400 (middle 25,000).
  const bars = Array.from({ length: 30 }, (_, i) => bar("2026-12-18", i === 29 ? "15:15" : "14:00", 25000, 25000));
  const ch: Channel = { kind: "yours", i0: 0, m: 0, at: 29, low: 24600, up: 25400 };
  const stats = { sessions: 50, up: { share: 0.35, typical: 0.004 }, flat: { share: 0.35 }, down: { share: 0.3, typical: -0.004 } };
  const plan = tomorrowPlan(bars, [{ key: "c", label: "Test", ch }], stats, { ...DEFAULT_SETTINGS, premiumOverride: null }, 13, null);
  const by = (k: string) => plan.scenarios.find((s) => s.kind === k)!;

  it("opens at the typical gaps", () => {
    expect(plan.day).toBe("2026-12-21");
    expect(by("up").open).toBeCloseTo(25100, 6);
    expect(by("down").open).toBeCloseTo(24900, 6);
  });

  it("picks the nearest trigger whose R:R is above 1:1", () => {
    const down = by("down").best!;
    expect(down.setup).toBe("MIDDLE BREAK UP"); // 100 points below the middle; the bottom is 285 away
    expect(down.distance).toBeCloseTo(100, 6);
    expect(down.target).toBe(25400); // the channel top
    expect(down.reward).toBeGreaterThan(down.risk);
    expect(down.plan!.lots).toBeGreaterThan(0);
  });

  it("gives no long trade when the open is far above the channel", () => {
    const high = tomorrowPlan(bars, [{ key: "c", label: "Test", ch }], { ...stats, up: { share: 0.3, typical: 0.03 } }, DEFAULT_SETTINGS, 13, null);
    const up = high.scenarios.find((s) => s.kind === "up")!;
    expect(up.best).toBeNull();
    expect(up.notes[0]).toMatch(/opens above/);
  });

  it("picks a PE near the channel top", () => {
    const nearTop = tomorrowPlan(bars, [{ key: "c", label: "Test", ch }], { ...stats, up: { share: 0.3, typical: 0.014 } }, DEFAULT_SETTINGS, 13, null);
    const up = nearTop.scenarios.find((s) => s.kind === "up")!.best!;
    expect(up.side).toBe("down");
    expect(up.setup).toBe("TOP REJECTION");
    expect(up.target).toBe(25000); // the channel middle
    expect(up.stop).toBeGreaterThan(up.entry);
    expect(up.plan!.right).toBe("PE");
  });

  it("gives one side only: the one price action favours", () => {
    for (const sc of plan.scenarios) expect(sc.calls.length).toBeLessThanOrEqual(1);
    const bear = tomorrowPlan(bars, [{ key: "c", label: "Test", ch }], stats, DEFAULT_SETTINGS, 13, null, undefined, undefined, "down");
    expect(bear.scenarios.every((sc) => sc.calls.every((t) => t.plan!.right === "PE"))).toBe(true);
    const bull = tomorrowPlan(bars, [{ key: "c", label: "Test", ch }], stats, DEFAULT_SETTINGS, 13, null, undefined, undefined, "up");
    expect(bull.scenarios.every((sc) => sc.calls.every((t) => t.plan!.right === "CE"))).toBe(true);
  });

  it("gives a flat day a two-sided plan: a CE above and a PE below", () => {
    const flat = tomorrowPlan(bars, [{ key: "c", label: "Test", ch }], stats, DEFAULT_SETTINGS, 13, null, undefined, undefined, "none");
    const both = flat.scenarios.filter((sc) => sc.calls.length === 2);
    expect(flat.scenarios.every((sc) => sc.twoSided)).toBe(true);
    expect(both.length).toBeGreaterThan(0);
    for (const sc of both) {
      const [ce, pe] = sc.calls;
      expect([ce.side, pe.side]).toEqual(["up", "down"]);
      expect(ce.trigger).toBeTruthy();
    }
  });
});
