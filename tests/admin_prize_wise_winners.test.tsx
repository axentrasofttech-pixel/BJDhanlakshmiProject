/**
 * Admin Winners — "Prize-wise" tab + winner SMS + per-prize PDF / Excel.
 * A. Shared SMS helpers: template fill ({name} {prize} {location} {loan_no}), mobile normalisation.
 * B. Config gate: sending only with WINNER_NOTIFICATIONS_ENABLED=true AND NOTIFICATIONS_DISABLED not
 *    true AND the template + DLT id set; the wording comes from env only.
 * C. UI (SSR): prize list columns, SMS buttons disabled + tooltip when off, badges, resend confirm,
 *    bulk modal recipients (not-yet-sent by default), job progress / summary + Retry failed.
 * D. Routes: every Prize-wise route is admin-only (no token -> 401, non-admin token -> 403); SMS routes
 *    answer 403 "switched off" when the flags are off, without touching the gateway.
 * E. dhanlakshmi_local_test (skipped without it), gateway MOCKED (no real SMS can leave: provider
 *    replaced, auth key blank, endpoint pointed at 127.0.0.1:9): per-prize counts = winners list;
 *    single send logs SENT and blocks an accidental duplicate; concurrent sends lock per winner;
 *    stale lock recovery; bulk skips already-sent, reports sent / failed / skipped, rate-limited,
 *    Retry failed; PDF (pages, Devanagari font) and Excel open. Rows it writes are removed after.
 *
 * Run: npx tsx tests/admin_prize_wise_winners.test.tsx
 */
import 'dotenv/config';
import { Writable } from 'stream';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import jwt from 'jsonwebtoken';
import ExcelJS from 'exceljs';
import '../src/i18n';

// never reach a real gateway from this test, whatever .env says
process.env.MSGCLUB_AUTH_KEY = '';
process.env.MSGCLUB_ENDPOINT = 'http://127.0.0.1:9/blocked';
process.env.WINNER_PRIZE_COLLECTION_DATE = '25/12/2026';
process.env.WINNER_SMS_CONTACT_NUMBER = '9876543210';
process.env.WINNER_SMS_TEMPLATE_ID = '1177179750642076885';
process.env.WINNER_SMS_RATE_PER_SEC = '20';

import { checkWinnerSms, normalizeIndianMobile, renderWinnerSms, smsPartCount } from '../src/utils/winnerSms';
const SETTINGS = { collection_date: '25/12/2026', contact_number: '9876543210' };
import {
  winnerSmsConfig, setWinnerSmsProvider, setWinnerSmsClock, setWinnerSmsEligibility, sendWinnerSms, startSmsJob, getSmsJob, smsStatusFor, _resetSmsJobsForTests, NOT_ELIGIBLE,
} from '../src/server/winnerSmsService';
import { JobPanel, PrizeTable, PrizeWinnersTable, SmsBadge, SmsModal, smsSentLabel } from '../src/components/winners/PrizeWiseWinners';

