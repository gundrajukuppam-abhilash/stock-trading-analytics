/**
 * After the close: tomorrow's option-buying plan for three openings — gap up, flat and gap down — using the
 * channel lines projected into the next session and the same setups: CE on a middle-line break up or bottom
 * rejection, PE on a middle-line break down or top rejection. Levels are where a trigger would happen, not a forecast of where Nifty goes.
 */
import { type Bar15, type Channel, candleOf, type Frame, lineAt, MAX_RISK, MIN_RISK, NIFTY_15M, px, type SetupName, type SetupRecord, touchFor } from "./nifty-channels";
import type { GradeResult } from "./signal-grade";
import { avgDailyRange, type DayRange, MIN_REWARD_RISK, type Side, targets } from "./nifty-plan";
import { buyerBlock, type CallPlan, NIFTY_OPTIONS, type OptionRight, type OptionSpec, planCall, type TraderSettings } from "./nifty-options";
import { nextTradingDay } from "./market-hours";

export type GapKind = "up" | "flat" | "down";
export const GAP_THRESHOLD = 0.002;

export interface GapStats {
  sessions: number;
  /** Share of sessions and the median gap (as a fraction) for each kind. */
  up: { share: number; typical: number };
  flat: { share: number };
  down: { share: number; typical: number };
}

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Opening gaps: each session's first open against the previous session's last close. */
export function gapStats(bars: Bar15[], threshold = GAP_THRESHOLD): GapStats {
  const gaps: number[] = [];
  for (let i = 1; i < bars.length; i++) if (bars[i].day !== bars[i - 1].day) gaps.push(bars[i].open / bars[i - 1].close - 1);
  const ups = gaps.filter((g) => g > threshold);
  const downs = gaps.filter((g) => g < -threshold);
  const n = Math.max(1, gaps.length);
  return {
    sessions: gaps.length,
    up: { share: ups.length / n, typical: ups.length ? median(ups) : threshold * 2 },
    flat: { share: (gaps.length - ups.length - downs.length) / n },
    down: { share: downs.length / n, typical: downs.length ? median(downs) : -threshold * 2 },
  };
}

/** The next trading session after `day`: weekends and known NSE holidays are skipped. */
export const nextSession = nextTradingDay;

export interface ChannelInput {
  key: string;
  label: string;
  ch: Channel;
}

export interface ScenarioTrade {
  channel: string;
  label: string;
  /** up: buy a CE; down: buy a PE. */
  side: "up" | "down";
  setup: SetupName;
  /** What has to happen on a 15-minute close. */
  trigger: string;
  /** Points price must travel from the open before it can trigger (0 if it can trigger straight away). */
  distance: number;
  entry: number;
  stop: number;
  /** First target: the nearest line at least 1R away, else halfway to T2. */
  t1: number;
  /** Final target (T2): the setup's channel line, within the average daily range. */
  target: number;
  risk: number;
  reward: number;
  plan: CallPlan | null;
  record?: SetupRecord;
  /** A/B/C grade, filled in by the page. */
  grade?: GradeResult | null;
  /** One-line reason, filled in by the page. */
  why?: string;
}

export interface Scenario {
  kind: GapKind;
  open: number;
  share: number;
  /** Where the open sits against each channel. */
  notes: string[];
  best: ScenarioTrade | null;
  others: ScenarioTrade[];
  /** The best CE and the best PE from this open, favoured side first: either can trigger. */
  calls: ScenarioTrade[];
  /** Flat day: a CE above and a PE below, whichever triggers first. */
  twoSided?: boolean;
}

export { MIN_REWARD_RISK } from "./nifty-plan";
/** Points a breakout candle typically closes beyond the line, and a stop's room below it. */
const BREAK_PTS = 10;
const STOP_PTS = 25;

const r0 = px;
export const rightOf = (side: "up" | "down"): OptionRight => (side === "up" ? "CE" : "PE");

/**
 * Candidate setups (CE and PE) for an opening price against one channel, valued at the 09:30 candle of the next
 * session (index `x`). Stops and entries are typical values for the rules, so they're approximate.
 */
