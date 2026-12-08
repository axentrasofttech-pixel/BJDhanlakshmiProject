/**
 * Hierarchy Reporting & Analytics Service Layer
 * Phase H4.3 — Hierarchy Reports & Analytics Backend
 * 
 * Provides secure, read-only analytics strictly scoped to each role's operational territory.
 * Queries are scoped directly in SQL using delimiter-safe materialized paths (/59/61/63/65/).
 * Prevents aggregate inflation by utilizing domain-isolated queries and pre-aggregated subqueries.
 */

import { HierarchyUser, isDescendantPath } from './hierarchyAuth';
import { buildISTDateFilter } from '../../utils/timezone';
import { isRevenueAdjustmentEnabled, adjustRevenueAmount, getRevenueAdjustmentMultiplier } from '../systemSettingsService';
import { levelLabel } from '../../utils/levelLabels';

export interface DateRangeFilter {
  sql: string;
  params: any[];
  error?: string;
  startDate?: string;
  endDate?: string;
}

/**
 * Authoritative server-side date range parser.
 * Supports named ranges ('today', 'yesterday', 'last_7_days', 'last_30_days', 'this_month', 'previous_month')
 * and validated ISO date strings ('YYYY-MM-DD').
 * Evaluated strictly in Asia/Kolkata (IST) calendar day boundaries using half-open intervals.
 * All date parameters are parameterized (never concatenated raw).
 */
export function parseDateRangeFilter(query: any, column: string): DateRangeFilter {
  return buildISTDateFilter(query, column);
}

/**
 * Scopes retailer query to caller's territory.
 * BSM: r.bsm_id = ?
 * Hierarchy Managers (ZSM, RSM, ASM): JOIN hierarchy_users bsm ON r.bsm_id = bsm.id WHERE bsm.path LIKE CONCAT(?, '%')
 * Admin: Global (no restriction)
 */
export function buildRetailerScopeCondition(caller: HierarchyUser): { joinSql: string; whereSql: string; params: any[] } {
  if (caller.role === 'ADMIN') {
    return { joinSql: '', whereSql: "r.role = 'Retailer'", params: [] };
  }

  if (caller.role === 'BSM') {
    return { joinSql: '', whereSql: "r.role = 'Retailer' AND r.bsm_id = ?", params: [caller.id] };
  }

  return {
    joinSql: "JOIN hierarchy_users bsm ON r.bsm_id = bsm.id",
    whereSql: "r.role = 'Retailer' AND bsm.path LIKE CONCAT(?, '%')",
    params: [caller.path]
  };
}

interface ReportCacheEntry {
  data: any;
  expiresAt: number;
}
const reportMemoryCache = new Map<string, ReportCacheEntry>();

export function getReportCache(key: string): any | null {
  const entry = reportMemoryCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    reportMemoryCache.delete(key);
    return null;
  }
  return entry.data;
}

export function setReportCache(key: string, data: any, ttlSeconds: number = 20): void {
  if (reportMemoryCache.size > 500) {
    const oldest = reportMemoryCache.keys().next().value;
    if (oldest) reportMemoryCache.delete(oldest);
  }
  reportMemoryCache.set(key, { data, expiresAt: Date.now() + (ttlSeconds * 1000) });
}

export function invalidateReportCache(prefix?: string): void {
  if (!prefix) {
    reportMemoryCache.clear();
    return;
  }
  for (const k of reportMemoryCache.keys()) {
    if (k.startsWith(prefix)) reportMemoryCache.delete(k);
  }
}

/** Declared winners only: announced, not reverted (the batch join adds status = COMPLETED). */
export const DECLARED_WINNER_SQL = `w.announced = 1
       AND NOT EXISTS (SELECT 1 FROM winners_reverted wr WHERE wr.id = w.id)
       AND NOT EXISTS (SELECT 1 FROM winners_reverted wr2 WHERE wr2.coupon_id = w.coupon_id AND wr2.batch_id = w.batch_id)`;

const WINNER_SNAPSHOT_COLUMN: Record<string, string> = {
  ZSM: 'w.zsm_id',
  RSM: 'w.rsm_id',
  ASM: 'w.asm_id',
  BSM: 'w.bsm_id',
};

/** Winners of a member's subtree: the winner's snapshot at that member's level is the member. */
export function buildDeclaredWinnersScope(member: { id: number; role: string }): { sql: string; params: any[] } {
  const col = WINNER_SNAPSHOT_COLUMN[member.role];
  if (!col) return { sql: '', params: [] };
  return { sql: `AND ${col} = ?`, params: [member.id] };
}

/**
 * Whose subtree a report covers. Admin: `user_id` (any Diamond / Platinum / Gold / Silver member)
 * wins over `zsm_id` (a Diamond); neither or "ALL" = everything. Hierarchy users: always themselves.
 */
export async function resolveReportTarget(
  pool: any,
  caller: HierarchyUser,
  query: any = {}
): Promise<{ user: HierarchyUser } | { error: string; statusCode: number }> {
  const pick = (v: any) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim());
  const rawUser = pick(query.user_id);
  const rawZsm = pick(query.zsm_id);
  const raw = rawUser ?? rawZsm;

  if (caller.role !== 'ADMIN') {
    if (raw && raw.toUpperCase() !== 'ALL') {
      const id = parseInt(raw, 10);
      if (!isNaN(id) && id !== caller.id) {
        return { error: "Access denied. You cannot view other territories.", statusCode: 403 };
      }
    }
    return { user: caller };
  }
  if (!raw || raw.toUpperCase() === 'ALL') return { user: caller };

  const id = parseInt(raw, 10);
  if (isNaN(id) || id <= 0) {
    return { error: rawUser ? "Invalid user_id specified" : "Invalid Diamond ID specified", statusCode: 400 };
  }
  const [rows]: any = await pool.query(
    rawUser
      ? "SELECT id, role, name, full_name, phone, email, status, path FROM hierarchy_users WHERE id = ? AND role IN ('ZSM','RSM','ASM','BSM')"
      : "SELECT id, role, name, full_name, phone, email, status, path FROM hierarchy_users WHERE id = ? AND role = 'ZSM'",
    [id]
  );
  if (rows.length === 0) {
    return { error: rawUser ? "Hierarchy member not found" : "Diamond manager not found or inactive", statusCode: 404 };
  }
  return { user: rows[0] };
}

/**
 * 1. HIERARCHY OVERVIEW REPORT
 * Returns authorized territory metrics: role counts, shop status breakdown, distinct customers,
 * coupon breakdown, and sales/invoice metrics.
 * Multi-table aggregate inflation is strictly prevented by computing metrics in independent queries.
 */
