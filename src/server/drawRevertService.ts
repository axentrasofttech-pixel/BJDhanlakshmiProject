import { Pool, PoolConnection } from 'mysql2/promise';
import {
  acquireGlobalDrawLock,
  DrawLevel,
  ensureDrawRevertSchema,
  releaseGlobalDrawLock,
  revertDrawBatch,
  revertDrawBatchOnConnection,
  RevertDrawBatchResult,
} from './luckyDrawService';
import { levelLabel } from '../utils/levelLabels';
import { assertDrawsUnlocked, isDrawsLockedError } from './drawLock';

export type TestClassification = 'VERIFIED_TEST' | 'MIXED_TEST' | 'PRODUCTION';
export type RevertMode = 'BATCH' | 'LOCATION' | 'LEVEL';

const TEST_SCOPE_REGEX = /^(AUTOTEST_|TEST_|SANDBOX|DUMMY)/i;

function isArchivedWinnerTest(w: any): boolean {
  const coupon = String(w?.coupon_id || '');
  const loan = String(w?.loan_number || '');
  const cust = String(w?.customer_name || '');
  const shop = String(w?.shop_name || '');
  return (
    coupon.startsWith('CPN-TEST-') ||
    loan.startsWith('LN-TEST-') ||
    cust.startsWith('Test Customer') ||
    /test|sandbox/i.test(shop)
  );
}

function classifyBatch(params: {
  scopeName: string;
  totalWinners: number;
  testWinners: number;
  testCouponCount: number;
  testCustomerCount: number;
  testRetailerCount: number;
}): {
  classification: TestClassification;
  reason: string;
  canIndividualRevert: boolean;
  canBulkReset: boolean;
} {
  const { scopeName, totalWinners, testWinners, testCouponCount, testCustomerCount, testRetailerCount } = params;
  const scopeIsTest = TEST_SCOPE_REGEX.test(String(scopeName || '').trim());

  if (scopeIsTest || (totalWinners > 0 && testWinners >= totalWinners)) {
    const signals: string[] = [];
    if (scopeIsTest) signals.push(`sandbox/test location name (${scopeName})`);
    if (testCouponCount > 0) signals.push(`${testCouponCount} CPN-TEST/LN-TEST coupons`);
    if (testCustomerCount > 0) signals.push(`${testCustomerCount} Test Customer records`);
    if (testRetailerCount > 0) signals.push(`${testRetailerCount} test/sandbox retailers`);
    return {
      classification: 'VERIFIED_TEST',
      reason: `Verified test draw: ${signals.join(', ') || '100% test markers'}.`,
      canIndividualRevert: true,
      canBulkReset: true
    };
  }

  if (testWinners > 0) {
    return {
      classification: 'MIXED_TEST',
      reason: `Mixed evidence: ${testWinners} of ${totalWinners} winner(s) have test markers; ${totalWinners - testWinners} use genuine records. Excluded from bulk level reset; individual revert requires confirmation.`,
      canIndividualRevert: true,
      canBulkReset: false
    };
  }

  return {
    classification: 'PRODUCTION',
    reason: 'Protected genuine draw: zero test coupons, test customers, test retailers, or sandbox location markers found.',
    canIndividualRevert: false,
    canBulkReset: false
  };
}

function summarizePrizesFromJson(ruleSnapshot: any, archivedWinnersJson?: string | null): { summary: string; count: number; allocationsCount: number } {
  if (archivedWinnersJson) {
    try {
      const archived = JSON.parse(archivedWinnersJson);
      if (Array.isArray(archived) && archived.length > 0) {
        const counts = new Map<string, number>();
        const prizeIds = new Set<number>();
        for (const w of archived) {
          const name = w.prize_name || 'Gift';
          counts.set(name, (counts.get(name) || 0) + 1);
          if (w.prize_id) prizeIds.add(Number(w.prize_id));
        }
        const summary = Array.from(counts.entries())
          .map(([k, v]) => `${k} (x${v})`)
          .join(', ');
        return { summary, count: archived.length, allocationsCount: prizeIds.size || counts.size };
      }
    } catch {
      // Fallback below
    }
  }

  const parsed = typeof ruleSnapshot === 'string' ? (() => { try { return JSON.parse(ruleSnapshot); } catch { return null; } })() : ruleSnapshot;
  if (parsed && Array.isArray(parsed.gift_breakdown) && parsed.gift_breakdown.length > 0) {
    const summary = parsed.gift_breakdown.map((g: any) => `${g.name} (x${g.quantity})`).join(', ');
    return { summary, count: Number(parsed.total_gifts || 0), allocationsCount: parsed.gift_breakdown.length };
  }
  return { summary: '—', count: 0, allocationsCount: 0 };
}

