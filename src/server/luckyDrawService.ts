/**
 * ============================================================================
 * LUCKY DRAW SERVICE (FOUR-LEVEL HIERARCHY & RECOVERABLE BATCH ENGINE)
 * Project: Dhanlakshmi Mahaevents
 * 
 * Implements the authoritative business rules:
 * 1. Location-level (BSM) minimum requirement: < 250 issued coupons -> Draw Locked.
 * 2. Independent, configurable ZSM prize distribution rules (ZSM 1 & ZSM 2 2000 -> 141).
 * 3. Four draw levels: BSM (Location-wise), ASM (Gold), RSM (Platinum), ZSM (Diamond).
 * 4. One batch per location with sequential wheel reveals (100% backend-selected winners).
 * 5. Global previous-winner exclusion (customer who won in any previous draw is excluded).
 * 6. Batch recovery across page reloads and network interruptions.
 * 7. Transactional integrity with row-level locks and inventory safeguards.
 * ============================================================================
 */

import crypto from 'crypto';
import { Pool, PoolConnection, RowDataPacket } from 'mysql2/promise';
import {
  verifyTestEnvironmentSafety,
  isProductionDatabaseName,
  isRecognizedTestDatabaseName
} from './environmentConfig';
import type { EnvironmentIsolationStatus } from './environmentConfig';
import {
  LOAN_DRAW_ALGORITHM_VERSION,
  loanKeySql,
  normalizeLoanKey,
  loadConflictingLoans,
  buildLoanEntries,
  selectLoanWinnersWithProof,
  summarizeIssues,
  BuiltPool,
  PoolSummary,
  summarizeBuiltPool,
  DataIssue,
  GlobalLoanMapping,
  LoanCandidate
} from './drawPool';
import {
  loadPreviousWinnerSets,
  isPreviousWinnerRow,
  isPreassignedReservedRow,
  sqlLoanKey,
  type PreviousWinnerSets,
} from './previousWinners';
import {
  PREASSIGNED_PROOF_ALGORITHM_VERSION,
  loadActiveReservedSets,
  getReservedSlotForDraw,
  type ReservedSlotMatch,
} from './preassignedPrizesService';
import { maskMobile } from '../utils/maskMobile';
import { maskWheelSegments } from '../utils/maskLoanNumber';
import { getCampaignGateEligibility, invalidateDrawListSnapshot } from './drawListSnapshot';
import { levelLabel } from '../utils/levelLabels';
import {
  MAIN_SUB_DRAW,
  hasSubDrawColumn,
  loadZsmBatchesWithSubDraw,
  normalizeSubDraw,
  resolveSubDrawStates,
  separateDrawLockReason,
  splitZsmBreakdown,
  subDrawScopeName,
  subDrawWhere,
  isMainDrawDone,
  type DiamondMainProgress,
  diamondBatchDisplayName,
} from './zsmSubDraw';
import { isLevelOrderEnforced } from './drawLevelOrder';
import { diamondDisplayName } from '../utils/diamondName';

// ---------------------------------------------------------------- Diamond order (always on)

let diamondCampaignZsmIdsForTests: number[] | null = null;
/**
 * Tests only (isolated fixture Diamonds): which Diamonds count for the Thar gate. Production never
 * calls this: every active Diamond counts.
 */
export function setDiamondCampaignZsmIdsForTests(ids: number[] | null): void {
  diamondCampaignZsmIdsForTests = ids && ids.length ? ids.map(Number) : null;
}

/**
 * Campaign-wide progress of the Diamond MAIN (116-prize) draws: how many active Diamonds (with a
 * Diamond rule) have their MAIN draw fully completed. A separate draw (the Thar) of any Diamond opens
 * only when done === total. Reverted MAIN batches do not count, so a revert locks the Thar again.
 */
export async function loadDiamondMainProgress(db: Pool | PoolConnection): Promise<DiamondMainProgress> {
  if (!(await hasSubDrawColumn(db))) return { done: 0, total: 0 };
  const [zsms]: any = await db.query("SELECT id FROM hierarchy_users WHERE role = 'ZSM' AND status = 'Active' ORDER BY id");
  let ids: number[] = (zsms || []).map((z: any) => Number(z.id));
  if (diamondCampaignZsmIdsForTests) ids = ids.filter((id) => diamondCampaignZsmIdsForTests!.includes(id));
  let done = 0;
  let total = 0;
  for (const id of ids) {
    const rule = (await getZsmDrawRules(db as any, id, 'ZSM'))[0];
    const plans = rule ? splitZsmBreakdown(rule.gift_breakdown) : [];
    if (!plans.length) continue;
    total++;
    if (isMainDrawDone(resolveSubDrawStates(plans, await loadZsmBatchesWithSubDraw(db, id)))) done++;
  }
  return { done, total };
}

/** "Diamond — Sandip Karale" for a Diamond id (falls back to the level name, never "#id"). */
export async function loadDiamondName(db: Pool | PoolConnection, zsmId: number): Promise<string> {
  const [[z]]: any = await db.query('SELECT name, full_name FROM hierarchy_users WHERE id = ?', [zsmId]);
  return z ? diamondDisplayName(z.name, z.full_name) : levelLabel('ZSM');
}

export {
  verifyTestEnvironmentSafety,
  isProductionDatabaseName,
  isRecognizedTestDatabaseName
};
export type { EnvironmentIsolationStatus };

export type DrawLevel = 'BSM' | 'ASM' | 'RSM' | 'ZSM';

export interface GiftItem {
  prize_id: number;
  name: string;
  quantity: number;
  tier: number;
}

export interface ZsmRule {
  id: number;
  zsm_id: number;
  tier_level: DrawLevel;
  min_coupons: number;
  max_coupons: number | null;
  condition_name: string;
  total_gifts: number;
  gift_breakdown: GiftItem[];
}

export interface WheelSegment {
  id: string | number;
  couponId: string;
  customerName: string;
  shopName: string;
  loanNumber?: string | null;
  color: string;
}

const WHEEL_COLORS = [
  '#b91c1c', // Ruby Red
  '#1d4ed8', // Royal Blue
  '#b45309', // Amber Gold
  '#047857', // Emerald Green
  '#6d28d9', // Deep Purple
  '#c2410c', // Tangerine Orange
  '#0f766e', // Deep Teal
  '#be185d', // Rose Crimson
  '#4338ca', // Rich Indigo
  '#854d0e', // Bronze Gold
  '#059669', // Mint Jade
  '#d97706', // Sunset Amber
];

export const DRAW_ALGORITHM_VERSION = 'HMAC-SHA256-REJECT-V1';

/**
 * Deterministic code-unit string comparator (locale-independent).
 */
function compareStringsCodeUnit(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Creates a deterministic, cryptographically unbiased randomInt(max) function
 * seeded by a 32-byte (64 hex chars) CSPRNG seed using an HMAC-SHA256 counter stream
 * and 32-bit rejection sampling (no modulo bias).
 */
export function createSeededRandomInt(seedHex: string): (max: number) => number {
  const keyBuf = Buffer.from(String(seedHex || '').trim(), 'hex');
  if (keyBuf.length === 0) {
    throw new Error('Invalid seedHex provided to createSeededRandomInt');
  }
  const counterBuf = Buffer.alloc(4);
  let counter = 0;
  let block: Buffer = Buffer.alloc(0);
  let offset = 0;
  const TWO_POW_32 = 0x100000000;

  const nextUInt32 = (): number => {
    if (offset >= block.length) {
      counterBuf.writeUInt32BE(counter, 0);
      counter += 1;
      block = crypto.createHmac('sha256', keyBuf).update(counterBuf).digest();
      offset = 0;
    }
    const val = block.readUInt32BE(offset);
    offset += 4;
    return val;
  };

  return (max: number): number => {
    if (!Number.isFinite(max) || max <= 1) return 0;
    const limit = TWO_POW_32 - (TWO_POW_32 % max);
    let val: number;
    do {
      val = nextUInt32();
    } while (val >= limit);
    return val % max;
  };
}

/**
 * Shuffles an array using the unbiased Fisher-Yates algorithm.
 * Uses seeded HMAC-SHA256 rejection sampling when seedHex is provided,
 * otherwise uses Node's crypto.randomInt().
 */
export function fisherYatesShuffle<T>(array: T[], seedHex?: string): T[] {
  const arr = [...array];
  const randInt = seedHex ? createSeededRandomInt(seedHex) : (max: number) => crypto.randomInt(max);
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export interface EligibleCouponTicket {
  coupon_id: string | number;
  customer_id: number;
  loan_number: string | null | undefined;
  [key: string]: any;
}

export interface PrizeSlot {
  prize_id: number;
  name?: string;
  prize_name?: string;
  tier?: number;
  reveal_order?: number;
  [key: string]: any;
}

export interface SelectedWinnerSlot<
  T extends EligibleCouponTicket = EligibleCouponTicket,
  S extends PrizeSlot = PrizeSlot
> {
  winner: T & { loan_number: string };
  slot: S;
}

export interface DrawBatchProofPayload {
  algorithm_version: string;
  seed_hex: string;
  candidates_hash: string;
  candidate_count: number;
  candidates_json: string;
  prize_slots_json: string;
  winners_hash: string;
  canonical_winners: Array<{
    prize_id: number;
    coupon_id: string;
    customer_id: number;
    loan_number: string;
    reveal_order: number;
  }>;
}

/**
 * Deterministic canonical ticket ordering by coupon_id ascending (code-unit order),
 * with customer_id and loan_number tie-breakers.
 */
function prepareSortedTickets<T extends EligibleCouponTicket>(
  eligibleCoupons: T[]
): Array<T & { loan_number: string }> {
  const valid = (eligibleCoupons || [])
    .filter((row) => {
      const loanNo =
        row?.loan_number !== null && row?.loan_number !== undefined
          ? String(row.loan_number).trim()
          : '';
      return Boolean(loanNo) && row?.customer_id !== null && row?.customer_id !== undefined && Boolean(row?.coupon_id);
    })
    .map((row) => ({
      ...row,
      coupon_id: String(row.coupon_id),
      customer_id: Number(row.customer_id),
      loan_number: String(row.loan_number).trim(),
    }));

  valid.sort((a, b) => {
    const byCoupon = compareStringsCodeUnit(a.coupon_id, b.coupon_id);
    if (byCoupon !== 0) return byCoupon;
    const byCustomer = a.customer_id - b.customer_id;
    if (byCustomer !== 0) return byCustomer;
    return compareStringsCodeUnit(a.loan_number, b.loan_number);
  });

  return valid;
}

function pickUniqueWinnersFromShuffled<
  T extends EligibleCouponTicket,
  S extends PrizeSlot
>(
  shuffled: Array<T & { loan_number: string }>,
  prizeSlots: S[]
): SelectedWinnerSlot<T, S>[] {
  const pickedCustomerIds = new Set<number>();
  const pickedLoanNumbers = new Set<string>();
  const selected: SelectedWinnerSlot<T, S>[] = [];

  for (const ticket of shuffled) {
    if (selected.length >= (prizeSlots || []).length) break;

    const customerId = Number(ticket.customer_id);
    const loanNumber = ticket.loan_number;
    if (!loanNumber || pickedCustomerIds.has(customerId) || pickedLoanNumbers.has(loanNumber)) {
      continue;
    }

    pickedCustomerIds.add(customerId);
    pickedLoanNumbers.add(loanNumber);
    selected.push({
      winner: ticket,
      slot: prizeSlots[selected.length],
    });
  }

  return selected;
}

/**
 * Weighted sampling without replacement with deterministic cryptographic proof generation:
 * - Every eligible coupon row is one ticket (more coupons = more chances).
 * - Sorts candidates by coupon_id ascending (code-unit order) before shuffling.
 * - Shuffles all eligible tickets with unbiased Fisher-Yates backed by seeded HMAC-SHA256.
 * - Walks the shuffled list, taking a ticket only if neither its customer_id
 *   nor its loan_number has been picked in THIS draw yet.
 * - Stops once all prizeSlots are filled.
 */
export function selectWinnersWithProof<
  T extends EligibleCouponTicket,
  S extends PrizeSlot
>(
  eligibleCoupons: T[],
  prizeSlots: S[],
  seedHex?: string
): {
  selected: SelectedWinnerSlot<T, S>[];
  proof: DrawBatchProofPayload;
} {
  const effectiveSeed = seedHex
    ? String(seedHex).trim().toLowerCase()
    : crypto.randomBytes(32).toString('hex');
  const sortedTickets = prepareSortedTickets(eligibleCoupons);

  const canonicalCandidates: Array<[string, number, string]> = sortedTickets.map((t) => [
    String(t.coupon_id),
    Number(t.customer_id),
    String(t.loan_number),
  ]);
  const candidatesJson = JSON.stringify(canonicalCandidates);
  const candidatesHash = crypto.createHash('sha256').update(candidatesJson, 'utf8').digest('hex');

  const canonicalPrizeSlots = (prizeSlots || []).map((s, idx) => ({
    prize_id: Number(s.prize_id),
    name: String(s.name || s.prize_name || ''),
    tier: Number(s.tier || 0),
    reveal_order: Number(s.reveal_order ?? idx + 1),
  }));
  const prizeSlotsJson = JSON.stringify(canonicalPrizeSlots);

  const shuffled = fisherYatesShuffle(sortedTickets, effectiveSeed);
  const selected = pickUniqueWinnersFromShuffled(shuffled, prizeSlots);

  const canonicalWinners = selected.map((entry, idx) => ({
    prize_id: Number(entry.slot.prize_id),
    coupon_id: String(entry.winner.coupon_id),
    customer_id: Number(entry.winner.customer_id),
    loan_number: String(entry.winner.loan_number),
    reveal_order: Number(entry.slot.reveal_order ?? idx + 1),
  }));
  const winnersHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(canonicalWinners), 'utf8')
    .digest('hex');

  return {
    selected,
    proof: {
      algorithm_version: DRAW_ALGORITHM_VERSION,
      seed_hex: effectiveSeed,
      candidates_hash: candidatesHash,
      candidate_count: canonicalCandidates.length,
      candidates_json: candidatesJson,
      prize_slots_json: prizeSlotsJson,
      winners_hash: winnersHash,
      canonical_winners: canonicalWinners,
    },
  };
}

/**
 * Uniform sampling without replacement over UNIQUE loan numbers:
 * - Deduplicates by trimmed uppercase loan_number (coupon count has ZERO effect on win odds).
 * - Delegates to selectLoanWinnersWithProof() so seeded and unseeded draws share exact behavior.
 */
export function selectWinners<
  T extends EligibleCouponTicket,
  S extends PrizeSlot
>(
  eligibleCoupons: T[],
  prizeSlots: S[],
  seedHex?: string
): SelectedWinnerSlot<T, S>[] {
  const byLoan = new Map<string, T & { loan_number: string }>();
  for (const row of eligibleCoupons || []) {
    const loan = row?.loan_number !== null && row?.loan_number !== undefined
      ? String(row.loan_number).trim().toUpperCase()
      : '';
    if (!loan || row?.customer_id === null || row?.customer_id === undefined || !row?.coupon_id) continue;
    const prev = byLoan.get(loan);
    const curCid = String(row.coupon_id);
    if (!prev || compareStringsCodeUnit(curCid, String(prev.coupon_id)) < 0) {
      byLoan.set(loan, { ...row, coupon_id: curCid, customer_id: Number(row.customer_id), loan_number: loan });
    }
  }
  const candidates: LoanCandidate[] = Array.from(byLoan.values()).map((r) => [
    r.loan_number,
    Number(r.customer_id),
    String(r.coupon_id),
  ]);
  const res = selectLoanWinnersWithProof(candidates, prizeSlots, seedHex);
  return res.selected.map(({ entry, slot }) => ({
    winner: byLoan.get(entry[0])!,
    slot,
  }));
}

/**
 * Verifies a persisted draw batch against its cryptographic proof in draw_batch_proofs.
 * Supports both HMAC-SHA256-REJECT-V2-LOAN (unique loan_number entries) and
 * legacy HMAC-SHA256-REJECT-V1 proofs.
 */
export async function verifyDrawBatchProof(
  pool: Pool,
  batchId: string
): Promise<{
  verified: boolean;
  status: 'MATCH' | 'MISMATCH';
  batch_id: string;
  batch_status: string | null;
  algorithm_version: string | null;
  candidate_count: number;
  expected_winners_count: number;
  actual_winners_count: number;
  candidates_hash: string | null;
  recomputed_candidates_hash: string | null;
  candidates_hash_match: boolean;
  stored_winners_hash: string | null;
  recomputed_winners_hash: string | null;
  db_winners_hash: string | null;
  recomputed_winners_hash_match: boolean;
  db_winners_hash_match: boolean;
  winner_source_table: 'winners' | 'winners_reverted' | 'none';
  diffs: Array<{
    index: number;
    reason: string;
    expected: any;
    actual: any;
  }>;
  message: string;
}> {
  const [[proofRow]]: any = await pool.query(
    `SELECT batch_id, algorithm_version, seed_hex, candidates_hash, candidate_count,
            candidates_json, prize_slots_json, winners_hash, created_at
     FROM draw_batch_proofs
     WHERE batch_id = ?`,
    [batchId]
  );

  const [[batchRow]]: any = await pool.query(
    `SELECT batch_id, status, draw_level, scope_id, scope_name, zsm_id, total_winners_count
     FROM draw_batches
     WHERE batch_id = ?`,
    [batchId]
  );

  if (!proofRow) {
    return {
      verified: false,
      status: 'MISMATCH',
      batch_id: batchId,
      batch_status: batchRow?.status || null,
      algorithm_version: null,
      candidate_count: 0,
      expected_winners_count: 0,
      actual_winners_count: 0,
      candidates_hash: null,
      recomputed_candidates_hash: null,
      candidates_hash_match: false,
      stored_winners_hash: null,
      recomputed_winners_hash: null,
      db_winners_hash: null,
      recomputed_winners_hash_match: false,
      db_winners_hash_match: false,
      winner_source_table: 'none',
      diffs: [{ index: -1, reason: 'Missing draw_batch_proofs row', expected: 'proof row', actual: null }],
      message: `MISMATCH: No proof record exists in draw_batch_proofs for batch ${batchId}.`,
    };
  }

  let parsedCandidatesRaw: Array<[string, number, string]> = [];
  let parsedPrizeSlotsRaw: PrizeSlot[] = [];
  try {
    parsedCandidatesRaw = typeof proofRow.candidates_json === 'string'
      ? JSON.parse(proofRow.candidates_json)
      : proofRow.candidates_json;
    parsedPrizeSlotsRaw = typeof proofRow.prize_slots_json === 'string'
      ? JSON.parse(proofRow.prize_slots_json)
      : proofRow.prize_slots_json;
  } catch (err: any) {
    return {
      verified: false,
      status: 'MISMATCH',
      batch_id: batchId,
      batch_status: batchRow?.status || null,
      algorithm_version: proofRow.algorithm_version || null,
      candidate_count: Number(proofRow.candidate_count || 0),
      expected_winners_count: 0,
      actual_winners_count: 0,
      candidates_hash: proofRow.candidates_hash,
      recomputed_candidates_hash: null,
      candidates_hash_match: false,
      stored_winners_hash: proofRow.winners_hash,
      recomputed_winners_hash: null,
      db_winners_hash: null,
      recomputed_winners_hash_match: false,
      db_winners_hash_match: false,
      winner_source_table: 'none',
      diffs: [{ index: -1, reason: `Corrupt proof JSON: ${err.message}`, expected: 'valid JSON', actual: 'parse error' }],
      message: `MISMATCH: Corrupt proof JSON for batch ${batchId}: ${err.message}`,
    };
  }

  const isV2Loan = proofRow.algorithm_version === LOAN_DRAW_ALGORITHM_VERSION;
  const isPreassignedV1 = proofRow.algorithm_version === PREASSIGNED_PROOF_ALGORITHM_VERSION;
  const sha256Hex = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');

  const recomputed = isPreassignedV1
    ? (() => {
        const cands: LoanCandidate[] = (parsedCandidatesRaw || []).map((t) => [
          String(t[0]).trim().toUpperCase(),
          Number(t[1]),
          String(t[2]),
        ]);
        const slots = (parsedPrizeSlotsRaw || []).map((s: any, i: number) => ({
          prize_id: Number(s.prize_id),
          name: String(s.name || ''),
          tier: Number(s.tier || 0),
          reveal_order: Number(s.reveal_order ?? i + 1),
        }));
        const canonicalWinners = slots.map((slot, i) => ({
          prize_id: slot.prize_id,
          loan_number: cands[i]?.[0] || '',
          customer_id: cands[i]?.[1] || 0,
          coupon_id: cands[i]?.[2] || '',
          reveal_order: slot.reveal_order,
        }));
        return {
          proof: {
            candidate_count: cands.length,
            candidates_hash: sha256Hex(JSON.stringify(cands)),
            winners_hash: sha256Hex(JSON.stringify(canonicalWinners)),
            canonical_winners: canonicalWinners,
          },
        };
      })()
    : isV2Loan
      ? selectLoanWinnersWithProof(
          (parsedCandidatesRaw || []).map((t) => [String(t[0]), Number(t[1]), String(t[2])] as LoanCandidate),
          parsedPrizeSlotsRaw || [],
          proofRow.seed_hex
        )
      : selectWinnersWithProof(
          (parsedCandidatesRaw || []).map((tuple) => ({
            coupon_id: String(tuple[0]),
            customer_id: Number(tuple[1]),
            loan_number: String(tuple[2]),
          })),
          parsedPrizeSlotsRaw || [],
          proofRow.seed_hex
        );

  const candidatesCountMatch = Number(proofRow.candidate_count) === recomputed.proof.candidate_count;
  const candidatesHashMatch =
    candidatesCountMatch && recomputed.proof.candidates_hash === proofRow.candidates_hash;
  const recomputedWinnersHashMatch = recomputed.proof.winners_hash === proofRow.winners_hash;

  let winnerSourceTable: 'winners' | 'winners_reverted' | 'none' = 'winners';
  let [actualRows]: any = await pool.query(
    `SELECT w.prize_id, w.coupon_id, w.customer_id,
            COALESCE(NULLIF(TRIM(w.loan_number), ''), NULLIF(TRIM(cc.loan_number), ''), NULLIF(TRIM(c.loan_number), '')) AS loan_number,
            w.reveal_order
     FROM winners w
     LEFT JOIN customers c ON c.id = w.customer_id
     LEFT JOIN customer_coupons cc ON cc.coupon_id = w.coupon_id
     WHERE w.batch_id = ?
     ORDER BY w.reveal_order ASC, w.id ASC`,
    [batchId]
  );

  if ((!actualRows || actualRows.length === 0) && batchRow?.status === 'REVERTED') {
    const [revertedRows]: any = await pool.query(
      `SELECT wr.prize_id, wr.coupon_id, wr.customer_id,
              COALESCE(NULLIF(TRIM(wr.loan_number), ''), NULLIF(TRIM(cc.loan_number), ''), NULLIF(TRIM(c.loan_number), '')) AS loan_number,
              wr.reveal_order
       FROM winners_reverted wr
       LEFT JOIN customers c ON c.id = wr.customer_id
       LEFT JOIN customer_coupons cc ON cc.coupon_id = wr.coupon_id
       WHERE wr.batch_id = ?
       ORDER BY wr.reveal_order ASC, wr.id ASC`,
      [batchId]
    );
    actualRows = revertedRows;
    winnerSourceTable = 'winners_reverted';
  }

  if (!actualRows || actualRows.length === 0) {
    winnerSourceTable = 'none';
  }

  const dbCanonicalWinners = (actualRows || []).map((w: any, idx: number) => {
    const lnRaw = w.loan_number !== null && w.loan_number !== undefined ? String(w.loan_number).trim() : '';
    const useV2Shape = isV2Loan || isPreassignedV1;
    const ln = useV2Shape ? lnRaw.toUpperCase() : lnRaw;
    if (useV2Shape) {
      return {
        prize_id: Number(w.prize_id),
        loan_number: ln,
        customer_id: Number(w.customer_id),
        coupon_id: String(w.coupon_id),
        reveal_order: Number(w.reveal_order ?? idx + 1),
      };
    }
    return {
      prize_id: Number(w.prize_id),
      coupon_id: String(w.coupon_id),
      customer_id: Number(w.customer_id),
      loan_number: ln,
      reveal_order: Number(w.reveal_order ?? idx + 1),
    };
  });

  const dbWinnersHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(dbCanonicalWinners), 'utf8')
    .digest('hex');
  const dbWinnersHashMatch = dbWinnersHash === proofRow.winners_hash;

  const expectedWinners = recomputed.proof.canonical_winners;
  const maxLen = Math.max(expectedWinners.length, dbCanonicalWinners.length);
  const diffs: Array<{ index: number; reason: string; expected: any; actual: any }> = [];

  if (!candidatesCountMatch) {
    diffs.push({
      index: -1,
      reason: 'candidate_count mismatch',
      expected: Number(proofRow.candidate_count),
      actual: recomputed.proof.candidate_count,
    });
  }
  if (!candidatesHashMatch) {
    diffs.push({
      index: -1,
      reason: 'candidates_hash mismatch',
      expected: proofRow.candidates_hash,
      actual: recomputed.proof.candidates_hash,
    });
  }
  if (!recomputedWinnersHashMatch) {
    diffs.push({
      index: -1,
      reason: 'recomputed winners_hash does not match stored winners_hash',
      expected: proofRow.winners_hash,
      actual: recomputed.proof.winners_hash,
    });
  }

  for (let i = 0; i < maxLen; i++) {
    const exp = expectedWinners[i] || null;
    const act = dbCanonicalWinners[i] || null;
    if (!exp || !act) {
      diffs.push({
        index: i,
        reason: !exp ? 'Extra winner row in database' : 'Missing winner row in database',
        expected: exp,
        actual: act,
      });
    } else if (
      exp.prize_id !== act.prize_id ||
      exp.coupon_id !== act.coupon_id ||
      exp.customer_id !== act.customer_id ||
      exp.loan_number !== act.loan_number ||
      exp.reveal_order !== act.reveal_order
    ) {
      diffs.push({
        index: i,
        reason: `Slot ${i + 1} (reveal_order ${exp.reveal_order}) winner mismatch`,
        expected: exp,
        actual: act,
      });
    }
  }

  const verified =
    candidatesHashMatch &&
    recomputedWinnersHashMatch &&
    dbWinnersHashMatch &&
    diffs.length === 0;

  return {
    verified,
    status: verified ? 'MATCH' : 'MISMATCH',
    batch_id: batchId,
    batch_status: batchRow?.status || null,
    algorithm_version: proofRow.algorithm_version || DRAW_ALGORITHM_VERSION,
    candidate_count: Number(proofRow.candidate_count || 0),
    expected_winners_count: expectedWinners.length,
    actual_winners_count: dbCanonicalWinners.length,
    candidates_hash: proofRow.candidates_hash,
    recomputed_candidates_hash: recomputed.proof.candidates_hash,
    candidates_hash_match: candidatesHashMatch,
    stored_winners_hash: proofRow.winners_hash,
    recomputed_winners_hash: recomputed.proof.winners_hash,
    db_winners_hash: dbWinnersHash,
    recomputed_winners_hash_match: recomputedWinnersHashMatch,
    db_winners_hash_match: dbWinnersHashMatch,
    winner_source_table: winnerSourceTable,
    diffs,
    message: verified
      ? `MATCH: Batch ${batchId} (${expectedWinners.length} winners from ${proofRow.candidate_count} entries) matches deterministic ${proofRow.algorithm_version} proof.`
      : `MISMATCH: Batch ${batchId} failed deterministic proof verification (${diffs.length} discrepanc${diffs.length === 1 ? 'y' : 'ies'}).`,
  };
}

/**
 * Generates curated wheel segments for the spinning wheel, keyed by unique loan_number
 * (so a loan with multiple coupons never appears multiple times), placing the true winner
 * at a random winningIndex.
 */
/**
 * Wheel for a batch that is still IN_PROGRESS (recovered on reload, opened on another device or by URL):
 * the batch's winners plus the scope's eligible pool, like a brand-new batch. Winners alone gave a
 * one-slice wheel for a 1-gift draw (Gold / Platinum). Falls back to the winners if the pool cannot load.
 */
export async function generateInProgressWheel(
  db: Pool | PoolConnection,
  batch: { batch_id?: string; draw_level: DrawLevel | string; scope_id: number | string; zsm_id: number | string },
  winner: any,
  winners: any[],
  preloadedConflicts?: Map<string, GlobalLoanMapping>
): Promise<{ segments: WheelSegment[]; winningIndex: number }> {
  let wheelPool: any[] = winners || [];
  try {
    const poolResult = await loadScopeLoanPool(
      db,
      String(batch.draw_level).toUpperCase() as DrawLevel,
      Number(batch.scope_id),
      Number(batch.zsm_id),
      preloadedConflicts
    );
    wheelPool = [...wheelPool, ...poolResult.entries];
  } catch (err: any) {
    console.warn(`[draw] wheel pool for batch ${batch.batch_id || ''} unavailable: ${err?.message || err}`);
  }
  return generateWheelSegments(winner, wheelPool);
}

export function generateWheelSegments(
  winner: any,
  candidatePool: any[],
  targetCount: number = 12
): { segments: WheelSegment[]; winningIndex: number } {
  const keyOf = (c: any) =>
    normalizeLoanKey(c?.loan_number, null) || String(c?.coupon_id || '');
  const winnerKey = keyOf(winner);
  const seen = new Set<string>([winnerKey]);
  const others: any[] = [];
  for (const c of candidatePool || []) {
    const k = keyOf(c);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    others.push(c);
  }
  const shuffledOthers = fisherYatesShuffle(others);

  const selectedCandidates: any[] = [];
  for (let i = 0; i < Math.min(targetCount - 1, shuffledOthers.length); i++) {
    selectedCandidates.push(shuffledOthers[i]);
  }

  // If candidate pool is small, duplicate visually with unique segment keys
  let poolIdx = 0;
  while (selectedCandidates.length + 1 < targetCount && others.length > 0) {
    selectedCandidates.push(others[poolIdx % others.length]);
    poolIdx++;
  }

  // Combine and shuffle winner into candidates
  const combined = fisherYatesShuffle([winner, ...selectedCandidates]);
  const winningIndex = combined.findIndex((c) => keyOf(c) === winnerKey);

  const segments: WheelSegment[] = combined.map((c, idx) => ({
    id: `${keyOf(c)}_${idx}`,
    couponId: c.coupon_id || c.reference_coupon_id,
    customerName: c.customer_name || 'Customer',
    shopName: c.shop_name || 'Shop',
    loanNumber: c.loan_number && String(c.loan_number).trim() ? String(c.loan_number).trim() : null,
    color: WHEEL_COLORS[idx % WHEEL_COLORS.length]
  }));

  // Wheel segments go to the operator screen and the LiveScreen: never send full loan numbers
  // through the wheel (last 4 characters masked; segment ids no longer embed the loan number).
  return { segments: maskWheelSegments(segments) as WheelSegment[], winningIndex: winningIndex >= 0 ? winningIndex : 0 };
}

/**
 * Helper to determine if a given ZSM ID corresponds to ZSM Diamond (Sandip Karale, ID #472).
 * Must support all 5 approved tiers (25, 51, 71, 141, 201) and NEVER be capped at 141 gifts.
 */
