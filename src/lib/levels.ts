/**
 * Key Nifty levels for a session, with every signal that backs each one:
 *   Channel – a parallel channel line (any timeframe), S/R – swing highs / lows, yesterday's high / low,
 *   OI – a CE wall or PE floor strike, σ – the day's average move and 1σ, Volume – a busy price zone.
 * Signals within MERGE points of each other make one level; a level is listed when 2+ kinds of signal agree.
 * Then the user picks a strategy, and the levels turn into strikes, stop, target and size (strategy-plans.ts).
 */
import type { VolumeZone } from "./movers";

export type Source = "Channel" | "S/R" | "OI" | "σ" | "Volume";
export const SOURCES: Source[] = ["Channel", "S/R", "OI", "σ", "Volume"];
/** Signals this close make one level. */
export const MERGE = 15;
/** An OI strike or volume bin this close joins a level. */
export const ROUND = 25;

export interface Signal {
  price: number;
  src: Source;
  why: string;
}

export interface Level {
  /** 1 = the highest level shown. */
  n: number;
  price: number;
  kind: "Resistance" | "Support";
  /** One entry per kind of signal (the nearest of that kind). */
  sources: Signal[];
  /** Kinds of signal backing it (1–5). */
  strength: number;
}

export interface Bar {
  day: string;
  time: string;
  high: number;
  low: number;
  close: number;
}

const lvl = (n: number) => Math.round(n).toLocaleString("en-IN");
const dm = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

/** Prices the market turned at 2+ times: swing highs / lows (extreme of `k` candles each side) within MERGE / 2 of each other. */
export function swingSignals(bars: Bar[], k = 3): Signal[] {
  const pts: { price: number; hi: boolean; day: string }[] = [];
  for (let i = k; i < bars.length - k; i++) {
    const win = bars.slice(i - k, i + k + 1);
    if (bars[i].high >= Math.max(...win.map((b) => b.high))) pts.push({ price: bars[i].high, hi: true, day: bars[i].day });
    if (bars[i].low <= Math.min(...win.map((b) => b.low))) pts.push({ price: bars[i].low, hi: false, day: bars[i].day });
  }
  // Group touches of the same price.
  const groups: { price: number; hi: boolean; days: string[]; n: number }[] = [];
  for (const p of pts.sort((a, b) => a.price - b.price)) {
    const g = groups.find((x) => Math.abs(x.price - p.price) <= MERGE / 2);
    if (g) {
      g.n++;
      g.days.push(p.day);
    } else groups.push({ price: p.price, hi: p.hi, days: [p.day], n: 1 });
  }
  // A single swing isn't a level by itself; a price that turned the market 2+ times is.
  return groups.filter((g) => g.n >= 2).map((g) => ({
    price: g.price,
    src: "S/R" as const,
    why: `${g.hi ? "rejected" : "held"} ${g.n}× (last ${dm(g.days[g.days.length - 1])})`,
  }));
}

export interface LevelInputs {
  spot: number;
  /** Channel lines at the session to plan, e.g. { label: "Falling 15m", low, mid, up }. */
  channels: { label: string; low: number; mid: number; up: number }[];
  /** Recent completed candles (about 10 sessions) for swing highs / lows. */
  bars: Bar[];
  /** The previous session's high and low (for tomorrow: today's). */
  pdh: number | null;
  pdl: number | null;
  oi: { ceWalls: number[]; peWalls: number[] } | null;
  /** Reference close and the day's average move / 1σ as fractions. */
  sigma: { ref: number; avg: number; sd: number } | null;
  volZones: VolumeZone[] | null;
  /** Only levels within this many points of spot. */
  reach: number;
  /** Day word for the S/R why text ("today's" / "yesterday's"). */
  prevWord: string;
}

