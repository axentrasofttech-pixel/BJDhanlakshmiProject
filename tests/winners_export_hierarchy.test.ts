/**
 * Winners Excel export with the full hierarchy of each winner (TEST DB ONLY: dhanlakshmi_local_test;
 * fixture rows tagged ZZW<run>, removed in finally). Calls the service directly (no server needed).
 *
 * Run: npx tsx tests/winners_export_hierarchy.test.ts
 *
 *  1. Columns in order, visible level names only (no BSM/ASM/RSM/ZSM), header row frozen, filter on
 *     the header row, column widths fitted to the content.
 *  2. One winner per level (Silver / Gold / Platinum / Diamond): Location, Silver, Gold, Platinum and
 *     Diamond names all correct ("Diamond-name — Full Name"), batch id, declared date, full mobile (admin).
 *  3. Names come from the draw-time SNAPSHOT: after the shop is re-mapped to another branch, the
 *     export still shows where the customer won.
 *  4. An old winner without a snapshot falls back to the shop's current mapping, marked "(current)".
 *  5. Filters + search are applied; hierarchy portal export: same columns, own tree only, full mobile.
 *  6. The admin list rows carry diamond_name (the on-screen Diamond column).
 */
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import mysql from 'mysql2/promise';
import ExcelJS from 'exceljs';
import { exportWinnersWorkbook, listWinners, WINNERS_EXPORT_HEADERS } from '../src/server/winnersQueryService';
import { diamondDisplayName } from '../src/utils/diamondName';

const REQUIRED_DB = 'dhanlakshmi_local_test';
let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

const EXPECTED_HEADERS = [
  'Winner #', 'Customer Name', 'Mobile', 'Loan Number', 'Coupon Code', 'Coupon Assigned (IST)', 'Prize', 'Draw Level', 'Shop (Retailer)',
  'Location', 'Silver', 'Gold', 'Platinum', 'Diamond', 'Batch ID', 'Declared Date/Time (IST)',
];

async function readSheet(buffer: Buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer as any);
  const ws = wb.worksheets[0];
  const header = (ws.getRow(4).values as any[]).slice(1).map(String);
  const rows: Record<string, string>[] = [];
  ws.eachRow((row, n) => {
    if (n <= 4) return;
    const v = (row.values as any[]).slice(1);
    rows.push(Object.fromEntries(header.map((h, i) => [h, v[i] === undefined || v[i] === null ? '' : String(v[i])])));
  });
  return { ws, header, rows };
}