export async function getHierarchyOverviewReport(pool: any, caller: HierarchyUser, query: any = {}) {
  // A. Date filters on creation timestamps
  const shopDate = parseDateRangeFilter(query, 'r.created_at');
  if (shopDate.error) return { error: shopDate.error, statusCode: 400 };

  const couponDate = parseDateRangeFilter(query, 'c.created_at');
  const invoiceDate = parseDateRangeFilter(query, 'i.created_at');

  const target = await resolveReportTarget(pool, caller, query);
  if ('error' in target) return target;
  const effectiveUser = target.user;

  const cacheKey = `overview:${effectiveUser.id}:${effectiveUser.role}:${JSON.stringify(query)}`;
  const cachedOverview = getReportCache(cacheKey);
  if (cachedOverview) {
    return cachedOverview;
  }

  const overview: any = {
    caller: {
      id: effectiveUser.id,
      role: effectiveUser.role,
      name: effectiveUser.name,
      full_name: (effectiveUser as any).full_name ?? null,
      phone: effectiveUser.phone,
      status: effectiveUser.status
    },
    hierarchy: {
      direct_children: 0,
      descendant_users: 0,
      zsm: 0,
      rsm: 0,
      asm: 0,
      bsm: 0
    },
    shops: {
      total: 0,
      active: 0,
      pending: 0,
      inactive: 0
    },
    customers: {
      total: 0
    },
    coupons: {
      total: 0,
      assigned: 0,
      available: 0,
      winners: 0
    },
    invoices: {
      total_invoices: 0,
      total_revenue: '0.00',
      paid_revenue: '0.00',
      balance_revenue: '0.00'
    }
  };

  // 1. Hierarchy User Counts (Promise)
  const hierarchyUserCountsPromise = (async () => {
    if (effectiveUser.role === 'ADMIN') {
      const [roleRows]: any = await pool.query(
        `SELECT role, COUNT(*) as count 
         FROM hierarchy_users 
         GROUP BY role`
      );
      for (const row of roleRows) {
        const count = Number(row.count);
        overview.hierarchy.descendant_users += count;
        if (row.role === 'ZSM') {
          overview.hierarchy.zsm = count;
          overview.hierarchy.direct_children = count;
        } else if (row.role === 'RSM') {
          overview.hierarchy.rsm = count;
        } else if (row.role === 'ASM') {
          overview.hierarchy.asm = count;
        } else if (row.role === 'BSM') {
          overview.hierarchy.bsm = count;
        }
      }
    } else if (effectiveUser.role === 'BSM') {
      overview.hierarchy.direct_children = 0;
      overview.hierarchy.descendant_users = 0;
      overview.hierarchy.bsm = 1;
    } else {
      if (effectiveUser.role === 'ZSM') overview.hierarchy.zsm = 1;
      if (effectiveUser.role === 'RSM') overview.hierarchy.rsm = 1;
      if (effectiveUser.role === 'ASM') overview.hierarchy.asm = 1;

      const [
        [[{ directCount }]],
        [descendantRows]
      ]: any = await Promise.all([
        pool.query("SELECT COUNT(*) as directCount FROM hierarchy_users WHERE parent_id = ?", [effectiveUser.id]),
        pool.query(
          `SELECT role, COUNT(*) as count 
           FROM hierarchy_users 
           WHERE path LIKE CONCAT(?, '%') AND id != ? 
           GROUP BY role`,
          [effectiveUser.path, effectiveUser.id]
        )
      ]);
      overview.hierarchy.direct_children = Number(directCount || 0);
      for (const row of descendantRows) {
        const count = Number(row.count);
        overview.hierarchy.descendant_users += count;
        if (row.role === 'RSM') overview.hierarchy.rsm += count;
        else if (row.role === 'ASM') overview.hierarchy.asm += count;
        else if (row.role === 'BSM') overview.hierarchy.bsm += count;
      }
    }
  })();

  // 2. Shop Counts (Promise)
  const shopScope = buildRetailerScopeCondition(effectiveUser);
  const shopCountsPromise = (async () => {
    const [shopRows]: any = await pool.query(
      `SELECT 
         COUNT(*) as total,
         SUM(CASE WHEN r.status IN ('Approved', 'Active') THEN 1 ELSE 0 END) as active,
         SUM(CASE WHEN r.status = 'Pending' THEN 1 ELSE 0 END) as pending,
         SUM(CASE WHEN r.status NOT IN ('Approved', 'Active', 'Pending') THEN 1 ELSE 0 END) as inactive
       FROM retailers r 
       ${shopScope.joinSql} 
       WHERE ${shopScope.whereSql} ${shopDate.sql}`,
      [...shopScope.params, ...shopDate.params]
    );
    if (shopRows.length > 0) {
      overview.shops.total = Number(shopRows[0].total || 0);
      overview.shops.active = Number(shopRows[0].active || 0);
      overview.shops.pending = Number(shopRows[0].pending || 0);
      overview.shops.inactive = Number(shopRows[0].inactive || 0);
    }
  })();

  // 3. Customers + issued coupons of the scope's shops, in one pass over customer_coupons.
  // customer_coupons.retailer_id is the shop of the coupon (set at issue time), so
  // "customers holding one of these shops' coupons" = DISTINCT cc.customer_id by cc.retailer_id.
  // Indexed (idx_cc_retailer) and ~4x faster than joining coupons on the varchar coupon id.
  const issued = { assigned: 0 };
  const customerCountPromise = (async () => {
    const [[row]]: any = await pool.query(
      `SELECT COUNT(DISTINCT cc.customer_id) AS customers, COUNT(*) AS assigned
       FROM customer_coupons cc
       JOIN retailers r ON r.id = cc.retailer_id
       ${shopScope.joinSql}
       WHERE ${shopScope.whereSql}`,
      [...shopScope.params]
    );
    overview.customers.total = Number(row?.customers || 0);
    issued.assigned = Number(row?.assigned || 0);
  })();

  // 4. Coupon Breakdown (Promise). Without a date filter: coupons of the scope's shops (index-only),
  // assigned = issued coupons from step 3, available = the rest. With a date filter (coupon
  // created_at) the assigned / available split is counted on those coupons directly.
  const couponBreakdownPromise = (async () => {
    const dated = Boolean(couponDate.sql);
    let couponSql = dated
      ? `
      SELECT 
        COUNT(*) as total,
        SUM(CASE WHEN cc.coupon_id IS NOT NULL THEN 1 ELSE 0 END) as assigned,
        SUM(CASE WHEN cc.coupon_id IS NULL THEN 1 ELSE 0 END) as available
      FROM coupons c
      JOIN retailers r ON c.retailer_id = r.id
      LEFT JOIN customer_coupons cc ON cc.coupon_id = c.id
    `
      : `
      SELECT COUNT(*) as total
      FROM coupons c
      JOIN retailers r ON c.retailer_id = r.id
    `;
    const couponParams: any[] = [];
    if (effectiveUser.role === 'ADMIN') {
      couponSql += ` WHERE r.role = 'Retailer' ${couponDate.sql}`;
      couponParams.push(...couponDate.params);
    } else if (effectiveUser.role === 'BSM') {
      couponSql += ` WHERE r.role = 'Retailer' AND r.bsm_id = ? ${couponDate.sql}`;
      couponParams.push(effectiveUser.id, ...couponDate.params);
    } else {
      couponSql += ` 
        JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
        WHERE r.role = 'Retailer' AND bsm.path LIKE CONCAT(?, '%') ${couponDate.sql}
      `;
      couponParams.push(effectiveUser.path, ...couponDate.params);
    }

    const [couponRows]: any = await pool.query(couponSql, couponParams);
    if (!dated) {
      await customerCountPromise;
      const total = Number(couponRows[0]?.total || 0);
      overview.coupons.total = total;
      overview.coupons.assigned = issued.assigned;
      overview.coupons.available = Math.max(0, total - issued.assigned);
      return;
    }
    if (couponRows.length > 0) {
      overview.coupons.total = Number(couponRows[0].total || 0);
      overview.coupons.assigned = Number(couponRows[0].assigned || 0);
      overview.coupons.available = Number(couponRows[0].available || 0);
    }
  })();

  // 4b. Prize winners: declared (announced, COMPLETED batch, not reverted), by the winner's
  // hierarchy snapshot taken at draw time (winners.bsm_id / asm_id / rsm_id / zsm_id).
  const winnersPromise = (async () => {
    const w = buildDeclaredWinnersScope(effectiveUser);
    const [[row]]: any = await pool.query(
      `SELECT COUNT(*) AS winners
       FROM winners w
       JOIN draw_batches db ON db.batch_id = w.batch_id AND db.status = 'COMPLETED'
       WHERE ${DECLARED_WINNER_SQL} ${w.sql}`,
      w.params
    );
    overview.coupons.winners = Number(row?.winners || 0);
  })();

  // 5. Invoices / Sales Totals (Promise)
  const invoicesPromise = (async () => {
    let invoiceSql = `
      SELECT 
        COUNT(*) as total_invoices,
        COALESCE(SUM(i.grand_total), 0) as total_revenue,
        COALESCE(SUM(i.paid), 0) as paid_revenue,
        COALESCE(SUM(i.balance), 0) as balance_revenue
      FROM invoices i
      JOIN retailers r ON i.retailer_id = r.id
    `;
    const invoiceParams: any[] = [];
    if (effectiveUser.role === 'ADMIN') {
      invoiceSql += ` WHERE r.role = 'Retailer' ${invoiceDate.sql}`;
      invoiceParams.push(...invoiceDate.params);
    } else if (effectiveUser.role === 'BSM') {
      invoiceSql += ` WHERE r.role = 'Retailer' AND r.bsm_id = ? ${invoiceDate.sql}`;
      invoiceParams.push(effectiveUser.id, ...invoiceDate.params);
    } else {
      invoiceSql += ` 
        JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
        WHERE r.role = 'Retailer' AND bsm.path LIKE CONCAT(?, '%') ${invoiceDate.sql}
      `;
      invoiceParams.push(effectiveUser.path, ...invoiceDate.params);
    }

    const [invoiceRows]: any = await pool.query(invoiceSql, invoiceParams);
    if (invoiceRows.length > 0) {
      const rawTotal = Number(invoiceRows[0].total_revenue || 0);
      const rawPaid = Number(invoiceRows[0].paid_revenue || 0);
      const rawBalance = Number(invoiceRows[0].balance_revenue || 0);
      const isAdjusted = isRevenueAdjustmentEnabled();
      const factor = getRevenueAdjustmentMultiplier();

      overview.invoices.total_invoices = Number(invoiceRows[0].total_invoices || 0);
      overview.invoices.total_revenue = isAdjusted ? (rawTotal * factor).toFixed(2) : rawTotal.toFixed(2);
      overview.invoices.paid_revenue = isAdjusted ? (rawPaid * factor).toFixed(2) : rawPaid.toFixed(2);
      overview.invoices.balance_revenue = isAdjusted ? (rawBalance * factor).toFixed(2) : rawBalance.toFixed(2);
      overview.invoices.is_revenue_adjusted = isAdjusted;
      overview.invoices.adjustment_factor = factor;
      overview.invoices.raw_total_revenue = rawTotal.toFixed(2);
      overview.invoices.raw_paid_revenue = rawPaid.toFixed(2);
      overview.invoices.raw_balance_revenue = rawBalance.toFixed(2);
    }
  })();

  // Run all 5 independent aggregate queries in parallel
  await Promise.all([
    hierarchyUserCountsPromise,
    shopCountsPromise,
    customerCountPromise,
    couponBreakdownPromise,
    winnersPromise,
    invoicesPromise
  ]);

  const result = {
    success: true,
    overview,
    shops: overview.shops,
    customers: overview.customers,
    coupons: overview.coupons,
    invoices: overview.invoices,
    hierarchy: overview.hierarchy,
    caller: overview.caller
  };

  setReportCache(cacheKey, result, 20);
  return result;
}

/**
 * 2. HIERARCHY PERFORMANCE REPORT
 * Aggregates performance by immediate subordinate:
 * Admin -> root ZSMs
 * ZSM -> child RSMs
 * RSM -> child ASMs
 * ASM -> child BSMs
 * BSM -> assigned shops
 */
