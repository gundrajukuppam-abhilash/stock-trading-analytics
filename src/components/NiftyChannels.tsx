"use client";

import { useEffect, useMemo, useState } from "react";
import { fmtDate } from "@/lib/format";
import {
  type Bar15,
  backtest,
  type Channel,
  channelFromTaps,
  type ChannelFinder,
  completed,
  fallingChannel,
  intradayChannel,
  istParts,
  lineAt,
  manualChannel,
  type ManualChannel,
  PER_DAY,
  position,
  readSignals,
  risingChannel,
  SETUP_LABEL,
  type SetupRecord,
  triggers,
} from "@/lib/nifty-channels";
import { type ChannelSource, LONG_SETUPS, playSessions } from "@/lib/nifty-plan";
import { planCall } from "@/lib/nifty-options";
import { bestLongTrade, type GapKind, gapStats, tomorrowPlan } from "@/lib/nifty-scenarios";
import { PlanPanel, ScenarioPanel, TradeSettingsBar, useTraderSettings } from "./CallPlanCard";
import CandleChart, { type ChannelDraw } from "./CandleChart";

type AutoKey = "rising" | "falling" | "intraday";
const AUTO: Record<AutoKey, { label: string; color: string; about: string; find: ChannelFinder }> = {
  rising: { label: "Rising", color: "var(--series-1)", about: "the unbroken line touched by the most swing lows (10 candles each side) in the last 20 sessions", find: risingChannel },
  falling: { label: "Falling", color: "var(--series-3)", about: "the unbroken line touched by the most swing highs in the last 20 sessions", find: fallingChannel },
  intraday: { label: "Intraday", color: "var(--series-4)", about: "through 2-candle swings since yesterday's open, anchored today", find: intradayChannel },
};
const AUTO_KEYS = Object.keys(AUTO) as AutoKey[];

/** One channel shown on the page: drawn by rule, or by you. */
export interface Item {
  key: string;
  label: string;
  color: string;
  ch: Channel;
  auto: boolean;
}

const SESSIONS = [3, 5, 10, 15, 20];
const STORE = "tl_nifty_channels";
const OLD_STORE = "tl_nifty_channel";
const REFRESH_MS = 60 * 1000;

const fmt = (n: number) => Math.round(n).toLocaleString("en-IN");
const signed = (n: number) => `${n >= 0 ? "+" : "−"}${Math.abs(Math.round(n)).toLocaleString("en-IN")}`;
const nowSec = () => Math.floor(Date.now() / 1000);

function marketOpen(): boolean {
  const ist = new Date(Date.now() + 19800 * 1000);
  const d = ist.getUTCDay();
  const hm = ist.toISOString().slice(11, 16);
  return d >= 1 && d <= 5 && hm >= "09:15" && hm <= "15:30";
}

function loadDrawn(): ManualChannel[] {
  try {
    const list = localStorage.getItem(STORE);
    if (list) return JSON.parse(list);
    const one = localStorage.getItem(OLD_STORE);
    return one ? [JSON.parse(one)] : [];
  } catch {
    return [];
  }
}

const TAP_HINT = ["Tap the first point of one line", "Tap a second point on the same line", "Tap the opposite line to set the width"];

