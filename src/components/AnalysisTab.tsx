"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { analyze, type GroupStat } from "@/lib/analytics";
import { fmtDate, fmtMonth, inr, inrSigned, pct, pnlClass } from "@/lib/format";
import { istDate } from "@/lib/instruments";
import { SHEET_ACCEPT, readSheetFile } from "@/lib/read-sheet-file";
import type { KiteMargins } from "@/lib/kite";
import { type CapitalMove, type FoObligation, loadDaily, mergeObligations, saveDaily, type LedgerBalance, type NettedMove, type Position, settlementRows, capitalFlow, ledgerCapitalFlow, mergeBalances, mergeMoves, netCapitalMoves, openLegs, parseFundsStatement, peakUsedBetween, roiOf, roiReport } from "@/lib/roi";
import type { RoundTrip, Trade } from "@/lib/types";
import { CapitalChart, GroupBars, RoiCurve, RoiDrawdown } from "./charts";
import { useTraderSettings } from "./CallPlanCard";
import { type Period, PeriodPicker, todayIst, usePeriod } from "./PeriodPicker";

const pct1 = (n: number | null | undefined) => (n == null ? "—" : `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(n * 100).toFixed(1)}%`);
const pct0 = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(Math.round(n * 100))}%`;
const cls = (n: number | null | undefined) => (n == null ? "" : pnlClass(n));

interface CapitalSetting {
  amount: number;
  source: "zerodha" | "manual" | "default";
  at: string;
}

/** Everything in the trading account: free funds plus margin in use. */
const zerodhaCapital = (m: KiteMargins | null) => (m?.equity ? Math.round(m.equity.net + (m.equity.utilised?.debits ?? 0)) : null);

function useStored<T>(key: string, initial: T): [T, (v: T) => void] {
  const [v, setV] = useState<T>(initial);
  useEffect(() => {
    try {
      const raw = localStorage.getItem(key);
      if (raw) setV(JSON.parse(raw));
    } catch {
      /* keep initial */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const save = (x: T) => {
    setV(x);
    try {
      localStorage.setItem(key, JSON.stringify(x));
    } catch {
      /* private mode */
    }
  };
  return [v, save];
}

export default function AnalysisTab({
  trades,
  userId,
  demo,
  margins,
  onTradeFiles,
  onFetch,
  onClear,
}: {
  trades: Trade[];
  userId: string;
  demo: boolean;
  margins: KiteMargins | null;
  onTradeFiles: (files: File[]) => Promise<string>;
  onFetch?: () => Promise<{ ok: boolean; message: string }>;
  onClear: () => void;
}) {
  const [range, setPeriod, setRange, setBoth] = usePeriod();
  // A tapped Monthly ROI tile filters the page; `prev` is the period to go back to.
  const [monthSel, setMonthSel] = useState<{ month: string; prev: { period: Period; from: string; to: string } } | null>(null);
  const [trader] = useTraderSettings();
  const [stored, setStored] = useStored<CapitalSetting | null>(`tl_roi_capital:${userId}`, null);
  const [moves, setMoves] = useStored<CapitalMove[]>(`tl_capital_moves:${userId}`, []);
  const [balances, setBalances] = useStored<LedgerBalance[]>(`tl_ledger_cash:${userId}`, []);
  const [nifty, setNifty] = useState<{ date: string; close: number }[]>([]);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [fetching, setFetching] = useState(false);
  const wantFetch = useRef(false);

  useEffect(() => {
    fetch("/api/nifty/history")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => j?.bars && setNifty(j.bars.map((b: { date: string; close: number }) => ({ date: b.date, close: b.close }))))
      .catch(() => {});
  }, []);

  // Capital: what the trader saved, else Zerodha's funds, else the trade-settings capital.
  const zc = zerodhaCapital(margins);
  const capital: CapitalSetting = stored ?? (zc ? { amount: zc, source: "zerodha", at: "" } : { amount: trader.capital, source: "default", at: "" });

  // "Fetch" reloads the Zerodha overview; take the new funds once they arrive.
  useEffect(() => {
    if (wantFetch.current && zc) {
      wantFetch.current = false;
      setStored({ amount: zc, source: "zerodha", at: new Date().toISOString() });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [margins]);

  const fetchFromZerodha = async () => {
    setFetching(true);
    try {
      if (onFetch) {
        wantFetch.current = true;
        const r = await onFetch();
        if (!r.ok) {
          wantFetch.current = false;
          setNote({ ok: false, text: r.message });
        } else setNote({ ok: true, text: "Capital fetched from Zerodha." });
      } else if (zc) setStored({ amount: zc, source: "zerodha", at: new Date().toISOString() });
    } finally {
      setFetching(false);
    }
  };

  // The funds statement's daily F&O obligations carry Zerodha's actual charges.
  const [obligations, setObligations] = useState<FoObligation[]>([]);
  const [equity, setEquity] = useState<FoObligation[]>([]);
  useEffect(() => {
    setObligations(loadDaily("fo", userId));
    setEquity(loadDaily("eq", userId));
  }, [userId]);
  const foMap = useMemo(() => (obligations.length ? new Map(obligations.map((x) => [x.date, x.amount])) : undefined), [obligations]);
  const matched = useMemo(() => analyze(trades, undefined, foMap), [trades, foMap]);
  const allRts = matched.roundTrips;
  const allLegs = useMemo(() => [...matched.roundTrips, ...openLegs(matched.openLots)], [matched]);
  const { from, to } = range;
  const today0 = todayIst();
  const rts = useMemo(() => allRts.filter((r) => istDate(r.exitTime) >= from && istDate(r.exitTime) <= to), [allRts, from, to]);
  const report = useMemo(() => roiReport(rts, nifty, from || undefined, { allLegs, periodEnd: to }), [rts, nifty, from, to, allLegs]);
  // With a month tapped, the tiles keep showing every month of the period it was tapped from.
  const tileReport = useMemo(() => {
    if (!monthSel) return report;
    const { from: a, to: b } = monthSel.prev;
    const base = allRts.filter((r) => istDate(r.exitTime) >= a && istDate(r.exitTime) <= b);
    return roiReport(base, nifty, a || undefined, { allLegs, periodEnd: b });
  }, [monthSel, report, allRts, nifty, allLegs]);
  const monthRange = (m: string): [string, string] => {
    const [y, mo] = m.split("-").map(Number);
    const end = new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
    return [`${m}-01`, end < today0 ? end : today0];
  };
  // Picking another period by hand drops the month selection.
  useEffect(() => {
    if (!monthSel) return;
    const [a, b] = monthRange(monthSel.month);
    if (range.period !== "custom" || range.from !== a || range.to !== b) setMonthSel(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range.period, range.from, range.to]);
  const top = useRef<HTMLDivElement>(null);
  const tapMonth = (m: string) => {
    if (monthSel?.month === m) {
      const p = monthSel.prev;
      setMonthSel(null);
      setBoth(p.period, p.period === "custom" ? [p.from, p.to] : monthRange(m));
    } else {
      const prev = monthSel?.prev ?? { period: range.period, from: range.from, to: range.to };
      setMonthSel({ month: m, prev });
      setBoth("custom", monthRange(m));
    }
    top.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const legacy = useMemo(() => analyze(trades, (r: RoundTrip) => istDate(r.exitTime) >= from && istDate(r.exitTime) <= to, foMap), [trades, from, to, foMap]);

  const positionsAll = useMemo(() => roiReport(allRts, [], undefined, { allLegs }).positions, [allRts, allLegs]);
  const windowRoi = (a: string, b: string) => {
    const w = roiOf(positionsAll.filter((p) => istDate(p.exitTime) >= a && istDate(p.exitTime) <= b));
    const used = peakUsedBetween(allLegs, a, b);
    return { ...w, used, roi: used > 0 && w.trades ? w.net / used : null };
  };
  // Side cards follow the selected period: the same length of time just before it, and the
  // latest day in it that had closed trades (the best day for "All").
  const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
  const prev = useMemo(() => {
    if (!from) return null;
    // Month/week/FY: the whole previous one. Today: yesterday. Custom: the same number of days before.
    const pTo = addDays(from, -1);
    const days = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400e3) + 1;
    const pFrom =
      range.period === "month"
        ? pTo.slice(0, 8) + "01"
        : range.period === "fy"
          ? `${Number(from.slice(0, 4)) - 1}-04-01`
          : range.period === "week"
            ? addDays(from, -7)
            : addDays(pTo, -(days - 1));
    return { from: pFrom, to: pTo, w: windowRoi(pFrom, pTo) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, to, range.period, positionsAll, allLegs]);
  const dayPick = useMemo(() => {
    const byDay = new Map<string, number>();
    for (const p of report.positions) byDay.set(istDate(p.exitTime), (byDay.get(istDate(p.exitTime)) ?? 0) + p.netPnl);
    const days = [...byDay.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    if (!days.length) return null;
    const d = from ? days[days.length - 1][0] : days.reduce((b, x) => (x[1] > b[1] ? x : b))[0];
    return { date: d, w: windowRoi(d, d) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report.positions, from, positionsAll, allLegs]);

  const dailyPnl = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of allRts) m.set(istDate(r.exitTime), (m.get(istDate(r.exitTime)) ?? 0) + r.netPnl);
    return [...m.entries()].map(([date, pnl]) => ({ date, pnl }));
  }, [allRts]);
  const flowFrom = from || [...moves.map((m) => m.date), ...dailyPnl.map((d) => d.date)].sort()[0] || today0;
  // Capital is known today; walk back through deposits, withdrawals and P&L to the period's end.
  const flow = useMemo(() => {
    // With a ledger: its own daily cash balance (margin blocked added back). Pledges are shown apart.
    if (balances.length) return ledgerCapitalFlow({ balances, capitalToday: capital.amount, today: today0, moves, dailyPnl, from: flowFrom, to, obligations, equity });
    const all = capitalFlow(capital.amount, moves, dailyPnl, flowFrom, today0);
    const atEnd = [...all.series].reverse().find((x) => x.date <= to)?.capital ?? all.start;
    return capitalFlow(atEnd, moves, dailyPnl, flowFrom, to);
  }, [capital.amount, moves, dailyPnl, flowFrom, to, today0, balances, obligations, equity]);
  /** The account's capital during the period: its highest level then (not today's). */
  const periodCapital = Math.max(...flow.series.filter((x) => x.date >= (from || flowFrom)).map((x) => x.capital), flow.now);

  const tradeDates = trades.map((t) => istDate(t.time)).sort();
  const moveDates = moves.map((m) => m.date).sort();

  const handleFunds = async (files: File[]) => {
    let added: CapitalMove[] = [];
    let bals: LedgerBalance[] = [];
    let fo: FoObligation[] = [];
    let eq: FoObligation[] = [];
    let skipped = 0;
    for (const f of files) {
      const r = parseFundsStatement(await readSheetFile(f));
      added = added.concat(r.moves);
      bals = mergeBalances(bals, r.balances);
      fo = mergeObligations(fo, r.obligations);
      eq = mergeObligations(eq, r.equity);
      skipped += r.skipped;
    }
    if (bals.length) setBalances(mergeBalances(balances, bals));
    // Saved even when every deposit/withdrawal is already here (a repeat upload).
    if (fo.length) {
      const all = mergeObligations(obligations, fo);
      saveDaily("fo", userId, all);
      setObligations(all);
    }
    if (eq.length) {
      const all = mergeObligations(equity, eq);
      saveDaily("eq", userId, all);
      setEquity(all);
    }
    if (added.length === 0) throw new Error("Upload failed: no deposits or withdrawals found. Use Console → Funds → Statement → Download CSV or XLSX.");
    const merged = mergeMoves(moves, added);
    setMoves(merged);
    const n = merged.length - moves.length;
    const charges = fo.length ? ` Zerodha's actual F&O charges read for ${fo.length} day${fo.length === 1 ? "" : "s"}.` : "";
    return `Uploaded ✓ ${n} new addition${n === 1 ? "" : "s"}/withdrawal${n === 1 ? "" : "s"} added${added.length > n ? ` (${added.length - n} already here)` : ""}${skipped ? `, ${skipped} rows skipped` : ""}.${charges}`;
  };

  const run = async (fn: () => Promise<string>) => {
    try {
      setNote({ ok: true, text: await fn() });
    } catch (e) {
      setNote({ ok: false, text: e instanceof Error ? e.message : "Could not read that file" });
    }
  };

  const periodLabel = range.label;
  const usedShare = periodCapital > 0 ? report.used / periodCapital : 0;
  const s = legacy.summary;

  return (
    <div className="stack roi" ref={top}>
      <div className="roi-head">
        <PeriodPicker range={range} onPick={setPeriod} onRange={setRange} />
      </div>
      {monthSel && (
        <div className="roi-month-banner">
          <span>
            Showing <strong>{fmtMonth(monthSel.month)}</strong>
          </span>
          <button className="chip" onClick={() => tapMonth(monthSel.month)}>
            ✕ Back to {monthSel.prev.period === "custom" ? `${fmtDate(monthSel.prev.from)} – ${fmtDate(monthSel.prev.to)}` : PERIOD_NAME[monthSel.prev.period]}
          </button>
        </div>
      )}

      <DataBar
        demo={demo}
        trades={trades.length}
        tradeRange={tradeDates.length ? [tradeDates[0], tradeDates[tradeDates.length - 1]] : null}
        fundsRange={moveDates.length ? [moveDates[0], moveDates[moveDates.length - 1]] : null}
        chargesFrom={obligations.length ? "statement" : balances.length || moves.length ? "stale" : "estimate"}
        note={note}
        fetching={fetching}
        onTrades={(f) => run(() => onTradeFiles(f))}
        onFunds={(f) => run(() => handleFunds(f))}
        onFetch={
          onFetch
            ? async () => {
                setFetching(true);
                const r = await onFetch();
                setFetching(false);
                setNote({ ok: r.ok, text: r.message });
              }
            : undefined
        }
        onClear={() => {
          if (confirm("Remove all uploaded tradebooks and funds statements from this browser?")) {
            onClear();
            setMoves([]);
            setBalances([]);
            saveDaily("fo", userId, []);
            saveDaily("eq", userId, []);
            setObligations([]);
            setEquity([]);
          }
        }}
      />

      {trades.length === 0 ? (
        <div className="empty card">Upload a Console tradebook to see your ROI.</div>
      ) : (
        <>
          <div className="roi-top">
            <section className="card roi-hero">
              <div className="roi-hero-head">
                <span className="muted small">
                  ROI on used capital · {periodLabel}
                  {report.firstDate && range.period !== "custom" ? ` (${fmtDate(report.firstDate)} – ${fmtDate(report.lastDate)})` : ""}
                </span>
                <CapitalControl capital={capital} canFetch={!demo && (!!onFetch || !!zc)} fetching={fetching} onSave={(amount) => setStored({ amount, source: "manual", at: new Date().toISOString() })} onFetch={fetchFromZerodha} />
              </div>
              {report.trades === 0 ? (
                <div className="empty">No closed trades in this period.</div>
              ) : (
                <>
                  <div className="roi-big-row">
                    <span className={`big-num roi-big ${cls(report.roi)}`}>{pct1(report.roi)}</span>
                    <span className="num muted roi-net">{inrSigned(report.net)} net</span>
                  </div>
                  <div>
                    <div className="roi-used-line small">
                      <span>
                        <strong className="num">{inr(report.used)}</strong> used of {inr(periodCapital)}
                        {balances.length ? " cash" : ""}
                        {range.period !== "all" && Math.abs(periodCapital - capital.amount) > 1 ? " (then)" : ""}
                        {usedShare > 1 && "pledged" in flow && flow.pledged ? " · more than cash, backed by pledged holdings" : ""}
                      </span>
                      <span className="num">{Math.round(usedShare * 100)}%</span>
                    </div>
                    <div className="roi-bar">
                      <i style={{ width: `${Math.min(100, usedShare * 100)}%` }} />
                    </div>
                    <div className="muted small" style={{ marginTop: 6 }}>
                      Used = the most money tied up in trades at one time: premium for bought options, broker margin for spreads (about ₹44k a lot) and sold options (about 7% of value)
                    </div>
                  </div>
                  <div className="roi-mini">
                    <Mini label="On total capital" value={pct1(periodCapital ? report.net / periodCapital : null)} cls={cls(report.net)} />
                    <Mini label="Nifty same period" value={pct1(report.niftyReturn)} cls={cls(report.niftyReturn)} />
                    <Mini label="Charges took" value={report.used ? `${((report.charges / report.used) * 100).toFixed(1)}%` : "—"} sub={inr(report.charges)} />
                  </div>
                </>
              )}
            </section>
            <div className="roi-side">
              {prev ? <Side label={`${PREV_LABEL[range.period] ?? "Previous period"} · ${fmtRange(prev.from, prev.to)}`} w={prev.w} /> : null}
              {dayPick ? (
                <Side label={`${from ? "Latest day" : "Best day"} · ${fmtDate(dayPick.date)}`} w={dayPick.w} />
              ) : (
                <Side label="Latest day" w={roiOf([])} />
              )}
            </div>
          </div>

          {report.trades > 0 && (
            <>
              <div className="tiles roi-kpis">
                <Tile label="Avg return per trade" value={pct1(report.avgRet)} cls={cls(report.avgRet)} sub="on money each trade used" />
                <Tile
                  label="Avg win / avg loss"
                  value={`${pct0(report.avgWinRet)} / ${pct0(report.avgLossRet)}`}
                  sub={report.avgLossRet ? `win is ${(report.avgWinRet / -report.avgLossRet).toFixed(1)}× the loss` : undefined}
                />
                <Tile label="Win rate" value={pct(report.winRate)} sub={`${report.positions.filter((p) => p.netPnl > 0).length} of ${report.trades} trades`} />
                <Tile label="Worst drawdown" value={pct1(report.maxDrawdown)} cls={report.maxDrawdown < 0 ? "neg" : ""} sub="of used capital" />
              </div>

              <section className="card">
                <div className="card-head">
                  <h2>ROI over time</h2>
                  <div className="legend">
                    <span>
                      <i style={{ background: "var(--series-1)" }} />
                      Your ROI
                    </span>
                    <span>
                      <i style={{ background: "var(--series-2)" }} />
                      Nifty
                    </span>
                  </div>
                </div>
                <RoiCurve data={report.curve} />
                <div className="muted small" style={{ margin: "6px 0 0 56px" }}>
                  Drawdown from best ROI
                </div>
                <RoiDrawdown data={report.curve} />
              </section>
            </>
          )}

          <CapitalMoves
            flow={flow}
            ended={to < today0}
            moves={moves.filter((m) => m.date >= flowFrom && m.date <= to)}
            onAdd={(m) => setMoves(mergeMoves(moves, [m]))}
            onRemove={(rm) => setMoves(moves.filter((x) => !rm.includes(x)))}
          />

          {(report.trades > 0 || monthSel) && (
            <>
              <div className="grid grid-2">
                <section className="card">
                  <h2 style={{ marginBottom: 4 }}>Monthly ROI</h2>
                  <div className="muted small" style={{ marginBottom: 12 }}>
                    {monthSel ? "Tap the month again to go back" : "Tap a month to see just that month"}
                  </div>
                  <div className="roi-months">
                    {tileReport.monthly.map((m) => (
                      <button
                        key={m.month}
                        className={`roi-month${monthSel?.month === m.month ? " on" : ""}`}
                        aria-pressed={monthSel?.month === m.month}
                        style={monthStyle(m.roi)}
                        title={inrSigned(m.net)}
                        onClick={() => tapMonth(m.month)}
                      >
                        <span className="small">{fmtMonth(m.month)}</span>
                        <strong className="num">{pct1(m.roi)}</strong>
                      </button>
                    ))}
                  </div>
                  <div className="muted small" style={{ marginTop: 10 }}>
                    {tileReport.monthly.filter((m) => (m.roi ?? 0) > 0).length} green months of {tileReport.monthly.length}
                  </div>
                </section>
                <section className="card">
                  <h2 style={{ marginBottom: 4 }}>Where your ROI comes from</h2>
                  {report.byStrategy.map((g) => {
                    const max = Math.max(...report.byStrategy.map((x) => Math.abs(x.roi ?? 0)), 0.0001);
                    return (
                      <div key={g.strategy} className="roi-strat">
                        <div className="roi-strat-top">
                          <span>{g.strategy}</span>
                          <strong className={`num ${cls(g.roi)}`}>{pct1(g.roi)}</strong>
                        </div>
                        <div className="roi-bar thin">
                          <i style={{ width: `${(Math.abs(g.roi ?? 0) / max) * 100}%`, background: (g.roi ?? 0) >= 0 ? "var(--profit)" : "var(--loss)" }} />
                        </div>
                        <div className="muted small">
                          {inrSigned(g.net)} · {g.trades} trades · {pct(g.winRate)} win · {inr(g.used)} used
                        </div>
                      </div>
                    );
                  })}
                  <div className="muted small" style={{ marginTop: 10 }}>
                    ROI on the capital each strategy used.
                  </div>
                </section>
              </div>

              <div className="grid grid-2">
                <TradeList title="Best trades by return" list={report.best} empty="No winning trades yet" />
                <TradeList title="Worst trades by return" list={report.worst} empty="No losing trades 🎉" />
              </div>

              <details className="card roi-more">
                <summary>Tax view and other breakdowns</summary>
                <div className="grid grid-2" style={{ marginTop: 12 }}>
                  <GroupCard title="By symbol" data={legacy.bySymbol.slice(0, 10)} />
                  <GroupCard title="By day of week" data={legacy.byWeekday} vertical />
                  <GroupCard title="By holding period" data={legacy.byHolding} />
                  <GroupCard title="Intraday vs positional" data={legacy.byStyle} />
                </div>
                <h3 style={{ margin: "16px 0 8px" }}>Tax view (indicative)</h3>
                <p className="muted small">Not tax advice. Confirm with your CA / Console tax P&amp;L.</p>
                <GroupTable data={legacy.taxBuckets} />
                <p className="muted small" style={{ marginTop: 8 }}>
                  {s.trades} closed round trips · gross {inrSigned(s.grossPnl)} · charges ≈ {inr(s.charges)} · profit factor{" "}
                  {Number.isFinite(s.profitFactor) ? s.profitFactor.toFixed(2) : "∞"}
                </p>
              </details>
            </>
          )}
        </>
      )}
    </div>
  );
}

