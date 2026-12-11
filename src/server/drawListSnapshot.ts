/**
 * ============================================================================
 * DRAW LIST SNAPSHOT — fast data source for the /admin/draws location list
 * ============================================================================
 * getDrawScopes() (SQL) re-scans every customer-assigned coupon of the ZSM twice per level, and
 * getUnmappedRetailers() scans them again: on the live data that is 9 scans of ~72k joined rows plus
 * the campaign-wide conflict scan, 11-20 s per GET /api/draw/workflow/status.
 *
 * This module reads the expensive part ONCE (every customer_coupons row joined to its coupon and
 * customer, plus coupon totals per retailer), keeps it in memory with coupons / customers / loans
 * interned to integers, and derives every level's counts from it. Everything a draw or a revert
 * changes is still read FRESH on every request: winners (previous-winner exclusion), draw_batches
 * (completed / in progress), rules, locations, hierarchy users, retailers and bsm_locations. So the
 * list is correct straight after a draw without reloading the snapshot.
 *
 * The counts reproduce getDrawScopes()/getUnmappedRetailers() exactly: scope membership comes from
 * the same SQL WHERE clauses (buildScopeCondition) run on the small retailers table; the previous-
 * winner rule, MySQL TRIM/UPPER and case-insensitive comparisons are mirrored; loan grouping uses
 * the same normalizeLoanKey() and LOAN_NUMBER_PATTERN as buildLoanEntries(). The scope objects are
 * then built by the SAME assembleDrawScopes()/mapUnmappedRetailerRows() code as the SQL path.
 * scripts/compare-draw-list.ts checks old vs new output field by field.
 *
 * Only the list view uses this. Draw execution, assertLevelUnlocked() and executeWorkflowDraw()
 * keep the authoritative SQL path.
 *
 * Snapshot freshness (customer_coupons / customers / coupons.retailer_id):
 *   - reloaded when the cheap fingerprint (row counts + max ids) changes: inserts and deletes;
 *   - reloaded after invalidateDrawListSnapshot(): server.ts calls it on every mutating API request
 *     except the draw-flow routes, which never write these tables;
 *   - refreshed in the background once older than REFRESH_AFTER_MS, and reloaded synchronously
 *     once older than MAX_AGE_MS: bounds the staleness of in-place UPDATEs made outside the app.
 * While the draw screen is in use (a list request in the last KEEP_WARM_MS) a background timer keeps
 * the snapshot younger than REFRESH_AFTER_MS and reloads it shortly after an invalidation, so a list
 * request (e.g. after NEXT) does not have to wait for a reload.
 */
import { Pool } from 'mysql2/promise';
import { buildConflictMap, getLoanNumberRegex, GlobalLoanMapping, normalizeLoanKey, PoolSummary } from './drawPool';
import {
  assembleDrawScopes,
  buildScopeCondition,
  DrawLevel,
  evalBsmBaseEligibility,
  evalUpperBaseEligibility,
  EXCLUDED_WINNER_LOANS_SQL,
  getActiveZsms,
  getZsmDrawRules,
  isDiamond1Zsm,
  mapUnmappedRetailerRows,
} from './luckyDrawService';
import { levelLabel } from '../utils/levelLabels';
import {
  hasPreassignedSlotsTable,
  loadActiveReservedSets,
  type ActiveReservedSets,
} from './preassignedPrizesService';
import { diamondDisplayName } from '../utils/diamondName';

const REFRESH_AFTER_MS = 2 * 60 * 1000;
const MAX_AGE_MS = 10 * 60 * 1000;
const KEEP_WARM_MS = 60 * 60 * 1000;
const KEEP_WARM_TICK_MS = 15 * 1000;

/**
 * One customer_coupons row (JOIN coupons, LEFT JOIN customers), column-wise.
 * Index fields are interned ids (0..n-1); -1 = NULL.
 */
interface Snapshot {
  n: number;
  coupon: Int32Array; // coupons.id (primary key)
  customer: Int32Array; // customer_coupons.customer_id (interned)
  customerRaw: (number | null)[]; // customer_coupons.customer_id
  retailer: (number | null)[]; // coupons.retailer_id
  customerExists: Uint8Array; // LEFT JOIN customers matched
  customerEligible: Uint8Array; // ... AND customers.is_disqualified = FALSE
  loan: Int32Array; // normalizeLoanKey(cc.loan_number, c.loan_number) — buildLoanEntries' key
  loanExpr: Int32Array; // loanKeySql('cc','c') as a case-insensitive key — COUNT(DISTINCT loanExpr)
  couponCi: string[]; // case-insensitive key of customer_coupons.coupon_id
  cLoanCi: string[]; // UPPER(COALESCE(NULLIF(TRIM(c.loan_number),''),''))
  ccLoanCi: string[]; // UPPER(COALESCE(NULLIF(TRIM(cc.loan_number),''),''))
  ccLoanRaw: any[];
  cLoanRaw: any[];
  loanKeys: string[]; // interned loan -> key
  loanIndex: Map<string, number>;
  loanJunk: Uint8Array; // loan fails LOAN_NUMBER_PATTERN
  loanPattern: string;
  counts: { coupons: number; customers: number; loanExprs: number };
  eligibleRowsByRetailer: Map<number, Int32Array>; // rows with an eligible customer
  assignedCouponsByRetailer: Map<number, number>; // distinct coupons with any customer_coupons row
  couponsPerRetailer: Map<number, number>; // all coupons of the retailer
  fingerprint: string;
  generation: number;
  loadedAt: number;
  loadMs: number;
}

