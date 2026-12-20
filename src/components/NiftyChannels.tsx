"use client";

import { useEffect, useMemo, useState } from "react";
import { fmtDate } from "@/lib/format";
import {
  type Bar15,
  backtest,
  broadChannel,
  type Channel,
  type ChannelFinder,
  completed,
  intradayChannel,
  istParts,
  lineAt,
  manualChannel,
  type ManualChannel,
  PER_DAY,
  position,
  readSignals,
  SETUP_LABEL,
  type SetupRecord,
  triggers,
} from "@/lib/nifty-channels";
import CandleChart, { type ChannelDraw } from "./CandleChart";

type Key = "broad" | "intraday" | "yours";
const META: Record<Key, { label: string; color: string; about: string }> = {
  broad: { label: "Broad", color: "var(--series-1)", about: "Through swings of 10 candles each side over the last 20 sessions" },
  intraday: { label: "Intraday", color: "var(--series-3)", about: "Through swings of 2 candles each side since yesterday's open, anchored today" },
  yours: { label: "Yours", color: "var(--series-2)", about: "Your own two points and width" },
};
const FINDERS: Record<Exclude<Key, "yours">, ChannelFinder> = { broad: broadChannel, intraday: intradayChannel };
const SESSIONS = [3, 5, 10, 20];
const STORE = "tl_nifty_channel";
const REFRESH_MS = 2 * 60 * 1000;

const fmt = (n: number) => Math.round(n).toLocaleString("en-IN");
const signed = (n: number) => `${n >= 0 ? "+" : "−"}${Math.abs(Math.round(n)).toLocaleString("en-IN")}`;
const nowSec = () => Math.floor(Date.now() / 1000);

function marketOpen(): boolean {
  const ist = new Date(Date.now() + 19800 * 1000);
  const d = ist.getUTCDay();
  const hm = ist.toISOString().slice(11, 16);
  return d >= 1 && d <= 5 && hm >= "09:15" && hm <= "15:30";
}

