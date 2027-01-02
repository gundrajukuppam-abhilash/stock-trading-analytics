import { describe, expect, it } from "vitest";
import { bookUsed, buildPositions, capitalFlow, ledgerCapitalFlow, netCapitalMoves, openLegs, parseFundsStatement, parseOption, peakUsed, peakUsedBetween, roiReport, settlementRows } from "./roi";
import type { RoundTrip } from "./types";

const rt = (p: Partial<RoundTrip>): RoundTrip => ({
  symbol: "NIFTY26JAN22500CE",
  segment: "FO",
  instrument: "OPTION",
  direction: "LONG",
  quantity: 65,
  entryPrice: 100,
  exitPrice: 120,
  entryTime: "2026-12-01T04:00:00Z",
  exitTime: "2026-12-01T06:00:00Z",
  grossPnl: 1300,
  charges: 0,
  netPnl: 1300,
  holdingDays: 0,
  intraday: true,
  ...p,
});

describe("parseOption", () => {
  it("reads monthly and weekly symbols", () => {
    expect(parseOption("NIFTY26JAN22500CE")).toEqual({ underlying: "NIFTY", expiry: "26JAN", strike: 22500, type: "CE" });
    expect(parseOption("NIFTY2612222500PE")).toEqual({ underlying: "NIFTY", expiry: "26122", strike: 22500, type: "PE" });
  });
});

describe("used capital and ROI", () => {
  it("uses premium for bought options and does not double count reused money", () => {
    const a = rt({});
    const b = rt({ entryTime: "2026-12-01T06:00:00Z", exitTime: "2026-12-01T07:00:00Z" });
    const ps = buildPositions([a, b]);
    expect(ps.map((p) => p.strategy)).toEqual(["Long CE", "Long CE"]);
    expect(peakUsed(ps)).toBe(6500);
    const r = roiReport([a, b]);
    expect(r.roi).toBeCloseTo(2600 / 6500);
    expect(r.avgRet).toBeCloseTo(0.2);
  });

  it("adds overlapping trades", () => {
    const a = rt({});
    const b = rt({ symbol: "NIFTY26JAN22500PE", entryTime: "2026-12-01T05:00:00Z", exitTime: "2026-12-01T07:00:00Z", netPnl: -650 });
    expect(peakUsed(buildPositions([a, b]))).toBe(13000);
  });

  it("pairs a sold put with its hedge into a bull put spread with max-loss capital", () => {
    const short = rt({ symbol: "NIFTY26JAN22500PE", direction: "SHORT", entryPrice: 120, exitPrice: 80, netPnl: 2600 });
    const hedge = rt({ symbol: "NIFTY26JAN22300PE", entryPrice: 60, exitPrice: 40, netPnl: -1300 });
    const ps = buildPositions([short, hedge]);
    expect(ps).toHaveLength(1);
    expect(ps[0].strategy).toBe("Bull put spread");
    // Broker margin for a hedged spread is a share of the sold strike's value, not just the max loss.
    expect(ps[0].used).toBe(Math.round(22500 * 65 * 0.028));
    expect(ps[0].netPnl).toBe(1300);
  });

  it("covers sold legs with bought legs across partial fills of the same book", () => {
    const s1 = rt({ symbol: "NIFTY26JAN22500CE", direction: "SHORT", quantity: 130 });
    const s2 = rt({ symbol: "NIFTY26JAN22550CE", direction: "SHORT", quantity: 65 });
    const h = rt({ symbol: "NIFTY26JAN22700CE", quantity: 195, entryPrice: 30 });
    const hedged = bookUsed([s1, s2, h]);
    expect(hedged).toBeLessThan(0.03 * 22550 * 195);
    // Without the hedge the same sold legs need naked margin.
    expect(bookUsed([s1, s2])).toBeCloseTo(0.07 * (22500 * 130 + 22550 * 65));
  });

  it("counts a hedge bought before the period and closed after it", () => {
    const hedge = rt({ symbol: "NIFTY26JAN22700CE", entryPrice: 30, entryTime: "2026-11-28T04:00:00Z", exitTime: "2026-12-03T06:00:00Z" });
    const short = rt({ symbol: "NIFTY26JAN22500CE", direction: "SHORT", entryTime: "2026-12-01T04:00:00Z", exitTime: "2026-12-02T06:00:00Z" });
    const used = peakUsedBetween([hedge, short], "2026-12-01", "2026-12-01");
    expect(used).toBe(Math.round(22500 * 65 * 0.028));
    const r = roiReport([short], [], "2026-12-01", { allLegs: [hedge, short], periodEnd: "2026-12-02" });
    expect(r.positions).toHaveLength(0); // the spread closes on Dec 3
  });

  it("treats open lots as held until today", () => {
    const legs = openLegs([{ symbol: "NIFTY26JAN22500CE", segment: "FO", direction: "LONG", quantity: 65, price: 100, time: "2026-12-01T04:00:00Z" }]);
    expect(peakUsedBetween(legs, "2026-12-05", "2026-12-05")).toBe(6500);
  });
});

