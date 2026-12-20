import { type Candle, toDaily } from "./candles";

/**
 * Deterministic synthetic 15-minute candles for demo mode (no Zerodha login).
 * Random walk with trending regimes so the strategy has something to find. Entirely fictional.
 */
export function syntheticM15(symbol: string, tradingDays = 420, endDate = new Date()): Candle[] {
  let seed = [...symbol].reduce((a, ch) => (a * 31 + ch.charCodeAt(0)) >>> 0, 7);
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const gauss = () => Math.sqrt(-2 * Math.log(rand() + 1e-12)) * Math.cos(2 * Math.PI * rand());

  // Walk back to collect weekdays, then generate forward.
  const days: Date[] = [];
  const d = new Date(Date.UTC(endDate.getUTCFullYear(), endDate.getUTCMonth(), endDate.getUTCDate()));
  while (days.length < tradingDays) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) days.unshift(new Date(d));
    d.setUTCDate(d.getUTCDate() - 1);
  }

  const out: Candle[] = [];
  let price = 500 + rand() * 2500;
  let drift = 0;
  for (const day of days) {
    if (rand() < 0.08) drift = (rand() - 0.5) * 0.0016; // regime change
    price *= 1 + gauss() * 0.004; // overnight gap
    for (let k = 0; k < 25; k++) {
      const mins = 9 * 60 + 15 + k * 15;
      const time = new Date(day.getTime() + (mins - 330) * 60_000).toISOString(); // IST → UTC
      const open = price;
      const close = open * (1 + drift + gauss() * 0.0028);
      const high = Math.max(open, close) * (1 + Math.abs(gauss()) * 0.0012);
      const low = Math.min(open, close) * (1 - Math.abs(gauss()) * 0.0012);
      out.push({ time, open: r(open), high: r(high), low: r(low), close: r(close), volume: Math.round(10000 + rand() * 90000) });
      price = close;
    }
  }
  return out;
}

const r = (n: number) => Math.round(n * 20) / 20;

export interface SeriesData {
  daily: Candle[];
  m15: Candle[];
  lastPrice: number;
}

async function fetchCandles(symbol: string, interval: "day" | "15minute", from: string, to: string) {
  const qs = new URLSearchParams({ symbol, interval, from, to });
  const res = await fetch(`/api/kite/candles?${qs}`, { cache: "no-store" });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? "Could not load price data");
  return json as { candles: Candle[]; lastPrice: number };
}

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

/** Daily candles from 120 days before `from` (for weekly/daily context) plus 15m candles for [from, to]. */
export async function loadSeries(symbol: string, from: string, to: string, demo: boolean): Promise<SeriesData> {
  const ctxFrom = isoDay(new Date(Date.parse(from) - 120 * 86_400_000));
  if (demo) {
    const all = syntheticM15(symbol);
    const m15 = all.filter((c) => c.time.slice(0, 10) >= from && c.time.slice(0, 10) <= to);
    const daily = toDaily(all).filter((c) => c.time.slice(0, 10) >= ctxFrom && c.time.slice(0, 10) <= to);
    return { daily, m15, lastPrice: all[all.length - 1].close };
  }
  const [daily, m15] = await Promise.all([fetchCandles(symbol, "day", ctxFrom, to), fetchCandles(symbol, "15minute", from, to)]);
  return { daily: daily.candles, m15: m15.candles, lastPrice: m15.lastPrice };
}

export interface ScanSeries {
  symbol: string;
  daily: Candle[];
  m15: Candle[];
  lastPrice: number;
}

/** Daily (~200 days) + 15-minute (~10 sessions) candles for a batch of scan-universe symbols. */
export async function loadScanBatch(symbols: string[], demo: boolean): Promise<{ series: ScanSeries[]; errors: { symbol: string; error: string }[] }> {
  if (demo) {
    const series = symbols.map((symbol) => {
      let all = syntheticM15(symbol, 150);
      if (symbol === "NSE:NIFTY 50") {
        // Put the synthetic index at a NIFTY-like level.
        const k = 24000 / all[all.length - 1].close;
        const px = (n: number) => Math.round(n * k * 20) / 20;
        all = all.map((c) => ({ ...c, open: px(c.open), high: px(c.high), low: px(c.low), close: px(c.close), volume: 0 }));
      }
      const days = [...new Set(all.map((c) => c.time.slice(0, 10)))];
      const cutoff = days[Math.max(0, days.length - 10)];
      return { symbol, daily: toDaily(all), m15: all.filter((c) => c.time.slice(0, 10) >= cutoff), lastPrice: all[all.length - 1].close };
    });
    return { series, errors: [] };
  }
  const res = await fetch(`/api/kite/scan?${new URLSearchParams({ symbols: symbols.join(",") })}`, { cache: "no-store" });
  const json = await res.json();
  if (!res.ok) throw new Error(json.error ?? "Could not load price data");
  return json;
}
