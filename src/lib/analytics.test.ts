import { describe, expect, it } from "vitest";
import { analyze, matchTrades } from "./analytics";
import { estimateCharges } from "./charges";
import { demoTrades } from "./demo";
import { fromKiteTrades } from "./kite-adapters";
import { mergeTrades, parseConsoleTradebook, parseCsv } from "./tradebook";
import type { Trade } from "./types";

let n = 0;
const t = (symbol: string, side: Trade["side"], quantity: number, price: number, time: string, segment: Trade["segment"] = "EQ"): Trade => ({
  tradeId: String(++n),
  orderId: "o",
  symbol,
  exchange: segment === "EQ" ? "NSE" : "NFO",
  segment,
  side,
  quantity,
  price,
  time: new Date(`${time}+05:30`).toISOString(),
  source: "upload",
});

describe("parseCsv", () => {
  it("handles quotes, escaped quotes and CRLF", () => {
    expect(parseCsv('a,b\r\n"x, y","he said ""hi"""\r\n')).toEqual([
      ["a", "b"],
      ["x, y", 'he said "hi"'],
    ]);
  });
});

describe("parseConsoleTradebook", () => {
  const csv = [
    "symbol,isin,trade_date,exchange,segment,series,trade_type,auction,quantity,price,trade_id,order_id,order_execution_time",
    "INFY,INE009A01021,2024-04-01,NSE,EQ,EQ,buy,false,10.000000,1500.50,111,900,2024-04-01T09:15:32",
    "INFY,INE009A01021,2024-04-03,NSE,EQ,EQ,sell,false,10.000000,1550.00,112,901,2024-04-03T10:00:00",
    "NIFTY24APR22500CE,,2024-04-02,NFO,FO,,buy,false,50,100,113,902,2024-04-02T09:30:00",
    "BAD,,2024-04-02,NSE,EQ,,hold,false,1,1,114,903,",
  ].join("\n");

  it("parses rows, maps segments and IST times", () => {
    const { trades, skipped } = parseConsoleTradebook(csv);
    expect(skipped).toBe(1);
    expect(trades).toHaveLength(3);
    expect(trades[0]).toMatchObject({ symbol: "INFY", side: "BUY", quantity: 10, price: 1500.5, segment: "EQ" });
    expect(trades[0].time).toBe("2024-04-01T03:45:32.000Z");
    expect(trades[2].segment).toBe("FO");
  });

  it("rejects files that are not tradebooks", () => {
    expect(() => parseConsoleTradebook("foo,bar\n1,2")).toThrow(/Console tradebook/);
  });
});

describe("matchTrades", () => {
  it("matches FIFO across partial fills", () => {
    const { roundTrips, openLots } = matchTrades([
      t("ABC", "BUY", 10, 100, "2024-01-01T10:00:00"),
      t("ABC", "BUY", 10, 110, "2024-01-02T10:00:00"),
      t("ABC", "SELL", 15, 120, "2024-01-05T10:00:00"),
    ]);
    expect(roundTrips.map((r) => [r.quantity, r.entryPrice, r.grossPnl, r.holdingDays])).toEqual([
      [10, 100, 200, 4],
      [5, 110, 50, 3],
    ]);
    expect(openLots).toEqual([expect.objectContaining({ quantity: 5, price: 110, direction: "LONG" })]);
  });

  it("handles intraday equity shorts", () => {
    const { roundTrips } = matchTrades([
      t("ABC", "SELL", 10, 100, "2024-01-01T09:20:00"),
      t("ABC", "BUY", 10, 95, "2024-01-01T14:00:00"),
    ]);
    expect(roundTrips[0]).toMatchObject({ direction: "SHORT", grossPnl: 50, intraday: true });
  });

  it("treats overnight equity sells without a buy as pre-existing holdings", () => {
    const { roundTrips, unmatchedSells } = matchTrades([
      t("OLD", "SELL", 10, 100, "2024-01-01T10:00:00"),
      t("OLD", "BUY", 10, 90, "2024-01-03T10:00:00"),
    ]);
    expect(roundTrips).toHaveLength(0);
    expect(unmatchedSells).toHaveLength(1);
  });

  it("allows overnight F&O shorts", () => {
    const { roundTrips } = matchTrades([
      t("NIFTYFUT", "SELL", 50, 22000, "2024-01-01T10:00:00", "FO"),
      t("NIFTYFUT", "BUY", 50, 21900, "2024-01-04T10:00:00", "FO"),
    ]);
    expect(roundTrips[0]).toMatchObject({ direction: "SHORT", grossPnl: 5000, instrument: "FUTURE", intraday: false });
  });
});