export interface ScopeGateEligibility {
  scope_id: number;
  base_eligible: boolean;
  alloc_missing_if_pending: boolean;
}

export interface CampaignLevelGateData {
  zsm_id: number;
  zsm_name: string;
  scopes: ScopeGateEligibility[];
}

interface GateCacheEntry {
  byLevel: Record<'BSM' | 'ASM' | 'RSM', CampaignLevelGateData[]>;
  dbName: string;
  fingerprint: string;
  generation: number;
  loanPattern: string;
  loadedAt: number;
}

const GATE_LEVELS: ('BSM' | 'ASM' | 'RSM')[] = ['BSM', 'ASM', 'RSM'];

const snapshotsByDb = new Map<string, Snapshot>();
let generation = 0;
const inflightByDb = new Map<string, { generation: number; promise: Promise<Snapshot> }>();
/** Campaign-wide conflict map: valid for one snapshot + one retailer -> location/BSM mapping. */
let conflictCache: { snap: Snapshot; retailerKey: string; conflictLoans: Uint8Array } | null = null;
const gateCacheByDb = new Map<string, GateCacheEntry>();
const gateInflightByDb = new Map<string, { generation: number; promise: Promise<GateCacheEntry> }>();
let lastUsedAt = 0;
let keepWarmTimer: ReturnType<typeof setInterval> | null = null;

/** Forces the next list request to reload the snapshot. Cheap; call after any write to coupon data. */
export function invalidateDrawListSnapshot(): void {
  generation++;
}

/**
 * Loads the snapshot (and gate eligibility) in the background now, and keeps it warm while the draw
 * screen is in use (see the header). Call once at server start-up. Never throws.
 */
export function startDrawListSnapshotKeepWarm(pool: Pool): void {
  if (keepWarmTimer) return;
  const refresh = (reason: string) =>
    readFingerprint(pool)
      .then(({ dbName, fp }) => startLoad(pool, dbName, fp))
      .then(() => getCampaignGateEligibility(pool, GATE_LEVELS))
      .catch((err) => console.error(`[DrawListSnapshot] ${reason} load failed:`, err?.message || err));
  refresh('initial');
  keepWarmTimer = setInterval(() => {
    if (Date.now() - lastUsedAt > KEEP_WARM_MS || inflightByDb.size > 0) return;
    const anyFresh = Array.from(snapshotsByDb.values()).some(
      (c) => c.generation === generation && Date.now() - c.loadedAt <= REFRESH_AFTER_MS
    );
    if (!anyFresh) refresh('keep-warm');
  }, KEEP_WARM_TICK_MS);
  keepWarmTimer.unref?.();
}

// --- MySQL-equivalent string handling (utf8mb4_unicode_ci: case-insensitive, trailing spaces ignored)
const mysqlTrim = (s: string) => s.replace(/^ +/, '').replace(/ +$/, '');
const ciKey = (s: string) => s.replace(/ +$/, '').toUpperCase();
const nullIfBlank = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const t = mysqlTrim(String(v));
  return t === '' ? null : t;
};

async function readFingerprint(pool: Pool): Promise<{ dbName: string; fp: string }> {
  const [rows]: any = await pool.query(
    `SELECT DATABASE() AS db_name,
            (SELECT COUNT(*) FROM customer_coupons) AS cc_n,
            (SELECT MAX(id) FROM customer_coupons) AS cc_max,
            (SELECT COUNT(*) FROM customers) AS c_n,
            (SELECT MAX(id) FROM customers) AS c_max,
            (SELECT COUNT(*) FROM coupons) AS cou_n`
  );
  const r = rows?.[0] || {};
  const dbName = String(r.db_name || '');
  const fp = [dbName, r.cc_n, r.cc_max, r.c_n, r.c_max, r.cou_n].map((v) => String(v ?? '')).join(':');
  return { dbName, fp };
}

