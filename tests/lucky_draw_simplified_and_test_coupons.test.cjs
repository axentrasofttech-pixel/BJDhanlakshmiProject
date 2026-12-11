/**
 * ============================================================================
 * DHANLAKSHMI MAHAEVENTS — SIMPLIFIED LOCATIONS & TEST-COUPON ASSIGNMENT SUITE
 * Project: Dhanlakshmi Mahaevents
 * Path: C:\Users\Hp\Downloads\NewDhanLakshmi
 * Target DB: dhanlakshmi_local_test (Local test database exclusively)
 * ============================================================================
 * Tests:
 * 1. Safe Test-Coupon Issuing Feature:
 *    - Unauthenticated request rejection (401)
 *    - Retailer inventory retrieval for scopes
 *    - Production environment safeguard & sandbox safety
 *    - Genuine customer coupon assignment (customer_coupons rows created)
 *    - Duplicate prevention & unique assignment verification
 *    - Accurate reporting of assigned count, current total, required threshold, still needed
 * 2. Threshold Unlocking:
 *    - Scope initially locked with < 250 coupons
 *    - Issuing coupons unlocks scope when threshold (250) is reached
 *    - Real eligibility query counts genuine customer coupons
 * 3. Excluded-Location Reasons:
 *    - Dynamic reason calculation based on actual backend rules
 *    - "Not enough customer-assigned coupons: X of Y required" format
 *    - Respects ZSM 1 (250 threshold) vs ZSM 2 (2,000 threshold)
 * 4. Completed-Draw Filtering:
 *    - Completed scope marked is_completed: true, is_eligible: false
 *    - Dynamic reason "Draw already completed (Batch: ...)"
 * 5. Revert Draw Behavior & Scope Restoration:
 *    - Reverting completed batch restores prize inventory and customer eligibility
 *    - Scope is restored to is_completed: false, is_eligible: true
 *    - Scope reappears in eligible locations list upon refresh
 * ============================================================================
 */

const http = require('http');
const mysql = require('mysql2/promise');
const { attachBsmScopeForRetailer, detachBsmScope } = require('./helpers/drawScopeFixture.cjs');
const FIX_TAG = 'lucky_draw_simplified_and_test_coupons';
const dotenv = require('dotenv');

dotenv.config();

const BASE_URL = 'http://127.0.0.1:5002';
const DB_CONFIG = {
  host: '127.0.0.1',
  port: 3306,
  user: 'root',
  password: 'admin',
  database: 'dhanlakshmi_local_test'
};

const results = [];

function recordTest(category, testName, passed, details = '') {
  results.push({ category, testName, passed, details });
  const status = passed ? '✅ PASS' : '❌ FAIL';
  console.log(`[${status}] [${category}] ${testName}${details ? ' — ' + details : ''}`);
}

