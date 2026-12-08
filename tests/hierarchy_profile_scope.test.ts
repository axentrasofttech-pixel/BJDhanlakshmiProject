/**
 * Hierarchy Tree profile numbers are scoped to the member's OWN subtree (TEST DB ONLY:
 * dhanlakshmi_local_test; fixture rows tagged ZZP<run>, removed in finally). Calls the report
 * service directly as an admin (no server, no tokens).
 *
 * Run: npx tsx tests/hierarchy_profile_scope.test.ts
 *
 *  1. Static: admin user_id resolves any level (not only a Diamond) and wins over the Diamond header;
 *     winners come from declared winners (not coupons.is_winner); the tree page shows
 *     "Diamond — Sandip Karale" style names and server-side list totals.
 *  2. Fixture: Diamond → Platinum P1 (Gold G1 → Silver S1, S2) + Platinum P2 (Gold G2 → Silver S3).
 *     - a Platinum's shops / customers / coupons / winners are smaller than its Diamond's;
 *     - Diamond = sum of its Platinums (customers: minus the one customer who bought in both);
 *     - Platinum = sum of its Golds, Gold = sum of its Silvers;
 *     - a Silver counts only its own shops; shop status + coupon split are scoped too;
 *     - winners: declared only (not reverted, not unannounced), by the draw-time snapshot;
 *     - the Shops / Customers lists' pagination totals equal the header numbers.
 */
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import mysql from 'mysql2/promise';
import {
  getHierarchyOverviewReport,
  getScopedShopReports,
  getScopedCustomerReports,
  invalidateReportCache,
} from '../src/server/hierarchy/hierarchyReportService';
import { hierarchyMemberName } from '../src/utils/diamondName';

const REQUIRED_DB = 'dhanlakshmi_local_test';
let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');

