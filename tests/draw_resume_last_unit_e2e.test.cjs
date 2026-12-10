/**
 * Resume of an interrupted draw that took the LAST unit of its prizes.
 *
 * Bug: the batch's own prizes are counted in drawn_quantity when it is created, so the stock check
 * counted them twice and "Resume draw" was blocked by "Missing/insufficient … allocation (0 left)".
 *
 *   0. static: the stock check is for NEW draws only (server and draw screen)
 *   1. stock set so the selected scope's draw uses exactly the last units, then the draw is started
 *      and abandoned (IN_PROGRESS, never spun = interrupted)
 *   2. its gifts show enough stock again (own units added back), preview shows no shortage
 *   3. draw screen: the scope is offered as Resume, START enabled, no allocation message
 *   4. resume -> the SAME batch and the SAME winners, stock unchanged
 *   5. revert -> stock restored by exactly that batch; the original stock is put back afterwards
 *
 * Performs ONE real draw. Runs only against a LOCAL server on a TEST database (else SKIP, exit 0):
 *   DRAW_E2E_BASE_URL=http://127.0.0.1:<port>  DRAW_E2E_ADMIN_TOKEN  DRAW_E2E_OPERATOR_TOKEN
 *   DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME of that server, DB_NAME must contain "test"
 * Optional: DRAW_E2E_LEVEL (default ASM).
 */
const fs = require('fs');
const path = require('path');