function candidates(c: ChannelInput, open: number, x: number, f: Frame): { trades: Omit<ScenarioTrade, "plan" | "record" | "t1">[]; note: string } {
  const { low, up, mid } = lineAt(c.ch, x);
  const p = (v: number) => v * f.scale;
  const TOUCH = touchFor(f);
  const BREAK_BUFFER = p(BREAK_PTS);
  const STOP_ROOM = p(STOP_PTS);
  const far = p(30);
  const where =
    open > up + far
      ? `opens above the ${c.label} channel (${r0(up)}) — no setup; don't chase`
      : open < low - far
        ? `opens below the ${c.label} channel (${r0(low)}) — it would be broken; wait for a new one`
        : `opens in the ${open > mid ? "upper" : "lower"} half of the ${c.label} channel (${r0(low)}–${r0(up)})`;
  if (open > up + far || open < low - far) return { trades: [], note: where };
  const trades: Omit<ScenarioTrade, "plan" | "record" | "t1">[] = [];

  // Middle-line break up: price has to be below the middle first, then close a green candle above it.
  {
    const entry = mid + TOUCH / 2 + BREAK_BUFFER / 2;
    const stop = mid - STOP_ROOM;
    const risk = Math.max(entry - stop, p(MIN_RISK));
    trades.push({
      channel: c.key,
      label: c.label,
      side: "up",
      setup: "MIDDLE BREAK UP",
      trigger:
        open < mid
          ? `A green ${f.label} candle closes above ${r0(mid + TOUCH / 2)} (${c.label} middle ${r0(mid)})`
          : `Price first dips below ${r0(mid)}, then a green candle closes back above ${r0(mid + TOUCH / 2)}`,
      distance: open < mid ? mid - open : open - mid,
      entry,
      stop: entry - risk,
      target: up,
      risk,
      reward: up - entry,
    });
  }
  // Bottom rejection: price dips to the bottom line and a green candle closes above it.
  {
    const entry = low + TOUCH;
    const risk = Math.max(entry - (low - p(5) - BREAK_BUFFER), p(MIN_RISK));
    trades.push({
      channel: c.key,
      label: c.label,
      side: "up",
      setup: "BOTTOM REJECTION",
      trigger: `Price dips to ${r0(low + TOUCH)} or lower, then a green candle closes above ${r0(low)} (${c.label} bottom)`,
      distance: Math.max(0, open - (low + TOUCH)),
      entry,
      stop: entry - risk,
      target: mid,
      risk,
      reward: mid - entry,
    });
  }
  // Middle-line break down (PE): price has to be above the middle first, then close a red candle below it.
  {
    const entry = mid - TOUCH / 2 - BREAK_BUFFER / 2;
    const risk = Math.max(mid + STOP_ROOM - entry, p(MIN_RISK));
    trades.push({
      channel: c.key,
      label: c.label,
      side: "down",
      setup: "MIDDLE BREAK DOWN",
      trigger:
        open > mid
          ? `A red ${f.label} candle closes below ${r0(mid - TOUCH / 2)} (${c.label} middle ${r0(mid)})`
          : `Price first rises above ${r0(mid)}, then a red candle closes back below ${r0(mid - TOUCH / 2)}`,
      distance: Math.abs(open - mid),
      entry,
      stop: entry + risk,
      target: low,
      risk,
      reward: entry - low,
    });
  }
  // Top rejection (PE): price rises to the top line and a red candle closes below it.
  {
    const entry = up - TOUCH;
    const risk = Math.max(up + p(5) + BREAK_BUFFER - entry, p(MIN_RISK));
    trades.push({
      channel: c.key,
      label: c.label,
      side: "down",
      setup: "TOP REJECTION",
      trigger: `Price rises to ${r0(up - TOUCH)} or higher, then a red candle closes below ${r0(up)} (${c.label} top)`,
      distance: Math.max(0, up - TOUCH - open),
      entry,
      stop: entry + risk,
      target: mid,
      risk,
      reward: entry - mid,
    });
  }
  return { trades: trades.filter((t) => t.reward > 0 && t.risk <= p(MAX_RISK)), note: where };
}

/**
 * The best option buy from a price: for every channel, the CE and PE setups valued at candle `x`; the
 * pick is the trigger nearest the price among trades paying at least 1.5× their risk, ties to the better
 * reward-to-risk. `time` is when it would be taken (for the premium estimate).
 */
