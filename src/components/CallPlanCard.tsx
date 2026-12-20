"use client";

import { useEffect, useState } from "react";
import { fmtDate } from "@/lib/format";
import { px, SETUP_LABEL } from "@/lib/nifty-channels";
import { type CallPlan, DEFAULT_SETTINGS, type TraderSettings } from "@/lib/nifty-options";
import type { DayPlan, PlannedTrade } from "@/lib/nifty-plan";
import type { GapKind, GapStats, Scenario } from "@/lib/nifty-scenarios";

const STORE = "tl_trader_settings";
export const rs = (n: number) => `₹${Math.round(Math.abs(n)).toLocaleString("en-IN")}`;
const signedRs = (n: number) => `${n >= 0 ? "+" : "−"}${rs(n)}`;
const pts = px;

/** What the panels need to know about the chart: the symbol, and when trades end and start. */
export interface PanelCtx {
  /** "NIFTY", "RELIANCE", ... */
  sym: string;
  /** The session's last candle, when an open trade is closed ("15:15"). */
  exit: string;
  /** First candle setups are taken on ("09:30"). */
  from: string;
  /** Candle name for trigger text ("15-min"). */
  candle: string;
}
export const NIFTY_CTX: PanelCtx = { sym: "NIFTY", exit: "15:15", from: "09:30", candle: "15-min" };

