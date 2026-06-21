const fs = require('fs');
const path = require('path');
const { runBacktest } = require('./backtest_engine.js');

function loadDecisionTree() {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const match = html.match(/<script id="decision-tree-data" type="application\/json">([\s\S]*?)<\/script>/);
  if (!match) throw new Error('Could not find embedded decision tree JSON in index.html');
  return JSON.parse(match[1]);
}
const tree = loadDecisionTree();

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  PASS  ${name}`); }
  catch (err) { failed++; console.log(`  FAIL  ${name}\n        ${err.message}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function gauss(rng) { return (rng() + rng() + rng() - 1.5) / 1.5; }

function genTrendCandles(n, startPrice, drift, noise, volBase, rng, startTime) {
  const candles = [];
  let p = startPrice;
  const dayMs = 86400000;
  for (let i = 0; i < n; i++) {
    const o = p * (1 + gauss(rng) * noise * 0.4);
    const c = p * (1 + drift + gauss(rng) * noise * 1.6);
    const wick = Math.abs(gauss(rng)) * noise * 1.2;
    const h = Math.max(o, c) * (1 + wick), l = Math.min(o, c) * (1 - wick);
    const v = volBase * (1 + (rng() - 0.3) * 0.5);
    candles.push({ t: startTime + i * dayMs, o, h, l, c, v: Math.max(1, Math.round(v)) });
    p = c;
  }
  return candles;
}

function genRangeCandles(n, mid, band, volBase, rng, startTime) {
  const candles = [];
  let p = mid;
  const dayMs = 86400000;
  for (let i = 0; i < n; i++) {
    const o = p;
    const pull = (mid - p) * 0.15;
    const c = p + pull + (rng() - 0.5) * mid * 0.018;
    const wick = Math.abs(rng()) * mid * 0.006;
    const h = Math.max(o, c) + wick, l = Math.min(o, c) - wick;
    const v = volBase * (1 + (rng() - 0.5) * 0.3);
    candles.push({ t: startTime + i * dayMs, o, h, l, c, v: Math.max(1, Math.round(v)) });
    p = c;
  }
  return candles;
}

console.log('\n--- Basic shape & robustness ---');

test('Insufficient history returns a graceful error, not a crash', () => {
  const rng = mulberry32(1);
  const candles = genTrendCandles(15, 100, 0.01, 0.015, 1_000_000, rng, Date.now());
  const r = runBacktest('SHRT', candles, tree, 90, 100);
  assert(r.error, 'expected an error for too-short history');
});

test('Empty/null candles do not throw', () => {
  const r1 = runBacktest('EMPTY', [], tree, 90, 100);
  const r2 = runBacktest('NULLC', null, tree, 90, 100);
  assert(r1.error && r2.error, 'expected graceful errors for empty/null input');
});

test('A full run on a noisy uptrend returns a complete, well-shaped result object', () => {
  const rng = mulberry32(2);
  const candles = genTrendCandles(150, 100, 0.01, 0.018, 1_000_000, rng, Date.parse('2026-01-01'));
  const r = runBacktest('TRND', candles, tree, 90, 100);
  assert(!r.error, `unexpected error: ${r.error}`);
  assert(Number.isFinite(r.finalEquity), 'finalEquity should be a finite number');
  assert(Number.isFinite(r.totalReturnPct), 'totalReturnPct should be a finite number');
  assert(Array.isArray(r.trades), 'trades should be an array');
  assert(Array.isArray(r.dailyLog) && r.dailyLog.length === r.tradableDays, 'dailyLog length should match tradableDays');
  assert(typeof r.periodStart === 'string' && typeof r.periodEnd === 'string', 'expected period start/end date strings');
});

console.log('\n--- No-lookahead guarantee ---');

test('Truncating the future does not change any decision made on earlier days (no lookahead leakage)', () => {
  const rng1 = mulberry32(10);
  const fullCandles = genTrendCandles(150, 100, 0.01, 0.02, 1_000_000, rng1, Date.parse('2026-01-01'));
  const r_full = runBacktest('NOLOOK', fullCandles, tree, 90, 100);

  // Now run again with the same data but chopped 10 days shorter at the end.
  const truncated = fullCandles.slice(0, fullCandles.length - 10);
  const r_trunc = runBacktest('NOLOOK', truncated, tree, 80, 100);

  // Every day that exists in both logs should have IDENTICAL verdict/action —
  // if the engine peeked at future bars, truncating the future would change
  // earlier decisions, which must not happen.
  const fullByDate = Object.fromEntries(r_full.dailyLog.map((d) => [d.date, d]));
  let comparedDays = 0;
  for (const row of r_trunc.dailyLog) {
    const match = fullByDate[row.date];
    if (!match) continue;
    comparedDays++;
    assert(match.verdict === row.verdict, `verdict diverged on ${row.date}: full=${match.verdict} truncated=${row.verdict}`);
    assert(match.action === row.action, `action diverged on ${row.date}: full=${match.action} truncated=${row.action}`);
  }
  assert(comparedDays > 50, `expected a meaningful number of overlapping days to compare, got ${comparedDays}`);
});

console.log('\n--- Trade state machine correctness ---');

