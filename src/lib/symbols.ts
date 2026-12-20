/**
 * What the channel view can chart: the NIFTY 50 index and its constituent stocks (NSE symbols). The list
 * is as of late 2025 — the index is rebalanced twice a year, so a stock may have joined or left since.
 */

export interface Ticker {
  /** NSE symbol, or "NIFTY" for the index. */
  code: string;
  name: string;
  /** Yahoo Finance ticker. */
  yahoo: string;
}

export const NIFTY: Ticker = { code: "NIFTY", name: "Nifty 50 index", yahoo: "^NSEI" };

const STOCKS: [string, string][] = [
  ["ADANIENT", "Adani Enterprises"],
  ["ADANIPORTS", "Adani Ports"],
  ["APOLLOHOSP", "Apollo Hospitals"],
  ["ASIANPAINT", "Asian Paints"],
  ["AXISBANK", "Axis Bank"],
  ["BAJAJ-AUTO", "Bajaj Auto"],
  ["BAJFINANCE", "Bajaj Finance"],
  ["BAJAJFINSV", "Bajaj Finserv"],
  ["BEL", "Bharat Electronics"],
  ["BHARTIARTL", "Bharti Airtel"],
  ["CIPLA", "Cipla"],
  ["COALINDIA", "Coal India"],
  ["DRREDDY", "Dr. Reddy's"],
  ["EICHERMOT", "Eicher Motors"],
  ["ETERNAL", "Eternal"],
  ["GRASIM", "Grasim"],
  ["HCLTECH", "HCL Technologies"],
  ["HDFCBANK", "HDFC Bank"],
  ["HDFCLIFE", "HDFC Life"],
  ["HINDALCO", "Hindalco"],
  ["HINDUNILVR", "Hindustan Unilever"],
  ["ICICIBANK", "ICICI Bank"],
  ["INDIGO", "InterGlobe Aviation"],
  ["INFY", "Infosys"],
  ["ITC", "ITC"],
  ["JIOFIN", "Jio Financial"],
  ["JSWSTEEL", "JSW Steel"],
  ["KOTAKBANK", "Kotak Mahindra Bank"],
  ["LT", "Larsen & Toubro"],
  ["M&M", "Mahindra & Mahindra"],
  ["MARUTI", "Maruti Suzuki"],
  ["MAXHEALTH", "Max Healthcare"],
  ["NESTLEIND", "Nestlé India"],
  ["NTPC", "NTPC"],
  ["ONGC", "ONGC"],
  ["POWERGRID", "Power Grid"],
  ["RELIANCE", "Reliance Industries"],
  ["SBILIFE", "SBI Life"],
  ["SBIN", "State Bank of India"],
  ["SHRIRAMFIN", "Shriram Finance"],
  ["SUNPHARMA", "Sun Pharma"],
  ["TATACONSUM", "Tata Consumer"],
  ["TMPV", "Tata Motors Passenger Vehicles"],
  ["TATASTEEL", "Tata Steel"],
  ["TCS", "TCS"],
  ["TECHM", "Tech Mahindra"],
  ["TITAN", "Titan"],
  ["TRENT", "Trent"],
  ["ULTRACEMCO", "UltraTech Cement"],
  ["WIPRO", "Wipro"],
];

export const NIFTY50_STOCKS: Ticker[] = STOCKS.map(([code, name]) => ({ code, name, yahoo: `${code}.NS` }));
export const SYMBOLS: Ticker[] = [NIFTY, ...NIFTY50_STOCKS];

export const symbolOf = (code: string): Ticker | undefined => SYMBOLS.find((s) => s.code === code);
