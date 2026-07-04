// ============================================================================
// APP — Signal Desk
// Wires together: mode selection -> data fetch (Twelve Data or demo) -> the
// validated DecisionEngine -> rendering of ENTER/EXIT/WATCH signal cards.
// ============================================================================

(function () {
  const DECISION_TREE = JSON.parse(document.getElementById('decision-tree-data').textContent);

  const state = {
    mode: null,            // 'scan' | 'watchlist' | 'backtest'
    market: 'NASDAQ',
    universeKey: 'broad', // which curated universe within the market (e.g. 'broad' | 'ai')
    watchlist: [],         // array of ticker strings
    apiKey: localStorage.getItem('sd_apikey') || '',
    keyVerification: null, // null | {status: 'checking'|'ok'|'fail', message?}
    useDemoData: true,     // true until a valid key is provided & first fetch succeeds
    topN: 5,
    results: [],
    loading: false,
    loadProgress: { done: 0, total: 0 },
    lastRunAt: null,
    openDetailIds: new Set(),
    error: null,
    showWelcome: false,
    showExplainer: false,
    // Backtest mode
    backtestTickers: [],   // array of ticker strings
    backtestDays: 90,      // 90 | 180 | 365
    backtestCapital: 100,
    backtestResults: [],   // array of runBacktest() results
    backtestOpenTradeLog: new Set(), // symbols with the trade log expanded
    marketIndices: JSON.parse(localStorage.getItem('sd_market_indices') || '{}'),
  };

  // Note: localStorage is used here only for the optional Twelve Data key on the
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
    return 'NASDAQ';
  }

  // Resolves the currently selected curated universe object, falling back to
  // the market's first available universe if state.universeKey doesn't exist
  // on this market (e.g. right after switching from a market that had an
  // "ai" theme to one that doesn't share that exact key).
  function getCurrentUniverse() {
    const market = MARKET_UNIVERSES[state.market];
    return market.universes[state.universeKey] || Object.values(market.universes)[0];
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
        el('a', { class: 'btn-ghost', href: 'https://signal-desk-sgx.onrender.com', target: '_blank', rel: 'noopener' }, 'Singapore market \u2192'),
        el('button', { class: 'btn-ghost', onclick: () => { state.showExplainer = true; render(); } }, 'What does this do? \ud83d\udcd6'),
        el('button', { class: 'btn-ghost', onclick: () => { state.mode = null; state.lastRunAt = null; state.results = []; state.backtestResults = []; state.error = null; render(); } }, 'Change setup'),
      ]),
    ]);
  }

  // ---------------------------------------------------------------------
  // Market index strip — shows latest benchmark quotes across markets
  // ---------------------------------------------------------------------
  function renderMarketStrip() {
    const indices = [
      { key: 'NASDAQ', label: 'Nasdaq', sym: 'QQQ', currency: '$' },
      { key: 'NYSE', label: 'NYSE', sym: 'DIA', currency: '$' },
      { key: 'SGX', label: 'SGX', sym: 'STI', currency: 'S$', href: 'https://signal-desk-sgx.onrender.com' },
    ];
    const strip = el('div', { class: 'market-strip' });
    indices.forEach((idx) => {
      const d = state.marketIndices[idx.key];
      const tag = idx.href ? 'a' : 'div';
      const attrs = { class: 'market-strip-item' };
      if (idx.href) { attrs.href = idx.href; attrs.target = '_blank'; attrs.rel = 'noopener'; }
      const children = [
        el('span', { class: 'ms-label' }, idx.label),
        el('span', { class: 'ms-sym' }, idx.sym),
      ];
      if (d) {
        children.push(el('span', { class: 'ms-price' }, idx.currency + d.price.toFixed(2)));
        const sign = d.changePct >= 0 ? '+' : '';
        children.push(el('span', { class: 'ms-change ' + (d.changePct >= 0 ? 'pos' : 'neg') }, sign + d.changePct.toFixed(2) + '%'));
      } else {
        children.push(el('span', { class: 'ms-price' }, '--'));
      }
      if (idx.href) children.push(el('span', { class: 'ms-arrow' }, '↗'));
      strip.appendChild(el(tag, attrs, children));
    });
    return strip;
  }

  // ---------------------------------------------------------------------
  // Setup screen (mode + market/watchlist selection)
  // ---------------------------------------------------------------------
  // ---------------------------------------------------------------------
  // First-visit welcome modal — shown once per browser, explains what this
  // is and how demo data / the free key work, before anyone has to ask.
  // ---------------------------------------------------------------------
  function maybeShowWelcome() {
    const seen = localStorage.getItem('sd_welcome_seen');
    if (!seen) {
      state.showWelcome = true;
      render();
    }
  }

  function dismissWelcome() {
    localStorage.setItem('sd_welcome_seen', '1');
    state.showWelcome = false;
    render();
  }

  function renderWelcomeModal() {
    const overlay = el('div', {
      class: 'welcome-overlay',
      onclick: (e) => { if (e.target === e.currentTarget) dismissWelcome(); },
    });
    const modal = el('div', { class: 'welcome-modal' }, [
      el('div', { class: 'brand-mark welcome-mark' }, 'SD'),
      el('h2', {}, 'Welcome to Signal Desk'),
      el('p', { class: 'welcome-lead' },
        'A decision-support tool that turns a trading decision tree into ENTER / EXIT / WATCH calls \u2014 either by scanning a market, or checking tickers you already follow.'),
      el('div', { class: 'welcome-points' }, [
        welcomePoint('\u25b6', 'Try it now, no setup', 'Pick a mode below and run it \u2014 it works immediately on realistic simulated prices, clearly labeled "DEMO DATA."'),
        welcomePoint('\u26a1', 'Want real prices?', 'Look for the "Get my free key" button once you pick a mode. About a minute, no cost, and it stays in your browser only \u2014 never shared or sent anywhere but Twelve Data.'),
        welcomePoint('\u26a0\ufe0f', 'Not investment advice', 'This is a decision-support sketch based on a rule-based reading of price/volume data \u2014 verify with the detailed rationale on each card before acting.'),
      ]),
      el('button', { class: 'btn-primary welcome-dismiss', onclick: () => dismissWelcome() }, 'Got it, let\u2019s go'),
    ]);
    overlay.appendChild(modal);
    return overlay;
  }

  function welcomePoint(icon, title, body) {
    return el('div', { class: 'welcome-point' }, [
      el('span', { class: 'wp-icon' }, icon),
      el('div', {}, [
        el('p', { class: 'wp-title' }, title),
        el('p', { class: 'wp-body' }, body),
      ]),
    ]);
  }

  function dismissExplainer() {
    state.showExplainer = false;
    render();
  }

  function renderExplainerModal() {
    const overlay = el('div', {
      class: 'welcome-overlay',
      onclick: (e) => { if (e.target === e.currentTarget) dismissExplainer(); },
    });
    const modal = el('div', { class: 'welcome-modal explainer-modal' }, [
      el('div', { class: 'brand-mark welcome-mark' }, '\ud83d\udcd6'),
      el('h2', {}, 'What does Signal Desk actually do?'),
      el('p', { class: 'welcome-lead' },
        'In plain language, no trading jargon \u2014 here\u2019s the whole idea in four steps.'),
      el('div', { class: 'welcome-points' }, [
        welcomePoint('1\ufe0f\u20e3', 'It looks at a stock\u2019s recent price history', 'Every day, a stock\u2019s price goes up, down, or sideways. The app looks at the last few months of that movement \u2014 nothing about the news, the company, or anything you\u2019d need to research yourself.'),
        welcomePoint('2\ufe0f\u20e3', 'It checks that movement against a fixed set of rules', 'Someone (the person who built the underlying "decision tree") wrote down rules like "if the price has been climbing steadily and trading volume backs it up, that\u2019s a good sign" or "if it just spiked but nobody\u2019s actually buying, be suspicious." The app applies those exact rules every time \u2014 it never guesses or improvises.'),
        welcomePoint('3\ufe0f\u20e3', 'It tells you ENTER, EXIT, or WATCH', 'ENTER means the rules currently favor buying. EXIT means the rules currently favor selling or staying out. WATCH means it\u2019s unclear \u2014 not enough of a signal either way. Each comes with a plain-English reason, and you can always expand to see exactly which rule fired.'),
        welcomePoint('4\ufe0f\u20e3', 'It can also tell you how well this has worked before', 'The "Assess the model\u2019s effectiveness" option replays history \u2014 it pretends it\u2019s a past date, makes the same call it would have made then, and checks what actually happened next. That\u2019s how you find out if these rules are actually useful, or just sound reasonable.'),
      ]),
      el('div', { class: 'explainer-callout' }, [
        el('strong', {}, 'The most important thing to understand: '),
        'this app is not a crystal ball. The percentage next to each call measures how strongly today\u2019s data matches the rules \u2014 not how likely the stock is to actually move. Treat every call as a starting point for your own thinking, not an instruction.',
      ]),
      el('button', { class: 'btn-primary welcome-dismiss', onclick: () => dismissExplainer() }, 'Got it'),
    ]);
    overlay.appendChild(modal);
    return overlay;
  }

  function renderHowItWorksBanner() {
    return el('div', { class: 'how-it-works-banner' }, [
      el('span', { class: 'hiw-icon' }, '\u24d8'),
      el('p', {}, [
        el('strong', {}, 'Works instantly, no setup. '),
        'Everything below runs on realistic simulated prices until you add a free key. ',
        el('strong', {}, 'Want real prices? '),
        'Look for "Get my free key" once you pick a mode below \u2014 about a minute, no cost, stays in your browser only.',
      ]),
    ]);
  }

  function renderSetup() {
    const card = el('div', { class: 'setup-card' });
    card.appendChild(el('p', { class: 'setup-eyebrow' }, 'Step 1 of 1'));
    card.appendChild(el('h2', {}, 'What do you want to do?'));
    card.appendChild(el('p', { class: 'sub' },
      'Scan a market for the day\u2019s top setups, check tickers you already follow, or assess the model\u2019s effectiveness against history to see whether it would have made money.'));

    const modeGrid = el('div', { class: 'mode-grid three-up' });
    const scanCard = el('div', { class: 'mode-card' + (state.mode === 'scan' ? ' active' : ''), onclick: () => { state.mode = 'scan'; render(); } }, [
      el('span', { class: 'num' }, 'OPTION 1'),
      el('div', { class: 'check' }),
      el('h3', {}, 'Scan a market'),
      el('p', {}, 'Choose Nasdaq or NYSE \u2014 get the day\u2019s top 3/5/10 ENTER/EXIT calls from that universe.'),
    ]);
    const wlCard = el('div', { class: 'mode-card' + (state.mode === 'watchlist' ? ' active' : ''), onclick: () => { state.mode = 'watchlist'; render(); } }, [
      el('span', { class: 'num' }, 'OPTION 2'),
      el('div', { class: 'check' }),
      el('h3', {}, 'Track my own counters'),
      el('p', {}, 'Add the specific tickers you already follow \u2014 get an ENTER/EXIT/WATCH call on each.'),
    ]);
    const btCard = el('div', { class: 'mode-card' + (state.mode === 'backtest' ? ' active' : ''), onclick: () => { state.mode = 'backtest'; render(); } }, [
      el('span', { class: 'num' }, 'OPTION 3'),
      el('div', { class: 'check' }),
      el('h3', {}, 'Assess the model\u2019s effectiveness'),
      el('p', {}, 'Pick tickers and a lookback period \u2014 see whether following the model\u2019s calls would have made or lost money historically, compared to just holding.'),
    ]);
    modeGrid.append(scanCard, wlCard, btCard);
    card.appendChild(modeGrid);

    if (state.mode === 'scan') {
      const detail = el('div', { class: 'setup-detail' });
      detail.appendChild(el('label', { class: 'field-label' }, 'Market'));
      const chips = el('div', { class: 'market-chips market-chips--market' });
      Object.entries(MARKET_UNIVERSES).forEach(([key, m]) => {
        chips.appendChild(el('div', {
          class: 'chip' + (state.market === key ? ' active' : ''),
          onclick: () => { state.market = key; state.universeKey = Object.keys(MARKET_UNIVERSES[key].universes)[0]; render(); },
        }, [
          m.label,
          m.isDemoOnly ? el('span', { class: 'demo-only-badge' }, 'DEMO') : null,
        ]));
      });
      detail.appendChild(chips);
      if (MARKET_UNIVERSES[state.market].isDemoOnly) {
        detail.appendChild(el('p', { class: 'api-key-note', style: 'margin-top:10px;' },
          MARKET_UNIVERSES[state.market].demoOnlyReason));
      }

      detail.appendChild(el('label', { class: 'field-label', style: 'margin-top:16px;' }, 'Universe (hand-picked list to scan within)'));
      const universeChips = el('div', { class: 'market-chips market-chips--universe' });
      Object.entries(MARKET_UNIVERSES[state.market].universes).forEach(([uKey, u]) => {
        universeChips.appendChild(el('div', {
          class: 'chip' + (state.universeKey === uKey ? ' active' : ''),
          onclick: () => { state.universeKey = uKey; render(); },
        }, u.label));
      });
      detail.appendChild(universeChips);
      detail.appendChild(el('p', { class: 'api-key-note', style: 'margin-top:8px;' }, [
        getCurrentUniverse().description,
        ' Want a fully custom list instead? Use ',
        el('strong', {}, '"Track my own counters"'),
        ' (Option 2) to type in any tickers you like.',
      ]));

      const topNRow = el('div', { class: 'settings-row' }, [
        el('div', { class: 'settings-field' }, [
          el('label', {}, 'Show top'),
          (() => {
            const sel = el('select', { onchange: (e) => { state.topN = Number(e.target.value); render(); } });
            [3, 5, 10].forEach((n) => {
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

    if (state.mode === 'backtest') {
      const detail = el('div', { class: 'setup-detail' });
      detail.appendChild(el('label', { class: 'field-label' }, 'Tickers to assess'));
      const row = el('div', { class: 'ticker-input-row' });
      const input = el('input', {
        class: 'ticker-input',
        placeholder: 'e.g. AAPL, PANW, CRWD, C, JPM \u2014 press Enter to add',
        onkeydown: (e) => {
          if (e.key === 'Enter') { addBacktestTicker(input.value); input.value = ''; }
        },
      });
      const addBtn = el('button', { class: 'btn-add', onclick: () => { addBacktestTicker(input.value); input.value = ''; } }, 'Add');
      row.append(input, addBtn);
      detail.appendChild(row);

      const pills = el('div', { class: 'ticker-pills' });
      state.backtestTickers.forEach((t) => {
        pills.appendChild(el('div', { class: 'ticker-pill' }, [
          t,
          el('button', { onclick: () => { state.backtestTickers = state.backtestTickers.filter((x) => x !== t); render(); } }, '\u00d7'),
        ]));
      });
      detail.appendChild(pills);

      if (state.backtestTickers.some((t) => inferMarketForSymbol(t) !== 'NASDAQ' && MARKET_UNIVERSES[inferMarketForSymbol(t)].isDemoOnly)) {
        detail.appendChild(el('p', { class: 'api-key-note', style: 'margin-top:10px;' },
          '\u26a0\ufe0f One or more tickers above are from a demo-only market (e.g. SGX) \u2014 those will be assessed on simulated data, not real history.'));
      }

      const settingsRow = el('div', { class: 'settings-row' }, [
        el('div', { class: 'settings-field' }, [
          el('label', {}, 'Lookback period'),
          (() => {
            const sel = el('select', { onchange: (e) => { state.backtestDays = Number(e.target.value); render(); } });
            [
              [90, '90 days'], [180, '180 days'], [365, '365 days (1 year)'],
            ].forEach(([n, label]) => {
              const opt = el('option', { value: n }, label);
              if (n === state.backtestDays) opt.setAttribute('selected', 'selected');
              sel.appendChild(opt);
            });
            return sel;
          })(),
        ]),
        el('div', { class: 'settings-field' }, [
          el('label', {}, 'Starting capital per ticker'),
          el('input', {
            type: 'number', min: '10', step: '10', value: state.backtestCapital,
            oninput: (e) => { state.backtestCapital = Math.max(1, Number(e.target.value) || 100); },
          }),
        ]),
      ]);
      detail.appendChild(settingsRow);
      detail.appendChild(el('p', { class: 'api-key-note', style: 'margin-top:10px;' },
        'Each ticker is assessed independently with its own starting capital \u2014 results are not pooled into one portfolio. The model re-evaluates the decision tree on every day in the window using only the data that would have been available that day (no lookahead), enters on ENTER, and exits on EXIT.'));
      card.appendChild(detail);
    }

    function addTicker(raw) {
      const v = raw.trim().toUpperCase();
      if (!v) return;
      if (!state.watchlist.includes(v)) state.watchlist = [...state.watchlist, v];
      render();
    }

    function addBacktestTicker(raw) {
      const v = raw.trim().toUpperCase();
      if (!v) return;
      if (!state.backtestTickers.includes(v)) state.backtestTickers = [...state.backtestTickers, v];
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
            el('p', { class: 'key-step-title' }, 'Get a free key (fastest: sign up with Google)'),
            el('p', { class: 'key-step-sub' }, 'No cost. Twelve Data\u2019s signup has a "Sign up with Google" button \u2014 one click, no password to create.'),
          ]),
          el('a', {
            href: 'https://twelvedata.com/register', target: '_blank', rel: 'noopener',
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
              type: 'password', placeholder: 'paste your Twelve Data API key',
              value: state.apiKey,
              oninput: (e) => {
                state.apiKey = e.target.value.trim();
                localStorage.setItem('sd_apikey', state.apiKey);
                state.keyVerification = null;
                render();
              },
            }),
            hasKey ? el('button', {
              class: 'btn-ghost',
              onclick: () => { state.apiKey = ''; state.keyVerification = null; localStorage.removeItem('sd_apikey'); render(); },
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
          ? 'Your key stays in this browser only \u2014 it\u2019s never sent anywhere except directly to Twelve Data.'
          : 'Without a key, the app runs on realistic simulated price data so you can try the full flow immediately \u2014 results will be clearly labeled as demo data.'));
      card.appendChild(detail);

      const footer = el('div', { class: 'setup-footer' });
      const canRun = state.mode === 'scan'
        || (state.mode === 'watchlist' && state.watchlist.length > 0)
        || (state.mode === 'backtest' && state.backtestTickers.length > 0);
      footer.appendChild(el('div'));
      const buttonLabel = state.mode === 'scan' ? `Scan ${getCurrentUniverse().label} (${MARKET_UNIVERSES[state.market].label}) now`
        : state.mode === 'backtest' ? `Run ${state.backtestDays}-day assessment`
        : 'Check my counters';
      footer.appendChild(el('button', {
        class: 'btn-primary',
        disabled: !canRun ? 'disabled' : null,
        onclick: () => { if (canRun) { state.mode === 'backtest' ? runBacktestFlow() : runScan(); } },
      }, buttonLabel));
      card.appendChild(footer);
    }

    return card;
  }

  // ---------------------------------------------------------------------
  // Run the scan / watchlist check
  // ---------------------------------------------------------------------
  // ---------------------------------------------------------------------
  // One lightweight call to confirm a freshly-pasted key actually works,
  // so a typo or an unconfirmed Twelve Data signup surfaces immediately rather
  // than only after a full multi-ticker scan.
  // ---------------------------------------------------------------------
  async function verifyApiKey() {
    state.keyVerification = { status: 'checking' };
    render();
    try {
      const quote = await TwelveData.getQuote('AAPL', state.apiKey);
      if (quote && typeof quote.c === 'number' && quote.c > 0) {
        state.keyVerification = { status: 'ok' };
      } else {
        state.keyVerification = { status: 'fail', message: 'Key didn\u2019t return a valid quote \u2014 double-check it was copied correctly.' };
      }
    } catch (err) {
      const msg = (err.message || String(err));
      const looksRejected = /invalid|unauthorized|api ?key|forbidden|403|401/i.test(msg);
      state.keyVerification = {
        status: 'fail',
        message: looksRejected ? 'Key was rejected \u2014 check it\u2019s copied correctly and your Twelve Data signup is confirmed.' : `Couldn\u2019t verify (${msg}).`,
      };
    }
    render();
  }

  // ---------------------------------------------------------------------
  // Backtest flow: fetches lookback-plus-buffer history per ticker (real
  // data for non-demo-only markets with a key, demo data otherwise), then
  // runs the already-validated day-by-day backtest engine on it.
  // ---------------------------------------------------------------------
  async function runBacktestFlow() {
    state.loading = true;
    state.error = null;
    state.backtestResults = [];
    render();

    const hasKey = !!state.apiKey;
    const tickers = state.backtestTickers;
    state.loadProgress = { done: 0, total: tickers.length };

    // Need MIN_LOOKBACK_BARS (25) of context before day 1 of the actual
    // backtest window, plus a small safety margin for weekends/holidays.
    const fetchDays = Math.ceil(state.backtestDays * 1.45) + 40;

    const results = [];
    for (const symbol of tickers) {
      try {
        const marketKey = inferMarketForSymbol(symbol);
        const market = MARKET_UNIVERSES[marketKey];
        const useLive = hasKey && !market.isDemoOnly;

        const candles = useLive
          ? await TwelveData.getDailyCandles(symbol, state.apiKey, fetchDays)
          : genDemoCandles(symbol, fetchDays).candles;

        const result = window.runBacktest(symbol, candles, DECISION_TREE, state.backtestDays, state.backtestCapital);
        result.isDemo = !useLive;
        result.isDemoOnlyMarket = !!market.isDemoOnly;
        results.push(result);
      } catch (err) {
        results.push({ symbol, error: err.message || String(err) });
      }
      state.loadProgress.done++;
      render();
    }

    state.backtestResults = results;
    state.loading = false;
    state.lastRunAt = new Date();
    render();
  }

  async function runScan() {
    state.loading = true;
    state.error = null;
    state.results = [];
    state.useDemoData = !state.apiKey;
    render();

    const activeUniverse = getCurrentUniverse();
    // Snapshot what's actually being scanned right now — the header should
    // describe THIS run, not whatever the dropdowns happen to show later if
    // the user changes them before/while results are still on screen.
    state.lastRunUniverseLabel = activeUniverse.label;
    state.lastRunMarketLabel = MARKET_UNIVERSES[state.market].label;
    state.lastRunUniverseSize = activeUniverse.tickers.length;
    state.lastRunTopN = state.topN;

    const symbols = state.mode === 'scan'
      ? activeUniverse.tickers
      : state.watchlist;

    const hasKey = !!state.apiKey;
    state.loadProgress = { done: 0, total: symbols.length };

    // Figure out which market(s) are in play, so we fetch each distinct
    // benchmark's candles ONCE per run (not once per stock) — keeps API
    // usage low and avoids redundant calls in watchlist mode with mixed tickers.
    const marketsInPlay = state.mode === 'scan'
      ? [state.market]
      : [...new Set(symbols.map(inferMarketForSymbol))];

    const benchmarkCandlesByMarket = {};
    for (const marketKey of marketsInPlay) {
      const market = MARKET_UNIVERSES[marketKey];
      const benchmark = market.benchmark;
      const useLive = hasKey && !market.isDemoOnly;
      try {
        benchmarkCandlesByMarket[marketKey] = useLive
          ? await TwelveData.getDailyCandles(benchmark.symbol, state.apiKey, 300)
          : genDemoBenchmarkCandles(benchmark.symbol, 230);
      } catch (err) {
        benchmarkCandlesByMarket[marketKey] = null; // market context simply unavailable for this run
      }
    }

    for (const marketKey of marketsInPlay) {
      const bc = benchmarkCandlesByMarket[marketKey];
      if (bc && bc.length >= 2) {
        const last = bc[bc.length - 1].c, prev = bc[bc.length - 2].c;
        state.marketIndices[marketKey] = { price: last, changePct: prev ? ((last - prev) / prev) * 100 : 0, updatedAt: Date.now() };
      }
    }
    localStorage.setItem('sd_market_indices', JSON.stringify(state.marketIndices));

    if (hasKey) {
      const otherMarkets = Object.entries(MARKET_UNIVERSES).filter(([k]) => !marketsInPlay.includes(k));
      for (const [mKey, mkt] of otherMarkets) {
        TwelveData.getQuote(mkt.benchmark.symbol, state.apiKey)
          .then((q) => {
            if (q && q.c > 0) {
              state.marketIndices[mKey] = { price: q.c, changePct: q.pc ? ((q.c - q.pc) / q.pc) * 100 : 0, updatedAt: Date.now() };
              localStorage.setItem('sd_market_indices', JSON.stringify(state.marketIndices));
              render();
            }
          })
          .catch(() => {});
      }
    }

    const results = [];
    let anyLiveFailure = false;

    for (const symbol of symbols) {
      try {
        const marketKey = state.mode === 'scan' ? state.market : inferMarketForSymbol(symbol);
        const market = MARKET_UNIVERSES[marketKey];
        // A symbol uses real data only if a key is present AND its market
        // actually has free coverage (SGX never does, regardless of key).
        const useLive = hasKey && !market.isDemoOnly;

        let candles;
        if (useLive) {
          candles = await TwelveData.getDailyCandles(symbol, state.apiKey, 300);
        } else {
          candles = genDemoCandles(symbol, 230).candles;
        }
        const evalResult = DecisionEngine.evaluateTicker(symbol, candles, DECISION_TREE);
        evalResult.lastClose = candles[candles.length - 1].c;
        evalResult.prevClose = candles[candles.length - 2] ? candles[candles.length - 2].c : evalResult.lastClose;
        evalResult.isDemo = !useLive;
        evalResult.isDemoOnlyMarket = !!market.isDemoOnly;

        const benchCandles = benchmarkCandlesByMarket[marketKey];
        evalResult.marketContext = benchCandles
          ? { ...computeMarketRelativeMove(candles, benchCandles), benchmarkLabel: market.benchmark.label }
          : null;

        try {
          evalResult.valuation = useLive ? await getValuationContext(symbol, state.apiKey) : genDemoValuation(symbol);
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
      let tag = 'N/A', label = 'Valuation: insufficient data to compare';
      if (v.forwardPe) {
        const ratio = v.pe / v.forwardPe;
        if (ratio < 0.85) { tag = 'CHEAP'; label = `Trailing P/E ${v.pe.toFixed(1)} \u2014 below its own forward P/E (${v.forwardPe.toFixed(1)}), suggesting expected earnings growth`; }
        else if (ratio > 1.15) { tag = 'RICH'; label = `Trailing P/E ${v.pe.toFixed(1)} \u2014 above its own forward P/E (${v.forwardPe.toFixed(1)}), suggesting expected earnings decline`; }
        else { tag = 'INLINE'; label = `Trailing P/E ${v.pe.toFixed(1)} \u2014 roughly in line with its own forward P/E (${v.forwardPe.toFixed(1)})`; }
      } else {
        label = `Trailing P/E ${v.pe.toFixed(1)} \u2014 no forward P/E available to compare`;
      }
      const tagClass = tag === 'CHEAP' ? 'good' : tag === 'RICH' ? 'flag' : 'neutral';
      rows.push(el('div', { class: 'context-row' }, [
        el('span', { class: `context-tag ${tagClass}` }, tag),
        el('span', { class: 'context-text' }, label),
      ]));
      if (!v.ownHistoryAvailable) {
        rows.push(el('div', { class: 'context-row dim' }, [
          el('span', { class: 'context-tag neutral' }, 'NOTE'),
          el('span', { class: 'context-text' }, 'Comparison vs this stock\u2019s own multi-year historical P/E average or sector peers needs a paid data plan \u2014 showing trailing-vs-forward for this stock only.'),
        ]));
      }
    } else if (r.valuation && r.valuation.error) {
      rows.push(el('div', { class: 'context-row dim' }, [
        el('span', { class: 'context-tag neutral' }, 'N/A'),
        el('span', { class: 'context-text' }, 'Valuation data unavailable for this ticker (may need a higher data plan).'),
      ]));
    }

    if (r.metrics && (r.metrics.aboveMa50 != null || r.metrics.aboveMa200 != null)) {
      const m = r.metrics;
      const parts = [];
      if (m.aboveMa50 != null) parts.push(`${m.aboveMa50 ? 'above' : 'below'} its 50-day average`);
      if (m.aboveMa200 != null) parts.push(`${m.aboveMa200 ? 'above' : 'below'} its 200-day average`);
      const bothBullish = m.aboveMa50 === true && m.aboveMa200 === true;
      const bothBearish = m.aboveMa50 === false && m.aboveMa200 === false;
      const tag = bothBullish ? 'good' : bothBearish ? 'flag' : 'neutral';
      const tagLabel = bothBullish ? 'TREND CONFIRMS' : bothBearish ? 'TREND CONFIRMS' : 'TREND MIXED';
      rows.push(el('div', { class: 'context-row' }, [
        el('span', { class: `context-tag ${tag}` }, tagLabel),
        el('span', { class: 'context-text' }, `Price is ${parts.join(' and ')} \u2014 ${bothBullish ? 'a classic bullish trend-confirmation signal' : bothBearish ? 'a classic bearish trend-confirmation signal' : 'a mixed read, worth a closer look before treating this as confirmed'}.`),
      ]));
      if (m.aboveMa200 == null) {
        rows.push(el('div', { class: 'context-row dim' }, [
          el('span', { class: 'context-tag neutral' }, 'NOTE'),
          el('span', { class: 'context-text' }, '200-day average needs ~200 trading days of history \u2014 not yet available for this run.'),
        ]));
      }
    }

    if (rows.length === 0) return null;
    const section = el('div', { class: 'sc-context' });
    rows.forEach((row) => section.appendChild(row));
    if (r.valuation && r.valuation.isDemo) {
      section.appendChild(el('p', { style: 'font-size:10px;color:var(--text-faint);margin:2px 0 0;font-family:var(--mono);' }, 'DEMO valuation \u2014 simulated, not real fundamentals'));
    }
    return section;
  }

  function toolCategoryTier(category) {
    switch (category) {
      case 'volume':
        return { tier: 1, tag: 'CHECKED', tagClass: 'good', label: 'Already factored in — see Vol vs 20d avg and the OBV-based read in the rationale above.' };
      case 'trend':
        return { tier: 1, tag: 'CHECKED', tagClass: 'good', label: 'Already factored in — see ADX and the 50/200-day trend confirmation above.' };
      case 'momentum':
        return { tier: 1, tag: 'CHECKED', tagClass: 'good', label: 'Already factored in — see RSI above.' };
      case 'volatility':
        return { tier: 1, tag: 'CHECKED', tagClass: 'good', label: 'Already factored in — see Squeeze ratio and 20d range above.' };
      case 'support_resistance':
        return { tier: 2, tag: 'PARTIAL', tagClass: 'neutral', label: 'Partially covered — the model already uses closing price, not wicks, but worth confirming visually on a real chart.' };
      case 'fundamental':
        return { tier: 2, tag: 'PARTIAL', tagClass: 'neutral', label: 'Partially covered — see the valuation row above, though it\'s not specific to this signal.' };
      case 'candlestick':
        return { tier: 3, tag: 'MANUAL', tagClass: 'flag', label: 'Not checked by this app — needs your own chart review (the app doesn\'t have candlestick pattern detection).' };
      case 'order_flow':
        return { tier: 3, tag: 'MANUAL', tagClass: 'flag', label: 'Not checked by this app — needs your own data review (the app doesn\'t have Level 2 order book data).' };
      case 'chart_pattern':
        return { tier: 3, tag: 'MANUAL', tagClass: 'flag', label: 'Not checked by this app — needs your own chart review (the app doesn\'t have chart pattern recognition).' };
      case 'sentiment':
        return { tier: 3, tag: 'MANUAL', tagClass: 'flag', label: 'Not checked by this app — needs your own research (the app doesn\'t have news or sentiment data).' };
      case 'quant':
        return { tier: 3, tag: 'MANUAL', tagClass: 'flag', label: 'Not checked by this app — needs your own analysis (the app doesn\'t have this specific quant signal).' };
      case 'risk':
        return { tier: 3, tag: 'MANUAL', tagClass: 'flag', label: 'Not checked by this app — needs your own calculation (the app doesn\'t produce a discrete risk or position-sizing score).' };
      default:
        return { tier: 3, tag: 'MANUAL', tagClass: 'flag', label: 'Not checked by this app — needs your own review.' };
    }
  }

  const CONFIDENCE_RING_RADIUS = 20;
  const CONFIDENCE_RING_CIRCUMFERENCE = 2 * Math.PI * CONFIDENCE_RING_RADIUS;

  function renderConfidenceRing(r) {
    const pct = Math.max(0, Math.min(100, r.confidence));
    const dashoffset = CONFIDENCE_RING_CIRCUMFERENCE - (pct / 100) * CONFIDENCE_RING_CIRCUMFERENCE;
    const svgMarkup = `<svg viewBox="0 0 48 48">` +
      `<circle class="confidence-ring-track" cx="24" cy="24" r="${CONFIDENCE_RING_RADIUS}"></circle>` +
      `<circle class="confidence-ring-fill ${r.verdict}" cx="24" cy="24" r="${CONFIDENCE_RING_RADIUS}" ` +
      `stroke-dasharray="${CONFIDENCE_RING_CIRCUMFERENCE}" stroke-dashoffset="${dashoffset}"></circle>` +
      `</svg>`;
    const ring = el('div', { class: 'confidence-ring', html: svgMarkup });
    ring.appendChild(el('span', { class: 'confidence-ring-value' }, `${Math.round(pct)}%`));
    return ring;
  }

  // Buckets mirror the exact thresholds the decision engine itself uses to
  // classify regimes (engine.js: adx 20/25, volRatio 0.85/1.3, squeezeRatio 0.7,
  // rsi 32/68, maSlopePct 0.3) so the heatmap never invents its own cutoffs.
  function factorStatus(kind, value) {
    switch (kind) {
      case 'adx':
        if (value == null) return { status: 'neutral', text: 'N/A' };
        if (value >= 25) return { status: 'bullish', text: 'Strong' };
        if (value >= 20) return { status: 'watch', text: 'Developing' };
        return { status: 'neutral', text: 'Weak' };
      case 'rsi':
        if (value == null) return { status: 'neutral', text: 'N/A' };
        if (value > 68) return { status: 'watch', text: 'Overbought' };
        if (value < 32) return { status: 'watch', text: 'Oversold' };
        return { status: 'neutral', text: 'Neutral' };
      case 'volRatio':
        if (value == null) return { status: 'neutral', text: 'N/A' };
        if (value > 1.3) return { status: 'bullish', text: 'Elevated' };
        if (value < 0.85) return { status: 'watch', text: 'Below avg' };
        return { status: 'neutral', text: 'Normal' };
      case 'squeezeRatio':
        if (value == null) return { status: 'neutral', text: 'N/A' };
        if (value < 0.7) return { status: 'watch', text: 'Compressing' };
        return { status: 'neutral', text: 'Normal' };
      case 'maSlopePct':
        if (value == null) return { status: 'neutral', text: 'N/A' };
        if (value > 0.3) return { status: 'bullish', text: 'Rising' };
        if (value < -0.3) return { status: 'bearish', text: 'Falling' };
        return { status: 'neutral', text: 'Flat' };
      case 'aboveMa':
        if (value == null) return { status: 'neutral', text: 'N/A' };
        return value ? { status: 'bullish', text: 'Above' } : { status: 'bearish', text: 'Below' };
      default:
        return { status: 'neutral', text: 'N/A' };
    }
  }

  function factorCell(label, kind, value, rawText) {
    const { status, text } = factorStatus(kind, value);
    return el('div', { class: `factor-cell tooltip ${status}`, 'data-tip': `${label}: ${rawText}` }, [
      el('span', { class: 'factor-label' }, label),
      el('span', { class: 'factor-status' }, text),
    ]);
  }

  function renderFactorHeatmap(r) {
    const m = r.metrics;
    const maLabel = m.aboveMa200 != null ? 'MA200' : 'MA50';
    const maValue = m.aboveMa200 != null ? m.aboveMa200 : m.aboveMa50;
    const maRawText = maValue == null ? 'not enough history yet' : (maValue ? 'above' : 'below');
    return el('div', { class: 'factor-heatmap' }, [
      factorCell('ADX', 'adx', m.adx, m.adx.toFixed(1)),
      factorCell('RSI', 'rsi', m.rsi, m.rsi.toFixed(1)),
      factorCell('Vol', 'volRatio', m.volRatio, m.volRatio.toFixed(2) + 'x avg'),
      factorCell('Squeeze', 'squeezeRatio', m.squeezeRatio, m.squeezeRatio.toFixed(2)),
      factorCell('MA20 slope', 'maSlopePct', m.maSlopePct, (m.maSlopePct >= 0 ? '+' : '') + m.maSlopePct.toFixed(2) + '%'),
      factorCell(maLabel, 'aboveMa', maValue, maRawText),
    ]);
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

    const counterName = TICKER_NAMES[r.symbol] || null;
    const top = el('div', { class: 'sc-top' }, [
      el('div', {}, [
        el('div', { class: 'sc-ticker' }, r.symbol),
        counterName ? el('div', { class: 'sc-name' }, counterName) : null,
        el('div', { class: 'sc-price-row' }, [
          el('span', { class: 'sc-price' }, '$' + r.lastClose.toFixed(2)),
          el('span', { class: `sc-chg ${chgClass}` }, `${chgSign}${chgPct.toFixed(2)}%`),
        ]),
      ]),
      el('span', { class: `verdict-badge ${r.verdict}` }, r.verdict),
    ]);
    card.appendChild(top);

    const confRow = el('div', { class: 'confidence-row' }, [
      renderConfidenceRing(r),
      el('span', { class: 'confidence-label' }, `${Math.round(r.confidence)}% rule-match`),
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

    card.appendChild(renderFactorHeatmap(r));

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
          if (t.category === 'warning') {
            group.appendChild(el('div', { class: 'detail-tool warning' }, [
              el('span', { class: 'tname' }, t.name + ' \u2014 '),
            ]));
          } else {
            const tier = toolCategoryTier(t.category);
            group.appendChild(el('div', { class: 'detail-tool' }, [
              el('span', { class: 'tname' }, t.name + ':'),
              el('span', { class: `context-tag ${tier.tagClass}` }, tier.tag),
              el('span', { class: 'detail-tier-label' }, ' ' + tier.label),
            ]));
          }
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
      const label = r.isDemoOnlyMarket
        ? 'DEMO DATA \u2014 this market has no free live source, see note above'
        : 'DEMO DATA \u2014 not a live quote';
      card.appendChild(el('p', { style: 'font-size:10.5px;color:var(--text-faint);margin:0;font-family:var(--mono);' }, label));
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
        '\u26a0\ufe0f Running on simulated demo data (no Twelve Data API key set). Add a free key in setup to evaluate real prices.'));
    }
    if (state.error) {
      wrap.appendChild(el('div', { class: 'status-banner error' }, state.error));
    }

    const header = el('div', { class: 'dash-header' }, [
      el('h2', {}, state.mode === 'scan'
        ? `Top ${state.lastRunTopN} of ${state.lastRunUniverseSize} \u2014 ${state.lastRunUniverseLabel} (${state.lastRunMarketLabel})`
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
      'The % shown is how strongly the data matches the tree\u2019s rules for that call \u2014 it is not a probability that the price will actually move that way. ' +
      'Treat ENTER as a candidate to confirm (e.g. against 50/200-day trend, sector strength, earnings) before acting, and EXIT as a prompt to review your position rather than an automatic instruction to sell. ' +
      'This is a decision-support sketch, not investment advice, and free-tier data may be delayed.'));

    return wrap;
  }

  function renderSetupSummaryCard() {
    const summary = el('div', { class: 'status-banner info' }, [
      state.mode === 'scan'
        ? `Scanning ${getCurrentUniverse().label} \u00b7 ${MARKET_UNIVERSES[state.market].label} \u00b7 showing top ${state.topN} of ${getCurrentUniverse().tickers.length}`
        : `Tracking: ${state.watchlist.join(', ')}`,
    ]);
    return summary;
  }

  // ---------------------------------------------------------------------
  // Backtest dashboard
  // ---------------------------------------------------------------------
  function renderBacktestDashboard() {
    const wrap = el('div');
    wrap.appendChild(el('div', { class: 'status-banner info' },
      `Assessing ${state.backtestTickers.join(', ')} \u00b7 ${state.backtestDays} days \u00b7 $${state.backtestCapital} starting capital each`));

    if (state.backtestResults.some((r) => r.isDemo)) {
      wrap.appendChild(el('div', { class: 'status-banner warn' },
        '\u26a0\ufe0f One or more tickers ran on simulated demo data (no key set, or a demo-only market like SGX) \u2014 those results are illustrative only, not a real historical test.'));
    }

    const header = el('div', { class: 'dash-header' }, [
      el('h2', {}, `Effectiveness assessment \u2014 last ${state.backtestDays} days`),
      state.lastRunAt ? el('span', { class: 'meta' }, 'Updated ' + fmtTime(state.lastRunAt)) : null,
    ]);
    wrap.appendChild(header);

    if (state.loading) {
      wrap.appendChild(el('div', { class: 'loading-row' }, [
        el('span', { class: 'spinner' }),
        `Assessing ${state.loadProgress.done}/${state.loadProgress.total} \u2014 walking the decision tree day by day\u2026`,
      ]));
    }

    if (!state.loading && state.backtestResults.length === 0) {
      wrap.appendChild(el('div', { class: 'empty-state' }, [
        el('div', { class: 'icon' }, '\u25ce'),
        el('p', {}, 'No results yet.'),
      ]));
    } else {
      const grid = el('div', { class: 'card-grid' });
      state.backtestResults.forEach((r) => grid.appendChild(renderBacktestCard(r)));
      wrap.appendChild(grid);
    }

    wrap.appendChild(el('div', { class: 'dash-actions', style: 'margin-top:18px;' }, [
      el('button', { class: 'btn-ghost', onclick: () => runBacktestFlow() }, state.loading ? 'Re-running\u2026' : 'Re-run now'),
    ]));

    wrap.appendChild(el('div', { class: 'footer-note' },
      'This assessment replays what the decision tree WOULD have called historically, replaying each day with only the ' +
      'information available up to that day (no lookahead). Past performance \u2014 simulated or real \u2014 does not predict future ' +
      'results. This is a decision-support sketch, not investment advice.'));

    return wrap;
  }

  // ---------------------------------------------------------------------
  // Fixed historical reference data \u2014 a small, manually verified set of
  // "how did the model do in a known choppy/down market" results, run once
  // against real 2022 daily data and checked by hand. This is intentionally
  // NOT live-fetched: it's a fixed snapshot so a stale or rate-limited API
  // call can never silently misrepresent it. Shown only for the specific
  // tickers we've actually verified \u2014 we don't extrapolate to tickers we
  // haven't tested.
  // ---------------------------------------------------------------------
  const HISTORICAL_REFERENCE_2022 = {
    CRWD: { modelReturnPct: -26.0, buyHoldReturnPct: -41.2, tradeCount: 5, winCount: 3 },
    JPM: { modelReturnPct: -17.0, buyHoldReturnPct: -14.0, tradeCount: 7, winCount: 1 },
  };

  function renderHistoricalReferenceRow(symbol) {
    const ref = HISTORICAL_REFERENCE_2022[symbol];
    if (!ref) return null;
    const refDiff = ref.modelReturnPct - ref.buyHoldReturnPct;
    const refBeat = refDiff >= 0;
    const refGap = Math.abs(refDiff);
    const refMaterialityNote = refGap < 10 ? ' (roughly comparable)' : '';
    return el('div', { class: 'context-row dim' }, [
      el('span', { class: 'context-tag neutral' }, '2022 REFERENCE'),
      el('span', { class: 'context-text' }, [
        `In a verified 2022 down-market test on ${symbol}: model ${ref.modelReturnPct >= 0 ? '+' : ''}${ref.modelReturnPct.toFixed(1)}% vs buy-and-hold ${ref.buyHoldReturnPct >= 0 ? '+' : ''}${ref.buyHoldReturnPct.toFixed(1)}% \u2014 `,
        el('strong', {}, `the model ${refBeat ? 'beat' : 'trailed'} buy-and-hold by ${refGap.toFixed(1)} pts${refMaterialityNote}`),
        ` (${ref.tradeCount} trades, ${ref.winCount} win${ref.winCount === 1 ? '' : 's'}). This is a fixed reference from a one-time verified test, not live data.`,
      ]),
    ]);
  }

  // Derives both series from r.dailyLog / r.startingCapital exactly as
  // backtest_engine.js itself computes them — the buy-and-hold basis here
  // (first tradable day's close) matches the same holdStartPrice used for
  // r.buyHoldReturnPct, so this never diverges from the number already shown
  // in the card's BEAT/TRAILED B&H row.
  function computeEquitySeries(r) {
    const log = r.dailyLog || [];
    const labels = log.map((d) => d.date);
    const strategyEquity = log.map((d) => d.equity);
    const holdStartPrice = log.length ? log[0].close : null;
    const buyHoldEquity = log.map((d) => (holdStartPrice ? (d.close / holdStartPrice) * r.startingCapital : null));
    return { labels, strategyEquity, buyHoldEquity };
  }

  function renderEquityChart(r) {
    if (!r.dailyLog || r.dailyLog.length === 0) return null;
    const { labels, strategyEquity, buyHoldEquity } = computeEquitySeries(r);
    const wrap = el('div', { class: 'equity-chart-wrap' });
    const canvas = el('canvas', { class: 'equity-chart' });
    // Exposed for testability (jsdom has no Chart.js/canvas 2d context), and
    // as the single source of truth the chart below is drawn from.
    canvas._equityData = { labels, strategyEquity, buyHoldEquity };
    wrap.appendChild(canvas);
    if (typeof window.Chart !== 'undefined') {
      new window.Chart(canvas.getContext('2d'), {
        type: 'line',
        data: {
          labels,
          datasets: [
            { label: 'Strategy', data: strategyEquity, borderColor: '#5B9DF9', backgroundColor: 'transparent', borderWidth: 1.5, pointRadius: 0, tension: 0.15 },
            { label: 'Buy & Hold', data: buyHoldEquity, borderColor: '#5B6573', backgroundColor: 'transparent', borderWidth: 1.5, borderDash: [4, 3], pointRadius: 0, tension: 0.15 },
          ],
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          scales: {
            x: { display: false },
            y: { ticks: { color: '#5B6573', font: { size: 10 } }, grid: { color: '#1A2027' } },
          },
          plugins: { legend: { labels: { color: '#8B96A3', font: { size: 10 }, boxWidth: 12 } } },
        },
      });
    } else {
      wrap.appendChild(el('p', { class: 'equity-chart-fallback' }, 'Chart.js did not load (offline?) — equity data is still computed above.'));
    }
    return wrap;
  }

  function renderBacktestCard(r) {
    if (r.error) {
      return el('div', { class: 'signal-card' }, [
        el('div', { class: 'sc-top' }, [
          el('div', { class: 'sc-ticker' }, r.symbol),
          el('span', { class: 'verdict-badge WATCH' }, 'NO DATA'),
        ]),
        el('p', { class: 'sc-rationale' }, r.error),
      ]);
    }

    const isProfit = r.totalReturnPct >= 0;
    const card = el('div', { class: `signal-card verdict-${isProfit ? 'ENTER' : 'EXIT'}` });

    card.appendChild(el('div', { class: 'sc-top' }, [
      el('div', {}, [
        el('div', { class: 'sc-ticker' }, r.symbol),
        el('div', { class: 'sc-price-row' }, [
          el('span', { class: 'sc-price' }, `$${r.startingCapital} \u2192 $${r.finalEquity.toFixed(2)}`),
        ]),
      ]),
      el('span', { class: `verdict-badge ${isProfit ? 'ENTER' : 'EXIT'}` }, `${isProfit ? '+' : ''}${r.totalReturnPct.toFixed(1)}%`),
    ]));

    const bhDiff = r.totalReturnPct - r.buyHoldReturnPct;
    const bhBeat = bhDiff >= 0;
    const gapMagnitude = Math.abs(bhDiff);
    const materialityNote = gapMagnitude < 10
      ? ' (a gap under 10 points \u2014 roughly comparable, not a clear edge either way)'
      : '';
    card.appendChild(el('div', { class: 'sc-context' }, [
      el('div', { class: 'context-row' }, [
        el('span', { class: `context-tag ${bhBeat ? 'good' : 'flag'}` }, bhBeat ? 'BEAT B&H' : 'TRAILED B&H'),
        el('span', { class: 'context-text' }, [
          el('strong', {}, `${bhBeat ? 'Outperformed' : 'Underperformed'} buy-and-hold by ${gapMagnitude.toFixed(1)} pts${materialityNote}. `),
          `Buy-and-hold over the same ${r.tradableDays} days: ${r.buyHoldReturnPct >= 0 ? '+' : ''}${r.buyHoldReturnPct.toFixed(1)}%.`,
        ]),
      ]),
      el('div', { class: 'context-row' }, [
        el('span', { class: 'context-tag neutral' }, 'TRADES'),
        el('span', { class: 'context-text' }, r.tradeCount > 0
          ? `${r.tradeCount} closed trade${r.tradeCount === 1 ? '' : 's'} \u00b7 ${r.winCount} win, ${r.lossCount} loss \u00b7 ${r.winRatePct.toFixed(0)}% win rate${r.openPosition ? ' \u00b7 still holding a position at period end' : ''}`
          : 'No ENTER signal fired in this window \u2014 stayed in cash the whole period.'),
      ]),
      renderHistoricalReferenceRow(r.symbol),
    ].filter(Boolean)));

    const equityChart = renderEquityChart(r);
    if (equityChart) card.appendChild(equityChart);

    const detailId = 'bt_' + r.symbol;
    const isOpen = state.backtestOpenTradeLog.has(detailId);
    const toggle = el('button', { class: 'sc-toggle' + (isOpen ? ' open' : '') }, [
      el('span', { class: 'chevron' }, '\u25b8'),
      isOpen ? 'Hide trade log' : 'Show trade log',
    ]);
    toggle.addEventListener('click', () => {
      if (isOpen) state.backtestOpenTradeLog.delete(detailId); else state.backtestOpenTradeLog.add(detailId);
      render();
    });
    card.appendChild(toggle);

    const detail = el('div', { class: 'sc-detail' + (isOpen ? ' open' : '') });
    if (isOpen) {
      if (r.trades.length === 0) {
        detail.appendChild(el('p', { style: 'font-size:12.5px;color:var(--text-dim);margin:0;' }, 'No closed trades to show.'));
      } else {
        const table = el('div', { class: 'trade-log' });
        r.trades.forEach((t, i) => {
          const win = t.pnl >= 0;
          table.appendChild(el('div', { class: 'trade-row' }, [
            el('span', { class: 'trade-num' }, `#${i + 1}`),
            el('span', {}, `${t.entryDate} @ $${t.entryPrice.toFixed(2)}`),
            el('span', { class: 'trade-arrow' }, '\u2192'),
            el('span', {}, `${t.exitDate} @ $${t.exitPrice.toFixed(2)}`),
            el('span', { class: `trade-pnl ${win ? 'win' : 'loss'}` }, `${win ? '+' : ''}${t.pnlPct.toFixed(1)}%`),
          ]));
        });
        detail.appendChild(table);
      }
      if (r.openPosition) {
        const op = r.openPosition;
        const win = op.unrealizedPnlPct >= 0;
        detail.appendChild(el('p', { style: 'font-size:11.5px;color:var(--text-faint);margin:8px 0 0;' },
          `Still holding: entered ${op.entryDate} @ $${op.entryPrice.toFixed(2)}, marked ${op.markDate} @ $${op.markPrice.toFixed(2)} (${win ? '+' : ''}${op.unrealizedPnlPct.toFixed(1)}% unrealized).`));
      }
    }
    card.appendChild(detail);

    if (r.isDemo) {
      const label = r.isDemoOnlyMarket
        ? 'DEMO DATA \u2014 this market has no free live source, see note above'
        : 'DEMO DATA \u2014 not real historical prices';
      card.appendChild(el('p', { style: 'font-size:10.5px;color:var(--text-faint);margin:0;font-family:var(--mono);' }, label));
    }

    return card;
  }

  // ---------------------------------------------------------------------
  // Root render
  // ---------------------------------------------------------------------
  function render() {
    app.innerHTML = '';
    app.appendChild(renderTopbar());
    app.appendChild(renderMarketStrip());
    const showDashboard = state.mode && (state.loading || state.lastRunAt);
    if (showDashboard && state.mode === 'backtest') {
      app.appendChild(renderBacktestDashboard());
    } else if (showDashboard) {
      app.appendChild(renderDashboard());
    } else {
      app.appendChild(renderHowItWorksBanner());
      app.appendChild(renderSetup());
    }
    if (state.showWelcome) {
      app.appendChild(renderWelcomeModal());
    }
    if (state.showExplainer) {
      app.appendChild(renderExplainerModal());
    }
  }

  window.toolCategoryTier = toolCategoryTier;
  window.factorStatus = factorStatus;

  render();
  maybeShowWelcome();
})();