function monthStyle(roi: number | null) {
  if (roi == null) return { border: "1px dashed var(--border-2)" };
  const a = Math.min(Math.abs(roi) / 0.1, 1) * 0.5 + 0.12;
  return { background: roi >= 0 ? `rgba(52,211,153,${a})` : `rgba(248,113,113,${a})` };
}

function DataBar({
  demo,
  trades,
  tradeRange,
  fundsRange,
  chargesFrom,
  note,
  fetching,
  onTrades,
  onFunds,
  onFetch,
  onClear,
}: {
  demo: boolean;
  trades: number;
  tradeRange: [string, string] | null;
  fundsRange: [string, string] | null;
  /** statement: Zerodha's actual charges; stale: statement saved before they were read. */
  chargesFrom: "statement" | "stale" | "estimate";
  note: { ok: boolean; text: string } | null;
  fetching: boolean;
  onTrades: (f: File[]) => void;
  onFunds: (f: File[]) => void;
  onFetch?: () => void;
  onClear: () => void;
}) {
  const tIn = useRef<HTMLInputElement>(null);
  const fIn = useRef<HTMLInputElement>(null);
  const pick = (ref: React.RefObject<HTMLInputElement | null>, fn: (f: File[]) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files?.length) fn([...e.target.files]);
    if (ref.current) ref.current.value = "";
  };
  return (
    <div className="card roi-data">
      <input ref={tIn} id="roi-trade-file" className="file-hidden" type="file" accept={SHEET_ACCEPT} multiple onChange={pick(tIn, onTrades)} />
      <input ref={fIn} id="roi-funds-file" className="file-hidden" type="file" accept={SHEET_ACCEPT} multiple onChange={pick(fIn, onFunds)} />
      <div className="roi-data-item small">
        <span className={tradeRange ? "pos" : "muted"}>{tradeRange ? "✓" : "○"}</span> <strong>Trades</strong>{" "}
        {tradeRange ? `${fmtDate(tradeRange[0])} – ${fmtDate(tradeRange[1])} · ${trades.toLocaleString("en-IN")} fills` : "none yet"}
        {demo ? <span className="muted"> (sample)</span> : <span className="muted"> · past from tradebook uploads, today from Kite</span>}
      </div>
      <div className="roi-data-item small">
        <span className={fundsRange ? "pos" : "muted"}>{fundsRange ? "✓" : "○"}</span> <strong>Funds statement</strong>{" "}
        {fundsRange ? `${fmtDate(fundsRange[0])} – ${fmtDate(fundsRange[1])}` : "not uploaded"}
        <span className="muted"> · for additions and withdrawals</span>
      </div>
      {!demo && (
        <div className="roi-data-item small">
          <span className={chargesFrom === "statement" ? "pos" : "neg"}>{chargesFrom === "statement" ? "✓" : "!"}</span> <strong>Charges</strong>{" "}
          {chargesFrom === "statement"
            ? "Zerodha's actual, from the funds statement"
            : chargesFrom === "stale"
              ? "estimated. Upload the funds statement again to use Zerodha's actual charges."
              : "estimated until a funds statement is uploaded"}
        </div>
      )}
      <div className="roi-data-btns">
        <label className="chip chip-label" htmlFor="roi-trade-file">
          Upload tradebook
        </label>
        <label className="chip chip-label" htmlFor="roi-funds-file">
          Upload funds statement
        </label>
        {onFetch && (
          <button className="chip" onClick={onFetch} disabled={fetching}>
            {fetching ? "Fetching…" : "Fetch today from Kite"}
          </button>
        )}
        {!demo && trades > 0 && (
          <button className="chip" onClick={onClear}>
            Clear uploads
          </button>
        )}
      </div>
      {note ? <div className={`small roi-note ${note.ok ? "pos" : "neg"}`} role="status">{note.text}</div> : null}
      <div className="muted small roi-help">
        <div>
          <strong>Tradebook:</strong> console.zerodha.com → Reports → Tradebook → pick segment (Equity / F&amp;O) and dates → View → Download CSV or XLSX.
        </div>
        <div>
          <strong>Funds statement:</strong> console.zerodha.com → Funds → Statement → Segment: Equity → pick dates → View → Download CSV or XLSX. On the Kite app: profile
          icon → Funds → View statement → dates → Search → Download CSV.
        </div>
      </div>
    </div>
  );
}

