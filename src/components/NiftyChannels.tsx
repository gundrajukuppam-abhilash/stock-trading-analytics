"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { withTick } from "@/lib/stream";
import { marketOpen } from "@/lib/market-hours";
import { fmtDate, pct } from "@/lib/format";
import {
  backtest,
  type Bar15,
  BROAD_CANDLES,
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
import { AlertButton, useAlerts } from "./alerts";
import { dayLean, type HigherFrame, type LeanRead, leanSide } from "@/lib/day-lean";
import { impliedVol, monthlyExpiry, nextExpiry, NIFTY_OPTIONS, type OptionSpec, planCall, stockStrikeStep, yearsTo } from "@/lib/nifty-options";
import { bothCalls, type GapKind, gapStats, nextSession, type ScenarioTrade, tomorrowPlan } from "@/lib/nifty-scenarios";
import { NIFTY, NIFTY50_STOCKS, symbolOf } from "@/lib/symbols";
import { type PanelCtx, PlanPanel, ScenarioPanel, TradeSettingsBar, useTraderSettings } from "./CallPlanCard";
import CandleChart, { type ChannelDraw } from "./CandleChart";
import Info from "./Info";

type AutoKey = "rising" | "falling" | "intraday";
type AutoSet = Record<AutoKey, { label: string; color: string; about: string; find: ChannelFinder }>;
const AUTO_KEYS: AutoKey[] = ["rising", "falling", "intraday"];

/** The three rule-drawn channels for a timeframe. */
function autoFor(f: Frame): AutoSet {
  const span = f.id === "15m" ? "20 sessions" : `${BROAD_CANDLES} candles`;
  return {
    rising: { label: "Rising", color: "var(--series-1)", about: `the unbroken line touched by the most swing lows (10 candles each side) in the last ${span}`, find: (b, n) => risingChannel(b, n, f) },
    falling: { label: "Falling", color: "var(--series-3)", about: `the unbroken line touched by the most swing highs in the last ${span}`, find: (b, n) => fallingChannel(b, n, f) },
    intraday: f.intraday
      ? { label: "Intraday", color: "var(--series-4)", about: "through 2-candle swings since yesterday's open, anchored today", find: (b, n) => intradayChannel(b, n, f) }
      : { label: "Short", color: "var(--series-4)", about: `through 2-candle swings in the last ${SHORT_LOOKBACK} candles, anchored in the last ${SHORT_LOOKBACK / 2}`, find: (b, n) => intradayChannel(b, n, f) },
  };
}

const TF_LABEL: Record<FrameId, string> = { "5m": "5 min", "15m": "15 min", "1h": "1 hour", "1d": "Daily", "1wk": "Weekly" };
/** How much is shown: sessions on intraday charts, candles on daily and weekly ones. */
const SPANS: Record<FrameId, number[]> = { "5m": [1, 2, 3, 5, 10], "15m": [3, 5, 10, 15, 20], "1h": [5, 10, 20, 40, 60], "1d": [60, 120, 250, 500], "1wk": [52, 104, 260, 520] };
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
const OLD_STORE = "tl_nifty_channel";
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

function loadDrawn(key: string): ManualChannel[] {
  try {
    const list = localStorage.getItem(key);
    if (list) return JSON.parse(list);
    const one = key === STORE ? localStorage.getItem(OLD_STORE) : null;
    return one ? [JSON.parse(one)] : [];
  } catch {
    return [];
  }
}

function loadJson<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem(key);
    return v ? { ...fallback, ...JSON.parse(v) } : fallback;
  } catch {
    return fallback;
  }
}

const TAP_HINT = ["Tap the first point of one line", "Tap a second point on the same line", "Tap the opposite line to set the width"];