describe("funds statement", () => {
  it("keeps only deposits and withdrawals", () => {
    const rows = [
      ["particulars", "posting_date", "cost_center", "voucher_type", "debit", "credit", "net_balance"],
      ["Funds added using UPI", "2026-06-03", "", "Bank Receipts", "0", "50000", "50000"],
      ["Net obligation for Equity F&O", "2026-06-04", "", "Book Voucher", "1200", "0", "48800"],
      ["Payout of 40000", "2026-10-04", "", "Bank Payments", "40000", "0", "8800"],
    ];
    const { moves } = parseFundsStatement(rows);
    expect(moves.map((m) => m.amount)).toEqual([50000, -40000]);
  });

  it("reads daily cash from the ledger, adding back margin blocked", () => {
    const rows = [
      ["Ledger for Equity"],
      ["particulars", "posting_date", "cost_center", "voucher_type", "debit", "credit", "net_balance"],
      ["Opening Balance", "", "", "", "", "", "100000"],
      ["Net obligation for Equity F&O", "2026-06-02", "", "Book Voucher", "2000", "0", "98000"],
      ["Span margin blocked for NSE F&O", "2026-06-02", "", "Delivery Voucher", "30000", "0", "68000"],
      ["Span margin reversed for NSE F&O", "2026-06-03", "", "Delivery Voucher", "0", "30000", "98000"],
      ["Funds auto-settled to the primary bank account", "2026-06-05", "", "Bank Payments", "98000", "0", "0"],
      ["Funds added using UPI", "2026-06-06", "", "Bank Receipts", "0", "50000", "50000"],
      ["Closing Balance", "", "", "", "", "", "50000"],
    ];
    const r = parseFundsStatement(rows);
    expect(r.skipped).toBe(0);
    expect(r.moves.map((m) => m.amount)).toEqual([-98000, 50000]);
    expect(r.obligations).toEqual([{ date: "2026-06-02", amount: -2000 }]);
    expect(r.balances.find((b) => b.date === "2026-06-02")?.blocked).toBe(30000);
    expect(r.balances).toEqual([
      { date: "2026-06-01", cash: 100000 },
      { date: "2026-06-02", cash: 98000, blocked: 30000 },
      { date: "2026-06-03", cash: 98000 },
      { date: "2026-06-05", cash: 0 },
      { date: "2026-06-06", cash: 50000 },
    ]);
    const f = ledgerCapitalFlow({ balances: r.balances, capitalToday: 450000, today: "2026-06-10", moves: r.moves, dailyPnl: [{ date: "2026-06-08", pnl: 1000 }], from: "2026-06-01", to: "2026-06-05" });
    expect(f.start).toBe(100000);
    expect(f.now).toBe(0);
    expect(f.settled).toBe(98000); // only half came back, so it stays a settlement
    // Today's cash is the last balance plus later P&L; the rest of today's capital is pledged.
    expect(f.pledged).toBe(450000 - 51000);
  });
  it("splits share buys and open F&O premium out of fees", () => {
    const rows = [
      ["particulars", "posting_date", "cost_center", "voucher_type", "debit", "credit", "net_balance"],
      ["Opening Balance", "", "", "", "", "", "100000"],
      ["Net obligation for Equity F&O", "2026-06-29", "", "Book Voucher", "0", "500", "100500"],
      ["Net settlement for Equity with settlement number: 1", "2026-06-30", "", "Book Voucher", "40000", "0", "60500"],
      ["AMC for Demat Account", "2026-06-30", "", "Journal Entry", "88.5", "0", "60411.5"],
      ["Span margin blocked for NSE F&O", "2026-06-30", "", "Delivery Voucher", "10000", "0", "50411.5"],
    ];
    const r = parseFundsStatement(rows);
    expect(r.equity).toEqual([{ date: "2026-06-30", amount: -40000 }]);
    // Sold a spread for +500 premium; it closes next month, so no P&L yet.
    const f = ledgerCapitalFlow({ balances: r.balances, capitalToday: 60411.5, today: "2026-06-30", moves: [], dailyPnl: [], from: "2026-06-29", to: "2026-06-30", obligations: r.obligations, equity: r.equity });
    expect(f.stocks).toBe(-40000);
    expect(f.openTrades).toBe(500);
    expect(f.other).toBe(-88.5);
    expect(f.blocked).toBe(10000);
    expect(f.now).toBe(60411.5);
  });

  it("nets Zerodha settlements against money added back, and same-day in-and-out", () => {
    const moves = [
      { date: "2026-06-05", amount: -120000.5, note: "Funds auto-settled to the primary bank account" }, // Friday
      { date: "2026-06-08", amount: 60000, note: "Funds added using UPI" }, // Monday, split in two
      { date: "2026-06-08", amount: 59000, note: "Funds added using UPI" },
      { date: "2026-06-10", amount: -2000, note: "Payout of 2000" },
      { date: "2026-06-12", amount: 40000, note: "Funds added using UPI" },
      { date: "2026-06-12", amount: -40000, note: "Payout of 40000" },
      { date: "2026-06-30", amount: -9000, note: "Funds transferred back as part of quarterly settlement" },
    ];
    const { list, hidden } = netCapitalMoves(moves);
    expect(list.map((m) => [m.date, m.kind, m.amount])).toEqual([
      ["2026-06-05", "settleDiff", -1000.5],
      ["2026-06-10", "withdraw", -2000],
      ["2026-06-30", "settled", -9000],
    ]);
    expect(hidden).toHaveLength(5);
    // Netting never changes the total.
    expect(list.reduce((s, m) => s + m.amount, 0)).toBeCloseTo(moves.reduce((s, m) => s + m.amount, 0), 2);
    const f = capitalFlow(100000, moves, [], "2026-06-01", "2026-06-30");
    expect([f.added, f.withdrawn, f.settled, f.settleDiff]).toEqual([0, 2000, 9000, -1000.5]);
    expect(f.start - f.withdrawn - f.settled + f.settleDiff).toBeCloseTo(f.now, 2);
  });

  it("works back to the starting capital", () => {
    const f = capitalFlow(300000, [{ date: "2026-06-03", amount: 50000, note: "" }, { date: "2026-10-04", amount: -40000, note: "" }], [{ date: "2026-07-01", pnl: 10000 }], "2026-04-01", "2027-01-02");
    expect(f.start).toBe(280000);
    expect(f.series[f.series.length - 1].capital).toBe(300000);
  });
});

describe("settlementRows", () => {
  it("pairs each settlement with what came back", () => {
    const rows = settlementRows([
      { date: "2026-04-03", amount: -10500, note: "Funds auto-settled to the primary bank account" },
      { date: "2026-04-04", amount: 10000, note: "Funds added using UPI" },
      { date: "2026-07-03", amount: -5000, note: "Funds transferred back as part of quarterly settlement" },
    ]);
    expect(rows).toEqual([
      { date: "2026-04-03", sent: 10500, back: 10000, backDates: ["2026-04-04"], diff: -500 },
      { date: "2026-07-03", sent: 5000, back: 0, backDates: [], diff: -5000 },
    ]);
  });
});

