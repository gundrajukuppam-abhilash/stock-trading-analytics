"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { fmtDate } from "@/lib/format";
import type { MoversData, Spike, StockMove } from "@/lib/movers";
import { sectorPoints } from "@/lib/movers";
import type { NewsItem, NewsKind } from "@/lib/news";
import { type DailyBar, type Move, type MoveStats, PERIOD_LABEL, type PeriodKind, moveStats, periodMoves } from "@/lib/nifty-stats";
import { marketOpen } from "@/lib/market-hours";

type Movers = MoversData & { industries: Record<string, string> };

const n0 = (n: number) => Math.round(n).toLocaleString("en-IN");
const n2 = (n: number) => n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const sp = (f: number, d = 2) => `${f > 0 ? "+" : f < 0 ? "−" : ""}${Math.abs(f * 100).toFixed(d)}%`;
const spts = (n: number, d = 0) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n).toFixed(d)}`;
const cls = (n: number) => (n > 0 ? "pos" : n < 0 ? "neg" : "");
const hhmm = (t: number) => new Date(t * 1000).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });

/** The "What's moving" screen: live (or any of the last few sessions) view of what is driving Nifty. */
export default function WhatsMoving({ bars }: { bars: DailyBar[] }) {
  const [day, setDay] = useState<string | null>(null);
  const [data, setData] = useState<Movers | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (d: string | null) => {
    try {
      const res = await fetch(`/api/nifty/movers${d ? `?day=${d}` : ""}`, { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Could not load");
      setData(json);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load");
    }
  }, []);

  useEffect(() => {
    load(day);
    if (day) return;
    // Stream while the market is open: refresh every 20 seconds.
    const id = setInterval(() => marketOpen() && load(null), 20_000);
    return () => clearInterval(id);
  }, [day, load]);

  const latest = data?.days[data.days.length - 1];
  const isToday = !day || day === latest;

  return (
    <div className="stack">
      <div className="hero-row">
        <div>
          <div className="muted small" style={{ fontWeight: 600, letterSpacing: ".06em", textTransform: "uppercase" }}>
            Nifty 50
          </div>
          {data ? (
            <div className="hero-price">
              <strong>{n2(data.nifty.price)}</strong>
              <span className={cls(data.nifty.points)}>
                {spts(data.nifty.points, 1)} ({sp(data.nifty.change)})
              </span>
            </div>
          ) : (
            <div className="hero-price">
              <strong className="muted">—</strong>
            </div>
          )}
          <div className="muted small" style={{ marginTop: 6 }}>
            {data ? (
              data.live ? (
                <>
                  <span className="live-dot" /> Streaming · updated {hhmm(data.updatedAt)} IST
                </>
              ) : (
                <>{isToday ? "Last session" : "Session"} · {fmtDate(data.day)}</>
              )
            ) : error ? (
              <span className="neg">{error}</span>
            ) : (
              "Loading…"
            )}
          </div>
        </div>
        {data ? (
          <div className="chips" role="tablist" aria-label="Day">
            {[...data.days].reverse().map((d, i) => (
              <button key={d} className="chip" role="tab" aria-selected={(day ?? latest) === d} onClick={() => setDay(i === 0 ? null : d)}>
                {i === 0 ? (data.live ? "Today · live" : dayLabel(d)) : dayLabel(d)}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {data ? <Tiles data={data} /> : null}
      {data ? (
        <>
          <div className="grid grid-2">
            <WhoMoved stocks={data.stocks} />
            <DayBuild data={data} />
          </div>
          <Spikes spikes={data.spikes} live={data.live} />
        </>
      ) : null}
      <News />
      {data ? (
        <>
          <Sectors data={data} />
          <VolumeTable stocks={data.stocks} />
        </>
      ) : null}
      <SigmaCards bars={bars} live={data && isToday ? { price: data.nifty.price, day: data.day } : null} />
      <p className="muted small" style={{ margin: 0 }}>
        Prices from Yahoo Finance, 5-minute candles (can lag a minute). Points per stock use approximate index weights. For education only, not investment advice.
      </p>
    </div>
  );
}

function Tiles({ data }: { data: Movers }) {
  const lead = sectorPoints(data.stocks, (c) => data.industries[c] ?? "Other")[0];
  const top = data.stocks.reduce((a, s) => a + s.points, 0);
  return (
    <div className="tiles">
      <div className="tile">
        <div className="label">Breadth</div>
        <div className="value">
          <span className="pos">{data.breadth.up}</span> <span className="muted small">up ·</span> <span className="neg">{data.breadth.down}</span>{" "}
          <span className="muted small">down</span>
        </div>
      </div>
      <div className="tile">
        <div className="label">Top 5 stocks&apos; share of the move</div>
        <div className="value">{Math.round(data.top5Share * 100)}%</div>
        <div className="sub">{data.top5Share > 0.6 ? "Narrow move" : "Broad move"}</div>
      </div>
      <div className="tile">
        <div className="label">Volume vs usual (same time)</div>
        <div className="value">{data.volRatio ? `${data.volRatio.toFixed(2)}×` : "—"}</div>
        <div className="sub">Nifty 50 stocks, weighted</div>
      </div>
      <div className="tile">
        <div className="label">Leading sector</div>
        <div className="value">{lead ? shortIndustry(lead.name) : "—"}</div>
        <div className={`sub ${cls(lead?.points ?? 0)}`}>{lead ? `${spts(lead.points)} pts to Nifty` : ""}</div>
        <div className="sub">Sum of stocks ≈ {spts(top)} pts</div>
      </div>
    </div>
  );
}

const shortIndustry = (s: string) =>
  ({
    "Financial Services": "Financials",
    "Information Technology": "IT",
    "Oil Gas & Consumable Fuels": "Oil & gas",
    "Fast Moving Consumer Goods": "FMCG",
    "Automobile and Auto Components": "Auto",
    "Metals & Mining": "Metals",
    "Construction Materials": "Cement",
    "Consumer Durables": "Durables",
    "Consumer Services": "Consumer svcs",
  })[s] ?? s;

// ---------- σ cards: how today, this week and this month compare with a normal move, plus price levels ----------
const SPANS: [string, number][] = [
  ["All", 0],
  ["10Y", 10],
  ["5Y", 5],
  ["1Y", 1],
];

function SigmaCards({ bars: hist, live }: { bars: DailyBar[]; live: { price: number; day: string } | null }) {
  // The daily history refreshes a few times a day; put today's live price in as today's bar.
  const bars = useMemo(() => {
    if (!live) return hist;
    const last = hist[hist.length - 1];
    if (live.day > last.date) return [...hist, { date: live.day, open: live.price, high: live.price, low: live.price, close: live.price }];
    if (live.day === last.date) return [...hist.slice(0, -1), { ...last, close: live.price, high: Math.max(last.high, live.price), low: Math.min(last.low, live.price) }];
    return hist;
  }, [hist, live?.price, live?.day]);
  const [years, setYears] = useState(0);
  const cards = useMemo(() => {
    const last = bars[bars.length - 1].date;
    const cutoff = years ? `${Number(last.slice(0, 4)) - years}${last.slice(4)}` : "";
    return (["day", "week", "month"] as PeriodKind[]).map((k) => {
      const all = periodMoves(bars, k);
      const current = all[all.length - 1];
      // Stats from completed periods only, so today's half-day doesn't count as a whole day.
      const stats = moveStats(all.slice(0, -1).filter((m) => m.start >= cutoff), k);
      return { k, current, stats };
    });
  }, [bars, years]);
  // Collapsed by default: a one-line summary, tap to see the full cards. Open/closed is remembered.
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(localStorage.getItem(SIGMA_OPEN) === "1"), []);
  const toggle = () => {
    const next = !open;
    setOpen(next);
    localStorage.setItem(SIGMA_OPEN, next ? "1" : "0");
  };
  return (
    <section className="card sigma-fold" style={{ padding: 0 }}>
      <button type="button" className="sigma-toggle" aria-expanded={open} aria-controls="sigma-body" onClick={toggle}>
        <strong>Normal move (σ)</strong>
        <span className="sigma-sum">
          {cards.map(({ k, current, stats }) =>
            stats ? (
              <span key={k}>
                {SHORT[k]} <b className={cls(current.ret)}>{sp(current.ret)}</b> · {moveWord(current.ret / stats.stdev)}
              </span>
            ) : null,
          )}
        </span>
        <span className="sigma-more">
          {open ? "Hide" : "Show"}
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" style={{ transform: open ? "rotate(180deg)" : undefined }}>
            <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </span>
      </button>
      {open ? (
        <div id="sigma-body" className="stack" style={{ gap: 12, padding: "0 16px 16px" }}>
          <div className="card-head" style={{ margin: 0, flexWrap: "wrap" }}>
            <div className="muted small">Purple band = ±1σ, Nifty&apos;s normal range. Yellow mark = where Nifty is now.</div>
            <div className="chips" role="tablist" aria-label="History used">
              {SPANS.map(([l, y]) => (
                <button key={l} className="chip" role="tab" aria-selected={years === y} onClick={() => setYears(y)}>
                  {l}
                </button>
              ))}
            </div>
          </div>
          <div className="sigma-grid">
            {cards.map(({ k, current, stats }) => (stats ? <SigmaCard key={k} kind={k} current={current} stats={stats} /> : null))}
          </div>
        </div>
      ) : null}
    </section>
  );
}

const SIGMA_OPEN = "tl_sigma_open";
const SHORT: Record<PeriodKind, string> = { day: "Day", week: "Week", month: "Month" };
const moveWord = (z: number) => (Math.abs(z) < 1 ? "normal" : Math.abs(z) < 2 ? "big" : "very big");

const SINCE: Record<PeriodKind, string> = { day: "from yesterday's close", week: "from last week's close", month: "from last month's close" };
const NOUN: Record<PeriodKind, string> = { day: "Today", week: "This week", month: "This month" };

function SigmaCard({ kind, current, stats }: { kind: PeriodKind; current: Move; stats: MoveStats }) {
  const ref = current.prevClose;
  const z = current.ret / stats.stdev;
  const word = moveWord(z);
  // Band spans ±2σ; the ±1σ part is filled.
  const pos = (f: number) => `${Math.min(100, Math.max(0, 50 + (f / (2 * stats.stdev)) * 50))}%`;
  const rows: [string, number][] = [
    [`Avg move ±${(stats.meanAbs * 100).toFixed(2)}%`, stats.meanAbs],
    [`1σ · 68% ±${(stats.stdev * 100).toFixed(2)}%`, stats.stdev],
    [`2σ · 95% ±${(stats.stdev * 200).toFixed(2)}%`, 2 * stats.stdev],
  ];
  return (
    <div className="card">
      <div className="card-head" style={{ marginBottom: 6 }}>
        <span style={{ fontSize: 12, fontWeight: 700, letterSpacing: ".08em", color: "var(--accent-2)" }}>{PERIOD_LABEL[kind].toUpperCase()}</span>
        <span className="muted small">
          {NOUN[kind]} <span className={cls(current.ret)}>{sp(current.ret)}</span> · {word}
        </span>
      </div>
      <div className="muted small">Normal move (1σ)</div>
      <div className="stat-big">{(stats.stdev * 100).toFixed(2)}%</div>
      <div className="muted small">±{n0(stats.stdev * ref)} pts</div>
      <div className="sigma-band" role="img" aria-label={`${NOUN[kind]} ${sp(current.ret)}, ${Math.abs(z).toFixed(1)} sigma`}>
        <div className="band" style={{ left: pos(-stats.stdev), right: `calc(100% - ${pos(stats.stdev)})` }} />
        <div className="now" style={{ left: pos(current.ret) }} />
      </div>
      <div className="lvl-box">
        <table className="num">
          <caption className="muted small" style={{ textAlign: "left", paddingBottom: 4 }}>
            Levels {SINCE[kind]} ({n0(ref)})
          </caption>
          <thead>
            <tr>
              <th scope="col">Range</th>
              <th scope="col" className="num">
                Low
              </th>
              <th scope="col" className="num">
                High
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([label, f]) => (
              <tr key={label}>
                <th scope="row" style={{ fontWeight: 400, textTransform: "none", letterSpacing: 0, fontSize: 13, color: "var(--text-3)" }}>
                  {label}
                </th>
                <td className="num neg">{n0(ref * (1 - f))}</td>
                <td className="num pos">{n0(ref * (1 + f))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="kv" style={{ marginTop: 12 }}>
        <dt>Closed up</dt>
        <dd>{Math.round(stats.upShare * 100)}%</dd>
        <dt>Biggest rise</dt>
        <dd className="pos">{sp(stats.best.ret, 1)}</dd>
        <dt>Biggest fall</dt>
        <dd className="neg">{sp(stats.worst.ret, 1)}</dd>
      </dl>
    </div>
  );
}

// ---------- who moved Nifty ----------
function WhoMoved({ stocks }: { stocks: StockMove[] }) {
  const [all, setAll] = useState(false);
  const top = [...stocks.slice(0, 5), ...stocks.slice(-5)];
  const list = all ? stocks : stocks.length > 10 ? top : stocks;
  const max = Math.max(1, ...stocks.map((s) => Math.abs(s.points)));
  return (
    <div className="card">
      <div className="card-head">
        <h2>Who moved Nifty</h2>
        <span className="muted small">points added</span>
      </div>
      {list.map((s) => (
        <div key={s.code} className="hbar-row">
          <span style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {s.code} <span className={`small ${cls(s.change)}`} style={{ fontWeight: 400 }}>{sp(s.change)}</span>
          </span>
          <span className="hbar" aria-hidden="true">
            <i
              style={{
                background: s.points >= 0 ? "var(--profit)" : "var(--loss)",
                left: s.points >= 0 ? "50%" : `${50 - (Math.abs(s.points) / max) * 50}%`,
                width: `${(Math.abs(s.points) / max) * 50}%`,
              }}
            />
          </span>
          <span className={`num ${cls(s.points)}`} style={{ textAlign: "right", fontWeight: 600 }}>
            {spts(s.points)}
          </span>
        </div>
      ))}
      {stocks.length > 10 ? (
        <button className="btn btn-sm" style={{ marginTop: 10 }} onClick={() => setAll((a) => !a)}>
          {all ? "Show top and bottom 5" : `Show all ${stocks.length}`}
        </button>
      ) : null}
    </div>
  );
}

function DayBuild({ data }: { data: Movers }) {
  const line = data.nifty.line;
  const sectors = sectorPoints(data.stocks, (c) => shortIndustry(data.industries[c] ?? "Other"));
  const W = 600;
  const H = 180;
  const vals = [...line.map((p) => p.c), data.nifty.prevClose];
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const y = (v: number) => H - 12 - ((v - lo) / (hi - lo || 1)) * (H - 24);
  const x = (i: number) => (line.length > 1 ? (i / (line.length - 1)) * W : 0);
  const d = line.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p.c).toFixed(1)}`).join(" ");
  const maxS = Math.max(1, ...sectors.map((s) => Math.abs(s.points)));
  return (
    <div className="card">
      <div className="card-head">
        <h2>How the day built up</h2>
        <span className="muted small">Nifty, 5-min</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block" }} role="img" aria-label={`Nifty through the day, ${sp(data.nifty.change)}`}>
        <line x1={0} x2={W} y1={y(data.nifty.prevClose)} y2={y(data.nifty.prevClose)} stroke="var(--border-2)" strokeDasharray="4 4" />
        <text x={W - 4} y={y(data.nifty.prevClose) - 6} textAnchor="end" fill="var(--text-2)" fontSize={12}>
          prev close
        </text>
        <path d={d} fill="none" stroke="var(--accent)" strokeWidth={2.5} />
      </svg>
      <div className="muted small" style={{ fontWeight: 600, letterSpacing: ".06em", textTransform: "uppercase", margin: "14px 0 6px" }}>
        Sector points
      </div>
      {sectors.slice(0, 3).concat(sectors.length > 5 ? sectors.slice(-2) : []).map((s) => (
        <div key={s.name} className="hbar-row">
          <span>{s.name}</span>
          <span className="hbar" aria-hidden="true">
            <i
              style={{
                background: s.points >= 0 ? "var(--profit)" : "var(--loss)",
                left: s.points >= 0 ? "50%" : `${50 - (Math.abs(s.points) / maxS) * 50}%`,
                width: `${(Math.abs(s.points) / maxS) * 50}%`,
              }}
            />
          </span>
          <span className={`num ${cls(s.points)}`} style={{ textAlign: "right" }}>
            {spts(s.points)}
          </span>
        </div>
      ))}
    </div>
  );
}

