"use client";

import { useEffect, useState } from "react";
import type { KiteMargins, KitePosition } from "@/lib/kite";
import { marketOpen } from "@/lib/market-hours";
import type { MoversData } from "@/lib/movers";
import type { NewsItem } from "@/lib/news";
import { px } from "@/lib/nifty-channels";
import NiftyChannels, { type HomeSummary } from "./NiftyChannels";
import { PhoneAlerts } from "./alerts";

export type Mode = "live" | "demo" | "guest";

const rs = (n: number) => `${n < 0 ? "−" : ""}₹${Math.round(Math.abs(n)).toLocaleString("en-IN")}`;
const signed = (n: number, d = 2) => `${n < 0 ? "−" : "+"}${Math.abs(n).toFixed(d)}`;
const ago = (at: number) => {
  const m = Math.max(0, Math.round((Date.now() / 1000 - at) / 60));
  return m < 60 ? `${m} min` : m < 1440 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} d`;
};

export function Lock({ size = 13 }: { size?: number }) {
  return (
    <svg className="lock" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" role="img" aria-label="Needs Zerodha login">
      <rect x="5" y="11" width="14" height="10" rx="2" />
      <path d="M8 11V8a4 4 0 0 1 8 0v3" />
    </svg>
  );
}

function Spark({ line }: { line: { t: number; c: number }[] }) {
  if (line.length < 2) return <div className="home-spark" />;
  const lo = Math.min(...line.map((p) => p.c));
  const hi = Math.max(...line.map((p) => p.c));
  const span = hi - lo || 1;
  const d = line.map((p, i) => `${i ? "L" : "M"}${((i / (line.length - 1)) * 300).toFixed(1)} ${(64 - ((p.c - lo) / span) * 56).toFixed(1)}`).join(" ");
  return (
    <svg className="home-spark" viewBox="0 0 300 70" preserveAspectRatio="none" role="img" aria-label={`Nifty today, ${px(line[0].c)} to ${px(line[line.length - 1].c)}`}>
      <path d={d} fill="none" stroke="var(--accent)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

/** Home: Nifty now, today's call, key levels, what's moving, your day (or what a Zerodha login adds) and news. */
export default function HomeTab({
  mode,
  positions,
  margins,
  openSetups,
  openMoving,
}: {
  mode: Mode;
  positions: KitePosition[] | null;
  margins: KiteMargins | null;
  openSetups: () => void;
  openMoving: () => void;
}) {
  const guest = mode === "guest";
  const [movers, setMovers] = useState<MoversData | null>(null);
  const [news, setNews] = useState<NewsItem[] | null>(null);
  const [tick, setTick] = useState<{ ltp: number; prevClose: number | null } | null>(null);
  const [sum, setSum] = useState<HomeSummary | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let live = true;
    const loadMovers = () =>
      fetch("/api/nifty/movers", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => live && j?.nifty && setMovers(j))
        .catch(() => undefined);
    const loadNews = () =>
      fetch("/api/news", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => live && Array.isArray(j?.items) && setNews(j.items))
        .catch(() => undefined);
    const loadTick = () =>
      fetch("/api/market/ltp?symbol=NIFTY", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => live && j?.ltp && setTick({ ltp: j.ltp, prevClose: j.prevClose ?? null }))
        .catch(() => undefined);
    setOpen(marketOpen());
    loadMovers();
    loadNews();
    loadTick();
    let n = 0;
    const id = setInterval(() => {
      const o = marketOpen();
      setOpen(o);
      if (document.visibilityState !== "visible") return;
      n++;
      if (o) loadTick();
      if (o && n % 10 === 0) loadMovers();
      if (n % 60 === 0) loadNews();
    }, 2000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, []);

  // Same price as Trade setups (it streams the live price while the market is open); the others only until it loads.
  const price = sum?.spot ?? tick?.ltp ?? movers?.nifty.price ?? null;
  const prev = movers?.nifty.prevClose ?? tick?.prevClose ?? null;
  const change = price != null && prev ? price - prev : null;
  const line = movers?.nifty.line ?? [];
  const lo = sum?.dayRange?.low ?? (line.length ? Math.min(...line.map((p) => p.c)) : null);
  const hi = sum?.dayRange?.high ?? (line.length ? Math.max(...line.map((p) => p.c)) : null);
  const sg = sum?.sigma ?? null;
  const used = sg && lo != null && hi != null ? Math.round(((hi - lo) / (sg.high - sg.low)) * 100) : null;

  const call = sum?.call ?? null;
  const plan = sum?.plan ?? null;
  const stateTone = call?.state === "READY" || call?.state === "IN TRADE" ? "ready" : call?.state === "WAIT" ? "wait" : "watch";

  const top = movers ? [...movers.stocks].sort((a, b) => Math.abs(b.points) - Math.abs(a.points)).slice(0, 3) : [];
  const up = movers?.breadth.up ?? 0;
  const down = movers?.breadth.down ?? 0;

  const openPos = (positions ?? []).filter((p) => p.quantity !== 0);
  const dayPnl = positions ? positions.reduce((a, p) => a + (p.pnl ?? 0), 0) : null;
  const funds = margins?.equity?.net ?? null;

  return (
    <div className="home-v2">
      {/* Computes the same Nifty 15-minute call and levels Trade setups shows, without drawing them. */}
      <NiftyChannels headless onSummary={setSum} />

      <div className="home-row home-row-top">
        <section className="card home-nifty">
          <div className="home-card-top small muted">
            <span>NIFTY 50</span>
            {guest ? <span className="amber">Delayed ~1 min</span> : open ? <span><i className="live-dot" aria-hidden /> Live</span> : <span>Market closed</span>}
          </div>
          <div className="home-price">
            <strong className="num">{price != null ? px(price) : "—"}</strong>
            {change != null && prev ? (
              <span className={`num ${change >= 0 ? "pos" : "neg"}`}>
                {signed(change)} ({signed((change / prev) * 100)}%)
              </span>
            ) : null}
          </div>
          <Spark line={line} />
          <div className="home-facts small">
            <div>
              <div className="muted">Day range</div>
              <div className="num">{lo != null && hi != null ? `${px(lo)} – ${px(hi)}` : "—"}</div>
            </div>
            <div>
              <div className="muted">1σ today</div>
              <div className="num">{sg ? `${px(sg.low)} – ${px(sg.high)}` : "—"}</div>
            </div>
            <div>
              <div className="muted">Used</div>
              <div className="num">{used != null ? `${used}% of 1σ` : "—"}</div>
            </div>
          </div>
        </section>

        <section className={`card home-call ${stateTone === "ready" ? "is-ready" : ""}`}>
          <div className="home-card-top">
            <div className="home-title">
              <h2>{sum?.view === "tomorrow" ? "Tomorrow's call" : "Today's call"}</h2>
              {call && <span className={`state-pill ${stateTone}`}>{call.state}</span>}
            </div>
            {plan && <span className="small muted">{plan.strategy}</span>}
          </div>
          {!sum ? (
            <div className="muted">Working out the call…</div>
          ) : (
            <>
              <div>
                <div className="home-call-title">{plan ? `${plan.title}${plan.legs ? ` · ${plan.legs}` : ""}` : (call?.title ?? "No call right now")}</div>
                <div className="small muted">{plan?.note || (call ? `${call.title} · ${call.text}` : "No setup near the price yet.")}</div>
              </div>
              {plan?.status && <div className={`lv-live small ${plan.tone ?? ""}`}>{plan.status}</div>}
              {plan?.prev && <div className="small muted">{plan.prev}</div>}
              {plan && (
                <div className="home-plan">
                  {plan.rows.map(([k, v, tone]) => (
                    <div key={k}>
                      <div className="small muted">{k}</div>
                      <div className={`num ${tone ?? ""}`}>{v}</div>
                    </div>
                  ))}
                </div>
              )}
              {call && (
                <div className="home-chips">
                  {call.checks.map((c) =>
                    guest && c.label.startsWith("OI") ? (
                      <a key={c.label} className="hchip locked" href="/api/auth/login">
                        <Lock size={11} /> OI check · login
                      </a>
                    ) : (
                      <span key={c.label} className={`hchip ${c.ok ? "ok" : ""}`}>
                        {c.ok === null ? "–" : c.ok ? "✓" : "✗"} {c.label}
                      </span>
                    ),
                  )}
                </div>
              )}
              <button className="btn btn-primary home-call-cta" onClick={openSetups}>
                Open Trade setups
              </button>
            </>
          )}
          {mode === "live" && <PhoneAlerts />}
        </section>
      </div>

      <div className="home-row">
        <section className="card">
          <div className="card-head">
            <h2>Key levels</h2>
            <button className="linkish small" onClick={openSetups}>
              Chart →
            </button>
          </div>
          {sum?.levels.length ? (
            <div className="home-levels">
              {[...sum.levels, { n: 0, price: sum.spot, kind: "Support" as const, why: "Now", strength: 0 }]
                .sort((a, b) => b.price - a.price)
                .map((l) =>
                  l.n === 0 ? (
                    <div key="now" className="home-level now">
                      <span className="muted">▸</span>
                      <span className="num">{px(l.price)}</span>
                      <span>Now</span>
                    </div>
                  ) : (
                    <div key={l.n} className="home-level">
                      <span className="muted">{l.n}</span>
                      <span className={`num ${l.kind === "Resistance" ? "neg" : "pos"}`}>{px(l.price)}</span>
                      <span className="small muted">{l.why}</span>
                      <span className="dots" aria-label={`Strength ${l.strength} of 5`}>
                        {"●".repeat(Math.min(5, l.strength))}
                      </span>
                    </div>
                  ),
                )}
            </div>
          ) : (
            <div className="muted small">{sum ? "No levels near the price." : "Loading…"}</div>
          )}
        </section>

        <section className="card">
          <div className="card-head">
            <h2>What&apos;s moving</h2>
            <button className="linkish small" onClick={openMoving}>
              All 50 →
            </button>
          </div>
          {movers ? (
            <>
              <div className="breadth-bar" aria-label={`${up} stocks up, ${down} down`}>
                <div className="pos-bg" style={{ width: `${(up / Math.max(1, up + down)) * 100}%` }} />
                <div className="neg-bg" style={{ flex: 1 }} />
              </div>
              <div className="home-breadth small muted">
                <span>{up} up</span>
                <span>{movers.volRatio != null ? `Volume ${movers.volRatio.toFixed(1)}× usual` : "Volume —"}</span>
                <span>{down} down</span>
              </div>
              <div className="home-list">
                {top.map((s) => (
                  <div key={s.code}>
                    <span>{s.code}</span>
                    <span className={`num ${s.points >= 0 ? "pos" : "neg"}`}>{signed(s.points, 1)} pts</span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <div className="muted small">Loading…</div>
          )}
        </section>

        {guest ? (
          <section className="card home-login">
            <h2>Login with Zerodha to add</h2>
            <ul className="small">
              <li>Live Kite prices and Options OI</li>
              <li>OI check on every call, lots from your funds</li>
              <li>Signals scan and Algo trading</li>
              <li>Your P&amp;L, positions and trade insights</li>
            </ul>
            <a className="btn btn-primary" href="/api/auth/login">
              Login with Zerodha
            </a>
            <a className="small home-demo" href="/dashboard?demo=1">
              Try with demo data
            </a>
          </section>
        ) : (
          <section className="card">
            <div className="card-head">
              <h2>My day</h2>
              <span className="small muted">{mode === "demo" ? "Demo data" : "Zerodha"}</span>
            </div>
            <div className="small muted">Today&apos;s P&amp;L</div>
            <div className={`home-pnl num ${(dayPnl ?? 0) >= 0 ? "pos" : "neg"}`}>{dayPnl != null ? `${dayPnl >= 0 ? "+" : ""}${rs(dayPnl)}` : "—"}</div>
            <div className="home-list">
              <div>
                <span className="muted">Open</span>
                <span>{positions ? (openPos.length ? `${openPos[0].tradingsymbol}${openPos.length > 1 ? ` +${openPos.length - 1}` : ""}` : "None") : "—"}</span>
              </div>
              <div>
                <span className="muted">Funds free</span>
                <span className="num">{funds != null ? rs(funds) : "—"}</span>
              </div>
            </div>
          </section>
        )}
      </div>

      <section className="card">
        <div className="card-head">
          <h2>News that can move Nifty</h2>
          <button className="linkish small" onClick={openMoving}>
            More →
          </button>
        </div>
        {news?.length ? (
          <div className="home-news">
            {news.slice(0, 3).map((n) => (
              <a key={n.id} href={n.link} target="_blank" rel="noreferrer">
                <span className="home-news-title">{n.title}</span>
                <span className="small muted">
                  {ago(n.at)} · {n.source}
                  {n.affects.length ? ` · ${n.affects.slice(0, 2).join(" · ")}` : ""}
                </span>
              </a>
            ))}
          </div>
        ) : (
          <div className="muted small">{news ? "No market news right now." : "Loading…"}</div>
        )}
      </section>
      <p className="muted small">Calls are rules, not investment advice.</p>
    </div>
  );
}
