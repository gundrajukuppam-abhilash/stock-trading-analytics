"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { marketOpen } from "@/lib/market-hours";
import { px } from "@/lib/nifty-channels";

/** Homepage price card: Nifty 50 now, its change on the day, updating every 2 seconds while the market is open. */
export default function LiveNifty() {
  const [q, setQ] = useState<{ ltp: number; prevClose: number | null } | null>(null);
  const [open, setOpen] = useState<boolean | null>(null);

  useEffect(() => {
    let live = true;
    const load = () =>
      fetch("/api/market/ltp?symbol=NIFTY", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => live && j?.ltp && setQ({ ltp: j.ltp, prevClose: j.prevClose ?? null }))
        .catch(() => undefined);
    setOpen(marketOpen());
    load();
    const id = setInterval(() => {
      setOpen(marketOpen());
      if (marketOpen() && document.visibilityState === "visible") load();
    }, 2000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, []);

  const change = q?.prevClose ? q.ltp - q.prevClose : null;
  const sign = change !== null && change < 0 ? "−" : "+";
  return (
    <Link href="/nifty?tab=channels" className="card live-card">
      <div className="live-card-top">
        <span className="small muted">NIFTY 50</span>
        {open !== null && (
          <span className="small muted">
            {open ? (
              <>
                <i className="live-dot" aria-hidden /> Live
              </>
            ) : (
              "Market closed"
            )}
          </span>
        )}
      </div>
      <div className="live-price">
        <strong>{q ? px(q.ltp) : "—"}</strong>
        {change !== null && q?.prevClose ? (
          <span className={change >= 0 ? "pos" : "neg"}>
            {sign}
            {px(Math.abs(change))} ({sign}
            {((Math.abs(change) / q.prevClose) * 100).toFixed(2)}%)
          </span>
        ) : null}
      </div>
      <div className="small" style={{ color: "var(--accent)", marginTop: 4 }}>
        Open the chart and today&apos;s call →
      </div>
    </Link>
  );
}
