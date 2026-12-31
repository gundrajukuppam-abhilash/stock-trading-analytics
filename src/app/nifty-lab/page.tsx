import type { Metadata } from "next";
import Link from "next/link";
import NiftyLabTab from "@/components/NiftyLabTab";

export const metadata: Metadata = {
  robots: { index: false },
  title: "Nifty analysis (lab copy) | TradeLens",
  description: "How much Nifty moves (standard deviation) and price channels with CE / PE calls for Nifty and its stocks.",
};

export default function NiftyLabPage() {
  return (
    <>
      <header className="topbar">
        <div className="container">
          <Link className="brand" href="/">
            TradeLens
          </Link>
          <span className="badge hide-sm">No login needed</span>
          <span className="spacer" />
          <a className="btn btn-sm btn-primary" href="/api/auth/login">
            Login with Zerodha
          </a>
        </div>
      </header>
      <main className="container page">
        <h1 style={{ fontSize: 24, marginBottom: 4 }}>Nifty analysis · lab copy</h1>
        <p className="muted" style={{ marginTop: 0, marginBottom: 20 }}>
          How much Nifty moves in a day, week or month, and price channels with CE / PE calls for Nifty and its 50 stocks.
        </p>
        <NiftyLabTab />
      </main>
    </>
  );
}
