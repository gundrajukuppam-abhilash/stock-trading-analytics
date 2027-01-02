import { estimateCharges, orderBrokerage, round2 } from "./charges";
import { instrumentType, istDate } from "./instruments";
import type { OpenLot, RoundTrip, Trade } from "./types";

// ---------------------------------------------------------------------------
// 1. FIFO matching: turn fills into closed round trips
// ---------------------------------------------------------------------------

export interface MatchResult {
  roundTrips: RoundTrip[];
  /** Positions still open at the end of the data. */
  openLots: OpenLot[];
  /** Equity sells with no matching buy — shares bought before the uploaded date range. */
  unmatchedSells: OpenLot[];
}

/**
 * The funds statement's daily "Net obligation for Equity F&O" (credit − debit): F&O sell value
 * − buy value − that day's actual charges. Where it covers a day, charges come from it.
 */
export type LedgerObligations = Map<string, number>;

export function matchTrades(trades: Trade[], ledger?: LedgerObligations): MatchResult {
  const sorted = [...trades].sort((a, b) => a.time.localeCompare(b.time));
  // Brokerage is per executed order: share each order's brokerage across its fills by quantity.
  const orders: Orders = new Map();
  for (const t of sorted) {
    const k = orderKey(t);
    const o = orders.get(k) ?? { qty: 0, value: 0 };
    o.qty += t.quantity;
    o.value += t.quantity * t.price;
    orders.set(k, o);
  }
  const factor = ledger?.size ? dayFactors(sorted, orders, ledger) : undefined;
  const lastDate = sorted.length ? istDate(sorted[sorted.length - 1].time) : "";
  const books = new Map<string, OpenLot[]>();
  const roundTrips: RoundTrip[] = [];
  const unmatchedSells: OpenLot[] = [];

  for (const t of sorted) {
    const key = `${t.segment}|${t.symbol}`;
    const lots = books.get(key) ?? [];
    books.set(key, lots);
    const date = istDate(t.time);

    // Cash equity can only be shorted intraday. A short lot that survives past its
    // day is really a sale of shares bought before the data starts.
    if (t.segment === "EQ") flushStaleShorts(lots, date, unmatchedSells);

    const closing = t.side === "BUY" ? "SHORT" : "LONG";
    let remaining = t.quantity;
    while (remaining > 0 && lots.length && lots[0].direction === closing) {
      const lot = lots[0];
      const qty = Math.min(remaining, lot.quantity);
      roundTrips.push(makeRoundTrip(lot, t, qty, orders, factor));
      lot.quantity -= qty;
      remaining -= qty;
      if (lot.quantity === 0) lots.shift();
    }
    if (remaining > 0) {
      lots.push({
        symbol: t.symbol,
        segment: t.segment,
        direction: t.side === "BUY" ? "LONG" : "SHORT",
        quantity: remaining,
        price: t.price,
        time: t.time,
        orderId: orderKey(t),
      });
    }
  }

  const openLots: OpenLot[] = [];
  for (const lots of books.values()) {
    for (const lot of lots) {
      if (lot.segment === "EQ" && lot.direction === "SHORT" && istDate(lot.time) !== lastDate) unmatchedSells.push(lot);
      else openLots.push(lot);
    }
  }
  return { roundTrips, openLots, unmatchedSells };
}

function flushStaleShorts(lots: OpenLot[], today: string, out: OpenLot[]) {
  for (let i = lots.length - 1; i >= 0; i--) {
    if (lots[i].direction === "SHORT" && istDate(lots[i].time) !== today) out.push(...lots.splice(i, 1));
  }
}

type Orders = Map<string, { qty: number; value: number }>;
const orderKey = (t: Trade) => `${t.symbol}|${t.orderId || t.tradeId || t.time}`;

