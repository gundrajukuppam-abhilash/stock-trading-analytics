import { describe, expect, it } from "vitest";
import { marketOpen } from "./market-hours";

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
