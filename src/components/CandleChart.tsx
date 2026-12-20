"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { OhlcBar } from "@/lib/nifty-ta";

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

export interface Marker {
  index: number;
  price: number;
  label: string;
  kind: "high" | "low";
}

const M = { top: 12, right: 92, bottom: 26, left: 58 };
const fmt = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 0 });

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
  dateLabel,
  height = 380,
  ariaLabel,
}: {
  bars: OhlcBar[];
  overlays?: Overlay[];
  levels?: LevelLine[];
  markers?: Marker[];
  dateLabel: (b: OhlcBar) => string;
  height?: number;
  ariaLabel: string;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState<number | null>(null);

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

  const scale = useMemo(() => {
    let lo = Infinity;
    let hi = -Infinity;
    for (const b of bars) {
      lo = Math.min(lo, b.low);
      hi = Math.max(hi, b.high);
    }
    for (const o of overlays) for (const v of o.values) if (v !== null) (lo = Math.min(lo, v)), (hi = Math.max(hi, v));
    const pad = (hi - lo) * 0.04 || hi * 0.01;
    lo -= pad;
    hi += pad;
    return { lo, hi, y: (v: number) => M.top + ((hi - v) / (hi - lo)) * plotH };
  }, [bars, overlays, plotH]);

  const n = bars.length;
  const band = plotW / Math.max(1, n);
  const x = (i: number) => M.left + (i + 0.5) * band;
  const bodyW = Math.max(1, Math.min(14, band * 0.65));
  const { y, lo, hi } = scale;
  const yTicks = niceTicks(lo, hi);
  const xTickEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotW / 90))));

  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const i = Math.floor((e.clientX - rect.left - M.left) / band);
    setHover(i >= 0 && i < n ? i : null);
  };

  const h = hover !== null ? bars[hover] : null;
  const prevClose = hover !== null && hover > 0 ? bars[hover - 1].close : null;
  const visibleLevels = levels.filter((l) => l.price > lo && l.price < hi);

  // Right-edge labels (moving-average ends and levels) are laid out together so they never overlap.
  const sideLabels = [
    ...overlays.map((o) => {
      const v = [...o.values].reverse().find((z) => z !== null) ?? null;
      return v === null ? null : { key: `o${o.label}`, text: o.label, color: o.color, y: y(v), strong: true };
    }),
    ...visibleLevels.map((l) => ({ key: `l${l.kind}${l.price}`, text: l.label, color: null, y: y(l.price), strong: false })),
  ]
    .filter((v): v is { key: string; text: string; color: string | null; y: number; strong: boolean } => v !== null)
    .sort((a, b) => a.y - b.y);
  for (let i = 1; i < sideLabels.length; i++) sideLabels[i].y = Math.max(sideLabels[i].y, sideLabels[i - 1].y + 13);
  const overflow = sideLabels.length ? sideLabels[sideLabels.length - 1].y - (M.top + plotH) : 0;
  if (overflow > 0) for (const l of sideLabels) l.y -= overflow;
  for (let i = sideLabels.length - 2; i >= 0; i--) sideLabels[i].y = Math.min(sideLabels[i].y, sideLabels[i + 1].y - 13);

  return (
    <div ref={wrap} style={{ position: "relative", width: "100%" }}>
      <svg width={width} height={height} role="img" aria-label={ariaLabel} onMouseMove={onMove} onMouseLeave={() => setHover(null)} style={{ display: "block" }}>
        {yTicks.map((t) => (
          <g key={t}>
            <line x1={M.left} x2={M.left + plotW} y1={y(t)} y2={y(t)} stroke="var(--grid)" />
            <text x={M.left - 8} y={y(t)} dy="0.32em" textAnchor="end" fontSize={11} fill="var(--text-2)">
              {fmt(t)}
            </text>
          </g>
        ))}
        {bars.map((b, i) =>
          i % xTickEvery === 0 ? (
            <text key={b.key} x={x(i)} y={height - 8} textAnchor="middle" fontSize={11} fill="var(--text-2)">
              {dateLabel(b)}
            </text>
          ) : null,
        )}

        {visibleLevels.map((l) => (
          <g key={`${l.kind}${l.price}`}>
            <line x1={M.left} x2={M.left + plotW} y1={y(l.price)} y2={y(l.price)} stroke="var(--text-2)" strokeDasharray="4 4" strokeOpacity={0.7} />
          </g>
        ))}

        {bars.map((b, i) => {
          const up = b.close >= b.open;
          const color = up ? "var(--profit)" : "var(--loss)";
          const top = y(Math.max(b.open, b.close));
          const bh = Math.max(1, y(Math.min(b.open, b.close)) - top);
          return (
            <g key={b.key}>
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
        {right > 60 &&
          sideLabels.map((l) => (
            <text key={l.key} x={M.left + plotW + 6} y={l.y} dy="0.32em" fontSize={11} fontWeight={l.strong ? 600 : 400} fill={l.strong ? "var(--text)" : "var(--text-2)"}>
              {l.color && <tspan fill={l.color}>━ </tspan>}
              {l.text}
            </text>
          ))}

        {markers.map((m) => (
          <g key={`${m.kind}${m.index}`}>
            <circle cx={x(m.index)} cy={y(m.price) + (m.kind === "high" ? -9 : 9)} r={8} fill="var(--surface)" stroke="var(--text)" strokeWidth={1.5} />
            <text x={x(m.index)} y={y(m.price) + (m.kind === "high" ? -9 : 9)} dy="0.34em" textAnchor="middle" fontSize={9} fontWeight={700} fill="var(--text)">
              {m.label}
            </text>
          </g>
        ))}

        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1={M.top} y2={M.top + plotH} stroke="var(--text-2)" strokeDasharray="3 3" />}
        <rect x={M.left} y={M.top} width={plotW} height={plotH} fill="transparent" />
      </svg>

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
          <div className="t">{dateLabel(h)}</div>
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
        </div>
      )}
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
