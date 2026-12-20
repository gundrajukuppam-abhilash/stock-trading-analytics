import type { Metadata } from "next";
import Link from "next/link";
import NiftyTab from "@/components/NiftyTab";

export const metadata: Metadata = {
  title: "Nifty 50 analysis — moves, price action and pattern outlook | TradeLens",
  description: "How much Nifty moves (standard deviation), candlestick price action with support and resistance, 15-minute price channels, and what happened after similar patterns in the past.",
};

export default function NiftyPage() {
  return (
    <>
      <header className="topbar">
        <div className="container">
          <Link className="brand" href="/">
            TradeLens
          </Link>
          <span className="badge hide-sm">No login needed</span>
          <span className="spacer" />
          <Link className="btn btn-sm hide-sm" href="/dashboard?demo=1">
            Try the dashboard
          </Link>
          <a className="btn btn-sm btn-primary" href="/api/auth/login">
            Login with Zerodha
          </a>
        </div>
      </header>
      <main className="container page">
        <h1 style={{ fontSize: 24, marginBottom: 4 }}>Nifty 50 analysis</h1>
        <p className="muted" style={{ marginTop: 0, marginBottom: 20 }}>
          How much Nifty moves in a day, week or month, price action on candlestick charts, price channels for Nifty and its 50 stocks on 5-minute to weekly candles, and what happened after similar patterns in the
          past.
        </p>
        <NiftyTab />
      </main>
    </>
  );
}
