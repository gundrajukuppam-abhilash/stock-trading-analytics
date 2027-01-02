import { istDate } from "./instruments";
import { type Position, STRATEGY_ORDER, buildPositions, parseOption } from "./roi";
import type { RoundTrip } from "./types";

/**
 * Behaviour insights from closed trades: what makes money, what loses it,
 * and simple rules replayed on the trader's own history.
 * A "trade" here is a Position (a spread counts once).
 */

export interface Stat {
  n: number;
  wins: number;
  winRate: number;
  pnl: number;
}

export interface Bucket extends Stat {
  key: string;
}

export interface Group {
  title: string;
  rows: Bucket[];
}

export interface Finding extends Stat {
  title: string;
}

export interface RuleResult {
  title: string;
  skipped: number;
  /** Net P&L the skipped trades made; the rule saves minus this. */
  saved: number;
}

export interface Edge {
  winRate: number;
  /** Win rate needed to break even with this average win and loss. */
  breakEven: number | null;
  /** Average return on money used, winners and losers. */
  avgWinRet: number;
  avgLossRet: number;
}

export interface Insights {
  trades: number;
  pnl: number;
  edge: Edge;
  keep: Finding[];
  stop: Finding[];
  rules: RuleResult[];
  groups: Group[];
  /** False when uploads only had trade dates, so time-of-day rows are left out. */
  hasTimes: boolean;
}

