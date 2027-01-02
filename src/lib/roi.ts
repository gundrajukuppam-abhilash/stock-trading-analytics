import { round2 } from "./charges";
import { istDate } from "./instruments";
import type { RoundTrip } from "./types";

/**
 * ROI maths for the P&L screen.
 *
 * "Used capital" is the most money that was tied up in trades at one time:
 * premium paid for bought options, max loss for spreads, and an estimated margin
 * for sold options / futures. Money freed by closing a trade and reused later is
 * not counted twice, so ROI = net P&L ÷ peak used capital.
 */

export type Strategy = "Long CE" | "Long PE" | "Bull put spread" | "Bear call spread" | "Sold CE" | "Sold PE" | "Futures" | "Stocks";

export const STRATEGY_ORDER: Strategy[] = ["Long CE", "Long PE", "Bull put spread", "Bear call spread", "Sold CE", "Sold PE", "Futures", "Stocks"];

/**
 * Broker margin as a share of the sold strike's notional (span + exposure). Hedged index
 * credit spreads typically need about 2.8% of notional, several times their max loss.
 * An unhedged sold option or a future needs roughly 7%.
 */
const SPREAD_MARGIN_RATE = 0.028;
const MARGIN_RATE = 0.07;
/** Intraday (MIS) equity needs about a fifth of the trade value. */
const MIS_RATE = 0.2;

export interface OptionInfo {
  underlying: string;
  /** YYMMM (monthly) or YYMDD (weekly); "" when unknown. */
  expiry: string;
  strike: number;
  type: "CE" | "PE";
}

/** NIFTY26JAN22500CE (monthly) or NIFTY2612222500CE (weekly: YY, month 1-9/O/N/D, DD). */
export function parseOption(symbol: string): OptionInfo | null {
  const s = symbol.toUpperCase();
  const monthly = /^([A-Z&-]+?)(\d{2})([A-Z]{3})(\d+(?:\.\d+)?)(CE|PE)$/.exec(s);
  if (monthly) return { underlying: monthly[1], expiry: monthly[2] + monthly[3], strike: Number(monthly[4]), type: monthly[5] as "CE" | "PE" };
  const weekly = /^([A-Z&-]+?)(\d{2})([1-9OND])(\d{2})(\d+(?:\.\d+)?)(CE|PE)$/.exec(s);
  if (weekly) return { underlying: weekly[1], expiry: weekly[2] + weekly[3] + weekly[4], strike: Number(weekly[5]), type: weekly[6] as "CE" | "PE" };
  const loose = /^([A-Z&-]+).*?(CE|PE)$/.exec(s);
  return loose ? { underlying: loose[1], expiry: "", strike: NaN, type: loose[2] as "CE" | "PE" } : null;
}

/** One trade as the trader thinks of it: a single round trip, or all legs of a spread. */
export interface Position {
  strategy: Strategy;
  label: string;
  legs: RoundTrip[];
  entryTime: string;
  exitTime: string;
  netPnl: number;
  charges: number;
  /** Most capital this trade tied up at one time, in rupees. */
  used: number;
  /** netPnl ÷ used. */
  ret: number;
}

const t = (iso: string) => Date.parse(iso);
const bookKey = (o: OptionInfo) => `${o.underlying}|${o.expiry}|${o.type}`;

/**
 * Capital tied up by a set of legs open at the same moment, the way a broker margins a book:
 * a sold option with a bought option of the same underlying, expiry and type further out
 * is a spread and needs spread margin (~2.8% of notional, at least its max loss); an unhedged
 * sold option or a future needs ~7% of notional; a bought option needs its premium; stock its value.
 */
