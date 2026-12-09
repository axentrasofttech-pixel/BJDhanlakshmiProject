/**
 * Declared-winner listing shared by the hierarchy portals (Silver / Gold / Platinum / Diamond users)
 * and the admin Winners page: scope, filters, search, pagination, per-prize summary, shop grouping,
 * filter options and Excel export.
 *
 * Only declared winners: announced, in a COMPLETED batch, not in winners_reverted.
 * Scope comes from the authenticated caller only (never from request params):
 *  - Silver (BSM): shops assigned to that user;
 *  - Gold / Platinum / Diamond (ASM / RSM / ZSM): shops whose Silver user is anywhere in their subtree;
 *  - admin: everything (optionally narrowed with the Diamond filter).
 *
 * Hierarchy of each winner (Silver / Gold / Platinum / Diamond + location): from the SNAPSHOT saved on
 * the winner row at draw time (winners.location_id / bsm_id / asm_id / rsm_id / zsm_id), so it shows
 * where the customer won even if mappings changed later. An old winner without a snapshot falls back
 * to the retailer's current mapping, marked "(current)".
 */
import ExcelJS from 'exceljs';
import { buildRetailerSearchClause, normalizeRetailerSearch } from './retailerSearch';
import { buildISTDateFilter, formatISTDateTime, getTodayIST } from '../utils/timezone';
import { levelLabel } from '../utils/levelLabels';
import { diamondDisplayName } from '../utils/diamondName';
import { prizeDisplayRankSql } from '../utils/prizeDisplayOrder';

export type WinnersScope =
  | { kind: 'admin' }
  | { kind: 'hierarchy'; role: 'ZSM' | 'RSM' | 'ASM' | 'BSM'; userId: number; path: string };

export interface WinnersFilters {
  search?: unknown;
  prizeIds?: number[];
  drawLevel?: string;
  locationId?: number;
  shopId?: number;
  /** Admin only: Diamond (ZSM) id. */
  zsmId?: number;
  dateFrom?: string;
  dateTo?: string;
}

const DRAW_LEVELS = ['BSM', 'ASM', 'RSM', 'ZSM'];
const LOAN_EXPR = "COALESCE(NULLIF(TRIM(w.loan_number), ''), NULLIF(TRIM(cc.loan_number), ''), NULLIF(TRIM(c.loan_number), ''), '')";
export const DECLARED_AT = 'COALESCE(db.completed_at, w.won_at)';

/**
 * Row order of a winners list. One location (location_id filter): prize display order
 * (utils/prizeDisplayOrder.ts), then newest first; otherwise newest first. Display only.
 */
export function winnersOrderBy(filters: Pick<WinnersFilters, 'locationId'>): string {
  const base = `${DECLARED_AT} DESC, w.id DESC`;
  return filters.locationId ? `${prizeDisplayRankSql('p.name', 'p.id')} ASC, ${base}` : base;
}

const posInt = (v: unknown): number | undefined => {
  const n = parseInt(String(v ?? ''), 10);
  return Number.isInteger(n) && n > 0 ? n : undefined;
};

/** Parses filters from a query string object (unknown keys are ignored). */
export function parseWinnersFilters(query: any, opts: { allowZsm: boolean }): WinnersFilters {
  const q = query || {};
  const rawPrizes = Array.isArray(q.prize_ids) ? q.prize_ids.join(',') : String(q.prize_ids ?? q.prize_id ?? '');
  const prizeIds = [...new Set(rawPrizes.split(',').map((s: string) => posInt(s)).filter(Boolean) as number[])].slice(0, 50);
  const level = String(q.draw_level ?? '').trim().toUpperCase();
  // real calendar dates only (YYYY-MM-DD); anything else is ignored
  const date = (v: unknown) => {
    if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v.trim())) return undefined;
    const d = new Date(`${v.trim()}T00:00:00Z`);
    return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v.trim() ? v.trim() : undefined;
  };
  return {
    search: typeof q.search === 'string' ? q.search : undefined,
    prizeIds,
    drawLevel: DRAW_LEVELS.includes(level) ? level : undefined,
    locationId: posInt(q.location_id),
    shopId: posInt(q.shop_id),
    zsmId: opts.allowZsm ? posInt(q.zsm_id) : undefined,
    dateFrom: date(q.date_from),
    dateTo: date(q.date_to),
  };
}

