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
| **Signals** | Scans the NIFTY 50 index and all 50 constituents with the same price-action rules as the algo tab: weekly/daily bias, PDH/PDL, and the latest 15-minute breakout / inside-bar signal with entry, stop and target. Tap any stock for a zoomable candlestick chart with buy/sell markers. Re-scans every 15 minutes while the market is open. |
| **Algo trading** | Multi-timeframe price-action strategy (weekly bias → daily PDH/PDL → 15-minute entry) with a **backtest** on Kite historical data and **paper trading** on live prices. Simulation only — never places orders. |
| **Nifty analysis** (no login) | Public page at `/nifty`, also a dashboard tab, in four sections. **Moves & σ:** daily, weekly and monthly standard deviation, a histogram against the bell curve, expected ranges, σ by year and the biggest moves. **Price action:** daily, weekly and monthly candlestick charts with 20/50/200 moving averages, swing highs and lows, trend structure, support and resistance, and the latest candle patterns. **Channels · stocks:** for the Nifty 50 index or any of its 50 stocks, on 5-min, 15-min, 1-hour, daily or weekly candles: rule-drawn rising and falling channels (10-candle swings, the line with the most touches), a short channel (2-candle swings; intraday from yesterday's open) and channels you draw yourself, with each line's value ahead, the rejection and middle-line setups, what the next close must do, a walk-forward test of every setup, and a long-call plan drawn on the chart: live Buy / SL / Target with premiums, the next likely trade while waiting, and after the close tomorrow's trade for a gap-up, flat or gap-down open. The rules are as written for Nifty 15-min; elsewhere every point distance is scaled by that chart's typical candle size. Stock calls need your lot size (Edit limits); daily and weekly charts show price levels only. ⓘ buttons explain each part. **Pattern outlook:** the 20 most similar past 20-day paths and what followed, the range they imply, odds after 41 setups (30 pure price action — swing structure, breakouts, support and resistance, inside bars, weekly structure, candles — plus 11 moving-average and RSI setups) compared with normal, and a walk-forward track record of the method. |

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

**Pattern outlook is not a forecast.** `src/lib/nifty-patterns.ts` finds the 20 past windows whose 20-day price path is
closest to the latest one (RMS distance of the log-price path, at least 5 days apart, and only windows whose outcome was already
known). It then summarises what followed. The page also runs a walk-forward test of that same method over about 740 past dates,
using only data available at each date. On Nifty 2007–2026 it got the direction right 50–54% of the time, against 57–61% for
simply saying "higher", and the correlation between its calls and what happened is about 0. The page shows those numbers
above the outlook. Setup odds (trend, RSI, streaks, 52-week range, big days and candle patterns) are compared with the normal
odds by a two-standard-error test on independent episodes. None of the 41 setups currently passes, including the 14 swing-structure, breakout, support/resistance, inside-bar and weekly ones.

### Signals scanner

- Universe: `src/lib/nifty50.ts` (index + constituents from niftyindices.com). NSE rebalances the NIFTY 50 in March and September; update the list then.
- `/api/kite/scan` loads ~200 days of daily and ~10 sessions of 15-minute candles for up to 8 symbols per call, with one LTP call per batch and historical requests spaced to stay under Kite's ~3/second limit. A full scan of 51 symbols takes about 40 seconds.
- `src/lib/signals.ts` runs the strategy simulator on that data. While the market is open, setups and levels refer to today; after the close, to the next session.
- All charts zoom: pinch / spread with two fingers on phones, drag sideways to pan, Ctrl/⌘ + scroll or trackpad pinch on desktop, +/− buttons, double-tap or Reset to see everything.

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
