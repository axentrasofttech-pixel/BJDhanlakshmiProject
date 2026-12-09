/**
 * Admin Winners page — "Prize-wise" tab: declared winners grouped by prize, one prize's winners with
 * their SMS status, and the per-prize PDF / Excel export.
 *
 * Same base query as the winners list (buildBase: declared, COMPLETED batch, not reverted), so the
 * count of a prize here equals the winners list filtered on that prize. Filters: Diamond (snapshot
 * zsm_id, like the list), draw level, prize-name search. A winner's Diamond for the split is the
 * draw-time snapshot, else the shop's current Diamond.
 */
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import {
  DECLARED_AT,
  EXCEL_DATETIME_FORMAT,
  EXPORT_MAX_ROWS,
  HIERARCHY_COLUMNS,
  SELECT_COLUMNS,
  SHOP_CONTACT_COLUMN,
  WinnersFilters,
  buildBase,
  excelISTDate,
  exportCellLength,
  mapRow,
} from './winnersQueryService';
import { findAsset } from './winnersLocationService';
import { smsLogReady, smsStatusFor } from './winnerSmsService';
import { formatISTDateTime, getTodayIST } from '../utils/timezone';
import { levelLabel } from '../utils/levelLabels';
import { diamondDisplayName } from '../utils/diamondName';

export interface PrizeFilters {
  zsmId?: number;
  drawLevel?: string;
  /** Prize-name search (prize list only). */
  prizeSearch?: string;
}

export interface DiamondCount { zsm_id: number; name: string; full_name: string; count: number }

const DIAMOND_ID = 'COALESCE(w.zsm_id, fz.id)';
const escapeLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);

const baseFilters = (f: PrizeFilters, prizeId?: number): WinnersFilters => ({
  zsmId: f.zsmId,
  drawLevel: f.drawLevel,
  prizeIds: prizeId ? [prizeId] : [],
});

async function diamondNames(pool: any, ids: number[]): Promise<Map<number, { name: string; full_name: string }>> {
  const out = new Map<number, { name: string; full_name: string }>();
  const uniq = [...new Set(ids.filter((n) => n > 0))];
  if (!uniq.length) return out;
  const [rows]: any = await pool.query(`SELECT id, name, full_name FROM hierarchy_users WHERE id IN (${uniq.map(() => '?').join(',')})`, uniq);
  for (const r of rows) out.set(Number(r.id), { name: String(r.name || '').trim() || 'Diamond', full_name: String(r.full_name || '').trim() });
  return out;
}

const sortDiamonds = (xs: DiamondCount[]) =>
  xs.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'en', { numeric: true }));

