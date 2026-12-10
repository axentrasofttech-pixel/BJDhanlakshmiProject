import crypto from 'crypto';
import { Pool } from 'mysql2/promise';
import jwt from 'jsonwebtoken';
import { JWT_SECRET } from './authMiddleware';
import { levelLabel } from '../utils/levelLabels';
import { diamondDisplayName } from '../utils/diamondName';
import {
  getDrawScopes,
  getUnmappedRetailers,
  executeCompleteDrawBatch,
  getActiveZsms,
  summarizeCampaignLevel,
  campaignLevelLockReason,
  isScopePending,
  assertLevelUnlocked,
  resolveScopeZsmId,
  CampaignLevelProgress,
  DrawLevel
} from './luckyDrawService';
import { loadConflictingLoans } from './drawPool';
import { loadWorkflowScopesFromSnapshot } from './drawListSnapshot';
import { isLevelOrderEnforced } from './drawLevelOrder';

export interface WorkflowOperator {
  id: number;
  role: 'BSM' | 'ASM' | 'RSM' | 'ZSM' | 'ADMIN' | 'draw_operator';
  name: string;
  fullName: string;
  phone: string;
  /** null: the draw operator works campaign-wide across every ZSM (no default ZSM). */
  zsmId: number | null;
  allowedLevels: DrawLevel[];
  assignedLocationIds: number[];
}

// Per-IP rate limiter: 5 attempts per 15 minutes
const AUTH_RATE_LIMIT_MAX = 5;
const AUTH_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const authAttemptTracker = new Map<string, { count: number; resetAt: number }>();

function checkAndConsumeAuthRateLimit(ip: string): { allowed: boolean; retryAfterSeconds?: number } {
  const now = Date.now();
  const key = ip || 'unknown';

  // Periodically prune expired entries
  if (authAttemptTracker.size > 500) {
    for (const [k, v] of authAttemptTracker.entries()) {
      if (now >= v.resetAt) authAttemptTracker.delete(k);
    }
  }

  const existing = authAttemptTracker.get(key);
  if (!existing || now >= existing.resetAt) {
    authAttemptTracker.set(key, { count: 1, resetAt: now + AUTH_RATE_LIMIT_WINDOW_MS });
    return { allowed: true };
  }

  if (existing.count >= AUTH_RATE_LIMIT_MAX) {
    const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }

  existing.count += 1;
  return { allowed: true };
}

/**
 * Authenticates draw access using DRAW_OPERATOR_PASSCODE env var compared via crypto.timingSafeEqual.
 */
export async function authenticateWorkflowOperator(
  _pool: Pool,
  input: { passcode?: string; pin?: string; clientIp?: string }
): Promise<{
  success: boolean;
  statusCode?: number;
  retryAfterSeconds?: number;
  token?: string;
  operator?: WorkflowOperator;
  message?: string;
}> {
  const rateCheck = checkAndConsumeAuthRateLimit(String(input.clientIp || 'unknown'));
  if (!rateCheck.allowed) {
    return {
      success: false,
      statusCode: 429,
      retryAfterSeconds: rateCheck.retryAfterSeconds,
      message: 'Too many authentication attempts. Please try again after 15 minutes.'
    };
  }

  const expectedPasscode = (process.env.DRAW_OPERATOR_PASSCODE || '').trim();
  if (!expectedPasscode) {
    return {
      success: false,
      statusCode: 503,
      message: 'Draw operator passcode is not configured on the server.'
    };
  }

  const passcode = String(input.passcode || input.pin || '').trim();
  const expectedDigest = crypto.createHash('sha256').update(expectedPasscode, 'utf8').digest();
  const providedDigest = crypto.createHash('sha256').update(passcode, 'utf8').digest();
  const isValid = passcode.length > 0 && crypto.timingSafeEqual(providedDigest, expectedDigest);

  if (!isValid) {
    return {
      success: false,
      statusCode: 401,
      message: 'Invalid draw key. Please enter the authorized passcode.'
    };
  }

  const operator: WorkflowOperator = {
    id: 1,
    role: 'draw_operator',
    name: 'Draw Operator',
    fullName: 'Draw Operator',
    phone: '',
    zsmId: null,
    allowedLevels: ['BSM', 'ASM', 'RSM', 'ZSM'],
    assignedLocationIds: []
  };

  const token = jwt.sign(
    {
      id: operator.id,
      role: 'draw_operator',
      isSuperAdmin: false,
      username: operator.name,
      scope: 'draw_operator'
    },
    JWT_SECRET,
    { expiresIn: '12h' } // one event day; the browser keeps it in sessionStorage only
  );

  return { success: true, token, operator };
}

