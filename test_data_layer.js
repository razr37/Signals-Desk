const { computeMarketRelativeMove, median, pickFirst, genDemoValuation, MARKET_UNIVERSES } = require('./data-layer.js');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  PASS  ${name}`); }
  catch (err) { failed++; console.log(`  FAIL  ${name}\n        ${err.message}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function approx(a, b, eps, msg) { assert(Math.abs(a - b) < eps, msg || `expected ${a} ≈ ${b}`); }

function mkCandles(closes) {
  // minimal candle objects sufficient for pctChangeLastBar / computeMarketRelativeMove
  return closes.map((c, i) => ({ t: i, o: c, h: c, l: c, c, v: 1000 }));
}

console.log('\n--- computeMarketRelativeMove ---');

test('Stock drops 10% same day market (benchmark) drops 10% -> classified as moved WITH the market', () => {
  const stock = mkCandles([100, 90]);     // -10%
  const bench = mkCandles([1000, 900]);   // -10%
  const r = computeMarketRelativeMove(stock, bench);
  assert(r.movedWithMarket === true, `expected movedWithMarket=true, got delta=${r.delta}`);
  approx(r.stockChgPct, -10, 0.01);
  approx(r.benchChgPct, -10, 0.01);
  approx(r.delta, 0, 0.01);
});

test('Stock drops 10% while market is flat -> classified as an isolated/company-specific move', () => {
  const stock = mkCandles([100, 90]);   // -10%
  const bench = mkCandles([1000, 1000]); // 0%
  const r = computeMarketRelativeMove(stock, bench);
  assert(r.movedWithMarket === false, `expected movedWithMarket=false for an isolated drop, got delta=${r.delta}`);
});

test('Stock drops 10% while market RISES -> definitely not "moved with the market"', () => {
  const stock = mkCandles([100, 90]);   // -10%
  const bench = mkCandles([1000, 1010]); // +1%
  const r = computeMarketRelativeMove(stock, bench);
  assert(r.movedWithMarket === false, 'opposite-direction moves should never be "moved with market"');
  assert(Math.sign(r.stockChgPct) !== Math.sign(r.benchChgPct), 'signs should differ in this fixture');
});

test('Stock drops 10% while market drops only 1% -> NOT moved with market (disproportionate)', () => {
  const stock = mkCandles([100, 90]);    // -10%
  const bench = mkCandles([1000, 990]);  // -1%
  const r = computeMarketRelativeMove(stock, bench);
  assert(r.movedWithMarket === false, `expected disproportionate drop to NOT be "moved with market", got delta=${r.delta}`);
});

test('Stock drops 9% while market drops 10% -> still reads as moved with the market (within tolerance)', () => {
  const stock = mkCandles([100, 91]);   // -9%
  const bench = mkCandles([1000, 900]); // -10%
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

console.log('\n--- median / pickFirst helpers ---');

test('median handles odd and even length arrays correctly', () => {
  approx(median([1, 2, 3]), 2, 0.001);
  approx(median([1, 2, 3, 4]), 2.5, 0.001);
  approx(median([5]), 5, 0.001);
});

test('pickFirst returns the first finite numeric value among candidate keys', () => {
  const obj = { a: null, b: NaN, c: 42, d: 7 };
  assert(pickFirst(obj, ['a', 'b', 'c', 'd']) === 42, 'expected to skip null/NaN and pick the first finite value');
  assert(pickFirst({ x: null }, ['x', 'y']) === null, 'expected null when no candidate key has a finite value');
});

console.log('\n--- demo valuation generator ---');

test('genDemoValuation is deterministic for the same symbol', () => {
  const a = genDemoValuation('AAPL');
  const b = genDemoValuation('AAPL');
  assert(a.pe === b.pe && a.peerMedianPE === b.peerMedianPE, 'expected identical demo valuation for the same symbol across calls');
});

test('genDemoValuation produces all three buckets (cheap/inline/rich) across a sample of symbols', () => {
  const symbols = Array.from({ length: 30 }, (_, i) => `SYM${i}`);
  const ratios = symbols.map((s) => {
    const v = genDemoValuation(s);
    return v.pe / v.peerMedianPE;
  });
  const hasCheap = ratios.some((r) => r < 0.8);
  const hasRich = ratios.some((r) => r > 1.2);
  const hasInline = ratios.some((r) => r >= 0.8 && r <= 1.2);
  assert(hasCheap, 'expected at least one symbol to demo as cheap vs peer median');
  assert(hasRich, 'expected at least one symbol to demo as rich vs peer median');
  assert(hasInline, 'expected at least one symbol to demo as roughly in line with peer median');
});

test('genDemoValuation always returns positive, finite PE/PB/PEG values', () => {
  for (let i = 0; i < 20; i++) {
    const v = genDemoValuation(`X${i}`);
    assert(Number.isFinite(v.pe) && v.pe > 0, `pe should be positive finite, got ${v.pe}`);
    assert(Number.isFinite(v.pb) && v.pb > 0, `pb should be positive finite, got ${v.pb}`);
    assert(Number.isFinite(v.peg) && v.peg > 0, `peg should be positive finite, got ${v.peg}`);
  }
});

console.log('\n--- market universes have benchmarks configured ---');

test('Every market universe defines a benchmark symbol for market-relative comparison', () => {
  for (const [key, market] of Object.entries(MARKET_UNIVERSES)) {
    assert(market.benchmark && market.benchmark.symbol, `expected ${key} to define a benchmark.symbol`);
  }
});

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
