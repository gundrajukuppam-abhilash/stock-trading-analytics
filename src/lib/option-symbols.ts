/**
 * NSE option trading symbols as Kite names them.
 * Weekly index options: NIFTY + YY + month code (1–9, O, N, D) + DD + strike + CE/PE, e.g. NIFTY26D2225850CE.
 * Monthly contracts (the month's last expiry): NIFTY + YY + MON + strike + CE/PE, e.g. NIFTY26DEC25850CE.
 */
const MON = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const WEEK_MON = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "O", "N", "D"];

const strikeText = (k: number) => String(Math.round(k * 100) / 100);

/** Both spellings for an expiry (weekly, then monthly): which one Kite lists depends on whether it's the month's last expiry. */
export function optionSymbols(root: string, expiry: string, strike: number, right: "CE" | "PE", weekly: boolean): string[] {
  const [y, m, d] = expiry.split("-");
  const yy = y.slice(2);
  const mi = Number(m) - 1;
  const monthly = `${root}${yy}${MON[mi]}${strikeText(strike)}${right}`;
  return weekly ? [`${root}${yy}${WEEK_MON[mi]}${d}${strikeText(strike)}${right}`, monthly] : [monthly];
}
