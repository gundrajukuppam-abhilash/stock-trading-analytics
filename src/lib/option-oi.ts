/**
 * Nifty option open interest (OI): strike map, floor / ceiling, put-call ratio and 5-minute OI spikes.
 * Pure functions; the data comes from Kite quotes and 5-minute candles with OI.
 *
 * How a spike is read (for someone who only buys options):
 *   OI up,   premium down → writing:        CE = ceiling (favours PE), PE = floor (favours CE)
 *   OI down, premium up   → short covering: CE = push up (favours CE), PE = push down (favours PE)
 *   OI up,   premium up   → fresh buying:   CE favours CE, PE favours PE
 *   OI down, premium down → unwinding: ignored
 * A spike with less volume than usual behind it is low confidence and gives no lean ("Watch").
 */

export type Right = "CE" | "PE";

export interface OiCandle {
  /** "HH:MM" IST, start of the 5-minute candle. */
  time: string;
  close: number;
  volume: number;
  oi: number;
}

export interface StrikeRow {
  strike: number;
  ce: SideQuote | null;
  pe: SideQuote | null;
}

export interface SideQuote {
  symbol: string;
  token: number;
  last: number;
  /** Previous session's close of the premium. */
  prevClose: number;
  volume: number;
  oi: number;
  /** OI at the end of the previous session, once known (from candles); else null. */
  prevOi: number | null;
}

export type SpikeKind = "writing" | "covering" | "buying";
export type Lean = "CE" | "PE" | "watch";

export interface Spike {
  time: string;
  strike: number;
  right: Right;
  kind: SpikeKind;
  lowVolume: boolean;
  lean: Lean;
  /** OI change in the candle (contracts' quantity). */
  oiChange: number;
  /** OI change ÷ the usual 5-minute change for this strike today. */
  oiTimes: number;
  /** Volume ÷ the usual 5-minute volume today. */
  volTimes: number;
  premFrom: number;
  premTo: number;
}

/** Spike = 5-min OI change at least this many times the strike's usual change today. */
export const SPIKE_TIMES = 2.5;
/** Need this many 5-minute candles today before calling anything a spike. */
const MIN_CANDLES = 4;

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export function classify(right: Right, oiChange: number, premChange: number): { kind: SpikeKind; lean: Lean } | null {
  if (oiChange > 0 && premChange < 0) return { kind: "writing", lean: right === "CE" ? "PE" : "CE" };
  if (oiChange < 0 && premChange > 0) return { kind: "covering", lean: right };
  if (oiChange > 0 && premChange > 0) return { kind: "buying", lean: right };
  return null; // unwinding or no premium change
}

/**
 * Spikes in one option's candles for today. `prevClose` is the premium before the first candle
 * (the previous candle's close, or yesterday's close for the first one); `prevOi` likewise.
 */
export function findSpikes(strike: number, right: Right, today: OiCandle[], prevOi: number | null): Spike[] {
  if (today.length < MIN_CANDLES) return [];
  const changes = today.map((c, i) => (i === 0 ? (prevOi == null ? 0 : c.oi - prevOi) : c.oi - today[i - 1].oi));
  // The first candle carries the overnight gap in OI, so it doesn't set "usual".
  const usualOi = median(changes.slice(1).map(Math.abs));
  const usualVol = median(today.map((c) => c.volume));
  if (!(usualOi > 0) || !(usualVol > 0)) return [];
  const out: Spike[] = [];
  for (let i = 1; i < today.length; i++) {
    const d = changes[i];
    const times = Math.abs(d) / usualOi;
    if (times < SPIKE_TIMES) continue;
    const from = today[i - 1].close;
    const to = today[i].close;
    const c = classify(right, d, to - from);
    if (!c) continue;
    const volTimes = today[i].volume / usualVol;
    const lowVolume = volTimes < 1;
    out.push({
      time: today[i].time,
      strike,
      right,
      kind: c.kind,
      lowVolume,
      lean: lowVolume ? "watch" : c.lean,
      oiChange: d,
      oiTimes: times,
      volTimes,
      premFrom: from,
      premTo: to,
    });
  }
  return out;
}

/** Newest first, then the bigger spike first. */
export const sortSpikes = (s: Spike[]) => [...s].sort((a, b) => (a.time === b.time ? b.oiTimes - a.oiTimes : a.time < b.time ? 1 : -1));

export interface Walls {
  atm: number;
  /** The two biggest put-OI strikes at or below ATM, within `reach` points (low, high). */
  floor: number[];
  /** The two biggest call-OI strikes at or above ATM, within `reach` points (low, high). */
  ceiling: number[];
  floorAdded: number | null;
  ceilingOi: number[];
  pcr: number | null;
}

