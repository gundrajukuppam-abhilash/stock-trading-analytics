import { NextRequest, NextResponse } from "next/server";
import { KiteError, kite } from "@/lib/kite";
import { nextExpiry } from "@/lib/nifty-options";
import { optionSymbols } from "@/lib/option-symbols";
import { SESSION_COOKIE, getSession } from "@/lib/session";

const SPOT = "NSE:NIFTY 50";
const STEP = 50;
const WIDTH = 10;

const istDay = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

/**
 * GET /api/kite/oi-chain?expiry=2027-01-05
 * Nifty spot and, for ATM ±10 strikes, each CE and PE's premium, volume and open interest from Kite. Read-only.
 * An expiry moved a day earlier by a holiday is found too.
 */
export async function GET(req: NextRequest) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Not logged in" }, { status: 401 });
  const today = istDay();
  const first = nextExpiry(today, 0);
  const second = nextExpiry(addDays(first, 1), 0);
  const expiries = [first, second, nextExpiry(addDays(second, 1), 0)];
  const asked = req.nextUrl.searchParams.get("expiry") ?? "";
  const expiry = /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : first;

  const t = session.accessToken;
  try {
    const spotQ = (await kite.quote(t, [SPOT]))[SPOT];
    if (!spotQ) throw new Error("No Nifty price from Kite");
    const spot = spotQ.last_price;
    const atm = Math.round(spot / STEP) * STEP;
    const strikes = Array.from({ length: WIDTH * 2 + 1 }, (_, i) => atm + (i - WIDTH) * STEP);
    // Weekly and monthly spellings, for the expiry and the day before it (holiday shift).
    const dates = [expiry, addDays(expiry, -1)];
    const names = (k: number, r: "CE" | "PE") => dates.flatMap((d) => optionSymbols("NIFTY", d, k, r, true));
    const all = [...new Set(strikes.flatMap((k) => [...names(k, "CE"), ...names(k, "PE")]))].map((s) => `NFO:${s}`);
    const q = await kite.quote(t, all);
    const pick = (k: number, r: "CE" | "PE") => {
      for (const s of names(k, r)) {
        const v = q[`NFO:${s}`];
        if (v) return { symbol: s, token: v.instrument_token, last: v.last_price, prevClose: v.ohlc.close, volume: v.volume ?? 0, oi: v.oi ?? 0, prevOi: null };
      }
      return null;
    };
    const rows = strikes.map((k) => ({ strike: k, ce: pick(k, "CE"), pe: pick(k, "PE") }));
    if (!rows.some((r) => r.ce || r.pe)) return NextResponse.json({ error: `No Nifty options found for expiry ${expiry}` }, { status: 404 });
    return NextResponse.json({ spot, spotPrevClose: spotQ.ohlc.close, expiry, expiries, rows, at: new Date().toISOString() });
  } catch (err) {
    if (err instanceof KiteError && err.errorType === "TokenException") {
      const res = NextResponse.json({ error: "Zerodha session expired" }, { status: 401 });
      res.cookies.delete(SESSION_COOKIE);
      return res;
    }
    return NextResponse.json({ error: err instanceof Error ? err.message : "Kite API error" }, { status: 502 });
  }
}
