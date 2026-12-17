import Link from "next/link";
import { getSession } from "@/lib/session";

export default async function Home({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const session = await getSession().catch(() => null);

  return (
    <>
      <header className="topbar">
        <div className="container">
          <span className="brand">TradeLens</span>
          <span className="spacer" />
          <Link className="btn btn-sm" href="/nifty">
            Nifty analysis
          </Link>
          {session ? (
            <Link className="btn btn-sm" href="/dashboard">
              Dashboard
            </Link>
          ) : null}
        </div>
      </header>
      <main className="container">
        <section className="hero">
          {error ? <div className="alert">{error}</div> : null}
          <h1>See what&apos;s really driving your trading P&amp;L</h1>
          <p>
            Log in with your Zerodha account. We read your trades, positions and holdings (we never place orders) and show you
            win rate, drawdowns, charges, your best and worst setups — and the habits that cost you money.
          </p>
          <div className="actions">
            {session ? (
              <Link className="btn btn-primary btn-lg" href="/dashboard">
                Continue as {session.userName}
              </Link>
            ) : (
              <a className="btn btn-primary btn-lg" href="/api/auth/login">
                Login with Zerodha Kite
              </a>
            )}
            <Link className="btn btn-lg" href="/dashboard?demo=1">
              Try with sample data
            </Link>
            <Link className="btn btn-lg" href="/nifty">
              Nifty analysis (no login)
            </Link>
          </div>
        </section>
        <section className="features">
          <Feature title="Trade-level P&L" text="Every buy and sell matched FIFO into round trips, with estimated brokerage, STT and fees." />
          <Feature title="Equity curve & drawdown" text="Daily cumulative P&L, worst peak-to-trough drop, streaks and green-day ratio." />
          <Feature title="Where you win and lose" text="Break P&L down by symbol, segment, intraday vs positional, weekday and holding period." />
          <Feature title="Plain-language insights" text="Holding losers too long? Overtrading on busy days? Charges eating profits? We call it out." />
          <Feature title="Live account view" text="Holdings, open positions, funds and today's orders — straight from Kite." />
          <Feature title="Private by design" text="We only read data and never place orders. Uploaded tradebooks are analysed in your browser and never stored on our servers." />
        </section>
      </main>
    </>
  );
}

function Feature({ title, text }: { title: string; text: string }) {
  return (
    <div className="card">
      <h2 style={{ marginBottom: 6 }}>{title}</h2>
      <div className="muted">{text}</div>
    </div>
  );
}
