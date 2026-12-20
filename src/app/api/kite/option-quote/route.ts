import { NextRequest, NextResponse } from "next/server";
import { KiteError, kite } from "@/lib/kite";
import { optionSymbols } from "@/lib/option-symbols";
import { SESSION_COOKIE, getSession } from "@/lib/session";
import { NIFTY, symbolOf } from "@/lib/symbols";

/**
 * GET /api/kite/option-quote?symbol=NIFTY&expiry=2026-12-22&strike=25850
 * Last traded CE and PE premiums for one strike, and the underlying's price, from Kite. Read-only.
 */
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Not logged in" }, { status: 401 });
  const q = req.nextUrl.searchParams;
  const sym = symbolOf(q.get("symbol") ?? "");
  const expiry = q.get("expiry") ?? "";
  const strike = Number(q.get("strike"));
  if (!sym || !/^\d{4}-\d{2}-\d{2}$/.test(expiry) || !(strike > 0)) return NextResponse.json({ error: "Bad request" }, { status: 400 });

  const isIndex = sym === NIFTY;
  const spotId = isIndex ? "NSE:NIFTY 50" : `NSE:${sym.code}`;
  const ids = { CE: optionSymbols(sym.code, expiry, strike, "CE", isIndex), PE: optionSymbols(sym.code, expiry, strike, "PE", isIndex) };
  try {
    const all = [spotId, ...ids.CE, ...ids.PE].map((s) => (s === spotId ? s : `NFO:${s}`));
    const ltp = await kite.ltp(session.accessToken, all);
    const pick = (list: string[]) => list.map((s) => ltp[`NFO:${s}`]?.last_price).find((v) => typeof v === "number" && v > 0) ?? null;
    return NextResponse.json({ spot: ltp[spotId]?.last_price ?? null, ce: pick(ids.CE), pe: pick(ids.PE), at: new Date().toISOString() });
  } catch (err) {
    if (err instanceof KiteError && err.errorType === "TokenException") {
      const res = NextResponse.json({ error: "Zerodha session expired" }, { status: 401 });
      res.cookies.delete(SESSION_COOKIE);
      return res;
    }
    return NextResponse.json({ error: err instanceof Error ? err.message : "Kite API error" }, { status: 502 });
  }
}