/** One row per prize with winners: levels, count, Diamond split, SMS sent. Highest count first. */
export async function listPrizeGroups(pool: any, f: PrizeFilters) {
  const { from, params } = buildBase({ kind: 'admin' }, baseFilters(f), { withFilters: true, withHierarchy: true });
  let where = '';
  const extra: any[] = [];
  const q = String(f.prizeSearch || '').trim().slice(0, 80);
  if (q) { where = ' AND p.name LIKE ?'; extra.push(`%${escapeLike(q)}%`); }
  const smsOk = await smsLogReady(pool);
  const sentExpr = smsOk
    ? `SUM(EXISTS (SELECT 1 FROM winner_sms_log l WHERE l.winner_id = w.id AND l.kind = 'WINNER' AND l.status = 'SENT'))`
    : '0';
  const [rows]: any = await pool.query(
    `SELECT p.id AS prize_id, p.name AS prize_name, p.image_url AS prize_image, p.tier,
            db.draw_level, ${DIAMOND_ID} AS diamond_id, COUNT(*) AS cnt, ${sentExpr} AS sent
       ${from}${where}
      GROUP BY p.id, p.name, p.image_url, p.tier, db.draw_level, ${DIAMOND_ID}`,
    [...params, ...extra]
  );
  const names = await diamondNames(pool, rows.map((r: any) => Number(r.diamond_id || 0)));
  const byPrize = new Map<number, any>();
  for (const r of rows) {
    const id = Number(r.prize_id);
    let g = byPrize.get(id);
    if (!g) {
      g = { prize_id: id, prize_name: String(r.prize_name || ''), prize_image: r.prize_image || '', tier: r.tier, levels: [] as string[], total: 0, sms_sent: 0, diamonds: new Map<number, DiamondCount>() };
      byPrize.set(id, g);
    }
    const n = Number(r.cnt) || 0;
    g.total += n;
    g.sms_sent += Number(r.sent) || 0;
    if (r.draw_level && !g.levels.includes(r.draw_level)) g.levels.push(String(r.draw_level));
    const did = Number(r.diamond_id || 0);
    const d = g.diamonds.get(did) || { zsm_id: did, name: did ? names.get(did)?.name || `#${did}` : 'No Diamond', full_name: names.get(did)?.full_name || '', count: 0 };
    d.count += n;
    g.diamonds.set(did, d);
  }
  const LEVEL_ORDER = ['BSM', 'ASM', 'RSM', 'ZSM'];
  const prizes = [...byPrize.values()].map((g) => ({
    ...g,
    levels: g.levels.sort((a: string, b: string) => LEVEL_ORDER.indexOf(a) - LEVEL_ORDER.indexOf(b)),
    diamonds: sortDiamonds([...g.diamonds.values()]),
  }));
  prizes.sort((a, b) => b.total - a.total || a.prize_name.localeCompare(b.prize_name));
  return {
    prizes,
    total_winners: prizes.reduce((a, p) => a + p.total, 0),
    total_sms_sent: prizes.reduce((a, p) => a + p.sms_sent, 0),
    sms_log_ready: smsOk,
  };
}

/** All winners of one prize (full mobiles, newest first), with SMS status, Diamond split and SMS counts. */
export async function loadPrizeWinners(pool: any, prizeId: number, f: PrizeFilters, opts: { maskMobiles?: boolean } = {}) {
  const [[prize]]: any = await pool.query('SELECT id, name, image_url, tier FROM prizes WHERE id = ?', [prizeId]);
  if (!prize) return null;
  const withH = buildBase({ kind: 'admin' }, baseFilters(f, prizeId), { withFilters: true, withHierarchy: true });
  const [rows]: any = await pool.query(
    `SELECT ${SELECT_COLUMNS}${HIERARCHY_COLUMNS}${SHOP_CONTACT_COLUMN}, ${DIAMOND_ID} AS diamond_id ${withH.from}
      ORDER BY ${DECLARED_AT} DESC, w.id DESC LIMIT ?`,
    [...withH.params, EXPORT_MAX_ROWS + 1]
  );
  const truncated = rows.length > EXPORT_MAX_ROWS;
  const list = rows.slice(0, EXPORT_MAX_ROWS);
  const names = await diamondNames(pool, list.map((r: any) => Number(r.diamond_id || 0)));
  const sms = await smsStatusFor(pool, list.map((r: any) => Number(r.id)));
  const diamonds = new Map<number, DiamondCount>();
  const counts = { sent: 0, failed: 0, not_sent: 0, sending: 0, scheduled: 0 };
  const winners = list.map((raw: any) => {
    const did = Number(raw.diamond_id || 0);
    const dn = names.get(did);
    const w = mapRow(raw, Boolean(opts.maskMobiles));
    delete w.diamond_id;
    const d = diamonds.get(did) || { zsm_id: did, name: did ? dn?.name || `#${did}` : 'No Diamond', full_name: dn?.full_name || '', count: 0 };
    d.count++;
    diamonds.set(did, d);
    const s = sms.get(Number(w.id));
    const state = s?.state || 'NOT_SENT';
    if (state === 'SENT') counts.sent++;
    else if (state === 'FAILED') counts.failed++;
    else if (state === 'SENDING') counts.sending++;
    else if (state === 'SCHEDULED') counts.scheduled++;
    else counts.not_sent++;
    return {
      ...w,
      diamond_short: did ? dn?.name || '' : '',
      sms_status: state,
      sms_sent_at: s?.sent_at || '',
      sms_error: s?.error || '',
      sms_scheduled_for: s?.scheduled_for || '',
    };
  });
  return {
    prize: { prize_id: Number(prize.id), prize_name: String(prize.name || ''), prize_image: prize.image_url || '', tier: prize.tier },
    total: winners.length,
    levels: [...new Set(winners.map((w: any) => String(w.draw_level)))],
    diamonds: sortDiamonds([...diamonds.values()]),
    sms: counts,
    winners,
    truncated,
  };
}

