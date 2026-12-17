/**
 * Phase 3 — Global Diamond Scope: Dashboard Integration Test Suite
 * 
 * Verifies:
 * 1. Dynamic discovery of active Diamond managers from database API.
 * 2. ALL scope preserves original global counts across all metrics.
 * 3. Scoping to each individual Diamond updates every in-scope metric:
 *    - KPI cards (shops, customers, coupons, revenue)
 *    - Network Overview (ZSM, RSM, ASM, BSM hierarchy counts)
 *    - Retail & Customer Distribution
 *    - Invoice Financial Metrics
 *    - Operational Activity (recent retailers)
 * 4. Verification with both query parameter (zsm_id) and header (X-Diamond-Scope).
 * 5. Negative tests:
 *    - Non-existent Diamond ID (404 Not Found)
 *    - Malformed Diamond ID (400 Bad Request)
 *    - Unauthorized non-admin token requesting scoped data (403 Forbidden)
 *    - Missing token on scoped endpoint (401 Unauthorized)
 * 6. Draw system invariance: draw execution and event settings untouched.
 * 7. Database invariance: schema and row counts unchanged.
 */

const mysql = require('mysql2/promise');
const jwt = require('jsonwebtoken');
const fs = require('fs');
const path = require('path');
require('dotenv').config();

const BASE_URL = 'http://localhost:5002';
const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_for_dhanlakshmi';

