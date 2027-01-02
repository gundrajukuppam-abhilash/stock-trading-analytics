"use client";

import { useEffect, useState } from "react";
import { fmtDate } from "@/lib/format";
import { istDate } from "@/lib/instruments";

export type Period = "today" | "week" | "month" | "fy" | "all" | "custom";

export const PERIODS: [Period, string, string][] = [
  ["today", "Today", "Today"],
  ["week", "This week", "Week"],
  ["month", "This month", "Month"],
  ["fy", "This FY", "FY"],
  ["all", "All time", "All"],
  ["custom", "Custom", "Custom"],
];

export const todayIst = () => istDate(new Date().toISOString());

/** Start date (YYYY-MM-DD, IST) of a preset period, or "" for all time. */
export function periodStart(p: Exclude<Period, "custom">): string {
  const t = todayIst();
  if (p === "today") return t;
  if (p === "month") return t.slice(0, 8) + "01";
  if (p === "fy") {
    const y = Number(t.slice(0, 4)) - (Number(t.slice(5, 7)) < 4 ? 1 : 0);
    return `${y}-04-01`;
  }
  if (p === "week") {
    const d = new Date(`${t}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
    return d.toISOString().slice(0, 10);
  }
  return "";
}

export interface PeriodRange {
  period: Period;
  /** "" = from the first trade. */
  from: string;
  to: string;
  label: string;
}

const STORE = "tl_period";

/** Period state shared by P&L and Insights, remembered in the browser. */
export function usePeriod(): [PeriodRange, (p: Period) => void, (from: string, to: string) => void, (p: Period, c: [string, string]) => void] {
  const [period, setPeriod] = useState<Period>("fy");
  const [custom, setCustom] = useState<[string, string]>(() => {
    const t = todayIst();
    return [t.slice(0, 8) + "01", t];
  });
  useEffect(() => {
    try {
      const s = JSON.parse(localStorage.getItem(STORE) ?? "null");
      if (s?.period) setPeriod(s.period);
      if (s?.custom) setCustom(s.custom);
    } catch {
      /* defaults */
    }
  }, []);
  const save = (p: Period, c: [string, string]) => {
    try {
      localStorage.setItem(STORE, JSON.stringify({ period: p, custom: c }));
    } catch {
      /* private mode */
    }
  };
  const pick = (p: Period) => {
    setPeriod(p);
    save(p, custom);
  };
  const setRange = (from: string, to: string) => {
    const c: [string, string] = from <= to ? [from, to] : [to, from];
    setCustom(c);
    save(period, c);
  };
  /** Set the period and the custom dates together (e.g. a tapped month, or undoing it). */
  const setBoth = (p: Period, c: [string, string]) => {
    setPeriod(p);
    setCustom(c);
    save(p, c);
  };
  const range: PeriodRange =
    period === "custom"
      ? { period, from: custom[0], to: custom[1], label: `${fmtDate(custom[0])} – ${fmtDate(custom[1])}` }
      : { period, from: periodStart(period), to: todayIst(), label: PERIODS.find((x) => x[0] === period)![1] };
  return [range, pick, setRange, setBoth];
}

/** Period chips, plus From / To dates when Custom is picked. */
export function PeriodPicker({ range, onPick, onRange }: { range: PeriodRange; onPick: (p: Period) => void; onRange: (from: string, to: string) => void }) {
  return (
    <div className="period-pick">
      <div className="chips scroll" role="group" aria-label="Period">
        {PERIODS.map(([k, long, short]) => (
          <button key={k} className="chip" aria-pressed={range.period === k} onClick={() => onPick(k)}>
            <span className="desk-only-inline">{long}</span>
            <span className="phone-only-inline">{short}</span>
          </button>
        ))}
      </div>
      {range.period === "custom" && (
        <div className="period-custom">
          <label>
            <span className="muted small">From</span>
            <input type="date" value={range.from} max={range.to} onChange={(e) => e.target.value && onRange(e.target.value, range.to)} />
          </label>
          <label>
            <span className="muted small">To</span>
            <input type="date" value={range.to} min={range.from} max={todayIst()} onChange={(e) => e.target.value && onRange(range.from, e.target.value)} />
          </label>
        </div>
      )}
    </div>
  );
}
