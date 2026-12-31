"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type Check, type Family, type OiSnap, oiSnap, type State, type Verdict } from "@/lib/confirm";
import { marketOpen } from "@/lib/market-hours";
import type { MoversData } from "@/lib/movers";
import type { OiCandle, StrikeRow } from "@/lib/option-oi";

type Series = Record<number, { today: OiCandle[]; prevOi: number | null; prevClose: number | null }>;
interface Chain {
  spot: number;
  rows: StrikeRow[];
}

const STEP = 50;
const CHAIN_EVERY = 60_000;
const MOVERS_EVERY = 20_000;
const CANDLES_EVERY = 5 * 60_000;

/**
 * Live data behind the confirmations (Nifty only): the movers feed (market strength, volume) and the
 * option chain with ATM ±2 strikes' 5-minute OI candles. Refreshes while the market is open.
 */
export function useConfirmFeed(enabled: boolean): { movers: MoversData | null; chain: Chain | null; series: Series; loggedOut: boolean } {
  const [movers, setMovers] = useState<MoversData | null>(null);
  const [chain, setChain] = useState<Chain | null>(null);
  const [series, setSeries] = useState<Series>({});
  const [loggedOut, setLoggedOut] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const load = () =>
      fetch("/api/nifty/movers", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => live && j?.stocks && setMovers(j))
        .catch(() => {});
    load();
    const id = setInterval(() => marketOpen() && load(), MOVERS_EVERY);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const load = () =>
      fetch("/api/kite/oi-chain", { cache: "no-store" })
        .then((r) => {
          if (r.status === 401) {
            if (live) setLoggedOut(true);
            return null;
          }
          return r.ok ? r.json() : null;
        })
        .then((j) => live && j?.rows && setChain({ spot: j.spot, rows: j.rows }))
        .catch(() => {});
    load();
    const id = setInterval(() => marketOpen() && load(), CHAIN_EVERY);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [enabled]);

  // ATM ±2 strikes (10 contracts): enough for the bias and the range read.
  const tokenKey = useMemo(() => {
    if (!chain) return "";
    const atm = Math.round(chain.spot / STEP) * STEP;
    return chain.rows
      .filter((r) => Math.abs(r.strike - atm) <= 2 * STEP)
      .flatMap((r) => [r.ce?.token, r.pe?.token])
      .filter((t): t is number => !!t)
      .join(",");
  }, [chain]);
  const run = useRef(0);
  const loadCandles = useCallback(async (tokens: number[]) => {
    const me = ++run.current;
    for (let i = 0; i < tokens.length; i += 6) {
      try {
        const res = await fetch(`/api/kite/oi-candles?tokens=${tokens.slice(i, i + 6).join(",")}`, { cache: "no-store" });
        const json = await res.json();
        if (me !== run.current) return;
        if (res.ok) setSeries((s) => ({ ...s, ...json.series }));
      } catch {
        /* the next round retries */
      }
    }
  }, []);
  useEffect(() => {
    if (!enabled || !tokenKey) return;
    const tokens = tokenKey.split(",").map(Number);
    loadCandles(tokens);
    // Just after each 5-minute candle closes.
    let id: ReturnType<typeof setTimeout>;
    const next = () => {
      const wait = CANDLES_EVERY - ((Date.now() - 20_000) % CANDLES_EVERY);
      id = setTimeout(() => {
        if (marketOpen()) loadCandles(tokens);
        next();
      }, wait);
    };
    next();
    return () => clearTimeout(id);
  }, [enabled, tokenKey, loadCandles]);

  return { movers, chain, series, loggedOut };
}

/** OI snapshot with prevOi filled from the candles. `windowMin` 0 = the whole day. */
export function snapOf(chain: Chain | null, series: Series, windowMin: number): OiSnap | null {
  if (!chain) return null;
  const rows: StrikeRow[] = chain.rows.map((r) => ({
    strike: r.strike,
    ce: r.ce ? { ...r.ce, prevOi: series[r.ce.token]?.prevOi ?? null } : null,
    pe: r.pe ? { ...r.pe, prevOi: series[r.pe.token]?.prevOi ?? null } : null,
  }));
  return oiSnap(rows, chain.spot, series, windowMin, STEP);
}

const TONE: Record<State, { fg: string; ink: string; bd: string; bg: string }> = {
  READY: { fg: "var(--profit)", ink: "#06281a", bd: "rgba(52,211,153,.45)", bg: "rgba(52,211,153,.08)" },
  "IN TRADE": { fg: "var(--profit)", ink: "#06281a", bd: "rgba(52,211,153,.45)", bg: "rgba(52,211,153,.08)" },
  WAIT: { fg: "var(--amber)", ink: "#2a1f05", bd: "rgba(251,191,36,.45)", bg: "rgba(251,191,36,.08)" },
  WATCH: { fg: "#3a414d", ink: "var(--text)", bd: "var(--border-2)", bg: "var(--surface-0)" },
};

