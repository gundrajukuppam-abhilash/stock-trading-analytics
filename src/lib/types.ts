export type Segment = "EQ" | "FO" | "CDS" | "COM";
export type Side = "BUY" | "SELL";

/** One executed fill, normalised from either the Kite API or a Console tradebook CSV. */
export interface Trade {
  /** Exchange trade id (unique per exchange). */
  tradeId: string;
  orderId: string;
  symbol: string;
  exchange: string;
  segment: Segment;
  side: Side;
  quantity: number;
  price: number;
  /** ISO timestamp. */
  time: string;
  source: "kite" | "upload";
}

/** A matched entry + exit (FIFO). */
export interface RoundTrip {
  symbol: string;
  segment: Segment;
  instrument: "EQUITY" | "FUTURE" | "OPTION";
  direction: "LONG" | "SHORT";
  quantity: number;
  entryPrice: number;
  exitPrice: number;
  entryTime: string;
  exitTime: string;
  grossPnl: number;
  charges: number;
  netPnl: number;
  /** Calendar days between entry and exit (0 = same day). */
  holdingDays: number;
  intraday: boolean;
}

export interface OpenLot {
  symbol: string;
  segment: Segment;
  direction: "LONG" | "SHORT";
  quantity: number;
  price: number;
  time: string;
  /** Order the lot came from (brokerage is charged per order, not per fill). */
  orderId?: string;
}
