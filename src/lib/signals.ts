import { type Candle, istTime } from "./candles";
import { istDate } from "./instruments";
import { type RuleStrategy, simulateRules } from "./rule-strategy";
import { type AlgoTrade, type Bias, type DayContext, type StrategyConfig, contextLookup, simulate } from "./strategy";

/**
 * Signal scanner: runs the multi-timeframe price-action strategy (strategy.ts)
 * over recent candles for one symbol and summarises where it stands.
 * Read-only analysis; never places orders.
 */

export type EntryMode = StrategyConfig["entry"] | "both" | "all";

export type SetupState =
  | "long_active" // a long signal fired this session and hasn't hit stop/target
  | "short_active"
  | "watch_long" // bullish weekly + daily bias: a 15m close above PDH would trigger
  | "watch_short"
  | "none"; // biases disagree: the strategy stays out

export interface ScanResult {
  symbol: string;
  lastPrice: number;
  /** % change from the previous daily close. */
  changePct: number | null;
  /** IST date of the latest 15-minute session in the data. */
  sessionDate: string;
  /** Whether that session is still trading (signals can still fire today). */
  live: boolean;
  /** Bias and PDH/PDL for the session the setup applies to: today while live, otherwise the next session. */
  context: DayContext | null;
  contextFor: "today" | "next";
  /** Where the last price sits against those levels. */
  position: "above_pdh" | "below_pdl" | "inside" | null;
  setup: SetupState;
  /** All signals in the scanned window, oldest first. */
  trades: AlgoTrade[];
  latest: AlgoTrade | null;
}

/** Market hours in IST. */
export const MARKET_OPEN = "09:15";
export const MARKET_CLOSE = "15:30";

export function marketIsOpen(now = new Date()): boolean {
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  const dow = ist.getUTCDay();
  if (dow === 0 || dow === 6) return false;
  const t = ist.toISOString().slice(11, 16);
  return t >= MARKET_OPEN && t < MARKET_CLOSE;
}

/** Next weekday after an IST date (holidays aren't known, so this may be a market holiday). */
export function nextWeekday(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  do d.setUTCDate(d.getUTCDate() + 1);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6);
  return d.toISOString().slice(0, 10);
}

const biasAgrees = (ctx: DayContext, want: Bias, cfg: StrategyConfig) =>
  (!cfg.useWeeklyBias || ctx.weeklyBias === want) && (!cfg.useDailyBias || ctx.dailyBias === want);

export function scanSymbol(
  symbol: string,
  daily: Candle[],
  m15: Candle[],
  cfg: StrategyConfig,
  mode: EntryMode | RuleStrategy,
  now = new Date(),
): ScanResult | null {
  if (!m15.length || !daily.length) return null;
  const sortedM15 = [...m15].sort((a, b) => a.time.localeCompare(b.time));
  const sortedDaily = [...daily].sort((a, b) => a.time.localeCompare(b.time));
  const lastCandle = sortedM15[sortedM15.length - 1];
  const sessionDate = istDate(lastCandle.time);
  const today = istDate(now.toISOString());
  const live = sessionDate === today && marketIsOpen(now) && istTime(lastCandle.time) < MARKET_CLOSE;

  const liveDate = live ? sessionDate : undefined;
  let trades: AlgoTrade[];
  if (typeof mode === "object") trades = simulateRules(symbol, sortedDaily, sortedM15, mode, cfg, { liveDate });
  else {
    const modes: StrategyConfig["entry"][] =
      mode === "all" ? ["pdhl_breakout", "inside_bar", "pdhl_trap", "orb"] : mode === "both" ? ["pdhl_breakout", "inside_bar"] : [mode];
    trades = modes
      .flatMap((entry) => simulate(symbol, sortedDaily, sortedM15, { ...cfg, entry }, { liveDate }))
      .sort((a, b) => a.entryTime.localeCompare(b.entryTime));
  }

  const lookup = contextLookup(sortedDaily);
  const contextFor = live ? "today" : "next";
  const context = lookup(live ? sessionDate : nextWeekday(sessionDate)) ?? null;

  const lastPrice = lastCandle.close;
  // Previous close: the last daily candle dated before the latest session.
  const prev = [...sortedDaily].reverse().find((d) => istDate(d.time) < sessionDate);
  const changePct = prev ? ((lastPrice - prev.close) / prev.close) * 100 : null;

  const position = context ? (lastPrice > context.pdh ? "above_pdh" : lastPrice < context.pdl ? "below_pdl" : "inside") : null;

  const latest = trades.length ? trades[trades.length - 1] : null;
  let setup: SetupState = "none";
  const active = trades.filter((t) => t.exitReason === "open").pop();
  if (active) setup = active.direction === "LONG" ? "long_active" : "short_active";
  else if (context && cfg.direction !== "short" && biasAgrees(context, "bull", cfg)) setup = "watch_long";
  else if (context && cfg.direction !== "long" && biasAgrees(context, "bear", cfg)) setup = "watch_short";

  return { symbol, lastPrice, changePct, sessionDate, live, context, contextFor, position, setup, trades, latest };
}

/** Sort key: live trades first, then fresh signals from the latest session, then setups, then the rest. */
export function scanRank(r: ScanResult): number {
  if (r.setup === "long_active" || r.setup === "short_active") return 0;
  if (r.latest && r.latest.date === r.sessionDate) return 1;
  if (r.setup === "watch_long" || r.setup === "watch_short") return 2;
  return 3;
}
