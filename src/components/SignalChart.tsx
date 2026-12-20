"use client";

import { useEffect, useMemo, useRef } from "react";
import { Bar, CartesianGrid, ComposedChart, Line, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { type Candle, istTime } from "@/lib/candles";
import { istDate } from "@/lib/instruments";
import { type AlgoTrade, contextLookup } from "@/lib/strategy";
import type { Range } from "@/lib/zoom";
import { ZoomFrame, useZoom } from "./zoom";

const AXIS = { stroke: "var(--text-2)", fontSize: 11, tickLine: false, axisLine: false } as const;
const PLOT_LEFT = 8 + 60; // chart margin + Y-axis width
const PLOT_RIGHT = 8;

interface Row extends Candle {
  i: number;
  date: string;
  range: [number, number];
  pdh?: number;
  pdl?: number;
  longEntry?: number;
  shortEntry?: number;
  exit?: number;
  events: string[];
}

const fmtPx = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtDay = (date: string) =>
  new Date(`${date}T00:00:00Z`).toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "UTC" });

/** Start zoomed to the last two sessions so candles are readable on a phone. */
const lastSessions = (rows: Row[]) => (n: number): Range => {
  const days = [...new Set(rows.map((r) => r.date))];
  const from = rows.findIndex((r) => r.date === days[Math.max(0, days.length - 2)]);
  return [Math.max(0, from), Math.max(0, n - 1)];
};

