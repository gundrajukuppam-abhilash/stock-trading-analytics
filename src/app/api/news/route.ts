import { NextResponse } from "next/server";
import { NEWS_FEEDS, type RawItem, buildNews, parseRss } from "@/lib/news";

export const dynamic = "force-dynamic";

/** GET /api/news — headlines from the last 36 hours that can move Indian markets, newest first. Public. */
export async function GET() {
  const lists = await Promise.all(
    NEWS_FEEDS.map(async (f): Promise<RawItem[]> => {
      try {
        const res = await fetch(f.url, {
          headers: { "User-Agent": "Mozilla/5.0 (compatible; TradeLens/1.0)", Accept: "application/rss+xml, application/xml, text/xml" },
          next: { revalidate: 60 },
        });
        if (!res.ok) return [];
        return parseRss(await res.text(), f.source);
      } catch {
        return [];
      }
    }),
  );
  const raw = lists.flat();
  if (raw.length === 0) return NextResponse.json({ error: "News feeds are not reachable right now.", items: [] }, { status: 502 });
  const items = buildNews(raw, Math.floor(Date.now() / 1000) - 36 * 3600);
  /** Headlines read per feed, so a dead feed is easy to spot. */
  const feeds = NEWS_FEEDS.map((f, i) => ({ source: f.source, url: f.url, read: lists[i].length }));
  return NextResponse.json({ items, feeds, updatedAt: Math.floor(Date.now() / 1000) }, { headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120" } });
}