export async function isZsmDiamond(pool: Pool, zsmId: number): Promise<boolean> {
  const numericId = Number(zsmId);
  if (numericId === 472) return true;
  if (numericId === 589) return false;
  try {
    const [[zsm]]: any = await pool.query(
      "SELECT id, name, full_name, phone FROM hierarchy_users WHERE id = ? AND role = 'ZSM'",
      [numericId]
    );
    if (!zsm) return false;
    const fullName = String(zsm.full_name || '').trim().toLowerCase();
    const phone = String(zsm.phone || '').trim();
    if (fullName.includes('sandip') || phone === '7679311111') {
      return true;
    }
    if (fullName.includes('praveen') || phone === '7755911122') {
      return false;
    }
    // Check if this ZSM has the 201-gift tier configured in zsm_draw_rules
    const [rules]: any = await pool.query(
      "SELECT id FROM zsm_draw_rules WHERE zsm_id = ? AND total_gifts = 201",
      [numericId]
    );
    if (rules && rules.length > 0) {
      return true;
    }
    const name = String(zsm.name || '').trim().toLowerCase();
    return name === 'diamond' || name === 'zsm diamond';
  } catch (err) {
    console.error('Error in isZsmDiamond check:', err);
    return numericId === 472;
  }
}

/**
 * Helper to determine if a given ZSM ID corresponds to ZSM2 — Diamond1 (Praveen Mishra, ID #589).
 * Final threshold is 2,000 coupons (141 gifts max, never awards 201 gifts); intermediate thresholds (250, 500, 1000) match ZSM1.
 */
export async function isDiamond1Zsm(pool: Pool, zsmId: number): Promise<boolean> {
  const numericId = Number(zsmId);
  // Defensively ensure ZSM Diamond (ID 472) is NEVER classified as Diamond1
  if (numericId === 472) return false;
  if (numericId === 589) return true;
  try {
    const [[zsm]]: any = await pool.query(
      "SELECT id, name, full_name, phone FROM hierarchy_users WHERE id = ? AND role = 'ZSM'",
      [numericId]
    );
    if (!zsm) return false;
    const fullName = String(zsm.full_name || '').trim().toLowerCase();
    const phone = String(zsm.phone || '').trim();
    // Prioritize Sandip Karale exclusion
    if (fullName.includes('sandip') || phone === '7679311111') {
      return false;
    }
    // Prioritize Praveen Mishra inclusion
    if (fullName.includes('praveen') || phone === '7755911122') {
      return true;
    }
    // If ZSM has 201-gift tier configured, it is ZSM Diamond, NOT Diamond1
    const [rules]: any = await pool.query(
      "SELECT id FROM zsm_draw_rules WHERE zsm_id = ? AND total_gifts = 201",
      [numericId]
    );
    if (rules && rules.length > 0) {
      return false;
    }
    const name = String(zsm.name || '').trim().toLowerCase();
    return (
      name === 'diamond1' ||
      name === 'diamond 1' ||
      name === 'zsm2' ||
      name === 'zsm 2' ||
      name.includes('diamond1')
    );
  } catch (err) {
    console.error('Error in isDiamond1Zsm check:', err);
    return numericId === 589;
  }
}

/**
 * Retrieves all configurable draw rules for a ZSM and tier level.
 */
export async function getZsmDrawRules(
  pool: Pool,
  zsmId: number,
  tierLevel: DrawLevel = 'BSM'
): Promise<ZsmRule[]> {
  const [rows]: any = await pool.query(
    `SELECT id, zsm_id, tier_level, min_coupons, max_coupons, condition_name, total_gifts, gift_breakdown
     FROM zsm_draw_rules
     WHERE zsm_id = ? AND tier_level = ?
     ORDER BY min_coupons ASC`,
    [zsmId, tierLevel]
  );

  const isDiamond1 = await isDiamond1Zsm(pool, zsmId);

  return (rows || []).map((r: any) => {
    let breakdown = typeof r.gift_breakdown === 'string' ? JSON.parse(r.gift_breakdown) : r.gift_breakdown;
    let totalGifts = Number(r.total_gifts || 0);

    // Enforce Diamond1 (ZSM 2) rule: Maximum 141 gifts at 2,000 customer-issued coupon threshold
    if (isDiamond1 && tierLevel === 'BSM') {
      totalGifts = Math.min(totalGifts, 141);
      if (Array.isArray(breakdown)) {
        let sum = 0;
        const capped = [];
        for (const g of breakdown) {
          const qty = Number(g.quantity || 0);
          if (sum + qty <= 141) {
            capped.push(g);
            sum += qty;
          } else if (sum < 141) {
            capped.push({ ...g, quantity: 141 - sum });
            sum = 141;
          }
        }
        breakdown = capped;
      }
    }

    return {
      ...r,
      total_gifts: totalGifts,
      gift_breakdown: breakdown
    };
  });
}

/** Pure BSM rule matcher (exact match to resolveApplicableRule for tierLevel='BSM'). */
export function resolveBsmRuleSync(
  rules: ZsmRule[],
  couponCount: number,
  isDiamond1: boolean
): { isEligible: boolean; lockReason: string | null; rule: ZsmRule | null } {
  if (rules.length === 0) {
    return {
      isEligible: false,
      lockReason: `No draw rules configured for this ${levelLabel('ZSM')}`,
      rule: null
    };
  }

  // Initial eligibility threshold for BSM draw is based on the first configured rule (e.g. 250 coupons for both ZSM1 and ZSM2)
  const minRequired = rules[0]?.min_coupons || 250;
  if (couponCount < minRequired) {
    const lockMsg = minRequired > 250
      ? `Draw locked — ${minRequired.toLocaleString('en-IN')} issued coupons required for this ${levelLabel('ZSM')}`
      : 'Draw locked — 250 issued coupons required';
    return {
      isEligible: false,
      lockReason: lockMsg,
      rule: null
    };
  }

  // Find highest matching threshold where couponCount >= min_coupons
  let matchedRule: ZsmRule | null = null;
  for (const rule of rules) {
    if (couponCount >= rule.min_coupons) {
      if (rule.max_coupons === null || couponCount <= rule.max_coupons) {
        matchedRule = rule;
        break;
      } else {
        // Keep best match if falls in open upper tier
        matchedRule = rule;
      }
    }
  }

  if (!matchedRule || !matchedRule.total_gifts || matchedRule.total_gifts <= 0) {
    return {
      isEligible: false,
      lockReason: minRequired > 250
        ? `Draw locked — ${minRequired.toLocaleString('en-IN')} issued coupons required for this ${levelLabel('ZSM')}`
        : 'Draw locked — 250 issued coupons required',
      rule: null
    };
  }

  // Enforce Diamond1 (ZSM 2) rule: Maximum 141 gifts at the 2,000-coupon threshold
  // Issuing 2,000, 2,500, 4,000 or more coupons must NEVER exceed 141 gifts.
  if (isDiamond1) {
    matchedRule = {
      ...matchedRule,
      total_gifts: Math.min(matchedRule.total_gifts, 141),
      gift_breakdown: Array.isArray(matchedRule.gift_breakdown)
        ? capGiftBreakdown(matchedRule.gift_breakdown, 141)
        : matchedRule.gift_breakdown
    };
  }

  return { isEligible: true, lockReason: null, rule: matchedRule };
}

/**
 * Resolves the applicable rule for a location/scope based on actual issued coupons.
 */
export async function resolveApplicableRule(
  pool: Pool,
  zsmId: number,
  tierLevel: DrawLevel,
  couponCount: number,
  preloadedRules?: ZsmRule[]
): Promise<{ isEligible: boolean; lockReason: string | null; rule: ZsmRule | null }> {
  if (tierLevel === 'BSM') {
    const isDiamond1 = await isDiamond1Zsm(pool, zsmId);
    const rules = preloadedRules || await getZsmDrawRules(pool, zsmId, 'BSM');
    return resolveBsmRuleSync(rules, couponCount, isDiamond1);
  }

  // ASM, RSM, ZSM levels
  const rules = await getZsmDrawRules(pool, zsmId, tierLevel);
  const matched = rules[0] || null;
  return {
    isEligible: Boolean(matched),
    lockReason: matched ? null : `No rules configured for ${levelLabel(tierLevel)} level`,
    rule: matched
  };
}

/**
 * Validates that the requested scopeId belongs to the authorized ZSM hierarchy.
 * Prevents cross-ZSM scope injection (IDOR).
 */
export async function validateScopeBelongsToZsm(
  pool: Pool,
  drawLevel: DrawLevel,
  zsmId: number,
  scopeId: number
): Promise<{ valid: boolean; scopeName: string; error?: string }> {
  // 1. Verify ZSM exists and is active
  const [[zsm]]: any = await pool.query(
    "SELECT id, name, full_name, path FROM hierarchy_users WHERE id = ? AND role = 'ZSM' AND status = 'Active'",
    [zsmId]
  );
  if (!zsm) {
    return { valid: false, scopeName: '', error: `Invalid or inactive ${levelLabel('ZSM')} ID #${zsmId}` };
  }

  if (drawLevel === 'BSM') {
    // scopeId must be a location_id with zsm_id = zsmId
    const [[loc]]: any = await pool.query(
      'SELECT id, location_name, zsm_id FROM locations WHERE id = ?',
      [scopeId]
    );
    if (!loc) {
      return { valid: false, scopeName: '', error: `Location #${scopeId} not found` };
    }
    if (Number(loc.zsm_id) !== Number(zsmId)) {
      return {
        valid: false,
        scopeName: loc.location_name,
        error: `Location "${loc.location_name}" (ID #${scopeId}) belongs to ${levelLabel('ZSM')} #${loc.zsm_id}, not selected ${levelLabel('ZSM')} #${zsmId}`
      };
    }
    return { valid: true, scopeName: loc.location_name };
  }

  if (drawLevel === 'ASM') {
    // scopeId must be an ASM under zsm's path
    const [[asm]]: any = await pool.query(
      "SELECT id, name, full_name, path FROM hierarchy_users WHERE id = ? AND role = 'ASM' AND status = 'Active'",
      [scopeId]
    );
    if (!asm) {
      return { valid: false, scopeName: '', error: `${levelLabel('ASM')} #${scopeId} not found or inactive` };
    }
    if (!asm.path || !asm.path.startsWith(zsm.path)) {
      return {
        valid: false,
        scopeName: `${asm.name} (${asm.full_name})`,
        error: `${levelLabel('ASM')} "${asm.name}" (ID #${scopeId}) does not descend from ${levelLabel('ZSM')} #${zsmId} (${zsm.name})`
      };
    }
    return { valid: true, scopeName: `${asm.name} (${asm.full_name || levelLabel('ASM')})` };
  }

  if (drawLevel === 'RSM') {
    // scopeId must be an RSM under zsm's path
    const [[rsm]]: any = await pool.query(
      "SELECT id, name, full_name, path FROM hierarchy_users WHERE id = ? AND role = 'RSM' AND status = 'Active'",
      [scopeId]
    );
    if (!rsm) {
      return { valid: false, scopeName: '', error: `${levelLabel('RSM')} #${scopeId} not found or inactive` };
    }
    if (!rsm.path || !rsm.path.startsWith(zsm.path)) {
      return {
        valid: false,
        scopeName: `${rsm.name} (${rsm.full_name})`,
        error: `${levelLabel('RSM')} "${rsm.name}" (ID #${scopeId}) does not descend from ${levelLabel('ZSM')} #${zsmId} (${zsm.name})`
      };
    }
    return { valid: true, scopeName: `${rsm.name} (${rsm.full_name || levelLabel('RSM')})` };
  }

  if (drawLevel === 'ZSM') {
    // scopeId must equal zsmId
    if (Number(scopeId) !== Number(zsmId)) {
      return {
        valid: false,
        scopeName: '',
        error: `Scope ID #${scopeId} does not match selected ${levelLabel('ZSM')} ID #${zsmId}`
      };
    }
    return { valid: true, scopeName: diamondDisplayName(zsm.name, zsm.full_name) };
  }

  return { valid: false, scopeName: '', error: `Unknown draw level: ${levelLabel(drawLevel)}` };
}

/**
 * ONE-WIN-PER-CUSTOMER RULE (whole campaign, all levels, all ZSMs).
 *
 * Once a customer has ANY row in `winners` (announced or not, batch IN_PROGRESS or COMPLETED),
 * that customer_id, every coupon, and EVERY loan_number linked to that customer is excluded
 * from every later draw. Loans are linked through BOTH customers.loan_number and every
 * customer_coupons.loan_number of the winning customer (plus the loan stored on the winner row).
 * Reverted winners live in `winners_reverted` and therefore do NOT count.
 *
 * Fragments expect aliases `c` (customers) and `cc` (customer_coupons) and carry no '?' params.
 * The database-level backstop is UNIQUE KEY uq_winners_customer (customer_id).
 */
export const EXCLUDED_WINNER_LOANS_SQL = `
  SELECT UPPER(ex_l.loan) FROM (
    SELECT NULLIF(TRIM(w_ex1.loan_number), '') AS loan FROM winners w_ex1
    UNION SELECT NULLIF(TRIM(c_ex.loan_number), '') FROM winners w_ex2 JOIN customers c_ex ON c_ex.id = w_ex2.customer_id
    UNION SELECT NULLIF(TRIM(cc_ex.loan_number), '') FROM winners w_ex3 JOIN customer_coupons cc_ex ON cc_ex.customer_id = w_ex3.customer_id
    UNION SELECT NULLIF(TRIM(cp_ex.loan_number), '') FROM winners w_ex4 JOIN customer_coupons cp_ex ON cp_ex.coupon_id = w_ex4.coupon_id
  ) ex_l
  WHERE ex_l.loan IS NOT NULL`;

export function notPreviousWinnerSql(customerAlias = 'c', customerCouponAlias = 'cc'): string {
  const c = customerAlias;
  const cc = customerCouponAlias;
  return `(
  ${c}.id NOT IN (SELECT w_c1.customer_id FROM winners w_c1 WHERE w_c1.customer_id IS NOT NULL)
  AND ${cc}.coupon_id NOT IN (SELECT w_c2.coupon_id FROM winners w_c2 WHERE w_c2.coupon_id IS NOT NULL)
  AND UPPER(COALESCE(NULLIF(TRIM(${c}.loan_number), ''), '')) NOT IN (${EXCLUDED_WINNER_LOANS_SQL})
  AND UPPER(COALESCE(NULLIF(TRIM(${cc}.loan_number), ''), '')) NOT IN (${EXCLUDED_WINNER_LOANS_SQL})
)`;
}

export const NOT_PREVIOUS_WINNER_SQL = notPreviousWinnerSql('c', 'cc');

export const IS_PREVIOUS_WINNER_SQL = `(NOT ${NOT_PREVIOUS_WINNER_SQL})`;

/**
 * GLOBAL draw lock, held while winners are selected and inserted (the exclusion read and the
 * INSERT happen under it). It is global rather than per-ZSM because the same customer can hold
 * coupons under more than one ZSM (23 such customers on the 2026-12-02 live data).
 */
export const GLOBAL_DRAW_LOCK_KEY = 'dhanlakshmi_draw_global';
const GLOBAL_DRAW_LOCK_TIMEOUT_SECONDS = 60;

export async function acquireGlobalDrawLock(conn: PoolConnection): Promise<void> {
  const [rows]: any = await conn.query('SELECT GET_LOCK(?, ?) AS locked', [
    GLOBAL_DRAW_LOCK_KEY,
    GLOBAL_DRAW_LOCK_TIMEOUT_SECONDS,
  ]);
  if (!rows?.[0]?.locked) {
    throw new Error('Another draw is currently selecting and saving winners. Please retry in a moment.');
  }
}

export async function releaseGlobalDrawLock(conn: PoolConnection): Promise<void> {
  await conn.query('SELECT RELEASE_LOCK(?)', [GLOBAL_DRAW_LOCK_KEY]).catch(() => {});
}

/**
 * Final pre-insert enforcement inside the active DB transaction/lock:
 * Rejects any attempt to insert a customer, loan_number, or coupon belonging to a RESERVED
 * preassigned vehicle slot into `winners` unless explicitly authorized for that exact slot.
 */
export async function assertNoReservedWinnersOnConnection(
  conn: Pool | PoolConnection,
  candidateRows: Array<{
    customer_id: number;
    coupon_id?: string | null;
    loan_number?: string | null;
    preassigned_slot_id?: number | null;
  }>,
  allowedPreassignedSlotId: number | null = null
): Promise<void> {
  if (!candidateRows || candidateRows.length === 0) return;
  const reserved = await loadActiveReservedSets(conn);
  if (
    reserved.customerIds.size === 0 &&
    reserved.couponIds.size === 0 &&
    reserved.loanNumbers.size === 0
  ) {
    return;
  }

  for (const row of candidateRows) {
    const cid = Number(row.customer_id);
    const coupon = row.coupon_id ? String(row.coupon_id).trim().toUpperCase() : '';
    const loan = row.loan_number ? String(row.loan_number).trim().toUpperCase() : '';
    const isReservedCustomer = cid > 0 && reserved.customerIds.has(cid);
    const isReservedCoupon = coupon !== '' && reserved.couponIds.has(coupon);
    const isReservedLoan = loan !== '' && reserved.loanNumbers.has(loan);

    if (!isReservedCustomer && !isReservedCoupon && !isReservedLoan) continue;

    const matchingSlot = reserved.slots.find(
      (s) => s.customer_id === cid || (loan !== '' && s.loan_number === loan)
    );
    const rowSlotId = row.preassigned_slot_id ? Number(row.preassigned_slot_id) : null;
    const authorized =
      allowedPreassignedSlotId !== null &&
      rowSlotId === allowedPreassignedSlotId &&
      matchingSlot?.id === allowedPreassignedSlotId &&
      matchingSlot?.customer_id === cid &&
      (loan === '' || matchingSlot?.loan_number === loan);

    if (!authorized) {
      const slotDesc = matchingSlot
        ? `${matchingSlot.prize_key} Slot ${matchingSlot.slot_number} (${matchingSlot.loan_number})`
        : 'a preassigned vehicle slot';
      throw new Error(
        `Draw aborted and rolled back: customer #${cid}${loan ? ` / loan ${loan}` : ''}${coupon ? ` / coupon ${coupon}` : ''} is RESERVED for ${slotDesc} and cannot win a normal draw.`
      );
    }
  }
}

/**
 * Inserts winner rows. Runs pre-insert reserved-slot validation AND turns duplicate-key errors
 * (uq_winners_customer / coupon_id) into a clear error; the caller's catch rolls back the WHOLE batch.
 */
export async function insertWinnerRowsOrFail(
  conn: PoolConnection,
  sql: string,
  rows: any[],
  options?: {
    allowedPreassignedSlotId?: number | null;
    checkRows?: Array<{
      customer_id: number;
      coupon_id?: string | null;
      loan_number?: string | null;
      preassigned_slot_id?: number | null;
    }>;
  }
): Promise<void> {
  const checkRows =
    options?.checkRows ||
    (rows || []).map((r: any) =>
      Array.isArray(r)
        ? {
            customer_id: Number(r[0]),
            coupon_id: r[2] ? String(r[2]) : null,
            loan_number: r[7] ? String(r[7]) : null,
            preassigned_slot_id: r[14] ? Number(r[14]) : null,
          }
        : {
            customer_id: Number(r?.customer_id || 0),
            coupon_id: r?.coupon_id ? String(r.coupon_id) : null,
            loan_number: r?.loan_number ? String(r.loan_number) : null,
            preassigned_slot_id: r?.preassigned_slot_id ? Number(r.preassigned_slot_id) : null,
          }
    );

  await assertNoReservedWinnersOnConnection(
    conn,
    checkRows,
    options?.allowedPreassignedSlotId ?? null
  );

  try {
    await conn.query(sql, [rows]);
  } catch (err: any) {
    if (err?.code === 'ER_DUP_ENTRY') {
      const detail = String(err.sqlMessage || err.message || '');
      if (detail.includes('uq_winners_customer')) {
        throw new Error(
          `Draw aborted and rolled back: a selected customer has already won in this campaign (one win per customer is enforced by uq_winners_customer). No winners were saved. Detail: ${detail}`
        );
      }
      throw new Error(`Draw aborted and rolled back: duplicate winner record. No winners were saved. Detail: ${detail}`);
    }
    throw err;
  }
}

const BASE_SCOPE_RETAILER_WHERE = `
  r.role = 'Retailer'
  AND r.payment_status = 'Paid'
  AND r.is_disqualified = FALSE
  AND r.bsm_id IS NOT NULL
  AND bsm.role = 'BSM'
  AND bsm.status = 'Active'
  AND EXISTS (
    SELECT 1
    FROM bsm_locations bl
    JOIN locations bl_loc ON bl_loc.id = bl.location_id
    WHERE bl.bsm_id = r.bsm_id
      AND bl.location_id = r.location_id
      AND bl_loc.zsm_id = ?
  )
`;

/**
 * Resolves authoritative zsm_id from scopeId when available so BSM/ASM/RSM/ZSM
 * queries never accidentally apply the wrong ZSM filter.
 */
async function resolveEffectiveZsmId(
  pool: Pool,
  drawLevel: DrawLevel,
  zsmId: number | null | undefined,
  scopeId: number | null | undefined
): Promise<number> {
  if (drawLevel === 'ZSM' && scopeId) {
    return Number(scopeId);
  }
  if (drawLevel === 'BSM' && scopeId) {
    const [[loc]]: any = await pool.query('SELECT zsm_id FROM locations WHERE id = ?', [scopeId]);
    if (loc?.zsm_id) return Number(loc.zsm_id);
  }
  if ((drawLevel === 'ASM' || drawLevel === 'RSM') && scopeId && !zsmId) {
    const [[hu]]: any = await pool.query('SELECT path FROM hierarchy_users WHERE id = ?', [scopeId]);
    const rootSegment = String(hu?.path || '').split('/').filter(Boolean)[0];
    if (rootSegment && Number(rootSegment) > 0) return Number(rootSegment);
  }
  return Number(zsmId || 472);
}

/**
 * Unified SQL scope condition builder used by EVERY query that counts or selects participants
 * across all 4 levels (BSM, ASM, RSM, ZSM).
 *
 * Expects table aliases `cou` (coupons, or joined before/after) and `r` (retailers).
 * Base rule for all levels:
 *   - cou.retailer_id = r.id (in caller JOIN)
 *   - r.role = 'Retailer', r.payment_status = 'Paid', r.is_disqualified = FALSE
 *   - r.bsm_id IS NOT NULL and assigned BSM is Active
 *   - EXISTS (bsm_locations bl JOIN locations bl_loc ... bl_loc.zsm_id = :zsmId)
 *   - Never falls back to COALESCE(cou.location_id, r.location_id).
 * Level rules:
 *   - BSM: r.location_id = :scopeId (or grouped by r.location_id when scopeId is null)
 *   - ASM / RSM / ZSM: bsm.path LIKE CONCAT(scope_u.path, '%')
 *
 * NOTE: joinSql contains ZERO '?' placeholders; all parameters belong to whereSql in exact order.
 */
export function buildScopeCondition(
  drawLevel: DrawLevel,
  scopeId: number | null,
  zsmId: number
): { joinSql: string; whereSql: string; scopeGroupExpr: string; params: any[] } {
  const baseJoin = `JOIN hierarchy_users bsm ON r.bsm_id = bsm.id`;

  switch (drawLevel) {
    case 'BSM':
      if (scopeId !== null && scopeId !== undefined) {
        return {
          joinSql: baseJoin,
          scopeGroupExpr: 'r.location_id',
          whereSql: `r.location_id = ? AND ${BASE_SCOPE_RETAILER_WHERE}`,
          params: [scopeId, zsmId]
        };
      }
      return {
        joinSql: baseJoin,
        scopeGroupExpr: 'r.location_id',
        whereSql: BASE_SCOPE_RETAILER_WHERE,
        params: [zsmId]
      };

    case 'ASM':
    case 'RSM':
      if (scopeId !== null && scopeId !== undefined) {
        return {
          joinSql: `${baseJoin} JOIN hierarchy_users scope_u ON bsm.path LIKE CONCAT(scope_u.path, '%')`,
          scopeGroupExpr: 'scope_u.id',
          whereSql: `scope_u.id = ? AND scope_u.role = '${drawLevel}' AND scope_u.status = 'Active' AND ${BASE_SCOPE_RETAILER_WHERE}`,
          params: [scopeId, zsmId]
        };
      }
      return {
        joinSql: `${baseJoin} JOIN hierarchy_users scope_u ON bsm.path LIKE CONCAT(scope_u.path, '%') JOIN hierarchy_users zsm_root ON scope_u.path LIKE CONCAT(zsm_root.path, '%')`,
        scopeGroupExpr: 'scope_u.id',
        whereSql: `zsm_root.id = ? AND zsm_root.role = 'ZSM' AND scope_u.role = '${drawLevel}' AND scope_u.status = 'Active' AND ${BASE_SCOPE_RETAILER_WHERE}`,
        params: [zsmId, zsmId]
      };

    case 'ZSM': {
      const targetZsmId = scopeId !== null && scopeId !== undefined ? scopeId : zsmId;
      return {
        joinSql: `${baseJoin} JOIN hierarchy_users scope_u ON bsm.path LIKE CONCAT(scope_u.path, '%')`,
        scopeGroupExpr: 'scope_u.id',
        whereSql: `scope_u.id = ? AND scope_u.role = 'ZSM' AND scope_u.status = 'Active' AND ${BASE_SCOPE_RETAILER_WHERE}`,
        params: [targetZsmId, zsmId]
      };
    }
  }
}

export interface UnmappedRetailerInfo {
  retailer_id: number;
  shop_name: string;
  owner_name: string;
  contact_no: string;
  location_id: number | null;
  location_name: string | null;
  zsm_id: number | null;
  bsm_id: number | null;
  bsm_name: string | null;
  bsm_status: string | null;
  assigned_coupons_count: number;
  total_retailer_coupons: number;
  failure_reason: string;
}

/**
 * Lists paid retailers with customer-assigned coupons under a ZSM that FAIL the unified
 * base scoping rule (missing bsm_id, inactive/invalid BSM, or (bsm_id, location_id) not
 * mapped in bsm_locations for the ZSM).
 */
export async function getUnmappedRetailers(
  pool: Pool,
  zsmId?: number | null
): Promise<{
  zsm_id: number | null;
  unmapped_retailers_count: number;
  unmapped_coupons_count: number;
  retailers: UnmappedRetailerInfo[];
}> {
  const hasZsmFilter = zsmId !== null && zsmId !== undefined && Number(zsmId) > 0;
  const effectiveZsm = hasZsmFilter ? Number(zsmId) : null;

  const params: any[] = [];
  let zsmOwnershipSql = '';
  let existsZsmClause = '';
  if (effectiveZsm !== null) {
    zsmOwnershipSql = `AND (l.zsm_id = ? OR bsm.path LIKE CONCAT('/', ?, '/%'))`;
    existsZsmClause = `AND bl_loc.zsm_id = ?`;
    params.push(effectiveZsm, effectiveZsm, effectiveZsm);
  }

  const [rows]: any = await pool.query(
    `SELECT
       r.id AS retailer_id,
       r.shop_name,
       r.owner_name,
       r.contact_no,
       r.location_id,
       l.location_name,
       l.zsm_id,
       r.bsm_id,
       COALESCE(bsm.full_name, bsm.name) AS bsm_name,
       bsm.role AS bsm_role,
       bsm.status AS bsm_status,
       COUNT(DISTINCT cou.id) AS total_retailer_coupons,
       COUNT(DISTINCT CASE WHEN c.id IS NOT NULL THEN cc.coupon_id ELSE cc.coupon_id END) AS assigned_coupons_count,
       EXISTS (
         SELECT 1
         FROM bsm_locations bl
         JOIN locations bl_loc ON bl_loc.id = bl.location_id
         WHERE bl.bsm_id = r.bsm_id
           AND bl.location_id = r.location_id
           ${existsZsmClause}
       ) AS has_valid_bsm_location
     FROM retailers r
     JOIN coupons cou ON cou.retailer_id = r.id
     JOIN customer_coupons cc ON cc.coupon_id = cou.id
     LEFT JOIN customers c ON cc.customer_id = c.id AND c.is_disqualified = FALSE
     LEFT JOIN locations l ON l.id = r.location_id
     LEFT JOIN hierarchy_users bsm ON bsm.id = r.bsm_id
     WHERE r.role = 'Retailer'
       AND r.payment_status = 'Paid'
       AND r.is_disqualified = FALSE
       ${zsmOwnershipSql}
     GROUP BY r.id, r.shop_name, r.owner_name, r.contact_no, r.location_id,
              l.location_name, l.zsm_id, r.bsm_id, bsm.full_name, bsm.name, bsm.role, bsm.status
     HAVING assigned_coupons_count > 0
        AND (
          r.bsm_id IS NULL
          OR bsm_role IS NULL
          OR bsm_role != 'BSM'
          OR bsm_status != 'Active'
          OR has_valid_bsm_location = 0
        )
     ORDER BY assigned_coupons_count DESC, r.id ASC`,
    params
  );

  return mapUnmappedRetailerRows(rows || [], effectiveZsm);
}

/** Shared row -> response mapping for getUnmappedRetailers() and its cached list-snapshot variant. */
export function mapUnmappedRetailerRows(
  rows: any[],
  effectiveZsm: number | null
): {
  zsm_id: number | null;
  unmapped_retailers_count: number;
  unmapped_coupons_count: number;
  retailers: UnmappedRetailerInfo[];
} {
  const retailers: UnmappedRetailerInfo[] = rows.map((row: any) => {
    let failure_reason = 'Invalid hierarchy mapping';
    if (!row.bsm_id) {
      failure_reason = `Retailer has no ${levelLabel('BSM')} assigned`;
    } else if (!row.bsm_role || row.bsm_role !== 'BSM') {
      failure_reason = `Assigned user #${row.bsm_id} is not an active ${levelLabel('BSM')}`;
    } else if (row.bsm_status !== 'Active') {
      failure_reason = `Assigned ${levelLabel('BSM')} #${row.bsm_id} (${row.bsm_name || 'Unknown'}) status is ${row.bsm_status}`;
    } else if (!Number(row.has_valid_bsm_location)) {
      failure_reason = `Retailer (#${row.retailer_id}, location #${row.location_id}) is missing ${levelLabel('BSM')} location mapping for ${levelLabel('ZSM')}`;
    }

    return {
      retailer_id: Number(row.retailer_id),
      shop_name: row.shop_name || 'Unknown Shop',
      owner_name: row.owner_name || '',
      contact_no: row.contact_no || '',
      location_id: row.location_id ? Number(row.location_id) : null,
      location_name: row.location_name || null,
      zsm_id: row.zsm_id ? Number(row.zsm_id) : null,
      bsm_id: row.bsm_id ? Number(row.bsm_id) : null,
      bsm_name: row.bsm_name || null,
      bsm_status: row.bsm_status || null,
      assigned_coupons_count: Number(row.assigned_coupons_count || 0),
      total_retailer_coupons: Number(row.total_retailer_coupons || 0),
      failure_reason
    };
  });

  const unmapped_coupons_count = retailers.reduce((sum, r) => sum + r.assigned_coupons_count, 0);

  return {
    zsm_id: effectiveZsm,
    unmapped_retailers_count: retailers.length,
    unmapped_coupons_count,
    retailers
  };
}

