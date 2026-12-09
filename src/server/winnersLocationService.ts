/**
 * Admin Winners page — "Location-wise" tab: winners grouped by location, plus PDF / Excel exports.
 *
 * A winner belongs to the location of its draw-time snapshot (winners.location_id; an old winner
 * without a snapshot falls back to the shop's current location, marked "(current)"), exactly as in
 * the winners list, so the counts here match it. Filters are the winners list's (Diamond, level,
 * location, dates, search). Admin only (the routes use authenticateToken).
 *
 * Exports are streamed to the response:
 *  - Excel: ExcelJS streaming writer, rows committed as they are written;
 *  - PDF: PDFKit piped to the response. Every row is one line (cells end in "…" when too long), so
 *    the page count is known before drawing and "Page X of Y" needs no buffering. The event loop is
 *    released between chunks, so a large export never blocks other requests.
 * PDF text uses Noto Sans Devanagari (with Latin), so Marathi / Hindi names render correctly.
 */
import fs from 'fs';
import path from 'path';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import {
  DECLARED_AT,
  EXCEL_DATETIME_FORMAT,
  EXPORT_MAX_ROWS,
  HIERARCHY_COLUMNS,
  SELECT_COLUMNS,
  WinnersFilters,
  buildBase,
  excelISTDate,
  exportCellLength,
  mapRow,
} from './winnersQueryService';
import { formatISTDateTime, getTodayIST } from '../utils/timezone';
import { levelLabel } from '../utils/levelLabels';
import { diamondDisplayName } from '../utils/diamondName';
import { sortWinnersForDisplay } from '../utils/prizeDisplayOrder';

export const EVENT_TITLE = 'Dhanlakshmi Mahaevents — Lucky Draw Winners';

export interface LocationGroup {
  location_id: number;
  location_name: string;
  diamond_name: string;
  silver_names: string[];
  gold_names: string[];
  platinum_names: string[];
  total: number;
  prize_counts: { prize_name: string; count: number }[];
  last_declared_at: string;
  last_declared_ist: string;
  winners: any[];
}

const yieldLoop = () => new Promise<void>((r) => setImmediate(r));

const uniq = (xs: string[]) => [...new Set(xs.map((x) => String(x || '').trim()).filter(Boolean))];

/** All filtered winners, grouped by location (sorted by name); in each group by prize display order, then newest first. */
export async function loadLocationGroups(
  pool: any,
  filters: WinnersFilters,
  options: { maskMobiles: boolean }
): Promise<{ groups: LocationGroup[]; truncated: boolean }> {
  const withH = buildBase({ kind: 'admin' }, filters, { withFilters: true, withHierarchy: true });
  const [rows]: any = await pool.query(
    `SELECT ${SELECT_COLUMNS}${HIERARCHY_COLUMNS} ${withH.from}
      ORDER BY ${DECLARED_AT} DESC, w.id DESC LIMIT ?`,
    [...withH.params, EXPORT_MAX_ROWS + 1]
  );
  const truncated = rows.length > EXPORT_MAX_ROWS;
  const [locDiamonds]: any = await pool.query(
    `SELECT l.id, hz.name, hz.full_name FROM locations l LEFT JOIN hierarchy_users hz ON hz.id = l.zsm_id WHERE l.zsm_id IS NOT NULL`
  );
  const diamondOf = new Map<number, string>(
    locDiamonds.filter((d: any) => d.name || d.full_name).map((d: any) => [Number(d.id), diamondDisplayName(d.name, d.full_name)])
  );

  const byLoc = new Map<number, LocationGroup>();
  for (const raw of rows.slice(0, EXPORT_MAX_ROWS)) {
    const w = mapRow(raw, options.maskMobiles);
    const id = Number(w.location_id || 0);
    let g = byLoc.get(id);
    if (!g) {
      g = {
        location_id: id,
        location_name: String(w.location_name || '').trim() || 'No location',
        diamond_name: diamondOf.get(id) || '',
        silver_names: [], gold_names: [], platinum_names: [],
        total: 0, prize_counts: [], last_declared_at: '', last_declared_ist: '', winners: [],
      };
      byLoc.set(id, g);
    }
    g.winners.push(w);
  }
  const groups = [...byLoc.values()];
  for (const g of groups) {
    // display order inside a location: prize order (utils/prizeDisplayOrder.ts), then newest first
    g.winners = sortWinnersForDisplay(g.winners);
    g.total = g.winners.length;
    if (!g.diamond_name) g.diamond_name = uniq(g.winners.map((w) => w.diamond_name)).join(', ');
    g.silver_names = uniq(g.winners.map((w) => w.silver_name));
    g.gold_names = uniq(g.winners.map((w) => w.gold_name));
    g.platinum_names = uniq(g.winners.map((w) => w.platinum_name));
    const counts = new Map<string, number>();
    for (const w of g.winners) counts.set(w.prize_name, (counts.get(w.prize_name) || 0) + 1);
    g.prize_counts = [...counts.entries()]
      .map(([prize_name, count]) => ({ prize_name, count }))
      .sort((a, b) => b.count - a.count || a.prize_name.localeCompare(b.prize_name));
    const newest = g.winners.reduce((m: any, w: any) => (!m || String(w.declared_at) > String(m.declared_at) ? w : m), null);
    g.last_declared_at = newest?.declared_at || '';
    g.last_declared_ist = newest?.declared_at_ist || '';
  }
  groups.sort((a, b) => a.location_name.localeCompare(b.location_name, 'en', { sensitivity: 'base' }) || a.location_id - b.location_id);
  return { groups, truncated };
}

