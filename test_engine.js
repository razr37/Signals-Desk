const fs = require('fs');
const path = require('path');
const { evaluateTicker } = require('./engine.js');

// Read the decision tree from the same embedded copy that index.html ships
// with, rather than a one-off upload path — keeps the test suite portable
// and ensures it's always testing against the exact tree the app uses.
function loadDecisionTree() {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const match = html.match(/<script id="decision-tree-data" type="application\/json">([\s\S]*?)<\/script>/);
  if (!match) throw new Error('Could not find embedded decision tree JSON in index.html');
  return JSON.parse(match[1]);
}
const tree = loadDecisionTree();

// ---------------------------------------------------------------------------
// Seeded PRNG so fixtures are deterministic across runs (no flaky tests)
// ---------------------------------------------------------------------------
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Realistic fixture generators — every bar gets independent open/high/low
// noise and wicks so indicators (esp. ADX/+DI/-DI) behave like real data
// instead of saturating on an idealized zero-noise series.
// ---------------------------------------------------------------------------
function genTrend(n, startPrice, drift, noise, volBase, rng) {
  // Gaussian-ish noise via sum of uniforms (Irwin-Hall approx), centered at 0,
  // so individual bars genuinely pull back against the drift sometimes —
  // matching how real trending stocks still print lower lows/highs on a
  // meaningful fraction of days even while trending.
  const gauss = () => ((rng() + rng() + rng() - 1.5) / 1.5);
  const candles = [];
  let p = startPrice;
  for (let i = 0; i < n; i++) {
    const o = p * (1 + gauss() * noise * 0.4);
    const c = p * (1 + drift + gauss() * noise * 1.6);
    const wick = Math.abs(gauss()) * noise * 1.2;
    const h = Math.max(o, c) * (1 + wick);
    const l = Math.min(o, c) * (1 - wick);
    const v = volBase * (1 + (rng() - 0.3) * 0.5);
    candles.push({ o, h, l, c, v: Math.max(1, Math.round(v)) });
    p = c;
  }
  return candles;
}

function genRange(n, mid, band, volBase, rng) {
  const candles = [];
  let p = mid;
  for (let i = 0; i < n; i++) {
    const o = p;
    const pull = (mid - p) * 0.15;
    const c = p + pull + (rng() - 0.5) * band * 0.4;
    const wick = Math.abs(rng()) * band * 0.15;
    const h = Math.max(o, c) + wick;
    const l = Math.min(o, c) - wick;
    const v = volBase * (1 + (rng() - 0.5) * 0.3);
    candles.push({ o, h, l, c, v: Math.max(1, Math.round(v)) });
    p = c;
  }
  return candles;
}

function genBreakout(n, startPrice, volBase, rng, { confirmed }) {
  const candles = genRange(n - 1, startPrice, startPrice * 0.015, volBase, rng);
  const prevClose = candles[candles.length - 1].c;
  const breakClose = prevClose * 1.045;
  const v = confirmed ? volBase * 2.6 : volBase * 1.05;
  candles.push({
    o: prevClose,
    h: breakClose * 1.004,
    l: prevClose * 0.999,
    c: breakClose,
    v: Math.round(v),
  });
  return candles;
}

function withVolumeScale(candles, factor) {
  return candles.map((c) => ({ ...c, v: Math.max(1, Math.round(c.v * factor)) }));
}

