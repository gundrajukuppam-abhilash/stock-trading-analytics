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

/** Rough SPAN + exposure margin as a share of notional, for sold options and futures. */
const MARGIN_RATE = 0.12;
/** Intraday (MIS) equity needs about a fifth of the trade value. */
const MIS_RATE = 0.2;

export interface OptionInfo {
  underlying: string;
  strike: number;
  type: "CE" | "PE";
}

/** NIFTY26JAN22500CE (monthly) or NIFTY2612222500CE (weekly: YY, month 1-9/O/N/D, DD). */
export function parseOption(symbol: string): OptionInfo | null {
  const s = symbol.toUpperCase();
  const monthly = /^([A-Z&-]+?)(\d{2})([A-Z]{3})(\d+(?:\.\d+)?)(CE|PE)$/.exec(s);
  if (monthly) return { underlying: monthly[1], strike: Number(monthly[4]), type: monthly[5] as "CE" | "PE" };
  const weekly = /^([A-Z&-]+?)(\d{2})([1-9OND])(\d{2})(\d+(?:\.\d+)?)(CE|PE)$/.exec(s);
  if (weekly) return { underlying: weekly[1], strike: Number(weekly[5]), type: weekly[6] as "CE" | "PE" };
  const loose = /^([A-Z&-]+).*?(CE|PE)$/.exec(s);
  return loose ? { underlying: loose[1], strike: NaN, type: loose[2] as "CE" | "PE" } : null;
}

/** One trade as the trader thinks of it: a single round trip, or both legs of a spread. */
export interface Position {
  strategy: Strategy;
  label: string;
  legs: RoundTrip[];
  entryTime: string;
  exitTime: string;
  netPnl: number;
  charges: number;
  /** Capital this trade tied up, in rupees. */
  used: number;
  /** netPnl ÷ used. */
  ret: number;
}

function usedFor(rt: RoundTrip): number {
  const value = rt.entryPrice * rt.quantity;
  if (rt.instrument === "OPTION") {
    if (rt.direction === "LONG") return value;
    const o = parseOption(rt.symbol);
    const notional = o && Number.isFinite(o.strike) ? o.strike * rt.quantity : value * 20;
    return notional * MARGIN_RATE;
  }
  if (rt.instrument === "FUTURE") return value * MARGIN_RATE;
  return rt.intraday ? value * MIS_RATE : value;
}

const within = (a: string, b: string, minutes: number) => Math.abs(Date.parse(a) - Date.parse(b)) <= minutes * 60_000;

/** Pair each sold option with a bought hedge (same underlying and type, same day, same quantity) into a spread. */
export function buildPositions(rts: RoundTrip[]): Position[] {
  const out: Position[] = [];
  const paired = new Set<RoundTrip>();
  const longs = rts.filter((r) => r.instrument === "OPTION" && r.direction === "LONG");

  for (const short of rts) {
    if (short.instrument !== "OPTION" || short.direction !== "SHORT") continue;
    const so = parseOption(short.symbol);
    if (!so) continue;
    const day = istDate(short.entryTime);
    const hedge = longs
      .filter((l) => {
        if (paired.has(l) || l.quantity !== short.quantity || istDate(l.entryTime) !== day) return false;
        const lo = parseOption(l.symbol);
        return !!lo && lo.underlying === so.underlying && lo.type === so.type && l.symbol !== short.symbol && within(l.entryTime, short.entryTime, 60);
      })
      .sort((a, b) => Math.abs(Date.parse(a.entryTime) - Date.parse(short.entryTime)) - Math.abs(Date.parse(b.entryTime) - Date.parse(short.entryTime)))[0];
    if (!hedge) continue;
    paired.add(short);
    paired.add(hedge);
    const lo = parseOption(hedge.symbol)!;
    const credit = (short.entryPrice - hedge.entryPrice) * short.quantity;
    const width = Number.isFinite(so.strike) && Number.isFinite(lo.strike) ? Math.abs(so.strike - lo.strike) * short.quantity : NaN;
    const used = Number.isFinite(width) && width - credit > 0 ? width - credit : short.entryPrice * short.quantity * 3;
    const netPnl = round2(short.netPnl + hedge.netPnl);
    const strategy: Strategy = so.type === "PE" ? "Bull put spread" : "Bear call spread";
    out.push({
      strategy,
      label: `${so.underlying} ${so.strike}/${lo.strike} ${so.type}`,
      legs: [short, hedge],
      entryTime: short.entryTime < hedge.entryTime ? short.entryTime : hedge.entryTime,
      exitTime: short.exitTime > hedge.exitTime ? short.exitTime : hedge.exitTime,
      netPnl,
      charges: round2(short.charges + hedge.charges),
      used,
      ret: used > 0 ? netPnl / used : 0,
    });
  }

  for (const rt of rts) {
    if (paired.has(rt)) continue;
    let strategy: Strategy;
    if (rt.instrument === "OPTION") {
      const t = parseOption(rt.symbol)?.type ?? (rt.symbol.toUpperCase().endsWith("PE") ? "PE" : "CE");
      strategy = rt.direction === "LONG" ? (t === "CE" ? "Long CE" : "Long PE") : t === "CE" ? "Sold CE" : "Sold PE";
    } else strategy = rt.instrument === "FUTURE" ? "Futures" : "Stocks";
    const used = usedFor(rt);
    out.push({
      strategy,
      label: rt.symbol,
      legs: [rt],
      entryTime: rt.entryTime,
      exitTime: rt.exitTime,
      netPnl: rt.netPnl,
      charges: rt.charges,
      used,
      ret: used > 0 ? rt.netPnl / used : 0,
    });
  }
  return out.sort((a, b) => a.exitTime.localeCompare(b.exitTime));
}