/** Overview for the tab: one row per location with winners (no winner rows). */
export async function locationOverview(pool: any, filters: WinnersFilters) {
  const { groups, truncated } = await loadLocationGroups(pool, filters, { maskMobiles: true });
  const locations = groups.map(({ winners, ...g }) => g);
  return { locations, total_winners: locations.reduce((a, g) => a + g.total, 0), truncated };
}

export const prizesSummary = (g: Pick<LocationGroup, 'prize_counts'>) =>
  g.prize_counts.map((p) => `${p.prize_name} ${p.count}`).join(' · ');

function filterNote(filters: WinnersFilters, extra: { diamondName?: string } = {}): string {
  return [
    extra.diamondName ? `Diamond: ${extra.diamondName}` : '',
    filters.drawLevel ? `Level: ${levelLabel(filters.drawLevel)}` : '',
    filters.dateFrom || filters.dateTo ? `Dates: ${filters.dateFrom || '…'} to ${filters.dateTo || '…'}` : '',
    typeof filters.search === 'string' && filters.search.trim() ? `Search: "${filters.search.trim().slice(0, 60)}"` : '',
  ].filter(Boolean).join('  ·  ');
}

const COLUMNS = ['#', 'Customer', 'Mobile', 'Loan No.', 'Coupon', 'Coupon Assigned (IST)', 'Prize', 'Level', 'Shop', 'Declared (IST)'];
/** Position (0-based) of "Coupon Assigned" in COLUMNS: text in the PDF, a real date cell in Excel. */
const ASSIGNED_COL = 5;
const rowValues = (w: any, i: number): (string | number)[] => [
  i + 1, w.customer_name || '', w.customer_mobile || '', w.loan_number || '', w.coupon_code || '',
  w.coupon_assigned_ist || '—', w.prize_name || '', levelLabel(w.draw_level), w.shop_name || '', w.declared_at_ist || '',
];
const excelRowValues = (w: any, i: number): (string | number | Date)[] => {
  const r: (string | number | Date)[] = rowValues(w, i);
  r[ASSIGNED_COL] = excelISTDate(w.coupon_assigned_at);
  return r;
};

const slug = (s: string) => s.normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'location';

export function exportFilename(kind: 'pdf' | 'xlsx', group: LocationGroup | null): string {
  return group ? `winners_${slug(group.location_name)}_${getTodayIST()}.${kind}` : `winners_all_locations_${getTodayIST()}.${kind}`;
}

/** Excel sheet names: no []:*?/\, max 31 characters, unique (case-insensitive), never empty. */
export function safeSheetName(name: string, used: Set<string>): string {
  const base = String(name || '').replace(/[\[\]:*?/\\]/g, ' ').replace(/^'+|'+$/g, '').replace(/\s+/g, ' ').trim().slice(0, 31) || 'Location';
  let out = base;
  for (let n = 2; used.has(out.toLowerCase()); n++) {
    const suffix = ` (${n})`;
    out = base.slice(0, 31 - suffix.length).trimEnd() + suffix;
  }
  used.add(out.toLowerCase());
  return out;
}

