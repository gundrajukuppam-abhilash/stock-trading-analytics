import { type Candle, istTime } from "./candles";
import { istDate } from "./instruments";
import { type AlgoTrade, type StrategyConfig, contextLookup } from "./strategy";

/**
 * User-written signal strategies.
 *
 * A strategy is two plain-text rules on 15-minute candles, one for Buy CE and one for Buy PE,
 * e.g. `crosses_above(ema(9), ema(21)) and close > vwap`. A rule is checked on each closed
 * candle; when it's true the signal fires at that close. Stop is the signal candle's low/high
 * (or 1.5 × ATR), target is the R multiple from the scan settings, squared off intraday.
 * The parser is a small hand-written one: rules are never passed to eval.
 */

export interface RuleStrategy {
  id: string;
  name: string;
  /** Rule for a bullish call (Buy CE). Empty = never. */
  ce: string;
  /** Rule for a bearish call (Buy PE). Empty = never. */
  pe: string;
  stop: "candle" | "atr";
  builtIn?: boolean;
}

export const DEFAULT_RULE_STRATEGIES: RuleStrategy[] = [
  {
    id: "ema-cross",
    name: "EMA 9/21 cross",
    ce: "crosses_above(ema(9), ema(21)) and close > vwap",
    pe: "crosses_below(ema(9), ema(21)) and close < vwap",
    stop: "atr",
    builtIn: true,
  },
  {
    id: "rsi-momentum",
    name: "RSI momentum",
    ce: "crosses_above(rsi(14), 60) and close > ema(50)",
    pe: "crosses_below(rsi(14), 40) and close < ema(50)",
    stop: "atr",
    builtIn: true,
  },
  {
    id: "vwap-bounce",
    name: "VWAP bounce",
    ce: "low <= vwap and close > vwap and close > open and close > ema(50)",
    pe: "high >= vwap and close < vwap and close < open and close < ema(50)",
    stop: "candle",
    builtIn: true,
  },
  {
    id: "range-breakout",
    name: "20-candle breakout",
    ce: "close > highest(20) and volume > 1.5 * avg_volume(20)",
    pe: "close < lowest(20) and volume > 1.5 * avg_volume(20)",
    stop: "candle",
    builtIn: true,
  },
];

export const EXAMPLE_RULE: Pick<RuleStrategy, "ce" | "pe"> = {
  ce: "close > pdh and rsi(14) > 55",
  pe: "close < pdl and rsi(14) < 45",
};

/** Words a rule can use, for the help line. */
export const RULE_HELP =
  "open high low close volume vwap pdh pdl pdc day_high day_low orh orl · ema(n) sma(n) rsi(n) atr(n) highest(n) lowest(n) avg_volume(n) prev(x) · crosses_above(a, b) crosses_below(a, b) · daily_bias weekly_bias (1 bull, -1 bear) · > < >= <= == and or not + - * /";

// ---------------------------------------------------------------------------
// Parser

type Tok = { t: "num"; v: number } | { t: "id"; v: string } | { t: "op"; v: string };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  const re = /\s*(?:(\d+(?:\.\d+)?|\.\d+)|([A-Za-z_][A-Za-z0-9_]*)|(>=|<=|==|!=|&&|\|\||[-+*/()<>,!]))/y;
  let i = 0;
  while (i < src.length) {
    if (/^\s*$/.test(src.slice(i))) break;
    re.lastIndex = i;
    const m = re.exec(src);
    if (!m) throw new Error(`Can't read "${src.slice(i).trim().slice(0, 12)}"`);
    if (m[1]) out.push({ t: "num", v: Number(m[1]) });
    else if (m[2]) {
      const w = m[2].toLowerCase();
      out.push(w === "and" || w === "or" || w === "not" ? { t: "op", v: w } : { t: "id", v: w });
    } else {
      const op = m[3] === "&&" ? "and" : m[3] === "||" ? "or" : m[3] === "!" ? "not" : m[3];
      out.push({ t: "op", v: op });
    }
    i = re.lastIndex;
  }
  return out;
}

