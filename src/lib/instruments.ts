import type { RoundTrip, Segment } from "./types";

export function segmentFromExchange(exchange: string): Segment {
  switch (exchange.toUpperCase()) {
    case "NFO":
    case "BFO":
      return "FO";
    case "CDS":
    case "BCD":
      return "CDS";
    case "MCX":
      return "COM";
    default:
      return "EQ";
  }
}

export function instrumentType(symbol: string, segment: Segment): RoundTrip["instrument"] {
  if (segment === "EQ") return "EQUITY";
  return /(CE|PE)$/i.test(symbol) ? "OPTION" : "FUTURE";
}

/** Calendar date of a timestamp in India (IST), as YYYY-MM-DD. */
export function istDate(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 5.5 * 3600_000);
  return d.toISOString().slice(0, 10);
}