export default function NiftyChannels() {
  const [pickSym, setPickSym] = useState<{ symbol: string; tf: FrameId }>({ symbol: NIFTY.code, tf: "15m" });
  const { symbol, tf } = pickSym;
  const sym = symbolOf(symbol) ?? NIFTY;
  const isNifty = sym.code === NIFTY.code;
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
  const [now, setNow] = useState(nowSec());
  const [sessions, setSessions] = useState(10);
  const [show, setShow] = useState<Record<string, boolean>>({ rising: true, falling: true, intraday: true, drawn: true });
  const [drawn, setDrawn] = useState<ManualChannel[]>([]);
  const [taps, setTaps] = useState<{ i: number; price: number }[] | null>(null);
  const [typing, setTyping] = useState(false);
  const [trader, setTrader] = useTraderSettings();
  const [panel, setPanel] = useState(true);
  const [gapPick, setGapPick] = useState<GapKind>("flat");
  /** Which call panel shows: today's running session or tomorrow's plan (default: today while trading, tomorrow after the close). */
  const [view, setView] = useState<"today" | "tomorrow" | null>(null);

  const phone = () => window.matchMedia("(max-width: 600px)").matches;
  useEffect(() => {
    const saved = loadJson(PICK_STORE, { symbol: NIFTY.code, tf: "15m" as FrameId });
    const ok = symbolOf(saved.symbol) && FRAME_IDS.includes(saved.tf) ? saved : { symbol: NIFTY.code, tf: "15m" as FrameId };
    setPickSym(ok);
    setLotSizes(loadJson<Record<string, number>>(LOT_STORE, {}));
  }, []);
  // A new chart: its own span, drawn channels and live premium.
  useEffect(() => {
    setSessions(DEFAULT_SPAN[tf][phone() ? 1 : 0]);
    setDrawn(loadDrawn(storeKey(symbol, tf)));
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
  const priced = liveIv ? `Kite prices (IV ${liveIv.toFixed(1)}%)` : "estimates";
  // CE or PE: the side the Algo strategy's price-action bias favours for each session.
  // The day's lean (positive → CE, negative → PE, flat → either) from the 1-hour, daily and weekly channels.
  const [higher, setHigher] = useState<HigherFrame[] | null>(null);
  useEffect(() => {
    let live = true;
    setHigher(null);
    if (!frameOf(tf).intraday) return;
    Promise.all(
      (["1h", "1d", "1wk"] as FrameId[]).map((htf) =>
        fetch(`/api/market/candles?symbol=${encodeURIComponent(symbol)}&tf=${htf}`)
          .then((r) => (r.ok ? r.json() : null))
          .then((j) => (j?.bars?.length ? { tf: htf, bars: j.bars as Bar15[], frame: frameOf(htf, scaleFor(j.bars)) } : null))
          .catch(() => null),
      ),
    ).then((list) => live && setHigher(list.filter((x): x is HigherFrame => x !== null)));
    return () => {
      live = false;
    };
  }, [symbol, tf]);
  const leanOf = useMemo(() => {
    if (!higher?.length) return null;
    const cache = new Map<string, LeanRead>();
    return (day: string) => cache.get(day) ?? cache.set(day, dayLean(higher, day)).get(day)!;
  }, [higher]);
  // CE or PE: the side the higher-timeframe channels favour for each session (before they load: the Algo bias).
  const trend = useMemo(() => (leanOf ? (day: string) => leanSide(leanOf(day).lean) : bars ? trendSide(bars) : null), [leanOf, bars]);
  const changeSettings = (v: typeof trader) => {
    if (isNifty) return setTrader(v);
    const lots = { ...lotSizes, [symbol]: v.lotSize };
    setLotSizes(lots);
    localStorage.setItem(LOT_STORE, JSON.stringify(lots));
    setTrader({ ...v, lotSize: trader.lotSize });
  };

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
  const when = (b: Bar15) => (frame.intraday ? `${fmtDate(b.day)} ${b.time}` : frame.id === "1wk" ? `week of ${fmtDate(b.day)}` : fmtDate(b.day));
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
  const TF_NAME: Record<string, string> = { "1h": "1-hour", "1d": "daily", "1wk": "weekly" };
  /** One line: the setup and its channel, then the higher-timeframe channels that point the call's way. */
  const whyOf = (side: "up" | "down", name: SetupName, channel: string, day: string) => {
    const setup = channel === LEVELS_KEY ? SETUP_LABEL[name] : `${SETUP_LABEL[name]} on the ${labelOf(channel)} channel`;
    const l = leanOf?.(day);
    if (!l) return setup;
    const dir = side === "up" ? 1 : -1;
    const agree = l.votes.filter((v) => v.vote === dir).map((v) => `${TF_NAME[v.tf] ?? v.tf} ${v.channel}`);
    const score = `${l.score > 0 ? "+" : l.score < 0 ? "−" : ""}${Math.abs(l.score)}`;
    return `${setup} · day ${l.lean} (${score})${agree.length ? `: ${agree.join(", ")} ${side === "up" ? "up" : "down"}` : ""}`;
  };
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
  const rightOf = (t: { side: "up" | "down" }) => (t.side === "up" ? "CE" : "PE");
  const tomorrowLines = (picked?.calls ?? []).flatMap((t) => tradeLines(t, nextX, `t${t.side}`, `Buy ${rightOf(t)}`));
  const side = trend?.(last.day) ?? null;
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
  const previewPlan = opt ? planCall(sized, ltp, last.day, last.time, vol, 40 * frame.scale, 80 * frame.scale, opt, side === "down" ? "PE" : "CE") : null;
  const previewRight = "CE/PE";
  const preview = previewPlan
    ? `If one triggers: ${Math.min(sized.maxLots, Math.floor(sized.capital / (previewPlan.premium * sized.lotSize)))} × ${previewPlan.strike} ${previewRight} (${fmtDate(previewPlan.expiry).replace(/ \d{2,4}$/, "")}) at ≈ ₹${previewPlan.premium.toFixed(0)}`
    : null;
  // Project to the end of the current session, or through the whole next one once today is over; daily and weekly: two holds ahead.
  const future = frame.intraday ? Math.max(1, (sessionDone ? frame.perDay : candlesLeft(frame, last.time)) - (formingBar ? 1 : 0)) : 2 * frame.maxHold;
  const shown = items.filter((it) => (it.auto ? show[it.key] : show.drawn));
  const draws: ChannelDraw[] = shown.map(({ key, label, color, ch }) => ({ key, label, color, i0: ch.i0 - start, at: ch.at - start, m: ch.m, low: ch.low, up: ch.up }));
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
  const isOpen = marketOpen();
  const asOf = updated ? new Date(updated + 19800 * 1000).toISOString().slice(11, 19) : null;

  return (
    <div className="stack">
      <div className="card">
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
          lines={shownView === "tomorrow" ? tomorrowLines : planLines}
          points={shownView === "tomorrow" ? gapPoints : []}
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
        {frame.intraday && (
          // Today's running session or tomorrow's plan, under the chart.
          <div style={{ marginTop: 10, maxWidth: 460 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 6 }}>
              <div className="seg" role="tablist" aria-label="Call panel" style={{ display: "inline-flex" }}>
                {(["today", "tomorrow"] as const).map((v) => (
                  <button key={v} role="tab" aria-selected={shownView === v} onClick={() => setView(v)} style={{ padding: "3px 12px" }}>
                    {v === "today" ? (open ? "Today ▲ in trade" : "Today") : "Tomorrow"}
                  </button>
                ))}
              </div>
            </div>
            {shownView === "today" ? (
              <PlanPanel today={sessionDone && today ? { ...today, open: null, blocked: null } : today} dayLabel={sessionDone ? fmtDate(last.day).replace(/ \d{2,4}$/, "") : "Today"} nextSession={sessionDone} ltp={ltp} forming={formingBar?.time ?? null} labelOf={labelOf} watch={watch} preview={preview} ctx={ctx} priced={priced} openGrade={open ? gradeAt(open.side, open.name, open.entryIndex, open.entry) : null} openWhy={open ? whyOf(open.side, open.name, open.channel, last.day) : undefined} next={nextCalls.map((t) => ({ label: labelOf(t.channel), side: t.side, setup: SETUP_LABEL[t.setup], entry: t.entry, stop: t.stop, t1: t.t1, target: t.target, plan: t.plan, grade: gradeAt(t.side, t.setup, n - 1, t.entry), why: whyOf(t.side, t.setup, t.channel, last.day) }))} />
            ) : tomorrow && stats ? (
              <ScenarioPanel
                day={tomorrow.day}
                scenarios={tomorrow.scenarios.map((sc) => ({
                  ...sc,
                  calls: sc.calls.map((t) => ({ ...t, why: whyOf(t.side, t.setup, t.channel, tomorrow.day), grade: bias ? gradeCall({ side: t.side, ...trendFor(tomorrow.day, t.side), price: t.entry, avg: null, volRank, record: scores?.find((x) => x.name === t.setup) ?? null }) : null })),
                }))}
                stats={stats}
                pick={gapPick}
                onPick={setGapPick}
                lastDay={today ? { label: fmtDate(today.day).replace(/ \d{2,4}$/, ""), trades: today.trades.length, net: today.trades.reduce((a, t) => a + (t.rupees ?? 0), 0) } : null}
                ctx={tomorrowCtx}
                priced={priced}
              />
            ) : (
              <div className="muted small">Not enough candles for tomorrow&apos;s plan.</div>
            )}
          </div>
        )}
        <div className="legend" style={{ marginTop: 6, flexWrap: "wrap" }}>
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
          <span>
            <i style={{ background: "var(--grid)" }} />
            Projected
          </span>
          {frame.intraday && <span>▲ CE · ▼ PE · ✓ ✗ exit</span>}
          <span>
            Buy / SL / Target lines
            <Info label="About the Buy, SL and Target lines">
              <strong>Buy</strong> is where a setup triggers (a candle close). <strong>SL</strong> (stop loss) is where the trade is wrong — exit
              there, no exceptions. <strong>T1</strong> is the nearest channel line at least 1× the risk away: book half there and move SL to cost. <strong>T2</strong> is the setup&apos;s own channel line, no more than half a typical day&apos;s range (10-day average high–low) from entry. P&amp;L is the option premium change on your lots, after Zerodha charges. &quot;If hit&quot; lines are the next likely trade from the current
              price; they only count once a candle closes through the Buy level.
              {opt && " The ₹ figures are the option premium at each level: from Kite's live prices when you're logged in to Zerodha, otherwise estimated from India VIX."}
            </Info>
          </span>
        </div>
        <details className="chart-settings">
          <summary>Chart settings</summary>
          <div className="filters" style={{ margin: "8px 0" }}>
            <select value={sessions} onChange={(e) => setSessions(Number(e.target.value))} aria-label="Sessions shown">
              {SPANS[tf].map((x) => (
                <option key={x} value={x}>
                  {x} {frame.intraday ? (x === 1 ? "session" : "sessions") : frame.id === "1wk" ? "weeks" : "days"}
                </option>
              ))}
            </select>
            {AUTO_KEYS.map((k) => (
              <label key={k} className="check small">
                <input type="checkbox" checked={show[k]} onChange={(e) => setShow({ ...show, [k]: e.target.checked })} />{" "}
                <span style={{ color: AUTO[k].color }}>━</span> {AUTO[k].label}
              </label>
            ))}
            {drawn.length > 0 && (
              <label className="check small">
                <input type="checkbox" checked={show.drawn} onChange={(e) => setShow({ ...show, drawn: e.target.checked })} />{" "}
                <span style={{ color: "var(--series-2)" }}>━</span> Yours
              </label>
            )}
          </div>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
            <button className="btn btn-sm" onClick={() => (setTaps([]), setTyping(false), window.scrollTo({ top: 0, behavior: "smooth" }))}>
              ✎ Draw a channel
            </button>
            <button className="btn btn-sm" onClick={() => setTyping(!typing)}>
              Type exact points
            </button>
            {frame.intraday && <AlertButton {...alerts} />}
            {drawn.map((d, j) => (
              <span key={j} className="badge" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                <span style={{ color: "var(--series-2)" }}>━</span>
                {drawn.length > 1 ? `Yours ${j + 1}` : "Yours"}: {d.line} line {fmt(d.p1)} → {fmt(d.p2)}, width {fmt(d.width)}
                <button className="btn btn-sm" style={{ padding: "0 6px", height: 20 }} aria-label={`Delete channel ${j + 1}`} onClick={() => saveDrawn(drawn.filter((_, q) => q !== j))}>
                  ✕
                </button>
              </span>
            ))}
          </div>
          {typing && !taps && <ManualForm bars={bars} frame={frame} onSave={(v) => (saveDrawn([...drawn, v]), setTyping(false))} />}
          <TradeSettingsBar
            s={sized}
            onChange={changeSettings}
            strikeLabel={open?.plan ? `(${open.plan.strike} ${open.plan.right} you hold)` : previewPlan ? `(${previewPlan.strike} ${previewRight})` : ""}
            estimate={previewPlan && !trader.premiumOverride ? previewPlan.premium : null}
            lotLabel={isNifty ? "Nifty lot size (check NSE's current one)" : `${sym.code} lot size (check NSE's current one)`}
            note={
              !frame.intraday
                ? "Calls are sized for intraday trades only — on daily and weekly holds an option loses value to time decay, so this chart shows price levels."
                : !isNifty && !sized.lotSize
                  ? `Set ${sym.code}'s lot size under Edit limits to size calls (stock options are monthly).`
                  : undefined
            }
          />
        </details>
        {brokenDrawn > 0 && <div className="muted small" style={{ marginTop: 6 }}>A channel you drew starts before this data — draw it again.</div>}
        {frame.intraday && scores && <Scorecard scores={scores} sessions={days.length - 1} />}
      </div>
    </div>
  );
}

/** Per-setup record over the loaded sessions, collapsed by default. */
function Scorecard({ scores, sessions }: { scores: SetupScore[]; sessions: number }) {
  const rs = (v: number) => `${v < 0 ? "−" : ""}₹${Math.round(Math.abs(v)).toLocaleString("en-IN")}`;
  return (
    <details style={{ marginTop: 8 }}>
      <summary className="small muted" style={{ cursor: "pointer" }}>
        Setup scorecard · last {sessions} sessions
        <Info label="About the scorecard">
          Every loaded session replayed with the live rules (one trade at a time, your limits, the same filters), scored on the option&apos;s
          premium change after Zerodha charges. Expectancy is the average ₹ per trade. A setup with 5+ trades and expectancy at or below zero
          lowers a call&apos;s grade. Past results don&apos;t promise future ones.
        </Info>
      </summary>
      {scores.length === 0 ? (
        <div className="muted small">No trades in the loaded sessions.</div>
      ) : (
        <div className="table-wrap">
          <table className="small">
            <thead>
              <tr>
                <th>Setup</th>
                <th className="num">Trades</th>
                <th className="num">Win %</th>
                <th className="num">Avg win</th>
                <th className="num">Avg loss</th>
                <th className="num">Per trade</th>
              </tr>
            </thead>
            <tbody>
              {scores.map((x) => (
                <tr key={x.name}>
                  <td>{SETUP_LABEL[x.name]}</td>
                  <td className="num">{x.trades}</td>
                  <td className="num">{Math.round((x.wins / x.trades) * 100)}%</td>
                  <td className="num pos">{x.wins ? rs(x.avgWin) : "—"}</td>
                  <td className="num neg">{x.trades > x.wins ? rs(x.avgLoss) : "—"}</td>
                  <td className={`num ${x.expectancy > 0 ? "pos" : "neg"}`}>
                    <strong>{rs(x.expectancy)}</strong>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </details>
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

function ManualForm({ bars, frame, onSave }: { bars: Bar15[]; frame: Frame; onSave: (v: ManualChannel) => void }) {
  const value: ManualChannel | null = null as ManualChannel | null;
  const days = [...new Set(bars.map((b) => b.day))].reverse();
  const times = [...new Set(bars.map((b) => b.time))].sort();
  const find = (t: number | undefined) => bars.find((b) => b.t === t);
  const [line, setLine] = useState<"bottom" | "top">(value?.line ?? "bottom");
  const [d1, setD1] = useState(find(value?.t1)?.day ?? days[Math.min(9, days.length - 1)]);
  const [h1, setH1] = useState(find(value?.t1)?.time ?? frame.first);
  const [p1, setP1] = useState(value ? String(value.p1) : "");
  const [d2, setD2] = useState(find(value?.t2)?.day ?? days[Math.min(2, days.length - 1)]);
  const [h2, setH2] = useState(find(value?.t2)?.time ?? frame.last);
  const [p2, setP2] = useState(value ? String(value.p2) : "");
  const [width, setWidth] = useState(value ? String(value.width) : "");
  const [err, setErr] = useState<string | null>(null);

  const save = () => {
    const b1 = bars.find((b) => b.day === d1 && b.time === h1);
    const b2 = bars.find((b) => b.day === d2 && b.time === h2);
    const v = { line, t1: b1?.t ?? 0, p1: Number(p1), t2: b2?.t ?? 0, p2: Number(p2), width: Number(width) };
    if (!b1 || !b2) return setErr("There's no candle at one of those times.");
    if (b1.t === b2.t) return setErr("Pick two different candles.");
    if (!(v.p1 > 0 && v.p2 > 0 && v.width > 0)) return setErr("Enter both prices and the width in points.");
    setErr(null);
    onSave(v);
  };
  const point = (label: string, d: string, setD: (s: string) => void, h: string, setH: (s: string) => void, p: string, setP: (s: string) => void) => (
    <label className="field">
      <span className="label">{label}</span>
      <span className="control">
        <select value={d} onChange={(e) => setD(e.target.value)} aria-label={`${label} day`}>
          {days.map((x) => (
            <option key={x} value={x}>
              {fmtDate(x)}
            </option>
          ))}
        </select>
        {frame.intraday && (
          <select value={h} onChange={(e) => setH(e.target.value)} aria-label={`${label} time`}>
            {times.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        )}
        <input inputMode="decimal" placeholder="Price" value={p} onChange={(e) => setP(e.target.value)} style={{ width: 90 }} aria-label={`${label} price`} />
      </span>
    </label>
  );
  return (
    <div className="card" style={{ background: "var(--surface-2)", margin: "8px 0 12px" }}>
      <div className="small" style={{ marginBottom: 8 }}>
        Put two points on one line of your channel ({frame.intraday ? `${frame.label} candle start times` : "candle dates"}), then its width. It&apos;s saved in
        this browser only, for this chart.
      </div>
      <div className="form-grid">
        <label className="field">
          <span className="label">The points are on the</span>
          <span className="control">
            <select value={line} onChange={(e) => setLine(e.target.value as "bottom" | "top")}>
              <option value="bottom">Bottom line</option>
              <option value="top">Top line</option>
            </select>
          </span>
        </label>
        {point("Point 1", d1, setD1, h1, setH1, p1, setP1)}
        {point("Point 2", d2, setD2, h2, setH2, p2, setP2)}
        <label className="field">
          <span className="label">Width (price)</span>
          <span className="control">
            <input inputMode="decimal" value={width} onChange={(e) => setWidth(e.target.value)} placeholder={`e.g. ${px(575 * frame.scale, bars[bars.length - 1].close)}`} />
          </span>
        </label>
      </div>
      {err && <div className="neg small" style={{ marginTop: 6 }}>{err}</div>}
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <button className="btn btn-sm btn-primary" onClick={save}>
          Save channel
        </button>
      </div>
    </div>
  );
}
