/**
 * ============================================================================
 * PREASSIGNED VEHICLE PRIZES SERVICE
 * Project: Dhanlakshmi Mahaevents
 *
 * Manages the 6 preassigned vehicle slots:
 *   - Alto Slots 1-4 (prize_id = 44, RSM / Platinum level, MAIN sub-draw)
 *   - Thar Slots 1-2 (prize_id = 42, ZSM / Diamond level, THAR sub-draw)
 *
 * Core guarantees:
 *   1. Validates strictly by customer loan_number (rejects coupon IDs / serials
 *      with a helpful contextual message).
 *   2. Reserves BOTH the loan_number AND customer_id (all coupons and other
 *      loans of that customer) across all normal draw pools until AWARDED or cleared.
 *   3. Enforces distinct active RSMs across Alto Slots 1-4 and distinct active
 *      Diamond ZSMs across Thar Slots 1-2 via both service checks and DB
 *      generated unique keys under GLOBAL_DRAW_LOCK_KEY.
 *   4. Never alters or delays normal draw selection when a scope has no
 *      RESERVED slot; deterministically supplies the preassigned winner when
 *      drawing that slot's target scope.
 * ============================================================================
 */

import crypto from 'crypto';
import type { Pool, PoolConnection } from 'mysql2/promise';
import {
  compareCodeUnit,
  getLoanNumberRegex,
  hierarchyFromPath,
  loanKeySql,
  normalizeLoanKey,
} from './drawPool';
import { invalidateDrawListSnapshot } from './drawListSnapshot';
import { levelLabel } from '../utils/levelLabels';
import { diamondDisplayName } from '../utils/diamondName';

export const PREASSIGNED_PROOF_ALGORITHM_VERSION = 'PREASSIGNED-SLOT-V1';

const GLOBAL_DRAW_LOCK_KEY = 'dhanlakshmi_draw_global';
const GLOBAL_DRAW_LOCK_TIMEOUT_SECONDS = 60;

export type PreassignedPrizeKey = 'ALTO' | 'THAR';
export type PreassignedDrawLevel = 'RSM' | 'ZSM';
export type PreassignedSlotStatus = 'UNASSIGNED' | 'RESERVED' | 'AWARDED' | 'CANCELLED';

export interface LoanCouponDetail {
  coupon_id: string;
  serial_no: string | null;
  status: string | null;
  assigned_at: string | null;
  amount: number;
}

export interface OtherCustomerLoanSummary {
  loan_number: string;
  coupon_count: number;
  coupon_ids: string[];
  retailer_id: number | null;
  shop_name: string | null;
  rsm_id: number | null;
  zsm_id: number | null;
}

export interface ResolvedPreassignedLoan {
  loan_number: string;
  customer_id: number;
  customer_name: string;
  customer_mobile: string;
  retailer_id: number;
  retailer_ref_id: string | null;
  shop_name: string;
  retailer_owner_name: string | null;
  retailer_contact_no: string | null;
  reference_coupon_id: string;
  coupon_count: number;
  coupon_ids: string[];
  coupons: LoanCouponDetail[];
  other_customer_loans: OtherCustomerLoanSummary[];
  location_id: number | null;
  location_name: string | null;
  bsm_id: number | null;
  bsm_name: string | null;
  asm_id: number | null;
  asm_name: string | null;
  rsm_id: number;
  rsm_name: string;
  zsm_id: number;
  zsm_name: string;
  target_scope_id: number;
  target_scope_name: string;
}

export interface PreassignedSlotView {
  id: number;
  prize_key: PreassignedPrizeKey;
  prize_id: number;
  prize_name: string;
  prize_tier: number;
  prize_image_url: string | null;
  slot_number: number;
  draw_level: PreassignedDrawLevel;
  sub_draw: string;
  status: PreassignedSlotStatus;
  loan_number: string | null;
  customer_id: number | null;
  customer_name: string | null;
  customer_mobile: string | null;
  retailer_id: number | null;
  retailer_ref_id: string | null;
  shop_name: string | null;
  reference_coupon_id: string | null;
  coupon_count: number;
  location_id: number | null;
  location_name: string | null;
  bsm_id: number | null;
  bsm_name: string | null;
  asm_id: number | null;
  asm_name: string | null;
  rsm_id: number | null;
  rsm_name: string | null;
  zsm_id: number | null;
  zsm_name: string | null;
  target_scope_id: number | null;
  target_scope_name: string | null;
  assigned_by_admin_id: number | null;
  assigned_by_name: string | null;
  assigned_at: string | null;
  awarded_batch_id: string | null;
  awarded_winner_id: number | null;
  awarded_at: string | null;
  updated_at: string | null;
  notes: string | null;
  coupons: LoanCouponDetail[];
  other_customer_loans: OtherCustomerLoanSummary[];
}

export interface ReplacementWinnerInfo {
  winner_id: number;
  customer_id: number;
  customer_name: string;
  loan_number: string;
  coupon_id: string | null;
  shop_name: string | null;
  prize_name: string;
}

export interface ReplacementTargetInfo {
  batch_id: string;
  draw_level: PreassignedDrawLevel;
  scope_id: number;
  scope_name: string;
  old_winner: ReplacementWinnerInfo | null;
}

export interface PreassignedValidationResult {
  eligible: boolean;
  code: string;
  reason: string | null;
  slot: {
    id: number;
    prize_key: PreassignedPrizeKey;
    prize_id: number;
    prize_name: string;
    slot_number: number;
    draw_level: PreassignedDrawLevel;
    sub_draw: string;
    status: PreassignedSlotStatus;
  };
  resolved: ResolvedPreassignedLoan | null;
  replacement_required?: ReplacementTargetInfo | null;
}

export interface ActiveReservedSets {
  slots: Array<{
    id: number;
    prize_key: PreassignedPrizeKey;
    prize_id: number;
    slot_number: number;
    draw_level: PreassignedDrawLevel;
    sub_draw: string;
    loan_number: string;
    customer_id: number;
    target_scope_id: number;
  }>;
  customerIds: Set<number>;
  loanNumbers: Set<string>;
  couponIds: Set<string>;
}

export interface ReservedSlotMatch {
  slot_id: number;
  prize_key: PreassignedPrizeKey;
  prize_id: number;
  slot_number: number;
  draw_level: PreassignedDrawLevel;
  sub_draw: string;
  loan_number: string;
  customer_id: number;
  customer_name: string;
  customer_mobile: string;
  retailer_id: number;
  shop_name: string;
  reference_coupon_id: string;
  coupon_ids: string[];
  location_id: number | null;
  bsm_id: number | null;
  asm_id: number | null;
  rsm_id: number | null;
  zsm_id: number | null;
  target_scope_id: number;
}

type DbHandle = Pool | PoolConnection;

function isConnection(db: DbHandle): db is PoolConnection {
  return typeof (db as PoolConnection).beginTransaction === 'function';
}

async function acquireLock(conn: PoolConnection): Promise<void> {
  const [rows]: any = await conn.query('SELECT GET_LOCK(?, ?) AS locked', [
    GLOBAL_DRAW_LOCK_KEY,
    GLOBAL_DRAW_LOCK_TIMEOUT_SECONDS,
  ]);
  if (!rows?.[0]?.locked) {
    throw new Error('Another draw or slot update is in progress. Please retry in a moment.');
  }
}

async function releaseLock(conn: PoolConnection): Promise<void> {
  await conn.query('SELECT RELEASE_LOCK(?)', [GLOBAL_DRAW_LOCK_KEY]).catch(() => {});
}

