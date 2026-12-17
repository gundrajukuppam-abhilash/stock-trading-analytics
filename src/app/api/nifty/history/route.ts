import { NextResponse } from "next/server";
import { REFRESH_SECONDS, fetchNiftyDaily } from "@/lib/nifty-data";

// Public: NIFTY 50 is market data, not account data, so no Zerodha login is needed.
export async function GET() {
  try {
    const bars = await fetchNiftyDaily();
    return NextResponse.json(
      { bars, updatedAt: new Date().toISOString() },
      { headers: { "Cache-Control": `public, s-maxage=${REFRESH_SECONDS}, stale-while-revalidate=86400` } },
    );
  } catch (err) {
    console.error("Nifty history failed", err);
    return NextResponse.json({ error: "Could not load Nifty prices right now. Please try again in a minute." }, { status: 502 });
  }
}