export async function listDrawsForRevert(
  pool: Pool,
  filters: {
    zsmId?: number | null;
    drawLevel?: string;
    location?: string;
    batchId?: string;
    status?: string;
    dateFrom?: string;
    dateTo?: string;
    search?: string;
    limit?: number;
  } = {}
) {
  await ensureDrawRevertSchema(pool);

  let sql = `
    SELECT
      b.*,
      CONCAT(COALESCE(hu.name, CONCAT('${levelLabel('ZSM')} #', b.zsm_id)), IF(hu.full_name IS NOT NULL AND hu.full_name != '', CONCAT(' (', hu.full_name, ')'), '')) AS campaign_name,
      COALESCE(ws.live_winners_count, 0) AS live_winners_count,
      COALESCE(ws.live_allocations_count, 0) AS live_allocations_count,
      ws.live_prize_summary,
      COALESCE(wrs.reverted_winners_count, 0) AS reverted_winners_count,
      COALESCE(wrs.reverted_allocations_count, 0) AS reverted_allocations_count,
      wrs.reverted_prize_summary,
      dbp.algorithm_version,
      dbp.candidates_hash,
      dbp.winners_hash,
      COALESCE(ws.test_winners_count, 0) AS test_winners_count,
      COALESCE(ws.test_coupon_winners, 0) AS test_coupon_winners,
      COALESCE(ws.test_customer_winners, 0) AS test_customer_winners,
      COALESCE(ws.test_retailer_winners, 0) AS test_retailer_winners,
      rl.archived_winners_json,
      rl.affected_allocations_count AS archived_allocations_count,
      rl.affected_winners_count AS archived_winners_count,
      COALESCE(b.reverted_at, rl.created_at) AS reverted_at,
      rl.admin_name AS reverted_by_admin,
      COALESCE(b.revert_reason, rl.reason) AS revert_reason
    FROM draw_batches b
    LEFT JOIN hierarchy_users hu ON b.zsm_id = hu.id
    LEFT JOIN draw_batch_proofs dbp ON dbp.batch_id = b.batch_id
    LEFT JOIN (
      SELECT
        wr.batch_id,
        COUNT(DISTINCT wr.id) AS reverted_winners_count,
        COUNT(DISTINCT wr.prize_id) AS reverted_allocations_count,
        GROUP_CONCAT(DISTINCT p.name ORDER BY p.tier ASC, p.id ASC SEPARATOR ', ') AS reverted_prize_summary
      FROM winners_reverted wr
      JOIN prizes p ON wr.prize_id = p.id
      GROUP BY wr.batch_id
    ) wrs ON wrs.batch_id = b.batch_id
    LEFT JOIN (
      SELECT
        w.batch_id,
        COUNT(DISTINCT w.id) AS live_winners_count,
        COUNT(DISTINCT w.prize_id) AS live_allocations_count,
        GROUP_CONCAT(DISTINCT p.name ORDER BY p.tier ASC, p.id ASC SEPARATOR ', ') AS live_prize_summary,
        COUNT(DISTINCT CASE
          WHEN w.coupon_id LIKE 'CPN-TEST-%'
            OR w.loan_number LIKE 'LN-TEST-%'
            OR c.loan_number LIKE 'LN-TEST-%'
            OR c.name LIKE 'Test Customer%'
            OR r.shop_name LIKE '%Test%'
            OR r.owner_name LIKE '%Sandbox%'
          THEN w.id ELSE NULL END) AS test_winners_count,
        COUNT(DISTINCT CASE WHEN w.coupon_id LIKE 'CPN-TEST-%' OR w.loan_number LIKE 'LN-TEST-%' THEN w.id ELSE NULL END) AS test_coupon_winners,
        COUNT(DISTINCT CASE WHEN c.name LIKE 'Test Customer%' OR c.loan_number LIKE 'LN-TEST-%' THEN w.id ELSE NULL END) AS test_customer_winners,
        COUNT(DISTINCT CASE WHEN r.shop_name LIKE '%Test%' OR r.owner_name LIKE '%Sandbox%' THEN w.id ELSE NULL END) AS test_retailer_winners
      FROM winners w
      JOIN prizes p ON w.prize_id = p.id
      JOIN customers c ON w.customer_id = c.id
      JOIN retailers r ON w.retailer_id = r.id
      GROUP BY w.batch_id
    ) ws ON ws.batch_id = b.batch_id
    LEFT JOIN (
      SELECT r1.*
      FROM draw_revert_audit_logs r1
      INNER JOIN (
        SELECT batch_id, MAX(id) AS max_id
        FROM draw_revert_audit_logs
        WHERE revert_result = 'SUCCESS'
        GROUP BY batch_id
      ) r2 ON r1.id = r2.max_id
    ) rl ON rl.batch_id = b.batch_id
    WHERE 1=1
  `;

  const params: any[] = [];
  if (filters.zsmId) {
    sql += ' AND b.zsm_id = ?';
    params.push(Number(filters.zsmId));
  }
  if (filters.drawLevel && filters.drawLevel !== 'ALL') {
    sql += ' AND b.draw_level = ?';
    params.push(filters.drawLevel);
  }
  if (filters.status && filters.status !== 'ALL') {
    sql += ' AND b.status = ?';
    params.push(filters.status);
  }
  if (filters.location && filters.location !== 'ALL') {
    sql += ' AND b.scope_name = ?';
    params.push(filters.location);
  }
  if (filters.batchId && filters.batchId.trim()) {
    sql += ' AND b.batch_id LIKE ?';
    params.push(`%${filters.batchId.trim()}%`);
  }
  if (filters.dateFrom) {
    sql += ' AND DATE(COALESCE(b.completed_at, b.created_at)) >= ?';
    params.push(filters.dateFrom);
  }
  if (filters.dateTo) {
    sql += ' AND DATE(COALESCE(b.completed_at, b.created_at)) <= ?';
    params.push(filters.dateTo);
  }
  if (filters.search && filters.search.trim()) {
    const term = `%${filters.search.trim()}%`;
    sql += ' AND (b.batch_id LIKE ? OR b.scope_name LIKE ? OR hu.name LIKE ? OR hu.full_name LIKE ?)';
    params.push(term, term, term, term);
  }

  sql += ' ORDER BY COALESCE(b.completed_at, b.created_at) DESC, b.id DESC LIMIT ?';
  params.push(Number(filters.limit || 200));

  const [rows]: any = await pool.query(sql, params);

  const enriched = (rows || []).map((r: any) => {
    const isReverted = String(r.status || '').toUpperCase() === 'REVERTED';
    let archivedList: any[] = [];
    if (r.archived_winners_json) {
      try {
        archivedList = JSON.parse(r.archived_winners_json);
      } catch {
        archivedList = [];
      }
    }

    const totalWinners = isReverted
      ? Number(r.reverted_winners_count || r.archived_winners_count || archivedList.length || r.total_winners_count || 0)
      : Number(r.live_winners_count || r.total_winners_count || 0);

    let testWinners = Number(r.test_winners_count || 0);
    let testCouponCount = Number(r.test_coupon_winners || 0);
    let testCustomerCount = Number(r.test_customer_winners || 0);
    let testRetailerCount = Number(r.test_retailer_winners || 0);

    if (isReverted && archivedList.length > 0) {
      testWinners = archivedList.filter(isArchivedWinnerTest).length;
      testCouponCount = archivedList.filter(
        (w) => String(w?.coupon_id || '').startsWith('CPN-TEST-') || String(w?.loan_number || '').startsWith('LN-TEST-')
      ).length;
      testCustomerCount = archivedList.filter((w) => String(w?.customer_name || '').startsWith('Test Customer')).length;
      testRetailerCount = archivedList.filter((w) => /test|sandbox/i.test(String(w?.shop_name || ''))).length;
    }

    const fallback = summarizePrizesFromJson(r.rule_snapshot, r.archived_winners_json);
    const prizeName = r.live_prize_summary || r.reverted_prize_summary || fallback.summary;
    const allocationsCount = isReverted
      ? Number(r.reverted_allocations_count || r.archived_allocations_count || fallback.allocationsCount || 0)
      : Number(r.live_allocations_count || fallback.allocationsCount || 0);

    const evidence = classifyBatch({
      scopeName: r.scope_name,
      totalWinners,
      testWinners,
      testCouponCount,
      testCustomerCount,
      testRetailerCount
    });

    const canRevert = !isReverted && String(r.status || '').toUpperCase() !== 'FAILED' && evidence.canIndividualRevert;

    return {
      id: r.id,
      batch_id: r.batch_id,
      campaign_zsm_id: r.zsm_id,
      campaign_name: r.campaign_name,
      draw_level: r.draw_level as DrawLevel,
      scope_id: r.scope_id,
      location_name: r.scope_name,
      prize_name: prizeName,
      total_winners_count: totalWinners,
      revealed_winners_count: Number(r.revealed_winners_count || 0),
      allocations_count: allocationsCount,
      draw_date: r.completed_at || r.created_at,
      created_at: r.created_at,
      completed_at: r.completed_at,
      status: r.status,
      reverted_at: r.reverted_at || null,
      reverted_by_admin: r.reverted_by_admin || null,
      revert_reason: r.revert_reason || null,
      test_winners_count: testWinners,
      test_classification: evidence.classification,
      test_evidence_reason: evidence.reason,
      can_revert: canRevert,
      can_bulk_reset: !isReverted && String(r.status || '').toUpperCase() !== 'FAILED' && evidence.canBulkReset
    };
  });

  // Load distinct filter options (campaigns & locations)
  const [campaigns]: any = await pool.query(
    `SELECT id AS zsm_id, CONCAT(name, IF(full_name IS NOT NULL AND full_name != '', CONCAT(' (', full_name, ')'), '')) AS campaign_name
     FROM hierarchy_users WHERE role = 'ZSM' ORDER BY id ASC`
  );
  const [locRows]: any = await pool.query(
    `SELECT DISTINCT draw_level, zsm_id, scope_id, scope_name FROM draw_batches ORDER BY draw_level ASC, scope_name ASC`
  );

  return {
    success: true,
    batches: enriched,
    campaigns: campaigns || [],
    locations: locRows || []
  };
}

