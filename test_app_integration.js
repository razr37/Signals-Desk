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
  // Strip the external script tags (engine.bundle.js, backtest_engine.bundle.js,
  // data-layer.js, app.bundle.js) and the Google Fonts <link> — jsdom can't
  // resolve relative file:// resources via its HTTP-only resource loader, so
  // we inject their contents directly.
  const engineSrc = fs.readFileSync(path.join(__dirname, 'engine.bundle.js'), 'utf8');
  const backtestEngineSrc = fs.readFileSync(path.join(__dirname, 'backtest_engine.bundle.js'), 'utf8');
  const dataLayerSrc = fs.readFileSync(path.join(__dirname, 'data-layer.js'), 'utf8');
  const appSrc = fs.readFileSync(path.join(__dirname, 'app.bundle.js'), 'utf8');

  let html = htmlRaw
    .replace(/<link[^>]*fonts\.googleapis[^>]*>/g, '')
    .replace(/<link[^>]*fonts\.gstatic[^>]*>/g, '')
    .replace('<script src="engine.bundle.js"></script>', () => `<script>${engineSrc}</script>`)
    .replace('<script src="backtest_engine.bundle.js"></script>', () => `<script>${backtestEngineSrc}</script>`)
    .replace('<script src="data-layer.js"></script>', () => `<script>${dataLayerSrc}</script>`)
    .replace('<script src="app.bundle.js"></script>', () => `<script>${appSrc}</script>`);

  const dom = new JSDOM(html, {
    runScripts: 'dangerously',
    url: 'http://localhost/',
  });
  const { window } = dom;

  // NOTE: jsdom provides its own native window.localStorage and does not
  // allow it to be overridden by assignment (the assignment silently no-ops
  // rather than throwing) — so we rely on jsdom's real Storage implementation
  // here. Each `new JSDOM(...)` instance gets its own isolated storage, which
  // is exactly the per-test isolation we need, so no mock is necessary.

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
    assert(modeCards.length === 3, `expected 3 mode cards, got ${modeCards.length}`);
  });

  await test_async('decision tree JSON embed parses without error and has at least one result-type leaf for every question branch', async () => {
    const { window } = await loadApp();
    const treeEl = window.document.getElementById('decision-tree-data');
    const parsed = JSON.parse(treeEl.textContent);
    assert(parsed.root_id && parsed.nodes[parsed.root_id], 'embedded tree should have a resolvable root node');
    const resultNodes = Object.values(parsed.nodes).filter((n) => n.type === 'result');
    assert(resultNodes.length > 0, 'expected at least one result-type leaf node in the embedded tree');
  });

  await test_async('DecisionEngine, MARKET_UNIVERSES, TwelveData, genDemoCandles are all defined on window after script load', async () => {
    const { window } = await loadApp();
    assert(typeof window.DecisionEngine.evaluateTicker === 'function', 'DecisionEngine.evaluateTicker missing');
    assert(typeof window.MARKET_UNIVERSES === 'object', 'MARKET_UNIVERSES missing');
    assert(typeof window.TwelveData.getDailyCandles === 'function', 'TwelveData.getDailyCandles missing');
    assert(typeof window.genDemoCandles === 'function', 'genDemoCandles missing');
  });

  console.log('\n--- Option 1: market scan flow ---');

  await test_async('Selecting "Scan a market" mode reveals market chips and a working Scan button', async () => {
    const { document } = await loadApp();
    const modeCards = document.querySelectorAll('.mode-card');
    modeCards[0].dispatchEvent(new (document.defaultView.Event)('click', { bubbles: true }));
    await tick();
    const chips = document.querySelectorAll('.market-chips--market .chip');
    assert(chips.length === 2, `expected 2 market chips (Nasdaq/NYSE), got ${chips.length}`);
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
    const validTags = ['MARKET-WIDE', 'STOCK-SPECIFIC', 'CHEAP', 'RICH', 'INLINE', 'N/A', 'NOTE', 'TREND CONFIRMS', 'TREND MIXED'];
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

  await test_async('Setup screen shows a prominent "Get my free key" link pointing to Twelve Data signup when no key is set', async () => {
    const { document } = await loadApp();
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const getKeyLink = document.querySelector('.btn-get-key');
    assert(getKeyLink, 'expected a "Get my free key" call-to-action when no key is set');
    assert(getKeyLink.getAttribute('href') === 'https://twelvedata.com/register', 'expected the CTA to link to Twelve Data registration');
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

  await test_async('Verify-key button reports success when Twelve Data returns a valid quote', async () => {
    const { document, window } = await loadApp();
    window.fetch = async (url) => ({
      ok: true,
      json: async () => ({ symbol: 'AAPL', close: '201.50000', high: '203.00000', low: '199.00000', open: '200.00000', previous_close: '198.00000' }),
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

  await test_async('Verify-key button reports failure clearly when Twelve Data rejects the key (401/403)', async () => {
    const { document, window } = await loadApp();
    window.fetch = async (url) => ({
      ok: false,
      json: async () => ({ code: 401, message: 'Invalid apikey', status: 'error' }),
    });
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
    window.fetch = async (url) => ({
      ok: true,
      json: async () => ({ symbol: 'AAPL', close: '100.00000', high: '101', low: '99', open: '99.5', previous_close: '99' }),
    });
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
    assert(window.localStorage.getItem('sd_apikey') === null, 'expected the key to be cleared from localStorage after Remove');
  });

  console.log('\n--- First-visit welcome & how-it-works banner ---');

  await test_async('Welcome modal appears on first load (fresh browser, never seen before)', async () => {
    const { document } = await loadApp();
    const overlay = document.querySelector('.welcome-overlay');
    assert(overlay, 'expected the welcome modal to appear on a fresh load with no "seen" flag set');
    assert(/Welcome to Signal Desk/.test(overlay.textContent), 'expected the welcome modal to identify the app by name');
    assert(/free key/i.test(overlay.textContent), 'expected the welcome modal to mention the free key flow');
    assert(/demo|simulated/i.test(overlay.textContent), 'expected the welcome modal to mention demo/simulated data');
  });

  await test_async('Clicking "Got it" dismisses the welcome modal and persists the dismissal in localStorage', async () => {
    const { document, window } = await loadApp();
    assert(document.querySelector('.welcome-overlay'), 'sanity check: modal should be present before dismissal');
    const dismissBtn = document.querySelector('.welcome-dismiss');
    assert(dismissBtn, 'expected a dismiss button on the welcome modal');
    click(dismissBtn);
    await tick();
    assert(!document.querySelector('.welcome-overlay'), 'expected the modal to close after clicking dismiss');
    assert(window.localStorage.getItem('sd_welcome_seen') === '1', 'expected the dismissal to be recorded in localStorage so it does not reappear');
  });

  await test_async('Clicking the overlay background (outside the modal card) also dismisses it', async () => {
    const { document, window } = await loadApp();
    const overlay = document.querySelector('.welcome-overlay');
    overlay.dispatchEvent(new window.Event('click', { bubbles: true }));
    await tick();
    assert(!document.querySelector('.welcome-overlay'), 'expected clicking the overlay backdrop to dismiss the modal');
  });

  await test_async('Clicking inside the modal card itself does NOT dismiss it (only backdrop or explicit dismiss button should)', async () => {
    const { document, window } = await loadApp();
    const modal = document.querySelector('.welcome-modal');
    modal.dispatchEvent(new window.Event('click', { bubbles: true }));
    await tick();
    assert(document.querySelector('.welcome-overlay'), 'expected clicking inside the modal card to leave it open');
  });

  await test_async('The persistent "how it works" banner is shown on the setup screen alongside the modal', async () => {
    const { document } = await loadApp();
    const banner = document.querySelector('.how-it-works-banner');
    assert(banner, 'expected the always-visible how-it-works banner on the setup screen');
    assert(/no setup/i.test(banner.textContent), 'expected the banner to mention working with no setup required');
    assert(/free key/i.test(banner.textContent), 'expected the banner to mention the free key option');
  });

  await test_async('How-it-works banner disappears once a scan/check is running (dashboard view), not cluttering results', async () => {
    const { document, window } = await loadApp();
    click(document.querySelector('.welcome-dismiss')); // clear modal out of the way first
    await tick();
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = 'AAPL';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document);
    assert(!document.querySelector('.how-it-works-banner'), 'expected the setup-screen banner to be absent once results are showing');
  });

  console.log('\n--- Top N selector (3/5/10) ---');

  await test_async('Top N selector offers exactly 3, 5, and 10 (not 4)', async () => {
    const { document } = await loadApp();
    click(document.querySelectorAll('.mode-card')[0]); // scan mode
    await tick();
    const select = document.querySelector('select');
    const values = [...select.querySelectorAll('option')].map((o) => o.value);
    assert(values.length === 3, `expected exactly 3 options, got ${values.length}`);
    assert(values.includes('3') && values.includes('5') && values.includes('10'), `expected options [3,5,10], got [${values.join(',')}]`);
    assert(!values.includes('4'), 'expected 4 to no longer be an option');
  });

  await test_async('Selecting Top 10 and scanning returns up to 10 results (demo mode)', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[0]);
    await tick();
    const select = document.querySelector('select');
    select.value = '10';
    select.dispatchEvent(new window.Event('change', { bubbles: true }));
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document);
    const cards = document.querySelectorAll('.signal-card');
    assert(cards.length <= 11, `expected up to 10 results (+1 possible error card), got ${cards.length}`);
    assert(cards.length > 3, `expected materially more than the old top-3/5 cap when Top 10 is selected, got ${cards.length}`);
  });

  console.log('\n--- Singapore market link ---');

  await test_async('Topbar contains a "Singapore market" link pointing to the SGX companion app, opening in a new tab', async () => {
    const { document } = await loadApp();
    const sgxLink = document.querySelector('.topbar-right a[href="https://signal-desk-sgx.onrender.com"]');
    assert(sgxLink, 'expected a link to the SGX companion app in the topbar');
    assert(sgxLink.getAttribute('target') === '_blank', 'expected target="_blank" on the SGX link');
    assert(sgxLink.getAttribute('rel') === 'noopener', 'expected rel="noopener" on the SGX link');
    assert(/Singapore market/.test(sgxLink.textContent), `expected link text to say "Singapore market", got "${sgxLink.textContent}"`);
    assert(sgxLink.classList.contains('btn-ghost'), 'expected .btn-ghost class on the SGX link');
  });

  console.log('\n--- Backtest mode ---');

  await test_async('Backtest mode: adding tickers shows pills and enables the run button', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[2]); // backtest is the 3rd card
    await tick();
    const input = document.querySelector('.ticker-input');
    assert(input, 'expected a ticker input for backtest mode');
    input.value = 'aapl';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    const pills = document.querySelectorAll('.ticker-pill');
    assert(pills.length === 1 && pills[0].textContent.includes('AAPL'), 'expected an AAPL pill after adding it');
    const runBtn = document.querySelector('.btn-primary');
    assert(!runBtn.hasAttribute('disabled'), 'expected the run button to be enabled once a ticker is added');
  });

  await test_async('Backtest mode: run button stays disabled with zero tickers', async () => {
    const { document } = await loadApp();
    click(document.querySelectorAll('.mode-card')[2]);
    await tick();
    const runBtn = document.querySelector('.btn-primary');
    assert(runBtn.hasAttribute('disabled'), 'expected the run button to be disabled with no tickers added');
  });

  await test_async('Backtest mode: period selector offers 90/180/365 day options', async () => {
    const { document } = await loadApp();
    click(document.querySelectorAll('.mode-card')[2]);
    await tick();
    const select = document.querySelector('select');
    const values = [...select.querySelectorAll('option')].map((o) => o.value);
    assert(values.includes('90') && values.includes('180') && values.includes('365'), `expected [90,180,365], got [${values.join(',')}]`);
  });

  await test_async('Backtest mode: running on demo data (no key) produces a result card with P&L, trades, and buy-and-hold comparison', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[2]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = 'AAPL';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document, { timeoutMs: 10000 });
    const card = document.querySelector('.signal-card');
    assert(card, 'expected a backtest result card');
    assert(/\$100/.test(card.textContent), 'expected the starting capital to appear on the card');
    assert(/BEAT B&H|TRAILED B&H/.test(card.textContent), 'expected a buy-and-hold comparison tag');
    assert(/TRADES/.test(card.textContent), 'expected a trades summary tag');
  });

  await test_async('Backtest mode: "Show trade log" expands a per-trade breakdown when trades exist', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[2]);
    await tick();
    // AAPL's demo personality is deterministic per-symbol; whatever it is,
    // the card should at least render a working toggle without crashing.
    const input = document.querySelector('.ticker-input');
    input.value = 'AAPL';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document, { timeoutMs: 10000 });
    const toggle = document.querySelector('.sc-toggle');
    assert(toggle, 'expected a trade-log toggle on the result card');
    click(toggle);
    await tick();
    assert(document.querySelector('.sc-detail.open'), 'expected the trade log detail to open after clicking toggle');
  });

  await test_async('Backtest mode: multiple tickers each get their own independent result card', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[2]);
    await tick();
    const input = document.querySelector('.ticker-input');
    ['AAPL', 'MSFT', 'TSLA'].forEach((sym) => {
      input.value = sym;
      input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document, { timeoutMs: 15000 });
    const cards = document.querySelectorAll('.signal-card');
    assert(cards.length === 3, `expected 3 independent backtest result cards, got ${cards.length}`);
  });

  await test_async('Backtest mode: "Change setup" clears backtest results and returns to the setup screen', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[2]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = 'AAPL';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document, { timeoutMs: 10000 });
    assert(document.querySelector('.signal-card'), 'sanity check: results should be showing first');
    const changeSetupBtn = [...document.querySelectorAll('.btn-ghost')].find((b) => /change setup/i.test(b.textContent));
    click(changeSetupBtn);
    await tick();
    assert(document.querySelector('.setup-card'), 'expected to return to the setup screen');
    assert(!document.querySelector('.signal-card'), 'expected backtest result cards to be cleared');
  });

  console.log('\n--- Universe picker (curated lists, not full-exchange ranking) ---');

  await test_async('Universe picker shows multiple curated options for Nasdaq, all labeled "Curated"', async () => {
    const { document } = await loadApp();
    click(document.querySelectorAll('.mode-card')[0]);
    await tick();
    const universeChips = [...document.querySelectorAll('.market-chips--universe .chip')];
    assert(universeChips.length >= 2, `expected at least 2 universe options for Nasdaq, got ${universeChips.length}`);
    universeChips.forEach((c) => assert(/curated/i.test(c.textContent), `expected universe chip to say "Curated", got "${c.textContent}"`));
  });

  await test_async('Selecting a different universe changes the description text shown', async () => {
    const { document } = await loadApp();
    click(document.querySelectorAll('.mode-card')[0]);
    await tick();
    const firstDesc = document.querySelector('.setup-detail').textContent;
    const universeChips = [...document.querySelectorAll('.market-chips--universe .chip')];
    const otherChip = universeChips.find((c) => !c.classList.contains('active'));
    assert(otherChip, 'expected a non-active universe chip to switch to');
    click(otherChip);
    await tick();
    const secondDesc = document.querySelector('.setup-detail').textContent;
    assert(firstDesc !== secondDesc, 'expected switching universes to change the displayed description');
  });

  await test_async('Dashboard header explicitly says "Curated" and never implies a full-exchange ranking', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[0]);
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document);
    const header = document.querySelector('.dash-header h2').textContent;
    assert(/curated/i.test(header), `expected dashboard header to say "Curated", got "${header}"`);
    assert(/of \d+/.test(header), `expected header to show "of N" (universe size), got "${header}"`);
  });

  await test_async('Switching markets resets the universe selection to a valid option for the new market', async () => {
    const { document } = await loadApp();
    click(document.querySelectorAll('.mode-card')[0]);
    await tick();
    const marketChips = [...document.querySelectorAll('.market-chips--market .chip')];
    const nyseChip = marketChips.find((c) => /NYSE/i.test(c.textContent));
    click(nyseChip);
    await tick();
    const universeChips = [...document.querySelectorAll('.market-chips--universe .chip')];
    assert(universeChips.length >= 1, 'expected at least one universe option for NYSE');
    assert(universeChips.some((c) => c.classList.contains('active')), 'expected one universe chip to be active after switching markets');
  });

  await test_async('Dashboard header reflects the universe/topN actually used for the run, not a dropdown changed afterward', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[0]);
    await tick();
    const select = document.querySelector('select');
    select.value = '3';
    select.dispatchEvent(new window.Event('change', { bubbles: true }));
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document);
    const headerAfterRun = document.querySelector('.dash-header h2').textContent;
    assert(/Top 3/.test(headerAfterRun), `expected header to reflect Top 3 from the actual run, got "${headerAfterRun}"`);
  });

  console.log('\n--- Valuation field-name fix & moving-average trend confirmation ---');

  await test_async('Demo scan shows real valuation tags (CHEAP/RICH/INLINE), not always N/A (regression test for the peerMedianPE/forwardPe field-name mismatch)', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    // Multiple symbols to ensure at least one lands on a real (non-error) valuation tag,
    // since genDemoValuation distributes cheap/inline/rich across symbols by hash.
    const input = document.querySelector('.ticker-input');
    ['AAPL', 'MSFT', 'TSLA', 'NVDA', 'AMZN'].forEach((sym) => {
      input.value = sym;
      input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document, { timeoutMs: 10000 });
    const valuationTags = [...document.querySelectorAll('.context-tag')].map((t) => t.textContent.trim())
      .filter((t) => ['CHEAP', 'RICH', 'INLINE'].includes(t));
    assert(valuationTags.length > 0, 'expected at least one CHEAP/RICH/INLINE valuation tag across 5 demo tickers \u2014 if this fails, the field-name bug has regressed');
  });

  await test_async('Trend-confirmation row (50-day/200-day MA) appears on result cards', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = 'AAPL';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document);
    const tags = [...document.querySelectorAll('.context-tag')].map((t) => t.textContent.trim());
    assert(tags.some((t) => t === 'TREND CONFIRMS' || t === 'TREND MIXED'), `expected a trend-confirmation tag among: ${tags.join(', ')}`);
    const contextText = document.querySelector('.sc-context').textContent;
    assert(/50-day average/.test(contextText), 'expected the 50-day average to be mentioned in the trend-confirmation row');
  });

  await test_async('Confidence label says "rule-match" not "conviction", to avoid implying a probability of the price outcome', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = 'AAPL';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document);
    const label = document.querySelector('.confidence-label').textContent;
    assert(/rule-match/i.test(label), `expected confidence label to say "rule-match", got "${label}"`);
    assert(!/conviction/i.test(label), `expected confidence label to NOT say "conviction" anymore, got "${label}"`);
  });

  await test_async('Footer note explains the percentage is rule-match strength, not a probability, and that EXIT warrants review rather than automatic selling', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = 'AAPL';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document);
    const footerText = document.querySelector('.footer-note').textContent;
    assert(/not a probability/i.test(footerText), 'expected the footer note to explicitly say the percentage is not a probability');
    assert(/review/i.test(footerText) || /confirm/i.test(footerText), 'expected the footer note to suggest confirmation/review rather than automatic action');
  });

  console.log('\n--- Stale-label regression: dropdowns must re-render immediately ---');

  await test_async('Changing the backtest period dropdown immediately updates the run button label (regression test for a stale "Run 90-day backtest" bug)', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[2]); // backtest mode
    await tick();
    const runBtnBefore = [...document.querySelectorAll('.btn-primary')].find((b) => /assessment/i.test(b.textContent));
    assert(/90-day/.test(runBtnBefore.textContent), `expected default button label to mention 90-day, got "${runBtnBefore.textContent}"`);
    const select = document.querySelector('select');
    select.value = '365';
    select.dispatchEvent(new window.Event('change', { bubbles: true }));
    await tick();
    const runBtnAfter = [...document.querySelectorAll('.btn-primary')].find((b) => /assessment/i.test(b.textContent));
    assert(/365-day/.test(runBtnAfter.textContent), `expected button label to update to 365-day immediately after changing the dropdown, got "${runBtnAfter.textContent}"`);
  });

  await test_async('The period dropdown itself keeps showing the newly selected value after re-render (does not snap back to the old value)', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[2]);
    await tick();
    const select = document.querySelector('select');
    select.value = '180';
    select.dispatchEvent(new window.Event('change', { bubbles: true }));
    await tick();
    const selectAfter = document.querySelector('select');
    assert(selectAfter.value === '180', `expected the dropdown to still show 180 after re-render, got "${selectAfter.value}"`);
  });

  console.log('\n--- Effectiveness assessment: materiality qualifier & 2022 reference ---');

  await test_async('CRWD assessment shows the fixed 2022 reference row, clearly labeled as a fixed historical test', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[2]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = 'CRWD';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    click([...document.querySelectorAll('.btn-primary')].find((b) => /assessment/i.test(b.textContent)));
    await waitForScanToFinish(document);
    const cardText = document.querySelector('.signal-card').textContent;
    assert(/2022 REFERENCE/.test(cardText), 'expected a 2022 reference tag on the CRWD card');
    assert(/not live data/i.test(cardText), 'expected the reference row to clearly disclose it is a fixed, not live, comparison');
    assert(/-26\.0%/.test(cardText) && /-41\.2%/.test(cardText), 'expected the specific verified 2022 CRWD numbers to appear');
  });

  await test_async('JPM assessment shows the fixed 2022 reference row with its own (different) verified numbers', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[2]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = 'JPM';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    click([...document.querySelectorAll('.btn-primary')].find((b) => /assessment/i.test(b.textContent)));
    await waitForScanToFinish(document);
    const cardText = document.querySelector('.signal-card').textContent;
    assert(/2022 REFERENCE/.test(cardText), 'expected a 2022 reference tag on the JPM card');
    assert(/-17\.0%/.test(cardText) && /-14\.0%/.test(cardText), 'expected the specific verified 2022 JPM numbers to appear');
    assert(/roughly comparable/i.test(cardText), 'expected JPM\'s 3pt gap to be flagged as roughly comparable under the materiality threshold');
  });

  await test_async('A ticker with no verified 2022 reference (e.g. AAPL) does not show a fabricated reference row', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[2]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = 'AAPL';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    click([...document.querySelectorAll('.btn-primary')].find((b) => /assessment/i.test(b.textContent)));
    await waitForScanToFinish(document);
    const cardText = document.querySelector('.signal-card').textContent;
    assert(!/2022 REFERENCE/.test(cardText), 'expected no 2022 reference row for a ticker we have not actually verified');
  });

  await test_async('A gap of 10+ points is NOT labeled "roughly comparable" \u2014 the materiality threshold only softens small gaps', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[2]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = 'CRWD';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    click([...document.querySelectorAll('.btn-primary')].find((b) => /assessment/i.test(b.textContent)));
    await waitForScanToFinish(document);
    const cardText = document.querySelector('.signal-card').textContent;
    // CRWD's fixed 2022 reference gap is 15.2 pts (> 10), so it must NOT say "roughly comparable" for that row.
    const referenceSection = cardText.slice(cardText.indexOf('2022 REFERENCE'));
    assert(!/roughly comparable/i.test(referenceSection), 'expected a 15+ point gap to NOT be softened as "roughly comparable"');
  });

  console.log('\n--- Plain-language explainer ---');

  await test_async('Topbar shows a "What does this do?" button that opens the explainer modal', async () => {
    const { document, window } = await loadApp();
    const explainerBtn = [...document.querySelectorAll('.btn-ghost')].find((b) => /what does this do/i.test(b.textContent));
    assert(explainerBtn, 'expected a "What does this do?" button in the topbar');
    click(explainerBtn);
    await tick();
    const modal = document.querySelector('.explainer-modal');
    assert(modal, 'expected the explainer modal to open after clicking the button');
    assert(/ENTER, EXIT, or WATCH/i.test(modal.textContent), 'expected the explainer to cover the three verdict types in plain language');
    assert(/not a crystal ball/i.test(modal.textContent), 'expected the explainer to include the key caveat that this is not a probability/prediction tool');
  });

  await test_async('Explainer modal can be closed via the "Got it" button and via clicking the backdrop', async () => {
    const { document, window } = await loadApp();
    const explainerBtn = [...document.querySelectorAll('.btn-ghost')].find((b) => /what does this do/i.test(b.textContent));
    click(explainerBtn);
    await tick();
    assert(document.querySelector('.explainer-modal'), 'sanity check: modal should be open');
    const dismissBtn = document.querySelector('.explainer-modal .welcome-dismiss');
    click(dismissBtn);
    await tick();
    assert(!document.querySelector('.explainer-modal'), 'expected the explainer modal to close after clicking "Got it"');

    click(explainerBtn);
    await tick();
    const overlay = [...document.querySelectorAll('.welcome-overlay')].find((o) => o.querySelector('.explainer-modal'));
    overlay.dispatchEvent(new window.Event('click', { bubbles: true }));
    await tick();
    assert(!document.querySelector('.explainer-modal'), 'expected clicking the backdrop to also close the explainer modal');
  });

  await test_async('Explainer modal is accessible from the setup screen regardless of which mode is selected', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[2]); // backtest/assessment mode selected
    await tick();
    const explainerBtn = [...document.querySelectorAll('.btn-ghost')].find((b) => /what does this do/i.test(b.textContent));
    assert(explainerBtn, 'expected the explainer button to remain available even after selecting a mode');
    click(explainerBtn);
    await tick();
    assert(document.querySelector('.explainer-modal'), 'expected the explainer modal to open regardless of selected mode');
  });

  console.log('\n--- Tool category tier labels (CHECKED / PARTIAL / MANUAL) ---');

  await test_async('toolCategoryTier maps each of the 13 non-warning categories to the correct tier', async () => {
    const { window } = await loadApp();
    const fn = window.toolCategoryTier;
    assert(typeof fn === 'function', 'expected toolCategoryTier to be exposed on window for testability');
    const tier1 = ['volume', 'trend', 'momentum', 'volatility'];
    const tier2 = ['support_resistance', 'fundamental'];
    const tier3 = ['candlestick', 'order_flow', 'chart_pattern', 'sentiment', 'quant', 'risk'];
    tier1.forEach((c) => { const r = fn(c); assert(r.tier === 1 && r.tag === 'CHECKED', `expected tier 1 for ${c}, got tier ${r.tier}`); });
    tier2.forEach((c) => { const r = fn(c); assert(r.tier === 2 && r.tag === 'PARTIAL', `expected tier 2 for ${c}, got tier ${r.tier}`); });
    tier3.forEach((c) => { const r = fn(c); assert(r.tier === 3 && r.tag === 'MANUAL', `expected tier 3 for ${c}, got tier ${r.tier}`); });
  });

  await test_async('Each tier produces a category-specific label, not a generic one', async () => {
    const { window } = await loadApp();
    const fn = window.toolCategoryTier;
    assert(/Vol vs 20d avg/.test(fn('volume').label), 'volume tier should mention Vol vs 20d avg');
    assert(/ADX/.test(fn('trend').label), 'trend tier should mention ADX');
    assert(/RSI/.test(fn('momentum').label), 'momentum tier should mention RSI');
    assert(/Squeeze ratio/.test(fn('volatility').label), 'volatility tier should mention Squeeze ratio');
    assert(/closing price/.test(fn('support_resistance').label), 'support_resistance should mention closing price');
    assert(/valuation row/.test(fn('fundamental').label), 'fundamental should mention valuation row');
    assert(/candlestick pattern/.test(fn('candlestick').label), 'candlestick should mention pattern detection');
    assert(/Level 2/.test(fn('order_flow').label), 'order_flow should mention Level 2');
    assert(/chart pattern/.test(fn('chart_pattern').label), 'chart_pattern should mention pattern recognition');
    assert(/sentiment/.test(fn('sentiment').label), 'sentiment should mention sentiment data');
    assert(/quant signal/.test(fn('quant').label), 'quant should mention quant signal');
    assert(/risk/.test(fn('risk').label) || /position-sizing/.test(fn('risk').label), 'risk should mention risk/sizing');
  });

  await test_async('Warning category tools are still rendered without a tier label (unchanged behavior)', async () => {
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
    click(toggle);
    await tick();
    const warnings = document.querySelectorAll('.detail-tool.warning');
    warnings.forEach((w) => {
      assert(!w.querySelector('.context-tag'), 'warning tools should not have a tier tag');
    });
  });

  await test_async('Expanded detail panel renders CHECKED, PARTIAL, and MANUAL tier tags on a card whose tree branch includes all three', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const input = document.querySelector('.ticker-input');
    // Use multiple tickers to increase odds of hitting tree branches with diverse categories
    ['AAPL', 'MSFT', 'TSLA', 'NVDA', 'AMZN'].forEach((sym) => {
      input.value = sym;
      input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document, { timeoutMs: 10000 });
    // Expand all cards
    document.querySelectorAll('.sc-toggle').forEach((t) => click(t));
    await tick();
    const allTags = [...document.querySelectorAll('.sc-detail.open .context-tag')].map((t) => t.textContent.trim());
    const hasChecked = allTags.includes('CHECKED');
    const hasManual = allTags.includes('MANUAL');
    assert(hasChecked, `expected at least one CHECKED tag across expanded cards, got: [${[...new Set(allTags)].join(', ')}]`);
    assert(hasManual, `expected at least one MANUAL tag across expanded cards, got: [${[...new Set(allTags)].join(', ')}]`);
  });

  console.log('\n--- SVG confidence ring ---');

  await test_async('Confidence ring renders on a real signal card without crashing, replacing the old progress bar', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = 'AAPL';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document);
    const ring = document.querySelector('.confidence-ring');
    assert(ring, 'expected a .confidence-ring element on the rendered card');
    assert(ring.querySelector('svg'), 'expected the ring to contain an svg element');
    assert(!document.querySelector('.confidence-track'), 'expected the old .confidence-track progress bar to be gone');
    assert(!document.querySelector('.confidence-fill'), 'expected the old .confidence-fill progress bar to be gone');
  });

  await test_async('Confidence ring dashoffset is computed from the real per-card confidence value, not a fabricated constant', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[0]); // scan mode, multiple cards with varying confidence
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document, { timeoutMs: 10000 });
    const cards = [...document.querySelectorAll('.signal-card')];
    assert(cards.length > 1, 'expected multiple demo cards to compare confidence rings across');
    const circumference = 2 * Math.PI * 20;
    let sawVaryingOffset = false;
    let prevOffset = null;
    cards.forEach((card) => {
      const label = card.querySelector('.confidence-label');
      if (!label) return; // error cards have no confidence row
      const pct = parseInt(label.textContent, 10);
      const fillCircle = card.querySelector('.confidence-ring-fill');
      assert(fillCircle, `expected a .confidence-ring-fill circle on card for ${card.querySelector('.sc-ticker').textContent}`);
      const expectedOffset = circumference - (pct / 100) * circumference;
      const actualOffset = parseFloat(fillCircle.getAttribute('stroke-dashoffset'));
      assert(Math.abs(actualOffset - expectedOffset) < 0.01,
        `expected stroke-dashoffset ${expectedOffset} for ${pct}% confidence, got ${actualOffset}`);
      assert(fillCircle.getAttribute('stroke-dasharray') === String(circumference), 'expected stroke-dasharray to equal the ring circumference');
      const verdictClass = card.className.match(/verdict-(ENTER|EXIT|WATCH)/)[1];
      assert(fillCircle.classList.contains(verdictClass), `expected ring fill color class to match card verdict ${verdictClass}`);
      if (prevOffset !== null && actualOffset !== prevOffset) sawVaryingOffset = true;
      prevOffset = actualOffset;
    });
    assert(sawVaryingOffset, 'expected dashoffset to vary across cards with different real confidence values, not be a fixed/fabricated number');
  });

  console.log('\n--- Factor heatmap grid ---');

  await test_async('Factor heatmap renders on a real signal card without crashing, with exactly the six engine-computed metrics', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = 'AAPL';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document);
    const grid = document.querySelector('.factor-heatmap');
    assert(grid, 'expected a .factor-heatmap element on the rendered card');
    const cells = [...grid.querySelectorAll('.factor-cell')];
    assert(cells.length === 6, `expected exactly 6 factor cells, got ${cells.length}`);
    const labels = cells.map((c) => c.querySelector('.factor-label').textContent);
    assert(labels.includes('ADX') && labels.includes('RSI') && labels.includes('Vol') && labels.includes('Squeeze'),
      `expected ADX/RSI/Vol/Squeeze among labels, got: ${labels.join(', ')}`);
    assert(labels.some((l) => l === 'MA200' || l === 'MA50'), `expected an MA200 or MA50 cell, got: ${labels.join(', ')}`);
    assert(labels.some((l) => /slope/i.test(l)), `expected an MA20 slope cell, got: ${labels.join(', ')}`);
  });

  await test_async('Factor heatmap never shows a category the engine does not compute (no sentiment, dark pool, or order flow)', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[0]);
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document, { timeoutMs: 10000 });
    const gridText = [...document.querySelectorAll('.factor-heatmap')].map((g) => g.textContent).join(' ');
    assert(!/sentiment/i.test(gridText), 'heatmap must not include a sentiment metric — the engine does not compute one');
    assert(!/dark pool/i.test(gridText), 'heatmap must not include dark pool data — the engine does not compute it');
    assert(!/order flow/i.test(gridText), 'heatmap must not include order flow data — the engine does not compute it');
    assert(!/62%|38%/.test(gridText), 'heatmap must not include a hardcoded 62%/38% buy-sell order flow split');
  });

  await test_async('Factor heatmap values and colors are derived from the real per-ticker computed metrics, not fabricated', async () => {
    const { document, window } = await loadApp();
    const treeEl = document.getElementById('decision-tree-data');
    const tree = JSON.parse(treeEl.textContent);
    // Same demo-candle path the app itself uses for a no-key watchlist check (app.bundle.js: genDemoCandles(symbol, 230)).
    const symbol = 'AAPL';
    const candles = window.genDemoCandles(symbol, 230).candles;
    const expected = window.DecisionEngine.evaluateTicker(symbol, candles, tree);

    click(document.querySelectorAll('.mode-card')[1]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = symbol;
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    click(document.querySelector('.btn-primary'));
    await waitForScanToFinish(document);

    const grid = document.querySelector('.factor-heatmap');
    const cellByLabel = {};
    grid.querySelectorAll('.factor-cell').forEach((c) => {
      cellByLabel[c.querySelector('.factor-label').textContent] = c;
    });

    const adxCell = cellByLabel['ADX'];
    assert(adxCell.getAttribute('data-tip') === `ADX: ${expected.metrics.adx.toFixed(1)}`,
      `expected ADX tooltip to match the real computed value ${expected.metrics.adx.toFixed(1)}, got "${adxCell.getAttribute('data-tip')}"`);
    const expectedAdxStatus = window.factorStatus('adx', expected.metrics.adx);
    assert(adxCell.querySelector('.factor-status').textContent === expectedAdxStatus.text,
      `expected ADX status text "${expectedAdxStatus.text}" for value ${expected.metrics.adx}, got "${adxCell.querySelector('.factor-status').textContent}"`);
    assert(adxCell.classList.contains(expectedAdxStatus.status), `expected ADX cell to carry color class "${expectedAdxStatus.status}"`);

    const rsiCell = cellByLabel['RSI'];
    assert(rsiCell.getAttribute('data-tip') === `RSI: ${expected.metrics.rsi.toFixed(1)}`,
      `expected RSI tooltip to match the real computed value, got "${rsiCell.getAttribute('data-tip')}"`);

    const volCell = cellByLabel['Vol'];
    assert(volCell.getAttribute('data-tip') === `Vol: ${expected.metrics.volRatio.toFixed(2)}x avg`,
      `expected Vol tooltip to match the real computed volRatio, got "${volCell.getAttribute('data-tip')}"`);

    const maLabel = expected.metrics.aboveMa200 != null ? 'MA200' : 'MA50';
    const maValue = expected.metrics.aboveMa200 != null ? expected.metrics.aboveMa200 : expected.metrics.aboveMa50;
    const maCell = cellByLabel[maLabel];
    assert(maCell, `expected a ${maLabel} cell matching the real above/below-average read`);
    const expectedMaStatus = window.factorStatus('aboveMa', maValue);
    assert(maCell.querySelector('.factor-status').textContent === expectedMaStatus.text,
      `expected ${maLabel} status "${expectedMaStatus.text}", got "${maCell.querySelector('.factor-status').textContent}"`);
  });

  console.log('\n--- Equity curve chart (effectiveness assessment) ---');

  await test_async('Equity curve chart renders on a real backtest result card without crashing', async () => {
    const { document, window } = await loadApp();
    click(document.querySelectorAll('.mode-card')[2]); // backtest/assessment mode
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = 'AAPL';
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    click([...document.querySelectorAll('.btn-primary')].find((b) => /assessment/i.test(b.textContent)));
    await waitForScanToFinish(document, { timeoutMs: 10000 });
    const wrap = document.querySelector('.equity-chart-wrap');
    assert(wrap, 'expected an .equity-chart-wrap element on the backtest result card');
    const canvas = wrap.querySelector('canvas.equity-chart');
    assert(canvas, 'expected a canvas.equity-chart element inside the wrap');
    assert(canvas._equityData, 'expected the canvas to carry the computed equity series data');
    assert(canvas._equityData.strategyEquity.length > 0, 'expected a non-empty Strategy equity series');
    assert(canvas._equityData.buyHoldEquity.length === canvas._equityData.strategyEquity.length,
      'expected Strategy and Buy & Hold series to be the same length');
  });

  await test_async('Equity curve data is computed from the real dailyLog/backtestResults, not fabricated, and matches an independent recomputation', async () => {
    const { document, window } = await loadApp();
    const treeEl = document.getElementById('decision-tree-data');
    const tree = JSON.parse(treeEl.textContent);
    const symbol = 'AAPL';
    // Same path app.bundle.js itself uses for a no-key demo assessment run:
    // fetchDays = ceil(backtestDays * 1.45) + 40 (default backtestDays=90), then window.runBacktest with defaults.
    const fetchDays = Math.ceil(90 * 1.45) + 40;
    const candles = window.genDemoCandles(symbol, fetchDays).candles;
    const expected = window.runBacktest(symbol, candles, tree, 90, 100);

    click(document.querySelectorAll('.mode-card')[2]);
    await tick();
    const input = document.querySelector('.ticker-input');
    input.value = symbol;
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await tick();
    click([...document.querySelectorAll('.btn-primary')].find((b) => /assessment/i.test(b.textContent)));
    await waitForScanToFinish(document, { timeoutMs: 10000 });

    const canvas = document.querySelector('canvas.equity-chart');
    const { labels, strategyEquity, buyHoldEquity } = canvas._equityData;

    assert(labels.length === expected.dailyLog.length, `expected ${expected.dailyLog.length} data points, got ${labels.length}`);
    expected.dailyLog.forEach((d, i) => {
      assert(labels[i] === d.date, `expected label[${i}] to be real date ${d.date}, got ${labels[i]}`);
      assert(strategyEquity[i] === d.equity, `expected Strategy equity[${i}] to equal the real dailyLog equity ${d.equity}, got ${strategyEquity[i]}`);
    });
    const holdStartPrice = expected.dailyLog[0].close;
    expected.dailyLog.forEach((d, i) => {
      const expectedBh = (d.close / holdStartPrice) * expected.startingCapital;
      assert(Math.abs(buyHoldEquity[i] - expectedBh) < 1e-9,
        `expected Buy & Hold equity[${i}] to equal real close-derived value ${expectedBh}, got ${buyHoldEquity[i]}`);
    });
    // Guard against a hardcoded/fabricated series: Buy & Hold tracks real demo
    // close prices, which move every day, so a constant array would indicate
    // fake placeholder data. (Strategy equity legitimately stays flat here —
    // this AAPL seed never fires an ENTER signal, i.e. 0 trades — so it is
    // NOT used as the fabrication guard.)
    const distinctBuyHold = new Set(buyHoldEquity.map((v) => Math.round(v * 100)));
    assert(distinctBuyHold.size > 1, 'expected the Buy & Hold equity series to actually vary day to day with real prices, not be a fixed/fabricated constant');
    assert(expected.tradeCount === 0, 'sanity check: this fixture assumes the AAPL demo seed fires zero trades (flat Strategy line) — if this fails, the demo generator changed and the flat-line assumption above needs revisiting');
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
