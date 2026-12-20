/**
 * Replays a session candle by candle the way the trade card would have run it live: one option buy at a
 * time (CE on a bullish setup, PE on a bearish one), taken at the close of a candle that completes a setup on any channel, held to its stop,
 * target or the 15:15 candle, with at most 2 trades and a daily loss limit.
 */
import { estimateCharges } from "./charges";
import { type Bar15, type ChannelFinder, type Frame, lineAt, NIFTY_15M, readSignals, type SetupName } from "./nifty-channels";
import { contextLookup } from "./strategy";
import { buyerBlock, type CallPlan, NIFTY_OPTIONS, type OptionSpec, optionPrice, planCall, type TraderSettings, yearsTo } from "./nifty-options";
import { levelLines, dayLevels, levelSignals } from "./day-levels";

export const LONG_SETUPS: SetupName[] = ["MIDDLE BREAK UP", "BOTTOM REJECTION", "PDL TRAP", "OR BREAK UP"];
/** Bearish setups, traded by buying a put. */
export const PUT_SETUPS: SetupName[] = ["MIDDLE BREAK DOWN", "TOP REJECTION", "PDH TRAP", "OR BREAK DOWN"];
/** Channel key for trades on the day's own levels (yesterday's high/low, opening range). */
export const LEVELS_KEY = "levels";
export const PLAN_SETUPS: SetupName[] = [...LONG_SETUPS, ...PUT_SETUPS];
export const MAX_TRADES = 2;
/** Sessions averaged for the daily range that caps targets. */
export const RANGE_DAYS = 10;
/** A call is shown or taken only when its line-based reward is more than this many times its risk (R:R above 1:1). */
export const MIN_REWARD_RISK = 1;

export type Side = "up" | "down";
/** The side a session takes: CE ("up"), PE ("down"), either (null), or no trades on a flat day ("none"). */
export type DaySide = Side | null | "none";

