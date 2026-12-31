/**
 * Market news that can move Indian stocks: pulled from public RSS feeds, kept only when a headline names a
 * Nifty 50 company, a sector, or a macro driver (RBI, inflation, crude, FII flows, the Fed…), and tagged with
 * what it may affect. Tone is a simple word check, a hint rather than a call.
 */
import { NIFTY50_STOCKS } from "./nifty50";

/** Google News search: pulls Indian market headlines from many publishers; each item names its publisher. */
const GOOGLE_NEWS = (q: string) =>
  `https://news.google.com/rss/search?q=${encodeURIComponent(q)}&hl=en-IN&gl=IN&ceid=IN:en`;

export const NEWS_FEEDS: { source: string; url: string }[] = [
  { source: "Economic Times", url: "https://economictimes.indiatimes.com/markets/rssfeeds/1977021501.cms" },
  { source: "Economic Times", url: "https://economictimes.indiatimes.com/markets/stocks/rssfeeds/2146842.cms" },
  { source: "Economic Times", url: "https://economictimes.indiatimes.com/news/economy/rssfeeds/1373380680.cms" },
  { source: "Moneycontrol", url: "https://www.moneycontrol.com/rss/marketreports.xml" },
  { source: "Moneycontrol", url: "https://www.moneycontrol.com/rss/business.xml" },
  { source: "Moneycontrol", url: "https://www.moneycontrol.com/rss/latestnews.xml" },
  { source: "Moneycontrol", url: "https://www.moneycontrol.com/rss/buzzingstocks.xml" },
  { source: "Moneycontrol", url: "https://www.moneycontrol.com/rss/results.xml" },
  { source: "Moneycontrol", url: "https://www.moneycontrol.com/rss/economy.xml" },
  { source: "Livemint", url: "https://www.livemint.com/rss/markets" },
  { source: "Livemint", url: "https://www.livemint.com/rss/companies" },
  { source: "Livemint", url: "https://www.livemint.com/rss/economy" },
  { source: "Business Standard", url: "https://www.business-standard.com/rss/markets-106.rss" },
  { source: "Business Standard", url: "https://www.business-standard.com/rss/companies-101.rss" },
  { source: "Business Standard", url: "https://www.business-standard.com/rss/economy-102.rss" },
  { source: "Hindu BusinessLine", url: "https://www.thehindubusinessline.com/markets/stock-markets/feeder/default.rss" },
  { source: "Hindu BusinessLine", url: "https://www.thehindubusinessline.com/economy/feeder/default.rss" },
  { source: "CNBC-TV18", url: "https://www.cnbctv18.com/commonfeeds/v1/cne/rss/market.xml" },
  { source: "NDTV Profit", url: "https://feeds.feedburner.com/ndtvprofit-latest" },
  { source: "Google News", url: GOOGLE_NEWS("Nifty OR Sensex OR \"Dalal Street\" when:1d") },
  { source: "Google News", url: GOOGLE_NEWS("RBI OR FII OR rupee OR \"Q3 results\" India stocks when:1d") },
];

export type NewsKind = "Moving Nifty" | "Results" | "Sectors" | "RBI & macro" | "Global";

export interface NewsItem {
  id: string;
  title: string;
  link: string;
  source: string;
  /** Unix seconds. */
  at: number;
  kind: NewsKind;
  tone: "Bullish" | "Bearish" | "Neutral";
  /** Index or stock codes it may affect. */
  affects: string[];
}

export interface RawItem {
  title: string;
  link: string;
  pubDate: string;
  source: string;
}

const decode = (s: string) =>
  s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/\s+/g, " ")
    .trim();

/** Same publisher under one name, so "The Economic Times" and "Economic Times" read alike. */
const cleanPublisher = (p: string) =>
  p.replace(/^The (?=Economic Times|Financial Express|Hindu BusinessLine)/, "").replace(/\.com$/i, "").replace(/^.*\.economictimes\.indiatimes$/, "Economic Times");