/** 15-minute candlesticks with PDH/PDL steps and strategy signal markers. Zoom: pinch, drag, buttons, Ctrl+wheel. */
export function SignalChart({
  symbol,
  daily,
  m15,
  trades,
  selected,
  height = 340,
}: {
  symbol: string;
  daily: Candle[];
  m15: Candle[];
  trades: AlgoTrade[];
  selected?: AlgoTrade | null;
  height?: number;
}) {
  const rows = useMemo<Row[]>(() => {
    const ctx = contextLookup(daily);
    const sorted = [...m15].sort((a, b) => a.time.localeCompare(b.time));
    const byTime = new Map<string, Row>();
    const out = sorted.map((c, i) => {
      const date = istDate(c.time);
      const k = ctx(date);
      const row: Row = { ...c, i, date, range: [c.low, c.high], pdh: k?.pdh, pdl: k?.pdl, events: [] };
      byTime.set(c.time, row);
      return row;
    });
    for (const t of trades) {
      const e = byTime.get(t.entryTime);
      if (e) {
        if (t.direction === "LONG") e.longEntry = t.entryPrice;
        else e.shortEntry = t.entryPrice;
        e.events.push(`${t.direction === "LONG" ? "▲ Buy CE" : "▼ Buy PE"} ${fmtPx(t.entryPrice)} — ${t.signal}`);
      }
      const x = t.exitTime && t.exitReason !== "open" ? byTime.get(t.exitTime) : undefined;
      if (x && t.exitPrice != null) {
        x.exit = t.exitPrice;
        x.events.push(`● Exit ${fmtPx(t.exitPrice)} (${t.exitReason?.replace("_", " ")})`);
      }
    }
    return out;
  }, [daily, m15, trades]);

  const zoom = useZoom(rows.length, { resetKey: symbol, initial: lastSessions(rows) });
  const visible = zoom.slice(rows);

  // Day-start ticks; with few candles visible, add hourly ones too.
  const ticks = useMemo(() => {
    const dayStarts = visible.filter((r, k) => k === 0 || r.date !== visible[k - 1].date).map((r) => r.i);
    if (visible.length > 60) return dayStarts;
    // Hourly ticks, skipping any too close to a day start so the date label always shows.
    const hourly = visible.filter((r) => istTime(r.time).endsWith(":15") && dayStarts.every((d) => Math.abs(r.i - d) >= 6)).map((r) => r.i);
    return [...dayStarts, ...hourly].sort((a, b) => a - b);
  }, [visible]);
  const byIndex = useMemo(() => new Map(rows.map((r) => [r.i, r])), [rows]);

  // One PDH/PDL segment per visible session (no vertical joins between days).
  const levels = useMemo(() => {
    const out: { from: number; to: number; pdh: number; pdl: number }[] = [];
    for (const r of visible) {
      const last = out[out.length - 1];
      if (r.pdh == null || r.pdl == null) continue;
      if (last && byIndex.get(last.to)?.date === r.date) last.to = r.i;
      else out.push({ from: r.i, to: r.i, pdh: r.pdh, pdl: r.pdl });
    }
    return out;
  }, [visible, byIndex]);

  const selectedInView = !!selected && visible.some((r) => r.time === selected.entryTime);

  // When the user picks a different signal that's off-screen, pan the chart to it (keeping the zoom level).
  const lastPick = useRef(selected?.entryTime);
  useEffect(() => {
    const t = selected?.entryTime;
    if (t === lastPick.current) return;
    lastPick.current = t;
    const idx = rows.findIndex((r) => r.time === t);
    if (idx < 0 || selectedInView) return;
    const span = zoom.range[1] - zoom.range[0];
    const start = Math.max(0, Math.min(rows.length - 1 - span, idx - span * 0.3));
    zoom.setRange([start, start + span]);
  }, [selected, selectedInView, rows, zoom]);

  // Fit the price axis to the visible candles (plus the selected signal's levels when it's in view),
  // so a far-away PDH/PDL from another day doesn't squash the candles.
  const domain = useMemo<[number, number]>(() => {
    if (!visible.length) return [0, 1];
    let lo = Math.min(...visible.map((r) => r.low));
    let hi = Math.max(...visible.map((r) => r.high));
    if (selectedInView) {
      lo = Math.min(lo, selected.stop, selected.target);
      hi = Math.max(hi, selected.stop, selected.target);
    }
    const pad = (hi - lo || hi * 0.01) * 0.06;
    [lo, hi] = zoom.applyY(lo - pad, hi + pad); // price (vertical) zoom
    const step = niceStep((hi - lo) / 5);
    return [Math.floor(lo / step) * step, Math.ceil(hi / step) * step];
  }, [visible, selected, selectedInView, zoom.applyY]);
  const yTicks = useMemo(() => {
    const step = niceStep((domain[1] - domain[0]) / 5);
    const out: number[] = [];
    for (let v = domain[0]; v <= domain[1] + step / 2; v += step) out.push(Math.round(v * 100) / 100);
    return out;
  }, [domain]);
  const tickLabel = (i: number) => {
    const r = byIndex.get(i);
    if (!r) return "";
    const first = rows[i - 1]?.date !== r.date || i === visible[0]?.i;
    return first ? fmtDay(r.date) : istTime(r.time);
  };

  if (!rows.length) return <div className="empty">No 15-minute candles to chart.</div>;

  return (
    <>
    <ZoomFrame zoom={zoom} plotLeft={PLOT_LEFT} plotRight={PLOT_RIGHT} plotTop={36} plotBottom={30} vertical>
      <ResponsiveContainer width="100%" height={height}>
        <ComposedChart data={visible} margin={{ top: 36, right: PLOT_RIGHT, bottom: 0, left: 8 }} barCategoryGap="20%">
          <CartesianGrid vertical={false} stroke="var(--grid)" />
          <XAxis dataKey="i" {...AXIS} ticks={ticks} tickFormatter={tickLabel} interval="preserveStartEnd" minTickGap={24} />
          <YAxis {...AXIS} width={60} domain={domain} ticks={yTicks} allowDataOverflow type="number" tickFormatter={(v: number) => v.toLocaleString("en-IN", { maximumFractionDigits: domain[1] - domain[0] > 20 ? 0 : 2 })} orientation="left" />
          <Tooltip
            cursor={{ stroke: "var(--text-2)", strokeDasharray: "3 3" }}
            isAnimationActive={false}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const r = payload[0].payload as Row;
              const up = r.close >= r.open;
              return (
                <div className="chart-tooltip">
                  <div className="t">
                    {fmtDay(r.date)} {istTime(r.time)}
                  </div>
                  <div className="ohlc">
                    <span className="muted">O</span> {fmtPx(r.open)} <span className="muted">H</span> {fmtPx(r.high)}{" "}
                    <span className="muted">L</span> {fmtPx(r.low)} <span className="muted">C</span>{" "}
                    <span className={up ? "pos" : "neg"}>{fmtPx(r.close)}</span>
                  </div>
                  {r.pdh != null && (
                    <div className="muted">
                      PDH {fmtPx(r.pdh)} · PDL {fmtPx(r.pdl!)}
                    </div>
                  )}
                  {r.events.map((e) => (
                    <div key={e} style={{ fontWeight: 600 }}>
                      {e}
                    </div>
                  ))}
                </div>
              );
            }}
          />
          {levels.map((d) => (
            <ReferenceLine key={`h${d.from}`} segment={[{ x: d.from, y: d.pdh }, { x: d.to, y: d.pdh }]} stroke="var(--profit)" strokeDasharray="4 3" ifOverflow="hidden" />
          ))}
          {levels.map((d) => (
            <ReferenceLine key={`l${d.from}`} segment={[{ x: d.from, y: d.pdl }, { x: d.to, y: d.pdl }]} stroke="var(--loss)" strokeDasharray="4 3" ifOverflow="hidden" />
          ))}
          <Bar dataKey="range" shape={<CandleShape />} isAnimationActive={false} />
          {selected && selectedInView && (
            <>
              <ReferenceLine y={selected.entryPrice} stroke="var(--text-2)" strokeDasharray="2 2" ifOverflow="hidden" label={refLabel(`Entry ${fmtPx(selected.entryPrice)}`)} />
              <ReferenceLine y={selected.stop} stroke="var(--loss)" ifOverflow="hidden" label={refLabel(`SL ${fmtPx(selected.stop)}`)} />
              <ReferenceLine y={selected.target} stroke="var(--profit)" ifOverflow="hidden" label={refLabel(`Target ${fmtPx(selected.target)}`)} />
            </>
          )}
          <Line dataKey="longEntry" stroke="none" dot={<Marker kind="long" />} activeDot={false} isAnimationActive={false} legendType="none" />
          <Line dataKey="shortEntry" stroke="none" dot={<Marker kind="short" />} activeDot={false} isAnimationActive={false} legendType="none" />
          <Line dataKey="exit" stroke="none" dot={<Marker kind="exit" />} activeDot={false} isAnimationActive={false} legendType="none" />
        </ComposedChart>
      </ResponsiveContainer>
    </ZoomFrame>
      <div className="legend" style={{ marginTop: 6, flexWrap: "wrap" }}>
        <span className="pos">▲ Buy CE</span>
        <span className="neg">▼ Buy PE</span>
        <span>● Exit</span>
        <span>┄ PDH / PDL</span>
      </div>
    </>
  );
}