/** Says why a call plan has no lots. */
function noFit(p: CallPlan | null, sym: string): string | null {
  if (!p) return `set ${sym}'s lot size (Edit limits) to size the call`;
  if (p.lots === 0) return `1 lot of ${sym} ${p.strike} CE (premium ≈ ₹${p.premium.toFixed(p.premium < 100 ? 1 : 0)}) doesn't fit your capital or loss limit`;
  return null;
}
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
export function TradeSettingsBar({
  s,
  onChange,
  strikeLabel,
  estimate,
  lotLabel = "Nifty lot size (check NSE's current one)",
  note,
}: {
  s: TraderSettings;
  onChange: (v: TraderSettings) => void;
  strikeLabel: string;
  estimate: number | null;
  lotLabel?: string;
  /** Shown instead of the premium box, e.g. when calls aren't sized on this timeframe. */
  note?: string;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <div style={{ marginBottom: 8 }}>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <span className="small muted">
          Long calls only · {rs(s.capital)} · up to {s.maxLots} lots{s.lotSize > 0 ? ` of ${s.lotSize}` : " (lot size not set)"} · stop after {rs(s.dailyLoss)} loss or 2 trades
        </span>
        <button className="btn btn-sm" onClick={() => setEditing(!editing)}>
          {editing ? "Done" : "Edit limits"}
        </button>
        {note ? (
          <span className="small muted">{note}</span>
        ) : (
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
        )}
      </div>
      {editing && (
        <div className="form-grid" style={{ marginTop: 8 }}>
          {(
            [
              ["capital", "Capital (₹)"],
              ["maxLots", "Most lots per trade"],
              ["lotSize", lotLabel],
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
  next = null,
  ctx = NIFTY_CTX,
  onHide,
}: {
  ctx?: PanelCtx;
  next?: NextTrade | null;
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
        {open ? <Open t={open} ltp={ltp} labelOf={labelOf} ctx={ctx} /> : today?.blocked ? <Blocked text={today.blocked} /> : <Wait watch={watch} preview={preview} labelOf={labelOf} next={nextSession} trade={next} sym={ctx.sym} />}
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

function Open({ t, ltp, labelOf, ctx }: { t: PlannedTrade; ltp: number; labelOf: (k: string) => string; ctx: PanelCtx }) {
  const p = t.plan!;
  const now = (ltp - t.entry) * p.delta * (p.cost / p.premium);
  return (
    <div>
      <div style={{ fontWeight: 700, color: "var(--profit)", fontSize: 13 }}>
        ▲ BUY {p.lots} × {ctx.sym} {p.strike} CE · {shortDate(p.expiry)}
      </div>
      <div>
        {SETUP_LABEL[t.name]} · {labelOf(t.channel)} · entry ≈ {pts(t.entry)}
      </div>
      <div>
        <span className="neg">SL {pts(t.stop)}</span> · <span className="pos">Target {pts(t.target)}</span> · else exit {ctx.exit}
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

/** The next likely long trade from the current price, if it triggers. */
export interface NextTrade {
  label: string;
  setup: string;
  entry: number;
  stop: number;
  target: number;
  plan: CallPlan | null;
}

function Wait({
  watch,
  preview,
  labelOf,
  next,
  trade,
  sym,
}: {
  watch: { channel: string; text: string }[];
  preview: string | null;
  labelOf: (k: string) => string;
  next: boolean;
  trade?: NextTrade | null;
  sym: string;
}) {
  return (
    <div>
      <div style={{ fontWeight: 700, fontSize: 13 }}>{next ? "◆ Market closed — next session, wait for:" : "◆ WAIT — no call to buy now"}</div>
      {watch.slice(0, 3).map((w) => (
        <div key={w.channel + w.text}>
          <strong>{labelOf(w.channel)}:</strong> {w.text}
        </div>
      ))}
      {trade ? (
        <div style={{ marginTop: 4 }}>
          <div>
            <strong>Next likely:</strong> {trade.label} {trade.setup.toLowerCase()} — buy above {pts(trade.entry)}
            {trade.plan && trade.plan.lots > 0 && ` (${trade.plan.lots} × ${trade.plan.strike} CE ≈ ₹${trade.plan.premium.toFixed(0)})`}
          </div>
          <div>
            <span className="neg">SL {pts(trade.stop)}</span>
            {trade.plan && <span className="neg"> (CE ≈ ₹{trade.plan.premiumStop.toFixed(0)}, risk {rs(trade.plan.risk)})</span>} ·{" "}
            <span className="pos">Target {pts(trade.target)}</span>
            {trade.plan && <span className="pos"> (CE ≈ ₹{trade.plan.premiumTarget.toFixed(0)})</span>}
          </div>
          {noFit(trade.plan, sym) && <div className="muted">Calls: {noFit(trade.plan, sym)}.</div>}
        </div>
      ) : (
        preview && <div className="muted">{preview}</div>
      )}
    </div>
  );
}

const GAP_LABEL: Record<GapKind, string> = { up: "Gap up", flat: "Flat", down: "Gap down" };

/** After the close: tomorrow's plan for a gap-up, flat or gap-down open. */
export function ScenarioPanel({
  day,
  scenarios,
  stats,
  pick,
  onPick,
  lastDay,
  ctx = NIFTY_CTX,
  onHide,
}: {
  ctx?: PanelCtx;
  day: string;
  scenarios: Scenario[];
  stats: GapStats;
  pick: GapKind;
  onPick: (k: GapKind) => void;
  lastDay: { label: string; trades: number; net: number } | null;
  onHide: () => void;
}) {
  const sc = scenarios.find((x) => x.kind === pick)!;
  const pct = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(2)}%`;
  const sub = (k: GapKind) => (k === "up" ? `${pct(stats.up.typical)} · ${Math.round(stats.up.share * 100)}%` : k === "down" ? `${pct(stats.down.typical)} · ${Math.round(stats.down.share * 100)}%` : `±0.2% · ${Math.round(stats.flat.share * 100)}%`);
  const t = sc.best;
  return (
    <div style={box}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
        <div style={{ fontWeight: 700, fontSize: 13 }}>Plan for {fmtDate(day).replace(/ \d{2,4}$/, "")} · by how it opens</div>
        <button onClick={onHide} aria-label="Hide trade panel" style={{ background: "none", border: 0, color: "var(--text-2)", cursor: "pointer", fontSize: 14, lineHeight: 1 }}>
          ×
        </button>
      </div>
      <div className="seg" role="tablist" aria-label="Opening scenario" style={{ margin: "6px 0", display: "flex" }}>
        {(["up", "flat", "down"] as GapKind[]).map((k) => (
          <button key={k} role="tab" aria-selected={pick === k} onClick={() => onPick(k)} style={{ flex: 1, padding: "3px 6px", lineHeight: 1.25 }}>
            <div style={{ fontSize: 12 }}>
              {k === "up" ? "▲ " : k === "down" ? "▼ " : "◆ "}
              {GAP_LABEL[k]}
            </div>
            <div style={{ fontSize: 10, fontWeight: 400 }}>{sub(k)}</div>
          </button>
        ))}
      </div>
      <div className="muted">
        Opens ≈ {pts(sc.open)} · {GAP_LABEL[pick].toLowerCase()} days are {Math.round(sc.share * 100)}% of the last {stats.sessions} sessions
      </div>
      {t ? (
        <div style={{ marginTop: 4 }}>
          <div style={{ fontWeight: 700, color: "var(--profit)", fontSize: 13 }}>
            {t.plan && t.plan.lots > 0 ? `▲ Better trade: BUY ${t.plan.lots} × ${ctx.sym} ${t.plan.strike} CE · ${shortDate(t.plan.expiry)}` : `▲ Better trade: long ${ctx.sym}`}
          </div>
          {noFit(t.plan, ctx.sym) && <div className="muted">Calls: {noFit(t.plan, ctx.sym)}.</div>}
          <div>
            {SETUP_LABEL[t.setup]} on the {t.label} channel
          </div>
          <div>
            <strong>When:</strong> {t.trigger}
          </div>
          <div>
            Entry ≈ {pts(t.entry)} · <span className="neg">SL {pts(t.stop)}</span> · <span className="pos">T {pts(t.target)}</span> · else exit {ctx.exit}
          </div>
          <div className="muted">
            {t.plan ? `Premium ≈ ₹${t.plan.premium.toFixed(0)} → SL ₹${t.plan.premiumStop.toFixed(0)} · risk ${rs(t.plan.risk)} · ` : ""}reward:risk {(t.reward / t.risk).toFixed(1)} on paper
          </div>
          {t.record && t.record.trades > 0 && (
            <div className="muted">
              Tested here: {t.record.trades} trades, {Math.round((t.record.wins / t.record.trades) * 100)}% gained, target reached {t.record.targets}×
            </div>
          )}
          {sc.others.length > 0 && (
            <div className="muted" style={{ marginTop: 2 }}>
              Else: {sc.others.map((o) => `${o.label} ${SETUP_LABEL[o.setup].toLowerCase()} near ${pts(o.entry)}`).join(" · ")}
            </div>
          )}
          {t.distance > 0 && <div className="muted">Not at the open — price must move ≈ {pts(t.distance, t.entry)} first. If it doesn&apos;t trigger, no trade.</div>}
        </div>
      ) : (
        <div style={{ marginTop: 4 }}>
          <strong>No call worth buying</strong> — no long setup pays 1.5× its risk from this open. Wait for the intraday channel to form.
        </div>
      )}
      <details style={{ marginTop: 4 }}>
        <summary className="muted" style={{ cursor: "pointer" }}>
          Where this open sits
        </summary>
        {sc.notes.map((n) => (
          <div key={n}>· {n}</div>
        ))}
      </details>
      {lastDay && lastDay.trades > 0 && (
        <div className="muted" style={{ marginTop: 4 }}>
          {lastDay.label}: {lastDay.trades} trade{lastDay.trades > 1 ? "s" : ""} ·{" "}
          <span className={lastDay.net > 0 ? "pos" : lastDay.net < 0 ? "neg" : ""}>≈ {signedRs(lastDay.net)}</span>
        </div>
      )}
      <div className="muted" style={{ marginTop: 4, fontSize: 11 }}>
        Scenarios, not a forecast · levels from the channels projected to {ctx.from} · rules, not advice · premiums estimated
      </div>
    </div>
  );
}
