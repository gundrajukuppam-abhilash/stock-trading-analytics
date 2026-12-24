/** NSE cash-market hours (09:15–15:30 IST, Monday to Friday). Exchange holidays aren't known here. */
export function marketOpen(ms: number = Date.now()): boolean {
  const ist = new Date(ms + 19800 * 1000);
  const d = ist.getUTCDay();
  const hm = ist.toISOString().slice(11, 16);
  return d >= 1 && d <= 5 && hm >= "09:15" && hm <= "15:30";
}