export default function NiftyChannels() {
  const [raw, setRaw] = useState<Bar15[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(nowSec());
  const [sessions, setSessions] = useState(5);
  const [show, setShow] = useState<Record<Key, boolean>>({ broad: true, intraday: true, yours: true });
  const [mine, setMine] = useState<ManualChannel | null>(null);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (window.matchMedia("(max-width: 600px)").matches) setSessions(3);
    try {
      const saved = localStorage.getItem(STORE);
      if (saved) setMine(JSON.parse(saved));
    } catch {
      /* ignore a bad saved value */
    }
  }, []);

  useEffect(() => {
    let live = true;
    const load = () =>
      fetch("/api/nifty/intraday")
        .then(async (res) => {
          const json = await res.json();
          if (!res.ok) throw new Error(json.error ?? "Could not load 15-minute prices");
          if (live) {
            setRaw(json.bars);
            setNow(nowSec());
            setError(null);
          }
        })
        .catch((e) => live && setError(e instanceof Error ? e.message : "Could not load 15-minute prices"));
    load();
    // While the market is open, fetch again every couple of minutes.
    const id = setInterval(() => marketOpen() && load(), REFRESH_MS);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, []);

  const bars = useMemo(() => (raw ? completed(raw, now) : null), [raw, now]);

  const channels = useMemo(() => {
    if (!bars || bars.length < 2 * PER_DAY) return null;
    const out: Partial<Record<Key, Channel | null>> = { broad: broadChannel(bars), intraday: intradayChannel(bars) };
    if (mine) out.yours = manualChannel(bars, mine);
    return out;
  }, [bars, mine]);

  // The walk-forward test redraws each channel at every candle, so run it after the page has painted.
  const [records, setRecords] = useState<Partial<Record<Key, SetupRecord[]>> | null>(null);
  useEffect(() => {
    if (!bars) return;
    const id = setTimeout(() => setRecords({ broad: backtest(bars, broadChannel).records, intraday: backtest(bars, intradayChannel).records }), 50);
    return () => clearTimeout(id);
  }, [bars]);

  if (error && !raw) {
    return (
      <div className="card">
        <p className="neg" style={{ marginTop: 0 }}>
          {error}
        </p>
        <button className="btn btn-sm" onClick={() => location.reload()}>
          Retry
        </button>
      </div>
    );
  }
  if (!bars || !channels) return <div className="empty">Loading 15-minute Nifty candles…</div>;

  const n = bars.length;
  const last = bars[n - 1];
  const days = [...new Set(bars.map((b) => b.day))];
  const firstDay = days[Math.max(0, days.length - sessions)];
  const start = bars.findIndex((b) => b.day === firstDay);
  const visible = bars.slice(start);
  const sessionDone = last.time === "15:15";
  // Project to the end of the current session, or through the whole next one once today is over.
  const future = sessionDone ? PER_DAY : Math.max(1, (15 * 60 + 15 - (Number(last.time.slice(0, 2)) * 60 + Number(last.time.slice(3)))) / 15);
  const keys = (Object.keys(channels) as Key[]).filter((k) => channels[k]);
  const draws: ChannelDraw[] = keys
    .filter((k) => show[k])
    .map((k) => {
      const c = channels[k]!;
      return { key: k, label: META[k].label, color: META[k].color, i0: c.i0 - start, at: c.at - start, m: c.m, low: c.low, up: c.up };
    });

  return (
    <div className="stack">
      <div className="card">
        <div className="card-head" style={{ flexWrap: "wrap", gap: 8 }}>
          <div>
            <h2 style={{ margin: 0 }}>Nifty 50 · 15-minute channels</h2>
            <div className="muted small">
              Last completed candle {fmtDate(last.day)} {last.time} · close {fmt(last.close)}
              {marketOpen() ? " · market open, refreshes every 2 minutes" : " · market closed"}
            </div>
          </div>
          <div className="filters" style={{ margin: 0 }}>
            <select value={sessions} onChange={(e) => setSessions(Number(e.target.value))} aria-label="Sessions shown">
              {SESSIONS.map((s) => (
                <option key={s} value={s}>
                  {s} sessions
                </option>
              ))}
            </select>
            {(["broad", "intraday", "yours"] as Key[]).map((k) =>
              k === "yours" && !mine ? null : (
                <label key={k} className="check small">
                  <input type="checkbox" checked={show[k]} onChange={(e) => setShow({ ...show, [k]: e.target.checked })} /> {META[k].label}
                </label>
              ),
            )}
            <button className="btn btn-sm" onClick={() => setEditing(!editing)}>
              {mine ? "Edit your channel" : "Draw your own"}
            </button>
          </div>
        </div>
        {editing && <ManualForm bars={bars} value={mine} onSave={(v) => (setMine(v), setEditing(false), v ? localStorage.setItem(STORE, JSON.stringify(v)) : localStorage.removeItem(STORE))} />}
        <CandleChart
          bars={visible.map((b) => ({ key: String(b.t), date: b.day, end: b.day, open: b.open, high: b.high, low: b.low, close: b.close }))}
          channels={draws}
          future={future}
          tickAt={(i) => i === 0 || visible[i].day !== visible[i - 1].day}
          dateLabel={(b) => fmtDate(b.date).replace(/ \d{2,4}$/, "")}
          tipLabel={(b) => `${fmtDate(b.date)} · ${istParts(Number(b.key)).time}`}
          height={420}
          ariaLabel="Nifty 50 15-minute candles with price channels"
        />
        <div className="legend" style={{ marginTop: 6, flexWrap: "wrap" }}>
          {draws.map((d) => (
            <span key={d.key}>
              <i style={{ background: d.color, height: 3, verticalAlign: 2 }} />
              {META[d.key as Key].label} channel
            </span>
          ))}
          <span>
            <i style={{ background: "none", borderTop: "2px dashed var(--text-2)", borderRadius: 0, height: 0, verticalAlign: 3 }} />
            Middle line
          </span>
          <span>
            <i style={{ background: "var(--grid)" }} />
            Projected (if the channel holds)
          </span>
        </div>
        <div className="muted small" style={{ marginTop: 6 }}>
          Right-edge numbers are each line&apos;s value for the next candle. {keys.map((k) => `${META[k].label}: ${META[k].about.toLowerCase()}.`).join(" ")}
          {!channels.broad && " No broad channel fits the last 20 sessions cleanly right now."}
          {!channels.intraday && " No clean intraday channel yet today."}
          {mine && !channels.yours && " Your channel's points aren't in the last 60 sessions of data — redraw it."}
        </div>
      </div>

      <NextCandle bars={bars} channels={channels} keys={keys} />

      <div className="grid grid-2">
        {keys.map((k) => (
          <SignalCard key={k} k={k} bars={bars} ch={channels[k]!} record={records?.[k as "broad" | "intraday"]} />
        ))}
      </div>

      <BacktestCard records={records} sessions={days.length} />
    </div>
  );
}

