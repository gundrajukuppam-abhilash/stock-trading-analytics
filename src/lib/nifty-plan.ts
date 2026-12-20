/**
 * Replays a session candle by candle the way the trade card would have run it live: one option buy at a
 * time (CE on a bullish setup, PE on a bearish one), taken at the close of a candle that completes a setup on any channel, held to its stop,
 * target or the 15:15 candle, with at most 2 trades and a daily loss limit.
 */
import { type Bar15, type ChannelFinder, type Frame, NIFTY_15M, readSignals, type SetupName } from "./nifty-channels";
import { contextLookup } from "./strategy";
import { type CallPlan, NIFTY_OPTIONS, type OptionSpec, planCall, type TraderSettings } from "./nifty-options";

export const LONG_SETUPS: SetupName[] = ["MIDDLE BREAK UP", "BOTTOM REJECTION"];
/** Bearish setups, traded by buying a put. */
export const PUT_SETUPS: SetupName[] = ["MIDDLE BREAK DOWN", "TOP REJECTION"];
export const PLAN_SETUPS: SetupName[] = [...LONG_SETUPS, ...PUT_SETUPS];
export const MAX_TRADES = 2;
/** Optional cap on targets in multiples of risk. Infinity: the target is the setup's own channel line. */
export const MAX_TARGET_R = Infinity;
/** A call is shown or taken only when its line-based reward is more than this many times its risk (R:R above 1:1). */
export const MIN_REWARD_RISK = 1;

export type Side = "up" | "down";

/** Target `reward` points away, capped at MAX_TARGET_R × risk. */
export function capTarget(side: Side, entry: number, risk: number, reward: number): { target: number; reward: number } {
  const r = Math.min(reward, MAX_TARGET_R * risk);
  return { target: entry + (side === "up" ? r : -r), reward: r };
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
  target: number;
  plan: CallPlan | null;
  exitIndex?: number;
  exitPrice?: number;
  result?: "target" | "stop" | "day end";
  /** Index points gained (negative for a loss). */
  points?: number;
  /** Approximate rupees at the planned size: points × delta × lot size × lots. */
  rupees?: number;
}

export interface DayPlan {
  day: string;
  trades: PlannedTrade[];
  /** The trade still running at the last candle given, if any. */
  open: PlannedTrade | null;
  /** Why no new trade can be taken today, if so. */
  blocked: string | null;
}

const rupeesFor = (t: PlannedTrade, points: number, lotSize: number) => (t.plan ? points * t.plan.delta * lotSize * t.plan.lots : 0);

/**
 * Plays session `day` from its first candle to `last` (inclusive). Channels are redrawn at every candle
 * from earlier candles only, so this is what the live card would have said at each close.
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
  side: Side | null = null,
): DayPlan {
  const trades: PlannedTrade[] = [];
  let open: PlannedTrade | null = null;
  let start = last;
  while (start > 0 && bars[start - 1].day === day) start--;
  const settle = (t: PlannedTrade, j: number, price: number, result: PlannedTrade["result"]) => {
    t.exitIndex = j;
    t.exitPrice = price;
    t.result = result;
    t.points = (price - t.entry) * (t.side === "up" ? 1 : -1);
    t.rupees = rupeesFor(t, t.points, s.lotSize);
  };
  /** Net rupees lost on closed trades today (negative when ahead). */
  const lossSoFar = () => -trades.reduce((a, t) => a + (t.rupees ?? 0), 0);

  for (let i = start; i <= last; i++) {
    const b = bars[i];
    if (open && i > open.entryIndex) {
      // A gap through a level fills at the open, not at the level.
      const up = open.side === "up";
      if (up ? b.low <= open.stop : b.high >= open.stop) settle(open, i, up ? Math.min(open.stop, b.open) : Math.max(open.stop, b.open), "stop");
      else if (up ? b.high >= open.target : b.low <= open.target) settle(open, i, up ? Math.max(open.target, b.open) : Math.min(open.target, b.open), "target");
      else if (b.time === f.last) settle(open, i, b.close, "day end");
      if (open.result) open = null;
    }
    if (open || trades.length >= MAX_TRADES || lossSoFar() >= s.dailyLoss || i < 1) continue;
    for (const src of sources) {
      const ch = src.find(bars, i + 1);
      if (!ch) continue;
      const sig = readSignals(bars, i, ch, f).find((x) => x.tradable && PLAN_SETUPS.includes(x.name) && (!side || x.side === side) && x.reward > MIN_REWARD_RISK * x.risk);
      if (!sig) continue;
      const { target, reward } = capTarget(sig.side, sig.entry, sig.risk, sig.reward);
      const plan = planCall(s, sig.entry, b.day, b.time, vix, sig.risk, reward, opt, sig.side === "up" ? "CE" : "PE");
      if (!plan || plan.lots === 0) continue;
      open = { channel: src.key, name: sig.name, side: sig.side, entryIndex: i, entry: sig.entry, stop: sig.stop, target, plan };
      trades.push(open);
      break;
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
  trend: ((day: string) => Side | null) | null = null,
): DayPlan[] {
  const out: DayPlan[] = [];
  for (let i = from; i <= last; i++) {
    const endOfDay = i === last || bars[i + 1].day !== bars[i].day;
    if (endOfDay) out.push(playDay(bars, bars[i].day, i, sources, s, vix, f, opt, trend?.(bars[i].day) ?? null));
  }
  return out;
}