export function maskMobile(mobile: string): string {
  const m = String(mobile || '').trim();
  if (m.length < 6) return m ? 'X'.repeat(m.length) : '';
  return m.slice(0, 2) + 'X'.repeat(m.length - 4) + m.slice(-2);
}

/** Snapshot hierarchy (h*) and the retailer's current chain (f*), for the winner's hierarchy names. */
const HIERARCHY_JOINS = `
    LEFT JOIN hierarchy_users hb ON hb.id = w.bsm_id
    LEFT JOIN hierarchy_users ha ON ha.id = w.asm_id
    LEFT JOIN hierarchy_users hr ON hr.id = w.rsm_id
    LEFT JOIN hierarchy_users hz ON hz.id = w.zsm_id
    LEFT JOIN hierarchy_users fb ON fb.id = r.bsm_id
    LEFT JOIN hierarchy_users fa ON fa.id = fb.parent_id
    LEFT JOIN hierarchy_users fr ON fr.id = fa.parent_id
    LEFT JOIN hierarchy_users fz ON fz.id = fr.parent_id`;

export const HIERARCHY_COLUMNS = `,
    w.bsm_id AS snap_bsm_id, hb.name AS snap_bsm_name, hb.full_name AS snap_bsm_full,
    w.asm_id AS snap_asm_id, ha.name AS snap_asm_name, ha.full_name AS snap_asm_full,
    w.rsm_id AS snap_rsm_id, hr.name AS snap_rsm_name, hr.full_name AS snap_rsm_full,
    w.zsm_id AS snap_zsm_id, hz.name AS snap_zsm_name, hz.full_name AS snap_zsm_full,
    fb.name AS cur_bsm_name, fb.full_name AS cur_bsm_full,
    fa.name AS cur_asm_name, fa.full_name AS cur_asm_full,
    fr.name AS cur_rsm_name, fr.full_name AS cur_rsm_full,
    fz.name AS cur_zsm_name, fz.full_name AS cur_zsm_full,
    (w.location_id IS NULL) AS location_is_current`;

const CURRENT_MARK = ' (current)';

/**
 * "Silver1 — Ramesh Patil" / "Diamond — Sandip Karale" from the snapshot id; without a snapshot, the
 * retailer's current mapping + " (current)"; '' when neither is known.
 */
export function hierarchyCell(
  snapId: unknown, snapName: unknown, snapFull: unknown, curName: unknown, curFull: unknown
): string {
  if (snapId !== null && snapId !== undefined && String(snapId) !== '') {
    return snapName || snapFull ? diamondDisplayName(snapName, snapFull) : `#${snapId}`;
  }
  if (curName || curFull) return diamondDisplayName(curName, curFull) + CURRENT_MARK;
  return '';
}

