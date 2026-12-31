"use client";

import { useEffect, useState } from "react";
import { fmtDate } from "@/lib/format";
import { px } from "@/lib/nifty-channels";
import { type CallPlan, DEFAULT_SETTINGS, type TraderSettings } from "@/lib/nifty-options";
import { type DayPlan, t1Lots } from "@/lib/nifty-plan";
import type { GapKind, GapStats, Scenario } from "@/lib/nifty-scenarios";
import type { LeanRead } from "@/lib/day-lean";
import { type Spread, SPREAD_BOOK, SPREAD_LOTS, SPREAD_STOP, SPREAD_WEEK_STOP } from "@/lib/nifty-spread";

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

export const NIFTY_CTX: PanelCtx = { sym: "NIFTY", exit: "15:15", from: "09:30", candle: "15-min" };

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
  background: "var(--surface)",
  border: "1px solid var(--border)",
  borderRadius: 10,
  padding: "10px 12px",
  fontSize: 13,
  lineHeight: 1.45,
};

type Side = "up" | "down";
const rightOf = (side: Side) => (side === "up" ? "CE" : "PE");
const sideColor = (side: Side) => (side === "up" ? "var(--profit)" : "var(--loss)");

/** Reward to risk from the chart levels: to T1 and to the final target. */
const rr = (t: { entry: number; stop: number; t1?: number; target: number }) => {
  const r = Math.abs(t.entry - t.stop) || 1;
  const to = (x: number) => `1:${(Math.abs(x - t.entry) / r).toFixed(1)}`;
  return t.t1 !== undefined ? `${to(t.t1)} (T1) · ${to(t.target)} (T2)` : to(t.target);
};

/** The big action line: WAIT, BUY CE, BUY PE, HOLD CE ... */
function Action({ text, color, note }: { text: string; color?: string; note?: string }) {
  return (
    <div className="call-action">
      <strong style={{ color }}>{text}</strong>
      {note && <span className="muted">{note}</span>}
    </div>
  );
}