export function signals(x: LevelInputs): Signal[] {
  const out: Signal[] = [];
  for (const c of x.channels) {
    out.push({ price: c.up, src: "Channel", why: `${c.label} top` }, { price: c.mid, src: "Channel", why: `${c.label} middle` }, { price: c.low, src: "Channel", why: `${c.label} bottom` });
  }
  out.push(...swingSignals(x.bars));
  if (x.pdh != null) out.push({ price: x.pdh, src: "S/R", why: `${x.prevWord} high` });
  if (x.pdl != null) out.push({ price: x.pdl, src: "S/R", why: `${x.prevWord} low` });
  for (const k of x.oi?.ceWalls ?? []) out.push({ price: k, src: "OI", why: `${k} CE wall` });
  for (const k of x.oi?.peWalls ?? []) out.push({ price: k, src: "OI", why: `${k} PE floor` });
  if (x.sigma) {
    const { ref, avg, sd } = x.sigma;
    out.push(
      { price: ref * (1 + avg), src: "σ", why: `Day avg ${lvl(ref * (1 + avg))}` },
      { price: ref * (1 - avg), src: "σ", why: `Day avg ${lvl(ref * (1 - avg))}` },
      { price: ref * (1 + sd), src: "σ", why: `Day +1σ ${lvl(ref * (1 + sd))}` },
      { price: ref * (1 - sd), src: "σ", why: `Day −1σ ${lvl(ref * (1 - sd))}` },
    );
  }
  const zones = x.volZones ?? [];
  if (zones.length) {
    // The busiest zones: top 5 with at least 60% of the busiest one's activity.
    const top = zones[0].share;
    zones.slice(0, 5).forEach((z, i) => {
      if (z.share >= 0.6 * top) out.push({ price: z.price, src: "Volume", why: i === 0 ? "busiest price zone" : `busy zone (${Math.round(z.share * 100)}%)` });
    });
  }
  return out.filter((s) => Number.isFinite(s.price) && Math.abs(s.price - x.spot) <= x.reach);
}

/**
 * Cluster signals into levels. Each level sits at the average of its signals. Kept: 2+ kinds of signal;
 * if a side of spot is left with none, its nearest single-kind level is kept so there is always a level each side.
 */
export function buildLevels(x: LevelInputs): Level[] {
  const sig = signals(x).sort((a, b) => a.price - b.price);
  // Exact turning prices (channels, S/R, σ) cluster first; OI strikes and volume bins are round numbers
  // (50-pt strikes, 25-pt bins), so they join the nearest cluster within ROUND points, else form their own.
  const exact = sig.filter((s) => s.src !== "OI" && s.src !== "Volume");
  const round = sig.filter((s) => s.src === "OI" || s.src === "Volume");
  const groups: Signal[][] = [];
  for (const s of exact) {
    const g = groups[groups.length - 1];
    if (g && s.price - g[0].price <= MERGE) g.push(s);
    else groups.push([s]);
  }
  const centre = (g: Signal[]) => g.reduce((a, s) => a + s.price, 0) / g.length;
  const centres = groups.map(centre);
  const loose: Signal[][] = [];
  for (const s of round) {
    let best = -1;
    centres.forEach((c, i) => {
      if (Math.abs(c - s.price) <= ROUND && (best < 0 || Math.abs(c - s.price) < Math.abs(centres[best] - s.price))) best = i;
    });
    if (best >= 0) groups[best].push(s);
    else {
      const g = loose.find((l) => Math.abs(l[0].price - s.price) <= MERGE);
      if (g) g.push(s);
      else loose.push([s]);
    }
  }
  // Clusters that ended up within MERGE of each other are one level.
  const raw = [...groups.map((g, i) => ({ g, price: centres[i] })), ...loose.map((g) => ({ g, price: centre(g) }))].sort((a, b) => a.price - b.price);
  const joined: { g: Signal[]; price: number }[] = [];
  for (const c of raw) {
    const p = joined[joined.length - 1];
    if (p && c.price - p.price <= MERGE) {
      const ex = [...p.g, ...c.g].filter((s) => s.src !== "OI" && s.src !== "Volume");
      p.g = [...p.g, ...c.g];
      p.price = ex.length ? centre(ex) : centre(p.g);
    } else joined.push({ ...c });
  }
  const all = joined.map(({ g, price }) => {
    const best = new Map<Source, Signal>();
    for (const s of g) {
      const b = best.get(s.src);
      if (!b || Math.abs(s.price - price) < Math.abs(b.price - price)) best.set(s.src, s);
    }
    const sources = SOURCES.filter((k) => best.has(k)).map((k) => best.get(k)!);
    return { price, sources, strength: sources.length };
  });
  // Too close to spot to act on is dropped.
  const usable = all.filter((l) => Math.abs(l.price - x.spot) > MERGE);
  let keep = usable.filter((l) => l.strength >= 2);
  for (const above of [true, false]) {
    if (!keep.some((l) => (above ? l.price > x.spot : l.price < x.spot))) {
      const side = usable.filter((l) => (above ? l.price > x.spot : l.price < x.spot)).sort((a, b) => Math.abs(a.price - x.spot) - Math.abs(b.price - x.spot));
      if (side[0]) keep.push(side[0]);
    }
  }
  keep = keep.sort((a, b) => b.price - a.price);
  return keep.map((l, i) => ({ n: i + 1, price: Math.round(l.price), kind: l.price > x.spot ? "Resistance" : "Support", sources: l.sources, strength: l.strength }));
}

