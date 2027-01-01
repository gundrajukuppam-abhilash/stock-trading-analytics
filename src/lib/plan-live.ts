/**
 * Today's plan, tracked live through the session on completed 15-minute candles:
 *   WAIT → TOUCHED (price reached the level) → IN TRADE (the confirming close) → T1 → exit (T2, stop, cost or day end).
 * While waiting, the plan follows the latest levels. Once it triggers, its levels stay fixed until it exits,
 * then the next plan is proposed from the levels at that time.
 */
import type { Bar15 } from "./nifty-channels";
import type { Trade } from "./strategy-plans";

/** The prices a directional plan is tracked on (Nifty index levels). */
export interface Track {
  side: "up" | "down";
  /** The level price has to reach first. */
  level: number;
  /** The candle must close beyond this (green above for "up", red below for "down"). */
  confirm: number;
  stop: number;
  t1: number | null;
  t2: number | null;
}

export interface Locked {
  trade: Trade;
  track: Track;
  /** Candle start (Unix s) and close of the confirming candle. */
  entryT: number;
  entryPx: number;
  t1T?: number;
  result?: "target" | "stop" | "cost" | "close";
  exitT?: number;
  exitPx?: number;
}

export interface LiveRec {
  day: string;
  strategy: string;
  /** Per plan title: candles from `since` on count; when price reached the level. */
  watch: Record<string, { since: number; touchedT?: number }>;
  lock?: Locked;
  /** One line on the last finished plan today. */
  prev?: string;
}

export interface LiveView {
  rec: LiveRec;
  /** What to show: the locked trade, else the fresh plan's trades. */
  trades: Trade[];
  status: string | null;
  tone: "wait" | "ready" | "pos" | "neg" | null;
  /** Something new happened on the candle that just closed: alert it. */
  event: { tag: string; title: string; body: string } | null;
}

const lv = (n: number) => Math.round(n).toLocaleString("en-IN");
const NEAR = 5;

function touched(tr: Track, b: Bar15) {
  return tr.side === "up" ? b.low <= tr.level + NEAR : b.high >= tr.level - NEAR;
}
function confirmed(tr: Track, b: Bar15) {
  return tr.side === "up" ? b.close > tr.confirm && b.close > b.open : b.close < tr.confirm && b.close < b.open;
}
function broke(tr: Track, b: Bar15) {
  return tr.side === "up" ? b.close < tr.stop : b.close > tr.stop;
}

/** Runs a locked trade forward over the candles after its entry: T1, then T2 / stop (to cost after T1) / day end. */
export function runLock(l: Locked, bars: Bar15[], lastTime: string): Locked {
  if (l.result) return l;
  const out = { ...l };
  const up = l.track.side === "up";
  for (const b of bars) {
    if (b.t <= l.entryT) continue;
    const stop = out.t1T ? l.entryPx : l.track.stop;
    // Stop on a 15m close beyond it (at cost after T1).
    if (up ? b.close < stop : b.close > stop) {
      Object.assign(out, { result: out.t1T ? "cost" : "stop", exitT: b.t, exitPx: b.close });
      break;
    }
    const { t1, t2 } = l.track;
    if (!out.t1T && t1 != null && (up ? b.high >= t1 : b.low <= t1)) out.t1T = b.t;
    if (t2 != null && (up ? b.high >= t2 : b.low <= t2)) {
      Object.assign(out, { result: "target", exitT: b.t, exitPx: t2, t1T: out.t1T ?? b.t });
      break;
    }
    if (b.time === lastTime) {
      Object.assign(out, { result: "close", exitT: b.t, exitPx: b.close });
      break;
    }
  }
  return out;
}

/**
 * One step of the live plan. `fresh` = the plan from the latest levels; `bars` = completed candles;
 * `today` = today's completed candles; `lastTime` = the session's last candle (15:15).
 */