/** Estimated charges on one side (buy or sell) of `qty` units from one order. */
function sideCharges(p: { symbol: string; segment: Trade["segment"]; side: "BUY" | "SELL"; price: number; qty: number; order?: string; date: string; intraday: boolean }, orders: Orders): number {
  const instrument = instrumentType(p.symbol, p.segment);
  const o = p.order ? orders.get(p.order) : undefined;
  const value = p.price * p.qty;
  const brokerage = o && o.qty > 0 ? (orderBrokerage({ instrument, intraday: p.intraday }, o.value) * p.qty) / o.qty : undefined;
  return estimateCharges({
    instrument,
    intraday: p.intraday,
    segment: p.segment,
    buyValue: p.side === "BUY" ? value : 0,
    sellValue: p.side === "SELL" ? value : 0,
    brokerage: brokerage ?? (instrument === "OPTION" ? 20 : undefined),
    date: p.date,
  });
}

/**
 * Per day, actual F&O charges ÷ estimated ones. Actual = that day's F&O sell − buy value −
 * the ledger's net obligation. Days where that looks wrong (trades missing) keep the estimate.
 */
function dayFactors(sorted: Trade[], orders: Orders, ledger: LedgerObligations): (date: string) => number {
  const cash = new Map<string, number>();
  const est = new Map<string, number>();
  for (const t of sorted) {
    if (t.segment !== "FO") continue;
    const d = istDate(t.time);
    cash.set(d, (cash.get(d) ?? 0) + (t.side === "SELL" ? 1 : -1) * t.quantity * t.price);
    const c = sideCharges({ symbol: t.symbol, segment: t.segment, side: t.side, price: t.price, qty: t.quantity, order: orderKey(t), date: d, intraday: true }, orders);
    est.set(d, (est.get(d) ?? 0) + c);
  }
  const f = new Map<string, number>();
  for (const [d, e] of est) {
    const obligation = ledger.get(d);
    if (obligation === undefined || e <= 0) continue;
    const actual = (cash.get(d) ?? 0) - obligation;
    if (actual >= 0 && actual <= e * 2 + 100) f.set(d, actual / e);
  }
  return (d) => f.get(d) ?? 1;
}

function makeRoundTrip(lot: OpenLot, exit: Trade, quantity: number, orders?: Orders, factor?: (date: string) => number): RoundTrip {
  const instrument = instrumentType(lot.symbol, lot.segment);
  const entryDate = istDate(lot.time);
  const exitDate = istDate(exit.time);
  const intraday = entryDate === exitDate;
  const long = lot.direction === "LONG";
  const buyPrice = long ? lot.price : exit.price;
  const sellPrice = long ? exit.price : lot.price;
  const grossPnl = round2((sellPrice - buyPrice) * quantity);
  if (factor && lot.segment === "FO" && orders) {
    // Charges per side, each scaled to that day's actual charges from the funds statement.
    const entry = sideCharges({ symbol: lot.symbol, segment: lot.segment, side: long ? "BUY" : "SELL", price: lot.price, qty: quantity, order: lot.orderId, date: entryDate, intraday: true }, orders);
    const exitC = sideCharges({ symbol: lot.symbol, segment: lot.segment, side: long ? "SELL" : "BUY", price: exit.price, qty: quantity, order: orderKey(exit), date: exitDate, intraday: true }, orders);
    const charges = entry * factor(entryDate) + exitC * factor(exitDate);
    return {
      symbol: lot.symbol,
      segment: lot.segment,
      instrument,
      direction: lot.direction,
      quantity,
      entryPrice: lot.price,
      exitPrice: exit.price,
      entryTime: lot.time,
      exitTime: exit.time,
      grossPnl,
      charges: round2(charges),
      netPnl: round2(grossPnl - charges),
      holdingDays: Math.round((Date.parse(exitDate) - Date.parse(entryDate)) / 86_400_000),
      intraday,
    };
  }
  const share = (key: string | undefined) => {
    const o = key ? orders?.get(key) : undefined;
    return o && o.qty > 0 ? (orderBrokerage({ instrument, intraday }, o.value) * quantity) / o.qty : undefined;
  };
  const entryB = share(lot.orderId);
  const exitB = share(orderKey(exit));
  const charges = estimateCharges({
    instrument,
    intraday,
    segment: lot.segment,
    buyValue: buyPrice * quantity,
    sellValue: sellPrice * quantity,
    brokerage: entryB !== undefined && exitB !== undefined ? entryB + exitB : undefined,
    date: long ? exitDate : entryDate, // STT is on the sell leg
  });
  return {
    symbol: lot.symbol,
    segment: lot.segment,
    instrument,
    direction: lot.direction,
    quantity,
    entryPrice: lot.price,
    exitPrice: exit.price,
    entryTime: lot.time,
    exitTime: exit.time,
    grossPnl,
    charges,
    netPnl: round2(grossPnl - charges),
    holdingDays: Math.round((Date.parse(exitDate) - Date.parse(entryDate)) / 86_400_000),
    intraday,
  };
}

