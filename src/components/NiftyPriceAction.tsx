"use client";

import { useEffect, useMemo, useState } from "react";
import { fmtDate, pct } from "@/lib/format";
import type { DailyBar, PeriodKind } from "@/lib/nifty-stats";
import { aggregateBars, candlePatterns, keyLevels, type OhlcBar, pivots, rsi, sma, trendStructure } from "@/lib/nifty-ta";
import CandleChart, { type Marker, type Overlay } from "./CandleChart";

const RANGES: Record<PeriodKind, [number, string][]> = {
  day: [
    [66, "3 months"],
    [130, "6 months"],
    [250, "1 year"],
    [500, "2 years"],
  ],
  week: [
    [52, "1 year"],
    [156, "3 years"],
    [260, "5 years"],
    [520, "10 years"],
  ],
  month: [
    [60, "5 years"],
    [120, "10 years"],
    [9999, "All"],
  ],
};
const DEFAULT_RANGE: Record<PeriodKind, number> = { day: 130, week: 156, month: 9999 };
const PIVOT_K: Record<PeriodKind, number> = { day: 5, week: 3, month: 2 };
const UNIT: Record<PeriodKind, string> = { day: "day", week: "week", month: "month" };
const MA = [
  { k: 20, color: "var(--series-1)" },
  { k: 50, color: "var(--series-2)" },
  { k: 200, color: "var(--series-3)" },
];

const level = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 0 });
const signedPct = (f: number, d = 1) => `${f > 0 ? "+" : f < 0 ? "−" : ""}${pct(Math.abs(f), d)}`;
const monthYear = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", year: "2-digit", timeZone: "UTC" });
const dayMonth = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

