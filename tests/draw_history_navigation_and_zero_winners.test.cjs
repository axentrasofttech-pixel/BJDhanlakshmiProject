/**
 * ==============================================================================
 * Regression Test Suite:
 * 1. Draw History Navigation (Back Button, Direct URL, Refresh, Query Sync)
 * 2. Truthful Zero-Winner Draw Handling & Zero-Winner Batch Verification
 * 3. Prize Allocation, Winner Persistence & Loan Number Validation
 * ==============================================================================
 */

const mysql = require('mysql2/promise');
const { attachBsmScopeForRetailer, detachBsmScope } = require('./helpers/drawScopeFixture.cjs');
const FIX_TAG = 'draw_history_navigation_and_zero_winners';
const jwt = require('jsonwebtoken');
const http = require('http');
require('dotenv').config();

const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_for_dhanlakshmi';
const PORT = process.env.PORT || 5002;
const BASE_URL = `http://127.0.0.1:${PORT}`;

function httpRequest(options, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, headers: res.headers, body: JSON.parse(data) });
        } catch (e) {
          resolve({ status: res.statusCode, headers: res.headers, raw: data });
        }
      });
    });
    req.on('error', reject);
    if (body) {
      req.write(typeof body === 'string' ? body : JSON.stringify(body));
    }
    req.end();
  });
}