export default function NiftyChannels() {
  const [raw, setRaw] = useState<Bar15[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [vix, setVix] = useState<number | null>(null);
  const [now, setNow] = useState(nowSec());
  const [sessions, setSessions] = useState(10);
  const [show, setShow] = useState<Record<string, boolean>>({ rising: true, falling: true, intraday: true, drawn: true });
  const [drawn, setDrawn] = useState<ManualChannel[]>([]);
  const [taps, setTaps] = useState<{ i: number; price: number }[] | null>(null);
  const [typing, setTyping] = useState(false);
  const [trader, setTrader] = useTraderSettings();
  const [panel, setPanel] = useState(true);
  const [gapPick, setGapPick] = useState<GapKind>("flat");

  useEffect(() => {
    if (window.matchMedia("(max-width: 600px)").matches) setSessions(5);
    setDrawn(loadDrawn());
  }, []);

  const saveDrawn = (list: ManualChannel[]) => {
    setDrawn(list);
    localStorage.setItem(STORE, JSON.stringify(list));
    localStorage.removeItem(OLD_STORE);
  };

  useEffect(() => {
    let live = true;
    const load = () =>
      fetch("/api/nifty/intraday")
        .then(async (res) => {
          const json = await res.json();
          if (!res.ok) throw new Error(json.error ?? "Could not load 15-minute prices");
          if (live) {
            setRaw(json.bars);
            setVix(json.vix ?? null);
            setNow(nowSec());
            setError(null);
          }
        })
        .catch((e) => live && setError(e instanceof Error ? e.message : "Could not load 15-minute prices"));
    load();
    // While the market is open, fetch every minute, and re-check which candles have closed every 15 seconds.
    const id = setInterval(() => marketOpen() && load(), REFRESH_MS);
    const tick = setInterval(() => marketOpen() && setNow(nowSec()), 15 * 1000);
    return () => {
      live = false;
      clearInterval(id);
      clearInterval(tick);
    };
  }, []);

  const bars = useMemo(() => (raw ? completed(raw, now) : null), [raw, now]);

  const auto = useMemo(() => {
    if (!bars || bars.length < 2 * PER_DAY) return null;
    return Object.fromEntries(AUTO_KEYS.map((k) => [k, AUTO[k].find(bars, bars.length)])) as Record<AutoKey, Channel | null>;
  }, [bars]);

  const items: Item[] = useMemo(() => {
    if (!bars || !auto) return [];
    const out: Item[] = AUTO_KEYS.filter((k) => auto[k]).map((k) => ({ key: k, label: AUTO[k].label, color: AUTO[k].color, ch: auto[k]!, auto: true }));
    drawn.forEach((d, j) => {
      const ch = manualChannel(bars, d);
      if (ch) out.push({ key: `drawn${j}`, label: drawn.length > 1 ? `Yours ${j + 1}` : "Yours", color: "var(--series-2)", ch, auto: false });
    });
    return out;
  }, [bars, auto, drawn]);

  // Replays the visible sessions the way the trade panel runs live: one call at a time, your limits applied.
  const sources: ChannelSource[] = useMemo(
    () => [
      ...AUTO_KEYS.map((k) => ({ key: k, label: AUTO[k].label, find: AUTO[k].find })),
      ...drawn.map((d, j) => ({ key: `drawn${j}`, label: drawn.length > 1 ? `Yours ${j + 1}` : "Yours", find: (b: Bar15[], n: number) => manualChannel(b, d, n) })),
    ],
    [drawn],
  );
  const plays = useMemo(() => {
    if (!bars || bars.length < 2 * PER_DAY) return [];
    const days = [...new Set(bars.map((b) => b.day))];
    const from = bars.findIndex((b) => b.day === days[Math.max(0, days.length - sessions)]);
    return playSessions(bars, from, bars.length - 1, sources, trader, vix);
  }, [bars, sources, trader, vix, sessions]);

  // The walk-forward test redraws each channel at every candle, so run it after the page has painted.
  const [records, setRecords] = useState<Partial<Record<AutoKey, SetupRecord[]>> | null>(null);
  useEffect(() => {
    if (!bars) return;
    const id = setTimeout(() => setRecords(Object.fromEntries(AUTO_KEYS.map((k) => [k, backtest(bars, AUTO[k].find).records]))), 50);
    return () => clearTimeout(id);
  }, [bars]);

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
  if (!bars || !auto) return <div className="empty">Loading 15-minute Nifty candles…</div>;

  const n = bars.length;
  const last = bars[n - 1];
  const days = [...new Set(bars.map((b) => b.day))];
  const firstDay = days[Math.max(0, days.length - sessions)];
  const start = bars.findIndex((b) => b.day === firstDay);
  const sessionDone = last.time === "15:15";
  const formingBar = raw && raw.length > n && raw[raw.length - 1].day === last.day ? raw[raw.length - 1] : null;
  const visible = formingBar ? [...bars.slice(start), formingBar] : bars.slice(start);
  const ltp = formingBar?.close ?? last.close;
  const labelOf = (k: string) => items.find((it) => it.key === k)?.label ?? sources.find((x) => x.key === k)?.label ?? k;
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
        label: t.name === "MIDDLE BREAK UP" ? "MB" : "BR",
      })),
  );
  const open = today?.open ?? null;
  // After the close: tomorrow's plan for a gap-up, flat or gap-down open, drawn in the projected area.
  const stats = sessionDone ? gapStats(bars) : null;
  const tomorrow = stats ? tomorrowPlan(bars, items.map(({ key, label, ch }) => ({ key, label, ch })), stats, trader, vix, records) : null;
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
  const best = picked?.best ?? null;
  // Buy / SL / Target lines, each labelled with the call's premium at that level.
  const ce = (v: number | undefined) => (v === undefined ? "" : ` · CE ₹${v.toFixed(0)}`);
  const tradeLines = (
    t: { entry: number; stop: number; target: number; plan: { premium: number; premiumStop: number; premiumTarget: number } | null },
    from: number,
    tag: string,
    buy: string,
  ) => [
    { key: `${tag}t`, from, price: t.target, label: `Target ${fmt(t.target)}${ce(t.plan?.premiumTarget)}`, color: "var(--profit)", dash: true },
    { key: `${tag}e`, from, price: t.entry, label: `${buy} ${fmt(t.entry)}${ce(t.plan?.premium)}`, color: "var(--accent)" },
    { key: `${tag}s`, from, price: t.stop, label: `SL ${fmt(t.stop)}${ce(t.plan?.premiumStop)}`, color: "var(--loss)", dash: true },
  ];
  const tomorrowLines = best ? tradeLines(best, nextX, "t", "Buy above") : [];
  // Live, while waiting: the next likely trade from the current price, drawn as "if triggered".
  const nextLive =
    !sessionDone && !open && !today?.blocked
      ? bestLongTrade(items.map(({ key, label, ch }) => ({ key, label, ch })), ltp, n, last.day, last.time, trader, vix, records).best
      : null;
  const planLines = open
    ? tradeLines(open, open.entryIndex - start, "o", "Bought")
    : nextLive
      ? tradeLines(nextLive, n - start + (formingBar ? 1 : 0), "w", "If hit: Buy")
      : [];
  const watch = items
    .flatMap((it) =>
      triggers(it.ch, last, n)
        .filter((t) => LONG_SETUPS.includes(t.name))
        .map((t) => ({ channel: it.key, text: `${SETUP_LABEL[t.name]} — ${t.text.replace(/ Target .*$/, "")}`, near: Math.abs(lineAt(it.ch, n).mid - ltp) })),
    )
    .sort((a, b) => a.near - b.near);
  const previewPlan = planCall(trader, ltp, last.day, last.time, vix, 40, 80);
  const preview = previewPlan
    ? `If one triggers: ${Math.min(trader.maxLots, Math.floor(trader.capital / (previewPlan.premium * trader.lotSize)))} × ${previewPlan.strike} CE (${fmtDate(previewPlan.expiry).replace(/ \d{2,4}$/, "")}) at ≈ ₹${previewPlan.premium.toFixed(0)}`
    : null;
  // Project to the end of the current session, or through the whole next one once today is over.
  const future = Math.max(1, (sessionDone ? PER_DAY : (15 * 60 + 15 - (Number(last.time.slice(0, 2)) * 60 + Number(last.time.slice(3)))) / 15) - (formingBar ? 1 : 0));
  const shown = items.filter((it) => (it.auto ? show[it.key] : show.drawn));
  const draws: ChannelDraw[] = shown.map(({ key, label, color, ch }) => ({ key, label, color, i0: ch.i0 - start, at: ch.at - start, m: ch.m, low: ch.low, up: ch.up }));
  const brokenDrawn = drawn.length - items.filter((it) => !it.auto).length;

  const pick = (i: number, price: number) => {
    if (!taps) return;
    const next = [...taps, { i: start + i, price }];
    if (next.length < 3) return setTaps(next);
    const ch = channelFromTaps(bars, next);
    setTaps(null);
    if (ch) saveDrawn([...drawn, ch]);
  };

  return (
    <div className="stack">
      <div className="card">
        <div className="card-head" style={{ flexWrap: "wrap", gap: 8 }}>
          <div>
            <h2 style={{ margin: 0 }}>Nifty 50 · 15-minute channels</h2>
            <div className="muted small">
              Last completed candle {fmtDate(last.day)} {last.time} · close {fmt(last.close)}
              {formingBar ? ` · live ${fmt(ltp)} (${formingBar.time} candle forming)` : ""}
              {marketOpen() ? " · updates every minute" : " · market closed"}
            </div>
          </div>
          <div className="filters" style={{ margin: 0 }}>
            <select value={sessions} onChange={(e) => setSessions(Number(e.target.value))} aria-label="Sessions shown">
              {SESSIONS.map((s) => (
                <option key={s} value={s}>
                  {s} sessions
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
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center", marginBottom: 8 }}>
          {taps ? (
            <>
              <span className="status" style={{ borderColor: "var(--series-2)" }}>
                <span aria-hidden style={{ color: "var(--series-2)" }}>
                  ✎
                </span>
                {taps.length + 1}/3 · {TAP_HINT[taps.length]}
              </span>
              <button className="btn btn-sm" onClick={() => setTaps(null)}>
                Cancel
              </button>
            </>
          ) : (
            <>
              <button className="btn btn-sm btn-primary" onClick={() => (setTaps([]), setTyping(false))}>
                ✎ Draw a channel on the chart
              </button>
              <button className="btn btn-sm" onClick={() => setTyping(!typing)}>
                Type exact points
              </button>
            </>
          )}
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
        <TradeSettingsBar s={trader} onChange={setTrader} strikeLabel={open?.plan ? `(${open.plan.strike} CE you hold)` : previewPlan ? `(${previewPlan.strike} CE)` : ""} estimate={previewPlan && !trader.premiumOverride ? previewPlan.premium : null} />
        {typing && !taps && <ManualForm bars={bars} onSave={(v) => (saveDrawn([...drawn, v]), setTyping(false))} />}

        <CandleChart
          bars={visible.map((b) => ({ key: String(b.t), date: b.day, end: b.day, open: b.open, high: b.high, low: b.low, close: b.close }))}
          channels={draws}
          future={future}
          tickAt={(i) => i === 0 || visible[i].day !== visible[i - 1].day}
          dateLabel={(b) => fmtDate(b.date).replace(/ \d{2,4}$/, "")}
          tipLabel={(b) => `${fmtDate(b.date)} · ${istParts(Number(b.key)).time}`}
          onPick={taps ? pick : undefined}
          draft={(taps ?? []).filter((t) => t.i >= start).map((t) => ({ i: t.i - start, price: t.price }))}
          trades={marks}
          lines={sessionDone ? tomorrowLines : planLines}
          points={gapPoints}
          forming={!!formingBar}
          overlay={
            panel && tomorrow && stats ? (
              <ScenarioPanel
                day={tomorrow.day}
                scenarios={tomorrow.scenarios}
                stats={stats}
                pick={gapPick}
                onPick={setGapPick}
                lastDay={today ? { label: fmtDate(today.day).replace(/ \d{2,4}$/, ""), trades: today.trades.length, net: today.trades.reduce((a, t) => a + (t.rupees ?? 0), 0) } : null}
                onHide={() => setPanel(false)}
              />
            ) : panel ? (
              <PlanPanel today={sessionDone && today ? { ...today, open: null, blocked: null } : today} dayLabel={sessionDone ? fmtDate(last.day).replace(/ \d{2,4}$/, "") : "Today"} nextSession={sessionDone} ltp={ltp} forming={formingBar?.time ?? null} labelOf={labelOf} watch={watch} preview={preview} next={nextLive ? { label: labelOf(nextLive.channel), setup: SETUP_LABEL[nextLive.setup], entry: nextLive.entry, stop: nextLive.stop, target: nextLive.target, plan: nextLive.plan } : null} onHide={() => setPanel(false)} />
            ) : (
              <button className="btn btn-sm" onClick={() => setPanel(true)}>
                {open ? "▲ In a trade — show" : sessionDone ? "Show tomorrow's plan" : "Show trade plan"}
              </button>
            )
          }
          height={460}
          ariaLabel="Nifty 50 15-minute candles with price channels and the call-buy plan"
        />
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
            Projected (if the channel holds)
          </span>
          <span>▲ Call bought (MB = middle-line break up, BR = bottom rejection) · ✓ / ✗ exit</span>
        </div>
        <div className="muted small" style={{ marginTop: 6 }}>
          Right-edge numbers are each line&apos;s value for the next candle.{" "}
          {AUTO_KEYS.map((k) => `${AUTO[k].label}: ${AUTO[k].about}.`).join(" ")}
          {!auto.rising && " No unbroken rising channel in the last 20 sessions."}
          {!auto.falling && " No unbroken falling channel in the last 20 sessions."}
          {!auto.intraday && " No clean intraday channel yet today."}
          {brokenDrawn > 0 && " A channel you drew starts before the last 60 sessions of data, so it can't be shown — draw it again."}
        </div>
      </div>

      <NextCandle bars={bars} items={items} />

      <div className="grid grid-2">
        {items.map((it) => (
          <SignalCard key={it.key} item={it} bars={bars} record={it.auto ? records?.[it.key as AutoKey] : undefined} />
        ))}
      </div>

      <BacktestCard records={records} sessions={days.length} />
    </div>
  );
}

function NextCandle({ bars, items }: { bars: Bar15[]; items: Item[] }) {
  const n = bars.length;
  const last = bars[n - 1];
  const sessionDone = last.time === "15:15";
  const endIdx = sessionDone ? n - 1 + PER_DAY : n - 1 + (15 * 60 + 15 - (Number(last.time.slice(0, 2)) * 60 + Number(last.time.slice(3)))) / 15;
  return (
    <div className="card">
      <h2>Where the lines are</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Channel</th>
              <th className="num">Top</th>
              <th className="num">Middle</th>
              <th className="num">Bottom</th>
              <th className="num">Slope</th>
              <th>Price is in the</th>
            </tr>
          </thead>
          <tbody>
            {items.flatMap(({ key: k, label, color, ch: c }) => {
              const next = lineAt(c, n);
              const end = lineAt(c, endIdx);
              const broken = last.close > lineAt(c, n - 1).up + 30 || last.close < lineAt(c, n - 1).low - 30;
              return [
                <tr key={`${k}n`}>
                  <td>
                    <span style={{ color }}>━</span> <strong>{label}</strong> · next candle
                    {broken && (
                      <>
                        {" "}
                        <span className="status">⚠ broken — redraw</span>
                      </>
                    )}
                  </td>
                  <td className="num">{fmt(next.up)}</td>
                  <td className="num">{fmt(next.mid)}</td>
                  <td className="num">{fmt(next.low)}</td>
                  <td className="num">
                    {c.m >= 0 ? "+" : "−"}
                    {Math.abs(c.m).toFixed(1)} / candle
                  </td>
                  <td>{position(c, last.close, n - 1)}</td>
                </tr>,
                <tr key={`${k}e`} className="muted">
                  <td style={{ paddingLeft: 24 }}>{sessionDone ? "by next session's close" : "by today's close"}</td>
                  <td className="num">{fmt(end.up)}</td>
                  <td className="num">{fmt(end.mid)}</td>
                  <td className="num">{fmt(end.low)}</td>
                  <td className="num">{signed(c.m * (endIdx - n + 1))} pts</td>
                  <td>if the channel holds</td>
                </tr>,
              ];
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SignalCard({ item, bars, record }: { item: Item; bars: Bar15[]; record?: SetupRecord[] }) {
  const { ch, label, color } = item;
  const n = bars.length;
  const last = bars[n - 1];
  const signals = readSignals(bars, n - 1, ch);
  const next = triggers(ch, last, n);
  const rec = (name: string) => record?.find((r) => r.name === name);
  return (
    <div className="card">
      <h2>
        <span style={{ color }}>━</span> {label} channel: signal now
      </h2>
      {signals.length ? (
        signals.map((s) => {
          const r = rec(s.name);
          return (
            <div key={s.name} style={{ marginBottom: 10 }}>
              <span className="status" style={{ borderColor: s.side === "up" ? "var(--profit)" : "var(--loss)" }}>
                <span aria-hidden style={{ color: s.side === "up" ? "var(--profit)" : "var(--loss)" }}>
                  {s.side === "up" ? "▲" : "▼"}
                </span>
                {SETUP_LABEL[s.name]} on the {last.time} candle
              </span>
              <dl className="kv" style={{ marginTop: 8 }}>
                <dt>Entry (close)</dt>
                <dd>{fmt(s.entry)}</dd>
                <dt>Stop</dt>
                <dd>
                  {fmt(s.stop)} ({fmt(s.risk)} pts)
                </dd>
                <dt>Target</dt>
                <dd>
                  {fmt(s.target)} ({signed(s.reward)} pts)
                </dd>
              </dl>
              {!s.tradable && <div className="muted small">Would be skipped: outside 09:30–14:30, stop wider than 100 points, or no room to the target.</div>}
              {r && r.trades > 0 && (
                <div className="muted small" style={{ marginTop: 4 }}>
                  Last {r.trades} times in this channel: {r.wins} gained, average {signed(r.avg)} pts.
                </div>
              )}
            </div>
          );
        })
      ) : (
        <p style={{ marginTop: 0 }}>No setup on the last completed candle — wait.</p>
      )}
      <div className="muted small" style={{ marginBottom: 4 }}>
        What the next 15-minute close must do:
      </div>
      <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
        {next.map((t) => {
          const r = rec(t.name);
          return (
            <li key={t.name} style={{ marginBottom: 4 }}>
              <strong>{SETUP_LABEL[t.name]}:</strong> {t.text}
              {r && r.trades > 0 && (
                <span className="muted">
                  {" "}
                  ({r.trades} past: {Math.round((r.wins / r.trades) * 100)}% gained, avg {signed(r.avg)} pts)
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {!item.auto && <div className="muted small" style={{ marginTop: 6 }}>Hand-drawn lines can&apos;t be backtested fairly — they were drawn knowing what came after.</div>}
    </div>
  );
}

function BacktestCard({ records, sessions }: { records: Partial<Record<AutoKey, SetupRecord[]>> | null; sessions: number }) {
  const rows = records ? AUTO_KEYS.flatMap((k) => (records[k] ?? []).map((r) => ({ k, r }))) : [];
  const total = rows.reduce((a, { r }) => a + r.trades, 0);
  return (
    <div className="card">
      <h2>How these setups did over the last {sessions} sessions</h2>
      <div className="muted small" style={{ marginBottom: 8 }}>
        At every 15-minute close the channel was redrawn from earlier candles only, and every setup between 09:30 and 14:30 with a stop within 100
        points was taken at that close and held to its target, its stop or the 15:15 candle. A candle that touched both counts as the stop. Index
        points, before option premium, time decay and costs.
      </div>
      {!records ? (
        <div className="empty">Testing…</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Channel · setup</th>
                <th className="num">Trades</th>
                <th className="num">Gained</th>
                <th className="num">Hit target</th>
                <th className="num">Hit stop</th>
                <th className="num">Avg pts</th>
                <th className="num">Total pts</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ k, r }) => (
                <tr key={k + r.name}>
                  <td>
                    <span style={{ color: AUTO[k].color }}>━</span> {AUTO[k].label} · {SETUP_LABEL[r.name]}
                  </td>
                  <td className="num">{r.trades}</td>
                  <td className="num">{r.trades ? `${Math.round((r.wins / r.trades) * 100)}%` : "—"}</td>
                  <td className="num">{r.targets}</td>
                  <td className="num">{r.stops}</td>
                  <td className={`num ${r.avg > 0 ? "pos" : r.avg < 0 ? "neg" : ""}`}>{r.trades ? signed(r.avg) : "—"}</td>
                  <td className={`num ${r.total > 0 ? "pos" : r.total < 0 ? "neg" : ""}`}>{r.trades ? signed(r.total) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="muted small" style={{ marginTop: 8 }}>
        {total} trades over about 3 months is a small sample, and one market phase. A setup that did well here can fail in the next phase — treat
        this as context, not a buy or sell signal.
      </div>
    </div>
  );
}

function ManualForm({ bars, onSave }: { bars: Bar15[]; onSave: (v: ManualChannel) => void }) {
  const value: ManualChannel | null = null as ManualChannel | null;
  const days = [...new Set(bars.map((b) => b.day))].reverse();
  const times = [...new Set(bars.map((b) => b.time))].sort();
  const find = (t: number | undefined) => bars.find((b) => b.t === t);
  const [line, setLine] = useState<"bottom" | "top">(value?.line ?? "bottom");
  const [d1, setD1] = useState(find(value?.t1)?.day ?? days[Math.min(9, days.length - 1)]);
  const [h1, setH1] = useState(find(value?.t1)?.time ?? "09:15");
  const [p1, setP1] = useState(value ? String(value.p1) : "");
  const [d2, setD2] = useState(find(value?.t2)?.day ?? days[Math.min(2, days.length - 1)]);
  const [h2, setH2] = useState(find(value?.t2)?.time ?? "15:15");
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
        <select value={h} onChange={(e) => setH(e.target.value)} aria-label={`${label} time`}>
          {times.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <input inputMode="decimal" placeholder="Price" value={p} onChange={(e) => setP(e.target.value)} style={{ width: 90 }} aria-label={`${label} price`} />
      </span>
    </label>
  );
  return (
    <div className="card" style={{ background: "var(--surface-2)", margin: "8px 0 12px" }}>
      <div className="small" style={{ marginBottom: 8 }}>
        Put two points on one line of your channel (15-minute candle start times), then its width. It&apos;s saved in this browser only.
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
          <span className="label">Width (points)</span>
          <span className="control">
            <input inputMode="decimal" value={width} onChange={(e) => setWidth(e.target.value)} placeholder="e.g. 575" />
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
