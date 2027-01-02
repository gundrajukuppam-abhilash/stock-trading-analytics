"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { demoOverview, demoTrades } from "@/lib/demo";
import { fromKiteTrades } from "@/lib/kite-adapters";
import type { KiteHolding, KiteMargins, KiteOrder, KitePosition, KiteProfile, KiteTrade } from "@/lib/kite";
import { mergeTrades, parseConsoleTradebook } from "@/lib/tradebook";
import type { Trade } from "@/lib/types";
import AccountTab from "./AccountTab";
import HomeTab, { Lock, type Mode } from "./HomeTab";
import AlgoTab from "./AlgoTab";
import SignalsTab from "./SignalsTab";
import AnalysisTab from "./AnalysisTab";
import NiftyTab from "./NiftyTab";
import TradesTab from "./TradesTab";

export interface Overview {
  profile: KiteProfile;
  margins: KiteMargins;
  holdings: KiteHolding[];
  positions: { net: KitePosition[]; day: KitePosition[] };
  orders: KiteOrder[];
  trades: KiteTrade[];
}

type Tab = "home" | "analysis" | "account" | "trades" | "signals" | "algo" | "nifty";
export type { Tab as DashboardTab };

/** Screens that need a Zerodha login; guests see a short locked page instead. */
const LOCKED: Tab[] = ["signals", "algo", "analysis", "account", "trades"];

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

const TAB_STORE = "tl_tab";
const storageKey = (userId: string) => `tradelens:trades:${userId}`;

