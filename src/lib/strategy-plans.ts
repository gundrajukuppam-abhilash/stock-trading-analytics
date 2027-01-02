/**
 * Turns the session's levels (levels.ts) into a plan for the strategy the user picks. Every strategy uses
 * the same levels: R1 = nearest resistance above spot, S1 = nearest support below.
 *   Buy CE / PE   – bounce off S1 (CE) or rejection at R1 (PE) on the lean; flat day gives both.
 *   Sell CE / PE  – sell at R1 (CE) or S1 (PE); stop just past the level; target the next level; strike past the stop.
 *   Credit spread – (default) bull put at S1 on a positive lean, bear call at R1 on a negative one, nearer level on a flat day.
 *   Iron condor   – sell past R1 and S1, buy 200 further out.
 *   Buy straddle  – ATM CE + PE, exit when Nifty reaches R1 or S1.
 * Levels are Nifty index levels; credits are Black–Scholes estimates (check on Kite).
 */
import type { Level } from "./levels";
import { circled } from "./levels";
import { nextExpiry, optionPrice, STRIKE_STEP, yearsTo } from "./nifty-options";
import type { Track } from "./plan-live";
import { SPREAD_BOOK, SPREAD_LOTS, SPREAD_STOP, SPREAD_WIDTH } from "./nifty-spread";

export type StrategyId = "buy" | "sell" | "spread" | "condor" | "straddle";
export const STRATEGIES: { id: StrategyId; label: string }[] = [
  { id: "buy", label: "Buy CE / PE" },
  { id: "sell", label: "Sell CE / PE" },
  { id: "spread", label: "Credit spread" },
  { id: "condor", label: "Iron condor" },
  { id: "straddle", label: "Buy straddle" },
];
export const DEFAULT_STRATEGY: StrategyId = "spread";

export type LeanWord = "positive" | "negative" | "flat";

export interface PlanCtx {
  spot: number;
  lean: LeanWord;
  levels: Level[];
  /** Session day and time the plan is for (IST), for expiry and premiums. */
  day: string;
  time: string;
  /** Annual vol in % (India VIX / implied), or null. */
  vol: number | null;
  lotSize: number;
  /** Usual 15-minute candle range (points). */
  candle15: number;
  /** Average daily range (points). */
  adr: number;
  /** Funds (₹) for sizing (Kite funds when logged in, else your capital setting) and your lot cap. */
  funds?: number;
  maxLots?: number;
  /** The candle the entry and stop closes are on, e.g. "15m" (default), "daily", "weekly". */
  candle?: string;
  /** Credit spread: the level (its number) to sell at; default the level nearest spot. */
  at?: number | null;
}

export interface Trade {
  /** e.g. "BEAR CALL SPREAD", "BUY CE". */
  title: string;
  tone: "pos" | "neg" | "neutral";
  /** e.g. "Sell 25300 CE · Buy 25500 CE". */
  legs: string;
  /** Always Entry, Target 1, Target 2, Stop loss (Nifty levels). */
  rows: [string, string, ("pos" | "neg")?][];
  /** Lots and quantity to trade, and why. */
  size: { lots: number; text: string; why?: string };
  /** When the entry counts, one short line. */
  note: string;
  /** Lots, booking and credit for option-selling plans. */
  extra?: string;
  /** Lines to draw on the chart when the user picks this strategy. */
  lines: { label: string; price: number; kind: "entry" | "stop" | "target" }[];
  /** Directional plans: the prices the live tracker follows (plan-live.ts). */
  track?: Track;
}

export interface Plan {
  trades: Trade[];
  /** How well the pick suits the day, one line. */
  fit: { ok: boolean; text: string };
  /** When the pick needs a level that isn't there. */
  none?: string;
  expiry: string;
}

const lv = (n: number) => Math.round(n).toLocaleString("en-IN");
const tag = (l: Level) => `${circled(l.n)} ${lv(l.price)}`;
const rs = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const k = (n: number) => `₹${Math.round(n / 1000)}k`;
const up50 = (x: number) => Math.ceil(x / STRIKE_STEP) * STRIKE_STEP;
const dn50 = (x: number) => Math.floor(x / STRIKE_STEP) * STRIKE_STEP;

