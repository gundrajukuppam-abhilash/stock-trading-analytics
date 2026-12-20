import { type Candle, istTime, toWeekly, weekKey } from "./candles";
import { istDate } from "./instruments";
import type { Trade } from "./types";

/**
 * Multi-timeframe price-action strategy.
 *
 *  Weekly  → bias. A week that closes above the prior week's high turns the bias bullish;
 *            one that closes below the prior week's low turns it bearish; otherwise it carries over.
 *  Daily   → same rule on daily candles for confirmation, plus the key levels:
 *            previous day high (PDH) and low (PDL).
 *  15-min  → entry trigger, in the direction of the bias:
 *            - "pdhl_breakout": a candle closes through PDH (long) / PDL (short)
 *            - "inside_bar":    a candle closes beyond the mother bar of an inside-bar pair
 *            - "pdhl_trap":     failed break: price trades through PDL (PDH), then a candle closes back
 *                               inside, in the bias direction (a long after a PDL sweep, a short after a PDH one)
 *            - "orb":           first close beyond the opening range (09:15–09:30 high/low), up to 11:30;
 *                               on a gap open this is the gap rule (first range decides go or fill)
 *            Stop at the signal candle's extreme (or a fixed %), target = R multiple.
 *            Positions are squared off intraday.
 *
 * Only completed higher-timeframe candles are used (no look-ahead).
 * This is a simulator: it never places orders.
 */

export type Bias = "bull" | "bear" | "neutral";

export interface StrategyConfig {
  entry: "pdhl_breakout" | "inside_bar" | "pdhl_trap" | "orb";
  useWeeklyBias: boolean;
  useDailyBias: boolean;
  direction: "both" | "long" | "short";
  stop: "signal_candle" | "percent";
  stopPct: number;
  targetR: number;
  riskPerTrade: number;
  maxTradesPerDay: number;
  entryFrom: string;
  entryTo: string;
  squareOff: string;
}

export const DEFAULT_CONFIG: StrategyConfig = {
  entry: "pdhl_breakout",
  useWeeklyBias: true,
  useDailyBias: true,
  direction: "both",
  stop: "signal_candle",
  stopPct: 0.5,
  targetR: 2,
  riskPerTrade: 1000,
  maxTradesPerDay: 1,
  entryFrom: "09:30",
  entryTo: "14:30",
  squareOff: "15:15",
};

export interface AlgoTrade {
  symbol: string;
  date: string;
  direction: "LONG" | "SHORT";
  quantity: number;
  entryTime: string;
  entryPrice: number;
  stop: number;
  target: number;
  signal: string;
  weeklyBias: Bias;
  dailyBias: Bias;
  exitTime?: string;
  exitPrice?: number;
  exitReason?: "target" | "stop" | "square_off" | "open";
  /** Gross P&L (before charges). For open trades, null. */
  pnl: number | null;
}

/** Bias after each candle, using "close beyond the previous candle's range" breaks of structure. */
export function biasSeries(candles: Candle[]): Bias[] {
  const out: Bias[] = [];
  let bias: Bias = "neutral";
  candles.forEach((c, i) => {
    if (i > 0) {
      const prev = candles[i - 1];
      if (c.close > prev.high) bias = "bull";
      else if (c.close < prev.low) bias = "bear";
    }
    out.push(bias);
  });
  return out;
}

export interface DayContext {
  pdh: number;
  pdl: number;
  dailyBias: Bias;
  weeklyBias: Bias;
}

/**
 * Returns a lookup giving, for any trading date, the context known before that session opens:
 * only daily candles dated strictly before it, and only weeks that ended before its week.
 */
export function contextLookup(daily: Candle[]): (date: string) => DayContext | undefined {
  const days = [...daily].sort((a, b) => a.time.localeCompare(b.time));
  const dates = days.map((d) => istDate(d.time));
  const weekly = toWeekly(days);
  const dBias = biasSeries(days);
  const wBias = biasSeries(weekly);
  const weekKeys = weekly.map((x) => x.key);

  return (date: string) => {
    const i = lastIndexBelow(dates, date);
    if (i < 0) return undefined;
    const w = lastIndexBelow(weekKeys, weekKey(date));
    return {
      pdh: days[i].high,
      pdl: days[i].low,
      dailyBias: dBias[i],
      weeklyBias: w >= 0 ? wBias[w] : "neutral",
    };
  };
}

