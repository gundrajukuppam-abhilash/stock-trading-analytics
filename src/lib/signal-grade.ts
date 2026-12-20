/**
 * A/B/C grade for a call, from how many independent checks agree with it (the way signal tools score
 * confluence): the daily and weekly trend, the side of the day's average price, the volatility level (an
 * option buyer pays for it), and how the setup has done lately on option P&L.
 */
import { contextLookup, type Bias } from "./strategy";
import type { Bar15, SetupName } from "./nifty-channels";
import type { DayPlan } from "./nifty-plan";

export type Grade = "A" | "B" | "C";
export interface GradeResult {
  grade: Grade;
  /** The checks that disagree, in plain words. */
  misses: string[];
}

/** Volatility rank (0–100) above which buying options is flagged. */
export const IV_HIGH = 70;
/** A setup needs this many past trades before its record counts. */
export const MIN_SAMPLES = 5;

export interface GradeInput {
  side: "up" | "down";
  daily: Bias;
  weekly: Bias;
  price: number;
  /** The session's average price so far (VWAP without volume), or null. */
  avg: number | null;
  /** Where today's volatility sits in its last year, 0–100, or null. */
  volRank: number | null;
  /** The setup's recent record, if any. */
  record?: SetupScore | null;
}

export function gradeCall(g: GradeInput): GradeResult {
  const want: Bias = g.side === "up" ? "bull" : "bear";
  const misses: string[] = [];
  if (g.daily !== want) misses.push("against daily trend");
  if (g.weekly !== want) misses.push("against weekly trend");
  if (g.avg !== null && (g.side === "up" ? g.price < g.avg : g.price > g.avg)) misses.push(`${g.side === "up" ? "below" : "above"} day's average price`);
  if (g.volRank !== null && g.volRank > IV_HIGH) misses.push(`IV high (${Math.round(g.volRank)}% rank)`);
  if (g.record && g.record.trades >= MIN_SAMPLES && g.record.expectancy <= 0) misses.push("setup losing lately");
  return { grade: misses.length <= 1 ? "A" : misses.length === 2 ? "B" : "C", misses };
}

/** Average typical price ((H+L+C)/3) of the session's candles up to `i`. */
export function sessionAverage(bars: Bar15[], i: number): number | null {
  const day = bars[i]?.day;
  if (!day) return null;
  let sum = 0;
  let n = 0;
  for (let j = i; j >= 0 && bars[j].day === day; j--) {
    sum += (bars[j].high + bars[j].low + bars[j].close) / 3;
    n++;
  }
  return n ? sum / n : null;
}

/** Daily and weekly break-of-structure bias known before each session (the Algo strategy's rule). */
export function dayBias(bars: Bar15[]): (day: string) => { daily: Bias; weekly: Bias } {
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
    return { daily: c?.dailyBias ?? "neutral", weekly: c?.weeklyBias ?? "neutral" };
  };
}

export interface SetupScore {
  name: SetupName;
  trades: number;
  wins: number;
  /** Average rupees per trade after charges (expectancy). */
  expectancy: number;
  avgWin: number;
  avgLoss: number;
  total: number;
}

/** Per-setup record from replayed sessions: option P&L after charges, closed trades only. */
export function scorecard(days: DayPlan[]): SetupScore[] {
  const by = new Map<SetupName, number[]>();
  for (const d of days) for (const t of d.trades) if (t.result && t.rupees !== undefined) (by.get(t.name) ?? by.set(t.name, []).get(t.name)!).push(t.rupees);
  return [...by.entries()]
    .map(([name, rs]) => {
      const wins = rs.filter((r) => r > 0);
      const losses = rs.filter((r) => r <= 0);
      const total = rs.reduce((a, b) => a + b, 0);
      const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
      return { name, trades: rs.length, wins: wins.length, expectancy: total / rs.length, avgWin: avg(wins), avgLoss: avg(losses), total };
    })
    .sort((a, b) => b.expectancy - a.expectancy);
}
