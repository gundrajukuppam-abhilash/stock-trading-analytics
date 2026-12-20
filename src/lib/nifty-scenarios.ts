/**
 * After the close: tomorrow's long-call plan for three openings — gap up, flat and gap down — using the
 * channel lines projected into the next session and the same two long setups (middle-line break up,
 * bottom rejection). Levels are where a trigger would happen, not a forecast of where Nifty goes.
 */
import { type Bar15, type Channel, lineAt, type SetupName, type SetupRecord, TOUCH } from "./nifty-channels";
import { type CallPlan, planCall, type TraderSettings } from "./nifty-options";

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

/** The next weekday after `day` (exchange holidays aren't known here). */
export function nextSession(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  do d.setUTCDate(d.getUTCDate() + 1);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return d.toISOString().slice(0, 10);
}

export interface ChannelInput {
  key: string;
  label: string;
  ch: Channel;
}

export interface ScenarioTrade {
  channel: string;
  label: string;
  setup: SetupName;
  /** What has to happen on a 15-minute close. */
  trigger: string;
  /** Points price must travel from the open before it can trigger (0 if it can trigger straight away). */
  distance: number;
  entry: number;
  stop: number;
  target: number;
  risk: number;
  reward: number;
  plan: CallPlan | null;
  record?: SetupRecord;
}

export interface Scenario {
  kind: GapKind;
  open: number;
  share: number;
  /** Where the open sits against each channel. */
  notes: string[];
  best: ScenarioTrade | null;
  others: ScenarioTrade[];
}

/** Reward must be at least this many times the risk for a trade to be picked. */
export const MIN_REWARD_RISK = 1.5;
/** Points a breakout candle typically closes beyond the line, and a stop's room below it. */
const BREAK_BUFFER = 10;
const STOP_ROOM = 25;

const r0 = (v: number) => Math.round(v).toLocaleString("en-IN");

/**
 * Candidate long setups for an opening price against one channel, valued at the 09:30 candle of the next
 * session (index `x`). Stops and entries are typical values for the rules, so they're approximate.
 */
function candidates(c: ChannelInput, open: number, x: number): { trades: Omit<ScenarioTrade, "plan" | "record">[]; note: string } {
  const { low, up, mid } = lineAt(c.ch, x);
  const where =
    open > up + 30
      ? `opens above the ${c.label} channel (${r0(up)}) — no long setup; don't chase`
      : open < low - 30
        ? `opens below the ${c.label} channel (${r0(low)}) — it would be broken; wait for a new one`
        : `opens in the ${open > mid ? "upper" : "lower"} half of the ${c.label} channel (${r0(low)}–${r0(up)})`;
  if (open > up + 30 || open < low - 30) return { trades: [], note: where };
  const trades: Omit<ScenarioTrade, "plan" | "record">[] = [];

  // Middle-line break up: price has to be below the middle first, then close a green candle above it.
  {
    const entry = mid + TOUCH / 2 + BREAK_BUFFER / 2;
    const stop = mid - STOP_ROOM;
    const risk = Math.max(entry - stop, 20);
    trades.push({
      channel: c.key,
      label: c.label,
      setup: "MIDDLE BREAK UP",
      trigger:
        open < mid
          ? `A green 15-min candle closes above ${r0(mid + TOUCH / 2)} (${c.label} middle ${r0(mid)})`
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
    const risk = Math.max(entry - (low - 5 - BREAK_BUFFER), 20);
    trades.push({
      channel: c.key,
      label: c.label,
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
  return { trades: trades.filter((t) => t.reward > 0 && t.risk <= 100), note: where };
}

/**
 * The better long trade from a price: for every channel, the two long setups valued at candle `x`; the
 * pick is the trigger nearest the price among trades paying at least 1.5× their risk, ties to the better
 * reward-to-risk. `time` is when it would be taken (for the premium estimate).
 */
export function bestLongTrade(
  channels: ChannelInput[],
  price: number,
  x: number,
  day: string,
  time: string,
  s: TraderSettings,
  vix: number | null,
  records: Partial<Record<string, SetupRecord[]>> | null,
): { best: ScenarioTrade | null; others: ScenarioTrade[]; notes: string[] } {
  const notes: string[] = [];
  const all: ScenarioTrade[] = [];
  for (const c of channels) {
    const { trades, note } = candidates(c, price, x);
    notes.push(note);
    for (const t of trades) {
      all.push({
        ...t,
        plan: planCall(s, t.entry, day, time, vix, t.risk, t.reward),
        record: records?.[t.channel]?.find((r) => r.name === t.setup),
      });
    }
  }
  const good = all.filter((t) => t.reward >= MIN_REWARD_RISK * t.risk && t.plan && t.plan.lots > 0);
  good.sort((a, b) => a.distance - b.distance || b.reward / b.risk - a.reward / a.risk);
  return { best: good[0] ?? null, others: good.slice(1, 3), notes };
}

/** Tomorrow's three scenarios: the better long trade from a gap-up, flat and gap-down open. */
export function tomorrowPlan(
  bars: Bar15[],
  channels: ChannelInput[],
  stats: GapStats,
  s: TraderSettings,
  vix: number | null,
  records: Partial<Record<string, SetupRecord[]>> | null,
): { day: string; scenarios: Scenario[] } {
  const last = bars[bars.length - 1];
  const day = nextSession(last.day);
  // Setups are only taken from 09:30, the session's second candle.
  const x = bars.length + 1;
  const opens: [GapKind, number, number][] = [
    ["up", last.close * (1 + stats.up.typical), stats.up.share],
    ["flat", last.close, stats.flat.share],
    ["down", last.close * (1 + stats.down.typical), stats.down.share],
  ];
  const scenarios = opens.map(([kind, open, share]) => ({
    kind,
    open,
    share,
    ...bestLongTrade(channels, open, x, day, "09:30", { ...s, premiumOverride: null }, vix, records),
  }));
  return { day, scenarios };
}