export interface SwingMark {
  /** Index into the bars passed in. */
  i: number;
  price: number;
  hi: boolean;
  /** HH / LH on swing highs, HL / LL on swing lows. */
  label: "HH" | "LH" | "HL" | "LL";
}

/** The last two swing highs and two swing lows (3 candles each side), each labelled against the swing before it. */
export function swingMarks(bars: Bar[], k = 3): SwingMark[] {
  const sw = [] as { i: number; hi: boolean; p: number }[];
  for (let i = k; i < bars.length - k; i++) {
    const win = bars.slice(i - k, i + k + 1);
    if (bars[i].high >= Math.max(...win.map((b) => b.high))) sw.push({ i, hi: true, p: bars[i].high });
    if (bars[i].low <= Math.min(...win.map((b) => b.low))) sw.push({ i, hi: false, p: bars[i].low });
  }
  const out: SwingMark[] = [];
  for (const hi of [true, false]) {
    const three = sw.filter((s) => s.hi === hi).slice(-3);
    for (let q = 1; q < three.length; q++) {
      const up = three[q].p > three[q - 1].p;
      out.push({ i: three[q].i, price: three[q].p, hi, label: hi ? (up ? "HH" : "LH") : up ? "HL" : "LL" });
    }
  }
  return out;
}

/**
 * How many candles the price action is read over on each timeframe: 2 sessions of 5-min, 3 of 15-min,
 * 10 of 1-hour, about 3 months of daily and a year of weekly candles.
 */
export const PRICE_ACTION_CANDLES: Record<"5m" | "15m" | "1h" | "1d" | "1wk", number> = { "5m": 150, "15m": 75, "1h": 70, "1d": 60, "1wk": 52 };

/** Price action in a few words, from the last swing highs and lows. */
export function priceAction(bars: Bar[]): string {
  const m = swingMarks(bars);
  const h = m.filter((s) => s.hi).at(-1);
  const l = m.filter((s) => !s.hi).at(-1);
  if (!h || !l) return "not enough swings yet";
  const hh = h.label === "HH";
  const hl = l.label === "HL";
  if (hh && hl) return "higher highs and higher lows";
  if (!hh && !hl) return "lower highs and lower lows";
  if (!hh && hl) return "lower highs, higher lows: squeezing";
  return "higher highs, lower lows: widening";
}

/** Circled number for a level. */
export const circled = (n: number) => (n >= 1 && n <= 20 ? String.fromCharCode(0x2460 + n - 1) : `#${n}`);