export async function getHierarchyPerformanceReport(pool: any, caller: HierarchyUser, query: any = {}) {
  let childRole: string;
  let childrenQuery: string;
  let childrenParams: any[];

  const requestedRole = query?.role ? String(query.role).trim().toUpperCase() : null;
  const validRoles = ['ZSM', 'RSM', 'ASM', 'BSM', 'ALL', 'COMBINED'];

  if (caller.role === 'ADMIN') {
    childRole = requestedRole && validRoles.includes(requestedRole) ? requestedRole : 'ALL';
    if (childRole === 'ALL' || childRole === 'COMBINED') {
      childRole = 'ALL';
      childrenQuery = "SELECT id, role, name, phone, email, status, path FROM hierarchy_users WHERE role IN ('ZSM', 'RSM', 'ASM', 'BSM')";
      childrenParams = [];
    } else {
      childrenQuery = "SELECT id, role, name, phone, email, status, path FROM hierarchy_users WHERE role = ?";
      childrenParams = [childRole];
    }
  } else {
    // Caller is an operator (ZSM, RSM, ASM, BSM)
    if (!query || !query.role || typeof query.role !== 'string' || query.role.trim() === '') {
      return { error: "Role parameter is required for operator performance reports", statusCode: 400 };
    }

    const allowedSubRoles: Record<string, string[]> = {
      ZSM: ['RSM', 'ASM', 'BSM'],
      RSM: ['ASM', 'BSM'],
      ASM: ['BSM'],
      BSM: []
    };

    const allowed = allowedSubRoles[caller.role] || [];

    // If requestedRole is not a recognized hierarchy role
    if (!validRoles.includes(requestedRole!)) {
      return { error: `Invalid role parameter: ${requestedRole}`, statusCode: 400 };
    }

    if (requestedRole === 'ALL' || requestedRole === 'COMBINED') {
      if (allowed.length === 0) {
        return { error: `Access denied: ${caller.role} cannot view performance for subordinate roles`, statusCode: 403 };
      }
      childRole = 'ALL';
      childrenQuery = "SELECT id, role, name, phone, email, status, path FROM hierarchy_users WHERE role IN (?) AND path LIKE CONCAT(?, '%') AND id != ?";
      childrenParams = [allowed, caller.path, caller.id];
    } else {
      // If requestedRole is not in caller's allowed subordinate roles
      if (!allowed.includes(requestedRole!)) {
        return { error: `Access denied: ${caller.role} cannot view performance for role ${requestedRole}`, statusCode: 403 };
      }

      childRole = requestedRole!;
      childrenQuery = "SELECT id, role, name, phone, email, status, path FROM hierarchy_users WHERE role = ? AND path LIKE CONCAT(?, '%') AND id != ?";
      childrenParams = [childRole, caller.path, caller.id];
    }
  }

  // Filter subordinate officers by status if provided
  if (query?.status && ['Active', 'Inactive', 'Suspended'].includes(String(query.status).trim())) {
    childrenQuery += " AND status = ?";
    childrenParams.push(String(query.status).trim());
  }

  // Filter subordinate officers by search keyword if provided
  if (query?.search && typeof query.search === 'string' && query.search.trim() !== '') {
    childrenQuery += " AND (name LIKE ? OR phone LIKE ? OR email LIKE ?)";
    const term = `%${query.search.trim()}%`;
    childrenParams.push(term, term, term);
  }

  childrenQuery += " ORDER BY FIELD(role, 'ZSM', 'RSM', 'ASM', 'BSM'), id ASC";

  const perfCacheKey = `perf:${caller.id}:${childRole}:${JSON.stringify(query)}`;
  const cachedPerf = getReportCache(perfCacheKey);
  if (cachedPerf) {
    return cachedPerf;
  }

  const [children]: any = await pool.query(childrenQuery, childrenParams);
  if (children.length === 0) {
    const emptyResult = { success: true, groupBy: childRole!, items: [] };
    setReportCache(perfCacheKey, emptyResult, 20);
    return emptyResult;
  }

  // Optional date filtering for performance metrics (supports named range, custom date, or date range)
  const custDateFilter = parseDateRangeFilter(query, 'cc.assigned_at');
  const cpnDateFilter = parseDateRangeFilter(query, 'c.created_at');
  const invDateFilter = parseDateRangeFilter(query, 'i.created_at');
  const shopDateFilter = parseDateRangeFilter(query, 'r.created_at');

  const items: any[] = [];

  if (childRole === 'BSM') {
    // High-performance batch aggregation across all BSM children (4 parallel queries instead of N*4 sequential queries)
    const bsmIds = children.map((c: any) => c.id);
    const [
      [shopRows],
      [custRows],
      [cpnRows],
      [invRows]
    ]: any = await Promise.all([
      pool.query(
        `SELECT r.bsm_id,
           COUNT(*) as total_shops,
           SUM(CASE WHEN r.status IN ('Approved', 'Active') THEN 1 ELSE 0 END) as active_shops
         FROM retailers r
         WHERE r.role = 'Retailer' AND r.bsm_id IN (?) ${shopDateFilter.sql}
         GROUP BY r.bsm_id`,
        [bsmIds, ...shopDateFilter.params]
      ),
      pool.query(
        `SELECT r.bsm_id, COUNT(DISTINCT cc.customer_id) as total_customers
         FROM customer_coupons cc
         JOIN retailers r ON cc.retailer_id = r.id
         WHERE r.role = 'Retailer' AND r.bsm_id IN (?) ${custDateFilter.sql}
         GROUP BY r.bsm_id`,
        [bsmIds, ...custDateFilter.params]
      ),
      pool.query(
        `SELECT r.bsm_id, COUNT(*) as total_coupons 
         FROM coupons c
         JOIN retailers r ON c.retailer_id = r.id
         WHERE r.role = 'Retailer' AND r.bsm_id IN (?) ${cpnDateFilter.sql}
         GROUP BY r.bsm_id`,
        [bsmIds, ...cpnDateFilter.params]
      ),
      pool.query(
        `SELECT r.bsm_id,
           COUNT(*) as total_invoices
           ${caller.role === 'ADMIN' ? ', COALESCE(SUM(i.grand_total), 0) as total_revenue' : ''}
         FROM invoices i
         JOIN retailers r ON i.retailer_id = r.id
         WHERE r.role = 'Retailer' AND r.bsm_id IN (?) ${invDateFilter.sql}
         GROUP BY r.bsm_id`,
        [bsmIds, ...invDateFilter.params]
      )
    ]);

    const shopMap = new Map<number, any>();
    for (const r of shopRows) shopMap.set(r.bsm_id, r);

    const custMap = new Map<number, number>();
    for (const r of custRows) custMap.set(r.bsm_id, Number(r.total_customers || 0));

    const cpnMap = new Map<number, number>();
    for (const r of cpnRows) cpnMap.set(r.bsm_id, Number(r.total_coupons || 0));

    const invMap = new Map<number, any>();
    for (const r of invRows) invMap.set(r.bsm_id, r);

    const isAdjusted = isRevenueAdjustmentEnabled();
    const factor = getRevenueAdjustmentMultiplier();

    for (const child of children) {
      const s = shopMap.get(child.id);
      const inv = invMap.get(child.id);
      const rawRevenue = Number(inv?.total_revenue || 0);

      const item: any = {
        id: child.id,
        name: child.name,
        role: child.role,
        phone: child.phone,
        email: child.email,
        status: child.status,
        shops_count: Number(s?.total_shops || 0),
        active_shops_count: Number(s?.active_shops || 0),
        customers_count: custMap.get(child.id) || 0,
        coupons_count: cpnMap.get(child.id) || 0,
        invoices_count: Number(inv?.total_invoices || 0)
      };

      if (caller.role === 'ADMIN') {
        item.revenue = isAdjusted ? (rawRevenue * factor).toFixed(2) : rawRevenue.toFixed(2);
        item.is_revenue_adjusted = isAdjusted;
      }

      items.push(item);
    }
  } else {
    // For non-BSM officers (RSM, ASM), process children concurrently in parallel
    const childPromises = children.map(async (child: any) => {
      const [
        [[shopStats]],
        [[custStats]],
        [[cpnStats]],
        [[invStats]]
      ]: any = await Promise.all([
        pool.query(
          `SELECT 
             COUNT(*) as total_shops,
             SUM(CASE WHEN r.status IN ('Approved', 'Active') THEN 1 ELSE 0 END) as active_shops
           FROM retailers r
           JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
           WHERE r.role = 'Retailer' AND bsm.path LIKE CONCAT(?, '%') ${shopDateFilter.sql}`,
          [child.path, ...shopDateFilter.params]
        ),
        pool.query(
          `SELECT COUNT(DISTINCT cc.customer_id) as total_customers
           FROM customer_coupons cc
           JOIN retailers r ON cc.retailer_id = r.id
           JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
           WHERE r.role = 'Retailer' AND bsm.path LIKE CONCAT(?, '%') ${custDateFilter.sql}`,
          [child.path, ...custDateFilter.params]
        ),
        pool.query(
          `SELECT COUNT(*) as total_coupons 
           FROM coupons c
           JOIN retailers r ON c.retailer_id = r.id
           JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
           WHERE r.role = 'Retailer' AND bsm.path LIKE CONCAT(?, '%') ${cpnDateFilter.sql}`,
          [child.path, ...cpnDateFilter.params]
        ),
        caller.role === 'ADMIN'
          ? pool.query(
              `SELECT COUNT(*) as total_invoices, COALESCE(SUM(i.grand_total), 0) as total_revenue
               FROM invoices i
               JOIN retailers r ON i.retailer_id = r.id
               JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
               WHERE r.role = 'Retailer' AND bsm.path LIKE CONCAT(?, '%') ${invDateFilter.sql}`,
              [child.path, ...invDateFilter.params]
            )
          : pool.query(
              `SELECT COUNT(*) as total_invoices
               FROM invoices i
               JOIN retailers r ON i.retailer_id = r.id
               JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
               WHERE r.role = 'Retailer' AND bsm.path LIKE CONCAT(?, '%') ${invDateFilter.sql}`,
              [child.path, ...invDateFilter.params]
            )
      ]);

      const shopsCount = Number(shopStats?.total_shops || 0);
      const activeShopsCount = Number(shopStats?.active_shops || 0);
      const customersCount = Number(custStats?.total_customers || 0);
      const couponsCount = Number(cpnStats?.total_coupons || 0);
      const invoicesCount = Number(invStats?.total_invoices || 0);
      const revenue = Number(invStats?.total_revenue || 0);

      const item: any = {
        id: child.id,
        name: child.name,
        role: child.role,
        phone: child.phone,
        email: child.email,
        status: child.status,
        shops_count: shopsCount,
        active_shops_count: activeShopsCount,
        customers_count: customersCount,
        coupons_count: couponsCount,
        invoices_count: invoicesCount
      };

      if (caller.role === 'ADMIN') {
        const isAdjusted = isRevenueAdjustmentEnabled();
        const factor = getRevenueAdjustmentMultiplier();
        item.revenue = isAdjusted ? (revenue * factor).toFixed(2) : revenue.toFixed(2);
        item.is_revenue_adjusted = isAdjusted;
      }

      return item;
    });

    const resolvedItems = await Promise.all(childPromises);
    items.push(...resolvedItems);
  }

  const finalResult = {
    success: true,
    groupBy: childRole!,
    items
  };

  setReportCache(perfCacheKey, finalResult, 20);
  return finalResult;
}

/**
 * 3. SCOPED SHOP REPORT
 * Returns paginated shop listings strictly within caller territory.
 * Intersects filters with caller territory: if client passes ?bsm_id=..., checks that bsm belongs to caller subtree!
 */