export type PrizeWinnersData = NonNullable<Awaited<ReturnType<typeof loadPrizeWinners>>>;

export const diamondSplit = (d: DiamondCount[]) => d.map((x) => `${x.name} ${x.count}`).join(' · ');

const slug = (s: string) => s.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'prize';
export const prizeExportFilename = (kind: 'pdf' | 'xlsx', prizeName: string) => `winners_${slug(prizeName)}_${getTodayIST()}.${kind}`;
export const prizeExportTitle = (prizeName: string) => `Dhanlakshmi Mahaevents — ${prizeName} Winners`;

export const PRIZE_EXPORT_COLUMNS = ['#', 'Name', 'Mobile', 'Loan No.', 'Coupon', 'Coupon Assigned (IST)', 'Level', 'Location', 'Shop', 'Diamond'];
/** Position (0-based) of "Coupon Assigned": text in the PDF, a real date cell in Excel. */
const ASSIGNED_COL = 5;
export const prizeExportRow = (w: any, i: number): (string | number)[] => [
  i + 1, w.customer_name || '', w.customer_mobile || '', w.loan_number || '', w.coupon_code || '',
  w.coupon_assigned_ist || '—', levelLabel(w.draw_level), String(w.location_name || ''), w.shop_name || '', w.diamond_short || '',
];

function filterNote(f: PrizeFilters, diamondName?: string) {
  return [
    diamondName ? `Diamond: ${diamondName}` : '',
    f.drawLevel ? `Level: ${levelLabel(f.drawLevel)}` : '',
  ].filter(Boolean).join('  ·  ');
}

export async function filterDiamondName(pool: any, f: PrizeFilters): Promise<string | undefined> {
  if (!f.zsmId) return undefined;
  const [[z]]: any = await pool.query('SELECT name, full_name FROM hierarchy_users WHERE id = ?', [f.zsmId]);
  return z ? diamondDisplayName(z.name, z.full_name) : undefined;
}

// ─── Excel ───────────────────────────────────────────────────────────────────────────────────────

export async function streamPrizeWorkbook(out: NodeJS.WritableStream, d: PrizeWinnersData, opts: { masked: boolean; filters: PrizeFilters; diamondName?: string }) {
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out as any, useStyles: true, useSharedStrings: false });
  wb.creator = 'B.J. Dhanlakshmi Mahaevents';
  wb.created = new Date();
  const HEADER_ROW = 5;
  const n = PRIZE_EXPORT_COLUMNS.length;
  const data: (string | number | Date)[][] = d.winners.map((w: any, i: number) => {
    const r: (string | number | Date)[] = prizeExportRow(w, i);
    r[ASSIGNED_COL] = excelISTDate(w.coupon_assigned_at);
    return r;
  });
  const ws = wb.addWorksheet(d.prize.prize_name.replace(/[[\]:*?/\\]/g, ' ').slice(0, 31) || 'Winners', { views: [{ state: 'frozen', ySplit: HEADER_ROW }] });
  ws.columns = PRIZE_EXPORT_COLUMNS.map((h, i) => ({
    width: Math.min(50, Math.max(6, data.reduce((m: number, r) => Math.max(m, exportCellLength(r[i])), h.length + 2) + 2)),
    ...(i === ASSIGNED_COL ? { style: { numFmt: EXCEL_DATETIME_FORMAT, alignment: { horizontal: 'left' as const } } } : {}),
  }));
  const title = (row: number, text: string, style: 'title' | 'sub' | 'note') => {
    ws.mergeCells(row, 1, row, n);
    const r = ws.getRow(row);
    const c = r.getCell(1);
    c.value = text;
    if (style === 'title') {
      c.font = { size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B1F3A' } };
      r.height = 26;
    } else if (style === 'sub') {
      c.font = { size: 12, bold: true, color: { argb: 'FF0B1F3A' } };
      r.height = 20;
    } else {
      c.font = { size: 10, color: { argb: 'FF475569' } };
      r.height = 18;
    }
    r.commit();
  };
  title(1, prizeExportTitle(d.prize.prize_name), 'title');
  title(2, `Winners: ${d.total}   ·   ${diamondSplit(d.diamonds) || '—'}`, 'sub');
  title(3, [`Exported: ${formatISTDateTime(new Date())}`, filterNote(opts.filters, opts.diamondName), opts.masked ? 'Mobile numbers hidden' : ''].filter(Boolean).join('   |   '), 'note');
  title(4, '', 'note');
  const h = ws.getRow(HEADER_ROW);
  PRIZE_EXPORT_COLUMNS.forEach((t, i) => {
    const c = h.getCell(i + 1);
    c.value = t;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1557B0' } };
  });
  h.height = 20;
  h.commit();
  ws.autoFilter = { from: { row: HEADER_ROW, column: 1 }, to: { row: HEADER_ROW, column: n } };
  for (const r of data) ws.addRow(r).commit();
  await ws.commit();
  await wb.commit();
}