let passed = 0;
let failed = 0;
function check(cond: boolean, name: string, detail = '') {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
const flags = (enabled: string, disabled: string) => {
  process.env.WINNER_NOTIFICATIONS_ENABLED = enabled;
  process.env.NOTIFICATIONS_DISABLED = disabled;
};

const calls: { mobile: string; message: string; templateId: string }[] = [];
let failMobiles = new Set<string>();
let providerDelay = 0;
setWinnerSmsProvider(async (p) => {
  calls.push(p);
  if (providerDelay) await new Promise((r) => setTimeout(r, providerDelay));
  return failMobiles.has(p.mobile) ? { success: false, responseCode: '3002', error: 'Mock gateway failure' } : { success: true, responseCode: '3001', requestId: `REQ${calls.length}` };
});

function partA() {
  console.log('A. SMS helpers');
  const w = { customer_name: '  Ramesh  Patil ', coupon_code: 'DMH0FHW9K', prize_name: 'Dinner Set', loan_number: 'BR123', customer_mobile: '9822012345', shop_name: 'BIG BOSS' };
  const text = renderWinnerSms(w, SETTINGS);
  check(text.startsWith('अभिनंदन Ramesh Patil! ') && text.includes('कूपन क्रमांक DMH0FHW9K द्वारे Dinner Set हे बक्षीस') && text.includes('* कर्ज क्रमांक: BR123 *') && text.includes('* डीलरचे नाव: BIG BOSS महत्त्वाची सूचना') && text.endsWith('धनलक्ष्मी महा इव्हेंट्स – Dhanlakshmi Mahaevents'), 'Dhan-BJ-Winners template filled', text);
  check(normalizeIndianMobile('+91 98220 12345') === '9822012345' && normalizeIndianMobile('09822012345') === '9822012345', 'mobile normalised');
  check(normalizeIndianMobile('12345') === '' && normalizeIndianMobile('5822012345') === '' && normalizeIndianMobile('98XXXXXX45') === '', 'invalid / masked mobile rejected');
}

function partB() {
  console.log('B. config gate');
  flags('false', 'false');
  check(!winnerSmsConfig().enabled && winnerSmsConfig().reason === 'SWITCHED_OFF', 'WINNER_NOTIFICATIONS_ENABLED=false -> off');
  flags('true', 'true');
  check(!winnerSmsConfig().enabled && winnerSmsConfig().reason === 'SWITCHED_OFF', 'NOTIFICATIONS_DISABLED=true -> off');
  flags('', '');
  check(!winnerSmsConfig().enabled, 'flags missing -> off');
  flags('true', 'false');
  check(winnerSmsConfig().enabled && winnerSmsConfig().template.startsWith('अभिनंदन {#alp#}!') && winnerSmsConfig().template_id === '1177179750642076885', 'both flags OK -> on, DLT template, id from env');
  const keep = process.env.WINNER_SMS_CONTACT_NUMBER;
  process.env.WINNER_SMS_CONTACT_NUMBER = '';
  check(winnerSmsConfig().enabled, 'fallback contact number is optional');
  process.env.WINNER_SMS_CONTACT_NUMBER = keep;
  const keepDate = process.env.WINNER_PRIZE_COLLECTION_DATE;
  process.env.WINNER_PRIZE_COLLECTION_DATE = '';
  check(!winnerSmsConfig().enabled && winnerSmsConfig().reason === 'NOT_CONFIGURED', 'collection date missing -> not configured');
  process.env.WINNER_PRIZE_COLLECTION_DATE = keepDate;
  check(winnerSmsConfig().rate_per_sec === 20, 'rate from env');
}

const ROW: any = {
  id: 715, batch_id: 'B1', customer_name: 'Akash Chandanshive', customer_mobile: '9921221009', loan_number: 'BR193056732', coupon_code: 'DMH0FHW9K',
  prize_id: 3, prize_name: 'Dinner Set', draw_level: 'BSM', location_name: 'Pandharpur 1', shop_id: 9, shop_name: 'BIG BOSS', declared_at_ist: '03 Dec 2026, 06:55 pm',
  silver_name: 'Silver12 — Nikhil Kasar', gold_name: 'Gold4 — Mahadev Bharate', platinum_name: 'Platinum6 — Pravin Patil', diamond_name: 'Diamond — Sandip Karale',
  sms_status: 'NOT_SENT', sms_sent_at: '', sms_error: '',
};
const SENT_ROW: any = { ...ROW, id: 716, customer_name: 'Sunita Pawar', sms_status: 'SENT', sms_sent_at: '2026-12-07T10:12:00.000Z' };
const CFG: any = { enabled: true, reason: '', template: '', template_name: 'Dhan-BJ-Winners', template_id: '1177179750642076885', sender_id: 'DLMEVB', problems: [], rate_per_sec: 5, ...SETTINGS, quiet_now: false };

function partC() {
  console.log('C. UI');
  const list = renderToStaticMarkup(<PrizeTable prizes={[{ prize_id: 3, prize_name: 'Dinner Set', levels: ['BSM', 'ASM'], total: 45, sms_sent: 12, diamonds: [{ zsm_id: 1, name: 'Diamond', full_name: 'Sandip Karale', count: 30 }, { zsm_id: 2, name: 'Diamond1', full_name: '', count: 15 }] }]} onOpen={() => {}} />);
  const heads = [...list.matchAll(/<th[^>]*>(.*?)<\/th>/g)].map((m) => m[1].replace(/<[^>]+>/g, ''));
  check(heads.slice(0, 5).join('|') === 'Prize|Level(s)|Winners|Diamond split|SMS sent', 'prize list columns', heads.join('|'));
  check(/Diamond 30 · Diamond1 15/.test(list) && /12 \/ 45/.test(list) && /See winners/.test(list), 'Diamond split, "12 / 45", See winners');
  check(/table-fixed/.test(list) && /overflow-x-hidden/.test(list) && /data-testid="prize-cards"/.test(list), 'fixed table (no sideways scroll) + phone cards');

  const off = renderToStaticMarkup(<PrizeWinnersTable rows={[ROW]} smsDisabled smsTitle="SMS sending is switched off on this server" onOpen={() => {}} onSend={() => {}} />);
  const btns = [...off.matchAll(/<button[^>]*data-testid="winner-send-sms"[^>]*>/g)].map((m) => m[0]);
  check(btns.length === 2 && btns.every((b) => / disabled=""/.test(b)), 'flags off: every Send SMS button disabled (table + card)');
  check((off.match(/title="SMS sending is switched off on this server"/g) || []).length === 2, 'flags off: tooltip "SMS sending is switched off on this server"');
  const on = renderToStaticMarkup(<PrizeWinnersTable rows={[ROW]} smsDisabled={false} onOpen={() => {}} onSend={() => {}} />);
  check(!/data-testid="winner-send-sms"[^>]* disabled=""/.test(on) && !/disabled=""[^>]*data-testid="winner-send-sms"/.test(on), 'flags on: Send SMS enabled');
  const th = [...on.matchAll(/<th[^>]*>(.*?)<\/th>/g)].length;
  check(th === 8 && (on.match(/<col /g) || []).length === 8 && !/Coupon Assigned/.test(on) && /9921221009/.test(on) && /BR193056732/.test(on) && /DMH0FHW9K/.test(on), '8 columns (without Coupon Assigned), full mobile, loan + coupon');

  check(smsSentLabel('2026-12-07T10:12:00.000Z') === '07-12 15:42', 'Sent dd-mm hh:mm in IST', smsSentLabel('2026-12-07T10:12:00.000Z'));
  check(/Sent 07-12 15:42/.test(renderToStaticMarkup(<SmsBadge status="SENT" sentAt={SENT_ROW.sms_sent_at} />)) && /Not sent/.test(renderToStaticMarkup(<SmsBadge status="NOT_SENT" />)) && /Failed/.test(renderToStaticMarkup(<SmsBadge status="FAILED" error="x" />)), 'badges: Not sent / Sent dd-mm hh:mm / Failed');

  const noop = async () => {};
  const one = renderToStaticMarkup(<SmsModal state={{ kind: 'one', winner: ROW }} cfg={CFG} winners={[ROW, SENT_ROW]} prizeName="Dinner Set" authFetch={fetch} onClose={() => {}} onSendOne={noop} onSendAll={noop} />);
  const exact = renderWinnerSms(ROW, SETTINGS);
  check(one.includes(`data-testid="sms-preview">${exact}</div>`) && /data-testid="sms-recipients"[^>]*>1</.test(one), 'single: exact preview + 1 recipient');
  check(new RegExp(`data-parts="${smsPartCount(exact)}"`).test(one) && new RegExp(`${exact.length} characters · ${smsPartCount(exact)} SMS part`).test(one), `preview shows ${exact.length} chars / ${smsPartCount(exact)} parts`);
  const quiet = renderToStaticMarkup(<SmsModal state={{ kind: 'one', winner: ROW }} cfg={{ ...CFG, quiet_now: true }} winners={[ROW]} prizeName="Dinner Set" authFetch={fetch} onClose={() => {}} onSendOne={noop} onSendAll={noop} />);
  check(/data-testid="sms-contact"[^>]*data-source="fallback"/.test(one) && /data-testid="sms-contact-number"[^>]*>9876543210</.test(one), 'no shop number: preview shows the fallback contact');
  const shopRow = { ...ROW, shop_contact: '99700 11223' };
  const withShop = renderToStaticMarkup(<SmsModal state={{ kind: 'one', winner: shopRow }} cfg={CFG} winners={[shopRow]} prizeName="Dinner Set" authFetch={fetch} onClose={() => {}} onSendOne={noop} onSendAll={noop} />);
  check(/data-source="shop"/.test(withShop) && /data-testid="sms-contact-number"[^>]*>9970011223</.test(withShop) && /Dealer&#x27;s number: BIG BOSS|Dealer's number: BIG BOSS/.test(withShop) && withShop.includes('डीलर संपर्क: 9970011223 '), "shop number: preview shows the dealer's number in the text and the contact row");
  check(/data-testid="sms-template-line"[^>]*>DLT template 1177179750642076885 · Dhan-BJ-Winners · Sender DLMEVB</.test(one), 'preview shows template id, name and sender');
  check(/data-testid="sms-problems" data-count="0"/.test(one) && /No problems/.test(one), 'no problem: preview says the message matches the template');
  const noDate = renderToStaticMarkup(<SmsModal state={{ kind: 'one', winner: { ...ROW, customer_name: 'Shrimant Rajendrasinh Vishwasrao Bhosale Deshmukh' } }} cfg={{ ...CFG, collection_date: '', contact_number: '', enabled: false, reason: 'NOT_CONFIGURED', problems: ['WINNER_PRIZE_COLLECTION_DATE is not set (prize collection date, e.g. 25 December 2026).'] }} winners={[ROW]} prizeName="Dinner Set" authFetch={fetch} onClose={() => {}} onSendOne={noop} onSendAll={noop} />);
  check(/data-testid="sms-problems" data-count="3"/.test(noDate) && /WINNER_PRIZE_COLLECTION_DATE is not set/.test(noDate) && /No dealer contact number/.test(noDate) && /Customer name is too long \(\d+ characters, DLT limit 30\)/.test(noDate), 'problems shown: missing date, missing dealer number, too long', (noDate.match(/data-testid="sms-problems"[\s\S]{0,600}/) || [''])[0]);
  check(/data-testid="sms-quiet-note"/.test(quiet) && /Schedule for 9 AM/.test(quiet), 'quiet hours: note + "Schedule for 9 AM" button');
  check(/Scheduled 9 AM/.test(renderToStaticMarkup(<SmsBadge status="SCHEDULED" />)), 'badge: Scheduled 9 AM');
  check(/Send test SMS/.test(one) && /data-testid="sms-test-mobile"/.test(one) && /Cancel/.test(one), 'test SMS option + Cancel / Send');
  const resend = renderToStaticMarkup(<SmsModal state={{ kind: 'one', winner: SENT_ROW }} cfg={CFG} winners={[ROW, SENT_ROW]} prizeName="Dinner Set" authFetch={fetch} onClose={() => {}} onSendOne={noop} onSendAll={noop} />);
  check(/data-testid="sms-resend-warning"/.test(resend) && /<button[^>]*disabled=""[^>]*data-testid="sms-send"/.test(resend), 'already sent: extra confirm required (Send disabled until ticked)');
  const all = renderToStaticMarkup(<SmsModal state={{ kind: 'all' }} cfg={CFG} winners={[SENT_ROW, ROW]} prizeName="Dinner Set" authFetch={fetch} onClose={() => {}} onSendOne={noop} onSendAll={noop} />);
  check(/data-testid="sms-recipients"[^>]*>1</.test(all) && /Include winners already sent \(1\)/.test(all) && /Filled for Akash Chandanshive/.test(all), 'bulk: not-yet-sent only by default, preview for the first of them');

  const running = renderToStaticMarkup(<JobPanel job={{ id: 'j', prize_id: 3, status: 'RUNNING', stop_reason: '', total: 45, done: 23, sent: 22, failed: 1, skipped: 0, failed_winner_ids: [1] }} canRetry onRetry={() => {}} onDismiss={() => {}} />);
  check(/Sending 23 \/ 45…/.test(running) && !/Retry failed/.test(running), 'progress "Sending 23 / 45…"');
  const done = renderToStaticMarkup(<JobPanel job={{ id: 'j', prize_id: 3, status: 'DONE', stop_reason: '', total: 45, done: 45, sent: 40, failed: 2, skipped: 3, failed_winner_ids: [1, 2] }} canRetry onRetry={() => {}} onDismiss={() => {}} />);
  check(/Finished: 40 sent · 2 failed · 3 skipped/.test(done) && /Retry failed \(2\)/.test(done), 'summary sent / failed / skipped + Retry failed');
  const sched = renderToStaticMarkup(<JobPanel job={{ id: 'j', prize_id: 3, status: 'SCHEDULED', stop_reason: '', total: 45, done: 0, sent: 0, failed: 0, skipped: 0, failed_winner_ids: [] }} canRetry onRetry={() => {}} onDismiss={() => {}} />);
  check(/Scheduled for 9 AM · 0 \/ 45/.test(sched), 'job panel: "Scheduled for 9 AM"');
}

/** Minimal Express-like recorder: run a route's handlers with fake req / res. */
function recorder() {
  const routes: { method: string; path: string; handlers: any[] }[] = [];
  const app: any = {};
  for (const m of ['get', 'post', 'put', 'delete']) app[m] = (p: string, ...h: any[]) => routes.push({ method: m.toUpperCase(), path: p, handlers: h });
  return { app, routes };
}
async function run(handlers: any[], req: any) {
  const res: any = { statusCode: 200, body: undefined, headers: {}, headersSent: false };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (b: any) => { res.body = b; res.headersSent = true; return res; };
  res.setHeader = (k: string, v: string) => { res.headers[k] = v; };
  for (const h of handlers) {
    let nextCalled = false;
    await h(req, res, () => { nextCalled = true; });
    if (!nextCalled) break;
  }
  return res;
}

async function partD() {
  console.log('D. routes: admin only, refused when switched off');
  const { registerPrizeWiseRoutes } = await import('../src/server/winnersRoutes');
  const { JWT_SECRET } = await import('../src/server/authMiddleware');
  const pool: any = { query: async () => { throw new Error('DB must not be reached'); } };
  const { app, routes } = recorder();
  registerPrizeWiseRoutes(app, pool);
  const want = ['GET /api/admin/winners/prizes', 'GET /api/admin/winners/prizes/:prizeId', 'GET /api/admin/winners/prizes/:prizeId/export', 'GET /api/admin/winners/sms/config',
    'POST /api/admin/winners/:id/sms', 'POST /api/admin/winners/sms/test', 'POST /api/admin/winners/prizes/:prizeId/sms-jobs', 'GET /api/admin/winners/sms/jobs/:jobId', 'GET /api/admin/winners/sms/jobs/latest'];
  const have = routes.map((r) => `${r.method} ${r.path}`);
  check(want.every((w) => have.includes(w)), 'all Prize-wise routes registered', have.join(', '));
  const retailer = jwt.sign({ id: 5, role: 'retailer' }, JWT_SECRET, { expiresIn: '5m' });
  const hierarchy = jwt.sign({ id: 5, role: 'ZSM' }, JWT_SECRET, { expiresIn: '5m' });
  let all403 = true, all401 = true;
  for (const r of routes) {
    const params = { prizeId: '3', id: '7', jobId: 'x' };
    const a = await run(r.handlers, { headers: { authorization: `Bearer ${retailer}` }, params, query: {}, body: {} });
    const b = await run(r.handlers, { headers: { authorization: `Bearer ${hierarchy}` }, params, query: {}, body: {} });
    const c = await run(r.handlers, { headers: {}, params, query: {}, body: {} });
    if (a.statusCode !== 403 || b.statusCode !== 403) { all403 = false; console.log(`    ${r.method} ${r.path}: ${a.statusCode}/${b.statusCode}`); }
    if (c.statusCode !== 401) { all401 = false; console.log(`    ${r.method} ${r.path} no token: ${c.statusCode}`); }
  }
  check(all403, 'non-admin token (retailer / Diamond) -> 403 on every route');
  check(all401, 'no token -> 401 on every route');

  // handlers after auth, flags off: refused before any DB / gateway access
  flags('false', 'false');
  const before = calls.length;
  const handler = (m: string, p: string) => routes.find((r) => r.method === m && r.path === p)!.handlers.slice(1);
  const one = await run(handler('POST', '/api/admin/winners/:id/sms'), { params: { id: '7' }, body: {}, user: { id: 1 } });
  const bulk = await run(handler('POST', '/api/admin/winners/prizes/:prizeId/sms-jobs'), { params: { prizeId: '3' }, body: {}, user: { id: 1 } });
  const test = await run(handler('POST', '/api/admin/winners/sms/test'), { params: {}, body: { winner_id: 7, mobile: '9822012345' }, user: { id: 1 } });
  check([one, bulk, test].every((r) => r.statusCode === 403 && r.body?.code === 'SMS_DISABLED' && r.body?.message === 'SMS sending is switched off on this server'), 'flags off: single / bulk / test -> 403 "switched off"');
  const cfg = await run(handler('GET', '/api/admin/winners/sms/config'), { params: {}, query: {} });
  check(cfg.body?.enabled === false && cfg.body?.message === 'SMS sending is switched off on this server', 'config reports switched off');
  flags('true', 'true');
  const one2 = await run(handler('POST', '/api/admin/winners/:id/sms'), { params: { id: '7' }, body: {}, user: { id: 1 } });
  check(one2.statusCode === 403 && calls.length === before, 'NOTIFICATIONS_DISABLED=true also refuses; gateway never called');
}

async function partE() {
  console.log('E. dhanlakshmi_local_test (gateway mocked)');
  const url = String(process.env.DATABASE_URL || '').replace(/^"|"$/g, '');
  let u: URL;
  try { u = new URL(url); } catch { console.log('  SKIP  no DATABASE_URL'); return; }
  if (!['localhost', '127.0.0.1'].includes(u.hostname) || u.pathname.replace(/^\//, '') !== 'dhanlakshmi_local_test') {
    console.log('  SKIP  DATABASE_URL is not localhost/dhanlakshmi_local_test'); return;
  }
  const mysql = (await import('mysql2/promise')).default;
  const { listWinners, getAdminWinner } = await import('../src/server/winnersQueryService');
  const { listPrizeGroups, loadPrizeWinners, streamPrizePdf, streamPrizeWorkbook, prizePdfPageCount } = await import('../src/server/winnersPrizeService');
  const pool: any = mysql.createPool({ uri: url, connectionLimit: 6 });
  const [[had]]: any = await pool.query("SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'winner_sms_log'");
  const existed = Number(had.n) > 0;
  let startId = 0;
  if (existed) { const [[m]]: any = await pool.query('SELECT COALESCE(MAX(id), 0) AS m FROM winner_sms_log'); startId = Number(m.m); }
  try {
    flags('true', 'false');
    // counts per prize = winners list
    const g = await listPrizeGroups(pool, {});
    const all: any = await listWinners(pool, { kind: 'admin' }, {} as any, { page: 1, limit: 1, maskMobiles: false });
    check(g.total_winners === all.summary.total_winners, `sum of prizes = all winners (${g.total_winners})`);
    let same = true;
    for (const p of g.prizes) {
      const r: any = await listWinners(pool, { kind: 'admin' }, { prizeIds: [p.prize_id] } as any, { page: 1, limit: 1, maskMobiles: false });
      const dsum = p.diamonds.reduce((a: number, d: any) => a + d.count, 0);
      if (r.summary.total_winners !== p.total || dsum !== p.total) { same = false; console.log(`    ${p.prize_name}: ${p.total} vs ${r.summary.total_winners} (diamonds ${dsum})`); }
    }
    check(same && g.prizes.length > 0, `each prize count = winners table filtered on it, Diamond split adds up (${g.prizes.length} prizes)`);
    check(g.prizes.every((p: any, i: number) => i === 0 || g.prizes[i - 1].total >= p.total), 'sorted by winners, highest first');
    const lvl = g.prizes[0]?.levels[0];
    if (lvl) {
      const gl = await listPrizeGroups(pool, { drawLevel: lvl });
      const rl: any = await listWinners(pool, { kind: 'admin' }, { drawLevel: lvl } as any, { page: 1, limit: 1, maskMobiles: false });
      check(gl.total_winners === rl.summary.total_winners, `level filter matches the list (${lvl}: ${gl.total_winners})`);
    }
    const name = g.prizes[0]?.prize_name.slice(0, 4) || '';
    const gs = await listPrizeGroups(pool, { prizeSearch: name });
    check(gs.prizes.length > 0 && gs.prizes.every((p: any) => p.prize_name.toLowerCase().includes(name.toLowerCase())), `prize-name search "${name}"`);

    const big = g.prizes.find((p: any) => p.total >= 4);
    if (!big) { console.log('  SKIP  no prize with 4+ winners'); return; }
    const d0 = await loadPrizeWinners(pool, big.prize_id, {});
    check(!!d0 && d0.total === big.total && d0.winners.every((w: any) => /^\d{10}$/.test(String(w.customer_mobile).replace(/\D/g, '').slice(-10))), `prize view: ${d0?.total} winners, full mobiles`);
    const ws = d0!.winners.filter((w: any) => normalizeIndianMobile(w.customer_mobile));
    const [w1, w2, w3] = ws;

    // single send: SENT logged, accidental duplicate blocked, explicit resend allowed
    calls.length = 0;
    const r1 = await sendWinnerSms(pool, await getAdminWinner(pool, w1.id), { adminId: 1 });
    const [[log]]: any = await pool.query('SELECT * FROM winner_sms_log WHERE id = ?', [r1.log_id]);
    check(r1.outcome === 'SENT' && log?.status === 'SENT' && !!log.sent_at && log.admin_id === 1 && log.template_id === '1177179750642076885' && log.mobile === normalizeIndianMobile(w1.customer_mobile) && log.provider_response === 'REQ1' && (log.provider_message_id === undefined || log.provider_message_id === 'REQ1'), 'single send logs SENT (mobile, template, response, admin, sent_at)');
    check(calls.length === 1 && calls[0].message === renderWinnerSms(w1, SETTINGS) && (calls[0] as any).contentType === 'unicode', 'gateway got the exact preview text');
    const aw: any = await getAdminWinner(pool, w1.id);
    const [[rr]]: any = await pool.query('SELECT r.contact_no FROM winners w JOIN retailers r ON r.id = w.retailer_id WHERE w.id = ?', [w1.id]);
    const wantContact = normalizeIndianMobile(rr?.contact_no) || '9876543210';
    check('shop_contact' in aw && String(aw.shop_contact) === String(rr?.contact_no ?? '').trim() && calls[0].message.endsWith(`डीलर संपर्क: ${wantContact} धनलक्ष्मी महा इव्हेंट्स – Dhanlakshmi Mahaevents`), `contact = winner's shop contact_no (${normalizeIndianMobile(rr?.contact_no) ? 'shop' : 'fallback'})`);
    check(d0!.winners.every((w: any) => 'shop_contact' in w), 'prize rows carry the shop contact');
    const r2 = await sendWinnerSms(pool, await getAdminWinner(pool, w1.id), { adminId: 1 });
    check(r2.outcome === 'ALREADY_SENT' && calls.length === 1, 'second send without confirm -> ALREADY_SENT, nothing sent');
    const r3 = await sendWinnerSms(pool, await getAdminWinner(pool, w1.id), { adminId: 1, resend: true });
    check(r3.outcome === 'SENT' && calls.length === 2, 'explicit resend sends again');
    const st = await smsStatusFor(pool, [w1.id, w2.id]);
    check(st.get(w1.id)?.state === 'SENT' && !st.has(w2.id), 'status: sent winner = SENT, other = not sent');

    // per-winner lock: two at once -> one send
    calls.length = 0;
    providerDelay = 150;
    const [c1, c2] = await Promise.all([sendWinnerSms(pool, w2, { adminId: 1 }), sendWinnerSms(pool, w2, { adminId: 1 })]);
    providerDelay = 0;
    const outs = [c1.outcome, c2.outcome].sort().join(',');
    check(outs === 'IN_PROGRESS,SENT' && calls.length === 1, `concurrent sends to one winner -> one SMS (${outs})`);

    // stale lock (crash) is recovered
    await pool.query("INSERT INTO winner_sms_log (kind, winner_id, mobile, template_id, message, status, created_at) VALUES ('WINNER', ?, '9999999999', 't', 'm', 'SENDING', NOW() - INTERVAL 10 MINUTE)", [w3.id]);
    failMobiles = new Set([normalizeIndianMobile(w3.customer_mobile)]);
    const r4 = await sendWinnerSms(pool, w3, { adminId: 1 });
    const [[stale]]: any = await pool.query("SELECT status FROM winner_sms_log WHERE winner_id = ? AND template_id = 't'", [w3.id]);
    check(r4.outcome === 'FAILED' && stale.status === 'FAILED', 'stale SENDING lock closed; failure logged as FAILED');

    // bulk: already-sent skipped, failures reported, rate-limited, retry failed
    _resetSmsJobsForTests();
    calls.length = 0;
    const d1 = await loadPrizeWinners(pool, big.prize_id, {});
    const sentBefore = d1!.winners.filter((w: any) => w.sms_status === 'SENT').length;
    const t0 = Date.now();
    const job = startSmsJob(pool, { prizeId: big.prize_id, winners: d1!.winners, includeSent: false, adminId: 1 });
    let threw = false;
    try { startSmsJob(pool, { prizeId: big.prize_id, winners: d1!.winners, includeSent: false }); } catch (e: any) { threw = e.code === 'JOB_RUNNING'; }
    check(job.status === 'RUNNING' && threw, 'bulk runs in the background; a second job is refused while running');
    let j: any = job;
    for (let i = 0; i < 600 && j.status === 'RUNNING'; i++) { await new Promise((r) => setTimeout(r, 50)); j = getSmsJob(job.id); }
    const elapsed = Date.now() - t0;
    // refused (blocking problem: invalid mobile, empty loan number, ...) are counted as failed
    const invalid = d1!.winners.filter((w: any) => !checkWinnerSms(w, SETTINGS).sendable && w.sms_status !== 'SENT').length;
    check(j.status === 'DONE' && j.done === j.total && j.total === d1!.total, `job done ${j.done}/${j.total}`);
    check(j.skipped === sentBefore && j.sent + j.failed + j.skipped === j.total, `already-sent skipped (${j.skipped}), sent ${j.sent}, failed ${j.failed}`);
    check(j.failed === 1 + invalid && j.failed_winner_ids.includes(w3.id), 'failure reported with winner ids');
    check(calls.length === j.sent + 1 && elapsed >= (calls.length - 1) * 45, `rate-limited (${calls.length} calls in ${elapsed} ms at 20/s)`);
    const [[dup]]: any = await pool.query("SELECT COUNT(*) AS n FROM (SELECT winner_id FROM winner_sms_log WHERE job_id = ? AND status = 'SENT' GROUP BY winner_id HAVING COUNT(*) > 1) x", [job.id]);
    check(Number(dup.n) === 0, 'nobody sent twice by the job');
    failMobiles = new Set();
    const retry = startSmsJob(pool, { prizeId: big.prize_id, winners: d1!.winners.filter((w: any) => j.failed_winner_ids.includes(w.id)), includeSent: false });
    let rj: any = retry;
    for (let i = 0; i < 200 && rj.status === 'RUNNING'; i++) { await new Promise((r) => setTimeout(r, 50)); rj = getSmsJob(retry.id); }
    check(rj.status === 'DONE' && rj.sent === 1 + 0 && rj.failed === invalid, `retry failed: ${rj.sent} sent, ${rj.failed} still failing (invalid mobile)`);
    const d2 = await loadPrizeWinners(pool, big.prize_id, {});
    check(d2!.sms.sent === d2!.total - invalid && d2!.winners.find((w: any) => w.id === w3.id)?.sms_status === 'SENT', `prize view counts: ${d2!.sms.sent} sent, ${d2!.sms.failed} failed`);
    const g2 = await listPrizeGroups(pool, {});
    check(g2.prizes.find((p: any) => p.prize_id === big.prize_id)?.sms_sent === d2!.sms.sent, 'prize list "SMS sent" = prize view');

    // routes on the real data: preview, test SMS, refused (422), not configured (403)
    {
      const { registerPrizeWiseRoutes } = await import('../src/server/winnersRoutes');
      const { app, routes } = recorder();
      registerPrizeWiseRoutes(app, pool);
      const h = (m: string, p: string) => routes.find((r) => r.method === m && r.path === p)!.handlers.slice(1);
      const aw2: any = await getAdminWinner(pool, w2.id);
      const pv = await run(h('GET', '/api/admin/winners/:id/sms/preview'), { params: { id: String(w2.id) }, query: {} });
      check(pv.statusCode === 200 && pv.body.message === renderWinnerSms(aw2, SETTINGS) && pv.body.parts === smsPartCount(pv.body.message) && pv.body.sender_id === 'DLMEVB' && pv.body.template_id === '1177179750642076885' && Array.isArray(pv.body.problems) && Array.isArray(pv.body.config_problems), `preview route: exact text, ${pv.body.parts} parts, sender, template id, problems`);
      calls.length = 0;
      const ts = await run(h('POST', '/api/admin/winners/sms/test'), { params: {}, body: { winner_id: w2.id, mobile: '+91 98220 99999' }, user: { id: 1 } });
      const [[tl]]: any = await pool.query('SELECT kind, winner_id, mobile, status FROM winner_sms_log WHERE id = ?', [ts.body?.log_id || 0]);
      check(ts.statusCode === 200 && calls.length === 1 && calls[0].mobile === '9822099999' && calls[0].message === pv.body.message && tl?.kind === 'TEST' && tl?.winner_id === null && tl?.status === 'SENT', 'Send test SMS: the real winner text to the ONE typed number (mocked), logged TEST');
      setWinnerSmsEligibility(async () => null);
      const nr = await run(h('POST', '/api/admin/winners/:id/sms'), { params: { id: String(w2.id) }, body: { resend: true }, user: { id: 1 } });
      setWinnerSmsEligibility(null);
      check(nr.statusCode === 422 && nr.body?.code === 'SMS_NOT_SENDABLE' && nr.body?.message === NOT_ELIGIBLE && calls.length === 1, 'not eligible at send time -> 422 SMS_NOT_SENDABLE, gateway not called');
      const keepD = process.env.WINNER_PRIZE_COLLECTION_DATE;
      process.env.WINNER_PRIZE_COLLECTION_DATE = '';
      const nd = await run(h('POST', '/api/admin/winners/:id/sms'), { params: { id: String(w2.id) }, body: { resend: true }, user: { id: 1 } });
      const ndt = await run(h('POST', '/api/admin/winners/sms/test'), { params: {}, body: { winner_id: w2.id, mobile: '9822099999' }, user: { id: 1 } });
      process.env.WINNER_PRIZE_COLLECTION_DATE = keepD;
      check(nd.statusCode === 403 && nd.body?.code === 'SMS_NOT_CONFIGURED' && /WINNER_PRIZE_COLLECTION_DATE is not set/.test(nd.body?.message) && ndt.statusCode === 403 && calls.length === 1, 'no collection date -> single + test refused 403 with a clear message', nd.body?.message);
    }

    // flags off: nothing sent, nothing logged
    flags('false', 'false');
    const [[cnt0]]: any = await pool.query('SELECT COUNT(*) AS n FROM winner_sms_log');
    calls.length = 0;
    const off = await sendWinnerSms(pool, w2, { resend: true });
    const [[cnt1]]: any = await pool.query('SELECT COUNT(*) AS n FROM winner_sms_log');
    check(off.outcome === 'DISABLED' && calls.length === 0 && cnt0.n === cnt1.n, 'flags off: DISABLED, gateway not called, nothing logged');

    // exports
    const collect = async (fn: (o: Writable) => Promise<any>) => {
      const chunks: Buffer[] = [];
      const out = new Writable({ write(c, _e, cb) { chunks.push(Buffer.from(c)); cb(); } });
      const r = await fn(out);
      return { buf: Buffer.concat(chunks), r };
    };
    const opts = { masked: false, filters: {} };
    const pdf = await collect((o) => streamPrizePdf(o, d2!, opts));
    const pages = (pdf.buf.toString('latin1').match(/\/Type \/Page\b/g) || []).length;
    check(pdf.buf.slice(0, 5).toString() === '%PDF-' && pages === prizePdfPageCount(d2!.total) && pdf.r.pages === pages, `PDF opens: ${pages} page(s) = expected`);
    check(/NotoSansDevanagari/.test(pdf.buf.toString('latin1')), 'PDF embeds the Devanagari font');
    const masked = await loadPrizeWinners(pool, big.prize_id, {}, { maskMobiles: true });
    check(masked!.winners.every((w: any) => !/^\d{10}$/.test(w.customer_mobile)), 'Hide mobile numbers masks every mobile');
    const xl = await collect((o) => streamPrizeWorkbook(o, d2!, opts));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xl.buf as any);
    const sh = wb.worksheets[0];
    const hdr = (sh.getRow(5).values as any[]).slice(1).join('|');
    check(hdr === '#|Name|Mobile|Loan No.|Coupon|Level|Location|Shop|Diamond' && sh.actualRowCount >= 4 + d2!.total, `Excel opens: same columns, ${d2!.total} rows`, hdr);
    check(String(sh.getRow(1).getCell(1).value).includes(`— ${d2!.prize.prize_name} Winners`), 'Excel title "Dhanlakshmi Mahaevents — <Prize> Winners"');
  } finally {
    setWinnerSmsProvider(null);
    if (existed) await pool.query('DELETE FROM winner_sms_log WHERE id > ?', [startId]);
    else await pool.query('DROP TABLE IF EXISTS winner_sms_log');
    await pool.end();
  }
}

(async () => {
  setWinnerSmsClock(() => Date.UTC(2026, 11, 8, 6, 30)); // 12:00 IST: outside the quiet hours
  partA(); partB(); partC();
  await partD();
  await partE();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
