import { weekKey } from "./candles";
import type { DailyBar, PeriodKind } from "./nifty-stats";

/** A day, week or month of OHLC prices. `date` is the first trading day in it, `end` the last. */
export interface OhlcBar {
  key: string;
  date: string;
  end: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

export function aggregateBars(daily: DailyBar[], kind: PeriodKind): OhlcBar[] {
  const out: OhlcBar[] = [];
  for (const b of daily) {
    const key = kind === "day" ? b.date : kind === "week" ? weekKey(b.date) : b.date.slice(0, 7);
    const last = out[out.length - 1];
    if (last && last.key === key) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
      last.end = b.date;
    } else {
      out.push({ key, date: b.date, end: b.date, open: b.open, high: b.high, low: b.low, close: b.close });
    }
  }
  return out;
}

/** Simple moving average; null until there are `k` values. */
export function sma(values: number[], k: number): (number | null)[] {
  const out: (number | null)[] = [];
  let sum = 0;
  values.forEach((v, i) => {
    sum += v;
    if (i >= k) sum -= values[i - k];
    out.push(i >= k - 1 ? sum / k : null);
  });
  return out;
}

/** Wilder's RSI; null for the first `k` values. */
export function rsi(closes: number[], k = 14): (number | null)[] {
  const out: (number | null)[] = closes.map(() => null);
  if (closes.length <= k) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= k; i++) {
    const d = closes[i] - closes[i - 1];
    gain += Math.max(d, 0);
    loss += Math.max(-d, 0);
  }
  gain /= k;
  loss /= k;
  const value = () => (loss === 0 ? 100 : 100 - 100 / (1 + gain / loss));
  out[k] = value();
  for (let i = k + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (k - 1) + Math.max(d, 0)) / k;
    loss = (loss * (k - 1) + Math.max(-d, 0)) / k;
    out[i] = value();
  }
  return out;
}

/** Consecutive closes in the same direction: +3 = third up close in a row, −2 = second down close. */
export function streaks(closes: number[]): number[] {
  const out = [0];
  for (let i = 1; i < closes.length; i++) {
    const p = out[i - 1];
    out.push(closes[i] > closes[i - 1] ? (p > 0 ? p + 1 : 1) : closes[i] < closes[i - 1] ? (p < 0 ? p - 1 : -1) : 0);
  }
  return out;
}

export interface Pivot {
  index: number;
  date: string;
  price: number;
  kind: "high" | "low";
}

/**
 * Swing highs and lows: a bar whose high (low) is the highest (lowest) of the `k` bars either side.
 * Only confirmed pivots are returned, so the last `k` bars can never be one.
 */
export function pivots(bars: OhlcBar[], k: number): Pivot[] {
  const out: Pivot[] = [];
  for (let i = k; i < bars.length - k; i++) {
    let isHigh = true;
    let isLow = true;
    for (let j = i - k; j <= i + k && (isHigh || isLow); j++) {
      if (j === i) continue;
      if (bars[j].high >= bars[i].high) isHigh = false;
      if (bars[j].low <= bars[i].low) isLow = false;
    }
    if (isHigh) out.push({ index: i, date: bars[i].date, price: bars[i].high, kind: "high" });
    if (isLow) out.push({ index: i, date: bars[i].date, price: bars[i].low, kind: "low" });
  }
  return out;
}

export type Structure = "uptrend" | "downtrend" | "sideways";

export interface TrendRead {
  structure: Structure;
  highs: Pivot[];
  lows: Pivot[];
  text: string;
}

/** Classic price-action read from the last two swing highs and lows. */
export function trendStructure(pv: Pivot[]): TrendRead {
  const highs = pv.filter((p) => p.kind === "high").slice(-2);
  const lows = pv.filter((p) => p.kind === "low").slice(-2);
  if (highs.length < 2 || lows.length < 2) return { structure: "sideways", highs, lows, text: "Not enough swings yet" };
  const hh = highs[1].price > highs[0].price;
  const hl = lows[1].price > lows[0].price;
  if (hh && hl) return { structure: "uptrend", highs, lows, text: "Higher highs and higher lows" };
  if (!hh && !hl) return { structure: "downtrend", highs, lows, text: "Lower highs and lower lows" };
  return {
    structure: "sideways",
    highs,
    lows,
    text: hh ? "Higher high but a lower low — range is widening" : "Lower high but a higher low — range is narrowing",
  };
}

export interface Level {
  price: number;
  touches: number;
  lastDate: string;
  kind: "support" | "resistance";
}

