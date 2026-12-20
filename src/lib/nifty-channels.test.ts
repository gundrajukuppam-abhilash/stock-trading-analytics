import { describe, expect, it } from "vitest";
import {
  type Bar15,
  backtest,
  channelFromTaps,
  fallingChannel,
  type Channel,
  completed,
  intradayChannel,
  lineAt,
  manualChannel,
  parseYahoo15m,
  readSignals,
  risingChannel,
  triggers,
} from "./nifty-channels";

// 09:15 IST on 1 Dec 2026 (a Tuesday), in Unix seconds.
const T0 = Date.UTC(2026, 11, 1, 3, 45) / 1000;
const TIMES = Array.from({ length: 25 }, (_, i) => {
  const m = 9 * 60 + 15 + i * 15;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
});

/** Sessions of 25 candles following `price(i)`, with a small wiggle so swings form. */
function sessions(days: number, price: (i: number) => number): Bar15[] {
  const out: Bar15[] = [];
  for (let d = 0; d < days; d++) {
    const day = new Date(Date.UTC(2026, 11, 1 + d)).toISOString().slice(0, 10);
    for (let k = 0; k < 25; k++) {
      const i = out.length;
      const c = price(i);
      const o = price(i - 1);
      out.push({ t: T0 + d * 86400 + k * 900, day, time: TIMES[k], open: o, high: Math.max(o, c) + 3, low: Math.min(o, c) - 3, close: c });
    }
  }
  return out;
}
const zigzag = (i: number) => 25000 + i * 2 + 60 * Math.sin(i / 3);

describe("intraday data", () => {
  it("parses Yahoo 15-minute candles, dropping the 15:30 tick and gaps", () => {
    const ts = [T0, T0 + 900, T0 + 6 * 3600 + 15 * 60];
    const bars = parseYahoo15m({
      chart: { result: [{ timestamp: ts, indicators: { quote: [{ open: [1, null, 3], high: [2, 2, 3], low: [0.5, 1, 3], close: [1.5, 1.8, 3] }] } }] },
    });
    expect(bars).toHaveLength(1);
    expect(bars[0]).toMatchObject({ day: "2026-12-01", time: "09:15", close: 1.5 });
  });

  it("keeps only candles whose 15 minutes are over", () => {
    const bars = sessions(1, zigzag);
    expect(completed(bars, T0 + 899)).toHaveLength(0);
    expect(completed(bars, T0 + 900)).toHaveLength(1);
    expect(completed(bars, T0 + 86400)).toHaveLength(25);
  });
});

describe("channels", () => {
  const bars = sessions(30, zigzag);

  it("never use candles after the one they are drawn at", () => {
    for (const n of [300, 413, 600]) {
      expect(intradayChannel(bars.slice(0, n))).toEqual(intradayChannel(bars, n));
      expect(risingChannel(bars.slice(0, n))).toEqual(risingChannel(bars, n));
      expect(fallingChannel(bars.slice(0, n))).toEqual(fallingChannel(bars, n));
    }
  });

  it("finds a rising channel in a rising zigzag and contains the recent candles", () => {
    expect(fallingChannel(bars)).toBeNull();
    const ch = risingChannel(bars)!;
    expect(ch).not.toBeNull();
    expect(ch.m).toBeGreaterThan(0);
    for (let x = ch.i0; x < bars.length; x++) {
      const { low, up } = lineAt(ch, x);
      expect(bars[x].high).toBeLessThanOrEqual(up + 1e-6);
      expect(bars[x].close).toBeGreaterThanOrEqual(low - 30);
    }
  });

  it("finds a falling channel in a falling zigzag", () => {
    const down = sessions(30, (i) => 26000 - i * 2 + 60 * Math.sin(i / 3));
    expect(risingChannel(down)).toBeNull();
    expect(fallingChannel(down)!.m).toBeLessThan(0);
  });

  it("turns three taps into a channel: two set a line, the third the width", () => {
    const below = channelFromTaps(bars, [{ i: 10, price: 25100 }, { i: 0, price: 25000 }, { i: 5, price: 25450 }])!;
    expect(below).toEqual({ line: "bottom", t1: bars[0].t, p1: 25000, t2: bars[10].t, p2: 25100, width: 400 });
    const above = channelFromTaps(bars, [{ i: 0, price: 25500 }, { i: 10, price: 25400 }, { i: 10, price: 25100 }])!;
    expect(above).toMatchObject({ line: "top", width: 300 });
    expect(channelFromTaps(bars, [{ i: 3, price: 1 }, { i: 3, price: 2 }, { i: 5, price: 9 }])).toBeNull();
  });

  it("builds a hand-drawn channel from two points and a width", () => {
    const ch = manualChannel(bars, { line: "bottom", t1: bars[0].t, p1: 25000, t2: bars[10].t, p2: 25020, width: 500 })!;
    expect(ch.m).toBeCloseTo(2, 9);
    const at = lineAt(ch, 20);
    expect(at.low).toBeCloseTo(25040, 6);
    expect(at.up).toBeCloseTo(25540, 6);
    const top = manualChannel(bars, { line: "top", t1: bars[0].t, p1: 25500, t2: bars[10].t, p2: 25480, width: 300 })!;
    expect(lineAt(top, 0).low).toBeCloseTo(25200, 6);
    expect(manualChannel(bars, { line: "bottom", t1: 1, p1: 1, t2: 2, p2: 2, width: 5 })).toBeNull();
  });
});