// ---------------------------------------------------------------------------
// 2. Statistics
// ---------------------------------------------------------------------------

export interface GroupStat {
  key: string;
  pnl: number;
  trades: number;
  wins: number;
  winRate: number;
}

export interface DailyPoint {
  date: string;
  pnl: number;
  cumulative: number;
  drawdown: number;
  trades: number;
}

export interface Insight {
  tone: "good" | "bad" | "neutral";
  title: string;
  detail: string;
}

export interface Summary {
  trades: number;
  grossPnl: number;
  charges: number;
  netPnl: number;
  wins: number;
  losses: number;
  winRate: number;
  avgWin: number;
  avgLoss: number;
  profitFactor: number;
  expectancy: number;
  largestWin: number;
  largestLoss: number;
  maxDrawdown: number;
  longestWinStreak: number;
  longestLossStreak: number;
  turnover: number;
  tradingDays: number;
  greenDays: number;
  avgHoldDaysWinners: number;
  avgHoldDaysLosers: number;
  firstDate: string;
  lastDate: string;
}

export interface Analytics extends MatchResult {
  summary: Summary;
  daily: DailyPoint[];
  monthly: GroupStat[];
  bySymbol: GroupStat[];
  bySegment: GroupStat[];
  byInstrument: GroupStat[];
  byWeekday: GroupStat[];
  byHolding: GroupStat[];
  byStyle: GroupStat[];
  byDirection: GroupStat[];
  taxBuckets: GroupStat[];
  insights: Insight[];
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const HOLDING_BUCKETS = ["Intraday", "1–7 days", "8–30 days", "1–12 months", "> 1 year"];

function holdingBucket(days: number): string {
  if (days === 0) return HOLDING_BUCKETS[0];
  if (days <= 7) return HOLDING_BUCKETS[1];
  if (days <= 30) return HOLDING_BUCKETS[2];
  if (days <= 365) return HOLDING_BUCKETS[3];
  return HOLDING_BUCKETS[4];
}

/** Indicative Indian income-tax head for a round trip (not tax advice). */
function taxBucket(rt: RoundTrip): string {
  if (rt.segment !== "EQ") return "F&O / non-speculative business";
  if (rt.intraday) return "Intraday / speculative business";
  return rt.holdingDays > 365 ? "Long-term capital gains" : "Short-term capital gains";
}

function groupBy(rts: RoundTrip[], keyOf: (rt: RoundTrip) => string, order?: string[]): GroupStat[] {
  const map = new Map<string, GroupStat>();
  for (const rt of rts) {
    const key = keyOf(rt);
    const g = map.get(key) ?? { key, pnl: 0, trades: 0, wins: 0, winRate: 0 };
    g.pnl += rt.netPnl;
    g.trades++;
    if (rt.netPnl > 0) g.wins++;
    map.set(key, g);
  }
  const out = [...map.values()].map((g) => ({ ...g, pnl: round2(g.pnl), winRate: g.trades ? g.wins / g.trades : 0 }));
  if (order) return out.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  return out;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/**
 * Match all trades, then compute statistics over the round trips that pass `filter`.
 * Filtering happens after matching so a date or segment filter never breaks a buy/sell pair.
 */
export function analyze(trades: Trade[], filter: (rt: RoundTrip) => boolean = () => true, ledger?: LedgerObligations): Analytics {
  const match = matchTrades(trades, ledger);
  const rts = match.roundTrips.filter(filter).sort((a, b) => a.exitTime.localeCompare(b.exitTime));

  const wins = rts.filter((r) => r.netPnl > 0);
  const losses = rts.filter((r) => r.netPnl <= 0);
  const grossProfit = sum(wins.map((r) => r.netPnl));
  const grossLoss = -sum(losses.map((r) => r.netPnl));

  // Daily equity curve & drawdown (by exit date).
  const dayMap = new Map<string, { pnl: number; trades: number }>();
  for (const rt of rts) {
    const d = istDate(rt.exitTime);
    const v = dayMap.get(d) ?? { pnl: 0, trades: 0 };
    v.pnl += rt.netPnl;
    v.trades++;
    dayMap.set(d, v);
  }
  let cumulative = 0;
  let peak = 0;
  let maxDrawdown = 0;
  const daily: DailyPoint[] = [...dayMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, v]) => {
      cumulative += v.pnl;
      peak = Math.max(peak, cumulative);
      const drawdown = cumulative - peak;
      maxDrawdown = Math.min(maxDrawdown, drawdown);
      return { date, pnl: round2(v.pnl), cumulative: round2(cumulative), drawdown: round2(drawdown), trades: v.trades };
    });