/**
 * Generates an accurate dry-run preview before reverting a batch, location, or test level.
 * Strictly separates eligible verified test draws from protected production/mixed draws.
 */
export async function previewRevertOperation(
  pool: Pool,
  params: {
    mode: RevertMode;
    batchId?: string;
    zsmId?: number;
    drawLevel?: DrawLevel;
    scopeId?: number;
    scopeName?: string;
  }
) {
  await ensureDrawRevertSchema(pool);

  const queryFilters: any = {};
  if (params.mode === 'BATCH') {
    queryFilters.batchId = params.batchId;
  } else if (params.mode === 'LOCATION') {
    if (params.zsmId) queryFilters.zsmId = params.zsmId;
    if (params.drawLevel) queryFilters.drawLevel = params.drawLevel;
    if (params.scopeName) queryFilters.location = params.scopeName;
  } else if (params.mode === 'LEVEL') {
    if (params.zsmId) queryFilters.zsmId = params.zsmId;
    if (params.drawLevel) queryFilters.drawLevel = params.drawLevel;
  }

  const { batches } = await listDrawsForRevert(pool, { ...queryFilters, limit: 500 });

  let matched = batches;
  if (params.mode === 'BATCH' && params.batchId) {
    matched = batches.filter((b: any) => b.batch_id === params.batchId);
  } else if (params.mode === 'LOCATION') {
    matched = batches.filter((b: any) =>
      params.scopeId ? Number(b.scope_id) === Number(params.scopeId) : b.location_name === params.scopeName
    );
  }

  const activeCandidates = matched.filter((b: any) => b.status === 'COMPLETED' || b.status === 'IN_PROGRESS');
  const alreadyReverted = matched.filter((b: any) => b.status === 'REVERTED');

  const eligibleBatches = activeCandidates.filter((b: any) =>
    params.mode === 'BATCH' ? b.can_revert : b.can_bulk_reset
  );
  const protectedBatches = activeCandidates.filter((b: any) =>
    params.mode === 'BATCH' ? !b.can_revert : !b.can_bulk_reset
  );

  // Compute exact prize allocation restoration breakdown across eligible batches
  const batchIds = eligibleBatches.map((b: any) => b.batch_id);
  const prizeBreakdownMap = new Map<string, { prize_id: number; prize_name: string; zsm_id: number; quantity_to_restore: number }>();
  let totalAllocationsAffected = 0;

  if (batchIds.length > 0) {
    const [allocRows]: any = await pool.query(
      `SELECT w.prize_id, p.name AS prize_name, b.zsm_id, COUNT(w.id) AS qty
       FROM winners w
       JOIN prizes p ON w.prize_id = p.id
       JOIN draw_batches b ON b.batch_id = w.batch_id
       WHERE w.batch_id IN (?)
       GROUP BY w.prize_id, p.name, b.zsm_id`,
      [batchIds]
    );
    for (const row of allocRows || []) {
      const key = `${row.zsm_id}:${row.prize_id}`;
      const existing = prizeBreakdownMap.get(key) || {
        prize_id: Number(row.prize_id),
        prize_name: row.prize_name,
        zsm_id: Number(row.zsm_id),
        quantity_to_restore: 0
      };
      existing.quantity_to_restore += Number(row.qty || 0);
      prizeBreakdownMap.set(key, existing);
    }
    totalAllocationsAffected = prizeBreakdownMap.size;
  }

  const totalWinnersAffected = eligibleBatches.reduce(
    (sum: number, b: any) => sum + Number(b.total_winners_count || 0),
    0
  );

  return {
    success: true,
    mode: params.mode,
    eligibleBatches,
    protectedBatches,
    alreadyRevertedCount: alreadyReverted.length,
    totalBatchesAffected: eligibleBatches.length,
    totalWinnersAffected,
    totalAllocationsAffected,
    prizeBreakdown: Array.from(prizeBreakdownMap.values())
  };
}