export function buildBase(
  scope: WinnersScope,
  filters: WinnersFilters,
  opts: { withFilters: boolean; withHierarchy?: boolean } = { withFilters: true }
) {
  const params: any[] = [];
  let scopeJoin = '';
  let where = `w.announced = 1
     AND NOT EXISTS (SELECT 1 FROM winners_reverted wr WHERE wr.id = w.id)
     AND NOT EXISTS (SELECT 1 FROM winners_reverted wr2 WHERE wr2.coupon_id = w.coupon_id AND wr2.batch_id = w.batch_id)`;

  if (scope.kind === 'hierarchy') {
    if (scope.role === 'BSM') {
      where += ' AND r.bsm_id = ?';
      params.push(scope.userId);
    } else {
      const path = String(scope.path || '');
      if (!/^\/(\d+\/)+$/.test(path)) throw new Error('invalid hierarchy path');
      scopeJoin = 'JOIN hierarchy_users sb ON sb.id = r.bsm_id';
      where += " AND sb.path LIKE CONCAT(?, '%')";
      params.push(path);
    }
  }

  if (opts.withFilters) {
    if (scope.kind === 'admin' && filters.zsmId) { where += ' AND w.zsm_id = ?'; params.push(filters.zsmId); }
    if (filters.prizeIds && filters.prizeIds.length) { where += ` AND w.prize_id IN (${filters.prizeIds.map(() => '?').join(',')})`; params.push(...filters.prizeIds); }
    if (filters.drawLevel) { where += ' AND db.draw_level = ?'; params.push(filters.drawLevel); }
    if (filters.locationId) { where += ' AND loc.id = ?'; params.push(filters.locationId); }
    if (filters.shopId) { where += ' AND r.id = ?'; params.push(filters.shopId); }
    if (filters.dateFrom || filters.dateTo) {
      const df = buildISTDateFilter({ start_date: filters.dateFrom, end_date: filters.dateTo }, DECLARED_AT);
      if (df.error) throw Object.assign(new Error(df.error), { status: 400 });
      where += df.sql;
      params.push(...df.params);
    }
    const s = buildRetailerSearchClause(normalizeRetailerSearch(filters.search), {
      text: ['c.name', LOAN_EXPR, 'w.coupon_id', "COALESCE(cou.serial_no, '')"],
      mobile: ['c.mobile'],
    });
    where += s.sql;
    params.push(...s.params);
  }

  const from = `
    FROM winners w
    JOIN draw_batches db ON db.batch_id = w.batch_id AND db.status = 'COMPLETED'
    JOIN customers c ON c.id = w.customer_id
    JOIN retailers r ON r.id = w.retailer_id
    JOIN prizes p ON p.id = w.prize_id
    ${scopeJoin}
    LEFT JOIN coupons cou ON cou.id = w.coupon_id
    LEFT JOIN customer_coupons cc ON cc.coupon_id = w.coupon_id
    LEFT JOIN locations loc ON loc.id = COALESCE(w.location_id, r.location_id)${opts.withHierarchy ? HIERARCHY_JOINS : ''}
   WHERE ${where}`;
  return { from, params };
}

export const SELECT_COLUMNS = `
    w.id,
    w.batch_id,
    w.customer_id,
    c.name AS customer_name,
    c.mobile AS customer_mobile,
    ${LOAN_EXPR} AS loan_number,
    w.coupon_id,
    cou.serial_no AS coupon_serial,
    p.id AS prize_id,
    p.name AS prize_name,
    p.image_url AS prize_image,
    p.tier,
    db.draw_level,
    loc.id AS location_id,
    COALESCE(NULLIF(TRIM(loc.location_name), ''), db.scope_name, '') AS location_name,
    r.id AS shop_id,
    r.shop_name,
    r.owner_name AS retailer_name,
    w.zsm_id,
    cc.assigned_at AS coupon_assigned_at,
    ${DECLARED_AT} AS declared_at`;

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
/**
 * Excel date cell showing IST wall time: Excel dates carry no timezone and ExcelJS writes the UTC
 * fields, so the instant is shifted by +05:30. '—' when there is no date.
 */
export function excelISTDate(iso: unknown): Date | string {
  const d = iso ? new Date(String(iso)) : null;
  return d && !isNaN(d.getTime()) ? new Date(d.getTime() + IST_OFFSET_MS) : '—';
}
export const EXCEL_DATETIME_FORMAT = 'dd mmm yyyy, hh:mm AM/PM';
/** Text length of an export cell, for column auto-fit (a date cell shows as "07 Dec 2026, 03:45 PM"). */
export const exportCellLength = (v: unknown) => (v instanceof Date ? 21 : String(v ?? '').length);

