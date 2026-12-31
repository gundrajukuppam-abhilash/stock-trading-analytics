/**
 * Confirmed trade setups (Nifty): price gives the trade, OI and "What's moving" confirm or block it.
 *
 *   Day lean picks CE or PE → a trigger (support, rejection, breakout) fires on a candle close →
 *   at least NEED of the 3 confirmations (OI, market strength, volume) and no blocks → READY.
 *
 * An OI spike alone never triggers a trade. Pure functions; the data comes from the Kite option chain,
 * 5-minute OI candles and the movers feed.
 */
import { bias as oiBias, type Bias, type OiCandle, type StrikeRow, toBlocks } from "./option-oi";
import type { SetupName } from "./nifty-channels";
import { NIFTY_WEIGHTS, type MoversData } from "./movers";

export type Side = "up" | "down";
export type Family = "Support" | "Rejection" | "Breakout";

/** Confirmations needed out of 3 (user default; all 3 = fewer trades). */
export const NEED = 2;
/** Market strength: stocks moving the trade's way, heavyweights agreeing (of the top 5), top-5 share of the move. */
export const BREADTH_MIN = 30;
export const HEAVY_MIN = 3;
export const TOP5_MAX = 0.6;
/** Volume: weighted volume of the 50 stocks vs usual for this time of day. */
export const VOL_MIN = 1.2;
/** A strike holding at least this share of the biggest OI on its side is a wall. */
export const WALL_SHARE = 0.7;
/** Targets stop this many points short of a wall. */
export const WALL_GAP = 5;

/** Which of the three triggers a setup is. */
export const FAMILY: Record<SetupName, Family> = {
  "BOTTOM REJECTION": "Support",
  "PDL TRAP": "Support",
  "TOP REJECTION": "Rejection",
  "PDH TRAP": "Rejection",
  "MIDDLE BREAK UP": "Breakout",
  "MIDDLE BREAK DOWN": "Breakout",
  "OR BREAK UP": "Breakout",
  "OR BREAK DOWN": "Breakout",
};

export const TOP5 = Object.entries(NIFTY_WEIGHTS)
  .sort((a, b) => b[1] - a[1])
  .slice(0, 5)
  .map(([c]) => c);

/** OI read for the call: walls near spot, bias over a recent window, and whether writers are boxing the price. */
export interface OiSnap {
  spot: number;
  /** Biggest put-OI strike at or below spot (PE floor) and biggest call-OI strike at or above (CE wall). */
  floor: { strike: number; oi: number } | null;
  ceiling: { strike: number; oi: number } | null;
  /** All strikes that count as walls (≥ WALL_SHARE of the side's biggest OI). */
  ceWalls: number[];
  peWalls: number[];
  bias: Bias | null;
  /** What the bias window was ("last 15 min", "today"). */
  window: string;
  /** Short buildup on both the ATM call and the ATM put over the last 30 min. */
  range: boolean;
  /** The strongest tagged change in the window, for the detail text. */
  lead: string | null;
}

const lakh = (n: number) => `${n >= 0 ? "+" : "−"}${Math.abs(n / 1e5).toFixed(0)} L`;
const lvl = (n: number) => Math.round(n).toLocaleString("en-IN");
const TAG_WORD = { LB: "long buildup", SB: "short buildup", SC: "short covering", LU: "long unwinding" } as const;

/**
 * OI snapshot from the chain and today's 5-minute OI candles (by token).
 * `windowMin`: minutes of the bias window (15 live; 0 = whole day, for tomorrow's call).
 */