export default function PriceAction({ bars }: { bars: DailyBar[] }) {
  const [kind, setKind] = useState<PeriodKind>("day");
  const [count, setCount] = useState<Record<PeriodKind, number>>(DEFAULT_RANGE);
  const [show, setShow] = useState({ ma: true, levels: true, swings: true });
  const [asTable, setAsTable] = useState(false);

  // On phones, 6 months of daily candles are too thin to read; start with 3 months.
  useEffect(() => {
    if (window.matchMedia("(max-width: 600px)").matches) setCount((c) => ({ ...c, day: 66, week: 52, month: 60 }));
  }, []);

  const series = useMemo(() => {
    const all = aggregateBars(bars, kind);
    const closes = all.map((b) => b.close);
    const mas = MA.map((m) => ({ ...m, values: sma(closes, m.k) }));
    const pv = pivots(all, PIVOT_K[kind]);
    return { all, mas, pv, trend: trendStructure(pv) };
  }, [bars, kind]);

  const view = useMemo(() => {
    const { all, mas, pv, trend } = series;
    const start = Math.max(0, all.length - count[kind]);
    const visible = all.slice(start);
    const price = all[all.length - 1].close;
    const levels = keyLevels(
      pv.filter((p) => p.index >= start),
      price,
      kind === "day" ? 0.01 : 0.02,
    );
    const overlays: Overlay[] = mas
      .map((m) => ({ label: `${m.k}-${UNIT[kind]} avg`, color: m.color, values: m.values.slice(start) }))
      .filter((o) => o.values.some((v) => v !== null));
    const markers: Marker[] = [];
    const tag = (list: typeof trend.highs, high: boolean) =>
      list.forEach((p, i) => {
        if (p.index < start) return;
        const label = i === 0 ? (high ? "H" : "L") : high ? (p.price > list[0].price ? "HH" : "LH") : p.price > list[0].price ? "HL" : "LL";
        markers.push({ index: p.index - start, price: p.price, label, kind: high ? "high" : "low" });
      });
    tag(trend.highs, true);
    tag(trend.lows, false);
    return { visible, levels, overlays, markers, price };
  }, [series, count, kind]);

  const longRange = count[kind] > 160 || kind !== "day";
  const label = (b: OhlcBar) => (kind === "day" ? (longRange ? monthYear(b.date) : dayMonth(b.date)) : monthYear(b.date));
  const tipLabel = (b: OhlcBar) => (kind === "day" ? fmtDate(b.date) : kind === "week" ? `Week of ${fmtDate(b.date)}` : monthYear(b.date));

  return (
    <div className="stack">
      <div className="card">
        <div className="card-head" style={{ flexWrap: "wrap" }}>
          <div className="seg" role="tablist" aria-label="Candle size">
            {(["day", "week", "month"] as PeriodKind[]).map((k) => (
              <button key={k} role="tab" aria-selected={kind === k} onClick={() => setKind(k)}>
                {k === "day" ? "Daily" : k === "week" ? "Weekly" : "Monthly"}
              </button>
            ))}
          </div>
          <div className="filters" style={{ margin: 0 }}>
            <select value={count[kind]} onChange={(e) => setCount({ ...count, [kind]: Number(e.target.value) })} aria-label="Range">
              {RANGES[kind].map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
            <label className="check small">
              <input type="checkbox" checked={show.ma} onChange={(e) => setShow({ ...show, ma: e.target.checked })} /> Moving averages
            </label>
            <label className="check small">
              <input type="checkbox" checked={show.levels} onChange={(e) => setShow({ ...show, levels: e.target.checked })} /> Support / resistance
            </label>
            <label className="check small">
              <input type="checkbox" checked={show.swings} onChange={(e) => setShow({ ...show, swings: e.target.checked })} /> Swing points
            </label>
            <button className="btn btn-sm" onClick={() => setAsTable(!asTable)}>
              {asTable ? "Chart" : "Table"}
            </button>
          </div>
        </div>
        {asTable ? (
          <CandleTable bars={view.visible} label={tipLabel} />
        ) : (
          <CandleChart
            bars={view.visible}
            overlays={show.ma ? view.overlays : []}
            levels={
              show.levels
                ? [
                    ...view.levels.supports.map((l) => ({ price: l.price, label: `S ${level(l.price)}`, kind: "support" as const })),
                    ...view.levels.resistances.map((l) => ({ price: l.price, label: `R ${level(l.price)}`, kind: "resistance" as const })),
                  ]
                : []
            }
            markers={show.swings ? view.markers : []}
            dateLabel={(b) => label(b)}
            ariaLabel={`Nifty 50 ${kind === "day" ? "daily" : kind + "ly"} candlestick chart`}
          />
        )}
        {!asTable && (
          <div className="legend" style={{ marginTop: 6, flexWrap: "wrap" }}>
            <span>
              <i style={{ background: "var(--profit)" }} />
              Up candle
            </span>
            <span>
              <i style={{ background: "var(--loss)" }} />
              Down candle
            </span>
            {show.ma &&
              view.overlays.map((o) => (
                <span key={o.label}>
                  <i style={{ background: o.color, height: 3, verticalAlign: 2 }} />
                  {o.label}
                </span>
              ))}
            {show.levels && (
              <span>
                <i style={{ background: "none", borderTop: "1px dashed var(--text-2)", borderRadius: 0, height: 0, verticalAlign: 3 }} />
                Support / resistance
              </span>
            )}
          </div>
        )}
        <div className="muted small" style={{ marginTop: 6 }}>
          Green candles closed above their open, red below. H/L mark the last two swing highs and lows; HH, LH, HL and LL say whether the latest
          swing was higher or lower than the one before. S and R are support and resistance levels where several swings turned.
        </div>
      </div>

      <div className="grid grid-3">
        <TrendCard trend={series.trend} kind={kind} />
        <LevelsCard levels={view.levels} price={view.price} kind={kind} />
        <DailySnapshot bars={bars} />
      </div>
      <CandlesCard bars={bars} />
    </div>
  );
}

function StatusBadge({ tone, children }: { tone: "good" | "bad" | "neutral"; children: React.ReactNode }) {
  const icon = tone === "good" ? "▲" : tone === "bad" ? "▼" : "◆";
  const color = tone === "good" ? "var(--profit)" : tone === "bad" ? "var(--loss)" : "var(--text-2)";
  return (
    <span className="status" style={{ borderColor: color }}>
      <span style={{ color }} aria-hidden>
        {icon}
      </span>
      {children}
    </span>
  );
}

function TrendCard({ trend, kind }: { trend: ReturnType<typeof trendStructure>; kind: PeriodKind }) {
  const tone = trend.structure === "uptrend" ? "good" : trend.structure === "downtrend" ? "bad" : "neutral";
  const name = trend.structure === "uptrend" ? "Uptrend" : trend.structure === "downtrend" ? "Downtrend" : "Sideways / mixed";
  return (
    <div className="card">
      <h2>Trend structure ({kind === "day" ? "daily" : kind + "ly"})</h2>
      <StatusBadge tone={tone}>{name}</StatusBadge>
      <p className="muted small" style={{ margin: "8px 0 10px" }}>
        {trend.text}. Price-action traders call a market trending up when each swing high and swing low is above the last one.
      </p>
      <dl className="kv">
        {trend.highs.map((p, i) => (
          <Pair key={`h${i}`} k={i ? "Latest swing high" : "Previous swing high"} v={`${level(p.price)} · ${fmtDate(p.date)}`} />
        ))}
        {trend.lows.map((p, i) => (
          <Pair key={`l${i}`} k={i ? "Latest swing low" : "Previous swing low"} v={`${level(p.price)} · ${fmtDate(p.date)}`} />
        ))}
      </dl>
    </div>
  );
}

function LevelsCard({ levels, price, kind }: { levels: ReturnType<typeof keyLevels>; price: number; kind: PeriodKind }) {
  const row = (l: (typeof levels.supports)[number]) => (
    <tr key={l.kind + l.price}>
      <td>{l.kind === "resistance" ? "Resistance" : "Support"}</td>
      <td className="num">{level(l.price)}</td>
      <td className="num">{signedPct(l.price / price - 1)}</td>
      <td className="num">{l.touches}</td>
    </tr>
  );
  return (
    <div className="card">
      <h2>Key levels (in the {kind === "day" ? "daily" : kind + "ly"} chart&apos;s range)</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th></th>
              <th className="num">Level</th>
              <th className="num">From last</th>
              <th className="num">Swings</th>
            </tr>
          </thead>
          <tbody>
            {[...levels.resistances].reverse().map(row)}
            <tr>
              <td>
                <strong>Last close</strong>
              </td>
              <td className="num">
                <strong>{level(price)}</strong>
              </td>
              <td></td>
              <td></td>
            </tr>
            {levels.supports.map(row)}
          </tbody>
        </table>
      </div>
      {levels.supports.length + levels.resistances.length === 0 && <div className="muted small">No clear levels in this range.</div>}
    </div>
  );
}

function DailySnapshot({ bars }: { bars: DailyBar[] }) {
  const s = useMemo(() => {
    const closes = bars.map((b) => b.close);
    const i = closes.length - 1;
    const last = closes[i];
    const yearBars = bars.slice(-252);
    const hi = yearBars.reduce((a, b) => (b.high > a.high ? b : a));
    const lo = yearBars.reduce((a, b) => (b.low < a.low ? b : a));
    return {
      last,
      mas: [20, 50, 200].map((k) => ({ k, v: sma(closes, k)[i]! })),
      rsi: rsi(closes)[i]!,
      hi,
      lo,
    };
  }, [bars]);
  const rsiText = s.rsi >= 70 ? "overbought" : s.rsi <= 30 ? "oversold" : s.rsi >= 55 ? "strong" : s.rsi <= 45 ? "weak" : "neutral";
  return (
    <div className="card">
      <h2>Daily snapshot</h2>
      <dl className="kv">
        {s.mas.map((m) => (
          <Pair key={m.k} k={`${m.k}-day average`} v={`${level(m.v)} · price ${s.last >= m.v ? "above" : "below"} by ${pct(Math.abs(s.last / m.v - 1), 1)}`} />
        ))}
        <Pair k="RSI (14 days)" v={`${s.rsi.toFixed(0)} · ${rsiText}`} />
        <Pair k="52-week high" v={`${level(s.hi.high)} · ${signedPct(s.last / s.hi.high - 1)}`} />
        <Pair k="52-week low" v={`${level(s.lo.low)} · ${signedPct(s.last / s.lo.low - 1)}`} />
      </dl>
    </div>
  );
}

function CandlesCard({ bars }: { bars: DailyBar[] }) {
  const latest = useMemo(() => {
    const d = aggregateBars(bars, "day");
    const w = aggregateBars(bars, "week");
    return [
      { label: `Daily candle · ${fmtDate(d[d.length - 1].date)}`, patterns: candlePatterns(d, d.length - 1) },
      { label: `Weekly candle · week of ${fmtDate(w[w.length - 1].date)}`, patterns: candlePatterns(w, w.length - 1) },
    ];
  }, [bars]);
  return (
    <div className="card">
      <h2>Latest candle patterns</h2>
      <div className="grid grid-2">
        {latest.map((c) => (
          <div key={c.label}>
            <div className="muted small" style={{ marginBottom: 6 }}>
              {c.label}
            </div>
            {c.patterns.length === 0 ? (
              <div className="muted">No named pattern — an ordinary candle.</div>
            ) : (
              c.patterns.map((p) => (
                <div key={p.id} style={{ marginBottom: 8 }}>
                  <StatusBadge tone={p.bias === "bullish" ? "good" : p.bias === "bearish" ? "bad" : "neutral"}>
                    {p.name} · {p.bias}
                  </StatusBadge>
                  <div className="muted small" style={{ marginTop: 4 }}>
                    {p.detail}
                  </div>
                </div>
              ))
            )}
          </div>
        ))}
      </div>
      <div className="muted small" style={{ marginTop: 8 }}>
        The weekly candle is still forming until Friday&apos;s close. The <strong>Pattern outlook</strong> section shows what Nifty actually did after
        each of these patterns in the past.
      </div>
    </div>
  );
}

function CandleTable({ bars, label }: { bars: OhlcBar[]; label: (b: OhlcBar) => string }) {
  const rows = bars.slice(-60).reverse();
  return (
    <div className="table-wrap" style={{ maxHeight: 380 }}>
      <table>
        <thead>
          <tr>
            <th>Period</th>
            <th className="num">Open</th>
            <th className="num">High</th>
            <th className="num">Low</th>
            <th className="num">Close</th>
            <th className="num">Change</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((b, i) => {
            const prev = rows[i + 1];
            const chg = prev ? b.close / prev.close - 1 : null;
            return (
              <tr key={b.key}>
                <td>{label(b)}</td>
                <td className="num">{level(b.open)}</td>
                <td className="num">{level(b.high)}</td>
                <td className="num">{level(b.low)}</td>
                <td className="num">{level(b.close)}</td>
                <td className={`num ${chg === null ? "" : chg > 0 ? "pos" : chg < 0 ? "neg" : ""}`}>{chg === null ? "—" : signedPct(chg, 2)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Pair({ k, v }: { k: string; v: string }) {
  return (
    <>
      <dt>{k}</dt>
      <dd>{v}</dd>
    </>
  );
}