/** Label / value rows. */
function Rows({ rows }: { rows: [string, React.ReactNode, string?][] }) {
  return (
    <dl className="call-kv">
      {rows.map(([k, v, cls]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd className={cls}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The option to buy: lots, strike, CE/PE, expiry, premium. */
function leg(p: CallPlan | null, sym: string, side: Side): string {
  if (!p) return `${sym} ${rightOf(side)} (set lot size in Chart settings)`;
  return `${sym} ${p.strike} ${p.right} · ${shortDate(p.expiry)}`;
}

type CallLike = { side: Side; entry: number; stop: number; t1?: number; target: number; plan: CallPlan | null; strategy?: string };

/** One call as rows: strategy, option leg, entry, stop loss, target, R:R. */
function CallRows({ t, sym, entryLabel }: { t: CallLike; sym: string; entryLabel: string }) {
  const p = t.plan;
  return (
    <Rows
      rows={[
        ["Strategy", t.strategy ?? "—"],
        ["Option", leg(p, sym, t.side)],
        ["Entry", <span key="e" className="lvl">{pts(t.entry)} <span className="muted small">{entryLabel.toLowerCase()}</span></span>],
        ["Stop loss", <span key="s" className="lvl">{pts(t.stop)}</span>, "neg"],
        ...(t.t1 !== undefined ? ([["Target 1", <span key="t1" className="lvl">{pts(t.t1)}</span>, "pos"]] as [string, React.ReactNode, string][]) : []),
        [t.t1 !== undefined ? "Target 2" : "Target", <span key="t2" className="lvl">{pts(t.target)}</span>, "pos"],
        ["Risk : reward", rr(t)],
      ]}
    />
  );
}

/** Today's call: one clear action and its numbers. */
export function PlanPanel({
  today,
  nextSession,
  ltp,
  next = [],
  ctx = NIFTY_CTX,
  openStrategy,
}: {
  ctx?: PanelCtx;
  /** Strategy of the trade being held. */
  openStrategy?: string;
  /** The next call that could trigger (favoured side first). */
  next?: NextTrade[];
  today: DayPlan | null;
  /** The session is over: the call is for the next one. */
  nextSession: boolean;
  ltp: number;
}) {
  const open = today?.open ?? null;
  const closed = today?.trades.filter((t) => t.result) ?? [];
  const net = closed.reduce((a, t) => a + (t.rupees ?? 0), 0);
  const done = closed.length > 0 && (
    <div className="muted small" style={{ marginTop: 6 }}>
      Closed today: {closed.length} trade{closed.length > 1 ? "s" : ""} · <span className={net > 0 ? "pos" : net < 0 ? "neg" : ""}>≈ {signedRs(net)}</span>
    </div>
  );

  if (open) {
    const p = open.plan!;
    const now = (ltp - open.entry) * (open.side === "up" ? 1 : -1) * p.delta * (p.cost / p.premium);
    const t1Done = open.t1Index !== undefined;
    return (
      <div style={box} className="call-box">
        <div className="call-kicker">Option buy</div>
        <Action text={`HOLD ${p.right}`} color={sideColor(open.side)} note={`exit by ${ctx.exit}`} />
        <CallRows t={{ ...open, t1: t1Done ? undefined : open.t1, strategy: openStrategy }} sym={ctx.sym} entryLabel="Bought at" />
        <Rows rows={[["Now", <>{pts(ltp)} · <span className={now > 0 ? "pos" : now < 0 ? "neg" : ""}>≈ {signedRs(now)}</span></>]]} />
        {t1Done && <div className="muted small">T1 hit: {t1Lots(p.lots)} lot{t1Lots(p.lots) > 1 ? "s" : ""} booked, stop moved to cost</div>}
        {done}
      </div>
    );
  }
  if (today?.blocked)
    return (
      <div style={box} className="call-box">
        <div className="call-kicker">Option buy</div>
        <Action text="STOP" color="var(--loss)" note="daily limit reached · no new trades today" />
        {done}
      </div>
    );

  const t = next[0];
  const flat = ctx.lean?.lean === "flat";
  return (
    <div style={box} className="call-box">
      <div className="call-kicker">Option buy</div>
      {t ? (
        <>
          <Action text={`BUY ${rightOf(t.side)}`} color={sideColor(t.side)} />
          <CallRows t={{ ...t, strategy: t.strategy ?? `${t.setup} · ${t.label} channel` }} sym={ctx.sym} entryLabel={t.side === "up" ? "Candle close above" : "Candle close below"} />
        </>
      ) : (
        <Action text="WAIT" note={nextSession ? "session closed · see Tomorrow" : flat ? "flat day: no CE or PE today" : "no setup near the price yet"} />
      )}
      {done}
    </div>
  );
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
  strategy?: string;
}

const GAP_LABEL: Record<GapKind, string> = { up: "Gap up", flat: "Flat", down: "Gap down" };

/** Tomorrow's call for a gap-up, flat or gap-down open. */
export function ScenarioPanel({
  day,
  scenarios,
  stats,
  pick,
  onPick,
  ctx = NIFTY_CTX,
}: {
  ctx?: PanelCtx;
  day: string;
  scenarios: (Omit<Scenario, "calls"> & { calls: (Scenario["calls"][number] & { strategy?: string })[] })[];
  stats: GapStats;
  pick: GapKind;
  onPick: (k: GapKind) => void;
}) {
  const sc = scenarios.find((x) => x.kind === pick)!;
  const pct = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(2)}%`;
  const sub = (k: GapKind) => (k === "up" ? pct(stats.up.typical) : k === "down" ? pct(stats.down.typical) : "±0.2%");
  const t = sc.calls[0];
  return (
    <div style={box} className="call-box">
      <div className="call-kicker">Option buy · {shortDate(day)}</div>
      <div className="muted small">
        {shortDate(day)} · if it opens near {pts(sc.open)}
      </div>
      <div className="seg" role="tablist" aria-label="Opening scenario" style={{ margin: "6px 0 8px", display: "flex" }}>
        {(["up", "flat", "down"] as GapKind[]).map((k) => (
          <button key={k} role="tab" aria-selected={pick === k} onClick={() => onPick(k)} style={{ flex: 1, padding: "3px 6px", lineHeight: 1.25 }}>
            <div style={{ fontSize: 12 }}>{GAP_LABEL[k]}</div>
            <div style={{ fontSize: 10, fontWeight: 400 }}>{sub(k)}</div>
          </button>
        ))}
      </div>
      {sc.twoSided && sc.calls.length > 0 ? (
        // Flat day: no lean, so take whichever side breaks first.
        <>
          <div className="muted small">Flat day · take whichever triggers first</div>
          {sc.calls.map((c) => (
            <div key={c.side} style={{ marginTop: 8 }}>
              <Action text={`BUY ${rightOf(c.side)}`} color={sideColor(c.side)} note={`if: ${c.trigger}`} />
              <CallRows t={c} sym={ctx.sym} entryLabel={c.side === "up" ? "Candle close above" : "Candle close below"} />
            </div>
          ))}
        </>
      ) : t ? (
        <>
          <Action text={`BUY ${rightOf(t.side)}`} color={sideColor(t.side)} />
          <CallRows t={t} sym={ctx.sym} entryLabel={t.side === "up" ? "Candle close above" : "Candle close below"} />
        </>
      ) : (
        <Action text="WAIT" note={ctx.lean?.lean === "flat" ? "flat day: no setup near either side" : "no setup for this open"} />
      )}
    </div>
  );
}

const k = (n: number) => `₹${Math.round(n / 1000)}k`;

/** The day's credit spread (Nifty only): bull put on a positive day, bear call on a negative one. */
export function SpreadPanel({ spread, flat, lotSize }: { spread: Spread | null; flat: boolean; lotSize: number }) {
  if (!spread)
    return flat ? (
      <div style={box} className="call-box">
        <div className="call-kicker">Spread</div>
        <Action text="NO SPREAD" note="flat day" />
      </div>
    ) : null;
  const s = spread;
  const [a, b] = SPREAD_LOTS;
  const stop = s.stopAt.every((x) => Number.isFinite(x)) ? ` · Nifty ≈ ${pts(s.stopAt[1])}–${pts(s.stopAt[0])}` : "";
  return (
    <div style={box} className="call-box">
      <div className="call-kicker">Spread</div>
      <Action text={s.kind === "bull put" ? "BULL PUT SPREAD" : "BEAR CALL SPREAD"} color={s.kind === "bull put" ? "var(--profit)" : "var(--loss)"} note={`${shortDate(s.expiry)} expiry`} />
      <Rows
        rows={[
          ["Sell", `NIFTY ${s.sell} ${s.right}`],
          ["Buy", `NIFTY ${s.buy} ${s.right}`],
          ["Lots", `${a}–${b} × ${lotSize}`],
          ["Book profit", `${k(SPREAD_BOOK[0])}–${k(SPREAD_BOOK[1])}`, "pos"],
          ["Stop loss", `${k(SPREAD_STOP)} loss${stop}`, "neg"],
          ["Max loss", `${rs(s.maxLossUnit * lotSize * a)}–${rs(s.maxLossUnit * lotSize * b)}`, "neg"],
        ]}
      />
      <div className="muted small">1 trade a day · stop for the week after {k(SPREAD_WEEK_STOP)} loss · check premiums on Kite</div>
    </div>
  );
}
