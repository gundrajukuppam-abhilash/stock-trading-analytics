"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type ScanSeries, loadScanBatch } from "@/lib/market-data";
import { SCAN_UNIVERSE, type UniverseItem, shortSymbol } from "@/lib/nifty50";
import { type EntryMode, type ScanResult, type SetupState, marketIsOpen, scanRank, scanSymbol } from "@/lib/signals";
import { type AlgoTrade, type Bias, DEFAULT_CONFIG, type StrategyConfig } from "@/lib/strategy";
import { CandleChart } from "./CandleChart";

const BATCH = 6;
const REFRESH_MS = 15 * 60_000;

type Filter = "all" | "active" | "fresh" | "watch_long" | "watch_short";

const fmtPx = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtWhen = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });

const SETUP_LABEL: Record<SetupState, string> = {
  long_active: "Long active",
  short_active: "Short active",
  watch_long: "Watch long",
  watch_short: "Watch short",
  none: "No setup",
};

export default function SignalsTab({ demo }: { demo: boolean }) {
  const [series, setSeries] = useState<Map<string, ScanSeries>>(new Map());
  const [errors, setErrors] = useState<Map<string, string>>(new Map());
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [scannedAt, setScannedAt] = useState<Date | null>(null);
  const [mode, setMode] = useState<EntryMode>("both");
  const [cfg, setCfg] = useState<StrategyConfig>(DEFAULT_CONFIG);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [auto, setAuto] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const runId = useRef(0);

  const scan = useCallback(async () => {
    const id = ++runId.current;
    const symbols = SCAN_UNIVERSE.map((u) => u.symbol);
    setFatal(null);
    setProgress({ done: 0, total: symbols.length });
    const nextErrors = new Map<string, string>();
    for (let k = 0; k < symbols.length; k += BATCH) {
      const batch = symbols.slice(k, k + BATCH);
      try {
        const res = await loadScanBatch(batch, demo);
        if (id !== runId.current) return;
        setSeries((prev) => {
          const m = new Map(prev);
          for (const s of res.series) m.set(s.symbol, s);
          return m;
        });
        for (const e of res.errors) nextErrors.set(e.symbol, e.error);
      } catch (err) {
        if (id !== runId.current) return;
        const msg = err instanceof Error ? err.message : "Scan failed";
        // Login / permission problems affect every batch: stop early.
        if (/log|session|access|permission/i.test(msg)) {
          setFatal(msg);
          setProgress(null);
          return;
        }
        for (const s of batch) nextErrors.set(s, msg);
      }
      setProgress({ done: Math.min(symbols.length, k + BATCH), total: symbols.length });
    }
    if (id !== runId.current) return;
    setErrors(nextErrors);
    setScannedAt(new Date());
    setProgress(null);
  }, [demo]);

  // First scan on open.
  useEffect(() => {
    scan();
    return () => {
      runId.current++;
    };
  }, [scan]);

  // Re-scan every 15 minutes while the market is open (live data only).
  useEffect(() => {
    if (demo || !auto) return;
    const t = setInterval(() => {
      if (progress || !marketIsOpen()) return;
      if (!scannedAt || Date.now() - scannedAt.getTime() >= REFRESH_MS) scan();
    }, 60_000);
    return () => clearInterval(t);
  }, [demo, auto, progress, scannedAt, scan]);

  const results = useMemo(() => {
    const now = new Date();
    const out = new Map<string, ScanResult>();
    for (const [sym, s] of series) {
      const r = scanSymbol(sym, s.daily, s.m15, cfg, mode, now);
      if (r) out.set(sym, r);
    }
    return out;
  }, [series, cfg, mode]);

  const rows = useMemo(() => {
    const q = query.trim().toUpperCase();
    return SCAN_UNIVERSE.filter((u) => !u.isIndex)
      .map((u) => ({ u, r: results.get(u.symbol) }))
      .filter(({ u, r }) => {
        if (q && !shortSymbol(u.symbol).includes(q) && !u.name.toUpperCase().includes(q)) return false;
        if (filter === "all") return true;
        if (!r) return false;
        if (filter === "active") return r.setup === "long_active" || r.setup === "short_active";
        if (filter === "fresh") return !!r.latest && r.latest.date === r.sessionDate;
        return r.setup === filter;
      })
      .sort((a, b) => {
        const ra = a.r ? scanRank(a.r) : 9;
        const rb = b.r ? scanRank(b.r) : 9;
        return ra - rb || a.u.symbol.localeCompare(b.u.symbol);
      });
  }, [results, filter, query]);

  const counts = useMemo(() => {
    const c = { long_active: 0, short_active: 0, watch_long: 0, watch_short: 0, fresh: 0 };
    for (const r of results.values()) {
      if (r.symbol === SCAN_UNIVERSE[0].symbol) continue;
      if (r.setup !== "none") c[r.setup]++;
      if (r.latest && r.latest.date === r.sessionDate) c.fresh++;
    }
    return c;
  }, [results]);

  const index = SCAN_UNIVERSE[0];
  const indexResult = results.get(index.symbol);
  const anyLive = [...results.values()].some((r) => r.live);
  const set = <K extends keyof StrategyConfig>(k: K, v: StrategyConfig[K]) => setCfg((c) => ({ ...c, [k]: v }));

  return (
    <div className="stack">
      <div className="card" style={{ borderLeft: "4px solid var(--accent)" }}>
        <strong>Price-action signals for NIFTY 50 and all 50 constituents.</strong>{" "}
        <span className="muted">
          Same rules as the Algo tab: weekly + daily bias, previous-day high/low (PDH/PDL), and a 15-minute breakout or inside-bar entry.
          Signals are for analysis only — not investment advice, and no orders are placed.
          {demo ? " Demo mode uses synthetic prices." : ""}
        </span>
      </div>

      <div className="card">
        <div className="filters" style={{ marginBottom: 10 }}>
          <label className="check">
            Entry
            <select value={mode} onChange={(e) => setMode(e.target.value as EntryMode)}>
              <option value="both">PDH/PDL breakout + inside bar</option>
              <option value="pdhl_breakout">PDH/PDL breakout</option>
              <option value="inside_bar">Inside-bar breakout</option>
            </select>
          </label>
          <label className="check">
            <input type="checkbox" checked={cfg.useWeeklyBias} onChange={(e) => set("useWeeklyBias", e.target.checked)} /> Weekly bias
          </label>
          <label className="check">
            <input type="checkbox" checked={cfg.useDailyBias} onChange={(e) => set("useDailyBias", e.target.checked)} /> Daily bias
          </label>
          <label className="check">
            Target
            <select value={cfg.targetR} onChange={(e) => set("targetR", Number(e.target.value))}>
              {[1, 1.5, 2, 3].map((r) => (
                <option key={r} value={r}>
                  {r}R
                </option>
              ))}
            </select>
          </label>
          <span className="spacer" style={{ flex: 1 }} />
          {!demo && (
            <label className="check small">
              <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Auto-refresh every 15 min
            </label>
          )}
          <button className="btn btn-primary btn-sm" onClick={scan} disabled={!!progress}>
            {progress ? `Scanning ${progress.done}/${progress.total}…` : "Scan now"}
          </button>
        </div>
        <div className="muted small">
          {scannedAt ? `Last scan ${fmtWhen(scannedAt.toISOString())} IST. ` : ""}
          {results.size > 0 && (anyLive ? "Market open: setups apply to today's session." : "Market closed: setups and levels are for the next session.")}
          {errors.size > 0 && ` ${errors.size} symbol(s) failed: ${[...errors.keys()].map(shortSymbol).join(", ")}.`}
        </div>
        {progress && (
          <div className="progress" aria-label="Scan progress">
            <div style={{ width: `${(progress.done / progress.total) * 100}%` }} />
          </div>
        )}
        {fatal && <div className="alert" style={{ margin: "12px 0 0", maxWidth: "none" }}>{fatal}</div>}
      </div>

      {indexResult && (
        <IndexCard item={index} r={indexResult} onOpen={() => setSelected(index.symbol)} active={selected === index.symbol} />
      )}

      <div className="tiles">
        <CountTile label="Long active" value={counts.long_active} tone="pos" onClick={() => setFilter("active")} />
        <CountTile label="Short active" value={counts.short_active} tone="neg" onClick={() => setFilter("active")} />
        <CountTile label="Signals in latest session" value={counts.fresh} onClick={() => setFilter("fresh")} />
        <CountTile label="Watch long (bullish bias)" value={counts.watch_long} tone="pos" onClick={() => setFilter("watch_long")} />
        <CountTile label="Watch short (bearish bias)" value={counts.watch_short} tone="neg" onClick={() => setFilter("watch_short")} />
      </div>

      {selected && series.get(selected) && results.get(selected) && (
        <Detail
          item={SCAN_UNIVERSE.find((u) => u.symbol === selected)!}
          s={series.get(selected)!}
          r={results.get(selected)!}
          onClose={() => setSelected(null)}
        />
      )}

      <div className="card">
        <div className="filters">
          <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
            <option value="all">All 50 stocks</option>
            <option value="active">Active trades</option>
            <option value="fresh">Signals in latest session</option>
            <option value="watch_long">Watch long</option>
            <option value="watch_short">Watch short</option>
          </select>
          <input placeholder="Search symbol or name" value={query} onChange={(e) => setQuery(e.target.value)} style={{ flex: "1 1 160px" }} />
          <span className="muted small">{rows.length} shown · tap a row for its chart</span>
        </div>
        <div className="table-wrap">
          <table className="scan-table">
            <thead>
              <tr>
                <th>Symbol</th>
                <th className="num">LTP</th>
                <th className="num">Chg</th>
                <th>Bias W / D</th>
                <th className="num">PDH</th>
                <th className="num">PDL</th>
                <th>Setup</th>
                <th>Latest signal</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ u, r }) => (
                <tr key={u.symbol} onClick={() => r && setSelected(u.symbol)} className={selected === u.symbol ? "is-selected" : undefined} style={{ cursor: r ? "pointer" : undefined }}>
                  <td>
                    <strong>{shortSymbol(u.symbol)}</strong>
                    <div className="muted small ellipsis">{u.name}</div>
                  </td>
                  {r ? (
                    <>
                      <td className="num">{fmtPx(r.lastPrice)}</td>
                      <td className={`num ${r.changePct == null ? "" : r.changePct >= 0 ? "pos" : "neg"}`}>
                        {r.changePct == null ? "—" : `${r.changePct >= 0 ? "+" : ""}${r.changePct.toFixed(2)}%`}
                      </td>
                      <td>
                        <BiasPill b={r.context?.weeklyBias} /> <BiasPill b={r.context?.dailyBias} />
                      </td>
                      <td className={`num ${r.position === "above_pdh" ? "pos" : ""}`}>{r.context ? fmtPx(r.context.pdh) : "—"}</td>
                      <td className={`num ${r.position === "below_pdl" ? "neg" : ""}`}>{r.context ? fmtPx(r.context.pdl) : "—"}</td>
                      <td>
                        <SetupPill s={r.setup} />
                      </td>
                      <td>
                        <SignalCell t={r.latest} sessionDate={r.sessionDate} />
                      </td>
                    </>
                  ) : (
                    <td colSpan={7} className="muted small">
                      {errors.get(u.symbol) ?? (progress ? "Loading…" : "No data")}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function IndexCard({ item, r, onOpen, active }: { item: UniverseItem; r: ScanResult; onOpen: () => void; active: boolean }) {
  return (
    <button type="button" className={`card index-card${active ? " is-selected" : ""}`} onClick={onOpen}>
      <div className="card-head" style={{ marginBottom: 6 }}>
        <h2>{item.name}</h2>
        <span style={{ fontWeight: 600 }}>
          {fmtPx(r.lastPrice)}{" "}
          {r.changePct != null && (
            <span className={r.changePct >= 0 ? "pos" : "neg"}>
              {r.changePct >= 0 ? "+" : ""}
              {r.changePct.toFixed(2)}%
            </span>
          )}
        </span>
      </div>
      <div className="index-meta">
        <span>
          Bias <BiasPill b={r.context?.weeklyBias} label="Weekly" /> <BiasPill b={r.context?.dailyBias} label="Daily" />
        </span>
        {r.context && (
          <span className="muted">
            PDH <strong className={r.position === "above_pdh" ? "pos" : ""}>{fmtPx(r.context.pdh)}</strong> · PDL{" "}
            <strong className={r.position === "below_pdl" ? "neg" : ""}>{fmtPx(r.context.pdl)}</strong>
          </span>
        )}
        <SetupPill s={r.setup} />
        <SignalCell t={r.latest} sessionDate={r.sessionDate} />
        <span className="muted small">Tap for chart →</span>
      </div>
    </button>
  );
}

function Detail({ item, s, r, onClose }: { item: UniverseItem; s: ScanSeries; r: ScanResult; onClose: () => void }) {
  const [picked, setPicked] = useState<AlgoTrade | null>(r.latest);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setPicked(r.latest);
    ref.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.symbol]);
  const trades = [...r.trades].reverse();
  return (
    <div className="card" ref={ref} style={{ scrollMarginTop: 70 }}>
      <div className="card-head">
        <h2>
          {shortSymbol(item.symbol)} <span className="muted small">{item.name}</span>
        </h2>
        <button className="btn btn-sm" onClick={onClose} aria-label="Close chart">
          Close
        </button>
      </div>
      <div className="index-meta" style={{ marginBottom: 4 }}>
        <span>
          {fmtPx(r.lastPrice)}{" "}
          {r.changePct != null && <span className={r.changePct >= 0 ? "pos" : "neg"}>{`${r.changePct >= 0 ? "+" : ""}${r.changePct.toFixed(2)}%`}</span>}
        </span>
        <span>
          <BiasPill b={r.context?.weeklyBias} label="Weekly" /> <BiasPill b={r.context?.dailyBias} label="Daily" />
        </span>
        <SetupPill s={r.setup} />
        {r.context && (
          <span className="muted small">
            {r.contextFor === "today" ? "Today" : "Next session"}: PDH {fmtPx(r.context.pdh)} · PDL {fmtPx(r.context.pdl)}
          </span>
        )}
      </div>
      <CandleChart symbol={item.symbol} daily={s.daily} m15={s.m15} trades={r.trades} selected={picked} />
      <h3 style={{ margin: "14px 0 6px" }}>Signals in the last {new Set(s.m15.map((c) => c.time.slice(0, 10))).size} sessions</h3>
      {trades.length === 0 ? (
        <div className="muted small">No signals in this window — the bias filter kept the strategy out, or price never broke a level.</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Side</th>
                <th>Signal</th>
                <th className="num">Entry</th>
                <th className="num">Stop</th>
                <th className="num">Target</th>
                <th>Result</th>
              </tr>
            </thead>
            <tbody>
              {trades.map((t) => (
                <tr key={`${t.entryTime}-${t.signal}`} onClick={() => setPicked(t)} className={picked === t ? "is-selected" : undefined} style={{ cursor: "pointer" }}>
                  <td>{fmtWhen(t.entryTime)}</td>
                  <td className={t.direction === "LONG" ? "pos" : "neg"}>{t.direction === "LONG" ? "▲ Buy" : "▼ Sell"}</td>
                  <td className="small">{t.signal}</td>
                  <td className="num">{fmtPx(t.entryPrice)}</td>
                  <td className="num">{fmtPx(t.stop)}</td>
                  <td className="num">{fmtPx(t.target)}</td>
                  <td>
                    <Outcome t={t} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function CountTile({ label, value, tone, onClick }: { label: string; value: number; tone?: "pos" | "neg"; onClick: () => void }) {
  return (
    <button type="button" className="tile tile-btn" onClick={onClick}>
      <div className="label">{label}</div>
      <div className={`value ${tone ?? ""}`}>{value}</div>
    </button>
  );
}

function BiasPill({ b, label }: { b?: Bias; label?: string }) {
  const text = b === "bull" ? "Bull" : b === "bear" ? "Bear" : "Neutral";
  return (
    <span className={`pill bias-${b ?? "neutral"}`}>
      {label ? `${label} ` : ""}
      {b === "bull" ? "▲" : b === "bear" ? "▼" : "●"} {text}
    </span>
  );
}

function SetupPill({ s }: { s: SetupState }) {
  return <span className={`pill setup-${s}`}>{SETUP_LABEL[s]}</span>;
}

function Outcome({ t }: { t: AlgoTrade }) {
  if (t.exitReason === "open") return <span className="pill setup-long_active">Open</span>;
  const label = t.exitReason === "target" ? "Target hit" : t.exitReason === "stop" ? "Stopped" : "Squared off";
  const pts = t.exitPrice != null ? (t.direction === "LONG" ? t.exitPrice - t.entryPrice : t.entryPrice - t.exitPrice) : 0;
  return (
    <span className={pts >= 0 ? "pos" : "neg"}>
      {label} {pts >= 0 ? "+" : ""}
      {pts.toFixed(2)} pts
    </span>
  );
}

function SignalCell({ t, sessionDate }: { t: AlgoTrade | null; sessionDate: string }) {
  if (!t) return <span className="muted small">None recently</span>;
  const fresh = t.date === sessionDate;
  return (
    <span className="small">
      <span className={t.direction === "LONG" ? "pos" : "neg"} style={{ fontWeight: 600 }}>
        {t.direction === "LONG" ? "▲ Buy" : "▼ Sell"} {fmtPx(t.entryPrice)}
      </span>{" "}
      <span className="muted">
        SL {fmtPx(t.stop)} · T {fmtPx(t.target)} · {fmtWhen(t.entryTime)}
      </span>{" "}
      {fresh ? <Outcome t={t} /> : null}
    </span>
  );
}
