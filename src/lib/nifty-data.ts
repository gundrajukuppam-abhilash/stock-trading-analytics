import "server-only";
import { type Bar15, frameOf, type FrameId, parseYahoo15m, parseYahooBars } from "./nifty-channels";
import type { Ticker } from "./symbols";
import { percentileRank, realisedVol, rollingVol } from "./nifty-data-math";
import { istDate } from "./instruments";
import { marketOpen } from "./market-hours";
import type { DailyBar } from "./nifty-stats";

const YAHOO_CHART = "https://query1.finance.yahoo.com/v8/finance/chart/%5ENSEI";
export const REFRESH_SECONDS = 6 * 3600;

interface YahooChart {
  chart: {
    result?: {
      timestamp?: number[];
      indicators: { quote: { open: (number | null)[]; high: (number | null)[]; low: (number | null)[]; close: (number | null)[] }[] };
    }[];
    error?: { description?: string } | null;
  };
}

/** Parse Yahoo's chart response into IST-dated daily bars, dropping holidays and rows with missing prices. */
export function parseYahooChart(json: YahooChart): DailyBar[] {
  const r = json.chart.result?.[0];
  if (!r?.timestamp) throw new Error(json.chart.error?.description ?? "No Nifty data returned");
  const q = r.indicators.quote[0];
  const byDate = new Map<string, DailyBar>();
  r.timestamp.forEach((ts, i) => {
    const close = q.close[i];
    if (close == null || !(close > 0)) return;
    const open = q.open[i] ?? close;
    const high = Math.max(q.high[i] ?? close, open, close);
    const low = Math.min(q.low[i] ?? close, open, close);
    byDate.set(istDate(new Date(ts * 1000).toISOString()), { date: "", open, high, low, close });
  });
  return [...byDate.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, b]) => ({ ...b, date, open: r2(b.open), high: r2(b.high), low: r2(b.low), close: r2(b.close) }));
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Full daily history of the NIFTY 50 index from Yahoo Finance (which starts in September 2007). */
export async function fetchNiftyDaily(): Promise<DailyBar[]> {
  const qs = new URLSearchParams({ period1: "0", period2: String(Math.floor(Date.now() / 1000)), interval: "1d", events: "history" });
  const res = await fetch(`${YAHOO_CHART}?${qs}`, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; TradeLens/1.0)", Accept: "application/json" },
    next: { revalidate: REFRESH_SECONDS },
  });
  if (!res.ok) throw new Error(`Market data provider returned ${res.status}`);
  return parseYahooChart((await res.json()) as YahooChart);
}

/** 15-minute candles refresh every few minutes; Yahoo keeps about 60 sessions of them. */
export const INTRADAY_REFRESH_SECONDS = 120;

export async function fetchNifty15m(): Promise<Bar15[]> {
  const qs = new URLSearchParams({ interval: "15m", range: "60d" });
  const res = await fetch(`${YAHOO_CHART}?${qs}`, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; TradeLens/1.0)", Accept: "application/json" },
    next: { revalidate: INTRADAY_REFRESH_SECONDS },
  });
  if (!res.ok) throw new Error(`Market data provider returned ${res.status}`);
  return parseYahoo15m(await res.json()).map((b) => ({ ...b, open: r2(b.open), high: r2(b.high), low: r2(b.low), close: r2(b.close) }));
}

/** Latest India VIX (annualised implied volatility, in percent), or null if it can't be fetched. */
export async function fetchIndiaVix(): Promise<number | null> {
  try {
    const res = await fetch(`${YAHOO_CHART.replace("%5ENSEI", "%5EINDIAVIX")}?interval=1d&range=5d`, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; TradeLens/1.0)", Accept: "application/json" },
      next: { revalidate: INTRADAY_REFRESH_SECONDS },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { chart?: { result?: { meta?: { regularMarketPrice?: number } }[] } };
    const v = json.chart?.result?.[0]?.meta?.regularMarketPrice;
    return typeof v === "number" && v > 0 ? v : null;
  } catch {
    return null;
  }
}

/** How much history Yahoo keeps per timeframe, and how often to refresh it. */
const FRAME_QUERY: Record<FrameId, { interval: string; range?: string; refresh: number }> = {
  "5m": { interval: "5m", range: "60d", refresh: 60 },
  "15m": { interval: "15m", range: "60d", refresh: INTRADAY_REFRESH_SECONDS },
  "1h": { interval: "60m", range: "730d", refresh: INTRADAY_REFRESH_SECONDS },
  "1d": { interval: "1d", refresh: 600 },
  "1wk": { interval: "1wk", refresh: 1800 },
};
export const refreshFor = (tf: FrameId) => FRAME_QUERY[tf].refresh;

/** How long a timeframe's candles may be cached: a few seconds for intraday charts while the market is open. */
export function cacheSeconds(tf: FrameId, open = marketOpen()): number {
  return open && frameOf(tf).intraday ? LIVE_REFRESH_SECONDS : FRAME_QUERY[tf].refresh;
}
export const LIVE_REFRESH_SECONDS = 10;

/** Candles for any symbol and timeframe (daily and weekly: the full history). `fresh` skips every cache (the Refresh button). */
export async function fetchCandles(sym: Ticker, tf: FrameId, fresh = false): Promise<Bar15[]> {
  const q = FRAME_QUERY[tf];
  const qs = new URLSearchParams(q.range ? { interval: q.interval, range: q.range } : { interval: q.interval, period1: "0", period2: String(Math.floor(Date.now() / 1000)) });
  const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym.yahoo)}?${qs}`, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; TradeLens/1.0)", Accept: "application/json" },
    ...(fresh ? { cache: "no-store" as const } : { next: { revalidate: cacheSeconds(tf) } }),
  });
  if (!res.ok) throw new Error(`Market data provider returned ${res.status}`);
  return parseYahooBars(await res.json(), frameOf(tf)).map((b) => ({ ...b, open: r2(b.open), high: r2(b.high), low: r2(b.low), close: r2(b.close) }));
}

/**
 * A stock's volatility for option estimates: the annualised standard deviation of its last 20 daily returns,
 * in percent (the stock's own "VIX"). Implied volatility is usually somewhat higher, so premiums read low.
 */
export async function fetchRealisedVol(sym: Ticker): Promise<number | null> {
  try {
    const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym.yahoo)}?interval=1d&range=3mo`, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; TradeLens/1.0)", Accept: "application/json" },
      next: { revalidate: 3600 },
    });
    if (!res.ok) return null;
    const closes = parseYahooBars(await res.json(), frameOf("1d")).map((b) => b.close);
    return realisedVol(closes);
  } catch {
    return null;
  }
}

/**
 * Volatility rank, 0–100: where today's volatility sits in the last year. Nifty: India VIX against its daily
 * closes; a stock: its 20-day realised volatility against the same measure over the year. High means option
 * premiums are expensive for a buyer.
 */
export async function fetchVolRank(sym: Ticker, isIndex: boolean): Promise<number | null> {
  try {
    const ticker = isIndex ? "^INDIAVIX" : sym.yahoo;
    const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=1d&range=${isIndex ? "1y" : "2y"}`, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; TradeLens/1.0)", Accept: "application/json" },
      next: { revalidate: 3600 },
    });
    if (!res.ok) return null;
    const closes = parseYahooBars(await res.json(), frameOf("1d")).map((b) => b.close);
    return percentileRank(isIndex ? closes : rollingVol(closes).slice(-252));
  } catch {
    return null;
  }
}