export function bookUsed(legs: RoundTrip[]): number {
  let used = 0;
  const books = new Map<string, { o: OptionInfo; rt: RoundTrip; qty: number }[]>();
  for (const rt of legs) {
    const value = rt.entryPrice * rt.quantity;
    if (rt.instrument === "FUTURE") used += value * MARGIN_RATE;
    else if (rt.instrument === "EQUITY") used += rt.intraday ? value * MIS_RATE : value;
    else {
      const o = parseOption(rt.symbol);
      if (!o) {
        used += rt.direction === "LONG" ? value : value * 20 * MARGIN_RATE;
        continue;
      }
      const k = bookKey(o);
      books.set(k, [...(books.get(k) ?? []), { o, rt, qty: rt.quantity }]);
    }
  }
  for (const legsOfBook of books.values()) {
    const longs = legsOfBook.filter((l) => l.rt.direction === "LONG");
    const shorts = legsOfBook.filter((l) => l.rt.direction === "SHORT");
    for (const sh of shorts) {
      // Any bought option of the same book covers the sold one. Further out = credit spread
      // (max loss = width − credit); nearer the money = debit spread (max loss = net debit).
      const cover = longs
        .filter((l) => l.qty > 0 && Number.isFinite(l.o.strike) && Number.isFinite(sh.o.strike))
        .sort((a, b) => Math.abs(a.o.strike - sh.o.strike) - Math.abs(b.o.strike - sh.o.strike));
      for (const l of cover) {
        if (sh.qty <= 0) break;
        const q = Math.min(sh.qty, l.qty);
        const credit = sh.rt.entryPrice - l.rt.entryPrice;
        const further = sh.o.type === "PE" ? l.o.strike < sh.o.strike : l.o.strike > sh.o.strike;
        used += further
          ? Math.max(Math.abs(sh.o.strike - l.o.strike) - credit, sh.o.strike * SPREAD_MARGIN_RATE) * q
          : Math.max(-credit, 0) * q;
        sh.qty -= q;
        l.qty -= q;
      }
      if (sh.qty > 0) used += (Number.isFinite(sh.o.strike) ? sh.o.strike : sh.rt.entryPrice * 20) * sh.qty * MARGIN_RATE;
    }
    for (const l of longs) used += l.rt.entryPrice * l.qty;
  }
  return used;
}

/** Most capital tied up at one time by these legs (margining the open book at each entry). */
export function peakUsedLegs(legs: RoundTrip[]): number {
  const times = [...new Set(legs.map((l) => t(l.entryTime)))].sort((a, b) => a - b);
  let peak = 0;
  for (const at of times) {
    // Open at `at`: entered by then and not yet exited (a leg closed at the same instant has freed its money).
    const open = legs.filter((l) => t(l.entryTime) <= at && t(l.exitTime) > at);
    if (open.length) peak = Math.max(peak, bookUsed(open));
  }
  return round2(peak);
}

/**
 * Group round trips into positions. Sold options that had a protective bought option of the
 * same underlying, expiry and type open alongside them become one spread per underlying,
 * expiry, type and entry day, with all its legs (partial fills and adjustments included).
 */
export function buildPositions(rts: RoundTrip[]): Position[] {
  const opt = new Map<RoundTrip, OptionInfo>();
  for (const r of rts) {
    if (r.instrument !== "OPTION") continue;
    const o = parseOption(r.symbol);
    if (o) opt.set(r, o);
  }
  const overlaps = (a: RoundTrip, b: RoundTrip) => t(a.entryTime) < t(b.exitTime) && t(b.entryTime) < t(a.exitTime);
  const spreadOf = new Map<RoundTrip, string>();
  for (const sh of rts) {
    const so = opt.get(sh);
    if (!so || sh.direction !== "SHORT") continue;
    const hedges = rts.filter((l) => {
      const lo = opt.get(l);
      return (
        !!lo &&
        l.direction === "LONG" &&
        bookKey(lo) === bookKey(so) &&
        overlaps(l, sh) &&
        (!Number.isFinite(so.strike) || !Number.isFinite(lo.strike) || (so.type === "PE" ? lo.strike < so.strike : lo.strike > so.strike))
      );
    });
    if (!hedges.length) continue;
    const key = `${bookKey(so)}|${istDate(sh.entryTime)}`;
    spreadOf.set(sh, key);
    for (const h of hedges) if (!spreadOf.has(h)) spreadOf.set(h, key);
  }

  const out: Position[] = [];
  const groups = new Map<string, RoundTrip[]>();
  for (const [r, k] of spreadOf) groups.set(k, [...(groups.get(k) ?? []), r]);
  for (const legs of groups.values()) {
    const o = opt.get(legs.find((l) => l.direction === "SHORT")!)!;
    const shortsK = [...new Set(legs.filter((l) => l.direction === "SHORT").map((l) => opt.get(l)!.strike))];
    const longsK = [...new Set(legs.filter((l) => l.direction === "LONG").map((l) => opt.get(l)!.strike))];
    const used = peakUsedLegs(legs);
    const netPnl = round2(legs.reduce((s, l) => s + l.netPnl, 0));
    out.push({
      strategy: o.type === "PE" ? "Bull put spread" : "Bear call spread",
      label: `${o.underlying} ${shortsK.join("/")}–${longsK.join("/")} ${o.type}`,
      legs,
      entryTime: legs.reduce((m, l) => (l.entryTime < m ? l.entryTime : m), legs[0].entryTime),
      exitTime: legs.reduce((m, l) => (l.exitTime > m ? l.exitTime : m), legs[0].exitTime),
      netPnl,
      charges: round2(legs.reduce((s, l) => s + l.charges, 0)),
      used,
      ret: used > 0 ? netPnl / used : 0,
    });
  }

  for (const rt of rts) {
    if (spreadOf.has(rt)) continue;
    let strategy: Strategy;
    if (rt.instrument === "OPTION") {
      const ty = opt.get(rt)?.type ?? (rt.symbol.toUpperCase().endsWith("PE") ? "PE" : "CE");
      strategy = rt.direction === "LONG" ? (ty === "CE" ? "Long CE" : "Long PE") : ty === "CE" ? "Sold CE" : "Sold PE";
    } else strategy = rt.instrument === "FUTURE" ? "Futures" : "Stocks";
    const used = round2(bookUsed([rt]));
    out.push({ strategy, label: rt.symbol, legs: [rt], entryTime: rt.entryTime, exitTime: rt.exitTime, netPnl: rt.netPnl, charges: rt.charges, used, ret: used > 0 ? rt.netPnl / used : 0 });
  }
  return out.sort((a, b) => a.exitTime.localeCompare(b.exitTime));
}