export function walls(rows: StrikeRow[], spot: number, step = 50, reach = 300): Walls {
  const atm = Math.round(spot / step) * step;
  const top2 = (side: "ce" | "pe", ok: (k: number) => boolean) =>
    rows
      .filter((r) => ok(r.strike) && r[side])
      .sort((a, b) => (b[side]!.oi ?? 0) - (a[side]!.oi ?? 0))
      .slice(0, 2)
      .sort((a, b) => a.strike - b.strike);
  const fl = top2("pe", (k) => k <= atm && k >= atm - reach);
  const ce = top2("ce", (k) => k >= atm && k <= atm + reach);
  const added = fl.map((r) => (r.pe!.prevOi == null ? null : r.pe!.oi - r.pe!.prevOi));
  const sum = (side: "ce" | "pe") => rows.reduce((s, r) => s + (r[side]?.oi ?? 0), 0);
  const ceSum = sum("ce");
  return {
    atm,
    floor: fl.map((r) => r.strike),
    ceiling: ce.map((r) => r.strike),
    floorAdded: added.some((a) => a == null) || !added.length ? null : added.reduce<number>((s, a) => s + (a ?? 0), 0),
    ceilingOi: ce.map((r) => r.ce!.oi),
    pcr: ceSum > 0 ? sum("pe") / ceSum : null,
  };
}

export interface Check {
  ok: boolean;
  text: string;
}

const lakh = (n: number) => `${(n / 1e5).toFixed(0)} L`;
const lvl = (n: number) => n.toLocaleString("en-IN");

/**
 * OI checks for a Buy CE and a Buy PE right now. `recent` = spikes in the last 15 minutes.
 */
export function oiChecks(rows: StrikeRow[], spot: number, w: Walls, recent: Spike[]): { ce: Check[]; pe: Check[] } {
  const maxCe = Math.max(0, ...rows.map((r) => r.ce?.oi ?? 0));
  const maxPe = Math.max(0, ...rows.map((r) => r.pe?.oi ?? 0));
  const rising = (k: number | undefined, side: "ce" | "pe") => {
    const s = rows.find((r) => r.strike === k)?.[side];
    if (!s || s.prevOi == null) return null;
    return s.oi > s.prevOi;
  };
  const near = (side: "ce" | "pe", up: boolean) =>
    rows.find((r) => (up ? r.strike > spot && r.strike <= spot + 100 : r.strike < spot && r.strike >= spot - 100) && (r[side]?.oi ?? 0) >= 0.7 * (side === "ce" ? maxCe : maxPe));
  const ceWall = near("ce", true);
  const peWall = near("pe", false);
  const floorK = w.floor[w.floor.length - 1];
  const ceilK = w.ceiling[0];
  const peCover = recent.some((s) => s.right === "PE" && s.kind === "covering" && !s.lowVolume);
  const ceCover = recent.some((s) => s.right === "CE" && s.kind === "covering" && !s.lowVolume);
  return {
    ce: [
      { ok: rising(floorK, "pe") === true, text: floorK ? `Put OI rising at the ${lvl(floorK)} floor` : "Put OI rising at the floor" },
      { ok: !ceWall, text: ceWall ? `Call wall close above · ${lvl(ceWall.strike)} CE has ${lakh(ceWall.ce!.oi)}` : "No big call wall within 100 pts above" },
      { ok: !peCover, text: "No put short covering in the last 15 min" },
    ],
    pe: [
      { ok: rising(ceilK, "ce") === true, text: ceilK ? `Call OI rising at the ${lvl(ceilK)} ceiling` : "Call OI rising at the ceiling" },
      { ok: !peWall, text: peWall ? `Put wall close below · ${lvl(peWall.strike)} PE has ${lakh(peWall.pe!.oi)}` : "No big put wall within 100 pts below" },
      { ok: !ceCover, text: "No call short covering in the last 15 min" },
    ],
  };
}

export interface Readout {
  headline: string;
  ce: string;
  pe: string;
}

export function readout(w: Walls): Readout | null {
  if (!w.floor.length || !w.ceiling.length) return null;
  const lo = w.floor[0];
  const hiFloor = w.floor[w.floor.length - 1];
  const hi = w.ceiling[w.ceiling.length - 1];
  const tilt = w.pcr == null ? "" : w.pcr >= 1.2 ? " Put writers dominate, so the tilt is up." : w.pcr <= 0.8 ? " Call writers dominate, so the tilt is down." : "";
  return {
    headline: `${tilt ? "" : "Range day. "}Writers are boxing Nifty between ${lvl(lo)} and ${lvl(hi)}.${tilt}`,
    ce: `only on a bounce from ${lvl(lo === hiFloor ? lo : hiFloor - 50)}–${lvl(hiFloor)} while put OI keeps rising there.`,
    pe: `if ${lvl(lo)} PE writers exit: put OI falls and its premium jumps.`,
  };
}
