import { describe, expect, it } from "vitest";
import { parseTradebookRows } from "./tradebook";

describe("parseTradebookRows", () => {
  it("finds the header below Console's XLSX account lines", () => {
    const rows = [
      ["", "Client ID", "AB1234"],
      ["", "Tradebook for Equity"],
      ["", "Symbol", "ISIN", "Trade Date", "Exchange", "Segment", "Series", "Trade Type", "Auction", "Quantity", "Price", "Trade ID", "Order ID", "Order Execution Time"],
      ["", "INFY", "X", "2026-12-30T00:00:00", "NSE", "EQ", "EQ", "buy", "false", "10", "1600", "T3", "O3", "2026-12-30T09:30:00"],
    ];
    const { trades } = parseTradebookRows(rows);
    expect(trades).toHaveLength(1);
    expect(trades[0].time).toBe("2026-12-30T04:00:00.000Z");
    expect(trades[0].side).toBe("BUY");
  });
});