/** Most capital tied up at one time across these positions, margining all their open legs together. */
export function peakUsed(ps: Position[]): number {
  return peakUsedLegs(ps.flatMap((p) => p.legs));
}

export interface RoiWindow {
  net: number;
  used: number;
  /** net ÷ used, or null when nothing was traded. */
  roi: number | null;
  trades: number;
}

export function roiOf(ps: Position[]): RoiWindow {
  const net = round2(ps.reduce((s, p) => s + p.netPnl, 0));
  const used = peakUsed(ps);
  return { net, used, roi: used > 0 ? net / used : null, trades: ps.length };
}

export interface StrategyRoi extends RoiWindow {
  strategy: Strategy;
  winRate: number;
}

export interface RoiPoint {
  date: string;
  /** Cumulative net ÷ peak used capital of the whole period. */
  roi: number;
  /** Drawdown below the best ROI so far, in the same units. */
  drawdown: number;
  /** Nifty's % change since the period's first day, when known. */
  nifty: number | null;
}

export interface RoiReport extends RoiWindow {
  charges: number;
  positions: Position[];
  winRate: number;
  avgRet: number;
  avgWinRet: number;
  avgLossRet: number;
  maxDrawdown: number;
  curve: RoiPoint[];
  monthly: { month: string; roi: number | null; net: number }[];
  byStrategy: StrategyRoi[];
  best: Position[];
  worst: Position[];
  niftyReturn: number | null;
  firstDate: string;
  lastDate: string;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** Exit time given to legs that are still open, so they count as open until now and beyond. */
export const OPEN_EXIT = "9999-01-01T00:00:00.000Z";

/** Still-open lots as legs (no P&L yet) for margining the book. */
export function openLegs(lots: { symbol: string; segment: RoundTrip["segment"]; direction: "LONG" | "SHORT"; quantity: number; price: number; time: string }[]): RoundTrip[] {
  return lots.map((l) => ({
    symbol: l.symbol,
    segment: l.segment,
    instrument: l.segment === "EQ" ? "EQUITY" : /(CE|PE)$/i.test(l.symbol) ? "OPTION" : "FUTURE",
    direction: l.direction,
    quantity: l.quantity,
    entryPrice: l.price,
    exitPrice: l.price,
    entryTime: l.time,
    exitTime: OPEN_EXIT,
    grossPnl: 0,
    charges: 0,
    netPnl: 0,
    holdingDays: 0,
    intraday: false,
  }));
}

export interface RoiContext {
  /** Every round trip (and still-open leg) in the account, so hedges that opened before or
   *  closed after the period still count when margining the book inside it. */
  allLegs?: RoundTrip[];
  /** Period end, YYYY-MM-DD (IST), inclusive. */
  periodEnd?: string;
}

/**
 * Peak capital tied up between two IST dates (inclusive), margining every leg open at each
 * moment, whenever it was opened or closed.
 */
export function peakUsedBetween(legs: RoundTrip[], from?: string, to?: string): number {
  const lo = from ? t(`${from}T00:00:00+05:30`) : -Infinity;
  const hi = to ? t(`${to}T23:59:59+05:30`) : Infinity;
  const inWin = legs.filter((l) => t(l.entryTime) <= hi && t(l.exitTime) > lo);
  const times = [...new Set(inWin.map((l) => Math.max(t(l.entryTime), lo)))].sort((a, b) => a - b);
  let peak = 0;
  for (const at of times) {
    const open = inWin.filter((l) => t(l.entryTime) <= at && t(l.exitTime) > at);
    if (open.length) peak = Math.max(peak, bookUsed(open));
  }
  return round2(peak);
}

export function roiReport(rts: RoundTrip[], niftyCloses: { date: string; close: number }[] = [], periodStart?: string, ctx: RoiContext = {}): RoiReport {
  // Group spreads from all legs so a hedge closed after the period still pairs with its sold leg.
  // A trade belongs to the period its last leg closed in.
  const inPeriod = (p: Position) => {
    if (p.legs.some((l) => l.exitTime >= OPEN_EXIT)) return false; // still open
    const d = istDate(p.exitTime);
    return (!periodStart || d >= periodStart) && (!ctx.periodEnd || d <= ctx.periodEnd);
  };
  const positions = ctx.allLegs ? buildPositions(ctx.allLegs).filter(inPeriod) : buildPositions(rts);
  const base = roiOf(positions);
  if (ctx.allLegs) {
    base.used = peakUsedBetween(ctx.allLegs, periodStart, ctx.periodEnd);
    base.roi = base.used > 0 ? base.net / base.used : null;
  }
  const wins = positions.filter((p) => p.netPnl > 0);
  const losses = positions.filter((p) => p.netPnl <= 0);

  // Daily curve by exit date.
  const byDay = new Map<string, number>();
  for (const p of positions) {
    const d = istDate(p.exitTime);
    byDay.set(d, (byDay.get(d) ?? 0) + p.netPnl);
  }
  const days = [...byDay.keys()].sort();
  const firstDate = periodStart && days.length && periodStart < days[0] ? periodStart : (days[0] ?? "");
  const lastDate = days[days.length - 1] ?? "";
  const closes = niftyCloses.filter((c) => c.date >= firstDate && c.date <= lastDate).sort((a, b) => a.date.localeCompare(b.date));
  // Nifty base: the last close before the period starts, else its first close.
  const before = niftyCloses.filter((c) => c.date < firstDate).sort((a, b) => a.date.localeCompare(b.date));
  const niftyBase = before.length ? before[before.length - 1].close : closes[0]?.close;
  const niftyAt = (d: string): number | null => {
    if (!niftyBase) return null;
    let c: number | null = null;
    for (const x of closes) {
      if (x.date > d) break;
      c = x.close;
    }
    return c == null ? null : c / niftyBase - 1;
  };

  let cum = 0;
  let peak = 0;
  let maxDrawdown = 0;
  const curve: RoiPoint[] = days.map((date) => {
    cum += byDay.get(date)!;
    const roi = base.used > 0 ? cum / base.used : 0;
    peak = Math.max(peak, roi);
    maxDrawdown = Math.min(maxDrawdown, roi - peak);
    return { date, roi, drawdown: roi - peak, nifty: niftyAt(date) };
  });

  const monthKeys = [...new Set(days.map((d) => d.slice(0, 7)))].sort();
  const monthly = monthKeys.map((month) => {
    const w = roiOf(positions.filter((p) => istDate(p.exitTime).startsWith(month)));
    return { month, roi: w.roi, net: w.net };
  });

  const byStrategy: StrategyRoi[] = STRATEGY_ORDER.map((strategy) => {
    const ps = positions.filter((p) => p.strategy === strategy);
    return { strategy, ...roiOf(ps), winRate: ps.length ? ps.filter((p) => p.netPnl > 0).length / ps.length : 0 };
  }).filter((s) => s.trades > 0);

  const ranked = [...positions].sort((a, b) => b.ret - a.ret);
  const niftyReturn = lastDate ? niftyAt(lastDate) : null;

  return {
    ...base,
    charges: round2(positions.reduce((s, p) => s + p.charges, 0)),
    positions,
    winRate: positions.length ? wins.length / positions.length : 0,
    avgRet: mean(positions.map((p) => p.ret)),
    avgWinRet: mean(wins.map((p) => p.ret)),
    avgLossRet: mean(losses.map((p) => p.ret)),
    maxDrawdown,
    curve,
    monthly,
    byStrategy,
    best: ranked.filter((p) => p.netPnl > 0).slice(0, 3),
    worst: ranked.filter((p) => p.netPnl < 0).slice(-3).reverse(),
    niftyReturn,
    firstDate,
    lastDate,
  };
}

// ---------------------------------------------------------------------------
// Capital moves (additions / withdrawals)
// ---------------------------------------------------------------------------

export interface CapitalMove {
  /** YYYY-MM-DD */
  date: string;
  /** Positive = added, negative = withdrawn. */
  amount: number;
  note: string;
}

const num = (s: string | undefined) => {
  const n = Number(String(s ?? "").replace(/[₹,\s]/g, ""));
  return Number.isFinite(n) ? n : 0;
};

function toIsoDate(s: string): string | null {
  const t = s.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/.exec(t);
  if (m) return `${m[3]}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`;
  return null;
}

/**
 * Pull deposits and withdrawals out of a Zerodha Console funds statement (ledger) CSV.
 * Columns: particulars, posting_date, cost_center, voucher_type, debit, credit, net_balance.
 * Bank receipts are additions; bank payments (payouts) are withdrawals. Everything else
 * (trades, charges, settlements) is trading and is ignored here.
 */
/** Cash in the trading account at the end of a day, from the ledger (margin blocked added back). */
export interface LedgerBalance {
  date: string;
  /** Cash at the end of the day, with margin blocked added back. */
  cash: number;
  /** Margin still blocked at the end of the day (part of cash). */
  blocked?: number;
}

const prevDay = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 86400e3).toISOString().slice(0, 10);

