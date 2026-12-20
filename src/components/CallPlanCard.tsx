"use client";

import { useEffect, useState } from "react";
import { fmtDate } from "@/lib/format";
import { type Bar15, readSignals, SETUP_LABEL, type SetupName, type SetupRecord, triggers } from "@/lib/nifty-channels";
import { DEFAULT_SETTINGS, planCall, type CallPlan, type TraderSettings } from "@/lib/nifty-options";
import type { Item } from "./NiftyChannels";

const STORE = "tl_trader_settings";
const LONG: SetupName[] = ["MIDDLE BREAK UP", "BOTTOM REJECTION"];
const rs = (n: number) => `₹${Math.round(n).toLocaleString("en-IN")}`;
const pts = (n: number) => Math.round(n).toLocaleString("en-IN");

export default function CallPlanCard({
  bars,
  items,
  vix,
  records,
}: {
  bars: Bar15[];
  items: Item[];
  vix: number | null;
  records: Partial<Record<string, SetupRecord[]>> | null;
}) {
  const [s, setS] = useState<TraderSettings>(DEFAULT_SETTINGS);
  const [editing, setEditing] = useState(false);
  const [live, setLive] = useState("");

  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORE);
      if (saved) setS({ ...DEFAULT_SETTINGS, ...JSON.parse(saved) });
    } catch {
      /* keep defaults */
    }
  }, []);
  const save = (v: TraderSettings) => {
    setS(v);
    localStorage.setItem(STORE, JSON.stringify(v));
  };

  const n = bars.length;
  const last = bars[n - 1];
  const settings = { ...s, premiumOverride: Number(live) > 0 ? Number(live) : null };
  const signals = items.flatMap((it) => readSignals(bars, n - 1, it.ch).filter((x) => LONG.includes(x.name)).map((x) => ({ it, x })));
  const record = (it: Item, name: SetupName) => (it.auto ? records?.[it.key]?.find((r) => r.name === name) : undefined);
  const watch = items.flatMap((it) => triggers(it.ch, last, n).filter((t) => LONG.includes(t.name)).map((t) => ({ it, t })));
  const preview = planCall(settings, last.close, last.day, last.time, vix, 40, 80);

  return (
    <div className="card" style={{ borderLeft: "4px solid var(--profit)" }}>
      <div className="card-head" style={{ flexWrap: "wrap", gap: 8 }}>
        <h2 style={{ margin: 0 }}>Call-buy plan · long calls only</h2>
        <button className="btn btn-sm" onClick={() => setEditing(!editing)}>
          {editing ? "Done" : "Edit my limits"}
        </button>
      </div>
      <div className="muted small" style={{ marginBottom: 8 }}>
        Capital {rs(s.capital)} · up to {s.maxLots} lots of {s.lotSize} · stop for the day after a {rs(s.dailyLoss)} loss · at most 2 trades a day
      </div>
      {editing && (
        <div className="form-grid" style={{ marginBottom: 12 }}>
          {(
            [
              ["capital", "Capital (₹)"],
              ["maxLots", "Most lots per trade"],
              ["lotSize", "Nifty lot size (check NSE's current one)"],
              ["dailyLoss", "Daily loss limit (₹)"],
            ] as [keyof TraderSettings, string][]
          ).map(([k, label]) => (
            <label key={k} className="field">
              <span className="label">{label}</span>
              <span className="control">
                <input inputMode="numeric" value={String(s[k] ?? "")} onChange={(e) => save({ ...s, [k]: Number(e.target.value) || 0 })} />
              </span>
            </label>
          ))}
        </div>
      )}

      <label className="field" style={{ maxWidth: 340, marginBottom: 12 }}>
        <span className="label">
          Live premium of the {preview ? `${preview.strike} CE, ${fmtDate(preview.expiry)}` : "at-the-money call"} from Kite (optional, makes sizing exact)
        </span>
        <span className="control">
          <input inputMode="decimal" placeholder={preview ? `estimate ${preview.premium.toFixed(0)}` : "premium"} value={live} onChange={(e) => setLive(e.target.value)} />
        </span>
      </label>

      {signals.length ? (
        signals.map(({ it, x }) => {
          const plan = planCall(settings, x.entry, last.day, last.time, vix, x.risk, x.reward);
          const r = record(it, x.name);
          return (
            <div key={it.key + x.name} style={{ borderTop: "1px solid var(--border)", paddingTop: 10, marginTop: 10 }}>
              <span className="status" style={{ borderColor: x.tradable ? "var(--profit)" : "var(--border)" }}>
                <span aria-hidden style={{ color: x.tradable ? "var(--profit)" : "var(--text-2)" }}>
                  {x.tradable ? "▲" : "◆"}
                </span>
                {SETUP_LABEL[x.name]} · <span style={{ color: it.color }}>{it.label}</span> channel · {last.time} candle
              </span>
              {!x.tradable ? (
                <p className="small" style={{ margin: "8px 0 0" }}>
                  Skip: outside 09:30–14:30, the stop is more than 100 points away, or there&apos;s no room to the target.
                </p>
              ) : plan ? (
                <PlanBlock plan={plan} s={settings} vix={vix} entry={x.entry} stop={x.stop} target={x.target} record={r} />
              ) : (
                <p className="small">Enter the live premium to size this trade.</p>
              )}
            </div>
          );
        })
      ) : (
        <>
          <p style={{ margin: "4px 0 8px" }}>
            <strong>No call to buy right now — wait.</strong> A call is only suggested when a 15-minute candle closes with a middle-line break up or a
            bottom rejection.
          </p>
          {watch.length > 0 && (
            <>
              <div className="muted small">Watch for, on the next 15-minute close:</div>
              <ul className="small" style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                {watch.map(({ it, t }) => (
                  <li key={it.key + t.name} style={{ marginBottom: 4 }}>
                    <span style={{ color: it.color }}>━</span> <strong>{it.label}</strong> · {SETUP_LABEL[t.name]}: {t.text}
                  </li>
                ))}
              </ul>
              {preview && (
                <div className="muted small" style={{ marginTop: 6 }}>
                  If one triggers now it would be the {preview.strike} CE expiring {fmtDate(preview.expiry)}, about ₹{preview.premium.toFixed(0)}
                  {preview.livePremium ? "" : ` (estimated from India VIX ${vix?.toFixed(1)})`}, so up to {Math.min(s.maxLots, Math.floor(s.capital / (preview.premium * s.lotSize)))}{" "}
                  lots on {rs(s.capital)}.
                </div>
              )}
            </>
          )}
        </>
      )}

      <div className="muted small" style={{ marginTop: 10 }}>
        This is the channel rules turned into a call trade, not advice. These setups have no proven edge: over the last 60 sessions most were
        close to break-even in index points, and a bought call also loses to time decay, spreads and charges. Premiums are estimates — check the
        live price in Kite. Exit by 15:15; don&apos;t carry it overnight.
      </div>
    </div>
  );
}

