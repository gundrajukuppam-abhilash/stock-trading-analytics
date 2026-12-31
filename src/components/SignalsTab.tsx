"use client";

import ListRow from "./ListRow";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type ScanSeries, loadScanBatch } from "@/lib/market-data";
import { SCAN_UNIVERSE, type UniverseItem, shortSymbol } from "@/lib/nifty50";
import { DEFAULT_RULE_STRATEGIES, EXAMPLE_RULE, RULE_HELP, type RuleStrategy, validateStrategy } from "@/lib/rule-strategy";
import { type EntryMode, type ScanResult, type SetupState, marketIsOpen, scanRank, scanSymbol } from "@/lib/signals";
import { type AlgoTrade, type Bias, DEFAULT_CONFIG, type StrategyConfig } from "@/lib/strategy";
import { SignalChart } from "./SignalChart";
import { AlertButton, useAlerts } from "./alerts";

const BATCH = 6;
const REFRESH_MS = 15 * 60_000;

type Filter = "all" | "active" | "fresh" | "watch_long" | "watch_short";

const fmtPx = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fmtWhen = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });

const ALGO = "algo";
const NEW = "new";
const LS_CUSTOM = "signals.customStrategies";
const LS_PICK = "signals.strategy";

function loadCustom(): RuleStrategy[] {
  try {
    const v = JSON.parse(localStorage.getItem(LS_CUSTOM) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => x && typeof x.id === "string" && typeof x.ce === "string" && typeof x.pe === "string") : [];
  } catch {
    return [];
  }
}

const SETUP_LABEL: Record<SetupState, string> = {
  long_active: "Buy CE active",
  short_active: "Buy PE active",
  watch_long: "Watch CE",
  watch_short: "Watch PE",
  none: "No setup",
};