export function nearest(levels: Level[], spot: number) {
  const above = levels.filter((l) => l.price > spot).sort((a, b) => a.price - b.price);
  const below = levels.filter((l) => l.price < spot).sort((a, b) => b.price - a.price);
  return { r1: above[0] ?? null, r2: above[1] ?? null, s1: below[0] ?? null, s2: below[1] ?? null };
}

/** Points a stop sits past its level: half the usual 15-minute candle, at least 15. */
export const buffer = (candle15: number) => Math.max(15, Math.round(candle15 / 2));

export function fitOf(id: StrategyId, lean: LeanWord): { ok: boolean; text: string } {
  const trend = lean !== "flat";
  switch (id) {
    case "buy":
      return trend ? { ok: true, text: `Fits: lean is ${lean}, buy the ${lean === "positive" ? "CE" : "PE"} side` } : { ok: false, text: "Flat day: buys lose time value; take only the side that triggers" };
    case "sell":
      return { ok: true, text: trend ? `Fits: sell the side against the ${lean} lean` : "Fits: flat day, sell at the nearer level" };
    case "spread":
      return { ok: true, text: trend ? `Fits: ${lean === "positive" ? "bull put below support" : "bear call above resistance"}` : "Fits: flat day, sell at the nearer level" };
    case "condor":
      return trend ? { ok: false, text: `Risky: lean is ${lean}, one side may break` } : { ok: true, text: "Fits: flat day between two levels" };
    case "straddle":
      return trend ? { ok: false, text: "Only if you expect a big move; the lean already picks a side" } : { ok: false, text: "Flat day: a straddle loses time value unless a level breaks" };
  }
}

function credit(right: "CE" | "PE", at: number, sell: number, buy: number, years: number, v: number) {
  return optionPrice(right, at, sell, years, v).price - optionPrice(right, at, buy, years, v).price;
}

