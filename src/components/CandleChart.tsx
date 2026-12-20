"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { OhlcBar } from "@/lib/nifty-ta";
import { ZoomFrame, useZoom } from "./zoom";

export interface Overlay {
  label: string;
  color: string;
  values: (number | null)[];
}

export interface LevelLine {
  price: number;
  label: string;
  kind: "support" | "resistance";
}

/** A price channel; `low`/`up` are the line values at visible index `at`, moving `m` points per candle. */
export interface ChannelDraw {
  key: string;
  label: string;
  color: string;
  i0: number;
  at: number;
  m: number;
  low: number;
  up: number;
}

/** A trade drawn on the candles: ▲ at entry, a line to the exit, and ✓ / ✗ there. */
export interface TradeMark {
  key: string;
  i: number;
  entry: number;
  exitI?: number;
  exit?: number;
  tone: "good" | "bad" | "flat" | "open";
  /** A PE buy: the marker points down from above the candle. */
  down?: boolean;
  label: string;
}

/** A horizontal price line from candle `from` to the right edge, labelled on the line itself (every screen size). */
export interface PriceLine {
  key: string;
  from: number;
  price: number;
  label: string;
  color: string;
  dash?: boolean;
}

/** A labelled point, e.g. a possible opening price in the projected area. */
export interface PointMark {
  key: string;
  i: number;
  price: number;
  label: string;
  color: string;
  strong?: boolean;
}

export interface Marker {
  index: number;
  price: number;
  label: string;
  kind: "high" | "low";
}

const M = { top: 12, right: 92, bottom: 26, left: 58 };
/** Prices: whole rupees from 5,000 up (Nifty), more decimals for cheaper stocks. */
const fmt = (n: number) => {
  const a = Math.abs(n);
  const d = a >= 5000 ? 0 : a >= 500 ? 1 : 2;
  return n.toLocaleString("en-IN", { minimumFractionDigits: d, maximumFractionDigits: d });
};
/** Axis ticks: only the decimals the step needs. */
const tick = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 2 });

function niceTicks(min: number, max: number, count = 5): number[] {
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max; v += step) out.push(v);
  return out;
}

