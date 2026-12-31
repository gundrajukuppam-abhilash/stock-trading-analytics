import { NextRequest, NextResponse } from "next/server";
import { KiteError, kite } from "@/lib/kite";
import { SESSION_COOKIE, getSession } from "@/lib/session";

const MAX_TOKENS = 6;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ist = (ms: number) => new Date(ms + 5.5 * 3600_000).toISOString().slice(0, 19).replace("T", " ");

/**
 * GET /api/kite/oi-candles?tokens=11263746,11267586
 * 5-minute candles with open interest for up to 6 option contracts: the latest trading day's candles, plus the
 * OI and premium at the close of the day before. Read-only. Kite allows about 3 historical calls a second.
 */
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Not logged in" }, { status: 401 });
  const tokens = (req.nextUrl.searchParams.get("tokens") ?? "").split(",").filter(Boolean).map(Number);
  if (!tokens.length || tokens.length > MAX_TOKENS || tokens.some((n) => !Number.isInteger(n) || n <= 0)) {
    return NextResponse.json({ error: `tokens: 1–${MAX_TOKENS} instrument tokens` }, { status: 400 });
  }
  const now = Date.now();
  const from = ist(now - 7 * 86400_000).slice(0, 10) + " 09:15:00";
  const to = ist(now);
  const series: Record<number, { day: string; prevOi: number | null; prevClose: number | null; today: { time: string; close: number; volume: number; oi: number }[] }> = {};
  try {
    for (let i = 0; i < tokens.length; i++) {
      if (i) await sleep(340);
      const { candles } = await kite.historicalOi(session.accessToken, tokens[i], "5minute", from, to);
      const rows = candles.map(([ts, , , , close, volume, oi]) => ({ day: ts.slice(0, 10), time: ts.slice(11, 16), close, volume, oi }));
      const day = rows.length ? rows[rows.length - 1].day : "";
      const before = rows.filter((r) => r.day < day);
      const last = before[before.length - 1];
      series[tokens[i]] = {
        day,
        prevOi: last ? last.oi : null,
        prevClose: last ? last.close : null,
        today: rows.filter((r) => r.day === day).map(({ time, close, volume, oi }) => ({ time, close, volume, oi })),
      };
    }
    return NextResponse.json({ series });
  } catch (err) {
    if (err instanceof KiteError && err.errorType === "TokenException") {
      const res = NextResponse.json({ error: "Zerodha session expired" }, { status: 401 });
      res.cookies.delete(SESSION_COOKIE);
      return res;
    }
    return NextResponse.json({ error: err instanceof Error ? err.message : "Kite API error" }, { status: 502 });
  }
}
