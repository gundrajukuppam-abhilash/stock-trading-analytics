"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { analyze } from "@/lib/analytics";
import { type Candle, toDaily } from "@/lib/candles";
import { inr, inrSigned, pct, pnlClass } from "@/lib/format";
import { istDate } from "@/lib/instruments";
import { loadSeries, syntheticM15 } from "@/lib/market-data";
import { type AlgoTrade, DEFAULT_CONFIG, type StrategyConfig, simulate, toFills } from "@/lib/strategy";
import { EquityCurve } from "./charts";

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const todayIst = () => istDate(new Date().toISOString());
const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });

const PAPER_KEY = "tradelens:paper";
const LIVE_POLL_MS = 60_000;
const DEMO_POLL_MS = 500;

interface PaperSession {
  symbol: string;
  cfg: StrategyConfig;
  startedAt: string;
}

export default function AlgoTab({ demo }: { demo: boolean }) {
  const [symbol, setSymbol] = useState("NSE:RELIANCE");
  const [cfg, setCfg] = useState<StrategyConfig>(DEFAULT_CONFIG);
  const [paper, setPaper] = useState<PaperSession | null>(null);

  // Resume a live paper session after a reload.
  useEffect(() => {
    if (demo) return;
    try {
      const raw = localStorage.getItem(PAPER_KEY);
      if (raw) {
        const s = JSON.parse(raw) as PaperSession;
        setPaper(s);
        setSymbol(s.symbol);
        setCfg(s.cfg);
      }
    } catch {
      /* ignore */
    }
  }, [demo]);

  const locked = paper !== null;
  const [view, setView] = useState<"live" | "backtest" | "settings">("live");

  return (
    <div className="stack">
      <div className="seg seg-lg" role="tablist" aria-label="Algo section">
        {(
          [
            ["live", "Live"],
            ["backtest", "Backtest"],
            ["settings", "Settings"],
          ] as const
        ).map(([k, l]) => (
          <button key={k} role="tab" aria-selected={view === k} onClick={() => setView(k)}>
            {l}
          </button>
        ))}
      </div>
      <div className="card callout" hidden={view !== "settings"}>
        <strong>Simulation only — no real orders are placed.</strong>{" "}
        <span className="muted">
          Backtests use past prices; paper trading logs the orders the strategy <em>would</em> place on live prices.
          Past performance doesn&apos;t guarantee future results, and simulated fills ignore slippage.
          {demo ? " In demo mode all prices are synthetic." : ""}
        </span>
      </div>

      <div hidden={view !== "settings"}>
        <StrategyForm symbol={symbol} setSymbol={setSymbol} cfg={cfg} setCfg={setCfg} locked={locked} />
      </div>
      <div hidden={view !== "backtest"}>
        <Backtest symbol={symbol} cfg={cfg} demo={demo} />
      </div>
      <div hidden={view !== "live"}>
        <PaperTrading
          symbol={symbol}
          onSettings={() => setView("settings")}
          demo={demo}
          session={paper}
          onStart={() => {
            const s = { symbol: symbol.toUpperCase().trim(), cfg, startedAt: new Date().toISOString() };
            setPaper(s);
            if (!demo) localStorage.setItem(PAPER_KEY, JSON.stringify(s));
          }}
          onStop={() => {
            setPaper(null);
            if (!demo) localStorage.removeItem(PAPER_KEY);
          }}
        />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function StrategyForm({
  symbol,
  setSymbol,
  cfg,
  setCfg,
  locked,
}: {
  symbol: string;
  setSymbol: (s: string) => void;
  cfg: StrategyConfig;
  setCfg: (c: StrategyConfig) => void;
  locked: boolean;
}) {
  const set = <K extends keyof StrategyConfig>(k: K, v: StrategyConfig[K]) => setCfg({ ...cfg, [k]: v });
  return (
    <div className="card">
      <div className="card-head">
        <h2>Strategy: multi-timeframe price action</h2>
        {locked && <span className="badge">Locked while paper trading</span>}
      </div>
      <ol className="muted" style={{ marginTop: 0, paddingLeft: 18 }}>
        <li>
          <strong>Weekly bias</strong> — last completed week closed above the prior week&apos;s high → bullish; below its low → bearish.
        </li>
        <li>
          <strong>Daily</strong> — same rule on daily candles for confirmation; previous day high/low (PDH/PDL) are the key levels.
        </li>
        <li>
          <strong>15-minute entry</strong> — in the bias direction, on a candle close through PDH/PDL or an inside-bar breakout. Stop at the
          signal candle, target in R multiples, squared off intraday.
        </li>
      </ol>
      <fieldset disabled={locked} style={{ border: 0, padding: 0, margin: 0 }}>
        <div className="form-grid">
          <Field label="Symbol">
            <input value={symbol} onChange={(e) => setSymbol(e.target.value)} placeholder="NSE:INFY" />
          </Field>
          <Field label="15m entry trigger">
            <select value={cfg.entry} onChange={(e) => set("entry", e.target.value as StrategyConfig["entry"])}>
              <option value="pdhl_breakout">Close through PDH / PDL</option>
              <option value="inside_bar">Inside-bar breakout</option>
              <option value="pdhl_trap">Failed break of PDH / PDL (trap)</option>
              <option value="orb">Opening range breakout</option>
            </select>
          </Field>
          <Field label="Direction">
            <select value={cfg.direction} onChange={(e) => set("direction", e.target.value as StrategyConfig["direction"])}>
              <option value="both">Long &amp; short</option>
              <option value="long">Long only</option>
              <option value="short">Short only</option>
            </select>
          </Field>
          <Field label="Bias filters">
            <label className="check">
              <input type="checkbox" checked={cfg.useWeeklyBias} onChange={(e) => set("useWeeklyBias", e.target.checked)} /> Weekly
            </label>
            <label className="check">
              <input type="checkbox" checked={cfg.useDailyBias} onChange={(e) => set("useDailyBias", e.target.checked)} /> Daily
            </label>
          </Field>
          <Field label="Stop-loss">
            <select value={cfg.stop} onChange={(e) => set("stop", e.target.value as StrategyConfig["stop"])}>
              <option value="signal_candle">Signal candle low/high</option>
              <option value="percent">Fixed %</option>
            </select>
            {cfg.stop === "percent" && (
              <input type="number" step="0.1" min="0.1" value={cfg.stopPct} onChange={(e) => set("stopPct", Number(e.target.value))} style={{ width: 70 }} aria-label="Stop %" />
            )}
          </Field>
          <Field label="Target (R multiple)">
            <input type="number" step="0.5" min="0.5" value={cfg.targetR} onChange={(e) => set("targetR", Number(e.target.value))} />
          </Field>
          <Field label="Risk per trade (₹)">
            <input type="number" step="100" min="100" value={cfg.riskPerTrade} onChange={(e) => set("riskPerTrade", Number(e.target.value))} />
          </Field>
          <Field label="Max trades / day">
            <input type="number" min="1" max="10" value={cfg.maxTradesPerDay} onChange={(e) => set("maxTradesPerDay", Number(e.target.value))} />
          </Field>
          <Field label="Entry window (IST)">
            <input type="time" value={cfg.entryFrom} onChange={(e) => set("entryFrom", e.target.value)} />
            <span className="muted">to</span>
            <input type="time" value={cfg.entryTo} onChange={(e) => set("entryTo", e.target.value)} />
          </Field>
          <Field label="Square off at (IST)">
            <input type="time" value={cfg.squareOff} onChange={(e) => set("squareOff", e.target.value)} />
          </Field>
        </div>
      </fieldset>
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      <span className="control">{children}</span>
    </label>
  );
}

// ---------------------------------------------------------------------------

function Backtest({ symbol, cfg, demo }: { symbol: string; cfg: StrategyConfig; demo: boolean }) {
  const [from, setFrom] = useState(isoDay(new Date(Date.now() - 180 * 86_400_000)));
  const [to, setTo] = useState(isoDay(new Date()));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [trades, setTrades] = useState<AlgoTrade[] | null>(null);

  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      const sym = symbol.toUpperCase().trim();
      const data = await loadSeries(sym, from, to, demo);
      if (data.m15.length === 0) throw new Error("No 15-minute data for that range.");
      setTrades(simulate(sym.split(":")[1] ?? sym, data.daily, data.m15, cfg));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Backtest failed");
      setTrades(null);
    } finally {
      setBusy(false);
    }
  };

  const stats = useMemo(() => (trades && trades.length ? analyze(toFills(trades)) : null), [trades]);

  return (
    <div className="card">
      <div className="card-head">
        <h2>Backtest</h2>
      </div>
      <div className="filters">
        <label className="muted small">From</label>
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <label className="muted small">To</label>
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        <button className="btn btn-primary btn-sm" onClick={run} disabled={busy}>
          {busy ? "Running…" : "Run backtest"}
        </button>
        <span className="muted small">15-minute data, up to ~2 years.</span>
      </div>
      {error && <p className="neg">{error}</p>}
      {trades && trades.length === 0 && <div className="empty">No trades — the filters never lined up in this period. Try loosening the bias filters or a longer range.</div>}
      {stats && trades && (
        <div className="stack">
          <div className="tiles">
            <Tile label="Net P&L (after est. charges)" value={inrSigned(stats.summary.netPnl)} cls={pnlClass(stats.summary.netPnl)} sub={`Gross ${inrSigned(stats.summary.grossPnl)}`} />
            <Tile label="Trades" value={String(stats.summary.trades)} sub={`${stats.summary.wins} wins · ${stats.summary.losses} losses`} />
            <Tile label="Win rate" value={pct(stats.summary.winRate)} sub={`Profit factor ${Number.isFinite(stats.summary.profitFactor) ? stats.summary.profitFactor.toFixed(2) : "∞"}`} />
            <Tile label="Expectancy" value={inrSigned(stats.summary.expectancy)} sub={`per trade · risk ${inr(cfg.riskPerTrade)}`} />
            <Tile label="Max drawdown" value={inr(stats.summary.maxDrawdown)} cls={stats.summary.maxDrawdown < 0 ? "neg" : ""} sub={`Longest losing run ${stats.summary.longestLossStreak}`} />
            <Tile label="Exits" value={`${trades.filter((t) => t.exitReason === "target").length} target`} sub={`${trades.filter((t) => t.exitReason === "stop").length} stop · ${trades.filter((t) => t.exitReason === "square_off").length} square-off`} />
          </div>
          <div>
            <div className="muted small" style={{ marginBottom: 4 }}>
              Cumulative P&amp;L
            </div>
            <EquityCurve data={stats.daily} />
          </div>
          <TradeTable trades={[...trades].reverse()} />
        </div>
      )}
    </div>
  );
}