// ─── PDF (A4 landscape, Noto Sans Devanagari) ────────────────────────────────────────────────────

const PAGE_W = 841.89;
const PAGE_H = 595.28;
const MX = 30;
const TOP = 22;
const FOOTER_Y = PAGE_H - 24;
const TABLE_BOTTOM = PAGE_H - 34;
const ROW_H = 17;
const HEAD_H = 20;
const FIRST_HEADER_H = 92;
const CONT_HEADER_H = 50;
const COLS: { w: number; align?: 'left' | 'right' | 'center' }[] = [
  { w: 24, align: 'right' }, { w: 122 }, { w: 66 }, { w: 82 }, { w: 68 }, { w: 108 }, { w: 48 }, { w: 98 }, { w: 108 }, { w: 58 },
];
const rowsOn = (headerH: number) => Math.floor((TABLE_BOTTOM - (TOP + headerH) - HEAD_H) / ROW_H);
export const PRIZE_FIRST_PAGE_ROWS = rowsOn(FIRST_HEADER_H);
export const PRIZE_CONT_PAGE_ROWS = rowsOn(CONT_HEADER_H);
export const prizePdfPageCount = (n: number) => (n <= PRIZE_FIRST_PAGE_ROWS ? 1 : 1 + Math.ceil((n - PRIZE_FIRST_PAGE_ROWS) / PRIZE_CONT_PAGE_ROWS));

