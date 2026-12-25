import { describe, expect, it } from "vitest";
import { spreadFor } from "./nifty-spread";

describe("credit spread", () => {
  it("bull put on a positive day: sell ATM PE, buy 200 lower", () => {
    const s = spreadFor("positive", 26010, "2026-12-24", "10:00", 11, 65)!;
    expect(s.kind).toBe("bull put");
    expect([s.sell, s.buy, s.right]).toEqual([26000, 25800, "PE"]);
    expect(s.credit).toBeGreaterThan(0);
    expect(s.credit).toBeLessThan(200);
    expect(s.delta).toBeGreaterThan(0);
    // ₹10k stop is below spot, closer at 10 lots than at 8.
    expect(s.stopAt[1]).toBeLessThan(26010);
    expect(s.stopAt[1]).toBeGreaterThan(s.stopAt[0]);
  });

  it("bear call on a negative day, none on a flat one", () => {
    const s = spreadFor("negative", 25990, "2026-12-24", "10:00", 11, 65)!;
    expect([s.kind, s.sell, s.buy, s.right]).toEqual(["bear call", 26000, 26200, "CE"]);
    expect(s.stopAt[1]).toBeGreaterThan(25990);
    expect(spreadFor("flat", 26000, "2026-12-24", "10:00", 11, 65)).toBeNull();
  });
});