/** A day's "Net obligation for Equity F&O" (credit − debit): sell − buy value − actual charges. */
export interface FoObligation {
  date: string;
  amount: number;
}

export function parseFundsStatement(rows: string[][]): {
  moves: CapitalMove[];
  skipped: number;
  balances: LedgerBalance[];
  obligations: FoObligation[];
  /** "Net settlement for Equity" per day: shares sold − bought (credit − debit). */
  equity: FoObligation[];
} {
  const hi = rows.findIndex((r) => r.some((c) => /posting_?date|^date$/i.test(c.trim().replace(/\s+/g, "_"))));
  if (hi < 0) throw new Error("This doesn't look like a Console funds statement (no posting date column)");
  const header = rows[hi].map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
  const col = (...names: string[]) => header.findIndex((h) => names.includes(h));
  const iDate = col("posting_date", "date");
  const iPart = col("particulars", "narration", "description");
  const iType = col("voucher_type", "type");
  const iDebit = col("debit");
  const iCredit = col("credit");
  if (iDebit < 0 || iCredit < 0) throw new Error("This funds statement has no debit/credit columns");

  const iBal = col("net_balance", "balance", "closing_balance");
  const moves: CapitalMove[] = [];
  const byDay = new Map<string, number>();
  const fo = new Map<string, number>();
  const eq = new Map<string, number>();
  const blockedAt = new Map<string, number>();
  let opening: number | null = null;
  let blocked = 0; // margin blocked takes cash off the balance but it's still yours
  let skipped = 0;
  for (const r of rows.slice(hi + 1)) {
    const date = toIsoDate(r[iDate] ?? "");
    const part = (r[iPart] ?? "").trim();
    if (!date) {
      if (iBal >= 0 && /opening balance/i.test(part) && r[iBal]?.trim()) opening = num(r[iBal]);
      if (!/(opening|closing) balance/i.test(part) && r.some((c) => c.trim())) skipped++;
      continue;
    }
    const type = (r[iType] ?? "").toLowerCase();
    const p = part.toLowerCase();
    const credit = num(r[iCredit]);
    const debit = num(r[iDebit]);
    if (/margin (blocked|reversed)/.test(p)) blocked += debit - credit;
    if (/net obligation for equity f&o/.test(p)) fo.set(date, round2((fo.get(date) ?? 0) + credit - debit));
    else if (/net settlement for equity/.test(p)) eq.set(date, round2((eq.get(date) ?? 0) + credit - debit));
    if (iBal >= 0 && r[iBal]?.trim()) {
      byDay.set(date, round2(num(r[iBal]) + blocked));
      blockedAt.set(date, round2(blocked));
    }
    const receipt = type.includes("bank receipt") || /funds? added|pay ?in|deposit/.test(p);
    const payment = type.includes("bank payment") || /payout|withdraw/.test(p);
    if (receipt && credit > 0) moves.push({ date, amount: credit, note: part || "Added" });
    else if (payment && debit > 0) moves.push({ date, amount: -debit, note: part || "Withdrawal" });
  }
  const balances: LedgerBalance[] = [...byDay.entries()].map(([date, cash]) => (blockedAt.get(date) ? { date, cash, blocked: blockedAt.get(date) } : { date, cash }));
  if (opening !== null && balances.length) balances.unshift({ date: prevDay(balances[0].date), cash: round2(opening) });
  const daily = (m: Map<string, number>) => [...m.entries()].map(([date, amount]) => ({ date, amount }));
  return { moves, skipped, balances, obligations: daily(fo), equity: daily(eq) };
}