export function bestTrade(
  channels: ChannelInput[],
  price: number,
  x: number,
  day: string,
  time: string,
  s: TraderSettings,
  vix: number | null,
  records: Partial<Record<string, SetupRecord[]>> | null,
  f: Frame = NIFTY_15M,
  /** null: no option sizing (daily / weekly holds), price levels only. */
  opt: OptionSpec | null = NIFTY_OPTIONS,
  /** The side price action favours; null takes either. */
  side: Side | null = null,
  /** The session's range so far and the average daily range, which bounds T2. */
  range: DayRange | null = null,
): { best: ScenarioTrade | null; others: ScenarioTrade[]; notes: string[] } {
  const notes: string[] = [];
  const all: ScenarioTrade[] = [];
  const lines = channels.flatMap((c) => Object.values(lineAt(c.ch, x)));
  for (const c of channels) {
    const { trades, note } = candidates(c, price, x, f);
    notes.push(note);
    for (const t0 of trades) {
      if (side && t0.side !== side) continue;
      const tg = targets(t0.side, t0.entry, t0.risk, t0.target, range, lines);
      const t = { ...t0, t1: tg.t1, target: tg.t2, reward: tg.reward };
      const dir = t.side === "up" ? 1 : -1;
      all.push({
        ...t,
        plan: opt ? planCall(s, t.entry, day, time, vix, t.risk, t.reward, opt, rightOf(t.side), (t.t1 - t.entry) * dir) : null,
        record: records?.[t.channel]?.find((r) => r.name === t.setup),
      });
    }
  }
  // Option-buyer checks: skip a call that time decay would eat before T1, or one too late in the contract.
  const paying = all.filter((t) => t.reward > MIN_REWARD_RISK * t.risk && !(t.plan && buyerBlock(t.plan, t.entry, Math.abs(t.t1 - t.entry), day, time, vix)));
  // Prefer trades a lot of which fits the limits; if none does, still show the levels (the plan says why it doesn't fit).
  const fits = paying.filter((t) => !t.plan || t.plan.lots > 0);
  const good = fits.length || !opt || !paying.some((t) => t.plan) ? fits : paying;
  good.sort((a, b) => a.distance - b.distance || b.reward / b.risk - a.reward / a.risk);
  return { best: good[0] ?? null, others: good.slice(1, 3), notes };
}

/** @deprecated use bestTrade (it now covers PE too). */
export const bestLongTrade = bestTrade;

/**
 * The best CE and the best PE from a price, each its side's nearest trigger. The side price action favours
 * comes first; the other is shown too, since either can trigger.
 */
export function bothCalls(
  channels: ChannelInput[],
  price: number,
  x: number,
  day: string,
  time: string,
  s: TraderSettings,
  vix: number | null,
  records: Partial<Record<string, SetupRecord[]>> | null,
  f: Frame = NIFTY_15M,
  opt: OptionSpec | null = NIFTY_OPTIONS,
  favoured: Side | null = null,
  range: DayRange | null = null,
): ScenarioTrade[] {
  const pick = (side: Side) => bestTrade(channels, price, x, day, time, s, vix, records, f, opt, side, range).best;
  const out = [pick("up"), pick("down")].filter((t): t is ScenarioTrade => t !== null);
  if (!favoured) return out.sort((a, b) => a.distance - b.distance);
  return favoured === "down" ? out.reverse() : out;
}

/**
 * Tomorrow's three scenarios: one call per opening (gap up, flat, gap down), on the side price action
 * favours (CE or PE, not both); with no lean, the nearest trigger of either side.
 */
export function tomorrowPlan(
  bars: Bar15[],
  channels: ChannelInput[],
  stats: GapStats,
  s: TraderSettings,
  vix: number | null,
  records: Partial<Record<string, SetupRecord[]>> | null,
  f: Frame = NIFTY_15M,
  opt: OptionSpec = NIFTY_OPTIONS,
  /** "none": a flat day, a two-sided plan (CE if it breaks up, PE if it breaks down). */
  side: Side | null | "none" = null,
): { day: string; scenarios: Scenario[] } {
  const last = bars[bars.length - 1];
  const day = nextSession(last.day);
  // Setups are only taken from the trading window's first candle (09:30, the second 15-minute candle).
  const x = bars.length + candleOf(f, f.tradeFrom);
  const opens: [GapKind, number, number][] = [
    ["up", last.close * (1 + stats.up.typical), stats.up.share],
    ["flat", last.close, stats.flat.share],
    ["down", last.close * (1 + stats.down.typical), stats.down.share],
  ];
  const adr = f.intraday ? avgDailyRange(bars, day) : null;
  const scenarios = opens.map(([kind, open, share]) => {
    const sz = { ...s, premiumOverride: null };
    const r = bestTrade(channels, open, x, day, f.tradeFrom, sz, vix, records, f, opt, side === "none" ? null : side, { low: open, high: open, adr });
    // A flat day has no lean, so it gets a two-sided plan: the best CE (if price breaks up) and the best PE (if down).
    if (side === "none") {
      const up = bestTrade(channels, open, x, day, f.tradeFrom, sz, vix, records, f, opt, "up", { low: open, high: open, adr }).best;
      const dn = bestTrade(channels, open, x, day, f.tradeFrom, sz, vix, records, f, opt, "down", { low: open, high: open, adr }).best;
      return { kind, open, share, notes: r.notes, best: null, others: [], calls: [up, dn].filter((t): t is ScenarioTrade => !!t), twoSided: true };
    }
    return { kind, open, share, ...r, calls: r.best ? [r.best] : [] };
  });
  return { day, scenarios };
}