// ─── Excel ─────────────────────────────────────────────────────────────────────────────────────────

const NAVY = 'FF0B1F3A';
const BLUE = 'FF1557B0';

function colWidths(rows: (string | number | Date)[][], headers: string[], max = 60) {
  return headers.map((h, i) => Math.min(max, Math.max(8, rows.reduce((m, r) => Math.max(m, exportCellLength(r[i])), h.length + 3) + 2)));
}

function titleRow(ws: any, row: number, lastCol: number, text: string, style: 'title' | 'sub' | 'note') {
  ws.mergeCells(row, 1, row, lastCol);
  const r = ws.getRow(row);
  const c = r.getCell(1);
  c.value = text;
  if (style === 'title') {
    c.font = { size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
    r.height = 26;
  } else if (style === 'sub') {
    c.font = { size: 12, bold: true, color: { argb: NAVY } };
    r.height = 20;
  } else {
    c.font = { size: 10, color: { argb: 'FF475569' } };
    c.alignment = { wrapText: true, vertical: 'middle' };
    r.height = 30;
  }
  r.commit();
}

function headerRow(ws: any, row: number, headers: string[]) {
  const r = ws.getRow(row);
  headers.forEach((h, i) => {
    const c = r.getCell(i + 1);
    c.value = h;
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: BLUE } };
    c.alignment = { vertical: 'middle' };
  });
  r.height = 20;
  r.commit();
}

async function writeLocationSheet(wb: any, sheetName: string, g: LocationGroup, meta: { exportedAt: string; note: string; masked: boolean }) {
  const HEADER_ROW = 5;
  const data = g.winners.map(excelRowValues);
  const ws = wb.addWorksheet(sheetName, { views: [{ state: 'frozen', ySplit: HEADER_ROW }] });
  ws.columns = colWidths(data, COLUMNS).map((width, i) =>
    i === ASSIGNED_COL ? { width, style: { numFmt: EXCEL_DATETIME_FORMAT, alignment: { horizontal: 'left' as const } } } : { width });
  const n = COLUMNS.length;
  titleRow(ws, 1, n, EVENT_TITLE, 'title');
  titleRow(ws, 2, n, `Location: ${g.location_name}   ·   Diamond: ${g.diamond_name || '—'}`, 'sub');
  titleRow(ws, 3, n, [
    `Platinum: ${g.platinum_names.join(', ') || '—'}`,
    `Gold: ${g.gold_names.join(', ') || '—'}`,
    `Silver: ${g.silver_names.join(', ') || '—'}`,
  ].join('   ·   '), 'note');
  titleRow(ws, 4, n, [
    `Exported: ${meta.exportedAt}`,
    `Winners: ${g.total}`,
    prizesSummary(g),
    meta.note,
    meta.masked ? 'Mobile numbers hidden' : '',
  ].filter(Boolean).join('   |   '), 'note');
  headerRow(ws, HEADER_ROW, COLUMNS);
  ws.autoFilter = { from: { row: HEADER_ROW, column: 1 }, to: { row: HEADER_ROW, column: n } };
  for (let i = 0; i < data.length; i++) {
    ws.addRow(data[i]).commit();
    if (i % 500 === 499) await yieldLoop();
  }
  await ws.commit();
}