/** 1, 2, 2.5 or 5 × a power of ten, at least `raw`. */
function niceStep(raw: number): number {
  if (!(raw > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  return ([1, 2, 2.5, 5, 10].find((m) => m * p >= raw) ?? 10) * p;
}

const refLabel = (value: string) => ({ value, position: "insideTopLeft" as const, fill: "var(--text-2)", fontSize: 10 });

/** Wick + body for one candle. Recharts gives the pixel box of the [low, high] range. */
function CandleShape(props: { x?: number; y?: number; width?: number; height?: number; payload?: Row }) {
  const { x = 0, y = 0, width = 0, height = 0, payload } = props;
  if (!payload) return null;
  const { open, close, high, low } = payload;
  const span = high - low;
  const py = (v: number) => (span > 0 ? y + ((high - v) / span) * height : y);
  const up = close >= open;
  const color = up ? "var(--profit)" : "var(--loss)";
  const top = py(Math.max(open, close));
  const bodyH = Math.max(1, Math.abs(py(open) - py(close)));
  const cx = x + width / 2;
  const w = Math.max(1, Math.min(width, 14));
  return (
    <g>
      <line x1={cx} x2={cx} y1={y} y2={y + height} stroke={color} strokeWidth={1} />
      <rect x={cx - w / 2} y={top} width={w} height={bodyH} fill={color} fillOpacity={up ? 0.85 : 1} stroke={color} />
    </g>
  );
}

function Marker(props: { cx?: number; cy?: number; value?: number | null; kind: "long" | "short" | "exit" }) {
  const { cx, cy, value, kind } = props;
  if (value == null || cx == null || cy == null) return null;
  if (kind === "exit") return <circle cx={cx} cy={cy} r={4} fill="var(--surface)" stroke="var(--text)" strokeWidth={1.5} />;
  // Buy arrow sits below the candle pointing up; sell arrow above pointing down.
  const s = 7;
  const d = kind === "long" ? `M${cx},${cy + 6} l${s},${s * 1.6} l${-2 * s},0 z` : `M${cx},${cy - 6} l${s},${-s * 1.6} l${-2 * s},0 z`;
  return <path d={d} fill={kind === "long" ? "var(--profit)" : "var(--loss)"} stroke="var(--surface)" strokeWidth={1} />;
}