export default function Dashboard({
  mode,
  userId = "",
  userName = "",
  initialTab,
  error,
}: {
  mode: Mode;
  userId?: string;
  userName?: string;
  /** Opens on this screen instead of the last one used. */
  initialTab?: Tab;
  error?: string;
}) {
  const demo = mode === "demo";
  const guest = mode === "guest";
  const [tab, setTab] = useState<Tab>(initialTab ?? "home");
  const [moreOpen, setMoreOpen] = useState(false);
  /** Bumped to remount Nifty analysis on a section picked from Home. */
  const [niftyKey, setNiftyKey] = useState(0);
  useEffect(() => {
    try {
      if (initialTab) return;
      const saved = localStorage.getItem(TAB_STORE) as Tab | null;
      if (saved && saved in HEADS) setTab(saved);
    } catch {
      /* private mode */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Mounted on first visit (that starts the scan), then kept so results survive tab switches.
  const [signalsSeen, setSignalsSeen] = useState(false);
  if (tab === "signals" && !signalsSeen) setSignalsSeen(true);
  const [overview, setOverview] = useState<Overview | null>(demo ? (demoOverview as Overview) : null);
  const [overviewError, setOverviewError] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState<Trade[]>([]);
  const [loaded, setLoaded] = useState(false);

  // Live data from Kite.
  /** Reload account data from Kite. Resolves with a plain sentence saying what happened. */
  const loadOverview = useCallback(async (): Promise<{ ok: boolean; message: string }> => {
    if (demo || guest) return { ok: false, message: "Log in with Zerodha to fetch from Kite." };
    setOverviewError(null);
    try {
      const res = await fetch("/api/kite/overview", { cache: "no-store" });
      if (res.status === 401) {
        window.location.href = "/?error=" + encodeURIComponent("Your Zerodha session expired. Please log in again.");
        return { ok: false, message: "Your Zerodha session expired. Taking you to log in again…" };
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = json.error ?? `Zerodha didn't answer (error ${res.status}). Try again in a minute.`;
        setOverviewError(msg);
        return { ok: false, message: msg };
      }
      setOverview(json);
      const n = Array.isArray(json.trades) ? json.trades.length : 0;
      const time = new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" });
      return {
        ok: true,
        message: n
          ? `Fetched ${n} trade${n === 1 ? "" : "s"} from today on Kite (${time}). Funds updated too.`
          : `Kite has no trades for today (${time}), so nothing new to add. It only gives today's trades; upload a tradebook for older ones. Funds updated.`,
      };
    } catch {
      const msg = "Couldn't reach Zerodha. Check your connection and try again.";
      setOverviewError(msg);
      return { ok: false, message: msg };
    }
  }, [demo, guest]);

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
  const locked = guest && LOCKED.includes(tab);
  const hour = Number(new Date(Date.now() + 19800_000).toISOString().slice(11, 13));
  const first = userName.split(/\s+/)[0] || userName;
  const title =
    tab === "home" ? (guest ? "Nifty today" : `Good ${hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening"}${first ? `, ${first}` : ""}`) : head.title;
  /** Opens Nifty analysis on one of its sections. */
  const goNifty = (section: "channels" | "moves") => {
    try {
      localStorage.setItem("tl_nifty_section", section);
    } catch {
      /* private mode */
    }
    setNiftyKey((k) => k + 1);
    go("nifty");
  };
  const navItem = ([k, label, icon]: [Tab, string, IconName]) => (
    <button key={k} className="nav-item" aria-current={tab === k ? "page" : undefined} onClick={() => go(k)}>
      <Icon name={icon} />
      {label}
      {guest && LOCKED.includes(k) ? <Lock /> : k === "signals" ? <span className="count">50</span> : null}
    </button>
  );

  return (
    <div className="shell">
      <nav className="sidenav" aria-label="Main">
        <a className="brand" href="/">
          TradeLens
        </a>
        {navItem(["home", "Home", "home"])}
        <div className="nav-group">Markets</div>
        {NAV.slice(0, 3).map(navItem)}
        <div className="nav-group gap">{guest ? "My account · Zerodha" : "My account"}</div>
        {NAV.slice(3).map(navItem)}
        {guest ? (
          <div className="nav-guest">
            <strong>Guest</strong>
            <span>Prices can lag about a minute. Login adds live Kite data.</span>
            <a className="btn btn-primary" href="/api/auth/login">
              Login with Zerodha
            </a>
            <a className="small" href="/dashboard?demo=1">
              Try with demo data
            </a>
          </div>
        ) : (
          <div className="nav-user">
            <span className="avatar" aria-hidden="true">
              {initials(userName)}
            </span>
            <span className="who" title={userName}>
              <strong>{userId}</strong>
              <span>{demo ? "Demo data" : "Zerodha · live"}</span>
            </span>
            <AuthButton demo={demo} />
          </div>
        )}
      </nav>

      <div className="shell-main">
        <header className="m-header">
          <a className="brand" href="/">
            TradeLens
          </a>
          {guest ? (
            <a className="btn btn-sm btn-primary" href="/api/auth/login">
              Login
            </a>
          ) : (
            <button className="m-avatar" aria-label="Account" onClick={() => go("account")}>
              {initials(userName)}
            </button>
          )}
        </header>
        <main className="page">
          {error ? <div className="alert">{error}</div> : null}
          <div className="page-head">
            <div>
              <div className="kicker">
                {head.kicker}
                {demo ? <span className="badge sample">Demo data</span> : null}
              </div>
              <h1>{title}</h1>
              <p>
                {head.sub}
                <span className="status-line">
                  <span className="sep"> · </span>
                  {guest ? <span className="amber">Guest · prices may lag</span> : demo ? "Demo data" : "Live prices from Kite"}
                </span>
              </p>
            </div>
            {tab === "home" && guest ? (
              <div className="actions hide-sm">
                <a className="btn" href="/api/auth/login">
                  Login with Zerodha
                </a>
              </div>
            ) : null}
          </div>

          {locked ? (
            <LockedScreen tab={tab} onFree={() => goNifty("channels")} />
          ) : (
            <>
              {tab === "home" && (
                <HomeTab
                  mode={mode}
                  positions={overview?.positions?.net ?? null}
                  margins={overview?.margins ?? null}
                  openSetups={() => goNifty("channels")}
                  openMoving={() => goNifty("moves")}
                />
              )}
              {tab === "analysis" && (
                loaded && (
                  <AnalysisTab
                    trades={allTrades}
                    userId={userId}
                    demo={demo}
                    margins={overview?.margins ?? null}
                    onTradeFiles={handleFiles}
                    onFetch={demo ? undefined : loadOverview}
                    onClear={() => saveUploaded([])}
                  />
                )
              )}
              {tab === "account" &&
                (overviewError ? (
                  <div className="card">
                    <p className="neg">{overviewError}</p>
                    <button className="btn" onClick={() => loadOverview()}>
                      Retry
                    </button>
                  </div>
                ) : overview ? (
                  <AccountTab overview={overview} onRefresh={demo ? undefined : () => void loadOverview()} />
                ) : (
                  <div className="empty">Loading your account from Zerodha…</div>
                ))}
              {tab === "trades" && <TradesTab trades={allTrades} />}
            </>
          )}
          {signalsSeen && !guest && (
            <div hidden={tab !== "signals"}>
              <SignalsTab demo={demo} />
            </div>
          )}
          {/* Kept mounted so a running paper-trading session survives tab switches. */}
          {!guest && (
            <div hidden={tab !== "algo"}>
              <AlgoTab demo={demo} />
            </div>
          )}
          {tab === "nifty" && <NiftyTab key={niftyKey} funds={overview?.margins?.equity?.net ?? null} />}
        </main>
      </div>

      <div className="more-sheet" data-open={moreOpen} role="menu">
        {(
          [
            ["analysis", "P&L analysis", "pnl"],
            ["account", "Account & positions", "account"],
            ["trades", "Trade log", "log"],
          ] as [Tab, string, IconName][]
        ).map(([k, label, icon]) => (
          <button key={k} className="nav-item" role="menuitem" aria-current={tab === k ? "page" : undefined} onClick={() => go(k)}>
            <Icon name={icon} />
            {label}
            {guest ? <Lock /> : null}
          </button>
        ))}
        <div className="nav-item" style={{ cursor: "default" }}>
          <span className="muted">{guest ? "Guest" : userId}</span>
          <span style={{ marginLeft: "auto" }}>
            <AuthButton demo={demo || guest} />
          </span>
        </div>
      </div>
      <nav className="bottomnav" aria-label="Main">
        {(
          [
            ["home", "Home", "home"],
            ["nifty", "Nifty", "nifty"],
            ["signals", "Signals", "signals"],
            ["algo", "Algo", "algo"],
          ] as [Tab, string, IconName][]
        ).map(([k, label, icon]) => (
          <button key={k} aria-current={tab === k ? "page" : undefined} onClick={() => go(k)}>
            <Icon name={icon} />
            <span className="bn-label">
              {label}
              {guest && LOCKED.includes(k) ? <Lock size={10} /> : null}
            </span>
          </button>
        ))}
        <button aria-current={tab === "account" || tab === "trades" || tab === "analysis" ? "page" : undefined} aria-expanded={moreOpen} onClick={() => setMoreOpen((o) => !o)}>
          <Icon name="more" />
          More
        </button>
      </nav>
    </div>
  );
}

const LOCK_TEXT: Partial<Record<Tab, string>> = {
  signals: "Scans all 50 Nifty stocks for Buy CE and Buy PE setups, using live prices from your Kite account.",
  algo: "Runs the channel strategy live or on paper, and backtests it, using your Kite account.",
  analysis: "Win rate, charges and drawdowns from your Zerodha trades.",
  account: "Your funds, holdings, positions and orders, live from Kite.",
  trades: "Every closed trade from your Zerodha account, with charges.",
};

function LockedScreen({ tab, onFree }: { tab: Tab; onFree: () => void }) {
  return (
    <section className="card locked-screen">
      <span className="locked-icon">
        <Lock size={26} />
      </span>
      <h2>{HEADS[tab].kicker} needs your Zerodha login</h2>
      <p className="muted">{LOCK_TEXT[tab]}</p>
      <div className="actions">
        <a className="btn btn-primary btn-lg" href="/api/auth/login">
          Login with Zerodha
        </a>
        <a className="btn btn-lg" href="/dashboard?demo=1">
          See it with demo data
        </a>
      </div>
      <button className="linkish small" onClick={onFree}>
        Or open Nifty analysis, no login needed →
      </button>
    </section>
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

type IconName = "home" | "nifty" | "signals" | "algo" | "pnl" | "account" | "log" | "more";
const ICON_PATHS: Record<IconName, React.ReactNode> = {
  home: <path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />,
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
  home: { kicker: "Home", title: "Home", sub: "Nifty now, today's call and your day" },
  nifty: { kicker: "Nifty analysis", title: "Nifty 50", sub: "What's moving the index right now, and today's trade setups" },
  signals: { kicker: "Signals", title: "Nifty 50 scan", sub: "Algo strategy on the index and all 50 stocks · calls are Buy CE or Buy PE only" },
  algo: { kicker: "Algo trading", title: "Auto-trade the channel strategy", sub: "Paper trade it live, backtest it, and tune the rules" },
  analysis: { kicker: "P&L", title: "Return on your capital", sub: "ROI on the money you actually used, from your Zerodha trades and uploads" },
  account: { kicker: "Account & positions", title: "Your Zerodha account", sub: "Live from Kite" },
  trades: { kicker: "Trade log", title: "Every closed trade", sub: "Matched buys and sells, with Zerodha charges" },
};
