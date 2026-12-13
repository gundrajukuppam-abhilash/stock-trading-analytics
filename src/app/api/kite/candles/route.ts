import { NextRequest, NextResponse } from "next/server";
import { KiteError, kite } from "@/lib/kite";
import type { Candle } from "@/lib/candles";
import { SESSION_COOKIE, getSession } from "@/lib/session";

/** Max days per historical request, per Kite's limits. */
const CHUNK_DAYS: Record<string, number> = { day: 2000, "15minute": 200 };
/** Max total range we serve, to keep backtests snappy. */
const MAX_DAYS: Record<string, number> = { day: 3000, "15minute": 750 };

/**
 * GET /api/kite/candles?symbol=NSE:INFY&interval=15minute&from=2026-01-01&to=2026-06-30
 * Returns { candles, lastPrice }. Read-only; never places orders.
 */
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Not logged in" }, { status: 401 });

  const q = req.nextUrl.searchParams;
  const symbol = (q.get("symbol") ?? "").toUpperCase().trim();
  const interval = q.get("interval") ?? "";
  const from = q.get("from") ?? "";
  const to = q.get("to") ?? "";

  if (!/^(NSE|BSE|NFO|BFO|MCX|CDS):[A-Z0-9&\-_.]{1,40}$/.test(symbol)) {
    return NextResponse.json({ error: "Symbol must look like NSE:INFY" }, { status: 400 });
  }
  if (!(interval in CHUNK_DAYS)) return NextResponse.json({ error: "Unsupported interval" }, { status: 400 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || from > to) {
    return NextResponse.json({ error: "from/to must be YYYY-MM-DD" }, { status: 400 });
  }
  const totalDays = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  if (totalDays > MAX_DAYS[interval]) {
    return NextResponse.json({ error: `Range too long for ${interval} (max ${MAX_DAYS[interval]} days)` }, { status: 400 });
  }

  const t = session.accessToken;
  try {
    const ltp = await kite.ltp(t, [symbol]);
    const info = ltp[symbol];
    if (!info) return NextResponse.json({ error: `Unknown symbol ${symbol}` }, { status: 404 });

    const candles: Candle[] = [];
    let start = new Date(`${from}T00:00:00Z`);
    const end = new Date(`${to}T00:00:00Z`);
    while (start <= end) {
      const chunkEnd = new Date(Math.min(end.getTime(), start.getTime() + (CHUNK_DAYS[interval] - 1) * 86_400_000));
      const data = await kite.historical(
        t,
        info.instrument_token,
        interval,
        `${start.toISOString().slice(0, 10)} 00:00:00`,
        `${chunkEnd.toISOString().slice(0, 10)} 23:59:59`,
      );
      for (const [ts, open, high, low, close, volume] of data.candles) {
        // Kite returns "2026-01-01T09:15:00+0530"; normalise the offset for Date parsing.
        candles.push({ time: new Date(ts.replace(/([+-]\d\d)(\d\d)$/, "$1:$2")).toISOString(), open, high, low, close, volume });
      }
      start = new Date(chunkEnd.getTime() + 86_400_000);
    }
    return NextResponse.json({ candles, lastPrice: info.last_price });
  } catch (err) {
    if (err instanceof KiteError && err.errorType === "TokenException") {
      const res = NextResponse.json({ error: "Zerodha session expired" }, { status: 401 });
      res.cookies.delete(SESSION_COOKIE);
      return res;
    }
    const msg = err instanceof Error ? err.message : "Kite API error";
    return NextResponse.json(
      {
        error:
          err instanceof KiteError && (err.errorType === "PermissionException" || err.status === 403)
            ? `${msg} — your Kite Connect app needs market-data / historical-data access for algo backtests.`
            : msg,
      },
      { status: 502 },
    );
  }
}
