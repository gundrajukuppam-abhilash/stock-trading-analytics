import { NextResponse } from "next/server";
import { INTRADAY_REFRESH_SECONDS, fetchIndiaVix, fetchNifty15m } from "@/lib/nifty-data";

// Public: 15-minute NIFTY 50 candles for the channel view. No Zerodha login is needed.
export async function GET() {
  try {
    const [bars, vix] = await Promise.all([fetchNifty15m(), fetchIndiaVix()]);
    return NextResponse.json(
      { bars, vix, updatedAt: new Date().toISOString() },
      { headers: { "Cache-Control": `public, s-maxage=${INTRADAY_REFRESH_SECONDS}, stale-while-revalidate=600` } },
    );
  } catch (err) {
    console.error("Nifty intraday failed", err);
    return NextResponse.json({ error: "Could not load 15-minute Nifty prices right now. Please try again in a minute." }, { status: 502 });
  }
}