export function buildPreassignedBatchProof(params: {
  slotId: number;
  prizeKey: PreassignedPrizeKey;
  prizeId: number;
  slotNumber: number;
  drawLevel: string;
  subDraw: string;
  targetScopeId: number;
  loanNumber: string;
  customerId: number;
  referenceCouponId: string;
}) {
  const canonicalEntry = `${params.slotId}:${params.prizeKey}:${params.slotNumber}:${params.prizeId}:${params.loanNumber}:${params.customerId}:${params.referenceCouponId}`;
  const proofHash = crypto
    .createHash('sha256')
    .update(canonicalEntry)
    .digest('hex');

  return {
    algorithm_version: PREASSIGNED_PROOF_ALGORITHM_VERSION,
    pool_hash: proofHash,
    seed_hash: proofHash,
    pool_size: 1,
    proof_data: {
      version: PREASSIGNED_PROOF_ALGORITHM_VERSION,
      preassigned_slot_id: params.slotId,
      prize_key: params.prizeKey,
      prize_id: params.prizeId,
      slot_number: params.slotNumber,
      draw_level: params.drawLevel,
      sub_draw: params.subDraw,
      target_scope_id: params.targetScopeId,
      loan_number: params.loanNumber,
      customer_id: params.customerId,
      reference_coupon_id: params.referenceCouponId,
      canonical_hash: proofHash,
    },
  };
}

export async function hasPreassignedSlotsTable(db: DbHandle): Promise<boolean> {
  try {
    const [[row]]: any = await db.query(
      `SELECT COUNT(*) AS cnt
         FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'preassigned_prize_slots'`
    );
    return Number(row?.cnt || 0) > 0;
  } catch {
    return false;
  }
}

async function fetchCouponsAndOtherLoansForCustomer(
  db: DbHandle,
  loanNumber: string,
  customerId: number
): Promise<{
  coupons: LoanCouponDetail[];
  couponIds: string[];
  otherLoans: OtherCustomerLoanSummary[];
}> {
  const [rows]: any = await db.query(
    `SELECT cc.coupon_id,
            cou.serial_no,
            cou.status,
            cc.assigned_at,
            cc.amount,
            ${loanKeySql('cc', 'c')} AS canonical_loan,
            cou.retailer_id,
            r.shop_name,
            r.bsm_id,
            bsm.path AS bsm_path
       FROM customer_coupons cc
       JOIN customers c ON c.id = cc.customer_id
       JOIN coupons cou ON cou.id = cc.coupon_id
       LEFT JOIN retailers r ON r.id = cou.retailer_id
       LEFT JOIN hierarchy_users bsm ON bsm.id = r.bsm_id
      WHERE cc.customer_id = ?
      ORDER BY cc.coupon_id ASC`,
    [customerId]
  );

  const normalizedTarget = loanNumber.trim().toUpperCase();
  const coupons: LoanCouponDetail[] = [];
  const otherByLoan = new Map<string, OtherCustomerLoanSummary>();

  for (const row of rows || []) {
    const rowLoan = String(row.canonical_loan || '').trim().toUpperCase();
    if (rowLoan === normalizedTarget) {
      coupons.push({
        coupon_id: String(row.coupon_id),
        serial_no: row.serial_no ? String(row.serial_no) : null,
        status: row.status ? String(row.status) : null,
        assigned_at: row.assigned_at ? new Date(row.assigned_at).toISOString() : null,
        amount: Number(row.amount || 0),
      });
    } else if (rowLoan) {
      const h = hierarchyFromPath(row.bsm_path);
      let summary = otherByLoan.get(rowLoan);
      if (!summary) {
        summary = {
          loan_number: rowLoan,
          coupon_count: 0,
          coupon_ids: [],
          retailer_id: row.retailer_id ? Number(row.retailer_id) : null,
          shop_name: row.shop_name ? String(row.shop_name) : null,
          rsm_id: h.rsm_id,
          zsm_id: h.zsm_id,
        };
        otherByLoan.set(rowLoan, summary);
      }
      summary.coupon_count += 1;
      summary.coupon_ids.push(String(row.coupon_id));
    }
  }

  coupons.sort((a, b) => compareCodeUnit(a.coupon_id, b.coupon_id));
  const couponIds = coupons.map((c) => c.coupon_id);
  const otherLoans = Array.from(otherByLoan.values()).sort((a, b) =>
    compareCodeUnit(a.loan_number, b.loan_number)
  );
  for (const o of otherLoans) {
    o.coupon_ids.sort(compareCodeUnit);
  }

  return { coupons, couponIds, otherLoans };
}

export async function listPreassignedSlots(db: DbHandle): Promise<PreassignedSlotView[]> {
  if (!(await hasPreassignedSlotsTable(db))) {
    return [];
  }

  const [rows]: any = await db.query(
    `SELECT s.*,
            p.name AS prize_name,
            p.tier AS prize_tier,
            p.image_url AS prize_image_url,
            c.name AS customer_name,
            c.mobile AS customer_mobile,
            r.retailer_ref_id,
            r.shop_name,
            loc.location_name,
            bsm.name AS bsm_name,
            asm.name AS asm_name,
            rsm.name AS rsm_name,
            zsm.name AS zsm_name,
            scope_u.name AS target_scope_name,
            COALESCE(adm.name, adm.username) AS assigned_by_name
       FROM preassigned_prize_slots s
       LEFT JOIN prizes p ON p.id = s.prize_id
       LEFT JOIN customers c ON c.id = s.customer_id
       LEFT JOIN retailers r ON r.id = s.retailer_id
       LEFT JOIN locations loc ON loc.id = s.location_id
       LEFT JOIN hierarchy_users bsm ON bsm.id = s.bsm_id
       LEFT JOIN hierarchy_users asm ON asm.id = s.asm_id
       LEFT JOIN hierarchy_users rsm ON rsm.id = s.rsm_id
       LEFT JOIN hierarchy_users zsm ON zsm.id = s.zsm_id
       LEFT JOIN hierarchy_users scope_u ON scope_u.id = s.target_scope_id
       LEFT JOIN admins adm ON adm.id = s.assigned_by_admin_id
      ORDER BY CASE WHEN s.prize_key = 'ALTO' THEN 0 ELSE 1 END ASC, s.slot_number ASC`
  );

  const views: PreassignedSlotView[] = [];
  for (const row of rows || []) {
    let coupons: LoanCouponDetail[] = [];
    let otherLoans: OtherCustomerLoanSummary[] = [];
    if (row.loan_number && row.customer_id) {
      const details = await fetchCouponsAndOtherLoansForCustomer(
        db,
        String(row.loan_number),
        Number(row.customer_id)
      );
      coupons = details.coupons;
      otherLoans = details.otherLoans;
    }

    const zsmDisplay = row.zsm_id
      ? diamondDisplayName(Number(row.zsm_id), row.zsm_name)
      : null;
    const targetScopeDisplay =
      row.draw_level === 'ZSM' && row.target_scope_id
        ? diamondDisplayName(Number(row.target_scope_id), row.target_scope_name)
        : row.target_scope_name
          ? String(row.target_scope_name)
          : null;

    views.push({
      id: Number(row.id),
      prize_key: row.prize_key,
      prize_id: Number(row.prize_id),
      prize_name: String(row.prize_name || (row.prize_key === 'ALTO' ? 'Alto' : 'Thar')),
      prize_tier: Number(row.prize_tier || 1),
      prize_image_url: row.prize_image_url || null,
      slot_number: Number(row.slot_number),
      draw_level: row.draw_level,
      sub_draw: String(row.sub_draw || 'MAIN'),
      status: row.status,
      loan_number: row.loan_number || null,
      customer_id: row.customer_id ? Number(row.customer_id) : null,
      customer_name: row.customer_name || null,
      customer_mobile: row.customer_mobile || null,
      retailer_id: row.retailer_id ? Number(row.retailer_id) : null,
      retailer_ref_id: row.retailer_ref_id || null,
      shop_name: row.shop_name || null,
      reference_coupon_id: row.reference_coupon_id || null,
      coupon_count: coupons.length > 0 ? coupons.length : Number(row.coupon_count || 0),
      location_id: row.location_id ? Number(row.location_id) : null,
      location_name: row.location_name || null,
      bsm_id: row.bsm_id ? Number(row.bsm_id) : null,
      bsm_name: row.bsm_name || null,
      asm_id: row.asm_id ? Number(row.asm_id) : null,
      asm_name: row.asm_name || null,
      rsm_id: row.rsm_id ? Number(row.rsm_id) : null,
      rsm_name: row.rsm_name || null,
      zsm_id: row.zsm_id ? Number(row.zsm_id) : null,
      zsm_name: zsmDisplay,
      target_scope_id: row.target_scope_id ? Number(row.target_scope_id) : null,
      target_scope_name: targetScopeDisplay,
      assigned_by_admin_id: row.assigned_by_admin_id ? Number(row.assigned_by_admin_id) : null,
      assigned_by_name: row.assigned_by_name || null,
      assigned_at: row.assigned_at ? new Date(row.assigned_at).toISOString() : null,
      awarded_batch_id: row.awarded_batch_id || null,
      awarded_winner_id: row.awarded_winner_id ? Number(row.awarded_winner_id) : null,
      awarded_at: row.awarded_at ? new Date(row.awarded_at).toISOString() : null,
      updated_at: row.updated_at ? new Date(row.updated_at).toISOString() : null,
      notes: row.notes || null,
      coupons,
      other_customer_loans: otherLoans,
    });
  }

  return views;
}