/** Streams the workbook to `out`: one location (one sheet) or all (Summary + one sheet per location). */
export async function streamLocationWorkbook(
  out: NodeJS.WritableStream,
  groups: LocationGroup[],
  opts: { single: boolean; filters: WinnersFilters; masked: boolean; diamondName?: string }
) {
  const wb = new ExcelJS.stream.xlsx.WorkbookWriter({ stream: out as any, useStyles: true, useSharedStrings: false });
  wb.creator = 'B.J. Dhanlakshmi Mahaevents';
  wb.created = new Date();
  const exportedAt = formatISTDateTime(new Date());
  const note = filterNote(opts.filters, { diamondName: opts.diamondName });
  const used = new Set<string>();

  if (!opts.single) {
    // Summary: one row per location, a column per prize
    const prizes = [...new Set(groups.flatMap((g) => g.prize_counts.map((p) => p.prize_name)))].sort();
    const headers = ['Location', 'Diamond', 'Platinum', 'Gold', 'Silver', 'Total winners', ...prizes, 'Last declared (IST)'];
    const rows = groups.map((g) => [
      g.location_name, g.diamond_name, g.platinum_names.join(', '), g.gold_names.join(', '), g.silver_names.join(', '), g.total,
      ...prizes.map((p) => g.prize_counts.find((c) => c.prize_name === p)?.count || 0), g.last_declared_ist,
    ]);
    const totals = ['TOTAL', '', '', '', '', groups.reduce((a, g) => a + g.total, 0),
      ...prizes.map((p) => groups.reduce((a, g) => a + (g.prize_counts.find((c) => c.prize_name === p)?.count || 0), 0)), ''];
    const HEADER_ROW = 4;
    const ws = wb.addWorksheet(safeSheetName('Summary', used), { views: [{ state: 'frozen', ySplit: HEADER_ROW, xSplit: 1 }] });
    ws.columns = colWidths(rows, headers, 45).map((width) => ({ width }));
    titleRow(ws, 1, headers.length, EVENT_TITLE, 'title');
    titleRow(ws, 2, headers.length, `All locations — ${groups.length} locations, ${totals[5]} winners`, 'sub');
    titleRow(ws, 3, headers.length, [`Exported: ${exportedAt}`, note, opts.masked ? 'Mobile numbers hidden' : ''].filter(Boolean).join('   |   '), 'note');
    headerRow(ws, HEADER_ROW, headers);
    ws.autoFilter = { from: { row: HEADER_ROW, column: 1 }, to: { row: HEADER_ROW, column: headers.length } };
    for (const r of rows) ws.addRow(r).commit();
    const t = ws.addRow(totals);
    t.font = { bold: true };
    t.commit();
    await ws.commit();
  }
  for (const g of groups) {
    await writeLocationSheet(wb, safeSheetName(g.location_name, used), g, { exportedAt, note, masked: opts.masked });
    await yieldLoop();
  }
  await wb.commit();
}

// ─── PDF ───────────────────────────────────────────────────────────────────────────────────────────

const PAGE_W = 841.89;
const PAGE_H = 595.28;
const MX = 30;
const TOP = 22;
const FOOTER_Y = PAGE_H - 24;
const TABLE_BOTTOM = PAGE_H - 34;
const ROW_H = 17;
const HEAD_H = 20;
const FIRST_HEADER_H = 118; // logo + title + location block + prize line
const CONT_HEADER_H = 58; // logo + title + "Location (continued)"
const COVER_HEADER_H = 134;

/** Winner table columns (A4 landscape usable width 782 pt). */
const PDF_COLS: { title: string; w: number; align?: 'left' | 'right' | 'center' }[] = [
  { title: '#', w: 24, align: 'right' },
  { title: 'Customer', w: 124 },
  { title: 'Mobile', w: 64 },
  { title: 'Loan No.', w: 76 },
  { title: 'Coupon', w: 64 },
  { title: 'Coupon Assigned', w: 104 },
  { title: 'Prize', w: 82 },
  { title: 'Level', w: 46 },
  { title: 'Shop', w: 94 },
  { title: 'Declared (IST)', w: 104 },
];
const SUMMARY_COLS: { title: string; w: number; align?: 'left' | 'right' | 'center' }[] = [
  { title: 'Location', w: 130 },
  { title: 'Diamond', w: 120 },
  { title: 'Silver', w: 150 },
  { title: 'Winners', w: 50, align: 'right' },
  { title: 'Prizes', w: 224 },
  { title: 'Last declared', w: 108 },
];

const rowsOn = (headerH: number) => Math.floor((TABLE_BOTTOM - (TOP + headerH) - HEAD_H) / ROW_H);
export const FIRST_PAGE_ROWS = rowsOn(FIRST_HEADER_H);
export const CONT_PAGE_ROWS = rowsOn(CONT_HEADER_H);
export const COVER_PAGE_ROWS = rowsOn(COVER_HEADER_H);