test('Never holds more than one open position at a time (no pyramiding on repeated ENTER signals)', () => {
  const rng = mulberry32(20);
  const candles = genTrendCandles(150, 100, 0.012, 0.02, 1_000_000, rng, Date.parse('2026-01-01'));
  const r = runBacktest('NOPYRAMID', candles, tree, 90, 100);
  // Reconstruct position state day by day from the log and assert it's never "double entered".
  let inPosition = false;
  for (const row of r.dailyLog) {
    if (row.action === 'ENTER') {
      assert(!inPosition, `got an ENTER action while already in a position on ${row.date}`);
      inPosition = true;
    } else if (row.action === 'EXIT') {
      assert(inPosition, `got an EXIT action while NOT in a position on ${row.date}`);
      inPosition = false;
    }
  }
});

test('Every closed trade has exitDate strictly after entryDate, and pnlPct matches entry/exit prices', () => {
  const rng = mulberry32(21);
  const candles = genRangeCandles(150, 80, 6, 800_000, rng, Date.parse('2026-01-01'));
  const r = runBacktest('RANGECHK', candles, tree, 90, 100);
  for (const t of r.trades) {
    assert(new Date(t.exitDate) > new Date(t.entryDate), `exitDate ${t.exitDate} should be after entryDate ${t.entryDate}`);
    const expectedPct = ((t.exitPrice - t.entryPrice) / t.entryPrice) * 100;
    assert(Math.abs(expectedPct - t.pnlPct) < 0.01, `pnlPct mismatch: expected ${expectedPct}, got ${t.pnlPct}`);
  }
});

test('finalEquity reconciles with starting capital plus sum of realized P&L plus any unrealized open P&L', () => {
  const rng = mulberry32(22);
  const candles = genTrendCandles(150, 50, 0.008, 0.022, 1_000_000, rng, Date.parse('2026-01-01'));
  const r = runBacktest('RECON', candles, tree, 90, 100);
  const realizedPnl = r.trades.reduce((sum, t) => sum + t.pnl, 0);
  const unrealizedPnl = r.openPosition ? r.openPosition.unrealizedPnl : 0;
  const expectedFinal = r.startingCapital + realizedPnl + unrealizedPnl;
  assert(Math.abs(expectedFinal - r.finalEquity) < 0.5, `expected finalEquity ~${expectedFinal.toFixed(2)}, got ${r.finalEquity}`);
});

test('If the simulation ends while still in a position, openPosition is populated and no phantom trade is recorded', () => {
  // Force an end-of-window open position: a strong uptrend with no exhaustion right up to the last bar.
  const rng = mulberry32(23);
  const candles = genTrendCandles(120, 60, 0.015, 0.012, 1_500_000, rng, Date.parse('2026-01-01'));
  const r = runBacktest('OPENPOS', candles, tree, 90, 100);
  if (r.openPosition) {
    assert(Number.isFinite(r.openPosition.unrealizedPnl), 'unrealizedPnl should be finite');
    assert(new Date(r.openPosition.markDate) >= new Date(r.openPosition.entryDate), 'markDate should not precede entryDate');
  }
  // Either way, trades[] must only contain CLOSED round trips (both dates present).
  for (const t of r.trades) {
    assert(t.entryDate && t.exitDate, 'every entry in trades[] must be a fully closed round trip');
  }
});

console.log('\n--- Buy & hold comparison sanity ---');

test('Buy-and-hold % matches a simple manual calculation over the same tradable window', () => {
  const rng = mulberry32(30);
  const candles = genTrendCandles(150, 100, 0.01, 0.015, 1_000_000, rng, Date.parse('2026-01-01'));
  const r = runBacktest('BH', candles, tree, 90, 100);
  const tradableStart = candles.length - r.tradableDays;
  const manualBH = ((candles[candles.length - 1].c - candles[tradableStart].c) / candles[tradableStart].c) * 100;
  assert(Math.abs(manualBH - r.buyHoldReturnPct) < 0.01, `expected buyHoldReturnPct ~${manualBH.toFixed(2)}, got ${r.buyHoldReturnPct}`);
});

console.log('\n--- Stability sweep ---');

test('30 random seeds across trend/range fixtures never crash and always produce a reconciling result', () => {
  for (let seed = 100; seed < 130; seed++) {
    const rng = mulberry32(seed);
    const isTrend = seed % 2 === 0;
    const candles = isTrend
      ? genTrendCandles(150, 40 + seed, 0.01 * (seed % 3 === 0 ? -1 : 1), 0.016, 700_000, rng, Date.parse('2026-01-01'))
      : genRangeCandles(150, 40 + seed, 5, 700_000, rng, Date.parse('2026-01-01'));
    const r = runBacktest(`SEED${seed}`, candles, tree, 90, 100);
    assert(!r.error, `seed ${seed} unexpectedly errored: ${r.error}`);
    assert(Number.isFinite(r.finalEquity), `seed ${seed} produced non-finite finalEquity`);
    const realizedPnl = r.trades.reduce((sum, t) => sum + t.pnl, 0);
    const unrealizedPnl = r.openPosition ? r.openPosition.unrealizedPnl : 0;
    const expectedFinal = r.startingCapital + realizedPnl + unrealizedPnl;
    assert(Math.abs(expectedFinal - r.finalEquity) < 0.5, `seed ${seed}: equity reconciliation failed`);
  }
});

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