/** Most capital tied up at one time across these positions. */
export function peakUsed(ps: Position[]): number {
  const ev: [number, number][] = [];
  for (const p of ps) {
    ev.push([Date.parse(p.entryTime), p.used]);
    ev.push([Date.parse(p.exitTime), -p.used]);
  }
  // At the same instant, release before adding so back-to-back trades reuse the money.
  ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let cur = 0;
  let peak = 0;
  for (const [, d] of ev) {
    cur += d;
    peak = Math.max(peak, cur);
  }
  return round2(peak);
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

export function roiReport(rts: RoundTrip[], niftyCloses: { date: string; close: number }[] = [], periodStart?: string): RoiReport {
  const positions = buildPositions(rts);
  const base = roiOf(positions);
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
export function parseFundsStatement(rows: string[][]): { moves: CapitalMove[]; skipped: number } {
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

  const moves: CapitalMove[] = [];
  let skipped = 0;
  for (const r of rows.slice(hi + 1)) {
    const date = toIsoDate(r[iDate] ?? "");
    if (!date) {
      skipped++;
      continue;
    }
    const type = (r[iType] ?? "").toLowerCase();
    const part = (r[iPart] ?? "").trim();
    const p = part.toLowerCase();
    const credit = num(r[iCredit]);
    const debit = num(r[iDebit]);
    const receipt = type.includes("bank receipt") || /funds? added|pay ?in|deposit/.test(p);
    const payment = type.includes("bank payment") || /payout|withdraw/.test(p);
    if (receipt && credit > 0) moves.push({ date, amount: credit, note: part || "Added" });
    else if (payment && debit > 0) moves.push({ date, amount: -debit, note: part || "Withdrawal" });
  }
  return { moves, skipped };
}

export function mergeMoves(a: CapitalMove[], b: CapitalMove[]): CapitalMove[] {
  const key = (m: CapitalMove) => `${m.date}|${m.amount}|${m.note}`;
  const seen = new Set(a.map(key));
  return [...a, ...b.filter((m) => !seen.has(key(m)) && (seen.add(key(m)), true))].sort((x, y) => x.date.localeCompare(y.date));
}

export interface CapitalFlow {
  start: number;
  added: number;
  withdrawn: number;
  pnl: number;
  now: number;
  /** Capital at the end of each day that had a move or a closed trade. */
  series: { date: string; capital: number; move: number }[];
}

/** Work backwards from capital now: start = now − added + withdrawn − P&L. */
export function capitalFlow(now: number, moves: CapitalMove[], dailyPnl: { date: string; pnl: number }[], from: string, to: string): CapitalFlow {
  const inRange = moves.filter((m) => m.date >= from && m.date <= to);
  const added = inRange.filter((m) => m.amount > 0).reduce((s, m) => s + m.amount, 0);
  const withdrawn = -inRange.filter((m) => m.amount < 0).reduce((s, m) => s + m.amount, 0);
  const pnlDays = dailyPnl.filter((d) => d.date >= from && d.date <= to);
  const pnl = pnlDays.reduce((s, d) => s + d.pnl, 0);
  const start = now - added + withdrawn - pnl;
  const dates = [...new Set([...inRange.map((m) => m.date), ...pnlDays.map((d) => d.date)])].sort();
  let cap = start;
  const series = [{ date: from, capital: round2(start), move: 0 }];
  for (const d of dates) {
    const move = inRange.filter((m) => m.date === d).reduce((s, m) => s + m.amount, 0);
    cap += move + pnlDays.filter((x) => x.date === d).reduce((s, x) => s + x.pnl, 0);
    series.push({ date: d, capital: round2(cap), move });
  }
  return { start: round2(start), added: round2(added), withdrawn: round2(withdrawn), pnl: round2(pnl), now: round2(now), series };
}