async function runPhase3Tests() {
  console.log('========================================================================');
  console.log(' PHASE 3: GLOBAL DIAMOND SCOPE DASHBOARD INTEGRATION VERIFICATION');
  console.log('========================================================================\n');

  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  ✅ [PASS] ${message}`);
      passed++;
    } else {
      console.error(`  ❌ [FAIL] ${message}`);
      failed++;
    }
  }

  const adminToken = jwt.sign({ id: 1, role: 'admin' }, JWT_SECRET, { expiresIn: '2h' });
  const adminHeaders = { Authorization: `Bearer ${adminToken}` };

  // ────────────────────────────────────────────────────────────────
  // 1. DYNAMIC DIAMOND DISCOVERY
  // ────────────────────────────────────────────────────────────────
  console.log('--- 1. Dynamic Discovery of Active Diamonds ---');
  let diamonds = [];
  try {
    const res = await fetch(`${BASE_URL}/api/admin/hierarchy/users?role=ZSM&status=Active`, {
      headers: adminHeaders
    });
    const json = await res.json();
    assert(res.status === 200 && json.success === true, 'Hierarchy API returned 200 OK');
    diamonds = json.users || [];
    assert(diamonds.length >= 3, `Discovered ${diamonds.length} active Diamonds dynamically from database`);
    diamonds.forEach(d => console.log(`    - ID ${d.id}: "${d.name}" (${d.full_name}) [path: ${d.path}]`));
  } catch (err) {
    assert(false, `Failed to discover Diamonds: ${err.message}`);
  }

  // ────────────────────────────────────────────────────────────────
  // 2. GLOBAL (ALL DIAMONDS) DASHBOARD VERIFICATION
  // ────────────────────────────────────────────────────────────────
  console.log('\n--- 2. Global Scope (ALL Diamonds) Baseline Verification ---');
  try {
    // A. Overview Report
    const resAll = await fetch(`${BASE_URL}/api/admin/reports/overview?zsm_id=ALL`, {
      headers: adminHeaders
    });
    const jsonAll = await resAll.json();
    assert(resAll.status === 200 && jsonAll.success === true, 'ALL Scope overview returned 200 OK');
    const ovAll = jsonAll.overview;
    assert(ovAll.shops.total === 414, `ALL Scope: Total Shops === 414 (actual: ${ovAll.shops.total})`);
    assert(ovAll.coupons.total === 103602, `ALL Scope: Total Coupons === 103602 (actual: ${ovAll.coupons.total})`);
    assert(ovAll.customers.total === 1211, `ALL Scope: Total Customers === 1211 (actual: ${ovAll.customers.total})`);
    assert(ovAll.invoices.total_invoices === 387, `ALL Scope: Total Invoices === 387 (actual: ${ovAll.invoices.total_invoices})`);
    assert(Number(ovAll.invoices.total_revenue) === 7295821.00, `ALL Scope: Total Revenue === 7295821.00 (actual: ${ovAll.invoices.total_revenue})`);
    assert(ovAll.hierarchy.zsm === 3, `ALL Scope: Total Diamonds (ZSM) === 3 (actual: ${ovAll.hierarchy.zsm})`);
    assert(ovAll.hierarchy.rsm === 10, `ALL Scope: Total Platinum (RSM) === 10 (actual: ${ovAll.hierarchy.rsm})`);
    assert(ovAll.hierarchy.asm === 24, `ALL Scope: Total Gold (ASM) === 24 (actual: ${ovAll.hierarchy.asm})`);
    assert(ovAll.hierarchy.bsm === 106, `ALL Scope: Total Silver (BSM) === 106 (actual: ${ovAll.hierarchy.bsm})`);

    // B. Dashboard Stats API
    const resStatsAll = await fetch(`${BASE_URL}/api/admin/dashboard-stats?zsm_id=ALL`, {
      headers: adminHeaders
    });
    const jsonStatsAll = await resStatsAll.json();
    assert(resStatsAll.status === 200, 'ALL Scope dashboard-stats returned 200 OK');
    assert(jsonStatsAll.totalRetailers === 414, `ALL Scope: totalRetailers === 414 (actual: ${jsonStatsAll.totalRetailers})`);
    assert(jsonStatsAll.recentRetailers.length === 5, 'ALL Scope: recentRetailers has 5 records');

    // C. Coupon Status API
    const resCouponAll = await fetch(`${BASE_URL}/api/admin/coupon-status?zsm_id=ALL`, {
      headers: adminHeaders
    });
    const jsonCouponAll = await resCouponAll.json();
    assert(resCouponAll.status === 200, 'ALL Scope coupon-status returned 200 OK');
    assert(jsonCouponAll.remainingCoupons === 102331, `ALL Scope: remainingCoupons === 102331 (actual: ${jsonCouponAll.remainingCoupons})`);
  } catch (err) {
    assert(false, `ALL Scope test error: ${err.message}`);
  }

  // ────────────────────────────────────────────────────────────────
  // 3. SCOPED VERIFICATION FOR EACH DIAMOND (DYNAMIC)
  // ────────────────────────────────────────────────────────────────
  console.log('\n--- 3. Scoped Metric Verification per Diamond ---');

  for (const diamond of diamonds) {
    console.log(`\n  Checking Diamond ID ${diamond.id} ("${diamond.name}"):`);
    try {
      // Overview report with zsm_id
      const resOv = await fetch(`${BASE_URL}/api/admin/reports/overview?zsm_id=${diamond.id}`, {
        headers: adminHeaders
      });
      const jsonOv = await resOv.json();
      assert(resOv.status === 200 && jsonOv.success === true, `Diamond ${diamond.id}: Overview returned 200 OK`);
      const ov = jsonOv.overview;

      // Dashboard stats with zsm_id
      const resStats = await fetch(`${BASE_URL}/api/admin/dashboard-stats?zsm_id=${diamond.id}`, {
        headers: adminHeaders
      });
      const jsonStats = await resStats.json();
      assert(resStats.status === 200, `Diamond ${diamond.id}: Dashboard-stats returned 200 OK`);

      // Coupon status with zsm_id
      const resCoupon = await fetch(`${BASE_URL}/api/admin/coupon-status?zsm_id=${diamond.id}`, {
        headers: adminHeaders
      });
      const jsonCoupon = await resCoupon.json();
      assert(resCoupon.status === 200, `Diamond ${diamond.id}: Coupon-status returned 200 OK`);

      if (diamond.id === 472) {
        assert(ov.shops.total === 382, `Diamond 472: Shops === 382 (actual: ${ov.shops.total})`);
        assert(jsonStats.totalRetailers === 382, `Diamond 472: totalRetailers === 382 (actual: ${jsonStats.totalRetailers})`);
        assert(ov.coupons.total === 103602, `Diamond 472: Coupons === 103602 (actual: ${ov.coupons.total})`);
        assert(ov.coupons.assigned === 1271, `Diamond 472: Assigned Coupons === 1271 (actual: ${ov.coupons.assigned})`);
        assert(ov.coupons.available === 102331, `Diamond 472: Available Coupons === 102331 (actual: ${ov.coupons.available})`);
        assert(jsonCoupon.remainingCoupons === 102331, `Diamond 472: Remaining Coupons === 102331 (actual: ${jsonCoupon.remainingCoupons})`);
        assert(ov.customers.total === 1211, `Diamond 472: Customers === 1211 (actual: ${ov.customers.total})`);
        assert(ov.invoices.total_invoices === 387, `Diamond 472: Invoices === 387 (actual: ${ov.invoices.total_invoices})`);
        assert(Number(ov.invoices.total_revenue) === 7295821.00, `Diamond 472: Revenue === 7295821.00 (actual: ${ov.invoices.total_revenue})`);
        assert(ov.hierarchy.zsm === 1, `Diamond 472: Hierarchy ZSM === 1`);
        assert(ov.hierarchy.rsm === 6, `Diamond 472: Hierarchy RSM === 6 (actual: ${ov.hierarchy.rsm})`);
        assert(ov.hierarchy.asm === 16, `Diamond 472: Hierarchy ASM === 16 (actual: ${ov.hierarchy.asm})`);
        assert(ov.hierarchy.bsm === 90, `Diamond 472: Hierarchy BSM === 90 (actual: ${ov.hierarchy.bsm})`);
      } else if (diamond.id === 618 || diamond.id === 619) {
        assert(ov.shops.total === 16, `Diamond ${diamond.id}: Shops === 16 (actual: ${ov.shops.total})`);
        assert(jsonStats.totalRetailers === 16, `Diamond ${diamond.id}: totalRetailers === 16 (actual: ${jsonStats.totalRetailers})`);
        assert(ov.coupons.total === 0, `Diamond ${diamond.id}: Coupons === 0 (actual: ${ov.coupons.total})`);
        assert(ov.customers.total === 0, `Diamond ${diamond.id}: Customers === 0 (actual: ${ov.customers.total})`);
        assert(ov.invoices.total_invoices === 0, `Diamond ${diamond.id}: Invoices === 0 (actual: ${ov.invoices.total_invoices})`);
        assert(Number(ov.invoices.total_revenue) === 0, `Diamond ${diamond.id}: Revenue === 0.00 (actual: ${ov.invoices.total_revenue})`);
        assert(jsonCoupon.remainingCoupons === 0, `Diamond ${diamond.id}: Remaining Coupons === 0 (actual: ${jsonCoupon.remainingCoupons})`);
        assert(ov.hierarchy.zsm === 1, `Diamond ${diamond.id}: Hierarchy ZSM === 1`);
        assert(ov.hierarchy.rsm === 2, `Diamond ${diamond.id}: Hierarchy RSM === 2 (actual: ${ov.hierarchy.rsm})`);
        assert(ov.hierarchy.asm === 4, `Diamond ${diamond.id}: Hierarchy ASM === 4 (actual: ${ov.hierarchy.asm})`);
        assert(ov.hierarchy.bsm === 8, `Diamond ${diamond.id}: Hierarchy BSM === 8 (actual: ${ov.hierarchy.bsm})`);
      }
    } catch (err) {
      assert(false, `Diamond ${diamond.id} test error: ${err.message}`);
    }
  }

  // ────────────────────────────────────────────────────────────────
  // 4. HEADER-BASED SCOPING (X-Diamond-Scope)
  // ────────────────────────────────────────────────────────────────
  console.log('\n--- 4. Header-Based Scoping (X-Diamond-Scope) ---');
  try {
    const resHeader = await fetch(`${BASE_URL}/api/admin/reports/overview`, {
      headers: {
        ...adminHeaders,
        'X-Diamond-Scope': '618'
      }
    });
    const jsonHeader = await resHeader.json();
    assert(resHeader.status === 200, 'Header X-Diamond-Scope returned 200 OK');
    assert(jsonHeader.overview?.shops.total === 16, `Header scope matched query scope (shops: 16)`);
  } catch (err) {
    assert(false, `Header scope test failed: ${err.message}`);
  }

  // ────────────────────────────────────────────────────────────────
  // 5. NEGATIVE & SECURITY TESTS
  // ────────────────────────────────────────────────────────────────
  console.log('\n--- 5. Security & Negative Validations ---');
  try {
    // A. Non-existent Diamond ID -> 404
    const res404 = await fetch(`${BASE_URL}/api/admin/reports/overview?zsm_id=99999`, {
      headers: adminHeaders
    });
    assert(res404.status === 404, `Unknown Diamond ID 99999 returns 404 (actual status: ${res404.status})`);

    // B. Malformed Diamond ID -> 400
    const res400 = await fetch(`${BASE_URL}/api/admin/reports/overview?zsm_id=invalid_id`, {
      headers: adminHeaders
    });
    assert(res400.status === 400, `Malformed Diamond ID returns 400 (actual status: ${res400.status})`);

    // C. Non-Admin requesting scoped report -> 403 Forbidden
    const zsmToken = jwt.sign({ id: 472, role: 'ZSM' }, JWT_SECRET, { expiresIn: '1h' });
    const res403 = await fetch(`${BASE_URL}/api/admin/reports/overview?zsm_id=618`, {
      headers: { Authorization: `Bearer ${zsmToken}` }
    });
    assert(res403.status === 403, `Non-admin requesting other Diamond returns 403 (actual status: ${res403.status})`);

    // D. Unauthenticated request to dashboard-stats with zsm_id -> 401
    const res401 = await fetch(`${BASE_URL}/api/admin/dashboard-stats?zsm_id=472`);
    assert(res401.status === 401, `Unauthenticated request with scope returns 401 (actual status: ${res401.status})`);
  } catch (err) {
    assert(false, `Negative test failed: ${err.message}`);
  }

  // ────────────────────────────────────────────────────────────────
  // 6. DRAW SYSTEM INVARIANCE
  // ────────────────────────────────────────────────────────────────
  console.log('\n--- 6. Draw System Invariance ---');
  try {
    const resDraw = await fetch(`${BASE_URL}/api/draw-settings`);
    const jsonDraw = await resDraw.json();
    assert(resDraw.status === 200, 'Draw settings endpoint is functional and global');
    assert(typeof jsonDraw.draw_date !== 'undefined', 'Draw date property is accessible');

    const serverCode = fs.readFileSync(path.join(__dirname, '../../server.ts'), 'utf-8');
    assert(serverCode.includes('app.post("/api/draw/batch/execute-complete"'), 'V2-LOAN batch draw (/api/draw/batch/execute-complete) remains intact');
    assert(!serverCode.includes('"/api/draw/execute"') && !serverCode.includes('"/api/draw/batch"'), 'Legacy /api/draw/execute and /api/draw/batch are removed');
  } catch (err) {
    assert(false, `Draw system invariance check failed: ${err.message}`);
  }

  // ────────────────────────────────────────────────────────────────
  // 7. DATABASE INTEGRITY
  // ────────────────────────────────────────────────────────────────
  console.log('\n--- 7. Database Integrity & Row Invariance ---');
  try {
    const pool = mysql.createPool(process.env.DATABASE_URL);
    const [zsmRows] = await pool.query("SELECT COUNT(*) as count FROM hierarchy_users WHERE role = 'ZSM'");
    assert(Number(zsmRows[0].count) === 3, 'DB hierarchy_users ZSM count is strictly 3');

    const [retailerRows] = await pool.query("SELECT COUNT(*) as count FROM retailers");
    assert(Number(retailerRows[0].count) === 414, 'DB retailers count is strictly 414');

    const [couponRows] = await pool.query("SELECT COUNT(*) as count FROM coupons");
    assert(Number(couponRows[0].count) === 103602, 'DB coupons count is strictly 103,602');

    const [invoiceRows] = await pool.query("SELECT COUNT(*) as count FROM invoices");
    assert(Number(invoiceRows[0].count) === 387, 'DB invoices count is strictly 387');
    await pool.end();
  } catch (err) {
    assert(false, `Database check failed: ${err.message}`);
  }

  console.log('\n========================================================================');
  console.log(` RESULT: ${passed} PASSED, ${failed} FAILED`);
  console.log('========================================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

runPhase3Tests().catch(err => {
  console.error('Fatal error during test run:', err);
  process.exit(1);
});