export function oiSnap(
  rows: StrikeRow[],
  spot: number,
  series: Record<number, { today: OiCandle[]; prevOi: number | null; prevClose: number | null }>,
  windowMin: number,
  step = 50,
): OiSnap {
  const maxCe = Math.max(0, ...rows.map((r) => r.ce?.oi ?? 0));
  const maxPe = Math.max(0, ...rows.map((r) => r.pe?.oi ?? 0));
  const ceWalls = rows.filter((r) => maxCe > 0 && (r.ce?.oi ?? 0) >= WALL_SHARE * maxCe).map((r) => r.strike);
  const peWalls = rows.filter((r) => maxPe > 0 && (r.pe?.oi ?? 0) >= WALL_SHARE * maxPe).map((r) => r.strike);
  const big = (side: "ce" | "pe", ok: (k: number) => boolean) =>
    rows.filter((r) => ok(r.strike) && r[side]).sort((a, b) => (b[side]!.oi ?? 0) - (a[side]!.oi ?? 0))[0] ?? null;
  const fl = big("pe", (k) => k <= spot && k >= spot - 300);
  const ce = big("ce", (k) => k >= spot && k <= spot + 300);
  const atm = Math.round(spot / step) * step;
  // Bias from ATM ±2 strikes, over the last block of the window (or the whole day).
  const near = rows.filter((r) => Math.abs(r.strike - atm) <= 2 * step);
  const items: { right: "CE" | "PE"; strike: number; tag: ReturnType<typeof toBlocks>[number]["tag"]; oiChange: number }[] = [];
  let range = false;
  for (const r of near) {
    for (const side of ["ce", "pe"] as const) {
      const q = r[side];
      const s = q ? series[q.token] : undefined;
      if (!q || !s || !s.today.length) continue;
      const right = side === "ce" ? "CE" : "PE";
      const size = windowMin > 0 ? windowMin : 375;
      const blocks = toBlocks(right, s.today, s.prevOi, s.prevClose, size);
      const b = blocks[blocks.length - 1];
      if (b) items.push({ right, strike: r.strike, tag: b.tag, oiChange: b.oiChange });
    }
  }
  // Range: ATM call and put both see short buildup over the last 30 minutes.
  const atmRow = rows.find((r) => r.strike === atm);
  if (atmRow?.ce && atmRow.pe) {
    const last30 = (side: "ce" | "pe", right: "CE" | "PE") => {
      const s = series[atmRow[side]!.token];
      if (!s?.today.length) return null;
      const bl = toBlocks(right, s.today, s.prevOi, s.prevClose, 30);
      return bl[bl.length - 1]?.tag ?? null;
    };
    range = last30("ce", "CE") === "SB" && last30("pe", "PE") === "SB";
  }
  const tagged = items.filter((i) => i.tag).sort((a, b) => Math.abs(b.oiChange) - Math.abs(a.oiChange));
  const top = tagged[0];
  return {
    spot,
    floor: fl ? { strike: fl.strike, oi: fl.pe!.oi } : null,
    ceiling: ce ? { strike: ce.strike, oi: ce.ce!.oi } : null,
    ceWalls,
    peWalls,
    bias: items.length ? oiBias(items) : null,
    window: windowMin > 0 ? `last ${windowMin} min` : "today",
    range,
    lead: top ? `${top.right === "CE" ? "Call" : "Put"} ${TAG_WORD[top.tag!]} ${lakh(top.oiChange)} at ${lvl(top.strike)}` : null,
  };
}

export interface Check {
  key: string;
  label: string;
  detail: string;
  /** true = met (or clear, for a block); false = not; null = no data. */
  ok: boolean | null;
  /** A warning that never blocks (big event). */
  warn?: boolean;
}