/**
 * Safely executes batch, test-location, or test-level revert after server-side eligibility checks.
 */
export async function executeRevertOperation(
  pool: Pool,
  params: {
    mode: RevertMode;
    batchId?: string;
    zsmId?: number;
    drawLevel?: DrawLevel;
    scopeId?: number;
    scopeName?: string;
    adminId: number;
    adminIp: string;
    reason: string;
  }
) {
  // DRAW LOCK: refuse before anything is written (no FAILED audit row); every batch revert checks again
  await assertDrawsUnlocked(pool);
  await ensureDrawRevertSchema(pool);

  const cleanReason = String(params.reason || '').trim();
  if (cleanReason.length < 3) {
    throw new Error('A valid revert reason (minimum 3 characters) is required for audit compliance.');
  }

  // Resolve real admin identity from admins table
  const [[adminRow]]: any = await pool.query(
    `SELECT id, COALESCE(NULLIF(TRIM(name), ''), username, CONCAT('Admin #', id)) AS display_name
     FROM admins WHERE id = ?`,
    [params.adminId]
  );
  const adminName = adminRow?.display_name || `Admin #${params.adminId}`;

  const preview = await previewRevertOperation(pool, params);
  if (preview.eligibleBatches.length === 0) {
    if (preview.protectedBatches.length > 0) {
      throw new Error(preview.protectedBatches[0].test_evidence_reason || 'Target draw(s) are protected genuine draws and cannot be reverted.');
    }
    throw new Error('No eligible active/completed test draws found to revert for the selected scope.');
  }

  const revertedResults: any[] = [];
  for (const b of preview.eligibleBatches) {
    try {
      const res = await revertDrawBatch(pool, b.batch_id, params.adminId, params.adminIp, cleanReason, {
        adminName,
        revertScope: params.mode
      });
      revertedResults.push(res);
    } catch (err: any) {
      // Locked before the first batch: nothing was reverted and nothing is written
      if (isDrawsLockedError(err) && revertedResults.length === 0) throw err;
      // Record failed attempt in audit log and abort cleanly
      await pool.query(
        `INSERT INTO draw_revert_audit_logs
         (batch_id, campaign_zsm_id, campaign_name, draw_level, scope_id, scope_name, revert_scope, admin_id, admin_name, ip_address, reason, revert_result, error_message)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'FAILED', ?)`,
        [
          b.batch_id,
          b.campaign_zsm_id || 0,
          b.campaign_name || '',
          b.draw_level,
          b.scope_id || 0,
          b.location_name || '',
          params.mode,
          params.adminId,
          adminName,
          params.adminIp,
          cleanReason,
          err?.message || 'Revert execution error'
        ]
      ).catch(() => {});

      const partialMsg =
        revertedResults.length > 0
          ? `Partially reverted ${revertedResults.length} batch(es) before failure on ${b.batch_id}: ${err.message}`
          : err.message;
      const wrapped: any = new Error(partialMsg);
      wrapped.revertedBatches = revertedResults;
      if (isDrawsLockedError(err)) wrapped.code = (err as any).code; // still answered as 423
      throw wrapped;
    }
  }

  return {
    success: true,
    mode: params.mode,
    revertedCount: revertedResults.length,
    totalWinnersReverted: revertedResults.reduce((s, r) => s + Number(r.reverted_winners_count || 0), 0),
    revertedBatches: revertedResults,
    protectedSkippedCount: preview.protectedBatches.length,
    message: `Successfully reverted ${revertedResults.length} test draw batch(es). Original history preserved in audit logs.`
  };
}

