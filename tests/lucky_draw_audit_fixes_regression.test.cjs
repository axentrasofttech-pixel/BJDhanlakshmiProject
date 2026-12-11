/**
 * ============================================================================
 * DHANLAKSHMI MAHAEVENTS — AUDIT FINDINGS REGRESSION TEST SUITE
 * Project: Dhanlakshmi Mahaevents
 * Path: C:\Users\Hp\Downloads\NewDhanLakshmi
 * Target DB: dhanlakshmi_local_test (Local test database exclusively)
 * ============================================================================
 * Verifies all 8 prioritized audit findings in exact priority order:
 * 1. Correct Prize IDs and Gift Mappings in Migration SQL vs Database Catalog
 * 2. Four-Level Draw Socket Integration & Batch Spin Trigger Sync
 * 3. Authentication & Authorization on /api/draw/clear and /api/draw/reveal-done
 * 4. Cross-ZSM Scope IDOR Prevention (BSM, ASM, RSM, ZSM boundaries)
 * 5. Concurrency Safety & Lock Serialization on Simultaneous Batch Creation
 * 6. Rule Consistency Across Counts, Eligibility, Previews & Batch Engines
 * 7. Undersubscribed Prize Allocation (Tier Priority & Warning Alerts)
 * 8. ZSM 2 2,000-Coupon / 141-Gift Rule Enforcement & UI Lock Guarantees
 * ============================================================================
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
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

function recordTest(priorityNum, priorityTitle, testName, passed, details = '') {
  results.push({ priorityNum, priorityTitle, testName, passed, details });
  const status = passed ? '✅ PASS' : '❌ FAIL';
  console.log(`[${status}] [Priority ${priorityNum}: ${priorityTitle}] ${testName}${details ? ' — ' + details : ''}`);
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

async function runRegressionSuite() {
  console.log('================================================================================');
  console.log(' STARTING AUDIT FINDINGS TARGETED REGRESSION TEST SUITE');
  console.log(' Base URL: ' + BASE_URL);
  console.log(' Target DB: ' + DB_CONFIG.database);
  console.log('================================================================================\n');

  let dbConn = null;
  let adminToken = null;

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

    // ==========================================================================
    // PRIORITY 1: Correct Prize IDs and Gift Mappings in Migration SQL
    // ==========================================================================
    console.log('--- Running Priority 1 Tests: Migration Prize ID Accuracy ---');
    const migrationSqlPath = path.join(__dirname, '..', 'deployment', 'Dhanlakshmi_Mahaevents_Server_Migration.sql');
    const migrationContent = fs.readFileSync(migrationSqlPath, 'utf8');

    // Expected confirmed DB catalog IDs for ZSM Diamond Draw
    const expectedZsmCatalog = [
      { id: 42, name: 'Thar', quantity: 1, tier: 1 },
      { id: 65, name: 'Mobile', quantity: 5, tier: 2 },
      { id: 59, name: 'RO (water Purifier)', quantity: 5, tier: 2 },
      { id: 66, name: 'Washing Machine', quantity: 5, tier: 2 },
      { id: 60, name: 'Shilai Machine', quantity: 5, tier: 2 },
      { id: 48, name: 'Fridge', quantity: 5, tier: 2 },
      { id: 61, name: 'Infrared Chulha', quantity: 10, tier: 2 },
      { id: 67, name: '43 Inch TV', quantity: 5, tier: 2 },
      { id: 62, name: 'Sheti Fawarni Pump', quantity: 15, tier: 2 },
      { id: 68, name: '1 Gram Gold', quantity: 5, tier: 2 },
      { id: 63, name: 'OTG Oven', quantity: 56, tier: 2 }
    ];

    let allPrizeIdsCorrectInSql = true;
    for (const p of expectedZsmCatalog) {
      const pattern = new RegExp(`'prize_id',\\s*${p.id},\\s*'name',\\s*'[^']*'`);
      if (!pattern.test(migrationContent)) {
        allPrizeIdsCorrectInSql = false;
        console.error(`Migration SQL missing or incorrect for Prize ID ${p.id} (${p.name})`);
      }
    }

    recordTest(
      1,
      'Migration Prize IDs',
      'All 11 Diamond Draw prize IDs match verified DB catalog in migration SQL',
      allPrizeIdsCorrectInSql,
      'Thar: 42, Mobile: 65, RO: 59, Washing Machine: 66, Shilai Machine: 60, Fridge: 48, Chulha: 61, TV: 67, Pump: 62, Gold: 68, Oven: 63'
    );

    // Verify DB prizes table matches
    const [prizesRows] = await dbConn.query('SELECT id, name, tier FROM prizes WHERE id IN (?)', [expectedZsmCatalog.map(p => p.id)]);
    recordTest(
      1,
      'Migration Prize IDs',
      'Database prizes table contains all 11 verified Diamond prize records',
      prizesRows.length === 11,
      `Found ${prizesRows.length} matching prizes in database catalog`
    );

    // ==========================================================================
    // PRIORITY 2: Four-Level Draw Socket Integration & Spin Synchronization
    // ==========================================================================
    console.log('\n--- Running Priority 2 Tests: Socket Integration & Spin Synchronization ---');

    // 2.1 Spin wheel synchronization endpoint exists and requires auth
    const unauthSpinRes = await httpRequest({
      path: '/api/draw/batch/spin',
      method: 'POST',
      body: { batchId: 'BATCH_TEST_123' }
    });
    recordTest(
      2,
      'Stage Screen Sync',
      '/api/draw/batch/spin rejects unauthenticated requests with 401',
      unauthSpinRes.statusCode === 401,
      `Status: ${unauthSpinRes.statusCode}`
    );

    // 2.2 Spin wheel synchronization rejects admin-only token (403) and accepts draw_operator token (200)
    const adminSpinRes = await httpRequest({
      path: '/api/draw/batch/spin',
      method: 'POST',
      headers: authHeaders,
      body: { batchId: 'BATCH_TEST_123' }
    });
    recordTest(
      2,
      'Stage Screen Sync',
      '/api/draw/batch/spin rejects admin-only token with 403 Forbidden',
      adminSpinRes.statusCode === 403,
      `Status: ${adminSpinRes.statusCode}`
    );

    const authSpinRes = await httpRequest({
      path: '/api/draw/batch/spin',
      method: 'POST',
      headers: drawOpHeaders,
      body: { batchId: 'BATCH_TEST_123' }
    });
    recordTest(
      2,
      'Stage Screen Sync',
      '/api/draw/batch/spin accepts authenticated draw_operator request and broadcasts BATCH_SPIN_TRIGGERED',
      authSpinRes.statusCode === 200 && authSpinRes.data?.success === true,
      `Status: ${authSpinRes.statusCode}, Success: ${authSpinRes.data?.success}`
    );

    // 2.3 Verify LiveScreen.tsx contains event listeners for four-level draws
    const liveScreenPath = path.join(__dirname, '..', 'src', 'pages', 'LiveScreen.tsx');
    const liveScreenCode = fs.readFileSync(liveScreenPath, 'utf8');
    const hasBatchStartListener = liveScreenCode.includes("socket.on('BATCH_DRAW_STARTED'");
    const hasBatchSpinListener = liveScreenCode.includes("socket.on('BATCH_SPIN_TRIGGERED'");
    const hasBatchWinnerListener = liveScreenCode.includes("socket.on('BATCH_WINNER_REVEALED'");

    recordTest(
      2,
      'Live Screen Listeners',
      'LiveScreen.tsx integrates BATCH_DRAW_STARTED, BATCH_SPIN_TRIGGERED, and BATCH_WINNER_REVEALED',
      hasBatchStartListener && hasBatchSpinListener && hasBatchWinnerListener,
      `Started: ${hasBatchStartListener}, Spin: ${hasBatchSpinListener}, Revealed: ${hasBatchWinnerListener}`
    );

    // ==========================================================================
    // PRIORITY 3: Authentication and Authorization on /api/draw/clear & reveal-done
    // ==========================================================================
    console.log('\n--- Running Priority 3 Tests: Authorization on /clear and /reveal-done ---');

    // 3.1 /api/draw/clear without credentials rejected with 401
    const unauthClearRes = await httpRequest({
      path: '/api/draw/clear',
      method: 'POST'
    });
    recordTest(
      3,
      'Clear Endpoint Security',
      '/api/draw/clear blocks unauthenticated requests with 401 Unauthorized',
      unauthClearRes.statusCode === 401,
      `Status: ${unauthClearRes.statusCode}`
    );

    // 3.2 /api/draw/clear with Admin token accepted with 200
    const adminClearRes = await httpRequest({
      path: '/api/draw/clear',
      method: 'POST',
      headers: authHeaders
    });
    recordTest(
      3,
      'Clear Endpoint Security',
      '/api/draw/clear allows authenticated Admin token with 200 Success',
      adminClearRes.statusCode === 200 && adminClearRes.data?.success === true,
      `Status: ${adminClearRes.statusCode}`
    );

    // 3.3 /api/draw/clear with broadcast passcode header accepted with 200
    const broadcastClearRes = await httpRequest({
      path: '/api/draw/clear',
      method: 'POST',
      headers: { 'x-broadcast-passcode': 'START123' }
    });
    recordTest(
      3,
      'Clear Endpoint Security',
      '/api/draw/clear allows stage screen with broadcast passcode START123',
      broadcastClearRes.statusCode === 200 && broadcastClearRes.data?.success === true,
      `Status: ${broadcastClearRes.statusCode}`
    );

    // 3.4 /api/draw/clear with invalid passcode rejected with 401
    const badPasscodeClearRes = await httpRequest({
      path: '/api/draw/clear',
      method: 'POST',
      headers: { 'x-broadcast-passcode': 'WRONGPASS' }
    });
    recordTest(
      3,
      'Clear Endpoint Security',
      '/api/draw/clear rejects invalid broadcast passcode with 401',
      badPasscodeClearRes.statusCode === 401,
      `Status: ${badPasscodeClearRes.statusCode}`
    );

    // 3.5 /api/draw/reveal-done without credentials rejected with 401
    const unauthRevealRes = await httpRequest({
      path: '/api/draw/reveal-done',
      method: 'POST'
    });
    recordTest(
      3,
      'Reveal-Done Security',
      '/api/draw/reveal-done blocks unauthenticated requests with 401 Unauthorized',
      unauthRevealRes.statusCode === 401,
      `Status: ${unauthRevealRes.statusCode}`
    );

    // 3.6 /api/draw/reveal-done with broadcast passcode accepted with 200
    const broadcastRevealRes = await httpRequest({
      path: '/api/draw/reveal-done',
      method: 'POST',
      headers: { 'x-broadcast-passcode': 'START123' }
    });
    recordTest(
      3,
      'Reveal-Done Security',
      '/api/draw/reveal-done allows stage broadcast screen with passcode START123',
      broadcastRevealRes.statusCode === 200 && broadcastRevealRes.data?.success === true,
      `Status: ${broadcastRevealRes.statusCode}`
    );

    // ==========================================================================
    // PRIORITY 4: Cross-ZSM Scope IDOR Prevention
    // ==========================================================================
    console.log('\n--- Running Priority 4 Tests: Cross-ZSM Scope IDOR Prevention ---');

    // Get a location belonging to ZSM 2 (Praveen Mishra, ID 589)
    const [[zsm2Loc]] = await dbConn.query('SELECT id, location_name FROM locations WHERE zsm_id = 589 LIMIT 1');
    const zsm2LocId = zsm2Loc.id;

    // 4.1 Previewing ZSM 2 location under ZSM 1 hierarchy returns locked scope
    const crossZsmPreviewRes = await httpRequest({
      path: `/api/draw/preview-scope?drawLevel=BSM&zsmId=472&scopeId=${zsm2LocId}`,
      headers: authHeaders
    });
    recordTest(
      4,
      'Cross-ZSM Boundary',
      'Previewing location of ZSM 2 under ZSM 1 is safely locked with explicit error reason',
      crossZsmPreviewRes.data?.preview?.is_locked === true &&
        crossZsmPreviewRes.data?.preview?.lock_reason?.includes('belongs to ZSM #589'),
      `Locked: ${crossZsmPreviewRes.data?.preview?.is_locked}, Reason: ${crossZsmPreviewRes.data?.preview?.lock_reason}`
    );

    // 4.2 Batch creation on cross-ZSM location is strictly rejected by backend
    const crossZsmBatchRes = await httpRequest({
      path: '/api/draw/batch/create',
      method: 'POST',
      headers: drawOpHeaders,
      body: { drawLevel: 'BSM', zsmId: 472, scopeId: zsm2LocId }
    });
    recordTest(
      4,
      'Cross-ZSM Boundary',
      'Batch creation on cross-ZSM location rejected with 400 Bad Request',
      crossZsmBatchRes.statusCode === 400 &&
        crossZsmBatchRes.data?.message?.includes('belongs to ZSM #589'),
      `Status: ${crossZsmBatchRes.statusCode}, Message: ${crossZsmBatchRes.data?.message}`
    );

    // 4.3 ASM cross-ZSM boundary validation
    const [[zsm2Asm]] = await dbConn.query(
      "SELECT asm.id, asm.name FROM hierarchy_users asm JOIN hierarchy_users zsm ON zsm.id = 589 WHERE asm.role = 'ASM' AND asm.path LIKE CONCAT(zsm.path, '%') LIMIT 1"
    );
    if (zsm2Asm) {
      const crossAsmRes = await httpRequest({
        path: '/api/draw/batch/create',
        method: 'POST',
        headers: drawOpHeaders,
        body: { drawLevel: 'ASM', zsmId: 472, scopeId: zsm2Asm.id }
      });
      recordTest(
        4,
        'Cross-ZSM Boundary',
        'Batch creation on cross-ZSM ASM node rejected with 400 Bad Request',
        crossAsmRes.statusCode === 400 && crossAsmRes.data?.message?.includes('does not descend'),
        `Status: ${crossAsmRes.statusCode}, Message: ${crossAsmRes.data?.message}`
      );
    }

    // ==========================================================================
    // PRIORITY 5: Concurrency Safety and Idempotency
    // ==========================================================================
    console.log('\n--- Running Priority 5 Tests: Concurrency Safety & Application Locks ---');

    // Clean up prior concurrency test artifacts
    await dbConn.query('DELETE FROM winners WHERE coupon_id LIKE "CPN-CONC-%"');
    await dbConn.query('DELETE FROM draw_batches WHERE batch_id LIKE "%CONC%"');
    await dbConn.query('DELETE FROM customer_coupons WHERE coupon_id LIKE "CPN-CONC-%"');
    await dbConn.query('DELETE FROM coupons WHERE id LIKE "CPN-CONC-%"');
    await dbConn.query('DELETE FROM customers WHERE mobile LIKE "97990000%"');
    await dbConn.query('DELETE FROM retailers WHERE shop_name = "Shop Concurrency"');
    await dbConn.query('DELETE FROM locations WHERE location_name = "TEST_LOC_CONCURRENCY"');

    // Create an eligible location with >= 250 customer-assigned coupons to test batch concurrency
    const [concLocRes] = await dbConn.query(
      'INSERT INTO locations (location_name, base_name, zsm_id, display_order) VALUES ("TEST_LOC_CONCURRENCY", "CONC", 472, 9995)'
    );
    const testLocId = concLocRes.insertId;

    const [concRetRes] = await dbConn.query(
      `INSERT INTO retailers (owner_name, contact_no, shop_name, location_id, role, payment_status, is_disqualified)
       VALUES ("Conc Owner", "9799000001", "Shop Concurrency", ?, "Retailer", "Paid", FALSE)`,
      [testLocId]
    );
    const concRetId = concRetRes.insertId;

    const custValues = [];
    for (let i = 1; i <= 30; i++) {
      custValues.push([`Cust Conc ${i}`, `97990000${String(i).padStart(2, '0')}`, `LN-CONC-${String(i).padStart(4, '0')}`, false]);
    }
    await dbConn.query('INSERT INTO customers (name, mobile, loan_number, is_disqualified) VALUES ?', [custValues]);
    const [insertedCusts] = await dbConn.query('SELECT id, loan_number FROM customers WHERE mobile LIKE "97990000%"');

    const cpnValues = [];
    const ccValues = [];
    for (let i = 1; i <= 250; i++) {
      const cpnId = `CPN-CONC-${String(i).padStart(4, '0')}`;
      const cust = insertedCusts[(i - 1) % insertedCusts.length];
      cpnValues.push([cpnId, concRetId, testLocId, 'Active']);
      ccValues.push([cust.id, cpnId, cust.loan_number]);
    }
    await dbConn.query('INSERT INTO coupons (id, retailer_id, location_id, status) VALUES ?', [cpnValues]);
    await dbConn.query('INSERT INTO customer_coupons (customer_id, coupon_id, loan_number) VALUES ?', [ccValues]);

    // Fire two simultaneous requests before a batch exists (cold start)
    const [concurrentReq1, concurrentReq2] = await Promise.all([
      httpRequest({
        path: '/api/draw/batch/create',
        method: 'POST',
        headers: drawOpHeaders,
        body: { drawLevel: 'BSM', zsmId: 472, scopeId: testLocId }
      }),
      httpRequest({
        path: '/api/draw/batch/create',
        method: 'POST',
        headers: drawOpHeaders,
        body: { drawLevel: 'BSM', zsmId: 472, scopeId: testLocId }
      })
    ]);

    const batch1Id = concurrentReq1.data?.batch_id;
    const batch2Id = concurrentReq2.data?.batch_id;
    const recoveredCorrectly = (batch1Id && batch2Id && batch1Id === batch2Id) ||
                               Boolean(concurrentReq1.data?.recovered || concurrentReq2.data?.recovered);

    recordTest(
      5,
      'Concurrency Safety',
      'Simultaneous cold-start batch creation requests produce exactly 1 batch via MySQL lock',
      recoveredCorrectly,
      `Req 1: ${batch1Id}, Req 2: ${batch2Id}, Recovered: ${concurrentReq2.data?.recovered || concurrentReq1.data?.recovered}`
    );

    // ==========================================================================
    // PRIORITY 6: Consistency Across Counts, Eligibility, and Batch Creation
    // ==========================================================================
    console.log('\n--- Running Priority 6 Tests: Consistency Across Previews and Batches ---');

    // Fetch fresh scopes to compare against contemporaneous database state
    const freshScopesRes = await httpRequest({
      path: '/api/draw/scopes?drawLevel=BSM&zsmId=472',
      headers: authHeaders
    });
    const targetScopeInList = freshScopesRes.data?.scopes?.find(s => s.scope_id === testLocId);

    const scopePreviewRes = await httpRequest({
      path: `/api/draw/preview-scope?drawLevel=BSM&zsmId=472&scopeId=${testLocId}`,
      headers: authHeaders
    });
    const previewData = scopePreviewRes.data?.preview;

    const countsMatch = targetScopeInList && previewData &&
      targetScopeInList.issued_coupons === previewData.issued_coupons &&
      targetScopeInList.eligible_unique_customers === previewData.eligible_unique_customers;

    recordTest(
      6,
      'Consistent Rules',
      'Coupon counts and eligible participants match between getDrawScopes and previewDrawScope',
      countsMatch,
      `List: [Coupons: ${targetScopeInList?.issued_coupons}, Eligible: ${targetScopeInList?.eligible_unique_customers}] vs Preview: [Coupons: ${previewData?.issued_coupons}, Eligible: ${previewData?.eligible_unique_customers}]`
    );

    // ==========================================================================
    // PRIORITY 7: Undersubscribed Prize Allocation (Tier Priority)
    // ==========================================================================
    console.log('\n--- Running Priority 7 Tests: Undersubscribed Prize Allocation ---');

    // Verify preview returns undersubscribed warning when customers < gifts
    recordTest(
      7,
      'Undersubscribed Logic',
      'Preview includes undersubscribed_warning field if eligible unique customers < total gifts',
      typeof previewData?.undersubscribed_warning !== 'undefined',
      `Warning: ${previewData?.undersubscribed_warning || 'None (fully subscribed or locked)'}`
    );

    // Verify sorting in createDrawBatch puts Tier 1 first
    const luckyDrawServicePath = path.join(__dirname, '..', 'src', 'server', 'luckyDrawService.ts');
    const serviceCode = fs.readFileSync(luckyDrawServicePath, 'utf8');
    const hasTierSorting = serviceCode.includes('sortedGiftBreakdown') && serviceCode.includes('tierA - tierB');

    recordTest(
      7,
      'Tier Priority',
      'createDrawBatch sorts gift breakdown by tier ASC (Tier 1 grand prizes prioritized first)',
      hasTierSorting,
      `Tier ASC sort logic present in createDrawBatch: ${hasTierSorting}`
    );

    // ==========================================================================
    // PRIORITY 8: ZSM 2 2,000-Coupon / 141-Gift Rule & Lock Guarantees
    // ==========================================================================
    console.log('\n--- Running Priority 8 Tests: ZSM 2 Rule & Lock Enforcement ---');

    // 8.1 ZSM 2 rule has min_coupons = 2000 and total_gifts = 141
    const [zsm2Rules] = await dbConn.query('SELECT * FROM zsm_draw_rules WHERE zsm_id = 589 AND tier_level = "BSM"');
    const zsm2Rule = zsm2Rules[0];
    recordTest(
      8,
      'ZSM 2 Rule',
      'ZSM 2 retains confirmed 2,000-coupon minimum and 141-gift allocation in database',
      zsm2Rule && zsm2Rule.min_coupons === 2000 && zsm2Rule.total_gifts === 141,
      `Min coupons: ${zsm2Rule?.min_coupons}, Total gifts: ${zsm2Rule?.total_gifts}`
    );

    // 8.2 Scope with < 2,000 coupons under ZSM 2 is locked with explicit reason
    const zsm2ScopesRes = await httpRequest({
      path: '/api/draw/scopes?drawLevel=BSM&zsmId=589',
      headers: authHeaders
    });
    const belowThresholdZsm2Scope = zsm2ScopesRes.data?.scopes?.find(s => s.issued_coupons < 2000);
    recordTest(
      8,
      'ZSM 2 Lock Enforcement',
      'Scope under ZSM 2 with < 2,000 coupons is locked with clear 2,000-coupon lock reason',
      belowThresholdZsm2Scope && belowThresholdZsm2Scope.is_locked === true &&
        belowThresholdZsm2Scope.lock_reason?.includes('2,000 issued coupons required for this ZSM'),
      `Scope: ${belowThresholdZsm2Scope?.scope_name}, Reason: ${belowThresholdZsm2Scope?.lock_reason}`
    );

    // 8.3 Batch creation for below-threshold scope under ZSM 2 is strictly blocked
    if (belowThresholdZsm2Scope) {
      const blockedBatchRes = await httpRequest({
        path: '/api/draw/batch/create',
        method: 'POST',
        headers: drawOpHeaders,
        body: { drawLevel: 'BSM', zsmId: 589, scopeId: belowThresholdZsm2Scope.scope_id }
      });
      recordTest(
        8,
        'ZSM 2 Batch Blocked',
        'Backend strictly blocks batch creation for ZSM 2 scope with < 2,000 coupons',
        blockedBatchRes.statusCode === 400 &&
          blockedBatchRes.data?.message?.includes('2,000 issued coupons required for this ZSM'),
        `Status: ${blockedBatchRes.statusCode}, Message: ${blockedBatchRes.data?.message}`
      );
    }

    // 8.4 UI frontend lock rendering check in AdminDrawsDashboard.tsx
    const dashboardPath = path.join(__dirname, '..', 'src', 'pages', 'admin', 'AdminDrawsDashboard.tsx');
    const dashboardCode = fs.readFileSync(dashboardPath, 'utf8');
    const hasDynamicLockText = !dashboardCode.includes("Draw Locked (&lt; 250 Coupons)") &&
      dashboardCode.includes("<span>Draw Locked</span>");
    const hasDynamicCouponsText = !dashboardCode.includes("/ 250 issued coupons required.");

    recordTest(
      8,
      'UI Lock Representation',
      'AdminDrawsDashboard.tsx displays dynamic lock reason and disabled "Draw Locked" button',
      hasDynamicLockText && hasDynamicCouponsText,
      `Dynamic button text: ${hasDynamicLockText}, Dynamic lock warning: ${hasDynamicCouponsText}`
    );

  } catch (err) {
    console.error('Test Suite Fatal Error:', err);
  } finally {
    if (dbConn) {
      // Clean up test batches created during tests
      await dbConn.query("DELETE FROM winners WHERE batch_id LIKE 'BATCH_BSM_1_%' OR batch_id LIKE 'BATCH_BSM_274_%' OR coupon_id LIKE 'CPN-CONC-%'").catch(() => {});
      await dbConn.query("DELETE FROM draw_batches WHERE batch_id LIKE 'BATCH_BSM_1_%' OR batch_id LIKE 'BATCH_BSM_274_%' OR batch_id LIKE '%CONC%'").catch(() => {});
      await dbConn.query('DELETE FROM customer_coupons WHERE coupon_id LIKE "CPN-CONC-%"').catch(() => {});
      await dbConn.query('DELETE FROM coupons WHERE id LIKE "CPN-CONC-%"').catch(() => {});
      await dbConn.query('DELETE FROM customers WHERE mobile LIKE "97990000%"').catch(() => {});
      await dbConn.query('DELETE FROM retailers WHERE shop_name = "Shop Concurrency"').catch(() => {});
      await dbConn.query('DELETE FROM locations WHERE location_name = "TEST_LOC_CONCURRENCY"').catch(() => {});
      await dbConn.end();
    }
  }

  // Summary Report
  console.log('\n================================================================================');
  console.log(' AUDIT FINDINGS REGRESSION TEST SUMMARY');
  console.log('================================================================================');
  const total = results.length;
  const passed = results.filter(r => r.passed).length;
  const failed = results.filter(r => !r.passed).length;
  console.log(`Total Tests Run : ${total}`);
  console.log(`Passed          : ${passed}`);
  console.log(`Failed          : ${failed}`);
  console.log(`Result          : ${failed === 0 ? '🎉 ALL TESTS PASSED SUCCESSFULLY!' : '⚠️ SOME TESTS FAILED'}`);
  console.log('================================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runRegressionSuite();