export default function SignalsTab({ demo }: { demo: boolean }) {
  const [series, setSeries] = useState<Map<string, ScanSeries>>(new Map());
  const [errors, setErrors] = useState<Map<string, string>>(new Map());
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [fatal, setFatal] = useState<string | null>(null);
  const [scannedAt, setScannedAt] = useState<Date | null>(null);
  const [mode, setMode] = useState<EntryMode>("all");
  const [pick, setPick] = useState<string>(ALGO);
  const [custom, setCustom] = useState<RuleStrategy[]>([]);
  const [editing, setEditing] = useState<RuleStrategy | null>(null);
  const [cfg, setCfg] = useState<StrategyConfig>(DEFAULT_CONFIG);
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [auto, setAuto] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const runId = useRef(0);
  const alerts = useAlerts();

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

  // Saved strategies and the last pick live in this browser.
  useEffect(() => {
    const saved = loadCustom();
    setCustom(saved);
    const last = localStorage.getItem(LS_PICK);
    if (last && (last === ALGO || [...DEFAULT_RULE_STRATEGIES, ...saved].some((x) => x.id === last))) setPick(last);
  }, []);
  useEffect(() => {
    if (pick !== NEW) localStorage.setItem(LS_PICK, pick);
  }, [pick]);
  useEffect(
    () => () => {
      runId.current++;
    },
    [],
  );

  const allStrategies = useMemo(() => [...DEFAULT_RULE_STRATEGIES, ...custom], [custom]);
  const rule = pick === ALGO ? null : (allStrategies.find((x) => x.id === pick) ?? null);
  const strategy: EntryMode | RuleStrategy = rule ?? mode;

  const choose = (id: string) => {
    if (id === NEW) {
      setEditing({ id: `my-${Date.now().toString(36)}`, name: `My strategy ${custom.length + 1}`, ...EXAMPLE_RULE, stop: "candle" });
      return;
    }
    setEditing(null);
    setPick(id);
  };
  const saveStrategy = (st: RuleStrategy) => {
    const next = custom.some((x) => x.id === st.id) ? custom.map((x) => (x.id === st.id ? st : x)) : [...custom, st];
    setCustom(next);
    localStorage.setItem(LS_CUSTOM, JSON.stringify(next));
    setPick(st.id);
    setEditing(null);
  };
  const deleteStrategy = (id: string) => {
    const next = custom.filter((x) => x.id !== id);
    setCustom(next);
    localStorage.setItem(LS_CUSTOM, JSON.stringify(next));
    setPick(ALGO);
    setEditing(null);
  };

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
      const r = scanSymbol(sym, s.daily, s.m15, cfg, strategy, now);
      if (r) out.set(sym, r);
    }
    return out;
  }, [series, cfg, strategy]);

  // Alerts: a new Buy CE / Buy PE today, and its target or stop, on any of the 50 stocks or the index.
  useEffect(() => {
    if (!alerts.on || demo) return;
    for (const r of results.values()) {
      if (!r.live) continue;
      const name = shortSymbol(r.symbol);
      for (const t of r.trades) {
        if (t.date !== r.sessionDate) continue;
        const right = t.direction === "LONG" ? "CE" : "PE";
        const id = `scan-${r.symbol}-${t.entryTime}`;
        // Only fresh events (the last 45 minutes), so turning alerts on mid-day doesn't replay the morning.
        const fresh = (iso?: string) => !!iso && Date.now() - Date.parse(iso) < 45 * 60_000;
        if (fresh(t.entryTime)) alerts.notify(`${id}-in`, `BUY ${name} ${right}`, `${t.signal} · entry ${fmtPx(t.entryPrice)} · SL ${fmtPx(t.stop)} · target ${fmtPx(t.target)}`);
        if ((t.exitReason === "target" || t.exitReason === "stop") && fresh(t.exitTime))
          alerts.notify(`${id}-out`, `${t.exitReason === "target" ? "Target hit" : "SL hit"} · ${name} ${right}`, `Exit at ${fmtPx(t.exitPrice ?? 0)}`);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [results, alerts.on, demo]);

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
      <div className="card">
        <div className="filters" style={{ marginBottom: 10 }}>
          <label className="check">
            Strategy
            <select value={editing && !custom.some((x) => x.id === editing.id) ? NEW : pick} onChange={(e) => choose(e.target.value)}>
              <option value={ALGO}>Algo price action</option>
              <optgroup label="Defaults">
                {DEFAULT_RULE_STRATEGIES.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </optgroup>
              {custom.length > 0 && (
                <optgroup label="Mine">
                  {custom.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </optgroup>
              )}
              <option value={NEW}>+ Write your own</option>
            </select>
          </label>
          {pick === ALGO && !editing && (
          <label className="check">
            Entry
            <select value={mode} onChange={(e) => setMode(e.target.value as EntryMode)}>
              <option value="all">All setups</option>
              <option value="both">PDH/PDL + inside bar</option>
              <option value="pdhl_breakout">PDH/PDL</option>
              <option value="inside_bar">Inside bar</option>
              <option value="pdhl_trap">PDH/PDL trap</option>
              <option value="orb">Opening range</option>
            </select>
          </label>
          )}
          {rule && !editing && (
            <button type="button" className="btn btn-sm" onClick={() => setEditing(rule.builtIn ? { ...rule, id: `my-${Date.now().toString(36)}`, name: `${rule.name} (mine)`, builtIn: false } : rule)}>
              {rule.builtIn ? "Edit a copy" : "Edit"}
            </button>
          )}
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
              <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Auto 15m
            </label>
          )}
          {!demo && <AlertButton {...alerts} />}
          <button className="btn btn-primary btn-sm" onClick={scan} disabled={!!progress}>
            {progress ? `Scanning ${progress.done}/${progress.total}…` : "Start scan"}
          </button>
        </div>
        {editing && (
          <StrategyEditor
            key={editing.id}
            initial={editing}
            canDelete={custom.some((x) => x.id === editing.id)}
            onSave={saveStrategy}
            onCancel={() => setEditing(null)}
            onDelete={() => deleteStrategy(editing.id)}
          />
        )}
        {rule && !editing && (
          <div className="muted small rule-view">
            <div>
              <span className="pos">Buy CE</span> when <code>{rule.ce || "—"}</code>
            </div>
            <div>
              <span className="neg">Buy PE</span> when <code>{rule.pe || "—"}</code>
            </div>
          </div>
        )}
        <div className="muted small">
          {!scannedAt && !progress && "Pick a strategy and press Start scan."}
          {scannedAt ? `Scanned ${fmtWhen(scannedAt.toISOString())}` : ""}
          {results.size > 0 && (anyLive ? " · live" : " · levels for next session")}
          {demo ? " · demo prices" : ""}
          {errors.size > 0 && ` · failed: ${[...errors.keys()].map(shortSymbol).join(", ")}`}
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

      {(scannedAt || progress) && (
      <>
      <div className="tiles">
        <CountTile label="Buy CE active" value={counts.long_active} tone="pos" onClick={() => setFilter("active")} />
        <CountTile label="Buy PE active" value={counts.short_active} tone="neg" onClick={() => setFilter("active")} />
        <CountTile label="New signals" value={counts.fresh} onClick={() => setFilter("fresh")} />
        <CountTile label="Watch CE" value={counts.watch_long} tone="pos" onClick={() => setFilter("watch_long")} />
        <CountTile label="Watch PE" value={counts.watch_short} tone="neg" onClick={() => setFilter("watch_short")} />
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
        <div className="card-head" style={{ flexWrap: "wrap" }}>
          <h2>Live signals</h2>
          <span className="muted small">tap a row for its chart · {rows.length} shown</span>
        </div>
        <div className="filters">
          <div className="chips scroll" role="tablist" aria-label="Show">
            {(
              [
                ["all", "All"],
                ["active", "Active"],
                ["fresh", "New"],
                ["watch_long", "Watch CE"],
                ["watch_short", "Watch PE"],
              ] as [Filter, string][]
            ).map(([k, l]) => (
              <button key={k} className="chip" role="tab" aria-selected={filter === k} onClick={() => setFilter(k)}>
                {l}
              </button>
            ))}
          </div>
          <label className="search" style={{ flex: "1 1 160px" }}>
            <input placeholder="Search symbol" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search symbol" />
          </label>
        </div>
        <div className="phone-only">
          {rows.map(({ u, r }) => (
            <button key={u.symbol} type="button" className="list-btn" onClick={() => r && setSelected(u.symbol)}>
              <ListRow
                title={shortSymbol(u.symbol)}
                sub={
                  r ? (
                    <>
                      <BiasPill b={r.context?.weeklyBias} short /> <BiasPill b={r.context?.dailyBias} short /> {fmtPx(r.lastPrice)}{" "}
                      <span className={r.changePct == null ? "" : r.changePct >= 0 ? "pos" : "neg"}>
                        {r.changePct == null ? "" : `${r.changePct >= 0 ? "+" : ""}${r.changePct.toFixed(2)}%`}
                      </span>
                    </>
                  ) : (
                    (errors.get(u.symbol) ?? (progress ? "Loading…" : "No data"))
                  )
                }
                value={r ? <SetupPill s={r.setup} /> : null}
                note={r?.latest ? <SignalCell t={r.latest} sessionDate={r.sessionDate} /> : null}
              />
            </button>
          ))}
        </div>
        <div className="table-wrap desk-only">
          <table className="scan-table">
            <thead>
              <tr>
                <th>Symbol</th>
                <th className="num">LTP</th>
                <th className="num">Chg</th>
                <th>W / D</th>
                <th className="num hide-sm">PDH</th>
                <th className="num hide-sm">PDL</th>
                <th>Setup</th>
                <th>Signal</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ u, r }) => (
                <tr key={u.symbol} onClick={() => r && setSelected(u.symbol)} className={selected === u.symbol ? "is-selected" : undefined} style={{ cursor: r ? "pointer" : undefined }}>
                  <td>
                    <strong title={u.name}>{shortSymbol(u.symbol)}</strong>
                  </td>
                  {r ? (
                    <>
                      <td className="num">{fmtPx(r.lastPrice)}</td>
                      <td className={`num ${r.changePct == null ? "" : r.changePct >= 0 ? "pos" : "neg"}`}>
                        {r.changePct == null ? "—" : `${r.changePct >= 0 ? "+" : ""}${r.changePct.toFixed(2)}%`}
                      </td>
                      <td>
                        <BiasPill b={r.context?.weeklyBias} short /> <BiasPill b={r.context?.dailyBias} short />
                      </td>
                      <td className={`num hide-sm ${r.position === "above_pdh" ? "pos" : ""}`}>{r.context ? fmtPx(r.context.pdh) : "—"}</td>
                      <td className={`num hide-sm ${r.position === "below_pdl" ? "neg" : ""}`}>{r.context ? fmtPx(r.context.pdl) : "—"}</td>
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
      </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

function StrategyEditor({
  initial,
  canDelete,
  onSave,
  onCancel,
  onDelete,
}: {
  initial: RuleStrategy;
  canDelete: boolean;
  onSave: (s: RuleStrategy) => void;
  onCancel: () => void;
  onDelete: () => void;
}) {
  const [s, setS] = useState<RuleStrategy>(initial);
  const error = validateStrategy(s);
  const upd = <K extends keyof RuleStrategy>(k: K, v: RuleStrategy[K]) => setS((x) => ({ ...x, [k]: v }));
  return (
    <div className="rule-editor">
      <input value={s.name} onChange={(e) => upd("name", e.target.value)} placeholder="Name" aria-label="Strategy name" />
      <label>
        <span className="pos">Buy CE when</span>
        <input value={s.ce} onChange={(e) => upd("ce", e.target.value)} spellCheck={false} placeholder="close > ema(20) and rsi(14) > 55" />
      </label>
      <label>
        <span className="neg">Buy PE when</span>
        <input value={s.pe} onChange={(e) => upd("pe", e.target.value)} spellCheck={false} placeholder="close < ema(20) and rsi(14) < 45" />
      </label>
      <div className="filters">
        <label className="check">
          Stop
          <select value={s.stop} onChange={(e) => upd("stop", e.target.value as RuleStrategy["stop"])}>
            <option value="candle">Signal candle</option>
            <option value="atr">1.5 × ATR</option>
          </select>
        </label>
        <span className="spacer" style={{ flex: 1 }} />
        {canDelete && (
          <button type="button" className="btn btn-sm" onClick={onDelete}>
            Delete
          </button>
        )}
        <button type="button" className="btn btn-sm" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary btn-sm" disabled={!!error || !s.name.trim()} onClick={() => onSave({ ...s, name: s.name.trim() })}>
          Save
        </button>
      </div>
      {error ? <div className="neg small">{error}</div> : null}
      <details className="muted small">
        <summary>What can I write?</summary>
        <p>Checked on every closed 15-minute candle. The call fires at that close.</p>
        <p>
          <code>{RULE_HELP}</code>
        </p>
      </details>
    </div>
  );
}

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
          <BiasPill b={r.context?.weeklyBias} label="W" /> <BiasPill b={r.context?.dailyBias} label="D" />
        </span>
        {r.context && (
          <span className="muted">
            PDH <strong className={r.position === "above_pdh" ? "pos" : ""}>{fmtPx(r.context.pdh)}</strong> · PDL{" "}
            <strong className={r.position === "below_pdl" ? "neg" : ""}>{fmtPx(r.context.pdl)}</strong>
          </span>
        )}
        <SetupPill s={r.setup} />
        <SignalCell t={r.latest} sessionDate={r.sessionDate} />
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
          <BiasPill b={r.context?.weeklyBias} label="W" /> <BiasPill b={r.context?.dailyBias} label="D" />
        </span>
        <SetupPill s={r.setup} />
        {r.context && (
          <span className="muted small">
            PDH {fmtPx(r.context.pdh)} · PDL {fmtPx(r.context.pdl)}
          </span>
        )}
      </div>
      <SignalChart symbol={item.symbol} daily={s.daily} m15={s.m15} trades={r.trades} selected={picked} />
      <h3 style={{ margin: "14px 0 6px" }}>Signals</h3>
      {trades.length === 0 ? (
        <div className="muted small">None</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Side</th>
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
                  <td className={t.direction === "LONG" ? "pos" : "neg"}>{t.direction === "LONG" ? "▲ Buy CE" : "▼ Buy PE"}</td>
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

function BiasPill({ b, label, short }: { b?: Bias; label?: string; short?: boolean }) {
  const text = short ? "" : b === "bull" ? "Bull" : b === "bear" ? "Bear" : "Neutral";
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
  const label = t.exitReason === "target" ? "Target" : t.exitReason === "stop" ? "SL hit" : "Closed";
  const pts = t.exitPrice != null ? (t.direction === "LONG" ? t.exitPrice - t.entryPrice : t.entryPrice - t.exitPrice) : 0;
  return (
    <span className={pts >= 0 ? "pos" : "neg"}>
      {label} {pts >= 0 ? "+" : ""}
      {pts.toFixed(2)}
    </span>
  );
}

function SignalCell({ t, sessionDate }: { t: AlgoTrade | null; sessionDate: string }) {
  if (!t) return <span className="muted small">—</span>;
  const fresh = t.date === sessionDate;
  return (
    <span className="sig small" title={fmtWhen(t.entryTime)}>
      <strong className={t.direction === "LONG" ? "pos" : "neg"}>
        {t.direction === "LONG" ? "▲ Buy CE" : "▼ Buy PE"} {fmtPx(t.entryPrice)}
        {fresh ? <> · <Outcome t={t} /></> : null}
      </strong>
      <span className="neg">SL {fmtPx(t.stop)}</span>
      <span className="pos">T {fmtPx(t.target)}</span>
    </span>
  );
}
