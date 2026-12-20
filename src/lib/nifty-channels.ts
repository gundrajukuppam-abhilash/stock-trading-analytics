/**
 * 15-minute price channels for Nifty: a rule-drawn broad channel, an intraday channel, and an optional
 * hand-drawn one, with the four channel setups (top/bottom rejection, middle-line break up/down) and a
 * walk-forward test of each setup on the candles available.
 */

export interface Bar15 {
  /** Candle start, Unix seconds. */
  t: number;
  /** IST trading day, YYYY-MM-DD. */
  day: string;
  /** IST start time, HH:MM. */
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

const IST = 19800;
export const CANDLE_SECONDS = 900;
/** Candles in a full session, 09:15 to 15:15 starts. */
export const PER_DAY = 25;

export function istParts(t: number): { day: string; time: string } {
  const s = new Date((t + IST) * 1000).toISOString();
  return { day: s.slice(0, 10), time: s.slice(11, 16) };
}

interface YahooIntraday {
  chart?: { result?: { timestamp?: number[]; indicators?: { quote?: { open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[] }[] } }[] };
}

/** Yahoo's 15-minute chart JSON → candles. Drops the 15:30 closing tick and any gaps. */
export function parseYahoo15m(json: YahooIntraday): Bar15[] {
  const r = json.chart?.result?.[0];
  const q = r?.indicators?.quote?.[0];
  if (!r?.timestamp || !q) throw new Error("Unexpected intraday response");
  const out: Bar15[] = [];
  r.timestamp.forEach((t, i) => {
    const o = q.open?.[i];
    const h = q.high?.[i];
    const l = q.low?.[i];
    const c = q.close?.[i];
    if (o == null || h == null || l == null || c == null) return;
    const { day, time } = istParts(t);
    if (time < "09:15" || time > "15:15") return;
    const prev = out[out.length - 1];
    if (prev && prev.t === t) out.pop();
    out.push({ t, day, time, open: o, high: h, low: l, close: c });
  });
  return out;
}

/** Candles whose 15 minutes are over at `nowSeconds`. */
export function completed(bars: Bar15[], nowSeconds: number): Bar15[] {
  let n = bars.length;
  while (n > 0 && bars[n - 1].t + CANDLE_SECONDS > nowSeconds) n--;
  return n === bars.length ? bars : bars.slice(0, n);
}

export interface Channel {
  kind: "rising" | "falling" | "best fit" | "yours";
  /** First candle the channel covers. */
  i0: number;
  /** Points per candle. */
  m: number;
  /** Index the `low`/`up` values are measured at (the last completed candle). */
  at: number;
  low: number;
  up: number;
}

export const lineAt = (ch: Channel, x: number) => {
  const low = ch.low + ch.m * (x - ch.at);
  const up = ch.up + ch.m * (x - ch.at);
  return { low, up, mid: (low + up) / 2 };
};

interface SwingRule {
  k: number;
  /** Earliest candle a pivot may sit on. */
  from: number;
  /** Earliest candle the second (anchor) pivot may sit on. */
  anchorFrom: number;
  minGap: number;
  minWidth: number;
  maxWidth: number;
  /** A close this many points through the base line breaks the channel. */
  brokenBy: number;
  /** Which directions to look for (default both). */
  dirs?: ("rising" | "falling")[];
  /**
   * When set, try every pair of swings and keep the line touched by the most swings (within this many
   * points), the way a person draws it; ties go to the latest second swing, then the longest line.
   * Otherwise the latest second swing with its nearest valid first swing wins.
   */
  touchTol?: number;
}

/**
 * A channel through the two latest unbroken swing lows (rising) or swing highs (falling), using only
 * candles before `n`; the other line sits parallel at the farthest price reached since. The most
 * recently anchored of the two wins.
 */
function swingChannel(bars: Bar15[], n: number, r: SwingRule): Channel | null {
  const last = n - 1;
  const found: (Channel & { j2: number })[] = [];
  for (const rising of (r.dirs ?? ["rising", "falling"]).map((d) => d === "rising")) {
    const arr = (j: number) => (rising ? bars[j].low : bars[j].high);
    const piv: number[] = [];
    for (let j = Math.max(r.from, r.k); j < n - r.k; j++) {
      let ok = true;
      for (let q = j - r.k; q <= j + r.k && ok; q++) if (rising ? arr(q) < arr(j) : arr(q) > arr(j)) ok = false;
      if (ok) piv.push(j);
    }
    /** The channel on the line through pivots j1 and j2, or null if price broke it or it's the wrong width. */
    const build = (j1: number, j2: number): (Channel & { j2: number }) | null => {
      const m = (arr(j2) - arr(j1)) / (j2 - j1);
      let w = 0;
      for (let x = j1; x < n; x++) {
        const base = arr(j2) + m * (x - j2);
        if (rising ? bars[x].close < base - r.brokenBy : bars[x].close > base + r.brokenBy) return null;
        w = Math.max(w, rising ? bars[x].high - base : base - bars[x].low);
      }
      if (w < r.minWidth || w > r.maxWidth) return null;
      const end = arr(j2) + m * (last - j2);
      return { kind: rising ? "rising" : "falling", i0: j1, j2, m, at: last, low: rising ? end : end - w, up: rising ? end + w : end };
    };
    const ordered = (j1: number, j2: number) => j2 - j1 >= r.minGap && (rising ? arr(j1) < arr(j2) : arr(j1) > arr(j2));

    if (r.touchTol !== undefined) {
      let best: { ch: Channel & { j2: number }; touches: number } | null = null;
      for (let b = piv.length - 1; b >= 0; b--) {
        const j2 = piv[b];
        if (j2 < r.anchorFrom) break;
        for (let a = 0; a < b; a++) {
          const j1 = piv[a];
          if (!ordered(j1, j2)) continue;
          const m = (arr(j2) - arr(j1)) / (j2 - j1);
          let touches = 0;
          for (let c = a; c < piv.length; c++) if (Math.abs(arr(piv[c]) - (arr(j1) + m * (piv[c] - j1))) <= r.touchTol) touches++;
          // Pairs are visited latest-j2 first and longest first, so only strictly more touches replace the best.
          if (best && touches <= best.touches) continue;
          const ch = build(j1, j2);
          if (ch) best = { ch, touches };
        }
      }
      if (best) found.push(best.ch);
      continue;
    }

    for (let p = piv.length - 1; p >= 0; p--) {
      const j2 = piv[p];
      if (j2 < r.anchorFrom) break;
      let j1 = -1;
      for (let q = p - 1; q >= 0; q--) {
        if (ordered(piv[q], j2)) {
          j1 = piv[q];
          break;
        }
      }
      if (j1 < 0) continue;
      const ch = build(j1, j2);
      if (!ch) continue;
      found.push(ch);
      break;
    }
  }
  if (!found.length) return null;
  const { j2: _, ...best } = found.reduce((a, b) => (b.j2 > a.j2 ? b : a));
  return best;
}

function dayStarts(bars: Bar15[], n: number): { dayStart: number; prevStart: number } {
  let dayStart = n - 1;
  while (dayStart > 0 && bars[dayStart - 1].day === bars[n - 1].day) dayStart--;
  let prevStart = Math.max(0, dayStart - 1);
  while (prevStart > 0 && bars[prevStart - 1].day === bars[dayStart - 1]?.day) prevStart--;
  return { dayStart, prevStart };
}

/** Intraday channel: swings of 2 candles each side from yesterday's open, anchored today; else a best-fit line. */
export function intradayChannel(bars: Bar15[], n = bars.length): Channel | null {
  if (n < 10) return null;
  const { dayStart, prevStart } = dayStarts(bars, n);
  const ch = swingChannel(bars, n, { k: 2, from: prevStart, anchorFrom: dayStart, minGap: 3, minWidth: 40, maxWidth: 350, brokenBy: 10 });
  if (ch) return ch;
  const s = Math.max(dayStart, n - 12);
  if (n - s < 6) return null;
  // Least-squares line through today's closes, with parallel lines at the extremes.
  const xs = Array.from({ length: n - s }, (_, i) => s + i);
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
  const my = xs.reduce((a, x) => a + bars[x].close, 0) / xs.length;
  let sxy = 0;
  let sxx = 0;
  for (const x of xs) {
    sxy += (x - mx) * (bars[x].close - my);
    sxx += (x - mx) ** 2;
  }
  const m = sxx ? sxy / sxx : 0;
  const fit = (x: number) => my + m * (x - mx);
  let hi = -Infinity;
  let lo = Infinity;
  for (const x of xs) {
    hi = Math.max(hi, bars[x].high - fit(x));
    lo = Math.min(lo, bars[x].low - fit(x));
  }
  if (hi - lo < 40 || hi - lo > 350) return null;
  return { kind: "best fit", i0: s, m, at: n - 1, low: fit(n - 1) + lo, up: fit(n - 1) + hi };
}

export const BROAD_DAYS = 20;

const broadRule = (n: number, dir: "rising" | "falling"): SwingRule => {
  const from = Math.max(0, n - BROAD_DAYS * PER_DAY);
  return { k: 10, from, anchorFrom: from, minGap: 50, minWidth: 100, maxWidth: 1500, brokenBy: 30, dirs: [dir], touchTol: 25 };
};

/**
 * Rising channel over the last 20 sessions: the unbroken line through two swing lows (10 candles each
 * side, at least 2 sessions apart) that the most swing lows touch.
 */
export function risingChannel(bars: Bar15[], n = bars.length): Channel | null {
  return swingChannel(bars, n, broadRule(n, "rising"));
}

/** Falling channel over the last 20 sessions: the unbroken line through two swing highs that the most swing highs touch. */
export function fallingChannel(bars: Bar15[], n = bars.length): Channel | null {
  return swingChannel(bars, n, broadRule(n, "falling"));
}

export interface ManualChannel {
  /** Which line the two points are on. */
  line: "bottom" | "top";
  t1: number;
  p1: number;
  t2: number;
  p2: number;
  width: number;
}

/** A channel you drew yourself: two points on one line (candle start times) and the width. */
export function manualChannel(bars: Bar15[], d: ManualChannel, n = bars.length): Channel | null {
  const i1 = bars.findIndex((b) => b.t === d.t1);
  const i2 = bars.findIndex((b) => b.t === d.t2);
  if (i1 < 0 || i2 < 0 || i1 === i2 || i1 >= n || i2 >= n || !(d.width > 0)) return null;
  const m = (d.p2 - d.p1) / (i2 - i1);
  const base = d.p1 + m * (n - 1 - i1);
  return { kind: "yours", i0: Math.min(i1, i2), m, at: n - 1, low: d.line === "bottom" ? base : base - d.width, up: d.line === "bottom" ? base + d.width : base };
}

/**
 * A channel from three taps on the chart, the way charting tools draw a parallel channel: the first two
 * taps set one line, the third sets the width. Returns null if the taps don't make a channel.
 */
export function channelFromTaps(bars: Bar15[], taps: { i: number; price: number }[]): ManualChannel | null {
  if (taps.length < 3) return null;
  const [a, b, c] = taps;
  if (a.i === b.i || !bars[a.i] || !bars[b.i] || !bars[c.i]) return null;
  const [p, q] = a.i < b.i ? [a, b] : [b, a];
  const lineAtC = p.price + ((q.price - p.price) / (q.i - p.i)) * (c.i - p.i);
  const width = c.price - lineAtC;
  if (Math.abs(width) < 5) return null;
  const r = (v: number) => Math.round(v * 100) / 100;
  return { line: width > 0 ? "bottom" : "top", t1: bars[p.i].t, p1: r(p.price), t2: bars[q.i].t, p2: r(q.price), width: r(Math.abs(width)) };
}

export type SetupName = "TOP REJECTION" | "BOTTOM REJECTION" | "MIDDLE BREAK UP" | "MIDDLE BREAK DOWN";
export const SETUP_NAMES: SetupName[] = ["MIDDLE BREAK UP", "BOTTOM REJECTION", "TOP REJECTION", "MIDDLE BREAK DOWN"];
export const SETUP_LABEL: Record<SetupName, string> = {
  "TOP REJECTION": "Top rejection",
  "BOTTOM REJECTION": "Bottom rejection",
  "MIDDLE BREAK UP": "Middle-line break up",
  "MIDDLE BREAK DOWN": "Middle-line break down",
};
/** How close counts as touching a line, in points. */
export const TOUCH = 15;

export interface Signal {
  name: SetupName;
  side: "up" | "down";
  entry: number;
  stop: number;
  target: number;
  risk: number;
  reward: number;
  /** Inside 09:30–14:30, stop within 100 points and room to the target. */
  tradable: boolean;
}

/** Setups completed by candle `i` against channel `ch` (whose values are measured at `i`). */
export function readSignals(bars: Bar15[], i: number, ch: Channel): Signal[] {
  if (i < 1) return [];
  const { low: l, up: u, mid } = lineAt(ch, i);
  const m = ch.m;
  const b = bars[i];
  const prev = bars[i - 1].close;
  const raw: [SetupName, "up" | "down", number, number][] = [];
  if (prev < u - m && b.high >= u - TOUCH && b.close < u && b.close < b.open) raw.push(["TOP REJECTION", "down", Math.max(b.high, u) + 5, mid]);
  if (prev > l - m && b.low <= l + TOUCH && b.close > l && b.close > b.open) raw.push(["BOTTOM REJECTION", "up", Math.min(b.low, l) - 5, mid]);
  if (prev <= mid - m && b.close > mid + TOUCH / 2 && b.close > b.open) raw.push(["MIDDLE BREAK UP", "up", Math.min(b.low, mid) - 5, u]);
  if (prev >= mid - m && b.close < mid - TOUCH / 2 && b.close < b.open) raw.push(["MIDDLE BREAK DOWN", "down", Math.max(b.high, mid) + 5, l]);
  return raw.map(([name, side, stop0, target]) => {
    const risk = Math.max(Math.abs(b.close - stop0), 20);
    const stop = side === "up" ? b.close - risk : b.close + risk;
    const reward = (target - b.close) * (side === "up" ? 1 : -1);
    const tradable = b.time >= "09:30" && b.time <= "14:30" && risk <= 100 && reward > 0;
    return { name, side, entry: b.close, stop, target, risk, reward, tradable };
  });
}

export interface Trade {
  name: SetupName;
  index: number;
  points: number;
  result: "target" | "stop" | "day end";
}

/** Follows a signal from the next candle to the session's last candle. A candle touching both counts as the stop. */
function playOut(bars: Bar15[], i: number, s: Signal): Trade | null {
  const day = bars[i].day;
  let j = i + 1;
  for (; j < bars.length && bars[j].day === day; j++) {
    const b = bars[j];
    const stopHit = s.side === "up" ? b.low <= s.stop : b.high >= s.stop;
    const targetHit = s.side === "up" ? b.high >= s.target : b.low <= s.target;
    // A gap through a level fills at the open, not at the level.
    const dir = s.side === "up" ? 1 : -1;
    if (stopHit) {
      const fill = s.side === "up" ? Math.min(s.stop, b.open) : Math.max(s.stop, b.open);
      return { name: s.name, index: i, points: (fill - s.entry) * dir, result: "stop" };
    }
    if (targetHit) {
      const fill = s.side === "up" ? Math.max(s.target, b.open) : Math.min(s.target, b.open);
      return { name: s.name, index: i, points: (fill - s.entry) * dir, result: "target" };
    }
  }
  const lastOfDay = bars[j - 1];
  // Unfinished session: the outcome isn't known yet.
  if (j === bars.length && lastOfDay.time < "15:15") return null;
  if (j === i + 1) return null;
  return { name: s.name, index: i, points: (lastOfDay.close - s.entry) * (s.side === "up" ? 1 : -1), result: "day end" };
}

export interface SetupRecord {
  name: SetupName;
  trades: number;
  wins: number;
  targets: number;
  stops: number;
  avg: number;
  total: number;
}

export type ChannelFinder = (bars: Bar15[], n: number) => Channel | null;

/**
 * Walk-forward test: at every completed candle the channel is redrawn from earlier candles only, the
 * tradable setups are taken, and each is followed to target, stop or the session's close.
 */
export function backtest(bars: Bar15[], find: ChannelFinder, startAt = 2 * PER_DAY): { records: SetupRecord[]; trades: Trade[] } {
  const trades: Trade[] = [];
  for (let i = startAt; i < bars.length - 1; i++) {
    const ch = find(bars, i + 1);
    if (!ch) continue;
    for (const s of readSignals(bars, i, ch)) {
      if (!s.tradable) continue;
      const t = playOut(bars, i, s);
      if (t) trades.push(t);
    }
  }
  const records = SETUP_NAMES.map((name) => {
    const ts = trades.filter((t) => t.name === name);
    const total = ts.reduce((a, t) => a + t.points, 0);
    return {
      name,
      trades: ts.length,
      wins: ts.filter((t) => t.points > 0).length,
      targets: ts.filter((t) => t.result === "target").length,
      stops: ts.filter((t) => t.result === "stop").length,
      avg: ts.length ? total / ts.length : 0,
      total,
    };
  });
  return { records, trades };
}

/** What the next close has to do to trigger each setup, given the channel values for the next candle. */
export function triggers(ch: Channel, last: Bar15, nextIndex: number): { name: SetupName; text: string }[] {
  const { low, up, mid } = lineAt(ch, nextIndex);
  const r = (v: number) => Math.round(v).toLocaleString("en-IN");
  const out: { name: SetupName; text: string }[] = [];
  if (last.close <= mid) out.push({ name: "MIDDLE BREAK UP", text: `A green candle closing above ${r(mid + TOUCH / 2)} (middle ${r(mid)}). Target the top, ${r(up)}.` });
  if (last.close >= mid) out.push({ name: "MIDDLE BREAK DOWN", text: `A red candle closing below ${r(mid - TOUCH / 2)} (middle ${r(mid)}). Target the bottom, ${r(low)}.` });
  if (last.close < up) out.push({ name: "TOP REJECTION", text: `A red candle that reaches ${r(up - TOUCH)} or higher but closes below the top, ${r(up)}. Target the middle.` });
  if (last.close > low) out.push({ name: "BOTTOM REJECTION", text: `A green candle that dips to ${r(low + TOUCH)} or lower but closes above the bottom, ${r(low)}. Target the middle.` });
  return out;
}

export function position(ch: Channel, price: number, at: number): string {
  const { low, up, mid } = lineAt(ch, at);
  if (price > up) return "above the channel";
  if (price < low) return "below the channel";
  const f = (price - low) / (up - low);
  return `${price > mid ? "upper" : "lower"} half (${Math.round(f * 100)}% of the way from bottom to top)`;
}
