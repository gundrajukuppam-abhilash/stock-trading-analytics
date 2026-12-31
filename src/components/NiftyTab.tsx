"use client";

import { useEffect, useMemo, useState } from "react";
import { fmtDate, fmtMonth, pct, pnlClass } from "@/lib/format";
import {
  type DailyBar,
  type Move,
  type MoveStats,
  PERIOD_LABEL,
  PERIOD_NOUN,
  type PeriodKind,
  histogram,
  moveStats,
  normalWithin,
  periodMoves,
  yearly,
} from "@/lib/nifty-stats";
import { ReturnHistogram, YearlySigma } from "./charts";
import NiftyChannels from "./NiftyChannels";
import OptionsOI from "./OptionsOI";
import WhatsMoving from "./WhatsMoving";

const KINDS: PeriodKind[] = ["day", "week", "month"];
const BUCKET_WIDTH: Record<PeriodKind, number> = { day: 0.005, week: 0.01, month: 0.02 };
const ADJECTIVE: Record<PeriodKind, string> = { day: "daily", week: "weekly", month: "monthly" };
const RANGES: [string, string][] = [
  ["all", "All history"],
  ["20", "Last 20 years"],
  ["10", "Last 10 years"],
  ["5", "Last 5 years"],
  ["3", "Last 3 years"],
  ["1", "Last 1 year"],
];

const pts = (n: number) => Math.round(n).toLocaleString("en-IN");
const signedPct = (f: number, d = 2) => `${f > 0 ? "+" : f < 0 ? "−" : ""}${pct(Math.abs(f), d)}`;
const level = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 0 });

function when(m: Move, kind: PeriodKind): string {
  if (kind === "day") return fmtDate(m.end);
  if (kind === "month") return fmtMonth(m.key);
  return `Week of ${fmtDate(m.start)}`;
}

type Section = "moves" | "channels" | "oi";
const SECTIONS: [Section, string][] = [
  ["moves", "What's moving"],
  ["channels", "Trade setups"],
  ["oi", "Options OI"],
];

const SECTION_STORE = "tl_nifty_section";

export default function NiftyTab({ funds = null }: { funds?: number | null }) {
  const [bars, setBars] = useState<DailyBar[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [section, setSectionState] = useState<Section>("moves");
  // Opens where you left off; a link can ask for a section with ?tab=channels, ?tab=moves or ?tab=oi.
  const setSection = (v: Section) => {
    setSectionState(v);
    try {
      localStorage.setItem(SECTION_STORE, v);
    } catch {
      /* private mode */
    }
  };
  useEffect(() => {
    const asked = new URLSearchParams(location.search).get("tab");
    const saved = (() => {
      try {
        return localStorage.getItem(SECTION_STORE);
      } catch {
        return null;
      }
    })();
    const pick = SECTIONS.find(([k]) => k === asked)?.[0] ?? SECTIONS.find(([k]) => k === saved)?.[0];
    if (pick) setSectionState(pick);
  }, []);

  useEffect(() => {
    let live = true;
    fetch("/api/nifty/history")
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(json.error ?? "Could not load Nifty prices");
        if (live) setBars(json.bars);
      })
      .catch((e) => live && setError(e instanceof Error ? e.message : "Could not load Nifty prices"));
    return () => {
      live = false;
    };
  }, []);

  if (error) {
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
  if (!bars || bars.length < 300) return <div className="empty">Loading Nifty 50 history…</div>;

  return (
    <div className="stack">
      <div className="seg seg-lg" role="tablist" aria-label="Nifty analysis section">
        {SECTIONS.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={section === k} onClick={() => setSection(k)}>
            {label}
          </button>
        ))}
      </div>
      {section === "moves" && (
        <>
          <WhatsMoving bars={bars} />
          <details className="card">
            <summary style={{ cursor: "pointer", fontWeight: 600 }}>σ deep dive: how big Nifty&apos;s moves are, by year and range</summary>
            <div style={{ marginTop: 16 }}>
              <MovesSection bars={bars} />
            </div>
          </details>
        </>
      )}
      {section === "channels" && <NiftyChannels funds={funds} />}
      {section === "oi" && <OptionsOI />}
    </div>
  );
}

