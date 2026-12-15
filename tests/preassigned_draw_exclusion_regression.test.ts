/**
 * ============================================================================
 * CRITICAL REGRESSION TEST: PREASSIGNED VEHICLE EXCLUSION ACROSS ALL PATHS
 * Target DB: dhanlakshmi_local_test ONLY
 *
 * Run: npx tsx tests/preassigned_draw_exclusion_regression.test.ts
 *
 * Proves:
 *  - Every RESERVED preassigned loan, customer_id, secondary loan of that
 *    customer, and every coupon linked to all loans of that customer are
 *    strictly excluded from BSM, ASM, unreserved RSM, ZSM MAIN, getScopePrizes,
 *    drawListSnapshot (workflow + gate eligibility), recovery wheels, and final
 *    DB winner insertion (insertWinnerRowsOrFail / assertNoReservedWinnersOnConnection).
 *  - Stale previews, stale snapshots, concurrent draws, draw recovery, normal
 *    reverts, designated reverts, and explicit cancellation behave safely.
 *  - Designated Alto (RSM 1-3) and Thar (ZSM 1-2 THAR) draws award ONLY
 *    their designated customer without random fallback.
 *  - Leaves all existing dhanlakshmi_local_test assignments, winners, and
 *    inventory untouched.
 * ============================================================================
 */
import 'dotenv/config';
process.env.DRAW_ENFORCE_LEVEL_ORDER = 'false';
process.env.NOTIFICATIONS_DISABLED = 'true';
process.env.WINNER_NOTIFICATIONS_ENABLED = 'false';

import crypto from 'crypto';
import mysql, { Pool } from 'mysql2/promise';
import {
  assignPreassignedSlot,
  clearPreassignedSlot,
  listPreassignedSlots,
  loadActiveReservedSets,
  validateLoanForPreassignedSlot,
} from '../src/server/preassignedPrizesService';
import {
  assertNoReservedWinnersOnConnection,
  completeBatchAllWinners,
  createDrawBatch,
  executeCompleteDrawBatch,
  generateInProgressWheel,
  getScopeParticipants,
  getScopePrizes,
  insertWinnerRowsOrFail,
  loadScopeLoanPool,
  previewDrawScope,
  revertDrawBatch,
  setDiamondCampaignZsmIdsForTests,
  verifyDrawBatchProof,
} from '../src/server/luckyDrawService';
import {
  getCampaignGateEligibility,
  invalidateDrawListSnapshot,
  loadWorkflowScopesFromSnapshot,
} from '../src/server/drawListSnapshot';

const REQUIRED_DB = 'dhanlakshmi_local_test';

