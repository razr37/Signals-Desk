// ============================================================================
// APP — Signal Desk
// Wires together: mode selection -> data fetch (Finnhub or demo) -> the
// validated DecisionEngine -> rendering of ENTER/EXIT/WATCH signal cards.
// ============================================================================

(function () {
  const DECISION_TREE = JSON.parse(document.getElementById('decision-tree-data').textContent);

  const state = {
    mode: null,            // 'scan' | 'watchlist'
    market: 'NASDAQ',
    watchlist: [],         // array of ticker strings
    apiKey: localStorage.getItem('sd_finnhub_key') || '',
    keyVerification: null, // null | {status: 'checking'|'ok'|'fail', message?}
    useDemoData: true,     // true until a valid key is provided & first fetch succeeds
    topN: 5,
    results: [],
    loading: false,
    loadProgress: { done: 0, total: 0 },
    lastRunAt: null,
    openDetailIds: new Set(),
    error: null,
  };

  // Note: localStorage is used here only for the optional Finnhub key on the
  // user's own machine (this is a local single-file app, not a hosted
  // artifact) — it never leaves the browser.

  const app = document.getElementById('app');

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null) continue; // skip null/undefined so e.g. disabled:null means "not disabled"
      if (k === 'class') node.className = v;
      else if (k === 'html') node.innerHTML = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
      else node.setAttribute(k, v);
    }
    (Array.isArray(children) ? children : [children]).forEach((c) => {
      if (c == null) return;
      node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
    });
    return node;
  }

  function fmtTime(d) {
    return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  // Infer which market (and therefore which benchmark ETF) a freeform
  // watchlist ticker most likely belongs to, from common suffix conventions.
  // Falls back to NASDAQ's benchmark for plain US-style tickers, since most
  // freeform watchlist entries without a suffix are US-listed.
  function inferMarketForSymbol(symbol) {
    if (symbol.endsWith('.SI')) return 'SGX';
    return 'NASDAQ';
  }

  // ---------------------------------------------------------------------
  // Top bar
  // ---------------------------------------------------------------------
  function renderTopbar() {
    const clock = el('div', { class: 'clock live' }, [el('span', { class: 'dot' }), 'Local session — ' + fmtTime(new Date())]);
    setInterval(() => { clock.lastChild.textContent = ' Local session — ' + fmtTime(new Date()); }, 1000);

    return el('div', { class: 'topbar' }, [
      el('div', { class: 'brand' }, [
        el('div', { class: 'brand-mark' }, 'SD'),
        el('div', { class: 'brand-text' }, [
          el('h1', {}, 'Signal Desk'),
          el('p', {}, 'decision-tree trading monitor'),
        ]),
      ]),
      el('div', { class: 'topbar-right' }, [
        clock,
        el('button', { class: 'btn-ghost', onclick: () => { state.mode = null; state.lastRunAt = null; state.results = []; state.error = null; render(); } }, 'Change setup'),
      ]),
    ]);
  }

  // ---------------------------------------------------------------------
  // Setup screen (mode + market/watchlist selection)
  // ---------------------------------------------------------------------
  function renderSetup() {
    const card = el('div', { class: 'setup-card' });
    card.appendChild(el('p', { class: 'setup-eyebrow' }, 'Step 1 of 1'));
    card.appendChild(el('h2', {}, 'What do you want to monitor?'));
    card.appendChild(el('p', { class: 'sub' },
      'Pick a market to scan for the day\u2019s top setups, or track specific counters you already follow. Either way, every call below is produced by walking the trading decision tree against live price/volume data.'));

    const modeGrid = el('div', { class: 'mode-grid' });
    const scanCard = el('div', { class: 'mode-card' + (state.mode === 'scan' ? ' active' : ''), onclick: () => { state.mode = 'scan'; render(); } }, [
      el('span', { class: 'num' }, 'OPTION 1'),
      el('div', { class: 'check' }),
      el('h3', {}, 'Scan a market'),
      el('p', {}, 'Choose SGX, Nasdaq, or NYSE \u2014 get the day\u2019s top 3\u20135 ENTER/EXIT calls from that universe.'),
    ]);
    const wlCard = el('div', { class: 'mode-card' + (state.mode === 'watchlist' ? ' active' : ''), onclick: () => { state.mode = 'watchlist'; render(); } }, [
      el('span', { class: 'num' }, 'OPTION 2'),
      el('div', { class: 'check' }),
      el('h3', {}, 'Track my own counters'),
      el('p', {}, 'Add the specific tickers you already follow \u2014 get an ENTER/EXIT/WATCH call on each.'),
    ]);
    modeGrid.append(scanCard, wlCard);
    card.appendChild(modeGrid);

    if (state.mode === 'scan') {
      const detail = el('div', { class: 'setup-detail' });
      detail.appendChild(el('label', { class: 'field-label' }, 'Market'));
      const chips = el('div', { class: 'market-chips' });
      Object.entries(MARKET_UNIVERSES).forEach(([key, m]) => {
        chips.appendChild(el('div', {
          class: 'chip' + (state.market === key ? ' active' : ''),
          onclick: () => { state.market = key; render(); },
        }, m.label));
      });
      detail.appendChild(chips);
      if (state.market === 'SGX') {
        detail.appendChild(el('p', { class: 'api-key-note', style: 'margin-top:10px;' },
          MARKET_UNIVERSES.SGX.note));
      }
      const topNRow = el('div', { class: 'settings-row' }, [
        el('div', { class: 'settings-field' }, [
          el('label', {}, 'Show top'),
          (() => {
            const sel = el('select', { onchange: (e) => { state.topN = Number(e.target.value); } });
            [3, 4, 5].forEach((n) => {
              const opt = el('option', { value: n }, `Top ${n}`);
              if (n === state.topN) opt.setAttribute('selected', 'selected');
              sel.appendChild(opt);
            });
            return sel;
          })(),
        ]),
      ]);
      detail.appendChild(topNRow);
      card.appendChild(detail);
    }

    if (state.mode === 'watchlist') {
      const detail = el('div', { class: 'setup-detail' });
      detail.appendChild(el('label', { class: 'field-label' }, 'Your counters'));
      const row = el('div', { class: 'ticker-input-row' });
      const input = el('input', {
        class: 'ticker-input',
        placeholder: 'e.g. AAPL, D05.SI, TSLA \u2014 press Enter to add',
        onkeydown: (e) => {
          if (e.key === 'Enter') { addTicker(input.value); input.value = ''; }
        },
      });
      const addBtn = el('button', { class: 'btn-add', onclick: () => { addTicker(input.value); input.value = ''; } }, 'Add');
      row.append(input, addBtn);
      detail.appendChild(row);

      const pills = el('div', { class: 'ticker-pills' });
      state.watchlist.forEach((t) => {
        pills.appendChild(el('div', { class: 'ticker-pill' }, [
          t,
          el('button', { onclick: () => { state.watchlist = state.watchlist.filter((x) => x !== t); render(); } }, '\u00d7'),
        ]));
      });
      detail.appendChild(pills);
      card.appendChild(detail);
    }

    function addTicker(raw) {
      const v = raw.trim().toUpperCase();
      if (!v) return;
      if (!state.watchlist.includes(v)) state.watchlist = [...state.watchlist, v];
      render();
    }

    // API key / data source settings, shown for either mode once chosen
    if (state.mode) {
      const detail = el('div', { class: 'setup-detail' });
      detail.appendChild(el('label', { class: 'field-label' }, 'Data source'));

      const hasKey = !!state.apiKey;
      const keyCard = el('div', { class: 'key-onboarding' });

      if (!hasKey) {
        keyCard.appendChild(el('div', { class: 'key-step highlight' }, [
          el('span', { class: 'key-step-num' }, '1'),
          el('div', {}, [
            el('p', { class: 'key-step-title' }, 'Get a free key (about a minute, one time)'),
            el('p', { class: 'key-step-sub' }, 'No cost. Lets you pull real prices instead of demo data.'),
          ]),
          el('a', {
            href: 'https://finnhub.io/register', target: '_blank', rel: 'noopener',
            class: 'btn-get-key',
          }, 'Get my free key \u2197'),
        ]));
      }

      keyCard.appendChild(el('div', { class: 'key-step' }, [
        el('span', { class: 'key-step-num' }, hasKey ? '\u2713' : '2'),
        el('div', { style: 'flex:1;' }, [
          el('p', { class: 'key-step-title' }, hasKey ? 'Key saved in this browser' : 'Paste your key here'),
          el('div', { class: 'key-input-row' }, [
            el('input', {
              type: 'password', placeholder: 'paste your Finnhub API key',
              value: state.apiKey,
              oninput: (e) => {
                state.apiKey = e.target.value.trim();
                localStorage.setItem('sd_finnhub_key', state.apiKey);
                state.keyVerification = null;
                render();
              },
            }),
            hasKey ? el('button', {
              class: 'btn-ghost',
              onclick: () => { state.apiKey = ''; state.keyVerification = null; localStorage.removeItem('sd_finnhub_key'); render(); },
            }, 'Remove') : null,
          ]),
        ]),
      ]));

      if (hasKey) {
        const v = state.keyVerification;
        const verifyRow = el('div', { class: 'key-verify-row' });
        if (!v) {
          verifyRow.appendChild(el('button', {
            class: 'btn-ghost',
            onclick: async () => { await verifyApiKey(); },
          }, 'Verify this key works'));
        } else if (v.status === 'checking') {
          verifyRow.appendChild(el('span', { class: 'key-verify-status checking' }, [el('span', { class: 'spinner-sm' }), 'Checking\u2026']));
        } else if (v.status === 'ok') {
          verifyRow.appendChild(el('span', { class: 'key-verify-status ok' }, '\u2713 Key works \u2014 ready for live prices'));
        } else {
          verifyRow.appendChild(el('span', { class: 'key-verify-status fail' }, `\u26a0\ufe0f ${v.message}`));
        }
        keyCard.appendChild(verifyRow);
      }

      detail.appendChild(keyCard);
      detail.appendChild(el('p', { class: 'api-key-note' },
        hasKey
          ? 'Your key stays in this browser only \u2014 it\u2019s never sent anywhere except directly to Finnhub.'
          : 'Without a key, the app runs on realistic simulated price data so you can try the full flow immediately \u2014 results will be clearly labeled as demo data.'));
      card.appendChild(detail);

      const footer = el('div', { class: 'setup-footer' });
      const canRun = state.mode === 'scan' || (state.mode === 'watchlist' && state.watchlist.length > 0);
      footer.appendChild(el('div'));
      footer.appendChild(el('button', {
        class: 'btn-primary',
        disabled: !canRun ? 'disabled' : null,
        onclick: () => { if (canRun) runScan(); },
      }, state.mode === 'scan' ? `Scan ${MARKET_UNIVERSES[state.market].label} now` : 'Check my counters'));
      card.appendChild(footer);
    }

    return card;
  }

  // ---------------------------------------------------------------------
  // Run the scan / watchlist check
  // ---------------------------------------------------------------------
  // ---------------------------------------------------------------------
  // One lightweight call to confirm a freshly-pasted key actually works,
  // so a typo or an unconfirmed Finnhub signup surfaces immediately rather
  // than only after a full multi-ticker scan.
  // ---------------------------------------------------------------------
  async function verifyApiKey() {
    state.keyVerification = { status: 'checking' };
    render();
    try {
      const quote = await Finnhub.getQuote('AAPL', state.apiKey);
      if (quote && typeof quote.c === 'number' && quote.c > 0) {
        state.keyVerification = { status: 'ok' };
      } else {
        state.keyVerification = { status: 'fail', message: 'Key didn\u2019t return a valid quote \u2014 double-check it was copied correctly.' };
      }
    } catch (err) {
      const msg = (err.message || String(err));
      state.keyVerification = {
        status: 'fail',
        message: /401|403/.test(msg) ? 'Key was rejected \u2014 check it\u2019s copied correctly and your Finnhub signup is confirmed.' : `Couldn\u2019t verify (${msg}).`,
      };
    }
    render();
  }

  async function runScan() {
    state.loading = true;
    state.error = null;
    state.results = [];
    render();

    const symbols = state.mode === 'scan'
      ? MARKET_UNIVERSES[state.market].tickers
      : state.watchlist;

    const hasKey = !!state.apiKey;
    state.useDemoData = !hasKey;
    state.loadProgress = { done: 0, total: symbols.length };

    // Figure out which market(s) are in play, so we fetch each distinct
    // benchmark's candles ONCE per run (not once per stock) — keeps API
    // usage low and avoids redundant calls in watchlist mode with mixed tickers.
    const marketsInPlay = state.mode === 'scan'
      ? [state.market]
      : [...new Set(symbols.map(inferMarketForSymbol))];

    const benchmarkCandlesByMarket = {};
    for (const marketKey of marketsInPlay) {
      const benchmark = MARKET_UNIVERSES[marketKey].benchmark;
      try {
        benchmarkCandlesByMarket[marketKey] = hasKey
          ? await Finnhub.getDailyCandles(benchmark.symbol, state.apiKey, 150)
          : genDemoBenchmarkCandles(benchmark.symbol, 130);
      } catch (err) {
        benchmarkCandlesByMarket[marketKey] = null; // market context simply unavailable for this run
      }
    }

    const results = [];
    let anyLiveFailure = false;

    for (const symbol of symbols) {
      try {
        let candles;
        if (hasKey) {
          candles = await Finnhub.getDailyCandles(symbol, state.apiKey, 150);
        } else {
          candles = genDemoCandles(symbol, 130).candles;
        }
        const evalResult = DecisionEngine.evaluateTicker(symbol, candles, DECISION_TREE);
        evalResult.lastClose = candles[candles.length - 1].c;
        evalResult.prevClose = candles[candles.length - 2] ? candles[candles.length - 2].c : evalResult.lastClose;
        evalResult.isDemo = !hasKey;

        const marketKey = state.mode === 'scan' ? state.market : inferMarketForSymbol(symbol);
        const benchCandles = benchmarkCandlesByMarket[marketKey];
        evalResult.marketContext = benchCandles
          ? { ...computeMarketRelativeMove(candles, benchCandles), benchmarkLabel: MARKET_UNIVERSES[marketKey].benchmark.label }
          : null;

        try {
          evalResult.valuation = hasKey ? await getValuationContext(symbol, state.apiKey) : genDemoValuation(symbol);
        } catch (valErr) {
          evalResult.valuation = { error: valErr.message || String(valErr) };
        }

        results.push(evalResult);
      } catch (err) {
        anyLiveFailure = true;
        results.push({ symbol, error: err.message || String(err), isDemo: !hasKey });
      }
      state.loadProgress.done++;
      render();
    }

    // For scan mode, rank: ENTER/EXIT first (actionable), by confidence desc; WATCH last.
    const verdictRank = { ENTER: 0, EXIT: 0, WATCH: 1 };
    const valid = results.filter((r) => !r.error);
    const errored = results.filter((r) => r.error);
    valid.sort((a, b) => {
      const rd = verdictRank[a.verdict] - verdictRank[b.verdict];
      if (rd !== 0) return rd;
      return b.confidence - a.confidence;
    });

    state.results = state.mode === 'scan' ? valid.slice(0, state.topN).concat(errored.slice(0, 1)) : valid.concat(errored);
    state.loading = false;
    state.lastRunAt = new Date();
    if (hasKey && anyLiveFailure && valid.length === 0) {
      state.error = 'All live requests failed \u2014 check your API key, or your network egress settings if requests are being blocked.';
    }
    render();
  }

  // ---------------------------------------------------------------------
  // Signal card rendering
  // ---------------------------------------------------------------------
  function renderContextSection(r) {
    const rows = [];

    if (r.marketContext && r.marketContext.stockChgPct != null) {
      const mc = r.marketContext;
      const withMarket = mc.movedWithMarket;
      const arrow = mc.stockChgPct >= 0 ? '\u2191' : '\u2193';
      const label = withMarket
        ? `Moved with the market`
        : `Moved independently of the market`;
      const detail = `${arrow} ${Math.abs(mc.stockChgPct).toFixed(1)}% today vs ${mc.benchmarkLabel} ${mc.benchChgPct >= 0 ? '+' : ''}${mc.benchChgPct.toFixed(1)}%`;
      rows.push(el('div', { class: 'context-row' }, [
        el('span', { class: `context-tag ${withMarket ? 'neutral' : 'flag'}` }, withMarket ? 'MARKET-WIDE' : 'STOCK-SPECIFIC'),
        el('span', { class: 'context-text' }, [el('strong', {}, label + ' \u2014 '), detail]),
      ]));
    } else if (r.marketContext === null) {
      rows.push(el('div', { class: 'context-row dim' }, [
        el('span', { class: 'context-tag neutral' }, 'N/A'),
        el('span', { class: 'context-text' }, 'Market-relative context unavailable for this run.'),
      ]));
    }

    if (r.valuation && !r.valuation.error && r.valuation.pe != null) {
      const v = r.valuation;
      let tag = 'N/A', label = 'Valuation: insufficient peer data to compare';
      if (v.peerMedianPE) {
        const ratio = v.pe / v.peerMedianPE;
        if (ratio < 0.85) { tag = 'CHEAP'; label = `P/E ${v.pe.toFixed(1)} \u2014 below sector median (${v.peerMedianPE.toFixed(1)})`; }
        else if (ratio > 1.15) { tag = 'RICH'; label = `P/E ${v.pe.toFixed(1)} \u2014 above sector median (${v.peerMedianPE.toFixed(1)})`; }
        else { tag = 'INLINE'; label = `P/E ${v.pe.toFixed(1)} \u2014 roughly in line with sector median (${v.peerMedianPE.toFixed(1)})`; }
      } else {
        label = `P/E ${v.pe.toFixed(1)} \u2014 no peer median available to compare`;
      }
      const tagClass = tag === 'CHEAP' ? 'good' : tag === 'RICH' ? 'flag' : 'neutral';
      rows.push(el('div', { class: 'context-row' }, [
        el('span', { class: `context-tag ${tagClass}` }, tag),
        el('span', { class: 'context-text' }, label),
      ]));
      if (!v.ownHistoryAvailable) {
        rows.push(el('div', { class: 'context-row dim' }, [
          el('span', { class: 'context-tag neutral' }, 'NOTE'),
          el('span', { class: 'context-text' }, 'Comparison vs this stock\u2019s own historical P/E needs a paid data plan \u2014 showing sector-relative only.'),
        ]));
      }
    } else if (r.valuation && r.valuation.error) {
      rows.push(el('div', { class: 'context-row dim' }, [
        el('span', { class: 'context-tag neutral' }, 'N/A'),
        el('span', { class: 'context-text' }, 'Valuation data unavailable for this ticker (may need a higher data plan).'),
      ]));
    }

    if (rows.length === 0) return null;
    const section = el('div', { class: 'sc-context' });
    rows.forEach((row) => section.appendChild(row));
    if (r.valuation && r.valuation.isDemo) {
      section.appendChild(el('p', { style: 'font-size:10px;color:var(--text-faint);margin:2px 0 0;font-family:var(--mono);' }, 'DEMO valuation \u2014 simulated, not real fundamentals'));
    }
    return section;
  }

  function renderSignalCard(r) {
    if (r.error) {
      return el('div', { class: 'signal-card' }, [
        el('div', { class: 'sc-top' }, [
          el('div', {}, [el('div', { class: 'sc-ticker' }, r.symbol)]),
          el('span', { class: 'verdict-badge WATCH' }, 'NO DATA'),
        ]),
        el('p', { class: 'sc-rationale' }, r.error),
      ]);
    }

    const chgPct = r.prevClose ? ((r.lastClose - r.prevClose) / r.prevClose) * 100 : 0;
    const chgClass = chgPct >= 0 ? 'pos' : 'neg';
    const chgSign = chgPct >= 0 ? '+' : '';

    const card = el('div', { class: `signal-card verdict-${r.verdict}` });

    const top = el('div', { class: 'sc-top' }, [
      el('div', {}, [
        el('div', { class: 'sc-ticker' }, r.symbol),
        el('div', { class: 'sc-price-row' }, [
          el('span', { class: 'sc-price' }, '$' + r.lastClose.toFixed(2)),
          el('span', { class: `sc-chg ${chgClass}` }, `${chgSign}${chgPct.toFixed(2)}%`),
        ]),
      ]),
      el('span', { class: `verdict-badge ${r.verdict}` }, r.verdict),
    ]);
    card.appendChild(top);

    const confRow = el('div', { class: 'confidence-row' }, [
      el('div', { class: 'confidence-track' }, [
        el('div', { class: `confidence-fill ${r.verdict}`, style: `width:${r.confidence}%` }),
      ]),
      el('span', { class: 'confidence-label' }, `${Math.round(r.confidence)}% conviction`),
    ]);
    card.appendChild(confRow);

    const pathEl = el('div', { class: 'sc-path' });
    r.path.forEach((seg, i) => {
      if (i > 0) pathEl.appendChild(el('span', { class: 'arrow' }, '\u2192'));
      pathEl.appendChild(el('span', { class: 'seg' }, seg));
    });
    card.appendChild(pathEl);

    card.appendChild(el('p', { class: 'sc-rationale' }, r.reasonShort));

    const contextSection = renderContextSection(r);
    if (contextSection) card.appendChild(contextSection);

    const detailId = r.symbol;
    const isOpen = state.openDetailIds.has(detailId);
    const toggle = el('button', { class: 'sc-toggle' + (isOpen ? ' open' : '') }, [
      el('span', { class: 'chevron' }, '\u25b8'),
      isOpen ? 'Hide detailed rationale' : 'Show detailed rationale',
    ]);
    toggle.addEventListener('click', () => {
      if (isOpen) state.openDetailIds.delete(detailId); else state.openDetailIds.add(detailId);
      render();
    });
    card.appendChild(toggle);

    const detail = el('div', { class: 'sc-detail' + (isOpen ? ' open' : '') });
    if (isOpen) {
      detail.appendChild(el('p', { style: 'font-size:12px;color:var(--text-dim);margin:0;line-height:1.5;' },
        `${r.nodeTitle} \u2014 ${r.nodeDescription}`));
      r.groups.forEach((g) => {
        const group = el('div', { class: 'detail-group' });
        group.appendChild(el('span', { class: 'glabel' }, g.label));
        g.tools.forEach((t) => {
          group.appendChild(el('div', { class: 'detail-tool' + (t.category === 'warning' ? ' warning' : '') }, [
            el('span', { class: 'tname' }, t.name + (t.category === 'warning' ? ' \u2014 ' : ':')),
            t.category !== 'warning' ? el('span', {}, ' apply this to verify the call.') : null,
          ]));
        });
        detail.appendChild(group);
      });

      const m = r.metrics;
      const metricsGrid = el('div', { class: 'sc-metrics' }, [
        metricBox('ADX', m.adx.toFixed(1)),
        metricBox('RSI', m.rsi.toFixed(1)),
        metricBox('Vol vs 20d avg', m.volRatio.toFixed(2) + 'x'),
        metricBox('20d range', m.rangePct.toFixed(1) + '%'),
        metricBox('MA20 slope', (m.maSlopePct >= 0 ? '+' : '') + m.maSlopePct.toFixed(2) + '%'),
        metricBox('Squeeze ratio', m.squeezeRatio.toFixed(2)),
      ]);
      detail.appendChild(metricsGrid);
    }
    card.appendChild(detail);

    if (r.isDemo) {
      card.appendChild(el('p', { style: 'font-size:10.5px;color:var(--text-faint);margin:0;font-family:var(--mono);' }, 'DEMO DATA \u2014 not a live quote'));
    }

    return card;
  }

  function metricBox(label, val) {
    return el('div', { class: 'metric-box' }, [
      el('span', { class: 'mlabel' }, label),
      el('span', { class: 'mval' }, val),
    ]);
  }

  // ---------------------------------------------------------------------
  // Results dashboard
  // ---------------------------------------------------------------------
  function renderDashboard() {
    const wrap = el('div');
    wrap.appendChild(renderSetupSummaryCard());

    if (state.useDemoData) {
      wrap.appendChild(el('div', { class: 'status-banner warn' },
        '\u26a0\ufe0f Running on simulated demo data (no Finnhub API key set). Add a free key in setup to evaluate real prices.'));
    }
    if (state.error) {
      wrap.appendChild(el('div', { class: 'status-banner error' }, state.error));
    }

    const header = el('div', { class: 'dash-header' }, [
      el('h2', {}, state.mode === 'scan'
        ? `Top ${state.topN} signals \u2014 ${MARKET_UNIVERSES[state.market].label}`
        : 'Your counters'),
      state.lastRunAt ? el('span', { class: 'meta' }, 'Updated ' + fmtTime(state.lastRunAt)) : null,
    ]);
    wrap.appendChild(header);

    if (state.loading) {
      wrap.appendChild(el('div', { class: 'loading-row' }, [
        el('span', { class: 'spinner' }),
        `Evaluating ${state.loadProgress.done}/${state.loadProgress.total} \u2014 walking the decision tree per ticker\u2026`,
      ]));
    }

    if (!state.loading && state.results.length === 0 && !state.error) {
      wrap.appendChild(el('div', { class: 'empty-state' }, [
        el('div', { class: 'icon' }, '\u25ce'),
        el('p', {}, 'No results yet.'),
      ]));
    } else {
      const grid = el('div', { class: 'card-grid' });
      state.results.forEach((r) => grid.appendChild(renderSignalCard(r)));
      wrap.appendChild(grid);
    }

    wrap.appendChild(el('div', { class: 'dash-actions', style: 'margin-top:18px;' }, [
      el('button', { class: 'btn-ghost', onclick: () => runScan() }, state.loading ? 'Refreshing\u2026' : 'Re-run now'),
    ]));

    wrap.appendChild(el('div', { class: 'footer-note' },
      'Signal Desk applies a transparent, rule-based reading of the supplied trading decision tree to recent price/volume data. ' +
      'It is a decision-support sketch, not investment advice \u2014 verify with the detailed rationale and your own judgment before acting, ' +
      'and remember free-tier data may be delayed.'));

    return wrap;
  }

  function renderSetupSummaryCard() {
    const summary = el('div', { class: 'status-banner info' }, [
      state.mode === 'scan'
        ? `Scanning ${MARKET_UNIVERSES[state.market].label} \u00b7 showing top ${state.topN}`
        : `Tracking: ${state.watchlist.join(', ')}`,
    ]);
    return summary;
  }

  // ---------------------------------------------------------------------
  // Root render
  // ---------------------------------------------------------------------
  function render() {
    app.innerHTML = '';
    app.appendChild(renderTopbar());
    const showDashboard = state.mode && (state.loading || state.lastRunAt);
    if (showDashboard) {
      app.appendChild(renderDashboard());
    } else {
      app.appendChild(renderSetup());
    }
  }

  render();
})();
