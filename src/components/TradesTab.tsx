"use client";

import { useMemo, useState } from "react";
import { matchTrades } from "@/lib/analytics";
import { fmtDate, inr, inrSigned, pnlClass } from "@/lib/format";
import type { RoundTrip, Trade } from "@/lib/types";
import ListRow from "./ListRow";

const PAGE = 100;

export default function TradesTab({ trades }: { trades: Trade[] }) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState("all");
  const [style, setStyle] = useState<"all" | "intraday" | "positional">("all");
  const [limit, setLimit] = useState(PAGE);

  const match = useMemo(() => matchTrades(trades), [trades]);
  const rows = useMemo(() => {
    const q = query.trim().toUpperCase();
    return [...match.roundTrips]
      .filter(
        (r) =>
          (!q || r.symbol.includes(q)) &&
          (result === "all" || (result === "win") === r.netPnl > 0) &&
          (style === "all" || (style === "intraday") === r.intraday),
      )
      .sort((a, b) => b.exitTime.localeCompare(a.exitTime));
  }, [match, query, result, style]);
  const wins = rows.filter((r) => r.netPnl > 0).length;
  const net = rows.reduce((a, r) => a + r.netPnl, 0);

  if (trades.length === 0) return <div className="empty">No trades yet — upload a tradebook on the P&amp;L analysis tab.</div>;

  return (
    <div className="stack">
      <div className="filters" style={{ marginBottom: 0 }}>
        <label className="search">
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-4-4" />
          </svg>
          <input placeholder="Search symbol" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search symbol" />
        </label>
        <div className="chips scroll">
          {(
            [
              ["all", "All"],
              ["win", "Winners"],
              ["loss", "Losers"],
            ] as const
          ).map(([k, l]) => (
            <button key={k} className="chip" aria-pressed={result === k} onClick={() => setResult(k)}>
              {l}
            </button>
          ))}
          {(
            [
              ["intraday", "Intraday"],
              ["positional", "Positional"],
            ] as const
          ).map(([k, l]) => (
            <button key={k} className="chip" aria-pressed={style === k} onClick={() => setStyle(style === k ? "all" : k)}>
              {l}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <button className="btn btn-sm desk-only" onClick={() => downloadCsv(rows)}>
          Export CSV
        </button>
      </div>

      <div className="tiles">
        <div className="tile">
          <div className="label">Closed trades</div>
          <div className="value">{rows.length.toLocaleString("en-IN")}</div>
        </div>
        <div className="tile">
          <div className="label">Winners</div>
          <div className="value pos">{wins}</div>
          <div className="sub">{rows.length ? Math.round((wins / rows.length) * 100) : 0}%</div>
        </div>
        <div className="tile">
          <div className="label">Losers</div>
          <div className="value neg">{rows.length - wins}</div>
          <div className="sub">{rows.length ? Math.round(((rows.length - wins) / rows.length) * 100) : 0}%</div>
        </div>
        <div className="tile">
          <div className="label">Net after charges</div>
          <div className={`value ${pnlClass(net)}`}>{inrSigned(net)}</div>
        </div>
      </div>

      <div className="card phone-only">
        {rows.slice(0, limit).map((r, i) => (
          <ListRow
            key={i}
            title={r.symbol}
            sub={`${fmtDate(r.exitTime)} · ${r.direction === "LONG" ? "Long" : "Short"} ${r.quantity} · ${inr(r.entryPrice, true)} → ${inr(r.exitPrice, true)} · ${r.intraday ? "intraday" : `${r.holdingDays}d`}`}
            value={<span className={pnlClass(r.netPnl)}>{inrSigned(r.netPnl)}</span>}
            note={`charges ${inr(r.charges)}`}
          />
        ))}
      </div>
      <div className="card desk-only" style={{ padding: 0 }}>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Exit</th>
                <th>Symbol</th>
                <th>Side</th>
                <th className="num">Qty</th>
                <th className="num">Entry</th>
                <th className="num">Exit</th>
                <th className="num">Held</th>
                <th className="num">Gross</th>
                <th className="num">Charges≈</th>
                <th className="num">Net</th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, limit).map((r, i) => (
                <tr key={i}>
                  <td>{fmtDate(r.exitTime)}</td>
                  <td>
                    {r.symbol} <span className="badge">{r.instrument.toLowerCase()}</span>
                  </td>
                  <td>{r.direction === "LONG" ? "Long" : "Short"}</td>
                  <td className="num">{r.quantity}</td>
                  <td className="num">{inr(r.entryPrice, true)}</td>
                  <td className="num">{inr(r.exitPrice, true)}</td>
                  <td className="num">{r.intraday ? "Intraday" : `${r.holdingDays}d`}</td>
                  <td className={`num ${pnlClass(r.grossPnl)}`}>{inrSigned(r.grossPnl)}</td>
                  <td className="num muted">{inr(r.charges)}</td>
                  <td className={`num ${pnlClass(r.netPnl)}`}>{inrSigned(r.netPnl)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      {rows.length > limit && (
        <button className="btn" onClick={() => setLimit(limit + PAGE)}>
          Show more
        </button>
      )}

      {match.openLots.length > 0 && (
        <div className="card">
          <h2>Still open (from your trade history)</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Since</th>
                  <th>Symbol</th>
                  <th>Side</th>
                  <th className="num">Qty</th>
                  <th className="num">Price</th>
                </tr>
              </thead>
              <tbody>
                {match.openLots.map((l, i) => (
                  <tr key={i}>
                    <td>{fmtDate(l.time)}</td>
                    <td>{l.symbol}</td>
                    <td>{l.direction === "LONG" ? "Long" : "Short"}</td>
                    <td className="num">{l.quantity}</td>
                    <td className="num">{inr(l.price, true)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

function downloadCsv(rows: RoundTrip[]) {
  const header = ["symbol", "instrument", "direction", "quantity", "entry_time", "entry_price", "exit_time", "exit_price", "holding_days", "gross_pnl", "est_charges", "net_pnl"];
  const lines = rows.map((r) =>
    [r.symbol, r.instrument, r.direction, r.quantity, r.entryTime, r.entryPrice, r.exitTime, r.exitPrice, r.holdingDays, r.grossPnl, r.charges, r.netPnl].join(","),
  );
  const blob = new Blob([[header.join(","), ...lines].join("\n")], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "round-trips.csv";
  a.click();
  URL.revokeObjectURL(a.href);
}