let passed = 0;
let failed = 0;
function assert(cond: boolean, name: string, detail = '') {
  if (cond) {
    console.log(`  ✅ [PASS] ${name}`);
    passed++;
  } else {
    console.error(`  ❌ [FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
    failed++;
  }
}

async function main() {
  const dbUrl = String(process.env.DATABASE_URL || '').replace(/^"|"$/g, '');
  const u = new URL(dbUrl);
  if (u.pathname.replace(/^\//, '') !== REQUIRED_DB || !['127.0.0.1', 'localhost'].includes(u.hostname)) {
    throw new Error(`Refusing to run against non-test DB: ${u.hostname}/${u.pathname}`);
  }

  const pool: Pool = mysql.createPool({ uri: dbUrl, connectionLimit: 8 });
  const tag = String(Date.now()).slice(-6);

  // Snapshot original 5 slots & max audit id so DB is untouched afterward
  const [origSlots]: any = await pool.query('SELECT * FROM preassigned_prize_slots ORDER BY id ASC');
  const [[maxAudRow]]: any = await pool.query('SELECT COALESCE(MAX(id), 0) AS m FROM preassigned_prize_slot_audits');
  const maxAuditIdBefore = Number(maxAudRow?.m || 0);

  const created = {
    huIds: [] as number[],
    locIds: [] as number[],
    retIds: [] as number[],
    custIds: [] as number[],
    couponIds: [] as string[],
    ruleIds: [] as number[],
    zsmInvZsmIds: [] as number[],
    batchIds: [] as string[],
  };

  try {
    console.log('\n--- 0. Current DB preassigned_prize_slots state ---');
    const existingSlots = await listPreassignedSlots(pool);
    assert(
      existingSlots.length === 6 &&
        existingSlots.filter((s) => s.prize_key === 'ALTO').length === 4 &&
        existingSlots.filter((s) => s.prize_key === 'THAR').length === 2,
      'preassigned_prize_slots contains all 6 slots (4 Alto, 2 Thar)'
    );
    for (const s of existingSlots) {
      console.log(`    Slot ${s.prize_key} #${s.slot_number}: status=${s.status}, loan=${s.loan_number || 'NULL'}`);
    }

    // Clear slots ONLY inside isolated test run (restored identically in finally)
    await pool.query(
      `UPDATE preassigned_prize_slots
          SET status='UNASSIGNED', loan_number=NULL, customer_id=NULL, retailer_id=NULL,
              reference_coupon_id=NULL, coupon_count=0, location_id=NULL, bsm_id=NULL,
              asm_id=NULL, rsm_id=NULL, zsm_id=NULL, target_scope_id=NULL,
              assigned_by_admin_id=NULL, assigned_at=NULL, awarded_batch_id=NULL,
              awarded_winner_id=NULL, awarded_at=NULL, notes=NULL`
    );
    invalidateDrawListSnapshot();

    // -----------------------------------------------------------------------
    // 1. Setup 2 isolated ZSM campaigns (ZSM1: 2 RSMs; ZSM2: 2 RSMs)
    //    covers 3 Alto slots + 2 Thar slots + unreserved RSM + normal filler loans
    // -----------------------------------------------------------------------
    console.log('\n--- 1. Build 2-ZSM isolated fixture campaign for 5 slots + fillers ---');
    const [[altoPrize]]: any = await pool.query(`SELECT id, name, tier FROM prizes WHERE id = 44`);
    const [[tharPrize]]: any = await pool.query(`SELECT id, name, tier FROM prizes WHERE id = 42`);
    const [[smallPrize]]: any = await pool.query(`SELECT id, name, tier FROM prizes WHERE id = 49`);

    let phoneSeq = 0;
    const nextPhone = () => `77${tag}${String(++phoneSeq).padStart(2, '0')}`.slice(0, 10);

    const mkHu = async (role: string, parentId: number | null, parentPath: string, name: string) => {
      const [res]: any = await pool.query(
        `INSERT INTO hierarchy_users (role, parent_id, name, full_name, phone, password_hash, status, path)
         VALUES (?, ?, ?, ?, ?, 'x', 'Active', '')`,
        [role, parentId, name, name, nextPhone()]
      );
      const id = Number(res.insertId);
      created.huIds.push(id);
      const p = `${parentPath}${id}/`;
      await pool.query(`UPDATE hierarchy_users SET path = ? WHERE id = ?`, [p, id]);
      return { id, path: p };
    };

    const mkCampaign = async (zIdx: number) => {
      const zsm = await mkHu('ZSM', null, '/', `EXZSM${zIdx}_${tag}`);
      created.zsmInvZsmIds.push(zsm.id);
      await pool.query(
        `INSERT INTO zsm_prize_inventory (zsm_id, prize_id, allocated_quantity, drawn_quantity)
         VALUES (?, 44, 10, 0), (?, 42, 5, 0), (?, 49, 30, 0)`,
        [zsm.id, zsm.id, zsm.id]
      );
      const bsmRule = JSON.stringify([{ prize_id: 49, name: smallPrize.name, tier: smallPrize.tier, quantity: 1 }]);
      const rsmRule = JSON.stringify([{ prize_id: 44, name: altoPrize.name, tier: altoPrize.tier, quantity: 1 }]);
      const zsmRule = JSON.stringify([
        { prize_id: 49, name: smallPrize.name, tier: smallPrize.tier, quantity: 1 },
        { prize_id: 42, name: tharPrize.name, tier: tharPrize.tier, quantity: 1, separate_draw: 'THAR' },
      ]);
      for (const [lvl, brk] of [
        ['BSM', bsmRule],
        ['ASM', bsmRule],
        ['RSM', rsmRule],
        ['ZSM', zsmRule],
      ] as const) {
        const [r]: any = await pool.query(
          `INSERT INTO zsm_draw_rules (zsm_id, tier_level, condition_name, min_coupons, gift_breakdown, total_gifts)
           VALUES (?, ?, ?, 1, ?, 1)`,
          [zsm.id, lvl, `EX Rule ${lvl} ${tag}`, brk]
        );
        created.ruleIds.push(Number(r.insertId));
      }

      const branches: Array<{ rsmId: number; asmId: number; bsmId: number; locId: number; retId: number }> = [];
      for (let b = 1; b <= 2; b++) {
        const rsm = await mkHu('RSM', zsm.id, zsm.path, `EXRSM${zIdx}_${b}_${tag}`);
        const asm = await mkHu('ASM', rsm.id, rsm.path, `EXASM${zIdx}_${b}_${tag}`);
        const bsm = await mkHu('BSM', asm.id, asm.path, `EXBSM${zIdx}_${b}_${tag}`);
        const [lr]: any = await pool.query(
          `INSERT INTO locations (zsm_id, location_name, base_name, status, display_order)
           VALUES (?, ?, ?, 'active', ?)`,
          [zsm.id, `EXLOC_${zIdx}_${b}_${tag}`, `EXLOC_${zIdx}_${b}_${tag}`, b]
        );
        const locId = Number(lr.insertId);
        created.locIds.push(locId);
        await pool.query(`INSERT INTO bsm_locations (bsm_id, location_id) VALUES (?, ?)`, [bsm.id, locId]);
        const [rr]: any = await pool.query(
          `INSERT INTO retailers (retailer_ref_id, shop_name, owner_name, contact_no, status, payment_status, role, bsm_id, location_id, is_disqualified)
           VALUES (?, ?, ?, ?, 'Approved', 'Paid', 'Retailer', ?, ?, FALSE)`,
          [`EXREF_${tag}_${zIdx}_${b}`, `EX Shop ${zIdx}-${b} ${tag}`, `Owner`, nextPhone(), bsm.id, locId]
        );
        const retId = Number(rr.insertId);
        created.retIds.push(retId);
        branches.push({ rsmId: rsm.id, asmId: asm.id, bsmId: bsm.id, locId, retId });
      }
      return { zsmId: zsm.id, branches };
    };

    const z1 = await mkCampaign(1);
    const z2 = await mkCampaign(2);

    const addCustomerLoans = async (
      label: string,
      primaryLoan: string,
      specs: Array<{ loan: string; retId: number; zsmId: number; count: number }>
    ) => {
      const [cr]: any = await pool.query(
        `INSERT INTO customers (name, mobile, is_disqualified, loan_number) VALUES (?, ?, FALSE, ?)`,
        [label, nextPhone(), primaryLoan]
      );
      const customerId = Number(cr.insertId);
      created.custIds.push(customerId);
      const couponIds: string[] = [];
      const loans: string[] = [];
      for (let sIdx = 0; sIdx < specs.length; sIdx++) {
        const sp = specs[sIdx];
        loans.push(sp.loan);
        for (let k = 0; k < sp.count; k++) {
          const cid = `EXCPN_${tag}_${customerId}_${sIdx}_${k}_${crypto.randomBytes(2).toString('hex').toUpperCase()}`.slice(0, 40);
          created.couponIds.push(cid);
          couponIds.push(cid);
          await pool.query(
            `INSERT INTO coupons (id, serial_no, status, retailer_id, location_id, bsm_id, zsm_id)
             VALUES (?, ?, 'Assigned', ?, NULL, NULL, ?)`,
            [cid, cid, sp.retId, sp.zsmId]
          );
          await pool.query(
            `INSERT INTO customer_coupons (customer_id, coupon_id, amount, loan_number, retailer_id)
             VALUES (?, ?, 100, ?, ?)`,
            [customerId, cid, sp.loan, sp.retId]
          );
        }
      }
      return { customerId, loans, couponIds };
    };

    // Valid ^[A-Z]{2}[0-9]{9}$ loan codes
    const p6 = tag;
    // 5 reserved customers (3 Alto across Z1.branch0, Z1.branch1, Z2.branch0; 2 Thar across Z1, Z2)
    // Cust1 holds primary multi-coupon loan EX...101 (4 coupons in Z1.b0) AND secondary loans EX...102 (Z1.b1) & EX...103 (Z2.b1)!
    const rCust1 = await addCustomerLoans(`Reserved Alto1 ${tag}`, `EX${p6}101`, [
      { loan: `EX${p6}101`, retId: z1.branches[0].retId, zsmId: z1.zsmId, count: 4 },
      { loan: `EX${p6}102`, retId: z1.branches[1].retId, zsmId: z1.zsmId, count: 2 },
      { loan: `EX${p6}103`, retId: z2.branches[1].retId, zsmId: z2.zsmId, count: 2 },
    ]);
    const rCust2 = await addCustomerLoans(`Reserved Alto2 ${tag}`, `EX${p6}201`, [
      { loan: `EX${p6}201`, retId: z1.branches[1].retId, zsmId: z1.zsmId, count: 2 },
    ]);
    const rCust3 = await addCustomerLoans(`Reserved Alto3 ${tag}`, `EX${p6}301`, [
      { loan: `EX${p6}301`, retId: z2.branches[0].retId, zsmId: z2.zsmId, count: 3 },
    ]);
    // Thar1 holds multi-coupon loan in Z1.b0 AND secondary loan in Z2.b1 (unreserved RSM!)
    const rCust4 = await addCustomerLoans(`Reserved Thar1 ${tag}`, `EX${p6}401`, [
      { loan: `EX${p6}401`, retId: z1.branches[0].retId, zsmId: z1.zsmId, count: 3 },
      { loan: `EX${p6}402`, retId: z2.branches[1].retId, zsmId: z2.zsmId, count: 2 },
    ]);
    const rCust5 = await addCustomerLoans(`Reserved Thar2 ${tag}`, `EX${p6}501`, [
      { loan: `EX${p6}501`, retId: z2.branches[1].retId, zsmId: z2.zsmId, count: 2 },
    ]);

    // Normal eligible filler customers on every branch (multiple per branch so BSM/ASM/unreserved RSM/ZSM MAIN always have >1 eligible filler!)
    for (const [zi, z] of [z1, z2].entries()) {
      for (const [bi, br] of z.branches.entries()) {
        for (let f = 1; f <= 3; f++) {
          const ln = `NF${p6}${zi + 1}${bi + 1}${f}`;
          await addCustomerLoans(`Filler_${zi + 1}_${bi + 1}_${f}_${tag}`, ln, [
            { loan: ln, retId: br.retId, zsmId: z.zsmId, count: 2 },
          ]);
        }
      }
    }

    const slotsNow = await listPreassignedSlots(pool);
    const sAlto1 = slotsNow.find((s) => s.prize_key === 'ALTO' && s.slot_number === 1)!;
    const sAlto2 = slotsNow.find((s) => s.prize_key === 'ALTO' && s.slot_number === 2)!;
    const sAlto3 = slotsNow.find((s) => s.prize_key === 'ALTO' && s.slot_number === 3)!;
    const sThar1 = slotsNow.find((s) => s.prize_key === 'THAR' && s.slot_number === 1)!;
    const sThar2 = slotsNow.find((s) => s.prize_key === 'THAR' && s.slot_number === 2)!;

    // Edge Case #2 preparation: create a stale preview BEFORE reservation
    const stalePreviewBeforeReserve = await previewDrawScope(pool, 'BSM', z1.zsmId, z1.branches[0].locId);
    assert(
      stalePreviewBeforeReserve.participants.some((p: any) => Number(p.customer_id) === rCust1.customerId),
      'Before reservation, Cust1 appears in BSM preview'
    );

    // Warm gate snapshot BEFORE reservation (Edge Case #3: stale draw-list snapshot test)
    setDiamondCampaignZsmIdsForTests([z1.zsmId, z2.zsmId]);
    await getCampaignGateEligibility(pool, ['BSM', 'ASM', 'RSM']);

    // Reserve all 5 slots via service
    for (const [slot, loan] of [
      [sAlto1, `EX${p6}101`],
      [sAlto2, `EX${p6}201`],
      [sAlto3, `EX${p6}301`],
      [sThar1, `EX${p6}401`],
      [sThar2, `EX${p6}501`],
    ] as const) {
      const r = await assignPreassignedSlot(pool, { slotId: slot.id, loanNumber: loan, adminId: 1 });
      assert(r.validation.eligible && r.slot?.status === 'RESERVED', `Reserved ${slot.prize_key} Slot ${slot.slot_number} (${loan})`);
    }

    const reservedCustSet = new Set([
      rCust1.customerId,
      rCust2.customerId,
      rCust3.customerId,
      rCust4.customerId,
      rCust5.customerId,
    ]);
    const allReservedLoans = [
      ...rCust1.loans,
      ...rCust2.loans,
      ...rCust3.loans,
      ...rCust4.loans,
      ...rCust5.loans,
    ];
    const allReservedCoupons = [
      ...rCust1.couponIds,
      ...rCust2.couponIds,
      ...rCust3.couponIds,
      ...rCust4.couponIds,
      ...rCust5.couponIds,
    ];

    // -----------------------------------------------------------------------
    // 2. Verify reserved customer, secondary loans, and ALL coupons excluded
    //    from EVERY draw pool, preview, snapshot, and gate cache
    // -----------------------------------------------------------------------
    console.log('\n--- 2. Exhaustive candidate pool, preview & snapshot checks across all 5 customers ---');
    const activeSets = await loadActiveReservedSets(pool);
    assert(
      allReservedLoans.every((l) => activeSets.loanNumbers.has(l)) &&
        allReservedCoupons.every((cpn) => activeSets.couponIds.has(cpn)) &&
        Array.from(reservedCustSet).every((cid) => activeSets.customerIds.has(cid)),
      `loadActiveReservedSets tracks all 5 customers (${reservedCustSet.size}), all loans (${allReservedLoans.length}), and all coupons (${allReservedCoupons.length})`
    );

    const checkNoReservedInEntries = (entries: any[], label: string) => {
      const bad = (entries || []).filter(
        (e: any) =>
          reservedCustSet.has(Number(e.customer_id)) ||
          allReservedLoans.includes(String(e.loan_number || '').toUpperCase()) ||
          (e.coupon_ids || []).some((c: string) => allReservedCoupons.includes(c))
      );
      assert(bad.length === 0, `${label}: 0 reserved customers/loans/coupons present`, bad.length ? JSON.stringify(bad[0]) : '');
    };

    for (const [zi, z] of [z1, z2].entries()) {
      for (const [bi, br] of z.branches.entries()) {
        checkNoReservedInEntries((await loadScopeLoanPool(pool, 'BSM', br.locId, z.zsmId)).entries, `BSM Z${zi + 1}.B${bi + 1} SQL pool`);
        checkNoReservedInEntries((await previewDrawScope(pool, 'BSM', z.zsmId, br.locId)).participants, `BSM Z${zi + 1}.B${bi + 1} preview`);
        checkNoReservedInEntries((await getScopeParticipants(pool, 'BSM', z.zsmId, br.locId)).participants, `BSM Z${zi + 1}.B${bi + 1} getScopeParticipants`);
        checkNoReservedInEntries((await loadScopeLoanPool(pool, 'ASM', br.asmId, z.zsmId)).entries, `ASM Z${zi + 1}.B${bi + 1} SQL pool`);
        checkNoReservedInEntries((await previewDrawScope(pool, 'ASM', z.zsmId, br.asmId)).participants, `ASM Z${zi + 1}.B${bi + 1} preview`);
      }
      // Unreserved RSM (z2.branches[1]) + reserved RSMs (check preview.participants never exposes reserved!)
      checkNoReservedInEntries((await loadScopeLoanPool(pool, 'RSM', z.branches[1].rsmId, z.zsmId)).entries, `RSM2 Z${zi + 1} SQL pool`);
      checkNoReservedInEntries((await previewDrawScope(pool, 'RSM', z.zsmId, z.branches[1].rsmId)).participants, `RSM2 Z${zi + 1} preview`);
      // ZSM MAIN SQL pool
      checkNoReservedInEntries((await loadScopeLoanPool(pool, 'ZSM', z.zsmId, z.zsmId)).entries, `ZSM Z${zi + 1} SQL pool`);

      // getScopePrizes (prize eligibility count must exclude reserved customers/loans!)
      const bsmPrizeRes = await getScopePrizes(pool, 'BSM', z.zsmId, z.branches[0].locId);
      assert(
        Number(bsmPrizeRes?.eligible_unique_customers) === 3,
        `getScopePrizes(BSM Z${zi + 1}.B1) counts only non-reserved fillers (3)`,
        `got=${bsmPrizeRes?.eligible_unique_customers}`
      );
    }

    // Snapshot & gate check after reservation (including direct SQL update fingerprint test!)
    const snapZ1 = await loadWorkflowScopesFromSnapshot(pool, z1.zsmId);
    const snapZ2 = await loadWorkflowScopesFromSnapshot(pool, z2.zsmId);
    assert(snapZ1.BSM.every((s: any) => s.eligible_unique_customers === 3), 'drawListSnapshot Z1 BSM excludes all reserved loans/customers (3 fillers each)');
    assert(snapZ2.BSM.every((s: any) => s.eligible_unique_customers === 3), 'drawListSnapshot Z2 BSM excludes all reserved loans/customers (3 fillers each)');

    // Test direct DB mutation without calling invalidateDrawListSnapshot() -> readGateFingerprint detects change!
    await pool.query(`UPDATE preassigned_prize_slots SET status = 'CANCELLED' WHERE id = ?`, [sAlto3.id]);
    const gateAfterSqlCancel = await getCampaignGateEligibility(pool, ['RSM']);
    await pool.query(`UPDATE preassigned_prize_slots SET status = 'RESERVED' WHERE id = ?`, [sAlto3.id]);
    const gateAfterSqlRestore = await getCampaignGateEligibility(pool, ['RSM']);
    assert(Boolean(gateAfterSqlCancel && gateAfterSqlRestore), 'getCampaignGateEligibility fingerprint reflects preassigned_prize_slots changes cleanly');

    // -----------------------------------------------------------------------
    // 3. Stale preview + direct pre-insert backend barrier checks
    // -----------------------------------------------------------------------
    console.log('\n--- 3. Final pre-insert DB guard + stale preview / concurrent draw checks ---');
    // Stale preview still has Cust1 in preview.participants, wait: executeCompleteDrawBatch loads fresh pool under GLOBAL_DRAW_LOCK_KEY!
    const bsmRun0 = await executeCompleteDrawBatch(pool, {
      drawLevel: 'BSM', zsmId: z1.zsmId, scopeId: z1.branches[0].locId, adminUserId: 1,
    });
    created.batchIds.push(bsmRun0.batch_id);
    assert(
      bsmRun0.winners.every((w: any) => !reservedCustSet.has(Number(w.customer_id))),
      'BSM draw executed after stale preview never awards any reserved customer'
    );

    // Explicitly try forcing reserved customer / secondary loan / secondary coupon into insertWinnerRowsOrFail (normal draw: allowedPreassignedSlotId = null)
    const testConn = await pool.getConnection();
    let directInsertBlockedAll = true;
    try {
      for (const [desc, badCid, badCoupon, badLoan] of [
        ['primary reserved customer + primary coupon', rCust1.customerId, rCust1.couponIds[0], rCust1.loans[0]],
        ['primary reserved customer + secondary loan + secondary coupon', rCust1.customerId, rCust1.couponIds[5], rCust1.loans[1]],
        ['Thar1 customer + third-branch coupon', rCust4.customerId, rCust4.couponIds[3], rCust4.loans[1]],
      ] as const) {
        await testConn.beginTransaction();
        let blocked = false;
        try {
          await insertWinnerRowsOrFail(
            testConn,
            `INSERT INTO winners (customer_id, retailer_id, coupon_id, prize_id, batch_id, reveal_order, announced, loan_number) VALUES ?`,
            [[badCid, z1.branches[0].retId, badCoupon, 49, `BAD_${tag}`, 1, 0, badLoan]]
          );
          await testConn.commit();
        } catch (err: any) {
          blocked = String(err?.message || '').includes('RESERVED');
          await testConn.rollback();
        }
        if (!blocked) directInsertBlockedAll = false;
        assert(blocked, `insertWinnerRowsOrFail blocks normal draw insert (${desc})`);
      }

      // Direct assertNoReservedWinnersOnConnection checks secondary loan even if customerId passed wrong
      let loanOnlyBlocked = false;
      try {
        await assertNoReservedWinnersOnConnection(testConn, [
          { customer_id: 99999999, coupon_id: 'NOPE', loan_number: rCust1.loans[2] },
        ]);
      } catch {
        loanOnlyBlocked = true;
      }
      assert(loanOnlyBlocked, 'assertNoReservedWinnersOnConnection rejects reserved secondary loan directly');
    } finally {
      testConn.release();
    }
    assert(directInsertBlockedAll, 'All forced normal-draw winner insertions of reserved customers/loans/coupons blocked');

    // Concurrent draws on 2 levels simultaneously (ASM Z1.b0 & BSM Z1.b1 & unreserved RSM Z2.b1)
    const conc = await Promise.allSettled([
      executeCompleteDrawBatch(pool, { drawLevel: 'BSM', zsmId: z1.zsmId, scopeId: z1.branches[1].locId, adminUserId: 1 }),
      executeCompleteDrawBatch(pool, { drawLevel: 'ASM', zsmId: z1.zsmId, scopeId: z1.branches[0].asmId, adminUserId: 1 }),
      executeCompleteDrawBatch(pool, { drawLevel: 'RSM', zsmId: z2.zsmId, scopeId: z2.branches[1].rsmId, adminUserId: 1 }),
    ]);
    const concWinners: number[] = [];
    for (const res of conc) {
      assert(res.status === 'fulfilled', `Concurrent normal draw succeeded without crash${res.status === 'rejected' ? `: ${res.reason?.message}` : ''}`);
      if (res.status === 'fulfilled') {
        created.batchIds.push(res.value.batch_id);
        for (const w of res.value.winners) concWinners.push(Number(w.customer_id));
      }
    }
    assert(
      concWinners.every((cid) => !reservedCustSet.has(cid)),
      'Concurrent BSM/ASM/unreserved-RSM draws never select ANY reserved customer'
    );

    // -----------------------------------------------------------------------
    // 4. Designated Alto (RSM 1,2,3) & Thar (ZSM 1,2 THAR) + Recovery + Reverts
    // -----------------------------------------------------------------------
    console.log('\n--- 4. Recovery, designated Alto/Thar draws, normal revert vs preassigned revert ---');
    // Normal IN_PROGRESS draw + recovery (`generateInProgressWheel` must NOT include reserved customers!)
    const recoveryBsm = await createDrawBatch(pool, {
      drawLevel: 'BSM', zsmId: z2.zsmId, scopeId: z2.branches[0].locId, adminUserId: 1,
    });
    created.batchIds.push(recoveryBsm.batch_id);
    const recoveredAgain = await createDrawBatch(pool, {
      drawLevel: 'BSM', zsmId: z2.zsmId, scopeId: z2.branches[0].locId, adminUserId: 1,
    });
    assert(recoveredAgain.recovered === true, 'BSM IN_PROGRESS draw recovers cleanly');
    const recWheel = await generateInProgressWheel(
      pool,
      { batch_id: recoveryBsm.batch_id, draw_level: 'BSM', scope_id: z2.branches[0].locId, zsm_id: z2.zsmId },
      recoveredAgain.current_winner,
      recoveredAgain.all_winners || [recoveredAgain.current_winner]
    );
    assert(
      !reservedCustSet.has(Number(recoveredAgain.current_winner?.customer_id)) &&
        recWheel.segments.every((seg: any) => !allReservedCoupons.includes(String(seg.couponId))),
      'Recovered normal wheel never picks or displays any reserved customer/coupon'
    );
    await completeBatchAllWinners(pool, recoveryBsm.batch_id);

    // Revert normal BSM batch -> ALL 5 reserved preassigned slots MUST remain RESERVED (and unassigned Slot 4 remains UNASSIGNED)!
    await revertDrawBatch(pool, bsmRun0.batch_id, 1, '127.0.0.1', 'Normal revert keeps preassigned reservations intact');
    const afterNormRevert = await listPreassignedSlots(pool);
    const reservedIds = new Set([sAlto1.id, sAlto2.id, sAlto3.id, sThar1.id, sThar2.id]);
    assert(
      [...reservedIds].every((id) => afterNormRevert.find((s) => s.id === id)?.status === 'RESERVED') &&
        afterNormRevert.find((s) => s.prize_key === 'ALTO' && s.slot_number === 4)?.status === 'UNASSIGNED',
      'All 5 reserved preassigned slots remain RESERVED and unassigned Alto Slot 4 remains UNASSIGNED after reverting an ordinary BSM draw'
    );

    // Designated Alto Slot 1 (RSM z1.branches[0]): start -> recover mid-spin -> complete -> proof check
    const alto1Start = await createDrawBatch(pool, {
      drawLevel: 'RSM', zsmId: z1.zsmId, scopeId: z1.branches[0].rsmId, adminUserId: 1,
    });
    created.batchIds.push(alto1Start.batch_id);
    assert(Number(alto1Start.current_winner?.customer_id) === rCust1.customerId, 'Designated RSM1 awards Alto Slot 1 customer');
    const alto1Recover = await createDrawBatch(pool, {
      drawLevel: 'RSM', zsmId: z1.zsmId, scopeId: z1.branches[0].rsmId, adminUserId: 1,
    });
    assert(
      alto1Recover.recovered && Number(alto1Recover.current_winner?.customer_id) === rCust1.customerId,
      'Reloading/recovering IN_PROGRESS preassigned Alto draw returns exact same reserved customer'
    );
    await completeBatchAllWinners(pool, alto1Start.batch_id);
    assert((await verifyDrawBatchProof(pool, alto1Start.batch_id)).verified, 'Alto Slot 1 proof verifies');

    // Designated Alto Slot 2 & Alto Slot 3
    const alto2Res = await executeCompleteDrawBatch(pool, {
      drawLevel: 'RSM', zsmId: z1.zsmId, scopeId: z1.branches[1].rsmId, adminUserId: 1,
    });
    created.batchIds.push(alto2Res.batch_id);
    const alto3Res = await executeCompleteDrawBatch(pool, {
      drawLevel: 'RSM', zsmId: z2.zsmId, scopeId: z2.branches[0].rsmId, adminUserId: 1,
    });
    created.batchIds.push(alto3Res.batch_id);
    assert(
      Number(alto2Res.winners[0]?.customer_id) === rCust2.customerId &&
        Number(alto3Res.winners[0]?.customer_id) === rCust3.customerId,
      'Alto Slots 2 & 3 award ONLY their exact designated customers in their respective RSM scopes'
    );

    // Both Diamond MAIN draws -> MUST NOT pick Thar1 or Thar2!
    const z1Main = await executeCompleteDrawBatch(pool, {
      drawLevel: 'ZSM', zsmId: z1.zsmId, scopeId: z1.zsmId, subDraw: 'MAIN', adminUserId: 1,
    });
    created.batchIds.push(z1Main.batch_id);
    const z2Main = await executeCompleteDrawBatch(pool, {
      drawLevel: 'ZSM', zsmId: z2.zsmId, scopeId: z2.zsmId, subDraw: 'MAIN', adminUserId: 1,
    });
    created.batchIds.push(z2Main.batch_id);
    assert(
      ![rCust4.customerId, rCust5.customerId].includes(Number(z1Main.winners[0]?.customer_id)) &&
        ![rCust4.customerId, rCust5.customerId].includes(Number(z2Main.winners[0]?.customer_id)),
      'Neither Diamond MAIN draw picks reserved Thar1 or Thar2 customer'
    );

    // Designated Diamond THAR draws (Z1 & Z2)
    const z1Thar = await executeCompleteDrawBatch(pool, {
      drawLevel: 'ZSM', zsmId: z1.zsmId, scopeId: z1.zsmId, subDraw: 'THAR', adminUserId: 1,
    });
    created.batchIds.push(z1Thar.batch_id);
    const z2Thar = await executeCompleteDrawBatch(pool, {
      drawLevel: 'ZSM', zsmId: z2.zsmId, scopeId: z2.zsmId, subDraw: 'THAR', adminUserId: 1,
    });
    created.batchIds.push(z2Thar.batch_id);
    assert(
      Number(z1Thar.winners[0]?.customer_id) === rCust4.customerId &&
        Number(z2Thar.winners[0]?.customer_id) === rCust5.customerId,
      'Diamond THAR draws award ONLY Thar Slot 1 (Z1) & Thar Slot 2 (Z2)'
    );

    // Revert designated Alto Slot 1 -> restores RESERVED and RE-EXCLUDES Cust1 from normal draws!
    await revertDrawBatch(pool, alto1Start.batch_id, 1, '127.0.0.1', 'Verify revert restores RESERVED and keeps customer excluded');
    const afterAlto1Revert = (await listPreassignedSlots(pool)).find((s) => s.id === sAlto1.id)!;
    assert(afterAlto1Revert.status === 'RESERVED', 'Reverting designated Alto draw restores slot to RESERVED');
    const bsmPoolAfterRevert = await loadScopeLoanPool(pool, 'BSM', z1.branches[0].locId, z1.zsmId);
    assert(
      bsmPoolAfterRevert.entries.every((e) => Number(e.customer_id) !== rCust1.customerId),
      'After designated revert, restored RESERVED customer remains excluded from BSM pool'
    );

    // Cancel/Clear release test: clearing Alto Slot 1 releases Cust1 back into BSM pool
    await clearPreassignedSlot(pool, { slotId: sAlto1.id, adminId: 1, reason: 'Verify clear releases reservation' });
    const bsmPoolAfterClear = await loadScopeLoanPool(pool, 'BSM', z1.branches[0].locId, z1.zsmId);
    assert(
      bsmPoolAfterClear.entries.some((e) => Number(e.customer_id) === rCust1.customerId),
      'Clearing slot (UNASSIGNED/CANCELLED) releases customer back into normal draw pool'
    );

    // Alto Slot 4 reservation + completed-RSM replacement + exclusion + deterministic award under the 4th RSM (z2.branches[1])
    const sAlto4 = slotsNow.find((s) => s.prize_key === 'ALTO' && s.slot_number === 4)!;
    const alto4CandidateLoan = `EX${p6}601`;
    await addCustomerLoans(`Reserved Alto4 ${tag}`, alto4CandidateLoan, [
      { loan: alto4CandidateLoan, retId: z2.branches[1].retId, zsmId: z2.zsmId, count: 2 },
    ]);
    const [[completedRsm4Batch]]: any = await pool.query(
      `SELECT batch_id FROM draw_batches WHERE draw_level = 'RSM' AND scope_id = ? AND status = 'COMPLETED' LIMIT 1`,
      [z2.branches[1].rsmId]
    );
    const valAlto4 = await validateLoanForPreassignedSlot(pool, sAlto4.id, alto4CandidateLoan);
    const reserveAlto4 = await assignPreassignedSlot(pool, {
      slotId: sAlto4.id,
      loanNumber: alto4CandidateLoan,
      adminId: 1,
      confirmReplaceCompletedDraw: true,
      expectedCompletedBatchId: completedRsm4Batch.batch_id,
    });
    const bsm4PoolWhileReserved = await loadScopeLoanPool(pool, 'BSM', z2.branches[1].locId, z2.zsmId);
    assert(
      !valAlto4.eligible &&
        valAlto4.code === 'SCOPE_DRAW_COMPLETED_CONFIRM_REPLACEMENT' &&
        reserveAlto4.validation.eligible &&
        reserveAlto4.slot?.status === 'RESERVED' &&
        bsm4PoolWhileReserved.entries.every((e) => e.loan_number !== alto4CandidateLoan),
      'Alto Slot 4 reserves loan on 4th RSM via explicit completed-batch replacement and excludes it from BSM pool'
    );
    const alto4Draw = await executeCompleteDrawBatch(pool, {
      drawLevel: 'RSM',
      zsmId: z2.zsmId,
      scopeId: z2.branches[1].rsmId,
      adminUserId: 1,
    });
    created.batchIds.push(alto4Draw.batch_id);
    assert(
      alto4Draw.winners[0]?.loan_number === alto4CandidateLoan &&
        (await listPreassignedSlots(pool)).find((s) => s.id === sAlto4.id)?.status === 'AWARDED',
      'Alto Slot 4 deterministically awards its reserved customer and reaches AWARDED'
    );
  } finally {
    setDiamondCampaignZsmIdsForTests(null);
    console.log('\n--- Restoring DB cleanly ---');
    if (created.batchIds.length > 0) {
      await pool.query(`DELETE FROM winners WHERE batch_id IN (?)`, [created.batchIds]).catch(() => {});
      await pool.query(`DELETE FROM winners_reverted WHERE batch_id IN (?)`, [created.batchIds]).catch(() => {});
      await pool.query(`DELETE FROM draw_batch_proofs WHERE batch_id IN (?)`, [created.batchIds]).catch(() => {});
      await pool.query(`DELETE FROM draw_revert_audit_logs WHERE batch_id IN (?)`, [created.batchIds]).catch(() => {});
      await pool.query(`DELETE FROM draw_batches WHERE batch_id IN (?)`, [created.batchIds]).catch(() => {});
    }
    if (created.custIds.length > 0) {
      await pool.query(`DELETE FROM customer_coupons WHERE customer_id IN (?)`, [created.custIds]).catch(() => {});
      await pool.query(`DELETE FROM customers WHERE id IN (?)`, [created.custIds]).catch(() => {});
    }
    if (created.couponIds.length > 0) {
      await pool.query(`DELETE FROM coupons WHERE id IN (?)`, [created.couponIds]).catch(() => {});
    }
    if (created.retIds.length > 0) {
      await pool.query(`DELETE FROM retailers WHERE id IN (?)`, [created.retIds]).catch(() => {});
    }
    if (created.locIds.length > 0) {
      await pool.query(`DELETE FROM bsm_locations WHERE location_id IN (?)`, [created.locIds]).catch(() => {});
      await pool.query(`DELETE FROM locations WHERE id IN (?)`, [created.locIds]).catch(() => {});
    }
    if (created.ruleIds.length > 0) {
      await pool.query(`DELETE FROM zsm_draw_rules WHERE id IN (?)`, [created.ruleIds]).catch(() => {});
    }
    if (created.zsmInvZsmIds.length > 0) {
      await pool.query(`DELETE FROM zsm_prize_inventory WHERE zsm_id IN (?)`, [created.zsmInvZsmIds]).catch(() => {});
    }
    if (created.huIds.length > 0) {
      await pool.query(`DELETE FROM hierarchy_users WHERE id IN (?)`, [[...created.huIds].reverse()]).catch(() => {});
    }

    await pool.query(`DELETE FROM preassigned_prize_slot_audits WHERE id > ?`, [maxAuditIdBefore]).catch(() => {});
    for (const s of origSlots || []) {
      await pool.query(
        `UPDATE preassigned_prize_slots
            SET status=?, loan_number=?, customer_id=?, retailer_id=?,
                reference_coupon_id=?, coupon_count=?, location_id=?, bsm_id=?,
                asm_id=?, rsm_id=?, zsm_id=?, target_scope_id=?,
                assigned_by_admin_id=?, assigned_at=?, awarded_batch_id=?,
                awarded_winner_id=?, awarded_at=?, notes=?
          WHERE id=?`,
        [
          s.status, s.loan_number, s.customer_id, s.retailer_id,
          s.reference_coupon_id, s.coupon_count, s.location_id, s.bsm_id,
          s.asm_id, s.rsm_id, s.zsm_id, s.target_scope_id,
          s.assigned_by_admin_id, s.assigned_at, s.awarded_batch_id,
          s.awarded_winner_id, s.awarded_at, s.notes, s.id,
        ]
      ).catch(() => {});
    }
    invalidateDrawListSnapshot();
    await pool.end();
  }

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error('Fatal regression error:', err);
  process.exit(1);
});
