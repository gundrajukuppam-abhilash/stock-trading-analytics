/**
 * Setups on the day's own levels, for intraday frames:
 *  - Failed breakdown (PDL trap): price trades below yesterday's low, then a green candle closes back above it → CE.
 *  - Failed breakout (PDH trap): price trades above yesterday's high, then a red candle closes back below it → PE.
 *  - Opening range break: the first close beyond the first 15 minutes' high (CE) or low (PE), until 11:30.
 *    On a gap day this is the gap rule: the first 15-minute range decides gap-and-go or gap-fill, and the
 *    previous close is a target line.
 * Only the first of each setup in a session counts. Same stop limits and trading window as the channel setups.
 */
import { type Bar15, type Frame, type LevelSetup, MAX_RISK, MIN_RISK, NIFTY_15M, type Signal } from "./nifty-channels";

/** Candles starting before this form the opening range (the first 15 minutes; on 1-hour charts the first candle). */
export const OR_END = "09:30";
/** Opening range breaks are taken up to this candle. */
export const ORB_UNTIL = "11:30";

export interface DayLevels {
  /** Previous session's high, low and last close. */
  pdh: number;
  pdl: number;
  prevClose: number;
  /** Opening range high and low. */
  orh: number;
  orl: number;
  /** First candle of the session, and the last candle of the opening range. */
  dayStart: number;
  orEnd: number;
  /** Opening gap: up if the session opened above yesterday's high, down if below its low. */
  gap: "up" | "down" | null;
}

/** The levels for the session of candle `i`, from that session's candles up to `i` and the session before it. */
export function dayLevels(bars: Bar15[], i: number): DayLevels | null {
  const day = bars[i]?.day;
  if (!day) return null;
  let s = i;
  while (s > 0 && bars[s - 1].day === day) s--;
  if (s === 0) return null;
  const pd = bars[s - 1].day;
  let pdh = -Infinity;
  let pdl = Infinity;
  for (let p = s - 1; p >= 0 && bars[p].day === pd; p--) {
    pdh = Math.max(pdh, bars[p].high);
    pdl = Math.min(pdl, bars[p].low);
  }
  let e = s;
  while (e + 1 <= i && bars[e + 1].day === day && bars[e + 1].time < OR_END) e++;
  let orh = -Infinity;
  let orl = Infinity;
  for (let j = s; j <= e; j++) {
    orh = Math.max(orh, bars[j].high);
    orl = Math.min(orl, bars[j].low);
  }
  const open = bars[s].open;
  return { pdh, pdl, prevClose: bars[s - 1].close, orh, orl, dayStart: s, orEnd: e, gap: open > pdh ? "up" : open < pdl ? "down" : null };
}

/** The lines these setups use, for T1 picks: yesterday's high/low/close and the opening range. */
export const levelLines = (L: DayLevels) => [L.pdh, L.pdl, L.prevClose, L.orh, L.orl];

type Raw = { name: LevelSetup; side: "up" | "down"; stop: number; target: number };

/** Which level setups candle `j` completes (ignoring whether an earlier candle already did). */
function rawAt(bars: Bar15[], j: number, L: DayLevels, f: Frame): Raw[] {
  const p = (v: number) => v * f.scale;
  const b = bars[j];
  const prev = j > L.dayStart ? bars[j - 1].close : L.prevClose;
  const recent = bars.slice(Math.max(L.dayStart, j - 2), j + 1);
  const out: Raw[] = [];
  let lowSoFar = Infinity;
  let highSoFar = -Infinity;
  for (let k = L.dayStart; k <= j; k++) {
    lowSoFar = Math.min(lowSoFar, bars[k].low);
    highSoFar = Math.max(highSoFar, bars[k].high);
  }
  // Failed breakdown: traded through yesterday's low, now a green close back above it.
  if (lowSoFar < L.pdl - p(5) && b.close > L.pdl + p(3) && b.close > b.open && (prev <= L.pdl || b.low < L.pdl))
    out.push({ name: "PDL TRAP", side: "up", stop: Math.min(...recent.map((x) => x.low)) - p(5), target: L.pdh });
  if (highSoFar > L.pdh + p(5) && b.close < L.pdh - p(3) && b.close < b.open && (prev >= L.pdh || b.high > L.pdh))
    out.push({ name: "PDH TRAP", side: "down", stop: Math.max(...recent.map((x) => x.high)) + p(5), target: L.pdl });
  // Opening range break: the first candle after the range closing beyond it, up to 11:30.
  if (j > L.orEnd && b.time <= ORB_UNTIL) {
    const width = L.orh - L.orl;
    const mid = (L.orh + L.orl) / 2;
    if (prev <= L.orh && b.close > L.orh + p(3) && b.close > b.open)
      out.push({ name: "OR BREAK UP", side: "up", stop: Math.min(b.low, mid) - p(5), target: L.orh + 2 * width });
    if (prev >= L.orl && b.close < L.orl - p(3) && b.close < b.open)
      out.push({ name: "OR BREAK DOWN", side: "down", stop: Math.max(b.high, mid) + p(5), target: L.orl - 2 * width });
  }
  return out;
}

/** Level setups completed by candle `i`: the first of each kind in its session. */
export function levelSignals(bars: Bar15[], i: number, f: Frame = NIFTY_15M): Signal[] {
  if (!f.intraday) return [];
  const L = dayLevels(bars, i);
  if (!L) return [];
  const now = rawAt(bars, i, L, f);
  if (!now.length) return [];
  const seen = new Set<LevelSetup>();
  for (let j = L.dayStart; j < i; j++) for (const r of rawAt(bars, j, L, f)) seen.add(r.name);
  const p = (v: number) => v * f.scale;
  const b = bars[i];
  return now
    .filter((r) => !seen.has(r.name))
    .map((r) => {
      const risk = Math.max(Math.abs(b.close - r.stop), p(MIN_RISK));
      const dir = r.side === "up" ? 1 : -1;
      const stop = b.close - dir * risk;
      const reward = (r.target - b.close) * dir;
      const inWindow = b.time >= f.tradeFrom && b.time <= f.tradeTo;
      return { name: r.name, side: r.side, entry: b.close, stop, target: r.target, risk, reward, tradable: inWindow && risk <= p(MAX_RISK) && reward > 0 };
    });
}
