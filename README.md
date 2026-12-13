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
