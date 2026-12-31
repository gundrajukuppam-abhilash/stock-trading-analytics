"use client";

import { useEffect, useState } from "react";
import { SPREAD_LOTS, SPREAD_STOP, SPREAD_WEEK_STOP } from "@/lib/nifty-spread";
import { rs } from "./CallPlanCard";

export interface CheckItem {
  key: string;
  label: string;
  detail: string;
  ok: boolean;
  /** Ticked by you (e.g. no big event coming), not by the data. */
  manual?: boolean;
}

const MANUAL_STORE = "tl_checklist_manual";
const ARM_STORE = "tl_checklist_alert";
const istDay = () => new Date(Date.now() + 19800 * 1000).toISOString().slice(0, 10);

/** Manual ticks reset every day. */
export function useManualTicks(): [Record<string, boolean>, (k: string, v: boolean) => void] {
  const [m, setM] = useState<Record<string, boolean>>({});
  useEffect(() => {
    try {
      const v = JSON.parse(localStorage.getItem(MANUAL_STORE) ?? "null");
      if (v?.day === istDay()) setM(v.ticks ?? {});
    } catch {
      /* fresh */
    }
  }, []);
  const set = (k: string, v: boolean) => {
    const next = { ...m, [k]: v };
    setM(next);
    localStorage.setItem(MANUAL_STORE, JSON.stringify({ day: istDay(), ticks: next }));
  };
  return [m, set];
}

/** Entry checklist: ticks fill as conditions come true; alerts once all tick. */
export function SetupChecklist({
  title,
  items,
  onManual,
  alertsOn,
  onArm,
}: {
  title: string;
  items: CheckItem[];
  onManual: (key: string, v: boolean) => void;
  alertsOn: boolean;
  /** Turns browser alerts on (asks permission). */
  onArm: () => void;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => setArmed(localStorage.getItem(ARM_STORE) === "on"), []);
  const done = items.filter((i) => i.ok).length;
  const all = done === items.length && items.length > 0;
  const arm = () => {
    const next = !armed;
    setArmed(next);
    localStorage.setItem(ARM_STORE, next ? "on" : "off");
    if (next && !alertsOn) onArm();
  };
  return (
    <div className="card">
      <div className="card-head">
        <h2>Entry checklist</h2>
        <span className={`num ${all ? "pos" : ""}`} style={{ fontWeight: 700, color: all ? undefined : "var(--amber)" }}>
          {done} / {items.length}
        </span>
      </div>
      <div className="muted small" style={{ marginTop: -8, marginBottom: 8 }}>
        {title}
      </div>
      <ul className="checklist">
        {items.map((i) => (
          <li key={i.key}>
            {i.manual ? (
              <input type="checkbox" checked={i.ok} onChange={(e) => onManual(i.key, e.target.checked)} aria-label={i.label} />
            ) : (
              <span className={`tick${i.ok ? " on" : ""}`} aria-label={i.ok ? "met" : "not yet"} role="img">
                {i.ok ? "✓" : ""}
              </span>
            )}
            <div>
              <div style={{ fontWeight: 600 }}>{i.label}</div>
              <div className="muted small">{i.detail}</div>
            </div>
          </li>
        ))}
      </ul>
      {all ? <div className="pos small" style={{ fontWeight: 600, marginTop: 8 }}>All set: the entry is ready.</div> : null}
      <label className="check-alert">
        <span>🔔 Alert me when all {items.length} tick</span>
        <input type="checkbox" checked={armed && alertsOn} onChange={arm} />
      </label>
    </div>
  );
}

export const checklistArmed = () => typeof window !== "undefined" && localStorage.getItem(ARM_STORE) === "on";

/** Funds from Zerodha and the sizing that follows from them. */
export function FundsSizing({
  funds,
  fromKite,
  usedToday,
  riskPerLot,
  maxLots,
  stopPts,
  lotSize,
  dailyLoss,
}: {
  funds: number;
  fromKite: boolean;
  usedToday: number | null;
  /** Rupees lost per lot if the CE/PE stop hits (null when no call is near). */
  riskPerLot: number | null;
  maxLots: number;
  stopPts: number | null;
  lotSize: number;
  dailyLoss: number;
}) {
  const risk = funds * 0.01;
  const ceLots = riskPerLot && riskPerLot > 0 ? Math.min(maxLots, Math.floor(risk / riskPerLot)) : null;
  // A 200-point hedged spread needs roughly its width × lot size as margin.
  const marginPerLot = 200 * lotSize;
  const fit = marginPerLot > 0 ? Math.floor(funds / marginPerLot) : 0;
  const [a, b] = SPREAD_LOTS;
  const spreadLots = fit >= b ? `${a}–${b} lots` : fit >= 1 ? `${Math.min(fit, a)} lots (margin caps it)` : "not enough margin";
  return (
    <div className="card">
      <div className="card-head">
        <h2>Funds &amp; sizing</h2>
        <span className="muted small">{fromKite ? "from Zerodha" : "log in to use your funds"}</span>
      </div>
      <div className="tiles" style={{ gridTemplateColumns: "1fr 1fr", marginBottom: 12 }}>
        <div>
          <div className="muted small">Available</div>
          <div className="num" style={{ fontSize: 22, fontWeight: 700 }}>{rs(funds)}</div>
        </div>
        <div>
          <div className="muted small">Used today</div>
          <div className="num" style={{ fontSize: 22, fontWeight: 700 }}>{usedToday == null ? "—" : rs(usedToday)}</div>
        </div>
      </div>
      <dl className="kv">
        <dt>Risk per trade (1%)</dt>
        <dd>{rs(risk)}</dd>
        <dt>CE / PE size</dt>
        <dd>{ceLots == null ? "when a call is near" : ceLots > 0 ? `${ceLots} lot${ceLots > 1 ? "s" : ""}${stopPts ? ` · SL ${Math.round(stopPts)} pts` : ""}` : "stop too wide for 1%"}</dd>
        <dt>Spread size</dt>
        <dd>{spreadLots}</dd>
        <dt>Spread book / stop</dt>
        <dd>₹10–12k / {rs(SPREAD_STOP)}</dd>
        <dt>Day stop</dt>
        <dd className="neg">
          {rs(dailyLoss)} · week {rs(SPREAD_WEEK_STOP)}
        </dd>
      </dl>
      <p className="muted small" style={{ margin: "10px 0 0" }}>
        CE lots = 1% of funds ÷ (stop in points × lot size × delta). Spread size follows your 8–10 lot rule, capped by margin (≈ 200 pts × lot size per lot).
      </p>
    </div>
  );
}