async function runTestSuite() {
  console.log('========================================================================');
  console.log('🧪 TEST SUITE: Draw History Navigation & Zero-Winner Truthful Handling');
  console.log('========================================================================\n');

  const pool = mysql.createPool(process.env.DATABASE_URL);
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

  const adminToken = jwt.sign({ id: 1, role: 'admin' }, JWT_SECRET, { expiresIn: '1h' });
  const authHeaders = {
    'Authorization': `Bearer ${adminToken}`,
    'Content-Type': 'application/json'
  };
  const drawOpToken = jwt.sign({ id: 0, username: 'draw_operator', role: 'draw_operator', name: 'Test Draw Operator' }, JWT_SECRET, { expiresIn: '1h' });
  const drawOpHeaders = {
    'Authorization': `Bearer ${drawOpToken}`,
    'Content-Type': 'application/json'
  };

  let zeroWinnerFixtureBatchId = null;
  try {
    // -------------------------------------------------------------------------
    // TEST 1: Inspect Specific Target Test Draw BATCH_BSM_483_1792825839706
    // -------------------------------------------------------------------------
    console.log('--- Test 1: Completed Test Draw With Zero Winners (own fixture) ---');
    // Fixture: a COMPLETED BSM batch with zero winner rows (previously this relied on a specific historical
    // batch, BATCH_BSM_483_1792825839706, that only existed in one copy of the test DB).
    const targetBatchId = `BATCH_BSM_HISTZERO_${Date.now()}`;
    zeroWinnerFixtureBatchId = targetBatchId;
    await pool.query(
      `INSERT INTO draw_batches (batch_id, draw_level, zsm_id, scope_id, scope_name, total_coupons, eligible_customers_count,
                                 total_winners_count, revealed_winners_count, status, completed_at)
       VALUES (?, 'BSM', 472, NULL, 'TEST_LOCATION_B_AUTOTEST', 0, 0, 0, 0, 'COMPLETED', NOW())`,
      [targetBatchId]
    );

    const [dbBatchRows] = await pool.query(
      'SELECT batch_id, draw_level, scope_id, scope_name, status, total_winners_count, revealed_winners_count, completed_at FROM draw_batches WHERE batch_id = ?',
      [targetBatchId]
    );

    assert(dbBatchRows.length === 1, `Target batch ${targetBatchId} exists in draw_batches`);
    const dbBatch = dbBatchRows[0];
    assert(dbBatch.scope_name === 'TEST_LOCATION_B_AUTOTEST', `Scope name is TEST_LOCATION_B_AUTOTEST (got ${dbBatch.scope_name})`);
    assert(dbBatch.draw_level === 'BSM', `Draw level is BSM (got ${dbBatch.draw_level})`);
    assert(dbBatch.status === 'COMPLETED', `Draw status is COMPLETED (got ${dbBatch.status})`);

    const [dbWinners] = await pool.query('SELECT id, customer_id, prize_id, loan_number FROM winners WHERE batch_id = ?', [targetBatchId]);
    assert(dbWinners.length === 0, `Database winners table contains 0 rows for this batch (actual: ${dbWinners.length})`);

    // Verify GET /api/draw/batch/winners returns truthful 0 winners plus batch metadata
    const batchRes = await httpRequest({
      hostname: '127.0.0.1',
      port: PORT,
      path: `/api/draw/batch/winners?batchId=${encodeURIComponent(targetBatchId)}`,
      method: 'GET',
      headers: authHeaders
    });

    assert(batchRes.status === 200, `GET /api/draw/batch/winners returned 200 (got ${batchRes.status})`);
    assert(batchRes.body.success === true, 'Response success is true');
    assert(batchRes.body.batchId === targetBatchId, `Response batchId matches ${targetBatchId}`);
    assert(Array.isArray(batchRes.body.winners) && batchRes.body.winners.length === 0, `Truthful 0 winners returned (got ${batchRes.body.winners?.length})`);
    assert(batchRes.body.batch !== undefined && batchRes.body.batch !== null, 'Batch metadata is included in the response');
    assert(batchRes.body.batch.scope_name === 'TEST_LOCATION_B_AUTOTEST', 'Batch metadata contains scope_name TEST_LOCATION_B_AUTOTEST');
    assert(batchRes.body.batch.draw_level === 'BSM', 'Batch metadata contains draw_level BSM');

    // -------------------------------------------------------------------------
    // TEST 2: Draw History Endpoint Includes Completed Batch
    // -------------------------------------------------------------------------
    console.log('\n--- Test 2: Draw History Endpoint List ---');
    const historyRes = await httpRequest({
      hostname: '127.0.0.1',
      port: PORT,
      path: '/api/draw/history?status=COMPLETED&limit=100',
      method: 'GET',
      headers: authHeaders
    });

    assert(historyRes.status === 200, `GET /api/draw/history returned 200 (got ${historyRes.status})`);
    assert(historyRes.body.success === true, 'History response success is true');
    assert(Array.isArray(historyRes.body.history), 'History response contains history array');

    const foundTargetInHistory = historyRes.body.history.some(b => b.batch_id === targetBatchId);
    assert(foundTargetInHistory, `Target batch ${targetBatchId} is listed in draw history`);

    // -------------------------------------------------------------------------
    // TEST 3: Navigation Parameter Synchronizations and State Contracts
    // -------------------------------------------------------------------------
    console.log('\n--- Test 3: Navigation and URL State Contract ---');
    // Verify that /api/draw/history supports level and zsm filters
    const zsmHistoryRes = await httpRequest({
      hostname: '127.0.0.1',
      port: PORT,
      path: '/api/draw/history?zsmId=472',
      method: 'GET',
      headers: authHeaders
    });
    assert(zsmHistoryRes.status === 200, `GET /api/draw/history?zsmId=472 returned 200`);
    assert(Array.isArray(zsmHistoryRes.body.history), 'Returns filtered history by ZSM');

    // -------------------------------------------------------------------------
    // TEST 4: Zero Eligible Participants Produces Truthful Rejection (No Fake Winners)
    // -------------------------------------------------------------------------
    console.log('\n--- Test 4: Zero Eligible Participants Protection ---');
    // Attempt batch creation on a non-existent scope or scope with 0 participants
    const zeroParticipantsRes = await httpRequest({
      hostname: '127.0.0.1',
      port: PORT,
      path: '/api/draw/batch/create',
      method: 'POST',
      headers: drawOpHeaders
    }, {
      drawLevel: 'BSM',
      zsmId: 472,
      scopeId: 999999
    });

    assert(
      zeroParticipantsRes.status === 400 || zeroParticipantsRes.status === 404 || zeroParticipantsRes.body?.success === false,
      `Creating batch with zero eligible participants is rejected (status ${zeroParticipantsRes.status}, message: ${zeroParticipantsRes.body?.message})`
    );

    // Verify no fake batch was created
    const [fakeBatches] = await pool.query('SELECT id FROM draw_batches WHERE scope_id = 999999');
    assert(fakeBatches.length === 0, 'No fake batch created in database');

    // -------------------------------------------------------------------------
    // TEST 5: Complete Deterministic Draw with Valid Participants & Loan Numbers
    // -------------------------------------------------------------------------
    console.log('\n--- Test 5: Deterministic Execution, Loan Numbers & Winner Persistence ---');
    const testTimestamp = Date.now();
    const testLocName = `TEST_REGRESSION_LOC_${testTimestamp}`;

    // Create test location under ZSM 472
    const [locInsert] = await pool.query(
      'INSERT INTO locations (location_name, base_name, zsm_id, display_order) VALUES (?, ?, 472, 9999)',
      [testLocName, testLocName]
    );
    const testScopeId = locInsert.insertId;

    // Create test retailer
    const [retInsert] = await pool.query(
      'INSERT INTO retailers (owner_name, contact_no, shop_name, location_id, role, payment_status, is_disqualified, status) VALUES ("Reg Owner", "9899000001", ?, ?, "Retailer", "Paid", 0, "Approved")',
      [`Shop Reg_${testTimestamp}`, testScopeId]
    );
    await attachBsmScopeForRetailer(pool, { retailerId: retInsert.insertId, tag: FIX_TAG });
    const testRetailerId = retInsert.insertId;

    // Create 26 test customers with valid loan numbers and 10 coupons each (260 coupons >= 250, 26 loans >= 25 gifts)
    const testLoanNumbers = Array.from({ length: 26 }, (_, i) => `LN-REG-${testTimestamp}-${i + 1}`);
    const customerIds = [];
    for (let i = 0; i < testLoanNumbers.length; i++) {
      const [cIns] = await pool.query(
        'INSERT INTO customers (name, mobile, loan_number) VALUES (?, ?, ?)',
        [`Customer Reg ${i + 1}`, `98991000${String(i).padStart(2, '0')}`, testLoanNumbers[i]]
      );
      customerIds.push(cIns.insertId);

      for (let c = 0; c < 10; c++) {
        const cpnId = `CPN-REG-${testTimestamp}-${i}-${c}`;
        await pool.query(
          'INSERT INTO coupons (id, retailer_id, status) VALUES (?, ?, "assigned")',
          [cpnId, testRetailerId]
        );
        await pool.query(
          'INSERT INTO customer_coupons (coupon_id, customer_id, loan_number) VALUES (?, ?, ?)',
          [cpnId, cIns.insertId, testLoanNumbers[i]]
        );
      }
    }

    // Create batch for test location
    const createBatchRes = await httpRequest({
      hostname: '127.0.0.1',
      port: PORT,
      path: '/api/draw/batch/create',
      method: 'POST',
      headers: drawOpHeaders
    }, {
      drawLevel: 'BSM',
      zsmId: 472,
      scopeId: testScopeId
    });

    assert(createBatchRes.status === 200, `Batch created successfully (status ${createBatchRes.status})`);
    const newBatchId = createBatchRes.body?.batch_id;
    assert(Boolean(newBatchId), `Valid newBatchId returned: ${newBatchId}`);

    // Execute complete draw
    const completeRes = await httpRequest({
      hostname: '127.0.0.1',
      port: PORT,
      path: '/api/draw/batch/execute-complete',
      method: 'POST',
      headers: authHeaders
    }, {
      drawLevel: 'BSM',
      zsmId: 472,
      scopeId: testScopeId
    });

    assert(completeRes.status === 200, `Batch executed to completion (status ${completeRes.status})`);
    assert(completeRes.body?.success === true, 'Execution reported success');
    const allocatedWinners = completeRes.body?.winners || [];
    assert(allocatedWinners.length > 0, `Allocated ${allocatedWinners.length} winners`);

    // Verify all allocated winners have valid loan numbers
    const allHaveLoanNumbers = allocatedWinners.every(w => Boolean(w.loan_number && String(w.loan_number).trim()));
    assert(allHaveLoanNumbers, 'All allocated winners have verified non-empty loan numbers');

    // Verify winners in database
    const [persistedWinners] = await pool.query(
      'SELECT id, coupon_id, customer_id, prize_id, loan_number FROM winners WHERE batch_id = ?',
      [newBatchId]
    );
    assert(persistedWinners.length === allocatedWinners.length, `Database persisted count (${persistedWinners.length}) exactly matches allocated count (${allocatedWinners.length})`);

    // Verify winners API endpoint returns enriched batch and all winners
    const enrichedRes = await httpRequest({
      hostname: '127.0.0.1',
      port: PORT,
      path: `/api/draw/batch/winners?batchId=${encodeURIComponent(newBatchId)}`,
      method: 'GET',
      headers: authHeaders
    });

    assert(enrichedRes.status === 200, 'GET /api/draw/batch/winners returned 200');
    assert(enrichedRes.body.winners.length === persistedWinners.length, `API returned all ${persistedWinners.length} winners`);
    assert(enrichedRes.body.batch?.batch_id === newBatchId, 'API returned batch record');
    assert(enrichedRes.body.batch?.status === 'COMPLETED', 'API batch status is COMPLETED');

    // -------------------------------------------------------------------------
    // TEST 6: Teardown and Clean Up Test Records Cleanly
    // -------------------------------------------------------------------------
    console.log('\n--- Test 6: Clean Teardown of Temporary Test Data ---');
    await pool.query('DELETE FROM winners WHERE batch_id = ?', [newBatchId]);
    await pool.query('DELETE FROM draw_batch_proofs WHERE batch_id = ?', [newBatchId]);
    await pool.query('DELETE FROM draw_audits WHERE draw_hash = ?', [newBatchId]);
    await pool.query('DELETE FROM draw_batches WHERE batch_id = ?', [newBatchId]);
    await pool.query('DELETE FROM customer_coupons WHERE coupon_id LIKE ?', [`CPN-REG-${testTimestamp}-%`]);
    await pool.query('DELETE FROM coupons WHERE id LIKE ?', [`CPN-REG-${testTimestamp}-%`]);
    if (customerIds.length) await pool.query('DELETE FROM customers WHERE id IN (?)', [customerIds]);
    await detachBsmScope(pool, { tag: FIX_TAG }).catch(() => { });
    await pool.query('DELETE FROM retailers WHERE id = ?', [testRetailerId]);
    await detachBsmScope(pool, { tag: FIX_TAG }).catch(() => { });
    await pool.query('DELETE FROM locations WHERE id = ?', [testScopeId]);

    const [remainingTestBatches] = await pool.query('SELECT id FROM draw_batches WHERE batch_id = ?', [newBatchId]);
    assert(remainingTestBatches.length === 0, 'No orphaned test batch left behind in database');

    const [remainingTestWinners] = await pool.query('SELECT id FROM winners WHERE batch_id = ?', [newBatchId]);
    assert(remainingTestWinners.length === 0, 'No orphaned test winners left behind in database');

  } catch (err) {
    console.error('Test suite error:', err);
    assert(false, `Test suite encountered unexpected error: ${err.message}`);
  } finally {
    if (zeroWinnerFixtureBatchId) {
      await pool.query('DELETE FROM draw_batches WHERE batch_id = ?', [zeroWinnerFixtureBatchId]).catch(() => { });
    }
    await pool.end();
  }

  console.log('\n========================================================================');
  console.log(`TEST SUMMARY: ${passed} Passed, ${failed} Failed`);
  console.log('========================================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

runTestSuite();
