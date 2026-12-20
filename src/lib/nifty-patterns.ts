import type { DailyBar } from "./nifty-stats";
import { quantile } from "./nifty-stats";
import { type OhlcBar, candlePatterns, CANDLE_PATTERNS, rsi, sma, streaks } from "./nifty-ta";

/** Days of history needed before a day can be tested (200-day average, 52-week high). */
export const WARMUP = 252;

export interface Context {
  bars: OhlcBar[];
  closes: number[];
  logs: number[];
  sma50: (number | null)[];
  sma200: (number | null)[];
  rsi14: (number | null)[];
  streak: number[];
  high52: number[];
  /** Rolling 250-day σ of daily returns, for spotting unusually large days. */
  sigma: (number | null)[];
  patterns: Set<string>[];
}

export function buildContext(daily: DailyBar[]): Context {
  const bars: OhlcBar[] = daily.map((b) => ({ ...b, key: b.date, end: b.date }));
  const closes = bars.map((b) => b.close);
  const high52: number[] = [];
  const window: number[] = [];
  for (let i = 0; i < closes.length; i++) {
    // Monotonic deque of indexes with decreasing closes over the last 252 days.
    while (window.length && closes[window[window.length - 1]] <= closes[i]) window.pop();
    window.push(i);
    if (window[0] <= i - WARMUP) window.shift();
    high52.push(closes[window[0]]);
  }
  const rets = closes.map((c, i) => (i ? c / closes[i - 1] - 1 : 0));
  const sigma: (number | null)[] = [];
  let s = 0;
  let s2 = 0;
  const W = 250;
  rets.forEach((r, i) => {
    s += r;
    s2 += r * r;
    if (i >= W) {
      s -= rets[i - W];
      s2 -= rets[i - W] ** 2;
    }
    sigma.push(i >= W ? Math.sqrt(Math.max(0, (s2 - (s * s) / W) / (W - 1))) : null);
  });
  return {
    bars,
    closes,
    logs: closes.map(Math.log),
    sma50: sma(closes, 50),
    sma200: sma(closes, 200),
    rsi14: rsi(closes, 14),
    streak: streaks(closes),
    high52,
    sigma,
    patterns: bars.map((_, i) => new Set(candlePatterns(bars, i).map((p) => p.id))),
  };
}

export interface Setup {
  id: string;
  group: string;
  label: string;
  test: (c: Context, i: number) => boolean;
}

const above = (v: number, x: number | null) => x !== null && v > x;
const below = (v: number, x: number | null) => x !== null && v < x;
const rsiIn = (lo: number, hi: number) => (c: Context, i: number) => c.rsi14[i] !== null && c.rsi14[i]! >= lo && c.rsi14[i]! < hi;
const dayInSigma = (c: Context, i: number) => (c.sigma[i] ? (c.closes[i] / c.closes[i - 1] - 1) / c.sigma[i]! : 0);
const crossed = (c: Context, i: number, dir: 1 | -1) => {
  for (let j = Math.max(1, i - 19); j <= i; j++) {
    const a = c.sma50[j];
    const b = c.sma200[j];
    const pa = c.sma50[j - 1];
    const pb = c.sma200[j - 1];
    if (a === null || b === null || pa === null || pb === null) continue;
    if (dir === 1 ? pa <= pb && a > b : pa >= pb && a < b) return true;
  }
  return false;
};