export async function validateLoanForPreassignedSlot(
  db: DbHandle,
  slotId: number,
  rawLoanNumber: string,
  options?: {
    lockSlotRow?: boolean;
    allowCompletedRsmReplacement?: boolean;
    expectedCompletedBatchId?: string | null;
  }
): Promise<PreassignedValidationResult> {
  const lockClause = options?.lockSlotRow ? ' FOR UPDATE' : '';
  const [[slotRow]]: any = await db.query(
    `SELECT s.*, p.name AS prize_name
       FROM preassigned_prize_slots s
       LEFT JOIN prizes p ON p.id = s.prize_id
      WHERE s.id = ?${lockClause}`,
    [slotId]
  );

  if (!slotRow) {
    throw new Error(`Preassigned slot #${slotId} not found.`);
  }

  const slotMeta = {
    id: Number(slotRow.id),
    prize_key: slotRow.prize_key as PreassignedPrizeKey,
    prize_id: Number(slotRow.prize_id),
    prize_name: String(slotRow.prize_name || (slotRow.prize_key === 'ALTO' ? 'Alto' : 'Thar')),
    slot_number: Number(slotRow.slot_number),
    draw_level: slotRow.draw_level as PreassignedDrawLevel,
    sub_draw: String(slotRow.sub_draw || 'MAIN'),
    status: slotRow.status as PreassignedSlotStatus,
  };

  const fail = (code: string, reason: string): PreassignedValidationResult => ({
    eligible: false,
    code,
    reason,
    slot: slotMeta,
    resolved: null,
    replacement_required: null,
  });

  if (slotMeta.status === 'AWARDED') {
    return fail(
      'SLOT_ALREADY_AWARDED',
      `${slotMeta.prize_name} Slot ${slotMeta.slot_number} is already AWARDED (Batch ${slotRow.awarded_batch_id || 'N/A'}). Revert that draw batch before editing or clearing this slot.`
    );
  }

  const normalizedLoan = String(rawLoanNumber || '').trim().toUpperCase();
  if (!normalizedLoan) {
    return fail('EMPTY_LOAN_NUMBER', 'Please enter a valid customer loan number.');
  }

  // 1. Strict loan_number lookup across all customer_coupons
  const [loanRows]: any = await db.query(
    `SELECT cc.coupon_id,
            cc.customer_id,
            cc.loan_number AS cc_loan_number,
            c.loan_number AS customer_loan_number,
            c.name AS customer_name,
            c.mobile AS customer_mobile,
            c.is_disqualified AS customer_disqualified,
            cou.serial_no,
            cou.status AS coupon_status,
            cou.retailer_id,
            r.role AS retailer_role,
            r.payment_status AS retailer_payment_status,
            r.is_disqualified AS retailer_disqualified,
            r.retailer_ref_id,
            r.shop_name,
            r.owner_name AS retailer_owner_name,
            r.contact_no AS retailer_contact_no,
            r.location_id,
            r.bsm_id,
            loc.location_name,
            loc.zsm_id AS loc_zsm_id,
            bsm.role AS bsm_role,
            bsm.status AS bsm_status,
            bsm.name AS bsm_name,
            bsm.path AS bsm_path
       FROM customer_coupons cc
       JOIN customers c ON c.id = cc.customer_id
       JOIN coupons cou ON cou.id = cc.coupon_id
       LEFT JOIN retailers r ON r.id = cou.retailer_id
       LEFT JOIN locations loc ON loc.id = r.location_id
       LEFT JOIN hierarchy_users bsm ON bsm.id = r.bsm_id
      WHERE ${loanKeySql('cc', 'c')} = ?`,
    [normalizedLoan]
  );

  if (!loanRows || loanRows.length === 0) {
    // Check whether user accidentally entered a coupon ID / serial number instead of a loan number
    const [[couponHit]]: any = await db.query(
      `SELECT cou.id AS coupon_id,
              cou.serial_no,
              cou.status AS coupon_status,
              cou.retailer_id,
              r.shop_name,
              cc.customer_id,
              c.name AS customer_name,
              ${loanKeySql('cc', 'c')} AS linked_loan
         FROM coupons cou
         LEFT JOIN customer_coupons cc ON cc.coupon_id = cou.id
         LEFT JOIN customers c ON c.id = cc.customer_id
         LEFT JOIN retailers r ON r.id = cou.retailer_id
        WHERE UPPER(TRIM(cou.id)) = ? OR UPPER(TRIM(cou.serial_no)) = ?
        LIMIT 1`,
      [normalizedLoan, normalizedLoan]
    );

    if (couponHit) {
      const detail = couponHit.linked_loan
        ? `It is currently linked to customer "${couponHit.customer_name || couponHit.customer_id}" under loan number "${couponHit.linked_loan}".`
        : `Coupon status is "${couponHit.coupon_status}" and it is not assigned to any customer loan.`;
      return fail(
        'COUPON_SERIAL_ENTERED',
        `"${normalizedLoan}" is a coupon ID / serial number, not a loan number. ${detail} Please enter the customer's loan number.`
      );
    }

    return fail(
      'LOAN_NOT_FOUND',
      `Loan number "${normalizedLoan}" was not found in customer-assigned coupons.`
    );
  }

  // 2. Loan format validation (same pattern enforced by drawPool.ts)
  const loanRegex = getLoanNumberRegex();
  if (!loanRegex.test(normalizedLoan)) {
    return fail(
      'INVALID_LOAN_FORMAT',
      `Loan number "${normalizedLoan}" does not match the required loan format (${loanRegex.source}).`
    );
  }

  // 3. Campaign-wide conflict checks (must belong to 1 customer, 1 retailer, 1 BSM, 1 location)
  const customerIds = Array.from(new Set(loanRows.map((r: any) => Number(r.customer_id))));
  const retailerIds = Array.from(new Set(loanRows.map((r: any) => Number(r.retailer_id || 0))));
  const bsmIds = Array.from(new Set(loanRows.map((r: any) => Number(r.bsm_id || 0))));
  const locationIds = Array.from(new Set(loanRows.map((r: any) => Number(r.location_id || 0))));

  if (customerIds.length > 1) {
    return fail(
      'LOAN_CONFLICT',
      `Loan "${normalizedLoan}" is linked to multiple customers (${customerIds.join(', ')}) and is excluded as a conflict loan.`
    );
  }
  if (retailerIds.length > 1) {
    return fail(
      'LOAN_CONFLICT',
      `Loan "${normalizedLoan}" spans multiple retailers (${retailerIds.join(', ')}) and is excluded as a conflict loan.`
    );
  }
  if (bsmIds.length > 1 || locationIds.length > 1) {
    return fail(
      'LOAN_CONFLICT',
      `Loan "${normalizedLoan}" spans multiple branches/locations and is excluded as a conflict loan.`
    );
  }

  const head = loanRows[0];
  const customerId = Number(head.customer_id);
  const retailerId = Number(head.retailer_id);
  const bsmId = head.bsm_id ? Number(head.bsm_id) : null;
  const locationId = head.location_id ? Number(head.location_id) : null;

  // 4. Customer, retailer, BSM, and bsm_locations eligibility
  if (head.customer_disqualified) {
    return fail(
      'CUSTOMER_DISQUALIFIED',
      `Customer "${head.customer_name}" (#${customerId}) is disqualified.`
    );
  }
  if (
    head.retailer_role !== 'Retailer' ||
    head.retailer_payment_status !== 'Paid' ||
    head.retailer_disqualified
  ) {
    return fail(
      'RETAILER_OR_BSM_INELIGIBLE',
      `Retailer "${head.shop_name || retailerId}" is not an active Paid retailer (status: ${head.retailer_payment_status || 'unknown'}).`
    );
  }
  if (!bsmId || head.bsm_role !== 'BSM' || head.bsm_status !== 'Active') {
    return fail(
      'RETAILER_OR_BSM_INELIGIBLE',
      `Retailer "${head.shop_name}" does not have an Active Silver (BSM) mapping.`
    );
  }
  if (!locationId) {
    return fail(
      'RETAILER_OR_BSM_INELIGIBLE',
      `Retailer "${head.shop_name}" has no assigned location.`
    );
  }

  const [[bsmLoc]]: any = await db.query(
    `SELECT bl.location_id, l.zsm_id
       FROM bsm_locations bl
       JOIN locations l ON l.id = bl.location_id
      WHERE bl.bsm_id = ? AND bl.location_id = ?
      LIMIT 1`,
    [bsmId, locationId]
  );
  if (!bsmLoc || !bsmLoc.zsm_id) {
    return fail(
      'RETAILER_OR_BSM_INELIGIBLE',
      `Retailer branch mapping (Silver #${bsmId}, Location #${locationId}) is not linked in bsm_locations.`
    );
  }

  const pathHierarchy = hierarchyFromPath(head.bsm_path);
  const resolvedZsmId = pathHierarchy.zsm_id;
  const resolvedRsmId = pathHierarchy.rsm_id;
  const resolvedAsmId = pathHierarchy.asm_id;

  if (!resolvedZsmId || resolvedZsmId !== Number(bsmLoc.zsm_id)) {
    return fail(
      'WRONG_SCOPE_RSM_OR_ZSM',
      `Hierarchy Diamond (ZSM) mismatch for loan "${normalizedLoan}". Check retailer branch mapping.`
    );
  }
  if (!resolvedRsmId) {
    return fail(
      'WRONG_SCOPE_RSM_OR_ZSM',
      `Loan "${normalizedLoan}" does not resolve to a Platinum (RSM) in hierarchy_users.`
    );
  }

  const hierarchyIds = [resolvedZsmId, resolvedRsmId, resolvedAsmId].filter(
    (x): x is number => x !== null && x > 0
  );
  const [huRows]: any = await db.query(
    `SELECT id, role, status, name FROM hierarchy_users WHERE id IN (?)`,
    [hierarchyIds]
  );
  const huMap = new Map<number, { id: number; role: string; status: string; name: string }>();
  for (const h of huRows || []) {
    huMap.set(Number(h.id), {
      id: Number(h.id),
      role: String(h.role),
      status: String(h.status),
      name: String(h.name),
    });
  }

  const zsmUser = huMap.get(resolvedZsmId);
  const rsmUser = huMap.get(resolvedRsmId);
  const asmUser = resolvedAsmId ? huMap.get(resolvedAsmId) : undefined;

  if (!zsmUser || zsmUser.role !== 'ZSM' || zsmUser.status !== 'Active') {
    return fail(
      'WRONG_SCOPE_RSM_OR_ZSM',
      `Diamond "${zsmUser?.name || resolvedZsmId}" is not Active.`
    );
  }
  if (!rsmUser || rsmUser.role !== 'RSM' || rsmUser.status !== 'Active') {
    return fail(
      'WRONG_SCOPE_RSM_OR_ZSM',
      `Platinum "${rsmUser?.name || resolvedRsmId}" is not Active.`
    );
  }

  // 5. Verify target ZSM has prize allocation for this slot's level & prize_id
  const [ruleRows]: any = await db.query(
    `SELECT gift_breakdown FROM zsm_draw_rules WHERE zsm_id = ? AND tier_level = ?`,
    [resolvedZsmId, slotMeta.draw_level]
  );
  const hasPrizeInZsmRules = (ruleRows || []).some((row: any) => {
    let breakdown: any[] = [];
    try {
      breakdown = typeof row.gift_breakdown === 'string'
        ? JSON.parse(row.gift_breakdown)
        : row.gift_breakdown || [];
    } catch {
      breakdown = [];
    }
    return Array.isArray(breakdown) && breakdown.some(
      (g) => Number(g?.prize_id) === slotMeta.prize_id && Number(g?.quantity || 0) >= 1
    );
  });
  if (!hasPrizeInZsmRules) {
    return fail(
      'WRONG_SCOPE_RSM_OR_ZSM',
      `${diamondDisplayName(resolvedZsmId, zsmUser.name)} does not have ${slotMeta.prize_name} configured for ${levelLabel(slotMeta.draw_level)} draw.`
    );
  }

  // 6. Target scope & conflict check against OTHER active (RESERVED / AWARDED) preassigned slots FIRST
  //    so existing preassigned RSMs/ZSMs (e.g. Alto Slots 1 & 3, Thar Slots 1 & 2) are never offered for replacement.
  const targetScopeId = slotMeta.draw_level === 'RSM' ? resolvedRsmId : resolvedZsmId;
  const targetScopeName =
    slotMeta.draw_level === 'RSM'
      ? rsmUser.name
      : diamondDisplayName(resolvedZsmId, zsmUser.name);

  const [otherSlots]: any = await db.query(
    `SELECT id, prize_key, slot_number, draw_level, sub_draw, status, loan_number, customer_id, target_scope_id
       FROM preassigned_prize_slots
      WHERE id <> ?
        AND status IN ('RESERVED', 'AWARDED')`,
    [slotMeta.id]
  );

  for (const other of otherSlots || []) {
    const otherLoan = String(other.loan_number || '').trim().toUpperCase();
    if (otherLoan && otherLoan === normalizedLoan) {
      return fail(
        'DUPLICATE_LOAN_IN_OTHER_SLOT',
        `Loan "${normalizedLoan}" is already ${other.status} in ${other.prize_key} Slot ${other.slot_number}.`
      );
    }
    if (other.customer_id && Number(other.customer_id) === customerId) {
      return fail(
        'DUPLICATE_CUSTOMER_IN_OTHER_SLOT',
        `Customer "${head.customer_name}" (#${customerId}) is already ${other.status} in ${other.prize_key} Slot ${other.slot_number} (${otherLoan}). One customer can only hold one preassigned slot.`
      );
    }
    if (
      other.draw_level === slotMeta.draw_level &&
      String(other.sub_draw || 'MAIN').toUpperCase() === slotMeta.sub_draw.toUpperCase() &&
      other.target_scope_id &&
      Number(other.target_scope_id) === targetScopeId
    ) {
      return fail(
        'DUPLICATE_SCOPE_IN_OTHER_SLOT',
        `${levelLabel(slotMeta.draw_level)} "${targetScopeName}" already has ${other.prize_key} Slot ${other.slot_number} assigned (${otherLoan}). Select a loan under a different ${levelLabel(slotMeta.draw_level)}.`
      );
    }
  }

  // 7. Check whether the scope draw is IN_PROGRESS or COMPLETED (and whether completed random RSM draw can be safely replaced)
  const [existingBatches]: any = await db.query(
    `SELECT batch_id, status
       FROM draw_batches
      WHERE draw_level = ?
        AND scope_id = ?
        AND COALESCE(NULLIF(UPPER(TRIM(sub_draw)), ''), 'MAIN') = ?
        AND status IN ('IN_PROGRESS', 'COMPLETED')
      ORDER BY FIELD(status, 'IN_PROGRESS', 'COMPLETED'), id DESC
      LIMIT 1`,
    [slotMeta.draw_level, targetScopeId, slotMeta.sub_draw.toUpperCase()]
  );

  const canonicalDetails = await fetchCouponsAndOtherLoansForCustomer(db, normalizedLoan, customerId);
  const couponIds = canonicalDetails.couponIds;

  const buildResolvedPayload = (): ResolvedPreassignedLoan => ({
    loan_number: normalizedLoan,
    customer_id: customerId,
    customer_name: String(head.customer_name || ''),
    customer_mobile: String(head.customer_mobile || ''),
    retailer_id: retailerId,
    retailer_ref_id: head.retailer_ref_id ? String(head.retailer_ref_id) : null,
    shop_name: String(head.shop_name || ''),
    retailer_owner_name: head.retailer_owner_name ? String(head.retailer_owner_name) : null,
    retailer_contact_no: head.retailer_contact_no ? String(head.retailer_contact_no) : null,
    reference_coupon_id: couponIds[0],
    coupon_count: couponIds.length,
    coupon_ids: couponIds,
    coupons: canonicalDetails.coupons,
    other_customer_loans: canonicalDetails.otherLoans,
    location_id: locationId,
    location_name: head.location_name ? String(head.location_name) : null,
    bsm_id: bsmId,
    bsm_name: head.bsm_name ? String(head.bsm_name) : null,
    asm_id: resolvedAsmId,
    asm_name: asmUser?.name || null,
    rsm_id: resolvedRsmId,
    rsm_name: rsmUser.name,
    zsm_id: resolvedZsmId,
    zsm_name: diamondDisplayName(resolvedZsmId, zsmUser.name),
    target_scope_id: targetScopeId,
    target_scope_name: targetScopeName,
  });

  const checkAlreadyWonExcludingBatch = async (excludeBatchId: string | null) => {
    const params: any[] = [
      customerId,
      normalizedLoan,
      couponIds.length > 0 ? couponIds : ['__NONE__'],
    ];
    const excludeClause = excludeBatchId ? `AND COALESCE(w.batch_id, '') <> ?` : '';
    if (excludeBatchId) params.push(excludeBatchId);
    const [winnerHits]: any = await db.query(
      `SELECT w.id, w.batch_id, w.loan_number, p.name AS prize_name
         FROM winners w
         LEFT JOIN prizes p ON p.id = w.prize_id
        WHERE (w.customer_id = ?
           OR UPPER(TRIM(w.loan_number)) = ?
           OR w.coupon_id IN (?))
          ${excludeClause}
        LIMIT 1`,
      params
    );
    if (winnerHits && winnerHits.length > 0) {
      const wh = winnerHits[0];
      return fail(
        'ALREADY_WON',
        `Customer "${head.customer_name}" or loan "${normalizedLoan}" has already won "${wh.prize_name || 'a prize'}" (Winner #${wh.id}, Batch ${wh.batch_id || 'N/A'}).`
      );
    }
    return null;
  };

  if (existingBatches && existingBatches.length > 0) {
    const b = existingBatches[0];
    const batchStatus = String(b.status || '').toUpperCase();
    if (batchStatus === 'IN_PROGRESS') {
      return fail(
        'SCOPE_DRAW_IN_PROGRESS',
        `Cannot assign to ${levelLabel(slotMeta.draw_level)} "${targetScopeName}": that ${slotMeta.sub_draw === 'THAR' ? 'Thar ' : ''}draw is currently IN_PROGRESS (Batch ${b.batch_id}). Wait for it to finish or revert it first.`
      );
    }

    const canReplaceCompletedRsm =
      slotMeta.draw_level === 'RSM' &&
      slotMeta.sub_draw.toUpperCase() === 'MAIN' &&
      slotMeta.prize_key === 'ALTO';

    if (!canReplaceCompletedRsm) {
      return fail(
        'SCOPE_DRAW_ALREADY_COMPLETED',
        `Cannot assign to ${levelLabel(slotMeta.draw_level)} "${targetScopeName}": that ${slotMeta.sub_draw === 'THAR' ? 'Thar ' : ''}draw is already ${b.status} (Batch ${b.batch_id}).`
      );
    }

    const [batchWinners]: any = await db.query(
      `SELECT w.id,
              w.customer_id,
              c.name AS customer_name,
              w.loan_number,
              w.coupon_id,
              r.shop_name,
              p.name AS prize_name,
              w.is_preassigned,
              w.preassigned_slot_id
         FROM winners w
         LEFT JOIN customers c ON c.id = w.customer_id
         LEFT JOIN retailers r ON r.id = w.retailer_id
         LEFT JOIN prizes p ON p.id = w.prize_id
        WHERE w.batch_id = ?
        ORDER BY w.id ASC`,
      [b.batch_id]
    );

    const hasPreassignedWinner = (batchWinners || []).some(
      (w: any) => Number(w.is_preassigned || 0) === 1 || w.preassigned_slot_id != null
    );
    if (hasPreassignedWinner) {
      return fail(
        'SCOPE_DRAW_ALREADY_COMPLETED_PREASSIGNED',
        `Cannot replace ${levelLabel(slotMeta.draw_level)} "${targetScopeName}" (Batch ${b.batch_id}): it already contains a preassigned winner.`
      );
    }

    const alreadyWonErr = await checkAlreadyWonExcludingBatch(String(b.batch_id));
    if (alreadyWonErr) {
      return alreadyWonErr;
    }

    const oldW = batchWinners?.[0] || null;
    const replacementInfo: ReplacementTargetInfo = {
      batch_id: String(b.batch_id),
      draw_level: 'RSM',
      scope_id: targetScopeId,
      scope_name: targetScopeName,
      old_winner: oldW
        ? {
            winner_id: Number(oldW.id),
            customer_id: Number(oldW.customer_id),
            customer_name: String(oldW.customer_name || ''),
            loan_number: String(oldW.loan_number || ''),
            coupon_id: oldW.coupon_id ? String(oldW.coupon_id) : null,
            shop_name: oldW.shop_name ? String(oldW.shop_name) : null,
            prize_name: oldW.prize_name ? String(oldW.prize_name) : 'Alto',
          }
        : null,
    };

    const resolvedPayload = buildResolvedPayload();

    if (!options?.allowCompletedRsmReplacement) {
      return {
        eligible: false,
        code: 'SCOPE_DRAW_COMPLETED_CONFIRM_REPLACEMENT',
        reason: `${levelLabel(slotMeta.draw_level)} "${targetScopeName}" already has a COMPLETED random Alto draw (Batch ${b.batch_id}${oldW ? `, Winner: ${oldW.customer_name || oldW.loan_number} / ${oldW.loan_number}` : ''}). Confirm replacement to revert that single random draw and reserve this preassigned slot.`,
        slot: slotMeta,
        resolved: resolvedPayload,
        replacement_required: replacementInfo,
      };
    }

    const expectedBatchId = String(options.expectedCompletedBatchId || '').trim();
    if (!expectedBatchId || expectedBatchId !== String(b.batch_id)) {
      return fail(
        'REPLACEMENT_BATCH_MISMATCH',
        `Completed batch confirmation mismatch for ${levelLabel(slotMeta.draw_level)} "${targetScopeName}" (expected "${expectedBatchId || 'none'}", found "${b.batch_id}"). Re-validate and try again.`
      );
    }

    return {
      eligible: true,
      code: 'ELIGIBLE',
      reason: null,
      slot: slotMeta,
      resolved: resolvedPayload,
      replacement_required: replacementInfo,
    };
  }

  // 8. Check whether customer or loan or any coupon has already won in `winners`
  const alreadyWonErr = await checkAlreadyWonExcludingBatch(null);
  if (alreadyWonErr) {
    return alreadyWonErr;
  }

  return {
    eligible: true,
    code: 'ELIGIBLE',
    reason: null,
    slot: slotMeta,
    resolved: buildResolvedPayload(),
    replacement_required: null,
  };
}