/**
 * Support and resistance from swing points: pivots within `tolerance` of each other are merged into one level.
 * Levels below the price are supports (nearest first), above are resistances (nearest first).
 */
export function keyLevels(pv: Pivot[], price: number, tolerance = 0.01, max = 3): { supports: Level[]; resistances: Level[] } {
  const sorted = [...pv].sort((a, b) => a.price - b.price);
  const clusters: Pivot[][] = [];
  for (const p of sorted) {
    const c = clusters[clusters.length - 1];
    if (c && p.price <= c[0].price * (1 + tolerance)) c.push(p);
    else clusters.push([p]);
  }
  const levels = clusters.map((c) => {
    const avg = c.reduce((a, p) => a + p.price, 0) / c.length;
    return { price: Math.round(avg), touches: c.length, lastDate: c.map((p) => p.date).sort().at(-1)!, kind: (avg < price ? "support" : "resistance") as Level["kind"] };
  });
  return {
    supports: levels.filter((l) => l.kind === "support").sort((a, b) => b.price - a.price).slice(0, max),
    resistances: levels.filter((l) => l.kind === "resistance").sort((a, b) => a.price - b.price).slice(0, max),
  };
}

export interface CandlePattern {
  id: string;
  name: string;
  bias: "bullish" | "bearish" | "neutral";
  detail: string;
}

export const CANDLE_PATTERNS: Record<string, Omit<CandlePattern, "id">> = {
  doji: { name: "Doji", bias: "neutral", detail: "Open and close almost equal — buyers and sellers were balanced." },
  hammer: { name: "Hammer", bias: "bullish", detail: "Long lower wick after a fall — sellers pushed down but buyers took it back." },
  shooting_star: { name: "Shooting star", bias: "bearish", detail: "Long upper wick after a rise — buyers pushed up but sellers took it back." },
  bullish_engulfing: { name: "Bullish engulfing", bias: "bullish", detail: "An up candle whose body swallows the previous down candle's body." },
  bearish_engulfing: { name: "Bearish engulfing", bias: "bearish", detail: "A down candle whose body swallows the previous up candle's body." },
  inside_bar: { name: "Inside bar", bias: "neutral", detail: "High and low inside the previous candle — a pause; watch for a break of its range." },
  outside_bar: { name: "Outside bar", bias: "neutral", detail: "High above and low below the previous candle — a volatile, two-sided session." },
  wide_range: { name: "Wide-range candle", bias: "neutral", detail: "Range more than twice the recent average — a high-energy move." },
};

/** Candlestick patterns completed on bar `i` (needs a few bars of history). */
export function candlePatterns(bars: OhlcBar[], i: number): CandlePattern[] {
  if (i < 5) return [];
  const b = bars[i];
  const p = bars[i - 1];
  const range = b.high - b.low;
  if (range <= 0) return [];
  const body = Math.abs(b.close - b.open);
  const upper = b.high - Math.max(b.open, b.close);
  const lower = Math.min(b.open, b.close) - b.low;
  const fell = b.close < bars[i - 5].close || p.close < bars[i - 5].close;
  const rose = b.close > bars[i - 5].close || p.close > bars[i - 5].close;
  const ids: string[] = [];

  const doji = body <= 0.1 * range;
  if (doji) ids.push("doji");
  if (!doji && lower >= 2 * body && upper <= 0.25 * range && fell) ids.push("hammer");
  if (!doji && upper >= 2 * body && lower <= 0.25 * range && rose) ids.push("shooting_star");

  const pUp = p.close > p.open;
  const pDown = p.close < p.open;
  const up = b.close > b.open;
  const down = b.close < b.open;
  const engulfs = Math.max(b.open, b.close) >= Math.max(p.open, p.close) && Math.min(b.open, b.close) <= Math.min(p.open, p.close);
  if (pDown && up && engulfs && body > Math.abs(p.close - p.open)) ids.push("bullish_engulfing");
  if (pUp && down && engulfs && body > Math.abs(p.close - p.open)) ids.push("bearish_engulfing");

  if (b.high <= p.high && b.low >= p.low) ids.push("inside_bar");
  else if (b.high > p.high && b.low < p.low) ids.push("outside_bar");

  let avg = 0;
  const lookback = Math.min(20, i);
  for (let j = i - lookback; j < i; j++) avg += bars[j].high - bars[j].low;
  avg /= lookback;
  if (avg > 0 && range > 2 * avg) ids.push("wide_range");

  return ids.map((id) => ({ id, ...CANDLE_PATTERNS[id] }));
}
