import { segmentFromExchange } from "./instruments";
import type { Segment, Trade } from "./types";

/** Small RFC-4180 CSV parser (quoted fields, escaped quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') inQuotes = false;
      else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      if (row.some((f) => f.trim() !== "")) rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  row.push(field);
  if (row.some((f) => f.trim() !== "")) rows.push(row);
  return rows;
}

const SEGMENTS: Record<string, Segment> = { EQ: "EQ", FO: "FO", CDS: "CDS", COM: "COM", MCX: "COM" };

/**
 * Parse a Zerodha Console tradebook export (Console → Reports → Tradebook → Download CSV).
 * Expected columns: symbol, trade_date, exchange, segment, trade_type, quantity,
 * price, trade_id, order_id, order_execution_time. Column order does not matter.
 */
export function parseConsoleTradebook(text: string): { trades: Trade[]; skipped: number } {
  return parseTradebookRows(parseCsv(text.replace(/^\uFEFF/, "")));
}

const norm = (h: string) => h.trim().toLowerCase().replace(/[\s.]+/g, "_");

/**
 * Same as parseConsoleTradebook, from rows already split into cells (CSV or XLSX).
 * Console's XLSX puts a few lines of account details above the header, so the header
 * is the first row that has both "symbol" and "trade_type".
 */
export function parseTradebookRows(all: string[][]): { trades: Trade[]; skipped: number } {
  if (all.length === 0) throw new Error("The file is empty");
  const hi = all.slice(0, 40).findIndex((r) => {
    const h = r.map(norm);
    return h.includes("symbol") && h.includes("trade_type");
  });
  const rows = hi > 0 ? all.slice(hi) : all;
  const header = rows[0].map(norm);
  const col = (name: string) => header.indexOf(name);
  const idx = {
    symbol: col("symbol"),
    tradeDate: col("trade_date"),
    exchange: col("exchange"),
    segment: col("segment"),
    type: col("trade_type"),
    qty: col("quantity"),
    price: col("price"),
    tradeId: col("trade_id"),
    orderId: col("order_id"),
    execTime: col("order_execution_time"),
  };
  const required = ["symbol", "tradeDate", "type", "qty", "price"] as const;
  const missing = required.filter((k) => idx[k] < 0);
  if (missing.length) {
    throw new Error(
      "This doesn't look like a Zerodha Console tradebook (missing columns: " +
        missing.join(", ") +
        "). Download it from Console → Reports → Tradebook.",
    );
  }

  const trades: Trade[] = [];
  let skipped = 0;
  for (const r of rows.slice(1)) {
    const get = (i: number) => (i >= 0 ? (r[i] ?? "").trim() : "");
    const side = get(idx.type).toUpperCase();
    const quantity = Number(get(idx.qty));
    const price = Number(get(idx.price));
    const time = toIso(get(idx.execTime)) ?? toIso(get(idx.tradeDate));
    if ((side !== "BUY" && side !== "SELL") || !(quantity > 0) || !Number.isFinite(price) || !time) {
      skipped++;
      continue;
    }
    const exchange = get(idx.exchange).toUpperCase() || "NSE";
    trades.push({
      tradeId: get(idx.tradeId) || `${get(idx.symbol)}-${time}-${trades.length}`,
      orderId: get(idx.orderId),
      symbol: get(idx.symbol).toUpperCase(),
      exchange,
      segment: SEGMENTS[get(idx.segment).toUpperCase()] ?? segmentFromExchange(exchange),
      side,
      quantity,
      price,
      time,
      source: "upload",
    });
  }
  return { trades, skipped };
}

/** Console times are IST without an offset, e.g. "2024-04-01T09:15:32" or "2024-04-01". */
function toIso(value: string): string | null {
  if (!value) return null;
  const v = value.replace(" ", "T");
  const withTime = /T\d/.test(v) ? v : `${v}T15:30:00`;
  const hasZone = /(Z|[+-]\d\d:?\d\d)$/.test(withTime);
  const d = new Date(hasZone ? withTime : `${withTime}+05:30`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Merge trade lists, dropping duplicates (same exchange + trade id + symbol). */
export function mergeTrades(...lists: Trade[][]): Trade[] {
  const seen = new Map<string, Trade>();
  for (const list of lists) {
    for (const t of list) {
      const key = `${t.exchange}|${t.symbol}|${t.tradeId}`;
      if (!seen.has(key)) seen.set(key, t);
    }
  }
  return [...seen.values()].sort((a, b) => a.time.localeCompare(b.time));
}