/** Newer uploads win for the same day. */
export function mergeObligations(a: FoObligation[], b: FoObligation[]): FoObligation[] {
  const m = new Map(a.map((x) => [x.date, x.amount]));
  for (const x of b) m.set(x.date, x.amount);
  return [...m.entries()].map(([date, amount]) => ({ date, amount })).sort((x, y) => x.date.localeCompare(y.date));
}

const dailyKey = (kind: "fo" | "eq", userId: string) => `tl_ledger_${kind}:${userId}`;

/** Stored daily ledger amounts (F&O obligations or equity settlements). */
export function loadDaily(kind: "fo" | "eq", userId: string): FoObligation[] {
  try {
    const xs: FoObligation[] = JSON.parse(localStorage.getItem(dailyKey(kind, userId)) ?? "[]");
    return Array.isArray(xs) ? xs : [];
  } catch {
    return [];
  }
}

/** Stored F&O obligations as the map analyze() takes, or undefined when none. */
export function loadObligations(userId: string): Map<string, number> | undefined {
  const xs = loadDaily("fo", userId);
  return xs.length ? new Map(xs.map((x) => [x.date, x.amount])) : undefined;
}

export function saveDaily(kind: "fo" | "eq", userId: string, xs: FoObligation[]): void {
  try {
    localStorage.setItem(dailyKey(kind, userId), JSON.stringify(xs));
  } catch {
    /* private mode */
  }
}