  // Streaks (by round trip, in exit order).
  let winStreak = 0;
  let lossStreak = 0;
  let longestWinStreak = 0;
  let longestLossStreak = 0;
  for (const rt of rts) {
    if (rt.netPnl > 0) {
      winStreak++;
      lossStreak = 0;
    } else {
      lossStreak++;
      winStreak = 0;
    }
    longestWinStreak = Math.max(longestWinStreak, winStreak);
    longestLossStreak = Math.max(longestLossStreak, lossStreak);
  }

  const summary: Summary = {
    trades: rts.length,
    grossPnl: round2(sum(rts.map((r) => r.grossPnl))),
    charges: round2(sum(rts.map((r) => r.charges))),
    netPnl: round2(sum(rts.map((r) => r.netPnl))),
    wins: wins.length,
    losses: losses.length,
    winRate: rts.length ? wins.length / rts.length : 0,
    avgWin: round2(mean(wins.map((r) => r.netPnl))),
    avgLoss: round2(mean(losses.map((r) => r.netPnl))),
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? Infinity : 0,
    expectancy: round2(mean(rts.map((r) => r.netPnl))),
    largestWin: wins.length ? Math.max(...wins.map((r) => r.netPnl)) : 0,
    largestLoss: losses.length ? Math.min(...losses.map((r) => r.netPnl)) : 0,
    maxDrawdown: round2(maxDrawdown),
    longestWinStreak,
    longestLossStreak,
    turnover: round2(sum(rts.map((r) => (r.entryPrice + r.exitPrice) * r.quantity))),
    tradingDays: daily.length,
    greenDays: daily.filter((d) => d.pnl > 0).length,
    avgHoldDaysWinners: mean(wins.map((r) => r.holdingDays)),
    avgHoldDaysLosers: mean(losses.map((r) => r.holdingDays)),
    firstDate: daily.length ? daily[0].date : "",
    lastDate: daily.length ? daily[daily.length - 1].date : "",
  };

