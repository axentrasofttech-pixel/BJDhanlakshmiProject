/**
 * The operator draw screen (/admin/draws) rendered in a real browser through all of its states:
 *   draw-key screen -> login -> list (scope popup, every level) -> selected -> wheel -> spinning ->
 *   winners -> NEXT -> list, plus a reload with the session and the live screen.
 * It fails on ANY uncaught page error, React hook-order warning or the error boundary
 * ("Something Went Wrong"). This is the path that crashed with React error #310 ("Rendered more hooks
 * than during the previous render") right after the draw-key login.
 *
 * Needs a running test server and Chrome; it performs ONE real draw, so it only runs when all of
 * these hold (otherwise it SKIPs with exit 0):
 *   - DRAW_E2E_BASE_URL  = http://127.0.0.1:<port> or http://localhost:<port> (never a remote host)
 *   - DRAW_E2E_DRAW_KEY  = the draw key of that server
 *   - DRAW_E2E_ADMIN_TOKEN = an admin session token of that server (/admin/* needs an admin login)
 *   - /api/health answers
 * Optional: DRAW_E2E_LEVEL (BSM | ASM | RSM | ZSM, default ASM), DRAW_E2E_SCOPE (option value; default:
 * the first drawable scope). Use a development build (npm run dev) to see the full React messages.
 *
 * Run: DRAW_E2E_BASE_URL=http://127.0.0.1:5002 DRAW_E2E_DRAW_KEY=... DRAW_E2E_ADMIN_TOKEN=... \
 *      node tests/draw_screen_states_e2e.test.cjs
 */
const BASE = String(process.env.DRAW_E2E_BASE_URL || '').replace(/\/+$/, '');
const KEY = process.env.DRAW_E2E_DRAW_KEY || '';
const ADMIN = process.env.DRAW_E2E_ADMIN_TOKEN || '';
const LEVEL = String(process.env.DRAW_E2E_LEVEL || 'ASM').toUpperCase();
const SCOPE = process.env.DRAW_E2E_SCOPE || '';

let passed = 0;
let failed = 0;
function check(ok, name, detail = '') {
  if (ok) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}
