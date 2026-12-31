/**
 * Nifty option open interest (OI): strike map, floor / ceiling, put-call ratio and 5-minute OI spikes.
 * Pure functions; the data comes from Kite quotes and 5-minute candles with OI.
 *
 * Standard buildup terms, read for someone who only buys options:
 *   OI up,   premium up   → LB long buildup:   CE favours CE, PE favours PE
 *   OI up,   premium down → SB short buildup:  CE = ceiling (favours PE), PE = floor (favours CE)
 *   OI down, premium up   → SC short covering: CE favours CE, PE favours PE
 *   OI down, premium down → LU long unwinding: CE favours PE, PE favours CE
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

/** LB long buildup, SB short buildup, SC short covering, LU long unwinding. */
export type SpikeKind = "LB" | "SB" | "SC" | "LU";
export const KIND_NAME: Record<SpikeKind, string> = { LB: "Long buildup", SB: "Short buildup", SC: "Short covering", LU: "Long unwinding" };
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
  if (!oiChange || !premChange) return null;
  const kind: SpikeKind = oiChange > 0 ? (premChange > 0 ? "LB" : "SB") : premChange > 0 ? "SC" : "LU";
  return { kind, lean: favours(right, kind) };
}

/** Which buy a buildup on this side favours. */
export function favours(right: Right, kind: SpikeKind): Right {
  const premiumUp = kind === "LB" || kind === "SC";
  return premiumUp ? right : right === "CE" ? "PE" : "CE";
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
  const peCover = recent.some((s) => s.right === "PE" && s.kind === "SC" && !s.lowVolume);
  const ceCover = recent.some((s) => s.right === "CE" && s.kind === "SC" && !s.lowVolume);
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

/* ---------- OI through the day: blocks per strike, read and bias ---------- */

/** Ignore OI changes smaller than this (1 lakh) when tagging a block. */
export const MIN_TAG_OI = 1e5;

export interface Block {
  /** "HH:MM" start of the block. */
  start: string;
  /** OI at the end of the block (last known if the block had no candle); null before any data. */
  oi: number | null;
  oiChange: number;
  premChange: number;
  /** null when the OI change is under MIN_TAG_OI or the premium didn't move. */
  tag: SpikeKind | null;
}

const OPEN_MIN = 9 * 60 + 15;
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** Block start times from the open up to the last candle. */
export function blockStarts(lastTime: string, size: number): string[] {
  const out: string[] = [];
  for (let m = OPEN_MIN; m <= minutes(lastTime); m += size) out.push(hhmm(m));
  return out;
}

/**
 * Today's 5-min candles grouped into `size`-minute blocks from 09:15. Each block's change is measured
 * from the end of the block before (yesterday's close for the first one).
 */
export function toBlocks(right: Right, today: OiCandle[], prevOi: number | null, prevClose: number | null, size: number): Block[] {
  const last = new Map<number, OiCandle>();
  for (const c of today) last.set(Math.floor((minutes(c.time) - OPEN_MIN) / size), c);
  const out: Block[] = [];
  let oi = prevOi;
  let prem = prevClose;
  const n = today.length ? Math.floor((minutes(today[today.length - 1].time) - OPEN_MIN) / size) + 1 : 0;
  for (let i = 0; i < n; i++) {
    const c = last.get(i);
    const start = hhmm(OPEN_MIN + i * size);
    if (!c || oi == null || prem == null) {
      out.push({ start, oi: c?.oi ?? oi, oiChange: 0, premChange: 0, tag: null });
    } else {
      const d = c.oi - oi;
      const p = c.close - prem;
      out.push({ start, oi: c.oi, oiChange: d, premChange: p, tag: Math.abs(d) >= MIN_TAG_OI ? (classify(right, d, p)?.kind ?? null) : null });
    }
    if (c) {
      oi = c.oi;
      prem = c.close;
    }
  }
  return out;
}

export type Read = "Strong bull" | "Bull" | "Strong bear" | "Bear" | "Volatile" | "Range";

/** One read from a strike's call tag and put tag in the same block. */
export function cellRead(ce: SpikeKind | null, pe: SpikeKind | null): Read | null {
  if (!ce && !pe) return null;
  const ceBull = ce ? favours("CE", ce) === "CE" : null;
  const peBull = pe ? favours("PE", pe) === "CE" : null;
  if (ceBull == null || peBull == null) return (ceBull ?? peBull) ? "Bull" : "Bear";
  if (ceBull && peBull) return pe === "SB" ? "Strong bull" : "Bull";
  if (!ceBull && !peBull) return ce === "SB" ? "Strong bear" : "Bear";
  // Both premiums up = volatile; both premiums down = range.
  return ceBull ? "Volatile" : "Range";
}

export interface Bias {
  label: "Bullish" | "Bearish" | "Neutral";
  /** OI (quantity) that points to a CE buy and to a PE buy. */
  ceSide: number;
  peSide: number;
  /** ceSide share, 0–100. */
  pct: number;
}

/** Tagged OI changes pointing to CE vs PE. Above 60% on one side = Bullish or Bearish. */
export function bias(items: { right: Right; tag: SpikeKind | null; oiChange: number }[]): Bias {
  let ceSide = 0;
  let peSide = 0;
  for (const it of items) {
    if (!it.tag) continue;
    if (favours(it.right, it.tag) === "CE") ceSide += Math.abs(it.oiChange);
    else peSide += Math.abs(it.oiChange);
  }
  const tot = ceSide + peSide;
  const pct = tot ? Math.round((ceSide / tot) * 100) : 50;
  return { label: !tot ? "Neutral" : pct > 60 ? "Bullish" : pct < 40 ? "Bearish" : "Neutral", ceSide, peSide, pct };
}