async function readGateFingerprint(pool: Pool): Promise<{ dbName: string; snapFp: string; gateFp: string }> {
  const [rows]: any = await pool.query(
    `SELECT DATABASE() AS db_name,
            (SELECT COUNT(*) FROM customer_coupons) AS cc_n,
            (SELECT MAX(id) FROM customer_coupons) AS cc_max,
            (SELECT COUNT(*) FROM customers) AS c_n,
            (SELECT MAX(id) FROM customers) AS c_max,
            (SELECT COUNT(*) FROM coupons) AS cou_n,
            (SELECT COUNT(*) FROM winners) AS w_n,
            (SELECT COALESCE(MAX(id), 0) FROM winners) AS w_max,
            (SELECT COUNT(*) FROM zsm_prize_inventory) AS inv_n,
            (SELECT COALESCE(SUM(allocated_quantity), 0) FROM zsm_prize_inventory) AS inv_sum,
            (SELECT COUNT(*) FROM zsm_draw_rules) AS rule_n,
            (SELECT COALESCE(MAX(updated_at), '') FROM zsm_draw_rules) AS rule_u,
            (SELECT COUNT(*) FROM locations) AS loc_n,
            (SELECT COALESCE(MAX(updated_at), '') FROM locations) AS loc_u,
            (SELECT COUNT(*) FROM hierarchy_users) AS hu_n,
            (SELECT COUNT(*) FROM hierarchy_users WHERE status = 'Active') AS hu_act,
            (SELECT COUNT(*) FROM retailers) AS ret_n,
            (SELECT COUNT(*) FROM bsm_locations) AS bl_n`
  );
  let preassignedFp = 'none';
  if (await hasPreassignedSlotsTable(pool)) {
    const [pps]: any = await pool.query(
      `SELECT COUNT(*) AS cnt,
              SUM(CASE WHEN status = 'RESERVED' THEN 1 ELSE 0 END) AS res_cnt,
              COALESCE(MAX(updated_at), '') AS max_u
         FROM preassigned_prize_slots`
    );
    const pr = pps?.[0] || {};
    preassignedFp = `${pr.cnt ?? 0}:${pr.res_cnt ?? 0}:${pr.max_u ?? ''}`;
  }
  const r = rows?.[0] || {};
  const dbName = String(r.db_name || '');
  const snapFp = [dbName, r.cc_n, r.cc_max, r.c_n, r.c_max, r.cou_n].map((v) => String(v ?? '')).join(':');
  const gateFp = [
    snapFp, r.w_n, r.w_max, r.inv_n, r.inv_sum, r.rule_n, r.rule_u,
    r.loc_n, r.loc_u, r.hu_n, r.hu_act, r.ret_n, r.bl_n, preassignedFp
  ].map((v) => String(v ?? '')).join(':');
  return { dbName, snapFp, gateFp };
}

function interner() {
  const map = new Map<string | number, number>();
  return {
    map,
    id(key: string | number): number {
      let v = map.get(key);
      if (v === undefined) map.set(key, (v = map.size));
      return v;
    },
  };
}

async function loadSnapshot(pool: Pool, fingerprint: string, gen: number): Promise<Snapshot> {
  const started = Date.now();
  const [[raw], [retailerCounts]]: any = await Promise.all([
    pool.query(
      `SELECT cc.coupon_id,
              cou.id AS coupon_key,
              cc.customer_id,
              cc.loan_number AS cc_loan_number,
              c.id AS c_id,
              c.loan_number AS customer_loan_number,
              c.is_disqualified AS c_disq,
              cou.retailer_id
         FROM customer_coupons cc
         JOIN coupons cou ON cou.id = cc.coupon_id
         LEFT JOIN customers c ON c.id = cc.customer_id`
    ),
    pool.query(`SELECT retailer_id, COUNT(*) AS n FROM coupons WHERE retailer_id IS NOT NULL GROUP BY retailer_id`),
  ]);

  const n = raw.length;
  const coupons = interner(), customers = interner(), loans = interner(), loanExprs = interner();
  const s: Snapshot = {
    n,
    coupon: new Int32Array(n),
    customer: new Int32Array(n),
    customerRaw: new Array(n),
    retailer: new Array(n),
    customerExists: new Uint8Array(n),
    customerEligible: new Uint8Array(n),
    loan: new Int32Array(n),
    loanExpr: new Int32Array(n),
    couponCi: new Array(n),
    cLoanCi: new Array(n),
    ccLoanCi: new Array(n),
    ccLoanRaw: new Array(n),
    cLoanRaw: new Array(n),
    loanKeys: [],
    loanIndex: loans.map as Map<string, number>,
    loanJunk: new Uint8Array(0),
    loanPattern: getLoanNumberRegex().source,
    counts: { coupons: 0, customers: 0, loanExprs: 0 },
    eligibleRowsByRetailer: new Map(),
    assignedCouponsByRetailer: new Map(),
    couponsPerRetailer: new Map(),
    fingerprint,
    generation: gen,
    loadedAt: 0,
    loadMs: 0,
  };
  const eligibleRows = new Map<number, number[]>();
  const assigned = new Map<number, Set<number>>();
  for (let i = 0; i < n; i++) {
    const r = raw[i];
    const ccLoan = nullIfBlank(r.cc_loan_number);
    const cLoan = nullIfBlank(r.customer_loan_number);
    const loanExpr = ccLoan ?? cLoan;
    const exists = r.c_id !== null && r.c_id !== undefined;
    // `c.is_disqualified = FALSE`: NULL does not match
    const eligible = exists && r.c_disq !== null && r.c_disq !== undefined && Number(r.c_disq) === 0;
    const customerRaw = r.customer_id === null || r.customer_id === undefined ? null : Number(r.customer_id);
    const retailer = r.retailer_id === null || r.retailer_id === undefined ? null : Number(r.retailer_id);
    const loanKey = normalizeLoanKey(r.cc_loan_number, r.customer_loan_number);

    s.coupon[i] = coupons.id(String(r.coupon_key));
    s.customer[i] = customerRaw === null ? -1 : customers.id(customerRaw);
    s.customerRaw[i] = customerRaw;
    s.retailer[i] = retailer;
    s.customerExists[i] = exists ? 1 : 0;
    s.customerEligible[i] = eligible ? 1 : 0;
    s.loan[i] = loanKey === null ? -1 : loans.id(loanKey);
    s.loanExpr[i] = loanExpr === null ? -1 : loanExprs.id(ciKey(loanExpr.toUpperCase()));
    s.couponCi[i] = ciKey(String(r.coupon_id));
    s.cLoanCi[i] = cLoan === null ? '' : ciKey(cLoan.toUpperCase());
    s.ccLoanCi[i] = ccLoan === null ? '' : ciKey(ccLoan.toUpperCase());
    s.ccLoanRaw[i] = r.cc_loan_number;
    s.cLoanRaw[i] = r.customer_loan_number;

    if (retailer !== null) {
      let a = assigned.get(retailer);
      if (!a) assigned.set(retailer, (a = new Set()));
      a.add(s.coupon[i]);
      if (eligible) {
        let e = eligibleRows.get(retailer);
        if (!e) eligibleRows.set(retailer, (e = []));
        e.push(i);
      }
    }
  }
  s.loanKeys = Array.from(loans.map.keys()) as string[];
  const regex = getLoanNumberRegex();
  s.loanJunk = new Uint8Array(s.loanKeys.length);
  for (let l = 0; l < s.loanKeys.length; l++) s.loanJunk[l] = regex.test(s.loanKeys[l]) ? 0 : 1;
  s.counts = { coupons: coupons.map.size, customers: customers.map.size, loanExprs: loanExprs.map.size };
  for (const [rid, rows] of eligibleRows) s.eligibleRowsByRetailer.set(rid, Int32Array.from(rows));
  for (const [rid, set] of assigned) s.assignedCouponsByRetailer.set(rid, set.size);
  for (const r of retailerCounts || []) s.couponsPerRetailer.set(Number(r.retailer_id), Number(r.n || 0));
  s.loadedAt = Date.now();
  s.loadMs = s.loadedAt - started;
  return s;
}

