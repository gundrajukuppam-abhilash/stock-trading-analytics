import { weekKey } from "./candles";

/** One trading day of an index, dated in IST (YYYY-MM-DD). */
export interface DailyBar {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

export type PeriodKind = "day" | "week" | "month";

export const PERIOD_LABEL: Record<PeriodKind, string> = { day: "Daily", week: "Weekly", month: "Monthly" };
export const PERIOD_NOUN: Record<PeriodKind, string> = { day: "day", week: "week", month: "month" };
/** Periods per year, used to annualise volatility. */
export const PER_YEAR: Record<PeriodKind, number> = { day: 252, week: 52, month: 12 };

/** A day, week or month of the index, measured against the previous period's close. */
export interface Move {
  key: string;
  start: string;
  end: string;
  prevClose: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** Close-to-close return as a fraction (0.01 = +1%). */
  ret: number;
  /** Close-to-close change in index points. */
  points: number;
  /** High-low range as a fraction of the previous close. */
  range: number;
}

const keyOf = (kind: PeriodKind, date: string) => (kind === "day" ? date : kind === "week" ? weekKey(date) : date.slice(0, 7));

/** Group daily bars into days, weeks (Mon–Fri) or calendar months and measure each against the prior period's close. */
export function periodMoves(bars: DailyBar[], kind: PeriodKind): Move[] {
  const groups: { key: string; start: string; end: string; open: number; high: number; low: number; close: number }[] = [];
  for (const b of bars) {
    const key = keyOf(kind, b.date);
    const g = groups[groups.length - 1];
    if (g && g.key === key) {
      g.high = Math.max(g.high, b.high);
      g.low = Math.min(g.low, b.low);
      g.close = b.close;
      g.end = b.date;
    } else {
      groups.push({ key, start: b.date, end: b.date, open: b.open, high: b.high, low: b.low, close: b.close });
    }
  }
  const out: Move[] = [];
  for (let i = 1; i < groups.length; i++) {
    const prevClose = groups[i - 1].close;
    const g = groups[i];
    out.push({
      ...g,
      prevClose,
      ret: g.close / prevClose - 1,
      points: g.close - prevClose,
      range: (g.high - g.low) / prevClose,
    });
  }
  return out;
}

export interface MoveStats {
  n: number;
  mean: number;
  stdev: number;
  median: number;
  meanAbs: number;
  meanRange: number;
  upShare: number;
  best: Move;
  worst: Move;
  p5: number;
  p95: number;
  within1: number;
  within2: number;
  beyond3: number;
  skew: number;
  excessKurtosis: number;
  annualised: number;
}

export function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Summary statistics of period returns. Standard deviation is the sample (n − 1) version. */
export function moveStats(moves: Move[], kind: PeriodKind): MoveStats | null {
  const n = moves.length;
  if (n < 3) return null;
  const rets = moves.map((m) => m.ret);
  const mean = rets.reduce((a, b) => a + b, 0) / n;
  const m2 = rets.reduce((a, r) => a + (r - mean) ** 2, 0);
  const stdev = Math.sqrt(m2 / (n - 1));
  const popSd = Math.sqrt(m2 / n);
  const m3 = rets.reduce((a, r) => a + (r - mean) ** 3, 0) / n;
  const m4 = rets.reduce((a, r) => a + (r - mean) ** 4, 0) / n;
  const sorted = [...rets].sort((a, b) => a - b);
  const within = (k: number) => rets.filter((r) => Math.abs(r - mean) <= k * stdev).length / n;

  let best = moves[0];
  let worst = moves[0];
  for (const m of moves) {
    if (m.ret > best.ret) best = m;
    if (m.ret < worst.ret) worst = m;
  }
  return {
    n,
    mean,
    stdev,
    median: quantile(sorted, 0.5),
    meanAbs: rets.reduce((a, r) => a + Math.abs(r), 0) / n,
    meanRange: moves.reduce((a, m) => a + m.range, 0) / n,
    upShare: rets.filter((r) => r > 0).length / n,
    best,
    worst,
    p5: quantile(sorted, 0.05),
    p95: quantile(sorted, 0.95),
    within1: within(1),
    within2: within(2),
    beyond3: 1 - within(3),
    skew: popSd > 0 ? m3 / popSd ** 3 : 0,
    excessKurtosis: popSd > 0 ? m4 / popSd ** 4 - 3 : 0,
    annualised: stdev * Math.sqrt(PER_YEAR[kind]),
  };
}

/** Share of a normal distribution within ±k standard deviations. */
export function normalWithin(k: number): number {
  return erf(k / Math.SQRT2);
}

function erf(x: number): number {
  // Abramowitz & Stegun 7.1.26, max error 1.5e-7.
  const s = Math.sign(x);
  const a = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * a);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-a * a);
  return s * y;
}

