import Link from "next/link";
import { getSession } from "@/lib/session";
import LiveNifty from "@/components/LiveNifty";

export default async function Home({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const session = await getSession().catch(() => null);

  return (
    <>
      <header className="topbar">
        <div className="container">
          <span className="brand">TradeLens</span>
          <span className="spacer" />
          {session ? (
            <Link className="btn btn-sm btn-primary" href="/dashboard">
              Dashboard
            </Link>
          ) : (
            <a className="btn btn-sm btn-primary" href="/api/auth/login">
              Login with Zerodha
            </a>
          )}
        </div>
      </header>
      <main className="container home">
        {error ? <div className="alert">{error}</div> : null}
        <section className="home-hero">
          <h1>Nifty option calls from price channels</h1>
          <p>Live Nifty chart with its channels, and one clear call at a time: buy a CE or buy a PE, with entry, stop and targets.</p>
          <LiveNifty />
          <div className="actions">
            <Link className="btn btn-primary btn-lg" href="/nifty?tab=channels">
              Open Nifty chart
            </Link>
            {session ? (
              <Link className="btn btn-lg" href="/dashboard">
                Continue as {session.userName}
              </Link>
            ) : (
              <a className="btn btn-lg" href="/api/auth/login">
                Login with Zerodha
              </a>
            )}
          </div>
        </section>

        <section className="home-cards">
          <Tile href="/nifty?tab=channels" title="Nifty & its 50 stocks" tag="No login" text="Channels on 5-min to weekly charts, today's call and tomorrow's plan." />
          <Tile href="/dashboard" title="Signals" tag="Zerodha" text="Scan all 50 Nifty stocks for CE / PE setups, with real Kite premiums." />
          <Tile href="/dashboard" title="Your trades & P&L" tag="Zerodha" text="Win rate, charges and drawdowns from your Zerodha trades." />
        </section>

        <p className="muted small home-foot">Read-only: TradeLens never places orders. Calls are rules, not investment advice.</p>
      </main>
    </>
  );
}

function Tile({ href, title, tag, text }: { href: string; title: string; tag: string; text: string }) {
  return (
    <Link href={href} className="card home-tile">
      <div className="live-card-top">
        <h2>{title}</h2>
        <span className="badge">{tag}</span>
      </div>
      <div className="muted small">{text}</div>
    </Link>
  );
}