export const SETUPS: Setup[] = [
  { id: "above_both", group: "Trend", label: "Above its 50- and 200-day averages", test: (c, i) => above(c.closes[i], c.sma50[i]) && above(c.closes[i], c.sma200[i]) },
  { id: "below_both", group: "Trend", label: "Below its 50- and 200-day averages", test: (c, i) => below(c.closes[i], c.sma50[i]) && below(c.closes[i], c.sma200[i]) },
  { id: "dip_in_uptrend", group: "Trend", label: "Below the 50-day but above the 200-day average", test: (c, i) => below(c.closes[i], c.sma50[i]) && above(c.closes[i], c.sma200[i]) },
  { id: "rally_in_downtrend", group: "Trend", label: "Above the 50-day but below the 200-day average", test: (c, i) => above(c.closes[i], c.sma50[i]) && below(c.closes[i], c.sma200[i]) },
  { id: "golden_cross", group: "Trend", label: "50-day average crossed above the 200-day (last 20 days)", test: (c, i) => crossed(c, i, 1) },
  { id: "death_cross", group: "Trend", label: "50-day average crossed below the 200-day (last 20 days)", test: (c, i) => crossed(c, i, -1) },
  { id: "rsi_oversold", group: "Momentum", label: "RSI(14) below 30 — oversold", test: rsiIn(0, 30) },
  { id: "rsi_weak", group: "Momentum", label: "RSI(14) 30–45", test: rsiIn(30, 45) },
  { id: "rsi_neutral", group: "Momentum", label: "RSI(14) 45–55", test: rsiIn(45, 55) },
  { id: "rsi_strong", group: "Momentum", label: "RSI(14) 55–70", test: rsiIn(55, 70) },
  { id: "rsi_overbought", group: "Momentum", label: "RSI(14) 70 or above — overbought", test: rsiIn(70, 101) },
  { id: "up_streak", group: "Momentum", label: "3 or more up days in a row", test: (c, i) => c.streak[i] >= 3 },
  { id: "down_streak", group: "Momentum", label: "3 or more down days in a row", test: (c, i) => c.streak[i] <= -3 },
  { id: "near_high", group: "52-week range", label: "Within 2% of its 52-week high", test: (c, i) => c.closes[i] >= c.high52[i] * 0.98 },
  { id: "pullback", group: "52-week range", label: "5–10% below its 52-week high", test: (c, i) => c.closes[i] < c.high52[i] * 0.95 && c.closes[i] >= c.high52[i] * 0.9 },
  { id: "correction", group: "52-week range", label: "10–20% below its 52-week high", test: (c, i) => c.closes[i] < c.high52[i] * 0.9 && c.closes[i] >= c.high52[i] * 0.8 },
  { id: "bear", group: "52-week range", label: "20% or more below its 52-week high", test: (c, i) => c.closes[i] < c.high52[i] * 0.8 },
  { id: "big_down_day", group: "Last day", label: "Fell more than 2σ today", test: (c, i) => dayInSigma(c, i) < -2 },
  { id: "big_up_day", group: "Last day", label: "Rose more than 2σ today", test: (c, i) => dayInSigma(c, i) > 2 },
  ...Object.entries(CANDLE_PATTERNS).map(([id, p]) => ({
    id: `candle_${id}`,
    group: "Candle pattern",
    label: /candle$/i.test(p.name) ? p.name : `${p.name} candle`,
    test: (c: Context, i: number) => c.patterns[i].has(id),
  })),
];

export interface Odds {
  /** All occurrences with a known outcome. */
  n: number;
  /** Occurrences at least `horizon` days apart, so outcomes don't overlap — used for the significance test. */
  independent: number;
  upShare: number;
  median: number;
  p10: number;
  p90: number;
}

export interface SetupResult extends Odds {
  setup: Setup;
  /** Standard errors between this setup's "higher" rate and the normal rate, using independent occurrences. */
  z: number;
  verdict: "better" | "worse" | "same" | "too_few";
}

function oddsOf(c: Context, indexes: number[], horizon: number): Odds {
  const rets = indexes.map((i) => c.closes[i + horizon] / c.closes[i] - 1).sort((a, b) => a - b);
  let independent = 0;
  let last = -Infinity;
  for (const i of indexes) {
    if (i - last >= horizon) {
      independent++;
      last = i;
    }
  }
  return {
    n: rets.length,
    independent,
    upShare: rets.length ? rets.filter((r) => r > 0).length / rets.length : NaN,
    median: quantile(rets, 0.5),
    p10: quantile(rets, 0.1),
    p90: quantile(rets, 0.9),
  };
}

/** What happened `horizon` trading days after every day since WARMUP: the "normal" odds. */
export function baseOdds(c: Context, horizon: number): Odds {
  const idx: number[] = [];
  for (let i = WARMUP; i + horizon < c.closes.length; i++) idx.push(i);
  return oddsOf(c, idx, horizon);
}

/** Historical odds after a setup, compared with the normal odds. */
export function setupOdds(c: Context, setup: Setup, horizon: number, base: Odds): SetupResult {
  const idx: number[] = [];
  for (let i = WARMUP; i + horizon < c.closes.length; i++) if (setup.test(c, i)) idx.push(i);
  const o = oddsOf(c, idx, horizon);
  const se = Math.sqrt((base.upShare * (1 - base.upShare)) / Math.max(1, o.independent));
  const z = o.independent ? (o.upShare - base.upShare) / se : 0;
  const verdict = o.independent < 20 ? "too_few" : z >= 2 ? "better" : z <= -2 ? "worse" : "same";
  return { ...o, setup, z, verdict };
}

/** Setups that are true on the latest day. */
export function activeSetups(c: Context, i = c.closes.length - 1): Setup[] {
  return SETUPS.filter((s) => s.test(c, i));
}

export interface Analogue {
  /** Index of the last day of the matching past window. */
  end: number;
  date: string;
  distance: number;
  /** Cumulative log-return path from the window's start, `lookback` values. */
  path: number[];
  /** Log return from the window's end over each of the next 1..horizon days. */
  forward: number[];
}