function httpRequest({ path, method = 'GET', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE_URL);
    const options = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method,
      headers: {
        'Accept': 'application/json',
        ...headers
      }
    };

    if (body) {
      if (typeof body === 'object') {
        body = JSON.stringify(body);
        options.headers['Content-Type'] = 'application/json';
      }
      options.headers['Content-Length'] = Buffer.byteLength(body);
    }

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(data);
        } catch (e) {
          json = data;
        }
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          data: json,
          rawData: data
        });
      });
    });

    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function runTestSuite() {
  console.log('================================================================================');
  console.log(' STARTING SIMPLIFIED LOCATIONS & TEST-COUPON ASSIGNMENT TEST SUITE');
  console.log(' Base URL: ' + BASE_URL);
  console.log(' Target DB: ' + DB_CONFIG.database);
  console.log('================================================================================\n');

  let dbConn = null;
  let adminToken = null;
  const createdTestCustomerIds = [];
  const createdTestCouponIds = [];
  let testLocationId = null;
  let testRetailerId = null;

  try {
    dbConn = await mysql.createConnection(DB_CONFIG);
    const [dbRows] = await dbConn.query('SELECT DATABASE() as current_db');
    if (dbRows[0].current_db !== 'dhanlakshmi_local_test') {
      throw new Error(`CRITICAL: Connected to non-test database: ${dbRows[0].current_db}. Aborting!`);
    }

    // Authenticate Admin
    const loginRes = await httpRequest({
      path: '/api/admin/login',
      method: 'POST',
      body: { mobile: '8983889883', pin: '969969' }
    });
    if (!loginRes.data?.token) {
      throw new Error('Admin login failed: ' + JSON.stringify(loginRes.data));
    }
    adminToken = loginRes.data.token;
    const authHeaders = { Authorization: `Bearer ${adminToken}` };
    const opAuthRes = await httpRequest({
      path: '/api/draw/workflow/authenticate',
      method: 'POST',
      body: { passcode: process.env.DRAW_OPERATOR_PASSCODE || 'START123' }
    });
    if (!opAuthRes.data?.token) {
      throw new Error('Draw operator auth failed: ' + JSON.stringify(opAuthRes.data));
    }
    const drawOpHeaders = { Authorization: `Bearer ${opAuthRes.data.token}` };
    console.log('  Admin & Draw Operator Authenticated. Bearer tokens acquired.\n');

    // -------------------------------------------------------------------------
    // Clean up any previous test records
    await dbConn.query('DELETE FROM winners WHERE coupon_id LIKE "CPN-SIMP-%"').catch(() => {});
    await dbConn.query('DELETE FROM draw_batches WHERE scope_id = 9988').catch(() => {});
    await dbConn.query('DELETE FROM customer_coupons WHERE coupon_id LIKE "CPN-SIMP-%"').catch(() => {});
    await dbConn.query('DELETE FROM coupons WHERE id LIKE "CPN-SIMP-%"').catch(() => {});
    await dbConn.query('DELETE FROM customers WHERE mobile LIKE "9799999%"').catch(() => {});
    await detachBsmScope(dbConn, { tag: FIX_TAG }).catch(() => {});
    await dbConn.query('DELETE FROM retailers WHERE shop_name = "SIMPLIFIED_TEST_SHOP"').catch(() => {});
    await detachBsmScope(dbConn, { tag: FIX_TAG }).catch(() => {});
    await dbConn.query('DELETE FROM locations WHERE location_name = "SIMPLIFIED_TEST_LOC"').catch(() => {});

    // Create a location under ZSM 472
    const [insertLoc] = await dbConn.query(
      'INSERT INTO locations (location_name, base_name, zsm_id, display_order) VALUES ("SIMPLIFIED_TEST_LOC", "SIMP_LOC", 472, 9988)'
    );
    testLocationId = insertLoc.insertId;

    // Create a paid retailer under this location
    const [insertRet] = await dbConn.query(
      `INSERT INTO retailers (owner_name, contact_no, shop_name, location_id, role, payment_status, is_disqualified)
       VALUES ("Test Retailer", "9799999001", "SIMPLIFIED_TEST_SHOP", ?, "Retailer", "Paid", FALSE)`,
      [testLocationId]
    );
    await attachBsmScopeForRetailer(dbConn, { retailerId: insertRet.insertId, tag: FIX_TAG });
    testRetailerId = insertRet.insertId;

    // Also populate 300 unassigned coupons in inventory for this retailer so test coupon issuing can assign them
    const couponRows = [];
    for (let i = 1; i <= 300; i++) {
      couponRows.push([`CPN-SIMP-${String(i).padStart(4, '0')}`, testRetailerId, testLocationId, 'Active']);
    }
    await dbConn.query('INSERT INTO coupons (id, retailer_id, location_id, status) VALUES ?', [couponRows]);

    console.log(`--- Test Setup Ready: Location #${testLocationId}, Retailer #${testRetailerId} ---\n`);

    // =========================================================================
    // SECTION 1: Test-Coupon Assignment API Security & Validation
    // =========================================================================
    console.log('--- Running Section 1: Test-Coupon Assignment API Security & Sandbox Controls ---');

    // Test 1.1: Unauthenticated request rejection
    const unauthRes = await httpRequest({
      path: '/api/draw/test-coupons/issue',
      method: 'POST',
      body: { drawLevel: 'BSM', scopeId: testLocationId, couponsCount: 50 }
    });
    recordTest(
      'Security',
      'POST /api/draw/test-coupons/issue rejects unauthenticated request with 401',
      unauthRes.statusCode === 401,
      `Status: ${unauthRes.statusCode}`
    );

    // Test 1.2: GET /api/draw/test-coupons/retailers unauthenticated rejection
    const unauthRetRes = await httpRequest({
      path: `/api/draw/test-coupons/retailers?draw_level=BSM&scope_id=${testLocationId}`,
      method: 'GET'
    });
    recordTest(
      'Security',
      'GET /api/draw/test-coupons/retailers rejects unauthenticated request with 401',
      unauthRetRes.statusCode === 401,
      `Status: ${unauthRetRes.statusCode}`
    );

    // Test 1.3: GET /api/draw/test-coupons/retailers authenticated
    const authRetRes = await httpRequest({
      path: `/api/draw/test-coupons/retailers?draw_level=BSM&scope_id=${testLocationId}`,
      method: 'GET',
      headers: authHeaders
    });
    recordTest(
      'API',
      'GET /api/draw/test-coupons/retailers returns list of eligible retailers in scope',
      authRetRes.statusCode === 200 && authRetRes.data?.success === true && Array.isArray(authRetRes.data?.retailers),
      `Retailers found: ${authRetRes.data?.retailers?.length || 0}`
    );

    // Test 1.4: Cross-ZSM boundary check on test coupon issuance
    // Scope 135 belongs to ZSM 589 (ZSM 2), issuing under ZSM 472 should be rejected
    const crossZsmRes = await httpRequest({
      path: '/api/draw/test-coupons/issue',
      method: 'POST',
      headers: authHeaders,
      body: { drawLevel: 'BSM', zsmId: 472, scopeId: 135, couponsCount: 50 }
    });
    recordTest(
      'Sandbox Safety',
      'Issuing test coupons across ZSM boundaries is blocked',
      crossZsmRes.statusCode === 400 && (crossZsmRes.data?.message?.includes('not selected Diamond') || crossZsmRes.data?.message?.includes('does not belong to Diamond')),
      `Status: ${crossZsmRes.statusCode}, Message: ${crossZsmRes.data?.message}`
    );

    // =========================================================================
    // SECTION 2: Initial Scope Eligibility & Excluded Reasons
    // =========================================================================
    console.log('\n--- Running Section 2: Initial Scope Eligibility & Dynamic Reason Calculation ---');

    // Fetch scopes for BSM
    const initialScopesRes = await httpRequest({
      path: '/api/draw/scopes?drawLevel=BSM&zsmId=472',
      method: 'GET',
      headers: authHeaders
    });
    const ourScopeInitial = initialScopesRes.data?.scopes?.find((s) => s.scope_id === testLocationId);

    recordTest(
      'Scope Filtering',
      'New/empty location has is_eligible = false and is_completed = false',
      ourScopeInitial && ourScopeInitial.is_eligible === false && ourScopeInitial.is_completed === false,
      `is_eligible: ${ourScopeInitial?.is_eligible}, is_completed: ${ourScopeInitial?.is_completed}`
    );

    recordTest(
      'Dynamic Reasons',
      'Excluded location dynamic reason accurately states "Not enough customer-assigned coupons: 0 of 250 required."',
      ourScopeInitial && ourScopeInitial.exclusion_reason === 'Not enough customer-assigned coupons: 0 of 250 required.',
      `Reason: "${ourScopeInitial?.exclusion_reason}"`
    );

    recordTest(
      'Dynamic Reasons',
      'Scope provides min_coupons_required: 250 for BSM',
      ourScopeInitial && ourScopeInitial.min_coupons_required === 250,
      `min_coupons_required: ${ourScopeInitial?.min_coupons_required}`
    );

    // Check ZSM 2 dynamic reason (an excluded location requiring 2,000 coupons, e.g. Akole #136)
    const zsm2ScopesRes = await httpRequest({
      path: '/api/draw/scopes?drawLevel=BSM&zsmId=589',
      method: 'GET',
      headers: authHeaders
    });
    const zsm2ExcludedScope = zsm2ScopesRes.data?.scopes?.find((s) => s.scope_id === 136 || (s.is_locked && !s.is_completed));
    recordTest(
      'Dynamic Reasons',
      // DRAW_RULES.md §7: ZSM 2 (#589) locations need 250 assigned coupons (first tier), same as ZSM 1
      'ZSM 2 location dynamically reports required threshold of 250 coupons in exclusion reason',
      zsm2ExcludedScope && zsm2ExcludedScope.exclusion_reason?.includes('of 250 required'),
      `Reason: "${zsm2ExcludedScope?.exclusion_reason}"`
    );

    // =========================================================================
    // SECTION 3: Partial Test-Coupon Issuance & Threshold Progression
    // =========================================================================
    console.log('\n--- Running Section 3: Partial Test-Coupon Issuance & Threshold Progression ---');

    // Issue 100 test coupons (under 250 threshold)
    const partialIssueRes = await httpRequest({
      path: '/api/draw/test-coupons/issue',
      method: 'POST',
      headers: authHeaders,
      body: {
        drawLevel: 'BSM',
        zsmId: 472,
        scopeId: testLocationId,
        retailerId: testRetailerId,
        couponsCount: 100
      }
    });

    recordTest(
      'Test-Coupons',
      'Issuing 100 test coupons succeeds with accurate math (100 assigned, 150 still needed)',
      partialIssueRes.statusCode === 200 &&
        partialIssueRes.data?.assigned_count === 100 &&
        partialIssueRes.data?.current_total === 100 &&
        partialIssueRes.data?.still_needed === 150 &&
        partialIssueRes.data?.is_now_eligible === false,
      `Assigned: ${partialIssueRes.data?.assigned_count}, Current: ${partialIssueRes.data?.current_total}, Still needed: ${partialIssueRes.data?.still_needed}`
    );

    // Verify database relationship: genuine records created in customer_coupons
    const [custCouponsCount] = await dbConn.query(
      `SELECT COUNT(*) as cnt FROM customer_coupons cc
       JOIN coupons c ON cc.coupon_id = c.id
       WHERE c.retailer_id = ?`,
      [testRetailerId]
    );
    recordTest(
      'Data Integrity',
      'Genuine rows exist in customer_coupons linking test customers to coupons',
      custCouponsCount[0].cnt === 100,
      `Rows in customer_coupons: ${custCouponsCount[0].cnt}`
    );

    // Verify getDrawScopes reports updated count and updated exclusion reason: "Not enough customer-assigned coupons: 100 of 250 required."
    const partialScopesRes = await httpRequest({
      path: '/api/draw/scopes?drawLevel=BSM&zsmId=472',
      method: 'GET',
      headers: authHeaders
    });
    const ourScopePartial = partialScopesRes.data?.scopes?.find((s) => s.scope_id === testLocationId);

    recordTest(
      'Dynamic Reasons',
      'Exclusion reason dynamically updates to "Not enough customer-assigned coupons: 100 of 250 required."',
      ourScopePartial && ourScopePartial.exclusion_reason === 'Not enough customer-assigned coupons: 100 of 250 required.',
      `Reason: "${ourScopePartial?.exclusion_reason}"`
    );

    // =========================================================================
    // SECTION 4: Threshold Unlocking (Reaching 250 Coupons)
    // =========================================================================
    console.log('\n--- Running Section 4: Threshold Unlocking (250 Coupons Minimum) ---');

    // Issue remaining 150 test coupons to hit exactly 250
    const completeIssueRes = await httpRequest({
      path: '/api/draw/test-coupons/issue',
      method: 'POST',
      headers: authHeaders,
      body: {
        drawLevel: 'BSM',
        zsmId: 472,
        scopeId: testLocationId,
        retailerId: testRetailerId,
        couponsCount: 150
      }
    });

    recordTest(
      'Test-Coupons',
      'Issuing remaining 150 coupons unlocks draw (total 250, still needed 0, is_now_eligible: true)',
      completeIssueRes.statusCode === 200 &&
        completeIssueRes.data?.assigned_count === 150 &&
        completeIssueRes.data?.current_total === 250 &&
        completeIssueRes.data?.still_needed === 0 &&
        completeIssueRes.data?.is_now_eligible === true,
      `Total: ${completeIssueRes.data?.current_total}, Still needed: ${completeIssueRes.data?.still_needed}, Unlocked: ${completeIssueRes.data?.is_now_eligible}`
    );

    // Verify getDrawScopes now shows location as eligible
    const unlockedScopesRes = await httpRequest({
      path: '/api/draw/scopes?drawLevel=BSM&zsmId=472',
      method: 'GET',
      headers: authHeaders
    });
    const ourScopeUnlocked = unlockedScopesRes.data?.scopes?.find((s) => s.scope_id === testLocationId);

    recordTest(
      'Scope Filtering',
      'Location is now is_eligible = true, is_locked = false, and exclusion_reason = null',
      ourScopeUnlocked &&
        ourScopeUnlocked.is_eligible === true &&
        ourScopeUnlocked.is_locked === false &&
        ourScopeUnlocked.exclusion_reason === null,
      `is_eligible: ${ourScopeUnlocked?.is_eligible}, is_locked: ${ourScopeUnlocked?.is_locked}, reason: ${ourScopeUnlocked?.exclusion_reason}`
    );

    // Verify preview API works with the genuine test coupons
    const previewRes = await httpRequest({
      path: `/api/draw/preview-scope?drawLevel=BSM&zsmId=472&scopeId=${testLocationId}`,
      method: 'GET',
      headers: authHeaders
    });
    recordTest(
      'Eligibility Verification',
      'previewDrawScope validates genuine customer-assigned coupons and unlocks Condition 1 (25 gifts)',
      previewRes.statusCode === 200 &&
        previewRes.data?.preview?.is_locked === false &&
        previewRes.data?.preview?.total_issued_coupons === 250 &&
        previewRes.data?.preview?.total_gifts === 25,
      `Issued: ${previewRes.data?.preview?.total_issued_coupons}, Gifts: ${previewRes.data?.preview?.total_gifts}`
    );

    // =========================================================================
    // SECTION 5: Completed-Draw Filtering
    // =========================================================================
    console.log('\n--- Running Section 5: Completed-Draw Lifecycle & Scope Filtering ---');

    // Create a batch for this unlocked location
    const createBatchRes = await httpRequest({
      path: '/api/draw/batch/create',
      method: 'POST',
      headers: drawOpHeaders,
      body: { drawLevel: 'BSM', zsmId: 472, scopeId: testLocationId }
    });
    const testBatchId = createBatchRes.data?.batch_id;
    recordTest(
      'Draw Lifecycle',
      'Batch creation succeeds on newly unlocked location',
      createBatchRes.statusCode === 200 && Boolean(testBatchId),
      `Batch ID: ${testBatchId}`
    );

    // Reveal all winners until completed
    let currentWinner = createBatchRes.data?.current_winner;
    let revealRes = createBatchRes;
    while (currentWinner && currentWinner.id) {
      revealRes = await httpRequest({
        path: '/api/draw/batch/reveal-next',
        method: 'POST',
        headers: authHeaders,
        body: { batchId: testBatchId, winnerId: currentWinner.id }
      });
      if (revealRes.data?.is_completed || !revealRes.data?.has_next) break;
      currentWinner = revealRes.data?.current_winner;
    }

    // Verify batch is completed in DB
    const [batchCheck] = await dbConn.query(
      `SELECT status FROM draw_batches WHERE batch_id = ?`,
      [testBatchId]
    );
    recordTest(
      'Draw Lifecycle',
      'Batch status transitioned to COMPLETED after all winners revealed',
      batchCheck[0]?.status === 'COMPLETED',
      `DB Status: ${batchCheck[0]?.status}`
    );

    // Verify getDrawScopes filters out completed draw from eligible locations
    const completedScopesRes = await httpRequest({
      path: '/api/draw/scopes?drawLevel=BSM&zsmId=472',
      method: 'GET',
      headers: authHeaders
    });
    const ourScopeCompleted = completedScopesRes.data?.scopes?.find((s) => s.scope_id === testLocationId);

    recordTest(
      'Scope Filtering',
      'Completed scope has is_completed = true and is_eligible = false',
      ourScopeCompleted && ourScopeCompleted.is_completed === true && ourScopeCompleted.is_eligible === false,
      `is_completed: ${ourScopeCompleted?.is_completed}, is_eligible: ${ourScopeCompleted?.is_eligible}`
    );

    recordTest(
      'Dynamic Reasons',
      'Completed scope exclusion reason dynamically reports "Draw already completed (Batch: ...)"',
      ourScopeCompleted && ourScopeCompleted.exclusion_reason?.includes('Draw already completed'),
      `Reason: "${ourScopeCompleted?.exclusion_reason}"`
    );

    recordTest(
      'Draw Metadata',
      'Completed scope attaches completed_batch details for UI Revert Draw button',
      ourScopeCompleted && ourScopeCompleted.completed_batch?.batch_id === testBatchId,
      `Completed batch ID: ${ourScopeCompleted?.completed_batch?.batch_id}`
    );

    // =========================================================================
    // SECTION 6: Revert Draw Action & Instant Location Restoration
    // =========================================================================
    console.log('\n--- Running Section 6: Revert Draw Action & Instant Location Restoration ---');

    // Execute Revert Draw
    const revertRes = await httpRequest({
      path: '/api/draw/batch/revert',
      method: 'POST',
      headers: authHeaders,
      body: {
        batchId: testBatchId,
        reason: 'Automated test revert to verify location list restoration'
      }
    });

    recordTest(
      'Revert Action',
      'POST /api/draw/batch/revert succeeds with audit trail and inventory restoration',
      revertRes.statusCode === 200 && revertRes.data?.success === true,
      `Message: ${revertRes.data?.message}`
    );

    // Verify batch is gone or marked reverted
    // Revert keeps the batch row for the audit trail (DRAW_RULES §9) but marks it REVERTED,
    // and its winners are archived in winners_reverted, so the batch is no longer active.
    const [batchPostRevert] = await dbConn.query(
      `SELECT status, (SELECT COUNT(*) FROM winners WHERE batch_id = ?) AS active_winners,
              (SELECT COUNT(*) FROM winners_reverted WHERE batch_id = ?) AS archived_winners
         FROM draw_batches WHERE batch_id = ?`,
      [testBatchId, testBatchId, testBatchId]
    );
    recordTest(
      'Revert Action',
      'Draw batch is no longer active: kept for audit with status REVERTED, winners archived',
      batchPostRevert.length === 1 && batchPostRevert[0].status === 'REVERTED' &&
        Number(batchPostRevert[0].active_winners) === 0 && Number(batchPostRevert[0].archived_winners) > 0,
      `Status: ${batchPostRevert[0]?.status}, active winners: ${batchPostRevert[0]?.active_winners}, archived: ${batchPostRevert[0]?.archived_winners}`
    );

    // Verify getDrawScopes now shows the location back in the eligible list!
    const postRevertScopesRes = await httpRequest({
      path: '/api/draw/scopes?drawLevel=BSM&zsmId=472',
      method: 'GET',
      headers: authHeaders
    });
    const ourScopePostRevert = postRevertScopesRes.data?.scopes?.find((s) => s.scope_id === testLocationId);

    recordTest(
      'Scope Restoration',
      'Location immediately restored to is_eligible = true and is_completed = false after revert',
      ourScopePostRevert &&
        ourScopePostRevert.is_eligible === true &&
        ourScopePostRevert.is_completed === false &&
        ourScopePostRevert.exclusion_reason === null,
      `is_eligible: ${ourScopePostRevert?.is_eligible}, is_completed: ${ourScopePostRevert?.is_completed}`
    );

    // Clean up temporary test coupons and test customers created
    console.log('\n--- Cleaning up temporary test records ---');
    await dbConn.query(
      `DELETE FROM customer_coupons WHERE coupon_id IN (SELECT id FROM coupons WHERE retailer_id = ?)`,
      [testRetailerId]
    ).catch(() => {});
    await dbConn.query(`DELETE FROM coupons WHERE retailer_id = ?`, [testRetailerId]).catch(() => {});
    await detachBsmScope(dbConn, { tag: FIX_TAG }).catch(() => {});
    await dbConn.query(`DELETE FROM retailers WHERE id = ?`, [testRetailerId]).catch(() => {});
    await detachBsmScope(dbConn, { tag: FIX_TAG }).catch(() => {});
    await dbConn.query(`DELETE FROM locations WHERE id = ?`, [testLocationId]).catch(() => {});
    await dbConn.query(`DELETE FROM customers WHERE mobile LIKE '999%' AND name LIKE 'Test Customer%'`).catch(() => {});
    console.log('  Cleaned up all temporary test records successfully.');

  } catch (err) {
    console.error('Test suite failed with unexpected error:', err);
    recordTest('FATAL', 'Automated test suite error', false, err.message);
  } finally {
    if (dbConn) await dbConn.end();
  }

  // Summary
  console.log('\n================================================================================');
  console.log(' SIMPLIFIED LOCATIONS & TEST-COUPON ASSIGNMENT TEST REPORT');
  console.log('================================================================================\n');

  const passedCount = results.filter((r) => r.passed).length;
  const failedCount = results.filter((r) => !r.passed).length;

  console.log(`Total Tests: ${results.length}`);
  console.log(`Passed:      ${passedCount}`);
  console.log(`Failed:      ${failedCount}`);
  console.log(`Result:      ${failedCount === 0 ? '🎉 ALL TESTS PASSED' : '⚠️ SOME TESTS FAILED'}\n`);

  if (failedCount > 0) {
    process.exit(1);
  }
}

runTestSuite();