async function main() {
  // ── 1. static ────────────────────────────────────────────────────────────────
  const svc = read('src/server/hierarchy/hierarchyReportService.ts');
  const routes = read('src/server/hierarchy/hierarchyRoutes.ts');
  const page = read('src/pages/admin/hierarchy/HierarchyTreePage.tsx');
  check('admin user_id resolves any level', svc.includes("role IN ('ZSM','RSM','ASM','BSM')"));
  check('Diamond header never overrides user_id', routes.includes('!queryToPass.zsm_id && !queryToPass.user_id'));
  check('overview winners not from coupons.is_winner', !/SUM\(CASE WHEN c\.is_winner = 1 THEN 1 ELSE 0 END\) as winners\s+FROM coupons c\s+JOIN retailers r ON c\.retailer_id = r\.id\s+LEFT JOIN customer_coupons cc ON cc\.coupon_id = c\.id\s*`/.test(svc.slice(0, svc.indexOf('2. HIERARCHY PERFORMANCE'))));
  check('winners by snapshot columns', ["ZSM: 'w.zsm_id'", "RSM: 'w.rsm_id'", "ASM: 'w.asm_id'", "BSM: 'w.bsm_id'"].every((s) => svc.includes(s)));
  check('tree page: no "Level: code-name" labels', !/`(Diamond|Platinum|Gold|Silver): \$\{selected/.test(page));
  check('tree page: names via hierarchyMemberName', page.includes('hierarchyMemberName(n.role, n.name, n.full_name)'));
  check('tree page: stale overview cleared on member change', /setManagerOverview\(null\);\s+setShopsPage\(1\);/.test(page));
  check('tree page: list totals from server pagination', page.includes('pagination?.total') && page.includes('data-testid={testId} data-total={total}'));

  check('name: Diamond code + person', hierarchyMemberName('ZSM', 'Diamond', 'Sandip karale') === 'Diamond — Sandip Karale');
  check('name: Platinum code + person', hierarchyMemberName('RSM', 'Platinum', 'Ashwath deshmukh') === 'Platinum — Ashwath Deshmukh');
  check('name: numbered code kept', hierarchyMemberName('ZSM', 'Diamond1', 'praveen mishra') === 'Diamond1 — Praveen Mishra');
  check('name: personal name gets the level', hierarchyMemberName('ASM', 'Ramesh Patil', null) === 'Gold — Ramesh Patil');
  check('name: no full name → code only', hierarchyMemberName('BSM', 'Silver7', '') === 'Silver7');

  // ── 2. fixture ───────────────────────────────────────────────────────────────
  const url = String(process.env.DATABASE_URL || '').replace(/^"|"$/g, '');
  const u = new URL(url);
  if (u.pathname.replace(/^\//, '') !== REQUIRED_DB || !['127.0.0.1', 'localhost'].includes(u.hostname)) {
    throw new Error(`Refusing to run: DATABASE_URL must be localhost/${REQUIRED_DB}`);
  }
  const pool: any = mysql.createPool({ uri: url, connectionLimit: 4 });
  const tag = `ZZP${Date.now().toString().slice(-7)}`;
  const ids = { hu: [] as number[], loc: [] as number[], ret: [] as number[], prize: [] as number[], cust: [] as number[], coupons: [] as string[], batches: [] as string[], reverted: [] as number[] };
  let seq = 0;
  const phone = () => `7${tag.slice(3)}${String(++seq).padStart(2, '0')}`.slice(0, 10);
  const admin: any = { id: 0, role: 'ADMIN', name: 'admin', path: '/' };
  try {
    const user = async (role: string, parent: { id: number; path: string } | null, label: string) => {
      const [r]: any = await pool.query(
        "INSERT INTO hierarchy_users (role, parent_id, name, full_name, phone, password_hash, status) VALUES (?, ?, ?, ?, ?, 'x', 'Active')",
        [role, parent ? parent.id : null, `${tag}_${label}`, `${tag} ${label}`, phone()]
      );
      const id = Number(r.insertId);
      const p = `${parent ? parent.path : '/'}${id}/`;
      await pool.query('UPDATE hierarchy_users SET path = ? WHERE id = ?', [p, id]);
      ids.hu.unshift(id);
      return { id, path: p, role };
    };
    const Z = await user('ZSM', null, 'D');
    const P1 = await user('RSM', Z, 'P1');
    const G1 = await user('ASM', P1, 'G1');
    const S1 = await user('BSM', G1, 'S1');
    const S2 = await user('BSM', G1, 'S2');
    const P2 = await user('RSM', Z, 'P2');
    const G2 = await user('ASM', P2, 'G2');
    const S3 = await user('BSM', G2, 'S3');

    const [l]: any = await pool.query('INSERT INTO locations (zsm_id, location_name, base_name) VALUES (?, ?, ?)', [Z.id, `${tag}_LOC`, `${tag}_LOC`]);
    const loc = Number(l.insertId); ids.loc.push(loc);
    const shop = async (bsm: number, status: string) => {
      const [rr]: any = await pool.query(
        `INSERT INTO retailers (shop_name, owner_name, contact_no, pin, role, payment_status, is_disqualified, status, location_id, bsm_id)
         VALUES (?, ?, ?, '1234', 'Retailer', 'Paid', 0, ?, ?, ?)`,
        [`${tag}_Shop${ids.ret.length + 1}`, `${tag} owner`, phone(), status, loc, bsm]
      );
      const id = Number(rr.insertId); ids.ret.push(id); return id;
    };
    const sh1 = await shop(S1.id, 'Approved');
    const sh2 = await shop(S1.id, 'Pending');
    const sh3 = await shop(S2.id, 'Approved');
    const sh4 = await shop(S3.id, 'Inactive');

    const coupon = async (shopId: number) => {
      const code = `${tag}C${ids.coupons.length + 1}`;
      await pool.query("INSERT INTO coupons (id, serial_no, retailer_id, location_id, status) VALUES (?, ?, ?, ?, 'Available')", [code, `SN${code}`, shopId, loc]);
      ids.coupons.push(code); return code;
    };
    const customer = async (label: string) => {
      const [c]: any = await pool.query('INSERT INTO customers (name, mobile, is_disqualified) VALUES (?, ?, 0)', [`${tag} ${label}`, phone()]);
      const id = Number(c.insertId); ids.cust.push(id); return id;
    };
    const give = async (cust: number, code: string, shopId: number) => {
      await pool.query('INSERT INTO customer_coupons (customer_id, coupon_id, retailer_id) VALUES (?, ?, ?)', [cust, code, shopId]);
      await pool.query("UPDATE coupons SET status = 'Assigned' WHERE id = ?", [code]);
    };
    // coupons: sh1 4, sh2 2, sh3 3, sh4 3 (12)
    const cs: Record<number, string[]> = {};
    for (const [s, n] of [[sh1, 4], [sh2, 2], [sh3, 3], [sh4, 3]] as const) {
      cs[s] = [];
      for (let i = 0; i < n; i++) cs[s].push(await coupon(s));
    }
    const cA = await customer('A'); // sh1 ×2
    const cB = await customer('B'); // sh2
    const cC = await customer('C'); // sh3
    const cX = await customer('X'); // sh1 AND sh4 (two branches)
    const cD = await customer('D'); // sh4
    await give(cA, cs[sh1][0], sh1); await give(cA, cs[sh1][1], sh1);
    await give(cB, cs[sh2][0], sh2);
    await give(cC, cs[sh3][0], sh3);
    await give(cX, cs[sh1][2], sh1); await give(cX, cs[sh4][0], sh4);
    await give(cD, cs[sh4][1], sh4);

    const [pr]: any = await pool.query('INSERT INTO prizes (name, tier, total_quantity, drawn_quantity) VALUES (?, 1, 10, 0)', [`${tag}_Prize`]);
    const prize = Number(pr.insertId); ids.prize.push(prize);
    const batch = `BATCH_${tag}`;
    ids.batches.push(batch);
    await pool.query(
      `INSERT INTO draw_batches (batch_id, draw_level, zsm_id, scope_id, scope_name, total_winners_count, revealed_winners_count, status, completed_at)
       VALUES (?, 'ZSM', ?, ?, ?, 5, 5, 'COMPLETED', NOW())`,
      [batch, Z.id, Z.id, tag]
    );
    let order = 0;
    const win = async (cust: number, code: string, shopId: number, s: any, g: any, p: any, announced = 1) => {
      const [w]: any = await pool.query(
        `INSERT INTO winners (customer_id, retailer_id, coupon_id, prize_id, batch_id, reveal_order, announced, location_id, bsm_id, asm_id, rsm_id, zsm_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [cust, shopId, code, prize, batch, ++order, announced, loc, s.id, g.id, p.id, Z.id]
      );
      return Number(w.insertId);
    };
    await win(cA, cs[sh1][0], sh1, S1, G1, P1);           // P1/G1/S1
    await win(cC, cs[sh3][0], sh3, S2, G1, P1);           // P1/G1/S2
    await win(cD, cs[sh4][1], sh4, S3, G2, P2);           // P2/G2/S3
    const rev = await win(cB, cs[sh2][0], sh2, S1, G1, P1); // reverted: not counted
    await pool.query(
      'INSERT INTO winners_reverted (id, customer_id, retailer_id, coupon_id, prize_id, batch_id) VALUES (?, ?, ?, ?, ?, ?)',
      [rev, cB, sh2, cs[sh2][0], prize, batch]
    );
    ids.reverted.push(rev);
    await win(cX, cs[sh4][0], sh4, S3, G2, P2, 0);        // not announced: not counted

    const ov = async (m: { id: number }) => {
      invalidateReportCache();
      const r: any = await getHierarchyOverviewReport(pool, admin, { user_id: String(m.id) });
      if (r.error) throw new Error(`overview ${m.id}: ${r.error}`);
      const o = r.overview;
      return { shops: o.shops.total, active: o.shops.active, pending: o.shops.pending, inactive: o.shops.inactive, customers: o.customers.total, coupons: o.coupons.total, assigned: o.coupons.assigned, available: o.coupons.available, winners: o.coupons.winners };
    };
    const [z, p1, p2, g1, g2, s1, s2, s3] = await Promise.all([Z, P1, P2, G1, G2, S1, S2, S3].map(ov));
    const fmt = (o: any) => JSON.stringify(o);

    check('Diamond totals', z.shops === 4 && z.coupons === 12 && z.customers === 5 && z.winners === 3 && z.assigned === 7 && z.available === 5, fmt(z));
    check('Platinum P1 smaller than its Diamond', p1.shops < z.shops && p1.coupons < z.coupons && p1.customers < z.customers && p1.winners < z.winners, fmt(p1));
    check('Platinum P1 own subtree', p1.shops === 3 && p1.coupons === 9 && p1.customers === 4 && p1.winners === 2, fmt(p1));
    check('Platinum P2 own subtree', p2.shops === 1 && p2.coupons === 3 && p2.customers === 2 && p2.winners === 1, fmt(p2));
    check('Diamond = sum of Platinums (shops, coupons, winners)', z.shops === p1.shops + p2.shops && z.coupons === p1.coupons + p2.coupons && z.winners === p1.winners + p2.winners);
    check('Diamond customers = sum − 1 cross-branch customer', z.customers === p1.customers + p2.customers - 1, `${z.customers} vs ${p1.customers}+${p2.customers}`);
    check('Platinum = sum of its Gold', fmt(p1) === fmt(g1) && fmt(p2) === fmt(g2));
    check('Gold G1 = sum of its Silvers', g1.shops === s1.shops + s2.shops && g1.coupons === s1.coupons + s2.coupons && g1.customers === s1.customers + s2.customers && g1.winners === s1.winners + s2.winners);
    check('Silver S1 counts only its own shops', s1.shops === 2 && s1.coupons === 6 && s1.customers === 3 && s1.active === 1 && s1.pending === 1 && s1.inactive === 0, fmt(s1));
    check('Silver S1 winners: reverted one excluded', s1.winners === 1, fmt(s1));
    check('Silver S3 winners: unannounced one excluded; shop status scoped', s3.winners === 1 && s3.inactive === 1 && s3.shops === 1, fmt(s3));
    check('coupon split adds up', [z, p1, p2, s1, s2, s3].every((o) => o.assigned + o.available === o.coupons));

    for (const [label, m, o] of [['Diamond', Z, z], ['Platinum', P1, p1], ['Silver', S1, s1]] as const) {
      const sl: any = await getScopedShopReports(pool, admin, { user_id: String(m.id), page: 1, limit: 2, offset: 0 });
      const cl: any = await getScopedCustomerReports(pool, admin, { user_id: String(m.id), page: 1, limit: 2, offset: 0 });
      check(`${label}: list totals = header (shops ${o.shops}, customers ${o.customers})`, sl.pagination.total === o.shops && cl.pagination.total === o.customers, `${sl.pagination.total}/${cl.pagination.total}`);
      check(`${label}: list pages hold at most the limit, from the subtree`, sl.data.length <= 2 && cl.data.length <= 2 && sl.data.every((s: any) => ids.ret.includes(Number(s.id))));
    }
    const s1Shops: any = await getScopedShopReports(pool, admin, { user_id: String(S1.id), page: 1, limit: 20, offset: 0 });
    const one = s1Shops.data.find((s: any) => Number(s.id) === sh1);
    check('shop row stats (coupons 4, issued 3, customers 2)', one && one.coupon_count >= 4 && one.issued_coupon_count === 3 && one.customer_count === 2, JSON.stringify(one && { c: one.coupon_count, i: one.issued_coupon_count, k: one.customer_count }));
    const p1Cust: any = await getScopedCustomerReports(pool, admin, { user_id: String(P1.id), page: 1, limit: 20, offset: 0 });
    const x = p1Cust.data.find((c: any) => c.id === cX);
    check('cross-branch customer shows only this branch\'s coupons', x && x.coupon_count === 1 && x.shop_ids.length === 1 && x.shop_ids[0] === sh1, JSON.stringify(x && x.shop_ids));
    const p1Ids = p1Cust.data.map((c: any) => c.id);
    check('customers list sorted by id DESC', JSON.stringify(p1Ids) === JSON.stringify([...p1Ids].sort((a: number, b: number) => b - a)));
    const p1Search: any = await getScopedCustomerReports(pool, admin, { user_id: String(P1.id), page: 1, limit: 20, offset: 0, search: `${tag} A` });
    check('customer search still scoped', p1Search.pagination.total === 1 && p1Search.data[0]?.id === cA);

    // Diamond selector header must not hijack a member's profile (route rule) + bad ids
    const bad: any = await getHierarchyOverviewReport(pool, admin, { user_id: '999999999' });
    check('unknown member → 404', bad.statusCode === 404);
    const viaZsm: any = await getHierarchyOverviewReport(pool, admin, { zsm_id: String(P1.id) });
    check('zsm_id stays Diamond-only', viaZsm.statusCode === 404);
  } finally {
    const q = (s: string, p: any[]) => pool.query(s, p).catch((e: any) => console.log('cleanup:', e.message));
    if (ids.reverted.length) await q('DELETE FROM winners_reverted WHERE id IN (?)', [ids.reverted]);
    if (ids.batches.length) {
      await q('DELETE FROM winners WHERE batch_id IN (?)', [ids.batches]);
      await q('DELETE FROM draw_batches WHERE batch_id IN (?)', [ids.batches]);
    }
    if (ids.cust.length) await q('DELETE FROM customer_coupons WHERE customer_id IN (?)', [ids.cust]);
    if (ids.coupons.length) await q('DELETE FROM coupons WHERE id IN (?)', [ids.coupons]);
    if (ids.cust.length) await q('DELETE FROM customers WHERE id IN (?)', [ids.cust]);
    if (ids.prize.length) await q('DELETE FROM prizes WHERE id IN (?)', [ids.prize]);
    if (ids.ret.length) await q('DELETE FROM retailers WHERE id IN (?)', [ids.ret]);
    if (ids.loc.length) await q('DELETE FROM locations WHERE id IN (?)', [ids.loc]);
    for (const id of ids.hu) await q('DELETE FROM hierarchy_users WHERE id = ?', [id]);
    await pool.end();
  }
}

main()
  .then(() => {
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  })
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
