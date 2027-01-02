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

export type FrameId = "5m" | "15m" | "1h" | "1d" | "1wk";

/**
 * A timeframe and the size of a "point" in it. The rules were written for Nifty on 15-minute candles, in
 * index points; for another stock or timeframe every point distance is multiplied by `scale` (that chart's
 * typical candle size against Nifty's 15-minute one), so the rules keep the same shape. Nifty 15m is scale 1.
 */
export interface Frame {
  id: FrameId;
  /** "15-min", "daily", ... */
  label: string;
  /** Candle length in seconds; a daily candle is the 6¼-hour session, a weekly one Monday 09:15 to Friday's close. */
  seconds: number;
  /** Intraday frames are traded inside one session; daily and weekly ones are held for up to `maxHold` candles. */
  intraday: boolean;
  /** Candles in a full session (intraday). */
  perDay: number;
  /** First and last candle start times of a session (intraday). */
  first: string;
  last: string;
  /** Setups are taken only on candles that close in this window (intraday). */
  tradeFrom: string;
  tradeTo: string;
  /** Daily / weekly: the most candles a trade is held. */
  maxHold: number;
  /** Multiplier for every point distance in the rules. */
  scale: number;
}

const BASE_FRAMES: Record<FrameId, Omit<Frame, "scale">> = {
  "5m": { id: "5m", label: "5-min", seconds: 300, intraday: true, perDay: 75, first: "09:15", last: "15:25", tradeFrom: "09:30", tradeTo: "14:30", maxHold: 0 },
  "15m": { id: "15m", label: "15-min", seconds: 900, intraday: true, perDay: 25, first: "09:15", last: "15:15", tradeFrom: "09:30", tradeTo: "14:30", maxHold: 0 },
  "1h": { id: "1h", label: "1-hour", seconds: 3600, intraday: true, perDay: 7, first: "09:15", last: "15:15", tradeFrom: "10:15", tradeTo: "14:15", maxHold: 0 },
  "1d": { id: "1d", label: "daily", seconds: 22500, intraday: false, perDay: 1, first: "09:15", last: "09:15", tradeFrom: "", tradeTo: "", maxHold: 5 },
  "1wk": { id: "1wk", label: "weekly", seconds: 4 * 86400 + 22500, intraday: false, perDay: 1, first: "09:15", last: "09:15", tradeFrom: "", tradeTo: "", maxHold: 4 },
};
export const FRAME_IDS = Object.keys(BASE_FRAMES) as FrameId[];

export const frameOf = (id: FrameId, scale = 1): Frame => ({ ...BASE_FRAMES[id], scale });
/** The rules exactly as written: Nifty, 15-minute candles. */
export const NIFTY_15M: Frame = frameOf("15m", 1);

/** Nifty's median 15-minute candle (high − low), in points, that the rules' point values were sized for. */
export const REFERENCE_RANGE = 40;

/** The scale for a chart: its median candle range over the last 300 candles against Nifty's 15-minute one. */
export function scaleFor(bars: Bar15[]): number {
  const r = bars
    .slice(-300)
    .map((b) => b.high - b.low)
    .filter((x) => x > 0)
    .sort((a, b) => a - b);
  if (!r.length) return 1;
  return r[r.length >> 1] / REFERENCE_RANGE;
}

const minutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
/** Candles from the session's first candle to `hm` (0 for the first). */
export const candleOf = (f: Frame, hm: string) => Math.round(((minutes(hm) - minutes(f.first)) * 60) / f.seconds);
/** Candles still to come in the session after the one starting at `hm`. */
export const candlesLeft = (f: Frame, hm: string) => Math.max(0, Math.round(((minutes(f.last) - minutes(hm)) * 60) / f.seconds));

export function istParts(t: number): { day: string; time: string } {
  const s = new Date((t + IST) * 1000).toISOString();
  return { day: s.slice(0, 10), time: s.slice(11, 16) };
}

interface YahooIntraday {
  chart?: { result?: { timestamp?: number[]; indicators?: { quote?: { open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[] }[] } }[] };
}

/** Yahoo's 15-minute chart JSON → candles. Drops the 15:30 closing tick and any gaps. */
export function parseYahoo15m(json: YahooIntraday): Bar15[] {
  return parseYahooBars(json, NIFTY_15M);
}

