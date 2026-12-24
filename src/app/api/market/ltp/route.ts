import { NextRequest, NextResponse } from "next/server";
import { kite } from "@/lib/kite";
import { getSession } from "@/lib/session";
import { NIFTY, symbolOf } from "@/lib/symbols";

export const dynamic = "force-dynamic";

/**
 * GET /api/market/ltp?symbol=NIFTY — the latest traded price and the previous session's close, for live updates between candle downloads:
 * from Kite when you're logged in to Zerodha (real time), otherwise Yahoo's last price (can lag a little).
 */
export async function GET(req: NextRequest) {
  const sym = symbolOf(req.nextUrl.searchParams.get("symbol") ?? "");
  if (!sym) return NextResponse.json({ error: "Unknown symbol" }, { status: 400 });
  const noStore = { headers: { "Cache-Control": "no-store" } };
  const session = await getSession().catch(() => null);
  if (session) {
    try {
      const id = sym === NIFTY ? "NSE:NIFTY 50" : `NSE:${sym.code}`;
      const q = (await kite.ohlc(session.accessToken, [id]))[id];
      const ltp = q?.last_price;
      if (typeof ltp === "number" && ltp > 0)
        return NextResponse.json({ ltp, prevClose: q.ohlc?.close || null, source: "kite", at: Math.floor(Date.now() / 1000) }, noStore);
    } catch {
      /* fall back to Yahoo */
    }
  }
  try {
    const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym.yahoo)}?interval=1m&range=1d`, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; TradeLens/1.0)", Accept: "application/json" },
      cache: "no-store",
    });
    if (!res.ok) throw new Error(String(res.status));
    type Meta = { regularMarketPrice?: number; regularMarketTime?: number; previousClose?: number; chartPreviousClose?: number };
    const meta = ((await res.json()) as { chart?: { result?: { meta?: Meta }[] } }).chart?.result?.[0]?.meta;
    if (!meta?.regularMarketPrice) throw new Error("no price");
    const prevClose = meta.previousClose ?? meta.chartPreviousClose ?? null;
    return NextResponse.json({ ltp: meta.regularMarketPrice, prevClose, source: "yahoo", at: meta.regularMarketTime ?? Math.floor(Date.now() / 1000) }, noStore);
  } catch {
    return NextResponse.json({ error: "No live price right now" }, { status: 502 });
  }
}
