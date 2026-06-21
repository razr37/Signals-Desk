const { computeMarketRelativeMove, genDemoValuation, genDemoCandles, genDemoBenchmarkCandles, MARKET_UNIVERSES, TwelveData } = require('./data-layer.js');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  PASS  ${name}`); }
  catch (err) { failed++; console.log(`  FAIL  ${name}\n        ${err.message}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function approx(a, b, eps, msg) { assert(Math.abs(a - b) < eps, msg || `expected ${a} \u2248 ${b}`); }

function mkCandles(closes) {
  return closes.map((c, i) => ({ t: i, o: c, h: c, l: c, c, v: 1000 }));
}

console.log('\n--- computeMarketRelativeMove ---');

test('Stock drops 10% same day market (benchmark) drops 10% -> classified as moved WITH the market', () => {
  const stock = mkCandles([100, 90]);
  const bench = mkCandles([1000, 900]);
  const r = computeMarketRelativeMove(stock, bench);
  assert(r.movedWithMarket === true, `expected movedWithMarket=true, got delta=${r.delta}`);
  approx(r.stockChgPct, -10, 0.01);
  approx(r.benchChgPct, -10, 0.01);
  approx(r.delta, 0, 0.01);
});

test('Stock drops 10% while market is flat -> classified as an isolated/company-specific move', () => {
  const stock = mkCandles([100, 90]);
  const bench = mkCandles([1000, 1000]);
  const r = computeMarketRelativeMove(stock, bench);
  assert(r.movedWithMarket === false, `expected movedWithMarket=false for an isolated drop, got delta=${r.delta}`);
});

test('Stock drops 10% while market RISES -> definitely not "moved with the market"', () => {
  const stock = mkCandles([100, 90]);
  const bench = mkCandles([1000, 1010]);
  const r = computeMarketRelativeMove(stock, bench);
  assert(r.movedWithMarket === false, 'opposite-direction moves should never be "moved with market"');
  assert(Math.sign(r.stockChgPct) !== Math.sign(r.benchChgPct), 'signs should differ in this fixture');
});

test('Stock drops 10% while market drops only 1% -> NOT moved with market (disproportionate)', () => {
  const stock = mkCandles([100, 90]);
  const bench = mkCandles([1000, 990]);
  const r = computeMarketRelativeMove(stock, bench);
  assert(r.movedWithMarket === false, `expected disproportionate drop to NOT be "moved with market", got delta=${r.delta}`);
});

test('Stock drops 9% while market drops 10% -> still reads as moved with the market (within tolerance)', () => {
  const stock = mkCandles([100, 91]);
  const bench = mkCandles([1000, 900]);
  const r = computeMarketRelativeMove(stock, bench);
  assert(r.movedWithMarket === true, `expected a close-but-not-identical move to still count as "with the market", got delta=${r.delta}`);
});

test('Returns null gracefully when either series has fewer than 2 bars', () => {
  assert(computeMarketRelativeMove(mkCandles([100]), mkCandles([1000, 990])) === null, 'expected null with 1-bar stock series');
  assert(computeMarketRelativeMove(mkCandles([100, 90]), mkCandles([1000])) === null, 'expected null with 1-bar benchmark series');
  assert(computeMarketRelativeMove(null, mkCandles([1000, 990])) === null, 'expected null with null stock series');
  assert(computeMarketRelativeMove(mkCandles([100, 90]), undefined) === null, 'expected null with undefined benchmark series');
});

test('Does not throw or produce NaN when previous close is zero (degenerate data)', () => {
  const stock = mkCandles([0, 50]);
  const bench = mkCandles([1000, 990]);
  const r = computeMarketRelativeMove(stock, bench);
  assert(r === null, 'expected null rather than Infinity/NaN when prevClose is 0');
});

console.log('\n--- demo valuation generator (Twelve Data shape: pe vs forwardPe) ---');

test('genDemoValuation is deterministic for the same symbol', () => {
  const a = genDemoValuation('AAPL');
  const b = genDemoValuation('AAPL');
  assert(a.pe === b.pe && a.forwardPe === b.forwardPe, 'expected identical demo valuation for the same symbol across calls');
});

test('genDemoValuation produces all three buckets (cheap/inline/rich vs forward P/E) across a sample of symbols', () => {
  const symbols = Array.from({ length: 30 }, (_, i) => `SYM${i}`);
  const ratios = symbols.map((s) => {
    const v = genDemoValuation(s);
    return v.pe / v.forwardPe;
  });
  const hasCheap = ratios.some((r) => r < 0.85);
  const hasRich = ratios.some((r) => r > 1.15);
  const hasInline = ratios.some((r) => r >= 0.85 && r <= 1.15);
  assert(hasCheap, 'expected at least one symbol to demo as cheap vs its own forward P/E');
  assert(hasRich, 'expected at least one symbol to demo as rich vs its own forward P/E');
  assert(hasInline, 'expected at least one symbol to demo as roughly in line');
});

