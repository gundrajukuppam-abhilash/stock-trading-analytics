import type { Metadata } from "next";
import Link from "next/link";
import NiftyTab from "@/components/NiftyTab";

export const metadata: Metadata = {
  title: "Nifty 50 move analysis — daily, weekly, monthly standard deviation | TradeLens",
  description: "How much does Nifty move in a day, week or month? Standard deviation, expected ranges and biggest moves across Nifty's history.",
};

export default function NiftyPage() {
  return (
    <>
      <header className="topbar">
        <div className="container">
          <Link className="brand" href="/">
            TradeLens
          </Link>
          <span className="badge">No login needed</span>
          <span className="spacer" />
          <Link className="btn btn-sm" href="/dashboard?demo=1">
            Try the dashboard
          </Link>
          <a className="btn btn-sm btn-primary" href="/api/auth/login">
            Login with Zerodha
          </a>
        </div>
      </header>
      <main className="container page">
        <h1 style={{ fontSize: 24, marginBottom: 4 }}>Nifty 50: how much does it move?</h1>
        <p className="muted" style={{ marginTop: 0, marginBottom: 20 }}>
          Daily, weekly and monthly moves across Nifty&apos;s history, what a &ldquo;normal&rdquo; move is (standard deviation), and how often
          it breaks out of that range.
        </p>
        <NiftyTab />
      </main>
    </>
  );
}
