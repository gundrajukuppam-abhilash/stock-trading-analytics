"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { withTick } from "@/lib/stream";
import { marketOpen } from "@/lib/market-hours";
import { fmtDate, pct } from "@/lib/format";
import {
  backtest,
  type Bar15,
  BROAD_LOOKBACK,
  candlesLeft,
  type Channel,
  channelFromTaps,
  type ChannelFinder,
  completed,
  fallingChannel,
  type Frame,
  FRAME_IDS,
  frameOf,
  type FrameId,
  intradayChannel,
  istParts,
  lineAt,
  manualChannel,
  type ManualChannel,
  NIFTY_15M,
  px,
  risingChannel,
  scaleFor,
  SETUP_LABEL,
  type SetupName,
  type SetupRecord,
  SHORT_LOOKBACK,
  triggers,
} from "@/lib/nifty-channels";
import { avgDailyRange, type ChannelSource, LEVELS_KEY, PLAN_SETUPS, playSessions, trendSide } from "@/lib/nifty-plan";
import { dayBias, type GradeResult, gradeCall, scorecard, type SetupScore, sessionAverage } from "@/lib/signal-grade";
import { useAlerts } from "./alerts";
import { dayLean, type HigherFrame, intradayTrend, type LeanRead, leanSide, withToday } from "@/lib/day-lean";
import { impliedVol, monthlyExpiry, nextExpiry, NIFTY_OPTIONS, type OptionSpec, stockStrikeStep, yearsTo } from "@/lib/nifty-options";
import { bothCalls, type GapKind, gapStats, nextSession, type ScenarioTrade, tomorrowPlan } from "@/lib/nifty-scenarios";
import { NIFTY, NIFTY50_STOCKS, symbolOf } from "@/lib/symbols";
import { type PanelCtx, PlanPanel, ScenarioPanel, SpreadPanel, useTraderSettings } from "./CallPlanCard";
import { spreadFor } from "@/lib/nifty-spread";
import { buildLevels, circled, type Level as KeyLevel, PRICE_ACTION_CANDLES, priceAction, swingMarks } from "@/lib/levels";
import { LevelsPlan, type ReadItem, useStrategy } from "./LevelsPlan";
import { type LiveRec, type LiveView, stepLive } from "@/lib/plan-live";
import { planFor, type PlanCtx, spreadLevel, STRATEGIES } from "@/lib/strategy-plans";
import CandleChart, { type ChannelDraw } from "./CandleChart";
import Info from "./Info";
import { blocks as cfBlocks, confirmations, FAMILY, type Level, levelTriggers, mergeLevels, nextLevel, trimTargets, verdict, type Verdict, type Check as CfCheck, type Family } from "@/lib/confirm";
import { ConfirmLine, snapOf, TriggerList, type TriggerRow, useConfirmFeed } from "./ConfirmCall";
import { targets as planTargets } from "@/lib/nifty-plan";
import { FundsSizing, SetupChecklist, type CheckItem, checklistArmed, useManualTicks } from "./SetupExtras";
import { type DailyBar, type PeriodKind, moveStats, periodMoves } from "@/lib/nifty-stats";

interface SigmaLevels {
  /** Reference close (yesterday, last week, last month) and 1σ as a fraction, per period. */
  [k: string]: { ref: number; sd: number; avg: number };
}

/**
 * Day, week and month average-move and ±1σ levels, the same as What's moving shows: all history, measured
 * from the previous period's close. `today` is the chart's session; when the daily history doesn't have it yet,
 * it's added (at yesterday's close) so "day" means today, not yesterday.
 */
export function sigmaLevels(hist: DailyBar[], today: string | null): SigmaLevels {
  const lastBar = hist[hist.length - 1];
  const bars = today && today > lastBar.date ? [...hist, { date: today, open: lastBar.close, high: lastBar.close, low: lastBar.close, close: lastBar.close }] : hist;
  const out: SigmaLevels = {};
  for (const k of ["day", "week", "month"] as PeriodKind[]) {
    const all = periodMoves(bars, k);
    const st = moveStats(all.slice(0, -1), k);
    if (st) out[k] = { ref: all[all.length - 1].prevClose, sd: st.stdev, avg: st.meanAbs };
  }
  return out;
}
const SIGMA_NAME: Record<PeriodKind, string> = { day: "Day", week: "Week", month: "Month" };

type AutoKey = "rising" | "falling" | "intraday";
type AutoSet = Record<AutoKey, { label: string; color: string; about: string; find: ChannelFinder }>;
const AUTO_KEYS: AutoKey[] = ["rising", "falling", "intraday"];

/** The three rule-drawn channels for a timeframe. */
function autoFor(f: Frame): AutoSet {
  const span = f.id === "15m" ? "20 sessions" : `${BROAD_LOOKBACK[f.id]} candles`;
  return {
    rising: { label: "Rising", color: "var(--series-1)", about: `the unbroken line touched by the most swing lows in the last ${span}`, find: (b, n) => risingChannel(b, n, f) },
    falling: { label: "Falling", color: "var(--series-3)", about: `the unbroken line touched by the most swing highs in the last ${span}`, find: (b, n) => fallingChannel(b, n, f) },
    intraday: f.intraday
      ? { label: "Intraday", color: "var(--series-4)", about: "through 2-candle swings since yesterday's open, anchored today", find: (b, n) => intradayChannel(b, n, f) }
      : { label: "Short", color: "var(--series-4)", about: `through 2-candle swings in the last ${SHORT_LOOKBACK} candles, anchored in the last ${SHORT_LOOKBACK / 2}`, find: (b, n) => intradayChannel(b, n, f) },
  };
}

const TF_LABEL: Record<FrameId, string> = { "5m": "5 min", "15m": "15 min", "1h": "1 hour", "1d": "Daily", "1wk": "Weekly" };
/** How much is shown: sessions on intraday charts, candles on daily and weekly ones. */
const DEFAULT_SPAN: Record<FrameId, [number, number]> = { "5m": [2, 1], "15m": [10, 5], "1h": [20, 10], "1d": [120, 60], "1wk": [104, 52] };
const PICK_STORE = "tl_chart_pick";
const LOT_STORE = "tl_lot_sizes";

/** One channel shown on the page: drawn by rule, or by you. */
export interface Item {
  key: string;
  label: string;
  color: string;
  ch: Channel;
  auto: boolean;
}

const STORE = "tl_nifty_channels";
const CF_ARM = "tl_confirm_alert";
const PLAN_LINES = "tl_plan_lines";
const OLD_STORE = "tl_nifty_channel";
const LIVE_STORE = "tl_live_plan";
/** While the market is open: candles every 15 seconds, the live price every 2 seconds. */
const REFRESH_MS = 15 * 1000;
const STREAM_MS = 2 * 1000;
/** Short chart tags for the trade markers: CE setups MB / BR, PE setups MD / TR. */
const MARK: Record<SetupName, string> = {
  "MIDDLE BREAK UP": "MB",
  "BOTTOM REJECTION": "BR",
  "MIDDLE BREAK DOWN": "MD",
  "TOP REJECTION": "TR",
  "PDL TRAP": "TL",
  "PDH TRAP": "TH",
  "OR BREAK UP": "OR",
  "OR BREAK DOWN": "OR",
};

const fmt = px;
const nowSec = () => Math.floor(Date.now() / 1000);

/** Channels you drew are kept per chart; Nifty 15-min keeps its original key. */
const storeKey = (sym: string, tf: FrameId) => (sym === NIFTY.code && tf === "15m" ? STORE : `${STORE}:${sym}:${tf}`);


function loadJson<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? { ...fallback, ...JSON.parse(v) } : fallback;
  } catch {
    return fallback;
  }
}

const TAP_HINT = ["Tap the first point of one line", "Tap a second point on the same line", "Tap the opposite line to set the width"];

/** What the Home page shows from this screen: the call card, the nearest key levels and today's 1σ range. */
export interface HomeSummary {
  view: "today" | "tomorrow";
  call: { state: string; text: string; title: string; detail: string; checks: { label: string; ok: boolean | null }[] } | null;
  plan: {
    title: string;
    legs: string;
    note: string;
    rows: [string, string, ("pos" | "neg")?][];
    strategy: string;
    /** Live status of today's plan (waiting, triggered, T1, exit), and the last finished one today. */
    status: string | null;
    tone: LiveView["tone"];
    prev: string | null;
  } | null;
  levels: { n: number; price: number; kind: "Resistance" | "Support"; why: string; strength: number }[];
  spot: number;
  sigma: { low: number; high: number } | null;
  dayRange: { low: number; high: number } | null;
}

/**
 * `headless`: compute the Nifty 15-minute call and levels without drawing anything, and hand them to `onSummary`
 * (the Home page uses this so its call is the same one Trade setups shows).
 */
