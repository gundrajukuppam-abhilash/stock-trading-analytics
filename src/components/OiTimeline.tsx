"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  type Block,
  type OiCandle,
  type Read,
  type Right,
  type SpikeKind,
  type StrikeRow,
  KIND_NAME,
  bias,
  blockStarts,
  cellRead,
  toBlocks,
} from "@/lib/option-oi";

interface Series {
  day: string;
  prevOi: number | null;
  prevClose: number | null;
  today: OiCandle[];
}

type Win = "5" | "15" | "30" | "day";
const WINS: [Win, string][] = [
  ["5", "5 min"],
  ["15", "15 min"],
  ["30", "30 min"],
  ["day", "Today"],
];
type Count = 5 | 10 | 15;
const COUNTS: Count[] = [5, 10, 15];
/** Strikes below / above ATM for each count: 5 = ATM ±2, 10 = ATM −5 to +4, 15 = ATM ±7. */
const SPAN: Record<Count, [number, number]> = { 5: [2, 2], 10: [5, 4], 15: [7, 7] };

const READ_BG: Record<Read, string> = {
  "Strong bull": "rgba(52,211,153,.42)",
  Bull: "rgba(52,211,153,.24)",
  "Strong bear": "rgba(248,113,113,.42)",
  Bear: "rgba(248,113,113,.24)",
  Volatile: "rgba(251,191,36,.26)",
  Range: "rgba(138,147,163,.2)",
};
const CE_C = "#FB923C";
const PE_C = "#60A5FA";
const SPOT_C = "#FDE047";

const lakhs = (n: number) => {
  const v = Math.abs(n) / 1e5;
  return `${n > 0 ? "+" : n < 0 ? "−" : ""}${v >= 9.5 ? v.toFixed(0) : v.toFixed(1)}`;
};
const oiL = (n: number | null | undefined) => (n == null ? "—" : (n / 1e5).toFixed(0));
const lvl = (n: number) => n.toLocaleString("en-IN", { maximumFractionDigits: 0 });

/**
 * Spike feed v2: Bias now for the chosen window, and a strike × time grid where every cell shows the
 * call and put OI change (bars) with its buildup tag, coloured by the combined read.
 */
