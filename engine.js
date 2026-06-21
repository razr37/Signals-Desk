// ============================================================================
// DECISION ENGINE — translates OHLCV price history into the trading
// decision tree's scenario buckets, walks the tree, and produces a verdict.
// ============================================================================

// ---------- Basic indicator math ----------

function sma(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function ema(values, period) {
  const out = new Array(values.length).fill(null);
  const k = 2 / (period + 1);
  let prev = null;
  for (let i = 0; i < values.length; i++) {
    if (values[i] == null) { out[i] = prev; continue; }
    if (prev == null) {
      prev = values[i];
    } else {
      prev = values[i] * k + prev * (1 - k);
    }
    out[i] = prev;
  }
  return out;
}

function rsi(closes, period = 14) {
  const out = new Array(closes.length).fill(null);
  let gains = 0, losses = 0;
  for (let i = 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = Math.max(diff, 0);
    const loss = Math.max(-diff, 0);
    if (i <= period) {
      gains += gain; losses += loss;
      if (i === period) {
        const rs = losses === 0 ? 100 : gains / (losses || 1e-9);
        out[i] = 100 - 100 / (1 + rs);
      }
    } else {
      gains = (gains * (period - 1) + gain) / period;
      losses = (losses * (period - 1) + loss) / period;
      const rs = losses === 0 ? 100 : gains / (losses || 1e-9);
      out[i] = 100 - 100 / (1 + rs);
    }
  }
  return out;
}

function trueRange(highs, lows, closes) {
  const out = new Array(closes.length).fill(null);
  for (let i = 0; i < closes.length; i++) {
    if (i === 0) { out[i] = highs[i] - lows[i]; continue; }
    out[i] = Math.max(
      highs[i] - lows[i],
      Math.abs(highs[i] - closes[i - 1]),
      Math.abs(lows[i] - closes[i - 1])
    );
  }
  return out;
}

function atr(highs, lows, closes, period = 14) {
  const tr = trueRange(highs, lows, closes);
  return ema(tr, period);
}

// ADX (simplified Wilder's calculation)
function adx(highs, lows, closes, period = 14) {
  const n = closes.length;
  const plusDM = new Array(n).fill(0);
  const minusDM = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const upMove = highs[i] - highs[i - 1];
    const downMove = lows[i - 1] - lows[i];
    plusDM[i] = (upMove > downMove && upMove > 0) ? upMove : 0;
    minusDM[i] = (downMove > upMove && downMove > 0) ? downMove : 0;
  }
  const tr = trueRange(highs, lows, closes);
  const smoothTR = ema(tr, period);
  const smoothPlusDM = ema(plusDM, period);
  const smoothMinusDM = ema(minusDM, period);
  const plusDI = smoothPlusDM.map((v, i) => (smoothTR[i] ? (100 * v) / smoothTR[i] : 0));
  const minusDI = smoothMinusDM.map((v, i) => (smoothTR[i] ? (100 * v) / smoothTR[i] : 0));
  const dx = plusDI.map((v, i) => {
    const sum = v + minusDI[i];
    return sum ? (100 * Math.abs(v - minusDI[i])) / sum : 0;
  });
  return { adx: ema(dx, period), plusDI, minusDI };
}

function bollinger(closes, period = 20, mult = 2) {
  const mid = sma(closes, period);
  const out = { upper: [], lower: [], mid, width: [] };
  for (let i = 0; i < closes.length; i++) {
    if (mid[i] == null) { out.upper.push(null); out.lower.push(null); out.width.push(null); continue; }
    let sumSq = 0;
    for (let j = i - period + 1; j <= i; j++) sumSq += Math.pow(closes[j] - mid[i], 2);
    const sd = Math.sqrt(sumSq / period);
    out.upper.push(mid[i] + mult * sd);
    out.lower.push(mid[i] - mult * sd);
    out.width.push((mult * sd * 2) / mid[i]);
  }
  return out;
}

function obv(closes, volumes) {
  const out = new Array(closes.length).fill(0);
  for (let i = 1; i < closes.length; i++) {
    if (closes[i] > closes[i - 1]) out[i] = out[i - 1] + volumes[i];
    else if (closes[i] < closes[i - 1]) out[i] = out[i - 1] - volumes[i];
    else out[i] = out[i - 1];
  }
  return out;
}

