"use client";

import { useMemo, useRef, useState } from "react";
import { analyze } from "@/lib/analytics";
import { fmtDate, inrSigned, pnlClass } from "@/lib/format";
import { type Bucket, type Finding, buildInsightsFrom } from "@/lib/insights";
import { istDate } from "@/lib/instruments";
import { SHEET_ACCEPT } from "@/lib/read-sheet-file";
import type { Trade } from "@/lib/types";
import TradesTab from "./TradesTab";

type Period = "1m" | "3m" | "fy" | "all";
const PERIODS: [Period, string][] = [
  ["1m", "1M"],
  ["3m", "3M"],
  ["fy", "FY"],
  ["all", "All"],
];

function periodStart(p: Period): string {
  const t = istDate(new Date().toISOString());
  if (p === "all") return "";
  if (p === "fy") {
    const y = Number(t.slice(0, 4)) - (Number(t.slice(5, 7)) < 4 ? 1 : 0);
    return `${y}-04-01`;
  }
  const d = new Date(`${t}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - (p === "1m" ? 1 : 3));
  return d.toISOString().slice(0, 10);
}

const pct = (n: number) => `${Math.round(n * 100)}%`;
const pctSigned = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(Math.round(n * 100))}%`;

export default function InsightsTab({
  trades,
  demo,
  onTradeFiles,
  onFetch,
  onClear,
}: {
  trades: Trade[];
  demo: boolean;
  onTradeFiles: (files: File[]) => Promise<string>;
  onFetch?: () => Promise<{ ok: boolean; message: string }>;
  onClear: () => void;
}) {
  const [period, setPeriod] = useState<Period>("fy");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [fetching, setFetching] = useState(false);
  const [showList, setShowList] = useState(false);
  const fileIn = useRef<HTMLInputElement>(null);

  const allRts = useMemo(() => analyze(trades).roundTrips, [trades]);
  const from = periodStart(period);
  const rts = useMemo(() => allRts.filter((r) => istDate(r.exitTime) >= from), [allRts, from]);
  const ins = useMemo(() => buildInsightsFrom(rts), [rts]);
  const dates = trades.map((t) => istDate(t.time)).sort();

  const upload = async (files: File[]) => {
    try {
      setNote({ ok: true, text: await onTradeFiles(files) });
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : "Could not read that file" });
    }
  };

  return (
    <div className="stack ins">
      <div className="card roi-data">
        <input
          ref={fileIn}
          id="ins-trade-file"
          className="file-hidden"
          type="file"
          accept={SHEET_ACCEPT}
          multiple
          onChange={(e) => {
            if (e.target.files?.length) upload([...e.target.files]);
            e.target.value = "";
          }}
        />
        <div className="roi-data-item small">
          <span className={dates.length ? "pos" : "muted"}>{dates.length ? "✓" : "○"}</span>{" "}
          {dates.length ? (
            <>
              <strong>{ins.trades.toLocaleString("en-IN")} trades</strong> · {fmtDate(dates[0])} – {fmtDate(dates[dates.length - 1])}
            </>
          ) : (
            <strong>No trades yet</strong>
          )}
          <span className="muted">{demo ? " (sample)" : " · same trades as P&L"}</span>
        </div>
        <div className="roi-data-btns">
          <label className="chip chip-label" htmlFor="ins-trade-file">
            Upload tradebook
          </label>
          {onFetch && (
            <button
              className="chip"
              disabled={fetching}
              onClick={async () => {
                setFetching(true);
                const r = await onFetch();
                setFetching(false);
                setNote({ ok: r.ok, text: r.message });
              }}
            >
              {fetching ? "Fetching…" : "Fetch today from Kite"}
            </button>
          )}
          {!demo && trades.length > 0 && (
            <button className="chip" onClick={() => confirm("Remove all uploaded tradebooks from this browser?") && onClear()}>
              Clear uploads
            </button>
          )}
        </div>
        {note ? <div className={`small roi-note ${note.ok ? "pos" : "neg"}`} role="status">{note.text}</div> : null}
        <div className="muted small">
          Kite only gives today&apos;s trades. For older ones: console.zerodha.com → Reports → Tradebook → F&amp;O → dates → Download CSV.
        </div>
      </div>

      {trades.length === 0 ? (
        <div className="empty card">Upload a Console tradebook to see what works in your trading.</div>
      ) : (
        <>
          <div className="chips scroll" role="group" aria-label="Period">
            {PERIODS.map(([k, l]) => (
              <button key={k} className="chip" aria-pressed={period === k} onClick={() => setPeriod(k)}>
                {l}
              </button>
            ))}
          </div>

          {ins.trades < 5 ? (
            <div className="empty card">Only {ins.trades} closed trades in this period. Pick a longer period or upload more.</div>
          ) : (
            <>
              <div className="card ins-edge">
                <div>
                  <div className="muted small">Your edge</div>
                  <div className="ins-edge-line">
                    You win <span className={`num ${ins.edge.breakEven != null && ins.edge.winRate >= ins.edge.breakEven ? "pos" : "neg"}`}>{pct(ins.edge.winRate)}</span> of
                    trades.
                    {ins.edge.breakEven != null && (
                      <>
                        {" "}
                        You need <span className="num">{pct(ins.edge.breakEven)}</span> to break even.
                      </>
                    )}
                  </div>
                </div>
                <div>
                  <div className="ins-edge-bar" aria-hidden="true">
                    <i style={{ width: pct(ins.edge.winRate) }} />
                    {ins.edge.breakEven != null && <b style={{ left: pct(ins.edge.breakEven) }} />}
                  </div>
                  <div className="muted small">
                    Avg win <span className="num pos">{pctSigned(ins.edge.avgWinRet)}</span> · avg loss{" "}
                    <span className="num neg">{pctSigned(ins.edge.avgLossRet)}</span> of money used
                  </div>
                </div>
              </div>

              <div className="ins-three">
                <FindingCard title="Keep doing" tone="good" items={ins.keep} empty="No pattern stands out yet." />
                <FindingCard title="Costing you money" tone="bad" items={ins.stop} empty="Nothing is clearly losing money." />
                <div className="card ins-rules">
                  <h2>Rules to try</h2>
                  <div className="muted small">Replayed on your own trades</div>
                  {ins.rules.length === 0 ? (
                    <div className="muted small ins-row">None of the simple rules would have helped.</div>
                  ) : (
                    ins.rules.map((r) => (
                      <div key={r.title} className="ins-row ins-rule">
                        <div>
                          <div className="ins-t">{r.title}</div>
                          <div className="muted small">skips {r.skipped} trades</div>
                        </div>
                        <div className="num pos ins-save">{inrSigned(r.saved)}</div>
                      </div>
                    ))
                  )}
                </div>
              </div>

              <div className="ins-groups">
                {ins.groups.map((g) => (
                  <div key={g.title} className="card">
                    <h2>{g.title}</h2>
                    <Bars rows={g.rows} />
                  </div>
                ))}
              </div>
              {!ins.hasTimes && <div className="muted small">Your uploads have dates but no times, so entry time and holding time are left out.</div>}
            </>
          )}

          <button className="card ins-all" onClick={() => setShowList((s) => !s)} aria-expanded={showList}>
            <span>{showList ? "Hide trade list" : `All ${allRts.length.toLocaleString("en-IN")} trades`}</span>
            <span className="muted small">list · search · CSV</span>
          </button>
          {showList && <TradesTab trades={trades} />}
        </>
      )}
    </div>
  );
}

