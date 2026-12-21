"use client";

import { useEffect, useState } from "react";
import { fmtDate } from "@/lib/format";
import { px } from "@/lib/nifty-channels";
import { type CallPlan, DEFAULT_SETTINGS, type TraderSettings } from "@/lib/nifty-options";
import { type DayPlan, type PlannedTrade, t1Lots } from "@/lib/nifty-plan";
import type { GapKind, GapStats, Scenario } from "@/lib/nifty-scenarios";
import type { GradeResult } from "@/lib/signal-grade";
import type { LeanRead } from "@/lib/day-lean";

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
  /** The session's lean from the higher-timeframe channels. */
  lean?: LeanRead;
}

/** "Day ▲ positive", with the channel votes as a tooltip. */
function LeanTag({ lean }: { lean?: LeanRead }) {
  if (!lean) return null;
  const [mark, color] = lean.lean === "positive" ? ["▲", "var(--profit)"] : lean.lean === "negative" ? ["▼", "var(--loss)"] : ["◆", "var(--text-2)"];
  const tip = lean.votes.map((v) => `${v.tf} ${v.channel}: ${v.vote > 0 ? "+1" : v.vote < 0 ? "−1" : "0"} (${v.why})`).join("\n");
  return (
    <span style={{ color, fontWeight: 600 }} title={`Higher-timeframe channels, score ${lean.score}:\n${tip}`}>
      {" "}· Day {mark} {lean.lean}
    </span>
  );
}
export const NIFTY_CTX: PanelCtx = { sym: "NIFTY", exit: "15:15", from: "09:30", candle: "15-min" };