/** Newer uploads win for the same day. */
export function mergeBalances(a: LedgerBalance[], b: LedgerBalance[]): LedgerBalance[] {
  const m = new Map(a.map((x) => [x.date, x]));
  for (const x of b) m.set(x.date, x);
  return [...m.values()].sort((x, y) => x.date.localeCompare(y.date));
}

export function mergeMoves(a: CapitalMove[], b: CapitalMove[]): CapitalMove[] {
  const key = (m: CapitalMove) => `${m.date}|${m.amount}|${m.note}`;
  const seen = new Set(a.map(key));
  return [...a, ...b.filter((m) => !seen.has(key(m)) && (seen.add(key(m)), true))].sort((x, y) => x.date.localeCompare(y.date));
}

/** A line in the Capital moves list after netting out Zerodha's own settlements. */
export interface NettedMove extends CapitalMove {
  /** "settled": Zerodha sent cash to the bank and it hasn't come back (yet). */
  kind: "add" | "withdraw" | "settled" | "settleDiff";
  /** The statement rows this line stands for, when it nets several. */
  parts?: CapitalMove[];
}

const SETTLEMENT = /auto-?settled|quarterly settlement|transferred back|running account settlement/i;
const addDaysIso = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);

/**
 * Zerodha's settlements (cash sent to the bank) that the trader added back within a few days
 * are not real withdrawals: net each one against the money added back, keeping only the
 * difference. Same-day in-and-out pairs are netted too. The total of the list always equals
 * the total of the moves, so the capital still adds up.
 */