function TradeTable({ trades, lastPrice }: { trades: AlgoTrade[]; lastPrice?: number }) {
  const [limit, setLimit] = useState(50);
  return (
    <>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Entry</th>
              <th>Side</th>
              <th>Signal</th>
              <th>Bias W/D</th>
              <th className="num">Qty</th>
              <th className="num">Entry</th>
              <th className="num">Stop</th>
              <th className="num">Target</th>
              <th className="num">Exit</th>
              <th>Result</th>
              <th className="num">P&amp;L</th>
            </tr>
          </thead>
          <tbody>
            {trades.slice(0, limit).map((t) => {
              const live = t.exitReason === "open" && lastPrice !== undefined;
              const pnl = live ? (t.direction === "LONG" ? lastPrice - t.entryPrice : t.entryPrice - lastPrice) * t.quantity : t.pnl;
              return (
                <tr key={t.entryTime + t.direction}>
                  <td>{fmtTime(t.entryTime)}</td>
                  <td className={t.direction === "LONG" ? "pos" : "neg"}>{t.direction === "LONG" ? "BUY" : "SELL"}</td>
                  <td className="small">{t.signal}</td>
                  <td className="small">
                    {t.weeklyBias}/{t.dailyBias}
                  </td>
                  <td className="num">{t.quantity}</td>
                  <td className="num">{t.entryPrice.toFixed(2)}</td>
                  <td className="num">{t.stop.toFixed(2)}</td>
                  <td className="num">{t.target.toFixed(2)}</td>
                  <td className="num">{t.exitPrice !== undefined ? t.exitPrice.toFixed(2) : "—"}</td>
                  <td>
                    <span className="badge">{t.exitReason === "square_off" ? "square-off" : t.exitReason}</span>
                  </td>
                  <td className={`num ${pnlClass(pnl ?? 0)}`}>{pnl === null ? "—" : `${inrSigned(pnl)}${live ? " (live)" : ""}`}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {trades.length > limit && (
        <button className="btn btn-sm" onClick={() => setLimit(limit + 50)} style={{ marginTop: 8 }}>
          Show more
        </button>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------

function PaperTrading({
  demo,
  session,
  onStart,
  onStop,
  symbol,
  onSettings,
}: {
  symbol: string;
  onSettings: () => void;
  demo: boolean;
  session: PaperSession | null;
  onStart: () => void;
  onStop: () => void;
}) {
  const [trades, setTrades] = useState<AlgoTrade[]>([]);
  const [lastPrice, setLastPrice] = useState<number | null>(null);
  const [asOf, setAsOf] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [finished, setFinished] = useState(false);

  // Demo replay state: a synthetic series and a cursor that advances one 15m candle per tick.
  const replay = useRef<{ all: Candle[]; cursor: number; startedAt: string } | null>(null);

  const tick = useCallback(async () => {
    if (!session) return;
    const sym = session.symbol;
    const name = sym.split(":")[1] ?? sym;
    try {
      if (demo) {
        if (!replay.current) {
          const all = syntheticM15(sym);
          const cursor = all.length - 25 * 3; // replay the last 3 sessions
          replay.current = { all, cursor, startedAt: all[cursor].time };
        }
        const r = replay.current;
        if (r.cursor >= r.all.length - 1) {
          setFinished(true);
          return;
        }
        r.cursor++;
        const seen = r.all.slice(0, r.cursor + 1);
        const last = seen[seen.length - 1];
        const live = istDate(last.time);
        const result = simulate(name, toDaily(seen), seen.slice(-25 * 10), session.cfg, { liveDate: live });
        setTrades(result.filter((t) => t.entryTime >= r.startedAt));
        setLastPrice(last.close);
        setAsOf(last.time);
      } else {
        const from = isoDay(new Date(Math.min(Date.parse(session.startedAt), Date.now()) - 7 * 86_400_000));
        const data = await loadSeries(sym, from, todayIst(), false);
        const result = simulate(name, data.daily, data.m15, session.cfg, { liveDate: todayIst() });
        // Signals are evaluated on candles that started after the session began.
        setTrades(result.filter((t) => t.entryTime >= session.startedAt));
        setLastPrice(data.lastPrice);
        setAsOf(new Date().toISOString());
      }
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not refresh prices");
    }
  }, [session, demo]);

  useEffect(() => {
    setTrades([]);
    setFinished(false);
    replay.current = null;
    if (!session) return;
    tick();
    const id = setInterval(tick, demo ? DEMO_POLL_MS : LIVE_POLL_MS);
    return () => clearInterval(id);
  }, [session, demo, tick]);

  const realised = trades.reduce((s, t) => s + (t.pnl ?? 0), 0);
  const open = trades.find((t) => t.exitReason === "open");
  const unrealised = open && lastPrice !== null ? (open.direction === "LONG" ? lastPrice - open.entryPrice : open.entryPrice - lastPrice) * open.quantity : 0;

  const closed = trades.filter((t) => t.exitReason !== "open");
  return (
    <div className="stack">
      {session ? (
        <div className="algo-status">
          <span className="live-dot" aria-hidden />
          <div style={{ minWidth: 0 }}>
            <strong className="pos">Running · paper · {session.symbol.replace(/^NSE:/, "")}</strong>
            <div className="muted small">
              Started {fmtTime(demo && replay.current ? replay.current.startedAt : session.startedAt)}
              {asOf && <> · {demo ? "replay at" : "updated"} {fmtTime(asOf)}</>}
              {lastPrice !== null && <> · LTP {lastPrice.toFixed(2)}</>}
              {finished && <> · replay finished</>}
            </div>
          </div>
          <span className="spacer" />
          <button className="btn btn-danger" onClick={onStop}>
            Stop
          </button>
        </div>
      ) : (
        <div className="algo-status idle">
          <div style={{ minWidth: 0 }}>
            <strong>Stopped</strong>
            <div className="muted small">
              {demo
                ? "Replays the last 3 sessions of synthetic prices, two 15-minute candles per second, and logs the orders the strategy would place."
                : `Checks live prices every minute while this page is open and logs the orders the strategy would place on ${symbol.replace(/^NSE:/, "")}. Nothing is sent to Zerodha. Keep this tab open 9:15–15:30 IST.`}
            </div>
          </div>
          <span className="spacer" />
          <button className="btn" onClick={onSettings}>
            Settings
          </button>
          <button className="btn btn-primary" onClick={onStart}>
            Start paper trading
          </button>
        </div>
      )}
      {error && <p className="neg">{error}</p>}
      {session ? (
        <>
          <div className="tiles">
            <Tile label="P&L (realised + open)" value={inrSigned(realised + unrealised)} cls={pnlClass(realised + unrealised)} sub={`realised ${inrSigned(realised)} · open ${inrSigned(unrealised)}`} />
            <Tile label="Trades" value={String(trades.length)} sub={`${closed.length} closed`} />
            <Tile label="Position" value={open ? (open.direction === "LONG" ? "Long" : "Short") : "Flat"} sub={open ? `${open.quantity} qty` : "waiting for a setup"} />
          </div>
          {open ? (
            <div className="card">
              <div className="card-head">
                <h2>Open position</h2>
                <span className={`num ${pnlClass(unrealised)}`} style={{ fontWeight: 700 }}>
                  {inrSigned(unrealised)}
                </span>
              </div>
              <div className="lvl-grid">
                <div>
                  <span>Entry</span>
                  <strong>{open.entryPrice.toFixed(2)}</strong>
                </div>
                <div>
                  <span>Stop loss</span>
                  <strong className="neg">{open.stop}</strong>
                </div>
                <div>
                  <span>Target</span>
                  <strong className="pos">{open.target}</strong>
                </div>
                <div>
                  <span>Now</span>
                  <strong>{lastPrice?.toFixed(2) ?? "—"}</strong>
                </div>
              </div>
            </div>
          ) : null}
          <div className="card">
            <div className="card-head">
              <h2>Activity</h2>
              <span className="muted small">what the algo did</span>
            </div>
            {trades.length === 0 ? (
              <div className="empty">Waiting for a setup… no signals yet{demo ? "" : " since you started"}.</div>
            ) : (
              <TradeTable trades={[...trades].reverse()} lastPrice={lastPrice ?? undefined} />
            )}
          </div>
        </>
      ) : null}
    </div>
  );
}

function Tile({ label, value, sub, cls = "" }: { label: string; value: string; sub?: string; cls?: string }) {
  return (
    <div className="tile">
      <div className="label">{label}</div>
      <div className={`value ${cls}`}>{value}</div>
      {sub ? <div className="sub">{sub}</div> : null}
    </div>
  );
}

