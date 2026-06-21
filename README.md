# Signal Desk — decision-tree trading monitor

A browser-based app that turns your trading decision tree into daily ENTER / EXIT / WATCH
calls — either by scanning a market (SGX, Nasdaq, NYSE) for the top setups, or by checking
specific counters you already follow.

## Sharing it with others (deploy to a public URL)

This app needs no backend or build step — it's plain HTML/JS that runs entirely in the
visitor's browser. That makes it deployable as a free **static site**, the same way you'd
deploy any frontend-only project.

### Deploy on Render (same platform as your other apps)

1. Push this folder to a GitHub (or GitLab/Bitbucket) repo.
2. In the [Render Dashboard](https://dashboard.render.com), click **New → Static Site** (a
   different service type from a Web Service — no server process needed here).
3. Connect the repo. Render should auto-detect the included `render.yaml`, or fill in
   manually:
   - **Build Command:** leave blank (or `true`)
   - **Publish Directory:** `.` (the repo root)
4. Click **Create Static Site**. You'll get a `your-app-name.onrender.com` URL within a
   minute or two — share that link.

Every visitor (including you) pastes in their own free Finnhub key the first time they use
it — see the in-app "Get my free key" button, which opens Finnhub's signup in a new tab and
walks through pasting the key back in. No key is ever stored in the deployed code, so the
public link is safe to share even if it spreads beyond the people you sent it to.

### Other free static hosts

The same files work unmodified on **Vercel**, **Netlify**, **GitHub Pages**, or
**Cloudflare Pages** — drag-and-drop the folder (or connect the repo) on any of them, with
no build command needed.

## Quick start (running locally instead)

1. Double-click **`index.html`** — it opens in your default browser. No install, no server.
2. Choose a mode:
   - **Scan a market** — pick SGX / Nasdaq / NYSE, get the top 3–5 calls for that day.
   - **Track my own counters** — type in tickers (e.g. `AAPL`, `D05.SI`, `TSLA`).
3. (Optional but recommended) Paste in a free Finnhub API key so the calls are based on
   real prices instead of simulated demo data — see below.