/** Says why a call plan has no lots. */
function noFit(p: CallPlan | null, sym: string): string | null {
  if (!p) return `set ${sym}'s lot size (Edit limits) to size the trade`;
  if (p.lots === 0) return `1 lot of ${sym} ${p.strike} ${p.right} (premium ≈ ₹${p.premium.toFixed(p.premium < 100 ? 1 : 0)}) doesn't fit your capital or loss limit`;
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
          Buy CE or PE only · {rs(s.capital)} · up to {s.maxLots} lots{s.lotSize > 0 ? ` of ${s.lotSize}` : " (lot size not set)"} · stop after {rs(s.dailyLoss)} loss or 2 trades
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

/** Entry / SL / Target as a tight grid: label, index level, call premium — numbers lined up. */
function Levels({ entryLabel, entry, stop, t1, target, plan }: { entryLabel: string; entry: number; stop: number; t1?: number; target: number; plan: CallPlan | null }) {
  const ce = (v: number | undefined) => (v === undefined ? "" : `${plan?.right ?? "CE"} ₹${v.toFixed(0)}`);
  const rows: [string, number, string, string][] = [
    [entryLabel, entry, ce(plan?.premium), ""],
    ["SL", stop, ce(plan?.premiumStop), "neg"],
    ...(t1 !== undefined ? ([["T1", t1, ce(plan?.premiumT1), "pos"]] as [string, number, string, string][]) : []),
    [t1 !== undefined ? "T2" : "Target", target, ce(plan?.premiumTarget), "pos"],
  ];
  return (
    <div className="levels">
      {rows.map(([k, v, c, cls]) => (
        <div key={k} className={`levels-row ${cls}`}>
          <span>{k}</span>
          <strong>{pts(v)}</strong>
          <span>{c}</span>
        </div>
      ))}
    </div>
  );
}

type Side = "up" | "down";
const rightOf = (side: Side) => (side === "up" ? "CE" : "PE");
const callTitle = (p: CallPlan | null, sym: string, side: Side) =>
  `${side === "up" ? "▲" : "▼"} BUY ${p && p.lots > 0 ? `${p.lots} × ${sym} ${p.strike} ${p.right} · ${shortDate(p.expiry)}` : `${sym} ${rightOf(side)}`}`;
const sideColor = (side: Side) => (side === "up" ? "var(--profit)" : "var(--loss)");
/** Entry wording: a CE triggers on a close above the level, a PE on a close below it. */
const buyAt = (side: Side) => (side === "up" ? "Buy above" : "Buy below");

const HideBtn = ({ onHide }: { onHide: () => void }) => (
  <button onClick={onHide} aria-label="Hide trade panel" style={{ alignSelf: "flex-start", background: "none", border: 0, color: "var(--text-2)", cursor: "pointer", fontSize: 14, lineHeight: 1 }}>
    ×
  </button>
);

/** The live call, drawn over the chart: just the numbers. */
export function PlanPanel({
  today,
  dayLabel,
  nextSession,
  ltp,
  forming,
  next = [],
  ctx = NIFTY_CTX,
  priced = "estimates",
  openGrade = null,
  openWhy,
  onHide,
}: {
  ctx?: PanelCtx;
  /** Grade of the trade being held, if any. */
  openGrade?: GradeResult | null;
  /** Reason for the trade being held. */
  openWhy?: string;
  /** Where premiums come from: "estimates", or Kite's prices. */
  priced?: string;
  /** The next CE and PE that could trigger, favoured side first. */
  next?: NextTrade[];
  today: DayPlan | null;
  dayLabel: string;
  /** The session is over: the call is for the next one. */
  nextSession: boolean;
  ltp: number;
  forming: string | null;
  labelOf: (key: string) => string;
  watch: { channel: string; text: string }[];
  preview: string | null;
  onHide?: () => void;
}) {
  const open = today?.open ?? null;
  const closed = today?.trades.filter((t) => t.result) ?? [];
  const net = closed.reduce((a, t) => a + (t.rupees ?? 0), 0);
  return (
    <div style={box}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
        {open ? <Open t={open} ltp={ltp} ctx={ctx} grade={openGrade} why={openWhy} /> : today?.blocked ? <Blocked /> : <Wait next={nextSession} trades={next} sym={ctx.sym} lean={ctx.lean} />}
        {onHide && <HideBtn onHide={onHide} />}
      </div>
      {closed.length > 0 && (
        <div className="muted" style={{ marginTop: 4 }}>
          {dayLabel}: {closed.length} trade{closed.length > 1 ? "s" : ""} ·{" "}
          <span className={net > 0 ? "pos" : net < 0 ? "neg" : ""}>≈ {signedRs(net)}</span>
        </div>
      )}
      <div className="muted" style={{ marginTop: 4, fontSize: 11 }}>
        {forming ? `Live ${forming} · ` : ""}{priced} · not advice
      </div>
    </div>
  );
}

/** The grade letter, A/B/C. */
function GradeTag({ g }: { g?: GradeResult | null }) {
  if (!g) return null;
  const color = g.grade === "A" ? "var(--profit)" : g.grade === "B" ? "var(--text-2)" : "var(--loss)";
  return (
    <span style={{ marginLeft: 6, padding: "0 5px", border: `1px solid ${color}`, borderRadius: 4, color, fontWeight: 700, fontSize: 11 }} title={g.misses.length ? g.misses.join(", ") : "All checks agree"}>
      {g.grade}
    </span>
  );
}
/** Why the call: its setup and channel, and the channel votes behind the day's side. */
const Why = ({ why }: { why?: string }) => (why ? <div style={{ color: "var(--text)" }}>Why: {why}</div> : null);
/** What disagrees with the call, one muted line. */
const Misses = ({ g }: { g?: GradeResult | null }) => (g && g.misses.length ? <div className="muted">{g.misses.join(" · ")}</div> : null);

function Open({ t, ltp, ctx, grade, why }: { t: PlannedTrade; ltp: number; ctx: PanelCtx; grade?: GradeResult | null; why?: string }) {
  const p = t.plan!;
  const now = (ltp - t.entry) * (t.side === "up" ? 1 : -1) * p.delta * (p.cost / p.premium);
  return (
    <div>
      <div style={{ fontWeight: 700, color: sideColor(t.side), fontSize: 13 }}>
        {callTitle(p, ctx.sym, t.side)}
        <GradeTag g={grade} />
      </div>
      <Why why={why} />
      <Misses g={grade} />
      <Levels entryLabel="Bought" entry={t.entry} stop={t.stop} t1={t.t1Index === undefined ? t.t1 : undefined} target={t.target} plan={p} />
      {t.t1Index !== undefined && <div className="muted">T1 hit: {t1Lots(p.lots)} lot{t1Lots(p.lots) > 1 ? "s" : ""} booked, SL at cost</div>}
      <div className="levels-row" style={{ marginTop: 2 }}>
        <span>Now</span>
        <strong>{pts(ltp)}</strong>
        <strong className={now > 0 ? "pos" : now < 0 ? "neg" : ""}>≈ {signedRs(now)}</strong>
      </div>
      <div className="muted">Exit by {ctx.exit}</div>
    </div>
  );
}

function Blocked() {
  return <div style={{ fontWeight: 700, color: "var(--loss)", fontSize: 13 }}>■ No new trades today</div>;
}

/** The next likely trade (CE or PE) from the current price, if it triggers. */
export interface NextTrade {
  label: string;
  side: Side;
  setup: string;
  entry: number;
  stop: number;
  t1: number;
  target: number;
  plan: CallPlan | null;
  grade?: GradeResult | null;
  why?: string;
}

/** Reward to risk from the chart levels, as "1:1.8". */
const rr = (t: { entry: number; stop: number; t1: number; target: number }) => {
  const r = Math.abs(t.entry - t.stop);
  return `1:${(Math.abs(t.t1 - t.entry) / r).toFixed(1)} / 1:${(Math.abs(t.target - t.entry) / r).toFixed(1)}`;
};

/** One call: BUY CE / PE title and its levels. */
function Call({ t, sym, first }: { t: { side: Side; entry: number; stop: number; t1: number; target: number; plan: CallPlan | null; grade?: GradeResult | null; why?: string }; sym: string; first: boolean }) {
  return (
    <div style={first ? undefined : { marginTop: 6, paddingTop: 6, borderTop: "1px solid var(--border)" }}>
      <div style={{ fontWeight: 700, color: sideColor(t.side), fontSize: 13 }}>
        {callTitle(t.plan, sym, t.side)} <span className="muted" style={{ fontWeight: 400 }}>· R:R {rr(t)}</span>
        <GradeTag g={t.grade} />
      </div>
      <Why why={t.why} />
      <Misses g={t.grade} />
      <Levels entryLabel={buyAt(t.side)} entry={t.entry} stop={t.stop} t1={t.t1} target={t.target} plan={t.plan} />
      {noFit(t.plan, sym) && <div className="muted">{noFit(t.plan, sym)}</div>}
    </div>
  );
}

function Wait({ next, trades, sym, lean }: { next: boolean; trades: NextTrade[]; sym: string; lean?: LeanRead }) {
  return (
    <div>
      <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 2 }}>
        ◆ {next ? "Session closed" : "Wait"}
        {trades.length > 1 ? " · whichever triggers" : trades.length ? "" : lean?.lean === "flat" ? " · no call on a flat day" : " · no call yet"}
        <LeanTag lean={lean} />
      </div>
      {trades.map((t, k) => (
        <Call key={t.side} t={t} sym={sym} first={k === 0} />
      ))}
    </div>
  );
}

