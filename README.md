# TradeLens — trading analytics for Zerodha

A website where traders log in with their Zerodha account (the same Kite Connect
OAuth flow Sensibull and other Kite apps use) and get an analysis of their trade
book, P&L, charges and habits.

**Try it without an account:** run the app and open `/dashboard?demo=1`.

## What it does

| | |
|---|---|
| **Login with Zerodha** | Kite Connect OAuth. The access token is kept only in an encrypted, httpOnly cookie — no database. Logout revokes the token at Zerodha. |
| **Account & positions** | Live funds, holdings (with unrealised P&L and day change), open positions with M2M, and today's orders (incl. rejections). |
| **P&L analysis** | Every fill matched FIFO into round trips → net P&L after estimated charges, win rate, profit factor, expectancy, equity curve, drawdown, streaks, P&L by month / weekday / symbol / instrument / holding period / intraday vs positional / long vs short, and an indicative tax-head split. |
| **Insights** | Plain-language callouts: break-even win rate vs actual, holding losers longer than winners, charges eating profits, overtrading on busy days, loss concentration in a few symbols, best/worst weekday. |
| **Trade log** | Every round trip with entry/exit, holding time, gross, charges and net. CSV export. |
| **Algo trading** | Multi-timeframe price-action strategy (weekly bias → daily PDH/PDL → 15-minute entry) with a **backtest** on Kite historical data and **paper trading** on live prices. Simulation only — never places orders. |
| **Nifty analysis** (no login) | Public page at `/nifty`, also a dashboard tab. Daily, weekly and monthly Nifty 50 moves since Sep 2007: standard deviation (σ) in % and in points at today's level, a plain-language σ explainer, histogram vs a bell curve, how often moves stay inside ±1/2/3σ, the expected range from the last close, σ by year, and the biggest rises and falls. |

### Algo trading (simulation only)

Strategy (`src/lib/strategy.ts`), every rule configurable in the UI:

1. **Weekly bias** — the last completed week closing above the prior week's high makes the bias bullish; closing below its low makes it bearish; otherwise it carries over.
2. **Daily** — the same rule on daily candles as confirmation, plus the previous day's high/low (PDH/PDL) as key levels.
3. **15-minute entry** in the bias direction: a candle closing through PDH/PDL, or an inside-bar breakout. Stop at the signal candle (or a fixed %), target as an R multiple, position sized from ₹ risk per trade, squared off intraday.

Only completed higher-timeframe candles are used (tested: no look-ahead). Backtest and paper trading
run the same deterministic simulator, so a paper trade always matches what the backtest would have done.

- **Backtest** pulls daily + 15-minute candles via `/api/kite/candles` (Kite historical API) and scores trades with the same P&L/charges engine as the analysis tab.
- **Paper trading** re-checks live prices every minute *while the browser tab is open* and logs the orders the strategy would place. In demo mode it replays the last three sessions of synthetic data.
- Needs **market-data and historical-data access** on your Kite Connect app.
- **Why no live orders:** Zerodha requires order API calls to come from a static IP registered on the Kite app, which Vercel doesn't provide, and SEBI's retail algo rules may require broker/exchange approval. Live execution would need a separate always-on server with a static IP.

### Nifty analysis (no login)

`/api/nifty/history` is public and fetches the full NIFTY 50 daily history from Yahoo Finance's chart
endpoint (`^NSEI`), cached for 6 hours on the server and CDN, so it needs no Kite keys. All statistics are computed in the browser
(`src/lib/nifty-stats.ts`): moves are close-to-close against the previous period's close, weeks run Mon–Fri,
months are calendar months, and σ is the sample standard deviation. Yahoo's history starts on 17 Sep 2007;
Nifty data back to 1990 is published at niftyindices.com but isn't included yet.

### Why there's a tradebook upload

Kite Connect's `/trades` endpoint only returns **today's** trades — there is no
public API for historical trades. So, like other Kite analytics tools, the app
asks users to download their tradebook from
[Console → Reports → Tradebook](https://console.zerodha.com/reports/tradebook)
(CSV, one segment and up to a year at a time) and drop it in. Files are parsed
**in the browser** and stored only in that browser's `localStorage`; they never
reach the server. Today's trades from the API are merged in automatically and
de-duplicated by trade id.

## Setup

### 1. Create a Kite Connect app

1. Sign up at <https://developers.kite.trade> and create an app.
   - To let *other people* log in, you need a paid **Kite Connect** app. The free
     "Personal" tier only works for your own account. Check Zerodha's current
     pricing/terms before launching publicly.
2. Set the app's **Redirect URL** to `https://YOUR_DOMAIN/api/auth/callback`
   (for local dev: `http://localhost:3000/api/auth/callback`).
3. Copy the **API key** and **API secret**.

### 2. Configure and run

```bash
cp .env.example .env.local   # then fill in the values
npm install
npm run dev                  # http://localhost:3000
```

| Variable | |
|---|---|
| `KITE_API_KEY`, `KITE_API_SECRET` | From your Kite Connect app |
| `SESSION_SECRET` | 32+ random chars (`openssl rand -hex 32`) — encrypts the session cookie |
| `APP_URL` | Public base URL, e.g. `https://tradelens.example.com` |

### 3. Deploy

Any Node host works. On Vercel: import the repo, add the four env vars, deploy,
then update the Kite app's Redirect URL to the production domain.

## How it works

```
Browser ──► /api/auth/login ──► kite.zerodha.com/connect/login  (user logs in)
        ◄── /api/auth/callback?request_token=…   (server exchanges it for an
             access_token with SHA-256(api_key + request_token + api_secret),
             stores it in an AES-GCM-encrypted httpOnly cookie, valid until 6 AM IST)
Browser ──► /api/kite/overview ──► profile, margins, holdings, positions, orders, trades
Browser: tradebook CSV + today's trades ──► FIFO matching ──► stats, charts, insights
```

```
src/
  app/
    page.tsx                  landing page
    dashboard/page.tsx        session gate → <Dashboard/>
    api/auth/{login,callback,logout}/route.ts
    api/kite/overview/route.ts
  lib/
    kite.ts                   Kite Connect REST client (server-only)
    session.ts                encrypted cookie session
    tradebook.ts              Console CSV parser + merge/dedupe
    analytics.ts              FIFO matching, statistics, insights
    charges.ts                Zerodha charges estimator (rates in one table)
    demo.ts                   fictional sample data
  components/                 Dashboard, AnalysisTab, AccountTab, TradesTab, charts
```

```bash
npm test          # analytics, CSV parsing, charges, Kite adapter
npm run typecheck
```

## Known limitations

- **Charges are estimates** from Zerodha's published rate card (`src/lib/charges.ts`);
  DP charges aren't included and rates change. Console's P&L report is the source of truth.
- **Corporate actions** (splits, bonuses, mergers) aren't adjusted, so P&L on affected stocks will be off.
- Equity sells with no prior buy in the uploaded data (shares bought before the
  tradebook's date range) are excluded and flagged rather than treated as shorts.
- The tax view is indicative only and is not tax advice.
- The app never places orders, but a Kite Connect access token technically can —
  keep `SESSION_SECRET` and `KITE_API_SECRET` safe.