const skip = (why) => { console.log(`SKIP  draw screen e2e: ${why}`); process.exit(0); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(BASE)) skip('DRAW_E2E_BASE_URL is not a local server');
  if (!KEY || !ADMIN) skip('DRAW_E2E_DRAW_KEY / DRAW_E2E_ADMIN_TOKEN not set');
  if (!['BSM', 'ASM', 'RSM', 'ZSM'].includes(LEVEL)) skip(`unknown DRAW_E2E_LEVEL ${LEVEL}`);
  try { const r = await fetch(`${BASE}/api/health`); if (!r.ok) skip(`server answered ${r.status}`); } catch { skip(`no server at ${BASE}`); }
  let chromium;
  try { ({ chromium } = require('playwright')); } catch { skip('playwright is not installed'); }
  let browser;
  try { browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] }); }
  catch { try { browser = await chromium.launch({ headless: true }); } catch { skip('no browser available'); } }

  const problems = [];
  let state = 'load';
  const watch = (page, who) => {
    page.on('pageerror', (e) => problems.push({ state, who, text: String(e && e.message ? e.message : e) }));
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      const t = m.text();
      if (/order of Hooks|Rendered (more|fewer) hooks|Minified React error|ErrorBoundary caught|Invalid hook call/i.test(t)) problems.push({ state, who, text: t.slice(0, 600) });
    });
  };
  const crashed = (page) => page.evaluate(() => /Something Went Wrong/i.test(document.body.innerText));
  const ok = async (page, name) => {
    const mine = problems.filter((p) => p.state === state);
    const boundary = await crashed(page).catch(() => false);
    check(mine.length === 0 && !boundary, name, boundary ? 'the error boundary is on screen' : mine.map((p) => `[${p.who}] ${p.text}`).join('\n        '));
  };

  try {
    const ctx = await browser.newContext({ viewport: { width: 1920, height: 1045 } });
    await ctx.addInitScript((adm) => {
      try {
        sessionStorage.setItem('admin_token', adm); localStorage.setItem('token', adm);
        sessionStorage.setItem('admin', JSON.stringify({ id: 1, username: 'admin', role: 'admin' })); sessionStorage.setItem('admin_id', '1');
      } catch (e) { /* storage unavailable */ }
    }, ADMIN);
    const page = await ctx.newPage();
    watch(page, 'operator');

    console.log('1. Draw-key screen -> login -> list');
    state = 'key screen';
    await page.goto(`${BASE}/admin/draws`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('input[placeholder="Enter draw key"]', { timeout: 90000 });
    await sleep(800);
    await ok(page, 'draw-key screen renders');

    state = 'login';
    await page.fill('input[placeholder="Enter draw key"]', KEY);
    await page.click('button[type="submit"]');
    const listed = await page.waitForSelector('[data-testid^="level-step-"]', { timeout: 60000 }).then(() => true).catch(() => false);
    await sleep(1500);
    check(listed, 'after the draw-key login the scope list is shown (not a crash)');
    await ok(page, 'no hook-order error at login (React #310)');
    if (!listed) throw new Error('the list did not appear after login');

    console.log('2. List: every level, selecting scopes');
    for (const lv of ['BSM', 'ASM', 'RSM', 'ZSM']) {
      state = `list ${lv}`;
      await page.locator(`[data-testid="level-step-${lv}"]`).click();
      await sleep(1500);
      const sel = page.locator('select.dl-select').first();
      if (await sel.count()) {
        const values = await sel.evaluate((s) => Array.from(s.options).filter((o) => !o.disabled && o.value).map((o) => o.value));
        for (const v of values.slice(0, 3)) { await sel.selectOption(v); await sleep(400); }
      }
      await ok(page, `level ${lv}: list and selection render`);
    }

    console.log(`3. Selected -> wheel -> spinning -> winners -> NEXT (${LEVEL})`);
    state = 'selected';
    await page.locator(`[data-testid="level-step-${LEVEL}"]`).click();
    await sleep(1500);
    const sel = page.locator('select.dl-select').first();
    const values = (await sel.count()) ? await sel.evaluate((s) => Array.from(s.options).filter((o) => !o.disabled && o.value).map((o) => o.value)) : [];
    const scope = SCOPE || values[0];
    if (!scope) {
      console.log(`  SKIP  no drawable ${LEVEL} scope on this server: the wheel / winners states were not walked`);
    } else {
      await sel.selectOption(scope);
      await sleep(1200);
      await ok(page, `scope ${scope} selected`);

      state = 'wheel';
      await page.click('[data-testid="start-selected-draw"]:not([disabled])', { timeout: 60000 });
      await page.waitForSelector('#wheel-draw-button', { timeout: 120000 });
      await sleep(1500);
      await ok(page, 'wheel screen (DRAW visible)');

      state = 'spinning';
      await page.click('#wheel-draw-button');
      await sleep(4000);
      await ok(page, 'spinning');

      state = 'winners';
      const next = '#winners-next-button, button:has-text("NEXT")';
      await page.waitForSelector(next, { timeout: 300000 });
      await sleep(5000);
      await ok(page, 'winners screen');

      state = 'next';
      await page.locator(next).first().click();
      await sleep(5000);
      await ok(page, 'NEXT returns to the list');
    }

    console.log('4. Reload with the session, live screen');
    state = 'reload';
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-testid^="level-step-"], #wheel-draw-button, #wheel-draw-button-remote', { timeout: 60000 }).catch(() => {});
    await sleep(1500);
    await ok(page, 'reload with the operator session');

    state = 'live';
    const live = await ctx.newPage();
    watch(live, 'live');
    await live.goto(`${BASE}/live-screen`, { waitUntil: 'domcontentloaded' });
    await sleep(5000);
    await ok(live, 'live screen');
  } catch (e) {
    check(false, `walk stopped in state "${state}"`, String(e && e.message ? e.message : e).split('\n')[0]);
  } finally {
    await browser.close().catch(() => {});
  }
  check(problems.length === 0, 'no page error or hook-order warning in any state', problems.map((p) => `${p.state} [${p.who}]: ${p.text.split('\n')[0]}`).join('\n        '));
  console.log(`\nRESULTS: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
