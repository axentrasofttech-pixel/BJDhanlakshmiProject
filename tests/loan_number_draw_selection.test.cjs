/**
 * ============================================================================
 * LOAN-NUMBER-BASED LUCKY DRAW SELECTION & PREVIOUS WINNER EXCLUSION TEST
 * Project: B.J. Dhanlakshmi Mahaevents
 * Path: tests/loan_number_draw_selection.test.cjs
 * DB: dhanlakshmi_local_test
 * ============================================================================
 */

const http = require('http');
const mysql = require('mysql2/promise');
const { attachBsmScopeForRetailer, detachBsmScope } = require('./helpers/drawScopeFixture.cjs');
const FIX_TAG = 'loan_number_draw_selection';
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

function recordTest(suite, testName, passed, details = '') {
  results.push({ suite, testName, passed, details });
  const status = passed ? '✅ PASS' : '❌ FAIL';
  console.log(`[${status}] [${suite}] ${testName}${details ? ' — ' + details : ''}`);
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

async function runTests() {
  console.log('================================================================================');
  console.log(' STARTING LOAN-NUMBER-BASED LUCKY DRAW SELECTION & AUDIT SUITE');
  console.log(' Target Server: ' + BASE_URL);
  console.log(' Target Database: ' + DB_CONFIG.database);
  console.log('================================================================================\n');

  let dbConn = null;
  let adminToken = null;
  const zsmId = 472; // Sandip Karale (ZSM Diamond)
  let testLocId = null;
  let testRetailerId = null;
  const testBatchScope = 'TEST_LOC_LOAN_DRAW';

  try {
    // 0. Database Connection & Guard
    dbConn = await mysql.createConnection(DB_CONFIG);
    const [dbRows] = await dbConn.query('SELECT DATABASE() as current_db');
    if (dbRows[0].current_db !== 'dhanlakshmi_local_test') {
      throw new Error(`CRITICAL: Connected to non-test database: ${dbRows[0].current_db}. Aborting!`);
    }

    // 1. Authenticate Admin
    const loginRes = await httpRequest({
      path: '/api/admin/login',
      method: 'POST',
      body: { mobile: '8983889883', pin: '969969' }
    });
    if (!loginRes.data || !loginRes.data.token) {
      throw new Error('Failed to authenticate admin: ' + JSON.stringify(loginRes.data));
    }
    adminToken = loginRes.data.token;
    const authHeaders = { Authorization: `Bearer ${adminToken}` };
    const opAuthRes = await httpRequest({
      path: '/api/draw/workflow/authenticate',
      method: 'POST',
      body: { passcode: process.env.DRAW_OPERATOR_PASSCODE || 'START123' }
    });
    if (!opAuthRes.data?.token) {
      throw new Error('Failed to authenticate draw operator: ' + JSON.stringify(opAuthRes.data));
    }
    const drawOpHeaders = { Authorization: `Bearer ${opAuthRes.data.token}` };
    recordTest('Setup', 'Admin Authentication', true, 'Acquired JWT token');

    // 2. Clean up any previous test artifacts
    await dbConn.query('DELETE FROM winners WHERE coupon_id LIKE "CPN-LNTEST-%" OR coupon_id = "CPN-PRIOR-001"');
    await dbConn.query('DELETE FROM draw_batches WHERE scope_id IN (SELECT id FROM locations WHERE location_name = ?)', [testBatchScope]);
    await dbConn.query('DELETE FROM customer_coupons WHERE coupon_id LIKE "CPN-LNTEST-%" OR coupon_id = "CPN-PRIOR-001"');
    await dbConn.query('DELETE FROM coupons WHERE id LIKE "CPN-LNTEST-%" OR id = "CPN-PRIOR-001"');
    await dbConn.query('DELETE FROM customers WHERE mobile LIKE "97555000%"');
    await detachBsmScope(dbConn, { tag: FIX_TAG }).catch(() => { });
    await dbConn.query('DELETE FROM retailers WHERE shop_name = "Shop Loan Draw Test"');
    await detachBsmScope(dbConn, { tag: FIX_TAG }).catch(() => { });
    await dbConn.query('DELETE FROM locations WHERE location_name = ?', [testBatchScope]);

    // Create test location under ZSM 472
    const [locRes] = await dbConn.query(
      'INSERT INTO locations (location_name, base_name, zsm_id, display_order) VALUES (?, ?, ?, ?)',
      [testBatchScope, 'LOC_LOAN', zsmId, 9998]
    );
    testLocId = locRes.insertId;

    // Create test retailer
    const [retRes] = await dbConn.query(
      `INSERT INTO retailers (owner_name, contact_no, shop_name, location_id, role, payment_status, is_disqualified)
       VALUES (?, ?, ?, ?, 'Retailer', 'Paid', FALSE)`,
      ['Retailer LoanTest', '9755500000', 'Shop Loan Draw Test', testLocId]
    );
    await attachBsmScopeForRetailer(dbConn, { retailerId: retRes.insertId, tag: FIX_TAG });
    testRetailerId = retRes.insertId;

    // 3. Seed customers with distinct loan number profiles:
    // - 26 customers with unique loan numbers (LN-TEST-1001 to LN-TEST-1026), each having multiple coupons
    // - 3 customers with NULL loan numbers in customers table (should be excluded)
    // - 1 customer with a loan number that has ALREADY won a previous draw (LN-PRIOR-WINNER-77)
    const custValues = [];
    for (let i = 1; i <= 26; i++) {
      custValues.push([`Customer Valid ${i}`, `97555000${String(i).padStart(2, '0')}`, `LN-TEST-${1000 + i}`, false]);
    }
    // Customers without loan numbers (NULL in customers table)
    custValues.push(['Customer Null Loan 1', '9755500027', null, false]);
    custValues.push(['Customer Null Loan 2', '9755500028', null, false]);
    custValues.push(['Customer Null Loan 3', '9755500029', null, false]);
    // Customer with prior winning loan number
    custValues.push(['Customer Prior Winner', '9755500030', 'LN-PRIOR-WINNER-77', false]);

    await dbConn.query('INSERT INTO customers (name, mobile, loan_number, is_disqualified) VALUES ?', [custValues]);
    const [insertedCusts] = await dbConn.query(
      'SELECT id, name, mobile, loan_number FROM customers WHERE mobile LIKE "97555000%" ORDER BY id ASC'
    );
    const priorWinnerCust = insertedCusts.find(c => c.mobile === '9755500030');

    // Seed prior winner coupon in coupons table first to satisfy FK constraint
    await dbConn.query(
      'INSERT INTO coupons (id, retailer_id, location_id, status) VALUES (?, ?, ?, ?)',
      ['CPN-PRIOR-001', testRetailerId, testLocId, 'Active']
    );

    // Seed prior winner record with loan_number = 'LN-PRIOR-WINNER-77'
    await dbConn.query(
      `INSERT INTO winners (customer_id, retailer_id, coupon_id, prize_id, batch_id, reveal_order, announced, loan_number)
       VALUES (?, ?, 'CPN-PRIOR-001', 42, 'BATCH_PRIOR_TEST', 1, 1, 'LN-PRIOR-WINNER-77')`,
      [priorWinnerCust.id, testRetailerId]
    );

    // Seed 260 coupons and distribute to customers
    const couponValues = [];
    for (let i = 1; i <= 260; i++) {
      couponValues.push([`CPN-LNTEST-${String(i).padStart(4, '0')}`, testRetailerId, testLocId, 'Active']);
    }
    await dbConn.query('INSERT INTO coupons (id, retailer_id, location_id, status) VALUES ?', [couponValues]);

    // Assign customer_coupons (multi-coupon distribution where each customer gets ~8-9 coupons)
    const ccValues = [];
    for (let i = 1; i <= 260; i++) {
      const cust = insertedCusts[(i - 1) % insertedCusts.length];
      // For customer 28, put empty string in customer_coupons to test empty string edge case
      const ccLoan = cust.mobile === '9755500028' ? '' : cust.loan_number;
      ccValues.push([cust.id, `CPN-LNTEST-${String(i).padStart(4, '0')}`, ccLoan]);
    }
    await dbConn.query('INSERT INTO customer_coupons (customer_id, coupon_id, loan_number) VALUES ?', [ccValues]);

    recordTest(
      'Setup',
      'Database Seeded with Multi-Coupon Customers & Edge-Case Loan Numbers',
      true,
      'Seeded 260 coupons, 26 valid multi-coupon customers, null/empty loan numbers, and prior winner'
    );

    // --------------------------------------------------------------------------
    // TEST 1: Scope Eligibility & Unique Loan Number Counting
    // --------------------------------------------------------------------------
    // Expected unique eligible loan numbers:
    // - 26 unique valid loan numbers (each has multiple coupons, deduplicated into 1 candidate)
    // - Null / empty / whitespace loan numbers EXCLUDED
    // - Prior winner (LN-PRIOR-WINNER-77) EXCLUDED
    // Total eligible unique loan numbers = 26.
    const previewRes = await httpRequest({
      path: `/api/draw/preview-scope?drawLevel=BSM&zsmId=${zsmId}&scopeId=${testLocId}`,
      method: 'GET',
      headers: authHeaders
    });

    const preview = previewRes.data?.preview || previewRes.data;
    const isEligible = previewRes.statusCode === 200 && preview?.is_eligible === true;
    recordTest(
      'Suite 1: Eligibility',
      'Preview Scope returns successful eligibility',
      isEligible,
      `Issued coupons: ${preview?.issued_coupons}`
    );

    recordTest(
      'Suite 1: Eligibility',
      'Unique Eligible Loan Numbers counted accurately (Excludes null/empty and prior winners)',
      preview.eligible_unique_customers === 26,
      `Count: ${preview.eligible_unique_customers} (Expected: 26 unique loan numbers)`
    );

    recordTest(
      'Suite 1: Eligibility',
      'Previously excluded winning loan number detected',
      preview.previously_excluded_winners >= 1,
      `Previously excluded: ${preview.previously_excluded_winners}`
    );

    // Verify sample participants list does not contain any null, empty, or prior winner loan numbers
    const sampleParticipants = preview.participants || [];
    const hasNullOrEmptyLoan = sampleParticipants.some(p => !p.loan_number || !String(p.loan_number).trim());
    recordTest(
      'Suite 1: Eligibility',
      'Sample participants strictly exclude records without valid loan numbers',
      !hasNullOrEmptyLoan,
      `Inspected ${sampleParticipants.length} sample participants`
    );

    const hasPriorWinnerInSample = sampleParticipants.some(p => p.loan_number === 'LN-PRIOR-WINNER-77');
    recordTest(
      'Suite 1: Eligibility',
      'Prior winning loan number LN-PRIOR-WINNER-77 excluded from sample participants',
      !hasPriorWinnerInSample,
      'Prior winner is absent'
    );

    // Verify participant deduplication: each unique loan number appears at most once in participants
    const loanCounts = {};
    for (const p of sampleParticipants) {
      const ln = p.loan_number;
      loanCounts[ln] = (loanCounts[ln] || 0) + 1;
    }
    const hasDuplicates = Object.values(loanCounts).some(cnt => cnt > 1);
    recordTest(
      'Suite 1: Eligibility',
      'Customers with multiple coupons are deduplicated into exactly 1 candidate ticket per loan number',
      !hasDuplicates && sampleParticipants.length === 26,
      `Candidates: ${sampleParticipants.length}, Unique loan numbers: ${Object.keys(loanCounts).length}`
    );

    // --------------------------------------------------------------------------
    // TEST 2: Batch Creation with Loan Number Identity & Winner Deduplication
    // --------------------------------------------------------------------------
    const createRes = await httpRequest({
      path: '/api/draw/batch/create',
      method: 'POST',
      headers: drawOpHeaders,
      body: { drawLevel: 'BSM', zsmId, scopeId: testLocId }
    });

    const createData = createRes.data;
    const batchId = createData?.batch_id;
    recordTest(
      'Suite 2: Batch Creation',
      'Draw Batch created successfully with loan-number based selection',
      createRes.statusCode === 200 && Boolean(batchId),
      `Batch ID: ${batchId}`
    );

    // Total winners awarded should match the 25 gifts for the 250+ tier (out of 26 unique loans)
    recordTest(
      'Suite 2: Batch Creation',
      'Total winners awarded matches configured tier gifts (25 winners from 26 unique loan numbers)',
      createData.total_winners_count === 25,
      `Total winners: ${createData.total_winners_count} (Configured: 25)`
    );

    // Check first winner has valid non-empty loan number
    const firstWinnerLoan = createData.current_winner?.loan_number;
    recordTest(
      'Suite 2: Batch Creation',
      'First winner has authoritative loan number populated',
      Boolean(firstWinnerLoan && String(firstWinnerLoan).trim()),
      `Loan Number: ${firstWinnerLoan}`
    );

    // Check wheel segments contain loan numbers
    const segments = createData.wheel_segments || [];
    const allSegmentsHaveLoan = segments.length > 0 && segments.every(s => Boolean(s.loanNumber));
    recordTest(
      'Suite 2: Batch Creation',
      'Wheel segments contain authoritative loan numbers for candidate display',
      allSegmentsHaveLoan,
      `Sample segment loan: ${segments[0]?.loanNumber}`
    );

    // --------------------------------------------------------------------------
    // TEST 3: Persistence in Database & Uniqueness of Winning Loan Numbers
    // --------------------------------------------------------------------------
    const [dbWinners] = await dbConn.query(
      `SELECT id, customer_id, coupon_id, prize_id, loan_number, reveal_order, announced
       FROM winners
       WHERE batch_id = ?
       ORDER BY reveal_order ASC`,
      [batchId]
    );

    recordTest(
      'Suite 3: Persistence',
      'All 25 winners persisted in database with dedicated loan_number column',
      dbWinners.length === 25 && dbWinners.every(w => Boolean(w.loan_number && String(w.loan_number).trim())),
      `Persisted count: ${dbWinners.length}`
    );

    // Verify all 21 winning loan numbers in this batch are 100% UNIQUE
    const winningLoanNumbers = dbWinners.map(w => String(w.loan_number).trim());
    const uniqueWinningLoanSet = new Set(winningLoanNumbers);
    recordTest(
      'Suite 3: Persistence',
      'Zero duplicate loan numbers among winners in the batch',
      uniqueWinningLoanSet.size === dbWinners.length,
      `Unique loan count: ${uniqueWinningLoanSet.size} / ${dbWinners.length}`
    );

    // Verify prior winning loan number did not win again
    const priorWonAgain = winningLoanNumbers.includes('LN-PRIOR-WINNER-77');
    recordTest(
      'Suite 3: Persistence',
      'Previous winning loan number did not win again',
      !priorWonAgain,
      'LN-PRIOR-WINNER-77 was strictly excluded'
    );

    // Verify customers with null/empty loan numbers did not win
    const invalidWon = dbWinners.some(w => !w.loan_number || w.loan_number === '' || w.loan_number.trim() === '');
    recordTest(
      'Suite 3: Persistence',
      'Customers with null or empty loan numbers never win prizes',
      !invalidWon,
      'All winning records have valid non-empty loan numbers'
    );

    // --------------------------------------------------------------------------
    // TEST 4: Batch Completion & Reveal All
    // --------------------------------------------------------------------------
    const completeRes = await httpRequest({
      path: '/api/draw/batch/complete-all',
      method: 'POST',
      headers: drawOpHeaders,
      body: { batchId }
    });

    recordTest(
      'Suite 4: Completion',
      'Batch completed successfully with all winners announced',
      completeRes.statusCode === 200 && completeRes.data?.success === true,
      `Revealed: ${completeRes.data?.revealed_winners_count}`
    );

    // --------------------------------------------------------------------------
    // TEST 5: Winner Listing API Enriched with Loan Number, Location & Draw Level
    // --------------------------------------------------------------------------
    const winnersApiRes = await httpRequest({
      path: `/api/admin/winners?draw_level=BSM&search=${encodeURIComponent('LN-TEST-')}`,
      method: 'GET',
      headers: authHeaders
    });

    const apiWinners = Array.isArray(winnersApiRes.data) ? winnersApiRes.data : [];
    const foundOurBatchWinners = apiWinners.filter(w => w.batch_id === batchId);
    recordTest(
      'Suite 5: Winner API',
      'GET /api/admin/winners returns enriched fields (loan_number, draw_level, location_name)',
      foundOurBatchWinners.length === 25 && foundOurBatchWinners.every(w => Boolean(w.loan_number && w.draw_level && w.location_name)),
      `Returned: ${foundOurBatchWinners.length} winners with loan_number: ${foundOurBatchWinners[0]?.loan_number}, draw_level: ${foundOurBatchWinners[0]?.draw_level}`
    );

    // Search specifically by loan number
    const singleLoanSearch = winningLoanNumbers[0];
    const searchRes = await httpRequest({
      path: `/api/admin/winners?search=${encodeURIComponent(singleLoanSearch)}`,
      method: 'GET',
      headers: authHeaders
    });
    const searchData = Array.isArray(searchRes.data) ? searchRes.data : [];
    const matchedLoan = searchData.find(w => w.loan_number === singleLoanSearch);
    recordTest(
      'Suite 5: Winner API',
      'GET /api/admin/winners successfully searches and filters by exact loan number',
      Boolean(matchedLoan),
      `Searched: ${singleLoanSearch}, Matched: ${matchedLoan?.customer_name}`
    );

    // --------------------------------------------------------------------------
    // TEST 6: Revert Draw Batch Restores Loan Number Eligibility
    // --------------------------------------------------------------------------
    const revertRes = await httpRequest({
      path: '/api/draw/batch/revert',
      method: 'POST',
      headers: authHeaders,
      body: { batchId, reason: 'Test verification revert' }
    });

    const isReverted = revertRes.statusCode === 200 && revertRes.data?.success === true;
    recordTest(
      'Suite 6: Revert',
      'Revert Draw Batch executes cleanly without leaving orphaned records',
      isReverted,
      revertRes.data?.message
    );

    const [remainingWinners] = await dbConn.query('SELECT count(*) as count FROM winners WHERE batch_id = ?', [batchId]);
    recordTest(
      'Suite 6: Revert',
      'All winners from reverted batch deleted from database',
      remainingWinners[0].count === 0,
      `Remaining: ${remainingWinners[0].count}`
    );

    // After revert, preview should show the 26 unique loan numbers eligible again!
    const postRevertPreview = await httpRequest({
      path: `/api/draw/preview-scope?drawLevel=BSM&zsmId=${zsmId}&scopeId=${testLocId}`,
      method: 'GET',
      headers: authHeaders
    });
    const postPreview = postRevertPreview.data?.preview || postRevertPreview.data;
    recordTest(
      'Suite 6: Revert',
      'Loan numbers restored to eligible state after revert (26 eligible loan numbers available again)',
      postPreview?.eligible_unique_customers === 26,
      `Eligible after revert: ${postPreview?.eligible_unique_customers}`
    );

    // --------------------------------------------------------------------------
    // CLEANUP
    // --------------------------------------------------------------------------
    await dbConn.query('DELETE FROM winners WHERE coupon_id = "CPN-PRIOR-001"');
    await dbConn.query('DELETE FROM customer_coupons WHERE coupon_id LIKE "CPN-LNTEST-%" OR coupon_id = "CPN-PRIOR-001"');
    await dbConn.query('DELETE FROM coupons WHERE id LIKE "CPN-LNTEST-%" OR id = "CPN-PRIOR-001"');
    await dbConn.query('DELETE FROM customers WHERE mobile LIKE "97555000%"');
    await detachBsmScope(dbConn, { tag: FIX_TAG }).catch(() => { });
    await dbConn.query('DELETE FROM retailers WHERE shop_name = "Shop Loan Draw Test"');
    await detachBsmScope(dbConn, { tag: FIX_TAG }).catch(() => { });
    await dbConn.query('DELETE FROM locations WHERE location_name = ?', [testBatchScope]);
    recordTest('Teardown', 'Cleaned up temporary test artifacts safely', true);

  } catch (err) {
    console.error('Fatal error during test execution:', err);
    recordTest('Suite Error', 'Test execution halted with exception', false, err.message);
  } finally {
    if (dbConn) await dbConn.end();

    console.log('\n================================================================================');
    console.log(' TEST EXECUTION SUMMARY');
    console.log('================================================================================');
    const passed = results.filter(r => r.passed).length;
    const failed = results.filter(r => !r.passed).length;
    console.log(`Total Tests Run: ${results.length}`);
    console.log(`Passed: ${passed}`);
    console.log(`Failed: ${failed}`);
    console.log('================================================================================\n');

    if (failed > 0) {
      process.exit(1);
    }
  }
}

runTests();