export default function OiTimeline({
  rows,
  series,
  spot,
  niftyToken,
  loading,
  onRefresh,
}: {
  rows: StrikeRow[];
  series: Record<number, Series>;
  spot: number;
  niftyToken: number;
  loading: boolean;
  onRefresh: () => void;
}) {
  const [win, setWin] = useState<Win>("5");
  const [count, setCount] = useState<Count>(5);
  const scroller = useRef<HTMLDivElement>(null);
  const size = win === "day" ? 30 : Number(win);

  const view = useMemo(() => {
    const step = 50;
    const atm = Math.round(spot / step) * step;
    // Strikes follow spot: centred on the live ATM, so they move as Nifty moves.
    const [below, above] = SPAN[count];
    const strikes = rows
      .map((r) => r.strike)
      .filter((k) => k >= atm - below * step && k <= atm + above * step)
      .sort((a, b) => b - a);
    const byStrike = new Map(rows.map((r) => [r.strike, r]));
    const lastTime = Object.values(series).reduce((m, s) => {
      const t = s.today[s.today.length - 1]?.time;
      return t && t > m ? t : m;
    }, "");
    if (!lastTime) return null;
    const starts = blockStarts(lastTime, size);

    const sideBlocks = (q: StrikeRow["ce"], right: Right, sz: number): Block[] | null => {
      const s = q && series[q.token];
      return s ? toBlocks(right, s.today, s.prevOi, s.prevClose, sz) : null;
    };
    const grid = strikes.map((k) => {
      const r = byStrike.get(k)!;
      const side = (q: StrikeRow["ce"]) => {
        const s = q && series[q.token];
        return { start: s?.prevOi ?? null, now: s?.today[s.today.length - 1]?.oi ?? null };
      };
      return { strike: k, ce: sideBlocks(r.ce, "CE", size), pe: sideBlocks(r.pe, "PE", size), ceEnds: side(r.ce), peEnds: side(r.pe) };
    });

    const n = series[niftyToken];
    const niftyAt = starts.map((_, i) => {
      if (!n) return null;
      const inBlock = n.today.filter((c) => c.time >= starts[i] && (i + 1 >= starts.length || c.time < starts[i + 1]));
      return inBlock.length ? inBlock[inBlock.length - 1].close : null;
    });
    if (niftyAt.length) niftyAt[niftyAt.length - 1] = spot;
    const atmAt = niftyAt.map((v) => (v == null ? null : strikes.reduce((b, k) => (Math.abs(k - v) < Math.abs(b - v) ? k : b), strikes[0])));

    const colBias = starts.map((_, i) =>
      bias(grid.flatMap((g) => [
        { right: "CE" as Right, tag: g.ce?.[i]?.tag ?? null, oiChange: g.ce?.[i]?.oiChange ?? 0 },
        { right: "PE" as Right, tag: g.pe?.[i]?.tag ?? null, oiChange: g.pe?.[i]?.oiChange ?? 0 },
      ])),
    );

    // Bias now: the latest block of the window (Today = since yesterday's close).
    const nowSize = win === "day" ? 24 * 60 : Number(win);
    const items: { right: Right; tag: SpikeKind | null; oiChange: number; strike: number }[] = [];
    for (const k of strikes) {
      const r = byStrike.get(k)!;
      for (const [q, right] of [
        [r.ce, "CE"],
        [r.pe, "PE"],
      ] as const) {
        const b = sideBlocks(q, right, nowSize);
        const last = b?.[b.length - 1];
        if (last) items.push({ right, tag: last.tag, oiChange: last.oiChange, strike: k });
      }
    }
    const now = bias(items);
    const top = (right: Right) => {
      const by = new Map<SpikeKind, { oi: number; strikes: number[] }>();
      for (const it of items) {
        if (it.right !== right || !it.tag) continue;
        const e = by.get(it.tag) ?? { oi: 0, strikes: [] };
        e.oi += it.oiChange;
        e.strikes.push(it.strike);
        by.set(it.tag, e);
      }
      const best = [...by.entries()].sort((a, b) => Math.abs(b[1].oi) - Math.abs(a[1].oi))[0];
      if (!best) return null;
      const ks = best[1].strikes.sort((a, b) => a - b);
      return { tag: best[0], oi: best[1].oi, from: ks[0], to: ks[ks.length - 1] };
    };
    const nowFrom = win === "day" ? "Yesterday's close" : blockStarts(lastTime, nowSize).slice(-1)[0];
    return { strikes, step, starts, grid, niftyAt, atmAt, colBias, now, ceTop: top("CE"), peTop: top("PE"), nowFrom, lastTime };
  }, [rows, series, spot, niftyToken, size, win, count]);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = el.scrollWidth;
  }, [view?.starts.length, size]);

  if (!view) return null;
  const { now, ceTop, peTop } = view;
  const tone = now.label === "Bullish" ? "pos" : now.label === "Bearish" ? "neg" : "muted";
  const sideText = (t: typeof ceTop, name: string) =>
    t ? `${name} ${KIND_NAME[t.tag].toLowerCase()} ${lakhs(t.oi)} L at ${t.from === t.to ? lvl(t.from) : `${lvl(t.from)}–${lvl(t.to)}`}` : null;
  const summary = [sideText(ceTop, "Calls:"), sideText(peTop, "Puts:")].filter(Boolean).join(" · ");

  return (
    <section className="card stack" style={{ gap: 14 }}>
      <div className="card-head" style={{ flexWrap: "wrap", gap: 8 }}>
        <h3 style={{ margin: 0, fontSize: 16 }}>OI through the day</h3>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <div className="seg" role="tablist" aria-label="Window">
            {WINS.map(([w, label]) => (
              <button key={w} role="tab" aria-selected={win === w} onClick={() => setWin(w)}>
                {label}
              </button>
            ))}
          </div>
          <div className="seg" role="tablist" aria-label="Strikes">
            {COUNTS.map((c) => (
              <button key={c} role="tab" aria-selected={count === c} onClick={() => setCount(c)}>
                {c}
              </button>
            ))}
          </div>
          <button className="btn btn-sm" onClick={onRefresh} disabled={loading}>
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      <div className={`oit-bias ${tone}`}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 12, flexWrap: "wrap" }}>
          <span className="small muted" style={{ fontWeight: 600, letterSpacing: ".06em", textTransform: "uppercase" }}>
            Bias now
          </span>
          <b className={tone} style={{ fontSize: 22 }}>
            {now.label}
          </b>
          {now.label !== "Neutral" && <span className={`pill ${tone}`}>Favours {now.label === "Bullish" ? "CE" : "PE"}</span>}
          <span className="small muted" style={{ marginLeft: "auto" }}>
            {view.nowFrom} → {view.lastTime}
          </span>
        </div>
        <div className="oit-meter" aria-hidden>
          <i style={{ width: `${now.pct}%` }} />
        </div>
        <div className="small" style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
          <span className="pos">CE side {lakhs(now.ceSide).replace("+", "")} L</span>
          <span className="neg">PE side {lakhs(now.peSide).replace("+", "")} L</span>
        </div>
        {summary && <div className="small">{summary}</div>}
      </div>

      <div className="small muted">
        Each cell, in lakh: <span style={{ color: CE_C }}>CE OI</span> and <span style={{ color: PE_C }}>PE OI</span> at the end of the block, with the
        change in the block and its tag. Colour = the read. White box = ATM. <span style={{ color: SPOT_C }}>Dotted line</span> = where Nifty was.
        Start = yesterday&apos;s close OI; Now = latest OI and net change since Start.
      </div>
      <div className="oit-legend small muted">
        {(Object.keys(READ_BG) as Read[]).map((r) => (
          <span key={r}>
            <i style={{ background: READ_BG[r] }} />
            {r}
          </span>
        ))}
      </div>

      <div className="oit-scroll" ref={scroller}>
        <div className="oit-grid" style={{ gridTemplateColumns: `var(--oit-k) var(--oit-s) repeat(${view.starts.length}, var(--oit-w)) var(--oit-n)` }}>
          <div className="oit-top oit-k muted">
            <span>Time</span>
            <span>Nifty</span>
            <span>Bias</span>
          </div>
          <div className="oit-top oit-fix oit-start">
            <b>Start</b>
            <span className="muted">Yday close</span>
            <span className="muted">OI</span>
          </div>
          {view.starts.map((t, i) => {
            const b = view.colBias[i];
            const v = view.niftyAt[i];
            return (
              <div key={t} className="oit-top">
                <span className="muted">{t}</span>
                <span style={{ fontWeight: 600 }}>{v == null ? "—" : lvl(v)}</span>
                <span className={`oit-b ${b.label === "Bullish" ? "bull" : b.label === "Bearish" ? "bear" : ""}`}>
                  {b.label === "Bullish" ? "Bull" : b.label === "Bearish" ? "Bear" : "Mix"}
                </span>
              </div>
            );
          })}
          <div className="oit-top oit-fix oit-now">
            <b>Now</b>
            <span className="muted">{view.lastTime}</span>
            <span className="muted">net vs start</span>
          </div>
          {view.grid.map((g) => (
            <Row key={g.strike} g={g} atmAt={view.atmAt} niftyAt={view.niftyAt} spot={spot} step={view.step} n={view.starts.length} />
          ))}
        </div>
      </div>

      <div className="oit-terms small">
        <div>
          <b>LB long buildup</b>
          <span className="muted">OI ↑ premium ↑</span>
          <span>CE bullish · PE bearish</span>
        </div>
        <div>
          <b>SB short buildup</b>
          <span className="muted">OI ↑ premium ↓</span>
          <span>CE bearish · PE bullish</span>
        </div>
        <div>
          <b>SC short covering</b>
          <span className="muted">OI ↓ premium ↑</span>
          <span>CE bullish · PE bearish</span>
        </div>
        <div>
          <b>LU long unwinding</b>
          <span className="muted">OI ↓ premium ↓</span>
          <span>CE bearish · PE bullish</span>
        </div>
      </div>

      <style>{`
        .oit-bias { border: 1px solid var(--border); border-radius: 12px; padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; }
        .oit-bias.pos { border-color: color-mix(in srgb, var(--profit) 45%, transparent); background: color-mix(in srgb, var(--profit) 7%, transparent); }
        .oit-bias.neg { border-color: color-mix(in srgb, var(--loss) 45%, transparent); background: color-mix(in srgb, var(--loss) 7%, transparent); }
        .oit-bias .pill.pos, .oit-bias b.pos { color: var(--profit); } .oit-bias .pill.neg, .oit-bias b.neg { color: var(--loss); }
        .oit-meter { height: 8px; border-radius: 4px; background: var(--loss); overflow: hidden; opacity: .9; }
        .oit-meter i { display: block; height: 100%; background: var(--profit); }
        .oit-legend { display: flex; flex-wrap: wrap; gap: 6px 14px; }
        .oit-legend span { display: flex; align-items: center; gap: 5px; }
        .oit-legend i { width: 10px; height: 10px; border-radius: 2px; display: inline-block; }
        .oit-scroll { overflow: auto; max-height: 470px; --oit-k: 58px; --oit-s: 52px; --oit-w: 76px; --oit-n: 76px; }
        .oit-grid { display: grid; gap: 3px; font-variant-numeric: tabular-nums; font-size: 10px; width: max-content; }
        .oit-k { position: sticky; left: 0; background: var(--surface); z-index: 2; font-size: 11px; display: flex; flex-direction: column; justify-content: center; gap: 2px; line-height: 13px; }
        .oit-top { position: sticky; top: 0; z-index: 3; background: var(--surface); display: flex; flex-direction: column; gap: 2px; text-align: center; line-height: 15px; padding: 2px 0 4px; }
        .oit-top.oit-k { z-index: 5; text-align: left; }
        .oit-fix { background: var(--surface-2); box-shadow: 0 0 0 1px var(--border); border-radius: 6px; }
        .oit-start { position: sticky; left: calc(var(--oit-k) + 3px); z-index: 2; }
        .oit-now { position: sticky; right: 0; z-index: 2; }
        .oit-top.oit-start, .oit-top.oit-now { z-index: 4; }
        .oit-b { font-weight: 700; border-radius: 4px; padding: 1px 0; background: var(--surface-2); color: var(--text-2); }
        .oit-b.bull { background: #34D399; color: #0A0C10; } .oit-b.bear { background: #F87171; color: #0A0C10; }
        .oit-c { position: relative; border-radius: 5px; border: 1px solid var(--border); padding: 4px; display: flex; flex-direction: column; justify-content: center; gap: 2px; line-height: 13px; white-space: nowrap; }
        .oit-c.atm { border: 1.5px solid var(--text); }
        .oit-c.oit-fix { border: none; }
        .oit-c.oit-start, .oit-c.oit-now { position: sticky; }
        .oit-k { box-shadow: 3px 0 0 var(--surface); }
        .oit-start { box-shadow: 0 0 0 1px var(--border), 4px 0 0 1px var(--surface); }
        .oit-now { box-shadow: 0 0 0 1px var(--border), -4px 0 0 1px var(--surface); }
        .oit-l { display: flex; justify-content: space-between; gap: 3px; }
        .oit-l > span:first-child { font-weight: 600; }
        .oit-l small { font-size: 8px; font-weight: 700; margin-left: 2px; }
        .oit-spot { position: absolute; left: -3px; right: -3px; top: 50%; margin-top: -1px; border-top: 2px dashed ${SPOT_C}; pointer-events: none; }
        .oit-legend-spot { color: ${SPOT_C}; font-size: 9px; line-height: 11px; }
        .oit-terms { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; }
        .oit-terms div { display: flex; flex-direction: column; gap: 2px; background: var(--surface-2); border-radius: 10px; padding: 10px; }
        @media (max-width: 640px) {
          .oit-scroll { max-height: 440px; --oit-k: 46px; --oit-s: 46px; --oit-w: 70px; --oit-n: 70px; }
        }
      `}</style>
    </section>
  );
}