// ---------------------------------------------------------------------------
// Minimal assertion-based test runner
// ---------------------------------------------------------------------------
let passed = 0, failed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  PASS  ${name}`);
  } catch (err) {
    failed++;
    failures.push({ name, err });
    console.log(`  FAIL  ${name}\n        ${err.message}`);
  }
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg || 'assertion failed');
}
function assertIn(value, allowed, msg) {
  assert(allowed.includes(value), msg || `expected one of [${allowed}], got ${value}`);
}
function assertRange(value, lo, hi, label) {
  assert(value >= lo && value <= hi, `${label}: expected between ${lo} and ${hi}, got ${value}`);
}

// ===========================================================================
console.log('\n--- Indicator sanity ---');

test('ADX stays within valid 0-100 bounds, and is clearly higher for a choppy-but-trending stock than for a range-bound one', () => {
  const trendRng = mulberry32(1);
  const trendCandles = genTrend(80, 100, 0.012, 0.022, 1_000_000, trendRng); // noisier drift -> realistic pullback days
  const trendResult = evaluateTicker('TRND', trendCandles, tree);
  assertRange(trendResult.metrics.adx, 0, 100, 'ADX (trend)');

  const rangeRng = mulberry32(2);
  const rangeCandles = genRange(80, 100, 5, 800_000, rangeRng);
  const rangeResult = evaluateTicker('RNGE', rangeCandles, tree);
  assertRange(rangeResult.metrics.adx, 0, 100, 'ADX (range)');

  assert(trendResult.metrics.adx > rangeResult.metrics.adx,
    `expected a trending stock's ADX (${trendResult.metrics.adx.toFixed(1)}) to exceed a range-bound stock's ADX (${rangeResult.metrics.adx.toFixed(1)})`);
});

test('RSI stays within 0-100 bounds', () => {
  const rng = mulberry32(2);
  const candles = genTrend(80, 100, 0.01, 0.015, 1_000_000, rng);
  const r = evaluateTicker('RSI1', candles, tree);
  assertRange(r.metrics.rsi, 0, 100, 'RSI');
});

console.log('\n--- Scenario classification ---');

test('Strong noisy uptrend with healthy volume classifies as trend / trend_ride / ENTER', () => {
  const rng = mulberry32(10);
  const candles = genTrend(90, 100, 0.012, 0.014, 1_000_000, rng);
  const r = evaluateTicker('TRND', candles, tree);
  assert(r.scenario === 'trend', `expected scenario=trend, got ${r.scenario}`);
  assertIn(r.branch, ['trend_ride', 'trend_confirm'], 'branch should be a trend sub-branch');
  assertIn(r.verdict, ['ENTER', 'WATCH'], 'a healthy uptrend should not say EXIT');
});

test('Strong uptrend with fading recent volume is NOT treated as confidently-confirmed ride', () => {
  const rng = mulberry32(11);
  const base = genTrend(90, 100, 0.012, 0.018, 1_000_000, rng);
  // Thin out only the last 5 bars so the 20-day average volume stays
  // representative of "normal" while the most recent volume clearly drops —
  // this is what a real fading-participation trend looks like.
  const thin = base.map((c, i) => (i >= base.length - 5 ? { ...c, v: Math.round(c.v * 0.3) } : c));
  const r = evaluateTicker('FADE', thin, tree);
  assert(r.metrics.volRatio < 0.85, `expected thinned volRatio < 0.85, got ${r.metrics.volRatio}`);
  assert(r.branch !== 'trend_ride' || r.verdict !== 'ENTER' || r.confidence < 80,
    `expected caution (trend_confirm, or lower confidence) on faded volume, got branch=${r.branch} verdict=${r.verdict} confidence=${r.confidence}`);
});

test('Range-bound noisy series classifies as range', () => {
  const rng = mulberry32(20);
  const candles = genRange(90, 100, 5, 800_000, rng);
  const r = evaluateTicker('RNGE', candles, tree);
  assert(r.scenario === 'range', `expected scenario=range, got ${r.scenario}`);
  assertIn(r.verdict, ['ENTER', 'EXIT', 'WATCH'], 'range verdict should be one of the three calls');
});

test('Confirmed breakout (big volume surge) classifies as breakout_confirm / ENTER', () => {
  const rng = mulberry32(30);
  const candles = genBreakout(90, 100, 900_000, rng, { confirmed: true });
  const r = evaluateTicker('BRKO', candles, tree);
  assert(r.scenario === 'breakout', `expected scenario=breakout, got ${r.scenario}`);
  assert(r.branch === 'breakout_confirm', `expected breakout_confirm, got ${r.branch}`);
  assert(r.verdict === 'ENTER', `expected ENTER on volume-backed breakout, got ${r.verdict}`);
  assert(r.metrics.volRatio > 1.3, 'volume ratio should clearly exceed the 1.3x confirm threshold');
});

test('Fake breakout (price breaks level but volume is thin) is flagged WATCH, not ENTER', () => {
  const rng = mulberry32(31);
  const candles = genBreakout(90, 100, 900_000, rng, { confirmed: false });
  const r = evaluateTicker('FAKEB', candles, tree);
  assert(r.verdict === 'WATCH', `expected WATCH on thin-volume breakout, got ${r.verdict}`);
  assert(r.confidence <= 40, `low-volume breakout should carry low confidence, got ${r.confidence}`);
});

test('Coiling/compressing series (low volatility, tight range, no break yet) -> breakout_watch', () => {
  const rng = mulberry32(40);
  const candles = genRange(90, 100, 1.2, 700_000, rng); // tight band, low rangePct
  const r = evaluateTicker('COIL', candles, tree);
  assertIn(r.branch, ['breakout_watch', 'range'], `expected coil to land on breakout_watch or range, got ${r.branch}`);
});

console.log('\n--- Edge cases & robustness ---');

test('Insufficient history (<25 bars) returns a graceful error, not a crash', () => {
  const rng = mulberry32(50);
  const candles = genTrend(10, 100, 0.01, 0.01, 1_000_000, rng);
  const r = evaluateTicker('SHRT', candles, tree);
  assert(r.error, 'expected an error field for short history');
  assert(r.verdict === undefined, 'should not produce a verdict on insufficient data');
});

test('Empty candle array does not throw', () => {
  const r = evaluateTicker('EMPTY', [], tree);
  assert(r.error, 'expected graceful error for empty input');
});

test('Flat/zero-volatility series (all same price) does not throw or produce NaN verdict fields', () => {
  const flat = Array.from({ length: 60 }, () => ({ o: 100, h: 100, l: 100, c: 100, v: 500000 }));
  const r = evaluateTicker('FLAT', flat, tree);
  assert(!Number.isNaN(r.confidence), 'confidence should not be NaN on flat data');
  assert(typeof r.verdict === 'string', 'verdict should still resolve to a string on degenerate input');
});

test('Zero-volume bars do not produce NaN or Infinity in volRatio', () => {
  const rng = mulberry32(60);
  const candles = genTrend(60, 100, 0.005, 0.01, 1_000_000, rng).map((c, i) => (i % 10 === 0 ? { ...c, v: 0 } : c));
  const r = evaluateTicker('ZVOL', candles, tree);
  assert(Number.isFinite(r.metrics.volRatio), `volRatio should be finite, got ${r.metrics.volRatio}`);
});

test('Every result node referenced by the engine exists in the source decision tree JSON', () => {
  const rng = mulberry32(70);
  const scenarios = [
    genTrend(90, 100, 0.012, 0.014, 1_000_000, mulberry32(71)),
    genRange(90, 100, 5, 800_000, mulberry32(72)),
    genBreakout(90, 100, 900_000, mulberry32(73), { confirmed: true }),
    genBreakout(90, 100, 900_000, mulberry32(74), { confirmed: false }),
  ];
  for (const candles of scenarios) {
    const r = evaluateTicker('X', candles, tree);
    assert(tree.nodes[r.branch], `branch "${r.branch}" missing from decision tree nodes`);
    assert(tree.nodes[r.branch].type === 'result', `branch "${r.branch}" should be a result-type leaf`);
    assert(Array.isArray(r.groups) && r.groups.length > 0, `groups should be populated for branch ${r.branch}`);
  }
});

test('Verdict is always one of ENTER / EXIT / WATCH', () => {
  const fixtures = [
    genTrend(90, 100, 0.012, 0.014, 1_000_000, mulberry32(80)),
    genTrend(90, 100, -0.012, 0.014, 1_000_000, mulberry32(81)),
    genRange(90, 100, 5, 800_000, mulberry32(82)),
    genBreakout(90, 100, 900_000, mulberry32(83), { confirmed: true }),
  ];
  for (const candles of fixtures) {
    const r = evaluateTicker('X', candles, tree);
    assertIn(r.verdict, ['ENTER', 'EXIT', 'WATCH'], `unexpected verdict value: ${r.verdict}`);
    assertRange(r.confidence, 0, 100, 'confidence');
  }
});

test('Strong downtrend does not get classified as ENTER on trend_ride', () => {
  const rng = mulberry32(90);
  const candles = genTrend(90, 100, -0.012, 0.014, 1_000_000, rng);
  const r = evaluateTicker('DOWN', candles, tree);
  if (r.branch === 'trend_ride') {
    assert(r.verdict === 'EXIT', `downtrend trend_ride should say EXIT, got ${r.verdict}`);
  }
});

test('Established trend making routine new highs is NOT misclassified as a breakout', () => {
  const rng = mulberry32(95);
  const candles = genTrend(90, 100, 0.01, 0.018, 1_000_000, rng);
  const r = evaluateTicker('ESTAB', candles, tree);
  assert(r.scenario !== 'breakout', `expected an established trend to stay out of the breakout bucket, got ${r.scenario}`);
});

test('Stability sweep: 40 random seeds across all generator types never crash and always return a valid shape', () => {
  for (let seed = 100; seed < 140; seed++) {
    const rng = mulberry32(seed);
    const generators = [
      () => genTrend(70 + (seed % 30), 50 + seed, 0.01 * (seed % 2 === 0 ? 1 : -1), 0.015, 500_000, rng),
      () => genRange(70 + (seed % 30), 80, 4, 600_000, rng),
      () => genBreakout(70 + (seed % 30), 60, 700_000, rng, { confirmed: seed % 2 === 0 }),
    ];
    const gen = generators[seed % generators.length];
    const candles = gen();
    const r = evaluateTicker(`SEED${seed}`, candles, tree);
    assert(!r.error, `seed ${seed} unexpectedly errored: ${r.error}`);
    assertIn(r.verdict, ['ENTER', 'EXIT', 'WATCH'], `seed ${seed} produced invalid verdict ${r.verdict}`);
    assertRange(r.confidence, 0, 100, `seed ${seed} confidence`);
    assert(Number.isFinite(r.metrics.adx) && Number.isFinite(r.metrics.rsi), `seed ${seed} produced non-finite core metrics`);
    assert(tree.nodes[r.branch], `seed ${seed} branch "${r.branch}" not found in tree`);
  }
});

// ===========================================================================
console.log('\n--- Moving-average trend confirmation (50d/200d) ---');

test('Short history (under 200 bars) leaves ma200/aboveMa200 as null rather than a misleading value', () => {
  const rng = mulberry32(200);
  const candles = genTrend(90, 100, 0.01, 0.015, 1_000_000, rng); // well under 200 bars
  const r = evaluateTicker('SHORTHIST', candles, tree);
  assert(r.metrics.ma200 === null, `expected ma200 to be null with only 90 bars of history, got ${r.metrics.ma200}`);
  assert(r.metrics.aboveMa200 === null, `expected aboveMa200 to be null when ma200 itself is null, got ${r.metrics.aboveMa200}`);
});

test('aboveMa50 is a real boolean (not null) once 50+ bars of history exist', () => {
  const rng = mulberry32(201);
  const candles = genTrend(90, 100, 0.01, 0.015, 1_000_000, rng);
  const r = evaluateTicker('MA50CHK', candles, tree);
  assert(typeof r.metrics.aboveMa50 === 'boolean', `expected aboveMa50 to be a boolean with 90 bars, got ${r.metrics.aboveMa50}`);
});

test('A sustained uptrend with 220+ bars of history sets aboveMa50 and aboveMa200 to true', () => {
  const rng = mulberry32(202);
  const candles = genTrend(230, 50, 0.01, 0.015, 1_000_000, rng);
  const r = evaluateTicker('LONGUP', candles, tree);
  assert(r.metrics.ma200 !== null, 'expected ma200 to be computed with 230 bars of history');
  assert(r.metrics.aboveMa50 === true, `expected a sustained uptrend to be above its 50-day MA, got ${r.metrics.aboveMa50}`);
  assert(r.metrics.aboveMa200 === true, `expected a sustained uptrend to be above its 200-day MA, got ${r.metrics.aboveMa200}`);
});

test('A sustained downtrend with 220+ bars of history sets aboveMa50 and aboveMa200 to false', () => {
  const rng = mulberry32(203);
  const candles = genTrend(230, 300, -0.01, 0.015, 1_000_000, rng);
  const r = evaluateTicker('LONGDOWN', candles, tree);
  assert(r.metrics.aboveMa50 === false, `expected a sustained downtrend to be below its 50-day MA, got ${r.metrics.aboveMa50}`);
  assert(r.metrics.aboveMa200 === false, `expected a sustained downtrend to be below its 200-day MA, got ${r.metrics.aboveMa200}`);
});

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);

