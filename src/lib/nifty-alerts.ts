/**
 * The Nifty 15-minute call alerts, worked out without a browser: the same rules the Trade setups chart runs
 * (rising, falling and intraday channels, the day's lean from the 1-hour, daily and weekly channels, grade A/B
 * only). Used by the scheduled phone-alert check while the app is closed.
 */
import { type Bar15, fallingChannel, intradayChannel, NIFTY_15M, px, risingChannel, SETUP_LABEL } from "./nifty-channels";
import { type ChannelSource, playSessions } from "./nifty-plan";
import { DEFAULT_SETTINGS, NIFTY_OPTIONS, type TraderSettings } from "./nifty-options";
import { gradeCall, scorecard, sessionAverage } from "./signal-grade";
import { dayLean, type HigherFrame, leanSide } from "./day-lean";

export interface PushAlert {
  tag: string;
  title: string;
  body: string;
}

const SOURCES: ChannelSource[] = [
  { key: "rising", label: "Rising", find: (b, n) => risingChannel(b, n, NIFTY_15M) },
  { key: "falling", label: "Falling", find: (b, n) => fallingChannel(b, n, NIFTY_15M) },
  { key: "intraday", label: "Intraday", find: (b, n) => intradayChannel(b, n, NIFTY_15M) },
];

/** Sessions replayed, as the chart shows on a desktop. */
const SESSIONS = 10;
/** Events on the last few closed candles still alert, since a scheduled check can run late. */
const RECENT = 2;

/**
 * Today's call events on completed 15-minute bars: a grade A or B call triggered, T1 hit, or the exit.
 * Tags match the in-app alerts, so a phone that also has the page open gets each one once.
 */
export function niftyAlerts(
  bars: Bar15[],
  higher: HigherFrame[],
  vix: number | null,
  volRank: number | null,
  today: string,
  settings: TraderSettings = DEFAULT_SETTINGS,
): PushAlert[] {
  const n = bars.length;
  if (n < 50 || bars[n - 1].day !== today) return [];
  const leans = new Map<string, ReturnType<typeof dayLean>>();
  const lean = (day: string) => leans.get(day) ?? leans.set(day, dayLean(higher, day)).get(day)!;
  const trend = higher.length ? (day: string) => leanSide(lean(day).lean) : null;
  const days = [...new Set(bars.map((b) => b.day))];
  const from = bars.findIndex((b) => b.day === days[Math.max(0, days.length - SESSIONS)]);
  const plays = playSessions(bars, from, n - 1, SOURCES, settings, vix, NIFTY_15M, NIFTY_OPTIONS, trend);
  const second = bars.findIndex((b) => b.day !== bars[0].day);
  const scores = second > 0 ? scorecard(playSessions(bars, second, n - 1, SOURCES, settings, vix, NIFTY_15M, NIFTY_OPTIONS, trend)) : [];

  const out: PushAlert[] = [];
  const recent = (i: number | undefined) => i !== undefined && i >= n - RECENT;
  for (const t of plays.find((d) => d.day === today)?.trades ?? []) {
    const p = t.plan;
    const what = p ? `${p.lots} × NIFTY ${p.strike} ${p.right}` : `NIFTY ${t.side === "up" ? "CE" : "PE"}`;
    const id = `NIFTY-15m-${bars[t.entryIndex].t}`;
    if (recent(t.entryIndex)) {
      const want = t.side === "up" ? "bull" : "bear";
      const of = (tf: string) => {
        const sum = higher.length ? lean(today).votes.filter((v) => v.tf === tf).reduce((a, v) => a + v.vote, 0) : 0;
        return sum > 0 ? "bull" : sum < 0 ? "bear" : want;
      };
      const g = gradeCall({
        side: t.side,
        daily: of("1d"),
        weekly: of("1wk"),
        price: t.entry,
        avg: sessionAverage(bars, t.entryIndex),
        volRank,
        record: scores.find((x) => x.name === t.name) ?? null,
      });
      if (g.grade !== "C")
        out.push({ tag: `${id}-in`, title: `BUY ${what} · ${g.grade}`, body: `${SETUP_LABEL[t.name]} at ${px(t.entry)} · SL ${px(t.stop)} · T1 ${px(t.t1)} · T2 ${px(t.target)}` });
    }
    if (recent(t.t1Index)) out.push({ tag: `${id}-t1`, title: `T1 hit · ${what}`, body: `Book ${p ? Math.ceil(p.lots / 2) : "half"} lot(s), move SL to cost (${px(t.entry)})` });
    if (recent(t.exitIndex) && t.result)
      out.push({
        tag: `${id}-out`,
        title: `${t.result === "target" ? "Target hit" : t.result === "stop" ? "SL hit" : t.result === "cost" ? "Out at cost" : "Exit"} · ${what}`,
        body: `Exit at ${px(t.exitPrice ?? 0)} · ≈ ₹${Math.round(t.rupees ?? 0).toLocaleString("en-IN")}`,
      });
  }
  return out;
}