function avg(arr, n) {
  const slice = arr.slice(-n).filter((v) => v != null);
  if (!slice.length) return null;
  return slice.reduce((a, b) => a + b, 0) / slice.length;
}
function last(arr, back = 0) { return arr[arr.length - 1 - back]; }
function pctChange(a, b) { return b ? ((a - b) / b) * 100 : 0; }

// ---------- Scenario classifier ----------
// Maps a candle series -> one of the root_id branches in the decision tree:
// trend | range | breakout | reversal
// Also produces the metric snapshot used to fill in rationale templates.

function classifyScenario(candles) {
  const closes = candles.map((c) => c.c);
  const highs = candles.map((c) => c.h);
  const lows = candles.map((c) => c.l);
  const volumes = candles.map((c) => c.v);

  const n = closes.length;
  const ma20 = sma(closes, 20);
  const ma50 = sma(closes, 50);
  const ma200 = sma(closes, 200);
  const { adx: adxArr, plusDI, minusDI } = adx(highs, lows, closes, 14);
  const rsiArr = rsi(closes, 14);
  const atrArr = atr(highs, lows, closes, 14);
  const bb = bollinger(closes, 20, 2);
  const obvArr = obv(closes, volumes);

  const price = last(closes);
  const adxNow = last(adxArr) || 0;
  const adxPrev5 = adxArr[n - 6] || adxNow;
  const rsiNow = last(rsiArr) || 50;
  const volNow = last(volumes);
  const volAvg20 = avg(volumes, 20) || 1;
  const volRatio = volNow / volAvg20;

  const high20 = Math.max(...highs.slice(-20));
  const low20 = Math.min(...lows.slice(-20));
  const rangePct = ((high20 - low20) / price) * 100;

  const bbWidthNow = last(bb.width);
  const bbWidthAvg = avg(bb.width, 60) || bbWidthNow;
  const squeezeRatio = bbWidthAvg ? bbWidthNow / bbWidthAvg : 1;

  const ma20Now = last(ma20), ma50Now = last(ma50), ma200Now = last(ma200);
  const ma20Prev = ma20[n - 6] || ma20Now;
  const maSlopePct = ma20Prev ? ((ma20Now - ma20Prev) / ma20Prev) * 100 : 0;

  // Classic "is this a real, confirmed trend" check independent of the
  // engine's own ADX-based read: price relative to the 50-day and 200-day
  // moving averages. ma200 is null when there isn't yet 200 bars of history
  // (e.g. a recently-IPO'd stock or a short backtest window) — callers should
  // treat null as "not enough history to judge," not as "below the average."
  const aboveMa50 = ma50Now != null ? price > ma50Now : null;
  const aboveMa200 = ma200Now != null ? price > ma200Now : null;

  const obvNow = last(obvArr), obvPrev = obvArr[n - 11] || obvNow;
  const obvSlope = obvPrev ? (obvNow - obvPrev) / Math.abs(obvPrev || 1) : 0;

  const priceChange20 = pctChange(price, closes[n - 21] || closes[0]);
  const nearHigh = price >= high20 * 0.985;
  const nearLow = price <= low20 * 1.015;

  // A "breakout" is a level break out of a prior CONSOLIDATION, not just any
  // new high inside an already-running trend. So we look at the tightness of
  // the window before the most recent 3 bars: only if that prior window was
  // itself fairly tight (low range relative to price) do we treat today's
  // break beyond it as a breakout event rather than routine trend behavior.
  const priorWindowHighs = highs.slice(-23, -3);
  const priorWindowLows = lows.slice(-23, -3);
  const priorHigh = priorWindowHighs.length ? Math.max(...priorWindowHighs) : high20;
  const priorLow = priorWindowLows.length ? Math.min(...priorWindowLows) : low20;
  const priorRangePct = priorHigh ? ((priorHigh - priorLow) / priorHigh) * 100 : 100;
  const wasConsolidating = priorRangePct < 9; // prior ~3 weeks moved less than 9% top-to-bottom

  const brokeAbove = wasConsolidating && price > priorHigh;
  const brokeBelow = wasConsolidating && price < priorLow;

  const metrics = {
    price, adx: adxNow, adxPrev5, rsi: rsiNow, volRatio, rangePct,
    squeezeRatio, maSlopePct, obvSlope, priceChange20, ma20: ma20Now, ma50: ma50Now, ma200: ma200Now,
    aboveMa50, aboveMa200,
    nearHigh, nearLow, brokeAbove, brokeBelow, high20, low20, priorRangePct,
  };

  // --- classification heuristics (rule-based, transparent & explainable) ---
  let scenario, branch;

  // A level break in the last bar is evaluated as a breakout candidate
  // regardless of volume — volume only decides whether it's CONFIRMED or a
  // likely fakeout; it must not fall through to the trend bucket just
  // because volume was thin, or a one-day fakeout gets misread as a trend.
  if (brokeAbove || brokeBelow) {
    scenario = 'breakout';
    branch = 'breakout_confirm';
  } else if (squeezeRatio < 0.7 && rangePct < 8) {
    scenario = 'breakout';
    branch = 'breakout_watch'; // coiling, not yet broken
  } else if (adxNow >= 25 && Math.abs(maSlopePct) > 0.3) {
    scenario = 'trend';
    // sub-branch decided later by trend logic (confirm/ride/exit)
    branch = null;
  } else if (adxNow < 20 && rangePct < 12) {
    scenario = 'range';
    branch = 'range';
  } else if ((nearHigh && rsiNow > 68) || (nearLow && rsiNow < 32)) {
    scenario = 'reversal';
    branch = 'reversal';
  } else {
    // fallback: weak/ambiguous trend treated as range
    scenario = 'range';
    branch = 'range';
  }

  return { scenario, branch, metrics };
}