export default function CandleChart({
  bars,
  overlays = [],
  levels = [],
  markers = [],
  channels = [],
  future = 0,
  tickAt,
  dateLabel,
  tipLabel,
  onPick,
  draft = [],
  trades = [],
  lines = [],
  points = [],
  forming = false,
  overlay,
  height = 380,
  ariaLabel,
}: {
  bars: OhlcBar[];
  overlays?: Overlay[];
  levels?: LevelLine[];
  markers?: Marker[];
  channels?: ChannelDraw[];
  /** Empty candle slots after the last bar, where channels are projected. */
  future?: number;
  /** Which bars get an x-axis label (default: evenly spaced). */
  tickAt?: (i: number) => boolean;
  dateLabel: (b: OhlcBar) => string;
  /** Tooltip title (default: the axis label). */
  tipLabel?: (b: OhlcBar) => string;
  /** When set, a click or tap on the chart reports the candle index and price under it. */
  onPick?: (i: number, price: number) => void;
  /** Points already tapped while drawing (visible candle index and price). */
  draft?: { i: number; price: number }[];
  trades?: TradeMark[];
  lines?: PriceLine[];
  points?: PointMark[];
  /** The last bar is still forming: draw it faded. */
  forming?: boolean;
  /** Drawn over the top-left of the plot. */
  overlay?: React.ReactNode;
  height?: number;
  ariaLabel: string;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState<number | null>(null);
  const clipId = `clip${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(320, Math.floor(e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const right = width < 560 ? 56 : M.right;
  const plotW = width - M.left - right;
  const plotH = height - M.top - M.bottom;

  // Zoom/pan window over candle slots (bars + projected slots). Resets when the data set changes.
  const n = bars.length;
  const zoom = useZoom(n + future, { resetKey: `${ariaLabel}|${bars[0]?.key ?? ""}` });
  const [vs, ve] = zoom.range;
  const firstVis = Math.max(0, Math.floor(vs));
  const lastVis = Math.ceil(ve);
  const inView = (i: number) => i >= firstVis && i <= lastVis;
  // Candles whose centre is on screen. These set the price scale; a candle half off the edge doesn't.
  const scaleFrom = Math.max(0, Math.ceil(vs - 0.5));
  const scaleTo = Math.floor(ve + 0.5);

  const scale = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    // Fit the price axis to what's on screen, so zooming in also zooms the price scale.
    for (let i = scaleFrom; i <= Math.min(scaleTo, bars.length - 1); i++) {
      lo = Math.min(lo, bars[i].low);
      hi = Math.max(hi, bars[i].high);
    }
    if (!Number.isFinite(lo)) {
      // Only projected slots in view: fall back to the last candle.
      const b = bars[bars.length - 1];
      if (b) (lo = b.low), (hi = b.high);
    }
    // Moving averages: all of them in the full view; zoomed in, a far-away one may widen the scale
    // by at most 60% of the candles' range (like channels below), so the candles stay readable.
    const barLo = lo;
    const barHi = hi;
    const reach = zoom.zoomed ? (barHi - barLo) * 0.6 : Infinity;
    for (const o of overlays)
      for (let i = scaleFrom; i <= Math.min(scaleTo, o.values.length - 1); i++) {
        const v = o.values[i];
        if (v !== null) (lo = Math.max(Math.min(lo, v), barLo - reach)), (hi = Math.min(Math.max(hi, v), barHi + reach));
      }
    for (const l of lines) if (l.from <= scaleTo) (lo = Math.min(lo, l.price)), (hi = Math.max(hi, l.price));
    for (const p of points) if (p.i >= scaleFrom && p.i <= scaleTo) (lo = Math.min(lo, p.price)), (hi = Math.max(hi, p.price));
    // Show channels, but never let a far-away (broken) one squash the candles.
    const span = hi - lo;
    const end = Math.min(bars.length - 1 + future, scaleTo);
    for (const c of channels) {
      if (c.i0 > end) continue;
      for (const x of [Math.max(scaleFrom, c.i0), end]) {
        const d = c.m * (x - c.at);
        lo = Math.max(Math.min(lo, c.low + d), lo - span * 0.6);
        hi = Math.min(Math.max(hi, c.up + d), hi + span * 0.6);
      }
    }
    const pad = (hi - lo) * 0.04 || hi * 0.01;
    [lo, hi] = zoom.applyY(lo - pad, hi + pad); // price (vertical) zoom
    return { lo, hi, y: (v: number) => M.top + ((hi - v) / (hi - lo)) * plotH };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bars, overlays, channels, lines, points, future, plotH, scaleFrom, scaleTo, zoom.zoomed, zoom.applyY]);

  const band = plotW / Math.max(1, ve - vs + 1);
  const x = (i: number) => M.left + (i - vs + 0.5) * band;
  const bodyW = Math.max(1, Math.min(14, band * 0.65));
  const { y, lo, hi } = scale;
  const yTicks = niceTicks(lo, hi);
  const xTickEvery = Math.max(1, Math.ceil((ve - vs + 1) / Math.max(2, Math.floor(plotW / 90))));
  // The caller's tick rule (e.g. one label per day) can leave a zoomed-in view with almost no labels:
  // then label evenly spaced candles with the tooltip title (which includes the time).
  let tickRule = (i: number) => (tickAt ? tickAt(i) : i % xTickEvery === 0);
  let tickText = dateLabel;
  if (tickAt) {
    let shown = 0;
    for (let i = firstVis; i <= Math.min(lastVis, n - 1); i++) if (tickAt(i)) shown++;
    if (shown < 2) {
      const every = Math.max(1, Math.ceil((ve - vs + 1) / Math.max(2, Math.floor(plotW / 110))));
      tickRule = (i) => i % every === 0;
      tickText = tipLabel ?? dateLabel;
    }
  }
  const slotAt = (clientX: number, rect: DOMRect) => Math.floor((clientX - rect.left - M.left) / band + vs);

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const i = slotAt(e.clientX, rect);
    setHover(i >= 0 && i < n && inView(i) ? i : null);
  };

  const onClick = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!onPick) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const i = Math.min(n - 1, Math.max(0, slotAt(e.clientX, rect)));
    const py = e.clientY - rect.top;
    if (py < M.top || py > M.top + plotH) return;
    onPick(i, hi - ((py - M.top) / plotH) * (hi - lo));
  };

  const h = hover !== null ? bars[hover] : null;
  const prevClose = hover !== null && hover > 0 ? bars[hover - 1].close : null;
  const visibleLevels = levels.filter((l) => l.price > lo && l.price < hi);

  // Right-edge labels (moving-average ends and levels) are laid out together so they never overlap.
  const lastX = n - 1 + future;
  const sideLabels = [
    // Channel lines are labelled with their value at the next candle.
    ...channels.flatMap((c) => {
      const d = c.m * (n - c.at);
      return [
        { key: `${c.key}u`, text: fmt(c.up + d), color: c.color, y: y(c.up + d), strong: false },
        { key: `${c.key}m`, text: `${fmt((c.up + c.low) / 2 + d)} mid`, color: c.color, y: y((c.up + c.low) / 2 + d), strong: false },
        { key: `${c.key}l`, text: fmt(c.low + d), color: c.color, y: y(c.low + d), strong: false },
      ].filter((l) => l.y > M.top && l.y < M.top + plotH);
    }),
    ...overlays.map((o) => {
      const v = [...o.values].reverse().find((z) => z !== null) ?? null;
      return v === null ? null : { key: `o${o.label}`, text: o.label, color: o.color, y: y(v), strong: true };
    }),
    ...visibleLevels.map((l) => ({ key: `l${l.kind}${l.price}`, text: l.label, color: null, y: y(l.price), strong: false })),
  ]
    .filter((v): v is { key: string; text: string; color: string | null; y: number; strong: boolean } => v !== null)
    .sort((a, b) => a.y - b.y);
  // Price-line labels sit just above their line, at its right end; close lines are spread apart.
  const lineLabels = lines
    .map((l) => ({ key: l.key, text: l.label, color: l.color, y: y(l.price) - 5 }))
    .sort((a, b) => a.y - b.y);
  for (let i = 1; i < lineLabels.length; i++) lineLabels[i].y = Math.max(lineLabels[i].y, lineLabels[i - 1].y + 13);
  // A line label that would sit on a point's label (e.g. a possible opening) moves just below its line.
  {
    const right = x(lastX) - 2;
    const labelled = points.some((q) => q.strong) ? points.filter((q) => q.strong) : points;
    const hits = (ly: number, text: string) =>
      labelled.some((pt) => {
        const px0 = x(pt.i) + 10;
        const px1 = px0 + pt.label.length * 6;
        return Math.abs(y(pt.price) - ly) < 11 && px0 < right && px1 > right - text.length * 6.6;
      });
    for (const l of lineLabels) {
      const line = lines.find((q) => q.key === l.key)!;
      if (hits(l.y, l.text) && !hits(y(line.price) + 13, l.text)) l.y = y(line.price) + 13;
    }
  }
  for (let i = 1; i < sideLabels.length; i++) sideLabels[i].y = Math.max(sideLabels[i].y, sideLabels[i - 1].y + 13);
  const overflow = sideLabels.length ? sideLabels[sideLabels.length - 1].y - (M.top + plotH) : 0;
  if (overflow > 0) for (const l of sideLabels) l.y -= overflow;
  for (let i = sideLabels.length - 2; i >= 0; i--) sideLabels[i].y = Math.min(sideLabels[i].y, sideLabels[i + 1].y - 13);

  return (
    <div ref={wrap} style={{ width: "100%" }}>
      {overlay && width < 560 && <div style={{ marginBottom: 6 }}>{overlay}</div>}
      <ZoomFrame zoom={zoom} plotLeft={M.left} plotRight={right} plotTop={M.top} plotBottom={M.bottom} controlsInline vertical>
      <div style={{ position: "relative" }}>
      <svg width={width} height={height} role="img" aria-label={ariaLabel} onMouseMove={onMove} onMouseLeave={() => setHover(null)} onClick={onClick} style={{ display: "block", cursor: onPick ? "crosshair" : undefined }}>
        {yTicks.map((t) => (
          <g key={t}>
            <line x1={M.left} x2={M.left + plotW} y1={y(t)} y2={y(t)} stroke="var(--grid)" />
            <text x={M.left - 8} y={y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill="var(--text-2)">
              {tick(t)}
            </text>
          </g>
        ))}
        <defs>
          <clipPath id={clipId}>
            <rect x={M.left} y={M.top} width={plotW} height={plotH} />
          </clipPath>
        </defs>
        <g clipPath={`url(#${clipId})`}>
        {future > 0 && (
          <g>
            <rect x={x(n) - band / 2} y={M.top} width={future * band} height={plotH} fill="var(--grid)" fillOpacity={0.35} />
            <text x={x(n) - band / 2 + 4} y={M.top + 12} fontSize={10} fill="var(--text-2)">
              projected
            </text>
          </g>
        )}
        </g>
        {bars.map((b, i) =>
          inView(i) && x(i) >= M.left && x(i) <= M.left + plotW && tickRule(i) ? (
            <text key={b.key} x={x(i)} y={height - 8} textAnchor="middle" fontSize={11} fill="var(--text-2)">
              {tickText(b)}
            </text>
          ) : null,
        )}

        {visibleLevels.map((l) => (
          <g key={`${l.kind}${l.price}`}>
            <line x1={M.left} x2={M.left + plotW} y1={y(l.price)} y2={y(l.price)} stroke="var(--text-2)" strokeDasharray="4 4" strokeOpacity={0.7} />
          </g>
        ))}

        <g clipPath={`url(#${clipId})`}>
          {channels.map((c) => {
            const a = Math.max(0, c.i0);
            const v = (base: number, i: number) => y(base + c.m * (i - c.at));
            const pts = (base: number) => [a, lastX].map((i) => `${x(i).toFixed(1)},${v(base, i).toFixed(1)}`);
            const mid = (c.low + c.up) / 2;
            return (
              <g key={c.key}>
                <polygon points={[...pts(c.up), ...pts(c.low).reverse()].join(" ")} fill={c.color} fillOpacity={0.09} />
                <polyline points={pts(c.up).join(" ")} fill="none" stroke={c.color} strokeWidth={2} />
                <polyline points={pts(mid).join(" ")} fill="none" stroke={c.color} strokeWidth={1.25} strokeDasharray="6 4" />
                <polyline points={pts(c.low).join(" ")} fill="none" stroke={c.color} strokeWidth={2} />
              </g>
            );
          })}
        </g>

        <g clipPath={`url(#${clipId})`}>
        {lines.map((l) => (
          <line key={l.key} x1={x(Math.max(0, l.from))} x2={x(lastX)} y1={y(l.price)} y2={y(l.price)} stroke={l.color} strokeWidth={1.5} strokeDasharray={l.dash ? "6 4" : undefined} />
        ))}

        {bars.map((b, i) => {
          if (!inView(i)) return null;
          const up = b.close >= b.open;
          const color = up ? "var(--profit)" : "var(--loss)";
          const faded = forming && i === n - 1;
          const top = y(Math.max(b.open, b.close));
          const bh = Math.max(1, y(Math.min(b.open, b.close)) - top);
          return (
            <g key={b.key} opacity={faded ? 0.45 : 1}>
              <line x1={x(i)} x2={x(i)} y1={y(b.high)} y2={y(b.low)} stroke={color} strokeWidth={1} />
              <rect x={x(i) - bodyW / 2} y={top} width={bodyW} height={bh} fill={color} rx={bodyW > 6 ? 1.5 : 0} />
            </g>
          );
        })}

        {overlays.map((o) => {
          let d = "";
          o.values.forEach((v, i) => {
            if (v === null) return;
            d += `${d ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
          });
          return <path key={o.label} d={d} fill="none" stroke={o.color} strokeWidth={2} strokeLinejoin="round" />;
        })}
        </g>
        {lineLabels.map((l) => (
          <text
            key={`ll${l.key}`}
            x={Math.min(x(lastX), M.left + plotW) - 2}
            y={l.y}
            textAnchor="end"
            fontSize={11}
            fontWeight={700}
            fill={l.color}
            stroke="var(--surface)"
            strokeWidth={3}
            strokeLinejoin="round"
            paintOrder="stroke"
          >
            {l.text}
          </text>
        ))}
        {right > 60 &&
          sideLabels.map((l) => (
            <text key={l.key} x={M.left + plotW + 6} y={l.y} dy="0.32em" fontSize={11} fontWeight={l.strong ? 600 : 400} fill={l.strong ? "var(--text)" : "var(--text-2)"}>
              {l.color && <tspan fill={l.color}>━ </tspan>}
              {l.text}
            </text>
          ))}

        <g clipPath={`url(#${clipId})`}>
        {markers.map((m) => (
          <g key={`${m.kind}${m.index}`}>
            <circle cx={x(m.index)} cy={y(m.price) + (m.kind === "high" ? -9 : 9)} r={8} fill="var(--surface)" stroke="var(--text)" strokeWidth={1.5} />
            <text x={x(m.index)} y={y(m.price) + (m.kind === "high" ? -9 : 9)} dy="0.34em" textAnchor="middle" fontSize={9} fontWeight={700} fill="var(--text)">
              {m.label}
            </text>
          </g>
        ))}

        {trades.map((t) => {
          const tone = t.tone === "good" ? "var(--profit)" : t.tone === "bad" ? "var(--loss)" : t.tone === "open" ? "var(--accent)" : "var(--text-2)";
          const lowAt = bars[t.i] ? y(bars[t.i].low) + 4 : y(t.entry) + 10;
          const highAt = bars[t.i] ? y(bars[t.i].high) - 4 : y(t.entry) - 10;
          return (
            <g key={t.key}>
              {t.exitI !== undefined && t.exit !== undefined && (
                <line x1={x(t.i)} y1={y(t.entry)} x2={x(t.exitI)} y2={y(t.exit)} stroke={tone} strokeWidth={1.5} strokeDasharray="3 2" />
              )}
              <path d={t.down ? `M${x(t.i)},${highAt} l-6,-10 h12 z` : `M${x(t.i)},${lowAt} l-6,10 h12 z`} fill={tone} stroke="var(--surface)" strokeWidth={1} />
              <text x={x(t.i)} y={t.down ? highAt - 15 : lowAt + 22} textAnchor="middle" fontSize={10} fontWeight={600} fill={tone}>
                {t.label}
              </text>
              {t.exitI !== undefined && t.exit !== undefined && t.tone !== "open" && (
                <g>
                  <circle cx={x(t.exitI)} cy={y(t.exit)} r={7} fill={tone} stroke="var(--surface)" strokeWidth={1.5} />
                  <text x={x(t.exitI)} y={y(t.exit)} dy="0.35em" textAnchor="middle" fontSize={9} fontWeight={700} fill="#fff">
                    {t.tone === "good" ? "✓" : t.tone === "bad" ? "✗" : "–"}
                  </text>
                </g>
              )}
            </g>
          );
        })}

        {points.map((p) => (
          <g key={p.key} opacity={p.strong ? 1 : 0.55}>
            <rect x={x(p.i) - 5} y={y(p.price) - 5} width={10} height={10} transform={`rotate(45 ${x(p.i)} ${y(p.price)})`} fill={p.color} stroke="var(--surface)" strokeWidth={1} />
            {(p.strong || !points.some((q) => q.strong)) && (
              <text x={x(p.i) + 10} y={y(p.price)} dy="0.32em" fontSize={10} fontWeight={700} fill={p.color} stroke="var(--surface)" strokeWidth={3} paintOrder="stroke">
                {p.label}
              </text>
            )}
          </g>
        ))}

        {draft.length >= 2 && (
          <line x1={x(draft[0].i)} y1={y(draft[0].price)} x2={x(draft[1].i)} y2={y(draft[1].price)} stroke="var(--series-2)" strokeWidth={2} strokeDasharray="5 3" />
        )}
        {draft.map((d, k) => (
          <circle key={k} cx={x(d.i)} cy={y(d.price)} r={5} fill="var(--series-2)" stroke="var(--surface)" strokeWidth={1.5} />
        ))}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={M.top} y2={M.top + plotH} stroke="var(--text-2)" strokeDasharray="3 3" />}
        </g>
        <rect x={M.left} y={M.top} width={plotW} height={plotH} fill="transparent" />
      </svg>

      {overlay && width >= 560 && (
        <div style={{ position: "absolute", top: M.top + 6, left: M.left + 6, maxWidth: Math.min(360, plotW - 12), pointerEvents: "auto" }}>{overlay}</div>
      )}

      {h && (
        <div
          className="chart-tooltip"
          style={{
            position: "absolute",
            top: M.top + 4,
            left: x(hover!) > width / 2 ? Math.max(4, x(hover!) - 190) : Math.min(width - 184, x(hover!) + 14),
            width: 176,
            pointerEvents: "none",
          }}
        >
          <div className="t">{(tipLabel ?? dateLabel)(h)}</div>
          <Row k="Open" v={fmt(h.open)} />
          <Row k="High" v={fmt(h.high)} />
          <Row k="Low" v={fmt(h.low)} />
          <Row k="Close" v={fmt(h.close)} />
          {prevClose !== null && (
            <Row
              k="Change"
              v={`${h.close >= prevClose ? "+" : "−"}${Math.abs((h.close / prevClose - 1) * 100).toFixed(2)}%`}
              cls={h.close > prevClose ? "pos" : h.close < prevClose ? "neg" : undefined}
            />
          )}
          {overlays.map((o) => (o.values[hover!] !== null ? <Row key={o.label} k={o.label} v={fmt(o.values[hover!]!)} /> : null))}
          {channels
            .filter((c) => hover! >= c.i0)
            .map((c) => {
              const d = c.m * (hover! - c.at);
              return <Row key={c.key} k={c.label} v={`${fmt(c.low + d)}–${fmt(c.up + d)}`} />;
            })}
        </div>
      )}
      </div>
      </ZoomFrame>
    </div>
  );
}

function Row({ k, v, cls }: { k: string; v: string; cls?: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
      <span className="muted">{k}</span>
      <span className={cls}>{v}</span>
    </div>
  );
}