export async function assignPreassignedSlot(
  pool: Pool,
  params: {
    slotId: number;
    loanNumber: string;
    adminId: number | null;
    adminName?: string | null;
    adminIp?: string | null;
    notes?: string | null;
    confirmReplaceCompletedDraw?: boolean;
    expectedCompletedBatchId?: string | null;
  }
): Promise<{
  validation: PreassignedValidationResult;
  slot: PreassignedSlotView | null;
  revertedBatch: {
    batch_id: string;
    draw_level: string;
    scope_id: number;
    scope_name: string;
    reverted_winners_count: number;
  } | null;
}> {
  if (params.confirmReplaceCompletedDraw) {
    const { ensureDrawRevertSchema } = await import('./luckyDrawService');
    await ensureDrawRevertSchema(pool);
  }

  const conn = await pool.getConnection();
  let lockAcquired = false;

  try {
    await acquireLock(conn);
    lockAcquired = true;
    await conn.beginTransaction();

    const [[existing]]: any = await conn.query(
      `SELECT * FROM preassigned_prize_slots WHERE id = ? FOR UPDATE`,
      [params.slotId]
    );
    if (!existing) {
      throw new Error(`Preassigned slot #${params.slotId} not found.`);
    }

    const validation = await validateLoanForPreassignedSlot(conn, params.slotId, params.loanNumber, {
      lockSlotRow: true,
      allowCompletedRsmReplacement: Boolean(params.confirmReplaceCompletedDraw),
      expectedCompletedBatchId: params.expectedCompletedBatchId ?? null,
    });
    if (!validation.eligible || !validation.resolved) {
      await conn.rollback();
      const currentSlots = await listPreassignedSlots(pool);
      return {
        validation,
        slot: currentSlots.find((s) => s.id === params.slotId) || null,
        revertedBatch: null,
      };
    }

    const r = validation.resolved;
    const action = existing.status === 'RESERVED' && existing.loan_number ? 'CHANGE' : 'ASSIGN';

    let revertedBatch: {
      batch_id: string;
      draw_level: string;
      scope_id: number;
      scope_name: string;
      reverted_winners_count: number;
    } | null = null;
    let replacedBatchId: string | null = null;

    if (validation.replacement_required) {
      if (!params.confirmReplaceCompletedDraw) {
        throw new Error('Explicit admin confirmation is required to replace a completed random draw.');
      }
      replacedBatchId = validation.replacement_required.batch_id;
      const { revertDrawBatchOnConnection } = await import('./luckyDrawService');
      const revertReason = `Replaced completed random Alto draw for ${r.rsm_name} (${levelLabel('RSM')}) when reserving ${validation.slot.prize_name} Slot ${validation.slot.slot_number} for loan ${r.loan_number}`;
      const revertResult = await revertDrawBatchOnConnection(
        conn,
        replacedBatchId,
        Number(params.adminId || 1),
        String(params.adminIp || '127.0.0.1'),
        revertReason,
        {
          adminName: params.adminName || undefined,
          revertScope: 'BATCH',
        }
      );
      revertedBatch = {
        batch_id: revertResult.batch_id,
        draw_level: revertResult.draw_level,
        scope_id: revertResult.scope_id,
        scope_name: revertResult.scope_name,
        reverted_winners_count: revertResult.reverted_winners_count,
      };
    }

    await conn.query(
      `UPDATE preassigned_prize_slots
          SET status = 'RESERVED',
              loan_number = ?,
              customer_id = ?,
              retailer_id = ?,
              reference_coupon_id = ?,
              coupon_count = ?,
              location_id = ?,
              bsm_id = ?,
              asm_id = ?,
              rsm_id = ?,
              zsm_id = ?,
              target_scope_id = ?,
              assigned_by_admin_id = ?,
              assigned_at = NOW(),
              notes = ?
        WHERE id = ?`,
      [
        r.loan_number,
        r.customer_id,
        r.retailer_id,
        r.reference_coupon_id,
        r.coupon_count,
        r.location_id,
        r.bsm_id,
        r.asm_id,
        r.rsm_id,
        r.zsm_id,
        r.target_scope_id,
        params.adminId,
        params.notes ? String(params.notes).trim().slice(0, 500) : existing.notes,
        params.slotId,
      ]
    );

    const auditReason = params.notes
      ? String(params.notes).trim().slice(0, 500)
      : replacedBatchId
      ? `Replaced completed random draw batch ${replacedBatchId}`
      : null;

    await conn.query(
      `INSERT INTO preassigned_prize_slot_audits
         (slot_id, prize_key, slot_number, action, old_status, new_status,
          old_loan_number, new_loan_number, old_customer_id, new_customer_id,
          old_target_scope_id, new_target_scope_id, batch_id, reason, admin_id)
       VALUES (?, ?, ?, ?, ?, 'RESERVED', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        existing.id,
        existing.prize_key,
        existing.slot_number,
        action,
        existing.status,
        existing.loan_number,
        r.loan_number,
        existing.customer_id,
        r.customer_id,
        existing.target_scope_id,
        r.target_scope_id,
        replacedBatchId,
        auditReason,
        params.adminId,
      ]
    );

    await conn.commit();
    invalidateDrawListSnapshot();
    const updatedSlots = await listPreassignedSlots(pool);
    return {
      validation,
      slot: updatedSlots.find((s) => s.id === params.slotId) || null,
      revertedBatch,
    };
  } catch (err: any) {
    await conn.rollback().catch(() => {});
    if (err?.code === 'ER_DUP_ENTRY') {
      throw new Error(`Duplicate preassigned slot assignment blocked by database uniqueness constraint: ${err.sqlMessage || err.message}`);
    }
    throw err;
  } finally {
    if (lockAcquired) await releaseLock(conn);
    conn.release();
  }
}

export async function clearPreassignedSlot(
  pool: Pool,
  params: {
    slotId: number;
    adminId: number | null;
    reason?: string | null;
  }
): Promise<PreassignedSlotView> {
  const conn = await pool.getConnection();
  let lockAcquired = false;

  try {
    await acquireLock(conn);
    lockAcquired = true;
    await conn.beginTransaction();

    const [[existing]]: any = await conn.query(
      `SELECT * FROM preassigned_prize_slots WHERE id = ? FOR UPDATE`,
      [params.slotId]
    );
    if (!existing) {
      throw new Error(`Preassigned slot #${params.slotId} not found.`);
    }
    if (existing.status === 'AWARDED') {
      throw new Error(
        `Cannot clear ${existing.prize_key} Slot ${existing.slot_number} while status is AWARDED (Batch ${existing.awarded_batch_id || 'N/A'}). Revert that draw batch first.`
      );
    }

    await conn.query(
      `UPDATE preassigned_prize_slots
          SET status = 'UNASSIGNED',
              loan_number = NULL,
              customer_id = NULL,
              retailer_id = NULL,
              reference_coupon_id = NULL,
              coupon_count = 0,
              location_id = NULL,
              bsm_id = NULL,
              asm_id = NULL,
              rsm_id = NULL,
              zsm_id = NULL,
              target_scope_id = NULL,
              assigned_by_admin_id = NULL,
              assigned_at = NULL,
              notes = NULL
        WHERE id = ?`,
      [params.slotId]
    );

    await conn.query(
      `INSERT INTO preassigned_prize_slot_audits
         (slot_id, prize_key, slot_number, action, old_status, new_status,
          old_loan_number, new_loan_number, old_customer_id, new_customer_id,
          old_target_scope_id, new_target_scope_id, reason, admin_id)
       VALUES (?, ?, ?, 'CLEAR', ?, 'UNASSIGNED', ?, NULL, ?, NULL, ?, NULL, ?, ?)`,
      [
        existing.id,
        existing.prize_key,
        existing.slot_number,
        existing.status,
        existing.loan_number,
        existing.customer_id,
        existing.target_scope_id,
        params.reason ? String(params.reason).trim().slice(0, 500) : 'Cleared by admin',
        params.adminId,
      ]
    );

    await conn.commit();
    invalidateDrawListSnapshot();
    const updatedSlots = await listPreassignedSlots(pool);
    const updated = updatedSlots.find((s) => s.id === params.slotId);
    if (!updated) throw new Error(`Preassigned slot #${params.slotId} missing after clear.`);
    return updated;
  } catch (err) {
    await conn.rollback().catch(() => {});
    throw err;
  } finally {
    if (lockAcquired) await releaseLock(conn);
    conn.release();
  }
}