type Ends = { start: number | null; now: number | null };

function Row({
  g,
  atmAt,
  niftyAt,
  spot,
  step,
  n,
}: {
  g: { strike: number; ce: Block[] | null; pe: Block[] | null; ceEnds: Ends; peEnds: Ends };
  atmAt: (number | null)[];
  niftyAt: (number | null)[];
  spot: number;
  step: number;
  n: number;
}) {
  // The dotted spot line runs through the strike nearest spot, at its true level: through the middle when spot is on
  // the strike, up to half a row above or below it as spot moves toward the next strike.
  const near = (v: number | null) => v != null && Math.abs(v - g.strike) <= step / 2 && !(v - g.strike === step / 2 && v > g.strike);
  const at = (v: number | null) => ({ top: `${50 - ((v ?? g.strike) - g.strike) / step * 100}%` });
  return (
    <>
      <div className="oit-k" style={{ position: "sticky" }}>
        {near(spot) && (
          <>
            <i className="oit-spot" style={at(spot)} />
            <span className="oit-legend-spot">Spot {lvl(spot)}</span>
          </>
        )}
        <b style={{ color: "var(--text)" }}>{g.strike}</b>
        <span style={{ color: CE_C }}>CE</span>
        <span style={{ color: PE_C }}>PE</span>
      </div>
      <div className="oit-c oit-fix oit-start">
        <div className="oit-l" style={{ justifyContent: "flex-end" }}>
          <span style={{ color: CE_C }}>{oiL(g.ceEnds.start)}</span>
        </div>
        <div className="oit-l" style={{ justifyContent: "flex-end" }}>
          <span style={{ color: PE_C }}>{oiL(g.peEnds.start)}</span>
        </div>
      </div>
      {Array.from({ length: n }, (_, i) => {
        const c = g.ce?.[i];
        const p = g.pe?.[i];
        const read = cellRead(c?.tag ?? null, p?.tag ?? null);
        return (
          <div
            key={i}
            className={`oit-c${atmAt[i] === g.strike ? " atm" : ""}`}
            style={{ background: read ? READ_BG[read] : "transparent" }}
            title={`${g.strike} ${read ?? ""}\nCE ${c ? `${lakhs(c.oiChange)} L ${c.tag ? KIND_NAME[c.tag] : ""}` : "—"}\nPE ${p ? `${lakhs(p.oiChange)} L ${p.tag ? KIND_NAME[p.tag] : ""}` : "—"}`}
          >
            {near(niftyAt[i]) && <i className="oit-spot" style={at(niftyAt[i])} />}
            <Line b={c} color={CE_C} tagColor="#FDBA74" />
            <Line b={p} color={PE_C} tagColor="#93C5FD" />
          </div>
        );
      })}
      <div className="oit-c oit-fix oit-now">
        {near(spot) && <i className="oit-spot" style={at(spot)} />}
        <Net e={g.ceEnds} color={CE_C} />
        <Net e={g.peEnds} color={PE_C} />
      </div>
    </>
  );
}

function Line({ b, color, tagColor }: { b: Block | undefined; color: string; tagColor: string }) {
  return (
    <div className="oit-l">
      <span style={{ color }}>{oiL(b?.oi)}</span>
      <span>
        {b ? lakhs(b.oiChange) : ""}
        {b?.tag && <small style={{ color: tagColor }}>{b.tag}</small>}
      </span>
    </div>
  );
}

function Net({ e, color }: { e: Ends; color: string }) {
  const d = e.start != null && e.now != null ? e.now - e.start : null;
  const tone = d == null ? "" : d >= 1e5 ? "var(--profit)" : d <= -1e5 ? "var(--loss)" : "var(--text-2)";
  return (
    <div className="oit-l">
      <span style={{ color }}>{oiL(e.now)}</span>
      <span style={{ color: tone, fontWeight: 600 }}>{d == null ? "" : lakhs(d)}</span>
    </div>
  );
}