export async function getScopedShopReports(pool: any, caller: HierarchyUser, options: any) {
  const { page = 1, limit = 20, offset = 0, sortBy = 'id', sortOrder = 'DESC', search, status, bsm_id, user_id, dateRange } = options;

  const whereClauses: string[] = ["(r.role = 'Retailer' OR r.role IS NULL)"];
  const params: any[] = [];
  let joinHierarchyBsm = "LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id";

  // Territory constraint
  if (caller.role === 'BSM') {
    whereClauses.push("r.bsm_id = ?");
    params.push(caller.id);
  } else if (caller.role !== 'ADMIN') {
    whereClauses.push("bsm.path LIKE CONCAT(?, '%')");
    params.push(caller.path);
  } else if (caller.role === 'ADMIN' && user_id) {
    const targetUserId = parseInt(user_id, 10);
    if (!isNaN(targetUserId) && targetUserId > 0) {
      const [uRows]: any = await pool.query("SELECT id, path, role FROM hierarchy_users WHERE id = ?", [targetUserId]);
      if (uRows.length > 0) {
        if (uRows[0].role === 'BSM') {
          whereClauses.push("r.bsm_id = ?");
          params.push(uRows[0].id);
        } else {
          whereClauses.push("bsm.path LIKE CONCAT(?, '%')");
          params.push(uRows[0].path);
        }
      }
    }
  }

  // Filter: bsm_id (if supplied by caller)
  if (bsm_id) {
    const targetBsmId = parseInt(bsm_id, 10);
    if (isNaN(targetBsmId) || targetBsmId <= 0) {
      return { error: "Invalid bsm_id: must be a positive integer", statusCode: 400 };
    }

    // Verify target BSM belongs to caller's territory
    if (caller.role === 'BSM') {
      if (targetBsmId !== caller.id) {
        return { error: `Access denied: Cannot query another ${levelLabel('BSM')}'s shops`, statusCode: 403 };
      }
    } else if (caller.role !== 'ADMIN') {
      const [targetBsm]: any = await pool.query(
        "SELECT id, path, role FROM hierarchy_users WHERE id = ?",
        [targetBsmId]
      );
      if (targetBsm.length === 0 || targetBsm[0].role !== 'BSM' || !isDescendantPath(targetBsm[0].path, caller.path)) {
        return { error: `Access denied: Target ${levelLabel('BSM')} is outside your operational territory`, statusCode: 403 };
      }
    }

    whereClauses.push("r.bsm_id = ?");
    params.push(targetBsmId);
  }

  // Filter: status
  if (status && typeof status === 'string' && status.trim() !== '') {
    whereClauses.push("r.status = ?");
    params.push(status.trim());
  }

  // Filter: search
  if (search && typeof search === 'string' && search.trim() !== '') {
    const term = `%${search.trim()}%`;
    whereClauses.push("(r.shop_name LIKE ? OR r.owner_name LIKE ? OR r.contact_no LIKE ? OR r.city LIKE ?)");
    params.push(term, term, term, term);
  }

  // Filter: date range
  if (dateRange && dateRange.sql) {
    whereClauses.push(dateRange.sql.replace(/^\s*AND\s+/, ''));
    params.push(...dateRange.params);
  }

  const whereSQL = `WHERE ${whereClauses.join(' AND ')}`;

  // Total count
  const [countRows]: any = await pool.query(
    `SELECT COUNT(*) as total 
     FROM retailers r 
     ${joinHierarchyBsm} 
     ${whereSQL}`,
    params
  );
  const total = Number(countRows[0]?.total || 0);

  // Sorting whitelist mapping
  const sortMap: Record<string, string> = {
    id: 'r.id',
    shop_name: 'r.shop_name',
    owner_name: 'r.owner_name',
    created_at: 'r.created_at',
    status: 'r.status',
    city: 'r.city'
  };
  const orderCol = sortMap[sortBy] || 'r.id';

  // 1) The page of shops; 2) their coupon / customer / invoice stats, aggregated for those shop ids
  // only (indexed by retailer_id) instead of grouping the whole tables on every request.
  const dataParams = [...params, limit, offset];
  const [shops]: any = await pool.query(
    `SELECT 
       r.id, r.retailer_ref_id, r.shop_name, r.owner_name, r.contact_no, r.email,
       r.address, r.city, r.state, r.district, r.taluka, r.pin,
       r.status, r.payment_status, r.event_fees, r.coupon_limit, r.extra_coupon_limit, r.created_at, r.bsm_id,
       bsm.name as bsm_name, bsm.phone as bsm_phone
     FROM retailers r
     ${joinHierarchyBsm}
     ${whereSQL}
     ORDER BY ${orderCol} ${sortOrder}
     LIMIT ? OFFSET ?`,
    dataParams
  );

  const shopIds: number[] = shops.map((r: any) => Number(r.id));
  if (shopIds.length > 0) {
    const [[cRows], [custRows], [invRows]]: any = await Promise.all([
      pool.query(
        `SELECT retailer_id, COUNT(*) as total_coupons,
                SUM(CASE WHEN status = 'Assigned' THEN 1 ELSE 0 END) as issued_coupons
         FROM coupons WHERE retailer_id IN (?) GROUP BY retailer_id`,
        [shopIds]
      ),
      pool.query(
        `SELECT retailer_id, COUNT(DISTINCT customer_id) as total_customers
         FROM customer_coupons WHERE retailer_id IN (?) GROUP BY retailer_id`,
        [shopIds]
      ),
      pool.query(
        `SELECT retailer_id, COUNT(*) as total_invoices, SUM(grand_total) as total_revenue
         FROM invoices WHERE retailer_id IN (?) GROUP BY retailer_id`,
        [shopIds]
      ),
    ]);
    const byShop = (rows: any[]) => new Map<number, any>(rows.map((x: any) => [Number(x.retailer_id), x]));
    const cMap = byShop(cRows), custMap = byShop(custRows), invMap = byShop(invRows);
    for (const sh of shops) {
      const id = Number(sh.id);
      sh.coupon_count = Number(cMap.get(id)?.total_coupons || 0);
      sh.issued_coupon_count = Number(cMap.get(id)?.issued_coupons || 0);
      sh.customer_count = Number(custMap.get(id)?.total_customers || 0);
      sh.invoice_count = Number(invMap.get(id)?.total_invoices || 0);
      sh.total_revenue = Number(invMap.get(id)?.total_revenue || 0);
    }
  }

  const isAdjusted = isRevenueAdjustmentEnabled();
  const factor = getRevenueAdjustmentMultiplier();
  const mappedShops = shops.map((s: any) => ({
    ...s,
    coupon_count: Math.max(
      Number(s.coupon_limit || 0) + Number(s.extra_coupon_limit || 0),
      Number(s.coupon_count || 0)
    ),
    issued_coupon_count: Number(s.issued_coupon_count || 0),
    issued_coupons: Number(s.issued_coupon_count || 0),
    issuedCoupons: Number(s.issued_coupon_count || 0),
    customer_count: Number(s.customer_count),
    invoice_count: Number(s.invoice_count),
    total_revenue: isAdjusted ? (Number(s.total_revenue) * factor).toFixed(2) : Number(s.total_revenue).toFixed(2),
    is_revenue_adjusted: isAdjusted
  }));

  return {
    success: true,
    data: mappedShops,
    shops: mappedShops,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    }
  };
}

/**
 * 4. SCOPED SHOP DETAIL
 * Returns detailed view of a single shop with coupon stats and invoices.
 */
export async function getScopedShopDetail(pool: any, caller: HierarchyUser, shopId: number) {
  const [rows]: any = await pool.query(
    `SELECT 
       r.id, r.retailer_ref_id, r.shop_name, r.owner_name, r.contact_no, r.email,
       r.address, r.city, r.state, r.district, r.taluka, r.pin,
       r.status, r.payment_status, r.event_fees, r.gst_amount, r.total_payable,
       r.coupon_limit, r.extra_coupon_limit,
       r.created_at, r.bsm_id,
       bsm.name as bsm_name, bsm.phone as bsm_phone, bsm.path as bsm_path
     FROM retailers r
     LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
     WHERE r.id = ? AND r.role = 'Retailer'`,
    [shopId]
  );

  if (rows.length === 0) {
    return { error: "Shop not found", statusCode: 404 };
  }

  const shop = rows[0];

  // Authorization check
  if (caller.role !== 'ADMIN') {
    if (caller.role === 'BSM') {
      if (shop.bsm_id !== caller.id) {
        return { error: "Access denied: Shop does not belong to your territory", statusCode: 403 };
      }
    } else {
      // ZSM, RSM, ASM
      if (!shop.bsm_path || !isDescendantPath(shop.bsm_path, caller.path)) {
        return { error: "Access denied: Shop is outside your operational territory", statusCode: 403 };
      }
    }
  }

  // Fetch shop coupons summary from coupons and customer_coupons tables
  const [[couponStats]]: any = await pool.query(
    `SELECT 
       COUNT(*) as total,
       SUM(CASE WHEN cc.coupon_id IS NOT NULL THEN 1 ELSE 0 END) as assigned,
       SUM(CASE WHEN cc.coupon_id IS NULL THEN 1 ELSE 0 END) as available
     FROM coupons c
     LEFT JOIN customer_coupons cc ON cc.coupon_id = c.id
     WHERE c.retailer_id = ?`,
    [shopId]
  );
  // Prize winners of this shop: declared winners on the shop's coupons (coupons.is_winner is not kept)
  const [[shopWinners]]: any = await pool.query(
    `SELECT COUNT(*) AS winners
     FROM winners w
     JOIN coupons c ON c.id = w.coupon_id
     JOIN draw_batches db ON db.batch_id = w.batch_id AND db.status = 'COMPLETED'
     WHERE c.retailer_id = ? AND ${DECLARED_WINNER_SQL}`,
    [shopId]
  );
  couponStats.winners = Number(shopWinners?.winners || 0);

  // Authoritative total allocated coupons:
  // Higher of retailer's allocated limits (coupon_limit + extra_coupon_limit) or coupons inventory count
  const allocatedLimit = Math.max(
    Number(shop.coupon_limit || 0) + Number(shop.extra_coupon_limit || 0),
    Number(couponStats?.total || 0)
  );
  const assignedCoupons = Number(couponStats?.assigned || 0);
  const availableCoupons = Math.max(0, allocatedLimit - assignedCoupons);

  // Fetch distinct customers assigned to this shop
  const [[custStats]]: any = await pool.query(
    `SELECT COUNT(DISTINCT cc.customer_id) as total_customers 
     FROM customer_coupons cc
     LEFT JOIN coupons c ON cc.coupon_id = c.id
     WHERE (c.retailer_id = ? OR cc.retailer_id = ?)`,
    [shopId, shopId]
  );

  // Fetch invoices for this shop
  const [invoices]: any = await pool.query(
    `SELECT id, invoice_no, date, qty, amount, total_amount, gst, grand_total, paid, balance, created_at 
     FROM invoices 
     WHERE retailer_id = ? 
     ORDER BY id DESC`,
    [shopId]
  );

  const { bsm_path, ...safeShop } = shop;

  return {
    success: true,
    shop: {
      ...safeShop,
      coupons: {
        total: allocatedLimit,
        allocated: allocatedLimit,
        assigned: assignedCoupons,
        available: availableCoupons,
        winners: Number(couponStats?.winners || 0)
      },
      customers_count: Number(custStats?.total_customers || 0),
      invoices
    }
  };
}