export const locationPageCount = (n: number) => (n <= FIRST_PAGE_ROWS ? 1 : 1 + Math.ceil((n - FIRST_PAGE_ROWS) / CONT_PAGE_ROWS));
export const coverPageCount = (n: number) => (n <= COVER_PAGE_ROWS ? 1 : 1 + Math.ceil((n - COVER_PAGE_ROWS) / CONT_PAGE_ROWS));

export function findAsset(rel: string): string | null {
  // __dirname exists in the bundled server (CJS), not when run as ESM (tsx)
  const here = typeof __dirname !== 'undefined' ? __dirname : process.cwd();
  const roots = [process.cwd(), path.join(process.cwd(), 'dist'), path.join(process.cwd(), 'public'), here, path.join(here, '..'), path.join(here, '../..')];
  for (const r of roots) {
    for (const p of [path.join(r, rel), path.join(r, 'public', rel), path.join(r, 'dist', rel)]) {
      try { if (fs.existsSync(p)) return p; } catch { /* ignore */ }
    }
  }
  return null;
}

/** Streams the PDF to `out`. */
export async function streamLocationPdf(
  out: NodeJS.WritableStream,
  groups: LocationGroup[],
  opts: { single: boolean; filters: WinnersFilters; masked: boolean; diamondName?: string }
) {
  const doc = new PDFDocument({
    size: 'A4', layout: 'landscape', margin: 0, autoFirstPage: false,
    info: { Title: EVENT_TITLE, Author: 'B.J. Dhanlakshmi Mahaevents' },
  });
  const regular = findAsset('fonts/NotoSansDevanagariPDF-Regular.ttf');
  const bold = findAsset('fonts/NotoSansDevanagariPDF-Bold.ttf');
  let R = 'Helvetica', B = 'Helvetica-Bold';
  try {
    if (regular) { doc.registerFont('DL-Regular', regular); R = 'DL-Regular'; }
    if (bold) { doc.registerFont('DL-Bold', bold); B = 'DL-Bold'; }
  } catch (e) { console.warn('[winners PDF] font registration failed, using Helvetica:', e); }
  if (!regular || !bold) console.warn('[winners PDF] Noto Sans Devanagari PDF fonts not found; non-Latin names may not render');
  const logo = findAsset('logo2.png');
  doc.pipe(out as any);

  const exportedAt = formatISTDateTime(new Date());
  const note = filterNote(opts.filters, { diamondName: opts.diamondName });
  const totalPages = (opts.single ? 0 : coverPageCount(groups.length)) + groups.reduce((a, g) => a + locationPageCount(g.total), 0);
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
    // footer
    doc.moveTo(MX, FOOTER_Y - 6).lineTo(PAGE_W - MX, FOOTER_Y - 6).lineWidth(0.5).strokeColor('#CBD5E1').stroke();
    line(`Exported ${exportedAt}${opts.masked ? '  ·  Mobile numbers hidden' : ''}`, MX, FOOTER_Y, 360, R, 8, '#64748B');
    line('Dhanlakshmi Mahaevents', PAGE_W / 2 - 100, FOOTER_Y, 200, R, 8, '#64748B', 'center');
    line(`Page ${pageNo} of ${totalPages}`, PAGE_W - MX - 160, FOOTER_Y, 160, B, 8, '#0B1F3A', 'right');
  };
  const brand = (y: number, big: boolean) => {
    const size = big ? 44 : 30;
    if (logo) { try { doc.image(logo, MX, y, { width: size, height: size }); } catch { /* ignore */ } }
    const x = MX + (logo ? size + 10 : 0);
    line(EVENT_TITLE, x, y + (big ? 4 : 1), PAGE_W - MX - x, B, big ? 18 : 13, '#0B1F3A');
    return x;
  };
  const tableHead = (cols: typeof PDF_COLS, y: number) => {
    doc.rect(MX, y, PAGE_W - 2 * MX, HEAD_H).fill('#0B1F3A');
    let x = MX;
    for (const c of cols) { line(c.title, x + 4, y + 5, c.w - 8, B, 8.5, '#FFFFFF', c.align); x += c.w; }
    return y + HEAD_H;
  };
  const tableRow = (cols: typeof PDF_COLS, values: (string | number)[], y: number, i: number, boldCol = -1) => {
    if (i % 2 === 1) doc.rect(MX, y, PAGE_W - 2 * MX, ROW_H).fill('#F1F5F9');
    let x = MX;
    cols.forEach((c, k) => { line(String(values[k] ?? ''), x + 4, y + 3.5, c.w - 8, k === boldCol ? B : R, 8.5, '#0F172A', c.align); x += c.w; });
    doc.moveTo(MX, y + ROW_H).lineTo(PAGE_W - MX, y + ROW_H).lineWidth(0.3).strokeColor('#E2E8F0').stroke();
  };

  // Cover / summary (all locations)
  if (!opts.single) {
    const total = groups.reduce((a, g) => a + g.total, 0);
    for (let start = 0, first = true; first || start < groups.length; first = false) {
      newPage();
      let y: number;
      if (first) {
        const x = brand(TOP + 6, true);
        line('All locations — summary', x, TOP + 30, 500, B, 13, '#1557B0');
        line(`${groups.length} locations  ·  ${total} winners`, MX, TOP + 70, 500, B, 12, '#0F172A');
        line(note || 'All winners', MX, TOP + 90, PAGE_W - 2 * MX, R, 9.5, '#475569');
        line('Each location starts on a new page.', MX, TOP + 106, 400, R, 9, '#64748B');
        y = TOP + COVER_HEADER_H;
      } else {
        const x = brand(TOP, false);
        line('All locations — summary (continued)', x, TOP + 18, 500, R, 10, '#475569');
        y = TOP + CONT_HEADER_H;
      }
      y = tableHead(SUMMARY_COLS, y);
      const n = first ? COVER_PAGE_ROWS : CONT_PAGE_ROWS;
      groups.slice(start, start + n).forEach((g, i) => {
        tableRow(SUMMARY_COLS, [g.location_name, g.diamond_name || '—', g.silver_names.join(', ') || '—', g.total, prizesSummary(g), g.last_declared_ist], y, i, 0);
        y += ROW_H;
      });
      start += n;
      await yieldLoop();
    }
  }

  // One section per location, each on a new page
  for (const g of groups) {
    const rows = g.winners;
    for (let start = 0, first = true; first || start < rows.length; first = false) {
      newPage();
      let y: number;
      if (first) {
        const x = brand(TOP, false);
        line(`Location: ${g.location_name}`, x, TOP + 19, PAGE_W - MX - x, B, 12, '#1557B0');
        let iy = TOP + 42;
        const half = (PAGE_W - 2 * MX) / 2 - 10;
        const kv = (k: string, v: string, x0: number, w: number) => {
          line(`${k}:`, x0, iy, 56, R, 9, '#64748B');
          line(v || '—', x0 + 56, iy, w - 56, B, 9, '#0F172A');
        };
        kv('Diamond', g.diamond_name, MX, half); kv('Platinum', g.platinum_names.join(', '), MX + half + 20, half); iy += 14;
        kv('Gold', g.gold_names.join(', '), MX, half); kv('Silver', g.silver_names.join(', '), MX + half + 20, half); iy += 18;
        line(`Winners: ${g.total}   ·   ${prizesSummary(g)}`, MX, iy, PAGE_W - 2 * MX, B, 9.5, '#0B1F3A'); iy += 14;
        if (note) line(note, MX, iy, PAGE_W - 2 * MX, R, 8.5, '#475569');
        y = TOP + FIRST_HEADER_H;
      } else {
        const x = brand(TOP, false);
        line(`Location: ${g.location_name} (continued)`, x, TOP + 18, PAGE_W - MX - x, R, 10, '#475569');
        y = TOP + CONT_HEADER_H;
      }
      y = tableHead(PDF_COLS, y);
      const n = first ? FIRST_PAGE_ROWS : CONT_PAGE_ROWS;
      rows.slice(start, start + n).forEach((w: any, k: number) => {
        tableRow(PDF_COLS, rowValues(w, start + k), y, k, 1);
        y += ROW_H;
      });
      start += n;
      await yieldLoop();
    }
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

/**
 * One winner's details as a one-page A4 PDF (admin Winners drawer: "Export this winner (PDF)").
 * Full mobile number (admin only). Same fonts and logo as the location PDFs.
 */
export async function streamWinnerPdf(out: NodeJS.WritableStream, w: any) {
  const doc = new PDFDocument({ size: 'A4', margin: 0, info: { Title: `Winner — ${w.customer_name || ''}`, Author: 'B.J. Dhanlakshmi Mahaevents' } });
  const regular = findAsset('fonts/NotoSansDevanagariPDF-Regular.ttf');
  const bold = findAsset('fonts/NotoSansDevanagariPDF-Bold.ttf');
  let R = 'Helvetica', B = 'Helvetica-Bold';
  try {
    if (regular) { doc.registerFont('DL-Regular', regular); R = 'DL-Regular'; }
    if (bold) { doc.registerFont('DL-Bold', bold); B = 'DL-Bold'; }
  } catch (e) { console.warn('[winner PDF] font registration failed, using Helvetica:', e); }
  const logo = findAsset('logo2.png');
  doc.pipe(out as any);

  const W = doc.page.width, M = 48, CW = W - M * 2;
  doc.rect(0, 0, W, 110).fill('#0B1F3A');
  if (logo) { try { doc.image(logo, M, 24, { height: 62 }); } catch { /* logo optional */ } }
  doc.fillColor('#F5D77F').font(B).fontSize(11).text(EVENT_TITLE.toUpperCase(), M + 80, 34, { width: CW - 80, characterSpacing: 1 });
  doc.fillColor('#FFFFFF').font(B).fontSize(22).text('Winner details', M + 80, 54, { width: CW - 80 });

  let y = 140;
  doc.fillColor('#0B1F3A').font(B).fontSize(24).text(String(w.customer_name || '—'), M, y, { width: CW });
  y = doc.y + 4;
  doc.fillColor('#555555').font(R).fontSize(12).text(`Mobile: ${w.customer_mobile || '—'}`, M, y, { width: CW });
  y = doc.y + 6;
  const pill = `${levelLabel(w.draw_level)} · ${w.prize_name || ''}`;
  doc.font(B).fontSize(11);
  const pw = Math.min(CW, doc.widthOfString(pill) + 24);
  doc.roundedRect(M, y, pw, 22, 11).fill('#FBF1D6');
  doc.fillColor('#7A5A12').font(B).fontSize(11).text(pill, M + 12, y + 5, { width: pw - 24, lineBreak: false, ellipsis: true });
  y += 40;

  const row = (label: string, value: string) => {
    doc.moveTo(M, y).lineTo(M + CW, y).lineWidth(0.5).strokeColor('#E5E7EB').stroke();
    y += 9;
    doc.fillColor('#6B7280').font(R).fontSize(10).text(label.toUpperCase(), M, y, { width: 150, characterSpacing: 0.5 });
    doc.fillColor('#111827').font(B).fontSize(12).text(value || '—', M + 160, y - 1, { width: CW - 160 });
    y = Math.max(doc.y, y + 14) + 9;
  };
  row('Loan No.', String(w.loan_number || ''));
  row('Coupon', String(w.coupon_code || ''));
  row('Coupon assigned', String(w.coupon_assigned_ist || ''));
  row('Prize', String(w.prize_name || ''));
  row('Draw level', levelLabel(w.draw_level));
  row('Location', String(w.location_name || ''));
  row('Shop', String(w.shop_name || ''));
  row(levelLabel('BSM'), String(w.silver_name || ''));
  row(levelLabel('ASM'), String(w.gold_name || ''));
  row(levelLabel('RSM'), String(w.platinum_name || ''));
  row(levelLabel('ZSM'), String(w.diamond_name || ''));
  row('Batch ID', String(w.batch_id || ''));
  row('Declared', String(w.declared_at_ist || ''));
  doc.moveTo(M, y).lineTo(M + CW, y).lineWidth(0.5).strokeColor('#E5E7EB').stroke();

  doc.fillColor('#9CA3AF').font(R).fontSize(9).text(`Exported ${formatISTDateTime(new Date())} IST · Confidential: contains the winner's full mobile number`, M, doc.page.height - 40, { width: CW, align: 'center', lineBreak: false });
  doc.end();
  await new Promise<void>((resolve, reject) => { out.on('finish', () => resolve()); out.on('close', () => resolve()); doc.on('error', reject); });
}