export async function getSlotAudits(
  db: DbHandle,
  slotId?: number | null,
  limit = 50
): Promise<any[]> {
  if (!(await hasPreassignedSlotsTable(db))) {
    return [];
  }
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
  const whereClause = slotId ? 'WHERE a.slot_id = ?' : '';
  const params = slotId ? [slotId, safeLimit] : [safeLimit];
  const [rows]: any = await db.query(
    `SELECT a.*, COALESCE(adm.name, adm.username) AS admin_name
       FROM preassigned_prize_slot_audits a
       LEFT JOIN admins adm ON adm.id = a.admin_id
      ${whereClause}
      ORDER BY a.id DESC
      LIMIT ?`,
    params
  );
  return rows || [];
}

/**
 * Loads ALL currently RESERVED loans, customer IDs, and all coupons belonging to
 * those reserved customers so normal draw pools exclude them everywhere.
 */
export async function loadActiveReservedSets(db: DbHandle): Promise<ActiveReservedSets> {
  const empty: ActiveReservedSets = {
    slots: [],
    customerIds: new Set<number>(),
    loanNumbers: new Set<string>(),
    couponIds: new Set<string>(),
  };

  if (!(await hasPreassignedSlotsTable(db))) {
    return empty;
  }

  const [slotRows]: any = await db.query(
    `SELECT id, prize_key, prize_id, slot_number, draw_level, sub_draw, loan_number, customer_id, target_scope_id
       FROM preassigned_prize_slots
      WHERE status = 'RESERVED'
        AND loan_number IS NOT NULL
        AND customer_id IS NOT NULL`
  );

  if (!slotRows || slotRows.length === 0) {
    return empty;
  }

  const customerIds = new Set<number>();
  const loanNumbers = new Set<string>();
  const couponIds = new Set<string>();

  for (const row of slotRows) {
    const cid = Number(row.customer_id);
    const loan = String(row.loan_number || '').trim().toUpperCase();
    if (cid > 0) customerIds.add(cid);
    if (loan) loanNumbers.add(loan);
    empty.slots.push({
      id: Number(row.id),
      prize_key: row.prize_key,
      prize_id: Number(row.prize_id),
      slot_number: Number(row.slot_number),
      draw_level: row.draw_level,
      sub_draw: String(row.sub_draw || 'MAIN'),
      loan_number: loan,
      customer_id: cid,
      target_scope_id: Number(row.target_scope_id),
    });
  }

  if (customerIds.size > 0) {
    const [custRows]: any = await db.query(
      `SELECT cc.coupon_id, ${loanKeySql('cc', 'c')} AS loan_key
         FROM customer_coupons cc
         JOIN customers c ON c.id = cc.customer_id
        WHERE cc.customer_id IN (?)`,
      [Array.from(customerIds)]
    );
    for (const r of custRows || []) {
      if (r.coupon_id) couponIds.add(String(r.coupon_id));
      if (r.loan_key) loanNumbers.add(String(r.loan_key).trim().toUpperCase());
    }
  }

  empty.customerIds = customerIds;
  empty.loanNumbers = loanNumbers;
  empty.couponIds = couponIds;
  return empty;
}