function MovesSection({ bars }: { bars: DailyBar[] }) {
  const [range, setRange] = useState("all");
  const [kind, setKind] = useState<PeriodKind>("day");

  const view = useMemo(() => {
    if (bars.length < 30) return null;
    const lastDate = bars[bars.length - 1].date;
    const cutoff = range === "all" ? "" : `${Number(lastDate.slice(0, 4)) - Number(range)}${lastDate.slice(4)}`;
    // Keep one bar before the cut-off so the first period in range still has a previous close.
    const start = Math.max(0, bars.findIndex((b) => b.date >= cutoff) - 1);
    const inRange = bars.slice(start);
    const per = Object.fromEntries(
      KINDS.map((k) => {
        const moves = periodMoves(inRange, k).filter((m) => m.start >= cutoff);
        return [k, { moves, stats: moveStats(moves, k) }];
      }),
    ) as Record<PeriodKind, { moves: Move[]; stats: MoveStats | null }>;
    return { per, first: per.day.moves[0]?.start ?? inRange[0].date, last: bars[bars.length - 1] };
  }, [bars, range]);

  if (!view) return <div className="empty">Loading Nifty 50 history…</div>;

  const { per, last } = view;
  const sel = per[kind];

  return (
    <div className="stack">
      <div className="filters">
        <select value={range} onChange={(e) => setRange(e.target.value)} aria-label="Period">
          {RANGES.map(([v, l]) => (
            <option key={v} value={v}>
              {l}
            </option>
          ))}
        </select>
        <span className="muted small">
          NIFTY 50 · {fmtDate(view.first)} – {fmtDate(last.date)} · {per.day.moves.length.toLocaleString("en-IN")} trading days · last close{" "}
          <strong style={{ color: "var(--text)" }}>{level(last.close)}</strong>
        </span>
      </div>

      <div className="grid grid-3">
        {KINDS.map((k) => (
          <SummaryCard key={k} kind={k} stats={per[k].stats} price={last.close} />
        ))}
      </div>

      <SigmaExplainer kind={kind} stats={sel.stats} price={last.close} />

      <div className="seg" role="tablist" aria-label="Move size">
        {KINDS.map((k) => (
          <button key={k} role="tab" aria-selected={kind === k} onClick={() => setKind(k)}>
            {PERIOD_LABEL[k]} moves
          </button>
        ))}
      </div>

      {sel.stats ? <Detail kind={kind} moves={sel.moves} stats={sel.stats} price={last.close} /> : <div className="empty card">Not enough data in this range.</div>}

      <p className="muted small" style={{ margin: 0 }}>
        Moves are close-to-close: each {kind === "day" ? "day" : kind === "week" ? "week (Mon–Fri)" : "calendar month"} is measured from the previous one&apos;s
        closing level. Prices are end-of-day index levels and refresh a few times a day. For education only, not investment advice.
      </p>
    </div>
  );
}

function SummaryCard({ kind, stats, price }: { kind: PeriodKind; stats: MoveStats | null; price: number }) {
  const noun = PERIOD_NOUN[kind];
  if (!stats) {
    return (
      <div className="card">
        <h2>{PERIOD_LABEL[kind]} move</h2>
        <div className="muted">Not enough data in this range.</div>
      </div>
    );
  }
  return (
    <div className="card">
      <div className="card-head">
        <h2>{PERIOD_LABEL[kind]} move</h2>
        <span className="muted small">{stats.n.toLocaleString("en-IN")} {noun}s</span>
      </div>
      <div className="label muted small">Standard deviation (1σ)</div>
      <div className="stat-big">{pct(stats.stdev, 2)}</div>
      <div className="muted small" style={{ marginBottom: 12 }}>
        ≈ ±{pts(stats.stdev * price)} points at today&apos;s level
      </div>
      <dl className="kv">
        <dt>Average move (up or down)</dt>
        <dd>±{pct(stats.meanAbs, 2)}</dd>
        <dt>Average high–low range</dt>
        <dd>{pct(stats.meanRange, 2)}</dd>
        <dt>{noun.charAt(0).toUpperCase() + noun.slice(1)}s that closed up</dt>
        <dd>{pct(stats.upShare, 0)}</dd>
        <dt>Biggest rise</dt>
        <dd>
          <span className="pos">{signedPct(stats.best.ret, 1)}</span> <span className="muted small">{when(stats.best, kind)}</span>
        </dd>
        <dt>Biggest fall</dt>
        <dd>
          <span className="neg">{signedPct(stats.worst.ret, 1)}</span> <span className="muted small">{when(stats.worst, kind)}</span>
        </dd>
      </dl>
    </div>
  );
}