// ---------- Trend sub-branch resolver ----------
// root "trend" node has 3 children: trend_confirm | trend_ride | trend_exit
// We decide which applies based on trend health + exhaustion signals.

function resolveTrendBranch(metrics, candles) {
  const closes = candles.map((c) => c.c);
  const rsiArr = rsi(closes, 14);
  const n = closes.length;
  const rsiNow = last(rsiArr);
  const rsiPrev10 = rsiArr[n - 11] || rsiNow;

  // Exhaustion: price made new extreme but RSI momentum is fading (divergence proxy)
  const priceUp10 = pctChange(last(closes), closes[n - 11] || closes[0]);
  const momentumFading = (priceUp10 > 0 && rsiNow < rsiPrev10 - 5) ||
                          (priceUp10 < 0 && rsiNow > rsiPrev10 + 5);

  if (metrics.adx < metrics.adxPrev5 - 3 || momentumFading) {
    return 'trend_exit';
  }
  if (metrics.volRatio < 0.85) {
    return 'trend_confirm'; // trend exists but volume not backing it — verify first
  }
  return 'trend_ride';
}

// ---------- Verdict (ENTER / EXIT / WATCH) ----------
// Derived from the resolved leaf node + metric snapshot. This is the layer
// that turns "which tools apply" (the JSON tree's job) into an actionable call.