/**
 * 5. SCOPED CUSTOMER REPORT
 * Derives customers from: customer -> customer_coupons -> coupons -> retailers -> bsm
 * Prevents duplicates via DISTINCT.
 */
export async function getScopedCustomerReports(pool: any, caller: HierarchyUser, options: any) {
  const { page = 1, limit = 20, offset = 0, sortBy = 'id', sortOrder = 'DESC', search, bsm_id, user_id, shop_id, dateRange } = options;

  const whereClauses: string[] = ["(r.role = 'Retailer' OR r.role IS NULL)"];
  const params: any[] = [];

  // Scoping
  if (caller.role === 'BSM') {
    whereClauses.push("r.bsm_id = ?");
    params.push(caller.id);
  } else if (caller.role !== 'ADMIN') {
    whereClauses.push("bsm.path LIKE CONCAT(?, '%')");
    params.push(caller.path);
  } else if (caller.role === 'ADMIN' && user_id) {
    const targetUserId = parseInt(user_id, 10);
    if (!isNaN(targetUserId) && targetUserId > 0) {
      const [uRows]: any = await pool.query("SELECT id, path, role FROM hierarchy_users WHERE id = ?", [targetUserId]);
      if (uRows.length > 0) {
        if (uRows[0].role === 'BSM') {
          whereClauses.push("r.bsm_id = ?");
          params.push(uRows[0].id);
        } else {
          whereClauses.push("bsm.path LIKE CONCAT(?, '%')");
          params.push(uRows[0].path);
        }
      }
    }
  }

  // Filter: shop_id
  if (shop_id) {
    const targetShopId = parseInt(shop_id, 10);
    if (!isNaN(targetShopId) && targetShopId > 0) {
      whereClauses.push("cc.retailer_id = ?");
      params.push(targetShopId);
    }
  }

  // Filter: bsm_id
  if (bsm_id) {
    const targetBsmId = parseInt(bsm_id, 10);
    if (isNaN(targetBsmId) || targetBsmId <= 0) {
      return { error: "Invalid bsm_id: must be a positive integer", statusCode: 400 };
    }

    if (caller.role === 'BSM') {
      if (targetBsmId !== caller.id) {
        return { error: `Access denied: Cannot query another ${levelLabel('BSM')}'s customers`, statusCode: 403 };
      }
    } else if (caller.role !== 'ADMIN') {
      const [targetBsm]: any = await pool.query(
        "SELECT id, path, role FROM hierarchy_users WHERE id = ?",
        [targetBsmId]
      );
      if (targetBsm.length === 0 || targetBsm[0].role !== 'BSM' || !isDescendantPath(targetBsm[0].path, caller.path)) {
        return { error: `Access denied: Target ${levelLabel('BSM')} is outside your operational territory`, statusCode: 403 };
      }
    }
    whereClauses.push("r.bsm_id = ?");
    params.push(targetBsmId);
  }

  // Search filter
  if (search && typeof search === 'string' && search.trim() !== '') {
    const term = `%${search.trim()}%`;
    whereClauses.push("(cust.name LIKE ? OR cust.mobile LIKE ? OR cc.loan_number LIKE ?)");
    params.push(term, term, term);
  }

  // Date range filter on customer creation or coupon assignment
  if (dateRange && dateRange.sql) {
    whereClauses.push(dateRange.sql.replace(/^\s*AND\s+/, ''));
    params.push(...dateRange.params);
  }

  const whereSQL = `WHERE ${whereClauses.join(' AND ')}`;

  // Count distinct customers matching filters (customers table joined only when a filter needs it)
  const needsCustomerTable = whereSQL.includes('cust.');
  const countPromise = pool.query(
    needsCustomerTable
      ? `SELECT COUNT(DISTINCT cust.id) as total
     FROM customers cust
     JOIN customer_coupons cc ON cc.customer_id = cust.id
     JOIN retailers r ON cc.retailer_id = r.id
     LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
     ${whereSQL}`
      : `SELECT COUNT(DISTINCT cc.customer_id) as total
     FROM customer_coupons cc
     JOIN retailers r ON cc.retailer_id = r.id
     LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
     ${whereSQL}`,
    params
  );

  // Sorting
  const sortMap: Record<string, string> = {
    id: 'cust.id',
    name: 'cust.name',
    mobile: 'cust.mobile',
    created_at: 'cust.created_at'
  };
  const orderCol = sortMap[sortBy] || 'cust.id';

  // 1) The page of customer ids; 2) their aggregated coupons / shops (only those ids).
  // Default sort (customer id) without customer filters: no customers-table join needed.
  const idsFromCouponsOnly = !needsCustomerTable && orderCol === 'cust.id';
  const idsPromise = pool.query(
    idsFromCouponsOnly
      ? `SELECT cc.customer_id AS id
     FROM customer_coupons cc
     JOIN retailers r ON cc.retailer_id = r.id
     LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
     ${whereSQL}
     GROUP BY cc.customer_id
     ORDER BY cc.customer_id ${sortOrder}
     LIMIT ? OFFSET ?`
      : `SELECT cust.id
     FROM customers cust
     JOIN customer_coupons cc ON cc.customer_id = cust.id
     JOIN retailers r ON cc.retailer_id = r.id
     LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
     ${whereSQL}
     GROUP BY cust.id
     ORDER BY ${orderCol} ${sortOrder}
     LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  const [[countRows], [idRows]]: any = await Promise.all([countPromise, idsPromise]);
  const total = Number(countRows[0]?.total || 0);
  const pageIds: number[] = idRows.map((x: any) => Number(x.id));
  const dataParams = [...params, pageIds.length ? pageIds : [0]];
  const [customers]: any = await pool.query(
    `SELECT 
       cust.id, cust.name, cust.mobile, cust.is_disqualified, cust.created_at,
       COUNT(DISTINCT cc.coupon_id) as coupon_count,
       COALESCE(SUM(cc.amount), 0) as shopping_amount,
       GROUP_CONCAT(DISTINCT cc.loan_number SEPARATOR ', ') as loan_numbers,
       GROUP_CONCAT(DISTINCT r.shop_name SEPARATOR ', ') as shop_names,
       GROUP_CONCAT(DISTINCT r.id SEPARATOR ',') as shop_ids,
       GROUP_CONCAT(DISTINCT bsm.name SEPARATOR ', ') as bsm_names
     FROM customers cust
     JOIN customer_coupons cc ON cc.customer_id = cust.id
     JOIN retailers r ON cc.retailer_id = r.id
     LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
     ${whereSQL} AND cust.id IN (?)
     GROUP BY cust.id, cust.name, cust.mobile, cust.is_disqualified, cust.created_at
     ORDER BY ${orderCol} ${sortOrder}`,
    dataParams
  );

  const mappedCust = customers.map((c: any) => ({
    id: c.id,
    name: c.name,
    mobile: c.mobile,
    loan_numbers: c.loan_numbers || null,
    shopping_amount: Number(c.shopping_amount || 0).toFixed(2),
    is_disqualified: Boolean(c.is_disqualified),
    created_at: c.created_at,
    coupon_count: Number(c.coupon_count),
    shop_names: c.shop_names,
    shop_ids: c.shop_ids ? c.shop_ids.split(',').map(Number) : [],
    bsm_names: c.bsm_names
  }));

  return {
    success: true,
    data: mappedCust,
    customers: mappedCust,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    }
  };
}

/**
 * 6. SCOPED CUSTOMER DETAIL
 * Returns detailed customer view with associated coupons and shops inside caller's territory.
 */
export async function getScopedCustomerDetail(pool: any, caller: HierarchyUser, customerId: number) {
  // 1. Check if customer exists globally
  const [custRows]: any = await pool.query(
    "SELECT id, name, mobile, is_disqualified, created_at FROM customers WHERE id = ?",
    [customerId]
  );
  if (custRows.length === 0) {
    return { error: "Customer not found", statusCode: 404 };
  }
  const customer = custRows[0];

  // 2. Fetch coupons belonging to caller's territory
  const whereClauses: string[] = ["cc.customer_id = ?", "r.role = 'Retailer'"];
  const params: any[] = [customerId];

  if (caller.role === 'BSM') {
    whereClauses.push("r.bsm_id = ?");
    params.push(caller.id);
  } else if (caller.role !== 'ADMIN') {
    whereClauses.push("bsm.path LIKE CONCAT(?, '%')");
    params.push(caller.path);
  }

  const [coupons]: any = await pool.query(
    `SELECT 
       cp.id as coupon_id, cp.serial_no, cp.status, cp.is_winner, cp.expiry,
       cp.location_id, l.location_name,
       cc.assigned_at, cc.amount, cc.loan_number,
       r.id as shop_id, r.shop_name, r.owner_name, r.contact_no,
       bsm.id as bsm_id, bsm.name as bsm_name
     FROM customer_coupons cc
     JOIN coupons cp ON cc.coupon_id = cp.id
     LEFT JOIN locations l ON cp.location_id = l.id
     JOIN retailers r ON cp.retailer_id = r.id
     LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
     WHERE ${whereClauses.join(' AND ')}
     ORDER BY cc.assigned_at DESC`,
    params
  );

  // If non-admin has 0 coupons linked in their territory for this customer:
  if (caller.role !== 'ADMIN' && coupons.length === 0) {
    return { error: "Access denied: Customer is outside your operational territory", statusCode: 403 };
  }

  return {
    success: true,
    customer: {
      ...customer,
      is_disqualified: Boolean(customer.is_disqualified),
      total_coupons: coupons.length,
      coupons
    }
  };
}

/**
 * 7. SCOPED COUPON REPORT
 * Returns aggregated coupon metrics and paginated coupon listings within caller territory.
 */
export async function getScopedCouponReports(pool: any, caller: HierarchyUser, options: any) {
  const {
    page = 1,
    limit = 20,
    offset = 0,
    sortBy = 'created_at',
    sortOrder = 'DESC',
    search,
    status,
    bsm_id,
    shop_id,
    location_id,
    dateRange,
    date_filter,
    range,
    date,
    start_date,
    end_date
  } = options;

  const whereClauses: string[] = ["(r.role = 'Retailer' OR r.role IS NULL)"];
  const params: any[] = [];

  // Scoping
  if (caller.role === 'BSM') {
    whereClauses.push("r.bsm_id = ?");
    params.push(caller.id);
  } else if (caller.role !== 'ADMIN') {
    whereClauses.push("bsm.path LIKE CONCAT(?, '%')");
    params.push(caller.path);
  } else if (caller.role === 'ADMIN' && options.user_id) {
    const targetUserId = parseInt(options.user_id, 10);
    if (!isNaN(targetUserId) && targetUserId > 0) {
      const [uRows]: any = await pool.query("SELECT id, path, role FROM hierarchy_users WHERE id = ?", [targetUserId]);
      if (uRows.length > 0) {
        if (uRows[0].role === 'BSM') {
          whereClauses.push("r.bsm_id = ?");
          params.push(uRows[0].id);
        } else {
          whereClauses.push("bsm.path LIKE CONCAT(?, '%')");
          params.push(uRows[0].path);
        }
      }
    }
  }

  // Filter: shop_id
  if (shop_id) {
    const targetShopId = parseInt(shop_id, 10);
    if (!isNaN(targetShopId) && targetShopId > 0) {
      whereClauses.push("c.retailer_id = ?");
      params.push(targetShopId);
    }
  }

  // Filter: bsm_id
  if (bsm_id) {
    const targetBsmId = parseInt(bsm_id, 10);
    if (isNaN(targetBsmId) || targetBsmId <= 0) {
      return { error: "Invalid bsm_id: must be a positive integer", statusCode: 400 };
    }

    if (caller.role === 'BSM') {
      if (targetBsmId !== caller.id) {
        return { error: `Access denied: Cannot query another ${levelLabel('BSM')}'s coupons`, statusCode: 403 };
      }
    } else if (caller.role !== 'ADMIN') {
      const [targetBsm]: any = await pool.query(
        "SELECT id, path, role FROM hierarchy_users WHERE id = ?",
        [targetBsmId]
      );
      if (targetBsm.length === 0 || targetBsm[0].role !== 'BSM' || !isDescendantPath(targetBsm[0].path, caller.path)) {
        return { error: `Access denied: Target ${levelLabel('BSM')} is outside your operational territory`, statusCode: 403 };
      }
    }
    whereClauses.push("r.bsm_id = ?");
    params.push(targetBsmId);
  }

  // Filter: location_id (Territory Filter with backend authorization)
  if (location_id !== undefined && location_id !== null && String(location_id).trim() !== '' && String(location_id).toLowerCase() !== 'all') {
    const targetLocationId = parseInt(String(location_id), 10);
    if (isNaN(targetLocationId) || targetLocationId <= 0) {
      return { error: "Invalid location_id: must be a positive integer", statusCode: 400 };
    }

    if (caller.role === 'ZSM') {
      const [locRows]: any = await pool.query(
        "SELECT id FROM locations WHERE id = ? AND zsm_id = ? AND status = 'active'",
        [targetLocationId, caller.id]
      );
      if (locRows.length === 0) {
        return { error: "Access denied: Territory is outside your authorized scope", statusCode: 403 };
      }
    } else if (caller.role === 'RSM' || caller.role === 'ASM') {
      const [locRows]: any = await pool.query(
        `SELECT DISTINCT l.id 
         FROM locations l 
         JOIN bsm_locations bl ON l.id = bl.location_id 
         JOIN hierarchy_users bsm ON bl.bsm_id = bsm.id 
         WHERE l.id = ? AND bsm.path LIKE CONCAT(?, '%') AND l.status = 'active'`,
        [targetLocationId, caller.path]
      );
      if (locRows.length === 0) {
        return { error: "Access denied: Territory is outside your operational territory", statusCode: 403 };
      }
    } else if (caller.role === 'BSM') {
      const [locRows]: any = await pool.query(
        `SELECT DISTINCT l.id 
         FROM locations l 
         JOIN bsm_locations bl ON l.id = bl.location_id 
         WHERE l.id = ? AND bl.bsm_id = ? AND l.status = 'active'`,
        [targetLocationId, caller.id]
      );
      if (locRows.length === 0) {
        return { error: "Access denied: Territory is outside your operational territory", statusCode: 403 };
      }
    }

    whereClauses.push("COALESCE(c.location_id, r.location_id) = ?");
    params.push(targetLocationId);
  }

  // Filter: search (coupon id/serial_no or customer mobile/name or shop name)
  if (search && typeof search === 'string' && search.trim() !== '') {
    const term = `%${search.trim()}%`;
    whereClauses.push("(c.id LIKE ? OR c.serial_no LIKE ? OR r.shop_name LIKE ? OR cust.name LIKE ? OR cust.mobile LIKE ?)");
    params.push(term, term, term, term, term);
  }

  // Date filtering logic (IST timezone half-open intervals)
  const normalizedStatus = (status && typeof status === 'string') ? status.trim().toUpperCase() : '';
  const hasDateQuery = Boolean(
    date_filter || range || date || start_date || end_date ||
    (options.startDate || options.endDate || options.from || options.to)
  );

  let dateFilterResult: any = null;
  if (hasDateQuery) {
    dateFilterResult = buildISTDateFilter({
      date_filter,
      range,
      date,
      start_date: start_date || options.startDate,
      end_date: end_date || options.endDate
    }, 'dummy');

    if (dateFilterResult.error) {
      return { error: dateFilterResult.error, statusCode: 400 };
    }
  } else if (dateRange && dateRange.sql) {
    whereClauses.push(dateRange.sql.replace(/^\s*AND\s+/, ''));
    params.push(...dateRange.params);
  }

  if (dateFilterResult && dateFilterResult.params && dateFilterResult.params.length > 0) {
    const dateParams = dateFilterResult.params;
    if (normalizedStatus === 'GENERATED') {
      // Generated coupons filtered using generation date (c.created_at)
      if (dateParams.length === 2) {
        whereClauses.push("c.created_at >= ? AND c.created_at < ?");
        params.push(dateParams[0], dateParams[1]);
      } else if (dateFilterResult.sql.includes('>=')) {
        whereClauses.push("c.created_at >= ?");
        params.push(dateParams[0]);
      } else if (dateFilterResult.sql.includes('<')) {
        whereClauses.push("c.created_at < ?");
        params.push(dateParams[0]);
      }
    } else if (normalizedStatus === 'ASSIGNED') {
      // Assigned coupons filtered using customer assignment date (cc.assigned_at)
      if (dateParams.length === 2) {
        whereClauses.push("cc.assigned_at >= ? AND cc.assigned_at < ?");
        params.push(dateParams[0], dateParams[1]);
      } else if (dateFilterResult.sql.includes('>=')) {
        whereClauses.push("cc.assigned_at >= ?");
        params.push(dateParams[0]);
      } else if (dateFilterResult.sql.includes('<')) {
        whereClauses.push("cc.assigned_at < ?");
        params.push(dateParams[0]);
      }
    } else {
      // For All Statuses, apply date filter consistently to coupon lifecycle date:
      // cc.assigned_at for customer-assigned coupons; c.created_at for unassigned (generated) coupons
      if (dateParams.length === 2) {
        whereClauses.push("((cc.coupon_id IS NOT NULL AND cc.assigned_at >= ? AND cc.assigned_at < ?) OR (cc.coupon_id IS NULL AND c.created_at >= ? AND c.created_at < ?))");
        params.push(dateParams[0], dateParams[1], dateParams[0], dateParams[1]);
      } else if (dateFilterResult.sql.includes('>=')) {
        whereClauses.push("((cc.coupon_id IS NOT NULL AND cc.assigned_at >= ?) OR (cc.coupon_id IS NULL AND c.created_at >= ?))");
        params.push(dateParams[0], dateParams[0]);
      } else if (dateFilterResult.sql.includes('<')) {
        whereClauses.push("((cc.coupon_id IS NOT NULL AND cc.assigned_at < ?) OR (cc.coupon_id IS NULL AND c.created_at < ?))");
        params.push(dateParams[0], dateParams[0]);
      }
    }
  }

  // Base clauses without status filter (for territory-wide summary metrics)
  const baseWhereClauses = [...whereClauses];
  const baseParams = [...params];

  // Data clauses including customer assignment status filter
  const dataWhereClauses = [...whereClauses];
  const dataParams = [...params];

  // Filter: status ('Assigned' | 'Generated', case-insensitive)
  // Strictly based on actual customer assignment in customer_coupons
  if (normalizedStatus === 'ASSIGNED') {
    // Coupon has been assigned to a customer
    dataWhereClauses.push("cc.coupon_id IS NOT NULL");
  } else if (normalizedStatus === 'GENERATED') {
    // Coupon has NOT been assigned to any customer
    dataWhereClauses.push("cc.coupon_id IS NULL");
  }

  const baseWhereSQL = `WHERE ${baseWhereClauses.join(' AND ')}`;
  const dataWhereSQL = `WHERE ${dataWhereClauses.join(' AND ')}`;

  const shouldSkipSummary = Boolean(options.skip_summary || options.skipSummary);
  let total = 0;
  let assigned = 0;
  let available = 0;
  let winners = 0;
  let paginationTotal = 0;

  if (shouldSkipSummary) {
    paginationTotal = limit;
  } else {
    // Check short-lived cache for summary counts (30s TTL)
    const summaryCacheKey = `cpn_summary:${caller.id}:${JSON.stringify(baseParams)}`;
    let summaryData = getReportCache(summaryCacheKey);

    if (!summaryData) {
      // Only join customers table if search is provided
      const custJoinForSummary = (search && typeof search === 'string' && search.trim() !== '')
        ? "LEFT JOIN customers cust ON cc.customer_id = cust.id"
        : "";

      const [summaryRows]: any = await pool.query(
        `SELECT 
           COUNT(*) as total,
           SUM(CASE WHEN cc.coupon_id IS NOT NULL THEN 1 ELSE 0 END) as assigned,
           SUM(CASE WHEN cc.coupon_id IS NULL THEN 1 ELSE 0 END) as available,
           SUM(CASE WHEN c.is_winner = 1 THEN 1 ELSE 0 END) as winners
         FROM coupons c
         JOIN retailers r ON c.retailer_id = r.id
         LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
         LEFT JOIN customer_coupons cc ON cc.coupon_id = c.id
         ${custJoinForSummary}
         ${baseWhereSQL}`,
        baseParams
      );

      summaryData = {
        total: Number(summaryRows[0]?.total || 0),
        assigned: Number(summaryRows[0]?.assigned || 0),
        available: Number(summaryRows[0]?.available || 0),
        winners: Number(summaryRows[0]?.winners || 0)
      };
      setReportCache(summaryCacheKey, summaryData, 30);
    }

    total = summaryData.total;
    assigned = summaryData.assigned;
    available = summaryData.available;
    winners = summaryData.winners;
    paginationTotal = total;

    // Pagination total count respecting active status filter
    if (dataWhereClauses.length !== baseWhereClauses.length) {
      const filteredCacheKey = `cpn_filtered_total:${caller.id}:${JSON.stringify(dataParams)}`;
      let filteredTotal = getReportCache(filteredCacheKey);
      if (filteredTotal === null) {
        const custJoinForCount = (search && typeof search === 'string' && search.trim() !== '')
          ? "LEFT JOIN customers cust ON cc.customer_id = cust.id"
          : "";
        const [countRows]: any = await pool.query(
          `SELECT COUNT(*) as filtered_total
           FROM coupons c
           JOIN retailers r ON c.retailer_id = r.id
           LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
           LEFT JOIN customer_coupons cc ON cc.coupon_id = c.id
           ${custJoinForCount}
           ${dataWhereSQL}`,
          dataParams
        );
        filteredTotal = Number(countRows[0]?.filtered_total || 0);
        setReportCache(filteredCacheKey, filteredTotal, 30);
      }
      paginationTotal = filteredTotal;
    }
  }

  // Sorting
  const sortMap: Record<string, string> = {
    id: 'c.id',
    created_at: 'c.created_at',
    assigned_at: 'cc.assigned_at',
    status: 'computed_status',
    shop_name: 'r.shop_name'
  };
  const orderCol = sortMap[sortBy] || 'c.created_at';

  // Paginated list
  const queryDataParams = [...dataParams, limit, offset];
  let coupons: any[] = [];

  // Deferred join optimization for default created_at DESC sort when not performing complex multi-field LIKE search
  const isDefaultSort = (orderCol === 'c.created_at' && sortOrder.toUpperCase() === 'DESC');
  const hasTextSearch = Boolean(search && typeof search === 'string' && search.trim() !== '');

  if (isDefaultSort && !hasTextSearch) {
    const needsCcJoinInSubquery = normalizedStatus === 'ASSIGNED' || normalizedStatus === 'GENERATED' || Boolean(dateFilterResult);
    const subCcJoin = needsCcJoinInSubquery ? "LEFT JOIN customer_coupons cc ON cc.coupon_id = c.id" : "";

    const [rows]: any = await pool.query(
      `SELECT 
         c.id, c.serial_no, c.status as raw_status,
         CASE WHEN cc.coupon_id IS NOT NULL THEN 'ASSIGNED' ELSE 'GENERATED' END as computed_status,
         c.is_winner, c.expiry, c.created_at,
         c.location_id, l.location_name,
         c.bsm_id as historical_bsm_id,
         r.id as shop_id, r.shop_name, r.owner_name,
         bsm.id as bsm_id, bsm.name as bsm_name,
         cust.id as customer_id, cust.name as customer_name, cust.mobile as customer_mobile,
         cc.loan_number,
         cc.assigned_at
       FROM (
         SELECT c.id
         FROM coupons c FORCE INDEX (idx_coupons_created_at)
         JOIN retailers r ON c.retailer_id = r.id
         LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
         ${subCcJoin}
         ${dataWhereSQL}
         ORDER BY c.created_at DESC, c.id DESC
         LIMIT ? OFFSET ?
       ) as page_coupons
       JOIN coupons c ON page_coupons.id = c.id
       JOIN retailers r ON c.retailer_id = r.id
       LEFT JOIN locations l ON COALESCE(c.location_id, r.location_id) = l.id
       LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
       LEFT JOIN customer_coupons cc ON cc.coupon_id = c.id
       LEFT JOIN customers cust ON cc.customer_id = cust.id
       ORDER BY c.created_at DESC, c.id DESC`,
      queryDataParams
    );
    coupons = rows;
  } else {
    const [rows]: any = await pool.query(
      `SELECT 
         c.id, c.serial_no, c.status as raw_status,
         CASE WHEN cc.coupon_id IS NOT NULL THEN 'ASSIGNED' ELSE 'GENERATED' END as computed_status,
         c.is_winner, c.expiry, c.created_at,
         c.location_id, l.location_name,
         c.bsm_id as historical_bsm_id,
         r.id as shop_id, r.shop_name, r.owner_name,
         bsm.id as bsm_id, bsm.name as bsm_name,
         cust.id as customer_id, cust.name as customer_name, cust.mobile as customer_mobile,
         cc.loan_number,
         cc.assigned_at
       FROM coupons c
       JOIN retailers r ON c.retailer_id = r.id
       LEFT JOIN locations l ON COALESCE(c.location_id, r.location_id) = l.id
       LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
       LEFT JOIN customer_coupons cc ON cc.coupon_id = c.id
       LEFT JOIN customers cust ON cc.customer_id = cust.id
       ${dataWhereSQL}
       ORDER BY ${orderCol} ${sortOrder}
       LIMIT ? OFFSET ?`,
      queryDataParams
    );
    coupons = rows;
  }
  const mappedCoupons = coupons.map((c: any) => {
    const isAssigned = Boolean(c.customer_id || c.loan_number || c.computed_status === 'ASSIGNED');
    const displayStatus = isAssigned ? 'ASSIGNED' : 'GENERATED';

    return {
      id: c.id,
      serial_no: c.serial_no,
      status: displayStatus,
      raw_status: c.raw_status,
      is_winner: Boolean(c.is_winner),
      expiry: c.expiry,
      created_at: c.created_at,
      assigned_at: c.assigned_at || null,
      location_id: c.location_id || null,
      location_name: c.location_name || null,
      shop: {
        id: c.shop_id,
        name: c.shop_name,
        owner_name: c.owner_name
      },
      bsm: c.bsm_id ? { id: c.bsm_id, name: c.bsm_name } : null,
      historical_bsm_id: c.historical_bsm_id || null,
      customer: c.customer_id ? { id: c.customer_id, name: c.customer_name, mobile: c.customer_mobile, loan_number: c.loan_number || null } : null,
      loan_number: c.loan_number || null
    };
  });

  let finalTotal = total;
  let finalAvailable = available;
  if (options?.shop_id) {
    const targetShopId = parseInt(options.shop_id, 10);
    if (!isNaN(targetShopId) && targetShopId > 0) {
      const [[shopRow]]: any = await pool.query(
        "SELECT coupon_limit, extra_coupon_limit FROM retailers WHERE id = ?",
        [targetShopId]
      );
      if (shopRow) {
        const allocatedQuota = Math.max(
          Number(shopRow.coupon_limit || 0) + Number(shopRow.extra_coupon_limit || 0),
          total
        );
        finalTotal = allocatedQuota;
        finalAvailable = Math.max(0, allocatedQuota - assigned);
      }
    }
  }

  return {
    success: true,
    summary: {
      total: finalTotal,
      assigned,
      available: finalAvailable,
      winners,
      total_coupons: finalTotal,
      assigned_coupons: assigned,
      available_coupons: finalAvailable,
      winning_coupons: winners
    },
    data: mappedCoupons,
    coupons: mappedCoupons,
    pagination: {
      total: paginationTotal,
      page,
      limit,
      totalPages: Math.ceil(paginationTotal / limit)
    }
  };
}

