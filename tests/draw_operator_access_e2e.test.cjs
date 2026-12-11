/**
 * /admin/draws and /live-screen open WITHOUT an admin login: access is the draw key only.
 *   1. static: /admin/draws is not behind the admin ProtectedRoute; the operator token lasts 12 h
 *   2. API: wrong draw key refused; right key -> draw_operator token (12 h); the token works on every
 *      draw-screen API and gets 401/403 on admin APIs; an admin token still works everywhere
 *   3. rate limit: 5 tries per 15 min per IP, then 429 + Retry-After (run from a second address, 127.0.0.2)
 *   4. browser, no login: /admin/draws -> draw-key screen (no redirect to /admin-login); wrong key
 *      refused; right key -> select, DRAW, spin, winners, NEXT; Lock -> draw-key screen;
 *      /live-screen -> draw-key screen; with the draw-key session it shows the stage (no admin links)
 *   5. resume: a draw whose browser died is resumed by a draw-key operator (no admin login)
 *   6. a logged-in admin skips the draw key (as before)
 *
 * Needs a LOCAL test server started fresh (the draw-key rate limit is in memory: this test uses 4 tries
 * from 127.0.0.1 and 7 from 127.0.0.2) and Chrome. It performs real draws, so it only runs when all hold
 * (otherwise SKIP, exit 0):
 *   - DRAW_E2E_BASE_URL    = http://127.0.0.1:<port> (never a remote host)
 *   - DRAW_E2E_DRAW_KEY    = the server's DRAW_OPERATOR_PASSCODE
 *   - DRAW_E2E_ADMIN_TOKEN = an admin token of that server
 * Optional: DRAW_E2E_LEVEL (default BSM).
 */
const fs = require('fs');
const path = require('path');

const BASE = String(process.env.DRAW_E2E_BASE_URL || '').replace(/\/+$/, '');
const KEY = process.env.DRAW_E2E_DRAW_KEY || '';
const ADMIN = process.env.DRAW_E2E_ADMIN_TOKEN || '';
const LEVEL = String(process.env.DRAW_E2E_LEVEL || 'BSM').toUpperCase();
const ROOT = path.join(__dirname, '..');