export function planFor(id: StrategyId, c: PlanCtx): Plan {
  const expiry = nextExpiry(c.day);
  const years = yearsTo(expiry, c.day, c.time);
  const v = c.vol ? c.vol / 100 : null;
  const { r1, r2, s1, s2 } = nearest(c.levels, c.spot);
  const buf = buffer(c.candle15);
  const fit = fitOf(id, c.lean);
  const half = c.adr / 2;
  const cl = c.candle ?? "15m";
  const out: Plan = { trades: [], fit, expiry };
  const [lotA, lotB] = SPREAD_LOTS;

  const below = (p: number) => c.levels.filter((l) => l.price < p).sort((a, b) => b.price - a.price);
  const above = (p: number) => c.levels.filter((l) => l.price > p).sort((a, b) => a.price - b.price);
  const at = (p: number) => {
    const l = c.levels.find((x) => Math.abs(x.price - p) <= 1);
    return l ? `${lv(p)} ${circled(l.n)}` : lv(p);
  };
  const four = (entry: string, t1: string, t2: string, stop: string): Trade["rows"] => [
    ["Entry", entry],
    ["Target 1", t1, "pos"],
    ["Target 2", t2, "pos"],
    ["Stop loss", stop, "neg"],
  ];
  const funds = c.funds ?? 0;
  const cap = c.maxLots ?? Infinity;
  const qty = (n: number) => `${n} × ${c.lotSize} = ${(n * c.lotSize).toLocaleString("en-IN")} qty`;
  /** Single-option trades: 1% of funds ÷ (stop in points × lot size × delta), capped by your max lots. */
  const riskSize = (right: "CE" | "PE", at: number, strike: number, stopPts: number): Trade["size"] => {
    const delta = v ? Math.abs(optionPrice(right, at, strike, years, v).delta) : 0.5;
    const perLot = stopPts * c.lotSize * delta;
    const risk = funds * 0.01;
    const n = perLot > 0 ? Math.min(cap, Math.floor(risk / perLot)) : 0;
    return n > 0
      ? { lots: n, text: qty(n), why: `risk ≈ ${rs(n * perLot)}, 1% of ${rs(funds)}` }
      : { lots: 0, text: `0 lots: one lot risks ≈ ${rs(perLot)}, above 1% of funds (${rs(risk)})` };
  };
  /** Spreads: your 8–10 lot rule, capped by margin (≈ 200 pts × lot size per lot). */
  const spreadSize = (): Trade["size"] => {
    const fit = c.lotSize > 0 ? Math.floor(funds / (SPREAD_WIDTH * c.lotSize)) : 0;
    if (fit >= lotB) return { lots: lotB, text: `${lotA}–${lotB} × ${c.lotSize} = ${(lotA * c.lotSize).toLocaleString("en-IN")}–${(lotB * c.lotSize).toLocaleString("en-IN")} qty`, why: "your 8–10 lot rule" };
    if (fit >= 1) return { lots: Math.min(fit, lotA), text: qty(Math.min(fit, lotA)), why: `margin caps it below ${lotA} (≈ ${rs(SPREAD_WIDTH * c.lotSize)} a lot, funds ${rs(funds)})` };
    return { lots: 0, text: `not enough margin: one lot needs ≈ ${rs(SPREAD_WIDTH * c.lotSize)}` };
  };
  const sellExtra = (cr: number | null, lots: number) =>
    `Book ${k(SPREAD_BOOK[0])}–${k(SPREAD_BOOK[1])} · max stop ${k(SPREAD_STOP)}` +
    (cr != null && c.lotSize > 0 && lots > 0 ? ` · credit ≈ ${cr.toFixed(0)} pts (${rs(cr * c.lotSize * lots)} at ${lots} lots)` : cr != null ? ` · credit ≈ ${cr.toFixed(0)} pts` : "");

  const buyCe = (L: Level | null = s1) => {
    if (!L) return;
    const [u1, u2] = above(L.price);
    const entry = L.price + 5;
    const stop = L.price - buf;
    const t1 = u1?.price ?? entry + (entry - stop) * 1.5;
    const t2 = Math.max(t1, Math.min(u2?.price ?? t1, entry + half));
    out.trades.push({
      title: "BUY CE",
      size: riskSize("CE", entry, up50(entry), entry - stop),
      tone: "pos",
      legs: `Buy NIFTY ${up50(entry)} CE`,
      lines: [{ label: "Buy CE", price: entry, kind: "entry" }, { label: "SL", price: stop, kind: "stop" }, { label: "T1", price: t1, kind: "target" }, { label: "T2", price: t2, kind: "target" }],
      rows: four(lv(entry), at(t1), at(t2), lv(stop)),
      note: `Dip to ${tag(L)}, then a green ${cl} close above ${lv(entry)}. Stop on a ${cl} close.`,
      track: { side: "up", level: L.price, confirm: entry, stop, t1, t2 },
    });
  };
  const buyPe = (L: Level | null = r1) => {
    if (!L) return;
    const [d1, d2] = below(L.price);
    const entry = L.price - 5;
    const stop = L.price + buf;
    const t1 = d1?.price ?? entry - (stop - entry) * 1.5;
    const t2 = Math.min(t1, Math.max(d2?.price ?? t1, entry - half));
    out.trades.push({
      title: "BUY PE",
      size: riskSize("PE", entry, dn50(entry), stop - entry),
      tone: "neg",
      legs: `Buy NIFTY ${dn50(entry)} PE`,
      lines: [{ label: "Buy PE", price: entry, kind: "entry" }, { label: "SL", price: stop, kind: "stop" }, { label: "T1", price: t1, kind: "target" }, { label: "T2", price: t2, kind: "target" }],
      rows: four(lv(entry), at(t1), at(t2), lv(stop)),
      note: `Rise to ${tag(L)}, then a red ${cl} close below ${lv(entry)}. Stop on a ${cl} close.`,
      track: { side: "down", level: L.price, confirm: entry, stop, t1, t2 },
    });
  };
  const sellCe = (L: Level | null = r1) => {
    if (!L) return;
    const stop = L.price + buf;
    const strike = up50(stop);
    const [b1, b2] = below(L.price);
    const t1 = Math.max(b1?.price ?? L.price - half / 2, L.price - half);
    const t2 = Math.min(t1, Math.max(b2?.price ?? t1, L.price - half));
    out.trades.push({
      title: "SELL CE",
      size: riskSize("CE", L.price, strike, stop - L.price),
      tone: "neg",
      legs: `Sell NIFTY ${strike} CE`,
      lines: [{ label: `Sell ${strike} CE`, price: L.price, kind: "entry" }, { label: "SL", price: stop, kind: "stop" }, { label: "T1", price: t1, kind: "target" }, { label: "T2", price: t2, kind: "target" }],
      rows: four(at(L.price), at(t1), at(t2), lv(stop)),
      note: `Rise to ${tag(L)}, then a red ${cl} close below it. Stop on a ${cl} close.`,
      track: { side: "down", level: L.price, confirm: L.price, stop, t1, t2 },
    });
  };
  const sellPe = (L: Level | null = s1) => {
    if (!L) return;
    const stop = L.price - buf;
    const strike = dn50(stop);
    const [a1, a2] = above(L.price);
    const t1 = Math.min(a1?.price ?? L.price + half / 2, L.price + half);
    const t2 = Math.max(t1, Math.min(a2?.price ?? t1, L.price + half));
    out.trades.push({
      title: "SELL PE",
      size: riskSize("PE", L.price, strike, L.price - stop),
      tone: "pos",
      legs: `Sell NIFTY ${strike} PE`,
      lines: [{ label: `Sell ${strike} PE`, price: L.price, kind: "entry" }, { label: "SL", price: stop, kind: "stop" }, { label: "T1", price: t1, kind: "target" }, { label: "T2", price: t2, kind: "target" }],
      rows: four(at(L.price), at(t1), at(t2), lv(stop)),
      note: `Dip to ${tag(L)}, then a green ${cl} close above it. Stop on a ${cl} close.`,
      track: { side: "up", level: L.price, confirm: L.price, stop, t1, t2 },
    });
  };
  const bearCall = (L: Level | null = r1) => {
    if (!L) return;
    // Stop = level + the usual buffer; sell the first strike past the stop.
    const stop = L.price + buf;
    const sell = up50(stop + 1);
    const buy = sell + SPREAD_WIDTH;
    const cr = v ? credit("CE", L.price, sell, buy, years, v) : null;
    const [b1, b2] = below(L.price);
    out.trades.push({
      title: "BEAR CALL SPREAD",
      size: spreadSize(),
      tone: "neg",
      legs: `Sell ${sell} CE · Buy ${buy} CE`,
      lines: [{ label: "Bear call", price: L.price, kind: "entry" }, { label: "SL", price: stop, kind: "stop" }, ...(b1 ? [{ label: "T1", price: b1.price, kind: "target" as const }] : []), ...(b2 ? [{ label: "T2", price: b2.price, kind: "target" as const }] : [])],
      rows: four(at(L.price), b1 ? at(b1.price) : "—", b2 ? at(b2.price) : "—", lv(stop)),
      note: `Rise to ${tag(L)}, then a red ${cl} close below it. Stop on a ${cl} close above ${lv(stop)}.`,
      track: { side: "down", level: L.price, confirm: L.price, stop, t1: b1?.price ?? null, t2: b2?.price ?? null },
      extra: sellExtra(cr, spreadSize().lots),
    });
  };
  const bullPut = (L: Level | null = s1) => {
    if (!L) return;
    const stop = L.price - buf;
    const sell = dn50(stop - 1);
    const buy = sell - SPREAD_WIDTH;
    const cr = v ? credit("PE", L.price, sell, buy, years, v) : null;
    const [a1, a2] = above(L.price);
    out.trades.push({
      title: "BULL PUT SPREAD",
      size: spreadSize(),
      tone: "pos",
      legs: `Sell ${sell} PE · Buy ${buy} PE`,
      lines: [{ label: "Bull put", price: L.price, kind: "entry" }, { label: "SL", price: stop, kind: "stop" }, ...(a1 ? [{ label: "T1", price: a1.price, kind: "target" as const }] : []), ...(a2 ? [{ label: "T2", price: a2.price, kind: "target" as const }] : [])],
      rows: four(at(L.price), a1 ? at(a1.price) : "—", a2 ? at(a2.price) : "—", lv(stop)),
      note: `Dip to ${tag(L)}, then a green ${cl} close above it. Stop on a ${cl} close below ${lv(stop)}.`,
      track: { side: "up", level: L.price, confirm: L.price, stop, t1: a1?.price ?? null, t2: a2?.price ?? null },
      extra: sellExtra(cr, spreadSize().lots),
    });
  };

  // A level the user picked: the trade works off it (below spot → the bullish side, above → the bearish side).
  const picked = c.at != null ? (c.levels.find((l) => l.n === c.at) ?? null) : null;
  const pickFit = (bull: boolean, what: string) => {
    if (!picked) return;
    out.fit =
      (bull && c.lean === "negative") || (!bull && c.lean === "positive")
        ? { ok: false, text: `Against the ${c.lean} lean: a break of ${tag(picked)} is more likely` }
        : { ok: true, text: `Fits: ${what} at ${tag(picked)}` };
  };
  switch (id) {
    case "buy":
      if (picked) {
        const bull = picked.price < c.spot;
        if (bull) buyCe(picked);
        else buyPe(picked);
        pickFit(bull, bull ? "buy CE off support" : "buy PE off resistance");
      } else if (c.lean === "positive") buyCe();
      else if (c.lean === "negative") buyPe();
      else {
        buyCe();
        buyPe();
      }
      break;
    case "sell":
      if (picked) {
        const bull = picked.price < c.spot;
        if (bull) sellPe(picked);
        else sellCe(picked);
        pickFit(bull, bull ? "sell PE at support" : "sell CE at resistance");
      } else if (c.lean === "positive") sellPe();
      else if (c.lean === "negative") sellCe();
      else nearerFirst(c.spot, r1, s1) === "r" ? sellCe() : sellPe();
      break;
    case "spread": {
      // One spread, at the chosen level: a bear call at a level above spot, a bull put at one below.
      const L = spreadLevel(c);
      if (L) {
        if (L.price > c.spot) bearCall(L);
        else bullPut(L);
        const bull = L.price < c.spot;
        if ((bull && c.lean === "negative") || (!bull && c.lean === "positive")) out.fit = { ok: false, text: `Against the ${c.lean} lean: a break of ${tag(L)} is more likely` };
        else out.fit = { ok: true, text: `Fits: ${bull ? "bull put below" : "bear call above"} spot at ${tag(L)}` };
      }
      break;
    }
    case "condor": {
      // A picked level sets its side; the other side is the nearest level across spot.
      const R = picked && picked.price > c.spot ? picked : r1;
      const S = picked && picked.price < c.spot ? picked : s1;
      if (!R || !S) break;
      const ce = up50(R.price + 1);
      const pe = dn50(S.price - 1);
      const cr = v ? credit("CE", c.spot, ce, ce + SPREAD_WIDTH, years, v) + credit("PE", c.spot, pe, pe - SPREAD_WIDTH, years, v) : null;
      out.trades.push({
        title: "IRON CONDOR",
      size: spreadSize(),
        tone: "neutral",
        legs: `Sell ${ce} CE · Buy ${ce + SPREAD_WIDTH} CE · Sell ${pe} PE · Buy ${pe - SPREAD_WIDTH} PE`,
        lines: [{ label: "SL above", price: ce, kind: "stop" }, { label: "SL below", price: pe, kind: "stop" }],
        rows: four(`${lv(S.price)}–${lv(R.price)}`, k(SPREAD_BOOK[0]), k(SPREAD_BOOK[1]), `${lv(ce)} / ${lv(pe)}`),
        note: `Enter after 09:45 while Nifty is between ${tag(S)} and ${tag(R)}. Targets are profit to book. Stop on a ${cl} close above ${lv(ce)} or below ${lv(pe)}.`,
        extra: sellExtra(cr, spreadSize().lots),
      });
      break;
    }
    case "straddle": {
      // A picked level is where you book on its side; the other side books at the nearest level across spot.
      const R = picked && picked.price > c.spot ? picked : r1;
      const S = picked && picked.price < c.spot ? picked : s1;
      if (!R || !S) break;
      const R2 = above(R.price)[0] ?? null;
      const S2 = below(S.price)[0] ?? null;
      const atm = Math.round(c.spot / STRIKE_STEP) * STRIKE_STEP;
      out.trades.push({
        title: "BUY STRADDLE",
        size: (() => {
          const cost = v ? (optionPrice("CE", c.spot, atm, years, v).price + optionPrice("PE", c.spot, atm, years, v).price) * c.lotSize : 0;
          const n = cost > 0 ? Math.min(cap, Math.floor((funds * 0.01) / (cost * 0.3))) : 0;
          return cost > 0
            ? n > 0
              ? { lots: n, text: qty(n), why: `costs ≈ ${rs(n * cost)}; the 12:30 exit risks ≈ 30% of it` }
              : { lots: 0, text: `0 lots: one lot costs ≈ ${rs(cost)}; 30% of it is above 1% of funds` }
            : { lots: 0, text: "needs India VIX to price" };
        })(),
        tone: "neutral",
        legs: `Buy ${atm} CE · Buy ${atm} PE`,
        lines: [{ label: "Straddle", price: atm, kind: "entry" }, { label: "T1", price: R.price, kind: "target" }, { label: "T1", price: S.price, kind: "target" }],
        rows: four(lv(atm), `${at(R.price)} / ${at(S.price)}`, `${R2 ? at(R2.price) : "—"} / ${S2 ? at(S2.price) : "—"}`, "12:30"),
        note: `Buy both at the open. Book at the first level either way. Exit both if Nifty is still between ${tag(S)} and ${tag(R)} at 12:30.`,
      });
      break;
    }
  }
  if (!out.trades.length) out.none = r1 || s1 ? `needs a level on both sides of ${lv(c.spot)}` : "no levels near spot";
  return out;
}

