/**
 * START is never stuck on the draw list (gifts panel of the selected scope).
 *   1. static: request id + abort, 15 s timeout + 1 retry, loading always ends, the START reason is shown
 *   2. rapid scope / level switching on a throttled network: the panel shows the gifts of the scope
 *      that is selected at the end (never an older selection's), START enables
 *   3. slow gifts request: "Loading gifts…" + START disabled with that reason shown, then loaded
 *   4. failed gifts request (both tries): "Couldn't load gifts — Retry", START NOT disabled; Retry loads
 *   5. hung gifts request: aborted after 15 s, the automatic retry loads the gifts
 *
 * Read-only (selects scopes, never presses START). Needs a LOCAL server and Chrome; SKIPs otherwise:
 *   DRAW_E2E_BASE_URL = http://127.0.0.1:<port>, DRAW_E2E_OPERATOR_TOKEN = a draw_operator token.
 */
const fs = require('fs');
const path = require('path');

const BASE = String(process.env.DRAW_E2E_BASE_URL || '').replace(/\/+$/, '');
const OP = process.env.DRAW_E2E_OPERATOR_TOKEN || '';
let passed = 0;
let failed = 0;
function check(ok, name, detail = '') {
  if (ok) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log('1. Static');
  const wf = fs.readFileSync(path.join(__dirname, '..', 'src/pages/admin/HierarchicalDrawWorkflow.tsx'), 'utf8');
  check(/const SCOPE_REQUEST_TIMEOUT_MS = 15000;/.test(wf) && /for \(let tryNo = 0; tryNo < 2; tryNo\+\+\)/.test(wf), 'gifts request: 15 s timeout, one automatic retry');
  check(/prizesRequestSeqRef/.test(wf) && /for \(const c of controllers\) c\.abort\(\);/.test(wf), 'older selections are dropped (request id) and aborted');
  check(/\} finally \{\s*\/\/ Never leave this selection "loading"/.test(wf), 'the loading state always ends (finally)');
  check(/prizesPreview\.key === prizesKey/.test(wf), 'only the gifts of the current selection are ever shown');
  check(/data-testid="start-block-reason"/.test(wf) && /disabled=\{\(startingBatch && !startSlow\) \|\| \(!startingBatch && Boolean\(startBlockReason\)\)\}/.test(wf),
    'START is disabled only with a shown reason');
  check(/const targetId = selectedItem \? getIdForLevelItem\(selectedItem, activeLevel\) : null;/.test(wf), 'START starts exactly the item named on the button');
  check(/const levelNow = activeLevelRef\.current;/.test(wf), 'a late list answer uses the level on screen now');

  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(BASE) || !OP) {
    console.log('SKIP  browser checks: DRAW_E2E_BASE_URL / DRAW_E2E_OPERATOR_TOKEN not set');
    console.log(`\nRESULTS: ${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  }
  let chromium;
  try { ({ chromium } = require('playwright')); } catch { console.log('SKIP  playwright missing'); process.exit(failed ? 1 : 0); }
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const problems = [];
  const open = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    await ctx.addInitScript((op) => {
      sessionStorage.setItem('draw_access_verified', 'true');
      sessionStorage.setItem('workflow_operator', JSON.stringify({ id: 1, role: 'draw_operator', name: 'Draw Operator', fullName: 'Draw Operator', phone: '', zsmId: null, allowedLevels: ['BSM', 'ASM', 'RSM', 'ZSM'], assignedLocationIds: [] }));
      sessionStorage.setItem('draw_operator_token', op);
    }, OP);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => problems.push(String(e && e.message ? e.message : e)));
    await page.goto(`${BASE}/admin/draws`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid="level-step-ASM"]', { timeout: 120000 });
    await sleep(1500);
    return { ctx, page };
  };
  const sel = (p) => p.locator('select.dl-select').first();
  const opts = (p) => sel(p).evaluate((s) => Array.from(s.options).filter((o) => o.value && !o.disabled).map((o) => o.value));
  const step = async (p, lv) => { const s = p.locator(`[data-testid="level-step-${lv}"]`); if (!(await s.isDisabled()) && (await s.getAttribute('aria-pressed')) !== 'true') await s.click(); await sleep(200); };
  const startState = (p) => p.evaluate(() => {
    const b = document.querySelector('[data-testid="start-selected-draw"]');
    const reason = document.querySelector('[data-testid="start-block-reason"]');
    const panel = document.querySelector('[data-testid="gifts-panel"]');
    return {
      disabled: b ? b.disabled : null,
      reason: reason ? reason.textContent.trim() : '',
      gifts: panel ? Array.from(panel.querySelectorAll('span[title]')).map((s) => s.getAttribute('title')) : [],
      loading: Boolean(document.querySelector('[data-testid="gifts-loading"]')),
      failed: Boolean(document.querySelector('[data-testid="gifts-load-failed"]')),
    };
  });
  const expectedGifts = async (lv, scopeKey) => {
    const [id, sub] = String(scopeKey).split(':');
    const r = await fetch(`${BASE}/api/draw/prizes?drawLevel=${lv}&scopeId=${id}${sub ? `&subDraw=${sub}` : ''}`, { headers: { Authorization: `Bearer ${OP}` } });
    const d = await r.json();
    return (d.prizes || []).map((p) => p.name).sort();
  };
  // START must end up enabled (or blocked with a shown reason) within the limit
  const waitSettled = async (p, ms) => {
    const t0 = Date.now();
    let s = await startState(p);
    while (Date.now() - t0 < ms) {
      s = await startState(p);
      if (s.disabled === false && !s.loading) return { s, ms: Date.now() - t0 };
      await sleep(250);
    }
    return { s, ms: -1 };
  };

  try {
    console.log('2. Rapid switching on a throttled network');
    {
      const { ctx, page } = await open();
      const cdp = await ctx.newCDPSession(page);
      await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 600, downloadThroughput: 150000, uploadThroughput: 75000 });
      // Diamond answers late (as uncached on the live data): they arrive after the final Gold selection
      await page.route('**/api/draw/prizes**', async (route) => {
        if (new URL(route.request().url()).searchParams.get('drawLevel') === 'ZSM') await sleep(6000);
        await route.continue().catch(() => {});
      });
      for (let round = 0; round < 3; round++) {
        for (const lv of ['ZSM', 'RSM', 'ASM']) {
          await step(page, lv);
          for (const v of (await opts(page).catch(() => [])).slice(round, round + 3)) { await sel(page).selectOption(v).catch(() => {}); await sleep(120); }
        }
      }
      await step(page, 'ASM');
      const o = await opts(page);
      const target = o[1] || o[0];
      await sel(page).selectOption(target);
      const { s, ms } = await waitSettled(page, 40000);
      check(ms >= 0, `START enabled ${ms} ms after the last selection (throttled)`, JSON.stringify(s));
      await sleep(8000); // late answers of older selections (Diamond) must not replace the panel
      const after = await startState(page);
      const want = await expectedGifts('ASM', target);
      check(JSON.stringify([...after.gifts].sort()) === JSON.stringify(want), `the panel shows the selected scope's gifts (${want.join(', ')})`, `shown: ${after.gifts.join(', ')}`);
      check(after.disabled === false, 'START still enabled after the late answers');
      await ctx.close();
    }

    console.log('3. Slow gifts request');
    {
      const { ctx, page } = await open();
      await page.route('**/api/draw/prizes**', async (route) => { await sleep(4000); await route.continue(); });
      await step(page, 'RSM');
      const o = await opts(page);
      await sel(page).selectOption(o[1] || o[0]);
      await sleep(800);
      const mid = await startState(page);
      check(mid.loading && mid.disabled === true && /Loading gifts/.test(mid.reason), 'while loading: "Loading gifts…" and START disabled with that reason shown', JSON.stringify(mid));
      const { ms } = await waitSettled(page, 20000);
      const end = await startState(page);
      check(ms >= 0 && end.gifts.length > 0 && !end.reason, `then the gifts show and START enables (${ms} ms)`, JSON.stringify(end));
      await ctx.close();
    }

    console.log('4. Failed gifts request -> Retry');
    {
      const { ctx, page } = await open();
      let failing = true;
      await page.route('**/api/draw/prizes**', async (route) => (failing ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"success":false,"message":"boom"}' }) : route.continue()));
      await step(page, 'ASM');
      const o = await opts(page);
      await sel(page).selectOption(o[2] || o[0]);
      await page.waitForSelector('[data-testid="gifts-load-failed"]', { timeout: 20000 }).catch(() => {});
      const bad = await startState(page);
      check(bad.failed && bad.disabled === false, '"Couldn\'t load gifts — Retry" shown and START not silently disabled', JSON.stringify(bad));
      failing = false;
      await page.click('[data-testid="gifts-retry"]');
      const { ms } = await waitSettled(page, 20000);
      const ok = await startState(page);
      check(ms >= 0 && !ok.failed && ok.gifts.length > 0, 'Retry loads the gifts', JSON.stringify(ok));
      await ctx.close();
    }

    console.log('5. Hung gifts request: timeout + automatic retry');
    {
      const { ctx, page } = await open();
      await step(page, 'ASM');
      await sleep(1500);
      const o = await opts(page);
      const target = String(o[3] || o[0]).split(':')[0];
      let first = true;
      await page.route('**/api/draw/prizes**', async (route) => {
        if (first && new URL(route.request().url()).searchParams.get('scopeId') === target) { first = false; return; } // never answered: aborted after 15 s
        await route.continue();
      });
      await sel(page).selectOption(o[3] || o[0]);
      const { ms } = await waitSettled(page, 25000);
      const s = await startState(page);
      check(ms >= 14000 && s.gifts.length > 0 && !s.failed, `the hung request is aborted after 15 s and the retry loads the gifts (${ms} ms)`, JSON.stringify(s));
      await ctx.close();
    }
  } catch (e) {
    check(false, 'walk stopped', String(e && e.message ? e.message : e).split('\n')[0]);
  } finally {
    await browser.close().catch(() => {});
  }
  check(problems.length === 0, 'no page errors', problems.slice(0, 3).join('\n        '));
  console.log(`\nRESULTS: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