/**
 * 8. SCOPED INVOICE / SALES REPORT
 * Returns invoice financial metrics based on actual schema:
 * grand_total, paid, balance, gst, amount, date.
 */
export async function getScopedInvoiceReports(pool: any, caller: HierarchyUser, options: any) {
  const { page = 1, limit = 20, offset = 0, sortBy = 'id', sortOrder = 'DESC', search, bsm_id, shop_id, dateRange } = options;

  const whereClauses: string[] = ["(r.role = 'Retailer' OR r.role IS NULL)"];
  const params: any[] = [];

  // Scoping
  if (caller.role === 'BSM') {
    whereClauses.push("r.bsm_id = ?");
    params.push(caller.id);
  } else if (caller.role !== 'ADMIN') {
    whereClauses.push("bsm.path LIKE CONCAT(?, '%')");
    params.push(caller.path);
  }

  // Filter: shop_id
  if (shop_id) {
    const targetShopId = parseInt(shop_id, 10);
    if (!isNaN(targetShopId) && targetShopId > 0) {
      whereClauses.push("i.retailer_id = ?");
      params.push(targetShopId);
    }
  }

  // Filter: bsm_id
  if (bsm_id) {
    const targetBsmId = parseInt(bsm_id, 10);
    if (isNaN(targetBsmId) || targetBsmId <= 0) {
      return { error: "Invalid bsm_id: must be a positive integer", statusCode: 400 };
    }

    if (caller.role === 'BSM') {
      if (targetBsmId !== caller.id) {
        return { error: `Access denied: Cannot query another ${levelLabel('BSM')}'s invoices`, statusCode: 403 };
      }
    } else if (caller.role !== 'ADMIN') {
      const [targetBsm]: any = await pool.query(
        "SELECT id, path, role FROM hierarchy_users WHERE id = ?",
        [targetBsmId]
      );
      if (targetBsm.length === 0 || targetBsm[0].role !== 'BSM' || !isDescendantPath(targetBsm[0].path, caller.path)) {
        return { error: `Access denied: Target ${levelLabel('BSM')} is outside your operational territory`, statusCode: 403 };
      }
    }
    whereClauses.push("r.bsm_id = ?");
    params.push(targetBsmId);
  }

  // Filter: search (invoice_no, shop_name, owner_name, contact_no)
  if (search && typeof search === 'string' && search.trim() !== '') {
    const term = `%${search.trim()}%`;
    whereClauses.push("(i.invoice_no LIKE ? OR r.shop_name LIKE ? OR r.owner_name LIKE ? OR r.contact_no LIKE ?)");
    params.push(term, term, term, term);
  }

  // Filter: date range on i.created_at
  if (dateRange && dateRange.sql) {
    whereClauses.push(dateRange.sql.replace(/^\s*AND\s+/, ''));
    params.push(...dateRange.params);
  }

  const whereSQL = `WHERE ${whereClauses.join(' AND ')}`;

  // Summary aggregation
  const [summaryRows]: any = await pool.query(
    `SELECT 
       COUNT(*) as total_invoices,
       COALESCE(SUM(i.grand_total), 0) as total_revenue,
       COALESCE(SUM(i.paid), 0) as paid_revenue,
       COALESCE(SUM(i.balance), 0) as balance_revenue
     FROM invoices i
     JOIN retailers r ON i.retailer_id = r.id
     LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
     ${whereSQL}`,
    params
  );
  const total = Number(summaryRows[0]?.total_invoices || 0);

  // Sorting
  const sortMap: Record<string, string> = {
    id: 'i.id',
    date: 'i.date',
    created_at: 'i.created_at',
    grand_total: 'i.grand_total',
    shop_name: 'r.shop_name'
  };
  const orderCol = sortMap[sortBy] || 'i.id';

  // Paginated list
  const dataParams = [...params, limit, offset];
  const [invoices]: any = await pool.query(
    `SELECT 
       i.id, i.invoice_no, i.date, i.qty, i.amount, i.total_amount, i.gst, i.grand_total, i.paid, i.balance, i.created_at,
       r.id as shop_id, r.shop_name, r.owner_name, r.contact_no,
       bsm.id as bsm_id, bsm.name as bsm_name
     FROM invoices i
     JOIN retailers r ON i.retailer_id = r.id
     LEFT JOIN hierarchy_users bsm ON r.bsm_id = bsm.id
     ${whereSQL}
     ORDER BY ${orderCol} ${sortOrder}
     LIMIT ? OFFSET ?`,
    dataParams
  );

  const mappedInvoices = invoices.map((inv: any) => ({
    id: inv.id,
    invoice_no: inv.invoice_no,
    date: inv.date,
    qty: inv.qty,
    amount: Number(inv.amount).toFixed(2),
    total_amount: Number(inv.total_amount).toFixed(2),
    gst: Number(inv.gst).toFixed(2),
    grand_total: Number(inv.grand_total).toFixed(2),
    paid: Number(inv.paid).toFixed(2),
    balance: Number(inv.balance).toFixed(2),
    created_at: inv.created_at,
    shop: {
      id: inv.shop_id,
      name: inv.shop_name,
      owner_name: inv.owner_name,
      contact_no: inv.contact_no
    },
    bsm: inv.bsm_id ? { id: inv.bsm_id, name: inv.bsm_name } : null
  }));

  const isAdjusted = isRevenueAdjustmentEnabled();
  const factor = getRevenueAdjustmentMultiplier();
  const rawTotal = Number(summaryRows[0]?.total_revenue || 0);
  const rawPaid = Number(summaryRows[0]?.paid_revenue || 0);
  const rawBalance = Number(summaryRows[0]?.balance_revenue || 0);

  return {
    success: true,
    summary: {
      total_invoices: total,
      total_revenue: isAdjusted ? (rawTotal * factor).toFixed(2) : rawTotal.toFixed(2),
      paid_revenue: isAdjusted ? (rawPaid * factor).toFixed(2) : rawPaid.toFixed(2),
      balance_revenue: isAdjusted ? (rawBalance * factor).toFixed(2) : rawBalance.toFixed(2),
      is_revenue_adjusted: isAdjusted,
      adjustment_factor: factor,
      raw_total_revenue: rawTotal.toFixed(2),
      raw_paid_revenue: rawPaid.toFixed(2),
      raw_balance_revenue: rawBalance.toFixed(2)
    },
    data: mappedInvoices,
    invoices: mappedInvoices,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    }
  };
}