/**
 * Returns immutable draw revert audit log history.
 */
export async function listRevertAuditLogs(
  pool: Pool,
  filters: { zsmId?: number | null; drawLevel?: string; limit?: number } = {}
) {
  await ensureDrawRevertSchema(pool);

  let sql = `
    SELECT
      l.id,
      l.batch_id,
      l.campaign_zsm_id,
      l.campaign_name,
      l.draw_level,
      l.scope_id,
      l.scope_name,
      l.revert_scope,
      l.admin_id,
      l.admin_name,
      l.ip_address,
      l.reason,
      l.revert_result,
      l.affected_winners_count,
      l.affected_allocations_count,
      l.affected_winner_ids_json,
      l.affected_allocation_ids_json,
      l.error_message,
      l.created_at
    FROM draw_revert_audit_logs l
    WHERE 1=1
  `;
  const params: any[] = [];
  if (filters.zsmId) {
    sql += ' AND l.campaign_zsm_id = ?';
    params.push(Number(filters.zsmId));
  }
  if (filters.drawLevel && filters.drawLevel !== 'ALL') {
    sql += ' AND l.draw_level = ?';
    params.push(filters.drawLevel);
  }
  sql += ' ORDER BY l.created_at DESC, l.id DESC LIMIT ?';
  params.push(Number(filters.limit || 100));

  const [logs]: any = await pool.query(sql, params);

  const parseArr = (v: any) => {
    if (Array.isArray(v)) return v;
    if (!v) return [];
    try { return JSON.parse(v); } catch { return []; }
  };

  return (logs || []).map((row: any) => ({
    ...row,
    affected_winner_ids: parseArr(row.affected_winner_ids_json),
    affected_allocation_ids: parseArr(row.affected_allocation_ids_json)
  }));
}

// ---------------------------------------------------------------------------------------------
// Campaign-wide level reset (operationType LEVEL_RESET_ALL)
//
// "Revert ALL <LEVEL> draws" reverts every COMPLETED / IN_PROGRESS batch of that level ONLY, across
// all ZSMs (no cascade to other levels: the level order is off, so levels are independent). For Diamond
// that is both draws of every Diamond (the 116-prize draw and the Thar). Already-REVERTED batches are skipped. Each batch goes through revertDrawBatchOnConnection (the same steps as a
// single-batch revert: winners -> winners_reverted, stock restored, per-batch audit rows, status
// REVERTED), all inside ONE transaction while holding the global draw lock, so no draw can save
// winners at the same time and a failure reverts nothing. Testing only: DRAW_BULK_RESET_ENABLED.
// ---------------------------------------------------------------------------------------------

export const LEVEL_RESET_ORDER: DrawLevel[] = ['BSM', 'ASM', 'RSM', 'ZSM'];
export const LEVEL_RESET_MIN_REASON = 10;