export type Node =
  | { k: "num"; v: number }
  | { k: "var"; name: string }
  | { k: "call"; name: string; args: Node[] }
  | { k: "un"; op: string; a: Node }
  | { k: "bin"; op: string; a: Node; b: Node };

const VARS = new Set(["open", "high", "low", "close", "volume", "vwap", "pdh", "pdl", "pdc", "day_high", "day_low", "day_open", "orh", "orl", "daily_bias", "weekly_bias"]);
const NUM_FNS: Record<string, number> = { ema: 1, sma: 1, rsi: 1, atr: 1, highest: 1, lowest: 1, avg_volume: 1 };
const NODE_FNS: Record<string, number> = { crosses_above: 2, crosses_below: 2, prev: 1 };

export function parseRule(src: string): Node | null {
  const toks = tokenize(src);
  if (!toks.length) return null;
  let p = 0;
  const peek = () => toks[p];
  const isOp = (v: string) => peek()?.t === "op" && peek()!.v === v;
  const expect = (v: string) => {
    if (!isOp(v)) throw new Error(`Expected "${v}"`);
    p++;
  };

  const orE = (): Node => {
    let a = andE();
    while (isOp("or")) {
      p++;
      a = { k: "bin", op: "or", a, b: andE() };
    }
    return a;
  };
  const andE = (): Node => {
    let a = notE();
    while (isOp("and")) {
      p++;
      a = { k: "bin", op: "and", a, b: notE() };
    }
    return a;
  };
  const notE = (): Node => {
    if (isOp("not")) {
      p++;
      return { k: "un", op: "not", a: notE() };
    }
    return cmpE();
  };
  const cmpE = (): Node => {
    const a = sumE();
    const t = peek();
    if (t?.t === "op" && [">", "<", ">=", "<=", "==", "!="].includes(t.v)) {
      p++;
      return { k: "bin", op: t.v, a, b: sumE() };
    }
    return a;
  };
  const sumE = (): Node => {
    let a = termE();
    while (isOp("+") || isOp("-")) {
      const op = toks[p++].v as string;
      a = { k: "bin", op, a, b: termE() };
    }
    return a;
  };
  const termE = (): Node => {
    let a = unE();
    while (isOp("*") || isOp("/")) {
      const op = toks[p++].v as string;
      a = { k: "bin", op, a, b: unE() };
    }
    return a;
  };
  const unE = (): Node => {
    if (isOp("-")) {
      p++;
      return { k: "un", op: "-", a: unE() };
    }
    return primary();
  };
  const primary = (): Node => {
    const t = toks[p++];
    if (!t) throw new Error("Rule ends too early");
    if (t.t === "num") return { k: "num", v: t.v };
    if (t.t === "op" && t.v === "(") {
      const e = orE();
      expect(")");
      return e;
    }
    if (t.t === "id") {
      if (isOp("(")) {
        p++;
        const args: Node[] = [];
        if (!isOp(")")) {
          args.push(orE());
          while (isOp(",")) {
            p++;
            args.push(orE());
          }
        }
        expect(")");
        const want = NUM_FNS[t.v] ?? NODE_FNS[t.v];
        if (want === undefined) throw new Error(`Unknown function "${t.v}"`);
        if (args.length !== want) throw new Error(`${t.v}() takes ${want} value${want > 1 ? "s" : ""}`);
        if (t.v in NUM_FNS) {
          const n = args[0];
          if (n.k !== "num" || n.v < 1 || n.v > 200 || !Number.isInteger(n.v)) throw new Error(`${t.v}() needs a whole number 1–200`);
        }
        return { k: "call", name: t.v, args };
      }
      if (!VARS.has(t.v)) throw new Error(`Unknown word "${t.v}"`);
      return { k: "var", name: t.v };
    }
    throw new Error(`Unexpected "${t.v}"`);
  };

  const node = orE();
  if (p < toks.length) throw new Error(`Unexpected "${(toks[p] as Tok).v}"`);
  return node;
}