function SigmaExplainer({ kind, stats, price }: { kind: PeriodKind; stats: MoveStats | null; price: number }) {
  if (!stats) return null;
  const noun = PERIOD_NOUN[kind];
  const one = stats.stdev * price;
  return (
    <div className="card callout">
      <h2>What is standard deviation?</h2>
      <p style={{ marginTop: 0 }}>
        Standard deviation (σ, &ldquo;sigma&rdquo;) measures how far a typical {noun}&apos;s move lands from the average move. It is the market&apos;s
        &ldquo;normal amount of wobble&rdquo;: a small σ means calm, a large σ means volatile.
      </p>
      <p>
        For Nifty, the average {noun} moves {signedPct(stats.mean, 2)} and σ is <strong>{pct(stats.stdev, 2)}</strong>. At today&apos;s level of{" "}
        {level(price)}, that is about <strong>±{pts(one)} points</strong>. If moves followed a bell curve, about 68% of {noun}s would stay within ±1σ (
        {level(price - one)} to {level(price + one)}) and 95% within ±2σ. In practice, Nifty stayed within ±1σ on{" "}
        <strong>{pct(stats.within1, 0)}</strong> of {noun}s and within ±2σ on <strong>{pct(stats.within2, 0)}</strong>.
      </p>
      <p style={{ marginBottom: 0 }}>
        Real markets have <em>fat tails</em>: moves beyond ±3σ should happen on about 0.3% of {noun}s, but happened on{" "}
        <strong>{pct(stats.beyond3, 1)}</strong>. So use σ as a guide to a normal {noun}, not a limit on the worst case. Traders use it to size stop-losses, judge
        option strikes, and to spot when the market is unusually quiet or wild.
      </p>
    </div>
  );
}

