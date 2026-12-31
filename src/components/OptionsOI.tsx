"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { marketOpen } from "@/lib/market-hours";
import {
  type Lean,
  type OiCandle,
  type Spike,
  type SpikeKind,
  type StrikeRow,
  SPIKE_TIMES,
  findSpikes,
  oiChecks,
  readout,
  sortSpikes,
  walls,
} from "@/lib/option-oi";

interface Chain {
  spot: number;
  spotPrevClose: number;
  expiry: string;
  expiries: string[];
  rows: StrikeRow[];
  at: string;
}
interface Series {
  day: string;
  prevOi: number | null;
  prevClose: number | null;
  today: OiCandle[];
}

const CE = "var(--series-2)";
const PE = "var(--series-1)";
const BATCH = 6;
const CHAIN_EVERY = 60_000;
const CANDLES_EVERY = 5 * 60_000;

const lvl = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 0 });
const lakh = (n: number, d = 1) => `${(n / 1e5).toFixed(d)} L`;
const signedLakh = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${(Math.abs(n) / 1e5).toFixed(1)} L`;
const dayLabel = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const timeIst = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });

const KIND_LABEL: Record<SpikeKind, string> = { writing: "Writing", covering: "Short covering", buying: "Fresh buying" };
const LEAN: Record<Lean, { text: string; cls: string }> = {
  CE: { text: "Favours CE", cls: "pos" },
  PE: { text: "Favours PE", cls: "neg" },
  watch: { text: "Watch", cls: "muted" },
};

function spikeRead(s: Spike): string {
  const k = lvl(s.strike);
  if (s.lowVolume) return "Little volume behind it. Low confidence, so no call from it.";
  if (s.kind === "writing") return s.right === "PE" ? `Put writers defending ${k}. Floor getting stronger.` : `Call writers capping ${k}. Ceiling getting stronger.`;
  if (s.kind === "covering") return s.right === "PE" ? `Put writers at ${k} are exiting. Floor weakening.` : `Call writers at ${k} are exiting. Ceiling weakening.`;
  return s.right === "CE" ? `Buyers betting on a move above ${k}.` : `Buyers betting on a move below ${k}.`;
}

export default function OptionsOI() {
  const [expiry, setExpiry] = useState<string>("");
  const [chain, setChain] = useState<Chain | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loggedOut, setLoggedOut] = useState(false);
  const [series, setSeries] = useState<Record<number, Series>>({});
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const candleRun = useRef(0);

  const loadChain = useCallback(async (exp: string) => {
    setBusy(true);
    try {
      const res = await fetch(`/api/kite/oi-chain${exp ? `?expiry=${exp}` : ""}`, { cache: "no-store" });
      const json = await res.json();
      if (res.status === 401) {
        setLoggedOut(true);
        return;
      }
      if (!res.ok) throw new Error(json.error ?? "Could not load option OI");
      setChain(json);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load option OI");
    } finally {
      setBusy(false);
    }
  }, []);

  const tokenKey = useMemo(
    () => (chain ? chain.rows.flatMap((r) => [r.ce?.token, r.pe?.token]).filter((t): t is number => !!t).join(",") : ""),
    [chain],
  );

  const loadCandles = useCallback(async (tokens: number[]) => {
    const run = ++candleRun.current;
    setProgress({ done: 0, total: tokens.length });
    for (let i = 0; i < tokens.length; i += BATCH) {
      const part = tokens.slice(i, i + BATCH);
      try {
        const res = await fetch(`/api/kite/oi-candles?tokens=${part.join(",")}`, { cache: "no-store" });
        const json = await res.json();
        if (run !== candleRun.current) return;
        if (res.ok) setSeries((s) => ({ ...s, ...json.series }));
      } catch {
        /* keep what loaded; the next refresh retries */
      }
      setProgress({ done: Math.min(tokens.length, i + BATCH), total: tokens.length });
    }
    if (run === candleRun.current) setProgress(null);
  }, []);

  useEffect(() => {
    loadChain(expiry);
    const id = setInterval(() => marketOpen() && loadChain(expiry), CHAIN_EVERY);
    return () => clearInterval(id);
  }, [expiry, loadChain]);

  useEffect(() => {
    if (!tokenKey) return;
    // Nearest strikes first, so the floor and ceiling fill in before the far ones.
    const tokens = tokenKey.split(",").map(Number);
    const mid = tokens.length / 2;
    const order = tokens.map((t, i) => ({ t, d: Math.abs(i - mid) })).sort((a, b) => a.d - b.d).map((x) => x.t);
    loadCandles(order);
    const id = setInterval(() => marketOpen() && loadCandles(order), CANDLES_EVERY);
    return () => clearInterval(id);
  }, [tokenKey, loadCandles]);

  const view = useMemo(() => {
    if (!chain) return null;
    const rows: StrikeRow[] = chain.rows.map((r) => ({
      strike: r.strike,
      ce: r.ce ? { ...r.ce, prevOi: series[r.ce.token]?.prevOi ?? null } : null,
      pe: r.pe ? { ...r.pe, prevOi: series[r.pe.token]?.prevOi ?? null } : null,
    }));
    const spikes = sortSpikes(
      chain.rows.flatMap((r) =>
        (["ce", "pe"] as const).flatMap((side) => {
          const q = r[side];
          const s = q && series[q.token];
          return s ? findSpikes(r.strike, side === "ce" ? "CE" : "PE", s.today, s.prevOi) : [];
        }),
      ),
    );
    const w = walls(rows, chain.spot);
    const lastTime = spikes[0]?.time;
    const latest = Object.values(series).reduce((m, s) => (s.today.length ? Math.max(m, toMin(s.today[s.today.length - 1].time)) : m), 0);
    const recent = spikes.filter((s) => latest - toMin(s.time) <= 15);
    const checks = oiChecks(rows, chain.spot, w, recent);
    const maxOi = Math.max(1, ...rows.flatMap((r) => [r.ce?.oi ?? 0, r.pe?.oi ?? 0]));
    const day = Object.values(series)[0]?.day ?? "";
    return { rows, spikes, w, read: readout(w), checks, maxOi, lastTime, day };
  }, [chain, series]);

  if (loggedOut) {
    return (
      <div className="card stack" style={{ alignItems: "flex-start" }}>
        <b>Log in with Zerodha to see live option OI</b>
        <span className="muted">Open interest and volume for each Nifty strike come from your Kite login.</span>
        <a className="btn btn-primary" href="/api/auth/login">
          Login with Zerodha
        </a>
      </div>
    );
  }
  if (error && !chain) {
    return (
      <div className="card">
        <p className="neg" style={{ marginTop: 0 }}>
          {error}
        </p>
        <button className="btn btn-sm" onClick={() => loadChain(expiry)}>
          Retry
        </button>
      </div>
    );
  }
  if (!chain || !view) return <div className="empty">Loading Nifty option chain…</div>;

  const { rows, spikes, w, read, checks, maxOi } = view;
  const chg = chain.spot - chain.spotPrevClose;
  const strong = new Set([...w.floor, ...w.ceiling]);
  const spotAfter = [...rows].reverse().find((r) => r.strike <= chain.spot)?.strike;
  const historyNote = progress ? `Loading OI history ${progress.done}/${progress.total}` : view.day ? `5-min OI · ${dayLabel(view.day)}` : "";

  return (
    <div className="stack oi">
      <div style={{ display: "flex", flexWrap: "wrap", alignItems: "flex-end", justifyContent: "space-between", gap: 12 }}>
        <div>
          <div className="small muted" style={{ fontWeight: 600, letterSpacing: ".06em", textTransform: "uppercase" }}>
            Nifty options · open interest
          </div>
          <div style={{ display: "flex", alignItems: "baseline", gap: 10 }}>
            <span style={{ fontSize: 32, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{lvl(chain.spot)}</span>
            <span className={chg >= 0 ? "pos" : "neg"} style={{ fontWeight: 600 }}>
              {chg >= 0 ? "+" : "−"}
              {Math.abs(chg).toFixed(1)}
            </span>
          </div>
          <div className="small muted">
            Updated {timeIst(chain.at)} IST{historyNote ? ` · ${historyNote}` : ""}
          </div>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <div className="seg" role="tablist" aria-label="Expiry">
            {chain.expiries.map((e, i) => (
              <button key={e} role="tab" aria-selected={chain.expiry === e} onClick={() => setExpiry(e)}>
                {dayLabel(e)}
                {i === 0 ? " · weekly" : ""}
              </button>
            ))}
          </div>
          <button className="btn btn-sm" onClick={() => loadChain(expiry)} disabled={busy}>
            {busy ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      <div className="tiles">
        <div className="tile">
          <div className="small muted">Floor (put writers)</div>
          <div style={{ fontSize: 22, fontWeight: 700, color: PE }}>{w.floor.map(lvl).join("–") || "—"}</div>
          <div className="small muted">{w.floorAdded == null ? "Put OI" : `PE OI ${w.floorAdded >= 0 ? "+" : "−"}${lakh(Math.abs(w.floorAdded), 0)} today`}</div>
        </div>
        <div className="tile">
          <div className="small muted">Ceiling (call writers)</div>
          <div style={{ fontSize: 22, fontWeight: 700, color: CE }}>{w.ceiling.map(lvl).join("–") || "—"}</div>
          <div className="small muted">CE walls {w.ceilingOi.map((o) => lakh(o, 0)).join(" and ")}</div>
        </div>
        <div className="tile">
          <div className="small muted">Put-call ratio</div>
          <div style={{ fontSize: 22, fontWeight: 700 }}>{w.pcr == null ? "—" : w.pcr.toFixed(2)}</div>
          <div className="small muted">{w.pcr == null ? "" : w.pcr >= 1.2 ? "Put heavy" : w.pcr <= 0.8 ? "Call heavy" : "Balanced"} · near strikes</div>
        </div>
        <div className="tile">
          <div className="small muted">OI spikes today</div>
          <div style={{ fontSize: 22, fontWeight: 700 }}>{progress && !spikes.length ? "…" : spikes.length}</div>
          <div className="small muted">{view.lastTime ? `Last at ${view.lastTime}` : "None yet"}</div>
        </div>
      </div>

      {read && (
        <div className="card" style={{ borderColor: "var(--accent)", display: "flex", flexWrap: "wrap", gap: "10px 28px" }}>
          <div style={{ flex: "1 1 320px" }}>
            <div className="small" style={{ fontWeight: 600, letterSpacing: ".06em", textTransform: "uppercase", color: "var(--accent)" }}>
              What OI says now
            </div>
            <div style={{ fontSize: 16, fontWeight: 600, marginTop: 4 }}>{read.headline}</div>
          </div>
          <div style={{ flex: "1 1 320px", display: "flex", flexDirection: "column", gap: 4, fontSize: 14 }}>
            <span>
              <b className="pos">Buy CE</b> {read.ce}
            </span>
            <span>
              <b className="neg">Buy PE</b> {read.pe}
            </span>
          </div>
        </div>
      )}

      <div className="oi-two">
        <section className="card">
          <div className="card-head">
            <h3 style={{ margin: 0, fontSize: 16 }}>OI by strike</h3>
            <div className="legend">
              <span>
                <i className="oi-key" style={{ background: CE }} />
                Calls
              </span>
              <span>
                <i className="oi-key" style={{ background: PE }} />
                Puts
              </span>
              <span>Bright = added today</span>
            </div>
          </div>
          <div className="oi-row oi-head small muted">
            <span style={{ textAlign: "right" }}>Call OI (+today)</span>
            <span style={{ textAlign: "center" }}>Strike</span>
            <span>Put OI (+today)</span>
          </div>
          {[...rows].reverse().map((r) => (
            <div key={r.strike}>
              {r.strike === spotAfter && (
                <div className="oi-spot small">
                  <i />
                  Nifty {lvl(chain.spot)}
                  <i />
                </div>
              )}
              <div className="oi-row">
                <Bar side="ce" q={r.ce} max={maxOi} />
                <span
                  style={{
                    textAlign: "center",
                    fontWeight: strong.has(r.strike) ? 700 : 500,
                    color: w.ceiling.includes(r.strike) ? CE : w.floor.includes(r.strike) ? PE : undefined,
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  {r.strike}
                </span>
                <Bar side="pe" q={r.pe} max={maxOi} />
              </div>
            </div>
          ))}
          <p className="small muted" style={{ marginBottom: 0 }}>
            Biggest call wall above price is the ceiling, biggest put wall below is the floor.
          </p>
        </section>

        <section className="card">
          <div className="card-head">
            <h3 style={{ margin: 0, fontSize: 16 }}>Spike feed</h3>
            <span className="small muted">5-min OI change ≥ {SPIKE_TIMES}× usual</span>
          </div>
          {!spikes.length && <div className="empty">{progress ? "Reading 5-minute OI…" : "No OI spikes yet."}</div>}
          {spikes.slice(0, 30).map((s) => (
            <article key={`${s.time}-${s.strike}-${s.right}`} className="oi-spike">
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                <span className="small muted" style={{ width: 40 }}>
                  {s.time}
                </span>
                <b>
                  {s.strike} {s.right}
                </b>
                <span className="pill">
                  {s.kind === "buying" ? (s.right === "CE" ? "Call buying" : "Put buying") : KIND_LABEL[s.kind]}
                  {s.lowVolume ? " · low volume" : ""}
                </span>
                <span className={`pill ${LEAN[s.lean].cls}`} style={{ marginLeft: "auto" }}>
                  {LEAN[s.lean].text}
                </span>
              </div>
              <div className="small" style={{ paddingLeft: 48, display: "flex", gap: 14, flexWrap: "wrap", fontVariantNumeric: "tabular-nums" }}>
                <span>
                  OI <b>{signedLakh(s.oiChange)}</b> <span className="muted">({s.oiTimes.toFixed(1)}×)</span>
                </span>
                <span>
                  Vol <b>{s.volTimes.toFixed(1)}×</b>
                </span>
                <span>
                  Premium {Math.round(s.premFrom)} → {Math.round(s.premTo)}
                </span>
              </div>
              <div className="small muted" style={{ paddingLeft: 48 }}>
                {spikeRead(s)}
              </div>
            </article>
          ))}
        </section>
      </div>

      <div className="oi-two">
        <section className="card">
          <h3 style={{ margin: "0 0 12px", fontSize: 16 }}>How a spike is labelled</h3>
          <div className="oi-legend">
            <div>
              <b>Writing</b>
              <span className="muted">OI up, premium down</span>
              <span>On CE a ceiling, on PE a floor</span>
            </div>
            <div>
              <b>Short covering</b>
              <span className="muted">OI down, premium up</span>
              <span>On CE a push up, on PE a push down</span>
            </div>
            <div>
              <b>Fresh buying</b>
              <span className="muted">OI up, premium up</span>
              <span>Buyers betting on that side</span>
            </div>
            <div>
              <b>Unwinding</b>
              <span className="muted">OI down, premium down</span>
              <span>Buyers quitting. Ignored.</span>
            </div>
          </div>
          <p className="small muted" style={{ marginBottom: 0 }}>
            A spike with less volume than usual behind it is low confidence.
          </p>
        </section>

        <section className="card">
          <h3 style={{ margin: "0 0 12px", fontSize: 16 }}>OI check</h3>
          <div className="oi-checks">
            {(["ce", "pe"] as const).map((side) => {
              const list = checks[side];
              const n = list.filter((c) => c.ok).length;
              return (
                <div key={side} className="stack" style={{ gap: 8 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span className={`pill ${side === "ce" ? "pos" : "neg"}`}>{side === "ce" ? "BUY CE" : "BUY PE"}</span>
                    <span className="small muted">{n} of 3</span>
                  </div>
                  {list.map((c) => (
                    <div key={c.text} className="small" style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                      <span className={c.ok ? "pos" : "neg"} aria-label={c.ok ? "Yes" : "No"} style={{ fontWeight: 700, width: 14 }}>
                        {c.ok ? "✓" : "✗"}
                      </span>
                      {c.text}
                    </div>
                  ))}
                </div>
              );
            })}
          </div>
        </section>
      </div>

      <style>{`
        .oi-two { display: grid; grid-template-columns: repeat(auto-fit, minmax(340px, 1fr)); gap: 16px; align-items: start; }
        .oi-row { display: grid; grid-template-columns: minmax(0,1fr) 64px minmax(0,1fr); align-items: center; height: 30px; font-size: 13px; }
        .oi-head { height: auto; padding-bottom: 6px; border-bottom: 1px solid var(--border); margin-bottom: 4px; }
        .oi-bar { display: flex; align-items: center; gap: 6px; min-width: 0; }
        .oi-bar span { white-space: nowrap; font-size: 11px; color: var(--text-2); font-variant-numeric: tabular-nums; }
        .oi-fill { height: 14px; display: flex; position: relative; }
        .oi-fill i { height: 100%; display: block; }
        .oi-key { display: inline-block; width: 10px; height: 8px; border-radius: 2px; margin-right: 5px; }
        .oi-spot { display: flex; align-items: center; gap: 8px; color: var(--accent); font-weight: 600; padding: 2px 0; }
        .oi-spot i { flex: 1; height: 1px; background: var(--accent); }
        .oi-spike { display: flex; flex-direction: column; gap: 5px; padding: 12px 0; border-top: 1px solid var(--border); }
        .oi-spike .pill.pos { color: var(--profit); } .oi-spike .pill.neg { color: var(--loss); }
        .oi-legend { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 10px; }
        .oi-legend div { display: flex; flex-direction: column; gap: 3px; background: var(--surface-2); border-radius: 10px; padding: 12px; font-size: 13px; }
        .oi-checks { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 18px; }
        .oi-checks .pill.pos { color: var(--profit); } .oi-checks .pill.neg { color: var(--loss); }
        @media (max-width: 520px) { .oi-bar span small { display: none; } .oi-row { grid-template-columns: minmax(0,1fr) 52px minmax(0,1fr); } }
      `}</style>
    </div>
  );
}

const toMin = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

function Bar({ side, q, max }: { side: "ce" | "pe"; q: StrikeRow["ce"]; max: number }) {
  if (!q) return <div />;
  const color = side === "ce" ? CE : PE;
  const width = Math.max(2, (q.oi / max) * 62);
  const added = q.prevOi == null ? 0 : Math.max(0, q.oi - q.prevOi);
  const addedPct = q.oi > 0 ? (added / q.oi) * 100 : 0;
  const label = (
    <span>
      {lakh(q.oi)}
      {q.prevOi != null && <small> ({signedLakh(q.oi - q.prevOi).replace(" L", "")})</small>}
    </span>
  );
  const fill = (
    <div className="oi-fill" style={{ width: `${width}%`, justifyContent: side === "ce" ? "flex-end" : "flex-start" }}>
      <i style={{ position: "absolute", inset: 0, background: color, opacity: 0.3, borderRadius: side === "ce" ? "3px 0 0 3px" : "0 3px 3px 0" }} />
      <i style={{ width: `${addedPct}%`, background: color, position: "relative" }} />
    </div>
  );
  return side === "ce" ? (
    <div className="oi-bar" style={{ justifyContent: "flex-end" }}>
      {label}
      {fill}
    </div>
  ) : (
    <div className="oi-bar">
      {fill}
      {label}
    </div>
  );
}