/** Returns an error message, or null when both rules read fine. */
export function validateStrategy(s: Pick<RuleStrategy, "ce" | "pe">): string | null {
  for (const [label, src] of [["Buy CE", s.ce], ["Buy PE", s.pe]] as const) {
    try {
      parseRule(src);
    } catch (e) {
      return `${label}: ${(e as Error).message}`;
    }
  }
  if (!s.ce.trim() && !s.pe.trim()) return "Write at least one rule";
  return null;
}

// ---------------------------------------------------------------------------
// Evaluation

interface Series {
  candles: Candle[];
  vars: Record<string, number[]>;
  cache: Map<string, number[]>;
}

function buildSeries(daily: Candle[], m15: Candle[]): Series {
  const lookup = contextLookup(daily);
  const n = m15.length;
  const mk = () => new Array<number>(n).fill(NaN);
  const vars: Record<string, number[]> = {
    open: m15.map((c) => c.open),
    high: m15.map((c) => c.high),
    low: m15.map((c) => c.low),
    close: m15.map((c) => c.close),
    volume: m15.map((c) => c.volume ?? 0),
    vwap: mk(), pdh: mk(), pdl: mk(), pdc: mk(), day_high: mk(), day_low: mk(), day_open: mk(), orh: mk(), orl: mk(), daily_bias: mk(), weekly_bias: mk(),
  };
  const sortedDaily = [...daily].sort((a, b) => a.time.localeCompare(b.time));
  const dDates = sortedDaily.map((d) => istDate(d.time));
  let day = "";
  let pv = 0, vol = 0, hi = -Infinity, lo = Infinity, dOpen = NaN, orh = -Infinity, orl = Infinity;
  let ctx: ReturnType<typeof lookup>;
  let pdc = NaN;
  const biasNum = (b?: string) => (b === "bull" ? 1 : b === "bear" ? -1 : 0);
  for (let i = 0; i < n; i++) {
    const c = m15[i];
    const d = istDate(c.time);
    if (d !== day) {
      day = d;
      pv = 0; vol = 0; hi = -Infinity; lo = Infinity; dOpen = c.open; orh = -Infinity; orl = Infinity;
      ctx = lookup(d);
      let k = -1;
      for (let j = dDates.length - 1; j >= 0; j--) if (dDates[j] < d) { k = j; break; }
      pdc = k >= 0 ? sortedDaily[k].close : NaN;
    }
    const tp = (c.high + c.low + c.close) / 3;
    const v = c.volume || 0;
    pv += tp * (v || 1);
    vol += v || 1; // index candles carry no volume: fall back to a plain average price
    hi = Math.max(hi, c.high);
    lo = Math.min(lo, c.low);
    const t = istTime(c.time);
    if (t < "09:30") {
      orh = Math.max(orh, c.high);
      orl = Math.min(orl, c.low);
    }
    vars.vwap[i] = pv / vol;
    vars.day_high[i] = hi;
    vars.day_low[i] = lo;
    vars.day_open[i] = dOpen;
    vars.orh[i] = t < "09:30" || orh === -Infinity ? NaN : orh;
    vars.orl[i] = t < "09:30" || orl === Infinity ? NaN : orl;
    vars.pdh[i] = ctx?.pdh ?? NaN;
    vars.pdl[i] = ctx?.pdl ?? NaN;
    vars.pdc[i] = pdc;
    vars.daily_bias[i] = biasNum(ctx?.dailyBias);
    vars.weekly_bias[i] = biasNum(ctx?.weeklyBias);
  }
  return { candles: m15, vars, cache: new Map() };
}