/** Monday of the week `day` falls in. */
function mondayOf(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

/**
 * Yahoo chart JSON → candles for any frame. Intraday candles outside the session (the closing tick) are
 * dropped; daily candles are keyed by date and weekly ones by their Monday, each starting 09:15 IST.
 */
export function parseYahooBars(json: YahooIntraday, f: Frame): Bar15[] {
  if (!f.intraday) return parseYahooDaily(json, f);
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
    if (time < f.first || time > f.last) return;
    const prev = out[out.length - 1];
    if (prev && prev.t === t) out.pop();
    out.push({ t, day, time, open: o, high: h, low: l, close: c });
  });
  return out;
}

function parseYahooDaily(json: YahooIntraday, f: Frame): Bar15[] {
  const r = json.chart?.result?.[0];
  const q = r?.indicators?.quote?.[0];
  if (!r?.timestamp || !q) throw new Error("Unexpected chart response");
  const byKey = new Map<string, Bar15>();
  r.timestamp.forEach((t, i) => {
    const o = q.open?.[i];
    const h = q.high?.[i];
    const l = q.low?.[i];
    const c = q.close?.[i];
    if (o == null || h == null || l == null || c == null || !(c > 0)) return;
    const date = istParts(t).day;
    const day = f.id === "1wk" ? mondayOf(date) : date;
    const start = Date.parse(`${day}T09:15:00+05:30`) / 1000;
    byKey.set(day, { t: start, day, time: "09:15", open: o, high: Math.max(h, o, c), low: Math.min(l, o, c), close: c });
  });
  return [...byKey.values()].sort((a, b) => a.t - b.t);
}

/** When a candle is over: its length, but an intraday candle never runs past the 15:30 close. */
export function candleEnd(b: Bar15, f: Frame = NIFTY_15M): number {
  const end = b.t + f.seconds;
  return f.intraday ? Math.min(end, Date.parse(`${b.day}T15:30:00+05:30`) / 1000) : end;
}

