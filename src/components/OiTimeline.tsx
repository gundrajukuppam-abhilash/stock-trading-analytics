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
/** Strikes each side of ATM in the grid. */
const REACH = 2;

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

const lakhs = (n: number) => {
  const v = Math.abs(n) / 1e5;
  return `${n > 0 ? "+" : n < 0 ? "−" : ""}${v >= 9.5 ? v.toFixed(0) : v.toFixed(1)}`;
};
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
  const [win, setWin] = useState<Win>("15");
  const scroller = useRef<HTMLDivElement>(null);
  const size = win === "day" ? 30 : Number(win);

  const view = useMemo(() => {
    const step = 50;
    const atm = Math.round(spot / step) * step;
    const strikes = rows
      .map((r) => r.strike)
      .filter((k) => Math.abs(k - atm) <= REACH * step)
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
      return { strike: k, ce: sideBlocks(r.ce, "CE", size), pe: sideBlocks(r.pe, "PE", size) };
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
    // Bar scale: a half-cell is the 90th-percentile change, so a few big moves don't flatten the rest.
    const moves = grid.flatMap((g) => [...(g.ce ?? []), ...(g.pe ?? [])].map((b) => Math.abs(b.oiChange))).sort((a, b) => a - b);
    const scale = Math.max(5e5, moves[Math.floor(moves.length * 0.9)] ?? 0);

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
    return { strikes, starts, grid, niftyAt, atmAt, colBias, scale, now, ceTop: top("CE"), peTop: top("PE"), nowFrom, lastTime };
  }, [rows, series, spot, niftyToken, size, win]);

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
      <div className="card-head">
        <h3 style={{ margin: 0, fontSize: 16 }}>OI through the day</h3>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <div className="seg" role="tablist" aria-label="Window">
            {WINS.map(([w, label]) => (
              <button key={w} role="tab" aria-selected={win === w} onClick={() => setWin(w)}>
                {label}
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
        Each cell: <span style={{ color: CE_C }}>left bar CE</span>, <span style={{ color: PE_C }}>right bar PE</span>. Up = OI added, down = removed (lakh), with
        its tag. Colour = the read. White box = ATM.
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
        <div className="oit-grid" style={{ gridTemplateColumns: `var(--oit-k) repeat(${view.starts.length}, var(--oit-w))` }}>
          <span className="oit-k muted">Time</span>
          {view.starts.map((t) => (
            <span key={t} className="oit-h muted">
              {t}
            </span>
          ))}
          <span className="oit-k muted">Nifty</span>
          {view.niftyAt.map((v, i) => (
            <span key={i} className="oit-h" style={{ fontWeight: 600 }}>
              {v == null ? "—" : lvl(v)}
            </span>
          ))}
          <span className="oit-k muted">Bias</span>
          {view.colBias.map((b, i) => (
            <span key={i} className={`oit-b ${b.label === "Bullish" ? "bull" : b.label === "Bearish" ? "bear" : ""}`}>
              {b.label === "Bullish" ? "Bull" : b.label === "Bearish" ? "Bear" : "Mix"}
            </span>
          ))}
          {view.grid.map((g) => (
            <Row key={g.strike} g={g} atmAt={view.atmAt} scale={view.scale} n={view.starts.length} />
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
        .oit-scroll { overflow-x: auto; --oit-k: 52px; --oit-w: minmax(62px, 1fr); --oit-h: 50px; }
        .oit-grid { display: grid; gap: 2px; font-variant-numeric: tabular-nums; font-size: 10px; min-width: max-content; }
        .oit-k { position: sticky; left: 0; background: var(--surface); z-index: 1; align-self: center; font-size: 11px; }
        .oit-h { text-align: center; }
        .oit-b { text-align: center; font-weight: 700; border-radius: 4px; padding: 2px 0; background: var(--surface-2); color: var(--text-2); }
        .oit-b.bull { background: #34D399; color: #0A0C10; } .oit-b.bear { background: #F87171; color: #0A0C10; }
        .oit-c { position: relative; display: flex; height: var(--oit-h); border-radius: 4px; border: 1px solid var(--border); box-sizing: border-box; overflow: hidden; }
        .oit-c.atm { border: 1.5px solid var(--text); }
        .oit-c > em { position: absolute; left: 2px; right: 2px; top: 50%; height: 1px; background: var(--border-strong, #3A4150); }
        .oit-half { position: relative; flex: 1; }
        .oit-half i { position: absolute; left: 50%; transform: translateX(-50%); width: 7px; border-radius: 1px; }
        .oit-half b, .oit-half small { position: absolute; left: 0; right: 0; text-align: center; font-size: 9px; line-height: 11px; }
        .oit-half small { color: var(--text-2); }
        .oit-terms { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; }
        .oit-terms div { display: flex; flex-direction: column; gap: 2px; background: var(--surface-2); border-radius: 10px; padding: 10px; }
        @media (max-width: 640px) {
          .oit-scroll { --oit-k: 40px; --oit-w: 34px; --oit-h: 34px; }
          .oit-half b, .oit-half small { display: none; }
          .oit-half i { width: 5px; }
        }
      `}</style>
    </section>
  );
}

function Row({
  g,
  atmAt,
  scale,
  n,
}: {
  g: { strike: number; ce: Block[] | null; pe: Block[] | null };
  atmAt: (number | null)[];
  scale: number;
  n: number;
}) {
  return (
    <>
      <span className="oit-k" style={{ fontWeight: 500 }}>
        {g.strike}
      </span>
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
            <em />
            <Half b={c} color={CE_C} tagColor="#FDBA74" scale={scale} />
            <Half b={p} color={PE_C} tagColor="#93C5FD" scale={scale} />
          </div>
        );
      })}
    </>
  );
}

function Half({ b, color, tagColor, scale }: { b: Block | undefined; color: string; tagColor: string; scale: number }) {
  if (!b) return <div className="oit-half" />;
  const h = Math.max(2, Math.min(50, (Math.abs(b.oiChange) / scale) * 50));
  const up = b.oiChange >= 0;
  return (
    <div className="oit-half">
      <i style={{ background: color, height: `calc(${h}% - 2px)`, ...(up ? { bottom: "50%" } : { top: "50%" }), opacity: b.tag ? 1 : 0.35 }} />
      {b.tag && (
        <b style={{ color: tagColor, ...(up ? { bottom: 2 } : { top: 2 }) }}>{b.tag}</b>
      )}
      <small style={up ? { top: 2 } : { bottom: 2 }}>{lakhs(b.oiChange)}</small>
    </div>
  );
}
