import { describe, expect, it } from "vitest";
import { buildInsightsFrom, istMinutes } from "./insights";
import type { RoundTrip } from "./types";

/** A Long CE on NIFTY opened at IST hh:mm on the given day, held `hold` minutes. */
const rt = (day: string, hhmm: string, pnl: number, hold = 10, symbol = "NIFTY26JAN22500CE"): RoundTrip => {
  const entry = new Date(`${day}T${hhmm}:00+05:30`);
  const exit = new Date(entry.getTime() + hold * 60_000);
  return {
    symbol,
    segment: "FO",
    instrument: "OPTION",
    direction: "LONG",
    quantity: 65,
    entryPrice: 100,
    exitPrice: 100 + pnl / 65,
    entryTime: entry.toISOString(),
    exitTime: exit.toISOString(),
    grossPnl: pnl,
    charges: 0,
    netPnl: pnl,
    holdingDays: 0,
    intraday: true,
  };
};

describe("insights", () => {
  it("reads IST minutes", () => {
    expect(istMinutes("2026-12-01T03:45:00Z")).toBe(9 * 60 + 15);
  });

  it("finds late entries losing money and replays the rule", () => {
    const rts: RoundTrip[] = [];
    // 10 days (Mon–Fri weeks): a winning morning trade and a losing 2:30 PM trade.
    const days = ["2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05", "2026-11-06", "2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13"];
    for (const d of days) {
      rts.push(rt(d, "09:30", 1000));
      rts.push(rt(d, "14:30", -800));
    }
    const ins = buildInsightsFrom(rts);
    expect(ins.trades).toBe(20);
    expect(ins.edge.winRate).toBeCloseTo(0.5);
    expect(ins.edge.breakEven).toBeCloseTo(800 / 1800);
    expect(ins.stop[0].title).toBe("New trades after 2 PM");
    expect(ins.stop[0].pnl).toBe(-8000);
    expect(ins.keep[0].title).toBe("Entries 9:15–10 AM");
    const rule = ins.rules.find((r) => r.title === "No new trades after 2 PM")!;
    expect(rule).toMatchObject({ skipped: 10, saved: 8000 });
    const when = ins.groups.find((g) => g.title === "When you enter")!;
    expect(when.rows.map((r) => r.key)).toEqual(["9:15–10", "2–3:30"]);
  });

  it("stops after two losses and caps trades per day", () => {
    const d = "2026-11-02";
    const rts = [rt(d, "09:20", -500), rt(d, "09:40", -500), rt(d, "10:30", -700), rt(d, "11:30", -300), rt(d, "12:30", 200)];
    const ins = buildInsightsFrom(rts);
    expect(ins.rules.find((r) => r.title === "Stop after 2 losses in a day")).toMatchObject({ skipped: 3, saved: 800 });
    expect(ins.rules.find((r) => r.title === "Max 3 trades a day")).toMatchObject({ skipped: 2, saved: 100 });
  });

  it("drops time-of-day rows when uploads have dates only", () => {
    const rts = [rt("2026-11-02", "15:30", 500, 0), rt("2026-11-03", "15:30", -200, 0)];
    const ins = buildInsightsFrom(rts);
    expect(ins.hasTimes).toBe(false);
    expect(ins.groups.some((g) => g.title === "When you enter")).toBe(false);
  });
});
