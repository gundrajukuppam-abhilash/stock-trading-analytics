"use client";

import { useMemo, useState } from "react";
import { analyze, type GroupStat } from "@/lib/analytics";
import { fmtDate, fmtMonth, inr, inrSigned, pct, pnlClass } from "@/lib/format";
import { istDate } from "@/lib/instruments";
import type { RoundTrip, Trade } from "@/lib/types";
import { DailyPnlBars, DrawdownChart, EquityCurve, GroupBars } from "./charts";
import { useZoom } from "./zoom";

type Period = "all" | "fy" | "lastfy" | "90" | "30";

/** Indian financial year (Apr–Mar) containing `d`, as [start, end] YYYY-MM-DD. */
function fyRange(d: Date, offset = 0): [string, string] {
  const y = (d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1) + offset;
  return [`${y}-04-01`, `${y + 1}-03-31`];
}

export default function AnalysisTab({ trades }: { trades: Trade[] }) {
  const [period, setPeriod] = useState<Period>("all");
  const [segment, setSegment] = useState("all");
  const [style, setStyle] = useState("all");

  const a = useMemo(() => {
    const now = new Date();
    let range: [string, string] = ["0000-00-00", "9999-99-99"];
    if (period === "fy") range = fyRange(now);
    if (period === "lastfy") range = fyRange(now, -1);
    if (period === "90" || period === "30") {
      const from = new Date(now.getTime() - Number(period) * 86_400_000);
      range = [from.toISOString().slice(0, 10), "9999-99-99"];
    }
    const filter = (rt: RoundTrip) => {
      const d = istDate(rt.exitTime);
      return (
        d >= range[0] &&
        d <= range[1] &&
        (segment === "all" || rt.instrument === segment) &&
        (style === "all" || (style === "intraday") === rt.intraday)
      );
    };
    return analyze(trades, filter);
  }, [trades, period, segment, style]);

  const eqZoom = useZoom(a.daily.length);
  const s = a.summary;
  if (trades.length === 0) {
    return <div className="empty">Upload a tradebook above to see your analysis.</div>;
  }

  const topSymbols = a.bySymbol.slice(0, 8);
  const bottomSymbols = a.bySymbol.filter((g) => g.pnl < 0).slice(-8).reverse();

  return (
    <div className="stack">
      <div className="filters" role="group" aria-label="Filters">
        <div className="chips scroll" role="tablist" aria-label="Period">
          {(
            [
              ["all", "All time"],
              ["fy", "This FY"],
              ["lastfy", "Last FY"],
              ["90", "90 days"],
              ["30", "30 days"],
            ] as [Period, string][]
          ).map(([k, l]) => (
            <button key={k} className="chip" role="tab" aria-selected={period === k} onClick={() => setPeriod(k)}>
              {l}
            </button>
          ))}
        </div>
        <select value={segment} onChange={(e) => setSegment(e.target.value)} aria-label="Instrument">
          <option value="all">All instruments</option>
          <option value="EQUITY">Equity</option>
          <option value="FUTURE">Futures</option>
          <option value="OPTION">Options</option>
        </select>
        <select value={style} onChange={(e) => setStyle(e.target.value)} aria-label="Style">
          <option value="all">Intraday + positional</option>
          <option value="intraday">Intraday only</option>
          <option value="positional">Positional only</option>
        </select>
        {s.trades > 0 && (
          <span className="muted small">
            {fmtDate(s.firstDate)} – {fmtDate(s.lastDate)} · {s.trades.toLocaleString("en-IN")} closed trades over{" "}
            {s.tradingDays} days
          </span>
        )}
      </div>

      {s.trades === 0 ? (
        <div className="empty card">No closed trades match these filters.</div>
      ) : (
        <>
          <div className="tiles">
            <Tile label="Net realised P&L" value={inrSigned(s.netPnl)} cls={pnlClass(s.netPnl)} sub={`Gross ${inrSigned(s.grossPnl)} · charges ≈ ${inr(s.charges)}`} />
            <Tile label="Win rate" value={pct(s.winRate)} sub={`${s.wins} wins · ${s.losses} losses`} />
            <Tile label="Profit factor" value={Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : "∞"} sub="Gross wins ÷ gross losses" />
            <Tile label="Average win" value={inrSigned(s.avgWin)} cls="pos" sub={`Avg loss ${inrSigned(s.avgLoss)} · expectancy ${inrSigned(s.expectancy)}/trade`} />
            <Tile label="Max drawdown" value={inr(s.maxDrawdown)} cls={s.maxDrawdown < 0 ? "neg" : ""} sub={`Green days ${s.greenDays}/${s.tradingDays}`} />
            <Tile label="Best / worst trade" value={`${inrSigned(s.largestWin)}`} cls="pos" sub={`Worst ${inrSigned(s.largestLoss)}`} />
          </div>

          {a.insights.length > 0 && (
            <section className="card">
              <h2 style={{ marginBottom: 12 }}>What stands out</h2>
              <div className="insights">
                {a.insights.map((i) => (
                  <div key={i.title} className={`insight ${i.tone}`}>
                    <div className="title">
                      <span aria-hidden>{i.tone === "good" ? "▲" : i.tone === "bad" ? "▼" : "●"}</span>
                      {i.title}
                    </div>
                    <div className="detail">{i.detail}</div>
                  </div>
                ))}
              </div>
            </section>
          )}

          <div className="grid grid-2">
          <div className="card">
            <div className="card-head">
              <h2>Cumulative P&amp;L</h2>
              <span className={`${pnlClass(s.netPnl)}`} style={{ fontWeight: 600 }}>
                {inrSigned(s.netPnl)}
              </span>
            </div>
            <EquityCurve data={a.daily} zoom={eqZoom} />
            <div className="muted small" style={{ margin: "8px 0 0 64px" }}>
              Drawdown (distance below previous peak)
            </div>
            <DrawdownChart data={a.daily} zoom={eqZoom} />
          </div>

          <div className="card">
            <div className="card-head">
              <h2>Daily P&amp;L</h2>
              <Legend />
            </div>
            <DailyPnlBars data={a.daily} />
          </div>
          </div>

          <div className="grid grid-2">
            <GroupCard title="Monthly P&L" data={a.monthly} vertical labelFormatter={fmtMonth} />
            <GroupCard title="By day of week" data={a.byWeekday} vertical />
            <GroupCard title="Top symbols" data={topSymbols} />
            <GroupCard title="Worst symbols" data={bottomSymbols} empty="No losing symbols 🎉" />
            <GroupCard title="By instrument" data={a.byInstrument} labelFormatter={(k) => k.charAt(0) + k.slice(1).toLowerCase()} />
            <GroupCard title="By holding period" data={a.byHolding} />
            <GroupCard title="Intraday vs positional" data={a.byStyle} />
            <GroupCard title="Long vs short" data={a.byDirection} />
          </div>

          <div className="card">
            <div className="card-head">
              <h2>Tax view (indicative)</h2>
              <span className="muted small">Not tax advice — confirm with your CA / Console tax P&amp;L</span>
            </div>
            <GroupTable data={a.taxBuckets} />
          </div>
        </>
      )}
    </div>
  );
}

