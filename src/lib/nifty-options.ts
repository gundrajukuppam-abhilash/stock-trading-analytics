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
 * Nearest weekly Nifty expiry (Tuesday, 15:30 IST) at least `minDays` calendar days away: the current
 * week's contract, except on expiry day itself. Exchange holidays can move an expiry a day earlier; that
 * isn't known here.
 */
export function nextExpiry(day: string, minDays = 1): string {
  const d = new Date(`${day}T00:00:00Z`);
  for (let k = 0; k < 14; k++) {
    const e = new Date(d.getTime() + k * 86400000);
    if (e.getUTCDay() === 2 && k >= minDays) return e.toISOString().slice(0, 10);
  }
  return day;
}

const SESSION_MIN = 375; // 09:15–15:30
const minOf = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/**
 * Trading time from an IST day and HH:MM to expiry at 15:30 IST, in years of 252 sessions. Weekends and the
 * hours the market is shut don't count, since options barely decay then; calendar time overprices them.
 */
export function yearsTo(expiry: string, day: string, time: string): number {
  if (expiry < day) return 0;
  const left = (d: string) => (new Date(`${d}T00:00:00Z`).getUTCDay() % 6 === 0 ? 0 : 1);
  const today = left(day) * Math.min(SESSION_MIN, Math.max(0, 15 * 60 + 30 - minOf(time))) / SESSION_MIN;
  let sessions = 0;
  const d = new Date(`${day}T00:00:00Z`);
  for (;;) {
    d.setUTCDate(d.getUTCDate() + 1);
    const iso = d.toISOString().slice(0, 10);
    if (iso > expiry) break;
    sessions += left(iso);
  }
  return (today + sessions) / 252;
}

/** Option price for either right. */
export const optionPrice = (right: OptionRight, spot: number, strike: number, years: number, vol: number) =>
  (right === "PE" ? putPrice : callPrice)(spot, strike, years, vol);

/** The volatility that makes the model price match a market premium (bisection), or null if none does. */
export function impliedVol(right: OptionRight, premium: number, spot: number, strike: number, years: number): number | null {
  if (!(premium > 0) || years <= 0) return null;
  let lo = 0.01;
  let hi = 2;
  if (optionPrice(right, spot, strike, years, hi).price < premium || optionPrice(right, spot, strike, years, lo).price > premium) return null;
  for (let k = 0; k < 60; k++) {
    const mid = (lo + hi) / 2;
    if (optionPrice(right, spot, strike, years, mid).price < premium) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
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
  /** Premium at the first target (T1), when one is given. */
  premiumT1?: number;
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
  /** Index points to the first target (T1), if any. */
  indexT1?: number,
): CallPlan | null {
  if (!(s.lotSize > 0)) return null;
  const strike = Math.round(Math.round(spot / opt.strikeStep) * opt.strikeStep * 100) / 100;
  const expiry = opt.monthly ? monthlyExpiry(day) : nextExpiry(day);
  const years = yearsTo(expiry, day, time);
  const est = vix ? optionPrice(right, spot, strike, years, vix / 100) : null;
  const premium = s.premiumOverride && s.premiumOverride > 0 ? s.premiumOverride : est?.price;
  if (!premium) return null;
  const delta = est?.delta ?? 0.5;
  // Stop and target premiums: the model repriced at those index levels (gamma included), else delta.
  const dir = right === "CE" ? 1 : -1;
  const at = (move: number) =>
    est && vix ? premium + optionPrice(right, spot + dir * move, strike, years, vix / 100).price - est.price : premium + delta * move;
  const premiumStop = Math.max(0, at(-indexRisk));
  const premiumTarget = at(indexReward);
  const perLot = premium * s.lotSize;
  const lossPerLot = (premium - premiumStop) * s.lotSize;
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
    premiumStop,
    premiumTarget,
    risk: lossPerLot * lots,
    reward: (premiumTarget - premium) * s.lotSize * lots,
    premiumT1: indexT1 !== undefined ? at(indexT1) : undefined,
  };
}

/** No new buys after this time when the contract has about a session or less left. */
export const LATE_CUTOFF = "13:30";
/** Minutes a trade is assumed to take to reach T1, for the time-decay check. */
export const DECAY_MINUTES = 60;

const addMinutes = (hhmm: string, m: number) => {
  const t = Math.min(15 * 60 + 30, minOf(hhmm) + m);
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
};

/**
 * Option-buyer checks, beyond direction: a reason not to buy, or null. Too late in a contract with about a
 * session left (theta is steepest then); or T1 wouldn't pay once an hour of time decay is taken out.
 * `vol` is annualised percent (India VIX / implied vol); without it the decay check is skipped.
 */
export function buyerBlock(plan: CallPlan, spot: number, t1Move: number, day: string, time: string, vol: number | null): string | null {
  const years = yearsTo(plan.expiry, day, time);
  if (years < 1.5 / 252 && time > LATE_CUTOFF) return `after ${LATE_CUTOFF} with expiry close: time decay too fast`;
  if (!vol) return null;
  const v = vol / 100;
  const dir = plan.right === "CE" ? 1 : -1;
  const now = optionPrice(plan.right, spot, plan.strike, years, v).price;
  const later = optionPrice(plan.right, spot + dir * t1Move, plan.strike, yearsTo(plan.expiry, day, addMinutes(time, DECAY_MINUTES)), v).price;
  return later - now <= 0 ? "time decay eats the move to T1" : null;
}