/**
 * Checks if a draw scope `(drawLevel, scopeId, subDraw)` has a RESERVED preassigned slot
 * whose prize_id is among `prizeIds`. Returns null when this scope runs normally.
 */
export async function getReservedSlotForDraw(
  db: DbHandle,
  drawLevel: string,
  scopeId: number | null,
  subDraw: string,
  prizeIds: number[]
): Promise<ReservedSlotMatch | null> {
  if (!scopeId || (drawLevel !== 'RSM' && drawLevel !== 'ZSM') || prizeIds.length === 0) {
    return null;
  }
  if (!(await hasPreassignedSlotsTable(db))) {
    return null;
  }

  const normalizedSubDraw = String(subDraw || 'MAIN').trim().toUpperCase() || 'MAIN';
  const [[row]]: any = await db.query(
    `SELECT s.*,
            c.name AS customer_name,
            c.mobile AS customer_mobile,
            r.shop_name
       FROM preassigned_prize_slots s
       JOIN customers c ON c.id = s.customer_id
       JOIN retailers r ON r.id = s.retailer_id
      WHERE s.status = 'RESERVED'
        AND s.draw_level = ?
        AND s.target_scope_id = ?
        AND UPPER(TRIM(s.sub_draw)) = ?
        AND s.prize_id IN (?)
      LIMIT 1`,
    [drawLevel, scopeId, normalizedSubDraw, prizeIds]
  );

  if (!row || !row.loan_number || !row.customer_id) {
    return null;
  }

  const normalizedLoan = String(row.loan_number).trim().toUpperCase();
  const details = await fetchCouponsAndOtherLoansForCustomer(
    db,
    normalizedLoan,
    Number(row.customer_id)
  );
  const couponIds = details.couponIds;
  if (couponIds.length === 0) {
    throw new Error(
      `Preassigned slot ${row.prize_key} Slot ${row.slot_number} (${normalizedLoan}) currently has zero linked coupons.`
    );
  }

  return {
    slot_id: Number(row.id),
    prize_key: row.prize_key,
    prize_id: Number(row.prize_id),
    slot_number: Number(row.slot_number),
    draw_level: row.draw_level,
    sub_draw: String(row.sub_draw || 'MAIN'),
    loan_number: normalizedLoan,
    customer_id: Number(row.customer_id),
    customer_name: String(row.customer_name || ''),
    customer_mobile: String(row.customer_mobile || ''),
    retailer_id: Number(row.retailer_id),
    shop_name: String(row.shop_name || ''),
    reference_coupon_id: couponIds[0],
    coupon_ids: couponIds,
    location_id: row.location_id ? Number(row.location_id) : null,
    bsm_id: row.bsm_id ? Number(row.bsm_id) : null,
    asm_id: row.asm_id ? Number(row.asm_id) : null,
    rsm_id: row.rsm_id ? Number(row.rsm_id) : null,
    zsm_id: row.zsm_id ? Number(row.zsm_id) : null,
    target_scope_id: Number(row.target_scope_id),
  };
}

