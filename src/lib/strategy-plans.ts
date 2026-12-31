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
  /** Credit spread: the level (its number) to sell at; default the level nearest spot. */
  at?: number | null;
}

export interface Trade {
  /** e.g. "BEAR CALL SPREAD", "BUY CE". */
  title: string;
  tone: "pos" | "neg" | "neutral";
  /** e.g. "Sell 25300 CE · Buy 25500 CE". */
  legs: string;
  rows: [string, string, ("pos" | "neg")?][];
  /** Lines to draw on the chart when the user picks this strategy. */
  lines: { label: string; price: number; kind: "entry" | "stop" | "target" }[];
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
  const out: Plan = { trades: [], fit, expiry };
  const [lotA, lotB] = SPREAD_LOTS;

  const buyCe = () => {
    if (!s1) return;
    const entry = s1.price + 5;
    const stop = s1.price - buf;
    const t1 = r1?.price ?? entry + (entry - stop) * 1.5;
    const t2 = Math.min(r2?.price ?? t1, entry + half);
    out.trades.push({
      title: "BUY CE",
      tone: "pos",
      legs: `Buy NIFTY ${up50(entry)} CE`,
      lines: [{ label: "Buy CE", price: entry, kind: "entry" }, { label: "SL", price: stop, kind: "stop" }, { label: "T1", price: t1, kind: "target" }, { label: "T2", price: Math.max(t1, t2), kind: "target" }],
      rows: [
        ["Enter", `price dips to ${tag(s1)}, then a green 15m close above ${lv(entry)}`],
        ["Stop", `15m close below ${lv(stop)}`, "neg"],
        ["T1", `${lv(t1)}${r1 ? ` ${circled(r1.n)}` : ""}`, "pos"],
        ["T2", lv(Math.max(t1, t2)), "pos"],
      ],
    });
  };
  const buyPe = () => {
    if (!r1) return;
    const entry = r1.price - 5;
    const stop = r1.price + buf;
    const t1 = s1?.price ?? entry - (stop - entry) * 1.5;
    const t2 = Math.max(s2?.price ?? t1, entry - half);
    out.trades.push({
      title: "BUY PE",
      tone: "neg",
      legs: `Buy NIFTY ${dn50(entry)} PE`,
      lines: [{ label: "Buy PE", price: entry, kind: "entry" }, { label: "SL", price: stop, kind: "stop" }, { label: "T1", price: t1, kind: "target" }, { label: "T2", price: Math.min(t1, t2), kind: "target" }],
      rows: [
        ["Enter", `price rises to ${tag(r1)}, then a red 15m close below ${lv(entry)}`],
        ["Stop", `15m close above ${lv(stop)}`, "neg"],
        ["T1", `${lv(t1)}${s1 ? ` ${circled(s1.n)}` : ""}`, "pos"],
        ["T2", lv(Math.min(t1, t2)), "pos"],
      ],
    });
  };
  const sellCe = () => {
    if (!r1) return;
    const stop = r1.price + buf;
    const strike = up50(stop);
    const target = Math.max(s1?.price ?? r1.price - half, r1.price - half);
    out.trades.push({
      title: "SELL CE",
      tone: "neg",
      legs: `Sell NIFTY ${strike} CE`,
      lines: [{ label: `Sell ${strike} CE`, price: r1.price, kind: "entry" }, { label: "SL", price: stop, kind: "stop" }, { label: "Target", price: target, kind: "target" }],
      rows: [
        ["Enter", `price rises to ${tag(r1)}, then a red 15m close below it`],
        ["Stop", `15m close above ${lv(stop)}`, "neg"],
        ["Target", `${lv(target)}${s1 && target === s1.price ? ` ${circled(s1.n)}` : ""}`, "pos"],
        ["If it breaks", `close above ${lv(stop)} flips to a CE buy`],
      ],
    });
  };
  const sellPe = () => {
    if (!s1) return;
    const stop = s1.price - buf;
    const strike = dn50(stop);
    const target = Math.min(r1?.price ?? s1.price + half, s1.price + half);
    out.trades.push({
      title: "SELL PE",
      tone: "pos",
      legs: `Sell NIFTY ${strike} PE`,
      lines: [{ label: `Sell ${strike} PE`, price: s1.price, kind: "entry" }, { label: "SL", price: stop, kind: "stop" }, { label: "Target", price: target, kind: "target" }],
      rows: [
        ["Enter", `price dips to ${tag(s1)}, then a green 15m close above it`],
        ["Stop", `15m close below ${lv(stop)}`, "neg"],
        ["Target", `${lv(target)}${r1 && target === r1.price ? ` ${circled(r1.n)}` : ""}`, "pos"],
        ["If it breaks", `close below ${lv(stop)} flips to a PE buy`],
      ],
    });
  };
  const money = (cr: number | null, lots = lotB): [string, string, ("pos" | "neg")?][] => {
    const rows: [string, string, ("pos" | "neg")?][] = [
      ["Lots", `${lotA}–${lotB} × ${c.lotSize}`],
      ["Book", `${k(SPREAD_BOOK[0])}–${k(SPREAD_BOOK[1])}`, "pos"],
      ["Stop", `${k(SPREAD_STOP)} loss`, "neg"],
    ];
    if (cr != null && c.lotSize > 0) rows.push(["Credit ≈", `${cr.toFixed(0)} pts · ${rs(cr * c.lotSize * lots)} at ${lots} lots`]);
    return rows;
  };
  const bearCall = (L: Level | null = r1) => {
    if (!L) return;
    const r1 = L;
    const s1 = c.levels.filter((l) => l.price < L.price).sort((a, b) => b.price - a.price)[0] ?? null;
    const sell = up50(r1.price + 1);
    const buy = sell + SPREAD_WIDTH;
    const cr = v ? credit("CE", r1.price, sell, buy, years, v) : null;
    out.trades.push({
      title: "BEAR CALL SPREAD",
      tone: "neg",
      legs: `Sell ${sell} CE · Buy ${buy} CE`,
      lines: [{ label: "Bear call", price: r1.price, kind: "entry" }, { label: "Exit", price: sell, kind: "stop" }, ...(s1 ? [{ label: "Book", price: s1.price, kind: "target" as const }] : [])],
      rows: [
        ["Enter", `price rises to ${tag(r1)}, then a red 15m close below it`],
        ["Exit", `15m close above ${lv(sell)}`, "neg"],
        ...money(cr),
        ...(s1 ? ([["Or book at", tag(s1), "pos"]] as [string, string, "pos"][]) : []),
      ],
    });
  };
  const bullPut = (L: Level | null = s1) => {
    if (!L) return;
    const s1 = L;
    const r1 = c.levels.filter((l) => l.price > L.price).sort((a, b) => a.price - b.price)[0] ?? null;
    const sell = dn50(s1.price - 1);
    const buy = sell - SPREAD_WIDTH;
    const cr = v ? credit("PE", s1.price, sell, buy, years, v) : null;
    out.trades.push({
      title: "BULL PUT SPREAD",
      tone: "pos",
      legs: `Sell ${sell} PE · Buy ${buy} PE`,
      lines: [{ label: "Bull put", price: s1.price, kind: "entry" }, { label: "Exit", price: sell, kind: "stop" }, ...(r1 ? [{ label: "Book", price: r1.price, kind: "target" as const }] : [])],
      rows: [
        ["Enter", `price dips to ${tag(s1)}, then a green 15m close above it`],
        ["Exit", `15m close below ${lv(sell)}`, "neg"],
        ...money(cr),
        ...(r1 ? ([["Or book at", tag(r1), "pos"]] as [string, string, "pos"][]) : []),
      ],
    });
  };