function Mark({ c }: { c: Check }) {
  if (c.warn)
    return (
      <span className="cf-mark" style={{ background: c.ok ? "var(--profit)" : "rgba(251,191,36,.15)", color: c.ok ? "#06281a" : "var(--amber)" }} aria-label={c.ok ? "ticked" : "warning"} role="img">
        {c.ok ? "✓" : "!"}
      </span>
    );
  if (c.ok === null)
    return (
      <span className="cf-mark" style={{ border: "2px dashed var(--border-2)" }} aria-label="no data" role="img">
        ?
      </span>
    );
  return c.ok ? (
    <span className="cf-mark" style={{ background: "var(--profit)", color: "#06281a" }} aria-label="met" role="img">
      ✓
    </span>
  ) : (
    <span className="cf-mark" style={{ border: "2px solid var(--border-2)", color: "var(--text-2)" }} aria-label="not met" role="img">
      ✕
    </span>
  );
}

function Group({ label, count, items, onEvent }: { label: string; count: string; items: Check[]; onEvent?: (v: boolean) => void }) {
  return (
    <div className="cf-group">
      <div className="cf-head">
        <span>{label}</span>
        <span className="num">{count}</span>
      </div>
      <ul>
        {items.map((c) => (
          <li key={c.key}>
            {c.warn && onEvent ? (
              <input type="checkbox" checked={!!c.ok} onChange={(e) => onEvent(e.target.checked)} aria-label={c.label} className="cf-tick" />
            ) : (
              <Mark c={c} />
            )}
            <div>
              <div style={{ fontWeight: 600, color: c.ok === false && !c.warn ? "var(--text-3)" : undefined }}>{c.label}</div>
              <div className="muted small">{c.detail}</div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The one line under BUY CE / BUY PE ("Breakout · 2/3 confirm · no blocks"). Tap it for the trigger,
 * the three confirmations and the blocks.
 */
export function ConfirmLine({
  v,
  trigger,
  conf,
  blk,
  onEvent,
  alertOn,
  onAlert,
}: {
  v: Verdict;
  trigger: { family: Family; title: string; detail: string };
  conf: Check[];
  blk: Check[];
  onEvent?: (v: boolean) => void;
  alertOn?: boolean;
  onAlert?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const t = TONE[v.state];
  const hard = blk.filter((b) => !b.warn && b.ok === false).length;
  return (
    <div className="cf">
      <button className="cf-line" aria-expanded={open} onClick={() => setOpen(!open)} style={{ borderColor: t.bd, background: t.bg }}>
        <span className="cf-chip" style={{ background: t.fg, color: t.ink }}>
          {v.state}
        </span>
        <span style={{ fontWeight: 700 }}>{v.text}</span>
        <span className="muted small" style={{ marginLeft: "auto" }}>
          {open ? "Hide" : "Why?"}
        </span>
      </button>
      {open && (
        <div className="cf-why">
          <Group label="TRIGGER" count={trigger.family} items={[{ key: "t", label: trigger.title, detail: trigger.detail, ok: v.state === "WATCH" ? null : true }]} />
          <Group label="CONFIRM · NEED 2 OF 3" count={`${v.met} / ${conf.length}`} items={conf} />
          <Group label="BLOCKS · NEED NONE" count={String(hard)} items={blk} onEvent={onEvent} />
          {onAlert && (
            <label className="check-alert" style={{ marginTop: 0 }}>
              <span>🔔 Alert me when a call turns READY</span>
              <input type="checkbox" checked={!!alertOn} onChange={onAlert} />
            </label>
          )}
        </div>
      )}
    </div>
  );
}

export interface TriggerRow {
  key: string;
  time: string;
  family: Family;
  right: "CE" | "PE";
  detail: string;
  status: string;
  good: boolean;
}

/** Today's triggers, newest first, with how each was judged. */
export function TriggerList({ rows }: { rows: TriggerRow[] }) {
  return (
    <div className="card">
      <div className="card-head">
        <h2>Today&apos;s triggers</h2>
      </div>
      {rows.length === 0 ? (
        <div className="muted small">No support, rejection or breakout has fired yet today.</div>
      ) : (
        <ul className="cf-trig">
          {rows.map((r) => (
            <li key={r.key}>
              <span className="num muted small">{r.time}</span>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>
                  {r.family} <span className="muted">· Buy {r.right}</span>
                </div>
                <div className="muted small">{r.detail}</div>
              </div>
              <span className={`small ${r.good ? "pos" : "muted"}`} style={{ fontWeight: 700, textAlign: "right" }}>
                {r.status}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
