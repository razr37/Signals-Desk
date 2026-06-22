// ============================================================================
// DATA LAYER — market universes, Twelve Data client, and a demo-data fallback.
//
// Provider history: this app originally used Finnhub, whose free tier later
// restricted historical candles entirely. Verified via live testing (June
// 2026) that Twelve Data's free Basic plan provides real daily OHLCV candles
// AND fundamentals/statistics for US-listed stocks — but is US/forex/crypto
// only. SGX coverage is now handled by the separate Signal Desk SGX companion
// app (signal-desk-sgx.onrender.com).
// ============================================================================

// ============================================================================
// DATA LAYER — market universes, Twelve Data client, and a demo-data fallback.
//
// Provider history: this app originally used Finnhub, whose free tier later
// restricted historical candles entirely. Verified via live testing (June
// 2026) that Twelve Data's free Basic plan provides real daily OHLCV candles
// AND fundamentals/statistics for US-listed stocks — but is US/forex/crypto
// only. SGX coverage is now handled by the separate Signal Desk SGX companion
// app (signal-desk-sgx.onrender.com).
//
// Universe honesty note: Twelve Data's free tier has no screener/ranking
// endpoint (no "top N by market cap" query exists at any price on this
// provider). Every list below is therefore a hand-curated editorial sample,
// NOT a computed ranking of the real exchange — which has ~2,200-2,400
// listed companies for NYSE and ~3,450 for Nasdaq. Every label and UI string
// referencing these lists says "Curated" for exactly this reason: scanning
// 20 names and calling the result "Top 5 — NYSE" would wrongly imply ranking
// against the whole exchange, when it's actually ranking within a small
// hand-picked sample.
// ============================================================================

const TICKER_NAMES = {
  NVDA: 'NVIDIA', AAPL: 'Apple', GOOGL: 'Alphabet', MSFT: 'Microsoft',
  AMZN: 'Amazon', AVGO: 'Broadcom', META: 'Meta Platforms', TSLA: 'Tesla',
  NFLX: 'Netflix', COST: 'Costco', AMD: 'AMD', MU: 'Micron Technology',
  CSCO: 'Cisco Systems', LRCX: 'Lam Research', AMAT: 'Applied Materials',
  ADBE: 'Adobe', QCOM: 'Qualcomm', PEP: 'PepsiCo', INTC: 'Intel',
  TXN: 'Texas Instruments', ASML: 'ASML Holdings', MRVL: 'Marvell Technology',
  ARM: 'Arm Holdings', PLTR: 'Palantir Technologies', CRWD: 'CrowdStrike',
  PANW: 'Palo Alto Networks', SNPS: 'Synopsys', CDNS: 'Cadence Design Systems',
  ON: 'ON Semiconductor',
  'BRK.B': 'Berkshire Hathaway', JPM: 'JPMorgan Chase', V: 'Visa',
  WMT: 'Walmart', UNH: 'UnitedHealth Group', JNJ: 'Johnson & Johnson',
  PG: 'Procter & Gamble', HD: 'Home Depot', MA: 'Mastercard',
  XOM: 'ExxonMobil', BAC: 'Bank of America', KO: 'Coca-Cola',
  ORCL: 'Oracle', CVX: 'Chevron', ABBV: 'AbbVie', CRM: 'Salesforce',
  MRK: 'Merck', GE: 'GE Aerospace', WFC: 'Wells Fargo', DIS: 'Disney',
  IBM: 'IBM', ANET: 'Arista Networks', DELL: 'Dell Technologies',
  VRT: 'Vertiv Holdings', ETN: 'Eaton', GEV: 'GE Vernova', VST: 'Vistra',
  NRG: 'NRG Energy', PWR: 'Quanta Services', JCI: 'Johnson Controls',
  HON: 'Honeywell', CAT: 'Caterpillar', PH: 'Parker Hannifin',
  ROK: 'Rockwell Automation', TT: 'Trane Technologies', SYM: 'Symbotic',
  MTZ: 'MasTec',
};