export function netCapitalMoves(moves: CapitalMove[]): { list: NettedMove[]; hidden: CapitalMove[] } {
  const sorted = [...moves].sort((a, b) => a.date.localeCompare(b.date));
  const used = new Set<CapitalMove>();
  const list: NettedMove[] = [];
  const hidden: CapitalMove[] = [];
  const isSettlement = (m: CapitalMove) => m.amount < 0 && SETTLEMENT.test(m.note);
  const net = (parts: CapitalMove[], note: string, settlement = false) => {
    parts.forEach((x) => used.add(x));
    hidden.push(...parts);
    const amount = round2(parts.reduce((s, x) => s + x.amount, 0));
    // A settlement that came back in full still gets a (zero) line, for the settlements table.
    if (settlement || Math.abs(amount) >= 1) list.push({ date: parts[0].date, amount, note, kind: settlement ? "settleDiff" : amount > 0 ? "add" : "withdraw", parts });
  };
  for (const m of sorted) {
    if (!isSettlement(m) || used.has(m)) continue;
    const out = -m.amount;
    const back: CapitalMove[] = [];
    let sum = 0;
    for (const a of sorted) {
      if (sum >= out * 0.95) break;
      if (a.amount > 0 && !used.has(a) && !isSettlement(a) && a.date >= m.date && a.date <= addDaysIso(m.date, 4)) {
        back.push(a);
        sum += a.amount;
      }
    }
    if (back.length && sum >= out * 0.8 && sum <= out * 1.05) net([m, ...back], "Zerodha settlement, added back", true);
    else {
      used.add(m);
      list.push({ ...m, kind: "settled" });
    }
  }
  const byDay = new Map<string, CapitalMove[]>();
  for (const m of sorted) if (!used.has(m)) byDay.set(m.date, [...(byDay.get(m.date) ?? []), m]);
  for (const day of byDay.values()) {
    if (day.some((x) => x.amount > 0) && day.some((x) => x.amount < 0)) net(day, "Added and withdrawn the same day");
    else for (const x of day) list.push({ ...x, kind: x.amount > 0 ? "add" : "withdraw" });
  }
  list.sort((a, b) => a.date.localeCompare(b.date));
  return { list, hidden };
}

/** One Zerodha settlement: sent to the bank, what came back (if any), and the difference. */
export interface SettlementRow {
  date: string;
  sent: number;
  back: number;
  backDates: string[];
  /** back − sent (negative = less came back). */
  diff: number;
}

/** Zerodha settlements in `moves`, oldest first, matched with the money added back. */
export function settlementRows(moves: CapitalMove[]): SettlementRow[] {
  const rows: SettlementRow[] = [];
  for (const m of netCapitalMoves(moves).list) {
    if (m.kind === "settled") rows.push({ date: m.date, sent: -m.amount, back: 0, backDates: [], diff: m.amount });
    else if (m.kind === "settleDiff" && m.parts?.length) {
      const [out, ...back] = m.parts;
      const backSum = round2(back.reduce((s, x) => s + x.amount, 0));
      rows.push({ date: out.date, sent: -out.amount, back: backSum, backDates: [...new Set(back.map((x) => x.date))], diff: m.amount });
    }
  }
  return rows;
}

const moveTotals = (moves: CapitalMove[]) => {
  const { list } = netCapitalMoves(moves);
  const added = list.filter((m) => m.kind === "add").reduce((s, m) => s + m.amount, 0);
  const withdrawn = -list.filter((m) => m.kind === "withdraw").reduce((s, m) => s + m.amount, 0);
  const settled = -list.filter((m) => m.kind === "settled").reduce((s, m) => s + m.amount, 0);
  // Settled to the bank minus what was added back (negative = less came back).
  const settleDiff = list.filter((m) => m.kind === "settleDiff").reduce((s, m) => s + m.amount, 0);
  return { added, withdrawn, settled, settleDiff };
};

export interface CapitalFlow {
  start: number;
  added: number;
  withdrawn: number;
  /** Zerodha settlements sent to the bank and not added back (in the period). */
  settled: number;
  /** Settlements added back, less what was settled (negative = less came back). */
  settleDiff: number;
  pnl: number;
  now: number;
  /** Ledger only: fees and small differences not in trade P&L, so the cards add up. */
  other?: number;
  /** Ledger only: shares sold − bought ("Net settlement for Equity"). */
  stocks?: number;
  /**
   * Ledger only: F&O cash in the period that isn't P&L in it yet (or was P&L of an earlier
   * period): premium of positions still open at the end, less those open at the start.
   */
  openTrades?: number;
  /** Ledger only: margin still blocked at the end (part of `now`). */
  blocked?: number;
  /** Capital at the end of each day that had a move or a closed trade. */
  series: { date: string; capital: number; move: number }[];
}

