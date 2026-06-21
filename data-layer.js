// ============================================================================
// DATA LAYER — market universes, Finnhub client, and a demo-data fallback.
// ============================================================================

const MARKET_UNIVERSES = {
  NASDAQ: {
    label: 'Nasdaq',
    exchangeSuffix: '',
    tickers: ['NVDA','AAPL','GOOGL','MSFT','AMZN','AVGO','META','TSLA','NFLX','COST',
              'AMD','MU','CSCO','LRCX','AMAT','ADBE','QCOM','PEP','INTC','TXN'],
    // Index access (e.g. ^NDX) is restricted on Finnhub's free tier, so we use
    // a liquid index-tracking ETF as a market-context proxy instead — same
    // candle endpoint, no special licensing needed.
    benchmark: { symbol: 'QQQ', label: 'Nasdaq-100 (QQQ)' },
  },
  NYSE: {
    label: 'NYSE',
    exchangeSuffix: '',
    tickers: ['BRK.B','JPM','V','WMT','UNH','JNJ','PG','HD','MA','XOM',
              'BAC','KO','ORCL','CVX','ABBV','CRM','MRK','GE','WFC','DIS'],
    benchmark: { symbol: 'DIA', label: 'Dow Jones (DIA)' },
  },
  SGX: {
    label: 'SGX (Singapore)',
    exchangeSuffix: '.SI',
    tickers: ['D05.SI','O39.SI','U11.SI','C6L.SI','Z74.SI','C38U.SI','A17U.SI','S68.SI',
              'BN4.SI','U96.SI','C09.SI','Y92.SI','G13.SI','F34.SI','S58.SI','V03.SI'],
    note: 'SGX coverage on free data tiers is limited and often delayed/unavailable — see note below if quotes fail to load.',
    benchmark: { symbol: 'ES3.SI', label: 'Straits Times Index (ES3.SI)' },
  },
};

// ---------------------------------------------------------------------------
// Finnhub client — real CORS-enabled REST API, free tier 60 calls/min.
// Docs: https://finnhub.io/docs/api
// ---------------------------------------------------------------------------
const Finnhub = {
  base: 'https://finnhub.io/api/v1',
  queue: [],
  active: 0,
  maxConcurrent: 4,
  minGapMs: 1050, // stay safely under 60/min even with concurrency
  lastCallAt: 0,

  async _throttledFetch(url) {
    const now = Date.now();
    const wait = Math.max(0, this.lastCallAt + this.minGapMs - now);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastCallAt = Date.now();
    const res = await fetch(url);
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(`Finnhub ${res.status}: ${text || res.statusText}`);
    }
    return res.json();
  },

  async getDailyCandles(symbol, apiKey, days = 130) {
    const to = Math.floor(Date.now() / 1000);
    const from = to - days * 24 * 60 * 60;
    const url = `${this.base}/stock/candle?symbol=${encodeURIComponent(symbol)}&resolution=D&from=${from}&to=${to}&token=${encodeURIComponent(apiKey)}`;
    const data = await this._throttledFetch(url);
    if (data.s === 'no_data' || !data.c || !data.c.length) {
      throw new Error('No data returned for this symbol — check the ticker or your plan/coverage for this exchange.');
    }
    const candles = data.t.map((t, i) => ({
      t: t * 1000, o: data.o[i], h: data.h[i], l: data.l[i], c: data.c[i], v: data.v[i],
    }));
    return candles;
  },

  async getQuote(symbol, apiKey) {
    const url = `${this.base}/quote?symbol=${encodeURIComponent(symbol)}&token=${encodeURIComponent(apiKey)}`;
    return this._throttledFetch(url);
  },

  // Basic financials (P/E, P/B, PEG, 52wk range, etc). Some accounts/exchanges
  // may not have this on the free tier — callers should treat a thrown error
  // as "valuation unavailable," not a fatal failure for the whole ticker.
  async getBasicFinancials(symbol, apiKey) {
    const url = `${this.base}/stock/metric?symbol=${encodeURIComponent(symbol)}&metric=all&token=${encodeURIComponent(apiKey)}`;
    const data = await this._throttledFetch(url);
    if (!data || !data.metric) throw new Error('No fundamentals returned for this symbol.');
    return data.metric;
  },

  // Sector/industry peers — free on Finnhub's standard tier. Returns a list
  // of ticker symbols including the queried symbol itself.
  async getPeers(symbol, apiKey) {
    const url = `${this.base}/stock/peers?symbol=${encodeURIComponent(symbol)}&token=${encodeURIComponent(apiKey)}`;
    const data = await this._throttledFetch(url);
    if (!Array.isArray(data)) throw new Error('No peer list returned for this symbol.');
    return data;
  },
};