function startLoad(pool: Pool, dbName: string, fingerprint: string): Promise<Snapshot> {
  const gen = generation;
  const existing = inflightByDb.get(dbName);
  if (existing && existing.generation === gen) return existing.promise;
  const promise = loadSnapshot(pool, fingerprint, gen)
    .then((snap) => {
      const prev = snapshotsByDb.get(dbName);
      if (!prev || snap.loadedAt >= prev.loadedAt) snapshotsByDb.set(dbName, snap);
      return snap;
    })
    .finally(() => {
      const cur = inflightByDb.get(dbName);
      if (cur?.promise === promise) inflightByDb.delete(dbName);
    });
  inflightByDb.set(dbName, { generation: gen, promise });
  return promise;
}

async function getSnapshot(
  pool: Pool,
  precomputed?: { dbName: string; fp: string }
): Promise<{ snap: Snapshot; source: 'cache' | 'loaded' }> {
  lastUsedAt = Date.now();
  const { dbName, fp: fingerprint } = precomputed ?? (await readFingerprint(pool));
  const now = Date.now();
  const cached = snapshotsByDb.get(dbName);
  if (
    cached &&
    cached.generation === generation &&
    cached.fingerprint === fingerprint &&
    cached.loanPattern === getLoanNumberRegex().source &&
    now - cached.loadedAt < MAX_AGE_MS
  ) {
    if (now - cached.loadedAt > REFRESH_AFTER_MS) {
      startLoad(pool, dbName, fingerprint).catch((err) => console.error('[DrawListSnapshot] background refresh failed:', err));
    }
    return { snap: cached, source: 'cache' };
  }
  return { snap: await startLoad(pool, dbName, fingerprint), source: 'loaded' };
}

/** Request-scoped memo for repeated identical reads (isDiamond1Zsm / rules per location). */
function memoPool(pool: Pool): Pool {
  const memo = new Map<string, Promise<any>>();
  return new Proxy(pool, {
    get(target: any, prop) {
      if (prop === 'query') {
        return (sql: any, params?: any) => {
          const key = `${typeof sql === 'string' ? sql : JSON.stringify(sql)}\u0000${JSON.stringify(params ?? null)}`;
          let p: Promise<any> | undefined = memo.get(key);
          if (!p) {
            p = target.query(sql, params) as Promise<any>;
            memo.set(key, p);
          }
          return p;
        };
      }
      const v = target[prop];
      return typeof v === 'function' ? v.bind(target) : v;
    },
  }) as Pool;
}

/**
 * Loans that buildLoanEntries() would mark as a conflict. A scope's pool rows are a subset of the
 * rows loadConflictingLoans() reads (customer exists, retailer exists, same customer/retailer/
 * location/BSM values), so a loan has more than one customer/retailer/location/BSM inside a scope
 * only if it does campaign-wide, and merging in the campaign-wide mapping of a conflicting loan
 * always leaves more than one. Hence: conflict in a scope <=> loan is in the campaign-wide map.
 */