/** Average high–low range of the `n` sessions before `day`, in points; null with fewer than 3 sessions. */
export function avgDailyRange(bars: Bar15[], day: string, n = RANGE_DAYS): number | null {
  const by = new Map<string, { high: number; low: number }>();
  for (const b of bars) {
    if (b.day >= day) continue;
    const d = by.get(b.day);
    if (!d) by.set(b.day, { high: b.high, low: b.low });
    else {
      d.high = Math.max(d.high, b.high);
      d.low = Math.min(d.low, b.low);
    }
  }
  const ranges = [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(-n).map(([, d]) => d.high - d.low);
  return ranges.length >= 3 ? ranges.reduce((a, b) => a + b, 0) / ranges.length : null;
}

/** The session so far: its low and high, and the average daily range that bounds how far it usually goes. */
export interface DayRange {
  low: number;
  high: number;
  adr: number | null;
}

/**
 * T1 and T2 for a setup. T2 is the setup's own channel line, but no further than a typical day allows: at
 * most half the average daily range from the entry, and for a CE within one daily range of the session's
 * low (a PE: of its high). T1 is the nearest line of any channel at least 1R away and short of T2, else halfway.
 */
export function targets(side: Side, entry: number, risk: number, line: number, range: DayRange | null, lines: number[]): { t1: number; t2: number; reward: number } {
  const dir = side === "up" ? 1 : -1;
  let t2 = line;
  if (range?.adr) {
    const cap = side === "up" ? Math.min(range.low + range.adr, entry + range.adr / 2) : Math.max(range.high - range.adr, entry - range.adr / 2);
    t2 = side === "up" ? Math.min(t2, cap) : Math.max(t2, cap);
  }
  const reward = (t2 - entry) * dir;
  const near = lines.map((l) => (l - entry) * dir).filter((d) => d >= risk && d < reward - 1e-9);
  const d1 = near.length ? Math.min(...near) : reward / 2;
  return { t1: entry + dir * d1, t2, reward };
}

/**
 * Which side price action favours for a session, from the Algo strategy's break-of-structure bias on the
 * candles before it: the daily bias, or the weekly one when the daily is neutral. up → CE, down → PE,
 * null → no lean (either side can trigger).
 */
export function trendSide(bars: Bar15[]): (day: string) => Side | null {
  const byDay = new Map<string, { time: string; open: number; high: number; low: number; close: number; volume: number }>();
  for (const b of bars) {
    const d = byDay.get(b.day);
    if (!d) byDay.set(b.day, { time: `${b.day}T03:45:00.000Z`, open: b.open, high: b.high, low: b.low, close: b.close, volume: 0 });
    else {
      d.high = Math.max(d.high, b.high);
      d.low = Math.min(d.low, b.low);
      d.close = b.close;
    }
  }
  const ctx = contextLookup([...byDay.values()]);
  return (day) => {
    const c = ctx(day);
    const b = !c ? "neutral" : c.dailyBias !== "neutral" ? c.dailyBias : c.weeklyBias;
    return b === "bull" ? "up" : b === "bear" ? "down" : null;
  };
}

export interface ChannelSource {
  key: string;
  label: string;
  find: ChannelFinder;
}

export interface PlannedTrade {
  channel: string;
  name: SetupName;
  /** up: bought a CE; down: bought a PE. */
  side: Side;
  entryIndex: number;
  entry: number;
  stop: number;
  /** First target: part of the position is booked here and the stop moves to cost. */
  t1: number;
  /** Final target (T2). */
  target: number;
  plan: CallPlan | null;
  /** Set once T1 is hit: the candle the first part was booked on. */
  t1Index?: number;
  exitIndex?: number;
  exitPrice?: number;
  result?: "target" | "stop" | "cost" | "day end";
  /** Index points gained, averaged over the parts booked (negative for a loss). */
  points?: number;
  /** Rupees after Zerodha charges: option premium change × quantity, priced at each exit. */
  rupees?: number;
}

/** Lots booked at T1: half, rounded up (a single lot exits whole at T1). */
export const t1Lots = (lots: number) => Math.ceil(lots / 2);

export interface DayPlan {
  day: string;
  trades: PlannedTrade[];
  /** The trade still running at the last candle given, if any. */
  open: PlannedTrade | null;
  /** Why no new trade can be taken today, if so. */
  blocked: string | null;
}

/**
 * Plays session `day` from its first candle to `last` (inclusive). Channels are redrawn at every candle
 * from earlier candles only, so this is what the live card would have said at each close. Each trade books
 * half its lots at T1 (stop then moves to cost) and the rest at T2, the stop, or the 15:15 candle.
 */
export function playDay(
  bars: Bar15[],
  day: string,
  last: number,
  sources: ChannelSource[],
  s: TraderSettings,
  vix: number | null,
  f: Frame = NIFTY_15M,
  opt: OptionSpec = NIFTY_OPTIONS,
  /** The side price action favours today; null takes either. */
  side: DaySide = null,
): DayPlan {
  const trades: PlannedTrade[] = [];
  let open: PlannedTrade | null = null;
  let start = last;
  while (start > 0 && bars[start - 1].day === day) start--;
  const adr = f.intraday ? avgDailyRange(bars, day) : null;

  /** Option premium when the index is at `spot` during candle `j`: the model repriced, else delta. */
  const premiumAt = (t: PlannedTrade, spot: number, j: number) => {
    const p = t.plan!;
    const right = t.side === "up" ? "CE" : "PE";
    const move = (spot - t.entry) * (t.side === "up" ? 1 : -1);
    if (!vix || p.livePremium) return Math.max(0.05, p.premium + p.delta * move);
    const v = vix / 100;
    const then = optionPrice(right, t.entry, p.strike, yearsTo(p.expiry, day, bars[t.entryIndex].time), v).price;
    const now = optionPrice(right, spot, p.strike, yearsTo(p.expiry, day, bars[j].time), v).price;
    return Math.max(0.05, p.premium + now - then);
  };
  /** Rupees for `lots` lots bought at the plan's premium and sold at `exit`, after charges. */
  const leg = (t: PlannedTrade, lots: number, exit: number) => {
    if (lots <= 0) return 0;
    const qty = lots * s.lotSize;
    const buyValue = t.plan!.premium * qty;
    const sellValue = exit * qty;
    return sellValue - buyValue - estimateCharges({ instrument: "OPTION", intraday: true, segment: "FO", buyValue, sellValue });
  };
  const settle = (t: PlannedTrade, j: number, price: number, result: PlannedTrade["result"]) => {
    t.exitIndex = j;
    t.exitPrice = price;
    t.result = result;
    const dir = t.side === "up" ? 1 : -1;
    const lots = t.plan?.lots ?? 0;
    const first = t.t1Index !== undefined ? Math.min(lots, t1Lots(lots)) : 0;
    const restPts = (price - t.entry) * dir;
    const t1Pts = (t.t1 - t.entry) * dir;
    t.points = lots ? (first * t1Pts + (lots - first) * restPts) / lots : restPts;
    t.rupees = t.plan
      ? leg(t, first, first ? premiumAt(t, t.t1, t.t1Index!) : 0) + leg(t, lots - first, premiumAt(t, price, j))
      : 0;
  };
  /** Net rupees lost on closed trades today (negative when ahead). */
  const lossSoFar = () => -trades.reduce((a, t) => a + (t.rupees ?? 0), 0);
  let low = Infinity;
  let high = -Infinity;

  for (let i = start; i <= last; i++) {
    const b = bars[i];
    if (open && i > open.entryIndex) {
      // A gap through a level fills at the open, not at the level.
      const up = open.side === "up";
      const hit = (lvl: number) => (up ? b.high >= lvl : b.low <= lvl);
      const fill = (lvl: number, against: boolean) => (up === against ? Math.min(lvl, b.open) : Math.max(lvl, b.open));
      const stopHit = up ? b.low <= open.stop : b.high >= open.stop;
      if (stopHit) settle(open, i, fill(open.stop, true), open.t1Index !== undefined ? "cost" : "stop");
      else {
        if (open.t1Index === undefined && hit(open.t1)) {
          open.t1Index = i;
          open.stop = open.entry;
          // A single lot is booked whole at T1.
          if (open.plan && t1Lots(open.plan.lots) >= open.plan.lots) settle(open, i, open.t1, "target");
        }
        if (!open.result && hit(open.target)) settle(open, i, fill(open.target, false), "target");
        else if (!open.result && b.time === f.last) settle(open, i, b.close, "day end");
      }
      if (open.result) open = null;
    }
    low = Math.min(low, b.low);
    high = Math.max(high, b.high);
    if (open || side === "none" || trades.length >= MAX_TRADES || lossSoFar() >= s.dailyLoss || i < 1) continue;
    const chs = sources.map((src) => ({ src, ch: src.find(bars, i + 1) }));
    const L = f.intraday ? dayLevels(bars, i) : null;
    const lines = [...chs.flatMap(({ ch }) => (ch ? Object.values(lineAt(ch, i)) : [])), ...(L ? levelLines(L) : [])];
    // Channel setups first, then the day's own levels.
    const groups = [
      ...chs.filter(({ ch }) => ch).map(({ src, ch }) => ({ key: src.key, sigs: readSignals(bars, i, ch!, f) })),
      { key: LEVELS_KEY, sigs: levelSignals(bars, i, f) },
    ];
    for (const { key, sigs } of groups) {
      for (const sig of sigs) {
        if (!sig.tradable || !PLAN_SETUPS.includes(sig.name) || (side && sig.side !== side)) continue;
        const tg = targets(sig.side, sig.entry, sig.risk, sig.target, { low, high, adr }, lines);
        if (!(tg.reward > MIN_REWARD_RISK * sig.risk)) continue;
        const dir = sig.side === "up" ? 1 : -1;
        const plan = planCall(s, sig.entry, b.day, b.time, vix, sig.risk, tg.reward, opt, sig.side === "up" ? "CE" : "PE", (tg.t1 - sig.entry) * dir);
        if (!plan || plan.lots === 0) continue;
        if (buyerBlock(plan, sig.entry, (tg.t1 - sig.entry) * dir, b.day, b.time, vix)) continue;
        open = { channel: key, name: sig.name, side: sig.side, entryIndex: i, entry: sig.entry, stop: sig.stop, t1: tg.t1, target: tg.t2, plan };
        trades.push(open);
        break;
      }
      if (open) break;
    }
  }
  const loss = lossSoFar();
  const blocked = loss >= s.dailyLoss ? `Daily loss limit reached (≈ ₹${Math.round(loss).toLocaleString("en-IN")})` : trades.length >= MAX_TRADES && !open ? `${MAX_TRADES} trades taken today` : null;
  return { day, trades, open, blocked };
}

/** Plays every session that ends within bars[from..last]. */
export function playSessions(
  bars: Bar15[],
  from: number,
  last: number,
  sources: ChannelSource[],
  s: TraderSettings,
  vix: number | null,
  f: Frame = NIFTY_15M,
  opt: OptionSpec = NIFTY_OPTIONS,
  trend: ((day: string) => DaySide) | null = null,
): DayPlan[] {
  const out: DayPlan[] = [];
  for (let i = from; i <= last; i++) {
    const endOfDay = i === last || bars[i + 1].day !== bars[i].day;
    if (endOfDay) out.push(playDay(bars, bars[i].day, i, sources, s, vix, f, opt, trend?.(bars[i].day) ?? null));
  }
  return out;
}