function NextCandle({ bars, channels, keys }: { bars: Bar15[]; channels: Partial<Record<Key, Channel | null>>; keys: Key[] }) {
  const n = bars.length;
  const last = bars[n - 1];
  const sessionDone = last.time === "15:15";
  const endIdx = sessionDone ? n - 1 + PER_DAY : n - 1 + (15 * 60 + 15 - (Number(last.time.slice(0, 2)) * 60 + Number(last.time.slice(3)))) / 15;
  return (
    <div className="card">
      <h2>Where the lines are</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Channel</th>
              <th className="num">Top</th>
              <th className="num">Middle</th>
              <th className="num">Bottom</th>
              <th className="num">Slope</th>
              <th>Price is in the</th>
            </tr>
          </thead>
          <tbody>
            {keys.flatMap((k) => {
              const c = channels[k]!;
              const next = lineAt(c, n);
              const end = lineAt(c, endIdx);
              const broken = last.close > lineAt(c, n - 1).up + 30 || last.close < lineAt(c, n - 1).low - 30;
              return [
                <tr key={`${k}n`}>
                  <td>
                    <span style={{ color: META[k].color }}>━</span> <strong>{META[k].label}</strong> · next candle
                    {broken && (
                      <>
                        {" "}
                        <span className="status">⚠ broken — redraw</span>
                      </>
                    )}
                  </td>
                  <td className="num">{fmt(next.up)}</td>
                  <td className="num">{fmt(next.mid)}</td>
                  <td className="num">{fmt(next.low)}</td>
                  <td className="num">
                    {c.m >= 0 ? "+" : "−"}
                    {Math.abs(c.m).toFixed(1)} / candle
                  </td>
                  <td>{position(c, last.close, n - 1)}</td>
                </tr>,
                <tr key={`${k}e`} className="muted">
                  <td style={{ paddingLeft: 24 }}>{sessionDone ? "by next session's close" : "by today's close"}</td>
                  <td className="num">{fmt(end.up)}</td>
                  <td className="num">{fmt(end.mid)}</td>
                  <td className="num">{fmt(end.low)}</td>
                  <td className="num">{signed(c.m * (endIdx - n + 1))} pts</td>
                  <td>if the channel holds</td>
                </tr>,
              ];
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function SignalCard({ k, bars, ch, record }: { k: Key; bars: Bar15[]; ch: Channel; record?: SetupRecord[] }) {
  const n = bars.length;
  const last = bars[n - 1];
  const signals = readSignals(bars, n - 1, ch);
  const next = triggers(ch, last, n);
  const rec = (name: string) => record?.find((r) => r.name === name);
  return (
    <div className="card">
      <h2>
        <span style={{ color: META[k].color }}>━</span> {META[k].label} channel: signal now
      </h2>
      {signals.length ? (
        signals.map((s) => {
          const r = rec(s.name);
          return (
            <div key={s.name} style={{ marginBottom: 10 }}>
              <span className="status" style={{ borderColor: s.side === "up" ? "var(--profit)" : "var(--loss)" }}>
                <span aria-hidden style={{ color: s.side === "up" ? "var(--profit)" : "var(--loss)" }}>
                  {s.side === "up" ? "▲" : "▼"}
                </span>
                {SETUP_LABEL[s.name]} on the {last.time} candle
              </span>
              <dl className="kv" style={{ marginTop: 8 }}>
                <dt>Entry (close)</dt>
                <dd>{fmt(s.entry)}</dd>
                <dt>Stop</dt>
                <dd>
                  {fmt(s.stop)} ({fmt(s.risk)} pts)
                </dd>
                <dt>Target</dt>
                <dd>
                  {fmt(s.target)} ({signed(s.reward)} pts)
                </dd>
              </dl>
              {!s.tradable && <div className="muted small">Would be skipped: outside 09:30–14:30, stop wider than 100 points, or no room to the target.</div>}
              {r && r.trades > 0 && (
                <div className="muted small" style={{ marginTop: 4 }}>
                  Last {r.trades} times in this channel: {r.wins} gained, average {signed(r.avg)} pts.
                </div>
              )}
            </div>
          );
        })
      ) : (
        <p style={{ marginTop: 0 }}>No setup on the last completed candle — wait.</p>
      )}
      <div className="muted small" style={{ marginBottom: 4 }}>
        What the next 15-minute close must do:
      </div>
      <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
        {next.map((t) => {
          const r = rec(t.name);
          return (
            <li key={t.name} style={{ marginBottom: 4 }}>
              <strong>{SETUP_LABEL[t.name]}:</strong> {t.text}
              {r && r.trades > 0 && (
                <span className="muted">
                  {" "}
                  ({r.trades} past: {Math.round((r.wins / r.trades) * 100)}% gained, avg {signed(r.avg)} pts)
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {k === "yours" && <div className="muted small" style={{ marginTop: 6 }}>Hand-drawn lines can&apos;t be backtested fairly — they were drawn knowing what came after.</div>}
    </div>
  );
}

function BacktestCard({ records, sessions }: { records: Partial<Record<Key, SetupRecord[]>> | null; sessions: number }) {
  const rows = records ? (["broad", "intraday"] as const).flatMap((k) => (records[k] ?? []).map((r) => ({ k, r }))) : [];
  const total = rows.reduce((a, { r }) => a + r.trades, 0);
  return (
    <div className="card">
      <h2>How these setups did over the last {sessions} sessions</h2>
      <div className="muted small" style={{ marginBottom: 8 }}>
        At every 15-minute close the channel was redrawn from earlier candles only, and every setup between 09:30 and 14:30 with a stop within 100
        points was taken at that close and held to its target, its stop or the 15:15 candle. A candle that touched both counts as the stop. Index
        points, before option premium, time decay and costs.
      </div>
      {!records ? (
        <div className="empty">Testing…</div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Channel · setup</th>
                <th className="num">Trades</th>
                <th className="num">Gained</th>
                <th className="num">Hit target</th>
                <th className="num">Hit stop</th>
                <th className="num">Avg pts</th>
                <th className="num">Total pts</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ k, r }) => (
                <tr key={k + r.name}>
                  <td>
                    <span style={{ color: META[k].color }}>━</span> {META[k].label} · {SETUP_LABEL[r.name]}
                  </td>
                  <td className="num">{r.trades}</td>
                  <td className="num">{r.trades ? `${Math.round((r.wins / r.trades) * 100)}%` : "—"}</td>
                  <td className="num">{r.targets}</td>
                  <td className="num">{r.stops}</td>
                  <td className={`num ${r.avg > 0 ? "pos" : r.avg < 0 ? "neg" : ""}`}>{r.trades ? signed(r.avg) : "—"}</td>
                  <td className={`num ${r.total > 0 ? "pos" : r.total < 0 ? "neg" : ""}`}>{r.trades ? signed(r.total) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="muted small" style={{ marginTop: 8 }}>
        {total} trades over about 3 months is a small sample, and one market phase. A setup that did well here can fail in the next phase — treat
        this as context, not a buy or sell signal.
      </div>
    </div>
  );
}

function ManualForm({ bars, value, onSave }: { bars: Bar15[]; value: ManualChannel | null; onSave: (v: ManualChannel | null) => void }) {
  const days = [...new Set(bars.map((b) => b.day))].reverse();
  const times = [...new Set(bars.map((b) => b.time))].sort();
  const find = (t: number | undefined) => bars.find((b) => b.t === t);
  const [line, setLine] = useState<"bottom" | "top">(value?.line ?? "bottom");
  const [d1, setD1] = useState(find(value?.t1)?.day ?? days[Math.min(9, days.length - 1)]);
  const [h1, setH1] = useState(find(value?.t1)?.time ?? "09:15");
  const [p1, setP1] = useState(value ? String(value.p1) : "");
  const [d2, setD2] = useState(find(value?.t2)?.day ?? days[Math.min(2, days.length - 1)]);
  const [h2, setH2] = useState(find(value?.t2)?.time ?? "15:15");
  const [p2, setP2] = useState(value ? String(value.p2) : "");
  const [width, setWidth] = useState(value ? String(value.width) : "");
  const [err, setErr] = useState<string | null>(null);

  const save = () => {
    const b1 = bars.find((b) => b.day === d1 && b.time === h1);
    const b2 = bars.find((b) => b.day === d2 && b.time === h2);
    const v = { line, t1: b1?.t ?? 0, p1: Number(p1), t2: b2?.t ?? 0, p2: Number(p2), width: Number(width) };
    if (!b1 || !b2) return setErr("There's no candle at one of those times.");
    if (b1.t === b2.t) return setErr("Pick two different candles.");
    if (!(v.p1 > 0 && v.p2 > 0 && v.width > 0)) return setErr("Enter both prices and the width in points.");
    setErr(null);
    onSave(v);
  };
  const point = (label: string, d: string, setD: (s: string) => void, h: string, setH: (s: string) => void, p: string, setP: (s: string) => void) => (
    <label className="field">
      <span className="label">{label}</span>
      <span className="control">
        <select value={d} onChange={(e) => setD(e.target.value)} aria-label={`${label} day`}>
          {days.map((x) => (
            <option key={x} value={x}>
              {fmtDate(x)}
            </option>
          ))}
        </select>
        <select value={h} onChange={(e) => setH(e.target.value)} aria-label={`${label} time`}>
          {times.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <input inputMode="decimal" placeholder="Price" value={p} onChange={(e) => setP(e.target.value)} style={{ width: 90 }} aria-label={`${label} price`} />
      </span>
    </label>
  );
  return (
    <div className="card" style={{ background: "var(--surface-2)", margin: "8px 0 12px" }}>
      <div className="small" style={{ marginBottom: 8 }}>
        Put two points on one line of your channel (15-minute candle start times), then its width. It&apos;s saved in this browser only.
      </div>
      <div className="form-grid">
        <label className="field">
          <span className="label">The points are on the</span>
          <span className="control">
            <select value={line} onChange={(e) => setLine(e.target.value as "bottom" | "top")}>
              <option value="bottom">Bottom line</option>
              <option value="top">Top line</option>
            </select>
          </span>
        </label>
        {point("Point 1", d1, setD1, h1, setH1, p1, setP1)}
        {point("Point 2", d2, setD2, h2, setH2, p2, setP2)}
        <label className="field">
          <span className="label">Width (points)</span>
          <span className="control">
            <input inputMode="decimal" value={width} onChange={(e) => setWidth(e.target.value)} placeholder="e.g. 575" />
          </span>
        </label>
      </div>
      {err && <div className="neg small" style={{ marginTop: 6 }}>{err}</div>}
      <div style={{ display: "flex", gap: 8, marginTop: 10 }}>
        <button className="btn btn-sm btn-primary" onClick={save}>
          Save channel
        </button>
        {value && (
          <button className="btn btn-sm" onClick={() => onSave(null)}>
            Remove
          </button>
        )}
      </div>
    </div>
  );
}