export function mapRow(row: any, maskMobiles: boolean) {
  const declared = row.declared_at ? new Date(row.declared_at) : null;
  // when the WINNING coupon was assigned to the customer (customer_coupons.assigned_at)
  const assignedRaw = row.coupon_assigned_at ? new Date(row.coupon_assigned_at) : null;
  const assigned = assignedRaw && !isNaN(assignedRaw.getTime()) ? assignedRaw : null;
  const hier =
    'snap_bsm_id' in row
      ? {
          silver_name: hierarchyCell(row.snap_bsm_id, row.snap_bsm_name, row.snap_bsm_full, row.cur_bsm_name, row.cur_bsm_full),
          gold_name: hierarchyCell(row.snap_asm_id, row.snap_asm_name, row.snap_asm_full, row.cur_asm_name, row.cur_asm_full),
          platinum_name: hierarchyCell(row.snap_rsm_id, row.snap_rsm_name, row.snap_rsm_full, row.cur_rsm_name, row.cur_rsm_full),
          diamond_name: hierarchyCell(row.snap_zsm_id, row.snap_zsm_name, row.snap_zsm_full, row.cur_zsm_name, row.cur_zsm_full),
          location_name:
            Number(row.location_is_current) === 1 && row.location_name ? `${row.location_name}${CURRENT_MARK}` : row.location_name,
        }
      : {};
  const out: any = {
    ...row,
    ...hier,
    customer_mobile: maskMobiles ? maskMobile(row.customer_mobile) : String(row.customer_mobile || ''),
    ...('shop_contact' in row ? { shop_contact: maskMobiles ? maskMobile(String(row.shop_contact ?? '')) : String(row.shop_contact ?? '').trim() } : {}),
    loan_number: String(row.loan_number || ''),
    coupon_code: String(row.coupon_id || ''),
    coupon_assigned_at: assigned ? assigned.toISOString() : '',
    coupon_assigned_ist: assigned ? formatISTDateTime(assigned) : '',
    declared_at: declared ? declared.toISOString() : '',
    declared_at_ist: declared ? formatISTDateTime(declared) : '',
    won_at: declared ? declared.toISOString() : '',
  };
  for (const k of Object.keys(out)) if (k.startsWith('snap_') || k.startsWith('cur_') || k === 'location_is_current') delete out[k];
  return out;
}

function pageArgs(page: unknown, limit: unknown, def = 25) {
  const p = Math.max(1, posInt(page) || 1);
  const l = Math.min(100, Math.max(1, posInt(limit) || def));
  return { page: p, limit: l, offset: (p - 1) * l };
}

async function summary(pool: any, from: string, params: any[]) {
  const [rows]: any = await pool.query(
    `SELECT p.id AS prize_id, p.name AS prize_name, p.image_url AS prize_image, p.tier, COUNT(*) AS count
       ${from}
      GROUP BY p.id, p.name, p.image_url, p.tier
      ORDER BY count DESC, p.tier ASC, p.name ASC`,
    params
  );
  const prizeCounts = rows.map((r: any) => ({ ...r, prize_id: Number(r.prize_id), count: Number(r.count) }));
  // Winners per draw level (admin KPI cards), same filters
  const [lv]: any = await pool.query(`SELECT db.draw_level, COUNT(*) AS count ${from} GROUP BY db.draw_level`, params);
  const levelCounts: Record<string, number> = { BSM: 0, ASM: 0, RSM: 0, ZSM: 0 };
  for (const r of lv || []) levelCounts[String(r.draw_level)] = Number(r.count);
  return { total_winners: prizeCounts.reduce((a: number, r: any) => a + r.count, 0), prize_counts: prizeCounts, level_counts: levelCounts };
}

export async function listWinners(
  pool: any,
  scope: WinnersScope,
  filters: WinnersFilters,
  options: { page?: unknown; limit?: unknown; maskMobiles: boolean }
) {
  const { page, limit, offset } = pageArgs(options.page, options.limit);
  const { from, params } = buildBase(scope, filters);
  const sum = await summary(pool, from, params);
  const withH = buildBase(scope, filters, { withFilters: true, withHierarchy: true });
  const [rows]: any = await pool.query(
    `SELECT ${SELECT_COLUMNS}${HIERARCHY_COLUMNS} ${withH.from} ORDER BY ${winnersOrderBy(filters)} LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  const total = sum.total_winners;
  return {
    winners: rows.map((r: any) => mapRow(r, options.maskMobiles)),
    summary: sum,
    pagination: { page, limit, total, total_pages: total > 0 ? Math.ceil(total / limit) : 1 },
  };
}

export async function listWinnerShops(
  pool: any,
  scope: WinnersScope,
  filters: WinnersFilters,
  options: { page?: unknown; limit?: unknown }
) {
  const { page, limit, offset } = pageArgs(options.page, options.limit, 20);
  const { from, params } = buildBase(scope, filters);
  const sum = await summary(pool, from, params);
  const [[cnt]]: any = await pool.query(`SELECT COUNT(DISTINCT r.id) AS n ${from}`, params);
  const [rows]: any = await pool.query(
    `SELECT r.id AS shop_id, r.shop_name, MAX(COALESCE(NULLIF(TRIM(loc.location_name), ''), db.scope_name, '')) AS location_name,
            COUNT(*) AS winner_count, MAX(${DECLARED_AT}) AS latest_declared_at
       ${from}
      GROUP BY r.id, r.shop_name
      ORDER BY winner_count DESC, r.shop_name ASC, r.id ASC
      LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );
  const total = Number(cnt?.n || 0);
  return {
    shops: rows.map((r: any) => ({
      shop_id: Number(r.shop_id),
      shop_name: String(r.shop_name || ''),
      location_name: String(r.location_name || ''),
      winner_count: Number(r.winner_count),
      latest_declared_at_ist: r.latest_declared_at ? formatISTDateTime(r.latest_declared_at) : '',
    })),
    summary: sum,
    pagination: { page, limit, total, total_pages: total > 0 ? Math.ceil(total / limit) : 1 },
  };
}

