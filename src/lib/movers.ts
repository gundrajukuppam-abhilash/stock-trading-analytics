/**
 * "What's moving Nifty": per-stock contribution in index points, sector moves, breadth and volume spikes,
 * computed from 5-minute candles (Yahoo keeps ~5 sessions at this interval, so any of the last few days can be shown).
 */

/** Approximate free-float weights in NIFTY 50 (percent). NSE rebalances twice a year; points are estimates. */
export const NIFTY_WEIGHTS: Record<string, number> = {
  HDFCBANK: 12.9, ICICIBANK: 8.6, RELIANCE: 8.5, INFY: 4.8, BHARTIARTL: 4.7, LT: 3.9, ITC: 3.3, SBIN: 3.2, AXISBANK: 3.0,
  TCS: 2.9, KOTAKBANK: 2.7, "M&M": 2.6, BAJFINANCE: 2.4, HINDUNILVR: 1.9, MARUTI: 1.7, SUNPHARMA: 1.6, ETERNAL: 1.6, HCLTECH: 1.5,
  NTPC: 1.4, TITAN: 1.3, BEL: 1.3, TATASTEEL: 1.2, ULTRACEMCO: 1.2, POWERGRID: 1.1, TMPV: 1.0, TRENT: 0.9, ASIANPAINT: 0.9,
  ADANIPORTS: 0.9, BAJAJFINSV: 0.9, JSWSTEEL: 0.9, HINDALCO: 0.9, INDIGO: 0.8, GRASIM: 0.8, ONGC: 0.8, SHRIRAMFIN: 0.8, TECHM: 0.8,
  "BAJAJ-AUTO": 0.8, COALINDIA: 0.7, CIPLA: 0.7, EICHERMOT: 0.7, NESTLEIND: 0.7, HDFCLIFE: 0.7, SBILIFE: 0.7, JIOFIN: 0.7,
  ADANIENT: 0.6, APOLLOHOSP: 0.6, DRREDDY: 0.6, TATACONSUM: 0.6, WIPRO: 0.6, MAXHEALTH: 0.6,
};
export const weightOf = (code: string) => (NIFTY_WEIGHTS[code] ?? 0.6) / 100;

/** Sectoral indices shown as tiles: label and Yahoo ticker. */
export const SECTORS: [string, string][] = [
  ["Bank", "^NSEBANK"],
  ["PSU Bank", "^CNXPSUBANK"],
  ["Pvt Bank", "NIFTY_PVT_BANK.NS"],
  ["Fin Service", "NIFTY_FIN_SERVICE.NS"],
  ["IT", "^CNXIT"],
  ["Auto", "^CNXAUTO"],
  ["Energy", "^CNXENERGY"],
  ["Metal", "^CNXMETAL"],
  ["Pharma", "^CNXPHARMA"],
  ["FMCG", "^CNXFMCG"],
  ["Realty", "^CNXREALTY"],
  ["Media", "^CNXMEDIA"],
];