/**
 * Lists all draw scopes for a given draw level and ZSM.
 */
export const isBatchFullyCompleted = (b: any): boolean =>
  Boolean(
    b &&
      String(b.status || '').toUpperCase() === 'COMPLETED' &&
      Number(b.total_winners_count || 0) > 0 &&
      Number(b.revealed_winners_count || 0) >= Number(b.total_winners_count || 0)
  );

/** Diamond1 BSM cap: keeps the first `cap` gifts of a breakdown (same rule as previewDrawScope). */
export function capGiftBreakdown(breakdown: GiftItem[], cap: number): GiftItem[] {
  let running = 0;
  const capped: GiftItem[] = [];
  for (const g of breakdown || []) {
    const qty = Number(g.quantity || 0);
    if (running + qty <= cap) {
      capped.push(g);
      running += qty;
    } else if (running < cap) {
      capped.push({ ...g, quantity: cap - running });
      running = cap;
    }
  }
  return capped;
}

/**
 * Allocation check for a scope that still has to be drawn: every prize of its gift breakdown needs a
 * zsm_prize_inventory row with allocated_quantity > 0 for the scope's ZSM. Such a scope stays pending
 * (it blocks the next level) and is reported as "allocation missing".
 */
export function allocationCheck(
  needsDraw: boolean,
  breakdown: GiftItem[],
  allocatedByPrize: Map<number, number>
): { missing: boolean; missingPrizes: string[] } {
  if (!needsDraw || !breakdown || breakdown.length === 0) return { missing: false, missingPrizes: [] };
  const missingPrizes = breakdown
    .filter((g) => Number(g.quantity || 0) > 0 && !(Number(allocatedByPrize.get(Number(g.prize_id)) || 0) > 0))
    .map((g) => String(g.name || `Prize #${g.prize_id}`));
  return { missing: missingPrizes.length > 0, missingPrizes };
}

export const UPPER_LEVEL_FALLBACKS: Record<Exclude<DrawLevel, 'BSM'>, { condition: string; gifts: number }> = {
  ASM: { condition: `${levelLabel('ASM')} Draw (Honda Activa)`, gifts: 1 },
  RSM: { condition: `${levelLabel('RSM')} Draw (Alto Car)`, gifts: 1 },
  ZSM: { condition: `${levelLabel('ZSM')} Draw (117 Prizes)`, gifts: 117 },
};

/** Base BSM eligibility + allocation status (independent of draw_batches). Shared by assembleDrawScopes and gate cache. */
export function evalBsmBaseEligibility(
  issued: number,
  eligibleCustomers: number,
  bsmRules: ZsmRule[],
  isDiamond1: boolean,
  allocatedByPrize: Map<number, number>
): { base_eligible: boolean; alloc_missing_if_pending: boolean } {
  const minRequired = bsmRules[0]?.min_coupons || 250;
  const ruleCheck = resolveBsmRuleSync(bsmRules, issued, isDiamond1);
  const totalGifts = isDiamond1 ? Math.min(ruleCheck.rule?.total_gifts || 0, 141) : (ruleCheck.rule?.total_gifts || 0);
  const breakdown = isDiamond1 ? capGiftBreakdown(ruleCheck.rule?.gift_breakdown || [], 141) : (ruleCheck.rule?.gift_breakdown || []);
  const base_eligible =
    ruleCheck.isEligible &&
    issued >= minRequired &&
    eligibleCustomers > 0 &&
    !(totalGifts > 0 && eligibleCustomers < totalGifts);
  const alloc_missing_if_pending = allocationCheck(true, breakdown, allocatedByPrize).missing;
  return { base_eligible, alloc_missing_if_pending };
}

/** Base ASM/RSM/ZSM eligibility + allocation status (independent of draw_batches). */
export function evalUpperBaseEligibility(
  drawLevel: Exclude<DrawLevel, 'BSM'>,
  eligible: number,
  levelRule: ZsmRule | null,
  allocatedByPrize: Map<number, number>
): { base_eligible: boolean; alloc_missing_if_pending: boolean } {
  const requiredGifts = Number(levelRule?.total_gifts || UPPER_LEVEL_FALLBACKS[drawLevel].gifts);
  const base_eligible = Boolean(levelRule) && eligible > 0 && eligible >= requiredGifts;
  const alloc_missing_if_pending = allocationCheck(true, levelRule?.gift_breakdown || [], allocatedByPrize).missing;
  return { base_eligible, alloc_missing_if_pending };
}

/** A scope that must still be drawn: eligible (or a batch is open) and not fully completed. */
export const isScopePending = (s: any): boolean =>
  Boolean(s) &&
  !s.is_completed &&
  (Boolean(s.is_eligible) || Boolean(s.active_batch) || Boolean(s.waiting_on_previous_draw));

/** Scopes counted in progress totals: eligible, in progress or completed (not-eligible scopes never count). */
export const isScopeCounted = (s: any): boolean =>
  Boolean(s) && (Boolean(s.is_completed) || isScopePending(s));

export interface ZsmLevelProgress {
  zsm_id: number;
  zsm_name: string;
  total: number;
  completed: number;
  pending: number;
  allocation_missing: number;
}

export interface CampaignLevelProgress {
  level: DrawLevel;
  total: number;
  completed: number;
  pending: number;
  allocation_missing: number;
  by_zsm: ZsmLevelProgress[];
  /** e.g. "BSM: 150/179 completed (472: 102/102, 589: 48/77)" */
  label: string;
}

function buildCampaignLevelProgress(level: DrawLevel, by_zsm: ZsmLevelProgress[]): CampaignLevelProgress {
  const sum = (k: keyof ZsmLevelProgress) => by_zsm.reduce((a, z) => a + Number(z[k] || 0), 0);
  const total = sum('total');
  const completed = sum('completed');
  return {
    level,
    total,
    completed,
    pending: sum('pending'),
    allocation_missing: sum('allocation_missing'),
    by_zsm,
    label: `${levelLabel(level)}: ${completed}/${total} completed (${by_zsm.map((z) => `${z.zsm_id}: ${z.completed}/${z.total}`).join(', ')})`,
  };
}

/** Campaign-wide progress of one level from the per-ZSM scope lists. */
export function summarizeCampaignLevel(
  level: DrawLevel,
  scopesByZsm: { zsm_id: number; zsm_name: string; scopes: any[] }[]
): CampaignLevelProgress {
  const by_zsm: ZsmLevelProgress[] = scopesByZsm.map(({ zsm_id, zsm_name, scopes }) => {
    const counted = (scopes || []).filter(isScopeCounted);
    const pendingScopes = counted.filter(isScopePending);
    return {
      zsm_id: Number(zsm_id),
      zsm_name,
      total: counted.length,
      completed: counted.filter((s: any) => s.is_completed).length,
      pending: pendingScopes.length,
      allocation_missing: pendingScopes.filter((s: any) => s.allocation_missing).length,
    };
  });
  return buildCampaignLevelProgress(level, by_zsm);
}

const LEVEL_ORDER: DrawLevel[] = ['BSM', 'ASM', 'RSM', 'ZSM'];
const levelUnit = (level: DrawLevel, n: number) =>
  level === 'BSM' ? `${levelLabel('BSM')} location${n === 1 ? '' : 's'}` : `${levelLabel(level)} scope${n === 1 ? '' : 's'}`;

/**
 * Campaign-wide lock reason for `target`, or null when it is unlocked: every eligible scope of every
 * previous level in EVERY active ZSM must be fully completed. Not-eligible scopes never block, an
 * eligible scope without allocation does ("allocation missing"), REVERTED batches count as not done.
 * e.g. "Gold locked: 12 Silver locations pending (Diamond 589: 12)".
 */
export function campaignLevelLockReason(
  target: DrawLevel,
  progress: Partial<Record<DrawLevel, CampaignLevelProgress>>
): string | null {
  // DRAW_ENFORCE_LEVEL_ORDER=false (default): no level order, every level is open
  if (!isLevelOrderEnforced()) return null;
  const targetIdx = LEVEL_ORDER.indexOf(target);
  for (let i = 0; i < targetIdx; i++) {
    const prior = LEVEL_ORDER[i];
    const p = progress[prior];
    if (!p) continue;
    if (p.pending > 0) {
      const parts = p.by_zsm
        .filter((z) => z.pending > 0)
        .map((z) => `${levelLabel('ZSM')} ${z.zsm_id}: ${z.pending}${z.allocation_missing > 0 ? `, ${z.allocation_missing} allocation missing` : ''}`);
      return `${levelLabel(target)} locked: ${p.pending} ${levelUnit(prior, p.pending)} pending (${parts.join('; ')})`;
    }
    if (prior === 'BSM' && p.completed === 0) {
      return `${levelLabel(target)} locked: no ${levelLabel('BSM')} location has been completed yet`;
    }
  }
  return null;
}

/**
 * The ZSM a draw scope belongs to (no default ZSM): BSM -> locations.zsm_id, ASM/RSM -> the ZSM at the
 * root of the user's hierarchy path, ZSM -> the scope itself. null when it cannot be resolved.
 */
export async function resolveScopeZsmId(pool: Pool, drawLevel: DrawLevel, scopeId: number): Promise<number | null> {
  const id = Number(scopeId);
  if (!id) return null;
  if (drawLevel === 'BSM') {
    const [[loc]]: any = await pool.query('SELECT zsm_id FROM locations WHERE id = ?', [id]);
    return loc?.zsm_id ? Number(loc.zsm_id) : null;
  }
  if (drawLevel === 'ZSM') {
    const [[z]]: any = await pool.query("SELECT id FROM hierarchy_users WHERE id = ? AND role = 'ZSM'", [id]);
    return z ? id : null;
  }
  const [[u]]: any = await pool.query(
    `SELECT zsm.id AS zsm_id
       FROM hierarchy_users hu
       JOIN hierarchy_users zsm ON zsm.role = 'ZSM' AND hu.path LIKE CONCAT(zsm.path, '%')
      WHERE hu.id = ? AND hu.role = ?
      LIMIT 1`,
    [id, drawLevel]
  );
  return u?.zsm_id ? Number(u.zsm_id) : null;
}

/** Per-ZSM scope lists for the given levels across every active ZSM (authoritative SQL path). */
export async function loadCampaignScopes(
  pool: Pool,
  levels: DrawLevel[],
  preloadedConflicts?: Map<string, GlobalLoanMapping>,
  /** Tests only: restrict to these ZSM ids. Production callers never pass it (= every active ZSM). */
  onlyZsmIds?: number[]
): Promise<Partial<Record<DrawLevel, { zsm_id: number; zsm_name: string; scopes: any[] }[]>>> {
  const conflicts = preloadedConflicts ?? (await loadConflictingLoans(pool));
  const allZsms = await getActiveZsms(pool);
  const zsms = onlyZsmIds ? allZsms.filter((z) => onlyZsmIds.includes(Number(z.id))) : allZsms;
  const out: Partial<Record<DrawLevel, { zsm_id: number; zsm_name: string; scopes: any[] }[]>> = {};
  // Every (level, ZSM) pair in parallel: the gate costs the slowest pair, not the sum
  const lists = await Promise.all(
    levels.map((level) =>
      Promise.all(
        zsms.map(async (z) => ({
          zsm_id: Number(z.id),
          zsm_name: String(z.name || z.full_name || `${levelLabel('ZSM')} ${z.id}`),
          scopes: await getDrawScopes(pool, level, Number(z.id), conflicts),
        }))
      )
    )
  );
  levels.forEach((level, i) => { out[level] = lists[i]; });
  return out;
}

/**
 * Enforces the campaign-wide level order BSM -> ASM -> RSM -> ZSM across ALL active ZSMs:
 * a level unlocks only when every eligible scope of every previous level in every active ZSM is
 * fully completed. `_zsmId` (the ZSM being drawn) does not narrow the check.
 *
 * Uses cached scope eligibility from drawListSnapshot and ALWAYS reads draw_batches fresh
 * (one small query) so a just-completed or just-reverted batch is never missed.
 */
export async function assertLevelUnlocked(
  pool: Pool,
  drawLevel: DrawLevel,
  _zsmId?: number,
  _preloadedConflicts?: Map<string, GlobalLoanMapping>,
  /** Tests only (fixture campaigns): restrict to these ZSM ids. Draw paths never pass it. */
  testOnlyZsmIds?: number[]
): Promise<void> {
  // DRAW_ENFORCE_LEVEL_ORDER=false (default): no level order, never blocks
  if (!isLevelOrderEnforced()) return;
  const targetIdx = LEVEL_ORDER.indexOf(drawLevel);
  if (targetIdx <= 0) return;
  const priorLevels = LEVEL_ORDER.slice(0, targetIdx);

  const [gateByLevel, [batchRows]]: any = await Promise.all([
    getCampaignGateEligibility(pool, priorLevels),
    pool.query(
      `SELECT zsm_id, draw_level, scope_id, status, total_winners_count, revealed_winners_count
         FROM draw_batches
        WHERE draw_level IN (?) AND status IN ('IN_PROGRESS', 'COMPLETED')
        ORDER BY created_at DESC`,
      [priorLevels]
    ),
  ]);

  // Index latest IN_PROGRESS and COMPLETED batch per (zsm_id, draw_level, scope_id), mirroring assembleDrawScopes
  const activeBatchMap = new Map<string, any>();
  const completedBatchMap = new Map<string, any>();
  for (const b of batchRows || []) {
    if (!b.scope_id || !b.zsm_id) continue;
    const key = `${Number(b.zsm_id)}:${String(b.draw_level)}:${Number(b.scope_id)}`;
    if (b.status === 'IN_PROGRESS' && !activeBatchMap.has(key)) {
      activeBatchMap.set(key, b);
    } else if (b.status === 'COMPLETED' && !completedBatchMap.has(key)) {
      completedBatchMap.set(key, b);
    }
  }

  const progress: Partial<Record<DrawLevel, CampaignLevelProgress>> = {};
  for (const lvl of priorLevels) {
    const zsms = gateByLevel[lvl] || [];
    const filtered = testOnlyZsmIds ? zsms.filter((z: any) => testOnlyZsmIds.includes(Number(z.zsm_id))) : zsms;
    const by_zsm: ZsmLevelProgress[] = filtered.map((z: any) => {
      let total = 0;
      let completed = 0;
      let pending = 0;
      let allocation_missing = 0;
      for (const s of z.scopes) {
        const key = `${Number(z.zsm_id)}:${lvl}:${Number(s.scope_id)}`;
        const activeBatch = activeBatchMap.get(key) || null;
        const completedBatch = !activeBatch ? (completedBatchMap.get(key) || null) : null;
        const isCompleted = isBatchFullyCompleted(completedBatch);
        const isPending = !isCompleted && (Boolean(s.base_eligible) || Boolean(activeBatch));
        if (!isCompleted && !isPending) continue;
        total++;
        if (isCompleted) {
          completed++;
        } else {
          pending++;
          if (s.alloc_missing_if_pending) allocation_missing++;
        }
      }
      return { zsm_id: Number(z.zsm_id), zsm_name: z.zsm_name, total, completed, pending, allocation_missing };
    });
    progress[lvl] = buildCampaignLevelProgress(lvl, by_zsm);
  }

  const reason = campaignLevelLockReason(drawLevel, progress);
  if (reason) throw new Error(`Progression Blocked: ${reason}`);
}

/**
 * Loads the eligible loan pool for a specific scope using drawPool.ts:
 *  - Canonical loan = UPPER(TRIM(customer_coupons.loan_number)), fallback customers.loan_number
 *  - Excludes previous winners, disqualified customers, unmapped/disqualified retailers
 *  - Excludes and reports MISSING_LOAN_NUMBER, JUNK_LOAN_NUMBER, and campaign-wide conflicts
 *
 * The previous-winner rule is applied in code (previousWinners.ts): the winner sets are loaded once
 * on `db` (inside a draw: the transaction connection, after the global draw lock) instead of the
 * per-row NOT IN subquery. Same rows as notPreviousWinnerSql().
 * previouslyExcludedWinners = distinct loans of this scope's previous-winner rows (shown in previews).
 */
export async function loadScopeLoanPool(
  db: Pool | PoolConnection,
  drawLevel: DrawLevel,
  scopeId: number,
  zsmId: number,
  preloadedConflicts?: Map<string, GlobalLoanMapping>,
  preloadedWinners?: PreviousWinnerSets
): Promise<BuiltPool & { conflicts: Map<string, GlobalLoanMapping>; previouslyExcludedWinners: number }> {
  const conflicts = preloadedConflicts ?? (await loadConflictingLoans(db));
  const winners = preloadedWinners ?? (await loadPreviousWinnerSets(db));
  const reserved = await loadActiveReservedSets(db);
  const scopeCond = buildScopeCondition(drawLevel, scopeId, zsmId);
  const [allRows]: any = await db.query(
    `SELECT
       cc.coupon_id,
       cc.customer_id,
       c.name AS customer_name,
       c.mobile AS customer_mobile,
       cc.loan_number AS cc_loan_number,
       c.loan_number AS customer_loan_number,
       r.id AS retailer_id,
       r.shop_name,
       r.location_id,
       r.bsm_id,
       bsm.path AS bsm_path
     FROM customer_coupons cc
     JOIN customers c ON cc.customer_id = c.id
     JOIN coupons cou ON cc.coupon_id = cou.id
     JOIN retailers r ON cou.retailer_id = r.id
     ${scopeCond.joinSql}
     WHERE c.is_disqualified = FALSE
       AND ${scopeCond.whereSql}`,
    scopeCond.params
  );
  const rows: any[] = [];
  const excludedLoanKeys = new Set<string>();
  for (const row of allRows || []) {
    if (isPreviousWinnerRow(row, winners)) {
      const key = sqlLoanKey(row.cc_loan_number, row.customer_loan_number);
      if (key) excludedLoanKeys.add(key);
    } else if (!isPreassignedReservedRow(row, reserved)) {
      rows.push(row);
    }
  }
  const built = buildLoanEntries(rows, conflicts);
  return { ...built, conflicts, previouslyExcludedWinners: excludedLoanKeys.size };
}

/**
 * Returns excluded data issues (missing loan, junk loan, multi-customer/retailer/branch conflicts)
 * for a ZSM or specific scope, enriched with customer/retailer/location/BSM names for admin display & export.
 */
export async function getDrawDataIssues(
  pool: Pool,
  params: {
    drawLevel?: DrawLevel;
    zsmId?: number | null;
    scopeId?: number | null;
    type?: string;
    search?: string;
    limit?: number;
    offset?: number;
  } = {}
): Promise<{
  success: boolean;
  summary: ReturnType<typeof summarizeIssues> & { total_issues: number };
  stats: BuiltPool['stats'];
  total_issues: number;
  issues: Array<DataIssue & {
    customer_names: string[];
    retailer_names: string[];
    location_names: string[];
    bsm_names: string[];
  }>;
}> {
  const drawLevel = params.drawLevel || 'ZSM';
  const zsmId = params.zsmId ? Number(params.zsmId) : null;
  const scopeId = params.scopeId ? Number(params.scopeId) : null;
  const conflicts = await loadConflictingLoans(pool);

  let rows: any[] = [];
  if (zsmId) {
    const scopeCond = buildScopeCondition(drawLevel, scopeId, zsmId);
    const [r]: any = await pool.query(
      `SELECT
         cc.coupon_id,
         cc.customer_id,
         c.name AS customer_name,
         c.mobile AS customer_mobile,
         cc.loan_number AS cc_loan_number,
         c.loan_number AS customer_loan_number,
         r.id AS retailer_id,
         r.shop_name,
         r.location_id,
         r.bsm_id,
         bsm.path AS bsm_path
       FROM customer_coupons cc
       JOIN customers c ON cc.customer_id = c.id
       JOIN coupons cou ON cc.coupon_id = cou.id
       JOIN retailers r ON cou.retailer_id = r.id
       ${scopeCond.joinSql}
       WHERE c.is_disqualified = FALSE
         AND ${scopeCond.whereSql}
         AND ${NOT_PREVIOUS_WINNER_SQL}`,
      scopeCond.params
    );
    rows = r || [];
  } else {
    const [r]: any = await pool.query(
      `SELECT
         cc.coupon_id,
         cc.customer_id,
         c.name AS customer_name,
         c.mobile AS customer_mobile,
         cc.loan_number AS cc_loan_number,
         c.loan_number AS customer_loan_number,
         r.id AS retailer_id,
         r.shop_name,
         r.location_id,
         r.bsm_id,
         bsm.path AS bsm_path
       FROM customer_coupons cc
       JOIN customers c ON cc.customer_id = c.id
       JOIN coupons cou ON cc.coupon_id = cou.id
       JOIN retailers r ON cou.retailer_id = r.id
       LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
       WHERE c.is_disqualified = FALSE
         AND r.role = 'Retailer'
         AND r.payment_status = 'Paid'
         AND r.is_disqualified = FALSE`
    );
    rows = r || [];
  }

  const built = buildLoanEntries(rows, conflicts);
  const summaryCounts = summarizeIssues(built.issues);

  let filtered = built.issues;
  if (params.type && params.type !== 'ALL') {
    filtered = filtered.filter((i) => i.type === params.type);
  }
  if (params.search && params.search.trim()) {
    const q = params.search.trim().toLowerCase();
    filtered = filtered.filter((i) =>
      (i.loan_number && i.loan_number.toLowerCase().includes(q)) ||
      i.type.toLowerCase().includes(q) ||
      i.detail.toLowerCase().includes(q) ||
      i.coupon_ids.some((c) => c.toLowerCase().includes(q))
    );
  }

  const totalIssues = filtered.length;
  const offset = Math.max(0, Number(params.offset || 0));
  const limit = Math.min(2000, Math.max(1, Number(params.limit || 500)));
  const page = filtered.slice(offset, offset + limit);

  // Batch lookup names for the visible page only
  const custIds = Array.from(new Set(page.flatMap((i) => i.customer_ids)));
  const retIds = Array.from(new Set(page.flatMap((i) => i.retailer_ids)));
  const locIds = Array.from(new Set(page.flatMap((i) => i.location_ids)));
  const bsmIds = Array.from(new Set(page.flatMap((i) => i.bsm_ids)));

  const custNames = new Map<number, string>();
  const retNames = new Map<number, string>();
  const locNames = new Map<number, string>();
  const bsmNames = new Map<number, string>();

  if (custIds.length) {
    const [cs]: any = await pool.query('SELECT id, name FROM customers WHERE id IN (?)', [custIds]);
    for (const c of cs || []) custNames.set(Number(c.id), c.name || `Customer #${c.id}`);
  }
  if (retIds.length) {
    const [rs]: any = await pool.query('SELECT id, shop_name FROM retailers WHERE id IN (?)', [retIds]);
    for (const r of rs || []) retNames.set(Number(r.id), r.shop_name || `Retailer #${r.id}`);
  }
  if (locIds.length) {
    const [ls]: any = await pool.query('SELECT id, location_name FROM locations WHERE id IN (?)', [locIds]);
    for (const l of ls || []) locNames.set(Number(l.id), l.location_name || `Location #${l.id}`);
  }
  if (bsmIds.length) {
    const [bs]: any = await pool.query('SELECT id, COALESCE(NULLIF(TRIM(full_name), ""), name) AS label FROM hierarchy_users WHERE id IN (?)', [bsmIds]);
    for (const b of bs || []) bsmNames.set(Number(b.id), b.label || `${levelLabel('BSM')} #${b.id}`);
  }

  const enriched = page.map((i) => ({
    ...i,
    customer_names: i.customer_ids.map((id) => custNames.get(id) || `#${id}`),
    retailer_names: i.retailer_ids.map((id) => retNames.get(id) || `#${id}`),
    location_names: i.location_ids.map((id) => locNames.get(id) || `#${id}`),
    bsm_names: i.bsm_ids.map((id) => bsmNames.get(id) || `#${id}`),
  }));

  return {
    success: true,
    summary: { ...summaryCounts, total_issues: built.issues.length },
    stats: built.stats,
    total_issues: totalIssues,
    issues: enriched,
  };
}

/**
 * Separate BSM location eligibility query (DRAW_RULES.md §12).
 * Returns ONLY locations eligible for a BSM location-wise draw (each once, including
 * already-completed ones with is_completed=true), strictly separate from ASM/RSM/ZSM pools.
 */
export async function getBsmLocationEligibility(
  pool: Pool,
  zsmId: number,
  preloadedConflicts?: Map<string, GlobalLoanMapping>
): Promise<any[]> {
  const scopes = await getDrawScopes(pool, 'BSM', zsmId, preloadedConflicts);
  return scopes.filter((s: any) => s.is_eligible || s.is_completed || Boolean(s.active_batch));
}

export async function getDrawScopes(
  pool: Pool,
  drawLevel: DrawLevel,
  zsmId: number,
  preloadedConflicts?: Map<string, GlobalLoanMapping>
): Promise<any[]> {
  const conflicts = preloadedConflicts ?? (await loadConflictingLoans(pool));
  const { countsByScope, builtByScope } = await loadScopeAggregatesSql(pool, drawLevel, zsmId, conflicts);
  return assembleDrawScopes(pool, drawLevel, zsmId, countsByScope, builtByScope);
}

/**
 * Per-scope coupon counts (countsByScope) and loan pools (builtByScope) as getDrawScopes() reads them.
 * countsByScope values: issued_coupons, customer_assigned_coupons, total_retailer_coupons,
 * total_customers, previously_excluded_winners. Scopes without rows are simply absent.
 */
export interface ScopeAggregates {
  countsByScope: Map<number, any>;
  builtByScope: Map<number, PoolSummary>;
}

async function loadScopeAggregatesSql(
  pool: Pool,
  drawLevel: DrawLevel,
  zsmId: number,
  conflicts: Map<string, GlobalLoanMapping>
): Promise<ScopeAggregates> {
  // Previous-winner rule applied in code (previousWinners.ts): winner sets loaded once per call
  const [winners, reserved] = await Promise.all([
    loadPreviousWinnerSets(pool),
    loadActiveReservedSets(pool),
  ]);

  // 1. Compute unified participant & coupon counts using buildScopeCondition() across ALL 4 levels
  //    (previously_excluded_winners is added below from the customer-assigned rows)
  const scopeCond = buildScopeCondition(drawLevel, null, zsmId);
  const [countRows]: any = await pool.query(
    `SELECT
       ${scopeCond.scopeGroupExpr} AS scope_id,
       COUNT(DISTINCT CASE WHEN c.id IS NOT NULL THEN cc.coupon_id ELSE NULL END) AS issued_coupons,
       COUNT(DISTINCT CASE WHEN c.id IS NOT NULL THEN cc.coupon_id ELSE NULL END) AS customer_assigned_coupons,
       COUNT(DISTINCT cou.id) AS total_retailer_coupons,
       COUNT(DISTINCT c.id) AS total_customers
     FROM coupons cou
     JOIN retailers r ON cou.retailer_id = r.id
     ${scopeCond.joinSql}
     LEFT JOIN customer_coupons cc ON cc.coupon_id = cou.id
     LEFT JOIN customers c ON cc.customer_id = c.id AND c.is_disqualified = FALSE
     WHERE ${scopeCond.whereSql}
     GROUP BY ${scopeCond.scopeGroupExpr}`,
    scopeCond.params
  );

  // Fetch the customer-assigned rows once for this ZSM+level; previous-winner rows are split off in
  // code, the rest give the exact unique valid loan entries + excluded issue counts via buildLoanEntries().
  const [assignedRows]: any = await pool.query(
    `SELECT
       ${scopeCond.scopeGroupExpr} AS scope_id,
       cc.coupon_id,
       cc.customer_id,
       cc.loan_number AS cc_loan_number,
       c.loan_number AS customer_loan_number,
       r.id AS retailer_id,
       r.location_id,
       r.bsm_id
     FROM customer_coupons cc
     JOIN customers c ON cc.customer_id = c.id
     JOIN coupons cou ON cc.coupon_id = cou.id
     JOIN retailers r ON cou.retailer_id = r.id
     ${scopeCond.joinSql}
     WHERE c.is_disqualified = FALSE
       AND ${scopeCond.whereSql}`,
    scopeCond.params
  );

  const rowsByScope = new Map<number, any[]>();
  const excludedLoansByScope = new Map<number, Set<string>>();
  for (const row of assignedRows || []) {
    const sid = Number(row.scope_id || 0);
    if (!sid) continue;
    if (isPreviousWinnerRow(row, winners)) {
      const key = sqlLoanKey(row.cc_loan_number, row.customer_loan_number);
      if (key) {
        if (!excludedLoansByScope.has(sid)) excludedLoansByScope.set(sid, new Set());
        excludedLoansByScope.get(sid)!.add(key);
      }
      continue;
    }
    if (isPreassignedReservedRow(row, reserved)) {
      continue;
    }
    if (!rowsByScope.has(sid)) rowsByScope.set(sid, []);
    rowsByScope.get(sid)!.push(row);
  }

  const builtByScope = new Map<number, PoolSummary>();
  for (const [sid, sRows] of rowsByScope) {
    builtByScope.set(sid, summarizeBuiltPool(buildLoanEntries(sRows, conflicts)));
  }

  const countsByScope = new Map<number, any>();
  for (const row of countRows || []) {
    if (row?.scope_id) {
      row.previously_excluded_winners = excludedLoansByScope.get(Number(row.scope_id))?.size ?? 0;
      countsByScope.set(Number(row.scope_id), row);
    }
  }

  return { countsByScope, builtByScope };
}

/**
 * Turns per-scope aggregates into the scope list returned by getDrawScopes() (locations / hierarchy
 * users, rules, tiers, batches, lock reasons). Shared by the SQL path and the cached list snapshot
 * (drawListSnapshot.ts) so both produce the same objects from the same aggregates.
 */