describe("estimateCharges", () => {
  it("charges options a flat ₹20 per leg plus levies", () => {
    const c = estimateCharges({ instrument: "OPTION", intraday: true, segment: "FO", buyValue: 5000, sellValue: 6000 });
    expect(c).toBeCloseTo(60.91, 1); // ₹40 brokerage + 0.15% STT on the sell + levies + GST
    // Before 1 Apr 2026, STT on sold options was 0.1%.
    const old = estimateCharges({ instrument: "OPTION", intraday: true, segment: "FO", buyValue: 5000, sellValue: 6000, date: "2026-03-31" });
    expect(c - old).toBeCloseTo(3, 5);
  });
  it("charges brokerage once per order, not per fill", () => {
    const fill = (id: string, side: "BUY" | "SELL", qty: number, price: number, time: string) => ({ tradeId: id, orderId: side === "BUY" ? "o1" : "o2", symbol: "NIFTY26JAN22500CE", exchange: "NFO", segment: "FO" as const, side, quantity: qty, price, time, source: "upload" as const });
    const a = analyze([
      fill("1", "BUY", 65, 100, "2026-12-01T04:00:00Z"),
      fill("2", "BUY", 65, 100, "2026-12-01T04:00:01Z"),
      fill("3", "SELL", 130, 110, "2026-12-01T05:00:00Z"),
    ]);
    expect(a.roundTrips).toHaveLength(2);
    const one = estimateCharges({ instrument: "OPTION", intraday: true, segment: "FO", buyValue: 13000, sellValue: 14300, brokerage: 40 });
    expect(a.roundTrips.reduce((s, r) => s + r.charges, 0)).toBeCloseTo(one, 1);
  });
  it("uses the funds statement's actual charges for days it covers", () => {
    const fill = (id: string, order: string, sym: string, side: "BUY" | "SELL", price: number, time: string) => ({ tradeId: id, orderId: order, symbol: sym, exchange: "NFO", segment: "FO" as const, side, quantity: 65, price, time, source: "upload" as const });
    const trades = [
      fill("1", "a", "NIFTY26JAN22500CE", "BUY", 100, "2026-12-01T04:00:00Z"),
      fill("2", "b", "NIFTY26JAN22500CE", "SELL", 120, "2026-12-01T05:00:00Z"),
      fill("3", "c", "NIFTY26JAN22600CE", "BUY", 80, "2026-12-02T04:00:00Z"),
      fill("4", "d", "NIFTY26JAN22600CE", "SELL", 70, "2026-12-02T05:00:00Z"),
    ];
    // Made-up obligations: day 1 charges 61.50, day 2 charges 55.25. Day 3 has no ledger.
    const ledger = new Map([
      ["2026-12-01", 65 * 20 - 61.5],
      ["2026-12-02", -65 * 10 - 55.25],
    ]);
    const a = analyze(trades, undefined, ledger);
    expect(a.roundTrips[0].charges).toBeCloseTo(61.5, 2);
    expect(a.roundTrips[1].charges).toBeCloseTo(55.25, 2);
    expect(a.roundTrips[0].netPnl).toBeCloseTo(1300 - 61.5, 2);
    // Without a ledger the estimate is used.
    expect(analyze(trades).roundTrips[0].charges).not.toBeCloseTo(61.5, 2);
  });
  it("keeps the estimate when a day's obligation can't be right", () => {
    const fill = (id: string, side: "BUY" | "SELL", price: number, time: string) => ({ tradeId: id, orderId: id, symbol: "NIFTY26JAN22500CE", exchange: "NFO", segment: "FO" as const, side, quantity: 65, price, time, source: "upload" as const });
    const trades = [fill("1", "BUY", 100, "2026-12-01T04:00:00Z"), fill("2", "SELL", 120, "2026-12-01T05:00:00Z")];
    const est = analyze(trades).roundTrips[0].charges;
    // An obligation above sell − buy would mean negative charges: ignored.
    expect(analyze(trades, undefined, new Map([["2026-12-01", 2000]])).roundTrips[0].charges).toBeCloseTo(est, 1);
  });
  it("has zero brokerage on equity delivery (STT dominates)", () => {
    const c = estimateCharges({ instrument: "EQUITY", intraday: false, segment: "EQ", buyValue: 100000, sellValue: 100000 });
    expect(c).toBeGreaterThan(200); // 0.1% STT each side
    expect(c).toBeLessThan(240);
  });
});

describe("analyze", () => {
  it("computes summary stats and drawdown", () => {
    const a = analyze([
      t("A", "BUY", 1, 100, "2024-01-01T10:00:00"),
      t("A", "SELL", 1, 200, "2024-01-01T11:00:00"), // +100
      t("B", "BUY", 1, 100, "2024-01-02T10:00:00"),
      t("B", "SELL", 1, 40, "2024-01-02T11:00:00"), // -60
      t("C", "BUY", 1, 100, "2024-01-03T10:00:00"),
      t("C", "SELL", 1, 70, "2024-01-03T11:00:00"), // -30
    ]);
    expect(a.summary.trades).toBe(3);
    expect(a.summary.grossPnl).toBe(10);
    expect(a.summary.wins).toBe(1);
    expect(a.daily.map((d) => d.date)).toEqual(["2024-01-01", "2024-01-02", "2024-01-03"]);
    expect(a.summary.maxDrawdown).toBeCloseTo(a.daily[2].cumulative - a.daily[0].cumulative, 2);
    expect(a.summary.longestLossStreak).toBe(2);
  });

  it("produces insights on the demo dataset", () => {
    const a = analyze(demoTrades());
    expect(a.summary.trades).toBeGreaterThan(100);
    expect(a.insights.length).toBeGreaterThan(3);
    expect(a.byHolding.map((g) => g.key)[0]).toBe("Intraday");
  });
});

describe("Kite API trades", () => {
  it("converts and dedupes against an uploaded tradebook", () => {
    const kite = fromKiteTrades([
      {
        trade_id: "113",
        order_id: "902",
        exchange: "NFO",
        tradingsymbol: "NIFTY24APR22500CE",
        average_price: 100,
        quantity: 50,
        transaction_type: "BUY",
        fill_timestamp: "2024-04-02 09:30:00",
        exchange_timestamp: "2024-04-02 09:30:00",
      },
    ]);
    expect(kite[0]).toMatchObject({ segment: "FO", time: "2024-04-02T04:00:00.000Z" });
    const uploaded = parseConsoleTradebook(
      "symbol,trade_date,exchange,segment,trade_type,quantity,price,trade_id,order_id,order_execution_time\n" +
        "NIFTY24APR22500CE,2024-04-02,NFO,FO,buy,50,100,113,902,2024-04-02T09:30:00",
    ).trades;
    expect(mergeTrades(uploaded, kite)).toHaveLength(1);
  });
});
