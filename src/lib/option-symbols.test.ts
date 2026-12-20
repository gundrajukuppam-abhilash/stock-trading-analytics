import { describe, expect, it } from "vitest";
import { optionSymbols } from "./option-symbols";

describe("Kite option symbols", () => {
  it("spells weekly and monthly Nifty contracts", () => {
    expect(optionSymbols("NIFTY", "2026-12-22", 25850, "CE", true)).toEqual(["NIFTY26D2225850CE", "NIFTY26DEC25850CE"]);
    expect(optionSymbols("NIFTY", "2027-01-05", 26000, "PE", true)[0]).toBe("NIFTY2710526000PE");
  });
  it("spells monthly stock contracts", () => {
    expect(optionSymbols("RELIANCE", "2026-12-29", 1247.5, "PE", false)).toEqual(["RELIANCE26DEC1247.5PE"]);
  });
});
