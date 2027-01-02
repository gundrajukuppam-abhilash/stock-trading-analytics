import { describe, expect, it } from "vitest";
import { buildPositions, capitalFlow, parseFundsStatement, parseOption, peakUsed, roiReport } from "./roi";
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
    expect(parseOption("NIFTY26JAN22500CE")).toEqual({ underlying: "NIFTY", strike: 22500, type: "CE" });
    expect(parseOption("NIFTY2612222500PE")).toEqual({ underlying: "NIFTY", strike: 22500, type: "PE" });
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
    expect(ps[0].used).toBe(200 * 65 - 60 * 65);
    expect(ps[0].netPnl).toBe(1300);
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

  it("works back to the starting capital", () => {
    const f = capitalFlow(300000, [{ date: "2026-06-03", amount: 50000, note: "" }, { date: "2026-10-04", amount: -40000, note: "" }], [{ date: "2026-07-01", pnl: 10000 }], "2026-04-01", "2027-01-02");
    expect(f.start).toBe(280000);
    expect(f.series[f.series.length - 1].capital).toBe(300000);
  });
});
