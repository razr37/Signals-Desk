# Signal Desk — decision-tree trading monitor

A browser-based app that turns your trading decision tree into ENTER / EXIT / WATCH calls —
scan a market for the day's top setups, check tickers you already follow, or assess the
model's effectiveness by replaying history to see whether it would have made money.

New to this? Click **"What does this do? 📖"** in the top bar for a plain-language
explainer with no trading jargon.

## Quick start

1. Double-click **`index.html`** — it opens in your default browser. No install, no server.
2. Choose a mode:
   - **Scan a market** — pick a market (SGX / Nasdaq / NYSE) and a curated universe within
     it (see below), get the top 3/5/10 calls from that list for that day.
   - **Track my own counters** — type in tickers (e.g. `AAPL`, `D05.SI`, `TSLA`).
   - **Assess the model's effectiveness** — pick tickers and a lookback window (90/180/365
     days), see the $-and-% result of following the model's calls historically, compared to
     simply buying and holding over the same period.
3. (Optional but recommended) Get a free Twelve Data API key so calls are based on real
   prices instead of simulated demo data — see below.
4. Click the run button. Scan/watchlist results show:
   - An **ENTER / EXIT / WATCH** badge with a rule-match strength percentage (how strongly
     the data matches the tree's rules for that call — not a probability the price will
     actually move that way)
   - The exact path taken through your decision tree
   - A one-line plain-English reason
   - **Context row** — whether the day's move tracked the broader market or looks
     stock-specific; a valuation read (trailing vs. forward P/E for that stock); and
     whether price is above/below its own 50-day and 200-day moving averages (a classic
     trend-confirmation check)
   - An expandable **detailed rationale** — the full tool groups from your JSON tree, plus
     the underlying indicator readings

   Effectiveness assessment results show, per ticker: starting → ending balance, total
   return %, win rate, a buy-and-hold comparison (with a note when the gap is under 10
   points, since a close result isn't a meaningful edge either way), and an expandable
   trade-by-trade log.

   For two specific tickers — **CRWD** and **JPM** — the assessment also shows a fixed
   reference: how the model actually performed during the real 2022 down market, verified
   by hand against real historical data. This exists because a model that only gets tested
   during a strong bull run can look better (or worse) than it really is — the 2022
   reference is a known, checked counterexample showing how the same model behaved when
   the market wasn't simply going up. It's a fixed snapshot, not live data, and is only
   shown for tickers we've actually verified — we don't extrapolate it to others.

## What "Top 5 — Curated Large-Cap (NYSE)" actually means

Important to understand before trusting any scan result: **the app does not rank the
entire exchange.** The NYSE has roughly 2,200–2,400 listed companies and Nasdaq has
roughly 3,450 — this app checks a small, hand-picked sample (20 tickers) per universe,
not the full list. "Top 5" means "the best 5 *within that 20-ticker sample*," not "the
best 5 out of the whole exchange."

Every universe label says **"Curated"** for exactly this reason, and the dashboard header
always shows the sample size (e.g. "Top 5 of 20"). Two curated samples are offered per
US market:
- **Curated Large-Cap** — well-known, liquid names across sectors
- **Curated AI & Semiconductors** (Nasdaq) / **Curated AI Infrastructure** (NYSE) — names
  commonly associated with that theme. This is an editorial judgment call, not a computed
  classifier — there's no data field anywhere that objectively says "this company is an AI
  company."

We looked into ranking by real market cap instead of hand-picking, but Twelve Data's free
tier has no screener/ranking endpoint at any price — the only way to do it would be
fetching each candidate's market cap individually (~60-80 API calls just to assemble one
ranked list, which would take ~10 minutes on the free tier's 8-requests/minute limit
before a single ticker gets scanned). We chose honest hand-curated labeling over that cost.

Want a list that's neither of these curated samples? Use **"Track my own counters"**
(Option 2) — that mode has no fixed list at all; you type in any tickers you want.

## Getting a free data key (about a minute)

Without a key, the app runs on realistic simulated price data so you can try every mode
immediately — results are clearly labeled "DEMO DATA."

To get real prices:
1. Go to **twelvedata.com/register**.
2. Fastest option: click **"Sign up with Google"** right on that page — one click, no
   password to create. (A normal email signup works too.)
3. Copy the API key from your dashboard.
4. Paste it into the "Twelve Data API key" field in the app's setup screen, and optionally
   click "Verify this key works" for instant feedback.

Twelve Data's free Basic plan gives 8 requests/minute (800/day) and covers **US-listed
stocks, forex, and crypto only** — see the SGX note below for what that means for
Singapore tickers. Your key is stored only in your browser's local storage on your own
machine — it is never sent anywhere except directly to Twelve Data.

## A note on SGX (Singapore) coverage

**SGX tickers always run on simulated demo data, even if you have a key.** We checked
every free data source we could find (Twelve Data, Finnhub, EODHD, EODData, LSEG) and
none of them offer free historical price data for the Singapore Exchange — it's gated
behind a paid plan everywhere. Rather than silently fall back to demo data without telling
you, the app marks SGX with a clear "DEMO" badge in the market picker and labels every SGX
result card accordingly. If you have or get a Twelve Data **paid** plan (Grow tier or
above), this could be wired up — ask if you want that.

## How the calls are actually made

This isn't a black box. The pipeline is:

1. **Fetch** ~130–400+ days of daily price/volume history for each ticker (more for longer
   effectiveness assessments).