4. Click the run button. Each result shows:
   - An **ENTER / EXIT / WATCH** badge with a conviction percentage
   - The exact path taken through your decision tree (e.g. *Stock is trending → Trend
     confirmed — how do I ride it?*)
   - A one-line plain-English reason
   - **Context row** — whether the day's move tracked the broader market (e.g. a 10% drop
     that happened alongside a market-wide selloff) or looks stock-specific, plus a
     valuation read (P/E vs. its sector peers' median P/E)
   - An expandable **detailed rationale** — the full tool groups from your JSON tree, plus
     the underlying indicator readings (ADX, RSI, volume ratio, etc.)

## What the context row actually tells you

This was added to answer a specific question: *"it dropped 10% — was that because the
whole market dropped, or is something wrong with this stock, and is it cheap enough to be
worth it?"* Two checks run alongside the technical signal:

- **Market-relative move** — the stock's latest-day % change is compared against a
  benchmark for its market (Nasdaq → QQQ, NYSE → DIA, SGX → ES3.SI — liquid
  index-tracking ETFs, used because direct index data needs a paid plan on most free
  data APIs). Tagged **MARKET-WIDE** if the stock moved with the benchmark, or
  **STOCK-SPECIFIC** if it moved independently — which is most of the judgment call right
  there.
- **Valuation vs. sector** — the stock's P/E is compared against the median P/E of a
  handful of same-sector peers (fetched live from Finnhub's free peer-comparison data).
  Tagged **CHEAP**, **RICH**, or **INLINE** relative to that peer group.

**Honest limitation:** comparing today's P/E against *that stock's own* historical average
P/E (rather than just its sector peers) needs multi-year fundamental history, which
Finnhub's free tier doesn't expose. The app clearly labels this as unavailable rather than
faking it — if you need that specific comparison, you'd need a paid data plan, and I can
wire it in if you get one.

Both checks degrade gracefully: if peer or benchmark data isn't available for a given
ticker or run, the card says so plainly instead of guessing.

## Getting a free data key (2 minutes, no cost)

Without a key, the app runs on realistic *simulated* price data so you can try the whole
flow immediately — every demo card is clearly labeled "DEMO DATA."

To get real prices:
1. Go to **finnhub.io/register** and sign up (free).
2. Copy the API key from your dashboard.
3. Paste it into the "Finnhub API key" field in the app's setup screen.

Finnhub's free tier gives 60 requests/minute, which is enough to scan a 20-stock market
universe in well under a minute. **SGX coverage on the free tier is limited** — US listings
(Nasdaq/NYSE) will work reliably; Singapore tickers may return no data depending on your
plan. If that happens, the app tells you clearly rather than failing silently.

Your key is stored only in your browser's local storage on your own machine — it is never
sent anywhere except directly to Finnhub's API.

## How the calls are actually made

This isn't a black box. The pipeline is:

1. **Fetch** ~130 days of daily price/volume history for each ticker.
2. **Classify** the current scenario — trending, range-bound, breaking out, or showing
   reversal signs — using standard indicators (ADX, moving averages, Bollinger Band
   width, 20-day range, etc.), computed transparently in `engine.js`.
3. **Walk your decision tree JSON** to the matching leaf node (e.g. `trend_ride`,
   `breakout_confirm`, `range`) — exactly the branches and tool groups you defined.
4. **Derive a verdict** (ENTER/EXIT/WATCH) and confidence score from that leaf's logic,
   and surface the leaf's own tool groups as the "detailed rationale."

This is a decision-support sketch, not investment advice — it's meant to apply your
framework consistently and quickly, not replace your judgment. Always sanity-check a call
against the detailed rationale before acting on it.

## Files

- `index.html` — open this one. Everything else is loaded by it.
- `engine.js` / `engine.bundle.js` — the decision engine (same code; `.js` is the
  Node-testable version, `.bundle.js` is the browser-loaded copy).
- `data-layer.js` — market ticker lists + benchmark ETF proxies, the Finnhub client
  (candles, fundamentals, peers), market-relative move and valuation logic, and the
  demo-data generator.
- `app.bundle.js` — the UI.

## Running the test suite

The engine, data layer, and UI are covered by 46 automated tests (17 engine unit tests on
indicator math and scenario classification, 13 data-layer unit tests on the market-relative
move and valuation logic, 16 integration tests that load the real `index.html` in a
simulated browser and drive clicks/typing through both modes including the new context
section) — all passing, run via `node run_tests.js`.

```
npm install jsdom
node run_tests.js
```

(`jsdom` is the only dependency, used purely for testing — the app itself needs nothing
installed to run.)

## Known limitations / next steps

- **Daily bars only.** The app classifies scenarios off daily candles, so calls update
  once you re-run a scan, not tick-by-tick. Good fit for end-of-day or swing-trade style
  use; not built for intraday scalping.
- **SGX / international coverage** depends on your data plan — see above.
- **Index benchmarks are ETF proxies** (QQQ / DIA / ES3.SI), not the literal index value,
  since direct index data is a paid add-on on most free financial data APIs. ETF proxies
  track their index closely enough for "did this move with the market" purposes.
- **Valuation is sector-relative, not historical.** P/E is compared against current
  sector-peer medians, not the stock's own multi-year average — that needs a paid data
  plan's deeper fundamentals history.
- **Scan universes** (the Nasdaq/NYSE/SGX ticker lists in `data-layer.js`) are a
  reasonable large-cap starting set, not the live, official index membership — edit the
  `MARKET_UNIVERSES` object in `data-layer.js` if you want a different list.
- **Mobile**: this runs fine in a phone browser today (open `index.html` from a file host
  or a simple local server), but a packaged mobile app would need a separate build —
  happy to help with that as a next step if useful.
