import { segmentFromExchange } from "./instruments";
import type { Trade } from "./types";

/** Shape of a trade as returned by Kite's GET /trades (subset). */
export interface KiteTradeLike {
  trade_id: string;
  order_id: string;
  exchange: string;
  tradingsymbol: string;
  average_price: number;
  quantity: number;
  transaction_type: "BUY" | "SELL";
  fill_timestamp: string;
  exchange_timestamp: string | null;
}

/** Kite timestamps are "YYYY-MM-DD HH:MM:SS" in IST. */
function kiteTime(s: string): string {
  return new Date(`${s.replace(" ", "T")}+05:30`).toISOString();
}

export function fromKiteTrades(trades: KiteTradeLike[]): Trade[] {
  return trades.map((t) => ({
    tradeId: t.trade_id,
    orderId: t.order_id,
    symbol: t.tradingsymbol.toUpperCase(),
    exchange: t.exchange,
    segment: segmentFromExchange(t.exchange),
    side: t.transaction_type,
    quantity: t.quantity,
    price: t.average_price,
    time: kiteTime(t.exchange_timestamp ?? t.fill_timestamp),
    source: "kite",
  }));
}
