/**
 * The day's lean — positive (buy CE), negative (buy PE) or flat (either) — from price action on
 * higher-timeframe parallel channels: on the 1-hour, daily and weekly charts, the broad rising and falling
 * channels and the inner (short) one. Each channel votes from its direction and where price sits in it:
 *  - rising channel: +1 (buy the dips); 0 near its top (into resistance); −1 once price closes below it
 *  - falling channel: −1; 0 near its bottom; +1 once price closes above it
 *  - sideways channel: +1 in its lower 30%, −1 in its upper 30%, 0 in the middle
 * Only candles completed before the session count, so the lean is fixed for the day.
 */
import { type Bar15, type Channel, fallingChannel, type Frame, type FrameId, intradayChannel, lineAt, risingChannel } from "./nifty-channels";
import type { DaySide } from "./nifty-plan";

export type Lean = "positive" | "negative" | "flat";
/** The vote total needed for a positive or negative day. */
export const LEAN_MIN = 2;

export interface ChannelVote {
  tf: FrameId;
  channel: "rising" | "falling" | "inner" | "today";
  /** ±1 per channel; today's trend counts ±2. */
  vote: -2 | -1 | 0 | 1 | 2;
  why: string;
}

export interface LeanRead {
  lean: Lean;
  score: number;
  votes: ChannelVote[];
}

export interface HigherFrame {
  tf: FrameId;
  bars: Bar15[];
  frame: Frame;
}

/** A channel's vote for a price measured at candle `at`. */
export function channelVote(ch: Channel, price: number, at: number): { vote: -1 | 0 | 1; why: string } {
  const { low, up } = lineAt(ch, at);
  const width = up - low;
  const f = (price - low) / width;
  // Direction: the kind it was drawn as (through swing lows or highs), else the slope over 10 candles against its width.
  const dir = ch.kind === "rising" || ch.kind === "falling" ? ch.kind : Math.abs(ch.m) * 10 < 0.05 * width ? "sideways" : ch.m > 0 ? "rising" : "falling";
  if (price > up) return dir === "falling" ? { vote: 1, why: "broke above falling channel" } : { vote: 1, why: `above ${dir} channel` };
  if (price < low) return dir === "rising" ? { vote: -1, why: "broke below rising channel" } : { vote: -1, why: `below ${dir} channel` };
  if (dir === "rising") return f > 0.8 ? { vote: 0, why: "near top of rising channel" } : { vote: 1, why: "inside rising channel" };
  if (dir === "falling") return f < 0.2 ? { vote: 0, why: "near bottom of falling channel" } : { vote: -1, why: "inside falling channel" };
  return f < 0.3 ? { vote: 1, why: "low in sideways channel" } : f > 0.7 ? { vote: -1, why: "high in sideways channel" } : { vote: 0, why: "middle of sideways channel" };
}

/** Monday of the week of an ISO date. */
const mondayOf = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};

/** How many candles of a higher frame had closed before session `day` started. */
function closedBefore(h: HigherFrame, day: string): number {
  const cut = h.tf === "1wk" ? mondayOf(day) : day;
  let n = 0;
  while (n < h.bars.length && h.bars[n].day < cut) n++;
  return n;
}

/** The lean for session `day` from the higher-frame channels. */
export function dayLean(frames: HigherFrame[], day: string): LeanRead {
  const votes: ChannelVote[] = [];
  for (const h of frames) {
    const n = closedBefore(h, day);
    if (n < 50) continue;
    const price = h.bars[n - 1].close;
    const finders = [
      ["rising", risingChannel],
      ["falling", fallingChannel],
      ["inner", intradayChannel],
    ] as const;
    for (const [name, find] of finders) {
      const ch = find(h.bars, n, h.frame);
      if (!ch) continue;
      votes.push({ tf: h.tf, channel: name, ...channelVote(ch, price, n - 1) });
    }
  }
  const score = votes.reduce((a, v) => a + v.vote, 0);
  return { lean: score >= LEAN_MIN ? "positive" : score <= -LEAN_MIN ? "negative" : "flat", score, votes };
}

/** Lean → the side calls are taken on; a flat day takes no calls. */
export const leanSide = (l: Lean): DaySide => (l === "positive" ? "up" : l === "negative" ? "down" : "none");

/** Share of a normal day's range (10-day average high–low) the price must have moved from the open for a trend day. */
export const TREND_MOVE = 0.35;

/**
 * Today's own price action: a trend day once price has moved at least 35% of a normal day's range away from
 * the open, sits on that side of the session's average price, and today's intraday channel slopes the same way.
 * Votes ±2 (so a falling trend day on a flat higher-timeframe read becomes a PE day), else null.
 */
export function intradayTrend(bars: Bar15[], f: Frame, adr: number | null, price = bars[bars.length - 1]?.close): ChannelVote | null {
  const n = bars.length;
  if (!f.intraday || !n || !adr || !(price > 0)) return null;
  const day = bars[n - 1].day;
  let s = n;
  while (s > 0 && bars[s - 1].day === day) s--;
  // At least 45 minutes of the session first, so the opening swing alone doesn't count.
  if ((n - s) * f.seconds < 45 * 60) return null;
  const today = bars.slice(s);
  const open = today[0].open;
  const avg = today.reduce((a, b) => a + (b.high + b.low + b.close) / 3, 0) / today.length;
  const ch = intradayChannel(bars, n, f);
  const move = price - open;
  if (Math.abs(move) < TREND_MOVE * adr) return null;
  const pctOfRange = Math.round((Math.abs(move) / adr) * 100);
  if (move < 0 && price < avg && (!ch || ch.m < 0))
    return { tf: f.id, channel: "today", vote: -2, why: `falling trend day: ${pctOfRange}% of a normal day's range below the open, under the day's average` };
  if (move > 0 && price > avg && (!ch || ch.m > 0))
    return { tf: f.id, channel: "today", vote: 2, why: `rising trend day: ${pctOfRange}% of a normal day's range above the open, over the day's average` };
  return null;
}

/** The day's lean with today's trend vote added. */
export function withToday(read: LeanRead, today: ChannelVote | null): LeanRead {
  if (!today) return read;
  const score = read.score + today.vote;
  return { lean: score >= LEAN_MIN ? "positive" : score <= -LEAN_MIN ? "negative" : "flat", score, votes: [...read.votes, today] };
}
