import type { Trade } from "./types";

/**
 * Deterministic, made-up sample data so the dashboard can be explored without
 * a Zerodha account. Everything here is fictional.
 */

function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

const STOCKS: [string, number][] = [
  ["RELIANCE", 2900], ["TCS", 3900], ["INFY", 1600], ["HDFCBANK", 1650], ["ICICIBANK", 1200],
  ["SBIN", 800], ["TATAMOTORS", 950], ["ITC", 460], ["ADANIENT", 3000], ["ZOMATO", 230],
  ["BAJFINANCE", 7000], ["LT", 3500],
];

function isoIst(date: Date, h: number, m: number): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), h, m) - 5.5 * 3600_000);
  return d.toISOString();
}

function tradingDays(start: Date, count: number): Date[] {
  const out: Date[] = [];
  const d = new Date(start);
  while (out.length < count) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.push(new Date(d));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

export function demoTrades(): Trade[] {
  const rand = rng(42);
  const days = tradingDays(new Date(Date.UTC(2026, 3, 1)), 170);
  const trades: Trade[] = [];
  let id = 100000;

  const push = (symbol: string, exchange: string, segment: Trade["segment"], side: Trade["side"], quantity: number, price: number, time: string) =>
    trades.push({
      tradeId: String(id++),
      orderId: String(id * 7),
      symbol,
      exchange,
      segment,
      side,
      quantity,
      price: Math.round(price * 20) / 20,
      time,
      source: "upload",
    });

  days.forEach((day, i) => {
    // Intraday equity, a couple of days a week; busy days slightly worse.
    if (rand() < 0.45) {
      const n = 1 + Math.floor(rand() * 4);
      for (let k = 0; k < n; k++) {
        const [sym, base] = STOCKS[Math.floor(rand() * STOCKS.length)];
        const qty = Math.max(1, Math.round(50000 / base));
        const entry = base * (0.95 + rand() * 0.1);
        const edge = n >= 3 ? -0.0025 : 0.0008;
        const exit = entry * (1 + edge + (rand() - 0.5) * 0.02);
        const short = rand() < 0.3;
        push(sym, "NSE", "EQ", short ? "SELL" : "BUY", qty, entry, isoIst(day, 9, 20 + k * 5));
        push(sym, "NSE", "EQ", short ? "BUY" : "SELL", qty, short ? 2 * entry - exit : exit, isoIst(day, 14, 10 + k * 5));
      }
    }

    // NIFTY options buying — mostly small losses, occasional big wins.
    if (rand() < 0.35) {
      const strike = 22000 + Math.round(rand() * 20) * 100;
      const sym = `NIFTY26${String(day.getUTCMonth() + 1).padStart(2, "0")}${strike}${rand() < 0.5 ? "CE" : "PE"}`;
      const entry = 80 + rand() * 120;
      const win = rand() < 0.32;
      const exit = win ? entry * (1.3 + rand() * 1.2) : entry * (0.45 + rand() * 0.4);
      push(sym, "NFO", "FO", "BUY", 75 * (1 + Math.floor(rand() * 3)), entry, isoIst(day, 10, 5));
      push(sym, "NFO", "FO", "SELL", trades[trades.length - 1].quantity, exit, isoIst(day, win ? 13 : 11, 40));
    }

    // Swing / delivery trades held for days to months; losers held longer.
    if (i % 6 === 0 && i + 3 < days.length) {
      const [sym, base] = STOCKS[Math.floor(rand() * STOCKS.length)];
      const qty = Math.max(1, Math.round(100000 / base));
      const entry = base * (0.9 + rand() * 0.2);
      const win = rand() < 0.55;
      const hold = win ? 3 + Math.floor(rand() * 10) : 8 + Math.floor(rand() * 40);
      const exitDay = days[Math.min(i + hold, days.length - 1)];
      const exit = entry * (win ? 1.03 + rand() * 0.09 : 0.9 + rand() * 0.07);
      push(sym, "NSE", "EQ", "BUY", qty, entry, isoIst(day, 11, 0));
      if (exitDay !== days[days.length - 1] || rand() < 0.5) push(sym, "NSE", "EQ", "SELL", qty, exit, isoIst(exitDay, 12, 30));
    }
  });

  return trades.sort((a, b) => a.time.localeCompare(b.time));
}

export const demoOverview = {
  profile: { user_id: "DEMO01", user_name: "Demo Trader", email: "demo@example.com", broker: "ZERODHA", exchanges: [], products: [] },
  margins: {
    equity: {
      net: 184520.4,
      available: { cash: 150000, live_balance: 184520.4, collateral: 45000, opening_balance: 150000 },
      utilised: { debits: 10479.6, m2m_realised: 0, m2m_unrealised: 0, span: 0, exposure: 0 },
    },
  },
  holdings: [
    { tradingsymbol: "HDFCBANK", exchange: "NSE", isin: "", quantity: 40, t1_quantity: 0, average_price: 1540, last_price: 1712.5, close_price: 1698, pnl: 6900, day_change: 14.5, day_change_percentage: 0.85 },
    { tradingsymbol: "INFY", exchange: "NSE", isin: "", quantity: 60, t1_quantity: 0, average_price: 1710, last_price: 1588.2, close_price: 1601, pnl: -7308, day_change: -12.8, day_change_percentage: -0.8 },
    { tradingsymbol: "ITC", exchange: "NSE", isin: "", quantity: 200, t1_quantity: 0, average_price: 412, last_price: 468.3, close_price: 465.1, pnl: 11260, day_change: 3.2, day_change_percentage: 0.69 },
    { tradingsymbol: "LT", exchange: "NSE", isin: "", quantity: 15, t1_quantity: 0, average_price: 3420, last_price: 3611, close_price: 3590, pnl: 2865, day_change: 21, day_change_percentage: 0.58 },
  ],
  positions: {
    net: [
      { tradingsymbol: "NIFTY2612222500CE", exchange: "NFO", product: "NRML", quantity: 75, average_price: 112.4, last_price: 131.05, pnl: 1398.75, m2m: 1398.75, realised: 0, unrealised: 1398.75, value: -8430 },
    ],
    day: [],
  },
  orders: [
    { order_id: "1", status: "COMPLETE", status_message: null, tradingsymbol: "NIFTY2612222500CE", exchange: "NFO", transaction_type: "BUY", order_type: "LIMIT", product: "NRML", quantity: 75, filled_quantity: 75, price: 112.4, average_price: 112.4, order_timestamp: "2026-12-11 10:02:11" },
    { order_id: "2", status: "REJECTED", status_message: "Insufficient funds", tradingsymbol: "BANKNIFTY26DECFUT", exchange: "NFO", transaction_type: "BUY", order_type: "MARKET", product: "NRML", quantity: 30, filled_quantity: 0, price: 0, average_price: 0, order_timestamp: "2026-12-11 10:15:40" },
  ],
  trades: [],
};