test('genDemoValuation always returns positive, finite PE/forwardPe/PB/PEG values', () => {
  for (let i = 0; i < 20; i++) {
    const v = genDemoValuation(`X${i}`);
    assert(Number.isFinite(v.pe) && v.pe > 0, `pe should be positive finite, got ${v.pe}`);
    assert(Number.isFinite(v.forwardPe) && v.forwardPe > 0, `forwardPe should be positive finite, got ${v.forwardPe}`);
    assert(Number.isFinite(v.pb) && v.pb > 0, `pb should be positive finite, got ${v.pb}`);
    assert(Number.isFinite(v.peg) && v.peg > 0, `peg should be positive finite, got ${v.peg}`);
  }
});

test('genDemoValuation marks itself as demo data', () => {
  const v = genDemoValuation('AAPL');
  assert(v.isDemo === true, 'expected isDemo flag to be true on demo valuation');
});

console.log('\n--- market universes: benchmarks and demo-only flags ---');

test('Every market universe defines a benchmark symbol for market-relative comparison', () => {
  for (const [key, market] of Object.entries(MARKET_UNIVERSES)) {
    assert(market.benchmark && market.benchmark.symbol, `expected ${key} to define a benchmark.symbol`);
  }
});

test('NASDAQ and NYSE are NOT demo-only (real Twelve Data coverage)', () => {
  assert(MARKET_UNIVERSES.NASDAQ.isDemoOnly === false, 'expected NASDAQ.isDemoOnly to be false');
  assert(MARKET_UNIVERSES.NYSE.isDemoOnly === false, 'expected NYSE.isDemoOnly to be false');
});

test('SGX is marked demo-only with a clear, non-empty reason string', () => {
  assert(MARKET_UNIVERSES.SGX.isDemoOnly === true, 'expected SGX.isDemoOnly to be true');
  assert(typeof MARKET_UNIVERSES.SGX.demoOnlyReason === 'string' && MARKET_UNIVERSES.SGX.demoOnlyReason.length > 20,
    'expected a substantive demoOnlyReason explaining why SGX is demo-only');
});

console.log('\n--- demo candle/benchmark generators still work end-to-end ---');

test('genDemoCandles produces a valid OHLCV series for an SGX ticker (since it is demo-only)', () => {
  const { candles } = genDemoCandles('D05.SI', 130);
  assert(candles.length === 130, `expected 130 candles, got ${candles.length}`);
  candles.forEach((c) => {
    assert(Number.isFinite(c.o) && Number.isFinite(c.h) && Number.isFinite(c.l) && Number.isFinite(c.c), 'OHLC values should be finite');
    assert(c.h >= c.l, 'high should be >= low');
  });
});

test('genDemoBenchmarkCandles works for the SGX benchmark symbol (ES3.SI)', () => {
  const candles = genDemoBenchmarkCandles('ES3.SI', 130);
  assert(candles.length === 130, `expected 130 benchmark candles, got ${candles.length}`);
});

console.log('\n--- TwelveData client shape ---');

test('TwelveData client exposes the expected methods', () => {
  assert(typeof TwelveData.getDailyCandles === 'function', 'expected getDailyCandles method');
  assert(typeof TwelveData.getQuote === 'function', 'expected getQuote method');
  assert(typeof TwelveData.getStatistics === 'function', 'expected getStatistics method');
});

test('Every market defines at least one named universe with tickers, a label, and a description', () => {
  for (const [key, market] of Object.entries(MARKET_UNIVERSES)) {
    assert(market.universes && Object.keys(market.universes).length > 0, `expected ${key} to define at least one universe`);
    for (const [uKey, u] of Object.entries(market.universes)) {
      assert(Array.isArray(u.tickers) && u.tickers.length > 0, `expected ${key}.${uKey} to have a non-empty tickers array`);
      assert(typeof u.label === 'string' && u.label.length > 0, `expected ${key}.${uKey} to have a label`);
      assert(typeof u.description === 'string' && u.description.length > 20, `expected ${key}.${uKey} to have a substantive description`);
    }
  }
});

test('Every universe label says "Curated" so it is never mistaken for a full-exchange ranking', () => {
  for (const [key, market] of Object.entries(MARKET_UNIVERSES)) {
    for (const [uKey, u] of Object.entries(market.universes)) {
      assert(/curated/i.test(u.label), `expected ${key}.${uKey}'s label to say "Curated", got "${u.label}"`);
    }
  }
});

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
