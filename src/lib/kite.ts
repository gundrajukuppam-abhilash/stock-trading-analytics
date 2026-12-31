import "server-only";
import { createHash } from "node:crypto";

/** Minimal Kite Connect v3 client — only the read-only endpoints this app needs. */

const API = "https://api.kite.trade";
export const KITE_LOGIN_URL = "https://kite.zerodha.com/connect/login";

export function kiteConfig() {
  const apiKey = process.env.KITE_API_KEY;
  const apiSecret = process.env.KITE_API_SECRET;
  if (!apiKey || !apiSecret) throw new Error("KITE_API_KEY and KITE_API_SECRET must be set");
  return { apiKey, apiSecret };
}

export class KiteError extends Error {
  constructor(message: string, public status: number, public errorType?: string) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit & { accessToken?: string } = {}): Promise<T> {
  const { apiKey } = kiteConfig();
  const headers: Record<string, string> = { "X-Kite-Version": "3" };
  if (init.accessToken) headers.Authorization = `token ${apiKey}:${init.accessToken}`;
  if (init.body) headers["Content-Type"] = "application/x-www-form-urlencoded";

  const res = await fetch(API + path, { ...init, headers, cache: "no-store" });
  const json = (await res.json().catch(() => ({}))) as {
    status?: string;
    data?: T;
    message?: string;
    error_type?: string;
  };
  if (!res.ok || json.status !== "success") {
    throw new KiteError(json.message ?? `Kite API error (${res.status})`, res.status, json.error_type);
  }
  return json.data as T;
}

export interface KiteSessionData {
  user_id: string;
  user_name: string;
  user_shortname: string;
  email: string;
  broker: string;
  access_token: string;
}

/** Exchange the one-time request_token from the login redirect for an access token. */
export function createSession(requestToken: string) {
  const { apiKey, apiSecret } = kiteConfig();
  const checksum = createHash("sha256").update(apiKey + requestToken + apiSecret).digest("hex");
  return call<KiteSessionData>("/session/token", {
    method: "POST",
    body: new URLSearchParams({ api_key: apiKey, request_token: requestToken, checksum }).toString(),
  });
}

export function invalidateSession(accessToken: string) {
  const { apiKey } = kiteConfig();
  const qs = new URLSearchParams({ api_key: apiKey, access_token: accessToken });
  return call<boolean>(`/session/token?${qs}`, { method: "DELETE", accessToken });
}

export const kite = {
  profile: (t: string) => call<KiteProfile>("/user/profile", { accessToken: t }),
  margins: (t: string) => call<KiteMargins>("/user/margins", { accessToken: t }),
  holdings: (t: string) => call<KiteHolding[]>("/portfolio/holdings", { accessToken: t }),
  positions: (t: string) => call<{ net: KitePosition[]; day: KitePosition[] }>("/portfolio/positions", { accessToken: t }),
  orders: (t: string) => call<KiteOrder[]>("/orders", { accessToken: t }),
  trades: (t: string) => call<KiteTrade[]>("/trades", { accessToken: t }),
  /** Last traded price + instrument token, e.g. ["NSE:INFY"]. Needs market-data access on the Kite app. */
  ltp: (t: string, instruments: string[]) =>
    call<Record<string, { instrument_token: number; last_price: number }>>(
      `/quote/ltp?${instruments.map((i) => `i=${encodeURIComponent(i)}`).join("&")}`,
      { accessToken: t },
    ),
  /** Last price with today's OHLC; `ohlc.close` is the previous session's close. */
  ohlc: (t: string, instruments: string[]) =>
    call<Record<string, { instrument_token: number; last_price: number; ohlc: { open: number; high: number; low: number; close: number } }>>(
      `/quote/ohlc?${instruments.map((i) => `i=${encodeURIComponent(i)}`).join("&")}`,
      { accessToken: t },
    ),
  /** Full quote: last price, volume, open interest and previous close. Up to 500 instruments. */
  quote: (t: string, instruments: string[]) =>
    call<Record<string, KiteQuote>>(`/quote?${instruments.map((i) => `i=${encodeURIComponent(i)}`).join("&")}`, { accessToken: t }),
  /** Candles with open interest as a 7th column (F&O contracts). */
  historicalOi: (t: string, token: number, interval: string, from: string, to: string) =>
    call<{ candles: [string, number, number, number, number, number, number][] }>(
      `/instruments/historical/${token}/${interval}?${new URLSearchParams({ from, to, oi: "1" })}`,
      { accessToken: t },
    ),
  /** OHLCV candles. from/to are "YYYY-MM-DD HH:MM:SS" (IST). Needs historical-data access on the Kite app. */
  historical: (t: string, token: number, interval: string, from: string, to: string) =>
    call<{ candles: [string, number, number, number, number, number][] }>(
      `/instruments/historical/${token}/${interval}?${new URLSearchParams({ from, to })}`,
      { accessToken: t },
    ),
};

/** Kite candle rows → Candle objects. Kite returns "2026-01-01T09:15:00+0530"; normalise the offset for Date parsing. */
export const parseKiteCandles = (rows: [string, number, number, number, number, number][]) =>
  rows.map(([ts, open, high, low, close, volume]) => ({
    time: new Date(ts.replace(/([+-]\d\d)(\d\d)$/, "$1:$2")).toISOString(),
    open,
    high,
    low,
    close,
    volume,
  }));

// ---- Response shapes (only the fields we use) ----

export interface KiteQuote {
  instrument_token: number;
  last_price: number;
  volume?: number;
  oi?: number;
  ohlc: { open: number; high: number; low: number; close: number };
}

export interface KiteProfile {
  user_id: string;
  user_name: string;
  email: string;
  broker: string;
  exchanges: string[];
  products: string[];
}

export interface KiteMarginSegment {
  net: number;
  available: { cash: number; live_balance: number; collateral: number; opening_balance: number };
  utilised: { debits: number; m2m_realised: number; m2m_unrealised: number; span: number; exposure: number };
}
export interface KiteMargins {
  equity?: KiteMarginSegment;
  commodity?: KiteMarginSegment;
}

export interface KiteHolding {
  tradingsymbol: string;
  exchange: string;
  isin: string;
  quantity: number;
  t1_quantity: number;
  average_price: number;
  last_price: number;
  close_price: number;
  pnl: number;
  day_change: number;
  day_change_percentage: number;
}

export interface KitePosition {
  tradingsymbol: string;
  exchange: string;
  product: string;
  quantity: number;
  average_price: number;
  last_price: number;
  pnl: number;
  m2m: number;
  realised: number;
  unrealised: number;
  value: number;
}

export interface KiteOrder {
  order_id: string;
  status: string;
  status_message: string | null;
  tradingsymbol: string;
  exchange: string;
  transaction_type: "BUY" | "SELL";
  order_type: string;
  product: string;
  quantity: number;
  filled_quantity: number;
  price: number;
  average_price: number;
  order_timestamp: string;
}

export interface KiteTrade {
  trade_id: string;
  order_id: string;
  exchange: string;
  tradingsymbol: string;
  product: string;
  average_price: number;
  quantity: number;
  transaction_type: "BUY" | "SELL";
  fill_timestamp: string;
  exchange_timestamp: string | null;
}