export function isBulkResetEnabled(): boolean {
  return String(process.env.DRAW_BULK_RESET_ENABLED || '').trim().toLowerCase() === 'true';
}

/** The levels a "Revert ALL <level>" covers: only that level (no cascade). */
export function levelResetLevels(drawLevel: string): DrawLevel[] {
  const idx = LEVEL_RESET_ORDER.indexOf(String(drawLevel || '').toUpperCase() as DrawLevel);
  if (idx < 0) throw new Error(`Invalid draw level "${drawLevel}" (expected ${levelLabel('BSM')}, ${levelLabel('ASM')}, ${levelLabel('RSM')} or ${levelLabel('ZSM')}).`);
  return [LEVEL_RESET_ORDER[idx]];
}

export function levelResetConfirmPhrase(drawLevel: string): string {
  return `REVERT ALL ${levelLabel(drawLevel, 'upper')}`;
}

/**
 * Test-only options; the HTTP routes never pass them. testOnlyZsmIds restricts the reset to fixture
 * ZSMs; testOnlyFailAfterBatches throws after that many batches (proves the rollback).
 */
export interface LevelResetScopeOptions {
  testOnlyZsmIds?: number[];
  testOnlyFailAfterBatches?: number;
}

interface LevelResetTarget {
  batch_id: string;
  draw_level: DrawLevel;
  zsm_id: number;
  scope_id: number;
  scope_name: string;
  status: string;
}

async function loadLevelResetTargets(
  db: Pool | PoolConnection,
  levels: DrawLevel[],
  opts: LevelResetScopeOptions = {},
  forUpdate = false
): Promise<LevelResetTarget[]> {
  const params: any[] = [levels];
  let zsmFilter = '';
  if (opts.testOnlyZsmIds) {
    if (opts.testOnlyZsmIds.length === 0) return [];
    zsmFilter = ' AND zsm_id IN (?)';
    params.push(opts.testOnlyZsmIds);
  }
  const [rows]: any = await db.query(
    `SELECT batch_id, draw_level, zsm_id, scope_id, scope_name, status
       FROM draw_batches
      WHERE draw_level IN (?) AND status IN ('COMPLETED', 'IN_PROGRESS')${zsmFilter}
      ORDER BY FIELD(draw_level, 'ZSM', 'RSM', 'ASM', 'BSM'), zsm_id, created_at DESC, batch_id${forUpdate ? ' FOR UPDATE' : ''}`,
    params
  );
  return (rows || []).map((r: any) => ({
    batch_id: String(r.batch_id),
    draw_level: r.draw_level,
    zsm_id: Number(r.zsm_id || 0),
    scope_id: Number(r.scope_id || 0),
    scope_name: String(r.scope_name || ''),
    status: String(r.status),
  }));
}

async function loadZsmNames(db: Pool | PoolConnection, zsmIds: number[]): Promise<Map<number, string>> {
  const names = new Map<number, string>();
  if (!zsmIds.length) return names;
  const [rows]: any = await db.query(
    `SELECT id, CONCAT(name, IF(full_name IS NOT NULL AND full_name != '', CONCAT(' (', full_name, ')'), '')) AS label
       FROM hierarchy_users WHERE id IN (?)`,
    [zsmIds]
  );
  for (const r of rows || []) names.set(Number(r.id), String(r.label || `${levelLabel('ZSM')} #${r.id}`));
  return names;
}

/** Batches that each of the 4 buttons would revert (0 => button disabled). */
export async function getLevelResetAvailability(pool: Pool, opts: LevelResetScopeOptions = {}) {
  const targets = await loadLevelResetTargets(pool, LEVEL_RESET_ORDER, opts);
  const perLevel: Record<string, number> = { BSM: 0, ASM: 0, RSM: 0, ZSM: 0 };
  for (const t of targets) perLevel[t.draw_level] = (perLevel[t.draw_level] || 0) + 1;
  // Winners per level (read-only count shown under each button)
  const winnersPerLevel: Record<string, number> = { BSM: 0, ASM: 0, RSM: 0, ZSM: 0 };
  const batchIds = targets.map((t) => t.batch_id);
  if (batchIds.length) {
    const levelByBatch = new Map(targets.map((t) => [String(t.batch_id), String(t.draw_level)]));
    const [wRows]: any = await pool.query(
      'SELECT batch_id, COUNT(*) AS n FROM winners WHERE batch_id IN (?) GROUP BY batch_id',
      [batchIds]
    );
    for (const r of wRows || []) {
      const lvl = levelByBatch.get(String(r.batch_id));
      if (lvl) winnersPerLevel[lvl] = (winnersPerLevel[lvl] || 0) + Number(r.n || 0);
    }
  }
  const buttons = LEVEL_RESET_ORDER.map((level) => {
    const levels = levelResetLevels(level);
    return {
      drawLevel: level,
      levels,
      confirmPhrase: levelResetConfirmPhrase(level),
      batchesToRevert: levels.reduce((sum, l) => sum + (perLevel[l] || 0), 0),
      winnersToRevert: levels.reduce((sum, l) => sum + (winnersPerLevel[l] || 0), 0),
    };
  });
  return { success: true, enabled: isBulkResetEnabled(), activeBatchesByLevel: perLevel, buttons };
}

