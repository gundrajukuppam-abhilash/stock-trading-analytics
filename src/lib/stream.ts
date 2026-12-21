/**
 * Live ticks into candles: folds the latest traded price into the candle that is forming now (or starts a new
 * one), so the chart and the call update between candle downloads.
 */
import { type Bar15, type Frame, istParts } from "./nifty-channels";

const minutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/** Start time (HH:MM IST) of the intraday candle containing `time`, or null outside the session. */
export function candleStartAt(f: Frame, time: string): string | null {
  const step = f.seconds / 60;
  const t = minutes(time);
  const first = minutes(f.first);
  if (t < first || t >= minutes(f.last) + step) return null;
  return hhmm(first + Math.floor((t - first) / step) * step);
}

/** `bars` with a tick at `price` (Unix seconds `at`) folded in. Intraday frames only; otherwise unchanged. */
export function withTick(bars: Bar15[], price: number, at: number, f: Frame): Bar15[] {
  if (!f.intraday || !bars.length || !(price > 0)) return bars;
  const { day, time } = istParts(at);
  const start = candleStartAt(f, time);
  if (!start) return bars;
  const last = bars[bars.length - 1];
  if (last.day === day && last.time === start) {
    const next = { ...last, high: Math.max(last.high, price), low: Math.min(last.low, price), close: price };
    return [...bars.slice(0, -1), next];
  }
  // A candle the download doesn't have yet: start it from this tick.
  if (last.day > day || (last.day === day && last.time > start)) return bars;
  const t = at - ((minutes(time) - minutes(start)) * 60 + (at % 60));
  return [...bars, { t, day, time: start, open: price, high: price, low: price, close: price }];
}
