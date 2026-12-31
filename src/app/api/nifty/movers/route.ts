import { NextRequest, NextResponse } from "next/server";
import { marketOpen } from "@/lib/market-hours";
import { NIFTY50_STOCKS } from "@/lib/symbols";
import { NIFTY50_STOCKS as UNIVERSE } from "@/lib/nifty50";
import { type Bar5, type MoversData, SECTORS, analyseStock, dayWindow, daysOf, parseYahoo5m, summarise, volumeZones } from "@/lib/movers";

export const dynamic = "force-dynamic";

const industry = new Map(UNIVERSE.map((u) => [u.symbol.replace("NSE:", ""), u.industry]));

async function bars5(ticker: string, revalidate: number): Promise<Bar5[]> {
  try {
    const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ticker)}?interval=5m&range=5d`, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; TradeLens/1.0)", Accept: "application/json" },
      next: { revalidate },
    });
    if (!res.ok) return [];
    return parseYahoo5m(await res.json());
  } catch {
    return [];
  }
}

/**
 * GET /api/nifty/movers?day=YYYY-MM-DD — which stocks moved Nifty (estimated points), sector indices, breadth,
 * volume vs usual and 5-minute volume spikes, for today (live) or one of the last few sessions. Public, no login.
 */
export async function GET(req: NextRequest) {
  const open = marketOpen();
  const revalidate = open ? 20 : 600;
  const [nifty, sectors, stocks] = await Promise.all([
    bars5("^NSEI", revalidate),
    Promise.all(SECTORS.map(async ([name, t]) => ({ name, bars: await bars5(t, revalidate) }))),
    Promise.all(NIFTY50_STOCKS.map(async (s) => ({ code: s.code, bars: await bars5(s.yahoo, revalidate) }))),
  ]);
  const days = daysOf(nifty).slice(1);
  if (days.length === 0) return NextResponse.json({ error: "Could not load Nifty prices right now. Please try again in a minute." }, { status: 502 });
  const asked = req.nextUrl.searchParams.get("day");
  const day = asked && days.includes(asked) ? asked : days[days.length - 1];
  const nw = dayWindow(nifty, day);
  const nPrev = nw.prevClose ?? nw.today[0].o;
  const nLast = nw.today[nw.today.length - 1];

  const moves = [];
  const spikes = [];
  for (const s of stocks) {
    const r = analyseStock(s.code, s.bars, day, nPrev);
    if (r.move) moves.push(r.move);
    spikes.push(...r.spikes);
  }
  moves.sort((a, b) => b.points - a.points);
  spikes.sort((a, b) => b.t - a.t);

  const data: MoversData & { industries: Record<string, string> } = {
    day,
    days,
    live: open && day === days[days.length - 1],
    nifty: {
      price: nLast.c,
      prevClose: nPrev,
      change: nLast.c / nPrev - 1,
      points: nLast.c - nPrev,
      line: nw.today.map((b) => ({ t: b.t, c: b.c })),
    },
    stocks: moves,
    sectors: sectors
      .map(({ name, bars }) => {
        const w = dayWindow(bars, day);
        const last = w.today[w.today.length - 1];
        return w.prevClose && last ? { name, change: last.c / w.prevClose - 1, level: last.c } : null;
      })
      .filter((x): x is NonNullable<typeof x> => x != null)
      .sort((a, b) => b.change - a.change),
    spikes: spikes.slice(0, 40),
    ...summarise(moves),
    // Busiest Nifty price zones over the sessions loaded (up to the chosen day).
    volZones: volumeZones(nifty.filter((b) => b.day <= day), stocks.map((s) => ({ code: s.code, bars: s.bars.filter((b) => b.day <= day) }))).slice(0, 8),
    updatedAt: Math.floor(Date.now() / 1000),
    industries: Object.fromEntries(industry),
  };
  return NextResponse.json(data, { headers: { "Cache-Control": `public, s-maxage=${open ? 15 : 300}, stale-while-revalidate=60` } });
}