/** Log-return path of the `lookback` days ending at `t`, measured from the close before the window. */
function pathAt(logs: number[], t: number, lookback: number): number[] {
  const base = logs[t - lookback];
  const out: number[] = [];
  for (let j = t - lookback + 1; j <= t; j++) out.push(logs[j] - base);
  return out;
}

/**
 * The `k` past windows whose price path over `lookback` days looks most like the one ending at `t`.
 * Only windows whose whole outcome (`horizon` days) was known by day `t` are used, and matches are
 * kept at least 5 days apart so one episode isn't counted many times.
 */
export function findAnalogues(logs: number[], dates: string[], t: number, lookback: number, horizon: number, k = 20): Analogue[] {
  const target = pathAt(logs, t, lookback);
  const scored: { s: number; d: number }[] = [];
  for (let s = lookback; s + horizon <= t; s++) {
    const base = logs[s - lookback];
    let d = 0;
    for (let j = 0; j < lookback; j++) {
      const diff = logs[s - lookback + 1 + j] - base - target[j];
      d += diff * diff;
    }
    scored.push({ s, d });
  }
  scored.sort((a, b) => a.d - b.d);
  const chosen: { s: number; d: number }[] = [];
  for (const c of scored) {
    if (chosen.every((x) => Math.abs(x.s - c.s) >= 5)) chosen.push(c);
    if (chosen.length === k) break;
  }
  return chosen.map(({ s, d }) => ({
    end: s,
    date: dates[s],
    distance: Math.sqrt(d / lookback),
    path: pathAt(logs, s, lookback),
    forward: Array.from({ length: horizon }, (_, h) => logs[s + h + 1] - logs[s]),
  }));
}

export interface FanPoint {
  step: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

/** Percentiles of the analogues' forward paths at each step ahead (as simple returns). */
export function fan(analogues: Analogue[], horizon: number): FanPoint[] {
  const out: FanPoint[] = [{ step: 0, p10: 0, p25: 0, p50: 0, p75: 0, p90: 0 }];
  for (let h = 0; h < horizon; h++) {
    const v = analogues.map((a) => Math.expm1(a.forward[h])).sort((x, y) => x - y);
    out.push({ step: h + 1, p10: quantile(v, 0.1), p25: quantile(v, 0.25), p50: quantile(v, 0.5), p75: quantile(v, 0.75), p90: quantile(v, 0.9) });
  }
  return out;
}

export interface TrackRecord {
  tests: number;
  /** Share of tests where the analogues' median got the direction right. */
  hitRate: number;
  /** Share of the same tests where simply saying "higher" was right. */
  alwaysUp: number;
  /** Correlation between the predicted median move and the actual move. */
  correlation: number;
  /** Hit rate when the analogues were most one-sided (top fifth by |median|). */
  confidentHitRate: number;
  /** Share of those same one-sided days that ended higher, i.e. what "always higher" scored on them. */
  confidentAlwaysUp: number;
  confidentTests: number;
}

/**
 * Walk-forward test of the analogue method: for past days (every `step` days, after `minHistory` days of
 * history), find analogues using only data available then, and check the call against what happened.
 */
export function trackRecord(logs: number[], dates: string[], lookback: number, horizon: number, step = 5, minHistory = 1000): TrackRecord {
  const preds: number[] = [];
  const acts: number[] = [];
  for (let t = minHistory; t + horizon < logs.length; t += step) {
    const a = findAnalogues(logs, dates, t, lookback, horizon);
    const f = a.map((x) => x.forward[horizon - 1]).sort((x, y) => x - y);
    preds.push(quantile(f, 0.5));
    acts.push(logs[t + horizon] - logs[t]);
  }
  const n = preds.length;
  const hits = preds.filter((p, i) => p > 0 === acts[i] > 0).length;
  const mp = preds.reduce((a, b) => a + b, 0) / n;
  const ma = acts.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (preds[i] - mp) * (acts[i] - ma);
    sxx += (preds[i] - mp) ** 2;
    syy += (acts[i] - ma) ** 2;
  }
  const cut = [...preds].map(Math.abs).sort((a, b) => b - a)[Math.floor(n / 5)] ?? 0;
  const conf = preds.map((p, i) => [p, acts[i]]).filter(([p]) => Math.abs(p) >= cut);
  return {
    tests: n,
    hitRate: hits / n,
    alwaysUp: acts.filter((a) => a > 0).length / n,
    correlation: sxx && syy ? sxy / Math.sqrt(sxx * syy) : 0,
    confidentHitRate: conf.filter(([p, a]) => p > 0 === a > 0).length / Math.max(1, conf.length),
    confidentAlwaysUp: conf.filter(([, a]) => a > 0).length / Math.max(1, conf.length),
    confidentTests: conf.length,
  };
}
