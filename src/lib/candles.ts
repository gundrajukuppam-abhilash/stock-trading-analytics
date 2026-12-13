import { istDate } from "./instruments";

export interface Candle {
  /** Candle start, ISO UTC. */
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

/** "HH:MM" of a timestamp in IST. */
export function istTime(iso: string): string {
  return new Date(new Date(iso).getTime() + 5.5 * 3600_000).toISOString().slice(11, 16);
}

/** Monday (YYYY-MM-DD) of the IST week containing the date. */
export function weekKey(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // Mon=0
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}

function aggregate(candles: Candle[], keyOf: (c: Candle) => string): (Candle & { key: string })[] {
  const out: (Candle & { key: string })[] = [];
  for (const c of candles) {
    const key = keyOf(c);
    const last = out[out.length - 1];
    if (last && last.key === key) {
      last.high = Math.max(last.high, c.high);
      last.low = Math.min(last.low, c.low);
      last.close = c.close;
      last.volume += c.volume;
    } else {
      out.push({ ...c, key });
    }
  }
  return out;
}

/** Intraday → daily candles (keyed by IST date). Input must be time-sorted. */
export const toDaily = (candles: Candle[]) => aggregate(candles, (c) => istDate(c.time));

/** Daily → weekly candles (keyed by IST Monday). Input must be time-sorted. */
export const toWeekly = (daily: Candle[]) => aggregate(daily, (c) => weekKey(istDate(c.time)));
