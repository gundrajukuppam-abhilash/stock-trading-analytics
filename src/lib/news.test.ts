import { describe, expect, it } from "vitest";
import { buildNews, classify, parseRss, tone } from "./news";

const xml = `<rss><channel>
<item><title><![CDATA[HDFC Bank shares jump 3% after strong Q3 results]]></title><link>https://x/1</link><pubDate>Wed, 31 Dec 2026 05:10:00 GMT</pubDate></item>
<item><title>Celebrity wedding photos go viral</title><link>https://x/2</link><pubDate>Wed, 31 Dec 2026 05:00:00 GMT</pubDate></item>
<item><title>Nifty, Sensex slide as FIIs sell &amp; rupee weakens</title><link>https://x/3</link><pubDate>Wed, 31 Dec 2026 06:00:00 GMT</pubDate></item>
</channel></rss>`;

describe("news", () => {
  it("parses RSS items", () => {
    const items = parseRss(xml, "Test");
    expect(items).toHaveLength(3);
    expect(items[2].title).toBe("Nifty, Sensex slide as FIIs sell & rupee weakens");
  });
  it("keeps only market-moving headlines and tags them", () => {
    const news = buildNews(parseRss(xml, "Test"));
    expect(news.map((n) => n.link)).toEqual(["https://x/3", "https://x/1"]);
    expect(news[1]).toMatchObject({ kind: "Results", tone: "Bullish" });
    expect(news[1].affects).toContain("HDFCBANK");
    expect(news[0]).toMatchObject({ kind: "Moving Nifty", tone: "Bearish" });
  });
  it("drops unrelated headlines", () => {
    expect(classify({ title: "Monsoon festival in Kerala", link: "", pubDate: "", source: "" })).toBeNull();
  });
  it("takes the publisher from aggregator feeds", () => {
    const g = `<rss><channel><item><title>Sensex falls 500 points - The Hindu</title><link>https://g/1</link><pubDate>Wed, 31 Dec 2026 06:00:00 GMT</pubDate><source url="https://thehindu.com">The Hindu</source></item></channel></rss>`;
    expect(parseRss(g, "Google News")[0]).toMatchObject({ title: "Sensex falls 500 points", source: "The Hindu" });
  });
  it("tone is neutral when words conflict", () => {
    expect(tone("Stocks rise then fall")).toBe("Neutral");
  });
});
