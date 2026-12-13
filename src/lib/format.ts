const inrFmt = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const inr2Fmt = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** ₹1,23,456 / −₹1,234 */
export function inr(n: number, decimals = false): string {
  const s = (decimals ? inr2Fmt : inrFmt).format(Math.abs(n));
  return (n < 0 ? "−₹" : "₹") + s;
}

/** Signed: +₹1,234 / −₹1,234 */
export function inrSigned(n: number): string {
  return (n > 0 ? "+" : "") + inr(n);
}

/** Compact Indian units for axes: ₹1.2L, ₹3.4Cr, ₹12k */
export function inrCompact(n: number): string {
  const a = Math.abs(n);
  const sign = n < 0 ? "−" : "";
  if (a >= 1e7) return `${sign}₹${(a / 1e7).toFixed(1)}Cr`;
  if (a >= 1e5) return `${sign}₹${(a / 1e5).toFixed(1)}L`;
  if (a >= 1e3) return `${sign}₹${(a / 1e3).toFixed(0)}k`;
  return `${sign}₹${Math.round(a)}`;
}

export const pct = (n: number, digits = 0) => `${(n * 100).toFixed(digits)}%`;

export const pnlClass = (n: number) => (n > 0 ? "pos" : n < 0 ? "neg" : "");

export function fmtDate(isoOrDate: string): string {
  const d = new Date(isoOrDate.length === 10 ? `${isoOrDate}T00:00:00Z` : isoOrDate);
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "2-digit", timeZone: "Asia/Kolkata" });
}

export function fmtMonth(key: string): string {
  const d = new Date(`${key}-01T00:00:00Z`);
  return d.toLocaleDateString("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" });
}