  const result: Analytics = {
    ...match,
    roundTrips: rts,
    summary,
    daily,
    monthly: groupBy(rts, (r) => istDate(r.exitTime).slice(0, 7)).sort((a, b) => a.key.localeCompare(b.key)),
    bySymbol: groupBy(rts, (r) => r.symbol).sort((a, b) => b.pnl - a.pnl),
    bySegment: groupBy(rts, (r) => r.segment),
    byInstrument: groupBy(rts, (r) => r.instrument),
    byWeekday: groupBy(rts, (r) => WEEKDAYS[new Date(istDate(r.exitTime)).getUTCDay()], WEEKDAYS),
    byHolding: groupBy(rts, (r) => holdingBucket(r.holdingDays), HOLDING_BUCKETS),
    byStyle: groupBy(rts, (r) => (r.intraday ? "Intraday" : "Positional")),
    byDirection: groupBy(rts, (r) => (r.direction === "LONG" ? "Long" : "Short")),
    taxBuckets: groupBy(rts, taxBucket),
    insights: [],
  };
  result.insights = buildInsights(result);
  return result;
}

// ---------------------------------------------------------------------------
// 3. Plain-language insights
// ---------------------------------------------------------------------------

const inr = (n: number) =>
  (n < 0 ? "−₹" : "₹") + Math.abs(Math.round(n)).toLocaleString("en-IN");
const pct = (n: number) => `${Math.round(n * 100)}%`;