export function parseRss(xml: string, source: string): RawItem[] {
  const out: RawItem[] = [];
  for (const m of xml.matchAll(/<item[\s>][\s\S]*?<\/item>/g)) {
    const tag = (name: string) => decode(m[0].match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`))?.[1] ?? "");
    let title = tag("title");
    // Aggregators (Google News) name the publisher in <source> and append " - Publisher" to the title.
    const publisher = tag("source");
    if (publisher && title.endsWith(` - ${publisher}`)) title = title.slice(0, -(publisher.length + 3)).trim();
    if (title) out.push({ title, link: tag("link") || tag("guid"), pubDate: tag("pubDate"), source: publisher ? cleanPublisher(publisher) : source });
  }
  return out;
}

/** Words that name a company in headlines, by stock code. */
const ALIASES: Record<string, string[]> = {
  HDFCBANK: ["HDFC Bank"], ICICIBANK: ["ICICI Bank"], RELIANCE: ["Reliance", "RIL"], INFY: ["Infosys"], BHARTIARTL: ["Airtel", "Bharti"],
  LT: ["L&T", "Larsen"], ITC: ["ITC"], SBIN: ["SBI", "State Bank"], AXISBANK: ["Axis Bank"], TCS: ["TCS", "Tata Consultancy"],
  KOTAKBANK: ["Kotak"], "M&M": ["M&M", "Mahindra"], BAJFINANCE: ["Bajaj Finance"], HINDUNILVR: ["HUL", "Hindustan Unilever"],
  MARUTI: ["Maruti"], SUNPHARMA: ["Sun Pharma"], ETERNAL: ["Eternal", "Zomato", "Blinkit"], HCLTECH: ["HCL Tech", "HCLTech"],
  NTPC: ["NTPC"], TITAN: ["Titan"], BEL: ["Bharat Electronics", "BEL"], TATASTEEL: ["Tata Steel"], ULTRACEMCO: ["UltraTech"],
  POWERGRID: ["Power Grid"], TMPV: ["Tata Motors"], TRENT: ["Trent"], ASIANPAINT: ["Asian Paints"], ADANIPORTS: ["Adani Ports"],
  BAJAJFINSV: ["Bajaj Finserv"], JSWSTEEL: ["JSW Steel"], HINDALCO: ["Hindalco"], INDIGO: ["IndiGo", "InterGlobe"], GRASIM: ["Grasim"],
  ONGC: ["ONGC"], SHRIRAMFIN: ["Shriram Finance"], TECHM: ["Tech Mahindra"], "BAJAJ-AUTO": ["Bajaj Auto"], COALINDIA: ["Coal India"],
  CIPLA: ["Cipla"], EICHERMOT: ["Eicher", "Royal Enfield"], NESTLEIND: ["Nestle"], HDFCLIFE: ["HDFC Life"], SBILIFE: ["SBI Life"],
  JIOFIN: ["Jio Financial"], ADANIENT: ["Adani Enterprises"], APOLLOHOSP: ["Apollo Hospitals"], DRREDDY: ["Dr Reddy", "Dr. Reddy"],
  TATACONSUM: ["Tata Consumer"], WIPRO: ["Wipro"], MAXHEALTH: ["Max Healthcare"],
};

const SECTOR_WORDS: [string, RegExp][] = [
  ["NIFTY BANK", /\bbank(s|ing)?\b|\blender/i],
  ["NIFTY IT", /\bIT (stocks|sector|firms|companies|major)|\btech (stocks|sector)|software services/i],
  ["NIFTY AUTO", /\bauto(mobile)?s?\b|car sales|vehicle sales|two-wheeler/i],
  ["NIFTY METAL", /\bmetal|steel|aluminium|copper/i],
  ["NIFTY PHARMA", /\bpharma|drug ?maker|USFDA/i],
  ["NIFTY FMCG", /\bFMCG|consumer goods/i],
  ["NIFTY ENERGY", /\boil (and|&) gas|refin|\bpower (stocks|sector)/i],
  ["NIFTY REALTY", /\brealty|real estate|housing sales/i],
];

const MACRO = /\bRBI\b|repo rate|monetary policy|inflation|\bCPI\b|\bWPI\b|\bGDP\b|fiscal deficit|\bbudget\b|\bGST\b|rupee|forex|\bFIIs?\b|\bFPIs?\b|\bDIIs?\b|\bSEBI\b|bond yield|crude|brent/i;
const GLOBAL = /\bFed\b|Federal Reserve|Wall Street|\bDow\b|Nasdaq|S&P 500|US (inflation|jobs|tariff)|tariff|China|Asian markets|global markets|\bECB\b/i;
const INDEX = /\bNifty\b|\bSensex\b|Dalal Street|D-Street|market (open|close|today)|stock market|\bindices\b/i;
const RESULTS = /\bQ[1-4]\b|results|earnings|net profit|revenue guidance|\bPAT\b|margin(s)? (expand|contract)/i;

const UP = /\b(surge|surges|rall(y|ies)|jumps?|gains?|soars?|climbs?|rises?|beats?|upgrade[sd]?|record high|higher|boost|strong|buy rating|inflows?|cut(s)? rate)\b/i;
const DOWN = /\b(falls?|slumps?|drops?|plunges?|tumbles?|sinks?|slides?|declines?|miss(es)?|downgrade[sd]?|weak|lower|losses|outflows?|sell-?off|crash|hike[sd]? rate|concern|worr(y|ies))\b/i;

export function tone(title: string): NewsItem["tone"] {
  const u = UP.test(title);
  const d = DOWN.test(title);
  return u && !d ? "Bullish" : d && !u ? "Bearish" : "Neutral";
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const STOCK_RES = Object.entries(ALIASES).map(([code, names]) => [code, new RegExp(`(^|[^A-Za-z])(${names.map(escapeRe).join("|")})($|[^A-Za-z])`)] as const);
const KNOWN = new Set(NIFTY50_STOCKS.map((s) => s.symbol.replace("NSE:", "")));

/** Tag a headline; null when it names nothing that moves Indian markets. */
export function classify(raw: RawItem): NewsItem | null {
  const t = raw.title;
  const stocks = STOCK_RES.filter(([code, re]) => KNOWN.has(code) && re.test(t)).map(([code]) => code);
  const sectors = SECTOR_WORDS.filter(([, re]) => re.test(t)).map(([s]) => s);
  const macro = MACRO.test(t);
  const global = GLOBAL.test(t);
  const index = INDEX.test(t);
  if (!stocks.length && !sectors.length && !macro && !global && !index) return null;
  const kind: NewsKind =
    stocks.length && RESULTS.test(t) ? "Results" : index ? "Moving Nifty" : macro ? "RBI & macro" : global ? "Global" : sectors.length ? "Sectors" : "Moving Nifty";
  const at = Math.floor(Date.parse(raw.pubDate) / 1000);
  const affects = [...(index || macro || global ? ["NIFTY 50"] : []), ...sectors, ...stocks].slice(0, 4);
  return {
    id: raw.link || t,
    title: t,
    link: raw.link,
    source: raw.source,
    at: Number.isFinite(at) ? at : 0,
    kind,
    tone: tone(t),
    affects,
  };
}

/** Classify, drop duplicates (same headline from two feeds) and sort newest first. */
export function buildNews(raw: RawItem[], sinceSec = 0, limit = 80): NewsItem[] {
  const seen = new Set<string>();
  const out: NewsItem[] = [];
  for (const r of raw) {
    const n = classify(r);
    if (!n || n.at < sinceSec) continue;
    const key = n.title.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 60);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(n);
  }
  return out.sort((a, b) => b.at - a.at).slice(0, limit);
}
