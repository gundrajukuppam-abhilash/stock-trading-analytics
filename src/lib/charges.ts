import type { RoundTrip } from "./types";

/**
 * Approximate Zerodha charges for one round trip (both legs).
 * These are ESTIMATES based on Zerodha's published rates; exchange
 * transaction charges and statutory levies change from time to time and DP
 * charges are not included. Update RATES if Zerodha revises its pricing.
 * Source: https://zerodha.com/charges
 */
const RATES = {
  gst: 0.18,
  sebiPerCrore: 10,
  equityDelivery: { brokerage: 0, sttBuy: 0.001, sttSell: 0.001, txn: 0.0000297, stampBuy: 0.00015 },
  equityIntraday: { brokeragePct: 0.0003, brokerageCap: 20, sttSell: 0.00025, txn: 0.0000297, stampBuy: 0.00003 },
  futures: { brokeragePct: 0.0003, brokerageCap: 20, sttSell: 0.0002, txn: 0.0000173, stampBuy: 0.00002 },
  options: { brokerageFlat: 20, sttSell: 0.001, txn: 0.0003503, stampBuy: 0.00003 },
} as const;

type Leg = Pick<RoundTrip, "instrument" | "intraday" | "segment"> & { buyValue: number; sellValue: number };

export function estimateCharges(t: Leg): number {
  const { buyValue, sellValue } = t;
  const turnover = buyValue + sellValue;
  let brokerage = 0;
  let stt = 0;
  let txn = 0;
  let stamp = 0;

  if (t.instrument === "EQUITY" && !t.intraday) {
    const r = RATES.equityDelivery;
    brokerage = r.brokerage;
    stt = buyValue * r.sttBuy + sellValue * r.sttSell;
    txn = turnover * r.txn;
    stamp = buyValue * r.stampBuy;
  } else if (t.instrument === "EQUITY") {
    const r = RATES.equityIntraday;
    brokerage = Math.min(buyValue * r.brokeragePct, r.brokerageCap) + Math.min(sellValue * r.brokeragePct, r.brokerageCap);
    stt = sellValue * r.sttSell;
    txn = turnover * r.txn;
    stamp = buyValue * r.stampBuy;
  } else if (t.instrument === "FUTURE") {
    const r = RATES.futures;
    brokerage = Math.min(buyValue * r.brokeragePct, r.brokerageCap) + Math.min(sellValue * r.brokeragePct, r.brokerageCap);
    stt = sellValue * r.sttSell;
    txn = turnover * r.txn;
    stamp = buyValue * r.stampBuy;
  } else {
    const r = RATES.options;
    brokerage = r.brokerageFlat * 2;
    stt = sellValue * r.sttSell;
    txn = turnover * r.txn;
    stamp = buyValue * r.stampBuy;
  }

  const sebi = (turnover / 1e7) * RATES.sebiPerCrore;
  const gst = (brokerage + txn + sebi) * RATES.gst;
  return round2(brokerage + stt + txn + stamp + sebi + gst);
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