export async function assembleDrawScopes(
  pool: Pool,
  drawLevel: DrawLevel,
  zsmId: number,
  countsByScope: Map<number, any>,
  builtByScope: Map<number, PoolSummary>
): Promise<any[]> {
  const reservedSets = await loadActiveReservedSets(pool);

  // 2. Fetch non-reverted batches (ignore REVERTED status cleanly)
  const [allBatches]: any = await pool.query(
    `SELECT batch_id, scope_id, total_winners_count, revealed_winners_count, status, created_at, completed_at
     FROM draw_batches
     WHERE zsm_id = ? AND draw_level = ? AND status IN ('IN_PROGRESS', 'COMPLETED')
     ORDER BY created_at DESC`,
    [zsmId, drawLevel]
  );
  // ZSM prize allocation (zsm_prize_inventory) for the allocation check of pending scopes
  const [invRows]: any = await pool.query(
    'SELECT prize_id, allocated_quantity FROM zsm_prize_inventory WHERE zsm_id = ?',
    [zsmId]
  );
  const allocatedByPrize = new Map<number, number>();
  for (const r of invRows || []) allocatedByPrize.set(Number(r.prize_id), Number(r.allocated_quantity || 0));

  const activeBatchMap = new Map<number, any>();
  const completedBatchMap = new Map<number, any>();
  for (const b of allBatches || []) {
    if (b.scope_id) {
      const sid = Number(b.scope_id);
      if (b.status === 'IN_PROGRESS' && !activeBatchMap.has(sid)) {
        activeBatchMap.set(sid, b);
      } else if (b.status === 'COMPLETED' && !completedBatchMap.has(sid)) {
        completedBatchMap.set(sid, b);
      }
    }
  }

  if (drawLevel === 'BSM') {
    const [locRows]: any = await pool.query(
      `SELECT id AS location_id, location_name, display_order, zsm_id
       FROM locations
       WHERE zsm_id = ?
       ORDER BY display_order ASC, location_name ASC`,
      [zsmId]
    );

    const isDiamond1 = await isDiamond1Zsm(pool, zsmId);
    const bsmRules = await getZsmDrawRules(pool, zsmId, 'BSM');
    const minRequired = bsmRules[0]?.min_coupons || 250;

    const result = [];
    for (const loc of locRows || []) {
      const locId = Number(loc.location_id);
      const counts = countsByScope.get(locId) || {};
      const built = builtByScope.get(locId);
      const issued = Number(counts.issued_coupons || 0);
      const eligibleCustomers = built ? built.eligible_entries : 0;
      const missingLoanCount = built ? built.excluded_missing_loan_rows : 0;
      const ruleCheck = await resolveApplicableRule(pool, zsmId, 'BSM', issued, bsmRules);
      const totalGifts = isDiamond1 ? Math.min(ruleCheck.rule?.total_gifts || 0, 141) : (ruleCheck.rule?.total_gifts || 0);

      const activeBatch = activeBatchMap.get(locId) || null;
      const completedBatch = !activeBatch ? (completedBatchMap.get(locId) || null) : null;
      const isCompleted = isBatchFullyCompleted(completedBatch);

      let isLocked = !ruleCheck.isEligible;
      let lockReason = ruleCheck.lockReason;
      let exclusionReason: string | null = null;

      if (isCompleted) {
        isLocked = true;
        lockReason = `Draw already completed on ${new Date(completedBatch.completed_at || completedBatch.created_at).toLocaleDateString('en-IN')}`;
        exclusionReason = `Draw already completed (Batch: ${completedBatch.batch_id} with ${completedBatch.total_winners_count} winners)`;
      } else if (issued < minRequired) {
        isLocked = true;
        lockReason = ruleCheck.lockReason;
        exclusionReason = `Not enough customer-assigned coupons: ${issued} of ${minRequired.toLocaleString('en-IN')} required.`;
      } else if (!isLocked && eligibleCustomers === 0) {
        isLocked = true;
        lockReason = 'No eligible participants (all previous winners or invalid/unassigned coupons)';
        exclusionReason = 'No eligible customer-assigned coupons (all previous winners or disqualified)';
      } else if (!isLocked && totalGifts > 0 && eligibleCustomers < totalGifts) {
        isLocked = true;
        lockReason = `Insufficient eligible loan numbers: Found ${eligibleCustomers} eligible unique loan number(s), but ${totalGifts} prizes are configured.`;
        exclusionReason = lockReason;
      } else if (!isLocked) {
        exclusionReason = null;
      } else {
        exclusionReason = ruleCheck.lockReason;
      }

      const isEligible = !isLocked && !isCompleted;
      const allocation = allocationCheck(
        isEligible || Boolean(activeBatch),
        isDiamond1 ? capGiftBreakdown(ruleCheck.rule?.gift_breakdown || [], 141) : (ruleCheck.rule?.gift_breakdown || []),
        allocatedByPrize
      );

      result.push({
        scope_id: loc.location_id,
        scope_name: loc.location_name,
        display_order: loc.display_order,
        issued_coupons: issued,
        customer_assigned_coupons: issued,
        total_retailer_coupons: Number(counts.total_retailer_coupons || 0),
        total_customers: Number(counts.total_customers || 0),
        excluded_no_loan_number_count: missingLoanCount,
        excluded_junk_loans_count: built ? built.excluded_junk_loans : 0,
        excluded_conflict_loans_count: built ? built.excluded_conflict_loans : 0,
        data_issues_count: built ? built.issues_count : 0,
        previously_excluded_winners: Number(counts.previously_excluded_winners || 0),
        eligible_unique_customers: eligibleCustomers,
        min_coupons_required: minRequired,
        is_locked: isLocked,
        is_completed: isCompleted,
        is_eligible: isEligible,
        lock_reason: lockReason,
        exclusion_reason: exclusionReason,
        condition_name: ruleCheck.rule?.condition_name || (ruleCheck.isEligible ? 'Standard Draw' : 'Below Minimum Threshold'),
        total_gifts: totalGifts,
        allocation_missing: allocation.missing,
        allocation_missing_prizes: allocation.missingPrizes,
        active_batch: activeBatch,
        completed_batch: completedBatch
      });
    }

    return result;
  }

  // ASM, RSM, ZSM hierarchy scopes using the exact same unified countsByScope + builtByScope
  const [scopeUsers]: any = drawLevel === 'ZSM'
    ? await pool.query(
        `SELECT id AS scope_id, name AS scope_name, full_name
         FROM hierarchy_users
         WHERE id = ?`,
        [zsmId]
      )
    : await pool.query(
        `SELECT hu.id AS scope_id, hu.name AS scope_name, hu.full_name
         FROM hierarchy_users hu
         JOIN hierarchy_users zsm ON zsm.id = ?
         WHERE hu.role = ? AND hu.path LIKE CONCAT(zsm.path, '%') AND hu.status = 'Active'
         ORDER BY hu.name ASC`,
        [zsmId, drawLevel]
      );

  const levelRules = await getZsmDrawRules(pool, zsmId, drawLevel);
  const levelRule = levelRules[0] || null;
  const fallbackNames: Record<Exclude<DrawLevel, 'BSM'>, { condition: string; gifts: number }> = {
    ASM: { condition: `${levelLabel('ASM')} Draw (Honda Activa)`, gifts: 1 },
    RSM: { condition: `${levelLabel('RSM')} Draw (Alto Car)`, gifts: 1 },
    ZSM: { condition: `${levelLabel('ZSM')} Draw (117 Prizes)`, gifts: 117 },
  };
  const fallback = fallbackNames[drawLevel];
  const fullRequiredGifts = Number(levelRule?.total_gifts || fallback.gifts);

  // Diamond split into separate draws (e.g. 116 prizes + Thar): one list item per draw
  const subPlans = drawLevel === 'ZSM' && levelRule ? splitZsmBreakdown(levelRule.gift_breakdown) : [];
  if (subPlans.length > 1 && (await hasSubDrawColumn(pool))) {
    const states = resolveSubDrawStates(subPlans, await loadZsmBatchesWithSubDraw(pool, zsmId));
    const mainProgress = await loadDiamondMainProgress(pool);
    return (scopeUsers || []).flatMap((u: any) =>
      subPlans.map((plan) => {
        const st = states.get(plan.key)!;
        return buildUpperScopeItem(u, {
          requiredGifts: plan.total,
          gifts: plan.gifts,
          activeBatch: st.active,
          completedBatch: st.active ? null : st.completed,
          orderLock: separateDrawLockReason(plan, subPlans, mainProgress),
          scopeName: subDrawScopeName(diamondDisplayName(u.scope_name, u.full_name), plan),
          subDraw: plan.key,
        });
      })
    );
  }

  return (scopeUsers || []).map((u: any) => {
    const sid = Number(u.scope_id);
    const activeBatch = activeBatchMap.get(sid) || null;
    const completedBatch = !activeBatch ? (completedBatchMap.get(sid) || null) : null;
    return buildUpperScopeItem(u, {
      requiredGifts: fullRequiredGifts,
      gifts: levelRule?.gift_breakdown || [],
      activeBatch,
      completedBatch,
      orderLock: null,
      scopeName: drawLevel === 'ZSM' ? diamondDisplayName(u.scope_name, u.full_name) : null,
      subDraw: MAIN_SUB_DRAW,
    });
  });

  function buildUpperScopeItem(
    u: any,
    cfg: {
      requiredGifts: number;
      gifts: any[];
      activeBatch: any;
      completedBatch: any;
      orderLock: string | null;
      scopeName: string | null;
      subDraw: string;
    }
  ) {
    const { requiredGifts, activeBatch, completedBatch } = cfg;
    const sid = Number(u.scope_id);
    const counts = countsByScope.get(sid) || {};
    const built = builtByScope.get(sid);
    const hasReservedSlot = reservedSets.slots.some(
      (s) =>
        s.draw_level === drawLevel &&
        s.target_scope_id === sid &&
        s.sub_draw.toUpperCase() === cfg.subDraw.toUpperCase() &&
        cfg.gifts.some((g: any) => Number(g?.prize_id) === s.prize_id)
    );
    const eligible = (built ? built.eligible_entries : 0) + (hasReservedSlot ? 1 : 0);
    const isCompleted = isBatchFullyCompleted(completedBatch);

    const orderLocked = Boolean(cfg.orderLock) && !isCompleted && !activeBatch;
    const isLocked = !levelRule || orderLocked || eligible === 0 || eligible < requiredGifts || isCompleted;
    const lockReason = !levelRule
      ? `No rules configured for ${levelLabel(drawLevel)} level`
      : (isCompleted
          ? `Draw already completed on ${new Date(completedBatch.completed_at || completedBatch.created_at).toLocaleDateString('en-IN')}`
          : (orderLocked
              ? cfg.orderLock
              : (eligible === 0
              ? 'No eligible participants (all previous winners or unassigned coupons)'
              : (eligible < requiredGifts
                  ? `Insufficient eligible loan numbers: Found ${eligible} eligible unique loan number(s), but ${requiredGifts} prizes are configured.`
                  : null))));

    let exclusionReason: string | null = null;
    if (isCompleted) {
      exclusionReason = `Draw already completed (Batch: ${completedBatch.batch_id} with ${completedBatch.total_winners_count} winners)`;
    } else if (!levelRule) {
      exclusionReason = `No applicable rule configured for ${levelLabel(drawLevel)} level`;
    } else if (orderLocked) {
      exclusionReason = lockReason;
    } else if (eligible === 0) {
      exclusionReason = 'No eligible customer-assigned coupons (all previous winners or unassigned)';
    } else if (eligible < requiredGifts) {
      exclusionReason = lockReason;
    }

    const allocation = allocationCheck(
      (!isLocked && !isCompleted) || Boolean(activeBatch),
      cfg.gifts,
      allocatedByPrize
    );

    return {
      scope_id: u.scope_id,
      sub_draw: cfg.subDraw,
      scope_name: cfg.scopeName || `${u.scope_name || levelLabel(drawLevel)} (${u.full_name || levelLabel(drawLevel)})`,
      issued_coupons: Number(counts.issued_coupons || 0),
      customer_assigned_coupons: Number(counts.customer_assigned_coupons || 0),
      total_retailer_coupons: Number(counts.total_retailer_coupons || 0),
      eligible_unique_customers: eligible,
      excluded_no_loan_number_count: built ? built.excluded_missing_loan_rows : 0,
      excluded_junk_loans_count: built ? built.excluded_junk_loans : 0,
      excluded_conflict_loans_count: built ? built.excluded_conflict_loans : 0,
      data_issues_count: built ? built.issues_count : 0,
      previously_excluded_winners: Number(counts.previously_excluded_winners || 0),
      min_coupons_required: 1,
      is_locked: isLocked,
      is_completed: isCompleted,
      is_eligible: !isLocked && !isCompleted,
      /** Diamond separate draw (e.g. Thar) waiting for its main draw: still pending for the level */
      waiting_on_previous_draw: orderLocked,
      lock_reason: lockReason,
      exclusion_reason: exclusionReason,
      condition_name: cfg.scopeName || levelRule?.condition_name || fallback.condition,
      total_gifts: requiredGifts,
      allocation_missing: allocation.missing,
      allocation_missing_prizes: allocation.missingPrizes,
      active_batch: activeBatch,
      completed_batch: completedBatch
    };
  }
}

/**
 * Previews the proposed gift allocation and participant eligibility before starting a draw.
 */
/**
 * Units of each prize held by this scope's interrupted (IN_PROGRESS) batch. They were already added to
 * drawn_quantity when the batch was created, so a resume must add them back before any stock check:
 * a resume only reveals the saved winners and never touches stock again.
 */
async function loadInProgressBatchPrizeUnits(
  pool: Pool,
  drawLevel: DrawLevel,
  zsmId: number | null,
  scopeId: number,
  subDraw: string
): Promise<{ batchId: string | null; units: Map<number, number> }> {
  const units = new Map<number, number>();
  const subFilter = subDrawWhere(await hasSubDrawColumn(pool), drawLevel, subDraw, 'b.');
  const zsmSql = zsmId ? ' AND b.zsm_id = ?' : '';
  const [rows]: any = await pool.query(
    `SELECT b.batch_id, w.prize_id, COUNT(w.id) AS units
     FROM draw_batches b
     LEFT JOIN winners w ON w.batch_id = b.batch_id
     WHERE b.draw_level = ? AND b.scope_id = ? AND b.status = 'IN_PROGRESS'${zsmSql}${subFilter.sql}
     GROUP BY b.batch_id, w.prize_id
     ORDER BY b.batch_id`,
    [drawLevel, scopeId, ...(zsmId ? [zsmId] : []), ...subFilter.params]
  );
  const batchId = rows?.[0]?.batch_id ? String(rows[0].batch_id) : null;
  for (const r of rows || []) {
    if (String(r.batch_id) !== batchId || r.prize_id == null) continue;
    units.set(Number(r.prize_id), Number(r.units || 0));
  }
  return { batchId, units };
}

export async function previewDrawScope(
  pool: Pool,
  drawLevel: DrawLevel,
  zsmId: number,
  scopeId: number,
  preloadedConflicts?: Map<string, GlobalLoanMapping>,
  subDrawRaw?: string | null
): Promise<any> {
  const subDraw = normalizeSubDraw(drawLevel, subDrawRaw);
  // 1. Validate scope belongs to authorized ZSM hierarchy
  const validation = await validateScopeBelongsToZsm(pool, drawLevel, zsmId, scopeId);
  if (!validation.valid) {
    return {
      draw_level: drawLevel,
      zsm_id: zsmId,
      scope_id: scopeId,
      scope_name: validation.scopeName || `Invalid Scope #${scopeId}`,
      issued_coupons: 0,
      customer_assigned_coupons: 0,
      total_tickets: 0,
      eligible_unique_customers: 0,
      excluded_no_loan_number_count: 0,
      excluded_junk_loans_count: 0,
      excluded_conflict_loans_count: 0,
      data_issues_count: 0,
      data_issues_summary: summarizeIssues([]),
      previously_excluded_winners: 0,
      is_locked: true,
      lock_reason: validation.error || `Scope does not belong to authorized ${levelLabel('ZSM')} hierarchy.`,
      undersubscribed_warning: null,
      applicable_condition: null,
      total_gifts: 0,
      gift_breakdown: [],
      inventory_status: [],
      has_inventory_shortage: false,
      missing_inventory_error: null,
      active_batch: null,
      rule: null
    };
  }
  let scopeName = validation.scopeName;

  // 2. Count customer-assigned coupons + load unified loan pool (excludes missing/junk/conflict/previous winners).
  //    previously_excluded_winners comes from the pool load (previous-winner rule applied in code).
  const scopeCond = buildScopeCondition(drawLevel, scopeId, zsmId);
  const [[[counts]], builtPool] = await Promise.all([
    pool.query(
      `SELECT
         COUNT(DISTINCT CASE WHEN c.id IS NOT NULL THEN cc.coupon_id ELSE NULL END) AS issued_coupons,
         COUNT(DISTINCT CASE WHEN c.id IS NOT NULL THEN cc.coupon_id ELSE NULL END) AS customer_assigned_coupons,
         COUNT(DISTINCT cou.id) AS total_retailer_coupons
       FROM coupons cou
       JOIN retailers r ON cou.retailer_id = r.id
       ${scopeCond.joinSql}
       LEFT JOIN customer_coupons cc ON cc.coupon_id = cou.id
       LEFT JOIN customers c ON cc.customer_id = c.id AND c.is_disqualified = FALSE
       WHERE ${scopeCond.whereSql}`,
      scopeCond.params
    ) as Promise<any>,
    loadScopeLoanPool(pool, drawLevel, scopeId, zsmId, preloadedConflicts),
  ]);

  const issuedCoupons = Number(counts?.issued_coupons || 0);
  let eligibleUniqueCustomers = builtPool.entries.length;
  let totalTickets = eligibleUniqueCustomers;
  const excludedNoLoanNumberCount = builtPool.stats.excluded_missing_loan_rows;
  const previouslyExcluded = Number(builtPool.previouslyExcludedWinners || 0);

  const isDiamond1 = await isDiamond1Zsm(pool, zsmId);

  // 3. Resolve Rule
  const ruleCheck = await resolveApplicableRule(pool, zsmId, drawLevel, issuedCoupons);

  let isLocked = !ruleCheck.isEligible;
  let lockReason = ruleCheck.lockReason;
  if (!isLocked && eligibleUniqueCustomers === 0) {
    isLocked = true;
    lockReason = 'No eligible participants (all previous winners, invalid/conflicting loans, or unassigned coupons)';
  }

  // 3a. Diamond split into separate draws: this draw's gifts only, its own batches, MAIN first
  const subCol = await hasSubDrawColumn(pool);
  const subFilter = subDrawWhere(subCol, drawLevel, subDraw);
  const subPlans = drawLevel === 'ZSM' && ruleCheck.rule ? splitZsmBreakdown(ruleCheck.rule.gift_breakdown) : [];
  const isSplit = subCol && subPlans.length > 1;
  const subPlan = isSplit ? subPlans.find((p) => p.key === subDraw) || null : null;
  let subStates: ReturnType<typeof resolveSubDrawStates> | null = null;
  if (isSplit) {
    subStates = resolveSubDrawStates(subPlans, await loadZsmBatchesWithSubDraw(pool, zsmId));
    if (subPlan) scopeName = subDrawScopeName(validation.scopeName, subPlan);
    if (!subPlan) {
      isLocked = true;
      lockReason = `Unknown ${levelLabel('ZSM')} draw "${subDraw}".`;
    } else if (!isLocked) {
      const orderLock = separateDrawLockReason(subPlan, subPlans, await loadDiamondMainProgress(pool));
      if (orderLock) {
        isLocked = true;
        lockReason = orderLock;
      }
    }
  } else if (subDraw !== MAIN_SUB_DRAW) {
    isLocked = true;
    lockReason = `${levelLabel('ZSM')} draw "${subDraw}" is not configured.`;
  }

  // 3b. Check if completed batch already exists for this scope (and Diamond draw)
  const [completedBatches]: any = await pool.query(
    `SELECT batch_id, total_winners_count, revealed_winners_count, status, created_at, completed_at
     FROM draw_batches
     WHERE zsm_id = ? AND draw_level = ? AND scope_id = ? AND status = 'COMPLETED'${subFilter.sql}
     ORDER BY created_at DESC
     LIMIT 1`,
    [zsmId, drawLevel, scopeId, ...subFilter.params]
  );
  let completedBatch = completedBatches?.[0] || null;
  // legacy single Diamond batch that already drew this separate draw's gifts
  if (!completedBatch && subPlan && subStates?.get(subPlan.key)?.legacy) {
    completedBatch = subStates.get(subPlan.key)!.completed;
  }
  const isCompleted = Boolean(completedBatch);
  if (isCompleted) {
    isLocked = true;
    lockReason = `Draw already completed for this scope (Batch: ${completedBatch.batch_id}).`;
  }

  // 4. Check inventory for the gift breakdown
  let giftBreakdown = subPlan ? subPlan.gifts : (ruleCheck.rule?.gift_breakdown || []);
  if (isDiamond1 && drawLevel === 'BSM') {
    let running = 0;
    const capped = [];
    for (const g of giftBreakdown) {
      const qty = Number(g.quantity || 0);
      if (running + qty <= 141) {
        capped.push(g);
        running += qty;
      } else if (running < 141) {
        capped.push({ ...g, quantity: 141 - running });
        running = 141;
      }
    }
    giftBreakdown = capped;
  }
  const inventoryStatus: any[] = [];
  let hasInventoryShortage = false;
  let missingInventoryError: string | null = null;

  if (giftBreakdown.length > 0) {
    const prizeIds = giftBreakdown.map(g => g.prize_id);

    const [[zsmInfo]]: any = await pool.query(
      "SELECT id, name, full_name FROM hierarchy_users WHERE id = ? AND role = 'ZSM'",
      [zsmId]
    );
    const zsmLabel = zsmInfo?.full_name
      ? `${zsmInfo.full_name} (ID ${zsmId})`
      : (zsmInfo?.name ? `${zsmInfo.name} (ID ${zsmId})` : String(zsmId));

    // Strictly require ZSM-specific inventory rows (never fall back to global prizes stock)
    const [zsmRows]: any = await pool.query(
      `SELECT prize_id, allocated_quantity, drawn_quantity, (allocated_quantity - drawn_quantity) AS remaining_quantity
       FROM zsm_prize_inventory
       WHERE zsm_id = ? AND prize_id IN (?)`,
      [zsmId, prizeIds]
    );
    const zsmInvMap = new Map<number, any>();
    for (const zi of (zsmRows || [])) zsmInvMap.set(zi.prize_id, zi);
    // An interrupted batch of this scope already holds its units (counted in drawn_quantity): not a shortage
    const resumeHeld = (await loadInProgressBatchPrizeUnits(pool, drawLevel, zsmId, scopeId, subDraw)).units;

    for (const g of giftBreakdown) {
      const zsmRow = zsmInvMap.get(g.prize_id);
      if (!zsmRow) {
        hasInventoryShortage = true;
        const msg = `No inventory allocated for prize ${g.name} in ${levelLabel('ZSM')} ${zsmLabel}`;
        if (!missingInventoryError) missingInventoryError = msg;
        inventoryStatus.push({
          prize_id: g.prize_id,
          name: g.name,
          requested_quantity: g.quantity,
          available_quantity: 0,
          shortage: true,
          missing_allocation: true,
          error: msg
        });
        continue;
      }

      const remaining = Math.max(0, Number(zsmRow.remaining_quantity || 0)) + (resumeHeld.get(Number(g.prize_id)) || 0);
      const shortage = remaining < g.quantity;
      if (shortage) hasInventoryShortage = true;
      inventoryStatus.push({
        prize_id: g.prize_id,
        name: g.name,
        requested_quantity: g.quantity,
        available_quantity: remaining,
        shortage,
        missing_allocation: false
      });
    }
  }

  // 5. Check if an active batch already exists
  const [activeBatches]: any = await pool.query(
    `SELECT batch_id, total_winners_count, revealed_winners_count, status, created_at
     FROM draw_batches
     WHERE zsm_id = ? AND draw_level = ? AND scope_id = ? AND status = 'IN_PROGRESS'${subFilter.sql}`,
    [zsmId, drawLevel, scopeId, ...subFilter.params]
  );

  if (isDiamond1 && drawLevel === 'BSM' && activeBatches?.[0] && activeBatches[0].total_winners_count > 141) {
    isLocked = true;
    lockReason = `Unsafe batch execution blocked: Active draw batch ${activeBatches[0].batch_id} has ${activeBatches[0].total_winners_count} planned gifts, exceeding Diamond1 maximum limit of 141 gifts. Discrepancy reported; execution halted.`;
  }

  // 6. Block partial draws on every path (eligible unique loan entries < configured gifts)
  const reservedSlotForPreview = await getReservedSlotForDraw(
    pool,
    drawLevel,
    scopeId,
    subDraw,
    (giftBreakdown || []).map((g: any) => Number(g.prize_id))
  );
  if (reservedSlotForPreview) {
    eligibleUniqueCustomers += 1;
    totalTickets = eligibleUniqueCustomers;
  }
  let totalGifts = subPlan ? subPlan.total : (ruleCheck.rule?.total_gifts || 0);
  if (isDiamond1 && drawLevel === 'BSM') {
    totalGifts = Math.min(totalGifts, 141);
  }
  const undersubscribedWarning: string | null = null;
  if (!isLocked && !isCompleted && totalGifts > 0 && eligibleUniqueCustomers < totalGifts) {
    isLocked = true;
    lockReason = `Insufficient eligible customers: Found only ${eligibleUniqueCustomers} eligible unique loan number(s), but ${totalGifts} prizes are configured for this draw. Partial draws are blocked.`;
  }

  // 6b. Sample eligible participants (uniform unique loans, no coupon weighting)
  const sampleParticipants = builtPool.entries.slice(0, 1000).map((entry) => ({
    customer_id: entry.customer_id,
    customer_name: entry.customer_name,
    customer_mobile: entry.customer_mobile,
    masked_mobile: maskMobile(entry.customer_mobile),
    loan_number: entry.loan_number,
    retailer_id: entry.retailer_id,
    shop_name: entry.shop_name,
    reference_coupon_id: entry.reference_coupon_id,
    coupon_count: entry.coupon_count,
    coupons_count: entry.coupon_count,
    coupons: entry.coupon_ids,
    coupon_codes: entry.coupon_ids,
  }));

  const previewResult: any = {
    draw_level: drawLevel,
    zsm_id: zsmId,
    zsm_name: drawLevel === 'ZSM' ? validation.scopeName : await loadDiamondName(pool, zsmId),
    scope_id: scopeId,
    scope_name: scopeName,
    issued_coupons: issuedCoupons,
    customer_assigned_coupons: issuedCoupons,
    total_issued_coupons: issuedCoupons,
    total_tickets: totalTickets,
    total_retailer_coupons: Number(counts?.total_retailer_coupons || 0),
    eligible_unique_customers: eligibleUniqueCustomers,
    excluded_no_loan_number_count: excludedNoLoanNumberCount,
    excluded_junk_loans_count: builtPool.stats.excluded_junk_loans,
    excluded_conflict_loans_count: builtPool.stats.excluded_conflict_loans,
    data_issues_count: builtPool.issues.length,
    data_issues_summary: summarizeIssues(builtPool.issues),
    previously_excluded_winners: previouslyExcluded,
    is_locked: isLocked,
    lock_reason: lockReason,
    is_eligible: !isLocked && !hasInventoryShortage,
    is_completed: isCompleted,
    completed_batch: completedBatch,
    undersubscribed_warning: undersubscribedWarning,
    applicable_condition: subPlan ? scopeName : (ruleCheck.rule?.condition_name || null),
    sub_draw: subDraw,
    is_split_draw: isSplit,
    total_gifts: totalGifts,
    gift_breakdown: giftBreakdown,
    inventory_status: inventoryStatus,
    has_inventory_shortage: hasInventoryShortage,
    missing_inventory_error: missingInventoryError,
    active_batch: activeBatches[0] || null,
    rule: ruleCheck.rule,
    participants: sampleParticipants,
  };
  Object.defineProperty(previewResult, '_builtPool', { value: builtPool, enumerable: false });
  return previewResult;
}

export interface ScopeParticipantItem {
  customer_id: number;
  customer_name: string;
  customer_mobile: string;
  masked_mobile?: string | null;
  loan_number: string | null;
  retailer_id: number;
  shop_name: string;
  reference_coupon_id?: string;
  coupon_count: number;
  coupons_count: number;
  coupons: string[];
  coupon_codes: string[];
}

/**
 * Loads the list of eligible unique loan entries and their reference coupons
 * for a specific location or hierarchy scope.
 */
export async function getScopeParticipants(
  pool: Pool,
  drawLevel: DrawLevel,
  zsmId: number,
  scopeId: number,
  options?: { limit?: number; offset?: number; search?: string }
): Promise<{
  success: boolean;
  draw_level: DrawLevel;
  zsm_id: number;
  scope_id: number;
  scope_name: string;
  is_locked: boolean;
  lock_reason: string | null;
  exclusion_reason: string | null;
  is_eligible: boolean;
  is_completed: boolean;
  completed_batch: any | null;
  active_batch: any | null;
  condition_name: string;
  total_gifts: number;
  min_coupons_required: number;
  total_assigned_coupons: number;
  customer_assigned_coupons: number;
  total_tickets: number;
  eligible_coupons_count: number;
  eligible_unique_customers: number;
  excluded_no_loan_number_count: number;
  excluded_junk_loans_count: number;
  excluded_conflict_loans_count: number;
  data_issues_count: number;
  data_issues_summary: ReturnType<typeof summarizeIssues>;
  requires_issue: boolean;
  participants: ScopeParticipantItem[];
  total_participants_count: number;
}> {
  const validation = await validateScopeBelongsToZsm(pool, drawLevel, zsmId, scopeId);
  if (!validation.valid) {
    throw new Error(validation.error || `Scope does not belong to authorized ${levelLabel('ZSM')} hierarchy.`);
  }
  const scopeName = validation.scopeName;

  const preview = await previewDrawScope(pool, drawLevel, zsmId, scopeId);
  const builtPool: BuiltPool = preview._builtPool || (await loadScopeLoanPool(pool, drawLevel, scopeId, zsmId));

  const rules = await getZsmDrawRules(pool, zsmId, drawLevel);
  const minRequired = drawLevel === 'BSM'
    ? (rules[0]?.min_coupons || 250)
    : (rules[0]?.min_coupons || 1);

  let allParticipants: ScopeParticipantItem[] = builtPool.entries.map((entry) => ({
    customer_id: entry.customer_id,
    customer_name: entry.customer_name,
    customer_mobile: entry.customer_mobile,
    masked_mobile: maskMobile(entry.customer_mobile),
    loan_number: entry.loan_number,
    retailer_id: entry.retailer_id,
    shop_name: entry.shop_name,
    reference_coupon_id: entry.reference_coupon_id,
    coupon_count: entry.coupon_count,
    coupons_count: entry.coupon_count,
    coupons: entry.coupon_ids,
    coupon_codes: entry.coupon_ids,
  }));

  if (options?.search && options.search.trim()) {
    const q = options.search.trim().toLowerCase();
    allParticipants = allParticipants.filter(p =>
      p.customer_name.toLowerCase().includes(q) ||
      p.customer_mobile.includes(q) ||
      (p.loan_number && p.loan_number.toLowerCase().includes(q)) ||
      p.shop_name.toLowerCase().includes(q) ||
      p.coupons.some(c => c.toLowerCase().includes(q))
    );
  }

  const totalParticipantsCount = allParticipants.length;
  const offset = options?.offset || 0;
  const limit = options?.limit || 500;
  const paginated = allParticipants.slice(offset, offset + limit);

  const totalAssigned = preview.customer_assigned_coupons;
  const requiresIssue = !preview.is_completed && totalAssigned < minRequired;
  let exclusionReason = preview.lock_reason;
  if (!preview.is_completed && totalAssigned < minRequired) {
    exclusionReason = `Not enough customer-assigned coupons: ${totalAssigned} of ${minRequired.toLocaleString('en-IN')} required.`;
  }

  return {
    success: true,
    draw_level: drawLevel,
    zsm_id: zsmId,
    scope_id: scopeId,
    scope_name: scopeName,
    is_locked: preview.is_locked,
    lock_reason: preview.lock_reason,
    exclusion_reason: exclusionReason,
    is_eligible: preview.is_eligible,
    is_completed: preview.is_completed,
    completed_batch: preview.completed_batch,
    active_batch: preview.active_batch,
    condition_name: preview.applicable_condition || 'Below Minimum Threshold',
    total_gifts: preview.total_gifts,
    min_coupons_required: minRequired,
    total_assigned_coupons: totalAssigned,
    customer_assigned_coupons: totalAssigned,
    total_tickets: builtPool.entries.length,
    eligible_coupons_count: builtPool.stats.assigned_coupon_rows,
    eligible_unique_customers: preview.eligible_unique_customers,
    excluded_no_loan_number_count: preview.excluded_no_loan_number_count || 0,
    excluded_junk_loans_count: builtPool.stats.excluded_junk_loans,
    excluded_conflict_loans_count: builtPool.stats.excluded_conflict_loans,
    data_issues_count: builtPool.issues.length,
    data_issues_summary: summarizeIssues(builtPool.issues),
    requires_issue: requiresIssue,
    participants: paginated,
    total_participants_count: totalParticipantsCount
  };
}