const BASE = String(process.env.DRAW_E2E_BASE_URL || '').replace(/\/+$/, '');
const ADMIN = process.env.DRAW_E2E_ADMIN_TOKEN || '';
const OPERATOR = process.env.DRAW_E2E_OPERATOR_TOKEN || '';
const LEVEL = String(process.env.DRAW_E2E_LEVEL || 'ASM').toUpperCase();
// the server prefers DATABASE_URL over DB_*: the test uses the same rule so it checks the server's database
const DB_URL = process.env.DATABASE_URL || '';
const DB_NAME = DB_URL ? decodeURIComponent(new URL(DB_URL).pathname.replace(/^\//, '')) : (process.env.DB_NAME || '');

let passed = 0;
let failed = 0;
function check(ok, name, detail = '') {
  if (ok) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const finish = () => {
  console.log(`\nRESULTS: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
};

// ---------------------------------------------------------------- 0. static
console.log('0. Static');
const root = path.join(__dirname, '..');
const svc = fs.readFileSync(path.join(root, 'src/server/luckyDrawService.ts'), 'utf8');
const ui = fs.readFileSync(path.join(root, 'src/pages/admin/HierarchicalDrawWorkflow.tsx'), 'utf8');
check(/async function loadInProgressBatchPrizeUnits\(/.test(svc), 'server counts the units an IN_PROGRESS batch already holds');
check(/resumeHeld\.get\(/.test(svc), 'preview adds those units back before its shortage check');
check(/resume_batch_id: held\.batchId/.test(svc), '/api/draw/prizes adds them back for a resume');
check(
  svc.indexOf("status = 'IN_PROGRESS'${subFilter.sql}\n       LIMIT 1") < svc.indexOf("throw new Error('Insufficient prize inventory to complete this draw.')") ||
    /existingBatches && existingBatches\.length > 0[\s\S]{0,4000}?return \{[\s\S]{0,400}?recovered: true[\s\S]*?Preview & Eligibility Checks/.test(svc),
  'createDrawBatch returns the existing batch before any stock check'
);
check(/const newDrawAllocationError = selectedIsResume \? '' : allocationError;/.test(ui), 'draw screen: allocation message for new draws only');
check(/newDrawAllocationError\s*\?\s*'Prize allocation missing/.test(ui) && !/: allocationError\s*\?\s*'Prize allocation missing/.test(ui), 'START is not blocked by allocation on a resume');

// ---------------------------------------------------------------- live
(async () => {
  const skip = (why) => { console.log(`SKIP  live part: ${why}`); finish(); };
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(BASE)) return skip('DRAW_E2E_BASE_URL is not a local server');
  if (!ADMIN || !OPERATOR) return skip('DRAW_E2E_ADMIN_TOKEN / DRAW_E2E_OPERATOR_TOKEN not set');
  if (!/test/i.test(DB_NAME)) return skip(`DB_NAME "${DB_NAME}" is not a test database`);
  try { const r = await fetch(`${BASE}/api/health`); if (!r.ok) return skip(`server answered ${r.status}`); } catch { return skip(`no server at ${BASE}`); }
  const mysql = require('mysql2/promise');
  const db = DB_URL
    ? await mysql.createConnection(DB_URL)
    : await mysql.createConnection({
        host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
        user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: DB_NAME
      });
  const [[dbRow]] = await db.query('SELECT DATABASE() AS d');
  if (!/test/i.test(String(dbRow.d))) { await db.end(); return skip('connected database is not a test database'); }

  const op = { Authorization: `Bearer ${OPERATOR}`, 'Content-Type': 'application/json' };
  const ad = { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' };
  const getJson = async (url, headers) => { const r = await fetch(`${BASE}${url}`, { headers }); return r.json().catch(() => ({})); };
  const post = async (url, headers, body) => {
    const r = await fetch(`${BASE}${url}`, { method: 'POST', headers, body: JSON.stringify(body) });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  };

  // pick a drawable scope of the level
  const st = await getJson('/api/draw/workflow/status', op);
  const key = { BSM: 'bsm', ASM: 'asm', RSM: 'rsm', ZSM: 'zsm' }[LEVEL];
  const lists = st?.[key] || {};
  const items = [...(lists.pendingScopes || []), ...(lists.pendingLocations || []), ...(lists.scopes || []), ...(lists.locations || [])];
  const idOf = (it) => Number(it.scope_id ?? it.location_id ?? it.id);
  const zsmOf = (it) => Number(it.zsm_id ?? it.zsmId ?? 0) || null;
  let scope = null;
  let prizes = [];
  for (const it of items) {
    if (it.is_completed || it.is_locked || it.active_batch || !it.is_eligible) continue;
    const z = zsmOf(it);
    const pr = await getJson(`/api/draw/prizes?drawLevel=${LEVEL}${z ? `&zsmId=${z}` : ''}&scopeId=${idOf(it)}`, op);
    const list = (pr?.prizes || []).filter((p) => Number(p.quantity) > 0 && !p.missing_allocation);
    if (pr?.success && list.length && list.length === (pr.prizes || []).length && Number(pr.zsm_id || z)) {
      scope = { ...it, zsm: Number(pr.zsm_id || z) }; prizes = list; break;
    }
  }
  if (!scope) { await db.end(); return skip(`no drawable ${LEVEL} scope with allocated prizes in ${DB_NAME}`); }
  const scopeId = idOf(scope);
  console.log(`1. ${LEVEL} scope #${scopeId} (zsm ${scope.zsm}): ${prizes.map((p) => `${p.name} x${p.quantity}`).join(', ')}`);

  const need = new Map();
  for (const p of prizes) need.set(Number(p.prize_id), (need.get(Number(p.prize_id)) || 0) + Number(p.quantity));
  const ids = [...need.keys()];
  const stock = async () => {
    const [rows] = await db.query('SELECT prize_id, allocated_quantity, drawn_quantity FROM zsm_prize_inventory WHERE zsm_id = ? AND prize_id IN (?)', [scope.zsm, ids]);
    return new Map(rows.map((r) => [Number(r.prize_id), { a: Number(r.allocated_quantity), d: Number(r.drawn_quantity) }]));
  };
  const original = await stock();
  const sameStock = (x, y) => ids.every((id) => x.get(id)?.a === y.get(id)?.a && x.get(id)?.d === y.get(id)?.d);
  const fmt = (m) => ids.map((id) => `${id}:${m.get(id)?.a}/${m.get(id)?.d}`).join(' ');
  let batchId = null;
  let reverted = false;
  try {
    // exactly the last units: remaining == needed
    for (const id of ids) {
      const o = original.get(id);
      await db.query('UPDATE zsm_prize_inventory SET drawn_quantity = ? WHERE zsm_id = ? AND prize_id = ?', [Math.max(0, o.a - need.get(id)), scope.zsm, id]);
      if (o.a < need.get(id)) await db.query('UPDATE zsm_prize_inventory SET allocated_quantity = ? WHERE zsm_id = ? AND prize_id = ?', [need.get(id), scope.zsm, id]);
    }
    await post('/api/draw/batch/heartbeat', op, {}); // a write: clears the server's scope cache
    const before = await stock();

    const first = await post('/api/draw/batch/create', op, { drawLevel: LEVEL, zsmId: scope.zsm, scopeId });
    batchId = first.data?.batch_id || null;
    check(first.status === 200 && first.data?.success && batchId, 'draw started with the last units', JSON.stringify(first.data).slice(0, 300));
    if (!batchId) return;
    // the server must be drawing in THIS (test) database
    const [[own]] = await db.query('SELECT COUNT(*) AS n FROM draw_batches WHERE batch_id = ?', [batchId]);
    if (Number(own.n) !== 1) {
      check(false, 'the server uses the test database', `batch ${batchId} not found in ${DB_NAME}: revert it on the server's database`);
      return;
    }
    const afterCreate = await stock();
    check(ids.every((id) => afterCreate.get(id).a - afterCreate.get(id).d === 0), 'stock is now 0 left for its prizes', fmt(afterCreate));
    const winnersOf = (list) => (list || []).map((w) => `${w.prize_id}:${w.coupon_id}:${w.customer_id}`).sort().join('|');
    const [savedRows] = await db.query('SELECT prize_id, coupon_id, customer_id FROM winners WHERE batch_id = ?', [batchId]);
    const firstWinners = winnersOf(savedRows);

    console.log('2. Interrupted (never spun): gifts and preview');
    const pr = await getJson(`/api/draw/prizes?drawLevel=${LEVEL}&zsmId=${scope.zsm}&scopeId=${scopeId}`, op);
    check(pr?.resume_batch_id === batchId, '/api/draw/prizes names the batch to resume', String(pr?.resume_batch_id));
    const short = (pr?.prizes || []).filter((p) => Number(p.remaining_quantity) < Number(p.quantity));
    check(short.length === 0, 'its gifts show enough stock (own units counted back)', JSON.stringify(short.map((p) => [p.name, p.quantity, p.remaining_quantity])));
    const pv = await getJson(`/api/draw/preview-scope?drawLevel=${LEVEL}&zsmId=${scope.zsm}&scopeId=${scopeId}`, ad);
    const pvd = pv?.preview || pv?.data || pv;
    check(pvd && pvd.has_inventory_shortage === false && !pvd.missing_inventory_error, 'preview: no shortage for the interrupted scope', JSON.stringify({ s: pvd?.has_inventory_shortage, e: pvd?.missing_inventory_error }));

    console.log('3. Draw screen offers Resume with START enabled');
    let chromium = null;
    try { ({ chromium } = require('playwright')); } catch { /* no browser: skip the UI step */ }
    if (chromium) {
      const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--mute-audio'] }).catch(() => chromium.launch({ headless: true }));
      try {
        const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        await ctx.addInitScript((t) => {
          sessionStorage.setItem('draw_access_verified', 'true');
          sessionStorage.setItem('workflow_operator', JSON.stringify({ id: 1, role: 'draw_operator', name: 'Draw Operator', fullName: 'Draw Operator', phone: '', zsmId: null, allowedLevels: ['BSM', 'ASM', 'RSM', 'ZSM'], assignedLocationIds: [] }));
          sessionStorage.setItem('draw_operator_token', t);
        }, OPERATOR);
        const page = await ctx.newPage();
        // wait for the server to see the draw as interrupted (no controller heartbeat for 20 s)
        const deadline = Date.now() + 60000;
        let resumable = false;
        let lastText = '';
        while (Date.now() < deadline && !resumable) {
          await page.goto(`${BASE}/admin/draws`, { waitUntil: 'domcontentloaded' });
          await page.waitForSelector(`[data-testid="level-step-${LEVEL}"]`, { timeout: 120000 });
          await sleep(1000);
          const stepBtn = page.locator(`[data-testid="level-step-${LEVEL}"]`);
          if (!(await stepBtn.isDisabled()) && (await stepBtn.getAttribute('aria-pressed')) !== 'true') await stepBtn.click();
          await sleep(500);
          const select = page.locator('select.dl-select').first();
          await select.waitFor({ timeout: 20000 }).catch(() => {});
          const optVal = await select.evaluate((el, a) => {
            const os = Array.from(el.options).filter((x) => x.value);
            const o = os.find((x) => x.value === String(a.sid)) || os.find((x) => a.name && x.textContent.includes(a.name));
            return o ? o.value : null;
          }, { sid: scopeId, name: scope.scope_name || '' }).catch(() => null);
          if (optVal) await select.selectOption(optVal).catch(() => {});
          await sleep(2500);
          const startBtn = page.locator('[data-testid="start-selected-draw"][data-resume="true"]').first();
          resumable = (await startBtn.count()) > 0 && (await startBtn.isEnabled().catch(() => false));
          if (!resumable) {
            lastText = (await page.locator('[data-testid="start-block-reason"]').first().innerText().catch(() => '')) || '';
            await sleep(5000);
          }
        }
        check(resumable, 'START (Resume) is enabled for the interrupted scope', lastText);
        const reason = await page.locator('[data-testid="start-block-reason"]').count();
        check(reason === 0, 'no block reason under START');
        const banner = await page.getByText(/Missing\/insufficient/).count();
        check(banner === 0, 'no "allocation missing" message for a resume');
        const shortChip = await page.getByText(/\(\d+ left\)/).count();
        check(shortChip === 0, 'no "(0 left)" gift chips for a resume');
      } finally { await browser.close().catch(() => {}); }
    } else {
      console.log('  (playwright missing: UI step skipped)');
    }

    console.log('4. Resume');
    const again = await post('/api/draw/batch/create', op, { drawLevel: LEVEL, zsmId: scope.zsm, scopeId });
    check(again.status === 200 && again.data?.success, 'resume is accepted (not blocked by stock)', JSON.stringify(again.data).slice(0, 300));
    check(again.data?.batch_id === batchId && again.data?.recovered === true, 'the SAME batch is resumed', `${again.data?.batch_id} recovered=${again.data?.recovered}`);
    check(winnersOf(again.data?.all_winners) === firstWinners && firstWinners.length > 0, 'the SAME saved winners', `${firstWinners} vs ${winnersOf(again.data?.all_winners)}`);
    const afterResume = await stock();
    check(sameStock(afterResume, afterCreate), 'stock unchanged by the resume', `${fmt(afterCreate)} -> ${fmt(afterResume)}`);
    const [[{ n }]] = await db.query("SELECT COUNT(*) AS n FROM draw_batches WHERE draw_level = ? AND scope_id = ? AND status IN ('IN_PROGRESS','COMPLETED')", [LEVEL, scopeId]);
    check(Number(n) === 1, 'no second batch for the scope', `batches=${n}`);
    const done = await post('/api/draw/batch/complete-all', op, { batchId });
    check(done.status === 200 && done.data?.success !== false, 'resumed draw completes');
    check(sameStock(await stock(), afterCreate), 'stock unchanged by completing it');

    console.log('5. Revert');
    const rv = await post('/api/draw/batch/revert', ad, { batchId, reason: 'e2e resume last-unit test' });
    reverted = rv.status === 200 && rv.data?.success !== false;
    check(reverted, 'revert accepted', JSON.stringify(rv.data).slice(0, 300));
    const afterRevert = await stock();
    check(sameStock(afterRevert, before), 'stock restored by exactly that batch', `${fmt(before)} -> ${fmt(afterRevert)}`);
  } catch (e) {
    check(false, 'test ran without errors', e?.stack || String(e));
  } finally {
    if (batchId && !reverted) {
      await post('/api/draw/batch/revert', ad, { batchId, reason: 'e2e cleanup' }).catch(() => {});
    }
    for (const id of ids) {
      const o = original.get(id);
      if (o) await db.query('UPDATE zsm_prize_inventory SET allocated_quantity = ?, drawn_quantity = ? WHERE zsm_id = ? AND prize_id = ?', [o.a, o.d, scope.zsm, id]);
    }
    await db.end();
    finish();
  }
})();
