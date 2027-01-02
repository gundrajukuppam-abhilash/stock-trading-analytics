"use client";

import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { DailyPoint, GroupStat } from "@/lib/analytics";
import type { Bucket, YearStat } from "@/lib/nifty-stats";
import type { RoiPoint } from "@/lib/roi";
import { fmtDate, inrCompact, inrSigned, pct } from "@/lib/format";
import { type Zoom, ZoomFrame, useZoom } from "./zoom";

const AXIS = { stroke: "var(--text-2)", fontSize: 11, tickLine: false, axisLine: false } as const;
/** Always include zero so bars grow from a visible baseline. */
const ZERO_DOMAIN: [(n: number) => number, (n: number) => number] = [(min) => Math.min(0, min), (max) => Math.max(0, max)];
const signFill = (v: number) => (v >= 0 ? "var(--profit)" : "var(--loss)");

function Tip({ title, rows }: { title: string; rows: [string, string, string?][] }) {
  return (
    <div className="chart-tooltip">
      <div className="t">{title}</div>
      {rows.map(([k, v, cls]) => (
        <div key={k}>
          <span className="muted">{k}: </span>
          <span className={cls}>{v}</span>
        </div>
      ))}
    </div>
  );
}

const cls = (n: number) => (n > 0 ? "pos" : n < 0 ? "neg" : undefined);

/** Pass `zoom` to share one zoom window across several charts. */
export function EquityCurve({ data, zoom }: { data: DailyPoint[]; zoom?: Zoom }) {
  const own = useZoom(data.length);
  const z = zoom ?? own;
  return (
    <ZoomFrame zoom={z}>
    <ResponsiveContainer width="100%" height={260}>
      <AreaChart data={z.slice(data)} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
        <defs>
          <linearGradient id="eqFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--series-1)" stopOpacity={0.22} />
            <stop offset="100%" stopColor="var(--series-1)" stopOpacity={0.02} />
          </linearGradient>
        </defs>
        <CartesianGrid vertical={false} stroke="var(--grid)" />
        <XAxis dataKey="date" {...AXIS} tickFormatter={fmtDate} minTickGap={40} />
        <YAxis {...AXIS} tickFormatter={inrCompact} width={56} />
        <ReferenceLine y={0} stroke="var(--text-2)" strokeOpacity={0.4} />
        <Tooltip
          cursor={{ stroke: "var(--text-2)", strokeDasharray: "3 3" }}
          content={({ active, payload }) => {
            if (!active || !payload?.length) return null;
            const p = payload[0].payload as DailyPoint;
            return (
              <Tip
                title={fmtDate(p.date)}
                rows={[
                  ["Cumulative", inrSigned(p.cumulative), cls(p.cumulative)],
                  ["That day", inrSigned(p.pnl), cls(p.pnl)],
                  ["Trades closed", String(p.trades)],
                ]}
              />
            );
          }}
        />
        <Area type="monotone" dataKey="cumulative" stroke="var(--series-1)" strokeWidth={2} fill="url(#eqFill)" activeDot={{ r: 4 }} isAnimationActive={!z.zoomed} />
      </AreaChart>
    </ResponsiveContainer>
    </ZoomFrame>
  );
}

export function DrawdownChart({ data, zoom }: { data: DailyPoint[]; zoom?: Zoom }) {
  const own = useZoom(data.length);
  const z = zoom ?? own;
  return (
    <ZoomFrame zoom={z} controls={!zoom}>
    <ResponsiveContainer width="100%" height={120}>
      <AreaChart data={z.slice(data)} margin={{ top: 4, right: 8, bottom: 0, left: 8 }}>
        <CartesianGrid vertical={false} stroke="var(--grid)" />
        <XAxis dataKey="date" {...AXIS} tickFormatter={fmtDate} minTickGap={40} />
        <YAxis {...AXIS} tickFormatter={inrCompact} width={56} />
        <Tooltip
          cursor={{ stroke: "var(--text-2)", strokeDasharray: "3 3" }}
          content={({ active, payload }) => {
            if (!active || !payload?.length) return null;
            const p = payload[0].payload as DailyPoint;
            return <Tip title={fmtDate(p.date)} rows={[["Below peak", inrSigned(p.drawdown), cls(p.drawdown)]]} />;
          }}
        />
        <Area type="stepAfter" dataKey="drawdown" stroke="var(--loss)" strokeWidth={2} fill="var(--loss)" fillOpacity={0.12} isAnimationActive={!z.zoomed} />
      </AreaChart>
    </ResponsiveContainer>
    </ZoomFrame>
  );
}