/**
 * Shared transactional core for createDrawBatch (status='IN_PROGRESS') and
 * executeCompleteDrawBatch (status='COMPLETED').
 * Runs under the scope lock + global draw lock, uses uniform unique loan_number entries,
 * strictly blocks partial draws (eligible entries < configured gifts), stores hierarchy
 * snapshots and reference_coupon_ids, and records the V2-LOAN cryptographic proof.
 */
async function executePoolSelectionAndInsert(
  connection: PoolConnection,
  params: {
    drawLevel: DrawLevel;
    zsmId: number;
    scopeId: number;
    adminUserId: number;
    preview: any;
    isDiamond1: boolean;
    conflicts: Map<string, GlobalLoanMapping>;
    completeImmediately: boolean;
  }
) {
  const { drawLevel, zsmId, scopeId, adminUserId, preview, isDiamond1, conflicts, completeImmediately } = params;
  const subDraw = normalizeSubDraw(drawLevel, preview?.sub_draw);
  const subCol = await hasSubDrawColumn(connection);
  const subColSql = subCol ? ', sub_draw' : '';
  const subValSql = subCol ? ', ?' : '';

  // Diamond order (always on): a separate draw (the Thar) only after EVERY Diamond's MAIN draw is
  // completed. Re-checked here, under the global draw lock, inside the transaction.
  if (drawLevel === 'ZSM' && subDraw !== MAIN_SUB_DRAW && subCol) {
    const plans = splitZsmBreakdown(preview?.rule?.gift_breakdown || []);
    const plan = plans.find((p) => p.key === subDraw);
    const lock = plan ? separateDrawLockReason(plan, plans, await loadDiamondMainProgress(connection)) : null;
    if (lock) throw new Error(lock);
  }
  const subVal = subCol ? [subDraw] : [];

  const [[zsmInfo]]: any = await connection.query(
    "SELECT id, name, full_name FROM hierarchy_users WHERE id = ? AND role = 'ZSM'",
    [zsmId]
  );
  const zsmLabel = zsmInfo?.full_name
    ? `${zsmInfo.full_name} (ID ${zsmId})`
    : (zsmInfo?.name ? `${zsmInfo.name} (ID ${zsmId})` : String(zsmId));

  // Lock ZSM-specific inventory rows strictly (no fallback to global prizes stock)
  const prizeIds = preview.gift_breakdown.map((g: GiftItem) => g.prize_id);
  const zsmLockedMap = new Map<number, any>();
  if (prizeIds.length > 0) {
    const [lockedZsmInv]: any = await connection.query(
      `SELECT prize_id, allocated_quantity, drawn_quantity, (allocated_quantity - drawn_quantity) AS remaining_quantity
       FROM zsm_prize_inventory
       WHERE zsm_id = ? AND prize_id IN (?) FOR UPDATE`,
      [zsmId, prizeIds]
    );
    for (const zi of (lockedZsmInv || [])) zsmLockedMap.set(zi.prize_id, zi);
  }

  for (const g of preview.gift_breakdown) {
    const zsmRow = zsmLockedMap.get(g.prize_id);
    if (!zsmRow) {
      throw new Error(`No inventory allocated for prize ${g.name} in ${levelLabel('ZSM')} ${zsmLabel}`);
    }
    const rem = Math.max(0, Number(zsmRow.remaining_quantity || 0));
    if (rem < g.quantity) {
      throw new Error(`Prize inventory shortage for ${g.name} in ${levelLabel('ZSM')} ${zsmLabel}. Available: ${rem}, Needed: ${g.quantity}`);
    }
  }

  // Check if this scope has a RESERVED preassigned vehicle slot (Alto at RSM, Thar at ZSM/THAR)
  const reservedSlot: ReservedSlotMatch | null = await getReservedSlotForDraw(
    connection,
    drawLevel,
    scopeId,
    subDraw,
    prizeIds
  );
  if (reservedSlot) {
    // Re-lock the slot row inside the transaction and verify the customer/loan still hasn't won
    const [[lockedSlot]]: any = await connection.query(
      `SELECT id, status FROM preassigned_prize_slots WHERE id = ? FOR UPDATE`,
      [reservedSlot.slot_id]
    );
    if (!lockedSlot || lockedSlot.status !== 'RESERVED') {
      throw new Error(`Preassigned slot ${reservedSlot.prize_key} Slot ${reservedSlot.slot_number} is no longer RESERVED.`);
    }
    const [[alreadyWon]]: any = await connection.query(
      `SELECT id FROM winners WHERE customer_id = ? OR UPPER(TRIM(loan_number)) = ? LIMIT 1`,
      [reservedSlot.customer_id, reservedSlot.loan_number]
    );
    if (alreadyWon) {
      throw new Error(`Preassigned loan ${reservedSlot.loan_number} (customer #${reservedSlot.customer_id}) has already won in this campaign.`);
    }
  }

  // Load uniform unique loan_number pool (excludes missing, junk, conflict, previous winners, and reserved slots)
  const poolResult = await loadScopeLoanPool(connection, drawLevel, scopeId, zsmId, conflicts);
  if (!poolResult.entries.length && !reservedSlot) {
    throw new Error('No eligible unique loan numbers found after excluding previous winners and data issues.');
  }

  // Prioritize prize slots by tier (Tier 1 grand prizes first, then Tier 2, then Tier 3)
  const sortedGiftBreakdown = [...preview.gift_breakdown].sort((a: any, b: any) => {
    const tierA = typeof a.tier === 'number' ? a.tier : 3;
    const tierB = typeof b.tier === 'number' ? b.tier : 3;
    return tierA - tierB;
  });

  const prizeSlots: { prize_id: number; name: string; tier: number; reveal_order: number }[] = [];
  let slotOrder = 1;
  for (const g of sortedGiftBreakdown) {
    for (let i = 0; i < g.quantity; i++) {
      prizeSlots.push({
        prize_id: g.prize_id,
        name: g.name,
        tier: typeof g.tier === 'number' ? g.tier : 3,
        reveal_order: slotOrder++
      });
    }
  }

  if (isDiamond1 && drawLevel === 'BSM' && prizeSlots.length > 141) {
    prizeSlots.splice(141);
  }

  let totalWinnersToAward = prizeSlots.length;
  if (isDiamond1 && drawLevel === 'BSM') {
    totalWinnersToAward = Math.min(totalWinnersToAward, 141);
  }
  if (totalWinnersToAward <= 0) {
    throw new Error('No prize slots configured for this draw.');
  }
  if (isDiamond1 && drawLevel === 'BSM' && totalWinnersToAward > 141) {
    throw new Error(`Transaction aborted: Diamond1 prize allocation exceeds maximum limit of 141 gifts (attempted: ${totalWinnersToAward}).`);
  }

  const activeSlots = prizeSlots.slice(0, totalWinnersToAward);
  const reservedPrizeIdx = reservedSlot
    ? activeSlots.findIndex((s) => s.prize_id === reservedSlot.prize_id)
    : -1;
  const usesPreassignedSlot = Boolean(reservedSlot && reservedPrizeIdx >= 0);

  // Strict partial-draw block: eligible unique loan entries must cover non-preassigned gifts
  const nonPreassignedNeeded = usesPreassignedSlot ? Math.max(0, totalWinnersToAward - 1) : totalWinnersToAward;
  if (poolResult.entries.length < nonPreassignedNeeded) {
    throw new Error(
      `Insufficient eligible customers: Found only ${poolResult.entries.length} eligible unique loan number(s), but ${totalWinnersToAward} prizes are configured for this draw.`
    );
  }

  const entryByLoan = new Map(poolResult.entries.map((e) => [e.loan_number, e]));
  let selectedWinners: Array<{
    entry: LoanCandidate;
    slot: { prize_id: number; name: string; tier: number; reveal_order: number };
    preassignedSlotId: number | null;
  }> = [];
  let proof: {
    algorithm_version: string;
    seed_hex: string;
    candidates_hash: string;
    candidate_count: number;
    candidates_json: string;
    prize_slots_json: string;
    winners_hash: string;
  };
  let poolEntriesForWheel = poolResult.entries;

  if (usesPreassignedSlot && reservedSlot) {
    const reservedEntryObj = {
      loan_number: reservedSlot.loan_number,
      customer_id: reservedSlot.customer_id,
      customer_name: reservedSlot.customer_name,
      customer_mobile: reservedSlot.customer_mobile,
      retailer_id: reservedSlot.retailer_id,
      shop_name: reservedSlot.shop_name,
      location_id: reservedSlot.location_id,
      bsm_id: reservedSlot.bsm_id,
      asm_id: reservedSlot.asm_id,
      rsm_id: reservedSlot.rsm_id,
      zsm_id: reservedSlot.zsm_id,
      coupon_ids: reservedSlot.coupon_ids,
      reference_coupon_id: reservedSlot.reference_coupon_id,
      coupon_count: reservedSlot.coupon_ids.length,
    };
    entryByLoan.set(reservedEntryObj.loan_number, reservedEntryObj);
    if (poolEntriesForWheel.length === 0) {
      poolEntriesForWheel = [reservedEntryObj];
    }

    const remainingSlots = activeSlots.filter((_, idx) => idx !== reservedPrizeIdx);
    let randomMap = new Map<number, LoanCandidate>();
    if (remainingSlots.length > 0) {
      const candidates: LoanCandidate[] = poolResult.entries.map((e) => [
        e.loan_number,
        e.customer_id,
        e.reference_coupon_id,
      ]);
      const randRes = selectLoanWinnersWithProof(candidates, remainingSlots);
      if (randRes.selected.length < remainingSlots.length) {
        throw new Error(
          `Insufficient eligible customers: Found only ${randRes.selected.length + 1} unique eligible customer(s), but ${totalWinnersToAward} prizes are configured for this draw.`
        );
      }
      for (const s of randRes.selected) {
        randomMap.set(s.slot.reveal_order, s.entry);
      }
    }

    selectedWinners = activeSlots.map((slot, idx) => {
      if (idx === reservedPrizeIdx) {
        return {
          entry: [
            reservedSlot.loan_number,
            reservedSlot.customer_id,
            reservedSlot.reference_coupon_id,
          ] as LoanCandidate,
          slot,
          preassignedSlotId: reservedSlot.slot_id,
        };
      }
      return {
        entry: randomMap.get(slot.reveal_order)!,
        slot,
        preassignedSlotId: null,
      };
    });

    const sha256Hex = (s: string) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
    const proofCandidates = selectedWinners.map((w) => w.entry);
    const candidatesJson = JSON.stringify(proofCandidates);
    const canonicalSlots = activeSlots.map((s, i) => ({
      prize_id: Number(s.prize_id),
      name: String(s.name || ''),
      tier: Number(s.tier || 0),
      reveal_order: Number(s.reveal_order ?? i + 1),
    }));
    const canonicalWinners = selectedWinners.map((s, i) => ({
      prize_id: Number(s.slot.prize_id),
      loan_number: s.entry[0],
      customer_id: s.entry[1],
      coupon_id: s.entry[2],
      reveal_order: Number(s.slot.reveal_order ?? i + 1),
    }));
    proof = {
      algorithm_version: PREASSIGNED_PROOF_ALGORITHM_VERSION,
      seed_hex: crypto.randomBytes(32).toString('hex'),
      candidates_hash: sha256Hex(candidatesJson),
      candidate_count: proofCandidates.length,
      candidates_json: candidatesJson,
      prize_slots_json: JSON.stringify(canonicalSlots),
      winners_hash: sha256Hex(JSON.stringify(canonicalWinners)),
    };
  } else {
    const candidates: LoanCandidate[] = poolResult.entries.map((e) => [
      e.loan_number,
      e.customer_id,
      e.reference_coupon_id,
    ]);
    const randRes = selectLoanWinnersWithProof(candidates, activeSlots);
    selectedWinners = randRes.selected.map((s) => ({
      entry: s.entry,
      slot: s.slot,
      preassignedSlotId: null,
    }));
    proof = randRes.proof;
  }

  // Also ensure enough distinct customers (e.g. if a customer held multiple distinct loan numbers)
  if (selectedWinners.length < totalWinnersToAward) {
    throw new Error(
      `Insufficient eligible customers: Found only ${selectedWinners.length} unique eligible customer(s), but ${totalWinnersToAward} prizes are configured for this draw.`
    );
  }

  const batchId = subDraw === MAIN_SUB_DRAW
    ? `BATCH_${drawLevel}_${scopeId}_${Date.now()}`
    : `BATCH_${drawLevel}_${scopeId}_${subDraw}_${Date.now()}`;
  const ruleSnapshot = {
    sub_draw: subDraw,
    rule_id: preview.rule?.id || null,
    condition_name: preview.applicable_condition,
    min_coupons: preview.rule?.min_coupons ?? null,
    max_coupons: preview.rule?.max_coupons ?? null,
    total_gifts: preview.total_gifts,
    gift_breakdown: preview.gift_breakdown
  };

  if (completeImmediately) {
    await connection.query(
      `INSERT INTO draw_batches 
       (batch_id, draw_level, zsm_id, scope_id, scope_name, rule_snapshot, total_coupons, eligible_customers_count, total_winners_count, revealed_winners_count, status, completed_at, created_by_admin_id${subColSql})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETED', NOW(), ?${subValSql})`,
      [
        batchId, drawLevel, zsmId, scopeId, preview.scope_name, JSON.stringify(ruleSnapshot),
        preview.issued_coupons, usesPreassignedSlot ? poolResult.entries.length + 1 : poolResult.entries.length, totalWinnersToAward, totalWinnersToAward, adminUserId, ...subVal
      ]
    );
  } else {
    await connection.query(
      `INSERT INTO draw_batches 
       (batch_id, draw_level, zsm_id, scope_id, scope_name, rule_snapshot, total_coupons, eligible_customers_count, total_winners_count, revealed_winners_count, status, created_by_admin_id${subColSql})
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'IN_PROGRESS', ?${subValSql})`,
      [
        batchId, drawLevel, zsmId, scopeId, preview.scope_name, JSON.stringify(ruleSnapshot),
        preview.issued_coupons, usesPreassignedSlot ? poolResult.entries.length + 1 : poolResult.entries.length, totalWinnersToAward, adminUserId, ...subVal
      ]
    );
  }

  const winnersToInsert: any[] = [];
  const prizeQuantityUsed = new Map<number, number>();
  const announcedFlag = completeImmediately ? 1 : 0;

  for (let i = 0; i < totalWinnersToAward; i++) {
    const { entry, slot, preassignedSlotId } = selectedWinners[i];
    const loanEntry = entryByLoan.get(entry[0])!;
    const revealOrder = i + 1;

    winnersToInsert.push([
      loanEntry.customer_id,
      loanEntry.retailer_id,
      loanEntry.reference_coupon_id,
      slot.prize_id,
      batchId,
      revealOrder,
      announcedFlag,
      loanEntry.loan_number,
      loanEntry.location_id,
      loanEntry.bsm_id,
      loanEntry.asm_id,
      loanEntry.rsm_id,
      loanEntry.zsm_id,
      JSON.stringify(loanEntry.coupon_ids),
      preassignedSlotId,
      preassignedSlotId ? 1 : 0,
    ]);
    prizeQuantityUsed.set(slot.prize_id, (prizeQuantityUsed.get(slot.prize_id) || 0) + 1);
  }

  await insertWinnerRowsOrFail(
    connection,
    `INSERT INTO winners (customer_id, retailer_id, coupon_id, prize_id, batch_id, reveal_order, announced, loan_number, location_id, bsm_id, asm_id, rsm_id, zsm_id, reference_coupon_ids, preassigned_slot_id, is_preassigned)
     VALUES ?`,
    winnersToInsert,
    {
      allowedPreassignedSlotId: usesPreassignedSlot && reservedSlot ? reservedSlot.slot_id : null,
      checkRows: winnersToInsert.map((r) => ({
        customer_id: Number(r[0]),
        coupon_id: r[2] ? String(r[2]) : null,
        loan_number: r[7] ? String(r[7]) : null,
        preassigned_slot_id: r[14] ? Number(r[14]) : null,
      })),
    }
  );

  if (usesPreassignedSlot && reservedSlot) {
    const [[awardedWinnerRow]]: any = await connection.query(
      `SELECT id FROM winners WHERE batch_id = ? AND preassigned_slot_id = ? LIMIT 1`,
      [batchId, reservedSlot.slot_id]
    );
    await connection.query(
      `UPDATE preassigned_prize_slots
          SET status = 'AWARDED',
              awarded_batch_id = ?,
              awarded_winner_id = ?,
              awarded_at = NOW()
        WHERE id = ? AND status = 'RESERVED'`,
      [batchId, awardedWinnerRow ? Number(awardedWinnerRow.id) : null, reservedSlot.slot_id]
    );
    await connection.query(
      `INSERT INTO preassigned_prize_slot_audits
         (slot_id, prize_key, slot_number, action, old_status, new_status,
          old_loan_number, new_loan_number, old_customer_id, new_customer_id,
          old_target_scope_id, new_target_scope_id, batch_id, reason, admin_id)
       VALUES (?, ?, ?, 'AWARD', 'RESERVED', 'AWARDED', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        reservedSlot.slot_id,
        reservedSlot.prize_key,
        reservedSlot.slot_number,
        reservedSlot.loan_number,
        reservedSlot.loan_number,
        reservedSlot.customer_id,
        reservedSlot.customer_id,
        reservedSlot.target_scope_id,
        reservedSlot.target_scope_id,
        batchId,
        `Awarded via draw batch ${batchId}`,
        adminUserId || null,
      ]
    );
  }

  await connection.query(
    `INSERT INTO draw_batch_proofs
     (batch_id, algorithm_version, seed_hex, candidates_hash, candidate_count, candidates_json, prize_slots_json, winners_hash)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      batchId,
      proof.algorithm_version,
      proof.seed_hex,
      proof.candidates_hash,
      proof.candidate_count,
      proof.candidates_json,
      proof.prize_slots_json,
      proof.winners_hash
    ]
  );

  for (const [pId, qty] of prizeQuantityUsed.entries()) {
    const [zsmUpd]: any = await connection.query(
      'UPDATE zsm_prize_inventory SET drawn_quantity = drawn_quantity + ? WHERE zsm_id = ? AND prize_id = ?',
      [qty, zsmId, pId]
    );
    if (!zsmUpd || zsmUpd.affectedRows === 0) {
      throw new Error(`No inventory allocated for prize #${pId} in ${levelLabel('ZSM')} ${zsmLabel}`);
    }
    await connection.query(
      'UPDATE prizes SET drawn_quantity = drawn_quantity + ? WHERE id = ?',
      [qty, pId]
    );
  }

  return { batchId, proof, totalWinnersToAward, poolEntries: poolEntriesForWheel, preassignedAwarded: usesPreassignedSlot };
}

/**
 * Creates one draw batch for a location or hierarchy scope, selects and persists
 * all winners upfront in a single safe database transaction.
 * Concurrency-Safe: Serialized with MySQL application locks.
 * Idempotent: If an active batch already exists, recovers and returns it!
 */
export async function createDrawBatch(
  pool: Pool,
  params: {
    drawLevel: DrawLevel;
    zsmId: number;
    scopeId: number;
    adminUserId: number;
    /** Diamond only: 'MAIN' (default) or a separate draw key such as 'THAR' */
    subDraw?: string | null;
  }
): Promise<{
  success: boolean;
  recovered: boolean;
  batch_id: string;
  sub_draw?: string;
  scope_name?: string | null;
  candidates_hash?: string | null;
  winners_hash?: string | null;
  algorithm_version?: string | null;
  total_winners_count: number;
  revealed_winners_count: number;
  current_reveal_index: number;
  current_winner: any;
  revealed_winners?: any[];
  all_winners?: any[];
  wheel_segments: WheelSegment[];
  winning_index: number;
  message: string;
}> {
  const { drawLevel, zsmId, scopeId, adminUserId } = params;
  const subDraw = normalizeSubDraw(drawLevel, params.subDraw);
  const subFilter = subDrawWhere(await hasSubDrawColumn(pool), drawLevel, subDraw);

  const lockKey = subDraw === MAIN_SUB_DRAW
    ? `dhanlakshmi_draw_batch_${drawLevel}_${scopeId}`
    : `dhanlakshmi_draw_batch_${drawLevel}_${scopeId}_${subDraw}`;
  const lockConn = await pool.getConnection();
  let lockAcquired = false;
  let globalLockHeld = false;

  try {
    const [lockRes]: any = await lockConn.query('SELECT GET_LOCK(?, 15) AS locked', [lockKey]);
    if (!lockRes?.[0]?.locked) {
      throw new Error('Another draw batch creation is currently in progress for this scope. Please wait.');
    }
    lockAcquired = true;

    const conflicts = await loadConflictingLoans(pool);

    // Enforce strict sequential level progression (BSM -> ASM -> RSM -> ZSM)
    await assertLevelUnlocked(pool, drawLevel, zsmId, conflicts);

    // Validate scope belongs to authorized ZSM hierarchy
    const validation = await validateScopeBelongsToZsm(pool, drawLevel, zsmId, scopeId);
    if (!validation.valid) {
      throw new Error(validation.error || `Scope does not belong to authorized ${levelLabel('ZSM')} hierarchy.`);
    }

    // Idempotency Check (under lock): Does an active batch already exist for this scope?
    const [existingBatches]: any = await lockConn.query(
      `SELECT * FROM draw_batches 
       WHERE zsm_id = ? AND draw_level = ? AND scope_id = ? AND status = 'IN_PROGRESS'${subFilter.sql}
       LIMIT 1`,
      [zsmId, drawLevel, scopeId, ...subFilter.params]
    );

    const isDiamond1 = await isDiamond1Zsm(pool, zsmId);

    if (existingBatches && existingBatches.length > 0) {
      const existing = existingBatches[0];
      if (isDiamond1 && drawLevel === 'BSM' && existing.total_winners_count > 141) {
        throw new Error(
          `Unsafe batch execution blocked: Existing draw batch ${existing.batch_id} has ${existing.total_winners_count} planned gifts, which exceeds the Diamond1 maximum limit of 141 gifts. Discrepancy reported; execution halted.`
        );
      }
      const [winners]: any = await lockConn.query(
        `SELECT 
           w.*, 
           p.name AS prize_name, 
           p.image_url AS prize_image, 
           p.tier AS prize_tier,
           c.name AS customer_name, 
           c.mobile AS customer_mobile, 
           COALESCE(NULLIF(TRIM(w.loan_number), ''), NULLIF(TRIM(cc.loan_number), ''), NULLIF(TRIM(c.loan_number), '')) AS loan_number,
           r.shop_name
         FROM winners w
         JOIN prizes p ON w.prize_id = p.id
         JOIN customers c ON w.customer_id = c.id
         LEFT JOIN customer_coupons cc ON w.coupon_id = cc.coupon_id
         JOIN retailers r ON w.retailer_id = r.id
         WHERE w.batch_id = ?
         ORDER BY w.reveal_order ASC`,
        [existing.batch_id]
      );

      const nextWinner = winners.find((w: any) => !w.announced);
      if (!nextWinner) {
        await lockConn.query(
          "UPDATE draw_batches SET status = 'COMPLETED', completed_at = NOW() WHERE batch_id = ?",
          [existing.batch_id]
        );
      } else {
        // Recovered batch: winners plus the scope's eligible pool (not a one-slice wheel)
        const { segments, winningIndex } = await generateInProgressWheel(pool, existing, nextWinner, winners, conflicts);
        return {
          success: true,
          recovered: true,
          batch_id: existing.batch_id,
          sub_draw: subDraw,
          scope_name: drawLevel === 'ZSM' ? diamondBatchDisplayName(existing.scope_name, validation.scopeName) : existing.scope_name,
          total_winners_count: existing.total_winners_count,
          revealed_winners_count: existing.revealed_winners_count,
          current_reveal_index: existing.revealed_winners_count,
          current_winner: nextWinner,
          revealed_winners: winners.filter((w: any) => w.announced),
          all_winners: winners,
          wheel_segments: segments,
          winning_index: winningIndex,
          message: 'Recovered active draw batch successfully.'
        };
      }
    }

    // Preview & Eligibility Checks
    const preview = await previewDrawScope(pool, drawLevel, zsmId, scopeId, conflicts, subDraw);
    if (preview.is_locked) {
      throw new Error(preview.lock_reason || 'This scope is locked for lucky draw.');
    }
    if (preview.missing_inventory_error) {
      throw new Error(preview.missing_inventory_error);
    }
    if (preview.has_inventory_shortage) {
      throw new Error('Insufficient prize inventory to complete this draw.');
    }
    if (preview.eligible_unique_customers < preview.total_gifts) {
      throw new Error(
        `Insufficient eligible customers: Found only ${preview.eligible_unique_customers} eligible unique loan number(s), but ${preview.total_gifts} prizes are configured for this draw.`
      );
    }

    // Atomic Transaction under GLOBAL draw lock
    await acquireGlobalDrawLock(lockConn);
    globalLockHeld = true;
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const { batchId, proof, totalWinnersToAward, poolEntries, preassignedAwarded } = await executePoolSelectionAndInsert(connection, {
        drawLevel,
        zsmId,
        scopeId,
        adminUserId,
        preview,
        isDiamond1,
        conflicts,
        completeImmediately: false
      });
      await connection.commit();
      if (preassignedAwarded) {
        invalidateDrawListSnapshot();
      }

      const persistedWinners = await getBatchWinners(pool, batchId);
      const firstWinner = persistedWinners[0];
      const { segments, winningIndex } = generateWheelSegments(firstWinner, poolEntries);

      return {
        success: true,
        recovered: false,
        batch_id: batchId,
        sub_draw: subDraw,
        scope_name: preview.scope_name,
        candidates_hash: proof.candidates_hash,
        winners_hash: proof.winners_hash,
        algorithm_version: proof.algorithm_version,
        total_winners_count: totalWinnersToAward,
        revealed_winners_count: 0,
        current_reveal_index: 0,
        current_winner: firstWinner,
        revealed_winners: [],
        wheel_segments: segments,
        winning_index: winningIndex,
        message: `Draw batch ${batchId} created successfully with ${totalWinnersToAward} winners.`
      };
    } catch (err: any) {
      await connection.rollback();
      console.error('[LuckyDrawService] Failed to create draw batch:', err);
      throw err;
    } finally {
      connection.release();
      if (globalLockHeld) {
        await releaseGlobalDrawLock(lockConn);
        globalLockHeld = false;
      }
    }
  } finally {
    if (globalLockHeld) {
      await releaseGlobalDrawLock(lockConn);
    }
    if (lockAcquired) {
      await lockConn.query('SELECT RELEASE_LOCK(?)', [lockKey]).catch(() => {});
    }
    lockConn.release();
  }
}

/**
 * Executes a complete draw batch in a single atomic database transaction.
 */