function conflictLoansFor(snap: Snapshot, retailerById: Map<number, { location_id: any; bsm_id: any }>, retailerKey: string): Uint8Array {
  if (conflictCache && conflictCache.snap === snap && conflictCache.retailerKey === retailerKey) return conflictCache.conflictLoans;
  const rows: any[] = [];
  for (let i = 0; i < snap.n; i++) {
    const rid = snap.retailer[i];
    if (!snap.customerExists[i] || rid === null) continue;
    const ret = retailerById.get(rid);
    if (!ret) continue;
    rows.push({
      customer_id: snap.customerRaw[i],
      cc_loan_number: snap.ccLoanRaw[i],
      customer_loan_number: snap.cLoanRaw[i],
      retailer_id: rid,
      location_id: ret.location_id,
      bsm_id: ret.bsm_id,
    });
  }
  const map: Map<string, GlobalLoanMapping> = buildConflictMap(rows);
  const conflictLoans = new Uint8Array(snap.loanKeys.length);
  for (const key of map.keys()) {
    const l = snap.loanIndex.get(key);
    if (l !== undefined) conflictLoans[l] = 1;
  }
  conflictCache = { snap, retailerKey, conflictLoans };
  return conflictLoans;
}

export interface WorkflowScopesFromSnapshot {
  BSM: any[];
  ASM: any[];
  RSM: any[];
  ZSM: any[];
  unmapped: ReturnType<typeof mapUnmappedRetailerRows>;
  timings: Record<string, number>;
}

/**
 * All four levels' scopes (same objects as getDrawScopes()) plus getUnmappedRetailers(), for one ZSM.
 */