function CapitalControl({
  capital,
  canFetch,
  fetching,
  onSave,
  onFetch,
}: {
  capital: CapitalSetting;
  canFetch: boolean;
  fetching: boolean;
  onSave: (n: number) => void;
  onFetch: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState("");
  const src =
    capital.source === "zerodha"
      ? `Zerodha${capital.at ? `, ${new Date(capital.at).toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" })}` : ""}`
      : capital.source === "manual"
        ? "typed in"
        : "from trade settings";
  if (editing) {
    return (
      <form
        className="roi-cap"
        onSubmit={(e) => {
          e.preventDefault();
          const n = Number(val.replace(/[₹,\s]/g, ""));
          if (n > 0) onSave(Math.round(n));
          setEditing(false);
        }}
      >
        <label className="small muted" htmlFor="roi-cap-in">
          Capital ₹
        </label>
        <input id="roi-cap-in" className="num" inputMode="numeric" autoFocus value={val} onChange={(e) => setVal(e.target.value)} style={{ width: 120 }} />
        <button className="chip" type="submit">
          Save
        </button>
        <button className="chip" type="button" onClick={() => setEditing(false)}>
          Cancel
        </button>
      </form>
    );
  }
  return (
    <div className="roi-cap">
      <span className="small">
        Capital <strong className="num">{inr(capital.amount)}</strong> <span className="muted">· {src}</span>
      </span>
      <button
        className="chip"
        onClick={() => {
          setVal(String(capital.amount));
          setEditing(true);
        }}
      >
        Edit
      </button>
      {canFetch && (
        <button className="chip" onClick={onFetch} disabled={fetching}>
          {fetching ? "Fetching…" : "Fetch from Zerodha"}
        </button>
      )}
    </div>
  );
}

function CapitalMoves({
  flow,
  ended,
  moves,
  onAdd,
  onRemove,
}: {
  flow: ReturnType<typeof capitalFlow> & { pledged?: number };
  ended: boolean;
  moves: CapitalMove[];
  onAdd: (m: CapitalMove) => void;
  onRemove: (m: CapitalMove[]) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [full, setFull] = useState(false);
  const [fullH, setFullH] = useState(400);
  useEffect(() => {
    if (!full) return;
    // Chart fills the screen below the header; follows rotation and the iPhone toolbar.
    const size = () => setFullH(Math.max(200, (window.visualViewport?.height ?? window.innerHeight) - 110));
    size();
    window.addEventListener("resize", size);
    window.visualViewport?.addEventListener("resize", size);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setFull(false);
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", size);
      window.visualViewport?.removeEventListener("resize", size);
    };
  }, [full]);
  // Zerodha settlements that came back are netted out; "Show settlements" lists every statement row.
  const [showAll, setShowAll] = useState(false);
  const netted = useMemo(() => netCapitalMoves(moves), [moves]);
  const rows: NettedMove[] = showAll
    ? moves.map((m) => ({ ...m, kind: m.amount > 0 ? "add" : /auto-?settled|settlement|transferred back/i.test(m.note) ? "settled" : "withdraw" }))
    : netted.list;
  // Moves grouped by month, newest first; each month expands to its entries and settlements.
  const settles = useMemo(() => settlementRows(moves), [moves]);
  const months = useMemo(() => {
    const keys = [...new Set([...rows.map((m) => m.date.slice(0, 7)), ...settles.map((x) => x.date.slice(0, 7))])].sort().reverse();
    return keys.map((month) => {
      const entries = rows.filter((m) => m.date.startsWith(month) && (showAll || (m.kind !== "settled" && m.kind !== "settleDiff")));
      const st = showAll ? [] : settles.filter((x) => x.date.startsWith(month));
      const net = rows.filter((m) => m.date.startsWith(month));
      return {
        month,
        entries: [...entries].reverse(),
        settles: st,
        added: net.filter((m) => m.kind === "add").reduce((a, m) => a + m.amount, 0),
        withdrawn: -net.filter((m) => m.kind === "withdraw").reduce((a, m) => a + m.amount, 0),
        settleDiff: settles.filter((x) => x.date.startsWith(month)).reduce((a, x) => a + x.diff, 0),
      };
    });
  }, [rows, settles, showAll]);
  const [openRaw, setOpen] = useState<Record<string, boolean>>({});
  const isOpen = (m: string, i: number) => openRaw[m] ?? i === 0; // newest month starts open
  const [date, setDate] = useState(todayIst);
  const [amt, setAmt] = useState("");
  const [kind, setKind] = useState<"add" | "withdraw">("add");
  return (
    <section className="card">
      <div className="card-head">
        <h2>Capital moves</h2>
        <span className="muted small">Additions and withdrawals don&apos;t change ROI</span>
      </div>
      <FlowSum flow={flow} ended={ended} />
      {flow.pledged ? (
        <div className="roi-flow-apart">
          <Mini label="Pledged holdings (today)" value={inr(flow.pledged)} sub="not part of the sum" />
        </div>
      ) : null}
      {flow.pledged ? (
        <p className="muted small roi-note">
          Cash from your funds statement&apos;s own balances. Pledged holdings aren&apos;t in it, so they&apos;re shown apart, at today&apos;s value.
        </p>
      ) : null}
      <div className="roi-moves">
        <div style={{ minWidth: 0 }}>
          {flow.series.length > 1 ? (
            <>
              <div className="roi-expand-row">
                <button className="chip" onClick={() => setFull(true)} aria-label="Open capital chart full screen">
                  ⤢ Full screen
                </button>
              </div>
              <CapitalChart data={flow.series} />
            </>
          ) : (
            <div className="empty">No moves or trades in this period.</div>
          )}
        </div>
        {full && (
          <div className="chart-full" role="dialog" aria-modal="true" aria-label="Capital chart">
            <div className="chart-full-head">
              <div>
                <strong>Capital</strong>
                <span className="muted small"> · {fmtDate(flow.series[0].date)} – {fmtDate(flow.series[flow.series.length - 1].date)}</span>
              </div>
              <button className="chip" onClick={() => setFull(false)} aria-label="Close full screen">
                ✕ Close
              </button>
            </div>
            <div className="chart-full-body">
              <CapitalChart data={flow.series} height={fullH} />
            </div>
          </div>
        )}
        <div>
          <div className="roi-moves-head">
            <span className="muted small">By month</span>
            {netted.hidden.length > 0 && (
              <button className="chip small" onClick={() => setShowAll(!showAll)} aria-pressed={showAll}>
                {showAll ? "Net settlements" : `Show every row (${netted.hidden.length})`}
              </button>
            )}
          </div>
          {months.length === 0 ? (
            <div className="muted small" style={{ padding: "10px 0" }}>
              None in this period. Upload your funds statement or add one.
            </div>
          ) : (
            months.map((g, gi) => {
              const open = isOpen(g.month, gi);
              const count = g.entries.length + g.settles.length;
              return (
                <div key={g.month} className={`roi-mgroup${open ? " open" : ""}`}>
                  <button className="roi-mgroup-head" aria-expanded={open} onClick={() => setOpen({ ...openRaw, [g.month]: !open })}>
                    <span className="roi-mgroup-title">
                      <span className="roi-caret">{open ? "▾" : "▸"}</span> {fmtMonth(g.month)}
                      <span className="muted small"> · {count}</span>
                    </span>
                    <span className="roi-mgroup-tot num small">
                      {g.added ? <span className="pos">+{inr(Math.round(g.added))}</span> : null}
                      {g.withdrawn ? <span className="neg">−{inr(Math.round(g.withdrawn))}</span> : null}
                      {!showAll && Math.round(g.settleDiff) ? <span className="muted">settle {inrSigned(Math.round(g.settleDiff))}</span> : null}
                      {!g.added && !g.withdrawn && !Math.round(g.settleDiff) ? <span className="muted">{inr(0)}</span> : null}
                    </span>
                  </button>
                  {open && (
                    <div className="roi-mgroup-body">
                      {g.settles.map((x) => (
                        <div key={x.date} className="roi-settle-row">
                          <div className="roi-move">
                            <span>
                              {fmtDate(x.date)} <span className="muted small">· Zerodha settlement</span>
                            </span>
                            <span className={`num ${pnlClass(Math.round(x.diff))}`}>{Math.round(x.diff) ? inrSigned(Math.round(x.diff)) : inr(0)}</span>
                          </div>
                          <div className="muted small roi-settle-detail">
                            Sent to bank {inr(Math.round(x.sent))} · {x.back ? `added back ${inr(Math.round(x.back))} on ${x.backDates.map(fmtDate).join(", ")}` : "not added back yet"}
                          </div>
                        </div>
                      ))}
                      {g.entries.map((m, i) => (
                        <div key={`${m.date}${m.amount}${m.note}${i}`} className="roi-move">
                          <span>
                            {fmtDate(m.date)} <span className="muted small">· {moveLabel(m)}</span>
                          </span>
                          <span className={`num ${pnlClass(m.amount)}`}>
                            {inrSigned(m.amount)}
                            <button className="roi-x" aria-label={`Remove ${fmtDate(m.date)} ${inrSigned(m.amount)}`} onClick={() => onRemove(m.parts ?? [moves.find((x) => x.date === m.date && x.amount === m.amount && x.note === m.note) ?? m])}>
                              ×
                            </button>
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
          {adding ? (
            <form
              className="roi-add"
              onSubmit={(e) => {
                e.preventDefault();
                const n = Number(amt.replace(/[₹,\s]/g, ""));
                if (n > 0 && date) onAdd({ date, amount: kind === "add" ? n : -n, note: "Typed in" });
                setAmt("");
                setAdding(false);
              }}
            >
              <select value={kind} onChange={(e) => setKind(e.target.value as "add" | "withdraw")} aria-label="Type">
                <option value="add">Added</option>
                <option value="withdraw">Withdrawn</option>
              </select>
              <input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label="Date" />
              <input inputMode="numeric" placeholder="₹ amount" value={amt} onChange={(e) => setAmt(e.target.value)} aria-label="Amount" style={{ width: 110 }} />
              <button className="chip" type="submit">
                Save
              </button>
            </form>
          ) : (
            <button className="chip" style={{ marginTop: 10 }} onClick={() => setAdding(true)}>
              Add entry
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

function TradeList({ title, list, empty }: { title: string; list: Position[]; empty: string }) {
  return (
    <section className="card">
      <h2 style={{ marginBottom: 4 }}>{title}</h2>
      {list.length === 0 ? (
        <div className="empty">{empty}</div>
      ) : (
        list.map((p, i) => (
          <div key={i} className="roi-trade">
            <div style={{ minWidth: 0 }}>
              <div>{p.label}</div>
              <div className="muted small">
                {fmtDate(p.exitTime)} · {p.strategy}
              </div>
            </div>
            <div style={{ textAlign: "right" }}>
              <strong className={`num ${pnlClass(p.netPnl)}`}>{pct0(p.ret)}</strong>
              <div className="num muted small">{inrSigned(p.netPnl)}</div>
            </div>
          </div>
        ))
      )}
    </section>
  );
}

const PREV_LABEL: Record<string, string> = { today: "Day before", week: "Last week", month: "Last month", fy: "Last FY" };

/** Capital moves as a sum that adds up exactly in the rounded rupees shown. */
const PERIOD_NAME: Record<Period, string> = { today: "Today", week: "This week", month: "This month", fy: "This FY", all: "All time", custom: "Custom" };

function FlowSum({ flow, ended }: { flow: ReturnType<typeof capitalFlow>; ended: boolean }) {
  const r = Math.round;
  const rows: { label: string; sub?: string; v: number; show: boolean }[] = [
    { label: "Added", v: r(flow.added), show: true },
    { label: "Withdrawn", v: -r(flow.withdrawn), show: true },
    { label: "Settlement difference", sub: "settled vs added back", v: r(flow.settleDiff), show: !!r(flow.settleDiff) },
    { label: "Settled to bank by Zerodha", sub: "not added back yet", v: -r(flow.settled), show: !!r(flow.settled) },
    { label: "Trading P&L", v: r(flow.pnl), show: true },
    { label: "Stocks bought / sold (net)", v: r(flow.stocks ?? 0), show: !!r(flow.stocks ?? 0) },
    { label: "Open F&O positions", sub: "premium in cash now, P&L when closed", v: r(flow.openTrades ?? 0), show: !!r(flow.openTrades ?? 0) },
  ];
  const end = r(flow.now);
  const start = r(flow.start);
  // Whatever rounding (or, with a statement, fees not in trades) leaves goes in one line, so the sum is exact.
  const rest = end - start - rows.reduce((s, x) => s + x.v, 0);
  if (flow.other !== undefined) rows.push({ label: "Fees & other", sub: "in the statement, not in trades", v: rest, show: rest !== 0 });
  const startShown = flow.other !== undefined ? start : start + rest;
  const sign = (v: number) => (v > 0 ? "+" : v < 0 ? "−" : "");
  return (
    <div className="roi-sum" role="table" aria-label="Capital moves sum">
      <div className="roi-sum-row" role="row">
        <span>Started with</span>
        <span className="num">{inr(startShown)}</span>
      </div>
      {rows
        .filter((x) => x.show)
        .map((x) => (
          <div key={x.label} className="roi-sum-row" role="row">
            <span>
              {x.label} {x.sub ? <span className="muted small">· {x.sub}</span> : null}
            </span>
            <span className={`num ${pnlClass(x.v)}`}>
              {sign(x.v)} {inr(Math.abs(x.v))}
            </span>
          </div>
        ))}
      <div className="roi-sum-row roi-sum-total" role="row">
        <span>
          = {ended ? "Ended with" : "Capital now"}
          {r(flow.blocked ?? 0) ? <span className="muted small"> · incl. {inr(r(flow.blocked ?? 0))} margin blocked</span> : null}
        </span>
        <span className="num">{inr(end)}</span>
      </div>
    </div>
  );
}

function moveLabel(m: NettedMove) {
  if (m.kind === "settled") return "Settled to bank by Zerodha";
  if (m.kind === "settleDiff") return "Settlement difference";
  if (m.parts?.length) return m.amount > 0 ? "Added (net)" : "Withdrawal (net)";
  return m.amount > 0 ? "Added" : "Withdrawal";
}

function fmtRange(a: string, b: string) {
  return a === b ? fmtDate(a) : `${fmtDate(a)} – ${fmtDate(b)}`;
}

function Side({ label, w }: { label: string; w: ReturnType<typeof roiOf> }) {
  return (
    <div className="card">
      <div className="muted small">{label}</div>
      <div className={`big-num roi-side-num ${cls(w.roi)}`}>{pct1(w.roi)}</div>
      <div className="muted small num">{w.trades ? `${inrSigned(w.net)} · ${w.trades} trade${w.trades === 1 ? "" : "s"}` : "No closed trades"}</div>
    </div>
  );
}

function Mini({ label, value, sub, cls = "" }: { label: string; value: string; sub?: string; cls?: string }) {
  return (
    <div className="roi-mini-box">
      <div className="muted small">{label}</div>
      <div className={`num roi-mini-val ${cls}`}>
        {value} {sub ? <span className="muted small">{sub}</span> : null}
      </div>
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

function GroupCard({ title, data, vertical }: { title: string; data: GroupStat[]; vertical?: boolean }) {
  return (
    <div className="card">
      <h2 style={{ marginBottom: 8 }}>{title}</h2>
      {data.length === 0 ? <div className="empty">No data</div> : <GroupBars data={data} vertical={vertical} />}
    </div>
  );
}

function GroupTable({ data }: { data: GroupStat[] }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th></th>
            <th className="num">Net P&amp;L</th>
            <th className="num">Trades</th>
            <th className="num">Win rate</th>
          </tr>
        </thead>
        <tbody>
          {data.map((g) => (
            <tr key={g.key}>
              <td>{g.key}</td>
              <td className={`num ${pnlClass(g.pnl)}`}>{inrSigned(g.pnl)}</td>
              <td className="num">{g.trades}</td>
              <td className="num">{pct(g.winRate)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
