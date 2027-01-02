"use client";

/**
 * Trade setups › Today / Tomorrow (Nifty): Step 1 the session's key levels with what backs each one,
 * Step 2 the user's strategy pick (credit spread by default) turned into a plan from those levels.
 */
import { useEffect, useState } from "react";
import { circled, type Level, SOURCES } from "@/lib/levels";
import type { LiveView } from "@/lib/plan-live";
import { DEFAULT_STRATEGY, planFor, type PlanCtx, spreadLevel, STRATEGIES, type StrategyId } from "@/lib/strategy-plans";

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

function LevelRow({ l, spotAfter, now, onPick }: { l: Level; spotAfter?: number; now: string; onPick: () => void }) {
  const res = l.kind === "Resistance";
  return (
    <>
      <div className="lv-row" role="button" tabIndex={0} onClick={onPick} onKeyDown={(e) => e.key === "Enter" && onPick()}>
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
      <div className="lv-why muted small" onClick={onPick}>{l.sources.map((s) => s.why).join(" · ")}</div>
      {spotAfter != null && (
        <div className="lv-now">
          <span>{now}</span> {lv(spotAfter)}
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
  gap,
  onAt,
  live,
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
  /** Tomorrow: the opening scenario (gap up / flat / gap down) the plan is for. */
  gap?: { options: { kind: string; label: string; sub: string }[]; pick: string; onPick: (k: string) => void };
  /** Credit spread: pick the level to sell at. */
  onAt: (n: number) => void;
  /** Today, live: the trades to show (fixed once triggered) and their status. */
  live?: LiveView | null;
}) {
  const plan = planFor(strategy, ctx);
  const trades = live?.trades ?? plan.trades;
  const [tab, setTab] = useState<"levels" | "plan">("plan");
  const atLevel = strategy === "spread" ? spreadLevel(ctx) : null;
  // Spot goes between the last resistance and the first support.
  const lastR = levels.filter((l) => l.price > ctx.spot).length - 1;
  const now = gap ? "OPEN" : "NOW";
  const stratLabel = STRATEGIES.find((x) => x.id === strategy)?.label ?? "";
  const gapLabel = gap?.options.find((o) => o.kind === gap.pick)?.label;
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
      <div className="seg" role="tablist" aria-label="Levels or plan" style={{ display: "flex" }}>
        {(["plan", "levels"] as const).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} style={{ flex: 1 }}>
            {t === "levels" ? `Levels (${levels.length})` : "Plan"}
          </button>
        ))}
      </div>
      {tab === "levels" && (
        <>
      <div className="muted small">Each level has 2+ signals within 15 pts. Tap one to sell a credit spread there.</div>
      {levels.length ? (
        <div className="lv-list">
          {lastR < 0 && (
            <div className="lv-now">
              <span>{now}</span> {lv(ctx.spot)}
            </div>
          )}
          {levels.map((l, i) => (
            <LevelRow
              key={l.n}
              l={l}
              now={now}
              spotAfter={i === lastR ? ctx.spot : undefined}
              onPick={() => {
                onAt(l.n);
                onStrategy("spread");
                setTab("plan");
              }}
            />
          ))}
        </div>
      ) : (
        <div className="muted small">No levels yet.</div>
      )}
        </>
      )}
      {tab === "plan" && (
        <>
      {gap && (
        <>
          <div className="muted small">Opening</div>
          <div className="seg" role="tablist" aria-label="Opening scenario" style={{ display: "flex" }}>
            {gap.options.map((o) => (
              <button key={o.kind} role="tab" aria-selected={gap.pick === o.kind} onClick={() => gap.onPick(o.kind)} style={{ flex: 1, padding: "3px 6px", lineHeight: 1.25 }}>
                <div style={{ fontSize: 12 }}>{o.label}</div>
                <div style={{ fontSize: 10, fontWeight: 400 }}>{o.sub}</div>
              </button>
            ))}
          </div>
        </>
      )}
      <div className="muted small">Strategy</div>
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
      {atLevel && (
        <div className="lv-at">
          <span className="muted small">Sell at</span>
          {levels.map((l) => (
            <button
              key={l.n}
              className={`lv-at-btn${l.n === atLevel.n ? " on" : ""}`}
              style={{ color: l.kind === "Resistance" ? "var(--loss)" : "var(--profit)" }}
              onClick={() => onAt(l.n)}
              aria-label={`Sell at level ${l.n}, ${lv(l.price)}`}
              title={lv(l.price)}
            >
              {circled(l.n)}
            </button>
          ))}
        </div>
      )}
      <div className="muted small">{onChart ? "Lines on the chart · tap Hide strategy levels under the chart to hide" : "Tap Show strategy levels under the chart to draw its lines"}</div>
      {plan.none && <div className="muted small">No plan: {plan.none}.</div>}
      {live?.status && <div className={`lv-live small ${live.tone ?? ""}`}>{live.status}</div>}
      {live?.rec.prev && <div className="muted small">{live.rec.prev}</div>}
      {trades.map((t) => (
        <div key={t.title} className="lv-plan">
          <div className="lv-plan-head">
            <b style={{ color: t.tone === "pos" ? "var(--profit)" : t.tone === "neg" ? "var(--loss)" : undefined }}>{t.title}</b>
            <span className="muted small">{t.legs}</span>
          </div>
          {t.rows.map(([k, v, tone]) => (
            <div key={k} className="lv-plan-row">
              <span className="muted">{k}</span>
              <span className={`lvl ${tone ?? ""}`}>{v}</span>
            </div>
          ))}
          <div className="lv-plan-row">
            <span className="muted">Lots</span>
            <span>
              <span className={t.size.lots > 0 ? "lvl" : "warn small"}>{t.size.text}</span>
              {t.size.why && <span className="muted small"> · {t.size.why}</span>}
            </span>
          </div>
          <div className="muted small">{t.note}</div>
          {t.extra && <div className="muted small">{t.extra}</div>}
        </div>
      ))}
      <div className="muted small">Nifty index levels · {plan.expiry} expiry · check premiums on Kite</div>
        </>
      )}
    </div>
  );
}