const GAP_LABEL: Record<GapKind, string> = { up: "Gap up", flat: "Flat", down: "Gap down" };

/** After the close: tomorrow's call for a gap-up, flat or gap-down open. */
export function ScenarioPanel({
  day,
  scenarios,
  stats,
  pick,
  onPick,
  lastDay,
  ctx = NIFTY_CTX,
  priced = "estimates",
  onHide,
}: {
  ctx?: PanelCtx;
  priced?: string;
  day: string;
  scenarios: Scenario[];
  stats: GapStats;
  pick: GapKind;
  onPick: (k: GapKind) => void;
  lastDay: { label: string; trades: number; net: number } | null;
  onHide?: () => void;
}) {
  const sc = scenarios.find((x) => x.kind === pick)!;
  const pct = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(2)}%`;
  const sub = (k: GapKind) => (k === "up" ? pct(stats.up.typical) : k === "down" ? pct(stats.down.typical) : "±0.2%");
  return (
    <div style={box}>
      <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
        <div style={{ fontWeight: 700, fontSize: 13 }}>
          {shortDate(day)} · opens ≈ {pts(sc.open)}
          <LeanTag lean={ctx.lean} />
        </div>
        {onHide && <HideBtn onHide={onHide} />}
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
      {sc.calls.length ? (
        sc.calls.map((t, k) => <Call key={t.side} t={t} sym={ctx.sym} first={k === 0} />)
      ) : (
        <div style={{ fontWeight: 700 }}>No call{ctx.lean?.lean === "flat" ? " · flat day" : ""}</div>
      )}
      {lastDay && lastDay.trades > 0 && (
        <div className="muted" style={{ marginTop: 4 }}>
          {lastDay.label}: {lastDay.trades} trade{lastDay.trades > 1 ? "s" : ""} ·{" "}
          <span className={lastDay.net > 0 ? "pos" : lastDay.net < 0 ? "neg" : ""}>≈ {signedRs(lastDay.net)}</span>
        </div>
      )}
      <div className="muted" style={{ marginTop: 4, fontSize: 11 }}>
        Exit by {ctx.exit} · {priced} · not advice
      </div>
    </div>
  );
}