/** Dry run: batches and winners per level and per ZSM, and the prize stock that will be restored. */
export async function previewLevelResetAll(pool: Pool, drawLevel: string, opts: LevelResetScopeOptions = {}) {
  await ensureDrawRevertSchema(pool);
  const levels = levelResetLevels(drawLevel);
  const targets = await loadLevelResetTargets(pool, levels, opts);
  const batchIds = targets.map((t) => t.batch_id);

  const winnersByBatch = new Map<string, number>();
  const prizeRows: any[] = [];
  if (batchIds.length) {
    const [wRows]: any = await pool.query(
      'SELECT batch_id, COUNT(*) AS n FROM winners WHERE batch_id IN (?) GROUP BY batch_id',
      [batchIds]
    );
    for (const r of wRows || []) winnersByBatch.set(String(r.batch_id), Number(r.n || 0));
    const [pRows]: any = await pool.query(
      `SELECT b.zsm_id, w.prize_id, p.name AS prize_name, COUNT(*) AS qty
         FROM winners w
         JOIN draw_batches b ON b.batch_id = w.batch_id
         JOIN prizes p ON p.id = w.prize_id
        WHERE w.batch_id IN (?)
        GROUP BY b.zsm_id, w.prize_id, p.name
        ORDER BY b.zsm_id, w.prize_id`,
      [batchIds]
    );
    prizeRows.push(...(pRows || []));
  }

  const reParams: any[] = [levels];
  let reZsm = '';
  if (opts.testOnlyZsmIds) { reZsm = ' AND zsm_id IN (?)'; reParams.push(opts.testOnlyZsmIds.length ? opts.testOnlyZsmIds : [-1]); }
  const [[reRow]]: any = await pool.query(
    `SELECT COUNT(*) AS n FROM draw_batches WHERE draw_level IN (?) AND status = 'REVERTED'${reZsm}`,
    reParams
  );

  const zsmIds = Array.from(new Set([...targets.map((t) => t.zsm_id), ...prizeRows.map((r) => Number(r.zsm_id))]));
  const zsmNames = await loadZsmNames(pool, zsmIds);

  const byLevel = levels.map((level) => {
    const lt = targets.filter((t) => t.draw_level === level);
    const byZsm = new Map<number, { zsm_id: number; zsm_name: string; batches: number; winners: number; in_progress: number }>();
    for (const t of lt) {
      const z = byZsm.get(t.zsm_id) || { zsm_id: t.zsm_id, zsm_name: zsmNames.get(t.zsm_id) || `${levelLabel('ZSM')} #${t.zsm_id}`, batches: 0, winners: 0, in_progress: 0 };
      z.batches += 1;
      z.winners += winnersByBatch.get(t.batch_id) || 0;
      if (t.status === 'IN_PROGRESS') z.in_progress += 1;
      byZsm.set(t.zsm_id, z);
    }
    const by_zsm = Array.from(byZsm.values()).sort((a, b) => a.zsm_id - b.zsm_id);
    return {
      level,
      batches: lt.length,
      winners: by_zsm.reduce((s, z) => s + z.winners, 0),
      by_zsm,
    };
  });

  return {
    success: true,
    operationType: 'LEVEL_RESET_ALL' as const,
    drawLevel: levels[0],
    levels,
    confirmPhrase: levelResetConfirmPhrase(levels[0]),
    minReasonLength: LEVEL_RESET_MIN_REASON,
    enabled: isBulkResetEnabled(),
    totalBatches: targets.length,
    totalWinners: targets.reduce((s, t) => s + (winnersByBatch.get(t.batch_id) || 0), 0),
    alreadyRevertedSkipped: Number(reRow?.n || 0),
    byLevel,
    prizeRestore: prizeRows.map((r) => ({
      zsm_id: Number(r.zsm_id),
      zsm_name: zsmNames.get(Number(r.zsm_id)) || `${levelLabel('ZSM')} #${r.zsm_id}`,
      prize_id: Number(r.prize_id),
      prize_name: String(r.prize_name || ''),
      quantity_to_restore: Number(r.qty || 0),
    })),
    batches: targets.map((t) => ({ ...t, winners: winnersByBatch.get(t.batch_id) || 0 })),
  };
}