const MARKET_UNIVERSES = {
  NASDAQ: {
    label: 'Nasdaq',
    exchangeSuffix: '',
    isDemoOnly: false,
    benchmark: { symbol: 'QQQ', label: 'Nasdaq-100 (QQQ)' },
    universes: {
      broad: {
        label: 'Curated Large-Cap',
        description: 'A hand-picked sample of 20 well-known, liquid Nasdaq large-caps across sectors — not a ranking of the ~3,450 stocks actually listed on Nasdaq.',
        tickers: ['NVDA','AAPL','GOOGL','MSFT','AMZN','AVGO','META','TSLA','NFLX','COST',
                  'AMD','MU','CSCO','LRCX','AMAT','ADBE','QCOM','PEP','INTC','TXN'],
      },
      ai: {
        label: 'Curated AI & Semiconductors',
        description: 'A hand-picked sample of 20 Nasdaq-listed companies commonly associated with AI infrastructure, chips, and AI-driven software — an editorial theme list, not a computed AI classifier.',
        tickers: ['NVDA','AMD','AVGO','MU','LRCX','AMAT','ASML','QCOM','MRVL','ARM',
                  'PLTR','MSFT','GOOGL','META','ADBE','CRWD','PANW','SNPS','CDNS','ON'],
      },
    },
  },
  NYSE: {
    label: 'NYSE',
    exchangeSuffix: '',
    isDemoOnly: false,
    benchmark: { symbol: 'DIA', label: 'Dow Jones (DIA)' },
    universes: {
      broad: {
        label: 'Curated Large-Cap',
        description: 'A hand-picked sample of 20 well-known, liquid NYSE large-caps across sectors — not a ranking of the ~2,200-2,400 stocks actually listed on the NYSE.',
        tickers: ['BRK.B','JPM','V','WMT','UNH','JNJ','PG','HD','MA','XOM',
                  'BAC','KO','ORCL','CVX','ABBV','CRM','MRK','GE','WFC','DIS'],
      },
      ai: {
        label: 'Curated AI Infrastructure',
        description: 'A hand-picked sample of 20 NYSE-listed companies tied to AI-adjacent infrastructure (power, data centers, networking, industrial supply chain) — an editorial theme list, not a computed AI classifier.',
        tickers: ['ORCL','CRM','IBM','ANET','DELL','VRT','ETN','GEV','VST','NRG',
                  'PWR','JCI','HON','GE','CAT','PH','ROK','TT','SYM','MTZ'],
      },
    },
  },
};

// ---------------------------------------------------------------------------
// Twelve Data client — confirmed-working free Basic tier (US/forex/crypto
// only, 8 req/min, 800/day). Docs: https://twelvedata.com/docs
// ---------------------------------------------------------------------------
const TwelveData = {
  base: 'https://api.twelvedata.com',
  minGapMs: 7700, // 8 req/min free tier -> stay safely under with ~7.7s spacing
  lastCallAt: 0,

  async _throttledFetch(url) {
    const now = Date.now();
    const wait = Math.max(0, this.lastCallAt + this.minGapMs - now);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastCallAt = Date.now();
    const res = await fetch(url);
    const data = await res.json().catch(() => null);
    if (!res.ok || (data && data.status === 'error')) {
      const msg = (data && data.message) || res.statusText || `HTTP ${res.status}`;
      throw new Error(`Twelve Data: ${msg}`);
    }
    return data;
  },

  async getDailyCandles(symbol, apiKey, days = 130) {
    const outputsize = Math.min(5000, Math.max(30, days));
    const url = `${this.base}/time_series?symbol=${encodeURIComponent(symbol)}&interval=1day&outputsize=${outputsize}&order=asc&apikey=${encodeURIComponent(apiKey)}`;
    const data = await this._throttledFetch(url);
    if (!data || !Array.isArray(data.values) || !data.values.length) {
      throw new Error('No data returned for this symbol — check the ticker, or this market may need a paid plan.');
    }
    return data.values.map((v) => ({
      t: Date.parse(v.datetime + 'T00:00:00Z'),
      o: parseFloat(v.open), h: parseFloat(v.high), l: parseFloat(v.low),
      c: parseFloat(v.close), v: parseFloat(v.volume) || 0,
    }));
  },

  async getQuote(symbol, apiKey) {
    const url = `${this.base}/quote?symbol=${encodeURIComponent(symbol)}&apikey=${encodeURIComponent(apiKey)}`;
    const data = await this._throttledFetch(url);
    return {
      c: parseFloat(data.close), h: parseFloat(data.high), l: parseFloat(data.low),
      o: parseFloat(data.open), pc: parseFloat(data.previous_close),
    };
  },

  // Fundamentals/valuation. Confirmed working on the free Basic tier for US
  // tickers as of June 2026 — callers should still treat a thrown error as
  // "valuation unavailable," not a fatal failure for the whole ticker, since
  // coverage can vary by symbol or change again.
  async getStatistics(symbol, apiKey) {
    const url = `${this.base}/statistics?symbol=${encodeURIComponent(symbol)}&apikey=${encodeURIComponent(apiKey)}`;
    const data = await this._throttledFetch(url);
    if (!data || !data.statistics) throw new Error('No statistics returned for this symbol.');
    return data.statistics;
  },
};

