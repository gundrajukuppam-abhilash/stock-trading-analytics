import { describe, expect, it } from "vitest";
import type { Bar15 } from "./nifty-channels";
import { stepLive } from "./plan-live";
import type { Trade } from "./strategy-plans";

const bar = (i: number, o: number, h: number, l: number, c: number): Bar15 => ({
  t: 1000 + i * 900,
  day: "2027-01-01",
  time: `${String(9 + Math.floor((15 + i * 15) / 60)).padStart(2, "0")}:${String((15 + i * 15) % 60).padStart(2, "0")}`,
  open: o,
  high: h,
  low: l,
  close: c,
});
const plan = (level: number): Trade => ({
  title: "BULL PUT SPREAD",
  tone: "pos",
  legs: "Sell 25100 PE · Buy 24900 PE",
  rows: [],
  size: { lots: 8, text: "" },
  note: "",
  lines: [],
  track: { side: "up", level, confirm: level, stop: level - 20, t1: level + 50, t2: level + 100 },
});
const opts = (today: Bar15[], level = 25140, spot = today[today.length - 1].close) => ({ day: "2027-01-01", strategy: "spread", fresh: [plan(level)], today, spot, lastTime: "15:15" });

describe("stepLive", () => {
  it("waits, follows fresh levels, then locks on touch + green close", () => {
    const b = [bar(0, 25200, 25210, 25180, 25190)];
    let v = stepLive(null, opts(b));
    expect(v.status).toMatch(/Waiting for a dip to 25,140/);
    // Level moves while waiting: plan follows it.
    b.push(bar(1, 25190, 25195, 25150, 25160));
    v = stepLive(v.rec, opts(b, 25150));
    expect(v.trades[0].track!.level).toBe(25150);
    expect(v.status).toMatch(/Touched 25,150/);
    b.push(bar(2, 25152, 25175, 25148, 25170));
    v = stepLive(v.rec, opts(b, 25150));
    expect(v.rec.lock?.entryPx).toBe(25170);
    expect(v.event?.title).toMatch(/Triggered/);
    // Fresh levels change: the locked trade stays.
    b.push(bar(3, 25170, 25205, 25165, 25200));
    v = stepLive(v.rec, opts(b, 25190));
    expect(v.trades[0].track!.level).toBe(25150);
    expect(v.status).toMatch(/T1 hit/);
    b.push(bar(4, 25200, 25260, 25195, 25255));
    v = stepLive(v.rec, opts(b, 25190));
    expect(v.rec.lock?.result).toBe("target");
    expect(v.status).toMatch(/T2 hit/);
    // Next candle: next plan takes over, last one summarised.
    b.push(bar(5, 25255, 25260, 25240, 25250));
    v = stepLive(v.rec, opts(b, 25220));
    expect(v.rec.lock).toBeUndefined();
    expect(v.rec.prev).toMatch(/T2 hit/);
    expect(v.trades[0].track!.level).toBe(25220);
  });
  it("does not trigger on candles before the plan was first shown", () => {
    const b = [bar(0, 25150, 25180, 25135, 25175), bar(1, 25175, 25200, 25170, 25195)];
    const v = stepLive(null, opts(b));
    expect(v.rec.lock).toBeUndefined();
  });
  it("stops on a close below the stop, to cost after T1", () => {
    const b = [bar(0, 25160, 25165, 25150, 25155)];
    let v = stepLive(null, opts(b));
    b.push(bar(1, 25150, 25160, 25138, 25158));
    v = stepLive(v.rec, opts(b));
    expect(v.rec.lock).toBeDefined();
    b.push(bar(2, 25158, 25160, 25110, 25115));
    v = stepLive(v.rec, opts(b));
    expect(v.rec.lock?.result).toBe("stop");
  });
});