function indicator(s: Series, name: string, len: number): number[] {
  const key = `${name}:${len}`;
  const hit = s.cache.get(key);
  if (hit) return hit;
  const { close, high, low, volume } = s.vars;
  const n = close.length;
  const out = new Array<number>(n).fill(NaN);
  if (name === "sma" || name === "avg_volume") {
    const src = name === "sma" ? close : volume;
    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += src[i];
      if (i >= len) sum -= src[i - len];
      if (i >= len - 1) out[i] = sum / len;
    }
  } else if (name === "ema") {
    const k = 2 / (len + 1);
    let e = NaN;
    for (let i = 0; i < n; i++) {
      e = i === 0 ? close[0] : close[i] * k + e * (1 - k);
      if (i >= len - 1) out[i] = e;
    }
  } else if (name === "rsi") {
    let g = 0, l = 0;
    for (let i = 1; i < n; i++) {
      const ch = close[i] - close[i - 1];
      const up = Math.max(ch, 0), dn = Math.max(-ch, 0);
      if (i <= len) {
        g += up / len;
        l += dn / len;
      } else {
        g = (g * (len - 1) + up) / len;
        l = (l * (len - 1) + dn) / len;
      }
      if (i >= len) out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    }
  } else if (name === "atr") {
    let a = NaN;
    for (let i = 0; i < n; i++) {
      const tr = i === 0 ? high[0] - low[0] : Math.max(high[i] - low[i], Math.abs(high[i] - close[i - 1]), Math.abs(low[i] - close[i - 1]));
      a = i === 0 ? tr : i < len ? (a * i + tr) / (i + 1) : (a * (len - 1) + tr) / len;
      if (i >= len - 1) out[i] = a;
    }
  } else if (name === "highest" || name === "lowest") {
    // Over the previous `len` candles, not counting the current one, so `close > highest(20)` is a breakout.
    for (let i = len; i < n; i++) {
      let m = name === "highest" ? -Infinity : Infinity;
      for (let j = i - len; j < i; j++) m = name === "highest" ? Math.max(m, high[j]) : Math.min(m, low[j]);
      out[i] = m;
    }
  }
  s.cache.set(key, out);
  return out;
}

function evalNode(node: Node, s: Series, i: number): number {
  if (i < 0) return NaN;
  switch (node.k) {
    case "num":
      return node.v;
    case "var":
      return s.vars[node.name][i];
    case "un": {
      const a = evalNode(node.a, s, i);
      return node.op === "-" ? -a : truthy(a) ? 0 : 1;
    }
    case "call": {
      if (node.name in NUM_FNS) return indicator(s, node.name, (node.args[0] as { v: number }).v)[i];
      if (node.name === "prev") return evalNode(node.args[0], s, i - 1);
      const [a, b] = node.args;
      const a0 = evalNode(a, s, i - 1), b0 = evalNode(b, s, i - 1), a1 = evalNode(a, s, i), b1 = evalNode(b, s, i);
      if ([a0, b0, a1, b1].some(Number.isNaN)) return 0;
      return node.name === "crosses_above" ? +(a0 <= b0 && a1 > b1) : +(a0 >= b0 && a1 < b1);
    }
    case "bin": {
      if (node.op === "and") return +(truthy(evalNode(node.a, s, i)) && truthy(evalNode(node.b, s, i)));
      if (node.op === "or") return +(truthy(evalNode(node.a, s, i)) || truthy(evalNode(node.b, s, i)));
      const a = evalNode(node.a, s, i), b = evalNode(node.b, s, i);
      if (Number.isNaN(a) || Number.isNaN(b)) return NaN;
      switch (node.op) {
        case "+": return a + b;
        case "-": return a - b;
        case "*": return a * b;
        case "/": return b === 0 ? NaN : a / b;
        case ">": return +(a > b);
        case "<": return +(a < b);
        case ">=": return +(a >= b);
        case "<=": return +(a <= b);
        case "==": return +(a === b);
        case "!=": return +(a !== b);
      }
    }
  }
  return NaN;
}

const truthy = (x: number) => !Number.isNaN(x) && x !== 0;