// ---------------------------------------------------------------------------
// Valuation context — combines a stock's own P/E/PB/PEG with a sector-peer
// median, computed from real peer fundamentals where the free tier allows it.
// Designed to degrade gracefully: every failure point is caught individually
// so a missing peer or a 403 on one metric never blocks the rest of the card.
// ---------------------------------------------------------------------------
async function getValuationContext(symbol, apiKey, { maxPeers = 5 } = {}) {
  const result = {
    pe: null, pb: null, peg: null,
    peerMedianPE: null, peerCount: 0, peerSymbolsUsed: [],
    ownHistoryAvailable: false, // free tier doesn't expose multi-year fundamentals
    error: null,
  };

  let ownMetrics;
  try {
    ownMetrics = await Finnhub.getBasicFinancials(symbol, apiKey);
  } catch (err) {
    result.error = `Valuation data unavailable for ${symbol} (${err.message})`;
    return result;
  }
  result.pe = pickFirst(ownMetrics, ['peTTM', 'peBasicExclExtraTTM', 'peExclExtraTTM', 'peNormalizedAnnual']);
  result.pb = pickFirst(ownMetrics, ['pbAnnual', 'pbQuarterly']);
  result.peg = pickFirst(ownMetrics, ['pegTTM', 'pegAnnual']);

  // Sector-relative median P/E, built from real peer fundamentals (free-tier
  // friendly): fetch a handful of peers' own P/E and take the median. Any
  // peer that fails (missing data, rate limit) is simply skipped rather than
  // failing the whole comparison.
  try {
    const peers = await Finnhub.getPeers(symbol, apiKey);
    const candidatePeers = peers.filter((p) => p !== symbol).slice(0, maxPeers);
    const peerPEs = [];
    for (const peerSymbol of candidatePeers) {
      try {
        const m = await Finnhub.getBasicFinancials(peerSymbol, apiKey);
        const pe = pickFirst(m, ['peTTM', 'peBasicExclExtraTTM', 'peExclExtraTTM']);
        if (pe != null && pe > 0 && pe < 500) { // sanity bound against bad/extreme data
          peerPEs.push(pe);
          result.peerSymbolsUsed.push(peerSymbol);
        }
      } catch (_) { /* skip this peer, not fatal */ }
    }
    if (peerPEs.length >= 2) {
      result.peerMedianPE = median(peerPEs);
      result.peerCount = peerPEs.length;
    }
  } catch (err) {
    // peer list itself unavailable — leave peerMedianPE null, not an error for the whole result
  }

  return result;
}

function pickFirst(obj, keys) {
  for (const k of keys) {
    if (obj[k] != null && Number.isFinite(obj[k])) return obj[k];
  }
  return null;
}