2. **Classify** the current scenario — trending, range-bound, breaking out, or showing
   reversal signs — using standard indicators (ADX, moving averages, Bollinger Band width,
   20-day range, etc.), computed transparently in `engine.js`.
3. **Walk your decision tree JSON** to the matching leaf node (e.g. `trend_ride`,
   `breakout_confirm`, `range`) — exactly the branches and tool groups you defined.
4. **Derive a verdict** (ENTER/EXIT/WATCH) and confidence score from that leaf's logic, and
   surface the leaf's own tool groups as the "detailed rationale."

**The effectiveness assessment** replays this same pipeline one day at a time across
history, using only the data that would have been available up to and including that day
(no lookahead) — opening a position on ENTER, closing it on EXIT, and reporting the result
against a simple buy-and-hold comparison over the same window.

This is a decision-support sketch, not investment advice — it's meant to apply your
framework consistently and quickly, not replace your judgment. Always sanity-check a call
against the detailed rationale before acting on it, and remember assessed performance
(simulated or real) does not predict future results.

## Sharing it with others (deploy to a public URL)

This app needs no backend or build step — it's plain HTML/JS that runs entirely in the
visitor's browser. That makes it deployable as a free **static site**.

### Deploy on Render

1. Push this folder to a GitHub (or GitLab/Bitbucket) repo.
2. In the [Render Dashboard](https://dashboard.render.com), click **New → Static Site** (a
   different service type from a Web Service — no server process needed here).
3. Connect the repo. Render should auto-detect the included `render.yaml`, or fill in
   manually:
   - **Build Command:** leave blank (or `true`)
   - **Publish Directory:** `.` (the repo root)
4. Click **Create Static Site**. You'll get a `your-app-name.onrender.com` URL within a
   minute or two — share that link.

Every visitor (including you) gets their own free Twelve Data key the first time they use
it — no key is ever stored in the deployed code, so the public link is safe to share even
if it spreads beyond the people you sent it to. Each person's calls are also rate-limited
independently (their own 8 requests/minute), so one person scanning a market doesn't affect
anyone else's quota.

### Other free static hosts

The same files work unmodified on **Vercel**, **Netlify**, **GitHub Pages**, or
**Cloudflare Pages** — drag-and-drop the folder (or connect the repo) on any of them, with
no build command needed.

## Files

- `index.html` — open this one. Everything else is loaded by it.
- `engine.js` / `engine.bundle.js` — the decision engine (same code; `.js` is the
  Node-testable version, `.bundle.js` is the browser-loaded copy).
- `backtest_engine.js` / `backtest_engine.bundle.js` — the day-by-day historical replay
  engine used by the "Assess the model's effectiveness" mode (internal file/variable names
  still say "backtest" — only the user-facing wording was renamed).
- `data-layer.js` — market definitions, each with multiple named curated universes
  (ticker lists), the Twelve Data client (candles, quotes, statistics/valuation),
  demo-only market flags, and the demo-data generator.
- `app.bundle.js` — the UI for all three modes.

## Running the test suite

The engine, data layer, backtest engine, and UI are covered by 110 automated tests:
- 21 engine unit tests (indicator math, scenario classification, edge cases, 50-day/200-day
  moving average trend confirmation)
- 19 data-layer unit tests (market-relative move, valuation, demo-only market flags,
  curated-universe structure and labeling)
- 10 backtest engine unit tests (no-lookahead guarantee, trade state machine, P&L math)
- 60 integration tests that load the real `index.html` in a simulated browser and drive
  clicks/typing through all three modes, key onboarding, the welcome modal, Top N
  selection, SGX demo-forcing, the curated universe picker, the valuation/trend
  confirmation UI, the materiality qualifier and 2022 reference, and the plain-language
  explainer modal

All passing, run via:

```
npm install jsdom
node run_tests.js
```

(`jsdom` is the only dependency, used purely for testing — the app itself needs nothing
installed to run.)

## Known limitations / next steps

- **Daily bars only.** The app classifies scenarios and assesses effectiveness off daily
  candles, not intraday data. Good fit for end-of-day or swing-trade style use; not built
  for intraday scalping.
- **SGX has no free real-data path** — see above. US-listed stocks (Nasdaq/NYSE) have full
  real-data coverage on the free tier.
- **Free-tier rate limits**: Twelve Data's Basic plan is 8 requests/minute, 800/day — fine
  for personal use and small effectiveness assessments, but a large market scan or a long
  multi-ticker assessment will take longer (the app throttles automatically to stay under
  the limit).
- **The 2022 reference only covers CRWD and JPM** — two tickers we manually verified
  against real historical data. It's not a general "test any ticker against any past year"
  feature yet; extending it to more tickers/years would need either more manual
  verification or a custom date-range picker wired to live data, which is a larger feature.
- **Valuation is a single-symbol read** (trailing vs. forward P/E for that stock), not a
  sector-peer comparison — Twelve Data's free tier doesn't expose a peer-list endpoint.
- **Curated universes are hand-picked, not computed.** See "What 'Top 5' actually means"
  above — edit the `universes` object inside each market in `data-layer.js`'s
  `MARKET_UNIVERSES` if you want different tickers or to add a new named theme.
- **Backtest is single-position, long-only, per-ticker independent** — no pyramiding,
  no shorting, no portfolio-level capital sharing across tickers.
- **Mobile**: this runs fine in a phone browser today (open `index.html` from a file host
  or a simple local server), but a packaged mobile app would need a separate build.