/** Runs a rule strategy over the candles, with the same trade handling as the Algo strategy. */
export function simulateRules(
  symbol: string,
  daily: Candle[],
  m15: Candle[],
  strat: RuleStrategy,
  cfg: StrategyConfig,
  opts: { liveDate?: string } = {},
): AlgoTrade[] {
  const candles = [...m15].sort((a, b) => a.time.localeCompare(b.time));
  if (!candles.length) return [];
  const ce = cfg.direction !== "short" ? safeParse(strat.ce) : null;
  const pe = cfg.direction !== "long" ? safeParse(strat.pe) : null;
  if (!ce && !pe) return [];
  const s = buildSeries(daily, candles);
  const atr = indicator(s, "atr", 14);
  const trades: AlgoTrade[] = [];
  let open: AlgoTrade | null = null;
  let day = "";
  let count = 0;

  const finish = (t: AlgoTrade, time: string, price: number, reason: NonNullable<AlgoTrade["exitReason"]>) => {
    t.exitTime = time;
    t.exitPrice = round(price);
    t.exitReason = reason;
    t.pnl = round((t.direction === "LONG" ? price - t.entryPrice : t.entryPrice - price) * t.quantity);
    trades.push(t);
  };

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const d = istDate(c.time);
    const t = istTime(c.time);
    if (d !== day) {
      if (open) {
        const last = candles[i - 1];
        finish(open, last.time, last.close, "square_off");
        open = null;
      }
      day = d;
      count = 0;
    }

    if (open) {
      const long = open.direction === "LONG";
      if (long ? c.low <= open.stop : c.high >= open.stop) {
        finish(open, c.time, (long ? c.open < open.stop : c.open > open.stop) ? c.open : open.stop, "stop");
        open = null;
      } else if (long ? c.high >= open.target : c.low <= open.target) {
        finish(open, c.time, (long ? c.open > open.target : c.open < open.target) ? c.open : open.target, "target");
        open = null;
      } else if (t >= cfg.squareOff) {
        finish(open, c.time, c.close, "square_off");
        open = null;
      }
      continue;
    }

    if (count >= cfg.maxTradesPerDay || t < cfg.entryFrom || t > cfg.entryTo) continue;
    const wb = s.vars.weekly_bias[i], db = s.vars.daily_bias[i];
    const longOk = !!ce && (!cfg.useWeeklyBias || wb === 1) && (!cfg.useDailyBias || db === 1);
    const shortOk = !!pe && (!cfg.useWeeklyBias || wb === -1) && (!cfg.useDailyBias || db === -1);
    let dir: "LONG" | "SHORT" | null = null;
    if (longOk && truthy(evalNode(ce!, s, i))) dir = "LONG";
    else if (shortOk && truthy(evalNode(pe!, s, i))) dir = "SHORT";
    if (!dir) continue;

    const long = dir === "LONG";
    const entry = c.close;
    const stop = strat.stop === "atr" && !Number.isNaN(atr[i]) ? entry + (long ? -1.5 : 1.5) * atr[i] : long ? c.low : c.high;
    const risk = Math.abs(entry - stop);
    if (risk <= entry * 0.0005) continue;
    const quantity = Math.floor(cfg.riskPerTrade / risk);
    if (quantity < 1) continue;
    const bias = (x: number) => (x === 1 ? "bull" : x === -1 ? "bear" : "neutral") as AlgoTrade["weeklyBias"];
    open = {
      symbol,
      date: d,
      direction: dir,
      quantity,
      entryTime: c.time,
      entryPrice: entry,
      stop: round(stop),
      target: round(long ? entry + risk * cfg.targetR : entry - risk * cfg.targetR),
      signal: `${strat.name}: ${long ? strat.ce : strat.pe}`,
      weeklyBias: bias(wb),
      dailyBias: bias(db),
      pnl: null,
    };
    count++;
  }

  if (open) {
    if (open.date === opts.liveDate) {
      open.exitReason = "open";
      trades.push(open);
    } else {
      const last = candles[candles.length - 1];
      finish(open, last.time, last.close, "square_off");
    }
  }
  return trades;
}

function safeParse(src: string): Node | null {
  try {
    return parseRule(src);
  } catch {
    return null;
  }
}

const round = (n: number) => Math.round(n * 100) / 100;