/**
 * Level done = nothing pending in any ZSM (BSM/ZSM also need >= 1 completed; with the order off, every
 * level does). With the level order enforced a level is only done when it is unlocked and the previous
 * one is done. Every draw of the campaign is completed (Thank You screen) when all four are done; the
 * Diamond level includes both 116-prize draws and both Thar draws (each is a ZSM scope).
 */
export function computeLevelCompletion(
  progress: Record<DrawLevel, Pick<CampaignLevelProgress, 'pending' | 'completed'>>,
  orderEnforced: boolean,
  lockReason: (level: DrawLevel) => string | null
): Record<DrawLevel, boolean> {
  const BSM = progress.BSM.pending === 0 && progress.BSM.completed > 0;
  const ASM = orderEnforced
    ? BSM && lockReason('ASM') === null && progress.ASM.pending === 0
    : progress.ASM.pending === 0 && progress.ASM.completed > 0;
  const RSM = orderEnforced
    ? ASM && lockReason('RSM') === null && progress.RSM.pending === 0
    : progress.RSM.pending === 0 && progress.RSM.completed > 0;
  const ZSM = orderEnforced
    ? RSM && lockReason('ZSM') === null && progress.ZSM.pending === 0 && progress.ZSM.completed > 0
    : progress.ZSM.pending === 0 && progress.ZSM.completed > 0;
  return { BSM, ASM, RSM, ZSM };
}

/**
 * Campaign-wide workflow status across ALL active ZSMs: BSM -> ASM -> RSM -> ZSM.
 * Every list holds the scopes of every ZSM (each item carries zsm_id / zsm_name), and a level unlocks
 * only when every eligible scope of the previous level(s) in every ZSM is completed
 * (campaignLevelLockReason: the same rule assertLevelUnlocked enforces on the server).
 */