export async function streamPrizePdf(out: NodeJS.WritableStream, d: PrizeWinnersData, opts: { masked: boolean; filters: PrizeFilters; diamondName?: string }) {
  const titleText = prizeExportTitle(d.prize.prize_name);
  const doc = new PDFDocument({ size: 'A4', layout: 'landscape', margin: 0, autoFirstPage: false, info: { Title: titleText, Author: 'B.J. Dhanlakshmi Mahaevents' } });
  const regular = findAsset('fonts/NotoSansDevanagariPDF-Regular.ttf');
  const bold = findAsset('fonts/NotoSansDevanagariPDF-Bold.ttf');
  let R = 'Helvetica', B = 'Helvetica-Bold';
  try {
    if (regular) { doc.registerFont('DL-Regular', regular); R = 'DL-Regular'; }
    if (bold) { doc.registerFont('DL-Bold', bold); B = 'DL-Bold'; }
  } catch (e) { console.warn('[prize PDF] font registration failed, using Helvetica:', e); }
  const logo = findAsset('logo2.png');
  doc.pipe(out as any);

  const exportedAt = formatISTDateTime(new Date());
  const totalPages = prizePdfPageCount(d.winners.length);
  let pageNo = 0;
  const fit = (text: string, width: number, font: string, size: number) => {
    const s = String(text ?? '').replace(/\s+/g, ' ').trim();
    doc.font(font).fontSize(size);
    if (!s || doc.widthOfString(s) <= width) return s;
    let lo = 0, hi = s.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (doc.widthOfString(s.slice(0, mid).trimEnd() + '…') <= width) lo = mid; else hi = mid - 1;
    }
    return s.slice(0, lo).trimEnd() + '…';
  };
  const line = (text: string, x: number, y: number, width: number, font: string, size: number, color: string, align: 'left' | 'right' | 'center' = 'left') => {
    doc.fillColor(color).font(font).fontSize(size).text(fit(text, width, font, size), x, y, { width, align, lineBreak: false });
  };
  const newPage = () => {
    doc.addPage();
    pageNo++;
    doc.moveTo(MX, FOOTER_Y - 6).lineTo(PAGE_W - MX, FOOTER_Y - 6).lineWidth(0.5).strokeColor('#CBD5E1').stroke();
    line(`Exported ${exportedAt}${opts.masked ? '  ·  Mobile numbers hidden' : ''}`, MX, FOOTER_Y, 360, R, 8, '#64748B');
    line('Dhanlakshmi Mahaevents', PAGE_W / 2 - 100, FOOTER_Y, 200, R, 8, '#64748B', 'center');
    line(`Page ${pageNo} of ${totalPages}`, PAGE_W - MX - 160, FOOTER_Y, 160, B, 8, '#0B1F3A', 'right');
  };
  const brand = (y: number, big: boolean) => {
    const size = big ? 44 : 30;
    if (logo) { try { doc.image(logo, MX, y, { width: size, height: size }); } catch { /* optional */ } }
    const x = MX + (logo ? size + 10 : 0);
    line(titleText, x, y + (big ? 4 : 1), PAGE_W - MX - x, B, big ? 18 : 13, '#0B1F3A');
    return x;
  };
  const head = (y: number) => {
    doc.rect(MX, y, PAGE_W - 2 * MX, HEAD_H).fill('#0B1F3A');
    let x = MX;
    COLS.forEach((c, i) => { line(PRIZE_EXPORT_COLUMNS[i], x + 4, y + 5, c.w - 8, B, 8.5, '#FFFFFF', c.align); x += c.w; });
    return y + HEAD_H;
  };
  const row = (values: (string | number)[], y: number, i: number) => {
    if (i % 2 === 1) doc.rect(MX, y, PAGE_W - 2 * MX, ROW_H).fill('#F1F5F9');
    let x = MX;
    COLS.forEach((c, k) => { line(String(values[k] ?? ''), x + 4, y + 3.5, c.w - 8, k === 1 ? B : R, 8.5, '#0F172A', c.align); x += c.w; });
    doc.moveTo(MX, y + ROW_H).lineTo(PAGE_W - MX, y + ROW_H).lineWidth(0.3).strokeColor('#E2E8F0').stroke();
  };

  const rows = d.winners;
  const note = filterNote(opts.filters, opts.diamondName);
  for (let start = 0, first = true; first || start < rows.length; first = false) {
    newPage();
    let y: number;
    if (first) {
      const x = brand(TOP, true);
      line(`Winners: ${d.total}`, x, TOP + 28, 200, B, 12, '#1557B0');
      line(`By Diamond: ${diamondSplit(d.diamonds) || '—'}`, MX, TOP + 56, PAGE_W - 2 * MX, B, 10, '#0F172A');
      if (note) line(note, MX, TOP + 72, PAGE_W - 2 * MX, R, 8.5, '#475569');
      y = TOP + FIRST_HEADER_H;
    } else {
      const x = brand(TOP, false);
      line(`${d.prize.prize_name} (continued)`, x, TOP + 18, PAGE_W - MX - x, R, 10, '#475569');
      y = TOP + CONT_HEADER_H;
    }
    y = head(y);
    const n = first ? PRIZE_FIRST_PAGE_ROWS : PRIZE_CONT_PAGE_ROWS;
    rows.slice(start, start + n).forEach((w: any, k: number) => { row(prizeExportRow(w, start + k), y, k); y += ROW_H; });
    start += n;
    await new Promise<void>((r) => setImmediate(r));
  }
  doc.end();
  await new Promise<void>((resolve, reject) => {
    (out as any).on?.('finish', resolve);
    (out as any).on?.('close', resolve);
    (out as any).on?.('error', reject);
    doc.on('error', reject);
  });
  return { pages: pageNo, expectedPages: totalPages };
}