export async function loadWorkflowScopesFromSnapshot(rawPool: Pool, zsmId: number): Promise<WorkflowScopesFromSnapshot> {
  const timings: Record<string, number> = {};
  const t0 = Date.now();
  const pool = memoPool(rawPool);
  const levels: DrawLevel[] = ['BSM', 'ASM', 'RSM', 'ZSM'];

  const scopeMembershipSql = (level: DrawLevel) => {
    const cond = buildScopeCondition(level, null, zsmId);
    return rawPool.query(
      `SELECT DISTINCT r.id AS retailer_id, ${cond.scopeGroupExpr} AS scope_id
         FROM retailers r
         ${cond.joinSql}
        WHERE ${cond.whereSql}`,
      cond.params
    );
  };

  const [snapResult, [retailerRows], [winnerCustomers], [winnerCoupons], [excludedLoans], [unmappedRows], reservedSets, ...membership]: any =
    await Promise.all([
      getSnapshot(rawPool),
      rawPool.query('SELECT id, location_id, bsm_id FROM retailers ORDER BY id'),
      rawPool.query('SELECT DISTINCT customer_id FROM winners WHERE customer_id IS NOT NULL'),
      rawPool.query('SELECT DISTINCT coupon_id FROM winners WHERE coupon_id IS NOT NULL'),
      rawPool.query(`SELECT * FROM (${EXCLUDED_WINNER_LOANS_SQL}) AS ex_set`),
      rawPool.query(
        // getUnmappedRetailers() without the coupon join: hierarchy checks on the retailers table only.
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
           EXISTS (
             SELECT 1
             FROM bsm_locations bl
             JOIN locations bl_loc ON bl_loc.id = bl.location_id
             WHERE bl.bsm_id = r.bsm_id
               AND bl.location_id = r.location_id
               AND bl_loc.zsm_id = ?
           ) AS has_valid_bsm_location
         FROM retailers r
         LEFT JOIN locations l ON l.id = r.location_id
         LEFT JOIN hierarchy_users bsm ON bsm.id = r.bsm_id
         WHERE r.role = 'Retailer'
           AND r.payment_status = 'Paid'
           AND r.is_disqualified = FALSE
           AND (l.zsm_id = ? OR bsm.path LIKE CONCAT('/', ?, '/%'))
         HAVING (
           r.bsm_id IS NULL
           OR bsm_role IS NULL
           OR bsm_role != 'BSM'
           OR bsm_status != 'Active'
           OR has_valid_bsm_location = 0
         )`,
        [zsmId, zsmId, zsmId]
      ),
      loadActiveReservedSets(rawPool),
      ...levels.map(scopeMembershipSql),
    ]);
  const { snap, source } = snapResult as { snap: Snapshot; source: string };
  timings.snapshot_load_ms = source === 'loaded' ? snap.loadMs : 0;
  timings.queries_ms = Date.now() - t0;

  // --- Retailer mapping + campaign-wide conflicts ---
  const t1 = Date.now();
  const retailerById = new Map<number, { location_id: any; bsm_id: any }>();
  for (const r of retailerRows || []) retailerById.set(Number(r.id), { location_id: r.location_id, bsm_id: r.bsm_id });
  const retailerKey = (retailerRows || []).map((r: any) => `${r.id}:${r.location_id}:${r.bsm_id}`).join(',');
  const conflictLoans = conflictLoansFor(snap, retailerById, retailerKey);
  timings.conflicts_ms = Date.now() - t1;

  // --- Previous-winner rule (notPreviousWinnerSql) + reserved preassigned slots ---
  const isPreviousWinner = buildPrevWinnerPredicate(
    snap,
    winnerCustomers,
    winnerCoupons,
    excludedLoans,
    reservedSets
  );

  // --- Per scope counts. DISTINCT via "last stamped by scope #k" arrays (no per-scope Sets). ---
  const t2 = Date.now();
  const aggByLevel = computeScopeAggregatesForLevels(
    snap,
    levels.length,
    membership.map((m: any) => m[0] || []),
    isPreviousWinner,
    conflictLoans
  );
  timings.counts_ms = Date.now() - t2;

  const ta = Date.now();
  const perLevel = await Promise.all(
    levels.map((lvl, li) => assembleDrawScopes(pool, lvl, zsmId, aggByLevel[li].countsByScope, aggByLevel[li].builtByScope))
  );
  timings.assemble_ms = Date.now() - ta;

  // --- Unmapped retailers: attach assigned-coupon counts from the snapshot ---
  const unmappedWithCounts = (unmappedRows || [])
    .map((r: any) => {
      const count = snap.assignedCouponsByRetailer.get(Number(r.retailer_id)) || 0;
      return { ...r, assigned_coupons_count: count, total_retailer_coupons: count };
    })
    .filter((r: any) => r.assigned_coupons_count > 0)
    .sort((a: any, b: any) => b.assigned_coupons_count - a.assigned_coupons_count || Number(a.retailer_id) - Number(b.retailer_id));
  const unmapped = mapUnmappedRetailerRows(unmappedWithCounts, zsmId);
  timings.total_ms = Date.now() - t0;

  return { BSM: perLevel[0], ASM: perLevel[1], RSM: perLevel[2], ZSM: perLevel[3], unmapped, timings };
}

function buildPrevWinnerPredicate(
  snap: Snapshot,
  winnerCustomers: any[],
  winnerCoupons: any[],
  excludedLoans: any[],
  reservedSets?: ActiveReservedSets
): (i: number) => boolean {
  const winnerCustomerSet = new Set<number>((winnerCustomers || []).map((r: any) => Number(r.customer_id)));
  const winnerCouponSet = new Set<string>((winnerCoupons || []).map((r: any) => ciKey(String(r.coupon_id))));
  const excludedLoanSet = new Set<string>(
    (excludedLoans || []).map((r: any) => ciKey(String(Object.values(r)[0] ?? ''))).filter((k: string) => k !== '')
  );
  if (reservedSets) {
    for (const cid of reservedSets.customerIds) winnerCustomerSet.add(cid);
    for (const cpn of reservedSets.couponIds) winnerCouponSet.add(ciKey(cpn));
    for (const ln of reservedSets.loanNumbers) {
      const k = ciKey(ln);
      if (k) excludedLoanSet.add(k);
    }
  }
  const prevFlag = new Int8Array(snap.n).fill(-1);
  return (i: number): boolean => {
    let f = prevFlag[i];
    if (f === -1) {
      const cid = snap.customerRaw[i];
      f =
        (cid !== null && winnerCustomerSet.has(cid)) ||
          winnerCouponSet.has(snap.couponCi[i]) ||
          (snap.cLoanCi[i] !== '' && excludedLoanSet.has(snap.cLoanCi[i])) ||
          (snap.ccLoanCi[i] !== '' && excludedLoanSet.has(snap.ccLoanCi[i]))
          ? 1
          : 0;
      prevFlag[i] = f;
    }
    return f === 1;
  };
}

function computeScopeAggregatesForLevels(
  snap: Snapshot,
  levelCount: number,
  membershipRowsByLevel: any[][],
  isPreviousWinner: (i: number) => boolean,
  conflictLoans: Uint8Array
): { countsByScope: Map<number, any>; builtByScope: Map<number, PoolSummary> }[] {
  const couponStamp = new Int32Array(snap.counts.coupons);
  const customerStamp = new Int32Array(snap.counts.customers);
  const missingCustomerStamp = new Int32Array(snap.counts.customers);
  const prevLoanStamp = new Int32Array(snap.counts.loanExprs);
  const loanStamp = new Int32Array(snap.loanKeys.length);
  let stamp = 0;

  const out: { countsByScope: Map<number, any>; builtByScope: Map<number, PoolSummary> }[] = [];
  for (let li = 0; li < levelCount; li++) {
    const retailersOfScope = new Map<number, Set<number>>();
    for (const r of membershipRowsByLevel[li] || []) {
      const sid = Number(r.scope_id || 0);
      if (!sid) continue;
      let set = retailersOfScope.get(sid);
      if (!set) retailersOfScope.set(sid, (set = new Set()));
      set.add(Number(r.retailer_id));
    }

    const countsByScope = new Map<number, any>();
    const builtByScope = new Map<number, PoolSummary>();
    for (const [sid, retailerIds] of retailersOfScope) {
      stamp++;
      let totalCoupons = 0, issued = 0, customers = 0, prevLoans = 0;
      let poolRows = 0, missingRows = 0, missingCustomers = 0, junk = 0, conflict = 0, eligible = 0;
      let hasCoupons = false;
      for (const rid of retailerIds) {
        const total = snap.couponsPerRetailer.get(rid);
        if (total !== undefined) {
          hasCoupons = true;
          totalCoupons += total;
        }
        const rows = snap.eligibleRowsByRetailer.get(rid);
        if (!rows) continue;
        for (let k = 0; k < rows.length; k++) {
          const i = rows[k];
          const c = snap.coupon[i];
          if (couponStamp[c] !== stamp) { couponStamp[c] = stamp; issued++; }
          const cu = snap.customer[i];
          if (customerStamp[cu] !== stamp) { customerStamp[cu] = stamp; customers++; }
          if (isPreviousWinner(i)) {
            const le = snap.loanExpr[i];
            if (le >= 0 && prevLoanStamp[le] !== stamp) { prevLoanStamp[le] = stamp; prevLoans++; }
            continue;
          }
          poolRows++;
          const l = snap.loan[i];
          if (l < 0) {
            missingRows++;
            if (missingCustomerStamp[cu] !== stamp) { missingCustomerStamp[cu] = stamp; missingCustomers++; }
            continue;
          }
          if (loanStamp[l] === stamp) continue;
          loanStamp[l] = stamp;
          if (snap.loanJunk[l]) junk++;
          else if (conflictLoans[l]) conflict++;
          else eligible++;
        }
      }
      if (hasCoupons) {
        countsByScope.set(sid, {
          scope_id: sid,
          issued_coupons: issued,
          customer_assigned_coupons: issued,
          total_retailer_coupons: totalCoupons,
          total_customers: customers,
          previously_excluded_winners: prevLoans,
        });
      }
      if (poolRows > 0) {
        builtByScope.set(sid, {
          eligible_entries: eligible,
          excluded_missing_loan_rows: missingRows,
          excluded_junk_loans: junk,
          excluded_conflict_loans: conflict,
          issues_count: missingCustomers + junk + conflict,
        });
      }
    }
    out.push({ countsByScope, builtByScope });
  }
  return out;
}

async function loadCampaignGateEligibility(
  rawPool: Pool,
  dbName: string,
  snapFp: string,
  gateFp: string,
  gen: number
): Promise<GateCacheEntry> {
  const pool = memoPool(rawPool);
  const [
    { snap },
    zsms,
    [retailerRows],
    [winnerCustomers],
    [winnerCoupons],
    [excludedLoans],
    [invRows],
    [locRows],
    [upperUsers],
    reservedSets,
  ]: any = await Promise.all([
    getSnapshot(rawPool, { dbName, fp: snapFp }),
    getActiveZsms(rawPool),
    rawPool.query('SELECT id, location_id, bsm_id FROM retailers ORDER BY id'),
    rawPool.query('SELECT DISTINCT customer_id FROM winners WHERE customer_id IS NOT NULL'),
    rawPool.query('SELECT DISTINCT coupon_id FROM winners WHERE coupon_id IS NOT NULL'),
    rawPool.query(`SELECT * FROM (${EXCLUDED_WINNER_LOANS_SQL}) AS ex_set`),
    rawPool.query('SELECT zsm_id, prize_id, allocated_quantity FROM zsm_prize_inventory'),
    rawPool.query('SELECT id AS location_id, zsm_id FROM locations ORDER BY display_order ASC, location_name ASC'),
    rawPool.query(
      `SELECT hu.id AS scope_id, zsm.id AS zsm_id, hu.role
         FROM hierarchy_users hu
         JOIN hierarchy_users zsm ON zsm.role = 'ZSM' AND hu.path LIKE CONCAT(zsm.path, '%')
        WHERE hu.role IN ('ASM', 'RSM') AND hu.status = 'Active'
        ORDER BY hu.name ASC`
    ),
    loadActiveReservedSets(rawPool),
  ]);

  const retailerById = new Map<number, { location_id: any; bsm_id: any }>();
  for (const r of retailerRows || []) retailerById.set(Number(r.id), { location_id: r.location_id, bsm_id: r.bsm_id });
  const retailerKey = (retailerRows || []).map((r: any) => `${r.id}:${r.location_id}:${r.bsm_id}`).join(',');
  const conflictLoans = conflictLoansFor(snap, retailerById, retailerKey);
  const isPreviousWinner = buildPrevWinnerPredicate(
    snap,
    winnerCustomers,
    winnerCoupons,
    excludedLoans,
    reservedSets
  );

  const allocByZsm = new Map<number, Map<number, number>>();
  for (const r of invRows || []) {
    const zid = Number(r.zsm_id);
    let m = allocByZsm.get(zid);
    if (!m) allocByZsm.set(zid, (m = new Map()));
    m.set(Number(r.prize_id), Number(r.allocated_quantity || 0));
  }
  const locsByZsm = new Map<number, number[]>();
  for (const l of locRows || []) {
    const zid = Number(l.zsm_id);
    let arr = locsByZsm.get(zid);
    if (!arr) locsByZsm.set(zid, (arr = []));
    arr.push(Number(l.location_id));
  }
  const upperByZsmRole = new Map<string, number[]>();
  for (const u of upperUsers || []) {
    const key = `${Number(u.zsm_id)}:${String(u.role)}`;
    let arr = upperByZsmRole.get(key);
    if (!arr) upperByZsmRole.set(key, (arr = []));
    arr.push(Number(u.scope_id));
  }

  const perZsm = await Promise.all(
    zsms.map(async (z: any) => {
      const zsmId = Number(z.id);
      const zsmName = diamondDisplayName(z.name, z.full_name);
      const [isDiamond1, bsmRules, asmRules, rsmRules, ...mem]: any = await Promise.all([
        isDiamond1Zsm(pool, zsmId),
        getZsmDrawRules(pool, zsmId, 'BSM'),
        getZsmDrawRules(pool, zsmId, 'ASM'),
        getZsmDrawRules(pool, zsmId, 'RSM'),
        ...GATE_LEVELS.map((lvl) => {
          const cond = buildScopeCondition(lvl, null, zsmId);
          return rawPool.query(
            `SELECT DISTINCT r.id AS retailer_id, ${cond.scopeGroupExpr} AS scope_id
               FROM retailers r
               ${cond.joinSql}
              WHERE ${cond.whereSql}`,
            cond.params
          );
        }),
      ]);

      const agg = computeScopeAggregatesForLevels(
        snap,
        GATE_LEVELS.length,
        mem.map((m: any) => m[0] || []),
        isPreviousWinner,
        conflictLoans
      );
      const allocatedByPrize = allocByZsm.get(zsmId) || new Map<number, number>();

      const bsmScopes: ScopeGateEligibility[] = (locsByZsm.get(zsmId) || []).map((locId) => {
        const issued = Number(agg[0].countsByScope.get(locId)?.issued_coupons || 0);
        const eligibleCustomers = agg[0].builtByScope.get(locId)?.eligible_entries || 0;
        return {
          scope_id: locId,
          ...evalBsmBaseEligibility(issued, eligibleCustomers, bsmRules, isDiamond1, allocatedByPrize),
        };
      });
      const mapUpper = (lvl: 'ASM' | 'RSM', li: number, rule: any): ScopeGateEligibility[] =>
        (upperByZsmRole.get(`${zsmId}:${lvl}`) || []).map((sid) => {
          const baseCount = agg[li].builtByScope.get(sid)?.eligible_entries || 0;
          const hasReservedSlot =
            reservedSets &&
            (reservedSets as ActiveReservedSets).slots.some(
              (s) => s.draw_level === lvl && s.target_scope_id === sid
            );
          const effectiveEligible = hasReservedSlot ? baseCount + 1 : baseCount;
          return {
            scope_id: sid,
            ...evalUpperBaseEligibility(lvl, effectiveEligible, rule, allocatedByPrize),
          };
        });

      return {
        zsmId,
        zsmName,
        BSM: bsmScopes,
        ASM: mapUpper('ASM', 1, asmRules[0] || null),
        RSM: mapUpper('RSM', 2, rsmRules[0] || null),
      };
    })
  );

  return {
    byLevel: {
      BSM: perZsm.map((z) => ({ zsm_id: z.zsmId, zsm_name: z.zsmName, scopes: z.BSM })),
      ASM: perZsm.map((z) => ({ zsm_id: z.zsmId, zsm_name: z.zsmName, scopes: z.ASM })),
      RSM: perZsm.map((z) => ({ zsm_id: z.zsmId, zsm_name: z.zsmName, scopes: z.RSM })),
    },
    dbName,
    fingerprint: gateFp,
    generation: gen,
    loanPattern: getLoanNumberRegex().source,
    loadedAt: Date.now(),
  };
}

/**
 * Returns campaign-wide base scope eligibility (without draw_batches status) across all active ZSMs
 * for assertLevelUnlocked(). Cached in memory and keyed to the DB fingerprint + generation.
 */
export async function getCampaignGateEligibility(
  rawPool: Pool,
  levels: DrawLevel[]
): Promise<Partial<Record<DrawLevel, CampaignLevelGateData[]>>> {
  lastUsedAt = Date.now();
  const { dbName, snapFp, gateFp } = await readGateFingerprint(rawPool);
  const now = Date.now();
  const pattern = getLoanNumberRegex().source;
  const cached = gateCacheByDb.get(dbName);
  let entry: GateCacheEntry;
  if (
    cached &&
    cached.generation === generation &&
    cached.fingerprint === gateFp &&
    cached.loanPattern === pattern &&
    now - cached.loadedAt < MAX_AGE_MS
  ) {
    entry = cached;
  } else {
    const gen = generation;
    const inflight = gateInflightByDb.get(dbName);
    if (inflight && inflight.generation === gen) {
      entry = await inflight.promise;
    } else {
      const promise = loadCampaignGateEligibility(rawPool, dbName, snapFp, gateFp, gen)
        .then((res) => {
          const prev = gateCacheByDb.get(dbName);
          if (!prev || res.loadedAt >= prev.loadedAt) gateCacheByDb.set(dbName, res);
          return res;
        })
        .finally(() => {
          const cur = gateInflightByDb.get(dbName);
          if (cur?.promise === promise) gateInflightByDb.delete(dbName);
        });
      gateInflightByDb.set(dbName, { generation: gen, promise });
      entry = await promise;
    }
  }

  const out: Partial<Record<DrawLevel, CampaignLevelGateData[]>> = {};
  for (const lvl of levels) {
    if (lvl === 'BSM' || lvl === 'ASM' || lvl === 'RSM') out[lvl] = entry.byLevel[lvl];
  }
  return out;
}
