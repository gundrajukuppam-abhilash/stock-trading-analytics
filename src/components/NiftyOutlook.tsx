"use client";

import { useEffect, useMemo, useState } from "react";
import { Area, CartesianGrid, ComposedChart, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { fmtDate, pct } from "@/lib/format";
import {
  activeSetups,
  baseOdds,
  buildContext,
  fan,
  findAnalogues,
  SETUPS,
  type SetupResult,
  setupOdds,
  type TrackRecord,
  trackRecord,
} from "@/lib/nifty-patterns";
import type { DailyBar } from "@/lib/nifty-stats";

const HORIZONS = [5, 10, 20];
const LOOKBACK = 20;
const MATCHES = 20;

const level = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 0 });
const signedPct = (f: number, d = 1) => `${f > 0 ? "+" : f < 0 ? "−" : ""}${pct(Math.abs(f), d)}`;
const pctTick = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${+Math.abs(v * 100).toFixed(1)}%`;
const AXIS = { stroke: "var(--text-2)", fontSize: 11, tickLine: false, axisLine: false } as const;

export default function PatternOutlook({ bars }: { bars: DailyBar[] }) {
  const [horizon, setHorizon] = useState(10);
  const [records, setRecords] = useState<Record<number, TrackRecord>>({});
  const [showAll, setShowAll] = useState(false);

  const ctx = useMemo(() => buildContext(bars), [bars]);
  const dates = useMemo(() => ctx.bars.map((b) => b.date), [ctx]);
  const t = ctx.closes.length - 1;
  const price = ctx.closes[t];

  const outlook = useMemo(() => {
    const analogues = findAnalogues(ctx.logs, dates, t, LOOKBACK, horizon, MATCHES);
    const ends = analogues.map((a) => Math.expm1(a.forward[horizon - 1])).sort((a, b) => a - b);
    const base = baseOdds(ctx, horizon);
    const active = new Set(activeSetups(ctx).map((s) => s.id));
    const setups = SETUPS.map((s) => setupOdds(ctx, s, horizon, base));
    return { analogues, fan: fan(analogues, horizon), up: ends.filter((r) => r > 0).length, base, active, setups };
  }, [ctx, dates, t, horizon]);

  // The walk-forward test takes a few hundred milliseconds, so run it after the page has painted.
  useEffect(() => {
    if (records[horizon]) return;
    const id = setTimeout(() => setRecords((r) => ({ ...r, [horizon]: trackRecord(ctx.logs, dates, LOOKBACK, horizon) })), 50);
    return () => clearTimeout(id);
  }, [ctx, dates, horizon, records]);

  const rec = records[horizon];
  const median = outlook.fan[horizon].p50;

  return (
    <div className="stack">
      <div className="seg" role="tablist" aria-label="Horizon">
        {HORIZONS.map((h) => (
          <button key={h} role="tab" aria-selected={horizon === h} onClick={() => setHorizon(h)}>
            Next {h} trading days
          </button>
        ))}
      </div>

      <div className="card" style={{ borderLeft: "4px solid var(--accent)" }}>
        <h2>Can past patterns predict where Nifty goes next?</h2>
        {rec ? (
          <>
            <p style={{ marginTop: 0 }}>
              We tested this exact method on <strong>{rec.tests.toLocaleString("en-IN")}</strong> past dates, using only the prices known on each date. It
              called the direction {horizon} days ahead correctly <strong>{pct(rec.hitRate, 0)}</strong> of the time. Simply assuming &ldquo;Nifty will
              be higher&rdquo; was right <strong>{pct(rec.alwaysUp, 0)}</strong> of the time over the same dates, and the size of its calls had a
              correlation of {rec.correlation.toFixed(2)} with what actually happened (0 means no link).
            </p>
            <p style={{ marginBottom: 0 }}>
              {rec.hitRate > rec.alwaysUp + 0.02 && rec.correlation > 0.1
                ? "It has shown a small edge, but treat it as one input among many."
                : "So far it has no real edge. Read the panels below as how similar situations played out, not as a forecast."}{" "}
              Even its most one-sided calls (top fifth) were right {pct(rec.confidentHitRate, 0)} of the time, against {pct(rec.confidentAlwaysUp, 0)} for
              &ldquo;always higher&rdquo; on those days.
            </p>
          </>
        ) : (
          <p className="muted" style={{ margin: 0 }}>
            Checking how well this method would have done in the past…
          </p>
        )}
      </div>

      <div className="grid grid-2">
        <div className="card">
          <div className="card-head">
            <h2>The {MATCHES} most similar past {LOOKBACK}-day paths</h2>
          </div>
          <AnalogueChart outlook={outlook} ctx={ctx} t={t} horizon={horizon} />
          <div className="legend" style={{ marginTop: 6, flexWrap: "wrap" }}>
            <span>
              <i style={{ background: "var(--series-1)" }} />
              Nifty, last {LOOKBACK} days
            </span>
            <span>
              <i style={{ background: "var(--text-2)", opacity: 0.5 }} />
              Similar past periods
            </span>
            <span>
              <i style={{ background: "none", borderTop: "2px dashed var(--text)", borderRadius: 0, height: 0, verticalAlign: 3 }} />
              Their median afterwards
            </span>
          </div>
        </div>

        <div className="card">
          <h2>What happened next in those {MATCHES} cases</h2>
          <div className="tiles" style={{ gridTemplateColumns: "1fr 1fr" }}>
            <div className="tile">
              <div className="label">Higher after {horizon} days</div>
              <div className="value">
                {outlook.up} of {MATCHES}
              </div>
              <div className="sub">Normally: {pct(outlook.base.upShare, 0)} of the time</div>
            </div>
            <div className="tile">
              <div className="label">Median move</div>
              <div className={`value ${median > 0 ? "pos" : median < 0 ? "neg" : ""}`}>{signedPct(median)}</div>
              <div className="sub">Normally: {signedPct(outlook.base.median)}</div>
            </div>
          </div>
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table>
              <thead>
                <tr>
                  <th>If it moved like…</th>
                  <th className="num">Move</th>
                  <th className="num">Nifty level</th>
                </tr>
              </thead>
              <tbody>
                {(
                  [
                    ["The best 10% of matches", outlook.fan[horizon].p90],
                    ["The upper quarter", outlook.fan[horizon].p75],
                    ["The middle match (median)", outlook.fan[horizon].p50],
                    ["The lower quarter", outlook.fan[horizon].p25],
                    ["The worst 10% of matches", outlook.fan[horizon].p10],
                  ] as [string, number][]
                ).map(([k, r]) => (
                  <tr key={k}>
                    <td>{k}</td>
                    <td className={`num ${r > 0 ? "pos" : r < 0 ? "neg" : ""}`}>{signedPct(r)}</td>
                    <td className="num">{level(price * (1 + r))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="muted small" style={{ marginTop: 8 }}>
            From the last close of {level(price)} on {fmtDate(dates[t])}. Twenty cases is a small sample: the range matters more than the middle.
          </div>
        </div>
      </div>

      <div className="card">
        <h2>Range those past matches imply</h2>
        <FanChart closes={ctx.closes} dates={dates} t={t} outlook={outlook} horizon={horizon} />
        <div className="legend" style={{ marginTop: 6, flexWrap: "wrap" }}>
          <span>
            <i style={{ background: "var(--series-1)" }} />
            Nifty close
          </span>
          <span>
            <i style={{ background: "var(--series-1)", opacity: 0.35 }} />
            Middle half of matches
          </span>
          <span>
            <i style={{ background: "var(--series-1)", opacity: 0.15 }} />
            Middle 80%
          </span>
          <span>
            <i style={{ background: "none", borderTop: "2px dashed var(--text)", borderRadius: 0, height: 0, verticalAlign: 3 }} />
            Median
          </span>
        </div>
      </div>

      <SetupsCard results={outlook.setups} active={outlook.active} horizon={horizon} base={outlook.base.upShare} showAll={showAll} setShowAll={setShowAll} />

      <MatchesCard outlook={outlook} ctx={ctx} horizon={horizon} />

      <p className="muted small" style={{ margin: 0 }}>
        How this works: the last {LOOKBACK} trading days of Nifty are compared with every earlier {LOOKBACK}-day stretch since 2007 by the shape and size of
        the price path. The {MATCHES} closest matches are kept, at least 5 days apart, and only those whose outcome was already known. Setup odds count every
        past day the setup was true. A setup is called better or worse than normal only when the gap is at least two standard errors, counting each
        episode once. History doesn&apos;t repeat exactly. This is education, not investment advice.
      </p>
    </div>
  );
}

type Outlook = {
  analogues: ReturnType<typeof findAnalogues>;
  fan: ReturnType<typeof fan>;
  up: number;
  base: ReturnType<typeof baseOdds>;
  active: Set<string>;
  setups: SetupResult[];
};
type Ctx = ReturnType<typeof buildContext>;

function AnalogueChart({ outlook, ctx, t, horizon }: { outlook: Outlook; ctx: Ctx; t: number; horizon: number }) {
  const data = useMemo(() => {
    const now = ctx.logs.slice(t - LOOKBACK + 1, t + 1).map((v) => Math.expm1(v - ctx.logs[t]));
    const rows: Record<string, number | null>[] = [];
    for (let x = -LOOKBACK + 1; x <= horizon; x++) {
      const row: Record<string, number | null> = { x };
      outlook.analogues.forEach((a, i) => {
        const end = a.path[LOOKBACK - 1];
        row[`a${i}`] = x <= 0 ? Math.expm1(a.path[LOOKBACK - 1 + x] - end) : Math.expm1(a.forward[x - 1]);
      });
      row.now = x <= 0 ? now[LOOKBACK - 1 + x] : null;
      row.med = x >= 0 ? outlook.fan[x].p50 : null;
      rows.push(row);
    }
    return rows;
  }, [outlook, ctx, t, horizon]);

  return (
    <ResponsiveContainer width="100%" height={260}>
      <LineChart data={data} margin={{ top: 18, right: 8, bottom: 0, left: 8 }}>
        <CartesianGrid vertical={false} stroke="var(--grid)" />
        <XAxis dataKey="x" {...AXIS} tickFormatter={(x) => (x === 0 ? "Today" : x > 0 ? `+${x}d` : `${x}d`)} interval="preserveStartEnd" minTickGap={16} />
        <YAxis {...AXIS} tickFormatter={pctTick} width={52} />
        <ReferenceLine x={0} stroke="var(--text-2)" strokeDasharray="3 3" label={{ value: "Today", position: "top", fontSize: 11, fill: "var(--text-2)" }} />
        <ReferenceLine y={0} stroke="var(--text-2)" strokeOpacity={0.4} />
        <Tooltip
          cursor={{ stroke: "var(--text-2)", strokeDasharray: "3 3" }}
          content={({ active, payload, label }) => {
            if (!active || !payload?.length) return null;
            const row = payload[0].payload as Record<string, number | null>;
            const x = Number(label);
            return (
              <div className="chart-tooltip">
                <div className="t">{x === 0 ? "Today" : x > 0 ? `${x} trading days ahead` : `${-x} trading days ago`}</div>
                {row.now !== null && (
                  <div>
                    <span className="muted">Nifty now: </span>
                    {pctTick(row.now)}
                  </div>
                )}
                {row.med !== null && (
                  <div>
                    <span className="muted">Median of matches: </span>
                    {pctTick(row.med)}
                  </div>
                )}
                <div className="muted small">Lines are % change relative to “today” (day 0).</div>
              </div>
            );
          }}
        />
        {outlook.analogues.map((_, i) => (
          <Line key={i} dataKey={`a${i}`} stroke="var(--text-2)" strokeOpacity={0.3} strokeWidth={1} dot={false} activeDot={false} isAnimationActive={false} />
        ))}
        <Line dataKey="med" stroke="var(--text)" strokeWidth={2} strokeDasharray="5 4" dot={false} isAnimationActive={false} connectNulls={false} />
        <Line dataKey="now" stroke="var(--series-1)" strokeWidth={2.5} dot={false} isAnimationActive={false} connectNulls={false} />
      </LineChart>
    </ResponsiveContainer>
  );
}

function FanChart({ closes, dates, t, outlook, horizon }: { closes: number[]; dates: string[]; t: number; outlook: Outlook; horizon: number }) {
  const data = useMemo(() => {
    const back = 60;
    const rows: { label: string; close: number | null; outer: [number, number] | null; inner: [number, number] | null; med: number | null }[] = [];
    for (let i = Math.max(0, t - back); i <= t; i++) {
      const last = i === t;
      rows.push({
        label: new Date(`${dates[i]}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" }),
        close: closes[i],
        outer: last ? [closes[t], closes[t]] : null,
        inner: last ? [closes[t], closes[t]] : null,
        med: last ? closes[t] : null,
      });
    }
    for (let h = 1; h <= horizon; h++) {
      const f = outlook.fan[h];
      const p = closes[t];
      rows.push({ label: `+${h}d`, close: null, outer: [p * (1 + f.p10), p * (1 + f.p90)], inner: [p * (1 + f.p25), p * (1 + f.p75)], med: p * (1 + f.p50) });
    }
    return rows;
  }, [closes, dates, t, outlook, horizon]);

  return (
    <ResponsiveContainer width="100%" height={280}>
      <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
        <CartesianGrid vertical={false} stroke="var(--grid)" />
        <XAxis dataKey="label" {...AXIS} interval="preserveStartEnd" minTickGap={24} />
        <YAxis {...AXIS} width={60} domain={["auto", "auto"]} tickFormatter={(v) => level(v)} />
        <Tooltip
          cursor={{ stroke: "var(--text-2)", strokeDasharray: "3 3" }}
          content={({ active, payload }) => {
            if (!active || !payload?.length) return null;
            const r = payload[0].payload as (typeof data)[number];
            return (
              <div className="chart-tooltip">
                <div className="t">{r.label.startsWith("+") ? `${r.label.slice(1, -1)} trading days ahead` : r.label}</div>
                {r.close !== null && (
                  <div>
                    <span className="muted">Close: </span>
                    {level(r.close)}
                  </div>
                )}
                {r.close === null && r.outer && r.inner && r.med !== null && (
                  <>
                    <div>
                      <span className="muted">Median: </span>
                      {level(r.med)}
                    </div>
                    <div>
                      <span className="muted">Middle half: </span>
                      {level(r.inner[0])}–{level(r.inner[1])}
                    </div>
                    <div>
                      <span className="muted">Middle 80%: </span>
                      {level(r.outer[0])}–{level(r.outer[1])}
                    </div>
                  </>
                )}
              </div>
            );
          }}
        />
        <Area dataKey="outer" stroke="none" fill="var(--series-1)" fillOpacity={0.15} isAnimationActive={false} />
        <Area dataKey="inner" stroke="none" fill="var(--series-1)" fillOpacity={0.3} isAnimationActive={false} />
        <Line dataKey="med" stroke="var(--text)" strokeWidth={2} strokeDasharray="5 4" dot={false} isAnimationActive={false} />
        <Line dataKey="close" stroke="var(--series-1)" strokeWidth={2} dot={false} isAnimationActive={false} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

const VERDICT: Record<SetupResult["verdict"], { text: string; tone: "good" | "bad" | "neutral" }> = {
  better: { text: "Better than normal", tone: "good" },
  worse: { text: "Worse than normal", tone: "bad" },
  same: { text: "No real difference", tone: "neutral" },
  too_few: { text: "Too few cases", tone: "neutral" },
};

function SetupsCard({
  results,
  active,
  horizon,
  base,
  showAll,
  setShowAll,
}: {
  results: SetupResult[];
  active: Set<string>;
  horizon: number;
  base: number;
  showAll: boolean;
  setShowAll: (v: boolean) => void;
}) {
  const [paOnly, setPaOnly] = useState(false);
  const pool = results.filter((r) => !paOnly || r.setup.priceAction);
  const rows = pool.filter((r) => showAll || active.has(r.setup.id));
  const anyReal = pool.some((r) => r.verdict === "better" || r.verdict === "worse");
  return (
    <div className="card">
      <div className="card-head">
        <h2>{showAll ? "All setups" : "Today's setups"} and what followed</h2>
        <button className="btn btn-sm" onClick={() => setShowAll(!showAll)}>
          {showAll ? "Only today's" : "Show all setups"}
        </button>
      </div>
      <div className="seg" role="tablist" aria-label="Setup type" style={{ marginBottom: 8 }}>
        <button role="tab" aria-selected={!paOnly} onClick={() => setPaOnly(false)}>
          All ({results.length})
        </button>
        <button role="tab" aria-selected={paOnly} onClick={() => setPaOnly(true)}>
          Price action only ({results.filter((r) => r.setup.priceAction).length})
        </button>
      </div>
      <div className="muted small" style={{ marginBottom: 8 }}>
        Normally Nifty is higher {horizon} trading days later on {pct(base, 0)} of days.{" "}
        {anyReal
          ? "Rows marked better or worse beat that by more than chance."
          : `None of the ${pool.length} setups tracked has shifted those odds by more than chance would.`}
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Setup</th>
              <th className="num">Days seen</th>
              <th className="num">Higher after {horizon}d</th>
              <th className="num">Median move</th>
              <th className="num">Middle 80%</th>
              <th>Verdict</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const v = VERDICT[r.verdict];
              return (
                <tr key={r.setup.id}>
                  <td style={{ whiteSpace: "normal", minWidth: 220 }}>
                    {r.setup.label}
                    {showAll && active.has(r.setup.id) && (
                      <>
                        {" "}
                        <span className="badge">today</span>
                      </>
                    )}
                    <div className="muted small">{r.setup.group}</div>
                  </td>
                  <td className="num">
                    {r.n.toLocaleString("en-IN")}
                    <div className="muted small">{r.independent} episodes</div>
                  </td>
                  <td className="num">{r.n ? pct(r.upShare, 0) : "—"}</td>
                  <td className={`num ${r.median > 0 ? "pos" : r.median < 0 ? "neg" : ""}`}>{r.n ? signedPct(r.median) : "—"}</td>
                  <td className="num">{r.n ? `${signedPct(r.p10)} to ${signedPct(r.p90)}` : "—"}</td>
                  <td>
                    <span className="status" style={{ borderColor: v.tone === "good" ? "var(--profit)" : v.tone === "bad" ? "var(--loss)" : "var(--border)" }}>
                      <span aria-hidden style={{ color: v.tone === "good" ? "var(--profit)" : v.tone === "bad" ? "var(--loss)" : "var(--text-2)" }}>
                        {v.tone === "good" ? "▲" : v.tone === "bad" ? "▼" : "◆"}
                      </span>
                      {v.text}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length === 0 && <div className="empty">No tracked setup is active today.</div>}
    </div>
  );
}

function MatchesCard({ outlook, ctx, horizon }: { outlook: Outlook; ctx: Ctx; horizon: number }) {
  return (
    <div className="card">
      <h2>The matching periods</h2>
      <div className="table-wrap" style={{ maxHeight: 360 }}>
        <table>
          <thead>
            <tr>
              <th>Period ending</th>
              <th className="num">Nifty then</th>
              <th className="num">Its 20-day move</th>
              <th className="num">Next {horizon} days</th>
              <th className="num">Closeness</th>
            </tr>
          </thead>
          <tbody>
            {outlook.analogues.map((a, i) => {
              const fwd = Math.expm1(a.forward[horizon - 1]);
              const own = Math.expm1(a.path[LOOKBACK - 1]);
              return (
                <tr key={a.end}>
                  <td>{fmtDate(a.date)}</td>
                  <td className="num">{level(ctx.closes[a.end])}</td>
                  <td className="num">{signedPct(own)}</td>
                  <td className={`num ${fwd > 0 ? "pos" : fwd < 0 ? "neg" : ""}`}>{signedPct(fwd)}</td>
                  <td className="num">#{i + 1} · ±{pct(a.distance, 2)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="muted small" style={{ marginTop: 8 }}>
        Closeness is the typical daily gap between that period&apos;s path and the last 20 days&apos; path. Smaller means more alike.
      </div>
    </div>
  );
}