export async function executeLevelResetAll(
  pool: Pool,
  params: {
    drawLevel: string;
    reason: string;
    confirmPhrase: string;
    adminId: number;
    adminIp: string;
  } & LevelResetScopeOptions
) {
  // DRAW LOCK: refuse before anything else (fresh DB read); checked again inside the transaction
  await assertDrawsUnlocked(pool);
  await ensureDrawRevertSchema(pool);
  const levels = levelResetLevels(params.drawLevel);
  const level = levels[0];
  const reason = String(params.reason || '').trim();
  if (reason.length < LEVEL_RESET_MIN_REASON) {
    throw new Error(`A reason of at least ${LEVEL_RESET_MIN_REASON} characters is required.`);
  }
  const expectedPhrase = levelResetConfirmPhrase(level);
  if (String(params.confirmPhrase || '').trim() !== expectedPhrase) {
    throw new Error(`Confirmation phrase does not match. Type exactly: ${expectedPhrase}`);
  }

  const [[adminRow]]: any = await pool.query(
    `SELECT COALESCE(NULLIF(TRIM(name), ''), username, CONCAT('Admin #', id)) AS display_name FROM admins WHERE id = ?`,
    [params.adminId]
  );
  const adminName = adminRow?.display_name || `Admin #${params.adminId}`;
  const scopeOpts: LevelResetScopeOptions = { testOnlyZsmIds: params.testOnlyZsmIds };

  const conn = await pool.getConnection();
  let lockHeld = false;
  try {
    await acquireGlobalDrawLock(conn);
    lockHeld = true;
    await conn.beginTransaction();
    try {
      // DRAW LOCK (authoritative): after GET_LOCK('dhanlakshmi_draw_global'), inside the transaction
      await assertDrawsUnlocked(conn, { forUpdate: true });
      const targets = await loadLevelResetTargets(conn, levels, scopeOpts, true);
      if (!targets.length) {
        throw new Error(`Nothing to revert: no COMPLETED or IN_PROGRESS ${levels.map((lv) => levelLabel(lv)).join('/')} batches.`);
      }
      const batchReason = `[LEVEL_RESET_ALL ${level}] ${reason}`;
      const results: RevertDrawBatchResult[] = [];
      for (const t of targets) {
        if (params.testOnlyFailAfterBatches !== undefined && results.length >= params.testOnlyFailAfterBatches) {
          throw new Error(`Test-only failure after ${results.length} batch(es).`);
        }
        results.push(await revertDrawBatchOnConnection(conn, t.batch_id, params.adminId, params.adminIp, batchReason, {
          adminName,
          revertScope: 'LEVEL',
        }));
      }

      const counts: Record<string, { batches: number; winners: number; by_zsm: Record<string, { batches: number; winners: number }> }> = {};
      for (const l of levels) counts[l] = { batches: 0, winners: 0, by_zsm: {} };
      targets.forEach((t, i) => {
        const c = counts[t.draw_level];
        const w = Number(results[i].reverted_winners_count || 0);
        c.batches += 1;
        c.winners += w;
        const z = (c.by_zsm[String(t.zsm_id)] ||= { batches: 0, winners: 0 });
        z.batches += 1;
        z.winners += w;
      });
      const totalWinners = results.reduce((s, r) => s + Number(r.reverted_winners_count || 0), 0);
      const allWinnerIds = results.flatMap((r) => r.affected_winner_ids || []);
      const [prizeRows]: any = await conn.query(
        'SELECT DISTINCT prize_id FROM winners_reverted WHERE batch_id IN (?)',
        [targets.map((t) => t.batch_id)]
      );
      const prizeIds = (prizeRows || []).map((r: any) => Number(r.prize_id));
      const levelSummary = levels.map((l) => `${l} ${counts[l].batches} batch(es)/${counts[l].winners} winner(s)`).join(', ');

      // ONE campaign-wide audit entry for the whole operation (the per-batch rows above keep the
      // archived winners, as for any revert).
      await conn.query(
        `INSERT INTO draw_revert_audit_logs
         (batch_id, campaign_zsm_id, campaign_name, draw_level, scope_id, scope_name, revert_scope, admin_id, admin_name, ip_address, reason, revert_result, affected_winners_count, affected_allocations_count, affected_winner_ids_json, affected_allocation_ids_json, archived_winners_json)
         VALUES (?, 0, 'ALL ZSMs (campaign-wide)', ?, 0, ?, 'LEVEL', ?, ?, ?, ?, 'SUCCESS', ?, ?, ?, ?, ?)`,
        [
          `LEVEL_RESET_ALL:${level}:${Date.now()}`,
          levels.join('+'),
          `LEVEL_RESET_ALL ${level}: ${targets.length} batch(es)`,
          params.adminId,
          adminName,
          params.adminIp,
          `[LEVEL_RESET_ALL ${level}] ${reason} | ${levelSummary}`,
          totalWinners,
          prizeIds.length,
          JSON.stringify(allWinnerIds),
          JSON.stringify(prizeIds),
          JSON.stringify({
            operation: 'LEVEL_RESET_ALL',
            level,
            levels,
            counts,
            batch_ids: targets.map((t) => t.batch_id),
          }),
        ]
      );

      await conn.commit();
      return {
        success: true,
        operationType: 'LEVEL_RESET_ALL' as const,
        drawLevel: level,
        levels,
        revertedCount: results.length,
        totalWinnersReverted: totalWinners,
        counts,
        revertedBatches: results,
        message: `Reverted ${results.length} batch(es) and ${totalWinners} winner(s) campaign-wide (${levelSummary}). Prize stock restored.`,
      };
    } catch (err) {
      await conn.rollback().catch(() => {});
      throw err;
    }
  } finally {
    if (lockHeld) await releaseGlobalDrawLock(conn);
    conn.release();
  }
}