/** Candles that are over at `nowSeconds`. */
export function completed(bars: Bar15[], nowSeconds: number, f: Frame = NIFTY_15M): Bar15[] {
  let n = bars.length;
  while (n > 0 && candleEnd(bars[n - 1], f) > nowSeconds) n--;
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

/** Daily / weekly frames: the short channel looks back this many candles and anchors in the latest half. */
export const SHORT_LOOKBACK = 50;

/**
 * Intraday channel: swings of 2 candles each side from yesterday's open, anchored today; else a best-fit
 * line. On daily and weekly candles (the "short channel"): the last 50 candles, anchored in the last 25.
 */
export function intradayChannel(bars: Bar15[], n = bars.length, f: Frame = NIFTY_15M): Channel | null {
  if (n < 10) return null;
  const { dayStart, prevStart } = f.intraday ? dayStarts(bars, n) : { dayStart: Math.max(0, n - SHORT_LOOKBACK / 2), prevStart: Math.max(0, n - SHORT_LOOKBACK) };
  const p = (v: number) => v * f.scale;
  const ch = swingChannel(bars, n, { k: 2, from: prevStart, anchorFrom: dayStart, minGap: 3, minWidth: p(40), maxWidth: p(350), brokenBy: p(10) });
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
  if (hi - lo < p(40) || hi - lo > p(350)) return null;
  return { kind: "best fit", i0: s, m, at: n - 1, low: fit(n - 1) + lo, up: fit(n - 1) + hi };
}

export const BROAD_DAYS = 20;

/** The broad channels on Nifty 15-minute candles look back this many candles (20 sessions). */
export const BROAD_CANDLES = BROAD_DAYS * PER_DAY;

/**
 * How far back the broad channels look on each timeframe, sized to what that chart shows by default, so the
 * channel fits the candles on screen: 4 sessions of 5-min, 20 sessions of 15-min, 40 of 1-hour, about a year
 * of daily and three years of weekly candles.
 */
export const BROAD_LOOKBACK: Record<FrameId, number> = { "5m": 300, "15m": BROAD_CANDLES, "1h": 280, "1d": 250, "1wk": 156 };

const broadRule = (bars: Bar15[], n: number, dir: "rising" | "falling", f: Frame, look = BROAD_LOOKBACK[f.id]): SwingRule => {
  const from = Math.max(0, n - look);
  const p = (v: number) => v * f.scale;
  // Swing size and the gap between the two anchors grow with the lookback (10 and 50 candles at 15-min).
  const k = Math.max(3, Math.round((10 * look) / BROAD_CANDLES));
  const minGap = Math.max(10, Math.round((50 * look) / BROAD_CANDLES));
  // No wider than 60% of the range in the window, so the channel hugs the candles rather than boxing them.
  let hi = -Infinity;
  let lo = Infinity;
  for (let j = from; j < n; j++) {
    hi = Math.max(hi, bars[j].high);
    lo = Math.min(lo, bars[j].low);
  }
  return { k, from, anchorFrom: from, minGap, minWidth: p(100), maxWidth: Math.min(p(1500), f.id === "15m" ? Infinity : 0.6 * (hi - lo)), brokenBy: p(30), dirs: [dir], touchTol: p(25) };
};

/**
 * Rising channel over the broad lookback (20 sessions on 15-min): the unbroken line through two swing lows (10 candles each
 * side, at least 2 sessions apart) that the most swing lows touch.
 */
export function risingChannel(bars: Bar15[], n = bars.length, f: Frame = NIFTY_15M): Channel | null {
  return broadChannel(bars, n, "rising", f);
}

function broadChannel(bars: Bar15[], n: number, dir: "rising" | "falling", f: Frame): Channel | null {
  return swingChannel(bars, n, broadRule(bars, n, dir, f));
}

/** Falling channel over the last 20 sessions: the unbroken line through two swing highs that the most swing highs touch. */
export function fallingChannel(bars: Bar15[], n = bars.length, f: Frame = NIFTY_15M): Channel | null {
  return broadChannel(bars, n, "falling", f);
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
export function channelFromTaps(bars: Bar15[], taps: { i: number; price: number }[], f: Frame = NIFTY_15M): ManualChannel | null {
  if (taps.length < 3) return null;
  const [a, b, c] = taps;
  if (a.i === b.i || !bars[a.i] || !bars[b.i] || !bars[c.i]) return null;
  const [p, q] = a.i < b.i ? [a, b] : [b, a];
  const lineAtC = p.price + ((q.price - p.price) / (q.i - p.i)) * (c.i - p.i);
  const width = c.price - lineAtC;
  if (Math.abs(width) < 5 * f.scale) return null;
  const r = (v: number) => Math.round(v * 100) / 100;
  return { line: width > 0 ? "bottom" : "top", t1: bars[p.i].t, p1: r(p.price), t2: bars[q.i].t, p2: r(q.price), width: r(Math.abs(width)) };
}

/** The four channel setups. */
export type ChannelSetup = "TOP REJECTION" | "BOTTOM REJECTION" | "MIDDLE BREAK UP" | "MIDDLE BREAK DOWN";
/** Setups on the day's own levels (day-levels.ts): a failed break of yesterday's high/low, and the opening range break. */
export type LevelSetup = "PDL TRAP" | "PDH TRAP" | "OR BREAK UP" | "OR BREAK DOWN";
export type SetupName = ChannelSetup | LevelSetup;
export const SETUP_NAMES: ChannelSetup[] = ["MIDDLE BREAK UP", "BOTTOM REJECTION", "TOP REJECTION", "MIDDLE BREAK DOWN"];
export const LEVEL_SETUPS: LevelSetup[] = ["PDL TRAP", "OR BREAK UP", "PDH TRAP", "OR BREAK DOWN"];
export const SETUP_LABEL: Record<SetupName, string> = {
  "TOP REJECTION": "Top rejection",
  "BOTTOM REJECTION": "Bottom rejection",
  "MIDDLE BREAK UP": "Middle-line break up",
  "MIDDLE BREAK DOWN": "Middle-line break down",
  "PDL TRAP": "Failed breakdown (PDL trap)",
  "PDH TRAP": "Failed breakout (PDH trap)",
  "OR BREAK UP": "Opening range break up",
  "OR BREAK DOWN": "Opening range break down",
};
/** How close counts as touching a line, in points. */
export const TOUCH = 15;
/** Stops are at least this far and at most this far from the entry, in points (Nifty 15m). */
export const MIN_RISK = 20;
export const MAX_RISK = 100;
export const touchFor = (f: Frame) => TOUCH * f.scale;

export interface Signal {
  name: SetupName;
  side: "up" | "down";
  entry: number;
  stop: number;
  target: number;
  risk: number;
  reward: number;
  /** Inside the trading window (09:30–14:30 on 15-min), stop within 100 points (scaled) and room to the target. */
  tradable: boolean;
}

/** Setups completed by candle `i` against channel `ch` (whose values are measured at `i`). */
export function readSignals(bars: Bar15[], i: number, ch: Channel, f: Frame = NIFTY_15M): Signal[] {
  if (i < 1) return [];
  const p = (v: number) => v * f.scale;
  const TOUCH = touchFor(f);
  const { low: l, up: u, mid } = lineAt(ch, i);
  const m = ch.m;
  const b = bars[i];
  const prev = bars[i - 1].close;
  const raw: [SetupName, "up" | "down", number, number][] = [];
  if (prev < u - m && b.high >= u - TOUCH && b.close < u && b.close < b.open) raw.push(["TOP REJECTION", "down", Math.max(b.high, u) + p(5), mid]);
  if (prev > l - m && b.low <= l + TOUCH && b.close > l && b.close > b.open) raw.push(["BOTTOM REJECTION", "up", Math.min(b.low, l) - p(5), mid]);
  if (prev <= mid - m && b.close > mid + TOUCH / 2 && b.close > b.open) raw.push(["MIDDLE BREAK UP", "up", Math.min(b.low, mid) - p(5), u]);
  if (prev >= mid - m && b.close < mid - TOUCH / 2 && b.close < b.open) raw.push(["MIDDLE BREAK DOWN", "down", Math.max(b.high, mid) + p(5), l]);
  return raw.map(([name, side, stop0, target]) => {
    const risk = Math.max(Math.abs(b.close - stop0), p(MIN_RISK));
    const stop = side === "up" ? b.close - risk : b.close + risk;
    const reward = (target - b.close) * (side === "up" ? 1 : -1);
    const inWindow = !f.intraday || (b.time >= f.tradeFrom && b.time <= f.tradeTo);
    const tradable = inWindow && risk <= p(MAX_RISK) && reward > 0;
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
function playOut(bars: Bar15[], i: number, s: Signal, f: Frame): Trade | null {
  const day = bars[i].day;
  const inHold = (j: number) => (f.intraday ? bars[j].day === day : j <= i + f.maxHold);
  let j = i + 1;
  for (; j < bars.length && inHold(j); j++) {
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
  // Unfinished session (or hold): the outcome isn't known yet.
  if (j === bars.length && (f.intraday ? lastOfDay.time < f.last : j <= i + f.maxHold)) return null;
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

/** The walk-forward test covers at most this many of the latest candles. */
export const BACKTEST_CANDLES = 1500;

/**
 * Walk-forward test: at every completed candle the channel is redrawn from earlier candles only, the
 * tradable setups are taken, and each is followed to target, stop or the session's close.
 */
export function backtest(
  bars: Bar15[],
  find: ChannelFinder,
  startAt = Math.max(2 * PER_DAY, bars.length - BACKTEST_CANDLES),
  f: Frame = NIFTY_15M,
): { records: SetupRecord[]; trades: Trade[] } {
  const trades: Trade[] = [];
  for (let i = startAt; i < bars.length - 1; i++) {
    const ch = find(bars, i + 1);
    if (!ch) continue;
    for (const s of readSignals(bars, i, ch, f)) {
      if (!s.tradable) continue;
      const t = playOut(bars, i, s, f);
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
export function triggers(ch: Channel, last: Bar15, nextIndex: number, f: Frame = NIFTY_15M): { name: SetupName; text: string }[] {
  const { low, up, mid } = lineAt(ch, nextIndex);
  const r = px;
  const TOUCH = touchFor(f);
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

/**
 * A price with as many decimals as it needs: none for Nifty, two for a ₹200 stock. For a distance, pass the
 * price it is measured on as `ref`, so a 15-point Nifty move reads "15", not "15.00".
 */
export function px(v: number, ref = v): string {
  const a = Math.abs(ref);
  const d = a >= 5000 ? 0 : a >= 500 ? 1 : 2;
  return v.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
}