function deriveVerdict(branch, metrics) {
  const m = metrics;
  switch (branch) {
    case 'trend_ride':
      return {
        verdict: m.maSlopePct > 0 ? 'ENTER' : 'EXIT',
        confidence: clamp(50 + Math.min(m.adx, 40) + (m.volRatio > 1 ? 10 : 0), 40, 95),
        reasonShort: m.maSlopePct > 0
          ? `Confirmed uptrend, ADX ${m.adx.toFixed(0)}, volume supporting the move.`
          : `Confirmed downtrend, ADX ${m.adx.toFixed(0)}, momentum still pressing lower.`,
      };
    case 'trend_confirm':
      return {
        verdict: 'WATCH',
        confidence: clamp(40 + Math.min(m.adx, 30), 30, 70),
        reasonShort: `Trend is forming (ADX ${m.adx.toFixed(0)}) but volume isn't confirming it yet — verify before sizing in.`,
      };
    case 'trend_exit':
      return {
        verdict: 'EXIT',
        confidence: clamp(45 + Math.abs(m.adxPrev5 - m.adx) * 3, 35, 90),
        reasonShort: `Trend showing fatigue — ADX rolling over and momentum diverging from price.`,
      };
    case 'range':
      if (m.nearHigh) {
        return { verdict: 'EXIT', confidence: 60, reasonShort: `Price near the top of its ${m.rangePct.toFixed(1)}% range — fade risk rises here.` };
      }
      if (m.nearLow) {
        return { verdict: 'ENTER', confidence: 60, reasonShort: `Price near the bottom of its ${m.rangePct.toFixed(1)}% range — classic range-buy zone.` };
      }
      return { verdict: 'WATCH', confidence: 35, reasonShort: `Choppy and range-bound, sitting mid-range — wait for a clearer edge.` };
    case 'breakout_watch':
      return {
        verdict: 'WATCH',
        confidence: clamp(40 + (1 - m.squeezeRatio) * 60, 35, 75),
        reasonShort: `Volatility is compressing (squeeze ratio ${m.squeezeRatio.toFixed(2)}) — coiling for a move, not yet triggered.`,
      };
    case 'breakout_confirm': {
      const fake = m.volRatio < 1.3;
      return {
        verdict: fake ? 'WATCH' : (m.brokeAbove ? 'ENTER' : 'EXIT'),
        confidence: fake ? 35 : clamp(55 + (m.volRatio - 1.3) * 20, 50, 92),
        reasonShort: fake
          ? `Level broke but volume (${m.volRatio.toFixed(1)}x avg) is too thin to trust — fakeout risk.`
          : `Breakout backed by strong volume (${m.volRatio.toFixed(1)}x avg) — real participation behind the move.`,
      };
    }
    case 'reversal':
      return {
        verdict: m.nearHigh ? 'EXIT' : 'ENTER',
        confidence: clamp(40 + Math.abs(50 - m.rsi), 35, 80),
        reasonShort: m.nearHigh
          ? `Extended move with RSI ${m.rsi.toFixed(0)} — stretched and showing reversal risk at the highs.`
          : `Extended decline with RSI ${m.rsi.toFixed(0)} — stretched and showing reversal risk at the lows.`,
      };
    default:
      return { verdict: 'WATCH', confidence: 30, reasonShort: 'Not enough signal alignment yet.' };
  }
}

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

// ---------- Full tree walk for a single ticker ----------
// Returns: scenario path (breadcrumb), leaf node id, verdict, and the
// detailed tool groups pulled straight from the source decision tree JSON.

function evaluateTicker(symbol, candles, tree) {
  if (!candles || candles.length < 25) {
    return { symbol, error: 'Not enough price history to evaluate (need 25+ daily bars).' };
  }
  const { scenario, branch: initialBranch, metrics } = classifyScenario(candles);
  let branch = initialBranch;
  let path = [];

  if (scenario === 'trend') {
    branch = resolveTrendBranch(metrics, candles);
    path = ['Stock is trending', {
      trend_confirm: 'Is the trend real or fake?',
      trend_ride: 'Trend confirmed — how do I ride it?',
      trend_exit: 'When do I get out?',
    }[branch]];
  } else if (scenario === 'range') {
    path = ['Stock is range-bound'];
  } else if (scenario === 'breakout') {
    path = ['Watching for a breakout', branch === 'breakout_watch' ? 'Still coiling, watching for it' : 'It just broke — real or fake?'];
  } else if (scenario === 'reversal') {
    path = ['Suspect a reversal'];
  }

  const node = tree.nodes[branch];
  const { verdict, confidence, reasonShort } = deriveVerdict(branch, metrics);

  return {
    symbol, scenario, branch, path, metrics, verdict, confidence, reasonShort,
    nodeTitle: node ? node.title : branch,
    nodeDescription: node ? node.description : '',
    groups: node ? node.groups : [],
  };
}

if (typeof module !== 'undefined') {
  module.exports = { evaluateTicker, classifyScenario, resolveTrendBranch, deriveVerdict };
}