/** Index of the last element strictly less than `value` in a sorted array, or -1. */
function lastIndexBelow(sorted: string[], value: string): number {
  let lo = 0;
  let hi = sorted.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < value) {
      ans = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return ans;
}

export interface SimOptions {
  /** IST date treated as "today": an open position on this date is left open instead of squared off. */
  liveDate?: string;
}

export function simulate(symbol: string, daily: Candle[], m15: Candle[], cfg: StrategyConfig, opts: SimOptions = {}): AlgoTrade[] {
  const contextFor = contextLookup(daily);
  const byDay = new Map<string, Candle[]>();
  for (const c of [...m15].sort((a, b) => a.time.localeCompare(b.time))) {
    const d = istDate(c.time);
    (byDay.get(d) ?? byDay.set(d, []).get(d)!).push(c);
  }
  const trades: AlgoTrade[] = [];

  for (const [date, candles] of byDay) {
    const c0 = contextFor(date);
    if (!c0) continue;

    const longOk =
      cfg.direction !== "short" &&
      (!cfg.useWeeklyBias || c0.weeklyBias === "bull") &&
      (!cfg.useDailyBias || c0.dailyBias === "bull");
    const shortOk =
      cfg.direction !== "long" &&
      (!cfg.useWeeklyBias || c0.weeklyBias === "bear") &&
      (!cfg.useDailyBias || c0.dailyBias === "bear");

    let open: AlgoTrade | null = null;
    let count = 0;

    for (let j = 0; j < candles.length; j++) {
      const c = candles[j];
      const t = istTime(c.time);

      if (open) {
        const long = open.direction === "LONG";
        const stopHit = long ? c.low <= open.stop : c.high >= open.stop;
        const targetHit = long ? c.high >= open.target : c.low <= open.target;
        if (stopHit) {
          // Gap through the stop fills at the open; assume stop before target if both touched.
          const gapped = long ? c.open < open.stop : c.open > open.stop;
          close(open, c.time, gapped ? c.open : open.stop, "stop");
        } else if (targetHit) {
          const gapped = long ? c.open > open.target : c.open < open.target;
          close(open, c.time, gapped ? c.open : open.target, "target");
        } else if (t >= cfg.squareOff) {
          close(open, c.time, c.close, "square_off");
        }
        if (open.exitReason) {
          trades.push(open);
          open = null;
        }
        continue;
      }

      if (count >= cfg.maxTradesPerDay || t < cfg.entryFrom || t > cfg.entryTo) continue;

      let signal: { dir: "LONG" | "SHORT"; stop: number; text: string } | null = null;
      if (cfg.entry === "pdhl_breakout") {
        const prevClose = j > 0 ? candles[j - 1].close : c.open;
        if (longOk && prevClose <= c0.pdh && c.close > c0.pdh) {
          signal = { dir: "LONG", stop: c.low, text: `15m close above PDH ${fmt(c0.pdh)}` };
        } else if (shortOk && prevClose >= c0.pdl && c.close < c0.pdl) {
          signal = { dir: "SHORT", stop: c.high, text: `15m close below PDL ${fmt(c0.pdl)}` };
        }
      } else if (cfg.entry === "pdhl_trap") {
        const prevClose = j > 0 ? candles[j - 1].close : c.open;
        const sofar = candles.slice(0, j + 1);
        const recent = candles.slice(Math.max(0, j - 2), j + 1);
        const dayLow = Math.min(...sofar.map((x) => x.low));
        const dayHigh = Math.max(...sofar.map((x) => x.high));
        if (longOk && dayLow < c0.pdl && c.close > c0.pdl && c.close > c.open && (prevClose <= c0.pdl || c.low < c0.pdl)) {
          signal = { dir: "LONG", stop: Math.min(...recent.map((x) => x.low)), text: `Failed breakdown: swept PDL ${fmt(c0.pdl)} to ${fmt(dayLow)}, closed back above` };
        } else if (shortOk && dayHigh > c0.pdh && c.close < c0.pdh && c.close < c.open && (prevClose >= c0.pdh || c.high > c0.pdh)) {
          signal = { dir: "SHORT", stop: Math.max(...recent.map((x) => x.high)), text: `Failed breakout: swept PDH ${fmt(c0.pdh)} to ${fmt(dayHigh)}, closed back below` };
        }
      } else if (cfg.entry === "orb") {
        const range = candles.filter((x) => istTime(x.time) < ORB_END);
        if (range.length && j >= range.length && t <= ORB_UNTIL) {
          const orh = Math.max(...range.map((x) => x.high));
          const orl = Math.min(...range.map((x) => x.low));
          const mid = (orh + orl) / 2;
          const prevClose = candles[j - 1].close;
          const gap = candles[0].open > c0.pdh ? "Gap-up day: " : candles[0].open < c0.pdl ? "Gap-down day: " : "";
          if (longOk && prevClose <= orh && c.close > orh && c.close > c.open) {
            signal = { dir: "LONG", stop: Math.min(c.low, mid), text: `${gap}opening range break above ${fmt(orh)}` };
          } else if (shortOk && prevClose >= orl && c.close < orl && c.close < c.open) {
            signal = { dir: "SHORT", stop: Math.max(c.high, mid), text: `${gap}opening range break below ${fmt(orl)}` };
          }
        }
      } else if (j >= 2) {
        const mother = candles[j - 2];
        const inside = candles[j - 1];
        if (inside.high <= mother.high && inside.low >= mother.low) {
          if (longOk && c.close > mother.high) {
            signal = { dir: "LONG", stop: Math.min(inside.low, c.low), text: `Inside-bar breakout above ${fmt(mother.high)}` };
          } else if (shortOk && c.close < mother.low) {
            signal = { dir: "SHORT", stop: Math.max(inside.high, c.high), text: `Inside-bar breakdown below ${fmt(mother.low)}` };
          }
        }
      }
      if (!signal) continue;

      const entry = c.close;
      const long = signal.dir === "LONG";
      const stop = cfg.stop === "percent" ? entry * (1 + ((long ? -1 : 1) * cfg.stopPct) / 100) : signal.stop;
      const risk = Math.abs(entry - stop);
      if (risk <= entry * 0.0005) continue; // stop too tight to size sensibly
      const quantity = Math.floor(cfg.riskPerTrade / risk);
      if (quantity < 1) continue;

      open = {
        symbol,
        date,
        direction: signal.dir,
        quantity,
        entryTime: c.time,
        entryPrice: entry,
        stop: round(stop),
        target: round(long ? entry + risk * cfg.targetR : entry - risk * cfg.targetR),
        signal: signal.text,
        weeklyBias: c0.weeklyBias,
        dailyBias: c0.dailyBias,
        pnl: null,
      };
      count++;
    }

    if (open) {
      if (date === opts.liveDate) open.exitReason = "open";
      else {
        const last = candles[candles.length - 1];
        close(open, last.time, last.close, "square_off");
      }
      trades.push(open);
    }
  }
  return trades;
}

