/**
 * Campaign-wide "Revert ALL <LEVEL> draws" (operationType LEVEL_RESET_ALL).
 *
 * Test DB only (dhanlakshmi_local_test). Builds an isolated fixture campaign with TWO ZSMs (A, B), runs
 * real draws BSM -> ASM -> RSM -> ZSM on both, then:
 *   - availability per button + preview counts (per level and per ZSM, prize stock to restore)
 *   - wrong phrase / short reason refused; a failure mid-way reverts nothing (one transaction)
 *   - "Revert ALL ASM": BSM intact, ASM/RSM/ZSM reverted, stock restored, one summary audit row
 *   - the reverted scopes can be drawn again; campaign progress shows the right counts
 *   - "Revert ALL BSM": everything reverted, BSM can be drawn again
 *   - HTTP: draw_operator -> 403; flag off (runner default) -> 403 and the buttons are hidden
 * The fixture is restricted with testOnlyZsmIds / testOnlyCampaignZsmIds so no other data in the shared
 * test DB is touched. Every row it creates is removed at the end.
 *
 * Run through tsx (it requires .ts sources): node scripts/run-all-tests.cjs campaign_level_reset_all
 */
const path = require('path');
const http = require('http');
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const mysql = require('mysql2/promise');
const jwt = require('jsonwebtoken');

const {
  executeCompleteDrawBatch,
  loadCampaignScopes,
  summarizeCampaignLevel,
} = require('../src/server/luckyDrawService.ts');
const {
  getLevelResetAvailability,
  previewLevelResetAll,
  executeLevelResetAll,
  isBulkResetEnabled,
  levelResetLevels,
  levelResetConfirmPhrase,
} = require('../src/server/drawRevertService.ts');

const REQUIRED_DB = 'dhanlakshmi_local_test';
const PORT = Number(process.env.PORT || 5002);
const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_for_dhanlakshmi';

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) { passed++; console.log(`  ✅ [PASS] ${name}`); }
  else { failed++; console.error(`  ❌ [FAIL] ${name}${detail ? ` — ${detail}` : ''}`); }
}

