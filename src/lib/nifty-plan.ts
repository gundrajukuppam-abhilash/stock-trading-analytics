/**
 * Replays a session candle by candle the way the trade card would have run it live: one option buy at a
 * time (CE on a bullish setup, PE on a bearish one), taken at the close of a candle that completes a setup on any channel, held to its stop,
 * target or the 15:15 candle, with at most 2 trades and a daily loss limit.
 */
import { type Bar15, type ChannelFinder, type Frame, NIFTY_15M, readSignals, type SetupName } from "./nifty-channels";
import { type CallPlan, NIFTY_OPTIONS, type OptionSpec, planCall, type TraderSettings } from "./nifty-options";

export const LONG_SETUPS: SetupName[] = ["MIDDLE BREAK UP", "BOTTOM REJECTION"];
/** Bearish setups, traded by buying a put. */
export const PUT_SETUPS: SetupName[] = ["MIDDLE BREAK DOWN", "TOP REJECTION"];
export const PLAN_SETUPS: SetupName[] = [...LONG_SETUPS, ...PUT_SETUPS];
export const MAX_TRADES = 2;

export interface ChannelSource {
  key: string;
  label: string;
  find: ChannelFinder;
}

export interface PlannedTrade {
  channel: string;
  name: SetupName;
  /** up: bought a CE; down: bought a PE. */
  side: "up" | "down";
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
      const sig = readSignals(bars, i, ch, f).find((x) => x.tradable && PLAN_SETUPS.includes(x.name));
      if (!sig) continue;
      const plan = planCall(s, sig.entry, b.day, b.time, vix, sig.risk, sig.reward, opt, sig.side === "up" ? "CE" : "PE");
      if (!plan || plan.lots === 0) continue;
      open = { channel: src.key, name: sig.name, side: sig.side, entryIndex: i, entry: sig.entry, stop: sig.stop, target: sig.target, plan };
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
): DayPlan[] {
  const out: DayPlan[] = [];
  for (let i = from; i <= last; i++) {
    const endOfDay = i === last || bars[i + 1].day !== bars[i].day;
    if (endOfDay) out.push(playDay(bars, bars[i].day, i, sources, s, vix, f, opt));
  }
  return out;
}
