// ============================================================================
// BACKTEST ENGINE
// Walks a historical candle series forward day by day. On each day, the
// decision engine is run using ONLY the trailing window up to (and
// including) that day — never future bars — exactly mimicking what someone
// running Signal Desk live would have seen on that date. ENTER signals open
// a position (if flat); EXIT signals close it (if in a position); WATCH and
// repeated same-state signals are no-ops. This is intentionally a single-
// position, no-pyramiding, long-only simulation matching the app's actual
// per-ticker verdict semantics.
// ============================================================================

const { evaluateTicker } = require('./engine.js');

const MIN_LOOKBACK_BARS = 25; // same floor evaluateTicker itself enforces

/**
 * @param {string} symbol
 * @param {Array<{t:number,o:number,h:number,l:number,c:number,v:number}>} candles
 *        Full candle history, OLDEST FIRST, spanning lookback + backtest window.
 * @param {object} tree  decision tree JSON
 * @param {number} backtestDays  how many of the most recent days to actually backtest
 *        (the bars before that are lookback-only context, never "traded")
 * @param {number} startingCapital  e.g. 100
 */
function runBacktest(symbol, candles, tree, backtestDays, startingCapital = 100) {
  if (!candles || candles.length < MIN_LOOKBACK_BARS + 5) {
    return { symbol, error: `Not enough history: need at least ${MIN_LOOKBACK_BARS + 5} bars, got ${candles ? candles.length : 0}.` };
  }

  const totalBars = candles.length;
  const tradableStart = Math.max(MIN_LOOKBACK_BARS, totalBars - backtestDays);
  if (tradableStart >= totalBars) {
    return { symbol, error: 'Backtest window leaves no tradable days after the required lookback.' };
  }

  const trades = [];        // closed round-trips
  const dailyLog = [];      // one row per tradable day, for charting/inspection
  let position = null;      // { entryDate, entryPrice, shares }
  let cash = startingCapital;
  let shares = 0;

  for (let i = tradableStart; i < totalBars; i++) {
    // Critical: slice only up to and including day i — the engine must never
    // see future bars, matching what a live user would have seen that day.
    const windowCandles = candles.slice(0, i + 1);
    const result = evaluateTicker(symbol, windowCandles, tree);
    const today = candles[i];
    const dateStr = new Date(today.t).toISOString().slice(0, 10);

    if (result.error) {
      dailyLog.push({ date: dateStr, close: today.c, verdict: 'N/A', note: result.error });
      continue;
    }

    const verdict = result.verdict;
    let action = 'HOLD';

    if (verdict === 'ENTER' && !position) {
      // Enter at today's close (simplification: same-day close fill).
      shares = cash / today.c;
      position = { entryDate: dateStr, entryPrice: today.c, shares };
      cash = 0;
      action = 'ENTER';
    } else if (verdict === 'EXIT' && position) {
      const exitPrice = today.c;
      const proceeds = position.shares * exitPrice;
      const pnl = proceeds - (position.shares * position.entryPrice);
      const pnlPct = ((exitPrice - position.entryPrice) / position.entryPrice) * 100;
      trades.push({
        entryDate: position.entryDate, entryPrice: position.entryPrice,
        exitDate: dateStr, exitPrice, pnl, pnlPct,
        holdingDays: businessDaysBetween(position.entryDate, dateStr),
      });
      cash = proceeds;
      shares = 0;
      position = null;
      action = 'EXIT';
    }

    dailyLog.push({
      date: dateStr, close: today.c, verdict, confidence: Math.round(result.confidence),
      action, branch: result.branch,
      equity: position ? position.shares * today.c : cash,
    });
  }

  // Mark-to-market any still-open position at the final close.
  const lastBar = candles[totalBars - 1];
  let openPosition = null;
  if (position) {
    const markPrice = lastBar.c;
    const unrealizedPnl = position.shares * markPrice - position.shares * position.entryPrice;
    const unrealizedPnlPct = ((markPrice - position.entryPrice) / position.entryPrice) * 100;
    openPosition = {
      entryDate: position.entryDate, entryPrice: position.entryPrice,
      markDate: new Date(lastBar.t).toISOString().slice(0, 10), markPrice,
      unrealizedPnl, unrealizedPnlPct,
    };
  }

  const finalEquity = position ? position.shares * lastBar.c : cash;
  const totalReturnPct = ((finalEquity - startingCapital) / startingCapital) * 100;

  const closedWins = trades.filter((t) => t.pnl > 0);
  const closedLosses = trades.filter((t) => t.pnl <= 0);

  // Buy-and-hold benchmark over the same tradable window, for context.
  const holdStartPrice = candles[tradableStart].c;
  const holdEndPrice = lastBar.c;
  const buyHoldReturnPct = ((holdEndPrice - holdStartPrice) / holdStartPrice) * 100;

  return {
    symbol,
    startingCapital,
    finalEquity: round2(finalEquity),
    totalReturnPct: round2(totalReturnPct),
    buyHoldReturnPct: round2(buyHoldReturnPct),
    trades,
    openPosition,
    tradeCount: trades.length,
    winCount: closedWins.length,
    lossCount: closedLosses.length,
    winRatePct: trades.length ? round2((closedWins.length / trades.length) * 100) : null,
    avgWinPct: closedWins.length ? round2(avg(closedWins.map((t) => t.pnlPct))) : null,
    avgLossPct: closedLosses.length ? round2(avg(closedLosses.map((t) => t.pnlPct))) : null,
    dailyLog,
    tradableDays: totalBars - tradableStart,
    periodStart: new Date(candles[tradableStart].t).toISOString().slice(0, 10),
    periodEnd: new Date(lastBar.t).toISOString().slice(0, 10),
  };
}

function avg(arr) { return arr.reduce((a, b) => a + b, 0) / arr.length; }
function round2(n) { return Math.round(n * 100) / 100; }
function businessDaysBetween(dateStrA, dateStrB) {
  const a = new Date(dateStrA), b = new Date(dateStrB);
  return Math.round((b - a) / (1000 * 60 * 60 * 24));
}

if (typeof module !== 'undefined') {
  module.exports = { runBacktest };
}