export function DailyPnlBars({ data }: { data: DailyPoint[] }) {
  const z = useZoom(data.length);
  const visible = z.slice(data);
  return (
    <ZoomFrame zoom={z}>
    <ResponsiveContainer width="100%" height={220}>
      <BarChart data={visible} margin={{ top: 8, right: 8, bottom: 0, left: 8 }} barCategoryGap={1}>
        <CartesianGrid vertical={false} stroke="var(--grid)" />
        <XAxis dataKey="date" {...AXIS} tickFormatter={fmtDate} minTickGap={40} />
        <YAxis {...AXIS} tickFormatter={inrCompact} width={56} domain={ZERO_DOMAIN} />
        <ReferenceLine y={0} stroke="var(--text-2)" strokeOpacity={0.5} />
        <Tooltip
          cursor={{ fill: "var(--grid)" }}
          content={({ active, payload }) => {
            if (!active || !payload?.length) return null;
            const p = payload[0].payload as DailyPoint;
            return (
              <Tip
                title={fmtDate(p.date)}
                rows={[
                  ["P&L", inrSigned(p.pnl), cls(p.pnl)],
                  ["Trades closed", String(p.trades)],
                ]}
              />
            );
          }}
        />
        <Bar dataKey="pnl" maxBarSize={z.zoomed ? 36 : 14} isAnimationActive={!z.zoomed}>
          {visible.map((d) => (
            <Cell key={d.date} fill={signFill(d.pnl)} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
    </ZoomFrame>
  );
}

/** P&L by category. Horizontal by default (long labels); vertical for time-like keys. */
export function GroupBars({
  data,
  labelFormatter = (k: string) => k,
  vertical = false,
  height,
}: {
  data: GroupStat[];
  labelFormatter?: (k: string) => string;
  vertical?: boolean;
  height?: number;
}) {
  const tooltip = (
    <Tooltip
      cursor={{ fill: "var(--grid)" }}
      content={({ active, payload }) => {
        if (!active || !payload?.length) return null;
        const g = payload[0].payload as GroupStat;
        return (
          <Tip
            title={labelFormatter(g.key)}
            rows={[
              ["Net P&L", inrSigned(g.pnl), cls(g.pnl)],
              ["Trades", String(g.trades)],
              ["Win rate", pct(g.winRate)],
            ]}
          />
        );
      }}
    />
  );
  const cells = data.map((g) => <Cell key={g.key} fill={signFill(g.pnl)} />);

  if (vertical) {
    return (
      <ResponsiveContainer width="100%" height={height ?? 220}>
        <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
          <CartesianGrid vertical={false} stroke="var(--grid)" />
          <XAxis dataKey="key" {...AXIS} tickFormatter={labelFormatter} minTickGap={8} />
          <YAxis {...AXIS} tickFormatter={inrCompact} width={56} domain={ZERO_DOMAIN} />
          <ReferenceLine y={0} stroke="var(--text-2)" strokeOpacity={0.5} />
          {tooltip}
          <Bar dataKey="pnl" maxBarSize={36}>
            {cells}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    );
  }
  return (
    <ResponsiveContainer width="100%" height={height ?? Math.max(120, data.length * 30 + 30)}>
      <BarChart data={data} layout="vertical" margin={{ top: 4, right: 16, bottom: 0, left: 8 }}>
        <CartesianGrid horizontal={false} stroke="var(--grid)" />
        <XAxis type="number" {...AXIS} tickFormatter={inrCompact} domain={ZERO_DOMAIN} />
        <YAxis type="category" dataKey="key" {...AXIS} tickFormatter={labelFormatter} width={130} interval={0} />
        <ReferenceLine x={0} stroke="var(--text-2)" strokeOpacity={0.5} />
        {tooltip}
        <Bar dataKey="pnl" maxBarSize={18}>
          {cells}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

const pctTick = (v: number) => `${+(v * 100).toFixed(2)}%`;

/** Histogram of period returns, with the count a normal distribution of the same σ would give drawn as a line. */
export function ReturnHistogram({ data, total, noun }: { data: Bucket[]; total: number; noun: string }) {
  const fill = (b: Bucket) => (b.to <= 0 ? "var(--loss)" : b.from >= 0 ? "var(--profit)" : "var(--text-2)");
  return (
    <ResponsiveContainer width="100%" height={260}>
      <ComposedChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 8 }} barCategoryGap={2}>
        <CartesianGrid vertical={false} stroke="var(--grid)" />
        <XAxis dataKey="label" {...AXIS} interval="preserveStartEnd" minTickGap={4} />
        <YAxis {...AXIS} width={48} allowDecimals={false} />
        <Tooltip
          cursor={{ fill: "var(--grid)" }}
          content={({ active, payload }) => {
            if (!active || !payload?.length) return null;
            const b = payload[0].payload as Bucket;
            return (
              <Tip
                title={b.range}
                rows={[
                  [`${noun}s`, `${b.count.toLocaleString("en-IN")} (${pct(b.count / total, 1)})`],
                  ["If moves were normal", `${Math.round(b.normal).toLocaleString("en-IN")} (${pct(b.normal / total, 1)})`],
                ]}
              />
            );
          }}
        />
        <Bar dataKey="count" maxBarSize={48} radius={[4, 4, 0, 0]}>
          {data.map((b) => (
            <Cell key={b.label} fill={fill(b)} />
          ))}
        </Bar>
        <Line type="monotone" dataKey="normal" stroke="var(--text)" strokeWidth={2} strokeDasharray="5 4" dot={false} activeDot={false} isAnimationActive={false} />
      </ComposedChart>
    </ResponsiveContainer>
  );
}

/** Standard deviation of period returns for each calendar year. */
export function YearlySigma({ data, noun, adjective }: { data: YearStat[]; noun: string; adjective: string }) {
  return (
    <ResponsiveContainer width="100%" height={220}>
      <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 8 }} barCategoryGap={2}>
        <CartesianGrid vertical={false} stroke="var(--grid)" />
        <XAxis dataKey="year" {...AXIS} minTickGap={12} />
        <YAxis {...AXIS} tickFormatter={pctTick} width={48} />
        <Tooltip
          cursor={{ fill: "var(--grid)" }}
          content={({ active, payload }) => {
            if (!active || !payload?.length) return null;
            const y = payload[0].payload as YearStat;
            return (
              <Tip
                title={y.year}
                rows={[
                  [`σ of ${adjective} moves`, pct(y.stdev, 2)],
                  [`Average ${noun} move`, `±${pct(y.meanAbs, 2)}`],
                  ["Nifty that year", `${y.ret > 0 ? "+" : ""}${pct(y.ret, 1)}`, cls(y.ret)],
                ]}
              />
            );
          }}
        />
        <Bar dataKey="stdev" fill="var(--series-1)" maxBarSize={28} radius={[4, 4, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

// ---------------------------------------------------------------------------
// ROI screen charts
// ---------------------------------------------------------------------------


const pct1 = (n: number) => `${n > 0 ? "+" : ""}${(n * 100).toFixed(1)}%`;

/** Cumulative ROI (%) with Nifty's move over the same days; horizontal + vertical zoom. */
export function RoiCurve({ data }: { data: RoiPoint[] }) {
  const z = useZoom(data.length);
  const view = z.slice(data);
  const vals = view.flatMap((p) => [p.roi, p.nifty ?? p.roi, 0]);
  const [lo, hi] = z.applyY(Math.min(...vals), Math.max(...vals));
  const pad = (hi - lo) * 0.06 || 0.01;
  return (
    <ZoomFrame zoom={z} vertical plotLeft={56} plotTop={8} plotBottom={24}>
      <ResponsiveContainer width="100%" height={260}>
        <ComposedChart data={view} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
          <CartesianGrid vertical={false} stroke="var(--grid)" />
          <XAxis dataKey="date" {...AXIS} tickFormatter={fmtDate} minTickGap={40} />
          <YAxis {...AXIS} width={48} domain={[lo - pad, hi + pad]} allowDataOverflow tickFormatter={(v: number) => `${Math.round(v * 100)}%`} />
          <ReferenceLine y={0} stroke="var(--text-2)" strokeOpacity={0.4} />
          <Tooltip
            cursor={{ stroke: "var(--text-2)", strokeDasharray: "3 3" }}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const p = payload[0].payload as RoiPoint;
              return (
                <Tip
                  title={fmtDate(p.date)}
                  rows={[["Your ROI", pct1(p.roi), cls(p.roi)], ...(p.nifty != null ? ([["Nifty", pct1(p.nifty), cls(p.nifty)]] as [string, string, string?][]) : [])]}
                />
              );
            }}
          />
          <Line type="monotone" dataKey="nifty" stroke="var(--series-2)" strokeWidth={2} strokeDasharray="6 5" dot={false} connectNulls isAnimationActive={false} />
          <Line type="monotone" dataKey="roi" stroke="var(--series-1)" strokeWidth={2.5} dot={false} activeDot={{ r: 4 }} isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
    </ZoomFrame>
  );
}

/** Drawdown below the best ROI so far, in % points. Shares nothing with the zoom above on purpose (kept small). */
export function RoiDrawdown({ data }: { data: RoiPoint[] }) {
  return (
    <ResponsiveContainer width="100%" height={70}>
      <AreaChart data={data} margin={{ top: 0, right: 8, bottom: 0, left: 8 }}>
        <XAxis dataKey="date" hide />
        <YAxis {...AXIS} width={48} tickFormatter={(v: number) => `${Math.round(v * 100)}%`} />
        <Tooltip
          content={({ active, payload }) => {
            if (!active || !payload?.length) return null;
            const p = payload[0].payload as RoiPoint;
            return <Tip title={fmtDate(p.date)} rows={[["Below best", pct1(p.drawdown), cls(p.drawdown)]]} />;
          }}
        />
        <Area type="stepAfter" dataKey="drawdown" stroke="var(--loss)" strokeWidth={1.5} fill="var(--loss)" fillOpacity={0.25} isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

export interface CapitalPoint {
  date: string;
  capital: number;
  move: number;
}

/** Account capital over time (step), with a dot on each addition / withdrawal. */
export function CapitalChart({ data, height = 180 }: { data: CapitalPoint[]; height?: number }) {
  const z = useZoom(data.length);
  const view = z.slice(data);
  const vals = view.map((p) => p.capital);
  const [lo, hi] = z.applyY(Math.min(...vals), Math.max(...vals));
  const pad = (hi - lo) * 0.08 || Math.max(1000, hi * 0.05);
  return (
    <ZoomFrame zoom={z} vertical plotLeft={64} plotTop={8} plotBottom={24}>
      <ResponsiveContainer width="100%" height={height}>
        <ComposedChart data={view} margin={{ top: 8, right: 8, bottom: 0, left: 8 }}>
          <CartesianGrid vertical={false} stroke="var(--grid)" />
          <XAxis dataKey="date" {...AXIS} tickFormatter={fmtDate} minTickGap={40} />
          <YAxis {...AXIS} width={56} domain={[lo - pad, hi + pad]} allowDataOverflow tickFormatter={inrCompact} />
          <Tooltip
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const p = payload[0].payload as CapitalPoint;
              return (
                <Tip
                  title={fmtDate(p.date)}
                  rows={[["Capital", inrCompact(p.capital)], ...(p.move ? ([[p.move > 0 ? "Added" : "Withdrawn", inrSigned(p.move), cls(p.move)]] as [string, string, string?][]) : [])]}
                />
              );
            }}
          />
          <Line
            type="stepAfter"
            dataKey="capital"
            stroke="var(--series-1)"
            strokeWidth={2}
            isAnimationActive={false}
            dot={(props: { cx?: number; cy?: number; payload?: CapitalPoint; index?: number }) => {
              const m = props.payload?.move ?? 0;
              if (!m || props.cx == null || props.cy == null) return <g key={props.index} />;
              return <circle key={props.index} cx={props.cx} cy={props.cy} r={5} fill={m > 0 ? "var(--profit)" : "var(--loss)"} />;
            }}
          />
        </ComposedChart>
      </ResponsiveContainer>
    </ZoomFrame>
  );
}