/** OI, market strength and volume for a call on `side`. */
export function confirmations(side: Side, oi: OiSnap | null, m: Pick<MoversData, "stocks" | "top5Share" | "volRatio"> | null): Check[] {
  const up = side === "up";
  const want = up ? "Bullish" : "Bearish";
  const oiCheck: Check = !oi?.bias
    ? { key: "oi", label: "OI agrees", detail: oi ? "no OI candles yet" : "log in to Zerodha for option OI", ok: null }
    : {
        key: "oi",
        label: "OI agrees",
        detail: `${oi.bias.label} ${up ? oi.bias.pct : 100 - oi.bias.pct}% for ${up ? "CE" : "PE"}, ${oi.window}${oi.lead ? ` · ${oi.lead}` : ""}`,
        ok: oi.bias.label === want,
      };
  let strength: Check = { key: "strength", label: "Market strength", detail: "movers not loaded", ok: null };
  let volume: Check = { key: "volume", label: "Volume", detail: "movers not loaded", ok: null };
  if (m && m.stocks.length) {
    const way = m.stocks.filter((s) => (up ? s.change > 0 : s.change < 0)).length;
    const heavy = TOP5.filter((c) => {
      const s = m.stocks.find((x) => x.code === c);
      return s && (up ? s.change > 0 : s.change < 0);
    }).length;
    strength = {
      key: "strength",
      label: "Market strength",
      detail: `${way} of ${m.stocks.length} ${up ? "up" : "down"} · ${heavy} of top 5 heavyweights · top 5 = ${Math.round(m.top5Share * 100)}% of the move`,
      ok: way >= BREADTH_MIN && heavy >= HEAVY_MIN && m.top5Share < TOP5_MAX,
    };
    volume =
      m.volRatio == null
        ? { key: "volume", label: "Volume", detail: "no volume history yet", ok: null }
        : { key: "volume", label: "Volume", detail: `${m.volRatio.toFixed(1)}× usual for this time (needs ${VOL_MIN}×)`, ok: m.volRatio >= VOL_MIN };
  }
  return [oiCheck, strength, volume];
}

/** The nearest OI wall in the way of a call, strictly between entry and `to`. */
export function wallInWay(side: Side, entry: number, to: number, oi: OiSnap | null): number | null {
  if (!oi) return null;
  const up = side === "up";
  const ws = (up ? oi.ceWalls : oi.peWalls).filter((k) => (up ? k > entry && k <= to : k < entry && k >= to));
  if (!ws.length) return null;
  return up ? Math.min(...ws) : Math.max(...ws);
}

/** Blocks: any one (except the event warning) means WAIT. */
export function blocks(
  side: Side,
  entry: number,
  t1: number,
  oi: OiSnap | null,
  dayMove: { ret: number; sd: number } | null,
  eventTicked: boolean,
): Check[] {
  const up = side === "up";
  const wall = wallInWay(side, entry, t1, oi);
  const used = dayMove && dayMove.sd > 0 ? (dayMove.ret * (up ? 1 : -1)) / dayMove.sd : null;
  return [
    {
      key: "wall",
      label: wall ? `${up ? "CE" : "PE"} wall at ${lvl(wall)} before T1` : "No OI wall before T1",
      detail: !oi ? "no OI data" : wall ? `T1 ${lvl(t1)} is past it` : `T1 ${lvl(t1)} is clear`,
      ok: oi ? !wall : null,
    },
    {
      key: "used",
      label: used != null && used >= 1 ? "Day move used up (1σ)" : "Day move left",
      detail: dayMove ? `${(dayMove.ret * 100).toFixed(2)}% vs 1σ ${(dayMove.sd * 100).toFixed(2)}%` : "no σ yet",
      ok: used == null ? null : used < 1,
    },
    {
      key: "range",
      label: oi?.range ? "Range: writers on both sides" : "Not a range",
      detail: oi ? (oi.range ? "ATM call and put both short buildup, last 30 min" : "no heavy call and put writing together at ATM") : "no OI data",
      ok: oi ? !oi.range : null,
    },
    { key: "event", label: "No big event in 15 min", detail: "tick it yourself · warns only, never blocks", ok: eventTicked, warn: true },
  ];
}

export type State = "READY" | "WAIT" | "WATCH" | "IN TRADE";

export interface Verdict {
  state: State;
  text: string;
  met: number;
  /** Data-backed confirmations (missing data doesn't count against). */
  known: number;
}

/**
 * One line for the call card. `fired` = the trigger candle has closed (a trade is on, or just signalled);
 * otherwise the setup is the next one to watch.
 */
export function verdict(family: Family, fired: boolean, conf: Check[], blk: Check[], inTrade = false, need = NEED): Verdict {
  const met = conf.filter((c) => c.ok === true).length;
  const known = conf.filter((c) => c.ok !== null).length;
  const hard = blk.filter((b) => !b.warn && b.ok === false);
  const base = `${family} · ${met}/${conf.length} confirm`;
  if (inTrade) return { state: "IN TRADE", text: hard.length ? `${base} · ${hard[0].label}` : base, met, known };
  if (hard.length) return { state: "WAIT", text: hard[0].label, met, known };
  if (met < need) return { state: fired ? "WAIT" : "WATCH", text: base, met, known };
  return { state: fired ? "READY" : "WATCH", text: `${base} · no blocks`, met, known };
}