// ---------------------------------------------------------------------------
// Valuation context — pulls a stock's own P/E/PB/PEG directly from Twelve
// Data's /statistics endpoint. Unlike the old Finnhub-based version, this
// does NOT compute a sector-peer median (Twelve Data's free tier has no
// peers-list endpoint) — instead it compares trailing vs forward P/E for
// the SAME symbol, which needs only the single symbol's own data.
// ---------------------------------------------------------------------------
async function getValuationContext(symbol, apiKey) {
  const result = {
    pe: null, forwardPe: null, pb: null, peg: null,
    fiftyTwoWeekLow: null, fiftyTwoWeekHigh: null,
    ownHistoryAvailable: false, // free tier doesn't expose multi-year fundamentals history
    error: null,
  };
  try {
    const stats = await TwelveData.getStatistics(symbol, apiKey);
    const val = stats.valuations_metrics || {};
    const priceSummary = stats.stock_price_summary || {};
    result.pe = numOrNull(val.trailing_pe);
    result.forwardPe = numOrNull(val.forward_pe);
    result.pb = numOrNull(val.price_to_book_mrq);
    result.peg = numOrNull(val.peg_ratio);
    result.fiftyTwoWeekLow = numOrNull(priceSummary.fifty_two_week_low);
    result.fiftyTwoWeekHigh = numOrNull(priceSummary.fifty_two_week_high);
  } catch (err) {
    result.error = `Valuation data unavailable for ${symbol} (${err.message})`;
  }
  return result;
}

function numOrNull(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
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
// derived from a hash of its own ticker string.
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
      const c = p * (1 + gauss() * 0.006);
      const h = Math.max(o, c) * 1.004, l = Math.min(o, c) * 0.998;
      const v = volBase * (1 + (rng() - 0.5) * 0.3) * 0.7;
      pushBar(o, h, l, c, v, i);
      p = c;
    }
  }
  return { candles, personality };
}

function genDemoValuation(symbol) {
  const seed = hashSeed(symbol + ':val');
  const rng = mulberry32(seed);
  const bucket = seed % 3; // 0 = cheap, 1 = inline, 2 = rich
  const forwardPe = 14 + rng() * 16;
  let pe;
  if (bucket === 0) pe = forwardPe * (0.7 + rng() * 0.15);
  else if (bucket === 2) pe = forwardPe * (1.3 + rng() * 0.4);
  else pe = forwardPe * (0.95 + rng() * 0.1);
  return {
    pe: Math.round(pe * 10) / 10,
    forwardPe: Math.round(forwardPe * 10) / 10,
    pb: Math.round((1.5 + rng() * 6) * 10) / 10,
    peg: Math.round((0.7 + rng() * 1.8) * 100) / 100,
    fiftyTwoWeekLow: null,
    fiftyTwoWeekHigh: null,
    ownHistoryAvailable: false,
    error: null,
    isDemo: true,
  };
}

function genDemoBenchmarkCandles(benchmarkSymbol, days = 130) {
  return genDemoCandles(benchmarkSymbol, days).candles;
}

if (typeof window !== 'undefined') {
  window.TICKER_NAMES = TICKER_NAMES;
  window.MARKET_UNIVERSES = MARKET_UNIVERSES;
  window.TwelveData = TwelveData;
  window.genDemoCandles = genDemoCandles;
  window.getValuationContext = getValuationContext;
  window.computeMarketRelativeMove = computeMarketRelativeMove;
  window.genDemoValuation = genDemoValuation;
  window.genDemoBenchmarkCandles = genDemoBenchmarkCandles;
}

if (typeof module !== 'undefined') {
  module.exports = {
    TICKER_NAMES, MARKET_UNIVERSES, TwelveData, genDemoCandles, getValuationContext,
    computeMarketRelativeMove, genDemoValuation, genDemoBenchmarkCandles,
  };
}