function PlanBlock({
  plan,
  s,
  vix,
  entry,
  stop,
  target,
  record,
}: {
  plan: CallPlan;
  s: TraderSettings;
  vix: number | null;
  entry: number;
  stop: number;
  target: number;
  record?: SetupRecord;
}) {
  if (plan.lots === 0) {
    return (
      <p className="small" style={{ margin: "8px 0 0" }}>
        Skip: even 1 lot of the {plan.strike} CE (≈ {rs(plan.premium * s.lotSize)}) doesn&apos;t fit — it costs more than {rs(s.capital)} or risks more
        than {rs(s.dailyLoss)} at the stop.
      </p>
    );
  }
  const why =
    plan.limitedBy === "max lots"
      ? ""
      : plan.limitedBy === "capital"
        ? ` (capital allows ${plan.lots})`
        : ` (${s.maxLots} lots would risk about ${rs((plan.risk / plan.lots) * s.maxLots)} at the stop, over your ${rs(s.dailyLoss)} limit)`;
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ fontSize: 16, fontWeight: 600 }}>
        Buy {plan.lots} lot{plan.lots > 1 ? "s" : ""} · NIFTY {fmtDate(plan.expiry)} {plan.strike} CE
      </div>
      <div className="muted small">
        {plan.lots < s.maxLots ? `${plan.lots} of your ${s.maxLots} lots${why}. ` : ""}Premium ≈ ₹{plan.premium.toFixed(1)}
        {plan.livePremium ? " (your live price)" : ` (estimated from India VIX ${vix?.toFixed(1)}; check Kite)`} · cost {rs(plan.cost)}
      </div>
      <dl className="kv" style={{ marginTop: 8 }}>
        <dt>Entry</dt>
        <dd>Nifty ≈ {pts(entry)}</dd>
        <dt>Exit — stop</dt>
        <dd>
          Nifty {pts(stop)} (premium ≈ ₹{plan.premiumStop.toFixed(0)}) · <span className="neg">−{rs(plan.risk)}</span>
        </dd>
        <dt>Exit — target</dt>
        <dd>
          Nifty {pts(target)} (premium ≈ ₹{plan.premiumTarget.toFixed(0)}) · <span className="pos">+{rs(plan.reward)}</span>
        </dd>
        <dt>Otherwise</dt>
        <dd>Exit at the 15:15 candle</dd>
      </dl>
      {record && record.trades > 0 && (
        <div className="muted small" style={{ marginTop: 6 }}>
          This setup in this channel, last 60 sessions: {record.trades} trades, {Math.round((record.wins / record.trades) * 100)}% gained, average{" "}
          {record.avg >= 0 ? "+" : "−"}
          {Math.abs(record.avg).toFixed(0)} index points ≈ {record.avg >= 0 ? "+" : "−"}
          {rs(Math.abs(record.avg) * plan.delta * s.lotSize * plan.lots)} at this size, before decay and charges.
        </div>
      )}
    </div>
  );
}
