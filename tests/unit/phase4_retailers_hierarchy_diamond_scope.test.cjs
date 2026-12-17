const http = require('http');
const mysql = require('mysql2/promise');
const jwt = require('jsonwebtoken');
require('dotenv').config();

const BASE_URL = process.env.BASE_URL || 'http://localhost:5002';
const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_for_dhanlakshmi';
const dbUrl = (process.env.DATABASE_URL || "mysql://root:password@127.0.0.1:3306/newdhanlakshmi_db").replace('@localhost:', '@127.0.0.1:');

const adminToken = jwt.sign({ id: 1, username: 'admin', role: 'admin' }, JWT_SECRET, { expiresIn: '8h' });
const nonAdminToken = jwt.sign({ id: 472, username: 'zsm_operator', role: 'ZSM' }, JWT_SECRET, { expiresIn: '8h' });

function request(path, options = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE_URL);
    const reqOptions = {
      method: options.method || 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    };

    const req = http.request(url, reqOptions, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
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
          data: json
        });
      });
    });

    req.on('error', reject);
    if (options.body) {
      req.write(typeof options.body === 'string' ? options.body : JSON.stringify(options.body));
    }
    req.end();
  });
}

async function runTests() {
  console.log("========================================================================");
  console.log(" PHASE 4: GLOBAL DIAMOND SCOPE RETAILERS & DIRECTORIES VERIFICATION");
  console.log("========================================================================\n");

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

  const pool = mysql.createPool(dbUrl);

  try {
    // ----------------------------------------------------
    // Suite 1: Dynamic Discovery of Active Diamonds
    // ----------------------------------------------------
    console.log("--- 1. Dynamic Discovery of Active Diamonds ---");
    const zsmListRes = await request('/api/admin/hierarchy/users?role=ZSM&status=Active', {
      headers: { 'Authorization': `Bearer ${adminToken}` }
    });

    assert(zsmListRes.statusCode === 200, "Hierarchy users API returned 200 OK");
    const discoveredDiamonds = zsmListRes.data?.users || [];
    assert(discoveredDiamonds.length >= 3, `Discovered ${discoveredDiamonds.length} active Diamonds dynamically from database`);

    for (const d of discoveredDiamonds) {
      console.log(`    - ID ${d.id}: "${d.name}" (${d.full_name || 'N/A'}) [path: ${d.path}]`);
    }

    // ----------------------------------------------------
    // Suite 2: Global Scope (ALL Diamonds) Baseline Verification
    // ----------------------------------------------------
    console.log("\n--- 2. Global Scope (ALL Diamonds) Baseline Verification ---");

    // 2a. Retailers (Global / ALL)
    const allRetailersRes = await request('/api/retailers?page=1&limit=25&role=Retailer', {
      headers: { 'Authorization': `Bearer ${adminToken}` }
    });
    assert(allRetailersRes.statusCode === 200, "ALL Scope /api/retailers returned 200 OK");
    const allRetailersTotal = allRetailersRes.data?.pagination?.total;
    assert(allRetailersTotal === 414, `ALL Scope: Total Retailers === 414 (actual: ${allRetailersTotal})`);
    assert(Array.isArray(allRetailersRes.data?.retailers) && allRetailersRes.data?.retailers.length === 25, "ALL Scope: Paginated 25 retailers returned");

    // 2b. ZSM Directory (Global / ALL)
    const allZsmsRes = await request('/api/admin/zsm?page=1&limit=10', {
      headers: { 'Authorization': `Bearer ${adminToken}` }
    });
    assert(allZsmsRes.statusCode === 200, "ALL Scope /api/admin/zsm returned 200 OK");
    assert(allZsmsRes.data?.pagination?.total === 3, `ALL Scope: Total ZSMs === 3 (actual: ${allZsmsRes.data?.pagination?.total})`);

    // 2c. RSM Directory (Global / ALL)
    const allRsmsRes = await request('/api/admin/hierarchy/users?role=RSM&page=1&limit=20', {
      headers: { 'Authorization': `Bearer ${adminToken}` }
    });
    assert(allRsmsRes.statusCode === 200, "ALL Scope RSM directory returned 200 OK");
    assert(allRsmsRes.data?.pagination?.total === 10, `ALL Scope: Total RSMs === 10 (actual: ${allRsmsRes.data?.pagination?.total})`);

    // 2d. ASM Directory (Global / ALL)
    const allAsmsRes = await request('/api/admin/hierarchy/users?role=ASM&page=1&limit=30', {
      headers: { 'Authorization': `Bearer ${adminToken}` }
    });
    assert(allAsmsRes.statusCode === 200, "ALL Scope ASM directory returned 200 OK");
    assert(allAsmsRes.data?.pagination?.total === 24, `ALL Scope: Total ASMs === 24 (actual: ${allAsmsRes.data?.pagination?.total})`);

    // 2e. BSM Directory (Global / ALL)
    const allBsmsRes = await request('/api/admin/hierarchy/users?role=BSM&page=1&limit=150', {
      headers: { 'Authorization': `Bearer ${adminToken}` }
    });
    assert(allBsmsRes.statusCode === 200, "ALL Scope BSM directory returned 200 OK");
    assert(allBsmsRes.data?.pagination?.total === 106, `ALL Scope: Total BSMs === 106 (actual: ${allBsmsRes.data?.pagination?.total})`);

    // ----------------------------------------------------
    // Suite 3: Scoped Metrics per Diamond
    // ----------------------------------------------------
    console.log("\n--- 3. Scoped Metric Verification per Diamond ---");

    const expectedDiamondMetrics = {
      472: { retailers: 382, zsm: 1, rsm: 6, asm: 16, bsm: 90 },
      618: { retailers: 16, zsm: 1, rsm: 2, asm: 4, bsm: 8 },
      619: { retailers: 16, zsm: 1, rsm: 2, asm: 4, bsm: 8 },
    };

    for (const d of discoveredDiamonds) {
      console.log(`\n  Checking Diamond ID ${d.id} ("${d.name}"):`);
      const exp = expectedDiamondMetrics[d.id] || { zsm: 1 };

      // Retailers query scoped with zsm_id
      const scopedRetRes = await request(`/api/retailers?page=1&limit=25&role=Retailer&zsm_id=${d.id}`, {
        headers: { 'Authorization': `Bearer ${adminToken}` }
      });
      assert(scopedRetRes.statusCode === 200, `Diamond ${d.id}: /api/retailers returned 200 OK`);
      const scopedRetTotal = scopedRetRes.data?.pagination?.total;
      assert(scopedRetTotal === exp.retailers, `Diamond ${d.id}: Retailers count === ${exp.retailers} (actual: ${scopedRetTotal})`);

      // Verify all returned retailers belong to this Diamond's territory
      const returnedRetailers = scopedRetRes.data?.retailers || [];
      const nonMatchingRetailers = returnedRetailers.filter(r => r.zsm_id !== d.id);
      assert(nonMatchingRetailers.length === 0, `Diamond ${d.id}: 100% of returned retailers belong to Diamond ${d.id}`);

      // ZSM directory query scoped with zsm_id
      const scopedZsmRes = await request(`/api/admin/zsm?zsm_id=${d.id}`, {
        headers: { 'Authorization': `Bearer ${adminToken}` }
      });
      assert(scopedZsmRes.statusCode === 200, `Diamond ${d.id}: /api/admin/zsm returned 200 OK`);
      assert(scopedZsmRes.data?.pagination?.total === 1, `Diamond ${d.id}: ZSM count === 1`);
      assert(scopedZsmRes.data?.zsms?.[0]?.id === d.id, `Diamond ${d.id}: Exactly matches ZSM ID ${d.id}`);

      // RSM directory scoped with zsm_id
      const scopedRsmRes = await request(`/api/admin/hierarchy/users?role=RSM&zsm_id=${d.id}`, {
        headers: { 'Authorization': `Bearer ${adminToken}` }
      });
      assert(scopedRsmRes.statusCode === 200, `Diamond ${d.id}: RSM directory returned 200 OK`);
      assert(scopedRsmRes.data?.pagination?.total === exp.rsm, `Diamond ${d.id}: RSM count === ${exp.rsm} (actual: ${scopedRsmRes.data?.pagination?.total})`);
      const nonMatchingRsms = (scopedRsmRes.data?.users || []).filter(u => !u.path?.startsWith(`/${d.id}/`));
      assert(nonMatchingRsms.length === 0, `Diamond ${d.id}: 100% of RSMs descend from /${d.id}/`);

      // ASM directory scoped with zsm_id
      const scopedAsmRes = await request(`/api/admin/hierarchy/users?role=ASM&zsm_id=${d.id}`, {
        headers: { 'Authorization': `Bearer ${adminToken}` }
      });
      assert(scopedAsmRes.statusCode === 200, `Diamond ${d.id}: ASM directory returned 200 OK`);
      assert(scopedAsmRes.data?.pagination?.total === exp.asm, `Diamond ${d.id}: ASM count === ${exp.asm} (actual: ${scopedAsmRes.data?.pagination?.total})`);
      const nonMatchingAsms = (scopedAsmRes.data?.users || []).filter(u => !u.path?.startsWith(`/${d.id}/`));
      assert(nonMatchingAsms.length === 0, `Diamond ${d.id}: 100% of ASMs descend from /${d.id}/`);

      // BSM directory scoped with zsm_id
      const scopedBsmRes = await request(`/api/admin/hierarchy/users?role=BSM&zsm_id=${d.id}`, {
        headers: { 'Authorization': `Bearer ${adminToken}` }
      });
      assert(scopedBsmRes.statusCode === 200, `Diamond ${d.id}: BSM directory returned 200 OK`);
      assert(scopedBsmRes.data?.pagination?.total === exp.bsm, `Diamond ${d.id}: BSM count === ${exp.bsm} (actual: ${scopedBsmRes.data?.pagination?.total})`);
      const nonMatchingBsms = (scopedBsmRes.data?.users || []).filter(u => !u.path?.startsWith(`/${d.id}/`));
      assert(nonMatchingBsms.length === 0, `Diamond ${d.id}: 100% of BSMs descend from /${d.id}/`);
    }

    // ----------------------------------------------------
    // Suite 4: Header-Based Scoping (X-Diamond-Scope)
    // ----------------------------------------------------
    console.log("\n--- 4. Header-Based Scoping (X-Diamond-Scope) ---");

    const headerRetailersRes = await request('/api/retailers?page=1&limit=25&role=Retailer', {
      headers: {
        'Authorization': `Bearer ${adminToken}`,
        'X-Diamond-Scope': '618'
      }
    });
    assert(headerRetailersRes.statusCode === 200, "Header X-Diamond-Scope on /api/retailers returned 200 OK");
    assert(headerRetailersRes.data?.pagination?.total === 16, `Header scope matched query scope for Retailers (total: ${headerRetailersRes.data?.pagination?.total})`);

    const headerZsmRes = await request('/api/admin/zsm', {
      headers: {
        'Authorization': `Bearer ${adminToken}`,
        'X-Diamond-Scope': '618'
      }
    });
    assert(headerZsmRes.statusCode === 200, "Header X-Diamond-Scope on /api/admin/zsm returned 200 OK");
    assert(headerZsmRes.data?.pagination?.total === 1, `Header scope matched query scope for ZSM (total: ${headerZsmRes.data?.pagination?.total})`);

    const headerRsmRes = await request('/api/admin/hierarchy/users?role=RSM', {
      headers: {
        'Authorization': `Bearer ${adminToken}`,
        'X-Diamond-Scope': '618'
      }
    });
    assert(headerRsmRes.statusCode === 200, "Header X-Diamond-Scope on hierarchy users returned 200 OK");
    assert(headerRsmRes.data?.pagination?.total === 2, `Header scope matched query scope for RSM (total: ${headerRsmRes.data?.pagination?.total})`);

    // ----------------------------------------------------
    // Suite 5: Filter, Search, and Pagination Preservation within Scope
    // ----------------------------------------------------
    console.log("\n--- 5. Filter, Search, and Pagination Preservation within Scope ---");

    // Search within Diamond 472
    const searchRes = await request('/api/retailers?role=Retailer&zsm_id=472&search=Pune', {
      headers: { 'Authorization': `Bearer ${adminToken}` }
    });
    assert(searchRes.statusCode === 200, "Search query within Diamond scope returned 200 OK");

    // Status filter within Diamond 472
    const activeFilterRes = await request('/api/retailers?role=Retailer&zsm_id=472&status=Active', {
      headers: { 'Authorization': `Bearer ${adminToken}` }
    });
    assert(activeFilterRes.statusCode === 200, "Status Active query within Diamond scope returned 200 OK");

    // Pagination within Diamond 472
    const page2Res = await request('/api/retailers?role=Retailer&zsm_id=472&page=2&limit=10', {
      headers: { 'Authorization': `Bearer ${adminToken}` }
    });
    assert(page2Res.statusCode === 200, "Pagination Page 2 within Diamond scope returned 200 OK");
    assert(page2Res.data?.pagination?.page === 2, "Pagination returns page 2 correctly");
    assert(page2Res.data?.retailers?.length === 10, "Page 2 contains exactly 10 items");

    // ----------------------------------------------------
    // Suite 6: Security, IDOR & Negative Validations
    // ----------------------------------------------------
    console.log("\n--- 6. Security, IDOR & Negative Validations ---");

    // Unknown Diamond ID 99999
    const unknownRes = await request('/api/retailers?zsm_id=99999', {
      headers: { 'Authorization': `Bearer ${adminToken}` }
    });
    assert(unknownRes.statusCode === 404, `Unknown Diamond ID 99999 returns 404 (actual status: ${unknownRes.statusCode})`);

    // Malformed Diamond ID
    const malformedRes = await request('/api/retailers?zsm_id=invalid_id', {
      headers: { 'Authorization': `Bearer ${adminToken}` }
    });
    assert(malformedRes.statusCode === 400, `Malformed Diamond ID returns 400 (actual status: ${malformedRes.statusCode})`);

    // Non-admin requesting another Diamond
    const forbiddenRes = await request('/api/retailers?zsm_id=618', {
      headers: { 'Authorization': `Bearer ${nonAdminToken}` }
    });
    assert(forbiddenRes.statusCode === 403, `Non-admin requesting other Diamond returns 403 (actual status: ${forbiddenRes.statusCode})`);

    // Unauthenticated request with scope
    const unauthRes = await request('/api/retailers?zsm_id=618');
    assert(unauthRes.statusCode === 401, `Unauthenticated request with scope returns 401 (actual status: ${unauthRes.statusCode})`);

    // Cross-Diamond user detail request check
    // User 473 is under Diamond 472. Requesting User 473 with scope Diamond 618 should be rejected (403).
    const crossDetailRes = await request('/api/hierarchy/users/473?zsm_id=618', {
      headers: { 'Authorization': `Bearer ${adminToken}` }
    });
    assert(crossDetailRes.statusCode === 403, `Cross-Diamond user detail request returns 403 (actual: ${crossDetailRes.statusCode})`);

    // Cross-Diamond ZSM detail check
    const crossZsmRes = await request('/api/admin/zsm/472?zsm_id=618', {
      headers: { 'Authorization': `Bearer ${adminToken}` }
    });
    assert(crossZsmRes.statusCode === 403, `Cross-Diamond ZSM detail request returns 403 (actual: ${crossZsmRes.statusCode})`);

    // ----------------------------------------------------
    // Suite 7: Draw System Invariance
    // ----------------------------------------------------
    console.log("\n--- 7. Draw System Invariance ---");

    const drawSettingsRes = await request('/api/draw-settings');
    assert(drawSettingsRes.statusCode === 200, "Draw settings endpoint is functional and global");
    assert(drawSettingsRes.data && drawSettingsRes.data.draw_date !== undefined, "Draw date property is accessible");

    const drawExecRes = await request('/api/draw/execute', { method: 'POST' });
    assert(drawExecRes.statusCode === 404, "Legacy /api/draw/execute is removed (404)");

    // ----------------------------------------------------
    // Suite 8: Database Integrity & Row Invariance
    // ----------------------------------------------------
    console.log("\n--- 8. Database Integrity & Row Invariance ---");

    const [dbZsms] = await pool.query("SELECT COUNT(*) AS c FROM hierarchy_users WHERE role = 'ZSM'");
    assert(dbZsms[0].c === 3, `DB hierarchy_users ZSM count is strictly 3 (actual: ${dbZsms[0].c})`);

    const [dbRetailers] = await pool.query("SELECT COUNT(*) AS c FROM retailers");
    assert(dbRetailers[0].c === 414, `DB retailers count is strictly 414 (actual: ${dbRetailers[0].c})`);

    const [dbCoupons] = await pool.query("SELECT COUNT(*) AS c FROM coupons");
    assert(dbCoupons[0].c === 103602, `DB coupons count is strictly 103,602 (actual: ${dbCoupons[0].c})`);

    const [dbInvoices] = await pool.query("SELECT COUNT(*) AS c FROM invoices");
    assert(dbInvoices[0].c === 387, `DB invoices count is strictly 387 (actual: ${dbInvoices[0].c})`);

  } catch (err) {
    console.error("Test execution failed:", err);
    failed++;
  } finally {
    await pool.end();
  }

  console.log("\n========================================================================");
  console.log(` RESULT: ${passed} PASSED, ${failed} FAILED`);
  console.log("========================================================================\n");

  if (failed > 0) process.exit(1);
}

runTests();
