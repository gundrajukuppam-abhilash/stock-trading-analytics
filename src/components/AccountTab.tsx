"use client";

import { inr, inrSigned, pct, pnlClass } from "@/lib/format";
import type { Overview } from "./Dashboard";

export default function AccountTab({ overview, onRefresh }: { overview: Overview; onRefresh?: () => void }) {
  const { holdings, positions, orders, margins } = overview;

  const invested = holdings.reduce((s, h) => s + h.average_price * (h.quantity + h.t1_quantity), 0);
  const current = holdings.reduce((s, h) => s + h.last_price * (h.quantity + h.t1_quantity), 0);
  const holdingsPnl = holdings.reduce((s, h) => s + h.pnl, 0);
  const dayChange = holdings.reduce((s, h) => s + h.day_change * (h.quantity + h.t1_quantity), 0);
  const positionsPnl = positions.net.reduce((s, p) => s + p.pnl, 0);
  const rejected = orders.filter((o) => o.status === "REJECTED");

  return (
    <div className="stack">
      <div className="tiles">
        <Tile label="Available margin (equity)" value={inr(margins.equity?.net ?? 0)} sub={margins.commodity ? `Commodity ${inr(margins.commodity.net)}` : undefined} />
        <Tile label="Holdings value" value={inr(current)} sub={`Invested ${inr(invested)}`} />
        <Tile label="Holdings P&L" value={inrSigned(holdingsPnl)} cls={pnlClass(holdingsPnl)} sub={invested ? pct(holdingsPnl / invested, 1) : undefined} />
        <Tile label="Day's change (holdings)" value={inrSigned(dayChange)} cls={pnlClass(dayChange)} />
        <Tile label="Open positions P&L" value={inrSigned(positionsPnl)} cls={pnlClass(positionsPnl)} sub={`${positions.net.filter((p) => p.quantity !== 0).length} open`} />
        <Tile label="Today's orders" value={String(orders.length)} sub={rejected.length ? `${rejected.length} rejected` : "None rejected"} />
      </div>

      {onRefresh && (
        <div>
          <button className="btn btn-sm" onClick={onRefresh}>
            Refresh from Zerodha
          </button>
        </div>
      )}

      <div className="card">
        <h2>Holdings</h2>
        {holdings.length === 0 ? (
          <div className="empty">No holdings.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th className="num">Qty</th>
                  <th className="num">Avg cost</th>
                  <th className="num">LTP</th>
                  <th className="num">Current value</th>
                  <th className="num">P&amp;L</th>
                  <th className="num">Net chg</th>
                  <th className="num">Day chg</th>
                </tr>
              </thead>
              <tbody>
                {[...holdings]
                  .sort((a, b) => b.last_price * b.quantity - a.last_price * a.quantity)
                  .map((h) => {
                    const qty = h.quantity + h.t1_quantity;
                    const chg = h.average_price ? (h.last_price - h.average_price) / h.average_price : 0;
                    return (
                      <tr key={h.tradingsymbol + h.exchange}>
                        <td>{h.tradingsymbol}</td>
                        <td className="num">{qty}</td>
                        <td className="num">{inr(h.average_price, true)}</td>
                        <td className="num">{inr(h.last_price, true)}</td>
                        <td className="num">{inr(h.last_price * qty)}</td>
                        <td className={`num ${pnlClass(h.pnl)}`}>{inrSigned(h.pnl)}</td>
                        <td className={`num ${pnlClass(chg)}`}>{pct(chg, 2)}</td>
                        <td className={`num ${pnlClass(h.day_change_percentage)}`}>{h.day_change_percentage.toFixed(2)}%</td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card">
        <h2>Positions</h2>
        {positions.net.length === 0 ? (
          <div className="empty">No positions today.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Instrument</th>
                  <th>Product</th>
                  <th className="num">Qty</th>
                  <th className="num">Avg</th>
                  <th className="num">LTP</th>
                  <th className="num">P&amp;L</th>
                  <th className="num">M2M</th>
                </tr>
              </thead>
              <tbody>
                {positions.net.map((p) => (
                  <tr key={p.tradingsymbol + p.product}>
                    <td>
                      {p.tradingsymbol} <span className="badge">{p.exchange}</span>
                    </td>
                    <td>{p.product}</td>
                    <td className="num">{p.quantity}</td>
                    <td className="num">{inr(p.average_price, true)}</td>
                    <td className="num">{inr(p.last_price, true)}</td>
                    <td className={`num ${pnlClass(p.pnl)}`}>{inrSigned(p.pnl)}</td>
                    <td className={`num ${pnlClass(p.m2m)}`}>{inrSigned(p.m2m)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card">
        <h2>Today&apos;s orders</h2>
        {orders.length === 0 ? (
          <div className="empty">No orders today.</div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Instrument</th>
                  <th>Type</th>
                  <th className="num">Qty</th>
                  <th className="num">Avg price</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {[...orders].reverse().map((o) => (
                  <tr key={o.order_id}>
                    <td>{o.order_timestamp?.slice(11, 19)}</td>
                    <td>{o.tradingsymbol}</td>
                    <td className={o.transaction_type === "BUY" ? "pos" : "neg"}>
                      {o.transaction_type} <span className="badge">{o.order_type}</span>
                    </td>
                    <td className="num">
                      {o.filled_quantity}/{o.quantity}
                    </td>
                    <td className="num">{o.average_price ? inr(o.average_price, true) : "—"}</td>
                    <td title={o.status_message ?? undefined}>
                      <span className={o.status === "REJECTED" ? "neg" : o.status === "COMPLETE" ? "pos" : "muted"}>{o.status}</span>
                      {o.status_message ? <span className="muted small"> · {o.status_message}</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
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