function Detail({ kind, moves, stats, price }: { kind: PeriodKind; moves: Move[]; stats: MoveStats; price: number }) {
  const noun = PERIOD_NOUN[kind];
  const buckets = useMemo(() => histogram(moves, stats, BUCKET_WIDTH[kind]), [moves, stats, kind]);
  const years = useMemo(() => yearly(moves), [moves]);
  const [yearTable, setYearTable] = useState(false);
  const biggest = useMemo(() => {
    const sorted = [...moves].sort((a, b) => b.ret - a.ret);
    return { up: sorted.slice(0, 10), down: sorted.slice(-10).reverse() };
  }, [moves]);

  return (
    <div className="stack">
      <div className="card">
        <div className="card-head">
          <h2>How big are {ADJECTIVE[kind]} moves?</h2>
          <div className="legend">
            <span>
              <i style={{ background: "var(--profit)" }} />
              Up {noun}s
            </span>
            <span>
              <i style={{ background: "var(--loss)" }} />
              Down {noun}s
            </span>
            <span>
              <i style={{ background: "none", borderTop: "2px dashed var(--text)", borderRadius: 0, height: 0, verticalAlign: 3 }} />
              Bell curve with same σ
            </span>
          </div>
        </div>
        <ReturnHistogram data={buckets} total={stats.n} noun={noun.charAt(0).toUpperCase() + noun.slice(1)} />
        <div className="muted small">
          Where a bar rises above the dashed curve, Nifty had more of those {noun}s than a bell curve with the same σ predicts. That usually
          happens in the middle (quiet {noun}s) and at the far ends (shocks).
        </div>
      </div>

      <div className="grid grid-2">
        <div className="card">
          <h2>How often does Nifty stay inside its σ?</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Band</th>
                  <th className="num">Bell curve says</th>
                  <th className="num">Nifty actually</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td>Within ±1σ ({pct(stats.stdev, 2)})</td>
                  <td className="num">{pct(normalWithin(1), 1)}</td>
                  <td className="num">{pct(stats.within1, 1)}</td>
                </tr>
                <tr>
                  <td>Within ±2σ ({pct(2 * stats.stdev, 2)})</td>
                  <td className="num">{pct(normalWithin(2), 1)}</td>
                  <td className="num">{pct(stats.within2, 1)}</td>
                </tr>
                <tr>
                  <td>Beyond ±3σ ({pct(3 * stats.stdev, 2)})</td>
                  <td className="num">{pct(1 - normalWithin(3), 2)}</td>
                  <td className="num">{pct(stats.beyond3, 2)}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <dl className="kv" style={{ marginTop: 12 }}>
            <dt>Middle 90% of {noun}s</dt>
            <dd>
              {signedPct(stats.p5)} to {signedPct(stats.p95)}
            </dd>
            <dt>Median {noun}</dt>
            <dd>{signedPct(stats.median)}</dd>
            <dt>Annualised volatility</dt>
            <dd>{pct(stats.annualised, 1)}</dd>
            <dt title="Negative means big falls are more extreme than big rises">Skew</dt>
            <dd>{stats.skew.toFixed(2)}</dd>
            <dt title="Above 0 means more extreme moves than a bell curve">Excess kurtosis (fat tails)</dt>
            <dd>{stats.excessKurtosis.toFixed(1)}</dd>
          </dl>
        </div>

        <div className="card">
          <h2>Expected {noun} range from today</h2>
          <div className="muted small" style={{ marginBottom: 8 }}>
            From the last close of {level(price)}, using σ = {pct(stats.stdev, 2)} and ignoring drift.
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Band</th>
                  <th className="num">Points</th>
                  <th className="num">Low</th>
                  <th className="num">High</th>
                  <th className="num">Held in the past</th>
                </tr>
              </thead>
              <tbody>
                {[1, 2, 3].map((k) => {
                  const d = k * stats.stdev * price;
                  const held = k === 3 ? 1 - stats.beyond3 : k === 2 ? stats.within2 : stats.within1;
                  return (
                    <tr key={k}>
                      <td>±{k}σ</td>
                      <td className="num">±{pts(d)}</td>
                      <td className="num">{level(price - d)}</td>
                      <td className="num">{level(price + d)}</td>
                      <td className="num">{pct(held, 1)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {years.length > 1 && (
        <div className="card">
          <div className="card-head">
            <h2>Volatility by year (σ of {ADJECTIVE[kind]} moves)</h2>
            <button className="btn btn-sm" onClick={() => setYearTable(!yearTable)}>
              {yearTable ? "Chart" : "Table"}
            </button>
          </div>
          {yearTable ? (
            <div className="table-wrap" style={{ maxHeight: 360 }}>
              <table>
                <thead>
                  <tr>
                    <th>Year</th>
                    <th className="num">{PERIOD_LABEL[kind]} σ</th>
                    <th className="num">Average {noun} move</th>
                    <th className="num">{noun.charAt(0).toUpperCase() + noun.slice(1)}s</th>
                    <th className="num">Nifty that year</th>
                  </tr>
                </thead>
                <tbody>
                  {[...years].reverse().map((y) => (
                    <tr key={y.year}>
                      <td>{y.year}</td>
                      <td className="num">{pct(y.stdev, 2)}</td>
                      <td className="num">±{pct(y.meanAbs, 2)}</td>
                      <td className="num">{y.n}</td>
                      <td className={`num ${pnlClass(y.ret)}`}>{signedPct(y.ret, 1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <YearlySigma data={years} noun={noun} adjective={ADJECTIVE[kind]} />
          )}
        </div>
      )}

      <div className="grid grid-2">
        <MoveTable title={`Biggest ${ADJECTIVE[kind]} rises`} moves={biggest.up} kind={kind} stats={stats} />
        <MoveTable title={`Biggest ${ADJECTIVE[kind]} falls`} moves={biggest.down} kind={kind} stats={stats} />
      </div>
    </div>
  );
}

function MoveTable({ title, moves, kind, stats }: { title: string; moves: Move[]; kind: PeriodKind; stats: MoveStats }) {
  return (
    <div className="card">
      <h2>{title}</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>When</th>
              <th className="num">Move</th>
              <th className="num">Points</th>
              <th className="num">In σ</th>
              <th className="num">Close</th>
            </tr>
          </thead>
          <tbody>
            {moves.map((m) => (
              <tr key={m.key}>
                <td>{when(m, kind)}</td>
                <td className={`num ${pnlClass(m.ret)}`}>{signedPct(m.ret)}</td>
                <td className={`num ${pnlClass(m.points)}`}>
                  {m.points > 0 ? "+" : "−"}
                  {pts(Math.abs(m.points))}
                </td>
                <td className="num">{((m.ret - stats.mean) / stats.stdev).toFixed(1).replace("-", "−")}σ</td>
                <td className="num">{level(m.close)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