function normalCdf(x: number, mean: number, sd: number): number {
  return 0.5 * (1 + erf((x - mean) / (sd * Math.SQRT2)));
}

export interface Bucket {
  /** Lower and upper edge as fractions; the end buckets are open-ended. */
  from: number;
  to: number;
  /** Short axis label: the bucket's centre, or the open-ended edge for the tail buckets. */
  label: string;
  /** Full range, for tooltips. */
  range: string;
  count: number;
  /** How many periods a normal distribution with the same mean and σ would put here. */
  normal: number;
}

/** Histogram of returns in fixed-width buckets centred on zero, with tails folded into the end buckets. */
export function histogram(moves: Move[], stats: MoveStats, width: number, maxBuckets = 13): Bucket[] {
  const half = Math.floor(maxBuckets / 2);
  const reach = Math.min(half, Math.max(3, Math.ceil((3.5 * stats.stdev) / width - 0.5)));
  const edges: number[] = [];
  for (let k = -reach; k <= reach + 1; k++) edges.push((k - 0.5) * width);
  const buckets: Bucket[] = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const first = i === 0;
    const last = i === edges.length - 2;
    const from = first ? -Infinity : edges[i];
    const to = last ? Infinity : edges[i + 1];
    const centre = edges[i] + width / 2;
    const label = first ? `< ${fmtPct(edges[1])}` : last ? `> ${fmtPct(edges[i])}` : Math.abs(centre) < 1e-12 ? "0%" : fmtPct(centre);
    const range = first
      ? `Below ${fmtPct(edges[1])}`
      : last
        ? `Above ${fmtPct(edges[i])}`
        : `${fmtPct(edges[i])} to ${fmtPct(edges[i + 1])}`;
    const pFrom = first ? 0 : normalCdf(from, stats.mean, stats.stdev);
    const pTo = last ? 1 : normalCdf(to, stats.mean, stats.stdev);
    buckets.push({ from, to, label, range, count: 0, normal: (pTo - pFrom) * stats.n });
  }
  for (const m of moves) {
    const b = buckets.find((x) => m.ret >= x.from && m.ret < x.to) ?? buckets[buckets.length - 1];
    b.count++;
  }
  return buckets;
}

const fmtPct = (f: number) => `${f > 0 ? "+" : f < 0 ? "−" : ""}${+Math.abs(f * 100).toFixed(2)}%`;

export interface YearStat {
  year: string;
  n: number;
  stdev: number;
  meanAbs: number;
  ret: number;
}

/** Per calendar year: σ and average size of the period moves, and the year's own close-to-close return. */
export function yearly(moves: Move[]): YearStat[] {
  const byYear = new Map<string, Move[]>();
  for (const m of moves) {
    const y = m.end.slice(0, 4);
    (byYear.get(y) ?? byYear.set(y, []).get(y)!).push(m);
  }
  const out: YearStat[] = [];
  for (const [year, ms] of byYear) {
    const n = ms.length;
    const mean = ms.reduce((a, m) => a + m.ret, 0) / n;
    const stdev = n > 1 ? Math.sqrt(ms.reduce((a, m) => a + (m.ret - mean) ** 2, 0) / (n - 1)) : 0;
    out.push({
      year,
      n,
      stdev,
      meanAbs: ms.reduce((a, m) => a + Math.abs(m.ret), 0) / n,
      ret: ms[ms.length - 1].close / ms[0].prevClose - 1,
    });
  }
  return out.sort((a, b) => a.year.localeCompare(b.year));
}
