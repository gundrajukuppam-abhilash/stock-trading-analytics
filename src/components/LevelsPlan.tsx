"use client";

/**
 * Trade setups › Today / Tomorrow (Nifty): Step 1 the session's key levels with what backs each one,
 * Step 2 the user's strategy pick (credit spread by default) turned into a plan from those levels.
 */
import { useEffect, useState } from "react";
import { circled, type Level, SOURCES } from "@/lib/levels";
import { DEFAULT_STRATEGY, planFor, type PlanCtx, STRATEGIES, type StrategyId } from "@/lib/strategy-plans";

const STORE = "tl_strategy";
const lv = (n: number) => Math.round(n).toLocaleString("en-IN");

export interface ReadItem {
  label: string;
  value: string;
  tone?: "pos" | "neg";
}

export function useStrategy(): [StrategyId, (s: StrategyId) => void] {
  const [s, setS] = useState<StrategyId>(DEFAULT_STRATEGY);
  useEffect(() => {
    const v = localStorage.getItem(STORE) as StrategyId | null;
    if (v && STRATEGIES.some((x) => x.id === v)) setS(v);
  }, []);
  return [
    s,
    (v) => {
      setS(v);
      localStorage.setItem(STORE, v);
    },
  ];
}

function LevelRow({ l, spotAfter }: { l: Level; spotAfter?: number }) {
  const res = l.kind === "Resistance";
  return (
    <>
      <div className="lv-row">
        <span className="lv-n" style={{ color: res ? "var(--loss)" : "var(--profit)" }}>
          {circled(l.n)}
        </span>
        <span className="lv-price">{lv(l.price)}</span>
        <span className="lv-kind muted small">{res ? "R" : "S"}</span>
        <span className="lv-src">
          {SOURCES.map((k) => {
            const s = l.sources.find((x) => x.src === k);
            return (
              <span key={k} className={`lv-chip${s ? " on" : ""}`} title={s?.why ?? `no ${k} signal`}>
                {k}
              </span>
            );
          })}
        </span>
        <span className="lv-str" aria-label={`strength ${l.strength} of 5`}>
          {"●".repeat(l.strength)}
          <span style={{ opacity: 0.2 }}>{"●".repeat(5 - l.strength)}</span>
        </span>
      </div>
      <div className="lv-why muted small">{l.sources.map((s) => s.why).join(" · ")}</div>
      {spotAfter != null && (
        <div className="lv-now">
          <span>NOW</span> {lv(spotAfter)}
        </div>
      )}
    </>
  );
}

export function LevelsPlan({
  title,
  read,
  levels,
  ctx,
  strategy,
  onStrategy,
  onChart,
  onToggleChart,
}: {
  title: string;
  read: ReadItem[];
  levels: Level[];
  ctx: PlanCtx;
  strategy: StrategyId;
  onStrategy: (s: StrategyId) => void;
  /** Whether the picked strategy's lines are on the chart. */
  onChart: boolean;
  onToggleChart: (on: boolean) => void;
}) {
  const plan = planFor(strategy, ctx);
  // Spot goes between the last resistance and the first support.
  const lastR = levels.filter((l) => l.price > ctx.spot).length - 1;
  return (
    <div className="card lv">
      <div className="call-kicker">{title}</div>
      <div className="lv-read">
        {read.map((r) => (
          <span key={r.label}>
            <span className="muted">{r.label}</span> <b className={r.tone}>{r.value}</b>
          </span>
        ))}
      </div>
      <div className="lv-head muted small">1 · Levels (2+ signals within 15 pts)</div>
      {levels.length ? (
        <div className="lv-list">
          {lastR < 0 && (
            <div className="lv-now">
              <span>NOW</span> {lv(ctx.spot)}
            </div>
          )}
          {levels.map((l, i) => (
            <LevelRow key={l.n} l={l} spotAfter={i === lastR ? ctx.spot : undefined} />
          ))}
        </div>
      ) : (
        <div className="muted small">No levels yet.</div>
      )}
      <div className="lv-head muted small">2 · Pick a strategy</div>
      <div className="lv-picks" role="radiogroup" aria-label="Strategy">
        {STRATEGIES.map((s) => (
          <button key={s.id} role="radio" aria-checked={strategy === s.id} className={`btn btn-sm${strategy === s.id ? " on" : ""}`} onClick={() => {
              // Clicking a strategy draws its lines; clicking the shown one again hides them.
              if (s.id === strategy) onToggleChart(!onChart);
              else {
                onStrategy(s.id);
                onToggleChart(true);
              }
            }}>
            {s.label}
            {s.id === DEFAULT_STRATEGY && <span className="muted"> · default</span>}
          </button>
        ))}
      </div>
      <div className={`lv-fit small ${plan.fit.ok ? "pos" : "warn"}`}>{plan.fit.text}</div>
      <div className="muted small">{onChart ? "Lines on the chart · tap the strategy again to hide" : "Tap a strategy to draw its lines on the chart"}</div>
      {plan.none && <div className="muted small">No plan: {plan.none}.</div>}
      {plan.trades.map((t) => (
        <div key={t.title} className="lv-plan">
          <div className="lv-plan-head">
            <b style={{ color: t.tone === "pos" ? "var(--profit)" : t.tone === "neg" ? "var(--loss)" : undefined }}>{t.title}</b>
            <span className="muted small">{t.legs}</span>
          </div>
          {t.rows.map(([k, v, tone]) => (
            <div key={k} className="lv-plan-row">
              <span className="muted">{k}</span>
              <span className={tone}>{v}</span>
            </div>
          ))}
        </div>
      ))}
      <div className="muted small">Nifty index levels · {plan.expiry} expiry · check premiums on Kite</div>
    </div>
  );
}