/**
 * Searches eligible / matching loans for the Admin Edit modal picker.
 * Also reports if a search query matches a coupon ID / serial number.
 */
export async function searchLoansForPreassignedSlot(
  db: DbHandle,
  slotId: number,
  query: string,
  limit = 20
): Promise<{
  items: Array<{
    loan_number: string;
    customer_id: number;
    customer_name: string;
    customer_mobile: string;
    retailer_id: number;
    shop_name: string;
    rsm_id: number | null;
    rsm_name: string | null;
    zsm_id: number | null;
    zsm_name: string | null;
    coupon_count: number;
    already_won: boolean;
    already_reserved_slot: string | null;
  }>;
  couponHint: string | null;
}> {
  const [[slot]]: any = await db.query(
    `SELECT id, draw_level, prize_id FROM preassigned_prize_slots WHERE id = ?`,
    [slotId]
  );
  if (!slot) {
    throw new Error(`Preassigned slot #${slotId} not found.`);
  }

  const q = String(query || '').trim();
  const safeLimit = Math.max(1, Math.min(50, Number(limit) || 20));
  const like = `%${q}%`;

  const searchFilter = q
    ? `AND (
         ${loanKeySql('cc', 'c')} LIKE ?
         OR c.name LIKE ?
         OR c.mobile LIKE ?
         OR r.shop_name LIKE ?
         OR rsm.name LIKE ?
       )`
    : '';
  const params: any[] = q ? [like, like, like, like, like, safeLimit * 3] : [safeLimit * 3];

  const [rows]: any = await db.query(
    `SELECT ${loanKeySql('cc', 'c')} AS loan_number,
            MIN(c.id) AS customer_id,
            MIN(c.name) AS customer_name,
            MIN(c.mobile) AS customer_mobile,
            MIN(r.id) AS retailer_id,
            MIN(r.shop_name) AS shop_name,
            MIN(rsm.id) AS rsm_id,
            MIN(rsm.name) AS rsm_name,
            MIN(zsm.id) AS zsm_id,
            MIN(zsm.name) AS zsm_name,
            COUNT(DISTINCT cc.coupon_id) AS coupon_count,
            MAX(CASE WHEN w.id IS NOT NULL THEN 1 ELSE 0 END) AS already_won,
            MAX(CASE WHEN pps.id IS NOT NULL THEN CONCAT(pps.prize_key, ' Slot ', pps.slot_number) ELSE NULL END) AS already_reserved_slot
       FROM customer_coupons cc
       JOIN customers c ON c.id = cc.customer_id
       JOIN coupons cou ON cou.id = cc.coupon_id
       JOIN retailers r ON r.id = cou.retailer_id
       JOIN hierarchy_users bsm ON bsm.id = r.bsm_id
       JOIN bsm_locations bl ON bl.bsm_id = r.bsm_id AND bl.location_id = r.location_id
       JOIN locations loc ON loc.id = bl.location_id
       LEFT JOIN hierarchy_users rsm
         ON bsm.path LIKE CONCAT(rsm.path, '%') AND rsm.role = 'RSM' AND rsm.status = 'Active'
       LEFT JOIN hierarchy_users zsm
         ON zsm.id = loc.zsm_id AND zsm.role = 'ZSM' AND zsm.status = 'Active'
       LEFT JOIN winners w ON w.customer_id = c.id
       LEFT JOIN preassigned_prize_slots pps
         ON pps.status IN ('RESERVED', 'AWARDED')
        AND pps.id <> ?
        AND (pps.active_customer_id = c.id OR pps.active_loan_key = ${loanKeySql('cc', 'c')})
      WHERE c.is_disqualified = FALSE
        AND r.role = 'Retailer'
        AND r.payment_status = 'Paid'
        AND r.is_disqualified = FALSE
        AND bsm.role = 'BSM'
        AND bsm.status = 'Active'
        AND ${loanKeySql('cc', 'c')} IS NOT NULL
        ${searchFilter}
      GROUP BY ${loanKeySql('cc', 'c')}
      HAVING COUNT(DISTINCT cc.customer_id) = 1
         AND COUNT(DISTINCT r.id) = 1
         AND COUNT(DISTINCT r.bsm_id) = 1
         AND COUNT(DISTINCT r.location_id) = 1
         AND MIN(rsm.id) IS NOT NULL
         AND MIN(zsm.id) IS NOT NULL
      ORDER BY already_won ASC, coupon_count DESC, loan_number ASC
      LIMIT ?`,
    [slotId, ...params]
  );

  const loanRegex = getLoanNumberRegex();
  const items = (rows || [])
    .filter((r: any) => loanRegex.test(String(r.loan_number || '')))
    .slice(0, safeLimit)
    .map((r: any) => ({
      loan_number: String(r.loan_number),
      customer_id: Number(r.customer_id),
      customer_name: String(r.customer_name || ''),
      customer_mobile: String(r.customer_mobile || ''),
      retailer_id: Number(r.retailer_id),
      shop_name: String(r.shop_name || ''),
      rsm_id: r.rsm_id ? Number(r.rsm_id) : null,
      rsm_name: r.rsm_name ? String(r.rsm_name) : null,
      zsm_id: r.zsm_id ? Number(r.zsm_id) : null,
      zsm_name: r.zsm_id ? diamondDisplayName(Number(r.zsm_id), r.zsm_name) : null,
      coupon_count: Number(r.coupon_count || 0),
      already_won: Boolean(r.already_won),
      already_reserved_slot: r.already_reserved_slot ? String(r.already_reserved_slot) : null,
    }));

  let couponHint: string | null = null;
  if (q && items.length === 0) {
    const qUpper = q.toUpperCase();
    const [[couHit]]: any = await db.query(
      `SELECT cou.id, cou.serial_no, cou.status, ${loanKeySql('cc', 'c')} AS linked_loan
         FROM coupons cou
         LEFT JOIN customer_coupons cc ON cc.coupon_id = cou.id
         LEFT JOIN customers c ON c.id = cc.customer_id
        WHERE UPPER(TRIM(cou.id)) = ? OR UPPER(TRIM(cou.serial_no)) = ?
        LIMIT 1`,
      [qUpper, qUpper]
    );
    if (couHit) {
      couponHint = couHit.linked_loan
        ? `"${qUpper}" is a coupon ID/serial number (not a loan number), linked to loan ${couHit.linked_loan}.`
        : `"${qUpper}" is a coupon ID/serial number (status: ${couHit.status}) with no customer loan assigned.`;
    }
  }

  return { items, couponHint };
}