/** Filter choices: only values that occur among the caller's declared winners. */
/** Admin-only extra column: the dealer's (shop's) contact number, for the winner SMS ("संपर्क"). */
export const SHOP_CONTACT_COLUMN = `, r.contact_no AS shop_contact`;

/** One declared winner (admin), with hierarchy names + shop contact; null when not found / reverted. */
export async function getAdminWinner(pool: any, id: number) {
  const { from, params } = buildBase({ kind: 'admin' }, {} as WinnersFilters, { withFilters: false, withHierarchy: true });
  const [rows]: any = await pool.query(`SELECT ${SELECT_COLUMNS}${HIERARCHY_COLUMNS}${SHOP_CONTACT_COLUMN} ${from} AND w.id = ? LIMIT 1`, [...params, id]);
  return rows?.[0] ? mapRow(rows[0], false) : null;
}

export async function getWinnerFilterOptions(pool: any, scope: WinnersScope) {
  const { from, params } = buildBase(scope, {}, { withFilters: false });
  const [prizes]: any = await pool.query(`SELECT DISTINCT p.id, p.name, p.tier ${from} ORDER BY p.tier ASC, p.name ASC`, params);
  const [locations]: any = await pool.query(
    `SELECT DISTINCT loc.id, loc.location_name AS name ${from} AND loc.id IS NOT NULL ORDER BY loc.location_name ASC`, params);
  const [shops]: any = await pool.query(`SELECT DISTINCT r.id, r.shop_name AS name ${from} ORDER BY r.shop_name ASC`, params);
  const [levels]: any = await pool.query(`SELECT DISTINCT db.draw_level AS level ${from}`, params);
  let zsms: any[] = [];
  if (scope.kind === 'admin') {
    const [z]: any = await pool.query(
      "SELECT id, name, full_name FROM hierarchy_users WHERE role = 'ZSM' ORDER BY id ASC"
    );
    zsms = z.map((r: any) => ({ id: r.id, name: diamondDisplayName(r.name, r.full_name) }));
  }
  const present = new Set(levels.map((l: any) => l.level));
  return {
    prizes: prizes.map((p: any) => ({ id: Number(p.id), name: String(p.name), tier: Number(p.tier || 0) })),
    locations: locations.map((l: any) => ({ id: Number(l.id), name: String(l.name || '') })),
    shops: shops.map((s: any) => ({ id: Number(s.id), name: String(s.name || '') })),
    draw_levels: DRAW_LEVELS.filter((l) => present.has(l)),
    zsms: zsms.map((z: any) => ({ id: Number(z.id), name: String(z.name || '') })),
  };
}

export const EXPORT_MAX_ROWS = 50000;

/** Export columns, in order (visible level names only). */
export const WINNERS_EXPORT_HEADERS = [
  'Winner #', 'Customer Name', 'Mobile', 'Loan Number', 'Coupon Code', 'Coupon Assigned (IST)', 'Prize', 'Draw Level', 'Shop (Retailer)',
  'Location', 'Silver', 'Gold', 'Platinum', 'Diamond', 'Batch ID', 'Declared Date/Time (IST)',
];

/** Column (1-based) of the "Coupon Assigned" date cell in WINNERS_EXPORT_HEADERS. */
export const WINNERS_EXPORT_DATE_COL = 6;