export default function NiftyChannels({ funds = null, headless = false, onSummary }: { funds?: number | null; headless?: boolean; onSummary?: (s: HomeSummary) => void }) {
  const summaryRef = useRef<HomeSummary | null>(null);
  const sentRef = useRef("");
  useEffect(() => {
    const s = summaryRef.current;
    if (!s || !onSummary) return;
    const key = JSON.stringify(s);
    if (key !== sentRef.current) {
      sentRef.current = key;
      onSummary(s);
    }
  });
  const [daily, setDaily] = useState<DailyBar[] | null>(null);
  const [sigmaOn, setSigmaOn] = useState<Record<PeriodKind, boolean>>({ day: true, week: false, month: false });
  const [manual, setManual] = useManualTicks();
  /** Set while rendering when every checklist item ticks; the effect below sends the alert once. */
  const readyRef = useRef<{ tag: string; title: string; body: string; armed?: boolean } | null>(null);
  useEffect(() => {
    let live = true;
    fetch("/api/nifty/history")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => live && j?.bars?.length && setDaily(j.bars))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  const [pickSym, setPickSym] = useState<{ symbol: string; tf: FrameId }>({ symbol: NIFTY.code, tf: "15m" });
  const { symbol, tf } = pickSym;
  const sym = symbolOf(symbol) ?? NIFTY;
  const isNifty = sym.code === NIFTY.code;
  // OI and What's moving feed the Nifty call (intraday charts only).
  const feed = useConfirmFeed(isNifty && (tf === "5m" || tf === "15m" || tf === "1h"));
  const [cfArm, setCfArm] = useState(false);
  useEffect(() => setCfArm(localStorage.getItem(CF_ARM) === "on"), []);
  const [strategy, setStrategy] = useStrategy();
  /** The picked strategy's entry / stop / target lines on the chart: the checkbox under the chart (remembered), or a tap on the strategy. */
  const [planOnChart, setPlanOnChartState] = useState(false);
  useEffect(() => setPlanOnChartState(localStorage.getItem(PLAN_LINES) === "on"), []);
  const setPlanOnChart = (on: boolean) => {
    setPlanOnChartState(on);
    localStorage.setItem(PLAN_LINES, on ? "on" : "off");
  };
  /** Credit spread: the price of the level the user picked to sell at (levels renumber as price moves); null = nearest to spot. */
  const [spreadAt, setSpreadAt] = useState<number | null>(null);
  const [lotSizes, setLotSizes] = useState<Record<string, number>>({});
  const [raw, setRaw] = useState<Bar15[] | null>(null);
  /** Latest traded price, streamed every few seconds while the market is open. */
  const [tick, setTick] = useState<{ price: number; at: number; source: string; prevClose: number | null } | null>(null);
  const loadRef = useRef<(() => void) | null>(null);
  /** A Refresh in progress, and when prices last arrived (ms). */
  const [busy, setBusy] = useState(false);
  const [updated, setUpdated] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [vix, setVix] = useState<number | null>(null);
  const [volRank, setVolRank] = useState<number | null>(null);
  const alerts = useAlerts();
  useEffect(() => {
    const r = readyRef.current;
    if (r && (r.armed || checklistArmed())) alerts.notify(r.tag, r.title, r.body);
  });
  // Today's plan tracked live (waiting → triggered → T1 → exit); kept per day so a reload carries on.
  const liveRef = useRef<LiveRec | null>(null);
  const liveOut = useRef<LiveView | null>(null);
  useEffect(() => {
    liveRef.current = loadJson<LiveRec | null>(LIVE_STORE, null);
  }, []);
  useEffect(() => {
    const o = liveOut.current;
    if (!o) return;
    const key = JSON.stringify(o.rec);
    if (key !== JSON.stringify(liveRef.current)) {
      liveRef.current = o.rec;
      localStorage.setItem(LIVE_STORE, key);
    }
    if (o.event && alerts.on) alerts.notify(o.event.tag, o.event.title, o.event.body);
  });
  const [now, setNow] = useState(nowSec());
  const [sessions, setSessions] = useState(10);
  const show: Record<string, boolean> = { rising: true, falling: true, intraday: true, drawn: true };
  const [drawn, setDrawn] = useState<ManualChannel[]>([]);
  const [taps, setTaps] = useState<{ i: number; price: number }[] | null>(null);
  const [trader, setTrader] = useTraderSettings();
  const [panel, setPanel] = useState(true);
  const [gapPick, setGapPick] = useState<GapKind>("flat");
  /** Which call panel shows: today's running session or tomorrow's plan (default: today while trading, tomorrow after the close). */
  const [view, setView] = useState<"today" | "tomorrow" | null>(null);

  const phone = () => window.matchMedia("(max-width: 600px)").matches;
  useEffect(() => {
    if (headless) return;
    const saved = loadJson(PICK_STORE, { symbol: NIFTY.code, tf: "15m" as FrameId });
    const ok = symbolOf(saved.symbol) && FRAME_IDS.includes(saved.tf) ? saved : { symbol: NIFTY.code, tf: "15m" as FrameId };
    setPickSym(ok);
    setLotSizes(loadJson<Record<string, number>>(LOT_STORE, {}));
  }, []);
  // A new chart: its own span, drawn channels and live premium.
  useEffect(() => {
    setSessions(DEFAULT_SPAN[tf][phone() ? 1 : 0]);
    // Drawing your own channels was removed from this page; old drawings are no longer shown.
    setDrawn([]);
    setTaps(null);
  }, [symbol, tf]);

  const choose = (next: { symbol: string; tf: FrameId }) => {
    setPickSym(next);
    localStorage.setItem(PICK_STORE, JSON.stringify(next));
    setTrader({ ...trader, premiumOverride: null });
  };

  const saveDrawn = (list: ManualChannel[]) => {
    setDrawn(list);
    const key = storeKey(symbol, tf);
    localStorage.setItem(key, JSON.stringify(list));
    if (key === STORE) localStorage.removeItem(OLD_STORE);
  };

  useEffect(() => {
    let live = true;
    setRaw(null);
    setTick(null);
    setUpdated(null);
    setError(null);
    const what = `${symbol} ${TF_LABEL[tf].toLowerCase()} prices`;
    const load = (fresh = false) =>
      fetch(`/api/market/candles?symbol=${encodeURIComponent(symbol)}&tf=${tf}${fresh ? "&fresh=1" : ""}`, fresh ? { cache: "no-store" } : undefined)
        .then(async (res) => {
          const json = await res.json();
          if (!res.ok) throw new Error(json.error ?? `Could not load ${what}`);
          if (live) {
            setRaw(json.bars);
            setVix(json.vol ?? null);
            setVolRank(json.volRank ?? null);
            setNow(nowSec());
            setUpdated(Date.now());
            setError(null);
          }
        })
        .catch((e) => live && setError(e instanceof Error ? e.message : `Could not load ${what}`));
    // Live price: Kite when logged in, else Yahoo; folded into the forming candle.
    const stream = () =>
      fetch(`/api/market/ltp?symbol=${encodeURIComponent(symbol)}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (!live || !j?.ltp) return;
          setTick({ price: j.ltp, at: j.at ?? nowSec(), source: j.source, prevClose: j.prevClose ?? null });
          setUpdated(Date.now());
        })
        .catch(() => undefined);
    // Refresh button: skips every cache, so it always brings the newest candles.
    loadRef.current = () => {
      setBusy(true);
      setNow(nowSec());
      Promise.all([load(true), stream()]).finally(() => live && setBusy(false));
    };
    load();
    if (marketOpen()) stream();
    const visible = () => document.visibilityState === "visible";
    // While the market is open and the page is on screen: fresh candles every 15 s, the live price every 2 s.
    const id = setInterval(() => marketOpen() && visible() && load(), REFRESH_MS);
    const ticker = setInterval(() => {
      if (!marketOpen()) return;
      setNow(nowSec());
      if (visible()) stream();
    }, STREAM_MS);
    // Phones pause timers in the background: catch up at once when the page comes back.
    const wake = () => {
      if (!visible()) return;
      load();
      if (marketOpen()) stream();
      setNow(nowSec());
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("pageshow", wake);
    return () => {
      live = false;
      loadRef.current = null;
      clearInterval(id);
      clearInterval(ticker);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("pageshow", wake);
    };
  }, [symbol, tf]);

  // Downloaded candles with the live price folded in.
  const merged = useMemo(() => (raw && tick ? withTick(raw, tick.price, tick.at, frameOf(tf)) : raw), [raw, tick, tf]);
  // Completed candles only; kept as the same array while no new candle closes, so live ticks don't redo the replay.
  const barsRef = useRef<Bar15[] | null>(null);
  const bars = useMemo(() => {
    if (!merged) return (barsRef.current = null);
    const next = completed(merged, now, frameOf(tf));
    const prev = barsRef.current;
    const same = (a: Bar15, b: Bar15) => a.t === b.t && a.close === b.close && a.high === b.high && a.low === b.low;
    if (prev && prev.length === next.length && next.length && same(prev[prev.length - 1], next[next.length - 1]) && prev[0].t === next[0].t) return prev;
    return (barsRef.current = next);
  }, [merged, now, tf]);
  // Nifty 15-min uses the rules exactly as written; any other chart scales its point distances (see Frame).
  const frame = useMemo(() => (isNifty && tf === "15m" ? NIFTY_15M : frameOf(tf, raw ? scaleFor(completed(raw, nowSec(), frameOf(tf))) : 1)), [isNifty, tf, raw]);
  const AUTO = useMemo(() => autoFor(frame), [frame]);
  const enough = !!bars && bars.length >= 50;
  // Calls are sized for intraday holds only; a stock needs your lot size first.
  const lastClose = bars?.[bars.length - 1]?.close ?? 0;
  const opt: OptionSpec | null = !frame.intraday ? null : isNifty ? NIFTY_OPTIONS : { strikeStep: stockStrikeStep(lastClose), monthly: true };
  const sized = useMemo(() => ({ ...trader, lotSize: isNifty ? trader.lotSize : (lotSizes[symbol] ?? 0) }), [trader, isNifty, lotSizes, symbol]);

  // Real premiums from Kite when you're logged in: the market's implied volatility replaces India VIX in every estimate.
  const lastBar = bars?.[bars.length - 1] ?? null;
  const qExpiry = opt && lastBar ? (opt.monthly ? monthlyExpiry(lastBar.day) : nextExpiry(lastBar.day)) : null;
  const qStrike = opt && lastClose ? Math.round(Math.round(lastClose / opt.strikeStep) * opt.strikeStep * 100) / 100 : null;
  const qKey = qExpiry && qStrike ? `${symbol}|${qExpiry}|${qStrike}` : null;
  const [quote, setQuote] = useState<{ key: string; spot: number | null; ce: number | null; pe: number | null } | null>(null);
  useEffect(() => {
    if (!qKey) return;
    let live = true;
    const [s, e, k] = qKey.split("|");
    const load = () =>
      fetch(`/api/kite/option-quote?symbol=${encodeURIComponent(s)}&expiry=${e}&strike=${k}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => live && j && setQuote({ key: qKey, spot: j.spot, ce: j.ce, pe: j.pe }))
        .catch(() => undefined);
    load();
    const id = setInterval(() => marketOpen() && load(), REFRESH_MS);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [qKey]);
  const liveIv = useMemo(() => {
    if (!quote || quote.key !== qKey || !lastBar || !qExpiry || !qStrike) return null;
    const spot = quote.spot ?? lastBar.close;
    const T = yearsTo(qExpiry, lastBar.day, lastBar.time);
    const ivs = [quote.ce ? impliedVol("CE", quote.ce, spot, qStrike, T) : null, quote.pe ? impliedVol("PE", quote.pe, spot, qStrike, T) : null].filter(
      (v): v is number => v !== null,
    );
    return ivs.length ? (ivs.reduce((a, b) => a + b, 0) / ivs.length) * 100 : null;
  }, [quote, qKey, lastBar, qExpiry, qStrike]);
  const vol = liveIv ?? vix;
  // CE or PE: the side the Algo strategy's price-action bias favours for each session.
  // The day's lean (positive → CE, negative → PE, flat → either) from the 1-hour, daily and weekly channels.
  const [higher, setHigher] = useState<HigherFrame[] | null>(null);
  useEffect(() => {
    let live = true;
    setHigher(null);
    if (!frameOf(tf).intraday) return;
    // The 1-hour and today's daily candle keep moving: reload every 5 minutes in market hours so the day lean stays current.
    const loadHigher = () => Promise.all(
      (["1h", "1d", "1wk"] as FrameId[]).map((htf) =>
        fetch(`/api/market/candles?symbol=${encodeURIComponent(symbol)}&tf=${htf}`)
          .then((r) => (r.ok ? r.json() : null))
          .then((j) => (j?.bars?.length ? { tf: htf, bars: j.bars as Bar15[], frame: frameOf(htf, scaleFor(j.bars)) } : null))
          .catch(() => null),
      ),
    ).then((list) => {
      const ok = list.filter((x): x is HigherFrame => x !== null);
      if (live && ok.length) setHigher(ok);
    });
    loadHigher();
    const id = setInterval(() => marketOpen() && document.visibilityState === "visible" && loadHigher(), 5 * 60 * 1000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [symbol, tf]);
  const leanOf = useMemo(() => {
    if (!higher?.length) return null;
    const cache = new Map<string, LeanRead>();
    return (day: string) => cache.get(day) ?? cache.set(day, dayLean(higher, day)).get(day)!;
  }, [higher]);
  // CE or PE: the side the higher-timeframe channels favour for each session (before they load: the Algo bias).
  const trend = useMemo(() => (leanOf ? (day: string) => leanSide(leanOf(day).lean) : bars ? trendSide(bars) : null), [leanOf, bars]);

  const auto = useMemo(() => {
    if (!bars || !enough) return null;
    return Object.fromEntries(AUTO_KEYS.map((k) => [k, AUTO[k].find(bars, bars.length)])) as Record<AutoKey, Channel | null>;
  }, [bars, enough, AUTO]);

  const items: Item[] = useMemo(() => {
    if (!bars || !auto) return [];
    const out: Item[] = AUTO_KEYS.filter((k) => auto[k]).map((k) => ({ key: k, label: AUTO[k].label, color: AUTO[k].color, ch: auto[k]!, auto: true }));
    drawn.forEach((d, j) => {
      const ch = manualChannel(bars, d);
      if (ch) out.push({ key: `drawn${j}`, label: drawn.length > 1 ? `Yours ${j + 1}` : "Yours", color: "var(--series-2)", ch, auto: false });
    });
    return out;
  }, [bars, auto, drawn, AUTO]);

  // Replays the visible sessions the way the trade panel runs live: one call at a time, your limits applied.
  const sources: ChannelSource[] = useMemo(
    () => [
      ...AUTO_KEYS.map((k) => ({ key: k, label: AUTO[k].label, find: AUTO[k].find })),
      ...drawn.map((d, j) => ({ key: `drawn${j}`, label: drawn.length > 1 ? `Yours ${j + 1}` : "Yours", find: (b: Bar15[], n: number) => manualChannel(b, d, n) })),
    ],
    [drawn, AUTO],
  );
  const plays = useMemo(() => {
    if (!bars || !enough || !opt) return [];
    const days = [...new Set(bars.map((b) => b.day))];
    const from = bars.findIndex((b) => b.day === days[Math.max(0, days.length - sessions)]);
    return playSessions(bars, from, bars.length - 1, sources, sized, vol, frame, opt, trend);
  }, [bars, sources, sized, vol, sessions, frame, opt?.strikeStep, opt?.monthly, enough, trend]);

  // Setup scorecard: every loaded session replayed with the live rules, option P&L after charges. Run after paint.
  const [scores, setScores] = useState<SetupScore[] | null>(null);
  useEffect(() => {
    setScores(null);
    if (!bars || !enough || !opt) return;
    const id = setTimeout(() => {
      const second = bars.findIndex((b) => b.day !== bars[0].day);
      if (second > 0) setScores(scorecard(playSessions(bars, second, bars.length - 1, sources, sized, vol, frame, opt, trend)));
    }, 120);
    return () => clearTimeout(id);
    // Re-run when a candle closes or the rules' inputs change, not on every live tick.
  }, [bars?.length, bars?.[0]?.t, sources, sized, vol, frame, opt?.strikeStep, opt?.monthly, enough, trend]);

  // A/B/C grade: daily and weekly trend, the day's average price, volatility rank, and the setup's record.
  const bias = useMemo(() => (bars ? dayBias(bars) : null), [bars]);
  /** Daily and weekly trend for the grade: the daily and weekly channels' votes when loaded (no opinion counts as agreeing), else the Algo bias. */
  const trendFor = (day: string, side: "up" | "down") => {
    if (!leanOf) return bias!(day);
    const want = side === "up" ? "bull" : "bear";
    const of = (tf: FrameId) => {
      const sum = leanOf(day).votes.filter((v) => v.tf === tf).reduce((a, v) => a + v.vote, 0);
      return sum > 0 ? "bull" : sum < 0 ? "bear" : want;
    };
    return { daily: of("1d"), weekly: of("1wk") } as const;
  };
  const gradeAt = (side: "up" | "down", name: SetupName, i: number, price: number): GradeResult | null => {
    if (!bars || !bias || !bars[i]) return null;
    const b = trendFor(bars[i].day, side);
    return gradeCall({ side, ...b, price, avg: frame.intraday ? sessionAverage(bars, i) : null, volRank, record: scores?.find((x) => x.name === name) ?? null });
  };

  // Alerts for today's calls on this chart: triggered (grade A or B), T1, target or stop.
  useEffect(() => {
    if (!alerts.on || !bars || !frame.intraday || !marketOpen()) return;
    const n = bars.length;
    const last = bars[n - 1];
    if (last.day !== new Date(Date.now() + 19800 * 1000).toISOString().slice(0, 10)) return;
    const day = plays.find((d) => d.day === last.day);
    for (const t of day?.trades ?? []) {
      const p = t.plan;
      const what = p ? `${p.lots} × ${sym.code} ${p.strike} ${p.right}` : `${sym.code} ${t.side === "up" ? "CE" : "PE"}`;
      const id = `${sym.code}-${tf}-${bars[t.entryIndex].t}`;
      if (t.entryIndex === n - 1) {
        const g = gradeAt(t.side, t.name, t.entryIndex, t.entry);
        if (g && g.grade !== "C")
          alerts.notify(`${id}-in`, `BUY ${what} · ${g.grade}`, `${SETUP_LABEL[t.name]} at ${px(t.entry)} · SL ${px(t.stop)} · T1 ${px(t.t1)} · T2 ${px(t.target)}`);
      }
      if (t.t1Index === n - 1) alerts.notify(`${id}-t1`, `T1 hit · ${what}`, `Book ${p ? Math.ceil(p.lots / 2) : "half"} lot(s), move SL to cost (${px(t.entry)})`);
      if (t.exitIndex === n - 1 && t.result)
        alerts.notify(`${id}-out`, `${t.result === "target" ? "Target hit" : t.result === "stop" ? "SL hit" : t.result === "cost" ? "Out at cost" : "Exit"} · ${what}`, `Exit at ${px(t.exitPrice ?? 0)} · ≈ ₹${Math.round(t.rupees ?? 0).toLocaleString("en-IN")}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [plays, alerts.on]);

  // The walk-forward test redraws each channel at every candle, so run it after the page has painted.
  const [records, setRecords] = useState<Partial<Record<AutoKey, SetupRecord[]>> | null>(null);
  useEffect(() => {
    setRecords(null);
    if (!bars || !enough) return;
    const id = setTimeout(() => setRecords(Object.fromEntries(AUTO_KEYS.map((k) => [k, backtest(bars, AUTO[k].find, undefined, frame).records]))), 50);
    return () => clearTimeout(id);
  }, [bars, AUTO, frame, enough]);

  const sessionDay = raw && raw.length ? raw[raw.length - 1].day : null;
  const sigma = useMemo(() => (daily ? sigmaLevels(daily, sessionDay) : null), [daily, sessionDay]);
  const sigmaNext = useMemo(() => (daily && sessionDay ? sigmaLevels(daily, nextSession(sessionDay)) : null), [daily, sessionDay]);
  if (headless && (!raw || !bars || !auto)) return null;
  if (error && !raw) {
    return (
      <div className="card">
        <p className="neg" style={{ marginTop: 0 }}>
          {error}
        </p>
        <button className="btn btn-sm" onClick={() => location.reload()}>
          Retry
        </button>
      </div>
    );
  }
  const picker = <ChartPicker symbol={symbol} tf={tf} onChange={choose} />;
  if (!bars) return <div className="stack">{picker}<div className="empty">Loading {sym.code} {TF_LABEL[tf].toLowerCase()} candles…</div></div>;
  if (!auto) return <div className="stack">{picker}<div className="empty">Not enough {TF_LABEL[tf].toLowerCase()} candles for {sym.code} to draw channels.</div></div>;

  const n = bars.length;
  const last = bars[n - 1];
  const days = [...new Set(bars.map((b) => b.day))];
  const firstDay = days[Math.max(0, days.length - sessions)];
  const start = frame.intraday ? bars.findIndex((b) => b.day === firstDay) : Math.max(0, n - sessions);
  const sessionDone = frame.intraday && last.time === frame.last;
  const shownView = view ?? (sessionDone ? "tomorrow" : "today");
  const ctx: PanelCtx = { sym: sym.code, exit: frame.last, from: frame.tradeFrom, candle: frame.label, lean: frame.intraday && leanOf ? leanOf(last.day) : undefined };
  const tomorrowCtx: PanelCtx = { ...ctx, lean: frame.intraday && leanOf ? leanOf(nextSession(last.day)) : undefined };
  const formingBar = merged && merged.length > n && merged[merged.length - 1].day === last.day ? merged[merged.length - 1] : null;
  const visible = formingBar ? [...bars.slice(start), formingBar] : bars.slice(start);
  const ltp = formingBar?.close ?? last.close;
  const labelOf = (k: string) => (k === LEVELS_KEY ? "Day levels" : undefined) ?? items.find((it) => it.key === k)?.label ?? sources.find((x) => x.key === k)?.label ?? k;
  const today = plays.length && plays[plays.length - 1].day === last.day ? plays[plays.length - 1] : null;
  const marks = plays.flatMap((d) =>
    d.trades
      .filter((t) => t.entryIndex >= start)
      .map((t) => ({
        key: `${t.entryIndex}${t.channel}`,
        i: t.entryIndex - start,
        entry: t.entry,
        exitI: t.exitIndex !== undefined ? t.exitIndex - start : n - 1 - start,
        exit: t.exitPrice ?? ltp,
        tone: (t.result ? ((t.points ?? 0) > 0 ? "good" : (t.points ?? 0) < 0 ? "bad" : "flat") : "open") as "good" | "bad" | "flat" | "open",
        label: MARK[t.name],
        down: t.side === "down",
      })),
  );
  const open = today?.open ?? null;
  // After the close: tomorrow's plan for a gap-up, flat or gap-down open, drawn in the projected area.
  // Tomorrow's plan from the candles so far (final once today closes).
  const stats = frame.intraday && opt ? gapStats(bars) : null;
  /** "Bottom rejection · Intraday channel" (day-level setups have no channel). */
  const strategyOf = (name: SetupName, channel: string) => (channel === LEVELS_KEY ? SETUP_LABEL[name] : `${SETUP_LABEL[name]} · ${labelOf(channel)} channel`);
  const tomorrow = stats && opt ? tomorrowPlan(bars, items.map(({ key, label, ch }) => ({ key, label, ch })), stats, sized, vol, records, frame, opt, trend?.(nextSession(last.day)) ?? null) : null;
  const picked = tomorrow?.scenarios.find((x) => x.kind === gapPick) ?? null;
  const nextX = n - start;
  const gapPoints = tomorrow
    ? tomorrow.scenarios.map((x) => ({
        key: x.kind,
        i: nextX,
        price: x.open,
        label: `${x.kind === "up" ? "▲ Gap up" : x.kind === "down" ? "▼ Gap down" : "◆ Flat"} ${fmt(x.open)}`,
        color: x.kind === "up" ? "var(--profit)" : x.kind === "down" ? "var(--loss)" : "var(--text-2)",
        strong: x.kind === gapPick,
      }))
    : [];
  // Buy / SL / Target lines with short labels (premiums are in the call card).
  const tradeLines = (
    t: { entry: number; stop: number; t1?: number; target: number; plan: { premium: number; premiumStop: number; premiumTarget: number } | null },
    from: number,
    tag: string,
    buy: string,
  ) => [
    { key: `${tag}t`, from, price: t.target, label: `${t.t1 !== undefined ? "T2" : "T"} ${fmt(t.target)}`, color: "var(--profit)", dash: true },
    ...(t.t1 !== undefined ? [{ key: `${tag}t1`, from, price: t.t1, label: `T1 ${fmt(t.t1)}`, color: "var(--profit)", dash: true }] : []),
    { key: `${tag}e`, from, price: t.entry, label: `${buy} ${fmt(t.entry)}`, color: "var(--accent)" },
    { key: `${tag}s`, from, price: t.stop, label: `SL ${fmt(t.stop)}`, color: "var(--loss)", dash: true },
  ];
  // Confirmations (Nifty, intraday): OI over the last 15 minutes while trading, the whole day after the close.
  const cf = isNifty && frame.intraday;
  const snap = cf ? snapOf(feed.chain, feed.series, sessionDone ? 0 : 15) : null;
  const sigmaDay = isNifty && sigma?.day ? [sigma.day.ref * (1 + sigma.day.sd), sigma.day.ref * (1 - sigma.day.sd)] : [];
  /** Targets pulled in short of the nearest OI wall or day σ level; calls left with R:R 1:1 or worse drop out. */
  const trim = <T extends { side: "up" | "down"; entry: number; stop: number; t1: number; target: number }>(t: T): T & { wall: number | null } => {
    if (!cf) return { ...t, wall: null };
    const r = trimTargets(t.side, t.entry, t.t1, t.target, snap, sigmaDay);
    return { ...t, t1: r.t1, target: r.t2, wall: r.by };
  };
  const rrOk = (t: { entry: number; stop: number; target: number }) => Math.abs(t.target - t.entry) > Math.abs(t.entry - t.stop);
  const rightOf = (t: { side: "up" | "down" }) => (t.side === "up" ? "CE" : "PE");
  const tomorrowCalls = (picked?.calls ?? []).map(trim).filter(rrOk);
  const tomorrowLines = tomorrowCalls.flatMap((t) => tradeLines(t, nextX, `t${t.side}`, `Buy ${rightOf(t)}`));
  // Today's own trend counts too: a clear trend day turns a flat higher-timeframe read into a CE or PE day.
  const todayTrend = frame.intraday && !sessionDone ? intradayTrend(bars, frame, avgDailyRange(bars, last.day), ltp) : null;
  if (ctx.lean) ctx.lean = withToday(ctx.lean, todayTrend);
  const side = ctx.lean ? leanSide(ctx.lean.lean) : (trend?.(last.day) ?? null);
  const todayBars = bars.filter((b) => b.day === last.day);
  const todayRange = frame.intraday
    ? { low: Math.min(...todayBars.map((b) => b.low), ltp), high: Math.max(...todayBars.map((b) => b.high), ltp), adr: avgDailyRange(bars, last.day) }
    : null;
  // Live, while waiting: the next CE and PE that could trigger from the current price, drawn as "if triggered".
  const nextCalls =
    // A positive day takes only CEs, a negative one only PEs; a flat day none.
    !sessionDone && !open && !today?.blocked && side !== "none"
      ? bothCalls(items.map(({ key, label, ch }) => ({ key, label, ch })), ltp, n, last.day, last.time, sized, vol, records, frame, opt, side, todayRange).filter(
          (t) => !leanOf || !side || t.side === side,
        )
      : [];
  for (let k = 0; k < nextCalls.length; k++) nextCalls[k] = trim(nextCalls[k]);
  nextCalls.splice(0, nextCalls.length, ...nextCalls.filter(rrOk));
  const nextLive = nextCalls[0] ?? null;
  const planLines = open
    ? tradeLines(open, open.entryIndex - start, "o", `Bought ${rightOf(open)}`)
    : nextCalls.flatMap((t) => tradeLines(t, n - start + (formingBar ? 1 : 0), `w${t.side}`, `Buy ${rightOf(t)}`));
  const watch = items
    .flatMap((it) =>
      triggers(it.ch, last, n, frame)
        .filter((t) => PLAN_SETUPS.includes(t.name))
        .map((t) => ({ channel: it.key, text: `${SETUP_LABEL[t.name]} — ${t.text.replace(/ Target .*$/, "")}`, near: Math.abs(lineAt(it.ch, n).mid - ltp) })),
    )
    .sort((a, b) => a.near - b.near);
  // Project to the end of the current session, or through the whole next one once today is over; daily and weekly: two holds ahead.
  const future = frame.intraday ? Math.max(1, (sessionDone ? frame.perDay : candlesLeft(frame, last.time)) - (formingBar ? 1 : 0)) : 2 * frame.maxHold;
  const shown = items.filter((it) => (it.auto ? show[it.key] : show.drawn));
  const draws: ChannelDraw[] = shown.map(({ key, label, color, ch }) => ({ key, label, color, i0: ch.i0 - start, at: ch.at - start, m: ch.m, low: ch.low, up: ch.up }));
  // Price action on this timeframe: the last swing highs and lows, tagged HH / LH / HL / LL on the chart.
  const paFrom = Math.max(0, n - PRICE_ACTION_CANDLES[frame.id]);
  const paBars = bars.slice(paFrom, n);
  const paMarks = swingMarks(paBars)
    .filter((m) => m.i + paFrom >= start)
    .map((m) => ({ index: m.i + paFrom - start, price: m.price, label: m.label, kind: m.hi ? ("high" as const) : ("low" as const) }));
  const brokenDrawn = drawn.length - items.filter((it) => !it.auto).length;

  const pick = (i: number, price: number) => {
    if (!taps) return;
    const next = [...taps, { i: start + i, price }];
    if (next.length < 3) return setTaps(next);
    const ch = channelFromTaps(bars, next, frame);
    setTaps(null);
    if (ch) saveDrawn([...drawn, ch]);
  };

  // Change vs the official previous close (from the live feed) when it's known, else the candles' own.
  const prevClose = tick?.prevClose && last.day === istParts(tick.at).day ? tick.prevClose : frame.intraday ? ([...bars].reverse().find((b) => b.day < last.day)?.close ?? null) : (bars[n - 2]?.close ?? null);
  const change = prevClose ? ltp - prevClose : null;
  // Day / week / month ±1σ levels (Nifty only), dotted amber.
  const sigmaLines =
    isNifty && sigma
      ? (["day", "week", "month"] as PeriodKind[])
          .filter((k) => sigmaOn[k] && sigma[k])
          .flatMap((k) => {
            const { ref, sd, avg } = sigma[k];
            return [
              { key: `sa${k}+`, from: 0, price: ref * (1 + avg), label: `${SIGMA_NAME[k]} avg ${fmt(ref * (1 + avg))}`, color: "var(--amber)", dash: true },
              { key: `sa${k}-`, from: 0, price: ref * (1 - avg), label: `${SIGMA_NAME[k]} avg ${fmt(ref * (1 - avg))}`, color: "var(--amber)", dash: true },
              { key: `sg${k}+`, from: 0, price: ref * (1 + sd), label: `${SIGMA_NAME[k]} +1σ ${fmt(ref * (1 + sd))}`, color: "var(--amber)", dash: true },
              { key: `sg${k}-`, from: 0, price: ref * (1 - sd), label: `${SIGMA_NAME[k]} −1σ ${fmt(ref * (1 - sd))}`, color: "var(--amber)", dash: true },
            ];
          })
      : [];

  // Entry checklist for the call that's next (or held).
  const cand = open ?? nextLive;
  const avgPx = sessionAverage(bars, n - 1);
  const dayRet = prevClose ? ltp / prevClose - 1 : 0;
  const daySd = isNifty ? (sigma?.day?.sd ?? null) : null;
  const leanS = ctx.lean ? leanSide(ctx.lean.lean) : null;
  const rrT2 = cand ? Math.abs(cand.target - cand.entry) / (Math.abs(cand.entry - cand.stop) || 1) : 0;
  const ist = istParts(nowSec());
  const checks: CheckItem[] = cand
    ? [
        {
          key: "lean",
          label: `Day lean ${cand.side === "up" ? "positive" : "negative"}`,
          detail: ctx.lean ? `lean ${ctx.lean.lean} · 1h, 1D and 1W channels` : "no lean on this chart",
          ok: !!leanS && leanS === cand.side,
        },
        {
          key: "near",
          label: open ? "Entry taken" : `Price at the entry line`,
          detail: `entry ${fmt(cand.entry)} · now ${fmt(ltp)}`,
          ok: !!open || Math.abs(ltp - cand.entry) / cand.entry < 0.0015,
        },
        {
          key: "vwap",
          label: cand.side === "up" ? "Above the day's average price" : "Below the day's average price",
          detail: avgPx ? `average ${fmt(avgPx)}` : "not enough candles yet",
          ok: !!avgPx && (cand.side === "up" ? ltp > avgPx : ltp < avgPx),
        },
        {
          key: "range",
          label: "Inside today's normal range",
          detail: daySd ? `move ${(dayRet * 100).toFixed(2)}% vs 1σ ${(daySd * 100).toFixed(2)}%` : todayRange?.adr ? `range so far ${fmt(todayRange.high - todayRange.low)} vs avg ${fmt(todayRange.adr)}` : "—",
          ok: daySd ? Math.abs(dayRet) < daySd : !!todayRange?.adr && todayRange.high - todayRange.low < todayRange.adr,
        },
        { key: "rr", label: "Risk : reward to T2 at least 1:1.5", detail: `1:${rrT2.toFixed(1)}`, ok: rrT2 >= 1.5 },
        { key: "event", label: "No big event in the next 15 min", detail: "tick it yourself · resets daily", ok: !!manual.event, manual: true },
      ]
    : [];
  const ready = checks.length > 0 && checks.every((c) => c.ok);
  const readyTag = cand ? `ready-${last.day}-${sym.code}-${Math.round(cand.entry)}` : "";
  readyRef.current =
    ready && !open && cand
      ? { tag: readyTag, title: `All ticks · BUY ${cand.side === "up" ? "CE" : "PE"} ${sym.code}`, body: `Entry ${fmt(cand.entry)} · SL ${fmt(cand.stop)} · T2 ${fmt(cand.target)}` }
      : null;
  // ---- Confirmed setups: trigger + OI / market strength / volume confirmations + blocks (Nifty) ----
  const dayMove = daySd != null && prevClose ? { ret: dayRet, sd: daySd } : null;
  const prevDay = [...bars].reverse().find((b) => b.day < last.day)?.day;
  const prevBars = prevDay ? bars.filter((b) => b.day === prevDay) : [];
  /** Levels for support bounces, rejections and breaks: OI floor / wall, yesterday's low / high, day ±1σ. */
  const levelsFor = (pdl: number | null, pdh: number | null, oi: typeof snap, sg: number[]): Level[] =>
    mergeLevels([
      ...(oi?.floor ? [{ price: oi.floor.strike, name: "PE floor", kind: "floor" as const }] : []),
      ...(oi?.ceiling ? [{ price: oi.ceiling.strike, name: "CE wall", kind: "ceiling" as const }] : []),
      ...(pdl != null ? [{ price: pdl, name: "PDL", kind: "floor" as const }] : []),
      ...(pdh != null ? [{ price: pdh, name: "PDH", kind: "ceiling" as const }] : []),
      ...(sg.length ? [{ price: sg[1], name: "Day −1σ", kind: "floor" as const }, { price: sg[0], name: "Day +1σ", kind: "ceiling" as const }] : []),
    ]);
  const levels = cf ? levelsFor(prevBars.length ? Math.min(...prevBars.map((b) => b.low)) : null, prevBars.length ? Math.max(...prevBars.map((b) => b.high)) : null, snap, sigmaDay) : [];
  const lvlTrig = cf && frame.id !== "1h" ? levelTriggers(todayBars, levels) : [];
  const leanWord = side === "up" ? "positive" : side === "down" ? "negative" : "flat";
  const R = (s: "up" | "down"): "CE" | "PE" => (s === "up" ? "CE" : "PE");
  let cfToday: { v: Verdict; trigger: { family: Family; title: string; detail: string }; conf: CfCheck[]; blk: CfCheck[] } | null = null;
  if (cf && !sessionDone) {
    const fresh = lvlTrig.filter((x) => x.index === todayBars.length - 1 && (!side || side === x.side))[0];
    if (cand) {
      const fired = !!open && open.entryIndex === n - 1;
      const setup = open ? open.name : nextLive!.setup;
      const ch = open ? open.channel : nextLive!.channel;
      const conf = confirmations(cand.side, snap, feed.movers);
      const blk = cfBlocks(cand.side, cand.entry, cand.t1 ?? cand.target, snap, dayMove, !!manual.event);
      cfToday = {
        v: verdict(FAMILY[setup], !!open, conf, blk, !!open && !fired),
        trigger: {
          family: FAMILY[setup],
          title: SETUP_LABEL[setup],
          detail: open
            ? `${strategyOf(setup, ch)} · fired ${bars[open.entryIndex]?.time ?? ""}`
            : `Waiting for a candle close ${cand.side === "up" ? "above" : "below"} ${fmt(cand.entry)} · ${labelOf(ch)}`,
        },
        conf,
        blk,
      };
    } else if (fresh) {
      // A support bounce, rejection or breakout on an OI / σ / day level, on the candle that just closed.
      const far = nextLevel(fresh.side === "up" ? "down" : "up", fresh.entry, levels)?.price ?? fresh.entry + (fresh.side === "up" ? 1 : -1) * (todayRange?.adr ?? 200) / 2;
      const tg = planTargets(fresh.side, fresh.entry, Math.abs(fresh.entry - fresh.stop), far, todayRange, levels.map((l) => l.price));
      const tt = trim({ side: fresh.side, entry: fresh.entry, stop: fresh.stop, t1: tg.t1, target: tg.t2 });
      const conf = confirmations(fresh.side, snap, feed.movers);
      const blk = cfBlocks(fresh.side, fresh.entry, tt.t1, snap, dayMove, !!manual.event);
      cfToday = {
        v: verdict(fresh.family, true, conf, blk),
        trigger: {
          family: fresh.family,
          title: `${fresh.family} at ${fresh.level.name} ${fmt(fresh.level.price)} · Buy ${R(fresh.side)}`,
          detail: `Entry ${fmt(fresh.entry)} · SL ${fmt(fresh.stop)} · T1 ${fmt(tt.t1)} · T2 ${fmt(tt.target)} · ${fresh.time} candle`,
        },
        conf,
        blk,
      };
    } else if (side === "up" || side === "down") {
      // Nothing near yet: the next level to wait at, on the day's side.
      const L = nextLevel(side, ltp, levels);
      if (L) {
        const fam: Family = side === "up" ? "Support" : "Rejection";
        const conf = confirmations(side, snap, feed.movers);
        cfToday = {
          v: { state: "WATCH", text: `Next: ${fam.toLowerCase()} at ${fmt(L.price)}`, met: conf.filter((c) => c.ok).length, known: 0 },
          trigger: { family: fam, title: `${fam} at ${L.name} ${fmt(L.price)} · Buy ${R(side)}`, detail: `Wait for a ${side === "up" ? "green candle to close back above" : "red candle to close back below"} it` },
          conf,
          blk: cfBlocks(side, L.price, ltp, snap, dayMove, !!manual.event).filter((b) => b.key !== "wall"),
        };
      }
    }
  }
  // Tomorrow: the picked opening's first call, confirmed by today's whole-day OI, breadth and volume.
  let cfTomorrow: typeof cfToday = null;
  // Two-sided (flat day): lead with the side today's OI, breadth and volume back most.
  const metOf = (t: { side: "up" | "down" }) => confirmations(t.side, snap, feed.movers).filter((c) => c.ok).length;
  const tc = [...tomorrowCalls].sort((a, b) => metOf(b) - metOf(a))[0];
  if (cf && tomorrow) {
    if (tc) {
      const conf = confirmations(tc.side, snap, feed.movers);
      const blk = cfBlocks(tc.side, tc.entry, tc.t1, snap, null, !!manual.event).filter((b) => b.key !== "used");
      cfTomorrow = { v: verdict(FAMILY[tc.setup], false, conf, blk), trigger: { family: FAMILY[tc.setup], title: SETUP_LABEL[tc.setup], detail: tc.trigger }, conf, blk };
    } else {
      const ts = tomorrowCtx.lean ? leanSide(tomorrowCtx.lean.lean) : null;
      const tl = cf ? levelsFor(Math.min(...todayBars.map((b) => b.low)), Math.max(...todayBars.map((b) => b.high)), snap, []) : [];
      const L = ts === "up" || ts === "down" ? nextLevel(ts, picked?.open ?? ltp, tl) : null;
      if (L && (ts === "up" || ts === "down")) {
        const fam: Family = ts === "up" ? "Support" : "Rejection";
        const conf = confirmations(ts, snap, feed.movers);
        cfTomorrow = {
          v: { state: "WATCH", text: `Next: ${fam.toLowerCase()} at ${fmt(L.price)}`, met: conf.filter((c) => c.ok).length, known: 0 },
          trigger: { family: fam, title: `${fam} at ${L.name.replace("PDL", "today's low").replace("PDH", "today's high")} ${fmt(L.price)} · Buy ${R(ts)}`, detail: "Wait for the candle close back inside it" },
          conf,
          blk: [],
        };
      }
    }
  }
  if (cfToday?.v.state === "READY" && cfArm)
    readyRef.current = { tag: `cf-${last.day}-${last.time}-${cfToday.trigger.title}`, title: `READY · ${cfToday.trigger.title}`, body: cfToday.v.text, armed: true };
  // Today's triggers: the channel / day-level trades the session took, plus OI / σ level triggers.
  const trigRows: TriggerRow[] = cf
    ? [
        ...(today?.trades ?? []).map((t) => ({
          key: `p${t.entryIndex}`,
          time: bars[t.entryIndex]?.time ?? "",
          family: FAMILY[t.name],
          right: R(t.side),
          detail: `${SETUP_LABEL[t.name]} · ${fmt(t.entry)}`,
          status: t.result ? `${t.result}${t.points != null ? ` · ${t.points >= 0 ? "+" : "−"}${Math.abs(t.points).toFixed(0)} pts` : ""}` : "In trade",
          good: !t.result || (t.points ?? 0) > 0,
        })),
        ...lvlTrig.map((x) => ({
          key: `l${x.index}${x.family}${x.level.price}`,
          time: x.time,
          family: x.family,
          right: R(x.side),
          detail: `${x.level.name} ${fmt(x.level.price)} · close ${fmt(x.entry)}`,
          status: side && side !== x.side ? `Skipped: lean ${leanWord}` : side === null ? "Fired" : "Fired · on lean",
          good: !side || side === x.side,
        })),
      ].sort((a, b) => (a.time < b.time ? 1 : -1))
    : [];
  const oiLines =
    cf && snap
      ? [
          ...(snap.floor ? [{ key: "oiF", from: 0, price: snap.floor.strike, label: `PE floor ${fmt(snap.floor.strike)}`, color: "var(--series-3)", dash: true }] : []),
          ...(snap.ceiling ? [{ key: "oiC", from: 0, price: snap.ceiling.strike, label: `CE wall ${fmt(snap.ceiling.strike)}`, color: "var(--series-2)", dash: true }] : []),
        ]
      : [];
  // ---- Key levels (channels, S/R, OI, σ, stock volume) + the user's strategy pick, Today and Tomorrow ----
  const lvView = cf ? shownView : null;
  let keyLevels: KeyLevel[] = [];
  let planCtx: PlanCtx | null = null;
  let readRow: ReadItem[] = [];
  if (lvView && (lvView === "today" || !!tomorrow)) {
    const forTomorrow = lvView === "tomorrow";
    const at = forTomorrow ? n - 1 + Math.max(1, Math.round(900 / frame.seconds)) : n - 1;
    const spotL = forTomorrow ? (picked?.open ?? ltp) : ltp;
    const adr = avgDailyRange(bars, last.day) ?? 200;
    const recent = bars.filter((b) => days.indexOf(b.day) >= days.length - 10);
    const per15 = Math.sqrt(900 / frame.seconds);
    const candle15 = recent.length ? (recent.reduce((a, b) => a + b.high - b.low, 0) / recent.length) * per15 : 30;
    const hiLo = (bs: Bar15[]) => (bs.length ? { h: Math.max(...bs.map((b) => b.high)), l: Math.min(...bs.map((b) => b.low)) } : null);
    const prev = forTomorrow ? hiLo(todayBars) : hiLo(prevBars);
    const sg = forTomorrow ? sigmaNext?.day : sigma?.day;
    keyLevels = buildLevels({
      spot: spotL,
      channels: items.map((it) => {
        const l = lineAt(it.ch, at);
        return { label: it.label, low: l.low, mid: l.mid, up: l.up };
      }),
      bars: recent,
      pdh: prev?.h ?? null,
      pdl: prev?.l ?? null,
      oi: snap,
      sigma: sg ? { ref: forTomorrow ? last.close : sg.ref, avg: sg.avg, sd: sg.sd } : null,
      volZones: feed.movers?.volZones ?? null,
      reach: adr,
      prevWord: forTomorrow ? "Today's" : "Yesterday's",
    });
    const leanL = (forTomorrow ? tomorrowCtx.lean?.lean : ctx.lean?.lean) ?? "flat";
    planCtx = { spot: spotL, lean: leanL, levels: keyLevels, day: forTomorrow ? (tomorrow?.day ?? nextSession(last.day)) : last.day, time: forTomorrow ? "09:15" : last.time, vol, lotSize: sized.lotSize, candle15, adr, at: spreadAt != null ? ([...keyLevels].filter((l) => Math.abs(l.price - spreadAt) <= 20).sort((a, b) => Math.abs(a.price - spreadAt) - Math.abs(b.price - spreadAt))[0]?.n ?? null) : null, funds: funds ?? trader.capital, maxLots: trader.maxLots };
    const m = feed.movers;
    readRow = [
      { label: "Price action", value: priceAction(paBars) },
      { label: "Lean", value: leanL, tone: leanL === "positive" ? "pos" : leanL === "negative" ? "neg" : undefined },
      { label: "OI", value: snap?.bias ? `${snap.bias.label} ${snap.bias.pct}% CE-side` : feed.loggedOut ? "log in to Kite" : "—", tone: snap?.bias?.label === "Bullish" ? "pos" : snap?.bias?.label === "Bearish" ? "neg" : undefined },
      { label: "Stocks", value: m ? `${m.breadth.up}/50 up` : "—", tone: m ? (m.breadth.up >= 30 ? "pos" : m.breadth.down >= 30 ? "neg" : undefined) : undefined },
      { label: "Volume", value: m?.volRatio != null ? `${m.volRatio.toFixed(1)}× usual` : "—" },
    ];
  }
  // Daily / weekly Nifty: the same strategy plan, built from this time frame's own candles, channels and σ
  // (week σ on the weekly chart), with the usual candle of this frame as the move it aims for.
  let frameCtx: PlanCtx | null = null;
  if (isNifty && !frame.intraday && n >= 12) {
    const recent = bars.slice(-20);
    const avgRange = bars.slice(-10).reduce((a, b) => a + b.high - b.low, 0) / Math.min(10, n);
    const prevBar = bars[n - 2];
    const sg = frame.id === "1wk" ? sigma?.week : sigma?.day;
    const levels = buildLevels({
      spot: ltp,
      channels: items.map((it) => {
        const l = lineAt(it.ch, n - 1);
        return { label: it.label, low: l.low, mid: l.mid, up: l.up };
      }),
      bars: recent,
      pdh: prevBar?.high ?? null,
      pdl: prevBar?.low ?? null,
      oi: null,
      sigma: sg ? { ref: sg.ref, avg: sg.avg, sd: sg.sd } : null,
      volZones: null,
      reach: avgRange * 2,
      prevWord: frame.id === "1wk" ? "Last week's" : "Yesterday's",
    });
    frameCtx = { spot: ltp, lean: (leanOf ? leanOf(last.day).lean : "flat") as PlanCtx["lean"], levels, day: last.day, time: last.time || "15:30", vol, lotSize: sized.lotSize, candle15: avgRange / 4, adr: avgRange * 2, funds: funds ?? trader.capital, maxLots: trader.maxLots };
  }
  // Today's plan, live: follows the latest levels while waiting; fixed from the trigger until it exits.
  const live = planCtx && lvView === "today" && !sessionDone ? stepLive(liveRef.current, { day: last.day, strategy, fresh: planFor(strategy, planCtx).trades, today: todayBars, spot: ltp, lastTime: frame.last }) : null;
  liveOut.current = live;
  const lineFrom = lvView === "tomorrow" ? nextX : n - start + (formingBar ? 1 : 0);
  const KIND_COLOR = { entry: "var(--accent)", stop: "var(--loss)", target: "var(--profit)" } as const;
  // Chart stays clean: only the selected level (the one the plan sells / trades at), and the plan's own lines once tapped.
  const selLevel = planCtx ? spreadLevel(planCtx) : null;
  const tagOf = (price: number) => (frameCtx?.levels ?? keyLevels).find((k) => Math.abs(k.price - price) <= 1);
  const stratLines =
    (planCtx || frameCtx) && planOnChart
      ? (live?.trades ?? planFor(strategy, (planCtx ?? frameCtx)!).trades)
          .filter((t) => !t.title.startsWith("OTHER SIDE"))
          .flatMap((t, j) =>
            t.lines.map((l, i) => {
              const k = tagOf(l.price);
              return { key: `sp${j}${i}`, from: lineFrom, price: l.price, label: `${k ? `${circled(k.n)} ` : ""}${l.label} ${fmt(l.price)}`, color: KIND_COLOR[l.kind], dash: l.kind !== "entry" };
            }),
          )
      : [];
  const levelLines = (selLevel ? [selLevel] : [])
    .filter((l) => !stratLines.some((x) => Math.abs(x.price - l.price) <= 1))
    .map((l) => ({
      key: `kl${l.n}`,
      from: lvView === "tomorrow" ? nextX : Math.max(0, todayBars.length ? n - todayBars.length - start : 0),
      price: l.price,
      label: `${circled(l.n)} ${fmt(l.price)}`,
      color: l.kind === "Resistance" ? "var(--loss)" : "var(--profit)",
      dash: true,
    }));
  const armCf = () => {
    const nextV = !cfArm;
    setCfArm(nextV);
    localStorage.setItem(CF_ARM, nextV ? "on" : "off");
    if (nextV && !alerts.on) alerts.toggle();
  };
  const riskPerLot = cand?.plan && sized.lotSize > 0 ? Math.abs(cand.entry - cand.stop) * cand.plan.delta * sized.lotSize : null;

  if (headless) {
    const cfShown = shownView === "tomorrow" ? cfTomorrow : cfToday;
    const plan = planCtx ? planFor(strategy, planCtx) : null;
    const pt = (live?.trades ?? plan?.trades)?.find((t) => !t.title.startsWith("OTHER SIDE")) ?? null;
    const near = [...keyLevels].sort((a, b) => Math.abs(a.price - ltp) - Math.abs(b.price - ltp)).slice(0, 3).sort((a, b) => b.price - a.price);
    const todayLo = todayBars.length ? Math.min(...todayBars.map((b) => b.low)) : null;
    const todayHi = todayBars.length ? Math.max(...todayBars.map((b) => b.high)) : null;
    summaryRef.current = {
      view: shownView,
      call: cfShown
        ? { state: cfShown.v.state, text: cfShown.v.text, title: cfShown.trigger.title, detail: cfShown.trigger.detail, checks: cfShown.conf.map((c) => ({ label: c.label, ok: c.ok })) }
        : null,
      plan: pt
        ? { title: pt.title, legs: pt.legs, note: pt.note, rows: pt.rows, strategy: STRATEGIES.find((x) => x.id === strategy)?.label ?? "", status: live?.status ?? null, tone: live?.tone ?? null, prev: live?.rec.prev ?? null }
        : null,
      levels: near.map((l) => ({ n: l.n, price: l.price, kind: l.kind, why: l.sources.map((x) => x.src).join(" · "), strength: l.strength })),
      spot: ltp,
      sigma: sigma?.day ? { low: sigma.day.ref * (1 - sigma.day.sd), high: sigma.day.ref * (1 + sigma.day.sd) } : null,
      dayRange: todayLo != null && todayHi != null ? { low: todayLo, high: todayHi } : null,
    };
    return null;
  }

  const isOpen = marketOpen();
  const asOf = updated ? new Date(updated + 19800 * 1000).toISOString().slice(11, 19) : null;

  return (
    <div className="setups-grid">
      <div className="card setups-chart">
        <ChartPicker symbol={symbol} tf={tf} onChange={choose} bare />
        {/* Price, live status and Refresh first: the one place to look. */}
        <div className="live-bar">
          <div style={{ minWidth: 0 }}>
            <div className="small muted">
              {isNifty ? "NIFTY 50" : `${sym.code} · ${sym.name}`} · {frame.label}
              <Info label="How these channels are drawn">
                              Three channels are drawn by fixed rules, with no hand-picking: <strong>rising</strong> (through swing lows),{" "}
                              <strong>falling</strong> (through swing highs) and a short <strong>{AUTO.intraday.label.toLowerCase()}</strong> one. Each has a
                              dashed middle line. The setups are: a bounce off the bottom line (bottom rejection) and a close back above the middle line
                              (middle-line break up) for calls; the mirror images for puts. On the day&apos;s own levels: a <strong>failed breakdown</strong> (price
                              trades below yesterday&apos;s low, then a green candle closes back above it) for calls, a <strong>failed breakout</strong> above
                              yesterday&apos;s high for puts, and the first close beyond the <strong>opening range</strong> (first 15 minutes, until 11:30; on a
                              gap day this decides gap-and-go or gap-fill). Calls are skipped when time decay would eat the move to T1, or after 13:30 with
                              expiry about a session away. Each call gets a grade: <strong>A</strong> when at most one check disagrees (daily trend, weekly
                              trend, side of the day&apos;s average price, IV rank above 70, the setup&apos;s recent record), <strong>B</strong> with two,
                              <strong> C</strong> with more. Alerts go out for A and B. The day&apos;s side comes from the <strong>1-hour, daily and weekly channels</strong> (broad and inner): each
                              votes +1, −1 or 0 from its direction and where price sits in it; a total of +2 or more is a positive day (CE calls
                              only), −2 or less a negative day (PE only), anything else flat (no call).
                              {frame.scale !== 1 && (
                                <>
                                  {" "}
                                  The rules were written for Nifty on 15-min candles, in index points. Here every point distance is scaled by ×
                                  {frame.scale.toFixed(frame.scale < 1 ? 3 : 2)} — this chart&apos;s typical candle against Nifty&apos;s 15-min one — so a 15-point
                                  &quot;touch&quot; becomes {px(15 * frame.scale, last.close)}. These scaled rules haven&apos;t been tested outside this page.
                                </>
                              )}
                            </Info>
            </div>
            <div className="live-price">
              <strong>{fmt(ltp)}</strong>
              {change !== null && prevClose && (
                <span className={change >= 0 ? "pos" : "neg"}>
                  {change >= 0 ? "+" : "−"}
                  {fmt(Math.abs(change))} ({change >= 0 ? "+" : "−"}
                  {pct(Math.abs(change) / prevClose, 2)})
                </span>
              )}
            </div>
          </div>
          <div className="live-side">
            <button className="btn btn-primary refresh-btn" onClick={() => loadRef.current?.()} disabled={busy} aria-label="Refresh prices and calls">
              <span className={busy ? "spin" : undefined} aria-hidden>
                ↻
              </span>{" "}
              {busy ? "Refreshing" : "Refresh"}
            </button>
            <span
              className="small muted"
              title={tick?.source === "kite" ? "Live price from Kite every 2 seconds" : "Live price every 2 seconds (log in to Zerodha for exchange-real-time prices)"}
            >
              {isOpen ? (
                <>
                  <i className="live-dot" aria-hidden /> Live{tick?.source === "kite" ? " · Kite" : ""}
                  {asOf ? ` · ${asOf}` : ""}
                </>
              ) : (
                "Market closed"
              )}
            </span>
          </div>
        </div>

        {isNifty && sigma && (
          <div className="chips" style={{ marginBottom: 8, alignItems: "center" }} aria-label="σ levels on the chart">
            <span className="muted small">σ levels:</span>
            {(["day", "week", "month"] as PeriodKind[]).map((k) => (
              <button key={k} className="chip sigma-chip" aria-pressed={sigmaOn[k]} onClick={() => setSigmaOn({ ...sigmaOn, [k]: !sigmaOn[k] })}>
                {SIGMA_NAME[k]} avg · 1σ
              </button>
            ))}
          </div>
        )}
        {taps && (
          <div style={{ display: "flex", gap: 8, alignItems: "center", marginBottom: 8 }}>
            <span className="status" style={{ borderColor: "var(--series-2)" }}>
              <span aria-hidden style={{ color: "var(--series-2)" }}>
                ✎
              </span>
              {taps.length + 1}/3 · {TAP_HINT[taps.length]}
            </span>
            <button className="btn btn-sm" onClick={() => setTaps(null)}>
              Cancel
            </button>
          </div>
        )}

        <CandleChart
          bars={visible.map((b) => ({ key: String(b.t), date: b.day, end: b.day, open: b.open, high: b.high, low: b.low, close: b.close }))}
          channels={draws}
          markers={paMarks}
          future={future}
          tickAt={(i) =>
            (i === 0 && frame.intraday) ||
            (i > 0 && frame.intraday
              ? visible[i].day !== visible[i - 1].day && (frame.perDay > 20 || sessions <= 10 || i % (frame.perDay * 5) < frame.perDay)
              : i > 0 && visible[i].day.slice(0, frame.id === "1wk" || sessions > 250 ? 4 : 7) !== visible[i - 1].day.slice(0, frame.id === "1wk" || sessions > 250 ? 4 : 7))
          }
          dateLabel={(b) => (frame.intraday ? fmtDate(b.date).replace(/ \d{2,4}$/, "") : frame.id === "1wk" || sessions > 250 ? b.date.slice(0, 4) : fmtDate(b.date).replace(/^\d+ /, ""))}
          tipLabel={(b) => (frame.intraday ? `${fmtDate(b.date)} · ${istParts(Number(b.key)).time}` : frame.id === "1wk" ? `Week of ${fmtDate(b.date)}` : fmtDate(b.date))}
          onPick={taps ? pick : undefined}
          draft={(taps ?? []).filter((t) => t.i >= start).map((t) => ({ i: t.i - start, price: t.price }))}
          trades={marks}
          lines={[...sigmaLines, ...(keyLevels.length ? levelLines : oiLines), ...(cf ? [...(open && shownView === "today" ? planLines : []), ...stratLines] : [...(shownView === "tomorrow" ? tomorrowLines : planLines), ...stratLines])]}
          points={shownView === "tomorrow" && !cf ? gapPoints : []}
          forming={!!formingBar}
          overlay={
            !frame.intraday ? (
              panel ? (
                <PositionalPanel sym={sym.code} frame={frame} next={nextLive} labelOf={labelOf} watch={watch} onHide={() => setPanel(false)} />
              ) : (
                <button className="btn btn-sm" onClick={() => setPanel(true)}>
                  Show levels
                </button>
              )
            ) : null
          }
          height={460}
          ariaLabel={`${sym.name} ${frame.label} candles with price channels and the call-buy plan`}
        />
        <div className="legend" style={{ marginTop: 4, flexWrap: "wrap" }}>
          {shown.map((d) => (
            <span key={d.key}>
              <i style={{ background: d.color, height: 3, verticalAlign: 2 }} />
              {d.label} channel
            </span>
          ))}
          <span>
            <i style={{ background: "none", borderTop: "2px dashed var(--text-2)", borderRadius: 0, height: 0, verticalAlign: 3 }} />
            Middle line
          </span>
          {(planCtx || frameCtx) && (
            <span className="plan-lines-toggle">
              {planOnChart && <span className="muted small">Showing: {STRATEGIES.find((x) => x.id === strategy)?.label}</span>}
              <button className="chip plan-chip" aria-pressed={planOnChart} onClick={() => setPlanOnChart(!planOnChart)}>
                {planOnChart ? "Hide strategy levels" : "Show strategy levels"}
              </button>
            </span>
          )}
        </div>
        {brokenDrawn > 0 && <div className="muted small" style={{ marginTop: 6 }}>A channel you drew starts before this data — draw it again.</div>}
      </div>
      <div className="stack setups-side">
        {frame.intraday && (
          // Today's running session or tomorrow's plan, beside the chart.
          <div className="card">
            <div style={{ marginBottom: 12 }}>
              <div className="seg" role="tablist" aria-label="Call panel" style={{ display: "flex" }}>
                {(["today", "tomorrow"] as const).map((v) => (
                  <button key={v} role="tab" aria-selected={shownView === v} onClick={() => (setView(v), setSpreadAt(null))} style={{ flex: 1 }}>
                    {v === "today" ? (open ? "Today ▲ in trade" : "Today") : "Tomorrow"}
                  </button>
                ))}
              </div>
            </div>
            <div className={isNifty && !planCtx ? "call-grid" : undefined}>
            {shownView === "today" ? (
              cf && !open ? null : <PlanPanel
                today={sessionDone && today ? { ...today, open: null, blocked: null } : today}
                nextSession={sessionDone}
                ltp={ltp}
                ctx={ctx}
                openStrategy={open ? strategyOf(open.name, open.channel) : undefined}
                next={nextCalls.map((t) => ({ label: labelOf(t.channel), side: t.side, setup: SETUP_LABEL[t.setup], entry: t.entry, stop: t.stop, t1: t.t1, target: t.target, plan: t.plan, strategy: strategyOf(t.setup, t.channel) }))}
              />
            ) : cf ? null : tomorrow && stats ? (
              <ScenarioPanel
                day={tomorrow.day}
                scenarios={tomorrow.scenarios.map((sc) => ({
                  ...sc,
                  calls: (sc.kind === gapPick ? tomorrowCalls : sc.calls).map((t) => ({ ...t, strategy: strategyOf(t.setup, t.channel) })),
                }))}
                stats={stats}
                pick={gapPick}
                onPick={setGapPick}
                ctx={tomorrowCtx}
              />
            ) : (
              <div className="muted small">Not enough candles for tomorrow&apos;s plan.</div>
            )}
            {isNifty && !planCtx &&
              (shownView === "today"
                ? !sessionDone && ctx.lean && <SpreadPanel spread={spreadFor(ctx.lean.lean, ltp, last.day, last.time, vol, sized.lotSize)} flat={ctx.lean.lean === "flat"} lotSize={sized.lotSize} />
                : tomorrow && picked && tomorrowCtx.lean && (
                    <SpreadPanel spread={spreadFor(tomorrowCtx.lean.lean, picked.open, tomorrow.day, "09:15", vol, sized.lotSize)} flat={tomorrowCtx.lean.lean === "flat"} lotSize={sized.lotSize} />
                  ))}
            </div>
            {shownView === "today" && cfToday && (
              <ConfirmLine v={cfToday.v} trigger={cfToday.trigger} conf={cfToday.conf} blk={cfToday.blk} onEvent={(v) => setManual("event", v)} alertOn={cfArm && alerts.on} onAlert={armCf} />
            )}
            {shownView === "tomorrow" && !cf && cfTomorrow && <ConfirmLine v={cfTomorrow.v} trigger={cfTomorrow.trigger} conf={cfTomorrow.conf} blk={cfTomorrow.blk} />}
          </div>
        )}
        {planCtx && (
          <LevelsPlan
            title={shownView === "tomorrow" ? "Tomorrow · levels and strategy" : sessionDone ? "Today · levels and strategy (session closed)" : "Today · levels and strategy (live)"}
            read={readRow}
            levels={keyLevels}
            ctx={planCtx}
            live={live}
            strategy={strategy}
            onStrategy={setStrategy}
            onChart={planOnChart}
            onToggleChart={setPlanOnChart}
            onAt={(k) => setSpreadAt(keyLevels.find((l) => l.n === k)?.price ?? null)}
            gap={
              shownView === "tomorrow" && stats
                ? {
                    options: [
                      { kind: "up", label: "Gap up", sub: `+${(stats.up.typical * 100).toFixed(2)}%` },
                      { kind: "flat", label: "Flat", sub: "±0.2%" },
                      { kind: "down", label: "Gap down", sub: `−${Math.abs(stats.down.typical * 100).toFixed(2)}%` },
                    ],
                    pick: gapPick,
                    onPick: (k) => setGapPick(k as GapKind),
                  }
                : undefined
            }
          />
        )}
        {cf && shownView === "today" && <TriggerList rows={trigRows} />}
        {!cf && frame.intraday && shownView === "today" && !sessionDone && checks.length > 0 && (
          <SetupChecklist
            title={`For ${cand?.side === "up" ? "Buy CE" : "Buy PE"} at ${fmt(cand?.entry ?? 0)}`}
            items={checks}
            onManual={setManual}
            alertsOn={alerts.on}
            onArm={alerts.toggle}
          />
        )}
        <FundsSizing
          funds={funds ?? trader.capital}
          fromKite={funds != null}
          usedToday={null}
          riskPerLot={riskPerLot}
          maxLots={trader.maxLots}
          stopPts={cand ? Math.abs(cand.entry - cand.stop) : null}
          lotSize={isNifty ? trader.lotSize : sized.lotSize || trader.lotSize}
          dailyLoss={trader.dailyLoss}
        />
      </div>
    </div>
  );
}

/** Which chart: the Nifty 50 index or one of its stocks, and the candle size. */
function ChartPicker({ symbol, tf, onChange, bare }: { symbol: string; tf: FrameId; onChange: (v: { symbol: string; tf: FrameId }) => void; bare?: boolean }) {
  return (
    <div className={bare ? undefined : "card"} style={bare ? { marginBottom: 12 } : { padding: "10px 14px" }}>
      <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
        <select value={symbol} onChange={(e) => onChange({ symbol: e.target.value, tf })} aria-label="Chart" style={{ minWidth: 200, flex: "1 1 200px" }}>
          <optgroup label="Index">
            <option value={NIFTY.code}>NIFTY 50 (index)</option>
          </optgroup>
          <optgroup label="Nifty 50 stocks">
            {NIFTY50_STOCKS.map((x) => (
              <option key={x.code} value={x.code}>
                {x.code} · {x.name}
              </option>
            ))}
          </optgroup>
        </select>
        <Info label="About charts and timeframes">
          Pick the Nifty 50 index or any of its 50 stocks (the list is as of late 2025; the index changes twice a year), and the candle size.
          5-min and 15-min charts have about 60 sessions of history, 1-hour about 2 years, daily and weekly from the 1990s. On 5-min to 1-hour
          charts trades are closed the same day; on daily and weekly ones a trade is held up to 5 days or 4 weeks, and calls aren&apos;t sized
          because their premium decays over that time.
        </Info>
        <div className="seg tf-seg" role="tablist" aria-label="Candle size">
          {FRAME_IDS.map((id) => (
            <button key={id} role="tab" aria-selected={tf === id} onClick={() => onChange({ symbol, tf: id })}>
              {TF_LABEL[id]}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

const panelBox: React.CSSProperties = {
  background: "color-mix(in srgb, var(--surface) 92%, transparent)",
  border: "1px solid var(--border)",
  borderRadius: 8,
  padding: "8px 10px",
  fontSize: 12,
  lineHeight: 1.45,
  boxShadow: "0 1px 3px rgba(0,0,0,.12)",
};

/** Daily and weekly charts: the next likely long trade in price terms (no option sizing). */
function PositionalPanel({
  sym,
  frame,
  next,
  labelOf,
  watch,
  onHide,
}: {
  sym: string;
  frame: Frame;
  next: ScenarioTrade | null;
  labelOf: (k: string) => string;
  watch: { channel: string; text: string }[];
  onHide: () => void;
}) {
  return (
    <div style={panelBox}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
        <div style={{ fontWeight: 700, fontSize: 13 }}>
          {sym} · {frame.label} · next long setup
        </div>
        <button onClick={onHide} aria-label="Hide levels" style={{ background: "none", border: 0, color: "var(--text-2)", cursor: "pointer", fontSize: 14, lineHeight: 1 }}>
          ×
        </button>
      </div>
      {next ? (
        <>
          <div>
            <strong>{labelOf(next.channel)}</strong> {SETUP_LABEL[next.setup].toLowerCase()} — {next.trigger.replace(/^A green \S+ candle/, "a green candle")}
          </div>
          <div>
            Buy ≈ {px(next.entry)} · <span className="neg">SL {px(next.stop)}</span> · <span className="pos">Target {px(next.target)}</span> · else exit after{" "}
            {frame.maxHold} candles
          </div>
          <div className="muted">
            Risk {px(next.risk, next.entry)} for {px(next.reward, next.entry)} ({(next.reward / next.risk).toFixed(1)}× on paper)
            {next.record && next.record.trades > 0 && ` · tested: ${next.record.trades} trades, ${Math.round((next.record.wins / next.record.trades) * 100)}% gained`}
          </div>
        </>
      ) : (
        <div>
          <strong>No setup with R:R above 1:1 from here.</strong>
          {watch[0] && (
            <div className="muted">
              Watch: {labelOf(watch[0].channel)} — {watch[0].text}
            </div>
          )}
        </div>
      )}
      <div className="muted" style={{ marginTop: 4, fontSize: 11 }}>
        Price levels only · rules, not advice
      </div>
    </div>
  );
}