/**
 * Targets pulled in to stop just short of the nearest OI wall (or σ level) between entry and T2.
 * T1 stays unless it is past the new T2, then it moves halfway.
 */
export function trimTargets(side: Side, entry: number, t1: number, t2: number, oi: OiSnap | null, extra: number[] = []): { t1: number; t2: number; by: number | null } {
  const up = side === "up";
  const dir = up ? 1 : -1;
  const walls = [...(oi ? (up ? oi.ceWalls : oi.peWalls) : []), ...extra].filter((k) => (k - entry) * dir > 0 && (t2 - k) * dir > 0);
  if (!walls.length) return { t1, t2, by: null };
  const by = up ? Math.min(...walls) : Math.max(...walls);
  const nt2 = by - dir * WALL_GAP;
  if ((nt2 - entry) * dir <= 0) return { t1, t2, by: null };
  const nt1 = (t1 - nt2) * dir >= 0 ? entry + (nt2 - entry) / 2 : t1;
  return { t1: nt1, t2: nt2, by };
}

/** A price level that can trigger a support bounce, rejection or breakout. */
export interface Level {
  price: number;
  name: string;
  /** "floor" levels give CE bounces / PE breakdowns; "ceiling" levels give PE rejections / CE breakouts. */
  kind: "floor" | "ceiling";
}

export interface Bar {
  t: number;
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
}

export interface LevelTrigger {
  index: number;
  time: string;
  family: Family;
  side: Side;
  level: Level;
  /** Candle close: the entry. */
  entry: number;
  /** 5 points beyond the candle's wick. */
  stop: number;
}

/**
 * Support bounces, rejections and breaks of OI / σ / day levels on `bars` (one session, closed candles).
 *  - floor touched (low within `touch`), green close above it → Support, CE
 *  - ceiling touched, red close below it → Rejection, PE
 *  - close beyond a level after the candle before closed inside → Breakout (CE up through a ceiling, PE down through a floor)
 * Each level fires once per kind per session.
 */
export function levelTriggers(bars: Bar[], levels: Level[], touch = 10): LevelTrigger[] {
  const out: LevelTrigger[] = [];
  const seen = new Set<string>();
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i];
    const p = bars[i - 1];
    for (const L of levels) {
      const k = L.price;
      const add = (family: Family, side: Side) => {
        const key = `${family}${side}${k}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({ index: i, time: b.time, family, side, level: L, entry: b.close, stop: side === "up" ? b.low - 5 : b.high + 5 });
      };
      if (L.kind === "floor") {
        if (b.low <= k + touch && b.close > k && b.close > b.open && p.close > k - touch) add("Support", "up");
        else if (p.close >= k && b.close < k - 2 && b.close < b.open) add("Breakout", "down");
      } else {
        if (b.high >= k - touch && b.close < k && b.close < b.open && p.close < k + touch) add("Rejection", "down");
        else if (p.close <= k && b.close > k + 2 && b.close > b.open) add("Breakout", "up");
      }
    }
  }
  return out;
}

/** Where to wait next: the nearest floor below (CE bounce) or ceiling above (PE rejection) of price. */
export function nextLevel(side: Side, price: number, levels: Level[]): Level | null {
  const c = levels.filter((l) => (side === "up" ? l.kind === "floor" && l.price < price : l.kind === "ceiling" && l.price > price));
  if (!c.length) return null;
  return c.sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price))[0];
}

/** Merge levels within `gap` points into one, keeping both names ("PE floor + PDL"). */
export function mergeLevels(levels: Level[], gap = 15): Level[] {
  const out: Level[] = [];
  for (const L of [...levels].sort((a, b) => a.price - b.price)) {
    const m = out.find((o) => o.kind === L.kind && Math.abs(o.price - L.price) <= gap);
    if (m) {
      m.name = `${m.name} + ${L.name}`;
    } else out.push({ ...L });
  }
  return out;
}
