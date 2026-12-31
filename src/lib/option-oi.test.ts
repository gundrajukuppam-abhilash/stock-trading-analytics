import { describe, expect, it } from "vitest";
import { type OiCandle, type StrikeRow, bias, blockStarts, cellRead, classify, findSpikes, oiChecks, readout, sortSpikes, toBlocks, walls } from "./option-oi";

// Real Kite 5-min candles, NIFTY 5 Jan 2027 25100 PE, 31 Dec 2026 09:15–11:45.
const pe25100: OiCandle[] = [
  ["09:15", 155.8, 11035375, 6311890],
  ["09:20", 140.65, 8259420, 6675630],
  ["09:25", 116.9, 6175000, 7318155],
  ["09:30", 115.55, 4032990, 7861815],
  ["09:35", 123.85, 6466850, 8132865],
  ["09:40", 116.8, 4045080, 8346585],
  ["09:45", 132.7, 5200715, 8674380],
  ["09:50", 117.95, 3137745, 8824660],
  ["09:55", 130.95, 6378970, 8052980],
  ["10:00", 128.7, 4461015, 8338980],
  ["10:05", 117.35, 5674305, 8846695],
  ["10:10", 104.85, 3406260, 8661770],
  ["10:15", 114.75, 2956070, 8608470],
  ["10:20", 118.85, 2520115, 8782475],
  ["10:25", 123, 2116985, 8964670],
  ["10:30", 140.7, 6063525, 8835970],
  ["10:35", 134.5, 3243500, 8795280],
  ["10:40", 130.5, 3157375, 9003800],
  ["10:45", 121.6, 3550560, 9002240],
  ["10:50", 113.6, 3210025, 8949720],
  ["10:55", 116.2, 2255890, 9449830],
  ["11:00", 115.6, 2894255, 9631635],
  ["11:05", 113.5, 2967900, 9954165],
  ["11:10", 117.95, 2082405, 9829040],
  ["11:15", 117.7, 2080260, 9850555],
  ["11:20", 124.3, 2707770, 10013185],
  ["11:25", 128.4, 3865355, 9858095],
  ["11:30", 130.85, 3063970, 9960405],
  ["11:35", 136.3, 3797560, 9650420],
  ["11:40", 127, 2878460, 9586785],
  ["11:45", 125.85, 2155270, 9512230],
].map(([time, close, volume, oi]) => ({ time: time as string, close: close as number, volume: volume as number, oi: oi as number }));

describe("classify", () => {
  it("uses the standard buildup terms, read for a buyer", () => {
    expect(classify("CE", 1, 1)).toEqual({ kind: "LB", lean: "CE" });
    expect(classify("PE", 1, 1)).toEqual({ kind: "LB", lean: "PE" });
    expect(classify("CE", 1, -1)).toEqual({ kind: "SB", lean: "PE" });
    expect(classify("PE", 1, -1)).toEqual({ kind: "SB", lean: "CE" });
    expect(classify("CE", -1, 1)).toEqual({ kind: "SC", lean: "CE" });
    expect(classify("PE", -1, 1)).toEqual({ kind: "SC", lean: "PE" });
    expect(classify("CE", -1, -1)).toEqual({ kind: "LU", lean: "PE" });
    expect(classify("PE", -1, -1)).toEqual({ kind: "LU", lean: "CE" });
    expect(classify("CE", 0, 1)).toBeNull();
  });
});

describe("findSpikes", () => {
  it("flags the big 5-min OI jumps and labels them", () => {
    const s = findSpikes(25100, "PE", pe25100, 6000000);
    const byTime = Object.fromEntries(s.map((x) => [x.time, x]));
    expect(byTime["09:55"].kind).toBe("SC");
    expect(byTime["09:55"].lean).toBe("PE");
    expect(byTime["10:05"].kind).toBe("SB");
    expect(byTime["10:05"].lean).toBe("CE");
    expect(byTime["09:25"].kind).toBe("SB");
    // Small moves are not spikes.
    expect(byTime["09:40"]).toBeUndefined();
    for (const x of s) expect(x.oiTimes).toBeGreaterThanOrEqual(2.5);
  });

  it("needs a few candles first", () => {
    expect(findSpikes(25100, "PE", pe25100.slice(0, 3), null)).toEqual([]);
  });

  it("marks a spike with thin volume as Watch", () => {
    const c = pe25100.map((x) => ({ ...x }));
    c[10].volume = 100;
    const s = findSpikes(25100, "PE", c, null).find((x) => x.time === "10:05")!;
    expect(s.lowVolume).toBe(true);
    expect(s.lean).toBe("watch");
  });

  it("sorts newest first", () => {
    const s = sortSpikes(findSpikes(25100, "PE", pe25100, null));
    expect(s[0].time > s[s.length - 1].time).toBe(true);
  });
});