/** Work backwards from capital now: start = now − added + withdrawn − P&L. */
export function capitalFlow(now: number, moves: CapitalMove[], dailyPnl: { date: string; pnl: number }[], from: string, to: string): CapitalFlow {
  const inRange = moves.filter((m) => m.date >= from && m.date <= to);
  const { added, withdrawn, settled, settleDiff } = moveTotals(inRange);
  const pnlDays = dailyPnl.filter((d) => d.date >= from && d.date <= to);
  const pnl = pnlDays.reduce((s, d) => s + d.pnl, 0);
  const start = now - added + withdrawn + settled - settleDiff - pnl;
  const dates = [...new Set([...inRange.map((m) => m.date), ...pnlDays.map((d) => d.date)])].sort();
  let cap = start;
  const series = [{ date: from, capital: round2(start), move: 0 }];
  for (const d of dates) {
    const move = inRange.filter((m) => m.date === d).reduce((s, m) => s + m.amount, 0);
    cap += move + pnlDays.filter((x) => x.date === d).reduce((s, x) => s + x.pnl, 0);
    series.push({ date: d, capital: round2(cap), move });
  }
  return { start: round2(start), added: round2(added), withdrawn: round2(withdrawn), settled: round2(settled), settleDiff: round2(settleDiff), pnl: round2(pnl), now: round2(now), series };
}

/**
 * Capital from the ledger: cash in the account each day, incl. margin blocked (after the
 * ledger's last day, carried forward with moves and trade P&L). Pledged holdings aren't in
 * the ledger; they're reported apart, at today's value (today's capital − today's cash).
 */
export function ledgerCapitalFlow(opts: {
  balances: LedgerBalance[];
  capitalToday: number;
  today: string;
  moves: CapitalMove[];
  dailyPnl: { date: string; pnl: number }[];
  from: string;
  to: string;
  /** Daily F&O obligations and equity settlements from the statement, when stored. */
  obligations?: FoObligation[];
  equity?: FoObligation[];
}): CapitalFlow & { pledged: number } {
  const { balances, moves, dailyPnl, from, to, today } = opts;
  const bal = [...balances].sort((a, b) => a.date.localeCompare(b.date));
  const cashAt = (d: string) => {
    let base = bal[0];
    for (const b of bal) if (b.date <= d) base = b;
    if (!base) return 0;
    if (base.date >= d || base !== bal[bal.length - 1]) return base.cash;
    const later = (x: { date: string }) => x.date > base.date && x.date <= d;
    return base.cash + moves.filter(later).reduce((s, m) => s + m.amount, 0) + dailyPnl.filter(later).reduce((s, x) => s + x.pnl, 0);
  };
  const pledged = Math.max(0, opts.capitalToday - cashAt(today));
  const capAt = (d: string) => round2(cashAt(d));

  const inRange = moves.filter((m) => m.date >= from && m.date <= to);
  const { added, withdrawn, settled, settleDiff } = moveTotals(inRange);
  const pnlDays = dailyPnl.filter((d) => d.date >= from && d.date <= to);
  const pnl = pnlDays.reduce((s, d) => s + d.pnl, 0);
  const start = capAt(prevDay(from));
  const dates = [...new Set([...bal.map((b) => b.date), ...inRange.map((m) => m.date), ...pnlDays.map((d) => d.date)])].filter((d) => d >= from && d <= to).sort();
  const series = [{ date: from, capital: start, move: 0 }];
  for (const d of dates) series.push({ date: d, capital: capAt(d), move: inRange.filter((m) => m.date === d).reduce((s, m) => s + m.amount, 0) });
  const now = capAt(to);
  const sumIn = (xs: FoObligation[] | undefined) => (xs ?? []).filter((x) => x.date >= from && x.date <= to).reduce((s, x) => s + x.amount, 0);
  const stocks = round2(sumIn(opts.equity));
  // F&O cash the statement booked in the period vs trade P&L closed in it. Only over the days
  // the statement covers, so a missing statement never turns P&L into a difference here.
  const lastOb = opts.obligations?.length ? opts.obligations.reduce((m, x) => (x.date > m ? x.date : m), "") : "";
  const covered = (d: string) => d <= lastOb && (balances[0]?.date ?? "9") <= d;
  const openTrades = lastOb ? round2(sumIn(opts.obligations) - pnlDays.filter((d) => covered(d.date)).reduce((s, d) => s + d.pnl, 0)) : 0;
  let blocked = 0;
  for (const b of bal) if (b.date <= to) blocked = b.blocked ?? 0;
  const other = round2(now - (start + added - withdrawn - settled + settleDiff + pnl + stocks + openTrades));
  return { start, added: round2(added), withdrawn: round2(withdrawn), settled: round2(settled), settleDiff: round2(settleDiff), pnl: round2(pnl), now, series, pledged: round2(pledged), other, stocks, openTrades, blocked: round2(blocked) };
}
