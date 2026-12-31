"use client";

import { inr, inrSigned, pct, pnlClass } from "@/lib/format";
import type { Overview } from "./Dashboard";
import ListRow from "./ListRow";

export default function AccountTab({ overview, onRefresh }: { overview: Overview; onRefresh?: () => void }) {
  const { holdings, positions, orders, margins } = overview;

  const invested = holdings.reduce((s, h) => s + h.average_price * (h.quantity + h.t1_quantity), 0);
  const current = holdings.reduce((s, h) => s + h.last_price * (h.quantity + h.t1_quantity), 0);
  const holdingsPnl = holdings.reduce((s, h) => s + h.pnl, 0);
  const dayChange = holdings.reduce((s, h) => s + h.day_change * (h.quantity + h.t1_quantity), 0);
  const positionsPnl = positions.net.reduce((s, p) => s + p.pnl, 0);
  const rejected = orders.filter((o) => o.status === "REJECTED");

  const sortedHoldings = [...holdings].sort((a, b) => b.last_price * b.quantity - a.last_price * a.quantity);
  const openPositions = positions.net.filter((p) => p.quantity !== 0).length;
  const refresh = onRefresh ? (
    <button className="btn btn-sm btn-primary" onClick={onRefresh}>
      Refresh
    </button>
  ) : null;

  return (
    <div className="stack">
      <div className="tiles">
        <Tile label="Available margin" value={inr(margins.equity?.net ?? 0)} sub={margins.commodity ? `equity · commodity ${inr(margins.commodity.net)}` : "equity"} />
        <Tile label="Open positions P&L" value={inrSigned(positionsPnl)} cls={pnlClass(positionsPnl)} sub={`${openPositions} open`} />
        <Tile label="Holdings value" value={inr(current)} sub={`${holdings.length} stocks · invested ${inr(invested)}`} />
        <Tile label="Holdings P&L" value={inrSigned(holdingsPnl)} cls={pnlClass(holdingsPnl)} sub={`day ${inrSigned(dayChange)}${invested ? ` · ${pct(holdingsPnl / invested, 1)}` : ""}`} />
      </div>

      <div className="card">
        <div className="card-head">
          <h2>Positions</h2>
          {refresh}
        </div>
        {positions.net.length === 0 ? (
          <div className="empty">No positions today.</div>
        ) : (
          <>
            <div className="table-wrap desk-only">
              <table>
                <thead>
                  <tr>
                    <th>Instrument</th>
                    <th>Product</th>
                    <th className="num">Qty</th>
                    <th className="num">Avg</th>
                    <th className="num">LTP</th>
                    <th className="num">M2M</th>
                    <th className="num">P&amp;L</th>
                  </tr>
                </thead>
                <tbody>
                  {positions.net.map((p) => (
                    <tr key={p.tradingsymbol + p.product}>
                      <td style={{ fontWeight: 600 }}>
                        {p.tradingsymbol} <span className="badge">{p.exchange}</span>
                      </td>
                      <td>
                        <span className="status-pill">{p.product}</span>
                      </td>
                      <td className="num">{p.quantity}</td>
                      <td className="num">{inr(p.average_price, true)}</td>
                      <td className="num">{inr(p.last_price, true)}</td>
                      <td className={`num ${pnlClass(p.m2m)}`}>{inrSigned(p.m2m)}</td>
                      <td className={`num ${pnlClass(p.pnl)}`} style={{ fontWeight: 600 }}>
                        {inrSigned(p.pnl)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="phone-only">
              {positions.net.map((p) => (
                <ListRow
                  key={p.tradingsymbol + p.product}
                  title={p.tradingsymbol}
                  sub={`${p.product} · ${p.quantity} qty · avg ${inr(p.average_price, true)}`}
                  value={<span className={pnlClass(p.pnl)}>{inrSigned(p.pnl)}</span>}
                  note={`LTP ${inr(p.last_price, true)}`}
                />
              ))}
            </div>
          </>
        )}
      </div>

      <div className="two-col">
        <div className="card">
          <div className="card-head">
            <h2>Holdings</h2>
            <span className="muted small">{holdings.length} stocks</span>
          </div>
          {holdings.length === 0 ? (
            <div className="empty">No holdings.</div>
          ) : (
            <>
              <div className="table-wrap desk-only">
                <table>
                  <thead>
                    <tr>
                      <th>Symbol</th>
                      <th className="num">Qty</th>
                      <th className="num">Avg cost</th>
                      <th className="num">LTP</th>
                      <th className="num">P&amp;L</th>
                      <th className="num">Day chg</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sortedHoldings.map((h) => (
                      <tr key={h.tradingsymbol + h.exchange}>
                        <td style={{ fontWeight: 600 }}>{h.tradingsymbol}</td>
                        <td className="num">{h.quantity + h.t1_quantity}</td>
                        <td className="num">{inr(h.average_price, true)}</td>
                        <td className="num">{inr(h.last_price, true)}</td>
                        <td className={`num ${pnlClass(h.pnl)}`}>{inrSigned(h.pnl)}</td>
                        <td className={`num ${pnlClass(h.day_change_percentage)}`}>{h.day_change_percentage.toFixed(2)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="phone-only">
                {sortedHoldings.map((h) => (
                  <ListRow
                    key={h.tradingsymbol + h.exchange}
                    title={h.tradingsymbol}
                    sub={`${h.quantity + h.t1_quantity} qty · avg ${inr(h.average_price, true)}`}
                    value={<span className={pnlClass(h.pnl)}>{inrSigned(h.pnl)}</span>}
                    note={`LTP ${inr(h.last_price, true)} · ${h.day_change_percentage.toFixed(2)}%`}
                  />
                ))}
              </div>
            </>
          )}
        </div>

        <div className="card">
          <div className="card-head">
            <h2>Today&apos;s orders</h2>
            <span className={`small ${rejected.length ? "neg" : "muted"}`}>{rejected.length ? `${rejected.length} rejected` : `${orders.length} orders`}</span>
          </div>
          {orders.length === 0 ? (
            <div className="empty">No orders today.</div>
          ) : (
            [...orders].reverse().map((o) => (
              <ListRow
                key={o.order_id}
                title={o.tradingsymbol}
                sub={
                  <>
                    {o.order_timestamp?.slice(11, 16)} · <span className={o.transaction_type === "BUY" ? "pos" : "neg"}>{o.transaction_type}</span> {o.filled_quantity}/{o.quantity}
                    {o.average_price ? ` @ ${inr(o.average_price, true)}` : ""}
                    {o.status_message ? ` · ${o.status_message}` : ""}
                  </>
                }
                value={<span className={`status-pill ${o.status === "COMPLETE" ? "ok" : o.status === "REJECTED" ? "bad" : ""}`}>{o.status}</span>}
              />
            ))
          )}
        </div>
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