function close(t: AlgoTrade, time: string, price: number, reason: NonNullable<AlgoTrade["exitReason"]>) {
  t.exitTime = time;
  t.exitPrice = round(price);
  t.exitReason = reason;
  t.pnl = round((t.direction === "LONG" ? price - t.entryPrice : t.entryPrice - price) * t.quantity);
}

/** The opening range is the candles before 09:30; its breaks count until 11:30. */
const ORB_END = "09:30";
const ORB_UNTIL = "11:30";
const round = (n: number) => Math.round(n * 100) / 100;
const fmt = (n: number) => n.toFixed(2);

/** Closed algo trades as buy/sell fills, so the regular P&L analytics (with charges) can score them. */
export function toFills(trades: AlgoTrade[], exchange = "NSE"): Trade[] {
  const fills: Trade[] = [];
  trades.forEach((t, i) => {
    if (t.exitReason === "open" || t.exitPrice === undefined || !t.exitTime) return;
    const base = { orderId: `algo-${i}`, symbol: t.symbol, exchange, segment: "EQ" as const, quantity: t.quantity, source: "upload" as const };
    fills.push({ ...base, tradeId: `algo-${i}-in`, side: t.direction === "LONG" ? "BUY" : "SELL", price: t.entryPrice, time: t.entryTime });
    fills.push({ ...base, tradeId: `algo-${i}-out`, side: t.direction === "LONG" ? "SELL" : "BUY", price: t.exitPrice, time: t.exitTime });
  });
  return fills;
}