const side = (oi: number, prevOi: number) => ({ symbol: "", token: 0, last: 1, prevClose: 1, volume: 1, oi, prevOi });
// 31 Dec 2026 11:54 snapshot (lakh), spot 25,089.
const rows: StrikeRow[] = [
  [24900, 4.1, 3.0, 56.2, 37.5],
  [24950, 3.3, 1.6, 25.2, 12.9],
  [25000, 27.1, 21.0, 86.6, 48.5],
  [25050, 16.9, 8.3, 49.2, 16.2],
  [25100, 73.3, 39.2, 96.1, 43.4],
  [25150, 45.0, 26.2, 32.9, 13.1],
  [25200, 104.4, 79.1, 68.2, 59.2],
  [25250, 47.4, 36.6, 16.2, 15.2],
  [25300, 109.6, 92.5, 30.6, 29.6],
  [25400, 101.7, 91.5, 32.4, 32.0],
].map(([strike, ce, cePrev, pe, pePrev]) => ({ strike, ce: side(ce * 1e5, cePrev * 1e5), pe: side(pe * 1e5, pePrev * 1e5) }));

describe("walls", () => {
  it("finds the floor and ceiling near the money", () => {
    const w = walls(rows, 25089);
    expect(w.atm).toBe(25100);
    expect(w.floor).toEqual([25000, 25100]);
    expect(w.ceiling).toEqual([25200, 25300]);
    expect(Math.round(w.floorAdded! / 1e5)).toBe(91);
    expect(w.pcr).toBeGreaterThan(0.8);
    expect(w.pcr).toBeLessThan(1.2);
  });

  it("gives a plain read and OI checks", () => {
    const w = walls(rows, 25089);
    const r = readout(w)!;
    expect(r.headline).toBe("Range day. Writers are boxing Nifty between 25,000 and 25,300.");
    expect(r.ce).toContain("25,050–25,100");
    const c = oiChecks(rows, 25089, w, []);
    expect(c.ce[0].ok).toBe(true);
    expect(c.ce[2].ok).toBe(true);
    expect(c.pe[0].ok).toBe(true);
  });
});

describe("OI through the day", () => {
  // Real 31 Dec 2026 30-min closes for NIFTY 5 Jan 25100 CE (premium, OI), yesterday's close first.
  const ce = [
    [167, 3947320], [181.2, 6050265], [196.55, 6158425], [160.5, 6781515], [170.9, 6461260], [156.15, 7275255],
    [150.15, 7580430], [168.55, 7660315], [265.6, 3946930], [206, 3746665],
  ];
  const times = ["09:15", "09:45", "10:15", "10:45", "11:15", "11:45", "12:15", "12:45", "13:15"];
  const candles: OiCandle[] = times.map((t, i) => ({ time: t, close: ce[i + 1][0], volume: 1, oi: ce[i + 1][1] }));

  it("groups candles into blocks and tags each one", () => {
    const b = toBlocks("CE", candles, ce[0][1], ce[0][0], 30);
    expect(b.map((x) => x.start)).toEqual(times);
    expect(b[0].tag).toBe("LB"); // +21 L, premium up
    expect(b[1].tag).toBe("LB"); // +1.1 L
    expect(b[2].tag).toBe("SB");
    expect(b[7].tag).toBe("SC"); // −37 L as Nifty broke 25,200
    expect(Math.round(b[7].oiChange / 1e5)).toBe(-37);
    // Under 1 lakh is not tagged.
    expect(toBlocks("CE", candles, ce[0][1], ce[0][0], 30)[6].tag).toBeNull();
  });

  it("puts 5-min candles into the right 15-min block", () => {
    const five: OiCandle[] = [
      { time: "09:15", close: 10, volume: 1, oi: 100 },
      { time: "09:20", close: 11, volume: 1, oi: 300000 },
      { time: "09:30", close: 9, volume: 1, oi: 500000 },
    ];
    const b = toBlocks("PE", five, 0, 10, 15);
    expect(b.map((x) => [x.start, x.oiChange, x.tag])).toEqual([
      ["09:15", 300000, "LB"],
      ["09:30", 200000, "SB"],
    ]);
    expect(blockStarts("09:30", 15)).toEqual(["09:15", "09:30"]);
  });

  it("reads a strike from its call and put tags", () => {
    expect(cellRead("SC", "SB")).toBe("Strong bull");
    expect(cellRead("LB", "LU")).toBe("Bull");
    expect(cellRead("SB", "LB")).toBe("Strong bear");
    expect(cellRead("LU", "SC")).toBe("Bear");
    expect(cellRead("LB", "LB")).toBe("Volatile");
    expect(cellRead("SB", "SB")).toBe("Range");
    expect(cellRead("SC", null)).toBe("Bull");
    expect(cellRead(null, "LB")).toBe("Bear");
    expect(cellRead(null, null)).toBeNull();
  });

  it("weighs OI pointing to CE against OI pointing to PE", () => {
    const b = bias([
      { right: "CE", tag: "SC", oiChange: -30e5 },
      { right: "PE", tag: "SB", oiChange: 20e5 },
      { right: "PE", tag: "LB", oiChange: 10e5 },
      { right: "CE", tag: null, oiChange: 50e5 },
    ]);
    expect(b).toEqual({ label: "Bullish", ceSide: 50e5, peSide: 10e5, pct: 83 });
    expect(bias([]).label).toBe("Neutral");
  });
});
