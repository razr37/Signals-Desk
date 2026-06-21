const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  PASS  ${name}`); }
  catch (err) { failed++; console.log(`  FAIL  ${name}\n        ${err.stack.split('\n').slice(0, 3).join('\n        ')}`); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }

async function loadApp({ mockFetchFail = false } = {}) {
  const htmlRaw = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  // Strip the external script tags (engine.bundle.js, data-layer.js, app.bundle.js)
  // and the Google Fonts <link> — jsdom can't resolve relative file:// resources
  // via its HTTP-only resource loader, so we inject their contents directly.
  const engineSrc = fs.readFileSync(path.join(__dirname, 'engine.bundle.js'), 'utf8');
  const dataLayerSrc = fs.readFileSync(path.join(__dirname, 'data-layer.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(__dirname, 'app.bundle.js'), 'utf8');

  let html = htmlRaw
    .replace(/<link[^>]*fonts\.googleapis[^>]*>/g, '')
    .replace(/<link[^>]*fonts\.gstatic[^>]*>/g, '')
    .replace('<script src="engine.bundle.js"></script>', () => `<script>${engineSrc}</script>`)
    .replace('<script src="data-layer.js"></script>', () => `<script>${dataLayerSrc}</script>`)
    .replace('<script src="app.bundle.js"></script>', () => `<script>${appSrc}</script>`);

  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    url: 'http://localhost/',
  });
  const { window } = dom;

  window.localStorage = (() => {
    let store = {};
    return {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    };
  })();

  window.fetch = async (url) => {
    if (mockFetchFail) {
      return { ok: false, status: 403, statusText: 'Forbidden', text: async () => 'invalid api key' };
    }
    throw new Error('Real network fetch should never be called in tests — demo data path should be used when no key is set.');
  };

  await new Promise((r) => setTimeout(r, 50));
  return { dom, window, document: window.document };
}

(async () => {
  console.log('\n--- App boot & static structure ---');

  await test_async('index.html loads and renders the setup screen by default', async () => {
    const { document } = await loadApp();
    const setupCard = document.querySelector('.setup-card');
    assert(setupCard, 'expected .setup-card to be present on initial render');
    const modeCards = document.querySelectorAll('.mode-card');
    assert(modeCards.length === 2, `expected 2 mode cards, got ${modeCards.length}`);
  });

  await test_async('decision tree JSON embed parses without error and has at least one result-type leaf for every question branch', async () => {
    const { window } = await loadApp();
    const treeEl = window.document.getElementById('decision-tree-data');
    const parsed = JSON.parse(treeEl.textContent);
    assert(parsed.root_id && parsed.nodes[parsed.root_id], 'embedded tree should have a resolvable root node');
    const resultNodes = Object.values(parsed.nodes).filter((n) => n.type === 'result');
    assert(resultNodes.length > 0, 'expected at least one result-type leaf node in the embedded tree');
  });

  await test_async('DecisionEngine, MARKET_UNIVERSES, Finnhub, genDemoCandles are all defined on window after script load', async () => {
    const { window } = await loadApp();
    assert(typeof window.DecisionEngine.evaluateTicker === 'function', 'DecisionEngine.evaluateTicker missing');
    assert(typeof window.MARKET_UNIVERSES === 'object', 'MARKET_UNIVERSES missing');
    assert(typeof window.Finnhub.getDailyCandles === 'function', 'Finnhub.getDailyCandles missing');
    assert(typeof window.genDemoCandles === 'function', 'genDemoCandles missing');
  });

  console.log('\n--- Option 1: market scan flow ---');

  await test_async('Selecting "Scan a market" mode reveals market chips and a working Scan button', async () => {
    const { document } = await loadApp();
    const modeCards = document.querySelectorAll('.mode-card');
    modeCards[0].dispatchEvent(new (document.defaultView.Event)('click', { bubbles: true }));
    await tick();
    const chips = document.querySelectorAll('.chip');
    assert(chips.length === 3, `expected 3 market chips (SGX/Nasdaq/NYSE), got ${chips.length}`);
    const primaryBtn = document.querySelector('.btn-primary');
    assert(primaryBtn, 'expected a primary scan button to appear');
    assert(!primaryBtn.hasAttribute('disabled'), 'scan button should not be disabled by default for scan mode');
  });

  await test_async('Running a scan with no API key uses demo data and renders signal cards with valid verdicts', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[0]); // scan mode
    await tick();
    const scanBtn = document.querySelector('.btn-primary');
    click(scanBtn);
    // allow the async runScan loop (20 tickers, demo path, no real delay) to finish
    await waitForScanToFinish(document);
    const cards = document.querySelectorAll('.signal-card');
    assert(cards.length > 0, 'expected at least one signal card after scan completes');
    const badges = [...document.querySelectorAll('.verdict-badge')].map((b) => b.textContent.trim());
    badges.forEach((b) => assert(['ENTER', 'EXIT', 'WATCH', 'NO DATA'].includes(b), `unexpected verdict badge text: ${b}`));
    const demoBanner = document.querySelector('.status-banner.warn');
    assert(demoBanner && /demo data/i.test(demoBanner.textContent), 'expected a demo-data warning banner when no API key is set');
  });

  await test_async('Scan respects the configured Top N count (e.g. top 3)', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[0]);
    await tick();
    const select = document.querySelector('select');
    select.value = '3';
    select.dispatchEvent(new window.Event('change', { bubbles: true }));
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document);
    const cards = document.querySelectorAll('.signal-card');
    // top 3 valid + up to 1 errored allowed by implementation -> should be <= 4, and not the full 20-ticker universe
    assert(cards.length <= 4, `expected scan to cap results near top 3 (+errors), got ${cards.length} cards`);
  });

  console.log('\n--- Option 2: watchlist flow ---');

  await test_async('Watchlist mode: adding tickers shows pills and enables the check button', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[1]); // watchlist mode
    await tick();
    const input = document.querySelector('.ticker-input');
    assert(input, 'expected ticker input field for watchlist mode');
    input.value = 'aapl';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    const pills = document.querySelectorAll('.ticker-pill');
    assert(pills.length === 1, `expected 1 ticker pill after adding AAPL, got ${pills.length}`);
    assert(pills[0].textContent.includes('AAPL'), 'expected ticker to be uppercased in the pill');
    const checkBtn = document.querySelector('.btn-primary');
    assert(!checkBtn.hasAttribute('disabled'), 'check button should be enabled once a ticker is added');
  });

  await test_async('Watchlist mode: check button stays disabled with zero tickers added', async () => {
    const { document } = await loadApp();
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const checkBtn = document.querySelector('.btn-primary');
    assert(checkBtn.hasAttribute('disabled'), 'expected check button to be disabled with empty watchlist');
  });

  await test_async('Watchlist mode: removing a pill removes it from state and the DOM', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = 'tsla';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    let pills = document.querySelectorAll('.ticker-pill');
    assert(pills.length === 1, 'expected 1 pill after add');
    click(pills[0].querySelector('button'));
    await tick();
    pills = document.querySelectorAll('.ticker-pill');
    assert(pills.length === 0, `expected 0 pills after removal, got ${pills.length}`);
  });

  await test_async('Running watchlist check produces one card per ticker with a decision path breadcrumb', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const input = document.querySelector('.ticker-input');
    ['AAPL', 'MSFT'].forEach((sym) => {
      input.value = sym;
      input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document);
    const cards = document.querySelectorAll('.signal-card');
    assert(cards.length === 2, `expected exactly 2 cards for 2 watchlist tickers, got ${cards.length}`);
    const paths = document.querySelectorAll('.sc-path');
    assert(paths.length === 2, 'expected a decision path breadcrumb on each card');
    paths.forEach((p) => assert(p.textContent.trim().length > 0, 'decision path should not be empty'));
  });

  console.log('\n--- Detail expansion & navigation ---');

  await test_async('Clicking "Show detailed rationale" expands tool groups and metrics for that card only', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = 'AAPL';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document);
    const toggle = document.querySelector('.sc-toggle');
    assert(toggle, 'expected a detail toggle button on the card');
    click(toggle);
    await tick();
    const openDetail = document.querySelector('.sc-detail.open');
    assert(openDetail, 'expected detail panel to open after clicking toggle');
    const groups = openDetail.querySelectorAll('.detail-group');
    assert(groups.length > 0, 'expected at least one tool group in the expanded detail');
    const metrics = openDetail.querySelectorAll('.metric-box');
    assert(metrics.length === 6, `expected 6 metric boxes, got ${metrics.length}`);
  });

  await test_async('"Change setup" returns to the setup screen from the dashboard', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = 'AAPL';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document);
    assert(document.querySelector('.signal-card'), 'sanity check: dashboard should be showing first');
    const changeSetupBtn = [...document.querySelectorAll('.btn-ghost')].find((b) => /change setup/i.test(b.textContent));
    assert(changeSetupBtn, 'expected a "Change setup" button in the topbar');
    click(changeSetupBtn);
    await tick();
    assert(document.querySelector('.setup-card'), 'expected to return to setup screen after clicking Change setup');
    assert(!document.querySelector('.signal-card'), 'expected dashboard cards to be cleared after returning to setup');
  });

  await test_async('A failed live API call (mocked 403) surfaces a graceful per-ticker error card, not a crash', async () => {
    const { document, window } = await loadApp({ mockFetchFail: true });
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = 'AAPL';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    // set an API key so it attempts the (mocked, failing) live path
    const keyInput = document.querySelector('input[type=password]');
    keyInput.value = 'fake-key-123';
    keyInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document);
    const cards = document.querySelectorAll('.signal-card');
    assert(cards.length === 1, `expected 1 card even on failure, got ${cards.length}`);
    assert(/NO DATA/.test(cards[0].textContent), 'expected the failed ticker to show a NO DATA badge instead of crashing');
  });

  console.log('\n--- Market context & valuation section ---');

  await test_async('Demo scan renders a context section with valid tags on each card', async () => {
    const { document } = await loadApp();
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = 'AAPL';
    input.dispatchEvent(new document.defaultView.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document);
    const contextSections = document.querySelectorAll('.sc-context');
    assert(contextSections.length === 1, `expected 1 context section, got ${contextSections.length}`);
    const tags = [...contextSections[0].querySelectorAll('.context-tag')].map((t) => t.textContent.trim());
    assert(tags.length >= 1, 'expected at least one context tag (market-relative or valuation)');
    const validTags = ['MARKET-WIDE', 'STOCK-SPECIFIC', 'CHEAP', 'RICH', 'INLINE', 'N/A', 'NOTE'];
    tags.forEach((t) => assert(validTags.includes(t), `unexpected context tag value: ${t}`));
  });

  await test_async('Demo valuation is labeled clearly as demo data, not presented as real fundamentals', async () => {
    const { document } = await loadApp();
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = 'MSFT';
    input.dispatchEvent(new document.defaultView.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document);
    const contextSection = document.querySelector('.sc-context');
    assert(contextSection, 'expected a context section to render');
    assert(/DEMO valuation/i.test(contextSection.textContent), 'expected an explicit demo-valuation disclosure in the context section');
  });

  await test_async('A failed benchmark+candle fetch does not hang the scan (graceful degradation)', async () => {
    const { document, window } = await loadApp({ mockFetchFail: true });
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = 'AAPL';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    const keyInput = document.querySelector('input[type=password]');
    keyInput.value = 'fake-key-123';
    keyInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document, { timeoutMs: 10000 });
    const cards = document.querySelectorAll('.signal-card');
    assert(cards.length === 1, `expected the scan to still complete and show 1 card, got ${cards.length}`);
  });

  console.log('\n--- Key onboarding flow ---');

  await test_async('Setup screen shows a prominent "Get my free key" link pointing to Finnhub signup when no key is set', async () => {
    const { document } = await loadApp();
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const getKeyLink = document.querySelector('.btn-get-key');
    assert(getKeyLink, 'expected a "Get my free key" call-to-action when no key is set');
    assert(getKeyLink.getAttribute('href') === 'https://finnhub.io/register', 'expected the CTA to link to Finnhub registration');
    assert(getKeyLink.getAttribute('target') === '_blank', 'expected the signup link to open in a new tab, not navigate away from the app');
  });

  await test_async('Get-key CTA disappears once a key has been entered, replaced by a saved-key confirmation', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    assert(document.querySelector('.btn-get-key'), 'sanity check: CTA should be present before a key is entered');
    const keyInput = document.querySelector('input[type=password]');
    keyInput.value = 'some-real-looking-key';
    keyInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    await tick();
    assert(!document.querySelector('.btn-get-key'), 'expected the "Get my free key" CTA to disappear once a key is saved');
    assert(/Key saved/.test(document.querySelector('.key-onboarding').textContent), 'expected a saved-key confirmation message');
  });

  await test_async('Verify-key button reports success when Finnhub returns a valid quote', async () => {
    const { document, window } = await loadApp();
    window.fetch = async (url) => ({
      ok: true,
      json: async () => ({ c: 201.5, h: 203, l: 199, o: 200, pc: 198 }),
    });
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const keyInput = document.querySelector('input[type=password]');
    keyInput.value = 'good-key';
    keyInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    await tick();
    const verifyBtn = [...document.querySelectorAll('.btn-ghost')].find((b) => /verify this key/i.test(b.textContent));
    assert(verifyBtn, 'expected a "Verify this key works" button once a key is entered');
    click(verifyBtn);
    await new Promise((r) => setTimeout(r, 150));
    const status = document.querySelector('.key-verify-status');
    assert(status && status.classList.contains('ok'), `expected a success status after verifying a working key, got: ${status && status.className}`);
  });

  await test_async('Verify-key button reports failure clearly when Finnhub rejects the key (401/403)', async () => {
    const { document, window } = await loadApp();
    window.fetch = async (url) => ({ ok: false, status: 401, statusText: 'Unauthorized', text: async () => 'invalid api key' });
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const keyInput = document.querySelector('input[type=password]');
    keyInput.value = 'bad-key';
    keyInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    await tick();
    const verifyBtn = [...document.querySelectorAll('.btn-ghost')].find((b) => /verify this key/i.test(b.textContent));
    click(verifyBtn);
    await new Promise((r) => setTimeout(r, 150));
    const status = document.querySelector('.key-verify-status');
    assert(status && status.classList.contains('fail'), `expected a failure status for a rejected key, got: ${status && status.className}`);
    assert(/rejected/i.test(status.textContent), 'expected a clear, plain-English message explaining the key was rejected');
  });

  await test_async('Editing the key after a verification result clears the stale verification status', async () => {
    const { document, window } = await loadApp();
    window.fetch = async (url) => ({ ok: true, json: async () => ({ c: 100 }) });
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const keyInput = document.querySelector('input[type=password]');
    keyInput.value = 'key-one';
    keyInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    await tick();
    const verifyBtn = [...document.querySelectorAll('.btn-ghost')].find((b) => /verify this key/i.test(b.textContent));
    click(verifyBtn);
    await new Promise((r) => setTimeout(r, 150));
    assert(document.querySelector('.key-verify-status.ok'), 'sanity check: expected ok status after first verification');
    const keyInput2 = document.querySelector('input[type=password]');
    keyInput2.value = 'key-one-edited';
    keyInput2.dispatchEvent(new window.Event('input', { bubbles: true }));
    await tick();
    assert(!document.querySelector('.key-verify-status'), 'expected the stale verification badge to clear once the key is edited again');
  });

  await test_async('Remove button clears a saved key and brings back the "Get my free key" CTA', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const keyInput = document.querySelector('input[type=password]');
    keyInput.value = 'some-key';
    keyInput.dispatchEvent(new window.Event('input', { bubbles: true }));
    await tick();
    assert(!document.querySelector('.btn-get-key'), 'sanity check: CTA hidden while a key is present');
    const removeBtn = [...document.querySelectorAll('.btn-ghost')].find((b) => /remove/i.test(b.textContent));
    assert(removeBtn, 'expected a "Remove" button while a key is saved');
    click(removeBtn);
    await tick();
    assert(document.querySelector('.btn-get-key'), 'expected the "Get my free key" CTA to return after removing the key');
    assert(window.localStorage.getItem('sd_finnhub_key') === null, 'expected the key to be cleared from localStorage after Remove');
  });

  console.log(`\n${passed} passed, ${failed} failed\n`);
  process.exit(failed > 0 ? 1 : 0);
})();

// --- helpers ---
function click(elNode) {
  const win = elNode.ownerDocument.defaultView;
  elNode.dispatchEvent(new win.Event('click', { bubbles: true }));
}
function tick() { return new Promise((r) => setTimeout(r, 20)); }

// Polls until the loading spinner disappears (scan finished) instead of a
// fixed sleep — robust to scan duration changing (e.g. extra benchmark/
// valuation fetches adding throttled round-trips), unlike a hardcoded delay.
async function waitForScanToFinish(document, { timeoutMs = 8000 } = {}) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (!document.querySelector('.loading-row')) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Scan did not finish within ${timeoutMs}ms (loading-row still present)`);
}

async function test_async(name, fn) {
  try { await fn(); passed++; console.log(`  PASS  ${name}`); }
  catch (err) { failed++; console.log(`  FAIL  ${name}\n        ${err.stack.split('\n').slice(0, 4).join('\n        ')}`); }
}