/**
 * 9. SCOPED BSM PERFORMANCE REPORT
 * For authorized managers and Admin: breakdown of performance for each BSM in subtree.
 * BSM caller can see ONLY own performance!
 */
export async function getScopedBsmPerformanceReports(pool: any, caller: HierarchyUser, options: any) {
  const { page = 1, limit = 20, offset = 0, sortBy = 'id', sortOrder = 'DESC', search, bsm_id } = options;

  const whereClauses: string[] = ["hu.role = 'BSM'"];
  const params: any[] = [];

  // Scoping
  if (caller.role === 'BSM') {
    whereClauses.push("hu.id = ?");
    params.push(caller.id);
  } else if (caller.role !== 'ADMIN') {
    whereClauses.push("hu.path LIKE CONCAT(?, '%')");
    params.push(caller.path);
  }

  // Filter: bsm_id
  if (bsm_id) {
    const targetBsmId = parseInt(bsm_id, 10);
    if (isNaN(targetBsmId) || targetBsmId <= 0) {
      return { error: "Invalid bsm_id: must be a positive integer", statusCode: 400 };
    }

    if (caller.role === 'BSM' && targetBsmId !== caller.id) {
      return { error: `Access denied: Cannot query another ${levelLabel('BSM')}'s performance`, statusCode: 403 };
    }

    whereClauses.push("hu.id = ?");
    params.push(targetBsmId);
  }

  // Search filter
  if (search && typeof search === 'string' && search.trim() !== '') {
    const term = `%${search.trim()}%`;
    whereClauses.push("(hu.name LIKE ? OR hu.phone LIKE ? OR hu.email LIKE ?)");
    params.push(term, term, term);
  }

  const whereSQL = `WHERE ${whereClauses.join(' AND ')}`;

  // Total count
  const [countRows]: any = await pool.query(
    `SELECT COUNT(*) as total FROM hierarchy_users hu ${whereSQL}`,
    params
  );
  const total = Number(countRows[0]?.total || 0);

  // Sorting
  const sortMap: Record<string, string> = {
    id: 'hu.id',
    name: 'hu.name',
    phone: 'hu.phone',
    status: 'hu.status',
    created_at: 'hu.created_at'
  };
  const orderCol = sortMap[sortBy] || 'hu.id';

  // Fetch BSMs
  const dataParams = [...params, limit, offset];
  const [bsms]: any = await pool.query(
    `SELECT hu.id, hu.role, hu.name, hu.phone, hu.email, hu.status, hu.created_at 
     FROM hierarchy_users hu
     ${whereSQL}
     ORDER BY ${orderCol} ${sortOrder}
     LIMIT ? OFFSET ?`,
    dataParams
  );

  // For each BSM, compute performance aggregations
  const results: any[] = [];
  for (const b of bsms) {
    const [[shopStats]]: any = await pool.query(
      `SELECT 
         COUNT(*) as total_shops,
         SUM(CASE WHEN (status = 'Approved' OR status = 'Active') THEN 1 ELSE 0 END) as active_shops
       FROM retailers 
       WHERE (role = 'Retailer' OR role IS NULL) AND bsm_id = ?`,
      [b.id]
    );

    const [[custStats]]: any = await pool.query(
      `SELECT COUNT(DISTINCT cc.customer_id) as total_customers 
       FROM customer_coupons cc
       JOIN coupons c ON cc.coupon_id = c.id
       JOIN retailers r ON c.retailer_id = r.id
       WHERE (r.role = 'Retailer' OR r.role IS NULL) AND r.bsm_id = ?`,
      [b.id]
    );

    const [[cpnStats]]: any = await pool.query(
      `SELECT COUNT(*) as total_coupons 
       FROM coupons c
       JOIN retailers r ON c.retailer_id = r.id
       WHERE (r.role = 'Retailer' OR r.role IS NULL) AND r.bsm_id = ?`,
      [b.id]
    );

    const [[invStats]]: any = await pool.query(
      `SELECT COUNT(*) as total_invoices, COALESCE(SUM(i.grand_total), 0) as total_revenue
       FROM invoices i
       JOIN retailers r ON i.retailer_id = r.id
       WHERE (r.role = 'Retailer' OR r.role IS NULL) AND r.bsm_id = ?`,
      [b.id]
    );

    const isAdjusted = isRevenueAdjustmentEnabled();
    const factor = getRevenueAdjustmentMultiplier();
    const rawBsmRev = Number(invStats?.total_revenue || 0);

    results.push({
      id: b.id,
      name: b.name,
      phone: b.phone,
      email: b.email,
      status: b.status,
      created_at: b.created_at,
      shops_count: Number(shopStats?.total_shops || 0),
      active_shops_count: Number(shopStats?.active_shops || 0),
      customers_count: Number(custStats?.total_customers || 0),
      coupons_count: Number(cpnStats?.total_coupons || 0),
      invoices_count: Number(invStats?.total_invoices || 0),
      revenue: isAdjusted ? (rawBsmRev * factor).toFixed(2) : rawBsmRev.toFixed(2),
      total_revenue: isAdjusted ? (rawBsmRev * factor).toFixed(2) : rawBsmRev.toFixed(2),
      is_revenue_adjusted: isAdjusted
    });
  }

  return {
    success: true,
    data: results,
    bsms: results,
    pagination: {
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit)
    }
  };
}
