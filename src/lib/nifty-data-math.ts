/** Annualised volatility (percent) of the last `days` daily log returns, or null without enough closes. */
export function realisedVol(closes: number[], days = 20): number | null {
  const c = closes.slice(-(days + 1));
  if (c.length < days + 1) return null;
  const r = c.slice(1).map((v, i) => Math.log(v / c[i]));
  const m = r.reduce((a, b) => a + b, 0) / r.length;
  const sd = Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1));
  return sd * Math.sqrt(252) * 100;
}
