/**
 * Credit spread for the day's lean, on the Nifty index only: a bull put spread on a positive day, a bear
 * call spread on a negative one, none on a flat day. Sell the at-the-money strike, buy the one 200 points
 * further out. Fixed rules (from the user's own trading): 8–10 lots, book at ₹10–12k, stop at ₹10k loss,
 * one spread a day, stop for the week after ₹25k of losses.
 * Premiums are Black–Scholes estimates from implied vol / India VIX — check them against Kite.
 */
import type { Lean } from "./day-lean";
import { nextExpiry, type OptionRight, optionPrice, STRIKE_STEP, yearsTo } from "./nifty-options";

export const SPREAD_WIDTH = 200;
export const SPREAD_LOTS = [8, 10] as const;
export const SPREAD_BOOK = [10000, 12000] as const;
export const SPREAD_STOP = 10000;
export const SPREAD_WEEK_STOP = 25000;

export interface Spread {
  kind: "bull put" | "bear call";
  right: OptionRight;
  sell: number;
  buy: number;
  expiry: string;
  sellPremium: number;
  buyPremium: number;
  /** Net credit per unit. */
  credit: number;
  /** Max loss per unit: width − credit. */
  maxLossUnit: number;
  /** Nifty level where the loss reaches the ₹10k stop, at 8 and 10 lots. */
  stopAt: [number, number];
  /** Net delta per unit at entry (positive for a bull put). */
  delta: number;
}

/** The spread for the lean, or null on a flat day / without a vol. */
export function spreadFor(lean: Lean, spot: number, day: string, time: string, vol: number | null, lotSize: number): Spread | null {
  if (lean === "flat" || !vol || !(lotSize > 0) || !(spot > 0)) return null;
  const bull = lean === "positive";
  const right: OptionRight = bull ? "PE" : "CE";
  const sell = Math.round(spot / STRIKE_STEP) * STRIKE_STEP;
  const buy = sell + (bull ? -SPREAD_WIDTH : SPREAD_WIDTH);
  const expiry = nextExpiry(day);
  const years = yearsTo(expiry, day, time);
  const v = vol / 100;
  const value = (s: number) => optionPrice(right, s, sell, years, v).price - optionPrice(right, s, buy, years, v).price;
  const sellPremium = optionPrice(right, spot, sell, years, v).price;
  const buyPremium = optionPrice(right, spot, buy, years, v).price;
  const credit = sellPremium - buyPremium;
  const dir = bull ? -1 : 1; // the way Nifty moves against the spread
  const stopLevel = (lots: number) => {
    const qty = lots * lotSize;
    if ((SPREAD_WIDTH - credit) * qty <= SPREAD_STOP) return NaN; // max loss is below the stop
    let lo = 0;
    let hi = 3 * SPREAD_WIDTH;
    for (let k = 0; k < 50; k++) {
      const mid = (lo + hi) / 2;
      if ((value(spot + dir * mid) - credit) * qty < SPREAD_STOP) lo = mid;
      else hi = mid;
    }
    return spot + dir * (lo + hi) / 2;
  };
  const h = 1;
  const delta = -(value(spot + h) - value(spot - h)) / (2 * h);
  return {
    kind: bull ? "bull put" : "bear call",
    right,
    sell,
    buy,
    expiry,
    sellPremium,
    buyPremium,
    credit,
    maxLossUnit: SPREAD_WIDTH - credit,
    stopAt: [stopLevel(SPREAD_LOTS[0]), stopLevel(SPREAD_LOTS[1])],
    delta,
  };
}
