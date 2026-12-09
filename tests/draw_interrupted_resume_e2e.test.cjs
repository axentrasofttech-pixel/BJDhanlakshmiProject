/**
 * A draw whose controlling browser dies must not lock the draw screens.
 *   1. start a draw, reload the page at the wheel (page crash + reload) -> the tab is back at DRAW
 *   2. DRAW; the browser is KILLED mid-spin
 *   3. a new browser: within ~20 s the scope is "Interrupted — resume", other scopes stay drawable
 *   4. Resume -> the SAME batch and the SAME saved winners are shown (no re-draw, no duplicate batch)
 *
 * Needs a running LOCAL test server and Chrome; it performs ONE real draw, so it only runs when all of
 * these hold (otherwise it SKIPs with exit 0):
 *   - DRAW_E2E_BASE_URL    = http://127.0.0.1:<port> or http://localhost:<port> (never a remote host)
 *   - DRAW_E2E_ADMIN_TOKEN = an admin session token of that server
 *   - DRAW_E2E_OPERATOR_TOKEN (a draw-operator token) or DRAW_E2E_DRAW_KEY (the draw key: one login)
 * Optional: DRAW_E2E_LEVEL (BSM | ASM | RSM | ZSM, default ASM), DRAW_E2E_SCOPE (option value).
 *
 * Run: DRAW_E2E_BASE_URL=http://127.0.0.1:5002 DRAW_E2E_DRAW_KEY=... DRAW_E2E_ADMIN_TOKEN=... \
 *      node tests/draw_interrupted_resume_e2e.test.cjs
 */
const BASE = String(process.env.DRAW_E2E_BASE_URL || '').replace(/\/+$/, '');
const KEY = process.env.DRAW_E2E_DRAW_KEY || '';
const ADMIN = process.env.DRAW_E2E_ADMIN_TOKEN || '';
let OPERATOR = process.env.DRAW_E2E_OPERATOR_TOKEN || '';
const LEVEL = String(process.env.DRAW_E2E_LEVEL || 'ASM').toUpperCase();
const SCOPE = process.env.DRAW_E2E_SCOPE || '';
const STALE_LIMIT_MS = 30000; // 20 s stale + check interval + list refresh

let passed = 0;
let failed = 0;
function check(ok, name, detail = '') {
  if (ok) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}
