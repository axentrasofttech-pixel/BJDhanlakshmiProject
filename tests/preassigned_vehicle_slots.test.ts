/**
 * ============================================================================
 * PREASSIGNED VEHICLE SLOTS TEST SUITE (dhanlakshmi_local_test ONLY)
 *
 * Run: npx tsx tests/preassigned_vehicle_slots.test.ts
 *
 * Verifies:
 *  1. The 5 supplied DM* coupon strings are strictly rejected as non-loan-numbers
 *     (with helpful coupon-serial diagnostics) without writing invalid rows.
 *  2. Edit / Change / Clear / View-Details / Duplicate / Same-RSM-or-ZSM guards.
 *  3. Campaign-wide exclusion of BOTH the reserved loan (all its coupons) AND
 *     any other loans held by the same customer_id across BSM / ASM / RSM / ZSM
 *     SQL pools, drawListSnapshot.ts, and legacy/random draws.
 *  4. Deterministic backend selection before wheel spin (RSM Alto & ZSM THAR),
 *     wheel segments contain no "Preassigned" text, winners.is_preassigned = 1,
 *     slot -> AWARDED, and verifyDrawBatchProof() passes PREASSIGNED-SLOT-V1.
 *  5. Blocked edit/clear while AWARDED; reverting a normal batch keeps RESERVED
 *     intact; reverting an AWARDED batch archives winners_reverted + restores
 *     slot AWARDED -> RESERVED with audit log.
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
  getSlotAudits,
  listPreassignedSlots,
  loadActiveReservedSets,
  PREASSIGNED_PROOF_ALGORITHM_VERSION,
  validateLoanForPreassignedSlot,
} from '../src/server/preassignedPrizesService';
import {
  completeBatchAllWinners,
  createDrawBatch,
  executeCompleteDrawBatch,
  loadScopeLoanPool,
  revertDrawBatch,
  setDiamondCampaignZsmIdsForTests,
  verifyDrawBatchProof,
} from '../src/server/luckyDrawService';
import { invalidateDrawListSnapshot, loadWorkflowScopesFromSnapshot } from '../src/server/drawListSnapshot';

const REQUIRED_DB = 'dhanlakshmi_local_test';
const SUPPLIED_CODES = ['DMR6N0SNU', 'DMXCEN3FZ', 'DMWQKEIHP', 'DMZLAAFO7', 'DMWB4T8RD'] as const;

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

async function run() {
  const dbUrl = String(process.env.DATABASE_URL || '').replace(/^"|"$/g, '');
  const u = new URL(dbUrl);
  const dbName = u.pathname.replace(/^\//, '');
  if (dbName !== REQUIRED_DB || !['127.0.0.1', 'localhost'].includes(u.hostname)) {
    throw new Error(`Refusing to run against non-test DB: ${u.hostname}/${dbName}`);
  }

  const pool: Pool = mysql.createPool({ uri: dbUrl, connectionLimit: 5 });
  const tag = String(Date.now()).slice(-6);

  // Saved snapshot of existing preassigned_prize_slots rows so we restore cleanly
  const [origSlots]: any = await pool.query('SELECT * FROM preassigned_prize_slots ORDER BY id ASC');
  const origAuditMaxRow: any = await pool.query('SELECT COALESCE(MAX(id), 0) AS max_id FROM preassigned_prize_slot_audits');
  const maxAuditIdBefore = Number(origAuditMaxRow?.[0]?.[0]?.max_id || 0);

  // Fixture tracking IDs for cleanup
  const created = {
    huIds: [] as number[],
    locIds: [] as number[],
    retIds: [] as number[],
    custIds: [] as number[],
    invIds: [] as number[],
    couponIds: [] as string[],
    ruleIds: [] as number[],
    zsmInvZsmIds: [] as number[],
    batchIds: [] as string[],
    winnerIds: [] as number[],
    revertLogIds: [] as number[],
  };

  try {
    // -----------------------------------------------------------------------
    // PART 1: Verify supplied 5 DM* codes against strict loan validation
    // -----------------------------------------------------------------------
    console.log('\n--- 1. Supplied DM* strings strictly rejected as non-loan numbers ---');
    // Reset slots temporarily to UNASSIGNED during test
    await pool.query(
      `UPDATE preassigned_prize_slots
          SET status = 'UNASSIGNED', loan_number = NULL, customer_id = NULL, retailer_id = NULL,
              reference_coupon_id = NULL, coupon_count = 0, location_id = NULL, bsm_id = NULL,
              asm_id = NULL, rsm_id = NULL, zsm_id = NULL, target_scope_id = NULL,
              assigned_by_admin_id = NULL, assigned_at = NULL, awarded_batch_id = NULL,
              awarded_winner_id = NULL, awarded_at = NULL, notes = NULL`
    );

    const slotsInitial = await listPreassignedSlots(pool);
    assert(
      slotsInitial.length === 6 &&
        slotsInitial.filter((s) => s.prize_key === 'ALTO').length === 4 &&
        slotsInitial.filter((s) => s.prize_key === 'THAR').length === 2,
      '6 preassigned vehicle slots seeded (4 Alto, 2 Thar)'
    );

    for (let i = 0; i < SUPPLIED_CODES.length; i++) {
      const slot = slotsInitial[i];
      const code = SUPPLIED_CODES[i];
      const v = await validateLoanForPreassignedSlot(pool, slot.id, code);
      const expectedCode = code === 'DMXCEN3FZ' ? 'LOAN_NOT_FOUND' : 'COUPON_SERIAL_ENTERED';
      assert(!v.eligible && v.code === expectedCode, `${slot.prize_key} Slot ${slot.slot_number} rejects "${code}" (${v.code})`, v.reason || '');
      const saveRes = await assignPreassignedSlot(pool, { slotId: slot.id, loanNumber: code, adminId: 1 });
      assert(!saveRes.validation.eligible && saveRes.slot?.status === 'UNASSIGNED', `"${code}" was not persisted to DB`);
    }

    // -----------------------------------------------------------------------
    // PART 2: Build isolated test ZSM + 2 RSMs + BSM + Retailers + Multi-loan Customers
    // -----------------------------------------------------------------------
    console.log('\n--- 2. Setup isolated fixture hierarchy & loans ---');
    // Query prizes 42 (Thar), 44 (Alto), 49 (Wall Clock)
    const [[altoPrize]]: any = await pool.query(`SELECT id, name, tier FROM prizes WHERE id = 44`);
    const [[tharPrize]]: any = await pool.query(`SELECT id, name, tier FROM prizes WHERE id = 42`);
    const [[smallPrize]]: any = await pool.query(`SELECT id, name, tier FROM prizes WHERE id = 49`);
    assert(Boolean(altoPrize && tharPrize && smallPrize), 'Prizes 44 (Alto), 42 (Thar), 49 (Wall Clock) exist');

    let phoneSeq = 0;
    const nextPhone = () => `89${tag}${String(++phoneSeq).padStart(2, '0')}`.slice(0, 10);

    // ZSM
    const [zsmRes]: any = await pool.query(
      `INSERT INTO hierarchy_users (role, parent_id, name, full_name, phone, password_hash, status, path) VALUES ('ZSM', NULL, ?, ?, ?, 'test_hash', 'Active', '')`,
      [`PAZSM_${tag}`, `Test Diamond ${tag}`, nextPhone()]
    );
    const zsmId = Number(zsmRes.insertId);
    created.huIds.push(zsmId);
    await pool.query(`UPDATE hierarchy_users SET path = ? WHERE id = ?`, [`/${zsmId}/`, zsmId]);
    created.zsmInvZsmIds.push(zsmId);

    // ZSM prize inventory (isolated from 472 / 589)
    await pool.query(
      `INSERT INTO zsm_prize_inventory (zsm_id, prize_id, allocated_quantity, drawn_quantity) VALUES (?, 44, 5, 0), (?, 42, 5, 0), (?, 49, 20, 0)`,
      [zsmId, zsmId, zsmId]
    );

    // Rules for this fixture ZSM across BSM, ASM, RSM, ZSM (MAIN + THAR)
    const bsmRuleJson = JSON.stringify([{ prize_id: 49, name: smallPrize.name, tier: smallPrize.tier, quantity: 1 }]);
    const rsmRuleJson = JSON.stringify([{ prize_id: 44, name: altoPrize.name, tier: altoPrize.tier, quantity: 1 }]);
    const zsmRuleJson = JSON.stringify([
      { prize_id: 49, name: smallPrize.name, tier: smallPrize.tier, quantity: 1 },
      { prize_id: 42, name: tharPrize.name, tier: tharPrize.tier, quantity: 1, separate_draw: 'THAR' },
    ]);
    for (const [lvl, minC, brk] of [
      ['BSM', 1, bsmRuleJson],
      ['ASM', 1, bsmRuleJson],
      ['RSM', 1, rsmRuleJson],
      ['ZSM', 1, zsmRuleJson],
    ] as const) {
      const [r]: any = await pool.query(
        `INSERT INTO zsm_draw_rules (zsm_id, tier_level, condition_name, min_coupons, gift_breakdown, total_gifts) VALUES (?, ?, ?, ?, ?, 1)`,
        [zsmId, lvl, `PA Rule ${lvl} ${tag}`, minC, brk]
      );
      created.ruleIds.push(Number(r.insertId));
    }

    // RSM1 & RSM2, ASM1, BSM1 & BSM2, Locations Loc1 & Loc2
    const insertHu = async (role: string, parentId: number, parentPath: string, label: string) => {
      const [res]: any = await pool.query(
        `INSERT INTO hierarchy_users (role, parent_id, name, full_name, phone, password_hash, status, path) VALUES (?, ?, ?, ?, ?, 'test_hash', 'Active', '')`,
        [role, parentId, label, label, nextPhone()]
      );
      const id = Number(res.insertId);
      created.huIds.push(id);
      const p = `${parentPath}${id}/`;
      await pool.query(`UPDATE hierarchy_users SET path = ? WHERE id = ?`, [p, id]);
      return { id, path: p };
    };

    const rsm1 = await insertHu('RSM', zsmId, `/${zsmId}/`, `PARSM1_${tag}`);
    const rsm2 = await insertHu('RSM', zsmId, `/${zsmId}/`, `PARSM2_${tag}`);
    const asm1 = await insertHu('ASM', rsm1.id, rsm1.path, `PAASM1_${tag}`);
    const asm2 = await insertHu('ASM', rsm2.id, rsm2.path, `PAASM2_${tag}`);
    const bsm1 = await insertHu('BSM', asm1.id, asm1.path, `PABSM1_${tag}`);
    const bsm2 = await insertHu('BSM', asm2.id, asm2.path, `PABSM2_${tag}`);

    const [loc1Res]: any = await pool.query(
      `INSERT INTO locations (zsm_id, location_name, base_name, status, display_order) VALUES (?, ?, ?, 'active', 1)`,
      [zsmId, `PALoc1_${tag}`, `PALoc1_${tag}`]
    );
    const loc1Id = Number(loc1Res.insertId);
    created.locIds.push(loc1Id);

    const [loc2Res]: any = await pool.query(
      `INSERT INTO locations (zsm_id, location_name, base_name, status, display_order) VALUES (?, ?, ?, 'active', 2)`,
      [zsmId, `PALoc2_${tag}`, `PALoc2_${tag}`]
    );
    const loc2Id = Number(loc2Res.insertId);
    created.locIds.push(loc2Id);

    await pool.query(`INSERT INTO bsm_locations (bsm_id, location_id) VALUES (?, ?), (?, ?)`, [
      bsm1.id, loc1Id, bsm2.id, loc2Id,
    ]);

    const mkRetailer = async (bsmId: number, locId: number, idx: number) => {
      const [rr]: any = await pool.query(
        `INSERT INTO retailers (retailer_ref_id, shop_name, owner_name, contact_no, status, payment_status, role, bsm_id, location_id, is_disqualified)
         VALUES (?, ?, ?, ?, 'Approved', 'Paid', 'Retailer', ?, ?, FALSE)`,
        [`PAREF_${tag}_${idx}`, `PA Shop ${idx} ${tag}`, `Owner ${idx}`, nextPhone(), bsmId, locId]
      );
      const rid = Number(rr.insertId);
      created.retIds.push(rid);
      return { retailerId: rid, invoiceId: null as number | null };
    };

    const ret1 = await mkRetailer(bsm1.id, loc1Id, 1);
    const ret2 = await mkRetailer(bsm2.id, loc2Id, 2);

    const mkCustomerAndCoupons = async (
      name: string,
      mobile: string,
      primaryLoan: string,
      batches: Array<{ loan: string; retailerId: number; invoiceId: number | null; count: number }>
    ) => {
      const [cr]: any = await pool.query(
        `INSERT INTO customers (name, mobile, is_disqualified, loan_number) VALUES (?, ?, FALSE, ?)`,
        [name, mobile, primaryLoan]
      );
      const custId = Number(cr.insertId);
      created.custIds.push(custId);

      for (let b = 0; b < batches.length; b++) {
        const spec = batches[b];
        for (let k = 0; k < spec.count; k++) {
          const cid = `PACPN_${tag}_${custId}_${b}_${k}_${crypto.randomBytes(2).toString('hex').toUpperCase()}`.slice(0, 40);
          created.couponIds.push(cid);
          await pool.query(
            `INSERT INTO coupons (id, serial_no, status, invoice_id, retailer_id, location_id, bsm_id, zsm_id)
             VALUES (?, ?, 'Assigned', ?, ?, NULL, NULL, ?)`,
            [cid, cid, spec.invoiceId, spec.retailerId, zsmId]
          );
          await pool.query(
            `INSERT INTO customer_coupons (customer_id, coupon_id, amount, loan_number, retailer_id)
             VALUES (?, ?, 100, ?, ?)`,
            [custId, cid, spec.loan, spec.retailerId]
          );
        }
      }
      return custId;
    };

    // Valid ^[A-Z]{2}[0-9]{9}$ loan numbers using timestamp digits
    const d6 = tag;
    const LOAN_ALTO1 = `PA${d6}001`; // Multi-coupon (3 coupons) + customer ALSO holds LOAN_OTHER in Loc2!
    const LOAN_OTHER = `PA${d6}002`; // Same customer, second loan under RSM2
    const LOAN_ALTO_ALT = `PA${d6}003`; // Second customer under RSM1
    const LOAN_RSM1_POOL = `PA${d6}004`; // Normal pool participant under RSM1/Loc1
    const LOAN_RSM2_POOL = `PA${d6}005`; // Normal pool participant under RSM2/Loc2
    const LOAN_THAR1 = `PA${d6}006`; // Thar Slot 1 customer under ZSM
    const LOAN_ALTO2 = `PA${d6}007`; // Dedicated Alto Slot 2 customer under RSM2

    const custAlto1 = await mkCustomerAndCoupons(`PA Alto Customer ${tag}`, `910${d6}1`.slice(0, 10), LOAN_ALTO1, [
      { loan: LOAN_ALTO1, retailerId: ret1.retailerId, invoiceId: ret1.invoiceId, count: 3 },
      { loan: LOAN_OTHER, retailerId: ret2.retailerId, invoiceId: ret2.invoiceId, count: 2 },
    ]);
    const custAltSameRsm = await mkCustomerAndCoupons(`PA Alt RSM1 ${tag}`, `910${d6}2`.slice(0, 10), LOAN_ALTO_ALT, [
      { loan: LOAN_ALTO_ALT, retailerId: ret1.retailerId, invoiceId: ret1.invoiceId, count: 1 },
    ]);
    await mkCustomerAndCoupons(`PA Pool RSM1 ${tag}`, `910${d6}3`.slice(0, 10), LOAN_RSM1_POOL, [
      { loan: LOAN_RSM1_POOL, retailerId: ret1.retailerId, invoiceId: ret1.invoiceId, count: 1 },
    ]);
    await mkCustomerAndCoupons(`PA Pool RSM2 ${tag}`, `910${d6}4`.slice(0, 10), LOAN_RSM2_POOL, [
      { loan: LOAN_RSM2_POOL, retailerId: ret2.retailerId, invoiceId: ret2.invoiceId, count: 1 },
    ]);
    const custThar = await mkCustomerAndCoupons(`PA Thar Customer ${tag}`, `910${d6}5`.slice(0, 10), LOAN_THAR1, [
      { loan: LOAN_THAR1, retailerId: ret2.retailerId, invoiceId: ret2.invoiceId, count: 2 },
    ]);
    await mkCustomerAndCoupons(`PA Alto2 Customer ${tag}`, `910${d6}6`.slice(0, 10), LOAN_ALTO2, [
      { loan: LOAN_ALTO2, retailerId: ret2.retailerId, invoiceId: ret2.invoiceId, count: 1 },
    ]);

    const altoSlot1 = slotsInitial.find((s) => s.prize_key === 'ALTO' && s.slot_number === 1)!;
    const altoSlot2 = slotsInitial.find((s) => s.prize_key === 'ALTO' && s.slot_number === 2)!;
    const tharSlot1 = slotsInitial.find((s) => s.prize_key === 'THAR' && s.slot_number === 1)!;

    // -----------------------------------------------------------------------
    // PART 3: Validate, Assign, Change, Clear, Duplicate & Same-Scope Guards
    // -----------------------------------------------------------------------
    console.log('\n--- 3. Admin assignment, Edit/Change, Clear, and Duplicate/Scope Guards ---');
    const save1 = await assignPreassignedSlot(pool, {
      slotId: altoSlot1.id,
      loanNumber: LOAN_ALTO1,
      adminId: 1,
      notes: 'Initial valid assignment test',
    });
    assert(save1.validation.eligible && save1.slot?.status === 'RESERVED', 'Alto Slot 1 reserved for multi-coupon loan');
    assert(save1.slot?.coupon_count === 3, 'Alto Slot 1 resolves all 3 coupons linked to loan');
    assert(
      save1.slot?.other_customer_loans.some((o) => o.loan_number === LOAN_OTHER),
      'View details exposes other loan held by same customer_id'
    );

    // Duplicate same loan in Alto Slot 2 -> rejected
    const dupLoan = await validateLoanForPreassignedSlot(pool, altoSlot2.id, LOAN_ALTO1);
    assert(!dupLoan.eligible && dupLoan.code === 'DUPLICATE_LOAN_IN_OTHER_SLOT', 'Duplicate loan across slots rejected');

    // Duplicate same customer (via LOAN_OTHER!) in Alto Slot 2 -> rejected
    const dupCust = await validateLoanForPreassignedSlot(pool, altoSlot2.id, LOAN_OTHER);
    assert(!dupCust.eligible && dupCust.code === 'DUPLICATE_CUSTOMER_IN_OTHER_SLOT', 'Duplicate customer via second loan rejected');

    // Different customer in SAME RSM (rsm1) for Alto Slot 2 -> rejected
    const dupRsm = await validateLoanForPreassignedSlot(pool, altoSlot2.id, LOAN_ALTO_ALT);
    assert(!dupRsm.eligible && dupRsm.code === 'DUPLICATE_SCOPE_IN_OTHER_SLOT', 'Different loan in same RSM for second Alto slot rejected');

    // Change Alto Slot 1 -> LOAN_ALTO_ALT (logs CHANGE) then back to LOAN_ALTO1
    const change1 = await assignPreassignedSlot(pool, { slotId: altoSlot1.id, loanNumber: LOAN_ALTO_ALT, adminId: 1 });
    assert(change1.slot?.loan_number === LOAN_ALTO_ALT, 'Change loan in Alto Slot 1 persisted');
    const auditsAfterChange = await getSlotAudits(pool, altoSlot1.id, 10);
    assert(auditsAfterChange.some((a) => a.action === 'CHANGE'), 'Audit logged CHANGE action');

    // Clear Alto Slot 1 -> returns to UNASSIGNED, logs CLEAR, then re-assign LOAN_ALTO1
    const cleared1 = await clearPreassignedSlot(pool, { slotId: altoSlot1.id, adminId: 1 });
    assert(cleared1.status === 'UNASSIGNED' && cleared1.loan_number === null, 'Clear resets slot to UNASSIGNED');
    await assignPreassignedSlot(pool, { slotId: altoSlot1.id, loanNumber: LOAN_ALTO1, adminId: 1 });

    // Reserve Thar Slot 1 as well so both Alto & Thar exclusions are active simultaneously
    const saveThar = await assignPreassignedSlot(pool, { slotId: tharSlot1.id, loanNumber: LOAN_THAR1, adminId: 1 });
    assert(saveThar.validation.eligible && saveThar.slot?.status === 'RESERVED', 'Thar Slot 1 reserved for Thar customer');

    // -----------------------------------------------------------------------
    // PART 4: Exclusion from Normal Draw Pools (SQL + drawListSnapshot)
    // -----------------------------------------------------------------------
    console.log('\n--- 4. Exclusion of reserved loan & other customer loans from all normal pools ---');
    invalidateDrawListSnapshot();
    const bsmPool1 = await loadScopeLoanPool(pool, 'BSM', loc1Id, zsmId);
    const bsmPool2 = await loadScopeLoanPool(pool, 'BSM', loc2Id, zsmId);
    const asmPool1 = await loadScopeLoanPool(pool, 'ASM', asm1.id, zsmId);
    const rsmPool2 = await loadScopeLoanPool(pool, 'RSM', rsm2.id, zsmId);
    const zsmPool = await loadScopeLoanPool(pool, 'ZSM', zsmId, zsmId);

    const hasLoanOrCust = (entries: any[], loan: string, cid: number) =>
      entries.some((e) => e.loan_number === loan || e.customer_id === cid);

    assert(!hasLoanOrCust(bsmPool1.entries, LOAN_ALTO1, custAlto1), 'BSM1 SQL pool excludes reserved Alto loan & customer');
    assert(!hasLoanOrCust(bsmPool2.entries, LOAN_OTHER, custAlto1), 'BSM2 SQL pool excludes reserved customer OTHER loan');
    assert(!hasLoanOrCust(asmPool1.entries, LOAN_ALTO1, custAlto1), 'ASM1 SQL pool excludes reserved Alto loan & customer');
    assert(!hasLoanOrCust(rsmPool2.entries, LOAN_OTHER, custAlto1), 'Unreserved RSM2 SQL pool excludes reserved customer OTHER loan');
    assert(!hasLoanOrCust(zsmPool.entries, LOAN_THAR1, custThar), 'ZSM pool excludes reserved Thar loan & customer');

    const activeReserved = await loadActiveReservedSets(pool);
    assert(
      activeReserved.loanNumbers.has(LOAN_ALTO1) && activeReserved.loanNumbers.has(LOAN_OTHER),
      'loadActiveReservedSets collects BOTH reserved loan and other loans of the reserved customer'
    );

    const snapScopes = await loadWorkflowScopesFromSnapshot(pool, zsmId);
    const snapLoc2 = snapScopes.BSM.find((s: any) => s.scope_id === loc2Id);
    assert(
      snapLoc2?.eligible_unique_customers === bsmPool2.entries.length &&
        snapLoc2?.eligible_unique_customers === 2,
      'drawListSnapshot BSM2 eligible_unique_customers excludes reserved customers & matches SQL pool',
      `snap=${snapLoc2?.eligible_unique_customers}, sql=${bsmPool2.entries.length}`
    );

    // Execute a normal BSM1 draw & verify neither reserved customer nor Alto1 loan won
    const bsmBatch = await executeCompleteDrawBatch(pool, { drawLevel: 'BSM', zsmId, scopeId: loc1Id, adminUserId: 1 });
    created.batchIds.push(bsmBatch.batch_id);
    assert(
      bsmBatch.winners.every((w: any) => Number(w.customer_id) !== custAlto1 && Number(w.customer_id) !== custThar),
      'Normal BSM draw never picks reserved customers'
    );

    // -----------------------------------------------------------------------
    // PART 5: Deterministic Preassigned Draws (RSM Alto & ZSM THAR) + Wheel + Proof
    // -----------------------------------------------------------------------
    console.log('\n--- 5. Deterministic preassigned RSM Alto & ZSM THAR draws + proof + public secrecy ---');
    const rsmStart = await createDrawBatch(pool, { drawLevel: 'RSM', zsmId, scopeId: rsm1.id, adminUserId: 1 });
    created.batchIds.push(rsmStart.batch_id);
    assert(!rsmStart.recovered, 'RSM Alto batch created cleanly');
    const [[dbAltoWinner]]: any = await pool.query(
      `SELECT preassigned_slot_id, is_preassigned FROM winners WHERE batch_id = ? LIMIT 1`,
      [rsmStart.batch_id]
    );
    assert(
      rsmStart.current_winner?.loan_number === LOAN_ALTO1 &&
        Number(rsmStart.current_winner?.customer_id) === custAlto1 &&
        !('is_preassigned' in (rsmStart.current_winner || {})) &&
        Number(dbAltoWinner?.is_preassigned) === 1 &&
        Number(dbAltoWinner?.preassigned_slot_id) === altoSlot1.id,
      'Backend deterministically preselected Alto Slot 1 before spin (DB tagged, public payload unlabelled)'
    );
    assert(
      rsmStart.wheel_segments.length > 0 &&
        !JSON.stringify(rsmStart.wheel_segments).toLowerCase().includes('preassigned'),
      'Wheel segments built normally with zero "Preassigned" markers'
    );

    const slotsWhileInProgress = await listPreassignedSlots(pool);
    const altoAfterStart = slotsWhileInProgress.find((s) => s.id === altoSlot1.id)!;
    assert(
      altoAfterStart.status === 'AWARDED' && altoAfterStart.awarded_batch_id === rsmStart.batch_id,
      'Alto Slot 1 marked AWARDED atomically when batch winners created'
    );

    // Editing or clearing AWARDED slot must be blocked
    const editAwarded = await validateLoanForPreassignedSlot(pool, altoSlot1.id, LOAN_ALTO_ALT);
    assert(!editAwarded.eligible && editAwarded.code === 'SLOT_ALREADY_AWARDED', 'Editing AWARDED slot blocked');
    let clearAwardedThrew = false;
    try {
      await clearPreassignedSlot(pool, { slotId: altoSlot1.id, adminId: 1 });
    } catch {
      clearAwardedThrew = true;
    }
    assert(clearAwardedThrew, 'Clearing AWARDED slot blocked until revert');

    await completeBatchAllWinners(pool, rsmStart.batch_id);
    const rsmProof = await verifyDrawBatchProof(pool, rsmStart.batch_id);
    assert(
      rsmProof.verified && rsmProof.algorithm_version === PREASSIGNED_PROOF_ALGORITHM_VERSION,
      'RSM Alto batch passes verifyDrawBatchProof (PREASSIGNED-SLOT-V1)',
      rsmProof.message
    );

    // Reserve Alto Slot 2 before zsmMain so zsmMain excludes LOAN_ALTO2 deterministically
    const saveAlto2 = await assignPreassignedSlot(pool, { slotId: altoSlot2.id, loanNumber: LOAN_ALTO2, adminId: 1 });
    assert(saveAlto2.validation.eligible && saveAlto2.slot?.status === 'RESERVED', 'Alto Slot 2 reserved cleanly before Diamond MAIN draw');

    // Diamond MAIN then Diamond THAR
    const zsmMain = await executeCompleteDrawBatch(pool, {
      drawLevel: 'ZSM', zsmId, scopeId: zsmId, subDraw: 'MAIN', adminUserId: 1,
    });
    created.batchIds.push(zsmMain.batch_id);
    assert(
      zsmMain.winners.every((w: any) => Number(w.customer_id) !== custThar),
      'Diamond MAIN draw never picks reserved Thar customer'
    );

    setDiamondCampaignZsmIdsForTests([zsmId]);
    const zsmThar = await executeCompleteDrawBatch(pool, {
      drawLevel: 'ZSM', zsmId, scopeId: zsmId, subDraw: 'THAR', adminUserId: 1,
    });
    created.batchIds.push(zsmThar.batch_id);
    const [[dbTharWinner]]: any = await pool.query(
      `SELECT preassigned_slot_id, is_preassigned FROM winners WHERE batch_id = ? LIMIT 1`,
      [zsmThar.batch_id]
    );
    assert(
      zsmThar.winners.length === 1 &&
        zsmThar.winners[0].loan_number === LOAN_THAR1 &&
        Number(zsmThar.winners[0].customer_id) === custThar &&
        Number(dbTharWinner?.is_preassigned) === 1 &&
        Number(dbTharWinner?.preassigned_slot_id) === tharSlot1.id,
      'Diamond THAR draw deterministically awards Thar Slot 1 customer'
    );
    const tharProof = await verifyDrawBatchProof(pool, zsmThar.batch_id);
    assert(tharProof.verified, 'Diamond THAR batch passes verifyDrawBatchProof', tharProof.message);

    // -----------------------------------------------------------------------
    // PART 6: Revert safety (normal revert keeps RESERVED, preassigned revert -> RESERVED)
    // -----------------------------------------------------------------------
    console.log('\n--- 6. Revert safety ---');
    await revertDrawBatch(pool, bsmBatch.batch_id, 1, 'Normal revert must keep RESERVED slots');
    const afterNormalRevert = await listPreassignedSlots(pool);
    assert(
      afterNormalRevert.find((s) => s.id === altoSlot2.id)?.status === 'RESERVED',
      'Reverting a normal BSM batch preserves unrelated RESERVED slots'
    );

    // Now revert AWARDED Alto Slot 1 batch -> slot restores to RESERVED & winners_reverted tracks preassigned
    await revertDrawBatch(pool, rsmStart.batch_id, 1, 'Test revert preassigned Alto');
    const afterAltoRevert = await listPreassignedSlots(pool);
    const restoredAlto = afterAltoRevert.find((s) => s.id === altoSlot1.id)!;
    assert(
      restoredAlto.status === 'RESERVED' && restoredAlto.awarded_batch_id === null,
      'Reverting AWARDED Alto batch restores slot status from AWARDED -> RESERVED'
    );
    const [[revWinner]]: any = await pool.query(
      `SELECT preassigned_slot_id, is_preassigned FROM winners_reverted WHERE batch_id = ? LIMIT 1`,
      [rsmStart.batch_id]
    );
    assert(
      Number(revWinner?.preassigned_slot_id) === altoSlot1.id && Number(revWinner?.is_preassigned) === 1,
      'winners_reverted preserves preassigned_slot_id & is_preassigned'
    );
    const revertedProof = await verifyDrawBatchProof(pool, rsmStart.batch_id);
    assert(revertedProof.verified && revertedProof.winner_source_table === 'winners_reverted', 'Historical proof verification stays green after revert');

    // -----------------------------------------------------------------------
    // PART 7: Alto Slot 4 + Completed Random RSM Draw Replacement Confirmation
    // -----------------------------------------------------------------------
    console.log('\n--- 7. Alto Slot 4 & Completed-RSM Draw Replacement Workflow ---');
    const altoSlot4 = slotsInitial.find((s) => s.prize_key === 'ALTO' && s.slot_number === 4)!;
    assert(
      Boolean(altoSlot4) && altoSlot4.prize_id === 44 && altoSlot4.draw_level === 'RSM' && altoSlot4.sub_draw === 'MAIN',
      'Alto Slot 4 row present with prize_id=44, draw_level=RSM, sub_draw=MAIN'
    );

    // Clear altoSlot2 (currently RESERVED under rsm2) so rsm2 can run a random Alto draw
    await clearPreassignedSlot(pool, { slotId: altoSlot2.id, adminId: 1, reason: 'Prepare unreserved RSM2 for random draw test' });

    // Create dedicated 3rd RSM scope (rsm3) to verify dedicated Alto Slot 4 assignment & award
    const rsm3 = await insertHu('RSM', zsmId, `/${zsmId}/`, `PARSM3_${tag}`);
    const asm3 = await insertHu('ASM', rsm3.id, rsm3.path, `PAASM3_${tag}`);
    const bsm3 = await insertHu('BSM', asm3.id, asm3.path, `PABSM3_${tag}`);
    const [loc3Res]: any = await pool.query(
      `INSERT INTO locations (zsm_id, location_name, base_name, status, display_order) VALUES (?, ?, ?, 'active', 3)`,
      [zsmId, `PALoc3_${tag}`, `PALoc3_${tag}`]
    );
    const loc3Id = Number(loc3Res.insertId);
    created.locIds.push(loc3Id);
    await pool.query(`INSERT INTO bsm_locations (bsm_id, location_id) VALUES (?, ?)`, [bsm3.id, loc3Id]);
    const ret3 = await mkRetailer(bsm3.id, loc3Id, 3);
    const LOAN_ALTO4 = `PA${d6}008`;
    const LOAN_ALTO4_FILLER = `PA${d6}009`;
    const custAlto4 = await mkCustomerAndCoupons(`PA Alto4 Customer ${tag}`, `910${d6}7`.slice(0, 10), LOAN_ALTO4, [
      { loan: LOAN_ALTO4, retailerId: ret3.retailerId, invoiceId: ret3.invoiceId, count: 2 },
    ]);
    await mkCustomerAndCoupons(`PA Alto4 Filler ${tag}`, `910${d6}8`.slice(0, 10), LOAN_ALTO4_FILLER, [
      { loan: LOAN_ALTO4_FILLER, retailerId: ret3.retailerId, invoiceId: ret3.invoiceId, count: 2 },
    ]);

    // Reserve Alto Slot 4 -> auto-detects rsm3 without manual RSM input
    const saveAlto4 = await assignPreassignedSlot(pool, {
      slotId: altoSlot4.id,
      loanNumber: LOAN_ALTO4,
      adminId: 1,
      notes: 'Reserve Alto Slot 4',
    });
    assert(
      saveAlto4.validation.eligible &&
        saveAlto4.slot?.status === 'RESERVED' &&
        Number(saveAlto4.slot?.rsm_id) === rsm3.id &&
        Number(saveAlto4.slot?.target_scope_id) === rsm3.id,
      'Alto Slot 4 reserves loan and auto-resolves RSM scope without manual RSM selection'
    );

    // Slot 4 customer must be excluded from normal BSM pool & AWARDED cleanly in RSM3
    const bsm3Pool = await loadScopeLoanPool(pool, 'BSM', loc3Id, zsmId);
    assert(
      bsm3Pool.entries.every((e) => Number(e.customer_id) !== custAlto4),
      'Reserved Alto Slot 4 customer excluded from normal BSM pool'
    );
    const rsm3Res = await executeCompleteDrawBatch(pool, {
      drawLevel: 'RSM',
      zsmId,
      scopeId: rsm3.id,
      adminUserId: 1,
    });
    created.batchIds.push(rsm3Res.batch_id);
    const [[dbAlto4Winner]]: any = await pool.query(
      `SELECT preassigned_slot_id, is_preassigned FROM winners WHERE batch_id = ? LIMIT 1`,
      [rsm3Res.batch_id]
    );
    assert(
      Number(rsm3Res.winners[0]?.customer_id) === custAlto4 &&
        Number(dbAlto4Winner?.is_preassigned) === 1 &&
        Number(dbAlto4Winner?.preassigned_slot_id) === altoSlot4.id &&
        (await listPreassignedSlots(pool)).find((s) => s.id === altoSlot4.id)?.status === 'AWARDED',
      'Alto Slot 4 deterministically wins RSM3 draw, writes is_preassigned=1, and becomes AWARDED'
    );

    // Hard-block checks: cannot reassign onto rsm1 (Alto Slot 1 RESERVED) or zsmThar (completed preassigned Thar)
    const blockExistingPreassignedRsm = await validateLoanForPreassignedSlot(pool, altoSlot2.id, LOAN_ALTO_ALT);
    assert(
      !blockExistingPreassignedRsm.eligible && blockExistingPreassignedRsm.code === 'DUPLICATE_SCOPE_IN_OTHER_SLOT',
      'Other preassigned slot RSM (Alto Slot 1) is hard-blocked, never offered for completed-draw replacement'
    );

    // Now simulate completed RANDOM RSM draw on rsm2, then replace it via confirmation into altoSlot2
    const LOAN_RSM2_C1 = `PA${d6}010`;
    const LOAN_RSM2_C2 = `PA${d6}011`;
    await mkCustomerAndCoupons(`PA RSM2 Cand1 ${tag}`, `910${d6}9`.slice(0, 10), LOAN_RSM2_C1, [
      { loan: LOAN_RSM2_C1, retailerId: ret2.retailerId, invoiceId: ret2.invoiceId, count: 1 },
    ]);
    await mkCustomerAndCoupons(`PA RSM2 Cand2 ${tag}`, `911${d6}1`.slice(0, 10), LOAN_RSM2_C2, [
      { loan: LOAN_RSM2_C2, retailerId: ret2.retailerId, invoiceId: ret2.invoiceId, count: 1 },
    ]);

    const rsm2Random = await executeCompleteDrawBatch(pool, {
      drawLevel: 'RSM',
      zsmId,
      scopeId: rsm2.id,
      adminUserId: 1,
    });
    created.batchIds.push(rsm2Random.batch_id);
    const oldRandomLoan = String(rsm2Random.winners[0]?.loan_number || '');
    const [[oldRandomRow]]: any = await pool.query(
      `SELECT is_preassigned FROM winners WHERE batch_id = ? LIMIT 1`,
      [rsm2Random.batch_id]
    );
    assert(
      Number(oldRandomRow?.is_preassigned || 0) === 0 && Boolean(oldRandomLoan),
      `RSM2 completed random Alto draw (${rsm2Random.batch_id}, winner=${oldRandomLoan})`
    );

    // Pick a loan under rsm2 that did NOT win rsm2Random
    const replacementLoan = [LOAN_ALTO2, LOAN_RSM2_C1, LOAN_RSM2_C2].find((ln) => ln !== oldRandomLoan)!;
    const [[invBeforeReplace]]: any = await pool.query(
      `SELECT drawn_quantity FROM zsm_prize_inventory WHERE zsm_id = ? AND prize_id = 44`,
      [zsmId]
    );
    const [[prizeBeforeReplace]]: any = await pool.query(`SELECT drawn_quantity FROM prizes WHERE id = 44`);

    // Step A: validate -> must return SCOPE_DRAW_COMPLETED_CONFIRM_REPLACEMENT with replacement_required details
    const valReplace = await validateLoanForPreassignedSlot(pool, altoSlot2.id, replacementLoan);
    assert(
      !valReplace.eligible &&
        valReplace.code === 'SCOPE_DRAW_COMPLETED_CONFIRM_REPLACEMENT' &&
        valReplace.resolved?.loan_number === replacementLoan &&
        valReplace.replacement_required?.batch_id === rsm2Random.batch_id &&
        valReplace.replacement_required?.old_winner?.loan_number === oldRandomLoan,
      'Completed random RSM draw returns explicit confirmation-required metadata without mutating DB'
    );

    // Step B: assign WITHOUT confirmation -> must refuse and leave rsm2Random COMPLETED
    const unconfirmedAssign = await assignPreassignedSlot(pool, {
      slotId: altoSlot2.id,
      loanNumber: replacementLoan,
      adminId: 1,
    });
    const [[batchStillCompleted]]: any = await pool.query(
      `SELECT status FROM draw_batches WHERE batch_id = ?`,
      [rsm2Random.batch_id]
    );
    assert(
      !unconfirmedAssign.validation.eligible &&
        unconfirmedAssign.revertedBatch === null &&
        batchStillCompleted?.status === 'COMPLETED' &&
        unconfirmedAssign.slot?.status === 'UNASSIGNED',
      'Saving without explicit confirmation never reverts completed batch or reserves slot'
    );

    // Step C: assign WITH wrong expectedCompletedBatchId -> must refuse cleanly
    const mismatchAssign = await assignPreassignedSlot(pool, {
      slotId: altoSlot2.id,
      loanNumber: replacementLoan,
      adminId: 1,
      confirmReplaceCompletedDraw: true,
      expectedCompletedBatchId: 'BATCH_WRONG_ID',
    });
    assert(
      !mismatchAssign.validation.eligible &&
        mismatchAssign.validation.code === 'REPLACEMENT_BATCH_MISMATCH' &&
        mismatchAssign.revertedBatch === null,
      'Mismatched expectedCompletedBatchId rejected safely'
    );

    // Step D: assign WITH explicit confirmation + matching batch ID -> atomic single-batch revert + slot reservation
    const confirmedReplace = await assignPreassignedSlot(pool, {
      slotId: altoSlot2.id,
      loanNumber: replacementLoan,
      adminId: 1,
      adminName: 'TestSuperAdmin',
      adminIp: '127.0.0.1',
      notes: 'Explicit replacement confirmation test',
      confirmReplaceCompletedDraw: true,
      expectedCompletedBatchId: rsm2Random.batch_id,
    });
    const [[batchAfterReplace]]: any = await pool.query(
      `SELECT status FROM draw_batches WHERE batch_id = ?`,
      [rsm2Random.batch_id]
    );
    const [[oldInReverted]]: any = await pool.query(
      `SELECT loan_number, is_preassigned FROM winners_reverted WHERE batch_id = ? LIMIT 1`,
      [rsm2Random.batch_id]
    );
    const [[oldInWinners]]: any = await pool.query(
      `SELECT COUNT(*) AS cnt FROM winners WHERE batch_id = ?`,
      [rsm2Random.batch_id]
    );
    const [[invAfterRevert]]: any = await pool.query(
      `SELECT drawn_quantity FROM zsm_prize_inventory WHERE zsm_id = ? AND prize_id = 44`,
      [zsmId]
    );
    const [[prizeAfterRevert]]: any = await pool.query(`SELECT drawn_quantity FROM prizes WHERE id = 44`);
    const slot2Audits = await getSlotAudits(pool, altoSlot2.id, 5);
    assert(
      confirmedReplace.validation.eligible &&
        confirmedReplace.revertedBatch?.batch_id === rsm2Random.batch_id &&
        confirmedReplace.slot?.status === 'RESERVED' &&
        confirmedReplace.slot?.loan_number === replacementLoan &&
        batchAfterReplace?.status === 'REVERTED' &&
        oldInReverted?.loan_number === oldRandomLoan &&
        Number(oldInReverted?.is_preassigned || 0) === 0 &&
        Number(oldInWinners?.cnt || 0) === 0 &&
        Number(invAfterRevert?.drawn_quantity) === Number(invBeforeReplace?.drawn_quantity) - 1 &&
        Number(prizeAfterRevert?.drawn_quantity) === Number(prizeBeforeReplace?.drawn_quantity) - 1 &&
        slot2Audits.some((a) => a.batch_id === rsm2Random.batch_id),
      'Confirmed replacement atomically reverts single random batch, restores Alto stock (-1), archives winners_reverted, and reserves slot'
    );

    // Step E: Re-run RSM2 draw -> deterministically awards replacementLoan & keeps Alto stock exact (net 0 increase over random draw)
    const rsm2Reaward = await executeCompleteDrawBatch(pool, {
      drawLevel: 'RSM',
      zsmId,
      scopeId: rsm2.id,
      adminUserId: 1,
    });
    created.batchIds.push(rsm2Reaward.batch_id);
    const [[invAfterReaward]]: any = await pool.query(
      `SELECT drawn_quantity FROM zsm_prize_inventory WHERE zsm_id = ? AND prize_id = 44`,
      [zsmId]
    );
    const [[prizeAfterReaward]]: any = await pool.query(`SELECT drawn_quantity FROM prizes WHERE id = 44`);
    const postReplaceSlots = await listPreassignedSlots(pool);
    assert(
      rsm2Reaward.winners[0]?.loan_number === replacementLoan &&
        postReplaceSlots.find((s) => s.id === altoSlot2.id)?.status === 'AWARDED' &&
        postReplaceSlots.find((s) => s.id === altoSlot4.id)?.status === 'AWARDED' &&
        postReplaceSlots.find((s) => s.id === altoSlot1.id)?.status === 'RESERVED' &&
        postReplaceSlots.find((s) => s.id === tharSlot1.id)?.status === 'AWARDED' &&
        Number(invAfterReaward?.drawn_quantity) === Number(invBeforeReplace?.drawn_quantity) &&
        Number(prizeAfterReaward?.drawn_quantity) === Number(prizeBeforeReplace?.drawn_quantity),
      'Re-drawn RSM2 awards preassigned customer cleanly with net-zero Alto inventory change and preserves Slots 1, 4 & Thar 1'
    );
  } finally {
    setDiamondCampaignZsmIdsForTests(null);
    console.log('\n--- Cleaning up fixture rows and restoring preassigned slots ---');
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
    if (created.invIds.length > 0) {
      await pool.query(`DELETE FROM invoices WHERE id IN (?)`, [created.invIds]).catch(() => {});
    }
    if (created.retIds.length > 0) {
      await pool.query(`DELETE FROM retailers WHERE id IN (?)`, [created.retIds]).catch(() => {});
    }
    if (created.huIds.length > 0 && created.locIds.length > 0) {
      await pool.query(`DELETE FROM bsm_locations WHERE location_id IN (?)`, [created.locIds]).catch(() => {});
    }
    if (created.locIds.length > 0) {
      await pool.query(`DELETE FROM locations WHERE id IN (?)`, [created.locIds]).catch(() => {});
    }
    if (created.ruleIds.length > 0) {
      await pool.query(`DELETE FROM zsm_draw_rules WHERE id IN (?)`, [created.ruleIds]).catch(() => {});
    }
    if (created.zsmInvZsmIds.length > 0) {
      await pool.query(`DELETE FROM zsm_prize_inventory WHERE zsm_id IN (?)`, [created.zsmInvZsmIds]).catch(() => {});
    }
    if (created.huIds.length > 0) {
      const rev = [...created.huIds].reverse();
      await pool.query(`DELETE FROM hierarchy_users WHERE id IN (?)`, [rev]).catch(() => {});
    }

    // Restore original preassigned_prize_slots state & remove test audit entries
    await pool.query(`DELETE FROM preassigned_prize_slot_audits WHERE id > ?`, [maxAuditIdBefore]).catch(() => {});
    for (const s of origSlots || []) {
      await pool.query(
        `UPDATE preassigned_prize_slots
            SET status = ?, loan_number = ?, customer_id = ?, retailer_id = ?,
                reference_coupon_id = ?, coupon_count = ?, location_id = ?, bsm_id = ?,
                asm_id = ?, rsm_id = ?, zsm_id = ?, target_scope_id = ?,
                assigned_by_admin_id = ?, assigned_at = ?, awarded_batch_id = ?,
                awarded_winner_id = ?, awarded_at = ?, notes = ?
          WHERE id = ?`,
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

run().catch((err) => {
  console.error('Fatal test error:', err);
  process.exit(1);
});