describe("setups", () => {
  // A flat channel: bottom 1000, middle 1100, top 1200.
  const flat: Channel = { kind: "yours", i0: 0, m: 0, at: 1, low: 1000, up: 1200 };
  const bar = (o: number, h: number, l: number, c: number, time = "10:00"): Bar15 => ({ t: 0, day: "2026-12-01", time, open: o, high: h, low: l, close: c });

  it("reads each of the four setups", () => {
    const names = (b: Bar15, prev = 1150) => readSignals([bar(prev, prev, prev, prev), b], 1, flat).map((s) => s.name);
    expect(names(bar(1195, 1199, 1170, 1175))).toEqual(["TOP REJECTION"]);
    expect(names(bar(1005, 1030, 1002, 1025), 1050)).toEqual(["BOTTOM REJECTION"]);
    expect(names(bar(1080, 1120, 1075, 1115), 1090)).toEqual(["MIDDLE BREAK UP"]);
    expect(names(bar(1120, 1125, 1080, 1085), 1110)).toEqual(["MIDDLE BREAK DOWN"]);
  });

  it("sets entry, stop and target like the skill: stop beyond the candle, at least 20 points", () => {
    const [s] = readSignals([bar(1090, 1090, 1090, 1090), bar(1095, 1120, 1094, 1115)], 1, flat);
    expect(s).toMatchObject({ name: "MIDDLE BREAK UP", entry: 1115, target: 1200, tradable: true });
    expect(s.risk).toBe(Math.max(1115 - (1094 - 5), 20));
    expect(s.stop).toBe(1115 - s.risk);
    const [late] = readSignals([bar(1090, 1090, 1090, 1090), bar(1095, 1120, 1094, 1115, "14:45")], 1, flat);
    expect(late.tradable).toBe(false);
  });

  it("lists what the next close must do", () => {
    const t = triggers(flat, bar(1150, 1150, 1150, 1150), 2).map((x) => x.name);
    expect(t).toEqual(["MIDDLE BREAK DOWN", "TOP REJECTION", "BOTTOM REJECTION"]);
  });

  it("backtest exits at target or stop, counting a candle that touches both as the stop", () => {
    const day = (k: number, o: number, h: number, l: number, c: number): Bar15 => ({ ...bar(o, h, l, c, TIMES[k]), t: T0 + k * 900 });
    const run = (follow: Bar15) => {
      const b = [day(0, 1090, 1090, 1090, 1090), day(1, 1095, 1120, 1094, 1115), { ...follow, t: T0 + 2 * 900, time: TIMES[2] }];
      for (let k = 3; k < 25; k++) b.push(day(k, 1116, 1117, 1114, 1116));
      return backtest(b, () => flat, 1).trades.filter((t) => t.index === 1);
    };
    expect(run(bar(1115, 1205, 1110, 1200))[0]).toMatchObject({ result: "target", points: 85 });
    expect(run(bar(1115, 1205, 1050, 1100))[0]).toMatchObject({ result: "stop" });
    expect(run(bar(1115, 1118, 1112, 1116))[0]).toMatchObject({ result: "day end", points: 1 });
  });
});
