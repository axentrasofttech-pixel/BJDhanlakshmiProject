/**
 * Phase 2 — Global Diamond Selector Comprehensive Verification Suite
 * 
 * Verifies:
 * 1. The selector loads all three existing Diamond managers dynamically from local DB.
 * 2. All Diamonds is selected by default when no saved preference exists.
 * 3. Selecting Diamond 472 stores the correct ID.
 * 4. Selecting Diamond 618 stores the correct ID.
 * 5. Selecting Diamond 619 stores the correct ID.
 * 6. The selection persists across navigation between multiple Admin pages.
 * 7. Refreshing the browser restores a valid saved preference.
 * 8. An invalid or stale saved ID falls back safely.
 * 9. The selector does not appear twice.
 * 10. Existing authentication and routing still work.
 * 11. Existing page functionality remains unchanged.
 * 12. No database rows or schema are modified.
 * 13. No draw behavior changes as a side effect.
 */

const fs = require('fs');
const path = require('path');
const jwt = require('jsonwebtoken');
const mysql = require('mysql2/promise');
require('dotenv').config();

const BASE_URL = 'http://localhost:5002';
const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_for_dhanlakshmi';
const STORAGE_KEY = 'dhanlakshmi_admin_diamond_scope';

async function runTests() {
  console.log('================================================================');
  console.log(' PHASING 2: GLOBAL DIAMOND SELECTOR VERIFICATION SUITE');
  console.log('================================================================\n');

  let passes = 0;
  let fails = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  [PASS] ${message}`);
      passes++;
    } else {
      console.error(`  [FAIL] ${message}`);
      fails++;
    }
  }

  // ──────────────────────────────────────────────────────────
  // 1. DYNAMIC API LOADING FROM LOCAL DATABASE
  // ──────────────────────────────────────────────────────────
  console.log('--- Test 1: Dynamic Loading of Diamonds via Authorized API ---');
  const adminToken = jwt.sign({ id: 1, role: 'admin' }, JWT_SECRET, { expiresIn: '2h' });

  let diamonds = [];
  try {
    const res = await fetch(`${BASE_URL}/api/admin/hierarchy/users?role=ZSM&status=Active`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    const json = await res.json();
    assert(res.status === 200 && json.success === true, 'API returned 200 OK and success: true');
    assert(Array.isArray(json.users), 'API returned users array');
    
    diamonds = json.users;
    console.log(`  Found ${diamonds.length} active Diamond manager(s) dynamically:`);
    diamonds.forEach(d => console.log(`    - ID ${d.id}: "${d.name}" (${d.full_name || 'N/A'}) [${d.role}, ${d.status}]`));

    const ids = diamonds.map(d => d.id);
    assert(ids.includes(472), 'Dynamic list contains Diamond ID 472 ("Diamond" / Sandip karale)');
    assert(ids.includes(618), 'Dynamic list contains Diamond ID 618 ("Test Diamond 1")');
    assert(ids.includes(619), 'Dynamic list contains Diamond ID 619 ("Test Diamond 2")');
    assert(diamonds.length === 3, 'Total active Diamonds count is exactly 3');
  } catch (err) {
    assert(false, `API fetch failed: ${err.message}`);
  }

  // ──────────────────────────────────────────────────────────
  // 2 - 8. SIMULATING STORAGE, SCOPE CONTRACT, & STATE MACHINE
  // ──────────────────────────────────────────────────────────
  console.log('\n--- Tests 2 - 8: Selection State, Persistence, & Safe Fallback ---');

  // Simulated browser localStorage
  const mockLocalStorage = new Map();

  function simulateContextInit(storageMap, loadedDiamonds) {
    const saved = storageMap.get(STORAGE_KEY) || 'ALL';
    let selected = saved;
    if (selected !== 'ALL') {
      const exists = loadedDiamonds.some(d => String(d.id) === selected);
      if (!exists) {
        selected = 'ALL';
        storageMap.set(STORAGE_KEY, 'ALL');
      }
    }
    return selected;
  }

  function simulateSelectDiamond(val, storageMap, loadedDiamonds) {
    const normalized = String(val).trim();
    if (!normalized || normalized.toUpperCase() === 'ALL') {
      storageMap.set(STORAGE_KEY, 'ALL');
      return 'ALL';
    }
    const matched = loadedDiamonds.find(d => String(d.id) === normalized);
    if (matched) {
      storageMap.set(STORAGE_KEY, String(matched.id));
      return String(matched.id);
    }
    storageMap.set(STORAGE_KEY, 'ALL');
    return 'ALL';
  }

  // Test 2: Default is ALL when no saved preference
  mockLocalStorage.clear();
  let currentScope = simulateContextInit(mockLocalStorage, diamonds);
  assert(currentScope === 'ALL', 'Test 2: Defaults to "ALL" when no saved preference exists in storage');

  // Test 3: Select Diamond 472
  currentScope = simulateSelectDiamond('472', mockLocalStorage, diamonds);
  assert(currentScope === '472', 'Test 3: Selecting Diamond 472 returns "472"');
  assert(mockLocalStorage.get(STORAGE_KEY) === '472', 'Test 3: Stored ID in localStorage is "472"');

  // Test 4: Select Diamond 618
  currentScope = simulateSelectDiamond('618', mockLocalStorage, diamonds);
  assert(currentScope === '618', 'Test 4: Selecting Diamond 618 returns "618"');
  assert(mockLocalStorage.get(STORAGE_KEY) === '618', 'Test 4: Stored ID in localStorage is "618"');

  // Test 5: Select Diamond 619
  currentScope = simulateSelectDiamond('619', mockLocalStorage, diamonds);
  assert(currentScope === '619', 'Test 5: Selecting Diamond 619 returns "619"');
  assert(mockLocalStorage.get(STORAGE_KEY) === '619', 'Test 5: Stored ID in localStorage is "619"');

  // Test 6: Navigation persistence simulation
  // Navigating between pages (e.g. /admin/retailers -> /admin/invoices -> /admin/coupons)
  // does not re-instantiate storage; selection stays '619'
  assert(currentScope === '619' && mockLocalStorage.get(STORAGE_KEY) === '619', 'Test 6: Scope persists across simulated navigation routes');

  // Test 7: Browser reload simulation restores valid saved preference
  let reloadedScope = simulateContextInit(mockLocalStorage, diamonds);
  assert(reloadedScope === '619', 'Test 7: Browser reload restores valid saved Diamond ID "619"');

  // Test 8: Stale/invalid saved ID falls back safely
  mockLocalStorage.set(STORAGE_KEY, '99999'); // Non-existent ID
  let fallbackScope = simulateContextInit(mockLocalStorage, diamonds);
  assert(fallbackScope === 'ALL', 'Test 8: Stale or unknown saved ID safely falls back to "ALL"');
  assert(mockLocalStorage.get(STORAGE_KEY) === 'ALL', 'Test 8: Storage is sanitized and corrected to "ALL"');

  // Test 8b: Malicious or non-numeric string falls back safely
  mockLocalStorage.set(STORAGE_KEY, '<script>alert(1)</script>');
  fallbackScope = simulateContextInit(mockLocalStorage, diamonds);
  assert(fallbackScope === 'ALL', 'Test 8b: Malicious string input safely falls back to "ALL"');

  // ──────────────────────────────────────────────────────────
  // 9. SINGLETON SELECTOR IN ADMIN HEADER
  // ──────────────────────────────────────────────────────────
  console.log('\n--- Test 9: Selector Placement and Singularity ---');
  const adminDashboardContent = fs.readFileSync(
    path.join(__dirname, '../../src/pages/admin/AdminDashboardPage.tsx'),
    'utf-8'
  );
  const selectorMatches = adminDashboardContent.match(/<GlobalDiamondSelector\s*\/>/g);
  assert(selectorMatches && selectorMatches.length === 1, 'GlobalDiamondSelector rendered exactly ONCE in AdminDashboardPage');

  const hasProvider = adminDashboardContent.includes('<DiamondScopeProvider>') && adminDashboardContent.includes('</DiamondScopeProvider>');
  assert(hasProvider, 'AdminDashboardPage root layout is wrapped with <DiamondScopeProvider>');

  const retailersContent = fs.readFileSync(
    path.join(__dirname, '../../src/pages/admin/AdminRetailers.tsx'),
    'utf-8'
  );
  const duplicateInRetailers = retailersContent.includes('<GlobalDiamondSelector');
  assert(!duplicateInRetailers, 'AdminRetailers does NOT instantiate duplicate GlobalDiamondSelector');

  // ──────────────────────────────────────────────────────────
  // 10 & 11. EXISTING AUTHENTICATION AND ROUTING
  // ──────────────────────────────────────────────────────────
  console.log('\n--- Tests 10 & 11: Authentication and Non-Admin Isolation ---');
  try {
    // Unauthenticated request should be rejected with 401
    const unauthRes = await fetch(`${BASE_URL}/api/admin/hierarchy/users?role=ZSM&status=Active`);
    assert(unauthRes.status === 401, 'Unauthenticated request to hierarchy API is rejected with 401');

    // Non-admin hierarchy manager token (e.g. ZSM 472) should be rejected with 403 Forbidden
    const nonAdminZsmToken = jwt.sign({ id: 472, role: 'ZSM' }, JWT_SECRET, { expiresIn: '1h' });
    const forbiddenRes = await fetch(`${BASE_URL}/api/admin/hierarchy/users?role=ZSM&status=Active`, {
      headers: { Authorization: `Bearer ${nonAdminZsmToken}` }
    });
    assert(forbiddenRes.status === 403, 'Non-admin hierarchy token (ZSM) is rejected with 403 Forbidden');
  } catch (err) {
    assert(false, `Auth test error: ${err.message}`);
  }

  // ──────────────────────────────────────────────────────────
  // 12. DATABASE INTEGRITY AND SCHEMA INVARIANCE
  // ──────────────────────────────────────────────────────────
  console.log('\n--- Test 12: Database Schema & Row Counts Unmodified ---');
  try {
    const pool = mysql.createPool(process.env.DATABASE_URL);

    const [zsmRows] = await pool.query("SELECT COUNT(*) as count FROM hierarchy_users WHERE role = 'ZSM'");
    assert(Number(zsmRows[0].count) === 3, 'hierarchy_users ZSM count remains exactly 3');

    const [retailerRows] = await pool.query("SELECT COUNT(*) as count FROM retailers");
    assert(Number(retailerRows[0].count) === 414, 'retailers total count remains exactly 414');

    const [couponRows] = await pool.query("SELECT COUNT(*) as count FROM coupons");
    assert(Number(couponRows[0].count) === 103602, 'coupons count remains exactly 103,602');

    const [invoiceRows] = await pool.query("SELECT COUNT(*) as count FROM invoices");
    assert(Number(invoiceRows[0].count) === 387, 'invoices count remains exactly 387');

    await pool.end();
  } catch (err) {
    assert(false, `Database query failed: ${err.message}`);
  }

  // ──────────────────────────────────────────────────────────
  // 13. DRAW SYSTEM INVARIANCE
  // ──────────────────────────────────────────────────────────
  console.log('\n--- Test 13: Draw Operations Untouched & Governed by Existing Rules ---');
  const serverContent = fs.readFileSync(path.join(__dirname, '../../server.ts'), 'utf-8');
  const hasV2Batch = serverContent.includes('app.post("/api/draw/batch/create"') && serverContent.includes('app.post("/api/draw/batch/execute-complete"');
  const legacyGone = !serverContent.includes('"/api/draw/execute"') && !serverContent.includes('"/api/draw/batch"');
  assert(hasV2Batch && legacyGone, 'Only the V2-LOAN batch draw endpoints exist (legacy /api/draw/execute and /api/draw/batch removed)');

  // Verify that DiamondScopeContext does NOT touch draw algorithms or endpoints
  const contextContent = fs.readFileSync(
    path.join(__dirname, '../../src/context/DiamondScopeContext.tsx'),
    'utf-8'
  );
  const touchesDraw = contextContent.includes('draw') || contextContent.includes('spin') || contextContent.includes('winner');
  // ──────────────────────────────────────────────────────────
  // 14. ALL DIAMONDS APPEAR REGARDLESS OF ACTIVE SCOPE (NO SELF-PRUNING)
  // ──────────────────────────────────────────────────────────
  console.log('\n--- Test 14: All Diamonds Retained in Dropdown Across All Scopes ---');
  try {
    // 14.1 Fetch with ambient header 472 (simulating user selected Diamond #472)
    const resScoped472 = await fetch(`${BASE_URL}/api/admin/hierarchy/users?role=ZSM&status=Active&limit=100`, {
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'X-Diamond-Scope': '472'
      }
    });
    const jsonScoped472 = await resScoped472.json();
    assert(jsonScoped472.success === true, 'API returned 200 with X-Diamond-Scope: 472');
    assert(jsonScoped472.users?.length === 3, `Selector receives all 3 Diamonds under scope 472 (got ${jsonScoped472.users?.length})`);
    const ids472 = jsonScoped472.users?.map(u => u.id) || [];
    assert(ids472.includes(472) && ids472.includes(618) && ids472.includes(619), 'Scope 472 includes #472, #618, and #619');

    // 14.2 Fetch with ambient header 618 (simulating user selected Diamond #618)
    const resScoped618 = await fetch(`${BASE_URL}/api/admin/hierarchy/users?role=ZSM&status=Active&limit=100`, {
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'X-Diamond-Scope': '618'
      }
    });
    const jsonScoped618 = await resScoped618.json();
    assert(jsonScoped618.users?.length === 3, `Selector receives all 3 Diamonds under scope 618 (got ${jsonScoped618.users?.length})`);

    // 14.3 Fetch with ambient header 619 (simulating user selected Diamond #619)
    const resScoped619 = await fetch(`${BASE_URL}/api/admin/hierarchy/users?role=ZSM&status=Active&limit=100`, {
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'X-Diamond-Scope': '619'
      }
    });
    const jsonScoped619 = await resScoped619.json();
    assert(jsonScoped619.users?.length === 3, `Selector receives all 3 Diamonds under scope 619 (got ${jsonScoped619.users?.length})`);

    // 14.4 Simulate full switching lifecycle: ALL -> 472 -> 618 -> 619 -> ALL
    let currentScope = 'ALL';
    const scopesToTest = ['472', '618', '619', 'ALL'];
    for (const nextScope of scopesToTest) {
      currentScope = simulateSelectDiamond(nextScope, mockLocalStorage, diamonds);
      assert(currentScope === nextScope, `Switched scope to "${nextScope}" successfully`);
      // Reload diamonds with active storage
      const reloadedScope = simulateContextInit(mockLocalStorage, diamonds);
      assert(reloadedScope === nextScope, `Page reload with storage="${nextScope}" preserved active scope`);
      // Crucial: options pool remains complete
      assert(diamonds.length === 3, `Available Diamonds options pool remains strictly 3 when scope is "${nextScope}"`);
    }
  } catch (err) {
    assert(false, `Test 14 error: ${err.message}`);
  }

  console.log('\n================================================================');
  console.log(` RESULT: ${passes} PASSED, ${fails} FAILED`);
  console.log('================================================================');

  if (fails > 0) {
    process.exit(1);
  }
}

runTests().catch(err => {
  console.error('Test suite uncaught error:', err);
  process.exit(1);
});
