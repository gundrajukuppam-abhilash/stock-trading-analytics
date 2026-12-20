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
