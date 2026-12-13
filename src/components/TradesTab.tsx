"use client";

import { useMemo, useState } from "react";
import { matchTrades } from "@/lib/analytics";
import { fmtDate, inr, inrSigned, pnlClass } from "@/lib/format";
import type { RoundTrip, Trade } from "@/lib/types";

const PAGE = 100;

export default function TradesTab({ trades }: { trades: Trade[] }) {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState("all");
  const [limit, setLimit] = useState(PAGE);

  const match = useMemo(() => matchTrades(trades), [trades]);
  const rows = useMemo(() => {
    const q = query.trim().toUpperCase();
    return [...match.roundTrips]
      .filter((r) => (!q || r.symbol.includes(q)) && (result === "all" || (result === "win") === r.netPnl > 0))
      .sort((a, b) => b.exitTime.localeCompare(a.exitTime));
  }, [match, query, result]);

  if (trades.length === 0) return <div className="empty">No trades yet — upload a tradebook on the P&amp;L analysis tab.</div>;

  return (
    <div className="stack">
      <div className="filters">
        <input placeholder="Search symbol" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search symbol" />
        <select value={result} onChange={(e) => setResult(e.target.value)} aria-label="Result">
          <option value="all">Winners + losers</option>
          <option value="win">Winners</option>
          <option value="loss">Losers</option>
        </select>
        <span className="muted small">{rows.length.toLocaleString("en-IN")} closed trades</span>
        <span className="spacer" />
        <button className="btn btn-sm" onClick={() => downloadCsv(rows)}>
          Export CSV
        </button>
      </div>

      <div className="card" style={{ padding: 0 }}>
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