export interface Bar5 {
  /** Unix seconds. */
  t: number;
  /** IST date, YYYY-MM-DD. */
  day: string;
  /** Minutes since IST midnight. */
  min: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

const IST_MS = 5.5 * 3600 * 1000;

interface YahooChartJson {
  chart?: {
    result?: {
      timestamp?: number[];
      indicators?: { quote?: { open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[]; volume?: (number | null)[] }[] };
    }[];
  };
}

export function parseYahoo5m(json: YahooChartJson): Bar5[] {
  const r = json.chart?.result?.[0];
  const q = r?.indicators?.quote?.[0];
  if (!r?.timestamp || !q) return [];
  const out: Bar5[] = [];
  r.timestamp.forEach((t, i) => {
    const c = q.close?.[i];
    if (c == null || !(c > 0)) return;
    const ist = new Date(t * 1000 + IST_MS);
    out.push({
      t,
      day: ist.toISOString().slice(0, 10),
      // Snapped to the 5-minute slot (the live bar carries the current time).
      min: Math.floor((ist.getUTCHours() * 60 + ist.getUTCMinutes()) / 5) * 5,
      o: q.open?.[i] ?? c,
      h: q.high?.[i] ?? c,
      l: q.low?.[i] ?? c,
      c,
      v: q.volume?.[i] ?? 0,
    });
  });
  return out;
}

export const daysOf = (bars: Bar5[]) => [...new Set(bars.map((b) => b.day))].sort();

/** Close of the day before `day`, and the bars of `day`. */
export function dayWindow(bars: Bar5[], day: string): { prevClose: number | null; today: Bar5[]; before: Bar5[] } {
  const before = bars.filter((b) => b.day < day);
  return { prevClose: before.length ? before[before.length - 1].c : null, today: bars.filter((b) => b.day === day), before };
}

export interface StockMove {
  code: string;
  price: number;
  prevClose: number;
  /** Fraction, 0.01 = +1%. */
  change: number;
  /** Estimated Nifty points added by this stock. */
  points: number;
  weight: number;
  /** Today's volume so far vs the average of earlier days up to the same time (1 = normal). */
  volRatio: number | null;
  volume: number;
  aboveVwap: boolean | null;
}

export interface Spike {
  code: string;
  /** Unix seconds of the 5-minute bar. */
  t: number;
  /** Bar volume vs the usual volume for this 5-minute slot. */
  ratio: number;
  /** Bar's own move, fraction. */
  move: number;
  /** Change on the day at that bar, fraction. */
  dayChange: number;
  price: number;
  vwap: "above" | "below" | "at";
  call: "Buy CE" | "Buy PE" | "Watch";
}

/** Usual volume at each 5-minute slot and cumulative by slot, averaged over earlier days. */
function usual(before: Bar5[]): { slot: Map<number, number>; cum: Map<number, number> } {
  const days = daysOf(before);
  const slotSum = new Map<number, number>();
  const cumSum = new Map<number, number>();
  for (const d of days) {
    let run = 0;
    for (const b of before.filter((x) => x.day === d)) {
      run += b.v;
      slotSum.set(b.min, (slotSum.get(b.min) ?? 0) + b.v);
      cumSum.set(b.min, (cumSum.get(b.min) ?? 0) + run);
    }
  }
  const n = days.length || 1;
  const div = (m: Map<number, number>) => new Map([...m].map(([k, v]) => [k, v / n]));
  return { slot: div(slotSum), cum: div(cumSum) };
}

export function callFor(move: number, vwap: Spike["vwap"]): Spike["call"] {
  if (move > 0 && vwap === "above") return "Buy CE";
  if (move < 0 && vwap === "below") return "Buy PE";
  return "Watch";
}

/** One stock's move, contribution and volume spikes for `day`. */
export function analyseStock(code: string, bars: Bar5[], day: string, niftyPrevClose: number, minSpike = 2): { move: StockMove | null; spikes: Spike[] } {
  const { prevClose, today, before } = dayWindow(bars, day);
  if (!prevClose || today.length === 0) return { move: null, spikes: [] };
  const u = usual(before.filter((b) => daysOf(before).slice(-4).includes(b.day)));
  const spikes: Spike[] = [];
  let pv = 0;
  let vol = 0;
  let vwap = 0;
  for (const b of today) {
    pv += ((b.h + b.l + b.c) / 3) * b.v;
    vol += b.v;
    vwap = vol > 0 ? pv / vol : b.c;
    const typical = u.slot.get(b.min);
    if (typical && typical > 0 && b.v / typical >= minSpike) {
      const side: Spike["vwap"] = Math.abs(b.c - vwap) / vwap < 0.0005 ? "at" : b.c > vwap ? "above" : "below";
      const move = b.c / b.o - 1;
      spikes.push({ code, t: b.t, ratio: b.v / typical, move, dayChange: b.c / prevClose - 1, price: b.c, vwap: side, call: callFor(move, side) });
    }
  }
  const last = today[today.length - 1];
  const change = last.c / prevClose - 1;
  const w = weightOf(code);
  const usualCum = u.cum.get(last.min);
  return {
    move: {
      code,
      price: last.c,
      prevClose,
      change,
      points: w * change * niftyPrevClose,
      weight: w,
      volRatio: usualCum && usualCum > 0 ? vol / usualCum : null,
      volume: vol,
      aboveVwap: vol > 0 ? last.c >= vwap : null,
    },
    spikes,
  };
}

export interface SectorMove {
  name: string;
  change: number;
  level: number;
}

export interface MoversData {
  day: string;
  days: string[];
  live: boolean;
  nifty: { price: number; prevClose: number; change: number; points: number; line: { t: number; c: number }[] };
  stocks: StockMove[];
  sectors: SectorMove[];
  spikes: Spike[];
  breadth: { up: number; down: number };
  /** Share of the total absolute points moved by the top 5 stocks. */
  top5Share: number;
  /** All 50 stocks' volume vs usual at this time, weighted by index weight. */
  volRatio: number | null;
  /** Busiest Nifty price zones over the last few sessions. */
  volZones?: VolumeZone[];
  updatedAt: number;
}

/** Group stocks into the index's industry buckets for "sector points". */
export function sectorPoints(stocks: StockMove[], industryOf: (code: string) => string): { name: string; points: number }[] {
  const m = new Map<string, number>();
  for (const s of stocks) m.set(industryOf(s.code), (m.get(industryOf(s.code)) ?? 0) + s.points);
  return [...m].map(([name, points]) => ({ name, points })).sort((a, b) => b.points - a.points);
}

export function summarise(stocks: StockMove[]): Pick<MoversData, "breadth" | "top5Share" | "volRatio"> {
  const up = stocks.filter((s) => s.change > 0).length;
  const down = stocks.filter((s) => s.change < 0).length;
  const abs = stocks.map((s) => Math.abs(s.points)).sort((a, b) => b - a);
  const total = abs.reduce((a, b) => a + b, 0);
  const top5 = abs.slice(0, 5).reduce((a, b) => a + b, 0);
  const withVol = stocks.filter((s) => s.volRatio != null);
  const wsum = withVol.reduce((a, s) => a + s.weight, 0);
  return {
    breadth: { up, down },
    top5Share: total > 0 ? top5 / total : 0,
    volRatio: wsum > 0 ? withVol.reduce((a, s) => a + s.weight * (s.volRatio as number), 0) / wsum : null,
  };
}

/** A Nifty price zone and how much of the recent trading (by index weight, vs each stock's normal) happened there. */
export interface VolumeZone {
  /** Middle of the zone. */
  price: number;
  /** Share of all activity in the window, 0–1. */
  share: number;
}

/**
 * Where Nifty traded most over the last sessions: every 5-minute slot's activity (the 50 stocks' volume vs
 * each one's own average 5-minute volume, weighted by index weight) is put in the `bin`-point zone of Nifty's
 * close in that slot. Returns zones busiest first.
 */
export function volumeZones(nifty: Bar5[], stocks: { code: string; bars: Bar5[] }[], bin = 25): VolumeZone[] {
  const priceAt = new Map(nifty.map((b) => [`${b.day}|${b.min}`, b.c]));
  const zones = new Map<number, number>();
  let total = 0;
  for (const s of stocks) {
    const vols = s.bars.filter((b) => b.v > 0);
    if (!vols.length) continue;
    const avg = vols.reduce((a, b) => a + b.v, 0) / vols.length;
    const w = weightOf(s.code);
    for (const b of vols) {
      const p = priceAt.get(`${b.day}|${b.min}`);
      if (p == null) continue;
      const z = Math.floor(p / bin) * bin + bin / 2;
      const a = (w * b.v) / avg;
      zones.set(z, (zones.get(z) ?? 0) + a);
      total += a;
    }
  }
  if (!total) return [];
  return [...zones].map(([price, a]) => ({ price, share: a / total })).sort((x, y) => y.share - x.share);
}