  switch (id) {
    case "buy":
      if (c.lean === "positive") buyCe();
      else if (c.lean === "negative") buyPe();
      else {
        buyCe();
        buyPe();
      }
      break;
    case "sell":
      if (c.lean === "positive") sellPe();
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
      if (!r1 || !s1) break;
      const ce = up50(r1.price + 1);
      const pe = dn50(s1.price - 1);
      const cr = v ? credit("CE", c.spot, ce, ce + SPREAD_WIDTH, years, v) + credit("PE", c.spot, pe, pe - SPREAD_WIDTH, years, v) : null;
      out.trades.push({
        title: "IRON CONDOR",
        tone: "neutral",
        legs: `Sell ${ce} CE · Buy ${ce + SPREAD_WIDTH} CE · Sell ${pe} PE · Buy ${pe - SPREAD_WIDTH} PE`,
        lines: [{ label: `Exit above`, price: ce, kind: "stop" }, { label: `Exit below`, price: pe, kind: "stop" }],
      rows: [
          ["Enter", `after 09:45 if Nifty is between ${tag(s1)} and ${tag(r1)}`],
          ["Exit", `15m close above ${lv(ce)} or below ${lv(pe)}`, "neg"],
          ...money(cr),
        ],
      });
      break;
    }
    case "straddle": {
      if (!r1 || !s1) break;
      const atm = Math.round(c.spot / STRIKE_STEP) * STRIKE_STEP;
      out.trades.push({
        title: "BUY STRADDLE",
        tone: "neutral",
        legs: `Buy ${atm} CE · Buy ${atm} PE`,
        lines: [{ label: "Straddle", price: atm, kind: "entry" }, { label: "Exit", price: r1.price, kind: "target" }, { label: "Exit", price: s1.price, kind: "target" }],
      rows: [
          ["Enter", `at the open, between ${tag(s1)} and ${tag(r1)}`],
          ["Exit", `when Nifty reaches ${tag(r1)} or ${tag(s1)}`, "pos"],
          ["Stop", "still between them at 12:30: exit both", "neg"],
        ],
      });
      break;
    }
  }
  if (!out.trades.length) out.none = r1 || s1 ? `needs a level on both sides of ${lv(c.spot)}` : "no levels near spot";
  return out;
}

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