const skip = (why) => { console.log(`SKIP  interrupted draw e2e: ${why}`); process.exit(0); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// the saved winners of a create response, as comparable keys
const winnerKeys = (data) => {
  const list = (data && [data.all_winners, data.winners, data.current_winner ? [data.current_winner] : null].find((l) => Array.isArray(l) && l.length)) || [];
  return list.map((w) => `${w.prize_id ?? ''}:${w.winner_id ?? w.id ?? ''}:${w.coupon_id ?? w.coupon_code ?? w.coupon_number ?? ''}`).sort();
};

(async () => {
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(BASE)) skip('DRAW_E2E_BASE_URL is not a local server');
  if (!ADMIN || (!OPERATOR && !KEY)) skip('DRAW_E2E_ADMIN_TOKEN and DRAW_E2E_OPERATOR_TOKEN / DRAW_E2E_DRAW_KEY not set');
  if (!['BSM', 'ASM', 'RSM', 'ZSM'].includes(LEVEL)) skip(`unknown DRAW_E2E_LEVEL ${LEVEL}`);
  try { const r = await fetch(`${BASE}/api/health`); if (!r.ok) skip(`server answered ${r.status}`); } catch { skip(`no server at ${BASE}`); }
  if (!OPERATOR) {
    const r = await fetch(`${BASE}/api/draw/workflow/authenticate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passcode: KEY }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.token) skip('the draw-key login failed');
    OPERATOR = d.token;
  }
  let chromium;
  try { ({ chromium } = require('playwright')); } catch { skip('playwright is not installed'); }
  const launch = async () => {
    try { return await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] }); }
    catch { try { return await chromium.launch({ headless: true }); } catch { return skip('no browser available'); } }
  };

  const creates = []; // every /api/draw/batch/create answer, in order
  const open = async (browser) => {
    const ctx = await browser.newContext({ viewport: { width: 1920, height: 1045 } });
    await ctx.addInitScript(([adm, op]) => {
      try {
        sessionStorage.setItem('admin_token', adm); localStorage.setItem('token', adm);
        sessionStorage.setItem('admin', JSON.stringify({ id: 1, username: 'admin', role: 'admin' })); sessionStorage.setItem('admin_id', '1');
        sessionStorage.setItem('draw_access_verified', 'true');
        sessionStorage.setItem('workflow_operator', JSON.stringify({ id: 1, role: 'draw_operator', name: 'Draw Operator', fullName: 'Draw Operator', phone: '', zsmId: null, allowedLevels: ['BSM', 'ASM', 'RSM', 'ZSM'], assignedLocationIds: [] }));
        sessionStorage.setItem('draw_operator_token', op);
      } catch (e) { /* storage unavailable */ }
    }, [ADMIN, OPERATOR]);
    const page = await ctx.newPage();
    page.on('response', async (res) => {
      if (!res.url().endsWith('/api/draw/batch/create') || res.request().method() !== 'POST') return;
      try { creates.push({ status: res.status(), data: await res.json() }); } catch { /* browser closed */ }
    });
    await page.goto(`${BASE}/admin/draws`, { waitUntil: 'domcontentloaded' });
    return page;
  };
  const sel = (page) => page.locator('select.dl-select').first();
  const options = (page) => sel(page).evaluate((s) => Array.from(s.options).map((o) => ({ value: o.value, text: o.textContent || '', disabled: o.disabled })));
  const toLevel = async (page) => {
    await page.waitForSelector(`[data-testid="level-step-${LEVEL}"]`, { timeout: 90000 });
    const step = page.locator(`[data-testid="level-step-${LEVEL}"]`);
    if ((await step.getAttribute('aria-pressed')) !== 'true') await step.click();
    await page.waitForSelector('select.dl-select', { timeout: 60000 });
  };
  // waits until the scope's option reads "Interrupted — resume"; returns the ms it took, or -1
  const waitInterrupted = async (page, scope, limitMs) => {
    const t0 = Date.now();
    while (Date.now() - t0 < limitMs) {
      const onList = await page.locator(`[data-testid="level-step-${LEVEL}"]`).count();
      if (onList) {
        await toLevel(page).catch(() => {});
        const o = (await options(page).catch(() => [])).find((x) => x.value === String(scope));
        if (o && /Interrupted — resume/.test(o.text) && !o.disabled) return Date.now() - t0;
      }
      await sleep(500);
    }
    return -1;
  };
  const start = '[data-testid="start-selected-draw"]';

  let b1 = null; let b2 = null;
  try {
    console.log('1. Start a draw, reload at the wheel -> back at DRAW');
    b1 = await launch();
    let page = await open(b1);
    await toLevel(page);
    await sleep(1500);
    const first = (await options(page)).filter((o) => o.value && !o.disabled && !/Interrupted|In Progress/.test(o.text));
    const scope = SCOPE || (first[0] && first[0].value);
    const other = first.map((o) => o.value).find((v) => v !== String(scope));
    if (!scope || !other) { console.log(`  SKIP  fewer than two drawable ${LEVEL} scopes on this server`); await b1.close(); process.exit(0); }
    await sel(page).selectOption(String(scope));
    await page.click(`${start}:not([disabled])`, { timeout: 60000 });
    await page.waitForSelector('#wheel-draw-button', { timeout: 120000 });
    check(creates.length === 1 && creates[0].status === 200 && Boolean(creates[0].data.batch_id), 'the draw is started (one batch)');
    const batchId = String(creates[0].data.batch_id);
    const saved = winnerKeys(creates[0].data);

    await page.reload({ waitUntil: 'domcontentloaded' });
    const back = await page.waitForSelector('#wheel-draw-button', { timeout: STALE_LIMIT_MS }).then(() => true).catch(() => false);
    check(back, 'after a reload (page crash) the same tab is back at the wheel with DRAW, not locked');
    check(creates.every((c) => String(c.data.batch_id) === batchId), 'the reload did not create another batch');

    console.log('2. DRAW, then kill the browser mid-spin');
    await page.click('#wheel-draw-button');
    await sleep(3000); // the wheel is turning
    const killedAt = Date.now();
    await b1.close(); b1 = null; // the controlling device is gone, the batch stays IN_PROGRESS

    console.log('3. New browser: the lock expires, the scope can be resumed, other scopes stay drawable');
    b2 = await launch();
    page = await open(b2);
    const ms = await waitInterrupted(page, scope, STALE_LIMIT_MS);
    const took = Date.now() - killedAt;
    check(ms >= 0, `the scope is "Interrupted — resume" ${took} ms after the browser was killed`);
    check(ms >= 0 && took <= STALE_LIMIT_MS, 'the lock expired within 20 s (+ refresh)', `${took} ms`);
    check(!/DRAW IN PROGRESS/i.test(await page.evaluate(() => document.body.innerText)), 'no "DRAW IN PROGRESS" banner is left');
    await sel(page).selectOption(String(other));
    await sleep(800);
    check((await page.locator(`${start}:not([disabled])`).count()) === 1 && (await page.locator(`${start}[data-resume="true"]`).count()) === 0, `another scope (${other}) is still drawable`);
    const otherOpt = (await options(page)).find((o) => o.value === String(other));
    check(Boolean(otherOpt) && !otherOpt.disabled && !/Interrupted/.test(otherOpt.text), 'the other scope is not marked interrupted or locked');

    console.log('4. Resume in the new browser -> the saved winners');
    await sel(page).selectOption(String(scope));
    await page.click(`${start}[data-resume="true"]:not([disabled])`, { timeout: 30000 });
    const next = '#winners-next-button, button:has-text("NEXT")';
    const shown = await page.waitForSelector(next, { timeout: 300000 }).then(() => true).catch(() => false);
    check(shown, 'the resumed draw spins and reveals the winners (no DRAW click needed)');
    const last = creates[creates.length - 1];
    check(creates.length >= 2 && creates.every((c) => String(c.data.batch_id) === batchId), 'no duplicate batch: every start/resume used the same batch', `batches: ${creates.map((c) => c.data.batch_id).join(', ')}`);
    const again = winnerKeys(last.data);
    check(saved.length > 0 && saved.every((k) => again.includes(k)) && Number(last.data.total_winners_count) === Number(creates[0].data.total_winners_count), `the same saved winners are shown, never re-drawn (${again.length} of ${last.data.total_winners_count})`, `first ${saved.slice(0, 3)} / resumed ${again.slice(0, 3)}`);
    if (shown) {
      await sleep(3000);
      await page.locator(next).first().click();
      await page.waitForSelector(`[data-testid="level-step-${LEVEL}"]`, { timeout: 60000 }).catch(() => {});
      await toLevel(page).catch(() => {});
      await sleep(2500);
      const done = (await options(page).catch(() => [])).find((o) => o.value === String(scope));
      check(Boolean(done) && /Completed/.test(done.text), 'after NEXT the scope is Completed', done ? done.text.trim() : 'not listed');
    }
  } catch (e) {
    check(false, 'walk stopped', String(e && e.message ? e.message : e).split('\n')[0]);
  } finally {
    if (b1) await b1.close().catch(() => {});
    if (b2) await b2.close().catch(() => {});
  }
  console.log(`\nRESULTS: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
