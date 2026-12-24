/**
 * NSE weekday trading holidays still ahead (IST dates). NSE publishes each year's list in December:
 * add 2027's dates here once it does (only Republic Day is certain so far).
 */
export const NSE_HOLIDAYS = new Set(["2026-12-25", "2027-01-26"]);

/** True on a weekday that isn't an NSE holiday. */
export function isTradingDay(day: string): boolean {
  const d = new Date(`${day}T00:00:00Z`).getUTCDay();
  return d >= 1 && d <= 5 && !NSE_HOLIDAYS.has(day);
}

/** The next trading day after `day` (weekends and known NSE holidays skipped). */
export function nextTradingDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  do d.setUTCDate(d.getUTCDate() + 1);
  while (!isTradingDay(d.toISOString().slice(0, 10)));
  return d.toISOString().slice(0, 10);
}

/** NSE cash-market hours (09:15–15:30 IST) on a trading day. */
export function marketOpen(ms: number = Date.now()): boolean {
  const ist = new Date(ms + 19800 * 1000).toISOString();
  const hm = ist.slice(11, 16);
  return isTradingDay(ist.slice(0, 10)) && hm >= "09:15" && hm <= "15:30";
}