/**
 * The level the picked strategy works off, for the level picker and the chart: the chosen one, else the
 * strategy's default (spread: nearest spot; buy / sell: the lean's side; condor and straddle: none, they use both sides).
 */
export function planLevel(id: StrategyId, c: PlanCtx): Level | null {
  const chosen = c.at != null ? c.levels.find((l) => l.n === c.at) : null;
  if (chosen) return chosen;
  const { r1, s1 } = nearest(c.levels, c.spot);
  switch (id) {
    case "spread":
      return spreadLevel(c);
    case "buy":
      return c.lean === "positive" ? s1 : c.lean === "negative" ? r1 : null;
    case "sell":
      return c.lean === "positive" ? s1 : c.lean === "negative" ? r1 : nearerFirst(c.spot, r1, s1) === "r" ? r1 : s1;
    default:
      return null;
  }
}

/** Level-picker label for each strategy. */
export const PICK_LABEL: Record<StrategyId, string> = { buy: "Buy at", sell: "Sell at", spread: "Sell at", condor: "Sell at", straddle: "Book at" };

/** The level a credit spread sells at: the chosen one, else the one nearest spot. */
export function spreadLevel(c: PlanCtx): Level | null {
  const chosen = c.at != null ? c.levels.find((l) => l.n === c.at) : null;
  if (chosen) return chosen;
  return [...c.levels].sort((a, b) => Math.abs(a.price - c.spot) - Math.abs(b.price - c.spot))[0] ?? null;
}

function nearerFirst(spot: number, r1: Level | null, s1: Level | null): "r" | "s" {
  if (!r1) return "s";
  if (!s1) return "r";
  return r1.price - spot <= spot - s1.price ? "r" : "s";
}
