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

const storageKey = (userId: string) => `tradelens:trades:${userId}`;

export default function Dashboard({ demo, userId, userName }: { demo: boolean; userId: string; userName: string }) {
  const [tab, setTab] = useState<Tab>("analysis");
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

  return (
    <>
      <header className="topbar">
        <div className="container">
          <a className="brand" href="/">
            TradeLens
          </a>
          {demo ? <span className="badge">Demo data</span> : null}
          <span className="spacer" />
          <span className="user-chip" title={`${userName} · ${userId}`}>
            <span className="hide-sm">{userId}</span>
            <span className="avatar" aria-hidden="true">
              {initials(userName)}
            </span>
          </span>
          {demo ? (
            <a className="btn btn-sm btn-primary" href="/api/auth/login">
              Login with Zerodha
            </a>
          ) : (
            <form action="/api/auth/logout" method="post">
              <button className="btn btn-sm" type="submit">
                Log out
              </button>
            </form>
          )}
        </div>
      </header>
      <main className="container page">
        <div className="tabs" role="tablist">
          {(
            [
              ["analysis", "P&L analysis"],
              ["account", "Account & positions"],
              ["trades", "Trade log"],
              ["signals", "Signals"],
              ["algo", "Algo trading"],
              ["nifty", "Nifty analysis"],
            ] as [Tab, string][]
          ).map(([key, label]) => (
            <button key={key} role="tab" className="tab" aria-selected={tab === key} onClick={() => setTab(key)}>
              {label}
            </button>
          ))}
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
        {tab === "nifty" && <NiftyTab />}
      </main>
    </>
  );
}
