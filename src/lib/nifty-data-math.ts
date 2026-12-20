/** Annualised volatility (percent) of the last `days` daily log returns, or null without enough closes. */
export function realisedVol(closes: number[], days = 20): number | null {
  const c = closes.slice(-(days + 1));
  if (c.length < days + 1) return null;
  const r = c.slice(1).map((v, i) => Math.log(v / c[i]));
  const m = r.reduce((a, b) => a + b, 0) / r.length;
  const sd = Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1));
  return sd * Math.sqrt(252) * 100;
}

/** Where the last value sits among all of them, as a percentile 0–100 (share at or below it), or null if too few. */
export function percentileRank(values: number[], min = 50): number | null {
  if (values.length < min) return null;
  const last = values[values.length - 1];
  return (values.filter((v) => v <= last).length / values.length) * 100;
}

/** Rolling `days`-day realised volatility for each close from the `days`-th on. */
export function rollingVol(closes: number[], days = 20): number[] {
  const out: number[] = [];
  for (let k = days + 1; k <= closes.length; k++) {
    const v = realisedVol(closes.slice(0, k), days);
    if (v !== null) out.push(v);
  }
  return out;
}