function FindingCard({ title, tone, items, empty }: { title: string; tone: "good" | "bad"; items: Finding[]; empty: string }) {
  return (
    <div className="card">
      <h2 className="ins-h">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke={tone === "good" ? "var(--profit)" : "var(--loss)"} strokeWidth={2.5} aria-hidden="true">
          {tone === "good" ? <path d="M5 12l5 5L20 7" /> : <path d="M6 6l12 12M18 6L6 18" />}
        </svg>
        {title}
      </h2>
      {items.length === 0 ? (
        <div className="muted small ins-row">{empty}</div>
      ) : (
        items.map((f) => (
          <div key={f.title} className="ins-row">
            <div className="ins-t">{f.title}</div>
            <div className="muted small">
              <span className={`num ${pnlClass(f.pnl)}`}>{inrSigned(f.pnl)}</span> · {pct(f.winRate)} win · {f.n} trades
            </div>
          </div>
        ))
      )}
    </div>
  );
}

function Bars({ rows }: { rows: Bucket[] }) {
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.pnl)));
  return (
    <div>
      {rows.map((r) => {
        const w = (Math.abs(r.pnl) / max) * 50;
        return (
          <div key={r.key} className="ins-bar-row" title={`${r.n} trades`}>
            <span className="ins-k">{r.key}</span>
            <span className="ins-bar" aria-hidden="true">
              <i className={r.pnl >= 0 ? "up" : "down"} style={r.pnl >= 0 ? { left: "50%", width: `${w}%` } : { right: "50%", width: `${w}%` }} />
            </span>
            <span className={`num ${pnlClass(r.pnl)} ins-v`}>{inrSigned(r.pnl)}</span>
            <span className="num muted ins-w">{pct(r.winRate)}</span>
          </div>
        );
      })}
    </div>
  );
}
