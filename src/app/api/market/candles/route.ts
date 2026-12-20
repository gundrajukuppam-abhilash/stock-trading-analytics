import { NextResponse } from "next/server";
import { FRAME_IDS, type FrameId } from "@/lib/nifty-channels";
import { fetchCandles, fetchIndiaVix, fetchRealisedVol, fetchVolRank, refreshFor } from "@/lib/nifty-data";
import { NIFTY, symbolOf } from "@/lib/symbols";

// Public: candles for the Nifty 50 index or one of its stocks, on one timeframe. No Zerodha login is needed.
// `vol` is the volatility used for option estimates: India VIX for Nifty, the stock's 20-day realised volatility otherwise.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const sym = symbolOf(url.searchParams.get("symbol") ?? NIFTY.code);
  const tf = (url.searchParams.get("tf") ?? "15m") as FrameId;
  if (!sym || !FRAME_IDS.includes(tf)) return NextResponse.json({ error: "Unknown symbol or timeframe." }, { status: 400 });
  try {
    const [bars, vol, volRank] = await Promise.all([fetchCandles(sym, tf), sym === NIFTY ? fetchIndiaVix() : fetchRealisedVol(sym), fetchVolRank(sym, sym === NIFTY)]);
    return NextResponse.json(
      { symbol: sym.code, tf, bars, vol, volRank, volSource: sym === NIFTY ? "India VIX" : "20-day realised volatility", updatedAt: new Date().toISOString() },
      { headers: { "Cache-Control": `public, s-maxage=${refreshFor(tf)}, stale-while-revalidate=600` } },
    );
  } catch (err) {
    console.error("Candles failed", sym.code, tf, err);
    return NextResponse.json({ error: `Could not load ${sym.code} prices right now. Please try again in a minute.` }, { status: 502 });
  }
}