export function winnerExportRow(w: any, i: number): (string | number | Date)[] {
  return [
    i + 1, w.customer_name || '', w.customer_mobile || '', w.loan_number || '', w.coupon_code || '',
    excelISTDate(w.coupon_assigned_at), w.prize_name || '',
    levelLabel(w.draw_level), w.shop_name || '', w.location_name || '', w.silver_name || '', w.gold_name || '',
    w.platinum_name || '', w.diamond_name || '', w.batch_id || '', w.declared_at_ist || '',
  ];
}

export async function exportWinnersWorkbook(
  pool: any,
  scope: WinnersScope,
  filters: WinnersFilters,
  options: { maskMobiles: boolean; title: string }
): Promise<{ buffer: Buffer; filename: string; count: number }> {
  const { from, params } = buildBase(scope, filters);
  const withH = buildBase(scope, filters, { withFilters: true, withHierarchy: true });
  const [rows]: any = await pool.query(
    `SELECT ${SELECT_COLUMNS}${HIERARCHY_COLUMNS} ${withH.from} ORDER BY ${winnersOrderBy(filters)} LIMIT ?`,
    [...withH.params, EXPORT_MAX_ROWS]
  );
  const winners = rows.map((r: any) => mapRow(r, options.maskMobiles));
  const sum = await summary(pool, from, params);

  const headers = WINNERS_EXPORT_HEADERS;
  const lastCol = String.fromCharCode(64 + headers.length);
  const HEADER_ROW = 4;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'B.J. Dhanlakshmi Mahaevents';
  wb.created = new Date();
  const ws = wb.addWorksheet('Winners', { views: [{ state: 'frozen', ySplit: HEADER_ROW }] });
  ws.mergeCells(`A1:${lastCol}1`);
  ws.getCell('A1').value = options.title;
  ws.getCell('A1').font = { size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
  ws.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B1F3A' } };
  ws.getCell('A1').alignment = { horizontal: 'center', vertical: 'middle' };
  ws.getRow(1).height = 28;
  ws.mergeCells(`A2:${lastCol}2`);
  const filterBits = [
    `Generated: ${formatISTDateTime(new Date())}`,
    `Winners: ${sum.total_winners}`,
    filters.drawLevel ? `Level: ${levelLabel(filters.drawLevel)}` : '',
    filters.dateFrom || filters.dateTo ? `Dates: ${filters.dateFrom || '…'} to ${filters.dateTo || '…'}` : '',
    typeof filters.search === 'string' && filters.search.trim() ? `Search: "${filters.search.trim().slice(0, 100)}"` : '',
    sum.prize_counts.length ? 'Prizes: ' + sum.prize_counts.map((p: any) => `${p.prize_name} ${p.count}`).join(', ') : '',
  ].filter(Boolean);
  ws.getCell('A2').value = filterBits.join('  |  ');
  ws.getCell('A2').font = { size: 10, italic: true, color: { argb: 'FF475569' } };
  ws.getCell('A2').alignment = { wrapText: true, vertical: 'middle' };
  ws.getRow(2).height = 30;

  const head = ws.getRow(HEADER_ROW);
  headers.forEach((h, i) => {
    const cell = head.getCell(i + 1);
    cell.value = h;
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1557B0' } };
    cell.alignment = { vertical: 'middle' };
  });
  const dataRows = winners.map((w: any, i: number) => winnerExportRow(w, i));
  dataRows.forEach((r: (string | number | Date)[]) => ws.addRow(r));
  ws.getColumn(WINNERS_EXPORT_DATE_COL).numFmt = EXCEL_DATETIME_FORMAT;
  ws.getColumn(WINNERS_EXPORT_DATE_COL).alignment = { horizontal: 'left' };
  // filter on the header row
  ws.autoFilter = { from: { row: HEADER_ROW, column: 1 }, to: { row: HEADER_ROW, column: headers.length } };
  // auto-fit: longest of header (+ filter button) and values, 8..60 characters
  headers.forEach((h, i) => {
    const longest = dataRows.reduce((m: number, r: (string | number | Date)[]) => Math.max(m, exportCellLength(r[i])), h.length + 3);
    ws.getColumn(i + 1).width = Math.min(60, Math.max(8, longest + 2));
  });

  const buffer = Buffer.from(await wb.xlsx.writeBuffer());
  return { buffer, filename: `winners_${getTodayIST()}.xlsx`, count: winners.length };
}
