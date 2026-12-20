import { NextRequest, NextResponse } from "next/server";
import { KiteError, kite, parseKiteCandles } from "@/lib/kite";
import type { ScanSeries } from "@/lib/market-data";
import { SCAN_UNIVERSE } from "@/lib/nifty50";
import { SESSION_COOKIE, getSession } from "@/lib/session";

/** Symbols per request: the client calls this in batches so it can show progress. */
const MAX_SYMBOLS = 8;
/** Kite allows ~3 historical requests a second per user; stay under it. */
const HISTORICAL_GAP_MS = 360;
const DAILY_LOOKBACK_DAYS = 200; // enough completed weeks for the weekly bias
const M15_LOOKBACK_DAYS = 14; // ~10 sessions of 15-minute candles

const ALLOWED = new Set(SCAN_UNIVERSE.map((u) => u.symbol));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ymd = (d: Date) => d.toISOString().slice(0, 10);

/**
 * GET /api/kite/scan?symbols=NSE:INFY,NSE:NIFTY 50
 * Daily + 15-minute candles for a batch of scan-universe symbols, using one LTP call for the batch.
 * Returns { series, errors }. Read-only; never places orders.
 */
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Not logged in" }, { status: 401 });

  const symbols = [...new Set((req.nextUrl.searchParams.get("symbols") ?? "").split(",").map((s) => s.trim().toUpperCase()))].filter(Boolean);
  if (!symbols.length || symbols.length > MAX_SYMBOLS) {
    return NextResponse.json({ error: `Pass 1–${MAX_SYMBOLS} symbols` }, { status: 400 });
  }
  const unknown = symbols.filter((s) => !ALLOWED.has(s));
  if (unknown.length) return NextResponse.json({ error: `Not in the scan universe: ${unknown.join(", ")}` }, { status: 400 });

  const t = session.accessToken;
  const now = new Date();
  const to = `${ymd(now)} 23:59:59`;
  const dailyFrom = `${ymd(new Date(now.getTime() - DAILY_LOOKBACK_DAYS * 86_400_000))} 00:00:00`;
  const m15From = `${ymd(new Date(now.getTime() - M15_LOOKBACK_DAYS * 86_400_000))} 00:00:00`;

  try {
    const ltp = await kite.ltp(t, symbols);
    const series: ScanSeries[] = [];
    const errors: { symbol: string; error: string }[] = [];

    const historical = async (token: number, interval: string, from: string) => {
      for (let attempt = 0; ; attempt++) {
        await sleep(HISTORICAL_GAP_MS);
        try {
          return parseKiteCandles((await kite.historical(t, token, interval, from, to)).candles);
        } catch (err) {
          // Back off once on rate limiting.
          if (attempt === 0 && err instanceof KiteError && err.status === 429) {
            await sleep(1200);
            continue;
          }
          throw err;
        }
      }
    };

    for (const symbol of symbols) {
      const info = ltp[symbol];
      if (!info) {
        errors.push({ symbol, error: "No quote from Kite" });
        continue;
      }
      try {
        const daily = await historical(info.instrument_token, "day", dailyFrom);
        const m15 = await historical(info.instrument_token, "15minute", m15From);
        series.push({ symbol, daily, m15, lastPrice: info.last_price });
      } catch (err) {
        if (err instanceof KiteError && err.errorType === "TokenException") throw err;
        errors.push({ symbol, error: err instanceof Error ? err.message : "Kite API error" });
      }
    }
    return NextResponse.json({ series, errors });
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
            ? `${msg} — your Kite Connect app needs market-data / historical-data access for the signal scanner.`
            : msg,
      },
      { status: 502 },
    );
  }
}