function httpJson(method, urlPath, token, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request({
      host: '127.0.0.1', port: PORT, path: urlPath, method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
      },
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(data); } catch { /* not JSON */ }
        resolve({ status: res.statusCode, body: json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function main() {
  const url = String(process.env.DATABASE_URL || '').replace(/^"|"$/g, '');
  const u = new URL(url);
  if (u.pathname.replace(/^\//, '') !== REQUIRED_DB || !['127.0.0.1', 'localhost'].includes(u.hostname)) {
    throw new Error(`Refusing to run: DATABASE_URL must point to localhost/${REQUIRED_DB}`);
  }
  const pool = mysql.createPool({ uri: url, connectionLimit: 10 });
  const tag = `ZZT${Date.now().toString().slice(-8)}`;
  const ids = { hu: [], loc: [], ret: [], prize: [], cust: [], coupons: [] };
  let phoneSeq = 0;
  const phone = () => `8${tag.slice(-6)}${String(++phoneSeq).padStart(3, '0')}`;

  async function hu(role, parentId, parentPath, label) {
    const [r] = await pool.query(
      `INSERT INTO hierarchy_users (role, parent_id, name, full_name, phone, password_hash, status)
       VALUES (?, ?, ?, ?, ?, 'x', 'Active')`,
      [role, parentId, `${tag}_${label}_${role}`, `${tag} ${label} ${role}`, phone()]
    );
    const id = Number(r.insertId);
    const p = `${parentPath}${id}/`;
    await pool.query('UPDATE hierarchy_users SET path = ? WHERE id = ?', [p, id]);
    ids.hu.push(id);
    return { id, path: p };
  }

  /** One ZSM -> RSM -> ASM -> BSM chain, 1 location, 1 retailer, 8 customers (1 coupon each). */
  async function buildCampaign(label) {
    const zsm = await hu('ZSM', null, '/', label);
    const rsm = await hu('RSM', zsm.id, zsm.path, label);
    const asm = await hu('ASM', rsm.id, rsm.path, label);
    const bsm = await hu('BSM', asm.id, asm.path, label);
    const [lr] = await pool.query('INSERT INTO locations (zsm_id, location_name, base_name) VALUES (?, ?, ?)',
      [zsm.id, `${tag}_${label}_LOC`, `${tag}_${label}_LOC`]);
    const locId = Number(lr.insertId);
    ids.loc.push(locId);
    await pool.query('INSERT INTO bsm_locations (bsm_id, location_id) VALUES (?, ?)', [bsm.id, locId]);
    const [rr] = await pool.query(
      `INSERT INTO retailers (shop_name, owner_name, contact_no, role, payment_status, is_disqualified, bsm_id, location_id)
       VALUES (?, ?, ?, 'Retailer', 'Paid', 0, ?, ?)`,
      [`${tag}_${label}_SHOP`, `${tag} Owner`, phone(), bsm.id, locId]
    );
    const retId = Number(rr.insertId);
    ids.ret.push(retId);

    const prizes = {};
    for (const [lvl, gifts] of [['BSM', 2], ['ASM', 1], ['RSM', 1], ['ZSM', 1]]) {
      const [pr] = await pool.query('INSERT INTO prizes (name, tier, total_quantity, drawn_quantity) VALUES (?, 1, 50, 0)',
        [`${tag}_${label}_${lvl}_PRIZE`]);
      prizes[lvl] = Number(pr.insertId);
      ids.prize.push(prizes[lvl]);
      await pool.query(
        `INSERT INTO zsm_draw_rules (zsm_id, tier_level, min_coupons, max_coupons, condition_name, total_gifts, gift_breakdown)
         VALUES (?, ?, ?, NULL, ?, ?, ?)`,
        [zsm.id, lvl, lvl === 'BSM' ? 1 : 0, `${tag} ${lvl}`, gifts,
        JSON.stringify([{ prize_id: prizes[lvl], name: `${tag}_${label}_${lvl}_PRIZE`, quantity: gifts, tier: 1 }])]
      );
      await pool.query('INSERT INTO zsm_prize_inventory (zsm_id, prize_id, allocated_quantity, drawn_quantity) VALUES (?, ?, 50, 0)',
        [zsm.id, prizes[lvl]]);
    }

    for (let i = 1; i <= 8; i++) {
      const loan = `${tag}-${label}${i}`;
      const [cr] = await pool.query('INSERT INTO customers (name, mobile, is_disqualified, loan_number) VALUES (?, ?, 0, ?)',
        [`${tag}_${label}_C${i}`, phone(), loan]);
      const custId = Number(cr.insertId);
      ids.cust.push(custId);
      const code = `${tag}${label}C${i}`;
      await pool.query(
        `INSERT INTO coupons (id, serial_no, status, retailer_id, location_id, bsm_id, zsm_id, rsm_id, asm_id, is_winner)
         VALUES (?, ?, 'Assigned', ?, ?, ?, ?, ?, ?, 0)`,
        [code, code, retId, locId, bsm.id, zsm.id, rsm.id, asm.id]
      );
      await pool.query(
        `INSERT INTO customer_coupons (customer_id, coupon_id, amount, loan_number, retailer_id, location_id, bsm_id, asm_id, rsm_id, zsm_id)
         VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
        [custId, code, loan, retId, locId, bsm.id, asm.id, rsm.id, zsm.id]
      );
      ids.coupons.push(code);
    }
    return { label, zsm, rsm, asm, bsm, locId, prizes, scope: { BSM: locId, ASM: asm.id, RSM: rsm.id, ZSM: zsm.id } };
  }

  const fixtureBatchIds = async () => {
    if (!ids.hu.length) return [];
    const [rows] = await pool.query('SELECT batch_id FROM draw_batches WHERE zsm_id IN (?)', [ids.hu]);
    return rows.map((r) => r.batch_id);
  };

  try {
    console.log('--- pure helpers ---');
    check('levelResetLevels: BSM covers all four, ASM covers ASM/RSM/ZSM, ZSM only ZSM',
      levelResetLevels('BSM').join() === 'BSM,ASM,RSM,ZSM' && levelResetLevels('ASM').join() === 'ASM,RSM,ZSM'
      && levelResetLevels('RSM').join() === 'RSM,ZSM' && levelResetLevels('ZSM').join() === 'ZSM');
    check('confirm phrase is "REVERT ALL SILVER"', levelResetConfirmPhrase('BSM') === 'REVERT ALL SILVER');
    let badLevel = '';
    try { levelResetLevels('XYZ'); } catch (e) { badLevel = e.message; }
    check('unknown level refused', /Invalid draw level/.test(badLevel), badLevel);
    const prevFlag = process.env.DRAW_BULK_RESET_ENABLED;
    delete process.env.DRAW_BULK_RESET_ENABLED;
    const offByDefault = isBulkResetEnabled() === false;
    process.env.DRAW_BULK_RESET_ENABLED = 'true';
    const onWhenTrue = isBulkResetEnabled() === true;
    if (prevFlag === undefined) delete process.env.DRAW_BULK_RESET_ENABLED; else process.env.DRAW_BULK_RESET_ENABLED = prevFlag;
    check('DRAW_BULK_RESET_ENABLED defaults to false, "true" enables it', offByDefault && onWhenTrue);

    console.log('--- HTTP guards (runner server: DRAW_BULK_RESET_ENABLED unset) ---');
    const adminToken = jwt.sign({ id: 1, role: 'admin' }, JWT_SECRET, { expiresIn: '10m' });
    const opToken = jwt.sign({ id: 1, role: 'draw_operator', isSuperAdmin: false, username: 'Draw Operator', scope: 'draw_operator' }, JWT_SECRET, { expiresIn: '10m' });
    const body = { operationType: 'LEVEL_RESET_ALL', drawLevel: 'ZSM', reason: 'http guard check', confirmPhrase: 'REVERT ALL DIAMOND' };
    for (const ep of ['preview', 'execute']) {
      const op = await httpJson('POST', `/api/admin/draw-revert/${ep}`, opToken, body);
      check(`draw_operator -> 403 on ${ep}`, op.status === 403 && op.body?.code === 'FORBIDDEN', `${op.status} ${JSON.stringify(op.body)}`);
      const ad = await httpJson('POST', `/api/admin/draw-revert/${ep}`, adminToken, body);
      check(`flag off -> 403 on ${ep} (admin)`, ad.status === 403 && ad.body?.code === 'BULK_RESET_DISABLED', `${ad.status} ${JSON.stringify(ad.body)}`);
    }
    const st = await httpJson('GET', '/api/admin/draw-revert/level-reset-all/status', adminToken);
    check('flag off -> status says disabled, no buttons', st.status === 200 && st.body?.enabled === false && (st.body?.buttons || []).length === 0,
      `${st.status} ${JSON.stringify(st.body)}`);
    const stOp = await httpJson('GET', '/api/admin/draw-revert/level-reset-all/status', opToken);
    check('draw_operator -> 403 on status', stOp.status === 403, String(stOp.status));
    const legacy = await httpJson('POST', '/api/admin/draw-revert/preview', adminToken, { mode: 'LEVEL', zsmId: 472, drawLevel: 'BSM' });
    check('existing LEVEL preview still works with the flag off', legacy.status === 200 && legacy.body?.success === true, String(legacy.status));

    console.log('--- fixture campaign: 2 ZSMs, real draws BSM -> ASM -> RSM -> ZSM ---');
    const A = await buildCampaign('A');
    const B = await buildCampaign('B');
    const campaignIds = [A.zsm.id, B.zsm.id];
    const only = { testOnlyZsmIds: campaignIds };
    const draw = (c, lvl) => executeCompleteDrawBatch(pool, {
      drawLevel: lvl, zsmId: c.zsm.id, scopeId: c.scope[lvl], adminUserId: 1, testOnlyCampaignZsmIds: campaignIds,
    });
    for (const lvl of ['BSM', 'ASM', 'RSM', 'ZSM']) {
      for (const c of [A, B]) await draw(c, lvl);
    }
    const [[firstRun]] = await pool.query(
      "SELECT COUNT(*) b, SUM(total_winners_count) w FROM draw_batches WHERE zsm_id IN (?) AND status = 'COMPLETED'", [campaignIds]);
    check('8 batches / 10 winners drawn on the fixture campaign', Number(firstRun.b) === 8 && Number(firstRun.w) === 10, JSON.stringify(firstRun));

    const avail = await getLevelResetAvailability(pool, only);
    const btn = Object.fromEntries(avail.buttons.map((b) => [b.drawLevel, b.batchesToRevert]));
    check('availability: BSM 8, ASM 6, RSM 4, ZSM 2 batches', btn.BSM === 8 && btn.ASM === 6 && btn.RSM === 4 && btn.ZSM === 2, JSON.stringify(btn));

    const prev = await previewLevelResetAll(pool, 'ASM', only);
    const lvlRow = (p, l) => p.byLevel.find((x) => x.level === l);
    check('preview ASM: 6 batches, 6 winners, levels ASM/RSM/ZSM',
      prev.totalBatches === 6 && prev.totalWinners === 6 && prev.levels.join() === 'ASM,RSM,ZSM', JSON.stringify({ b: prev.totalBatches, w: prev.totalWinners }));
    check('preview per level and per ZSM: each level 2 batches, one per ZSM',
      ['ASM', 'RSM', 'ZSM'].every((l) => lvlRow(prev, l).batches === 2 && lvlRow(prev, l).by_zsm.map((z) => z.zsm_id).join() === campaignIds.join()));
    const restore = Object.fromEntries(prev.prizeRestore.map((p) => [p.prize_id, p.quantity_to_restore]));
    check('preview prize stock to restore: 1 of each ASM/RSM/ZSM prize per ZSM, no BSM prize',
      prev.prizeRestore.length === 6 && [A, B].every((c) => restore[c.prizes.ASM] === 1 && restore[c.prizes.RSM] === 1 && restore[c.prizes.ZSM] === 1 && !restore[c.prizes.BSM]),
      JSON.stringify(prev.prizeRestore));
    check('preview confirm phrase "REVERT ALL GOLD"', prev.confirmPhrase === 'REVERT ALL GOLD');

    const statusSnapshot = async () => {
      const [rows] = await pool.query('SELECT batch_id, status FROM draw_batches WHERE zsm_id IN (?) ORDER BY batch_id', [campaignIds]);
      const [[w]] = await pool.query('SELECT COUNT(*) n FROM winners WHERE batch_id IN (?)', [rows.map((r) => r.batch_id)]);
      const [inv] = await pool.query('SELECT prize_id, drawn_quantity FROM zsm_prize_inventory WHERE zsm_id IN (?) ORDER BY zsm_id, prize_id', [campaignIds]);
      return JSON.stringify({ rows, w: w.n, inv });
    };
    const base = { reason: 'fixture reset test run', adminId: 1, adminIp: '127.0.0.1', ...only };
    const before = await statusSnapshot();
    let errPhrase = '';
    try { await executeLevelResetAll(pool, { ...base, drawLevel: 'ASM', confirmPhrase: 'REVERT ALL SILVER' }); } catch (e) { errPhrase = e.message; }
    check('wrong confirmation phrase refused', /Type exactly: REVERT ALL GOLD/.test(errPhrase), errPhrase);
    let errReason = '';
    try { await executeLevelResetAll(pool, { ...base, reason: 'too short', drawLevel: 'ASM', confirmPhrase: 'REVERT ALL GOLD' }); } catch (e) { errReason = e.message; }
    check('reason under 10 characters refused', /at least 10 characters/.test(errReason), errReason);
    let errMid = '';
    try {
      await executeLevelResetAll(pool, { ...base, drawLevel: 'ASM', confirmPhrase: 'REVERT ALL GOLD', testOnlyFailAfterBatches: 3 });
    } catch (e) { errMid = e.message; }
    check('failure after 3 of 6 batches: whole operation rolled back, nothing reverted',
      /Test-only failure after 3/.test(errMid) && (await statusSnapshot()) === before, errMid);

    console.log('--- Revert ALL ASM ---');
    const resA = await executeLevelResetAll(pool, { ...base, drawLevel: 'ASM', confirmPhrase: 'REVERT ALL GOLD' });
    check('Revert ALL ASM: 6 batches / 6 winners reverted', resA.revertedCount === 6 && resA.totalWinnersReverted === 6, resA.message);
    const [lvlStatus] = await pool.query(
      'SELECT draw_level, status, COUNT(*) n FROM draw_batches WHERE zsm_id IN (?) GROUP BY draw_level, status', [campaignIds]);
    const st2 = Object.fromEntries(lvlStatus.map((r) => [`${r.draw_level}:${r.status}`, Number(r.n)]));
    check('BSM batches intact (2 COMPLETED), ASM/RSM/ZSM all REVERTED',
      st2['BSM:COMPLETED'] === 2 && st2['ASM:REVERTED'] === 2 && st2['RSM:REVERTED'] === 2 && st2['ZSM:REVERTED'] === 2
      && !st2['ASM:COMPLETED'] && !st2['RSM:COMPLETED'] && !st2['ZSM:COMPLETED'], JSON.stringify(st2));
    const [[liveW]] = await pool.query(
      'SELECT COUNT(*) n FROM winners w JOIN draw_batches b ON b.batch_id = w.batch_id WHERE b.zsm_id IN (?)', [campaignIds]);
    const [[revW]] = await pool.query(
      'SELECT COUNT(*) n FROM winners_reverted wr JOIN draw_batches b ON b.batch_id = wr.batch_id WHERE b.zsm_id IN (?)', [campaignIds]);
    check('4 BSM winners kept, 6 winners moved to winners_reverted', Number(liveW.n) === 4 && Number(revW.n) === 6, `${liveW.n}/${revW.n}`);
    const invOf = async (zsmId, prizeId) => {
      const [[r]] = await pool.query('SELECT drawn_quantity FROM zsm_prize_inventory WHERE zsm_id = ? AND prize_id = ?', [zsmId, prizeId]);
      const [[p]] = await pool.query('SELECT drawn_quantity FROM prizes WHERE id = ?', [prizeId]);
      return [Number(r.drawn_quantity), Number(p.drawn_quantity)];
    };
    let stockOk = true;
    for (const c of [A, B]) {
      for (const l of ['ASM', 'RSM', 'ZSM']) { const [z, p] = await invOf(c.zsm.id, c.prizes[l]); if (z !== 0 || p !== 0) stockOk = false; }
      const [zb, pb] = await invOf(c.zsm.id, c.prizes.BSM);
      if (zb !== 2 || pb !== 2) stockOk = false;
    }
    check('stock restored: ASM/RSM/ZSM prizes drawn 0 (ZSM inventory + prizes), BSM prize still drawn 2', stockOk);
    const [summaryRows] = await pool.query(
      "SELECT * FROM draw_revert_audit_logs WHERE batch_id LIKE ? AND reason LIKE ?", ['LEVEL_RESET_ALL:ASM:%', '%fixture reset test run%']);
    const sum = summaryRows[0];
    const sumJson = sum ? JSON.parse(sum.archived_winners_json || '{}') : {};
    check('one campaign-wide audit entry: LEVEL_RESET_ALL ASM, levels ASM+RSM+ZSM, 6 winners, admin + reason',
      summaryRows.length === 1 && sum.draw_level === 'ASM+RSM+ZSM' && Number(sum.affected_winners_count) === 6
      && sumJson.operation === 'LEVEL_RESET_ALL' && sumJson.counts?.ASM?.batches === 2 && /^\[LEVEL_RESET_ALL ASM\] fixture reset test run/.test(sum.reason)
      && Number(sum.admin_id) === 1, JSON.stringify(sum && { draw_level: sum.draw_level, w: sum.affected_winners_count, reason: sum.reason }));
    const after = await getLevelResetAvailability(pool, only);
    const btn2 = Object.fromEntries(after.buttons.map((b) => [b.drawLevel, b.batchesToRevert]));
    check('afterwards ASM/RSM/ZSM buttons have nothing to revert (disabled), BSM has 2',
      btn2.BSM === 2 && btn2.ASM === 0 && btn2.RSM === 0 && btn2.ZSM === 0, JSON.stringify(btn2));
    let errEmpty = '';
    try { await executeLevelResetAll(pool, { ...base, drawLevel: 'ZSM', confirmPhrase: 'REVERT ALL DIAMOND' }); } catch (e) { errEmpty = e.message; }
    check('nothing left to revert at ZSM -> refused', /^Nothing to revert/.test(errEmpty), errEmpty);

    const progress = async () => {
      const scopes = await loadCampaignScopes(pool, ['BSM', 'ASM', 'RSM', 'ZSM'], undefined, campaignIds);
      return Object.fromEntries(['BSM', 'ASM', 'RSM', 'ZSM'].map((l) => {
        const p = summarizeCampaignLevel(l, scopes[l] || []);
        return [l, `${p.completed}/${p.total}`];
      }));
    };
    const p1 = await progress();
    check('campaign progress after Revert ALL ASM: BSM 2/2, ASM 0/2, RSM 0/2, ZSM 0/2',
      p1.BSM === '2/2' && p1.ASM === '0/2' && p1.RSM === '0/2' && p1.ZSM === '0/2', JSON.stringify(p1));

    console.log('--- the reverted scopes can be drawn again ---');
    let redrawOk = true;
    for (const lvl of ['ASM', 'RSM', 'ZSM']) {
      for (const c of [A, B]) {
        try { const r = await draw(c, lvl); if (!r?.batch_id) redrawOk = false; } catch (e) { redrawOk = false; console.error(`    redraw ${lvl} ${c.label}: ${e.message}`); }
      }
    }
    check('ASM/RSM/ZSM of both ZSMs drawn again after the reset', redrawOk);
    const p2 = await progress();
    check('campaign progress after redraw: all levels 2/2', ['BSM', 'ASM', 'RSM', 'ZSM'].every((l) => p2[l] === '2/2'), JSON.stringify(p2));

    console.log('--- Revert ALL BSM ---');
    const prevB = await previewLevelResetAll(pool, 'BSM', only);
    check('preview BSM: 8 active batches (REVERTED ones skipped), 6 already reverted',
      prevB.totalBatches === 8 && prevB.alreadyRevertedSkipped === 6, JSON.stringify({ b: prevB.totalBatches, s: prevB.alreadyRevertedSkipped }));
    const resB = await executeLevelResetAll(pool, { ...base, drawLevel: 'BSM', confirmPhrase: 'REVERT ALL SILVER' });
    check('Revert ALL BSM: 8 batches / 10 winners reverted', resB.revertedCount === 8 && resB.totalWinnersReverted === 10, resB.message);
    const [[stillActive]] = await pool.query(
      "SELECT COUNT(*) n FROM draw_batches WHERE zsm_id IN (?) AND status <> 'REVERTED'", [campaignIds]);
    const [[liveW2]] = await pool.query(
      'SELECT COUNT(*) n FROM winners w JOIN draw_batches b ON b.batch_id = w.batch_id WHERE b.zsm_id IN (?)', [campaignIds]);
    const [[drawnLeft]] = await pool.query(
      'SELECT COALESCE(SUM(drawn_quantity), 0) n FROM zsm_prize_inventory WHERE zsm_id IN (?)', [campaignIds]);
    check('everything reverted: no active batch, no live winner, all fixture stock back to 0 drawn',
      Number(stillActive.n) === 0 && Number(liveW2.n) === 0 && Number(drawnLeft.n) === 0, JSON.stringify({ a: stillActive.n, w: liveW2.n, d: drawnLeft.n }));
    const p3 = await progress();
    check('campaign progress after Revert ALL BSM: BSM 0/2 and every level 0',
      ['BSM', 'ASM', 'RSM', 'ZSM'].every((l) => p3[l] === '0/2'), JSON.stringify(p3));
    let bsmRedraw = '';
    try { const r = await draw(A, 'BSM'); bsmRedraw = r?.batch_id ? 'ok' : 'no batch'; } catch (e) { bsmRedraw = e.message; }
    check('BSM location can be drawn again after Revert ALL BSM', bsmRedraw === 'ok', bsmRedraw);
  } finally {
    // Cleanup: every row this suite created (fixture ZSMs only)
    const q = (sql, p) => pool.query(sql, p).catch((e) => console.error('cleanup:', e.message));
    const batches = await fixtureBatchIds().catch(() => []);
    if (batches.length) {
      await q('DELETE FROM winners WHERE batch_id IN (?)', [batches]);
      await q('DELETE FROM winners_reverted WHERE batch_id IN (?)', [batches]);
      await q('DELETE FROM draw_batch_proofs WHERE batch_id IN (?)', [batches]);
      await q('DELETE FROM draw_revert_audit_logs WHERE batch_id IN (?)', [batches]);
      await q('DELETE FROM draw_audits WHERE draw_hash IN (?)', [batches]);
      await q('DELETE FROM draw_batches WHERE batch_id IN (?)', [batches]);
    }
    await q("DELETE FROM draw_revert_audit_logs WHERE batch_id LIKE 'LEVEL_RESET_ALL:%' AND reason LIKE ?", ['%fixture reset test run%']);
    if (ids.cust.length) await q('DELETE FROM customer_coupons WHERE customer_id IN (?)', [ids.cust]);
    if (ids.coupons.length) await q('DELETE FROM coupons WHERE id IN (?)', [ids.coupons]);
    if (ids.cust.length) await q('DELETE FROM customers WHERE id IN (?)', [ids.cust]);
    if (ids.prize.length) {
      await q('DELETE FROM draw_audits WHERE prize_id IN (?)', [ids.prize]);
      await q('DELETE FROM zsm_prize_inventory WHERE prize_id IN (?)', [ids.prize]);
    }
    if (ids.hu.length) await q('DELETE FROM zsm_draw_rules WHERE zsm_id IN (?)', [ids.hu]);
    if (ids.ret.length) await q('DELETE FROM retailers WHERE id IN (?)', [ids.ret]);
    if (ids.loc.length) {
      await q('DELETE FROM bsm_locations WHERE location_id IN (?)', [ids.loc]);
      await q('DELETE FROM locations WHERE id IN (?)', [ids.loc]);
    }
    if (ids.prize.length) await q('DELETE FROM prizes WHERE id IN (?)', [ids.prize]);
    for (const id of [...ids.hu].reverse()) await q('DELETE FROM hierarchy_users WHERE id = ?', [id]);
    const [[left]] = await pool.query('SELECT COUNT(*) n FROM hierarchy_users WHERE name LIKE ?', [`${tag}%`]);
    check('cleanup: no fixture rows left', Number(left.n) === 0, String(left.n));
    await pool.end();
  }

  console.log(`\nRESULTS: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error('❌ [FAIL] FATAL', e); process.exit(1); });