// ---------- volume spikes ----------
const SPIKE_LEVELS = [2, 3, 5];
function Spikes({ spikes, live }: { spikes: Spike[]; live: boolean }) {
  const [min, setMin] = useState(2);
  const list = spikes.filter((s) => s.ratio >= min).slice(0, 12);
  const maxR = Math.max(5, ...list.map((s) => s.ratio));
  return (
    <div className="card">
      <div className="card-head" style={{ flexWrap: "wrap" }}>
        <div>
          <h2>Volume spikes{live ? " · live" : ""}</h2>
          <div className="muted small">Nifty 50 stocks whose 5-min volume beat the usual for that time</div>
        </div>
        <div className="chips" aria-label="Show spikes above">
          {SPIKE_LEVELS.map((l) => (
            <button key={l} className="chip" aria-pressed={min === l} onClick={() => setMin(l)}>
              {l}×
            </button>
          ))}
        </div>
      </div>
      {list.length === 0 ? (
        <div className="empty">No spikes above {min}× yet.</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Stock</th>
                <th scope="col" className="num">
                  Price
                </th>
                <th scope="col" className="num">
                  Day
                </th>
                <th scope="col">Volume</th>
                <th scope="col">vs VWAP</th>
                <th scope="col">Call</th>
              </tr>
            </thead>
            <tbody>
              {list.map((s) => (
                <tr key={`${s.code}-${s.t}`}>
                  <td className="num">{hhmm(s.t)}</td>
                  <th scope="row" style={{ color: "var(--text)", fontSize: 13, textTransform: "none", letterSpacing: 0, background: "none" }}>
                    {s.code}
                  </th>
                  <td className="num">{n2(s.price)}</td>
                  <td className={`num ${cls(s.dayChange)}`}>{sp(s.dayChange)}</td>
                  <td className="num">
                    <span className="volbar" style={{ width: `${(Math.min(s.ratio, maxR) / maxR) * 100}px` }} /> {s.ratio.toFixed(1)}×
                  </td>
                  <td className="muted">{s.vwap === "at" ? "At VWAP" : s.vwap === "above" ? "Above · rising" : "Below · falling"}</td>
                  <td>
                    <span className={`call-pill ${s.call === "Buy CE" ? "ce" : s.call === "Buy PE" ? "pe" : "watch"}`}>{s.call}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="muted small" style={{ margin: "10px 0 0" }}>
        Call: spike + price up + above VWAP → <span className="pos">Buy CE</span>. Spike + price down + below VWAP → <span className="neg">Buy PE</span>. Otherwise Watch.
      </p>
    </div>
  );
}

// ---------- news ----------
const KINDS: ("All" | NewsKind)[] = ["All", "Moving Nifty", "Results", "Sectors", "RBI & macro", "Global"];
function News() {
  const [items, setItems] = useState<NewsItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<(typeof KINDS)[number]>("All");
  const [seen, setSeen] = useState<Set<string>>(new Set());
  const [more, setMore] = useState(false);
  useEffect(() => {
    let live = true;
    const load = async () => {
      try {
        const res = await fetch("/api/news", { cache: "no-store" });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error ?? "News is not available right now.");
        if (live) {
          setItems((prev) => {
            if (prev) setSeen(new Set(prev.map((p) => p.id)));
            return json.items;
          });
          setError(null);
        }
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : "News is not available right now.");
      }
    };
    load();
    const id = setInterval(load, 60_000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, []);
  const all = (items ?? []).filter((n) => kind === "All" || n.kind === kind);
  const list = more ? all : all.slice(0, 12);
  const sources = new Set((items ?? []).map((n) => n.source)).size;
  return (
    <div className="card">
      <div className="card-head" style={{ flexWrap: "wrap" }}>
        <div>
          <h2>News · live</h2>
          <div className="muted small">Only news that can move Indian markets · {sources ? `${sources} sources · ` : ""}updates every minute</div>
        </div>
        <div className="chips scroll" role="tablist" aria-label="News type">
          {KINDS.map((k) => (
            <button key={k} className="chip" role="tab" aria-selected={kind === k} onClick={() => setKind(k)}>
              {k}
            </button>
          ))}
        </div>
      </div>
      {error && !items ? <div className="empty">{error}</div> : null}
      {items && list.length === 0 ? <div className="empty">No headlines of this type right now.</div> : null}
      {list.map((n) => (
        <article key={n.id} className="news-item">
          <span className="muted num small">{n.at ? hhmm(n.at) : ""}</span>
          <div>
            <div className="kind">
              {items && seen.size && !seen.has(n.id) ? <span className="badge" style={{ marginRight: 6 }}>New</span> : null}
              {n.kind} <span className="muted" style={{ fontWeight: 400, textTransform: "none", letterSpacing: 0 }}>· {n.source}</span>
            </div>
            <a href={n.link} target="_blank" rel="noopener noreferrer">
              {n.title}
            </a>
            {n.affects.length ? (
              <div style={{ marginTop: 6 }}>
                <span className="muted small">May affect </span>
                {n.affects.map((a) => (
                  <span key={a} className="tag">
                    {a}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
          <span className={`small tone-${n.tone}`} style={{ fontWeight: 600 }}>
            {n.tone}
          </span>
        </article>
      ))}
      {all.length > 12 ? (
        <button className="chip" style={{ marginTop: 8 }} onClick={() => setMore((m) => !m)}>
          {more ? "Show less" : `Show all ${all.length}`}
        </button>
      ) : null}
    </div>
  );
}

// ---------- sectors and volume ----------
function Sectors({ data }: { data: Movers }) {
  return (
    <div className="card">
      <div className="card-head">
        <h2>Sectoral indices</h2>
        <span className="muted small">strongest first</span>
      </div>
      <div className="sector-tiles">
        {data.sectors.map((s) => (
          <div key={s.name} className={`sector-tile ${s.change >= 0 ? "up" : "down"}`}>
            <span className="name">Nifty {s.name}</span>
            <span className={`chg ${cls(s.change)}`}>{sp(s.change)}</span>
            <span className="muted small num">{n0(s.level)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function VolumeTable({ stocks }: { stocks: StockMove[] }) {
  const list = [...stocks].filter((s) => s.volRatio != null).sort((a, b) => (b.volRatio ?? 0) - (a.volRatio ?? 0)).slice(0, 10);
  const read = (s: StockMove) => {
    const r = s.volRatio ?? 0;
    if (r >= 1.8) return s.change >= 0 ? ["Unusual buying", "pos"] : ["Unusual selling", "neg"];
    if (r >= 1.2) return s.change >= 0 ? ["Up on high volume", "pos"] : ["Down on high volume", "neg"];
    return ["Normal", "muted"];
  };
  return (
    <div className="card">
      <div className="card-head">
        <h2>Volume analysis</h2>
        <span className="muted small">volume so far vs the last 4 days at the same time</span>
      </div>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th scope="col">Stock</th>
              <th scope="col" className="num">
                Move
              </th>
              <th scope="col" className="num">
                vs usual
              </th>
              <th scope="col">Read</th>
            </tr>
          </thead>
          <tbody>
            {list.map((s) => {
              const [text, c] = read(s);
              return (
                <tr key={s.code}>
                  <td style={{ fontWeight: 600 }}>{s.code}</td>
                  <td className={`num ${cls(s.change)}`}>{sp(s.change)}</td>
                  <td className="num">
                    <span className="volbar" style={{ width: `${Math.min(3, s.volRatio ?? 0) * 30}px` }} /> {(s.volRatio ?? 0).toFixed(1)}×
                  </td>
                  <td className={c}>{text}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