let passed = 0;
let failed = 0;
function check(ok, name, detail = '') {
  if (ok) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const payload = (t) => JSON.parse(Buffer.from(String(t).split('.')[1], 'base64url').toString('utf8'));

(async () => {
  console.log('1. Static');
  const app = read('src/App.tsx');
  check(/<Route path="\/admin\/draws" element=\{<DrawsEntry \/>\} \/>/.test(app), '/admin/draws uses DrawsEntry (no admin ProtectedRoute for operators)');
  check(!/getAdminSessionJwt\(\)/.test(app) && /return <HierarchicalDrawWorkflow \/>;/.test(app),
    '/admin/draws always renders HierarchicalDrawWorkflow (Admin login never bypasses draw login)');
  check(/<ProtectedRoute role="ADMIN">\s*<AdminLiveScreenControlRoom \/>/.test(app), '/admin/live-screen (control room) still needs the admin login');
  check(/expiresIn: '12h'/.test(read('src/server/drawWorkflowService.ts')), 'draw_operator token expires after 12 h');
  const live = read('src/pages/LiveScreen.tsx');
  check(!/navigate\('\/admin-login'\);\s*return null;/.test(live) && /<DrawPasscodeScreen/.test(live), 'live screen: draw-key screen instead of the admin-login redirect');
  check(/setItem\('draw_operator_token'/.test(read('src/components/draw/DrawPasscodeScreen.tsx')) && !/localStorage\.setItem\('draw_operator_token'/.test(read('src/components/draw/DrawPasscodeScreen.tsx')),
    'operator token kept in sessionStorage only');

  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(BASE) || !KEY || !ADMIN) {
    console.log('SKIP  live checks: DRAW_E2E_BASE_URL (http://127.0.0.1:<port>) / DRAW_E2E_DRAW_KEY / DRAW_E2E_ADMIN_TOKEN not set');
    console.log(`\nRESULTS: ${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  }
  try { const r = await fetch(`${BASE}/api/health`); if (!r.ok) throw new Error(); } catch { console.log(`SKIP  no server at ${BASE}`); process.exit(failed ? 1 : 0); }
  const auth = (base, passcode) => fetch(`${base}/api/draw/workflow/authenticate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ passcode }) });
  // The same call sent FROM 127.0.0.2 (another client IP for the per-IP rate limit)
  const authFrom2 = (passcode) => new Promise((resolve, reject) => {
    const u = new URL(`${BASE}/api/draw/workflow/authenticate`);
    const body = JSON.stringify({ passcode });
    const req = require('http').request({ host: u.hostname, port: u.port, path: u.pathname, method: 'POST', localAddress: '127.0.0.2',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode, headers: { get: (h) => res.headers[h.toLowerCase()] } }));
    });
    req.on('error', reject);
    req.end(body);
  });
  const call = (url, token, method = 'GET') => fetch(`${BASE}${url}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: method === 'GET' ? undefined : '{}' });

  console.log('2. API');
  const bad = await auth(BASE, 'definitely-wrong-key');
  check(bad.status === 401, `wrong draw key refused (${bad.status})`);
  const good = await auth(BASE, KEY);
  const gd = await good.json().catch(() => ({}));
  check(good.status === 200 && Boolean(gd.token), 'right draw key -> token');
  const OP = gd.token || '';
  const p = OP ? payload(OP) : {};
  check(p.role === 'draw_operator' && p.exp - p.iat === 12 * 3600, `token: role draw_operator, lifetime ${p.exp - p.iat}s (12 h)`);

  // A real Silver location for the prizes call (the list of the status call)
  const st = await (await call('/api/draw/workflow/status', OP)).json().catch(() => ({}));
  const loc = ((st.bsm && (st.bsm.eligibleLocations || st.bsm.pendingLocations)) || [])[0];
  const drawApis = ['/api/draw/workflow/status', `/api/draw/prizes?drawLevel=BSM&scopeId=${loc ? loc.location_id : 0}`, '/api/draw/live-state', '/api/draw/campaign-complete'];
  for (const u of drawApis) {
    const r = await call(u, OP);
    check(r.status === 200, `operator token accepted: GET ${u} (${r.status})`);
  }
  const adminApis = [
    ['GET', '/api/admin/winners'], ['GET', '/api/admin/prizes'], ['PUT', '/api/admin/prizes/1'], ['GET', '/api/admin/system-settings'],
    ['PUT', '/api/admin/draw-settings'], ['GET', '/api/admin/draw-revert/batches'], ['POST', '/api/admin/draw-revert/execute'],
    ['GET', '/api/admin/draw-revert/level-reset-all/status'], ['GET', '/api/admin/hierarchy/tree'], ['GET', '/api/admin/zsm'],
    ['GET', '/api/admin/coupons/distribution/retailers'], ['GET', '/api/admin/notifications'], ['GET', '/api/admin/contact-messages'],
    ['GET', '/api/admin/reports/overview'], ['GET', '/api/draw/data-issues'], ['GET', '/api/draw/batch/winners?batchId=x'],
    ['GET', '/api/draw/history'], ['GET', '/api/draw/zsms'], ['GET', '/api/draw/scopes?drawLevel=BSM'], ['GET', '/api/draw/unmapped-retailers'],
    ['POST', '/api/draw/batch/revert'], ['POST', '/api/draw/force-unlock'], ['GET', '/api/draw/test-coupons/retailers'],
  ];
  for (const [m, u] of adminApis) {
    const r = await call(u, OP, m);
    check(r.status === 401 || r.status === 403, `operator token refused: ${m} ${u} (${r.status})`);
  }
  for (const u of drawApis) {
    const r = await call(u, ADMIN);
    check(r.status === 403, `admin token refused on draw API without draw passcode: GET ${u} (${r.status})`);
  }
  for (const u of ['/api/admin/winners', '/api/admin/prizes', '/api/draw/history']) {
    const r = await call(u, ADMIN);
    check(r.status === 200, `admin token still works: GET ${u} (${r.status})`);
  }
  const none = await call('/api/draw/workflow/status', '');
  check(none.status === 401, `no token: draw API refused (${none.status})`);

  console.log('3. Rate limit (from 127.0.0.2)');
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await authFrom2('wrong-' + i)).status);
  const blocked = await authFrom2(KEY);
  check(codes.slice(0, 5).every((c) => c === 401) && codes[5] === 429, `5 wrong tries, then 429 (${codes.join(',')})`);
  check(blocked.status === 429 && Boolean(blocked.headers.get('retry-after')), `even the right key is refused while blocked (${blocked.status}, Retry-After ${blocked.headers.get('retry-after')})`);

  let chromium;
  try { ({ chromium } = require('playwright')); } catch { console.log('SKIP  playwright missing'); process.exit(failed ? 1 : 0); }
  const launch = () => chromium.launch({ channel: 'chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
  const problems = [];
  const newPage = async (browser, init) => {
    const ctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
    if (init) await ctx.addInitScript(init.fn, init.arg);
    const page = await ctx.newPage();
    page.on('pageerror', (e) => problems.push(String(e && e.message ? e.message : e)));
    return page;
  };
  const opSession = { fn: (op) => {
    sessionStorage.setItem('draw_access_verified', 'true');
    sessionStorage.setItem('workflow_operator', JSON.stringify({ id: 1, role: 'draw_operator', name: 'Draw Operator', fullName: 'Draw Operator', phone: '', zsmId: null, allowedLevels: ['BSM', 'ASM', 'RSM', 'ZSM'], assignedLocationIds: [] }));
    sessionStorage.setItem('draw_operator_token', op);
  }, arg: OP };
  const sel = (page) => page.locator('select.dl-select').first();
  const options = (page) => sel(page).evaluate((s) => Array.from(s.options).map((o) => ({ value: o.value, text: o.textContent || '', disabled: o.disabled })));
  const toLevel = async (page) => {
    await page.waitForSelector(`[data-testid="level-step-${LEVEL}"]`, { timeout: 120000 });
    const step = page.locator(`[data-testid="level-step-${LEVEL}"]`);
    if ((await step.getAttribute('aria-pressed')) !== 'true') await step.click();
    await page.waitForSelector('select.dl-select', { timeout: 60000 });
    await sleep(1500);
  };
  const adminLinks = (page) => page.evaluate(() => Array.from(document.querySelectorAll('a[href^="/admin"], nav, aside')).length);
  const NEXT = '#winners-next-button, button:has-text("NEXT")';

  let b1 = null; let b2 = null; let b3 = null;
  try {
    console.log('4. Browser without an admin login');
    b1 = await launch();
    const page = await newPage(b1);
    await page.goto(`${BASE}/admin/draws`, { waitUntil: 'domcontentloaded' });
    const keyScreen = await page.waitForSelector('[data-testid="draw-passcode-screen"]', { timeout: 120000 }).then(() => true).catch(() => false);
    check(keyScreen && new URL(page.url()).pathname === '/admin/draws', '/admin/draws -> draw-key screen (no redirect to /admin-login)');
    check((await adminLinks(page)) === 0, 'no admin menu / sidebar / admin links on the draw-key screen');

    await page.fill('input[placeholder="Enter draw key"]', 'definitely-wrong-key');
    await page.click('button[type="submit"]');
    const err = await page.waitForSelector('[data-testid="draw-passcode-error"]', { timeout: 15000 }).then(() => true).catch(() => false);
    check(err && (await page.locator('[data-testid="draw-passcode-screen"]').count()) === 1, 'wrong draw key refused in the browser');

    await page.fill('input[placeholder="Enter draw key"]', KEY);
    await page.click('button[type="submit"]');
    const listed = await page.waitForSelector('[data-testid^="level-step-"]', { timeout: 60000 }).then(() => true).catch(() => false);
    check(listed, 'right draw key -> the draw list');
    const stored = await page.evaluate(() => ({ s: sessionStorage.getItem('draw_operator_token'), l: localStorage.getItem('draw_operator_token') }));
    check(Boolean(stored.s) && !stored.l, 'operator token in sessionStorage, not localStorage');
    check((await adminLinks(page)) === 0, 'no admin menu / links in operator mode');

    await toLevel(page);
    const avail = (await options(page)).filter((o) => o.value && !o.disabled && !/Interrupted|In Progress|Completed/.test(o.text));
    if (avail.length < 2) throw new Error(`need two drawable ${LEVEL} scopes`);
    await sel(page).selectOption(avail[0].value);
    await page.click('[data-testid="start-selected-draw"]:not([disabled])', { timeout: 60000 });
    const wheel = await page.waitForSelector('#wheel-draw-button', { timeout: 120000 }).then(() => true).catch(() => false);
    check(wheel, 'select + START -> wheel with DRAW');
    await sleep(1500);
    await page.click('#wheel-draw-button');
    const spun = await page.waitForSelector('#wheel-countdown-badge:not(.invisible)', { timeout: 30000 }).then(() => true).catch(() => false);
    check(spun, 'DRAW -> the wheel spins');
    const won = await page.waitForSelector(NEXT, { timeout: 180000 }).then(() => true).catch(() => false);
    check(won, 'spin -> winners screen');
    await sleep(2500);
    await page.locator(NEXT).first().click();
    const back = await page.waitForSelector('[data-testid^="level-step-"]', { timeout: 60000 }).then(() => true).catch(() => false);
    check(back, 'NEXT -> back to the list');

    await page.locator('[data-testid="popup-lock-button"]').click();
    const locked = await page.waitForSelector('[data-testid="draw-passcode-screen"]', { timeout: 15000 }).then(() => true).catch(() => false);
    const afterLock = await page.evaluate(() => sessionStorage.getItem('draw_operator_token'));
    check(locked && !afterLock, 'Lock -> draw-key screen, operator token removed');

    const lv = await newPage(b1);
    await lv.goto(`${BASE}/live-screen`, { waitUntil: 'domcontentloaded' });
    const lvKey = await lv.waitForSelector('[data-testid="draw-passcode-screen"]', { timeout: 120000 }).then(() => true).catch(() => false);
    check(lvKey && new URL(lv.url()).pathname === '/live-screen', '/live-screen without a login -> draw-key screen');
    const lv2 = await newPage(b1, opSession);
    await lv2.goto(`${BASE}/live-screen`, { waitUntil: 'domcontentloaded' });
    const stage = await lv2.waitForSelector('[data-wheel-box], [data-testid="live-lock-button"]', { timeout: 120000 }).then(() => true).catch(() => false);
    check(stage && (await lv2.locator('[data-testid="live-lock-button"]').count()) === 1, '/live-screen with the draw-key session -> the live stage with Lock');
    check((await adminLinks(lv2)) === 0, 'live screen: no admin links');
    await b1.close(); b1 = null;

    console.log('5. Resume by a draw-key operator');
    b2 = await launch();
    let rp = await newPage(b2, opSession);
    await rp.goto(`${BASE}/admin/draws`, { waitUntil: 'domcontentloaded' });
    await toLevel(rp);
    await sel(rp).selectOption(avail[1].value);
    await rp.click('[data-testid="start-selected-draw"]:not([disabled])', { timeout: 60000 });
    await rp.waitForSelector('#wheel-draw-button', { timeout: 120000 });
    await sleep(1500);
    await rp.click('#wheel-draw-button');
    await sleep(2500);
    await b2.close(); b2 = null; // the controlling browser dies mid-spin
    b3 = await launch();
    rp = await newPage(b3, opSession);
    await rp.goto(`${BASE}/admin/draws`, { waitUntil: 'domcontentloaded' });
    const t0 = Date.now(); let resumable = false;
    while (Date.now() - t0 < 60000) {
      await toLevel(rp).catch(() => {});
      const o = (await options(rp).catch(() => [])).find((x) => x.value === avail[1].value);
      if (o && /Interrupted — resume/.test(o.text) && !o.disabled) { resumable = true; break; }
      await sleep(1000);
    }
    check(resumable, 'the interrupted draw is offered as "Interrupted — resume"');
    if (resumable) {
      await sel(rp).selectOption(avail[1].value);
      await rp.click('[data-testid="start-selected-draw"][data-resume="true"]:not([disabled])', { timeout: 30000 });
      const done = await rp.waitForSelector(NEXT, { timeout: 180000 }).then(() => true).catch(() => false);
      check(done, 'resume -> winners (operator token, no admin login)');
      if (done) { await sleep(2500); await rp.locator(NEXT).first().click().catch(() => {}); await sleep(2000); }
    }

    console.log('6. A logged-in admin does NOT skip the draw key');
    const ad = await newPage(b3, { fn: (adm) => {
      sessionStorage.setItem('admin_token', adm); localStorage.setItem('token', adm);
      sessionStorage.setItem('admin', JSON.stringify({ id: 1, username: 'admin', role: 'admin' })); sessionStorage.setItem('admin_id', '1');
    }, arg: ADMIN });
    await ad.goto(`${BASE}/admin/draws`, { waitUntil: 'domcontentloaded' });
    const adPass = await ad.waitForSelector('[data-testid="draw-passcode-screen"]', { timeout: 120000 }).then(() => true).catch(() => false);
    check(adPass && (await ad.locator('[data-testid^="level-step-"]').count()) === 0, 'admin: /admin/draws still requires draw passcode');
    await ad.goto(`${BASE}/live-screen`, { waitUntil: 'domcontentloaded' });
    const adLivePass = await ad.waitForSelector('[data-testid="draw-passcode-screen"]', { timeout: 120000 }).then(() => true).catch(() => false);
    check(adLivePass && (await ad.locator('[data-wheel-box]').count()) === 0, 'admin: /live-screen still requires draw passcode');
  } catch (e) {
    check(false, 'walk stopped', String(e && e.message ? e.message : e).split('\n')[0]);
  } finally {
    for (const b of [b1, b2, b3]) if (b) await b.close().catch(() => {});
  }
  check(problems.length === 0, 'no page errors', problems.slice(0, 5).join('\n        '));
  console.log(`\nRESULTS: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