function Tile({ label, value, sub, cls = "" }: { label: string; value: string; sub?: string; cls?: string }) {
  return (
    <div className="tile">
      <div className="label">{label}</div>
      <div className={`value ${cls}`}>{value}</div>
      {sub ? <div className="sub">{sub}</div> : null}
    </div>
  );
}

function Legend() {
  return (
    <div className="legend">
      <span>
        <i style={{ background: "var(--profit)" }} />
        Profit
      </span>
      <span>
        <i style={{ background: "var(--loss)" }} />
        Loss
      </span>
    </div>
  );
}

function GroupCard({
  title,
  data,
  vertical,
  labelFormatter,
  empty = "No data",
}: {
  title: string;
  data: GroupStat[];
  vertical?: boolean;
  labelFormatter?: (k: string) => string;
  empty?: string;
}) {
  const [asTable, setAsTable] = useState(false);
  return (
    <div className="card">
      <div className="card-head">
        <h2>{title}</h2>
        {data.length > 0 && (
          <button className="btn btn-sm" onClick={() => setAsTable(!asTable)}>
            {asTable ? "Chart" : "Table"}
          </button>
        )}
      </div>
      {data.length === 0 ? (
        <div className="empty">{empty}</div>
      ) : asTable ? (
        <GroupTable data={data} labelFormatter={labelFormatter} />
      ) : (
        <GroupBars data={data} vertical={vertical} labelFormatter={labelFormatter} />
      )}
    </div>
  );
}

function GroupTable({ data, labelFormatter = (k) => k }: { data: GroupStat[]; labelFormatter?: (k: string) => string }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th></th>
            <th className="num">Net P&amp;L</th>
            <th className="num">Trades</th>
            <th className="num">Win rate</th>
          </tr>
        </thead>
        <tbody>
          {data.map((g) => (
            <tr key={g.key}>
              <td>{labelFormatter(g.key)}</td>
              <td className={`num ${pnlClass(g.pnl)}`}>{inrSigned(g.pnl)}</td>
              <td className="num">{g.trades}</td>
              <td className="num">{pct(g.winRate)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