export async function getWorkflowStatus(
  pool: Pool,
  _params: {
    operatorId?: number;
    role?: string;
    zsmId?: number;
  } = {},
  options: {
    /**
     * 'sql' (default): authoritative getDrawScopes()/getUnmappedRetailers() queries.
     * 'snapshot': same result from the cached list snapshot (drawListSnapshot.ts); used by the list view.
     */
    source?: 'sql' | 'snapshot';
  } = {}
) {
  const zsms = await getActiveZsms(pool);
  const conflicts = options.source === 'snapshot' ? null : await loadConflictingLoans(pool);

  const perZsm = await Promise.all(
    zsms.map(async (z) => {
      const zsmId = Number(z.id);
      const zsmName = diamondDisplayName(z.name, z.full_name);
      if (options.source === 'snapshot') {
        const s = await loadWorkflowScopesFromSnapshot(pool, zsmId);
        if (s.timings && (s.timings.snapshot_load_ms > 0 || s.timings.total_ms > 1000)) {
          console.log(`[DrawWorkflow] status zsm=${zsmId} source=snapshot ${JSON.stringify(s.timings)}`);
        }
        return { zsmId, zsmName, BSM: s.BSM, ASM: s.ASM, RSM: s.RSM, ZSM: s.ZSM, unmapped: s.unmapped };
      }
      const [BSM, ASM, RSM, ZSM, unmapped] = await Promise.all([
        getDrawScopes(pool, 'BSM', zsmId, conflicts!),
        getDrawScopes(pool, 'ASM', zsmId, conflicts!),
        getDrawScopes(pool, 'RSM', zsmId, conflicts!),
        getDrawScopes(pool, 'ZSM', zsmId, conflicts!),
        getUnmappedRetailers(pool, zsmId)
      ]);
      return { zsmId, zsmName, BSM, ASM, RSM, ZSM, unmapped };
    })
  );

  const tag = (scopes: any[], zsmId: number, zsmName: string) =>
    (scopes || []).map((s: any) => ({ ...s, zsm_id: zsmId, zsm_name: zsmName }));
  const levelLists = (level: DrawLevel) =>
    perZsm.map((z) => ({ zsm_id: z.zsmId, zsm_name: z.zsmName, scopes: tag(z[level], z.zsmId, z.zsmName) }));
  const merged = (level: DrawLevel) => levelLists(level).flatMap((l) => l.scopes);

  const progress: Record<DrawLevel, CampaignLevelProgress> = {
    BSM: summarizeCampaignLevel('BSM', levelLists('BSM')),
    ASM: summarizeCampaignLevel('ASM', levelLists('ASM')),
    RSM: summarizeCampaignLevel('RSM', levelLists('RSM')),
    ZSM: summarizeCampaignLevel('ZSM', levelLists('ZSM')),
  };
  const lockReason = (level: DrawLevel) => campaignLevelLockReason(level, progress);

  // Enrich BSM locations with BSM assignment from bsm_locations (show all BSM names for shared locations)
  const [bsmAssignRows]: any = await pool.query(
    `SELECT bl.location_id, bl.bsm_id, u.full_name AS bsm_name, u.name AS bsm_code
     FROM bsm_locations bl
     JOIN hierarchy_users u ON bl.bsm_id = u.id
     ORDER BY bl.location_id ASC, bl.bsm_id ASC`
  );
  const bsmAssignMap = new Map<number, { bsm_id: number; bsm_names: string[] }>();
  for (const row of bsmAssignRows || []) {
    const locId = Number(row.location_id);
    const label = String(row.bsm_name || row.bsm_code || levelLabel('BSM')).trim();
    const existing = bsmAssignMap.get(locId);
    if (!existing) {
      bsmAssignMap.set(locId, { bsm_id: Number(row.bsm_id), bsm_names: [label] });
    } else if (!existing.bsm_names.includes(label)) {
      existing.bsm_names.push(label);
    }
  }

  const bsmAllLocations = merged('BSM').map((s: any) => {
    const assign = bsmAssignMap.get(s.scope_id);
    return {
      location_id: s.scope_id,
      location_name: s.scope_name,
      zsm_id: s.zsm_id,
      zsm_name: s.zsm_name,
      bsm_id: assign?.bsm_id || null,
      bsm_name: assign ? assign.bsm_names.join(', ') : null,
      customer_assigned_coupons: Number(s.customer_assigned_coupons || 0),
      excluded_no_loan_number_count: Number(s.excluded_no_loan_number_count || 0),
      min_coupons_required: Number(s.min_coupons_required || 250),
      meets_threshold: Number(s.customer_assigned_coupons || 0) >= Number(s.min_coupons_required || 250),
      condition_name: s.condition_name,
      total_gifts: Number(s.total_gifts || 0),
      allocation_missing: Boolean(s.allocation_missing),
      allocation_missing_prizes: s.allocation_missing_prizes || [],
      is_completed: Boolean(s.is_completed),
      is_eligible: isScopePending(s),
      active_batch: s.active_batch || null,
      completed_batch: s.completed_batch || null
    };
  });

  const bsmPendingLocations = bsmAllLocations.filter((l: any) => l.is_eligible && !l.is_completed);
  const bsmCompletedLocations = bsmAllLocations.filter((l: any) => l.is_completed);
  // Only eligible locations (pending or already completed), each once, for the operator dropdown
  const bsmEligibleLocations = bsmAllLocations.filter((l: any) => l.is_eligible || l.is_completed);

  const mapUpperScopes = (raw: any[], prizeName: string) =>
    raw.map((s: any) => ({
      scope_id: s.scope_id,
      sub_draw: s.sub_draw || 'MAIN',
      scope_name: s.scope_name,
      zsm_id: s.zsm_id,
      zsm_name: s.zsm_name,
      total_gifts: Number(s.total_gifts || 1),
      prize_name: prizeName,
      customer_assigned_coupons: Number(s.customer_assigned_coupons || 0),
      excluded_no_loan_number_count: Number(s.excluded_no_loan_number_count || 0),
      allocation_missing: Boolean(s.allocation_missing),
      allocation_missing_prizes: s.allocation_missing_prizes || [],
      is_completed: Boolean(s.is_completed),
      is_eligible: isScopePending(s),
      /** Diamond separate draw (e.g. Thar) locked until its main draw is completed */
      is_locked: Boolean(s.waiting_on_previous_draw),
      lock_reason: s.waiting_on_previous_draw ? s.lock_reason || null : null,
      active_batch: s.active_batch || null,
      completed_batch: s.completed_batch || null
    }));

  const asmScopes = mapUpperScopes(merged('ASM'), 'Honda Activa');
  const rsmScopes = mapUpperScopes(merged('RSM'), 'Maruti Alto Car');
  const zsmScopes = mapUpperScopes(merged('ZSM'), 'Diamond Mega Draw (117 Prizes)').map((s: any) =>
    s.sub_draw && s.sub_draw !== 'MAIN' ? { ...s, prize_name: String(s.scope_name || '').replace(/^.*?:\s*/, '') } : s
  );
  const pendingOf = (list: any[]) => list.filter((s: any) => s.is_eligible && !s.is_completed);
  const completedOf = (list: any[]) => list.filter((s: any) => s.is_completed);

  // Level done = nothing pending in any ZSM (BSM/ZSM also need >= 1 completed). With the level order
  // enforced (DRAW_ENFORCE_LEVEL_ORDER=true) a level is only done when it is unlocked and the previous one is done.
  const orderEnforced = isLevelOrderEnforced();
  const {
    BSM: isBsmLevelCompleted,
    ASM: isAsmLevelCompleted,
    RSM: isRsmLevelCompleted,
    ZSM: isZsmLevelCompleted,
  } = computeLevelCompletion(progress, orderEnforced, lockReason);

  let currentActiveLevel: DrawLevel = 'BSM';
  if (!isBsmLevelCompleted) currentActiveLevel = 'BSM';
  else if (!isAsmLevelCompleted) currentActiveLevel = 'ASM';
  else if (!isRsmLevelCompleted) currentActiveLevel = 'RSM';
  else currentActiveLevel = 'ZSM';

  const allLevelsCompleted = isBsmLevelCompleted && isAsmLevelCompleted && isRsmLevelCompleted && isZsmLevelCompleted;

  const unmappedRetailers = perZsm.flatMap((z) => z.unmapped.retailers || []);

  return {
    success: true,
    /** Campaign-wide: every active ZSM. */
    zsmId: null as number | null,
    zsms: perZsm.map((z) => ({ zsm_id: z.zsmId, zsm_name: z.zsmName })),
    /** DRAW_ENFORCE_LEVEL_ORDER: false = every level (and both Diamond draws) can be drawn in any order */
    levelOrderEnforced: orderEnforced,
    progress,
    currentActiveLevel,
    allLevelsCompleted,
    unmapped_retailers_count: perZsm.reduce((a, z) => a + Number(z.unmapped.unmapped_retailers_count || 0), 0),
    unmapped_coupons_count: perZsm.reduce((a, z) => a + Number(z.unmapped.unmapped_coupons_count || 0), 0),
    unmapped_retailers: unmappedRetailers,
    bsm: {
      isCompleted: isBsmLevelCompleted,
      totalEligible: bsmPendingLocations.length + bsmCompletedLocations.length,
      completedCount: bsmCompletedLocations.length,
      progressLabel: progress.BSM.label,
      pendingLocations: bsmPendingLocations,
      completedLocations: bsmCompletedLocations,
      eligibleLocations: bsmEligibleLocations,
      allLocations: bsmAllLocations
    },
    asm: {
      isCompleted: isAsmLevelCompleted,
      canAdvance: lockReason('ASM') === null,
      lockReason: lockReason('ASM'),
      completedCount: completedOf(asmScopes).length,
      progressLabel: progress.ASM.label,
      scopes: asmScopes,
      pendingScopes: pendingOf(asmScopes)
    },
    rsm: {
      isCompleted: isRsmLevelCompleted,
      canAdvance: lockReason('RSM') === null,
      lockReason: lockReason('RSM'),
      completedCount: completedOf(rsmScopes).length,
      progressLabel: progress.RSM.label,
      scopes: rsmScopes,
      pendingScopes: pendingOf(rsmScopes)
    },
    zsm: {
      isCompleted: isZsmLevelCompleted,
      canAdvance: lockReason('ZSM') === null,
      lockReason: lockReason('ZSM'),
      completedCount: completedOf(zsmScopes).length,
      progressLabel: progress.ZSM.label,
      scopes: zsmScopes,
      pendingScopes: pendingOf(zsmScopes)
    }
  };
}

/**
 * Executes a deterministic draw batch with sequential level enforcement and duplicate prevention.
 */
export async function executeWorkflowDraw(
  pool: Pool,
  params: {
    operator: WorkflowOperator;
    drawLevel: DrawLevel;
    scopeId: number;
    zsmId?: number;
    /** Diamond only: 'MAIN' (default) or a separate draw key such as 'THAR' */
    subDraw?: string | null;
  }
) {
  const { operator, drawLevel, scopeId } = params;
  // No default ZSM: the scope's own ZSM (validated again inside executeCompleteDrawBatch)
  const zsmId = Number(params.zsmId || operator?.zsmId || 0) || (await resolveScopeZsmId(pool, drawLevel, scopeId));
  if (!zsmId) {
    throw new Error(`Cannot resolve the ${levelLabel('ZSM')} of ${levelLabel(drawLevel)} scope #${scopeId}.`);
  }

  // Campaign-wide level order across every active ZSM (executeCompleteDrawBatch checks it again under its lock)
  await assertLevelUnlocked(pool, drawLevel, zsmId);

  return executeCompleteDrawBatch(pool, {
    drawLevel,
    zsmId,
    scopeId,
    adminUserId: operator.id,
    subDraw: params.subDraw ?? null
  });
}
