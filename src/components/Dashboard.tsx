"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { demoOverview, demoTrades } from "@/lib/demo";
import { fromKiteTrades } from "@/lib/kite-adapters";
import type { KiteHolding, KiteMargins, KiteOrder, KitePosition, KiteProfile, KiteTrade } from "@/lib/kite";
import { mergeTrades, parseConsoleTradebook } from "@/lib/tradebook";
import type { Trade } from "@/lib/types";
import AccountTab from "./AccountTab";
import AlgoTab from "./AlgoTab";
import SignalsTab from "./SignalsTab";
import AnalysisTab from "./AnalysisTab";
import NiftyTab from "./NiftyTab";
import TradesTab from "./TradesTab";
import Upload from "./Upload";

export interface Overview {
  profile: KiteProfile;
  margins: KiteMargins;
  holdings: KiteHolding[];
  positions: { net: KitePosition[]; day: KitePosition[] };
  orders: KiteOrder[];
  trades: KiteTrade[];
}

type Tab = "analysis" | "account" | "trades" | "signals" | "algo" | "nifty";

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

const TAB_STORE = "tl_tab";
const storageKey = (userId: string) => `tradelens:trades:${userId}`;

export default function Dashboard({ demo, userId, userName }: { demo: boolean; userId: string; userName: string }) {
  const [tab, setTab] = useState<Tab>("nifty");
  const [moreOpen, setMoreOpen] = useState(false);
  useEffect(() => {
    try {
      const saved = localStorage.getItem(TAB_STORE) as Tab | null;
      if (saved && saved in HEADS) setTab(saved);
    } catch {
      /* private mode */
    }
  }, []);
  // Mounted on first visit (that starts the scan), then kept so results survive tab switches.
  const [signalsSeen, setSignalsSeen] = useState(false);
  if (tab === "signals" && !signalsSeen) setSignalsSeen(true);
  const [overview, setOverview] = useState<Overview | null>(demo ? (demoOverview as Overview) : null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState<Trade[]>([]);
  const [loaded, setLoaded] = useState(false);

  // Live data from Kite.
  const loadOverview = useCallback(async () => {
    if (demo) return;
    setOverviewError(null);
    const res = await fetch("/api/kite/overview", { cache: "no-store" });
    if (res.status === 401) {
      window.location.href = "/?error=" + encodeURIComponent("Your Zerodha session expired. Please log in again.");
      return;
    }
    const json = await res.json();
    if (!res.ok) setOverviewError(json.error ?? "Could not load data from Zerodha");
    else setOverview(json);
  }, [demo]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  // Uploaded tradebooks live in this browser only.
  useEffect(() => {
    if (demo) setUploaded(demoTrades());
    else {
      try {
        const raw = localStorage.getItem(storageKey(userId));
        if (raw) setUploaded(JSON.parse(raw));
      } catch {
        /* ignore corrupt storage */
      }
    }
    setLoaded(true);
  }, [demo, userId]);

  const saveUploaded = (trades: Trade[]) => {
    setUploaded(trades);
    if (!demo) {
      try {
        localStorage.setItem(storageKey(userId), JSON.stringify(trades));
      } catch {
        /* quota exceeded — keep in memory for this visit */
      }
    }
  };

  const handleFiles = async (files: File[]): Promise<string> => {
    let added: Trade[] = [];
    let skipped = 0;
    for (const f of files) {
      const parsed = parseConsoleTradebook(await f.text());
      added = added.concat(parsed.trades);
      skipped += parsed.skipped;
    }
    const merged = mergeTrades(uploaded, added);
    const newCount = merged.length - uploaded.length;
    saveUploaded(merged);
    return `Added ${newCount} new trades${merged.length - newCount > 0 && added.length > newCount ? ` (${added.length - newCount} duplicates ignored)` : ""}${skipped ? `, skipped ${skipped} unreadable rows` : ""}.`;
  };

  const allTrades = useMemo(
    () => mergeTrades(uploaded, overview ? fromKiteTrades(overview.trades) : []),
    [uploaded, overview],
  );

  const go = (t: Tab) => {
    setTab(t);
    setMoreOpen(false);
    try {
      localStorage.setItem(TAB_STORE, t);
    } catch {
      /* private mode */
    }
  };
  const head = HEADS[tab];

  return (
    <div className="shell">
      <nav className="sidenav" aria-label="Main">
        <a className="brand" href="/">
          TradeLens
        </a>
        <div className="nav-group">Markets</div>
        {NAV.slice(0, 3).map(([k, label, icon]) => (
          <button key={k} className="nav-item" aria-current={tab === k ? "page" : undefined} onClick={() => go(k)}>
            <Icon name={icon} />
            {label}
            {k === "signals" ? <span className="count">50</span> : null}
          </button>
        ))}
        <div className="nav-group gap">My account</div>
        {NAV.slice(3).map(([k, label, icon]) => (
          <button key={k} className="nav-item" aria-current={tab === k ? "page" : undefined} onClick={() => go(k)}>
            <Icon name={icon} />
            {label}
          </button>
        ))}
        <div className="nav-user">
          <span className="avatar" aria-hidden="true">
            {initials(userName)}
          </span>
          <span className="who" title={userName}>
            <strong>{userId}</strong>
            <span>{demo ? "Demo data" : "Zerodha"}</span>
          </span>
          <AuthButton demo={demo} />
        </div>
      </nav>

      <div className="shell-main">
        <header className="m-header">
          <a className="brand" href="/">
            TradeLens
          </a>
          <button className="m-avatar" aria-label="Account" onClick={() => go("account")}>
            {initials(userName)}
          </button>
        </header>
        <main className="page">
          <div className="page-head">
            <div>
              <div className="kicker">
                {head.kicker}
                {demo ? <span className="badge sample">Demo data</span> : null}
              </div>
              <h1>{head.title}</h1>
              <p>{head.sub}</p>
            </div>
          </div>

          {tab === "analysis" && (
            <div className="stack">
              <Upload
                demo={demo}
                tradeCount={allTrades.length}
                onFiles={handleFiles}
                onClear={() => saveUploaded([])}
              />
              {loaded && <AnalysisTab trades={allTrades} />}
            </div>
          )}
          {tab === "account" &&
            (overviewError ? (
              <div className="card">
                <p className="neg">{overviewError}</p>
                <button className="btn" onClick={loadOverview}>
                  Retry
                </button>
              </div>
            ) : overview ? (
              <AccountTab overview={overview} onRefresh={demo ? undefined : loadOverview} />
            ) : (
              <div className="empty">Loading your account from Zerodha…</div>
            ))}
          {tab === "trades" && <TradesTab trades={allTrades} />}
          {signalsSeen && (
            <div hidden={tab !== "signals"}>
              <SignalsTab demo={demo} />
            </div>
          )}
          {/* Kept mounted so a running paper-trading session survives tab switches. */}
          <div hidden={tab !== "algo"}>
            <AlgoTab demo={demo} />
          </div>
          {tab === "nifty" && <NiftyTab funds={overview?.margins?.equity?.net ?? null} />}
        </main>
      </div>

      <div className="more-sheet" data-open={moreOpen} role="menu">
        <button className="nav-item" role="menuitem" aria-current={tab === "account" ? "page" : undefined} onClick={() => go("account")}>
          <Icon name="account" />
          Account &amp; positions
        </button>
        <button className="nav-item" role="menuitem" aria-current={tab === "trades" ? "page" : undefined} onClick={() => go("trades")}>
          <Icon name="log" />
          Trade log
        </button>
        <div className="nav-item" style={{ cursor: "default" }}>
          <span className="muted">{userId}</span>
          <span style={{ marginLeft: "auto" }}>
            <AuthButton demo={demo} />
          </span>
        </div>
      </div>
      <nav className="bottomnav" aria-label="Main">
        {(
          [
            ["nifty", "Nifty", "nifty"],
            ["signals", "Signals", "signals"],
            ["algo", "Algo", "algo"],
            ["analysis", "P&L", "pnl"],
          ] as [Tab, string, IconName][]
        ).map(([k, label, icon]) => (
          <button key={k} aria-current={tab === k ? "page" : undefined} onClick={() => go(k)}>
            <Icon name={icon} />
            {label}
          </button>
        ))}
        <button aria-current={tab === "account" || tab === "trades" ? "page" : undefined} aria-expanded={moreOpen} onClick={() => setMoreOpen((o) => !o)}>
          <Icon name="more" />
          More
        </button>
      </nav>
    </div>
  );
}

function AuthButton({ demo }: { demo: boolean }) {
  return demo ? (
    <a className="btn btn-sm btn-primary" href="/api/auth/login">
      Login
    </a>
  ) : (
    <form action="/api/auth/logout" method="post">
      <button className="btn btn-sm" type="submit">
        Log out
      </button>
    </form>
  );
}

type IconName = "nifty" | "signals" | "algo" | "pnl" | "account" | "log" | "more";
const ICON_PATHS: Record<IconName, React.ReactNode> = {
  nifty: <path d="M3 3v18h18M7 14l4-4 3 3 5-6" />,
  signals: <path d="M13 2 4 14h7l-1 8 9-12h-7z" />,
  algo: (
    <>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M9 9h6v6H9z" />
    </>
  ),
  pnl: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 3v9l6 4" />
    </>
  ),
  account: (
    <>
      <rect x="3" y="6" width="18" height="13" rx="2" />
      <path d="M8 6V4h8v2" />
    </>
  ),
  log: <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />,
  more: <path d="M5 12h.01M12 12h.01M19 12h.01" />,
};
function Icon({ name }: { name: IconName }) {
  return (
    <svg className="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      {ICON_PATHS[name]}
    </svg>
  );
}

const NAV: [Tab, string, IconName][] = [
  ["nifty", "Nifty analysis", "nifty"],
  ["signals", "Signals", "signals"],
  ["algo", "Algo trading", "algo"],
  ["analysis", "P&L analysis", "pnl"],
  ["account", "Account & positions", "account"],
  ["trades", "Trade log", "log"],
];

const HEADS: Record<Tab, { kicker: string; title: string; sub: string }> = {
  nifty: { kicker: "Nifty analysis", title: "Nifty 50", sub: "What's moving the index right now, and today's trade setups" },
  signals: { kicker: "Signals", title: "Nifty 50 scan", sub: "Algo strategy on the index and all 50 stocks · calls are Buy CE or Buy PE only" },
  algo: { kicker: "Algo trading", title: "Auto-trade the channel strategy", sub: "Paper trade it live, backtest it, and tune the rules" },
  analysis: { kicker: "P&L analysis", title: "How your trading is going", sub: "From your Zerodha trades and uploaded tradebooks" },
  account: { kicker: "Account & positions", title: "Your Zerodha account", sub: "Live from Kite" },
  trades: { kicker: "Trade log", title: "Every closed trade", sub: "Matched buys and sells, with Zerodha charges" },
};
