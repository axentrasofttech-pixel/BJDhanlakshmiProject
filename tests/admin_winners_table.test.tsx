/**
 * Admin Winners redesign (/admin/winners, both tabs).
 * A. Helpers: hierarchy line ("Platinum › Gold › Silver" person names), full breadcrumb, initials, date split.
 * B. Render (SSR): 6 columns (no Coupon column; coupon under the loan no.), fixed layout (no sideways
 *    scroll), hierarchy in 2 lines with the full breadcrumb on hover, cards markup, Columns menu.
 * C. Drawer (SSR): name, tel: link, copy buttons, full 4-level hierarchy, batch id, PDF + Close.
 * D. Server (source): per-level counts in the summary, GET /api/admin/winners/:id/pdf admin-only.
 * E. dhanlakshmi_local_test (read-only, skipped without it): level counts add up to the total; an
 *    unknown winner id -> null (404); the one-winner PDF renders.
 *
 * Run: npx tsx tests/admin_winners_table.test.tsx
 */
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { Writable } from 'stream';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import '../src/i18n';
import AdminWinnersTable, { WinnerDrawer, hierarchyLine, hierarchyTitle, initials, personOf, splitDateTime, WinnersPager } from '../src/components/winners/AdminWinnersTable';

let passed = 0;
let failed = 0;
function check(cond: boolean, name: string, detail = '') {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');

const W: any = {
  id: 715, batch_id: 'BATCH_BSM_16_1', customer_name: 'Akashaykumar Vasant Chandanshive', customer_mobile: '9921221009',
  loan_number: 'BR193056732', coupon_code: 'DMH0FHW9K', prize_id: 3, prize_name: 'Dinner Set', draw_level: 'BSM',
  location_name: 'Pandharpur 1', shop_id: 9, shop_name: 'BIG BOSS MULTIBRAND SHOP', declared_at_ist: '03 Dec 2026, 06:55 pm',
  silver_name: 'Silver12 — Nikhil Kasar', gold_name: 'Gold4 — Mahadev Bharate', platinum_name: 'Platinum6 — Pravin Patil (current)',
  diamond_name: 'Diamond — Sandip Karale',
};

function partA() {
  console.log('A. helpers');
  check(personOf('Silver12 — Nikhil Kasar') === 'Nikhil Kasar' && personOf('Nikhil') === 'Nikhil' && personOf('') === '', 'personOf keeps the person');
  check(hierarchyLine(W) === 'Pravin Patil (current) › Mahadev Bharate › Nikhil Kasar', 'line 2: Platinum › Gold › Silver', hierarchyLine(W));
  check(hierarchyTitle(W) === 'Diamond — Sandip Karale › Platinum: Platinum6 — Pravin Patil (current) › Gold: Gold4 — Mahadev Bharate › Silver: Silver12 — Nikhil Kasar', 'hover: full breadcrumb', hierarchyTitle(W));
  check(hierarchyLine({ ...W, gold_name: '', platinum_name: '' }) === 'Nikhil Kasar', 'missing names skipped');
  check(initials('Akashaykumar Vasant Chandanshive') === 'AC' && initials('ram') === 'R' && initials('') === '?', 'initials');
  check(JSON.stringify(splitDateTime(W.declared_at_ist)) === '["03 Dec 2026","06:55 pm"]', 'date + time');
}

function partB() {
  console.log('B. table');
  const html = renderToStaticMarkup(<AdminWinnersTable rows={[W]} getToken={() => ''} />);
  const heads = [...html.matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((m) => m[1]);
  check(heads.length === 6 && !heads.includes('Coupon') && !heads.includes('Coupon Assigned') && heads[1] === 'Loan No.' && heads[2] === 'Prize' && !html.includes('01 Dec 2026'), '6 columns, no Coupon or Coupon Assigned column, Prize after Loan No.', heads.join(','));
  check(/table-fixed/.test(html) && /overflow-x-hidden/.test(html) && !/min-w-max/.test(html), 'fixed layout, no sideways scroll');
  check((html.match(/<col /g) || []).length === 6, 'balanced widths (colgroup)');
  check(/DMH0FHW9K/.test(html) && html.indexOf('BR193056732') < html.indexOf('DMH0FHW9K'), 'coupon under the loan no.');
  const hier = html.match(/<td[^>]*data-testid="winner-hierarchy"[^>]*>([\s\S]*?)<\/td>/);
  check(!!hier && (hier[1].match(/<span/g) || []).length === 2 && /title="Diamond — Sandip Karale ›/.test(hier[0]), 'hierarchy: 2 lines + full breadcrumb title');
  check(/sticky top-0/.test(html) && /uppercase/.test(html), 'sticky header with uppercase labels');
  check(/data-testid="winner-card"/.test(html) && /lg:hidden/.test(html), 'cards below 1024 px');
  check(/data-testid="winners-columns-button"/.test(html), 'Columns menu kept');
  check(/tabIndex="0"|tabindex="0"/.test(html), 'rows focusable (Enter opens the drawer)');
  const pager = renderToStaticMarkup(<WinnersPager page={1} totalPages={10} total={243} pageSize={25} onPage={() => {}} onPageSize={() => {}} />);
  check(/Showing 1–25 of 243/.test(pager) && /<option value="25"/.test(pager) && /<option value="100"/.test(pager) && /aria-label="First"/.test(pager) && /aria-label="Last"/.test(pager), 'pager: rows per page, range, First/Prev/Next/Last');
}

function partC() {
  console.log('C. drawer');
  const html = renderToStaticMarkup(<WinnerDrawer w={W} getToken={() => ''} onClose={() => {}} />);
  check(/href="tel:9921221009"/.test(html), 'mobile: tel: link');
  check((html.match(/title="Copy /g) || []).length === 4, 'copy: mobile, loan, coupon, batch');
  check(['Silver', 'Gold', 'Platinum', 'Diamond'].every((l) => html.includes(`>${l}</div>`)) && html.includes('Nikhil Kasar') && html.includes('Sandip Karale'), 'full hierarchy, 4 levels');
  check(html.includes('BATCH_BSM_16_1') && html.includes('03 Dec 2026, 06:55 pm'), 'batch id + declared');
  check(html.includes('Export this winner (PDF)') && html.includes('>Close</button>'), 'PDF + Close buttons');
}

function partD() {
  console.log('D. server');
  const q = read('src/server/winnersQueryService.ts');
  check(/level_counts: levelCounts/.test(q) && /GROUP BY db\.draw_level/.test(q), 'summary has per-level counts (same filters)');
  const r = read('src/server/winnersRoutes.ts');
  check(/app\.get\('\/api\/admin\/winners\/:id\/pdf', authenticateToken,/.test(r), 'GET /api/admin/winners/:id/pdf is admin-only');
  check(/Number\.isInteger\(id\) \|\| id <= 0\) return res\.status\(400\)/.test(r) && /status\(404\)/.test(r), 'bad id 400, unknown 404');
  const auth = read('src/server/authMiddleware.ts');
  check(/export const authenticateToken = createRoleAuthMiddleware\(\['admin'\]/.test(auth), 'authenticateToken = admin role only');
}

async function partE() {
  console.log('E. dhanlakshmi_local_test (read-only)');
  const url = String(process.env.DATABASE_URL || '').replace(/^"|"$/g, '');
  let u: URL;
  try { u = new URL(url); } catch { console.log('  SKIP  no DATABASE_URL'); return; }
  if (!['localhost', '127.0.0.1'].includes(u.hostname) || u.pathname.replace(/^\//, '') !== 'dhanlakshmi_local_test') {
    console.log('  SKIP  DATABASE_URL is not localhost/dhanlakshmi_local_test'); return;
  }
  const mysql = (await import('mysql2/promise')).default;
  const { listWinners, getAdminWinner } = await import('../src/server/winnersQueryService');
  const { streamWinnerPdf } = await import('../src/server/winnersLocationService');
  const pool: any = mysql.createPool({ uri: url, connectionLimit: 4 });
  try {
    const r: any = await listWinners(pool, { kind: 'admin' }, {} as any, { page: 1, limit: 100, maskMobiles: false });
    const lc = r.summary.level_counts;
    check(['BSM', 'ASM', 'RSM', 'ZSM'].every((l) => typeof lc[l] === 'number') && lc.BSM + lc.ASM + lc.RSM + lc.ZSM === r.summary.total_winners, `level counts add up (${JSON.stringify(lc)} = ${r.summary.total_winners})`);
    check(r.pagination.limit === 100, 'limit 100 allowed');
    check((await getAdminWinner(pool, 2147483000)) === null, 'unknown winner -> null');
    const first = r.winners[0];
    if (first) {
      const w = await getAdminWinner(pool, first.id);
      check(w?.id === first.id && 'silver_name' in w && w.customer_mobile === first.customer_mobile, 'getAdminWinner: same row, hierarchy, full mobile');
      const chunks: Buffer[] = [];
      const out = new Writable({ write(c, _e, cb) { chunks.push(Buffer.from(c)); cb(); } });
      await streamWinnerPdf(out, w);
      const pdf = Buffer.concat(chunks);
      check(pdf.slice(0, 5).toString() === '%PDF-' && pdf.length > 2000, `one-winner PDF renders (${pdf.length} bytes)`);
    } else console.log('  SKIP  no winners in the test DB');
  } finally {
    await pool.end();
  }
}

(async () => {
  partA(); partB(); partC(); partD();
  await partE();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