export function stepLive(
  prevRec: LiveRec | null,
  opts: { day: string; strategy: string; fresh: Trade[]; today: Bar15[]; spot: number; lastTime: string },
): LiveView {
  const { day, strategy, fresh, today, spot, lastTime } = opts;
  const lastT = today.length ? today[today.length - 1].t : 0;
  let rec: LiveRec = prevRec && prevRec.day === day && prevRec.strategy === strategy ? { ...prevRec, watch: { ...prevRec.watch } } : { day, strategy, watch: {} };
  let event: LiveView["event"] = null;
  const timeOf = (t?: number) => today.find((b) => b.t === t)?.time ?? "";

  // A finished plan stays on screen until the next candle closes, then the next plan takes over.
  if (rec.lock?.result && lastT > (rec.lock.exitT ?? 0)) {
    rec = { ...rec, prev: finished(rec.lock, timeOf), lock: undefined, watch: {} };
  }

  if (rec.lock) {
    const before = rec.lock;
    const after = runLock(before, today, lastTime);
    rec.lock = after;
    const tag = `plan-${day}-${after.entryT}`;
    const what = `${after.trade.title} · ${after.trade.legs}`;
    if (after.result && !before.result) event = { tag: `${tag}-out`, title: `${resultWord(after.result)} · ${after.trade.title}`, body: `${what} · Nifty ${lv(after.exitPx ?? 0)}` };
    else if (after.t1T && !before.t1T) event = { tag: `${tag}-t1`, title: `T1 hit · ${after.trade.title}`, body: `Book half, stop to cost ${lv(after.entryPx)}` };
    return { rec, trades: [after.trade], ...lockStatus(after, timeOf), event };
  }

  // Waiting: follow the fresh plan; look for the touch and the confirming close since it was first shown.
  const tracked = fresh.filter((t) => t.track);
  const watch: LiveRec["watch"] = {};
  let lock: Locked | undefined;
  for (const t of tracked) {
    const tr = t.track!;
    const w = { ...(rec.watch[t.title] ?? { since: lastT }) };
    for (const b of today) {
      if (b.t < w.since) continue;
      if (w.touchedT != null && broke(tr, b)) {
        // The level gave way before a confirming close: start over from the next candle.
        w.touchedT = undefined;
        w.since = b.t + 1;
        continue;
      }
      if (w.touchedT == null && touched(tr, b)) w.touchedT = b.t;
      if (w.touchedT != null && confirmed(tr, b) && !broke(tr, b)) {
        lock = { trade: t, track: tr, entryT: b.t, entryPx: b.close };
        break;
      }
    }
    watch[t.title] = w;
    if (lock) break;
  }
  rec.watch = watch;
  if (lock) {
    rec.lock = runLock(lock, today, lastTime);
    const l = rec.lock;
    event = { tag: `plan-${day}-${l.entryT}-in`, title: `Triggered · ${l.trade.title}`, body: `${l.trade.legs} · Nifty ${lv(l.entryPx)} · SL ${lv(l.track.stop)}` };
    return { rec, trades: [l.trade], ...lockStatus(l, timeOf), event };
  }
  const first = tracked[0];
  if (!first) return { rec, trades: fresh, status: null, tone: null, event: null };
  // Nearest tracked plan to price leads the status line.
  const lead = [...tracked].sort((a, b) => Math.abs(a.track!.level - spot) - Math.abs(b.track!.level - spot))[0];
  const tr = lead.track!;
  const w = watch[lead.title];
  const status =
    w?.touchedT != null
      ? `Touched ${lv(tr.level)} at ${timeOf(w.touchedT)} · waiting for a ${tr.side === "up" ? "green" : "red"} 15m close ${tr.side === "up" ? "above" : "below"} ${lv(tr.confirm)}`
      : `Waiting for ${tr.side === "up" ? "a dip" : "a rise"} to ${lv(tr.level)} · ${lv(Math.abs(spot - tr.level))} pts away`;
  return { rec, trades: fresh, status, tone: "wait", event: null };
}

function resultWord(r: NonNullable<Locked["result"]>) {
  return r === "target" ? "T2 hit" : r === "stop" ? "Stopped" : r === "cost" ? "Out at cost" : "Closed at day end";
}

function lockStatus(l: Locked, timeOf: (t?: number) => string): { status: string; tone: LiveView["tone"] } {
  if (l.result) return { status: `${resultWord(l.result)} ${timeOf(l.exitT)} at ${lv(l.exitPx ?? 0)} · next plan after this candle`, tone: l.result === "stop" ? "neg" : "pos" };
  if (l.t1T) return { status: `T1 hit ${timeOf(l.t1T)} · book half, stop to cost ${lv(l.entryPx)}`, tone: "pos" };
  return { status: `Triggered ${timeOf(l.entryT)} at ${lv(l.entryPx)} · levels fixed until exit`, tone: "ready" };
}

function finished(l: Locked, timeOf: (t?: number) => string) {
  return `Last: ${l.trade.title.toLowerCase()} from ${lv(l.entryPx)} · ${resultWord(l.result!)} ${timeOf(l.exitT)}`;
}
