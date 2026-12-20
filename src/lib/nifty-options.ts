/**
 * Call-buying plan for the 15-minute channel setups: strike, expiry, an estimated premium, how many lots
 * fit the trader's capital and loss limit, and the stop/target translated from index points to premium.
 * Premiums are Black–Scholes estimates from India VIX — always check the live price before trading.
 */

export interface TraderSettings {
  capital: number;
  maxLots: number;
  lotSize: number;
  /** Most the trader accepts losing in a day, in rupees. */
  dailyLoss: number;
  /** The live premium per unit, if the trader typed it in (otherwise it is estimated). */
  premiumOverride?: number | null;
}

export const DEFAULT_SETTINGS: TraderSettings = { capital: 30000, maxLots: 3, lotSize: 65, dailyLoss: 4000 };

export const STRIKE_STEP = 50;

/** What kind of option contract is bought: Nifty weeklies, or a stock's monthly contract. */
export interface OptionSpec {
  strikeStep: number;
  /** Stock options expire on the last Tuesday of the month; Nifty also has weekly (Tuesday) expiries. */
  monthly: boolean;
}
export const NIFTY_OPTIONS: OptionSpec = { strikeStep: STRIKE_STEP, monthly: false };

/**
 * A typical NSE strike interval for a stock at this price. Exchanges set it per stock, so the real one can
 * differ; it only moves which strike counts as at-the-money.
 */
export function stockStrikeStep(price: number): number {
  return price < 250 ? 2.5 : price < 500 ? 5 : price < 1000 ? 10 : price < 2500 ? 20 : price < 5000 ? 50 : 100;
}

/** Last Tuesday of the month at least `minDays` calendar days away (the stock-option expiry). */
export function monthlyExpiry(day: string, minDays = 2): string {
  const d = new Date(`${day}T00:00:00Z`);
  for (let m = 0; m < 3; m++) {
    const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + m + 1, 0));
    end.setUTCDate(end.getUTCDate() - ((end.getUTCDay() + 5) % 7));
    if ((end.getTime() - d.getTime()) / 86400000 >= minDays) return end.toISOString().slice(0, 10);
  }
  return day;
}
const RATE = 0.06;

function normCdf(x: number): number {
  // Abramowitz–Stegun 7.1.26 via erf.
  const t = 1 / (1 + 0.3275911 * (Math.abs(x) / Math.SQRT2));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(x * x) / 2);
  return x >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}

/** Which option is bought: a call (CE) on a bullish setup, a put (PE) on a bearish one. */
export type OptionRight = "CE" | "PE";

/** Black–Scholes put price and |delta| (from put–call parity). */
export function putPrice(spot: number, strike: number, years: number, vol: number): { price: number; delta: number } {
  if (years <= 0 || vol <= 0) return { price: Math.max(0, strike - spot), delta: spot < strike ? 1 : 0 };
  const c = callPrice(spot, strike, years, vol);
  return { price: c.price - spot + strike * Math.exp(-RATE * years), delta: 1 - c.delta };
}

/** Black–Scholes call price and delta. `years` is time to expiry, `vol` annualised (0.13 for VIX 13). */
export function callPrice(spot: number, strike: number, years: number, vol: number): { price: number; delta: number } {
  if (years <= 0 || vol <= 0) return { price: Math.max(0, spot - strike), delta: spot > strike ? 1 : 0 };
  const sd = vol * Math.sqrt(years);
  const d1 = (Math.log(spot / strike) + (RATE + (vol * vol) / 2) * years) / sd;
  const d2 = d1 - sd;
  return { price: spot * normCdf(d1) - strike * Math.exp(-RATE * years) * normCdf(d2), delta: normCdf(d1) };
}

/**
 * Next weekly Nifty expiry (Tuesday, 15:30 IST) at least `minDays` calendar days away, so the trade isn't
 * on an expiry day. Exchange holidays can move an expiry a day earlier; that isn't known here.
 */
export function nextExpiry(day: string, minDays = 2): string {
  const d = new Date(`${day}T00:00:00Z`);
  for (let k = 0; k < 14; k++) {
    const e = new Date(d.getTime() + k * 86400000);
    if (e.getUTCDay() === 2 && k >= minDays) return e.toISOString().slice(0, 10);
  }
  return day;
}

/** Years from an IST day and HH:MM to expiry at 15:30 IST. */
export function yearsTo(expiry: string, day: string, time: string): number {
  const now = Date.parse(`${day}T${time}:00+05:30`);
  const end = Date.parse(`${expiry}T15:30:00+05:30`);
  return Math.max(0, end - now) / (365 * 86400000);
}

export interface CallPlan {
  /** CE for a bullish setup, PE for a bearish one. */
  right: OptionRight;
  strike: number;
  expiry: string;
  premium: number;
  /** True when `premium` came from the trader, not the estimate. */
  livePremium: boolean;
  delta: number;
  lots: number;
  /** Why it isn't more lots. */
  limitedBy: "capital" | "max lots" | "daily loss" | "none affordable";
  cost: number;
  premiumStop: number;
  premiumTarget: number;
  /** Rupees lost at the stop, for the lots shown. */
  risk: number;
  /** Rupees gained at the target, for the lots shown. */
  reward: number;
}

/**
 * Turns an index-level setup (entry, stop, target) into an at-the-money option plan: a call (CE) for a
 * bullish setup, a put (PE) for a bearish one. Risk and reward are index points, positive either way.
 * Premium moves are approximated with |delta|, which ignores gamma and time decay — fine for an intraday hold, not beyond.
 */
export function planCall(
  s: TraderSettings,
  spot: number,
  day: string,
  time: string,
  vix: number | null,
  indexRisk: number,
  indexReward: number,
  opt: OptionSpec = NIFTY_OPTIONS,
  right: OptionRight = "CE",
): CallPlan | null {
  if (!(s.lotSize > 0)) return null;
  const strike = Math.round(Math.round(spot / opt.strikeStep) * opt.strikeStep * 100) / 100;
  const expiry = opt.monthly ? monthlyExpiry(day) : nextExpiry(day);
  const est = vix ? (right === "PE" ? putPrice : callPrice)(spot, strike, yearsTo(expiry, day, time), vix / 100) : null;
  const premium = s.premiumOverride && s.premiumOverride > 0 ? s.premiumOverride : est?.price;
  if (!premium) return null;
  const delta = est?.delta ?? 0.5;
  const perLot = premium * s.lotSize;
  const lossPerLot = Math.min(premium, delta * indexRisk) * s.lotSize;
  const byCapital = Math.floor(s.capital / perLot);
  const byLoss = lossPerLot > 0 ? Math.floor(s.dailyLoss / lossPerLot) : Infinity;
  const lots = Math.max(0, Math.min(s.maxLots, byCapital, byLoss));
  const limitedBy = lots === 0 ? "none affordable" : lots === s.maxLots ? "max lots" : lots === byCapital ? "capital" : "daily loss";
  return {
    right,
    strike,
    expiry,
    premium,
    livePremium: premium === s.premiumOverride,
    delta,
    lots,
    limitedBy,
    cost: perLot * lots,
    premiumStop: Math.max(0, premium - delta * indexRisk),
    premiumTarget: premium + delta * indexReward,
    risk: lossPerLot * lots,
    reward: delta * indexReward * s.lotSize * lots,
  };
}