async function main() {
  // static: headers + no internal level codes
  check('export headers in the required order', JSON.stringify(WINNERS_EXPORT_HEADERS) === JSON.stringify(EXPECTED_HEADERS), WINNERS_EXPORT_HEADERS.join(' | '));
  check('headers use visible level names only', !WINNERS_EXPORT_HEADERS.some((h) => /\b(BSM|ASM|RSM|ZSM)\b/.test(h)));
  const src = fs.readFileSync(path.join(process.cwd(), 'src/server/winnersQueryService.ts'), 'utf8');
  check('hierarchy from the winner snapshot columns', ['hb.id = w.bsm_id', 'ha.id = w.asm_id', 'hr.id = w.rsm_id', 'hz.id = w.zsm_id'].every((s) => src.includes(s)));

  const url = String(process.env.DATABASE_URL || '').replace(/^"|"$/g, '');
  const u = new URL(url);
  if (u.pathname.replace(/^\//, '') !== REQUIRED_DB || !['127.0.0.1', 'localhost'].includes(u.hostname)) {
    throw new Error(`Refusing to run: DATABASE_URL must be localhost/${REQUIRED_DB}`);
  }
  const pool: any = mysql.createPool({ uri: url, connectionLimit: 4 });
  const tag = `ZZW${Date.now().toString().slice(-7)}`;
  const ids = { hu: [] as number[], loc: [] as number[], ret: [] as number[], prize: [] as number[], cust: [] as number[], coupons: [] as string[], batches: [] as string[] };
  let seq = 0;
  const phone = () => `8${tag.slice(3)}${String(++seq).padStart(2, '0')}`.slice(0, 10);
  try {
    const user = async (role: string, parent: { id: number; path: string } | null, label: string) => {
      const name = `${tag}_${label}`;
      const full = `${tag.toLowerCase()} person ${label.toLowerCase()}`; // lower case: shown title-cased
      const [r]: any = await pool.query(
        "INSERT INTO hierarchy_users (role, parent_id, name, full_name, phone, password_hash, status) VALUES (?, ?, ?, ?, ?, 'x', 'Active')",
        [role, parent ? parent.id : null, name, full, phone()]
      );
      const id = Number(r.insertId);
      const p = `${parent ? parent.path : '/'}${id}/`;
      await pool.query('UPDATE hierarchy_users SET path = ? WHERE id = ?', [p, id]);
      ids.hu.unshift(id);
      return { id, path: p, role, display: diamondDisplayName(name, full) };
    };
    // branch 1 (where the winners won) and branch 2 (where the shop is re-mapped later)
    const z = await user('ZSM', null, 'DIAMOND');
    const r = await user('RSM', z, 'PLAT');
    const a = await user('ASM', r, 'GOLD');
    const b = await user('BSM', a, 'SILVER');
    const z2 = await user('ZSM', null, 'DIAMOND2');
    const r2 = await user('RSM', z2, 'PLAT2');
    const a2 = await user('ASM', r2, 'GOLD2');
    const b2 = await user('BSM', a2, 'SILVER2');

    const [l1]: any = await pool.query('INSERT INTO locations (zsm_id, location_name, base_name) VALUES (?, ?, ?)', [z.id, `${tag}_LOC1`, `${tag}_LOC1`]);
    const [l2]: any = await pool.query('INSERT INTO locations (zsm_id, location_name, base_name) VALUES (?, ?, ?)', [z2.id, `${tag}_LOC2`, `${tag}_LOC2`]);
    const loc1 = Number(l1.insertId); const loc2 = Number(l2.insertId);
    ids.loc.push(loc1, loc2);
    const [rr]: any = await pool.query(
      `INSERT INTO retailers (shop_name, owner_name, contact_no, pin, role, payment_status, is_disqualified, status, location_id, bsm_id)
       VALUES (?, ?, ?, '1234', 'Retailer', 'Paid', 0, 'Active', ?, ?)`,
      [`${tag}_Shop`, `${tag} owner`, phone(), loc1, b.id]
    );
    const shop = Number(rr.insertId); ids.ret.push(shop);
    const [pr]: any = await pool.query('INSERT INTO prizes (name, tier, total_quantity, drawn_quantity) VALUES (?, 1, 10, 0)', [`${tag}_Prize`]);
    const prize = Number(pr.insertId); ids.prize.push(prize);

    const levels = [
      { level: 'BSM', scope: loc1, label: 'Silver' },
      { level: 'ASM', scope: a.id, label: 'Gold' },
      { level: 'RSM', scope: r.id, label: 'Platinum' },
      { level: 'ZSM', scope: z.id, label: 'Diamond' },
    ];
    const W: Record<string, { name: string; mobile: string; loan: string; code: string; batch: string }> = {};
    const addWinner = async (key: string, level: string, scope: number, snapshot: boolean) => {
      const batch = `BATCH_${tag}_${key}`;
      ids.batches.push(batch);
      await pool.query(
        `INSERT INTO draw_batches (batch_id, draw_level, zsm_id, scope_id, scope_name, total_winners_count, revealed_winners_count, status, completed_at)
         VALUES (?, ?, ?, ?, ?, 1, 1, 'COMPLETED', NOW())`,
        [batch, level, z.id, scope, `${tag}_${key}`]
      );
      const name = `${tag} Customer ${key}`;
      const mobile = phone();
      const loan = `${tag}-${key}`;
      const [c]: any = await pool.query('INSERT INTO customers (name, mobile, is_disqualified, loan_number) VALUES (?, ?, 0, ?)', [name, mobile, loan]);
      const cust = Number(c.insertId); ids.cust.push(cust);
      const code = `${tag}${key}`;
      ids.coupons.push(code);
      await pool.query("INSERT INTO coupons (id, serial_no, retailer_id, location_id, status) VALUES (?, ?, ?, ?, 'Used')", [code, `SN${code}`, shop, loc1]);
      await pool.query('INSERT INTO customer_coupons (customer_id, coupon_id, loan_number) VALUES (?, ?, ?)', [cust, code, loan]);
      await pool.query(
        `INSERT INTO winners (customer_id, retailer_id, coupon_id, prize_id, loan_number, batch_id, reveal_order, announced, location_id, bsm_id, asm_id, rsm_id, zsm_id)
         VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, ?, ?, ?, ?)`,
        snapshot
          ? [cust, shop, code, prize, loan, batch, loc1, b.id, a.id, r.id, z.id]
          : [cust, shop, code, prize, loan, batch, null, null, null, null, null]
      );
      W[key] = { name, mobile, loan, code, batch };
    };
    for (const l of levels) await addWinner(l.label, l.level, l.scope, true);

    // the shop moves to branch 2 AFTER the draws (mapping changed later)
    await pool.query('UPDATE retailers SET bsm_id = ?, location_id = ? WHERE id = ?', [b2.id, loc2, shop]);
    // an old winner without a snapshot: falls back to the shop's CURRENT mapping (branch 2)
    await addWinner('Old', 'BSM', loc1, false);

    // ---------------------------------------------------------------- admin export
    const out = await exportWinnersWorkbook(pool, { kind: 'admin' }, { search: tag }, { maskMobiles: false, title: 'Test' });
    const { ws, header, rows } = await readSheet(out.buffer);
    check('admin export: header row = required columns', JSON.stringify(header) === JSON.stringify(EXPECTED_HEADERS), header.join(' | '));
    const view: any = (ws.views || [])[0] || {};
    check('header row frozen', view.state === 'frozen' && view.ySplit === 4, JSON.stringify(view));
    const af: any = ws.autoFilter;
    const lastCol = String.fromCharCode(64 + EXPECTED_HEADERS.length);
    check('filter on the header row (all columns)', af === `A4:${lastCol}4`, JSON.stringify(af));
    const widthOk = EXPECTED_HEADERS.every((h, i) => {
      const w = Number(ws.getColumn(i + 1).width || 0);
      // the date column shows as "07 Dec 2026, 03:45 PM" (21 characters), not as String(Date)
      const longest = h === 'Coupon Assigned (IST)' ? h.length : Math.max(h.length, ...rows.map((row) => String(row[h] || '').length));
      return w >= Math.min(60, longest) && w <= 62;
    });
    const assignedCol = EXPECTED_HEADERS.indexOf('Coupon Assigned (IST)') + 1;
    const assignedCells: any[] = [];
    ws.eachRow((row, n) => { if (n > 4) assignedCells.push(row.getCell(assignedCol).value); });
    check('Coupon Assigned: right after Coupon Code, a real date cell or "—"', assignedCol === EXPECTED_HEADERS.indexOf('Coupon Code') + 2
      && assignedCells.length > 0 && assignedCells.every((v) => v instanceof Date || v === '—'), assignedCells.slice(0, 3).map(String).join(' | '));
    check('column widths fitted to the content', widthOk, EXPECTED_HEADERS.map((_, i) => ws.getColumn(i + 1).width).join(','));
    check('search/filters applied: only the 5 fixture winners', rows.length === 5 && rows.every((row) => row['Customer Name'].startsWith(tag)), String(rows.length));

    for (const l of levels) {
      const row = rows.find((x) => x['Customer Name'] === W[l.label].name);
      check(`${l.label} winner: present`, Boolean(row));
      if (!row) continue;
      check(`${l.label} winner: level "${l.label}"`, row['Draw Level'] === l.label, row['Draw Level']);
      check(`${l.label} winner: Location / Silver / Gold / Platinum / Diamond from the snapshot (not the re-mapped shop)`,
        row['Location'] === `${tag}_LOC1` && row['Silver'] === b.display && row['Gold'] === a.display && row['Platinum'] === r.display && row['Diamond'] === z.display,
        JSON.stringify([row['Location'], row['Silver'], row['Gold'], row['Platinum'], row['Diamond']]));
      check(`${l.label} winner: full mobile, loan, coupon, batch id, shop, declared date`,
        row['Mobile'] === W[l.label].mobile && row['Loan Number'] === W[l.label].loan && row['Coupon Code'] === W[l.label].code
          && row['Batch ID'] === W[l.label].batch && row['Shop (Retailer)'] === `${tag}_Shop` && /\d/.test(row['Declared Date/Time (IST)']));
    }
    check('Diamond name format "Name — Full Name" (title-cased), no "#id"',
      z.display === `${tag}_DIAMOND — ${tag.charAt(0) + tag.slice(1).toLowerCase()} Person Diamond`
        && rows.some((row) => row['Diamond'] === z.display) && !rows.some((row) => /#\d+/.test(row['Diamond'])), z.display);
    const old = rows.find((x) => x['Customer Name'] === W.Old.name);
    check('old winner without a snapshot: current mapping, marked "(current)"',
      Boolean(old) && old!['Silver'] === `${b2.display} (current)` && old!['Gold'] === `${a2.display} (current)`
        && old!['Platinum'] === `${r2.display} (current)` && old!['Diamond'] === `${z2.display} (current)` && old!['Location'] === `${tag}_LOC2 (current)`,
      JSON.stringify(old && [old['Location'], old['Silver'], old['Gold'], old['Platinum'], old['Diamond']]));

    const lvl = await exportWinnersWorkbook(pool, { kind: 'admin' }, { search: tag, drawLevel: 'RSM' }, { maskMobiles: false, title: 'Test' });
    const lvlRows = (await readSheet(lvl.buffer)).rows;
    check('level filter applied to the export', lvlRows.length === 1 && lvlRows[0]['Draw Level'] === 'Platinum', String(lvlRows.length));

    // ---------------------------------------------------------------- hierarchy portal export
    const hx = await exportWinnersWorkbook(pool, { kind: 'hierarchy', role: 'ZSM', userId: z2.id, path: z2.path }, { search: tag }, { maskMobiles: false, title: 'Test' });
    const h = await readSheet(hx.buffer);
    check('portal export: same columns', JSON.stringify(h.header) === JSON.stringify(EXPECTED_HEADERS));
    check('portal export: own tree only (the shop now belongs to Diamond 2)', h.rows.length === 5);
    check('portal export: full mobiles', h.rows.some((row) => row['Mobile'] === W.Silver.mobile) && h.rows.every((row) => /^\d{10}$/.test(String(row['Mobile']))));
    const hOther = await exportWinnersWorkbook(pool, { kind: 'hierarchy', role: 'ZSM', userId: z.id, path: z.path }, { search: tag }, { maskMobiles: false, title: 'Test' });
    check('portal export: another tree sees none of them', (await readSheet(hOther.buffer)).rows.length === 0);

    // ---------------------------------------------------------------- admin list (on-screen Diamond column)
    const list: any = await listWinners(pool, { kind: 'admin' }, { search: tag }, { page: 1, limit: 25, maskMobiles: false });
    const byName = Object.fromEntries(list.winners.map((w: any) => [w.customer_name, w]));
    check('admin list rows carry diamond_name', byName[W.Diamond.name]?.diamond_name === z.display && byName[W.Old.name]?.diamond_name === `${z2.display} (current)`);
    check('admin list rows carry no raw snapshot fields', list.winners.every((w: any) => !Object.keys(w).some((k) => k.startsWith('snap_') || k.startsWith('cur_'))));
    const ui = fs.readFileSync(path.join(process.cwd(), 'src/components/winners/WinnersExplorer.tsx'), 'utf8');
    check('admin Winners table: optional Diamond column', /showDiamond=\{props\.showZsmFilter\}/.test(ui) && /data-testid="winners-col-diamond"/.test(ui) && /hidden lg:table-cell/.test(ui));
  } finally {
    const q = (sql: string, prm: any[]) => pool.query(sql, prm).catch((e: any) => console.error('cleanup:', sql.slice(0, 60), e.message));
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
  console.log(`\nRESULTS: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('❌ [FAIL] FATAL', e?.stack || e);
  process.exit(1);
});
