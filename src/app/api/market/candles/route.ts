import { NextResponse } from "next/server";
import { FRAME_IDS, type FrameId } from "@/lib/nifty-channels";
import { cacheSeconds, fetchCandles, fetchIndiaVix, fetchRealisedVol, fetchVolRank } from "@/lib/nifty-data";
import { NIFTY, symbolOf } from "@/lib/symbols";

// Public: candles for the Nifty 50 index or one of its stocks, on one timeframe. No Zerodha login is needed.
// `vol` is the volatility used for option estimates: India VIX for Nifty, the stock's 20-day realised volatility otherwise.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const sym = symbolOf(url.searchParams.get("symbol") ?? NIFTY.code);
  const tf = (url.searchParams.get("tf") ?? "15m") as FrameId;
  const fresh = url.searchParams.get("fresh") === "1";
  if (!sym || !FRAME_IDS.includes(tf)) return NextResponse.json({ error: "Unknown symbol or timeframe." }, { status: 400 });
  try {
    const [bars, vol, volRank] = await Promise.all([fetchCandles(sym, tf, fresh), sym === NIFTY ? fetchIndiaVix() : fetchRealisedVol(sym), fetchVolRank(sym, sym === NIFTY)]);
    return NextResponse.json(
      { symbol: sym.code, tf, bars, vol, volRank, volSource: sym === NIFTY ? "India VIX" : "20-day realised volatility", updatedAt: new Date().toISOString() },
      // Intraday charts in market hours are cached for seconds, not minutes, so a just-closed candle shows up quickly.
      { headers: { "Cache-Control": fresh ? "no-store" : `public, s-maxage=${cacheSeconds(tf)}, stale-while-revalidate=${Math.min(600, cacheSeconds(tf))}` } },
    );
  } catch (err) {
    console.error("Candles failed", sym.code, tf, err);
    return NextResponse.json({ error: `Could not load ${sym.code} prices right now. Please try again in a minute.` }, { status: 502 });
  }
}