export async function executeCompleteDrawBatch(
  pool: Pool,
  params: {
    drawLevel: DrawLevel;
    zsmId: number;
    scopeId: number;
    adminUserId: number;
    /**
     * Tests only (isolated fixture campaigns): restrict the campaign-wide level gate to these ZSMs.
     * Never set by the HTTP routes, which build this object field by field: production always
     * gates on every active ZSM.
     */
    testOnlyCampaignZsmIds?: number[];
    /** Diamond only: 'MAIN' (default) or a separate draw key such as 'THAR' */
    subDraw?: string | null;
  }
): Promise<{
  success: boolean;
  recovered: boolean;
  batch_id: string;
  sub_draw?: string;
  draw_level: DrawLevel;
  scope_id: number;
  scope_name: string;
  candidates_hash?: string | null;
  winners_hash?: string | null;
  algorithm_version?: string | null;
  total_winners_count: number;
  revealed_winners_count: number;
  winners: any[];
  grouped_by_prize: {
    prize_id: number;
    prize_name: string;
    prize_tier: number;
    prize_image: string | null;
    quantity: number;
    winners: any[];
  }[];
  wheel_segments: WheelSegment[];
  winning_index: number;
  featured_winner?: any;
  message: string;
}> {
  const { drawLevel, zsmId, scopeId, adminUserId } = params;
  const subDraw = normalizeSubDraw(drawLevel, params.subDraw);
  const subFilter = subDrawWhere(await hasSubDrawColumn(pool), drawLevel, subDraw);

  const lockKey = subDraw === MAIN_SUB_DRAW
    ? `dhanlakshmi_draw_batch_${drawLevel}_${scopeId}`
    : `dhanlakshmi_draw_batch_${drawLevel}_${scopeId}_${subDraw}`;
  const lockConn = await pool.getConnection();
  let lockAcquired = false;
  let globalLockHeld = false;

  try {
    const [lockRes]: any = await lockConn.query('SELECT GET_LOCK(?, 15) AS locked', [lockKey]);
    if (!lockRes?.[0]?.locked) {
      throw new Error('Another draw batch operation is currently in progress for this scope. Please wait.');
    }
    lockAcquired = true;

    const conflicts = await loadConflictingLoans(pool);

    // Enforce strict sequential level progression (BSM -> ASM -> RSM -> ZSM)
    await assertLevelUnlocked(pool, drawLevel, zsmId, conflicts, params.testOnlyCampaignZsmIds);

    // Validate scope belongs to authorized ZSM hierarchy
    const validation = await validateScopeBelongsToZsm(pool, drawLevel, zsmId, scopeId);
    if (!validation.valid) {
      throw new Error(validation.error || `Scope does not belong to authorized ${levelLabel('ZSM')} hierarchy.`);
    }

    const [existingBatches]: any = await lockConn.query(
      `SELECT * FROM draw_batches 
       WHERE zsm_id = ? AND draw_level = ? AND scope_id = ? AND status = 'IN_PROGRESS'${subFilter.sql}
       ORDER BY created_at DESC LIMIT 1`,
      [zsmId, drawLevel, scopeId, ...subFilter.params]
    );

    const isDiamond1 = await isDiamond1Zsm(pool, zsmId);

    if (existingBatches && existingBatches.length > 0) {
      const existing = existingBatches[0];
      if (isDiamond1 && drawLevel === 'BSM' && existing.total_winners_count > 141) {
        throw new Error(
          `Unsafe batch execution blocked: Existing draw batch ${existing.batch_id} has ${existing.total_winners_count} planned gifts, which exceeds the Diamond1 maximum limit of 141 gifts. Discrepancy reported; execution halted.`
        );
      }
      await completeBatchAllWinners(pool, existing.batch_id);
      const allWinners = await getBatchWinners(pool, existing.batch_id);

      const prizeGroupsMap = new Map<number, any>();
      for (const w of allWinners) {
        if (!prizeGroupsMap.has(w.prize_id)) {
          prizeGroupsMap.set(w.prize_id, {
            prize_id: w.prize_id,
            prize_name: w.prize_name,
            prize_tier: w.prize_tier,
            prize_image: w.prize_image || null,
            quantity: 0,
            winners: []
          });
        }
        const grp = prizeGroupsMap.get(w.prize_id);
        grp.quantity += 1;
        grp.winners.push(w);
      }
      const groupedByPrize = Array.from(prizeGroupsMap.values());
      const topWinner = allWinners[0] || null;
      const wheelData = topWinner ? generateWheelSegments(topWinner, allWinners) : { segments: [], winningIndex: 0 };

      return {
        success: true,
        recovered: true,
        batch_id: existing.batch_id,
        sub_draw: subDraw,
        draw_level: drawLevel,
        scope_id: scopeId,
        scope_name: drawLevel === 'ZSM' ? diamondBatchDisplayName(existing.scope_name, validation.scopeName) : existing.scope_name || validation.scopeName,
        total_winners_count: allWinners.length,
        revealed_winners_count: allWinners.length,
        winners: allWinners,
        grouped_by_prize: groupedByPrize,
        wheel_segments: wheelData.segments,
        winning_index: wheelData.winningIndex,
        featured_winner: topWinner,
        message: `Active draw batch ${existing.batch_id} completed successfully with all ${allWinners.length} winners.`
      };
    }

    const [completedBatches]: any = await lockConn.query(
      `SELECT * FROM draw_batches 
       WHERE zsm_id = ? AND draw_level = ? AND scope_id = ? AND status = 'COMPLETED'${subFilter.sql}
       ORDER BY created_at DESC LIMIT 1`,
      [zsmId, drawLevel, scopeId, ...subFilter.params]
    );
    if (completedBatches && completedBatches.length > 0) {
      const existing = completedBatches[0];
      const allWinners = await getBatchWinners(pool, existing.batch_id);

      const prizeGroupsMap = new Map<number, any>();
      for (const w of allWinners) {
        if (!prizeGroupsMap.has(w.prize_id)) {
          prizeGroupsMap.set(w.prize_id, {
            prize_id: w.prize_id,
            prize_name: w.prize_name,
            prize_tier: w.prize_tier,
            prize_image: w.prize_image || null,
            quantity: 0,
            winners: []
          });
        }
        const grp = prizeGroupsMap.get(w.prize_id);
        grp.quantity += 1;
        grp.winners.push(w);
      }
      const groupedByPrize = Array.from(prizeGroupsMap.values());
      const topWinner = allWinners[0] || null;
      const wheelData = topWinner ? generateWheelSegments(topWinner, allWinners) : { segments: [], winningIndex: 0 };

      return {
        success: true,
        recovered: true,
        batch_id: existing.batch_id,
        sub_draw: subDraw,
        draw_level: drawLevel,
        scope_id: scopeId,
        scope_name: drawLevel === 'ZSM' ? diamondBatchDisplayName(existing.scope_name, validation.scopeName) : existing.scope_name || validation.scopeName,
        total_winners_count: allWinners.length,
        revealed_winners_count: allWinners.length,
        winners: allWinners,
        grouped_by_prize: groupedByPrize,
        wheel_segments: wheelData.segments,
        winning_index: wheelData.winningIndex,
        featured_winner: topWinner,
        message: `Draw already completed for this scope (Batch: ${existing.batch_id}). Showing completed results.`
      };
    }

    // Preview & Validation Checks
    const preview = await previewDrawScope(pool, drawLevel, zsmId, scopeId, conflicts, subDraw);
    if (preview.is_locked) {
      throw new Error(preview.lock_reason || 'This scope is locked for lucky draw.');
    }
    if (preview.missing_inventory_error) {
      throw new Error(preview.missing_inventory_error);
    }
    if (preview.has_inventory_shortage) {
      const shortages = preview.inventory_status
        .filter((i: any) => i.shortage)
        .map((i: any) => i.error || `${i.name}: ${i.available_quantity} in stock, ${i.requested_quantity} needed`)
        .join('; ');
      throw new Error(`Insufficient prize inventory to complete this draw: ${shortages}`);
    }
    if (preview.eligible_unique_customers < preview.total_gifts) {
      throw new Error(
        `Insufficient eligible customers: Found only ${preview.eligible_unique_customers} eligible unique customer(s), but ${preview.total_gifts} prizes are configured for this draw.`
      );
    }

    // Atomic Transaction under GLOBAL draw lock
    await acquireGlobalDrawLock(lockConn);
    globalLockHeld = true;
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const { batchId, proof, totalWinnersToAward, preassignedAwarded } = await executePoolSelectionAndInsert(connection, {
        drawLevel,
        zsmId,
        scopeId,
        adminUserId,
        preview,
        isDiamond1,
        conflicts,
        completeImmediately: true
      });
      await connection.commit();
      if (preassignedAwarded) {
        invalidateDrawListSnapshot();
      }

      const persistedWinners = await getBatchWinners(pool, batchId);
      const prizeGroupsMap = new Map<number, any>();
      for (const g of preview.gift_breakdown) {
        prizeGroupsMap.set(g.prize_id, {
          prize_id: g.prize_id,
          prize_name: g.name,
          prize_tier: g.tier,
          prize_image: null,
          quantity: g.quantity,
          winners: []
        });
      }
      for (const w of persistedWinners) {
        if (!prizeGroupsMap.has(w.prize_id)) {
          prizeGroupsMap.set(w.prize_id, {
            prize_id: w.prize_id,
            prize_name: w.prize_name,
            prize_tier: w.prize_tier,
            prize_image: w.prize_image || null,
            quantity: 0,
            winners: []
          });
        }
        const grp = prizeGroupsMap.get(w.prize_id);
        grp.prize_image = w.prize_image || grp.prize_image;
        grp.winners.push(w);
      }
      const groupedByPrize = Array.from(prizeGroupsMap.values()).filter(g => g.winners.length > 0);
      const topWinner = persistedWinners[0] || null;
      const wheelData = topWinner
        ? generateWheelSegments(topWinner, persistedWinners)
        : { segments: [], winningIndex: 0 };

      return {
        success: true,
        recovered: false,
        batch_id: batchId,
        sub_draw: subDraw,
        draw_level: drawLevel,
        scope_id: scopeId,
        scope_name: preview.scope_name,
        candidates_hash: proof.candidates_hash,
        winners_hash: proof.winners_hash,
        algorithm_version: proof.algorithm_version,
        total_winners_count: totalWinnersToAward,
        revealed_winners_count: totalWinnersToAward,
        winners: persistedWinners,
        grouped_by_prize: groupedByPrize,
        wheel_segments: wheelData.segments,
        winning_index: wheelData.winningIndex,
        featured_winner: topWinner,
        message: `Draw batch ${batchId} completed successfully with all ${totalWinnersToAward} winners allocated.`
      };
    } catch (err: any) {
      await connection.rollback();
      console.error('[LuckyDrawService] Failed to execute complete draw batch:', err);
      throw err;
    } finally {
      connection.release();
      if (globalLockHeld) {
        await releaseGlobalDrawLock(lockConn);
        globalLockHeld = false;
      }
    }
  } finally {
    if (globalLockHeld) {
      await releaseGlobalDrawLock(lockConn);
    }
    if (lockAcquired) {
      await lockConn.query('SELECT RELEASE_LOCK(?)', [lockKey]).catch(() => {});
    }
    lockConn.release();
  }
}

/**
 * Advances the batch by marking the current winner announced and returning the next winner.
 */
export async function revealNextWinner(
  pool: Pool,
  params: {
    batchId: string;
    winnerId: number;
  }
): Promise<{
  success: boolean;
  has_next: boolean;
  is_completed: boolean;
  revealed_count: number;
  remaining_count: number;
  current_winner: any | null;
  wheel_segments: WheelSegment[] | null;
  winning_index: number | null;
  revealed_winners: any[];
  message: string;
}> {
  const { batchId, winnerId } = params;

  // Verify batch safety for Diamond1
  const [[batchRow]]: any = await pool.query(
    'SELECT zsm_id, draw_level, total_winners_count FROM draw_batches WHERE batch_id = ?',
    [batchId]
  );
  if (batchRow) {
    const isDiamond1 = await isDiamond1Zsm(pool, batchRow.zsm_id);
    if (isDiamond1 && batchRow.draw_level === 'BSM' && batchRow.total_winners_count > 141) {
      throw new Error(
        `Unsafe batch execution blocked: Draw batch ${batchId} has ${batchRow.total_winners_count} planned gifts, which exceeds the Diamond1 maximum limit of 141 gifts. Discrepancy reported; execution halted.`
      );
    }
  }

  // 1. Mark this winner announced
  await pool.query(
    'UPDATE winners SET announced = 1 WHERE id = ? AND batch_id = ?',
    [winnerId, batchId]
  );

  // 2. Count announced winners for this batch
  const [[countRow]]: any = await pool.query(
    `SELECT 
       COUNT(*) AS total_count,
       SUM(CASE WHEN announced = 1 THEN 1 ELSE 0 END) AS announced_count
     FROM winners WHERE batch_id = ?`,
    [batchId]
  );

  const totalCount = Number(countRow?.total_count || 0);
  const revealedCount = Number(countRow?.announced_count || 0);
  const remainingCount = Math.max(0, totalCount - revealedCount);

  // Update batch revealed count
  await pool.query(
    'UPDATE draw_batches SET revealed_winners_count = ? WHERE batch_id = ?',
    [revealedCount, batchId]
  );

  // Fetch all revealed winners so far
  const [revealedWinners]: any = await pool.query(
    `SELECT 
       w.*, 
       p.name AS prize_name, 
       p.image_url AS prize_image, 
       c.name AS customer_name, 
       c.mobile AS customer_mobile, 
       COALESCE(NULLIF(TRIM(w.loan_number), ''), NULLIF(TRIM(c.loan_number), ''), NULLIF(TRIM(cc.loan_number), '')) AS loan_number,
       r.shop_name
     FROM winners w
     JOIN prizes p ON w.prize_id = p.id
     JOIN customers c ON w.customer_id = c.id
     LEFT JOIN customer_coupons cc ON w.coupon_id = cc.coupon_id
     JOIN retailers r ON w.retailer_id = r.id
     WHERE w.batch_id = ? AND w.announced = 1
     ORDER BY w.reveal_order ASC`,
    [batchId]
  );

  // If all winners revealed, complete the batch
  if (remainingCount === 0) {
    await pool.query(
      "UPDATE draw_batches SET status = 'COMPLETED', completed_at = NOW() WHERE batch_id = ?",
      [batchId]
    );

    return {
      success: true,
      has_next: false,
      is_completed: true,
      revealed_count: revealedCount,
      remaining_count: 0,
      current_winner: null,
      wheel_segments: null,
      winning_index: null,
      revealed_winners: revealedWinners,
      message: 'All winners in this batch have been revealed successfully! 🎉'
    };
  }

  // Fetch the next unrevealed winner
  const [[nextWinner]]: any = await pool.query(
    `SELECT 
       w.*, 
       p.name AS prize_name, 
       p.image_url AS prize_image, 
       c.name AS customer_name, 
       c.mobile AS customer_mobile, 
       COALESCE(NULLIF(TRIM(w.loan_number), ''), NULLIF(TRIM(c.loan_number), ''), NULLIF(TRIM(cc.loan_number), '')) AS loan_number,
       r.shop_name
     FROM winners w
     JOIN prizes p ON w.prize_id = p.id
     JOIN customers c ON w.customer_id = c.id
     LEFT JOIN customer_coupons cc ON w.coupon_id = cc.coupon_id
     JOIN retailers r ON w.retailer_id = r.id
     WHERE w.batch_id = ? AND w.announced = 0
     ORDER BY w.reveal_order ASC
     LIMIT 1`,
    [batchId]
  );

  const [allBatchWinners]: any = await pool.query(
    `SELECT 
       w.coupon_id, 
       c.name AS customer_name, 
       COALESCE(NULLIF(TRIM(w.loan_number), ''), NULLIF(TRIM(c.loan_number), ''), NULLIF(TRIM(cc.loan_number), '')) AS loan_number,
       r.shop_name
     FROM winners w
     JOIN customers c ON w.customer_id = c.id
     LEFT JOIN customer_coupons cc ON w.coupon_id = cc.coupon_id
     JOIN retailers r ON w.retailer_id = r.id
     WHERE w.batch_id = ?`,
    [batchId]
  );

  const { segments, winningIndex } = generateWheelSegments(nextWinner, allBatchWinners);

  return {
    success: true,
    has_next: true,
    is_completed: false,
    revealed_count: revealedCount,
    remaining_count: remainingCount,
    current_winner: nextWinner,
    wheel_segments: segments,
    winning_index: winningIndex,
    revealed_winners: revealedWinners,
    message: `Revealed winner ${revealedCount} of ${totalCount}. Next winner ready.`
  };
}

/**
 * Atomically marks all remaining winners in a batch as announced and completes the batch.
 * Transactional & Idempotent: locks the batch row FOR UPDATE so concurrent or duplicate
 * calls cannot double-execute or return partial/duplicate winner rows.
 */
