import { describe, expect, it } from "vitest";
import { isTradingDay, marketOpen, nextTradingDay } from "./market-hours";

const ist = (s: string) => Date.parse(`${s}+05:30`);

describe("marketOpen", () => {
  it("is open during the session on a weekday", () => {
    expect(marketOpen(ist("2026-12-24T09:15:00"))).toBe(true);
    expect(marketOpen(ist("2026-12-24T15:30:00"))).toBe(true);
  });
  it("is closed before the open, after the close and at weekends", () => {
    expect(marketOpen(ist("2026-12-24T09:14:00"))).toBe(false);
    expect(marketOpen(ist("2026-12-24T15:31:00"))).toBe(false);
    expect(marketOpen(ist("2026-12-26T11:00:00"))).toBe(false);
  });
});

describe("holidays", () => {
  it("skips Christmas: the session after 24 Dec 2026 is Monday 28 Dec", () => {
    expect(nextTradingDay("2026-12-24")).toBe("2026-12-28");
    expect(isTradingDay("2026-12-25")).toBe(false);
    expect(marketOpen(ist("2026-12-25T11:00:00"))).toBe(false);
  });
});