export function buildInsights(a: Analytics): Insight[] {
  const s = a.summary;
  const out: Insight[] = [];
  if (s.trades < 5) {
    out.push({
      tone: "neutral",
      title: "Not enough closed trades yet",
      detail: "Upload a longer tradebook from Console to get meaningful statistics.",
    });
    return out;
  }

  // Edge: win rate vs payoff.
  const avgLossAbs = Math.abs(s.avgLoss);
  if (s.avgWin > 0 && avgLossAbs > 0) {
    const breakEven = avgLossAbs / (s.avgWin + avgLossAbs);
    const payoff = s.avgWin / avgLossAbs;
    out.push({
      tone: s.winRate >= breakEven ? "good" : "bad",
      title: `You win ${pct(s.winRate)} of trades; you need ${pct(breakEven)} to break even`,
      detail: `Your average win is ${inr(s.avgWin)} and your average loss is ${inr(s.avgLoss)} (payoff ratio ${payoff.toFixed(2)}). ${
        s.winRate >= breakEven
          ? "Your hit rate is above the break-even line for that payoff — this is a real edge."
          : payoff < 1
            ? "Your losers are bigger than your winners. Cutting losses earlier would move the break-even rate down fastest."
            : "Your winners are bigger than your losers, but you lose too often. Be more selective about entries."
      }`,
    });
  }

  // Disposition effect: holding losers longer than winners.
  if (s.avgHoldDaysLosers > 1 && s.avgHoldDaysLosers > 1.5 * Math.max(s.avgHoldDaysWinners, 0.5)) {
    out.push({
      tone: "bad",
      title: "You hold losing trades longer than winning ones",
      detail: `Losers are held ${s.avgHoldDaysLosers.toFixed(1)} days on average vs ${s.avgHoldDaysWinners.toFixed(1)} days for winners. This is the classic "sell winners early, hope on losers" pattern.`,
    });
  }

  // Costs.
  if (s.grossPnl > 0 && s.charges > 0) {
    const share = s.charges / s.grossPnl;
    if (share > 0.25) {
      out.push({
        tone: "bad",
        title: `Charges ate ${pct(share)} of your gross profit`,
        detail: `Estimated brokerage, STT and fees: ${inr(s.charges)} on gross P&L of ${inr(s.grossPnl)}. Fewer, larger-conviction trades would keep more of it.`,
      });
    }
  } else if (s.charges > 0) {
    out.push({
      tone: "neutral",
      title: `You paid about ${inr(s.charges)} in charges`,
      detail: `That is on top of a gross P&L of ${inr(s.grossPnl)}. Turnover was ${inr(s.turnover)}.`,
    });
  }

  // Intraday vs positional.
  const intraday = a.byStyle.find((g) => g.key === "Intraday");
  const positional = a.byStyle.find((g) => g.key === "Positional");
  if (intraday && positional && intraday.trades >= 5 && positional.trades >= 5 && Math.sign(intraday.pnl) !== Math.sign(positional.pnl)) {
    const [good, bad] = intraday.pnl > positional.pnl ? [intraday, positional] : [positional, intraday];
    out.push({
      tone: "neutral",
      title: `${good.key} trades make money; ${bad.key.toLowerCase()} trades lose it`,
      detail: `${good.key}: ${inr(good.pnl)} over ${good.trades} trades. ${bad.key}: ${inr(bad.pnl)} over ${bad.trades} trades.`,
    });
  }

  // Segment / instrument.
  const worstInstr = [...a.byInstrument].sort((x, y) => x.pnl - y.pnl)[0];
  if (a.byInstrument.length > 1 && worstInstr && worstInstr.pnl < 0) {
    out.push({
      tone: "bad",
      title: `${titleCase(worstInstr.key)} trading is your biggest drag`,
      detail: `${inr(worstInstr.pnl)} across ${worstInstr.trades} trades with a ${pct(worstInstr.winRate)} win rate.`,
    });
  }

  // Symbol concentration of losses.
  const losers = a.bySymbol.filter((g) => g.pnl < 0);
  const totalLoss = -sum(losers.map((g) => g.pnl));
  if (losers.length >= 3 && totalLoss > 0) {
    const top = [...losers].sort((x, y) => x.pnl - y.pnl).slice(0, 3);
    const share = -sum(top.map((g) => g.pnl)) / totalLoss;
    if (share > 0.5) {
      out.push({
        tone: "bad",
        title: `${pct(share)} of your losses come from 3 symbols`,
        detail: `${top.map((g) => `${g.key} (${inr(g.pnl)})`).join(", ")}. Consider whether these deserve a place on your watchlist.`,
      });
    }
  }

  // Weekday.
  const days = a.byWeekday.filter((g) => g.trades >= 3);
  if (days.length >= 3) {
    const best = days.reduce((x, y) => (y.pnl > x.pnl ? y : x));
    const worst = days.reduce((x, y) => (y.pnl < x.pnl ? y : x));
    if (worst.pnl < 0) {
      out.push({
        tone: "neutral",
        title: `${best.key} is your best day, ${worst.key} your worst`,
        detail: `${best.key}: ${inr(best.pnl)}. ${worst.key}: ${inr(worst.pnl)} across ${worst.trades} trades.`,
      });
    }
  }

  // Overtrading: busy days vs quiet days.
  if (a.daily.length >= 10) {
    const counts = a.daily.map((d) => d.trades).sort((x, y) => x - y);
    const median = counts[Math.floor(counts.length / 2)];
    const busy = a.daily.filter((d) => d.trades > median);
    const quiet = a.daily.filter((d) => d.trades <= median);
    if (busy.length >= 3 && quiet.length >= 3) {
      const busyAvg = mean(busy.map((d) => d.pnl));
      const quietAvg = mean(quiet.map((d) => d.pnl));
      if (busyAvg < quietAvg && busyAvg < 0) {
        out.push({
          tone: "bad",
          title: "You do worse on days you trade more",
          detail: `On days with more than ${median} closed trades you average ${inr(busyAvg)}/day, vs ${inr(quietAvg)}/day otherwise. Watch for revenge trading.`,
        });
      }
    }
  }

  // Drawdown.
  if (s.maxDrawdown < 0) {
    out.push({
      tone: s.netPnl > -s.maxDrawdown ? "neutral" : "bad",
      title: `Worst peak-to-trough drawdown: ${inr(s.maxDrawdown)}`,
      detail: `Longest losing streak: ${s.longestLossStreak} trades. Longest winning streak: ${s.longestWinStreak}. Green days: ${s.greenDays} of ${s.tradingDays}.`,
    });
  }

  if (a.unmatchedSells.length) {
    out.push({
      tone: "neutral",
      title: `${a.unmatchedSells.length} sells had no matching buy`,
      detail: "Those shares were bought before the start of your uploaded tradebook, so their P&L isn't counted. Upload older tradebooks to include them.",
    });
  }
  return out;
}

function titleCase(s: string) {
  return s.charAt(0) + s.slice(1).toLowerCase();
}