export async function completeBatchAllWinners(
  pool: Pool,
  batchId: string
): Promise<{
  success: boolean;
  already_completed?: boolean;
  total_winners_count: number;
  revealed_winners_count: number;
  revealed_winners: any[];
  message: string;
}> {
  const connection = await pool.getConnection();
  let alreadyCompleted = false;
  let totalCount = 0;

  try {
    await connection.beginTransaction();

    // Lock batch row to serialize concurrent complete-all / double-click calls
    const [[batchRow]]: any = await connection.query(
      'SELECT batch_id, zsm_id, draw_level, status, total_winners_count FROM draw_batches WHERE batch_id = ? FOR UPDATE',
      [batchId]
    );
    if (!batchRow) {
      throw new Error(`Draw batch ${batchId} not found.`);
    }

    // Verify batch safety for Diamond1
    const isDiamond1 = await isDiamond1Zsm(pool, batchRow.zsm_id);
    if (isDiamond1 && batchRow.draw_level === 'BSM' && batchRow.total_winners_count > 141) {
      throw new Error(
        `Unsafe batch execution blocked: Draw batch ${batchId} has ${batchRow.total_winners_count} planned gifts, which exceeds the Diamond1 maximum limit of 141 gifts. Discrepancy reported; execution halted.`
      );
    }

    alreadyCompleted = String(batchRow.status || '').toUpperCase() === 'COMPLETED';

    if (!alreadyCompleted) {
      // 1. Mark ALL winners for this batch announced = 1
      await connection.query(
        'UPDATE winners SET announced = 1 WHERE batch_id = ?',
        [batchId]
      );
    }

    // 2. Count total winners in this batch
    const [[countRow]]: any = await connection.query(
      'SELECT COUNT(*) AS total_count FROM winners WHERE batch_id = ?',
      [batchId]
    );
    totalCount = Number(countRow?.total_count || 0);

    if (!alreadyCompleted) {
      // 3. Mark batch as COMPLETED inside the same transaction
      await connection.query(
        "UPDATE draw_batches SET status = 'COMPLETED', completed_at = NOW(), revealed_winners_count = ? WHERE batch_id = ?",
        [totalCount, batchId]
      );
    }

    // 4. Query all declared winners cleanly with exact 1:1 row cardinality per winner
    const [revealedWinners]: any = await connection.query(
      `SELECT 
         w.*, 
         p.name AS prize_name, 
         p.image_url AS prize_image, 
         p.tier AS prize_tier,
         c.name AS customer_name, 
         c.mobile AS customer_mobile, 
         COALESCE(
           NULLIF(TRIM(w.loan_number), ''),
           (SELECT NULLIF(TRIM(cc.loan_number), '') FROM customer_coupons cc WHERE cc.coupon_id = w.coupon_id LIMIT 1),
           NULLIF(TRIM(c.loan_number), '')
         ) AS loan_number,
         r.shop_name,
         loc.location_name AS winner_location_name,
         COALESCE(loc.location_name, r.city, 'General') AS location_name,
         COALESCE(NULLIF(TRIM(bsm_hu.full_name), ''), bsm_hu.name) AS bsm_name,
         COALESCE(NULLIF(TRIM(asm_hu.full_name), ''), asm_hu.name) AS asm_name,
         COALESCE(NULLIF(TRIM(rsm_hu.full_name), ''), rsm_hu.name) AS rsm_name,
         COALESCE(NULLIF(TRIM(zsm_hu.full_name), ''), zsm_hu.name) AS zsm_name
       FROM winners w
       JOIN prizes p ON w.prize_id = p.id
       JOIN customers c ON w.customer_id = c.id
       JOIN retailers r ON w.retailer_id = r.id
       LEFT JOIN locations loc ON loc.id = COALESCE(w.location_id, r.location_id)
       LEFT JOIN hierarchy_users bsm_hu ON bsm_hu.id = w.bsm_id
       LEFT JOIN hierarchy_users asm_hu ON asm_hu.id = w.asm_id
       LEFT JOIN hierarchy_users rsm_hu ON rsm_hu.id = w.rsm_id
       LEFT JOIN hierarchy_users zsm_hu ON zsm_hu.id = w.zsm_id
       WHERE w.batch_id = ?
       ORDER BY w.reveal_order ASC`,
      [batchId]
    );

    await connection.commit();

    return {
      success: true,
      already_completed: alreadyCompleted,
      total_winners_count: totalCount,
      revealed_winners_count: totalCount,
      revealed_winners: revealedWinners,
      message: alreadyCompleted
        ? `Batch ${batchId} was already completed with ${totalCount} winners.`
        : `All ${totalCount} winners in batch ${batchId} completed successfully.`
    };
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

/**
 * Recovers any active in-progress batch for a given scope.
 */
export async function getActiveBatch(
  pool: Pool,
  params: {
    drawLevel: DrawLevel;
    zsmId: number;
    scopeId: number;
    subDraw?: string | null;
  }
): Promise<any | null> {
  const { drawLevel, zsmId, scopeId } = params;
  const subFilter = subDrawWhere(await hasSubDrawColumn(pool), drawLevel, normalizeSubDraw(drawLevel, params.subDraw));

  // Validate scope belongs to authorized ZSM hierarchy
  const validation = await validateScopeBelongsToZsm(pool, drawLevel, zsmId, scopeId);
  if (!validation.valid) {
    return null;
  }

  const [batches]: any = await pool.query(
    `SELECT * FROM draw_batches
     WHERE zsm_id = ? AND draw_level = ? AND scope_id = ? AND status = 'IN_PROGRESS'${subFilter.sql}
     LIMIT 1`,
    [zsmId, drawLevel, scopeId, ...subFilter.params]
  );

  if (!batches || batches.length === 0) return null;

  const batch = batches[0];
  const [winners]: any = await pool.query(
    `SELECT 
       w.*, 
       p.name AS prize_name, 
       p.image_url AS prize_image, 
       c.name AS customer_name, 
       c.mobile AS customer_mobile, 
       COALESCE(NULLIF(TRIM(w.loan_number), ''), NULLIF(TRIM(c.loan_number), ''), NULLIF(TRIM(cc.loan_number), '')) AS loan_number,
       r.shop_name
     FROM winners w
     JOIN prizes p ON w.prize_id = p.id
     JOIN customers c ON w.customer_id = c.id
     LEFT JOIN customer_coupons cc ON w.coupon_id = cc.coupon_id
     JOIN retailers r ON w.retailer_id = r.id
     WHERE w.batch_id = ?
     ORDER BY w.reveal_order ASC`,
    [batch.batch_id]
  );

  const revealedWinners = winners.filter((w: any) => w.announced);
  const nextWinner = winners.find((w: any) => !w.announced);

  let wheelData = null;
  if (nextWinner) {
    wheelData = await generateInProgressWheel(pool, batch, nextWinner, winners);
  }

  return {
    ...batch,
    scope_name: drawLevel === 'ZSM' ? diamondBatchDisplayName(batch.scope_name, validation.scopeName) : batch.scope_name,
    total_winners_count: Number(batch.total_winners_count),
    revealed_winners_count: Number(batch.revealed_winners_count),
    current_winner: nextWinner || null,
    wheel_segments: wheelData?.segments || null,
    winning_index: wheelData?.winningIndex ?? null,
    revealed_winners: revealedWinners,
    all_winners: winners
  };
}

/**
 * Fetches all winners of a batch, including complete customer, coupon, prize, and loan number details.
 */
export async function getBatchWinners(
  pool: Pool,
  batchId: string
): Promise<any[]> {
  const [rows]: any = await pool.query(
    `SELECT 
       w.id,
       w.batch_id,
       w.reveal_order,
       w.coupon_id,
       w.reference_coupon_ids,
       w.announced,
       w.won_at,
       w.location_id,
       w.bsm_id,
       w.asm_id,
       w.rsm_id,
       w.zsm_id,
       p.id AS prize_id,
       p.name AS prize_name,
       p.image_url AS prize_image,
       p.tier AS prize_tier,
       c.id AS customer_id,
       c.name AS customer_name,
       c.mobile AS customer_mobile,
       COALESCE(NULLIF(TRIM(w.loan_number), ''), NULLIF(TRIM(cc.loan_number), ''), NULLIF(TRIM(c.loan_number), '')) AS loan_number,
       r.id AS retailer_id,
       r.shop_name,
       r.city AS retailer_city,
       COALESCE(loc.location_name, b.scope_name, r.city, 'General') AS location_name,
       loc.location_name AS winner_location_name,
       COALESCE(NULLIF(TRIM(bsm_hu.full_name), ''), bsm_hu.name) AS bsm_name,
       COALESCE(NULLIF(TRIM(asm_hu.full_name), ''), asm_hu.name) AS asm_name,
       COALESCE(NULLIF(TRIM(rsm_hu.full_name), ''), rsm_hu.name) AS rsm_name,
       COALESCE(NULLIF(TRIM(zsm_hu.full_name), ''), zsm_hu.name) AS zsm_name,
       COALESCE(b.draw_level, 'BSM') AS draw_level,
       'winners' AS source_table
     FROM winners w
     JOIN prizes p ON w.prize_id = p.id
     JOIN customers c ON w.customer_id = c.id
     LEFT JOIN customer_coupons cc ON w.coupon_id = cc.coupon_id
     JOIN retailers r ON w.retailer_id = r.id
     LEFT JOIN draw_batches b ON b.batch_id = w.batch_id
     LEFT JOIN locations loc ON loc.id = COALESCE(w.location_id, b.scope_id, r.location_id)
     LEFT JOIN hierarchy_users bsm_hu ON bsm_hu.id = w.bsm_id
     LEFT JOIN hierarchy_users asm_hu ON asm_hu.id = w.asm_id
     LEFT JOIN hierarchy_users rsm_hu ON rsm_hu.id = w.rsm_id
     LEFT JOIN hierarchy_users zsm_hu ON zsm_hu.id = w.zsm_id
     WHERE w.batch_id = ?
     ORDER BY w.reveal_order ASC`,
    [batchId]
  );

  if (rows && rows.length > 0) {
    return rows;
  }

  // Fallback for REVERTED batches: read preserved winner history from winners_reverted
  const [revertedRows]: any = await pool.query(
    `SELECT 
       wr.id,
       wr.batch_id,
       wr.reveal_order,
       wr.coupon_id,
       wr.reference_coupon_ids,
       wr.announced,
       wr.won_at,
       wr.reverted_at,
       wr.revert_log_id,
       wr.location_id,
       wr.bsm_id,
       wr.asm_id,
       wr.rsm_id,
       wr.zsm_id,
       p.id AS prize_id,
       p.name AS prize_name,
       p.image_url AS prize_image,
       p.tier AS prize_tier,
       c.id AS customer_id,
       c.name AS customer_name,
       c.mobile AS customer_mobile,
       COALESCE(NULLIF(TRIM(wr.loan_number), ''), NULLIF(TRIM(cc.loan_number), ''), NULLIF(TRIM(c.loan_number), '')) AS loan_number,
       r.id AS retailer_id,
       r.shop_name,
       r.city AS retailer_city,
       COALESCE(loc.location_name, b.scope_name, r.city, 'General') AS location_name,
       loc.location_name AS winner_location_name,
       COALESCE(NULLIF(TRIM(bsm_hu.full_name), ''), bsm_hu.name) AS bsm_name,
       COALESCE(NULLIF(TRIM(asm_hu.full_name), ''), asm_hu.name) AS asm_name,
       COALESCE(NULLIF(TRIM(rsm_hu.full_name), ''), rsm_hu.name) AS rsm_name,
       COALESCE(NULLIF(TRIM(zsm_hu.full_name), ''), zsm_hu.name) AS zsm_name,
       COALESCE(b.draw_level, 'BSM') AS draw_level,
       'winners_reverted' AS source_table
     FROM winners_reverted wr
     JOIN prizes p ON wr.prize_id = p.id
     JOIN customers c ON wr.customer_id = c.id
     LEFT JOIN customer_coupons cc ON wr.coupon_id = cc.coupon_id
     JOIN retailers r ON wr.retailer_id = r.id
     LEFT JOIN draw_batches b ON b.batch_id = wr.batch_id
     LEFT JOIN locations loc ON loc.id = COALESCE(wr.location_id, b.scope_id, r.location_id)
     LEFT JOIN hierarchy_users bsm_hu ON bsm_hu.id = wr.bsm_id
     LEFT JOIN hierarchy_users asm_hu ON asm_hu.id = wr.asm_id
     LEFT JOIN hierarchy_users rsm_hu ON rsm_hu.id = wr.rsm_id
     LEFT JOIN hierarchy_users zsm_hu ON zsm_hu.id = wr.zsm_id
     WHERE wr.batch_id = ?
     ORDER BY wr.reveal_order ASC`,
    [batchId]
  );
  return revertedRows || [];
}

/**
 * Fetches proof and revert metadata for a batch (used in winner lists and exports).
 */
export async function getBatchProofSummary(
  pool: Pool,
  batchId: string
): Promise<{
  batch_id: string;
  status: string | null;
  algorithm_version: string | null;
  candidates_hash: string | null;
  winners_hash: string | null;
  candidate_count: number | null;
  reverted_at: string | null;
  revert_reason: string | null;
} | null> {
  const [[row]]: any = await pool.query(
    `SELECT b.batch_id, b.status, b.reverted_at, b.revert_reason,
            dbp.algorithm_version, dbp.candidates_hash, dbp.winners_hash, dbp.candidate_count
     FROM draw_batches b
     LEFT JOIN draw_batch_proofs dbp ON dbp.batch_id = b.batch_id
     WHERE b.batch_id = ?`,
    [batchId]
  );
  if (!row) return null;
  return {
    batch_id: row.batch_id,
    status: row.status || null,
    algorithm_version: row.algorithm_version || null,
    candidates_hash: row.candidates_hash || null,
    winners_hash: row.winners_hash || null,
    candidate_count: row.candidate_count !== null && row.candidate_count !== undefined ? Number(row.candidate_count) : null,
    reverted_at: row.reverted_at || null,
    revert_reason: row.revert_reason || null
  };
}

/**
 * Fetches all active ZSM users directly from the database hierarchy.
 */
export async function getActiveZsms(
  pool: Pool
): Promise<{ id: number; name: string; full_name: string; display_label: string; is_diamond1: boolean }[]> {
  const [rows]: any = await pool.query(
    `SELECT id, name, full_name, phone
     FROM hierarchy_users
     WHERE role = 'ZSM' AND status = 'Active'
     ORDER BY id ASC`
  );
  return (rows || []).map((r: any) => {
    const isD1 = Number(r.id) === 589 || String(r.full_name || '').toLowerCase().includes('praveen');
    // "Diamond — Sandip Karale" / "Diamond1 — Praveen Mishra" (from hierarchy_users, never "#id")
    const display_label = diamondDisplayName(r.name, r.full_name);
    return {
      id: r.id,
      name: r.name,
      full_name: r.full_name,
      display_label,
      is_diamond1: isD1
    };
  });
}

/**
 * Retrieves draw batches history and audit trail with exact rule snapshots used.
 */
export async function getDrawBatchesHistory(
  pool: Pool,
  params: {
    zsmId?: number;
    drawLevel?: DrawLevel;
    limit?: number;
    status?: string;
    search?: string;
  } = {}
): Promise<any[]> {
  const { zsmId, drawLevel, limit = 50, status, search } = params;
  let sql = `
    SELECT 
      b.*,
      hu.name AS admin_name,
      hu.full_name AS admin_full_name,
      dbp.algorithm_version,
      dbp.candidates_hash,
      dbp.winners_hash,
      dbp.candidate_count,
      ps.prize_summary,
      COALESCE(ps.actual_winners_count, b.revealed_winners_count, b.total_winners_count, 0) AS actual_winners_count
    FROM draw_batches b
    LEFT JOIN hierarchy_users hu ON b.created_by_admin_id = hu.id
    LEFT JOIN draw_batch_proofs dbp ON dbp.batch_id = b.batch_id
    LEFT JOIN (
      SELECT 
        batch_id,
        SUM(prize_count) AS actual_winners_count,
        GROUP_CONCAT(CONCAT(p_name, ' (x', prize_count, ')') ORDER BY min_tier ASC, prize_count DESC SEPARATOR ', ') AS prize_summary
      FROM (
        SELECT 
          w_all.batch_id,
          p.name AS p_name,
          MIN(p.tier) AS min_tier,
          COUNT(*) AS prize_count
        FROM (
          SELECT batch_id, prize_id FROM winners
          UNION ALL
          SELECT batch_id, prize_id FROM winners_reverted
        ) w_all
        JOIN prizes p ON w_all.prize_id = p.id
        GROUP BY w_all.batch_id, p.id, p.name
      ) sub
      GROUP BY batch_id
    ) ps ON ps.batch_id = b.batch_id
    WHERE 1=1
  `;
  const queryParams: any[] = [];
  if (zsmId) {
    sql += ' AND b.zsm_id = ?';
    queryParams.push(zsmId);
  }
  if (drawLevel) {
    sql += ' AND b.draw_level = ?';
    queryParams.push(drawLevel);
  }
  if (status && status !== 'ALL') {
    sql += ' AND b.status = ?';
    queryParams.push(status);
  }
  if (search && search.trim()) {
    sql += ' AND (b.scope_name LIKE ? OR b.batch_id LIKE ?)';
    const term = `%${search.trim()}%`;
    queryParams.push(term, term);
  }
  sql += ' ORDER BY b.completed_at DESC, b.created_at DESC, b.id DESC LIMIT ?';
  queryParams.push(Number(limit));

  const [rows] = await pool.query<RowDataPacket[]>(sql, queryParams);

  let foundFirstCompleted = false;
  return (rows || []).map((r: any) => {
    let isLatest = false;
    if (r.status === 'COMPLETED' && !foundFirstCompleted) {
      isLatest = true;
      foundFirstCompleted = true;
    }
    return {
      ...r,
      is_latest: isLatest,
      rule_snapshot: typeof r.rule_snapshot === 'string' ? JSON.parse(r.rule_snapshot) : r.rule_snapshot
    };
  });
}

/**
 * Retrieves prizes for a specific scope or draw level, enriched with images,
 * total/drawn quantities, and reveal ordering from the database.
 * If scopeId is provided:
 * - Checks whether draw is already completed.
 * - Resolves the exact applicable condition based on customer-assigned coupons.
 * - If not eligible or completed, returns is_eligible: false, exact lock_reason, and prizes: [].
 * - If eligible, returns is_eligible: true and ONLY the prizes to be distributed for this condition.
 * If scopeId is omitted (general catalog view):
 * - Returns all configured tier rules and the catalog.
 */
/**
 * The one-win-per-customer rule as constant lists, loaded ONCE per call: the winners' customer ids,
 * coupon ids and every excluded loan (EXCLUDED_WINNER_LOANS_SQL). Used instead of the per-row
 * NOT IN (<subquery>) (a DEPENDENT SUBQUERY: the excluded-loan union was rebuilt for every row).
 * MySQL still does every comparison and DISTINCT (same collation), so results are identical.
 */
async function loadPreviousWinnerLists(pool: Pool): Promise<{ customerIds: number[]; couponIds: string[]; loans: string[] }> {
  const [[customers], [coupons], [loans], reserved]: any = await Promise.all([
    pool.query('SELECT DISTINCT customer_id FROM winners WHERE customer_id IS NOT NULL'),
    pool.query('SELECT DISTINCT coupon_id FROM winners WHERE coupon_id IS NOT NULL'),
    pool.query(`SELECT DISTINCT l.loan FROM (${EXCLUDED_WINNER_LOANS_SQL.replace('SELECT UPPER(ex_l.loan)', 'SELECT UPPER(ex_l.loan) AS loan')}) l`),
    loadActiveReservedSets(pool),
  ]);
  const customerIdSet = new Set<number>((customers || []).map((r: any) => Number(r.customer_id)));
  const couponIdSet = new Set<string>((coupons || []).map((r: any) => String(r.coupon_id)));
  const loanSet = new Set<string>((loans || []).map((r: any) => String(r.loan)));
  for (const cid of reserved.customerIds) customerIdSet.add(cid);
  for (const cpn of reserved.couponIds) couponIdSet.add(cpn);
  for (const ln of reserved.loanNumbers) loanSet.add(ln);
  return {
    customerIds: Array.from(customerIdSet),
    couponIds: Array.from(couponIdSet),
    loans: Array.from(loanSet),
  };
}

/** notPreviousWinnerSql() with constant lists (an empty list is "NOT IN (empty)" = TRUE, as before). */
function notPreviousWinnerListSql(lists: { customerIds: number[]; couponIds: string[]; loans: string[] }): { sql: string; params: any[] } {
  const parts: string[] = [];
  const params: any[] = [];
  const notIn = (expr: string, values: any[]) => {
    if (values.length === 0) { parts.push('TRUE'); return; }
    parts.push(`${expr} NOT IN (?)`);
    params.push(values);
  };
  notIn('c.id', lists.customerIds);
  notIn('cc.coupon_id', lists.couponIds);
  notIn(`UPPER(COALESCE(NULLIF(TRIM(c.loan_number), ''), ''))`, lists.loans);
  notIn(`UPPER(COALESCE(NULLIF(TRIM(cc.loan_number), ''), ''))`, lists.loans);
  return { sql: `(${parts.join(' AND ')})`, params };
}

/**
 * Counts of one draw scope for getScopePrizes(): the same SQL as before, with the previous-winner
 * rule as constant lists (loaded once) instead of per-row subqueries.
 *  - eligible_unique_customers: distinct loans of non-previous-winner rows
 *  - previously_excluded_loans: distinct loans of previous-winner rows (Diamond)
 *  - previously_excluded_customers: distinct customers of previous-winner rows (Silver)
 */
async function countScopeForPrizes(
  pool: Pool,
  scopeCond: { joinSql: string; whereSql: string; params: any[] }
): Promise<{
  issued_coupons: number;
  total_retailer_coupons: number;
  eligible_unique_customers: number;
  previously_excluded_loans: number;
  previously_excluded_customers: number;
}> {
  const notPrev = notPreviousWinnerListSql(await loadPreviousWinnerLists(pool));
  const loanExpr = loanKeySql('cc', 'c');
  const [[counts]]: any = await pool.query(
    `SELECT
       COUNT(DISTINCT CASE WHEN c.id IS NOT NULL THEN cc.coupon_id ELSE NULL END) AS issued_coupons,
       COUNT(DISTINCT cou.id) AS total_retailer_coupons,
       COUNT(DISTINCT CASE
         WHEN c.id IS NOT NULL AND ${loanExpr} IS NOT NULL AND ${notPrev.sql}
         THEN ${loanExpr} ELSE NULL
       END) AS eligible_unique_customers,
       COUNT(DISTINCT CASE
         WHEN c.id IS NOT NULL AND ${loanExpr} IS NOT NULL AND (NOT ${notPrev.sql})
         THEN ${loanExpr} ELSE NULL
       END) AS previously_excluded_loans,
       COUNT(DISTINCT CASE
         WHEN c.id IS NOT NULL AND (NOT ${notPrev.sql})
         THEN c.id ELSE NULL
       END) AS previously_excluded_customers
     FROM coupons cou
     JOIN retailers r ON cou.retailer_id = r.id
     ${scopeCond.joinSql}
     LEFT JOIN customer_coupons cc ON cc.coupon_id = cou.id
     LEFT JOIN customers c ON cc.customer_id = c.id AND c.is_disqualified = FALSE
     WHERE ${scopeCond.whereSql}`,
    [...notPrev.params, ...notPrev.params, ...notPrev.params, ...scopeCond.params]
  );
  return {
    issued_coupons: Number(counts?.issued_coupons || 0),
    total_retailer_coupons: Number(counts?.total_retailer_coupons || 0),
    eligible_unique_customers: Number(counts?.eligible_unique_customers || 0),
    previously_excluded_loans: Number(counts?.previously_excluded_loans || 0),
    previously_excluded_customers: Number(counts?.previously_excluded_customers || 0),
  };
}

export async function getScopePrizes(
  pool: Pool,
  drawLevel: DrawLevel,
  zsmId: number,
  scopeId: number | null = null,
  subDrawRaw: string | null = null
): Promise<any> {
  const result = await getScopePrizesBase(pool, drawLevel, zsmId, scopeId, subDrawRaw);
  if (!scopeId || !Array.isArray(result?.prizes) || result.prizes.length === 0) return result;
  // Resume of an interrupted batch: its own units are back in the stock shown (never counted twice)
  const held = await loadInProgressBatchPrizeUnits(
    pool, drawLevel, drawLevel === 'BSM' ? null : zsmId, Number(scopeId), normalizeSubDraw(drawLevel, subDrawRaw)
  );
  if (!held.batchId) return result;
  return {
    ...result,
    resume_batch_id: held.batchId,
    prizes: result.prizes.map((p: any) => {
      const back = held.units.get(Number(p.prize_id ?? p.id)) || 0;
      if (!back) return p;
      return {
        ...p,
        available_quantity: Number(p.available_quantity || 0) + back,
        remaining_quantity: Number(p.remaining_quantity || 0) + back
      };
    })
  };
}

async function getScopePrizesBase(
  pool: Pool,
  drawLevel: DrawLevel,
  zsmId: number,
  scopeId: number | null = null,
  subDrawRaw: string | null = null
): Promise<any> {
  // Resolve authoritative ZSM from location if BSM scope provided
  let effectiveZsmId = zsmId;
  if (drawLevel === 'BSM' && scopeId) {
    const [[loc]]: any = await pool.query('SELECT zsm_id FROM locations WHERE id = ?', [scopeId]);
    if (loc && loc.zsm_id) {
      effectiveZsmId = Number(loc.zsm_id);
    }
  }

  // 1. Fetch all prizes metadata for enrichment
  const [allPrizesRows]: any = await pool.query(
    `SELECT id, name, image_url, tier, total_quantity, drawn_quantity, (total_quantity - drawn_quantity) AS remaining_quantity, draw_order
     FROM prizes
     ORDER BY tier ASC, draw_order ASC, id ASC`
  );
  const prizeCatalogMap = new Map<number, any>();
  for (const p of allPrizesRows) {
    prizeCatalogMap.set(p.id, p);
  }

  // 1b. Strict ZSM-specific prize inventory (never fall back to global prizes stock when ZSM is specified)
  if (effectiveZsmId) {
    try {
      const [zsmInvRows]: any = await pool.query(
        `SELECT prize_id, allocated_quantity, drawn_quantity, (allocated_quantity - drawn_quantity) AS remaining_quantity
         FROM zsm_prize_inventory WHERE zsm_id = ?`,
        [effectiveZsmId]
      );
      const zsmInvMap = new Map<number, any>();
      for (const zi of (zsmInvRows || [])) zsmInvMap.set(Number(zi.prize_id), zi);
      for (const [pid, existing] of prizeCatalogMap.entries()) {
        const zi = zsmInvMap.get(pid);
        if (zi) {
          prizeCatalogMap.set(pid, {
            ...existing,
            total_quantity: Number(zi.allocated_quantity || 0),
            drawn_quantity: Number(zi.drawn_quantity || 0),
            remaining_quantity: Math.max(0, Number(zi.remaining_quantity || 0)),
            missing_allocation: false,
          });
        } else {
          prizeCatalogMap.set(pid, {
            ...existing,
            total_quantity: 0,
            drawn_quantity: 0,
            remaining_quantity: 0,
            missing_allocation: true,
          });
        }
      }
    } catch (e: any) {
      // Fail closed: never show the global prizes stock as if it were this Diamond's own stock.
      console.error(`[getScopePrizes] zsm_prize_inventory read failed for ZSM ${effectiveZsmId}: ${e?.message || e}`);
      for (const [pid, existing] of prizeCatalogMap.entries()) {
        prizeCatalogMap.set(pid, { ...existing, total_quantity: 0, drawn_quantity: 0, remaining_quantity: 0, missing_allocation: true });
      }
    }
  }

  const isDiamond1 = await isDiamond1Zsm(pool, effectiveZsmId);
  const rules = await getZsmDrawRules(pool, effectiveZsmId, drawLevel);

  if (drawLevel === 'BSM') {
    if (scopeId) {
      // Look up location name
      const [[loc]]: any = await pool.query(
        'SELECT id, location_name, zsm_id FROM locations WHERE id = ?',
        [scopeId]
      );
      if (!loc) {
        return {
          draw_level: drawLevel,
          zsm_id: effectiveZsmId,
          scope_id: scopeId,
          scope_name: `Location #${scopeId}`,
          issued_coupons: 0,
          customer_assigned_coupons: 0,
          eligible_unique_customers: 0,
          is_eligible: false,
          is_locked: true,
          is_completed: false,
          lock_reason: `Location #${scopeId} not found in database.`,
          applicable_condition: 'Not Found',
          condition_name: 'Not Found',
          total_gifts: 0,
          prizes: []
        };
      }
      const scopeName = loc.location_name;

      // Check if draw is already completed for this location
      const [completedBatches]: any = await pool.query(
        `SELECT batch_id, total_winners_count, status, completed_at, created_at
         FROM draw_batches
         WHERE zsm_id = ? AND draw_level = 'BSM' AND scope_id = ? AND status = 'COMPLETED'
         ORDER BY created_at DESC LIMIT 1`,
        [effectiveZsmId, scopeId]
      );
      const completedBatch = completedBatches?.[0] || null;
      const isCompleted = Boolean(completedBatch);

      // Calculate customer-assigned coupons and eligible customers using unified scoping
      const scopeCond = buildScopeCondition('BSM', scopeId, effectiveZsmId);
      const scopeCounts = await countScopeForPrizes(pool, scopeCond);
      const counts = {
        issued_coupons: scopeCounts.issued_coupons,
        customer_assigned_coupons: scopeCounts.issued_coupons,
        total_retailer_coupons: scopeCounts.total_retailer_coupons,
        eligible_unique_customers: scopeCounts.eligible_unique_customers,
        previously_excluded_winners: scopeCounts.previously_excluded_customers
      };

      const issuedCoupons = Number(counts?.issued_coupons || 0);
      const eligibleUniqueCustomers = Number(counts?.eligible_unique_customers || 0);
      const minRequired = rules[0]?.min_coupons || 250;

      // Resolve rule based on customer-assigned coupons
      const resolved = await resolveApplicableRule(pool, effectiveZsmId, 'BSM', issuedCoupons, rules);
      const applicableRule = resolved.rule;

      let isEligible = resolved.isEligible && !isCompleted;
      let lockReason: string | null = null;
      let applicableCondition = applicableRule?.condition_name || 'Below Minimum Threshold';

      if (isCompleted) {
        isEligible = false;
        const completedDate = new Date(completedBatch.completed_at || completedBatch.created_at).toLocaleDateString('en-IN');
        lockReason = `Draw already completed on ${completedDate} (Batch: ${completedBatch.batch_id} with ${completedBatch.total_winners_count} winners).`;
        applicableCondition = 'Draw Completed';
      } else if (!resolved.isEligible) {
        isEligible = false;
        lockReason = `Location has ${issuedCoupons.toLocaleString('en-IN')} customer-assigned coupon${issuedCoupons === 1 ? '' : 's'}. Minimum ${minRequired.toLocaleString('en-IN')} required to unlock draw eligibility.`;
        applicableCondition = `Below Threshold (< ${minRequired.toLocaleString('en-IN')} Coupons)`;
      } else if (eligibleUniqueCustomers === 0) {
        isEligible = false;
        lockReason = 'No eligible customer participants available for this draw (all previous winners or unassigned coupons).';
        applicableCondition = 'No Eligible Customers';
      }

      // When eligible, show ONLY the prizes and quantities for the applicable condition
      let totalGifts = isEligible && applicableRule ? (applicableRule.total_gifts || 0) : 0;
      if (isDiamond1) {
        totalGifts = Math.min(totalGifts, 141);
      }
      const rawPrizes = (isEligible && applicableRule && Array.isArray(applicableRule.gift_breakdown))
        ? applicableRule.gift_breakdown.map((g: any, idx: number) => {
            const cat = prizeCatalogMap.get(g.prize_id);
            return {
              prize_id: g.prize_id,
              name: g.name || cat?.name || 'Prize',
              image_url: cat?.image_url || null,
              tier: typeof g.tier === 'number' ? g.tier : (cat?.tier || 3),
              quantity: g.quantity,
              available_quantity: Number(cat?.remaining_quantity || 0),
              remaining_quantity: Number(cat?.remaining_quantity || 0),
              total_quantity: Number(cat?.total_quantity || 0),
              missing_allocation: Boolean(cat?.missing_allocation),
              draw_order: g.draw_order || cat?.draw_order || idx + 1
            };
          })
        : [];

      // Defensively cap prizes total quantity to 141 for Diamond1
      let prizes = rawPrizes;
      if (isDiamond1 && rawPrizes.length > 0) {
        let running = 0;
        const capped = [];
        for (const p of rawPrizes) {
          const qty = Number(p.quantity || 0);
          if (running + qty <= 141) {
            capped.push(p);
            running += qty;
          } else if (running < 141) {
            capped.push({ ...p, quantity: 141 - running });
            running = 141;
          }
        }
        prizes = capped;
      }

      return {
        draw_level: drawLevel,
        zsm_id: effectiveZsmId,
        scope_id: scopeId,
        scope_name: scopeName,
        issued_coupons: issuedCoupons,
        customer_assigned_coupons: issuedCoupons,
        eligible_unique_customers: eligibleUniqueCustomers,
        total_retailer_coupons: Number(counts?.total_retailer_coupons || 0),
        is_eligible: isEligible,
        is_locked: !isEligible,
        is_completed: isCompleted,
        lock_reason: lockReason,
        applicable_condition: applicableCondition,
        condition_name: applicableCondition,
        total_gifts: totalGifts,
        prizes
      };
    }

    // General catalog view when no specific scopeId is passed
    const allTierRules = rules.map((r: any) => {
      let breakdown = (r.gift_breakdown || []).map((g: any, idx: number) => {
        const cat = prizeCatalogMap.get(g.prize_id);
        return {
          prize_id: g.prize_id,
          name: g.name || cat?.name || 'Prize',
          image_url: cat?.image_url || null,
          tier: typeof g.tier === 'number' ? g.tier : (cat?.tier || 3),
          quantity: g.quantity,
          available_quantity: Number(cat?.remaining_quantity || 0),
          remaining_quantity: Number(cat?.remaining_quantity || 0),
          total_quantity: Number(cat?.total_quantity || 0),
          missing_allocation: Boolean(cat?.missing_allocation),
          draw_order: g.draw_order || cat?.draw_order || idx + 1
        };
      });

      let totalGifts = isDiamond1 ? Math.min(r.total_gifts || 0, 141) : (r.total_gifts || 0);

      return {
        rule_id: r.id,
        condition_name: r.condition_name,
        min_coupons: r.min_coupons,
        max_coupons: r.max_coupons,
        total_gifts: totalGifts,
        prizes: breakdown
      };
    });

    return {
      draw_level: drawLevel,
      zsm_id: effectiveZsmId,
      scope_id: null,
      scope_name: isDiamond1 ? `${levelLabel('ZSM')}1 Locations (Catalog)` : `${levelLabel('ZSM')} Locations (Catalog)`,
      issued_coupons: 0,
      customer_assigned_coupons: 0,
      eligible_unique_customers: 0,
      is_eligible: true,
      is_locked: false,
      is_completed: false,
      lock_reason: null,
      applicable_condition: rules[0]?.condition_name || `${levelLabel('BSM')} Lucky Draw Rules`,
      condition_name: rules[0]?.condition_name || `${levelLabel('BSM')} Lucky Draw Rules`,
      total_gifts: isDiamond1 ? Math.min(rules[0]?.total_gifts || 25, 141) : (rules[0]?.total_gifts || 25),
      prizes: allTierRules[0]?.prizes || [],
      all_tier_rules: allTierRules,
      all_rules: allTierRules
    };
  }

  // ASM Level: Honda Activa (Prize 70)
  if (drawLevel === 'ASM') {
    let scopeName = `${levelLabel('ASM')} Draw`;
    let issuedCoupons = 0;
    let eligibleUniqueCustomers = 0;
    let isCompleted = false;
    let completedBatch: any = null;

    if (scopeId) {
      const effectiveZsmId = await resolveEffectiveZsmId(pool, 'ASM', zsmId, scopeId);
      const [[asmUser]]: any = await pool.query(
        'SELECT name, full_name FROM hierarchy_users WHERE id = ?',
        [scopeId]
      );
      scopeName = asmUser ? `${asmUser.name} (${asmUser.full_name || levelLabel('ASM')})` : `${levelLabel('ASM')} #${scopeId}`;

      const [completedBatches]: any = await pool.query(
        `SELECT batch_id, total_winners_count, status, completed_at, created_at
         FROM draw_batches
         WHERE zsm_id = ? AND draw_level = 'ASM' AND scope_id = ? AND status = 'COMPLETED'
         ORDER BY created_at DESC LIMIT 1`,
        [effectiveZsmId, scopeId]
      );
      completedBatch = completedBatches?.[0] || null;
      isCompleted = Boolean(completedBatch);

      const scopeCond = buildScopeCondition('ASM', scopeId, effectiveZsmId);
      const counts = await countScopeForPrizes(pool, scopeCond);
      issuedCoupons = Number(counts?.issued_coupons || 0);
      eligibleUniqueCustomers = Number(counts?.eligible_unique_customers || 0);
    }

    const asmRule = rules[0] || null;
    let isEligible = !isCompleted && Boolean(asmRule) && (scopeId ? eligibleUniqueCustomers > 0 : true);
    let lockReason: string | null = null;
    let applicableCondition = asmRule?.condition_name || `${levelLabel('ASM')} Draw (Honda Activa)`;

    if (scopeId) {
      if (isCompleted) {
        isEligible = false;
        const completedDate = new Date(completedBatch.completed_at || completedBatch.created_at).toLocaleDateString('en-IN');
        lockReason = `Draw already completed on ${completedDate} (Batch: ${completedBatch.batch_id} with ${completedBatch.total_winners_count} winners).`;
        applicableCondition = 'Draw Completed';
      } else if (eligibleUniqueCustomers === 0) {
        isEligible = false;
        lockReason = 'No eligible customer participants available for this draw (all previous winners or unassigned coupons).';
        applicableCondition = 'No Eligible Customers';
      }
    } else {
      isEligible = Boolean(asmRule);
      lockReason = null;
      isCompleted = false;
    }

    const cat = prizeCatalogMap.get(70);
    const prizes = (isEligible || !scopeId) && asmRule ? [{
      prize_id: 70,
      name: 'Honda Activa',
      image_url: cat?.image_url || '/uploads/1789409057648-638093279-activa-6g68a6fb7b20bd3.avif',
      tier: 1,
      quantity: 1,
      available_quantity: Number(cat?.remaining_quantity || 0),
      remaining_quantity: Number(cat?.remaining_quantity || 0),
      total_quantity: Number(cat?.total_quantity || 0)
    }] : [];

    return {
      draw_level: drawLevel,
      zsm_id: zsmId,
      scope_id: scopeId,
      scope_name: scopeName,
      issued_coupons: issuedCoupons,
      customer_assigned_coupons: issuedCoupons,
      eligible_unique_customers: eligibleUniqueCustomers,
      is_eligible: isEligible,
      is_locked: !isEligible,
      is_completed: isCompleted,
      lock_reason: lockReason,
      applicable_condition: applicableCondition,
      condition_name: applicableCondition,
      total_gifts: (isEligible || !scopeId) ? 1 : 0,
      prizes
    };
  }

  // RSM Level: Alto Car (Prize 44)
  if (drawLevel === 'RSM') {
    let scopeName = `${levelLabel('RSM')} Draw`;
    let issuedCoupons = 0;
    let eligibleUniqueCustomers = 0;
    let isCompleted = false;
    let completedBatch: any = null;

    if (scopeId) {
      const effectiveZsmId = await resolveEffectiveZsmId(pool, 'RSM', zsmId, scopeId);
      const [[rsmUser]]: any = await pool.query(
        'SELECT name, full_name FROM hierarchy_users WHERE id = ?',
        [scopeId]
      );
      scopeName = rsmUser ? `${rsmUser.name} (${rsmUser.full_name || levelLabel('RSM')})` : `${levelLabel('RSM')} #${scopeId}`;

      const [completedBatches]: any = await pool.query(
        `SELECT batch_id, total_winners_count, status, completed_at, created_at
         FROM draw_batches
         WHERE zsm_id = ? AND draw_level = 'RSM' AND scope_id = ? AND status = 'COMPLETED'
         ORDER BY created_at DESC LIMIT 1`,
        [effectiveZsmId, scopeId]
      );
      completedBatch = completedBatches?.[0] || null;
      isCompleted = Boolean(completedBatch);

      const scopeCond = buildScopeCondition('RSM', scopeId, effectiveZsmId);
      const counts = await countScopeForPrizes(pool, scopeCond);
      issuedCoupons = Number(counts?.issued_coupons || 0);
      eligibleUniqueCustomers = Number(counts?.eligible_unique_customers || 0);
    }

    const rsmRule = rules[0] || null;
    let isEligible = !isCompleted && Boolean(rsmRule) && (scopeId ? eligibleUniqueCustomers > 0 : true);
    let lockReason: string | null = null;
    let applicableCondition = rsmRule?.condition_name || `${levelLabel('RSM')} Draw (Alto Car)`;

    if (scopeId) {
      if (isCompleted) {
        isEligible = false;
        const completedDate = new Date(completedBatch.completed_at || completedBatch.created_at).toLocaleDateString('en-IN');
        lockReason = `Draw already completed on ${completedDate} (Batch: ${completedBatch.batch_id} with ${completedBatch.total_winners_count} winners).`;
        applicableCondition = 'Draw Completed';
      } else if (eligibleUniqueCustomers === 0) {
        isEligible = false;
        lockReason = 'No eligible customer participants available for this draw (all previous winners or unassigned coupons).';
        applicableCondition = 'No Eligible Customers';
      }
    } else {
      isEligible = Boolean(rsmRule);
      lockReason = null;
      isCompleted = false;
    }

    const cat = prizeCatalogMap.get(44);
    const prizes = (isEligible || !scopeId) && rsmRule ? [{
      prize_id: 44,
      name: 'Alto',
      image_url: cat?.image_url || '/uploads/1786621772407-377139773-alto.png',
      tier: 1,
      quantity: 1,
      available_quantity: Number(cat?.remaining_quantity || 0),
      remaining_quantity: Number(cat?.remaining_quantity || 0),
      total_quantity: Number(cat?.total_quantity || 0)
    }] : [];

    return {
      draw_level: drawLevel,
      zsm_id: zsmId,
      scope_id: scopeId,
      scope_name: scopeName,
      issued_coupons: issuedCoupons,
      customer_assigned_coupons: issuedCoupons,
      eligible_unique_customers: eligibleUniqueCustomers,
      is_eligible: isEligible,
      is_locked: !isEligible,
      is_completed: isCompleted,
      lock_reason: lockReason,
      applicable_condition: applicableCondition,
      condition_name: applicableCondition,
      total_gifts: (isEligible || !scopeId) ? 1 : 0,
      prizes
    };
  }

  // ZSM Level: 117 Prizes in reveal order
  const [[zsmUser]]: any = await pool.query(
    'SELECT name, full_name FROM hierarchy_users WHERE id = ?',
    [zsmId]
  );
  let scopeName = zsmUser ? diamondDisplayName(zsmUser.name, zsmUser.full_name) : levelLabel('ZSM');

  // Diamond split into separate draws (e.g. 116 prizes + Thar): this draw's gifts and batches only
  const zsmSubDraw = normalizeSubDraw('ZSM', subDrawRaw);
  const zsmSubCol = await hasSubDrawColumn(pool);
  const zsmPlans = zsmSubCol && rules[0] ? splitZsmBreakdown(rules[0].gift_breakdown) : [];
  const zsmPlan = zsmPlans.length > 1 ? zsmPlans.find((p) => p.key === zsmSubDraw) || null : null;
  let zsmOrderLock: string | null = null;
  let zsmStates: ReturnType<typeof resolveSubDrawStates> | null = null;
  if (zsmPlan) {
    zsmStates = resolveSubDrawStates(zsmPlans, await loadZsmBatchesWithSubDraw(pool, zsmId));
    zsmOrderLock = separateDrawLockReason(zsmPlan, zsmPlans, await loadDiamondMainProgress(pool));
    scopeName = subDrawScopeName(scopeName, zsmPlan);
  }
  const zsmSubFilter = subDrawWhere(zsmSubCol, 'ZSM', zsmSubDraw);

  const [completedBatches]: any = await pool.query(
    `SELECT batch_id, total_winners_count, status, completed_at, created_at
     FROM draw_batches
     WHERE zsm_id = ? AND draw_level = 'ZSM' AND status = 'COMPLETED'${zsmSubFilter.sql}
     ORDER BY created_at DESC LIMIT 1`,
    [zsmId, ...zsmSubFilter.params]
  );
  const completedBatch = completedBatches?.[0] || (zsmPlan && zsmStates?.get(zsmPlan.key)?.legacy ? zsmStates.get(zsmPlan.key)!.completed : null);
  let isCompleted = Boolean(completedBatch);

  const scopeCond = buildScopeCondition('ZSM', zsmId, zsmId);
  const scopeCounts = await countScopeForPrizes(pool, scopeCond);
  const counts = {
    issued_coupons: scopeCounts.issued_coupons,
    customer_assigned_coupons: scopeCounts.issued_coupons,
    total_retailer_coupons: scopeCounts.total_retailer_coupons,
    eligible_unique_customers: scopeCounts.eligible_unique_customers,
    previously_excluded_winners: scopeCounts.previously_excluded_loans
  };
  const issuedCoupons = Number(counts?.issued_coupons || 0);
  const eligibleUniqueCustomers = Number(counts?.eligible_unique_customers || 0);
  const previouslyExcluded = Number(counts?.previously_excluded_winners || 0);

  const zsmRule = rules[0] || null;
  const zsmGifts: any[] = zsmPlan ? zsmPlan.gifts : (zsmRule?.gift_breakdown || []);
  let isEligible = !isCompleted && Boolean(zsmRule);
  let lockReason: string | null = null;
  let applicableCondition = zsmPlan ? scopeName : (zsmRule?.condition_name || `${levelLabel('ZSM')} Draw (117 Prizes)`);

  if (scopeId) {
    if (isCompleted) {
      isEligible = false;
      const completedDate = new Date(completedBatch.completed_at || completedBatch.created_at).toLocaleDateString('en-IN');
      lockReason = `Draw already completed on ${completedDate} (Batch: ${completedBatch.batch_id} with ${completedBatch.total_winners_count} winners).`;
      applicableCondition = 'Draw Completed';
    } else if (zsmOrderLock) {
      isEligible = false;
      lockReason = zsmOrderLock;
      applicableCondition = 'Locked';
    } else if (eligibleUniqueCustomers === 0) {
      isEligible = false;
      lockReason = 'No eligible customer participants available for this draw (all previous winners or unassigned coupons).';
      applicableCondition = 'No Eligible Customers';
    }
  } else {
    isEligible = Boolean(zsmRule);
    lockReason = null;
    isCompleted = false;
  }

  const prizes = (isEligible || !scopeId) ? zsmGifts.map((g: any, idx: number) => {
    const cat = prizeCatalogMap.get(g.prize_id);
    return {
      prize_id: g.prize_id,
      name: g.name || cat?.name || 'Prize',
      image_url: cat?.image_url || null,
      tier: typeof g.tier === 'number' ? g.tier : (cat?.tier || 2),
      quantity: g.quantity,
      available_quantity: Number(cat?.remaining_quantity || 0),
      remaining_quantity: Number(cat?.remaining_quantity || 0),
      total_quantity: Number(cat?.total_quantity || 0),
      reveal_order: idx + 1
    };
  }) : [];

  return {
    draw_level: drawLevel,
    zsm_id: zsmId,
    scope_id: scopeId || null,
    scope_name: scopeId || zsmPlan ? scopeName : `${levelLabel('ZSM')} Draw (117 Grand Prizes)`,
    sub_draw: zsmPlan ? zsmPlan.key : MAIN_SUB_DRAW,
    issued_coupons: issuedCoupons,
    customer_assigned_coupons: issuedCoupons,
    total_retailer_coupons: Number(counts?.total_retailer_coupons || 0),
    eligible_unique_customers: eligibleUniqueCustomers,
    previously_excluded_winners: previouslyExcluded,
    is_eligible: isEligible,
    is_locked: !isEligible,
    is_completed: isCompleted,
    lock_reason: lockReason,
    applicable_condition: applicableCondition,
    condition_name: applicableCondition,
    total_gifts: (isEligible || !scopeId) ? (zsmPlan ? zsmPlan.total : (zsmRule?.total_gifts || 117)) : 0,
    prizes
  };
}

let revertSchemaReadyPromise: Promise<void> | null = null;

/**
 * Ensures draw_batches supports status='REVERTED' and draw_revert_audit_logs table exists.
 */
export async function ensureDrawRevertSchema(pool: Pool): Promise<void> {
  if (revertSchemaReadyPromise) {
    return revertSchemaReadyPromise;
  }

  revertSchemaReadyPromise = (async () => {
    try {
      const [[colRow]]: any = await pool.query(
        `SELECT COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'draw_batches' AND COLUMN_NAME = 'status'`
      );
      const colType = String(colRow?.COLUMN_TYPE || '').toLowerCase();
      if (colType && !colType.includes("'reverted'")) {
        await pool.query(
          `ALTER TABLE draw_batches MODIFY COLUMN status ENUM('IN_PROGRESS','COMPLETED','FAILED','REVERTED') NOT NULL DEFAULT 'IN_PROGRESS'`
        );
      }
    } catch (err) {
      console.warn('[LuckyDrawService] Could not alter draw_batches.status ENUM:', (err as any)?.message);
    }

    await pool.query(`
      CREATE TABLE IF NOT EXISTS draw_batch_proofs (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        batch_id VARCHAR(100) NOT NULL UNIQUE,
        algorithm_version VARCHAR(64) NOT NULL,
        seed_hex CHAR(64) NOT NULL,
        candidates_hash CHAR(64) NOT NULL,
        candidate_count INT NOT NULL,
        candidates_json LONGTEXT NOT NULL,
        prize_slots_json LONGTEXT NOT NULL,
        winners_hash CHAR(64) NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_proof_candidates_hash (candidates_hash),
        INDEX idx_proof_winners_hash (winners_hash)
      )
    `);

    await pool.query(`
      CREATE TABLE IF NOT EXISTS winners_reverted (
        id BIGINT NOT NULL,
        customer_id INT NOT NULL,
        retailer_id INT NOT NULL,
        coupon_id VARCHAR(50) NOT NULL,
        loan_number VARCHAR(100) NULL,
        prize_id INT NOT NULL,
        announced TINYINT(1) NOT NULL DEFAULT 0,
        won_at TIMESTAMP NULL,
        draw_audit_id INT NULL,
        batch_id VARCHAR(100) NULL,
        reveal_order INT NULL,
        reverted_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        revert_log_id BIGINT NULL,
        INDEX idx_wr_batch (batch_id),
        INDEX idx_wr_coupon (coupon_id),
        INDEX idx_wr_customer (customer_id),
        INDEX idx_wr_revert_log (revert_log_id),
        INDEX idx_wr_reverted_at (reverted_at)
      )
    `);

    try {
      const [cols]: any = await pool.query(
        `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'draw_batches'
           AND COLUMN_NAME IN ('reverted_at', 'reverted_by_admin_id', 'revert_reason')`
      );
      const existing = new Set((cols || []).map((c: any) => String(c.COLUMN_NAME)));
      if (!existing.has('reverted_at')) {
        await pool.query(`ALTER TABLE draw_batches ADD COLUMN reverted_at TIMESTAMP NULL AFTER completed_at`);
      }
      if (!existing.has('reverted_by_admin_id')) {
        await pool.query(`ALTER TABLE draw_batches ADD COLUMN reverted_by_admin_id INT NULL AFTER reverted_at`);
      }
      if (!existing.has('revert_reason')) {
        await pool.query(`ALTER TABLE draw_batches ADD COLUMN revert_reason TEXT NULL AFTER reverted_by_admin_id`);
      }
    } catch (err) {
      console.warn('[LuckyDrawService] Could not ensure draw_batches revert columns:', (err as any)?.message);
    }

    await pool.query(`
      CREATE TABLE IF NOT EXISTS draw_revert_audit_logs (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        batch_id VARCHAR(100) NOT NULL,
        campaign_zsm_id INT NOT NULL DEFAULT 0,
        campaign_name VARCHAR(255) NOT NULL DEFAULT '',
        draw_level VARCHAR(20) NOT NULL,
        scope_id INT NOT NULL DEFAULT 0,
        scope_name VARCHAR(255) NOT NULL DEFAULT '',
        revert_scope ENUM('BATCH','LOCATION','LEVEL') NOT NULL DEFAULT 'BATCH',
        admin_id INT NOT NULL DEFAULT 1,
        admin_name VARCHAR(150) NOT NULL DEFAULT 'Super Admin',
        ip_address VARCHAR(45) NOT NULL DEFAULT '127.0.0.1',
        reason TEXT NULL,
        revert_result ENUM('SUCCESS','FAILED') NOT NULL DEFAULT 'SUCCESS',
        affected_winners_count INT NOT NULL DEFAULT 0,
        affected_allocations_count INT NOT NULL DEFAULT 0,
        affected_winner_ids_json JSON NULL,
        affected_allocation_ids_json JSON NULL,
        archived_winners_json LONGTEXT NULL,
        error_message TEXT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_batch (batch_id),
        INDEX idx_campaign_level (campaign_zsm_id, draw_level),
        INDEX idx_created (created_at)
      )
    `);
  })().catch((err) => {
    revertSchemaReadyPromise = null;
    throw err;
  });

  return revertSchemaReadyPromise;
}

export type RevertDrawBatchResult = {
  success: boolean;
  batch_id: string;
  sub_draw?: string;
  draw_level: DrawLevel;
  scope_id: number;
  scope_name: string;
  reverted_winners_count: number;
  revealed_winners_count: number;
  affected_winner_ids: number[];
  affected_allocation_ids: number[];
  message: string;
};

/**
 * The transactional part of revertDrawBatch: archives the batch's winners to winners_reverted,
 * restores prize stock, writes the audit rows and marks the batch REVERTED, all on the caller's
 * connection inside the caller's transaction (no commit/rollback here). Used by revertDrawBatch
 * (one batch, own transaction) and revertAllFromLevel (many batches, one transaction).
 */
export async function revertDrawBatchOnConnection(
  connection: PoolConnection,
  batchId: string,
  adminUserId: number,
  adminIp: string,
  reason?: string,
  options?: { adminName?: string; revertScope?: 'BATCH' | 'LOCATION' | 'LEVEL' }
): Promise<RevertDrawBatchResult> {

  // Double-check batch exists and is not already reverted inside transaction
  const [[lockedBatch]]: any = await connection.query(
    'SELECT * FROM draw_batches WHERE batch_id = ? FOR UPDATE',
    [batchId]
  );
  if (!lockedBatch) {
    throw new Error(`Draw batch "${batchId}" was not found inside transaction.`);
  }
  if (lockedBatch.status === 'REVERTED') {
    throw new Error(`Draw batch "${batchId}" was already reverted by another transaction.`);
  }

  // Archive full winner records before clearing active winners lock on coupons/customers
  const [winnerSnapshots]: any = await connection.query(
    `SELECT
       w.id, w.customer_id, w.retailer_id, w.coupon_id, w.loan_number, w.prize_id,
       w.announced, w.won_at, w.reveal_order,
       c.name AS customer_name, c.mobile AS customer_mobile,
       p.name AS prize_name, r.shop_name
     FROM winners w
     LEFT JOIN customers c ON w.customer_id = c.id
     LEFT JOIN prizes p ON w.prize_id = p.id
     LEFT JOIN retailers r ON w.retailer_id = r.id
     WHERE w.batch_id = ?
     ORDER BY w.reveal_order ASC, w.id ASC`,
    [batchId]
  );

  // Query prize usage and inventory allocation IDs for restoration
  const [winners]: any = await connection.query(
    `SELECT prize_id, COUNT(*) AS quantity_used
     FROM winners
     WHERE batch_id = ?
     GROUP BY prize_id`,
    [batchId]
  );

  const [[counts]]: any = await connection.query(
    `SELECT COUNT(*) AS total_winners,
            COUNT(CASE WHEN announced = 1 THEN 1 END) AS announced_winners
     FROM winners
     WHERE batch_id = ?`,
    [batchId]
  );
  const totalWinners = Number(counts?.total_winners || 0);
  const announcedWinners = Number(counts?.announced_winners || 0);

  const affectedWinnerIds: number[] = (winnerSnapshots || []).map((w: any) => Number(w.id));
  const affectedAllocationIds: number[] = [];

  // Restore prize quantities in zsm_prize_inventory and prizes table
  for (const w of winners) {
    const qtyUsed = Number(w.quantity_used || 0);
    if (lockedBatch.zsm_id) {
      try {
        const [[zsmInv]]: any = await connection.query(
          `SELECT id FROM zsm_prize_inventory WHERE zsm_id = ? AND prize_id = ?`,
          [lockedBatch.zsm_id, w.prize_id]
        );
        if (zsmInv?.id) affectedAllocationIds.push(Number(zsmInv.id));
        await connection.query(
          `UPDATE zsm_prize_inventory 
           SET drawn_quantity = GREATEST(0, drawn_quantity - ?) 
           WHERE zsm_id = ? AND prize_id = ?`,
          [qtyUsed, lockedBatch.zsm_id, w.prize_id]
        );
      } catch (e) {}
    }
    affectedAllocationIds.push(Number(w.prize_id));
    await connection.query(
      `UPDATE prizes 
       SET drawn_quantity = GREATEST(0, drawn_quantity - ?) 
       WHERE id = ?`,
      [qtyUsed, w.prize_id]
    );
  }

  const uniqueAllocationIds = Array.from(new Set(affectedAllocationIds));

  // Resolve campaign display name for audit log
  const [[zsmUser]]: any = await connection.query(
    `SELECT CONCAT(name, IF(full_name IS NOT NULL AND full_name != '', CONCAT(' (', full_name, ')'), '')) AS campaign_name
     FROM hierarchy_users WHERE id = ?`,
    [lockedBatch.zsm_id]
  );
  const campaignName = zsmUser?.campaign_name || `Campaign #${lockedBatch.zsm_id}`;

  // Write audit trail entry in draw_audits (existing mechanism)
  const auditSource = reason ? `REVERT: ${reason.slice(0, 40)}` : 'ADMIN_REVERT';
  let auditPrizeId = Number(winners[0]?.prize_id || 0);
  if (!auditPrizeId) {
    try {
      const [[fallbackPrize]]: any = await connection.query('SELECT id FROM prizes ORDER BY id ASC LIMIT 1');
      auditPrizeId = Number(fallbackPrize?.id || 0);
    } catch (e) {}
  }
  if (auditPrizeId > 0) {
    try {
      await connection.query(
        `INSERT INTO draw_audits 
         (prize_id, admin_id, ip_address, draw_type, requested_count, actual_count, draw_hash, draw_source, execution_time_ms, reason)
         VALUES (?, ?, ?, 'REVERT_BATCH', ?, ?, ?, ?, 0, ?)`,
        [
          auditPrizeId,
          adminUserId,
          adminIp,
          totalWinners,
          announcedWinners,
          batchId,
          auditSource,
          reason || null
        ]
      );
    } catch (auditErr: any) {
      await connection.query(
        `INSERT INTO draw_audits 
         (prize_id, admin_id, ip_address, draw_type, requested_count, actual_count, draw_hash, draw_source, execution_time_ms)
         VALUES (?, ?, ?, 'REVERT_BATCH', ?, ?, ?, ?, 0)`,
        [
          auditPrizeId,
          adminUserId,
          adminIp,
          totalWinners,
          announcedWinners,
          batchId,
          auditSource
        ]
      );
    }
  }

  // Preserve complete revert audit & archived winner snapshot in draw_revert_audit_logs
  const [auditLogRes]: any = await connection.query(
    `INSERT INTO draw_revert_audit_logs
     (batch_id, campaign_zsm_id, campaign_name, draw_level, scope_id, scope_name, revert_scope, admin_id, admin_name, ip_address, reason, revert_result, affected_winners_count, affected_allocations_count, affected_winner_ids_json, affected_allocation_ids_json, archived_winners_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SUCCESS', ?, ?, ?, ?, ?)`,
    [
      batchId,
      lockedBatch.zsm_id || 0,
      campaignName,
      lockedBatch.draw_level,
      lockedBatch.scope_id || 0,
      lockedBatch.scope_name || '',
      options?.revertScope || 'BATCH',
      adminUserId,
      options?.adminName || `Admin #${adminUserId}`,
      adminIp,
      reason || 'Admin Draw Revert',
      totalWinners,
      uniqueAllocationIds.length,
      JSON.stringify(affectedWinnerIds),
      JSON.stringify(uniqueAllocationIds),
      JSON.stringify(winnerSnapshots || [])
    ]
  );
  const revertLogId = Number(auditLogRes?.insertId || 0) || null;

  // Move winner rows to winners_reverted history table before deleting from active winners
  // (draw_batch_proofs stays intact so historical verification remains possible)
  await connection.query(
    `INSERT INTO winners_reverted
     (id, customer_id, retailer_id, coupon_id, loan_number, prize_id, announced, won_at, draw_audit_id, batch_id, reveal_order, location_id, bsm_id, asm_id, rsm_id, zsm_id, reference_coupon_ids, preassigned_slot_id, is_preassigned, reverted_at, revert_log_id)
     SELECT
       id, customer_id, retailer_id, coupon_id, loan_number, prize_id, announced, won_at, draw_audit_id, batch_id, reveal_order, location_id, bsm_id, asm_id, rsm_id, zsm_id, reference_coupon_ids, preassigned_slot_id, is_preassigned, NOW(), ?
     FROM winners
     WHERE batch_id = ?`,
    [revertLogId, batchId]
  );

  // Restore any AWARDED preassigned slots tied to this batch back to RESERVED (never touching other RESERVED slots)
  const [awardedSlots]: any = await connection.query(
    `SELECT id, prize_key, slot_number, status, loan_number, customer_id, target_scope_id
       FROM preassigned_prize_slots
      WHERE awarded_batch_id = ? FOR UPDATE`,
    [batchId]
  );
  if (awardedSlots && awardedSlots.length > 0) {
    for (const s of awardedSlots) {
      if (s.status === 'AWARDED') {
        await connection.query(
          `UPDATE preassigned_prize_slots
              SET status = 'RESERVED',
                  awarded_batch_id = NULL,
                  awarded_winner_id = NULL,
                  awarded_at = NULL
            WHERE id = ? AND status = 'AWARDED'`,
          [s.id]
        );
        await connection.query(
          `INSERT INTO preassigned_prize_slot_audits
             (slot_id, prize_key, slot_number, action, old_status, new_status,
              old_loan_number, new_loan_number, old_customer_id, new_customer_id,
              old_target_scope_id, new_target_scope_id, batch_id, reason, admin_id)
           VALUES (?, ?, ?, 'REVERT_TO_RESERVED', 'AWARDED', 'RESERVED', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            s.id,
            s.prize_key,
            s.slot_number,
            s.loan_number,
            s.loan_number,
            s.customer_id,
            s.customer_id,
            s.target_scope_id,
            s.target_scope_id,
            batchId,
            reason || 'Draw batch reverted',
            adminUserId || null,
          ]
        );
      }
    }
    invalidateDrawListSnapshot();
  }

  // Restore coupon status cleanly if marked Won, then clear active winner records for this batch
  await connection.query(
    `UPDATE coupons
     SET status = 'Assigned', is_winner = 0
     WHERE id IN (SELECT coupon_id FROM winners WHERE batch_id = ?)
       AND (status = 'Won' OR is_winner = 1)`,
    [batchId]
  );

  await connection.query(
    `DELETE FROM winners WHERE batch_id = ?`,
    [batchId]
  );

  // Mark draw_batches row REVERTED with revert metadata (preserving original batch & proof history)
  await connection.query(
    `UPDATE draw_batches
     SET status = 'REVERTED',
         revealed_winners_count = 0,
         reverted_at = NOW(),
         reverted_by_admin_id = ?,
         revert_reason = ?
     WHERE batch_id = ?`,
    [adminUserId, reason || 'Admin Draw Revert', batchId]
  );

  return {
    success: true,
    batch_id: batchId,
    draw_level: lockedBatch.draw_level,
    scope_id: lockedBatch.scope_id,
    scope_name: lockedBatch.scope_name,
    reverted_winners_count: totalWinners,
    revealed_winners_count: announcedWinners,
    affected_winner_ids: affectedWinnerIds,
    affected_allocation_ids: uniqueAllocationIds,
    message: `Draw batch ${batchId} for ${lockedBatch.scope_name} reverted safely. ${totalWinners} winner records archived & cleared for re-draw, prize inventory restored, and status marked REVERTED.`
  };
}

/**
 * Safely reverts a draw batch:
 * 1. Acquires application lock to prevent concurrent draw or revert operations.
 * 2. Checks batch exists in draw_batches and has status IN_PROGRESS or COMPLETED.
 * 3. Archives complete winner records and allocation IDs into draw_revert_audit_logs.
 * 4. Restores drawn_quantity in zsm_prize_inventory and prizes tables.
 * 5. Logs an audit trail in draw_audits and draw_revert_audit_logs.
 * 6. Clears active winner rows for this batch (re-enabling coupons/customers for re-draw)
 *    and marks draw_batches.status = 'REVERTED' (preserving batch history).
 * 7. Releases lock.
 */
export async function revertDrawBatch(
  pool: Pool,
  batchId: string,
  adminUserId: number,
  adminIp: string = '127.0.0.1',
  reason?: string,
  options?: { adminName?: string; revertScope?: 'BATCH' | 'LOCATION' | 'LEVEL' }
): Promise<RevertDrawBatchResult> {
  await ensureDrawRevertSchema(pool);

  // 1. Find the batch first to get draw_level and scope_id for locking
  const [[batch]]: any = await pool.query(
    `SELECT * FROM draw_batches WHERE batch_id = ?`,
    [batchId]
  );

  if (!batch) {
    throw new Error(`Draw batch "${batchId}" not found or does not exist.`);
  }

  if (batch.status === 'REVERTED') {
    throw new Error(`Draw batch "${batchId}" was already reverted.`);
  }

  if (batch.status === 'FAILED') {
    throw new Error(`Draw batch "${batchId}" has status FAILED and cannot be reverted.`);
  }

  // 1b. Diamond draws of the same Diamond (116 prizes / Thar, drawn in either order): the one drawn
  //     later must be reverted first
  const batchSubDraw = normalizeSubDraw(batch.draw_level, batch.sub_draw);
  if (batch.draw_level === 'ZSM' && (await hasSubDrawColumn(pool))) {
    const [laterDraws]: any = await pool.query(
      `SELECT batch_id, scope_name FROM draw_batches
        WHERE zsm_id = ? AND draw_level = 'ZSM' AND sub_draw <> ? AND status IN ('IN_PROGRESS', 'COMPLETED')
          AND batch_id <> ? AND (created_at > ? OR (created_at = ? AND id > ?))
        ORDER BY created_at DESC LIMIT 1`,
      [batch.zsm_id, batchSubDraw, batch.batch_id, batch.created_at, batch.created_at, batch.id]
    );
    if (laterDraws?.[0]) {
      throw new Error(
        `Revert "${laterDraws[0].scope_name || laterDraws[0].batch_id}" (batch ${laterDraws[0].batch_id}) first: it was drawn after this ${levelLabel('ZSM')} draw.`
      );
    }
  }

  // 2. Acquire application lock on draw level and scope (same key as the draw itself)
  const lockKey = batchSubDraw === MAIN_SUB_DRAW
    ? `dhanlakshmi_draw_batch_${batch.draw_level}_${batch.scope_id}`
    : `dhanlakshmi_draw_batch_${batch.draw_level}_${batch.scope_id}_${batchSubDraw}`;
  const lockConn = await pool.getConnection();
  let lockAcquired = false;

  try {
    const [[lockResult]]: any = await lockConn.query(
      'SELECT GET_LOCK(?, 15) AS acquired',
      [lockKey]
    );
    lockAcquired = Boolean(lockResult?.acquired);
    if (!lockAcquired) {
      throw new Error(`Could not acquire lock for batch "${batchId}". Another draw operation is in progress.`);
    }

    // 3. Begin transaction
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const result = await revertDrawBatchOnConnection(connection, batchId, adminUserId, adminIp, reason, options);
      await connection.commit();
      return result;

    } catch (err) {
      await connection.rollback();
      throw err;
    } finally {
      connection.release();
    }
  } finally {
    if (lockAcquired) {
      await lockConn.query('SELECT RELEASE_LOCK(?)', [lockKey]).catch(() => {});
    }
    lockConn.release();
  }
}

/**
 * Retrieves paid, eligible retailers under a given scope to allow selecting
 * a specific retailer for test coupon assignment.
 */
export async function getScopeRetailers(
  pool: Pool,
  drawLevel: DrawLevel,
  scopeId: number,
  zsmId?: number
): Promise<{ id: number; shop_name: string; owner_name: string; contact_no: string; unassigned_coupons: number; total_coupons: number }[]> {
  const effectiveZsmId = await resolveEffectiveZsmId(pool, drawLevel, zsmId, scopeId);
  const scopeCond = buildScopeCondition(drawLevel, scopeId, effectiveZsmId);
  const [rows]: any = await pool.query(
    `SELECT 
       r.id, 
       r.shop_name, 
       r.owner_name,
       r.contact_no,
       COUNT(DISTINCT cou.id) AS total_coupons,
       COUNT(DISTINCT cou.id) - COUNT(DISTINCT cc.coupon_id) AS unassigned_coupons
     FROM retailers r
     ${scopeCond.joinSql}
     LEFT JOIN coupons cou ON cou.retailer_id = r.id
     LEFT JOIN customer_coupons cc ON cc.coupon_id = cou.id
     WHERE ${scopeCond.whereSql}
     GROUP BY r.id, r.shop_name, r.owner_name, r.contact_no
     ORDER BY unassigned_coupons DESC, r.shop_name ASC
     LIMIT 50`,
    scopeCond.params
  );
  return (rows || []).map((r: any) => ({
    id: r.id,
    shop_name: r.shop_name,
    owner_name: r.owner_name,
    contact_no: r.contact_no,
    total_coupons: Number(r.total_coupons || 0),
    unassigned_coupons: Math.max(0, Number(r.unassigned_coupons || 0))
  }));
}

/**
 * Issues test coupons assigned to customers for local sandbox testing.
 * Genuinely creates customer and customer_coupons records so draw eligibility
 * evaluates accurately without bypassing real eligibility queries.
 * 
 * Strictly restricted to non-production environments and authorized admins.
 */
export async function issueTestCustomerCoupons(
  pool: Pool,
  params: {
    drawLevel: DrawLevel;
    zsmId: number;
    scopeId: number;
    retailerId?: number;
    couponsCount?: number;
    adminUserId: number;
    adminIp: string;
  }
): Promise<{
  success: boolean;
  assigned_count: number;
  scope_id: number;
  scope_name: string;
  retailer_id: number;
  retailer_name: string;
  previous_coupons: number;
  customer_assigned_coupons: number;
  current_total?: number;
  min_coupons_required: number;
  required_threshold?: number;
  still_required: number;
  still_needed?: number;
  is_eligible: boolean;
  is_now_eligible?: boolean;
  message: string;
}> {
  // 1. Strict production environment protection & database isolation verification
  const isolation = await verifyTestEnvironmentSafety(pool);
  if (!isolation.allowed) {
    throw new Error(isolation.rejectionReason || 'Test coupon issuance is strictly prohibited in production environment.');
  }

  // 2. Validate scope belongs to authorized ZSM hierarchy
  const validation = await validateScopeBelongsToZsm(pool, params.drawLevel, params.zsmId, params.scopeId);
  if (!validation.valid) {
    throw new Error(validation.error || `Scope does not belong to authorized ${levelLabel('ZSM')} hierarchy.`);
  }

  // 3. Find target location and paid retailer
  let targetLocationId = params.scopeId;
  let targetBsmId: number | null = null;
  let targetRetailer: any = null;

  if (params.drawLevel === 'BSM') {
    targetLocationId = params.scopeId;
    if (params.retailerId) {
      const [[ret]]: any = await pool.query(
        `SELECT id, shop_name, owner_name, location_id, bsm_id 
         FROM retailers 
         WHERE id = ? AND location_id = ? AND role = 'Retailer' AND payment_status = 'Paid' AND is_disqualified = FALSE`,
        [params.retailerId, targetLocationId]
      );
      if (!ret) {
        throw new Error(`Retailer #${params.retailerId} is not a valid, paid, non-disqualified retailer in location #${targetLocationId}.`);
      }
      targetRetailer = ret;
      targetBsmId = ret.bsm_id;
    } else {
      // Find top paid retailer in this location with unassigned coupons
      const [[ret]]: any = await pool.query(
        `SELECT r.id, r.shop_name, r.owner_name, r.location_id, r.bsm_id,
                COUNT(cou.id) - COUNT(cc.id) AS unassigned_coupons
         FROM retailers r
         LEFT JOIN coupons cou ON cou.retailer_id = r.id
         LEFT JOIN customer_coupons cc ON cc.coupon_id = cou.id
         WHERE r.location_id = ? AND r.role = 'Retailer' AND r.payment_status = 'Paid' AND r.is_disqualified = FALSE
         GROUP BY r.id, r.shop_name, r.owner_name, r.location_id, r.bsm_id
         ORDER BY unassigned_coupons DESC, r.id ASC
         LIMIT 1`,
        [targetLocationId]
      );
      if (ret) {
        targetRetailer = ret;
        targetBsmId = ret.bsm_id;
      }
    }
  } else {
    // For ASM / RSM / ZSM, find any paid retailer under the scope
    const scopeCond = buildScopeCondition(params.drawLevel, params.scopeId, params.zsmId);
    const [[ret]]: any = await pool.query(
      `SELECT r.id, r.shop_name, r.owner_name, r.location_id, r.bsm_id
       FROM retailers r
       ${scopeCond.joinSql}
       WHERE ${scopeCond.whereSql}
       ORDER BY r.id ASC
       LIMIT 1`,
      scopeCond.params
    );
    if (ret) {
      targetRetailer = ret;
      targetLocationId = ret.location_id;
      targetBsmId = ret.bsm_id;
    }
  }

  // If no retailer exists in this location, create a clean sandbox test retailer
  if (!targetRetailer) {
    const [retRes]: any = await pool.query(
      `INSERT INTO retailers (owner_name, contact_no, shop_name, location_id, role, payment_status, is_disqualified)
       VALUES (?, ?, ?, ?, 'Retailer', 'Paid', FALSE)`,
      [
        'Sandbox Test Retailer',
        `98${Date.now().toString().slice(-8)}`,
        `Test Shop (${validation.scopeName})`,
        targetLocationId
      ]
    );
    targetRetailer = {
      id: retRes.insertId,
      shop_name: `Test Shop (${validation.scopeName})`,
      owner_name: 'Sandbox Test Retailer',
      location_id: targetLocationId,
      bsm_id: targetBsmId
    };
  }

  // 4. Determine required threshold and current customer coupon count
  const rules = await getZsmDrawRules(pool, params.zsmId, params.drawLevel);
  const minRequired = rules[0]?.min_coupons || (params.drawLevel === 'BSM' ? 250 : 1);

  // Check previous customer coupons for this scope
  const scopesBefore = await getDrawScopes(pool, params.drawLevel, params.zsmId);
  const scopeItemBefore = scopesBefore.find(s => s.scope_id === params.scopeId);
  const prevCount = scopeItemBefore ? Number(scopeItemBefore.customer_assigned_coupons || 0) : 0;

  // Calculate target quantity to issue
  const defaultNeeded = Math.max(1, minRequired - prevCount);
  const countToIssue = params.couponsCount && params.couponsCount > 0 ? params.couponsCount : defaultNeeded;

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();

    // 5. Query unassigned sandbox test coupons ONLY (never use genuine DM* production coupons)
    const [availableCoupons]: any = await connection.query(
      `SELECT id FROM coupons 
       WHERE retailer_id = ? 
         AND id LIKE 'CPN-TEST-%'
         AND id NOT IN (SELECT coupon_id FROM customer_coupons)
       LIMIT ? FOR UPDATE`,
      [targetRetailer.id, countToIssue]
    );

    const couponIdsToAssign: string[] = (availableCoupons || []).map((c: any) => c.id);
    const shortage = countToIssue - couponIdsToAssign.length;

    // If retailer has fewer unassigned coupons than needed, generate sandbox test coupons
    if (shortage > 0) {
      const newCoupons: any[] = [];
      const timestamp = Date.now();
      for (let i = 1; i <= shortage; i++) {
        const cpnId = `CPN-TEST-${params.scopeId}-${timestamp}-${String(i).padStart(4, '0')}`;
        newCoupons.push([
          cpnId,
          targetRetailer.id,
          targetLocationId,
          targetBsmId,
          params.zsmId,
          'Active'
        ]);
        couponIdsToAssign.push(cpnId);
      }
      await connection.query(
        `INSERT INTO coupons (id, retailer_id, location_id, bsm_id, zsm_id, status) VALUES ?`,
        [newCoupons]
      );
    }

    // 6. Create test customers and assign customer_coupons
    const timestamp = Date.now();
    const customerInserts: any[] = [];
    const customerCouponInserts: any[] = [];

    // Pre-create customer records
    for (let i = 0; i < countToIssue; i++) {
      const uniqueMobile = `98${String(timestamp).slice(-4)}${String(i + 1).padStart(4, '0')}`;
      const uniqueLoan = `LN-TEST-${params.scopeId}-${timestamp}-${i + 1}`;
      customerInserts.push([
        `Test Customer ${i + 1} (${validation.scopeName})`,
        uniqueMobile,
        false,
        uniqueLoan
      ]);
    }

    await connection.query(
      `INSERT INTO customers (name, mobile, is_disqualified, loan_number) VALUES ?`,
      [customerInserts]
    );

    // Retrieve inserted customer IDs
    const [insertedCustRows]: any = await connection.query(
      `SELECT id, loan_number FROM customers 
       WHERE loan_number LIKE ? 
       ORDER BY id ASC`,
      [`LN-TEST-${params.scopeId}-${timestamp}-%`]
    );

    for (let i = 0; i < countToIssue; i++) {
      const cust = insertedCustRows[i];
      const cpnId = couponIdsToAssign[i];
      customerCouponInserts.push([
        cust.id,
        cpnId,
        targetRetailer.id,
        targetLocationId,
        params.zsmId,
        targetBsmId,
        500.00,
        cust.loan_number
      ]);
    }

    await connection.query(
      `INSERT INTO customer_coupons 
       (customer_id, coupon_id, retailer_id, location_id, zsm_id, bsm_id, amount, loan_number) 
       VALUES ?`,
      [customerCouponInserts]
    );

    // Mark coupons as Assigned
    await connection.query(
      `UPDATE coupons SET status = 'Assigned' WHERE id IN (?)`,
      [couponIdsToAssign]
    );

    await connection.commit();

    // 7. Verify new eligibility & counts
    const scopesAfter = await getDrawScopes(pool, params.drawLevel, params.zsmId);
    const scopeItemAfter = scopesAfter.find(s => s.scope_id === params.scopeId);
    const newCount = scopeItemAfter ? Number(scopeItemAfter.customer_assigned_coupons || 0) : prevCount + countToIssue;
    const stillRequired = Math.max(0, minRequired - newCount);
    const isNowEligible = Boolean(scopeItemAfter && !scopeItemAfter.is_locked && !scopeItemAfter.is_completed);

    return {
      success: true,
      assigned_count: countToIssue,
      scope_id: params.scopeId,
      scope_name: validation.scopeName,
      retailer_id: targetRetailer.id,
      retailer_name: targetRetailer.shop_name,
      previous_coupons: prevCount,
      customer_assigned_coupons: newCount,
      current_total: newCount,
      min_coupons_required: minRequired,
      required_threshold: minRequired,
      still_required: stillRequired,
      still_needed: stillRequired,
      is_eligible: isNowEligible,
      is_now_eligible: isNowEligible,
      message: `Successfully issued ${countToIssue} test coupons to customers for ${validation.scopeName} (${targetRetailer.shop_name}). Customer coupons: ${newCount} / ${minRequired} required (${isNowEligible ? 'Draw Unlocked & Eligible' : stillRequired + ' more needed'}).`
    };

  } catch (err: any) {
    await connection.rollback();
    console.error('[LuckyDrawService] Failed to issue test customer coupons:', err);
    throw err;
  } finally {
    connection.release();
  }
}



