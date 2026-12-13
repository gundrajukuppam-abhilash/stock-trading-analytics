import { NextResponse } from "next/server";
import { KiteError, kite } from "@/lib/kite";
import { SESSION_COOKIE, getSession } from "@/lib/session";

/** Everything the dashboard needs from Kite, fetched in parallel in one round trip. */
export async function GET() {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Not logged in" }, { status: 401 });

  const t = session.accessToken;
  try {
    const [profile, margins, holdings, positions, orders, trades] = await Promise.all([
      kite.profile(t),
      kite.margins(t),
      kite.holdings(t),
      kite.positions(t),
      kite.orders(t),
      kite.trades(t),
    ]);
    return NextResponse.json({ profile, margins, holdings, positions, orders, trades });
  } catch (err) {
    if (err instanceof KiteError && err.errorType === "TokenException") {
      const res = NextResponse.json({ error: "Zerodha session expired" }, { status: 401 });
      res.cookies.delete(SESSION_COOKIE);
      return res;
    }
    console.error("Kite overview failed", err);
    return NextResponse.json({ error: err instanceof Error ? err.message : "Kite API error" }, { status: 502 });
  }
}