function median(arr) {
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// ---------------------------------------------------------------------------
// Market-relative move — compares a stock's latest-day % change against its
// market's benchmark ETF proxy on the same day, so a 10% drop that moved with
// a market-wide selloff reads very differently from an isolated 10% drop.
// ---------------------------------------------------------------------------
function computeMarketRelativeMove(stockCandles, benchmarkCandles) {
  if (!stockCandles || stockCandles.length < 2 || !benchmarkCandles || benchmarkCandles.length < 2) {
    return null;
  }
  const stockChgPct = pctChangeLastBar(stockCandles);
  const benchChgPct = pctChangeLastBar(benchmarkCandles);
  if (stockChgPct == null || benchChgPct == null) return null;

  const delta = stockChgPct - benchChgPct; // positive = outperformed market that day
  // "Moved with the market" if both moved the same direction and the stock's
  // move isn't wildly disproportionate to the benchmark's move.
  const sameDirection = Math.sign(stockChgPct) === Math.sign(benchChgPct) && benchChgPct !== 0;
  const movedWithMarket = sameDirection && Math.abs(delta) <= Math.max(2, Math.abs(benchChgPct) * 0.6);

  return { stockChgPct, benchChgPct, delta, movedWithMarket };
}

function pctChangeLastBar(candles) {
  const n = candles.length;
  if (n < 2) return null;
  const last = candles[n - 1].c, prev = candles[n - 2].c;
  if (!prev) return null;
  return ((last - prev) / prev) * 100;
}

// ---------------------------------------------------------------------------
// Demo data — deterministic-per-symbol synthetic OHLCV so the app is fully
// explorable with zero setup. Each symbol gets a stable "personality"
// (trending / range / breakout / reversal-prone) derived from a hash of its
// own ticker string, so the same symbol always demos the same way within a
// session, but different symbols show the app's range of behavior.
// ---------------------------------------------------------------------------
function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function genDemoCandles(symbol, days = 130) {
  const seed = hashSeed(symbol);
  const rng = mulberry32(seed);
  const gauss = () => ((rng() + rng() + rng() - 1.5) / 1.5);
  const personalities = ['trend_up', 'trend_down', 'range', 'breakout_confirmed', 'breakout_fake', 'reversal_top'];
  const personality = personalities[seed % personalities.length];
  const startPrice = 20 + (seed % 400);
  const volBase = 300_000 + (seed % 2_000_000);

  let candles = [];
  let p = startPrice;
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;

  const pushBar = (o, h, l, c, v, i) => {
    candles.push({ t: now - (days - i) * dayMs, o, h, l, c, v: Math.max(1, Math.round(v)) });
  };

  if (personality === 'trend_up' || personality === 'trend_down') {
    const drift = personality === 'trend_up' ? 0.011 : -0.011;
    for (let i = 0; i < days; i++) {
      const o = p * (1 + gauss() * 0.018 * 0.4);
      const c = p * (1 + drift + gauss() * 0.018 * 1.6);
      const wick = Math.abs(gauss()) * 0.018 * 1.2;
      const h = Math.max(o, c) * (1 + wick), l = Math.min(o, c) * (1 - wick);
      const v = volBase * (1 + (rng() - 0.3) * 0.5);
      pushBar(o, h, l, c, v, i);
      p = c;
    }
  } else if (personality === 'range') {
    const mid = p;
    for (let i = 0; i < days; i++) {
      const o = p;
      const pull = (mid - p) * 0.15;
      const c = p + pull + (rng() - 0.5) * mid * 0.018;
      const wick = Math.abs(rng()) * mid * 0.006;
      const h = Math.max(o, c) + wick, l = Math.min(o, c) - wick;
      const v = volBase * (1 + (rng() - 0.5) * 0.3);
      pushBar(o, h, l, c, v, i);
      p = c;
    }
  } else if (personality === 'breakout_confirmed' || personality === 'breakout_fake') {
    const mid = p;
    for (let i = 0; i < days - 1; i++) {
      const o = p;
      const pull = (mid - p) * 0.15;
      const c = p + pull + (rng() - 0.5) * mid * 0.008; // tight coil
      const wick = Math.abs(rng()) * mid * 0.004;
      const h = Math.max(o, c) + wick, l = Math.min(o, c) - wick;
      const v = volBase * (1 + (rng() - 0.5) * 0.25);
      pushBar(o, h, l, c, v, i);
      p = c;
    }
    const prevClose = p;
    const breakClose = prevClose * 1.045;
    const v = personality === 'breakout_confirmed' ? volBase * 2.6 : volBase * 1.05;
    pushBar(prevClose, breakClose * 1.004, prevClose * 0.999, breakClose, v, days - 1);
  } else if (personality === 'reversal_top') {
    // run up, then stretch + stall in the final bars
    for (let i = 0; i < days - 10; i++) {
      const o = p * (1 + gauss() * 0.015 * 0.4);
      const c = p * (1 + 0.013 + gauss() * 0.015 * 1.4);
      const wick = Math.abs(gauss()) * 0.015;
      const h = Math.max(o, c) * (1 + wick), l = Math.min(o, c) * (1 - wick);
      const v = volBase * (1 + (rng() - 0.3) * 0.4);
      pushBar(o, h, l, c, v, i);
      p = c;
    }
    for (let i = days - 10; i < days; i++) {
      const o = p;
      const c = p * (1 + gauss() * 0.006); // momentum stalling near highs
      const h = Math.max(o, c) * 1.004, l = Math.min(o, c) * 0.998;
      const v = volBase * (1 + (rng() - 0.5) * 0.3) * 0.7; // fading volume
      pushBar(o, h, l, c, v, i);
      p = c;
    }
  }
  return { candles, personality };
}

// Demo valuation — deterministic per-symbol so a given ticker always shows
// the same simulated P/E story within a session. Roughly a third of symbols
// demo as "cheap vs sector", a third "rich vs sector", a third "in line",
// so the UI's different states are all reachable without a real key.
function genDemoValuation(symbol) {
  const seed = hashSeed(symbol + ':val');
  const rng = mulberry32(seed);
  const bucket = seed % 3; // 0 = cheap, 1 = inline, 2 = rich
  const peerMedianPE = 14 + rng() * 16; // 14-30
  let pe;
  if (bucket === 0) pe = peerMedianPE * (0.55 + rng() * 0.2); // clearly cheaper
  else if (bucket === 2) pe = peerMedianPE * (1.4 + rng() * 0.6); // clearly richer
  else pe = peerMedianPE * (0.9 + rng() * 0.2); // roughly in line
  return {
    pe: Math.round(pe * 10) / 10,
    pb: Math.round((1.5 + rng() * 6) * 10) / 10,
    peg: Math.round((0.7 + rng() * 1.8) * 100) / 100,
    peerMedianPE: Math.round(peerMedianPE * 10) / 10,
    peerCount: 4,
    peerSymbolsUsed: ['PEER1', 'PEER2', 'PEER3', 'PEER4'],
    ownHistoryAvailable: false,
    error: null,
    isDemo: true,
  };
}

// Demo benchmark candles — same generator engine, seeded by the benchmark's
// own symbol (e.g. "QQQ") so it's a stable, market-wide-looking series
// distinct from any individual stock's demo personality.
function genDemoBenchmarkCandles(benchmarkSymbol, days = 130) {
  return genDemoCandles(benchmarkSymbol, days).candles;
}

if (typeof window !== 'undefined') {
  window.MARKET_UNIVERSES = MARKET_UNIVERSES;
  window.Finnhub = Finnhub;
  window.genDemoCandles = genDemoCandles;
  window.getValuationContext = getValuationContext;
  window.computeMarketRelativeMove = computeMarketRelativeMove;
  window.genDemoValuation = genDemoValuation;
  window.genDemoBenchmarkCandles = genDemoBenchmarkCandles;
}

if (typeof module !== 'undefined') {
  module.exports = {
    MARKET_UNIVERSES, Finnhub, genDemoCandles, getValuationContext,
    computeMarketRelativeMove, genDemoValuation, genDemoBenchmarkCandles,
    median, pickFirst,
  };
}