const MIN = 60_000;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Minutes after midnight in India. */
export function istMinutes(iso: string): number {
  const d = new Date(Date.parse(iso) + 5.5 * 3600_000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

const istWeekday = (iso: string) => new Date(`${istDate(iso)}T00:00:00Z`).getUTCDay();

/** Uploads without an execution time are stamped 15:30:00 IST; treat those as "time unknown". */
const timeKnown = (iso: string) => {
  const d = new Date(Date.parse(iso) + 5.5 * 3600_000);
  return !(d.getUTCHours() === 15 && d.getUTCMinutes() === 30 && d.getUTCSeconds() === 0);
};

export function stat(ps: Position[]): Stat {
  const wins = ps.filter((p) => p.netPnl > 0).length;
  const pnl = ps.reduce((a, p) => a + p.netPnl, 0);
  return { n: ps.length, wins, winRate: ps.length ? wins / ps.length : 0, pnl: Math.round(pnl) };
}

function entryWindow(p: Position): string | null {
  if (!timeKnown(p.entryTime)) return null;
  const m = istMinutes(p.entryTime);
  if (m < 600) return "9:15–10";
  if (m < 660) return "10–11";
  if (m < 780) return "11–1";
  if (m < 840) return "1–2";
  return "2–3:30";
}

function holdBucket(p: Position): string | null {
  if (istDate(p.entryTime) !== istDate(p.exitTime)) return "Overnight";
  if (!timeKnown(p.entryTime) || !timeKnown(p.exitTime)) return null;
  const m = (Date.parse(p.exitTime) - Date.parse(p.entryTime)) / MIN;
  if (m < 15) return "< 15 min";
  if (m < 60) return "15–60 min";
  if (m < 180) return "1–3 hours";
  return "3+ hours";
}

function underlying(p: Position): string {
  const leg = p.legs[0];
  if (leg.instrument === "OPTION") return parseOption(leg.symbol)?.underlying ?? leg.symbol;
  return leg.instrument === "FUTURE" ? "Futures" : "Stocks";
}

/** Trades per entry day, keyed by position. */
function dayCounts(ps: Position[]): Map<Position, number> {
  const byDay = new Map<string, Position[]>();
  for (const p of ps) {
    const d = istDate(p.entryTime);
    byDay.set(d, [...(byDay.get(d) ?? []), p]);
  }
  const out = new Map<Position, number>();
  for (const list of byDay.values()) for (const p of list) out.set(p, list.length);
  return out;
}

/** Trades opened within 30 minutes after a losing trade closed the same day. */
function afterLoss(ps: Position[]): Set<Position> {
  const out = new Set<Position>();
  const losers = ps.filter((p) => p.netPnl < 0);
  for (const p of ps) {
    const t = Date.parse(p.entryTime);
    if (losers.some((l) => l !== p && istDate(l.exitTime) === istDate(p.entryTime) && t >= Date.parse(l.exitTime) && t - Date.parse(l.exitTime) <= 30 * MIN))
      out.add(p);
  }
  return out;
}

function bucketize(ps: Position[], keyOf: (p: Position) => string | null, order: string[]): Bucket[] {
  const m = new Map<string, Position[]>();
  for (const p of ps) {
    const k = keyOf(p);
    if (k == null) continue;
    m.set(k, [...(m.get(k) ?? []), p]);
  }
  const keys = [...order.filter((k) => m.has(k)), ...[...m.keys()].filter((k) => !order.includes(k))];
  return keys.map((key) => ({ key, ...stat(m.get(key)!) }));
}

/** Replays a skip rule on past trades: how much would skipping them have changed? */
function replay(title: string, ps: Position[], skip: (p: Position, dayBefore: Position[]) => boolean): RuleResult {
  const byDay = new Map<string, Position[]>();
  for (const p of [...ps].sort((a, b) => a.entryTime.localeCompare(b.entryTime))) {
    const d = istDate(p.entryTime);
    byDay.set(d, [...(byDay.get(d) ?? []), p]);
  }
  let skipped = 0;
  let pnl = 0;
  for (const list of byDay.values()) {
    const taken: Position[] = [];
    for (const p of list) {
      if (skip(p, taken)) {
        skipped++;
        pnl += p.netPnl;
      } else taken.push(p);
    }
  }
  return { title, skipped, saved: Math.round(-pnl) };
}

export function buildInsightsFrom(rts: RoundTrip[]): Insights {
  const ps = buildPositions(rts);
  const all = stat(ps);
  const hasTimes = ps.some((p) => timeKnown(p.entryTime));
  const counts = dayCounts(ps);
  const reentries = afterLoss(ps);

  // Edge.
  const winners = ps.filter((p) => p.netPnl > 0);
  const losers = ps.filter((p) => p.netPnl <= 0);
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const avgWin = mean(winners.map((p) => p.netPnl));
  const avgLoss = Math.abs(mean(losers.map((p) => p.netPnl)));
  const edge: Edge = {
    winRate: all.winRate,
    breakEven: avgWin > 0 && avgLoss > 0 ? avgLoss / (avgWin + avgLoss) : null,
    avgWinRet: mean(winners.map((p) => p.ret)),
    avgLossRet: mean(losers.map((p) => p.ret)),
  };

  // Breakdowns.
  const perDay = (p: Position) => {
    const c = counts.get(p) ?? 1;
    return c === 1 ? "1" : c <= 3 ? "2–3" : "4 or more";
  };
  const groups: Group[] = [
    { title: "When you enter", rows: bucketize(ps, entryWindow, ["9:15–10", "10–11", "11–1", "1–2", "2–3:30"]) },
    { title: "How long you hold", rows: bucketize(ps, holdBucket, ["< 15 min", "15–60 min", "1–3 hours", "3+ hours", "Overnight"]) },
    { title: "Trades in a day", rows: bucketize(ps, perDay, ["1", "2–3", "4 or more"]) },
    {
      title: "Day of week",
      rows: bucketize(
        ps,
        (p) => {
          const d = istWeekday(p.entryTime);
          return d === 2 ? "Tue (expiry)" : WEEKDAYS[d];
        },
        ["Mon", "Tue (expiry)", "Wed", "Thu", "Fri"],
      ),
    },
    { title: "What you trade", rows: bucketize(ps, (p) => p.strategy, STRATEGY_ORDER) },
  ].filter((g) => g.rows.length > 0);

  // Candidate patterns for "Keep doing" / "Costing you money".
  const cands: { title: string; set: Position[] }[] = [];
  const add = (title: string, set: Position[]) => cands.push({ title, set });
  const win = (p: Position) => entryWindow(p);
  const label: Record<string, string> = {
    "9:15–10": "Entries 9:15–10 AM",
    "10–11": "Entries 10–11 AM",
    "11–1": "Entries 11 AM–1 PM",
    "1–2": "Entries 1–2 PM",
    "2–3:30": "New trades after 2 PM",
  };
  for (const k of Object.keys(label)) add(label[k], ps.filter((p) => win(p) === k));
  const holdLabel: Record<string, string> = {
    "< 15 min": "Exiting within 15 minutes",
    "15–60 min": "Holding 15–60 minutes",
    "1–3 hours": "Holding 1–3 hours",
    "3+ hours": "Holding 3+ hours",
    Overnight: "Holding overnight",
  };
  for (const k of Object.keys(holdLabel)) add(holdLabel[k], ps.filter((p) => holdBucket(p) === k));
  add("Days with 4 or more trades", ps.filter((p) => (counts.get(p) ?? 1) >= 4));
  add("The only trade of the day", ps.filter((p) => (counts.get(p) ?? 1) === 1));
  add("Re-entering within 30 min of a loss", ps.filter((p) => reentries.has(p)));
  const dayNames = ["", "Monday trades", "Tuesday (expiry) trades", "Wednesday trades", "Thursday trades", "Friday trades"];
  for (const d of [1, 2, 3, 4, 5]) add(dayNames[d], ps.filter((p) => istWeekday(p.entryTime) === d));
  const strategies = [...new Set(ps.map((p) => p.strategy))];
  const unders = [...new Set(ps.map(underlying))];
  for (const s of strategies) {
    const sp = ps.filter((p) => p.strategy === s);
    add(s, sp);
    for (const u of unders) if (u !== "Stocks" && u !== "Futures") add(`${s} on ${u}`, sp.filter((p) => underlying(p) === u));
    add(`${s} before 11 AM`, sp.filter((p) => timeKnown(p.entryTime) && istMinutes(p.entryTime) < 660));
    add(`${s} after 1 PM`, sp.filter((p) => timeKnown(p.entryTime) && istMinutes(p.entryTime) >= 780));
  }
  for (const u of unders) add(u === "Stocks" || u === "Futures" ? u : `${u} options`, ps.filter((p) => underlying(p) === u));

  const minN = Math.max(5, Math.ceil(ps.length * 0.05));
  const avgAll = ps.length ? all.pnl / ps.length : 0;
  const scored = cands
    .filter((c) => c.set.length >= minN && c.set.length < ps.length)
    .map((c) => ({ ...c, s: stat(c.set) }));
  const pick = (list: typeof scored) => {
    const out: typeof scored = [];
    for (const c of list) {
      const overlaps = out.some((o) => {
        const shared = c.set.filter((p) => o.set.includes(p)).length;
        return shared >= 0.7 * Math.min(c.set.length, o.set.length);
      });
      if (!overlaps) out.push(c);
      if (out.length === 3) break;
    }
    return out.map((c) => ({ title: c.title, ...c.s }));
  };
  const keep = pick(scored.filter((c) => c.s.pnl > 0 && c.s.pnl / c.s.n > avgAll && c.s.winRate >= all.winRate).sort((a, b) => b.s.pnl - a.s.pnl));
  const stop = pick(scored.filter((c) => c.s.pnl < 0).sort((a, b) => a.s.pnl - b.s.pnl));

  // Losers left running are the classic leak; surface it when it is large.
  const heldLosers = ps.filter((p) => p.netPnl < 0 && (holdBucket(p) === "1–3 hours" || holdBucket(p) === "3+ hours" || holdBucket(p) === "Overnight"));
  const lossTotal = losers.reduce((a, p) => a + Math.min(0, p.netPnl), 0);
  if (heldLosers.length >= 3 && lossTotal < 0) {
    const s = stat(heldLosers);
    if (s.pnl / lossTotal >= 0.3 && !stop.some((f) => f.title.startsWith("Holding"))) {
      stop.push({ title: "Losers held past 1 hour", ...s });
      stop.sort((a, b) => a.pnl - b.pnl);
      if (stop.length > 3) stop.length = 3;
    }
  }

  // Rules replayed on the trader's own trades.
  const lossesSoFar = (p: Position, before: Position[]) => before.filter((b) => b.netPnl < 0 && b.exitTime <= p.entryTime).length;
  const rules = [
    hasTimes ? replay("No new trades after 2 PM", ps, (p) => timeKnown(p.entryTime) && istMinutes(p.entryTime) >= 840) : null,
    replay("Stop after 2 losses in a day", ps, (p, before) => lossesSoFar(p, before) >= 2),
    replay("Max 3 trades a day", ps, (_p, before) => before.length >= 3),
    hasTimes ? replay("No re-entry within 30 min of a loss", ps, (p) => reentries.has(p)) : null,
  ]
    .filter((r): r is RuleResult => !!r && r.skipped > 0 && r.saved > 0)
    .sort((a, b) => b.saved - a.saved)
    .slice(0, 3);

  return {
    trades: ps.length,
    pnl: all.pnl,
    edge,
    keep,
    stop,
    rules,
    groups: hasTimes ? groups : groups.filter((g) => g.title !== "When you enter" && g.title !== "How long you hold"),
    hasTimes,
  };
}
