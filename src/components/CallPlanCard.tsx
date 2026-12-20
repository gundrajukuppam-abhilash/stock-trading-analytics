"use client";

import { useEffect, useState } from "react";
import { fmtDate } from "@/lib/format";
import { SETUP_LABEL } from "@/lib/nifty-channels";
import { DEFAULT_SETTINGS, type TraderSettings } from "@/lib/nifty-options";
import type { DayPlan, PlannedTrade } from "@/lib/nifty-plan";

const STORE = "tl_trader_settings";
export const rs = (n: number) => `₹${Math.round(Math.abs(n)).toLocaleString("en-IN")}`;
const signedRs = (n: number) => `${n >= 0 ? "+" : "−"}${rs(n)}`;
const pts = (n: number) => Math.round(n).toLocaleString("en-IN");
const shortDate = (d: string) => fmtDate(d).replace(/ \d{2,4}$/, "");

export function useTraderSettings(): [TraderSettings, (v: TraderSettings) => void] {
  const [s, setS] = useState<TraderSettings>(DEFAULT_SETTINGS);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(STORE);
      if (saved) setS({ ...DEFAULT_SETTINGS, ...JSON.parse(saved), premiumOverride: null });
    } catch {
      /* keep defaults */
    }
  }, []);
  const save = (v: TraderSettings) => {
    setS(v);
    const { premiumOverride: _, ...keep } = v;
    localStorage.setItem(STORE, JSON.stringify(keep));
  };
  return [s, save];
}

/** One line of limits, with an editor and the optional live premium. */
export function TradeSettingsBar({ s, onChange, strikeLabel, estimate }: { s: TraderSettings; onChange: (v: TraderSettings) => void; strikeLabel: string; estimate: number | null }) {
  const [editing, setEditing] = useState(false);
  return (
    <div style={{ marginBottom: 8 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <span className="small muted">
          Long calls only · {rs(s.capital)} · up to {s.maxLots} lots of {s.lotSize} · stop after {rs(s.dailyLoss)} loss or 2 trades
        </span>
        <button className="btn btn-sm" onClick={() => setEditing(!editing)}>
          {editing ? "Done" : "Edit limits"}
        </button>
        <label className="small" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
          Live premium {strikeLabel}
          <input
            inputMode="decimal"
            placeholder={estimate ? `≈ ${estimate.toFixed(0)}` : "from Kite"}
            value={s.premiumOverride ? String(s.premiumOverride) : ""}
            onChange={(e) => onChange({ ...s, premiumOverride: Number(e.target.value) > 0 ? Number(e.target.value) : null })}
            style={{ width: 80, height: 28, border: "1px solid var(--border)", borderRadius: 6, background: "var(--surface)", color: "var(--text)", padding: "0 6px" }}
            aria-label="Live premium from Kite"
          />
        </label>
      </div>
      {editing && (
        <div className="form-grid" style={{ marginTop: 8 }}>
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
                <input inputMode="numeric" value={String(s[k] ?? "")} onChange={(e) => onChange({ ...s, [k]: Number(e.target.value) || 0 })} />
              </span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

const box: React.CSSProperties = {
  background: "color-mix(in srgb, var(--surface) 92%, transparent)",
  border: "1px solid var(--border)",
  borderRadius: 8,
  padding: "8px 10px",
  fontSize: 12,
  lineHeight: 1.45,
  boxShadow: "0 1px 3px rgba(0,0,0,.12)",
};

/** The live recommendation, drawn over the chart. */
export function PlanPanel({
  today,
  dayLabel,
  nextSession,
  ltp,
  forming,
  labelOf,
  watch,
  preview,
  onHide,
}: {
  today: DayPlan | null;
  dayLabel: string;
  /** The session is over: the advice is for the next one. */
  nextSession: boolean;
  ltp: number;
  forming: string | null;
  labelOf: (key: string) => string;
  watch: { channel: string; text: string }[];
  preview: string | null;
  onHide: () => void;
}) {
  const open = today?.open ?? null;
  const closed = today?.trades.filter((t) => t.result) ?? [];
  const net = closed.reduce((a, t) => a + (t.rupees ?? 0), 0);
  return (
    <div style={box}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
        {open ? <Open t={open} ltp={ltp} labelOf={labelOf} /> : today?.blocked ? <Blocked text={today.blocked} /> : <Wait watch={watch} preview={preview} labelOf={labelOf} next={nextSession} />}
        <button onClick={onHide} aria-label="Hide trade panel" style={{ alignSelf: "flex-start", background: "none", border: 0, color: "var(--text-2)", cursor: "pointer", fontSize: 14, lineHeight: 1 }}>
          ×
        </button>
      </div>
      {closed.length > 0 && (
        <div className="muted" style={{ marginTop: 4 }}>
          {dayLabel}: {closed.length} trade{closed.length > 1 ? "s" : ""} ·{" "}
          <span className={net > 0 ? "pos" : net < 0 ? "neg" : ""}>
            ≈ {signedRs(net)}
          </span>
        </div>
      )}
      <div className="muted" style={{ marginTop: 4, fontSize: 11 }}>
        {forming ? `Live · candle ${forming} forming · ` : ""}rules, not advice · premiums estimated
      </div>
    </div>
  );
}

function Open({ t, ltp, labelOf }: { t: PlannedTrade; ltp: number; labelOf: (k: string) => string }) {
  const p = t.plan!;
  const now = (ltp - t.entry) * p.delta * (p.cost / p.premium);
  return (
    <div>
      <div style={{ fontWeight: 700, color: "var(--profit)", fontSize: 13 }}>
        ▲ BUY {p.lots} × NIFTY {p.strike} CE · {shortDate(p.expiry)}
      </div>
      <div>
        {SETUP_LABEL[t.name]} · {labelOf(t.channel)} · entry ≈ {pts(t.entry)}
      </div>
      <div>
        <span className="neg">SL {pts(t.stop)}</span> · <span className="pos">Target {pts(t.target)}</span> · else exit 15:15
      </div>
      <div className="muted">
        Premium ≈ ₹{p.premium.toFixed(0)} → SL ₹{p.premiumStop.toFixed(0)} / T ₹{p.premiumTarget.toFixed(0)} · risk {rs(p.risk)}
      </div>
      <div>
        Now {pts(ltp)} ·{" "}
        <strong className={now > 0 ? "pos" : now < 0 ? "neg" : ""}>
          ≈ {signedRs(now)}
        </strong>
      </div>
    </div>
  );
}

function Blocked({ text }: { text: string }) {
  return (
    <div>
      <div style={{ fontWeight: 700, color: "var(--loss)", fontSize: 13 }}>■ NO NEW TRADES TODAY</div>
      <div>{text}.</div>
    </div>
  );
}

function Wait({ watch, preview, labelOf, next }: { watch: { channel: string; text: string }[]; preview: string | null; labelOf: (k: string) => string; next: boolean }) {
  return (
    <div>
      <div style={{ fontWeight: 700, fontSize: 13 }}>{next ? "◆ Market closed — next session, wait for:" : "◆ WAIT — no call to buy now"}</div>
      {watch.slice(0, 3).map((w) => (
        <div key={w.channel + w.text}>
          <strong>{labelOf(w.channel)}:</strong> {w.text}
        </div>
      ))}
      {preview && <div className="muted">{preview}</div>}
    </div>
  );
}
