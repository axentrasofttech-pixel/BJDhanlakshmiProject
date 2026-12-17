/**
 * Winner SMS template "Dhan-BJ-Winners" (DLT 1177179750642076885, sender DLMEVB, Service Implicit,
 * Marathi / Unicode). No real SMS is sent by this test: the gateway is replaced by a mock, the
 * MsgClub auth key is blank and the endpoint points at 127.0.0.1:9.
 *
 *   A. the constant is the approved text, byte for byte (SHA-256 of the UTF-8 bytes + placeholders)
 *   B. preview for 5 winners (Silver, Gold, Platinum, Diamond, Thar) with long customer / shop names:
 *      each {#alp#} <= 30 characters, each {#num#} digits only, no { } # or line break in any value,
 *      part count (Unicode 70 single / 67 per part), and the sent message rebuilds to the exact
 *      template (each value replaced back by its {#..#} placeholder == the constant)
 *   C. a missing prize collection date or a missing dealer number blocks sending with a clear error
 *   D. dhanlakshmi_local_test only (skipped otherwise): the same checks on every declared winner
 *
 * Run: npx tsx tests/winner_sms_dhan_bj_winners.test.ts
 */
import 'dotenv/config';
import crypto from 'crypto';

process.env.MSGCLUB_AUTH_KEY = '';
process.env.MSGCLUB_ENDPOINT = 'http://127.0.0.1:9/blocked';
process.env.WINNER_SMS_TEMPLATE_ID = '1177179750642076885';
process.env.WINNER_PRIZE_COLLECTION_DATE = '25 December 2026';
process.env.WINNER_SMS_CONTACT_NUMBER = '';
process.env.WINNER_NOTIFICATIONS_ENABLED = 'true';
process.env.NOTIFICATIONS_DISABLED = 'false';

import {
  WINNER_SMS_DLT_TEMPLATE_ID, WINNER_SMS_SENDER_ID, WINNER_SMS_TEMPLATE_NAME, WINNER_SMS_TEMPLATE_TEXT, WINNER_SMS_VARIABLES,
} from '../src/config/winnerSmsTemplate';
import { checkWinnerSms, matchWinnerSmsTemplate, smsPartCount } from '../src/utils/winnerSms';
import {
  sendTestSms, sendWinnerSms, setWinnerSmsClock, setWinnerSmsEligibility, setWinnerSmsProvider, winnerSmsConfig, winnerSmsMessage,
} from '../src/server/winnerSmsService';

let passed = 0;
let failed = 0;
function check(cond: boolean, name: string, detail = '') {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

/** The approved text as pasted from MsgClub (kept separate from the constant on purpose). */
const APPROVED =
  'अभिनंदन {#alp#}! आपण लकी ड्रॉमध्ये कूपन क्रमांक {#alp#} द्वारे {#alp#} हे बक्षीस जिंकले आहे. आपला तपशील खालीलप्रमाणे: * कर्ज क्रमांक: {#alp#} * ग्राहक मोबाईल क्रमांक: {#num#} * बक्षीस संकलनाची तारीख: {#alp#} * डीलरचे नाव: {#alp#} महत्त्वाची सूचना: ₹10,000 पेक्षा जास्त किमतीच्या बक्षिसांवर नियमानुसार 30% TDS लागू आहे. कृपया विशेष नोंद घ्यावी: लागू असलेली 30% TDS रक्कम केवळ संबंधित अधिकृत डीलरच्या काउंटरवरच जमा करावी. कोणत्याही व्यक्तीने फोन कॉल, WhatsApp किंवा इतर कोणत्याही माध्यमातून TDS रक्कम भरण्याची मागणी केल्यास पैसे भरू नयेत. अशा कोणत्याही अनधिकृत मागणीला प्रतिसाद देऊ नये. ग्राहकांनी आर्थिक फसवणूक टाळण्यासाठी ही सूचना गांभीर्याने घ्यावी. अधिक माहितीसाठी डीलर संपर्क: {#num#} धनलक्ष्मी महा इव्हेंट्स – Dhanlakshmi Mahaevents';

const PLACEHOLDERS = ['{#alp#}', '{#alp#}', '{#alp#}', '{#alp#}', '{#num#}', '{#alp#}', '{#alp#}', '{#num#}'];

/**
 * Rebuilds the template from a sent message: walks the message left to right and puts each
 * variable value back as its {#..#} placeholder (only at the position the template has it).
 */
function rebuildTemplate(message: string, values: string[]): string {
  const fixed = WINNER_SMS_TEMPLATE_TEXT.split(/\{#(?:alp|num)#\}/);
  let out = '';
  let pos = 0;
  for (let i = 0; i < fixed.length; i++) {
    if (message.slice(pos, pos + fixed[i].length) !== fixed[i]) return `MISMATCH at ${pos}: ${JSON.stringify(message.slice(pos, pos + 40))}`;
    out += fixed[i];
    pos += fixed[i].length;
    if (i < values.length) {
      if (message.slice(pos, pos + values[i].length) !== values[i]) return `VALUE ${i + 1} not at ${pos}`;
      out += PLACEHOLDERS[i];
      pos += values[i].length;
    }
  }
  return pos === message.length ? out : `EXTRA TEXT at ${pos}`;
}

function partA() {
  console.log('A. approved template');
  check(WINNER_SMS_TEMPLATE_TEXT === APPROVED, 'constant = approved MsgClub text, character for character');
  const sha = (s: string) => crypto.createHash('sha256').update(Buffer.from(s, 'utf8')).digest('hex');
  check(sha(WINNER_SMS_TEMPLATE_TEXT) === sha(APPROVED), `UTF-8 bytes identical (sha256 ${sha(APPROVED).slice(0, 16)}…, ${Buffer.byteLength(APPROVED, 'utf8')} bytes)`);
  check((WINNER_SMS_TEMPLATE_TEXT.match(/\{#(alp|num)#\}/g) || []).join('') === PLACEHOLDERS.join(''), '8 placeholders in order: alp alp alp alp num alp alp num');
  check(WINNER_SMS_VARIABLES.map((v) => v.type).join(',') === 'alp,alp,alp,alp,num,alp,alp,num', 'variable list matches the placeholders');
  check(WINNER_SMS_DLT_TEMPLATE_ID === '1177179750642076885' && WINNER_SMS_SENDER_ID === 'DLMEVB' && WINNER_SMS_TEMPLATE_NAME === 'Dhan-BJ-Winners', 'DLT id, sender, name');
  check(!/[\r\n\t]/.test(WINNER_SMS_TEMPLATE_TEXT) && WINNER_SMS_TEMPLATE_TEXT.includes('₹10,000') && WINNER_SMS_TEMPLATE_TEXT.includes(' – Dhanlakshmi Mahaevents'), 'one line; ₹ and the en dash (–) kept');
  const cfg = winnerSmsConfig();
  check(cfg.enabled && cfg.template_id === '1177179750642076885' && cfg.sender_id === 'DLMEVB' && cfg.problems.length === 0, 'config: enabled, id from WINNER_SMS_TEMPLATE_ID', cfg.problems.join(' '));
}

const SETTINGS = { collection_date: '25 December 2026', contact_number: '' };

/** 5 winners, one per level, with long names / long shop names / dirty characters. */
const FIVE: any[] = [
  { level: 'Silver', id: 9101, customer_name: 'Shrimant Rajendrasinh Vishwasrao Bhosale-Deshmukh', coupon_code: 'DMH0FHW9K', prize_name: 'Dinner Set', loan_number: 'BR193056732', customer_mobile: '+91 99212 21009', shop_name: 'Shri Venkatesh Electronics And Mobile Gallery Pandharpur', shop_contact: '99700 11223' },
  { level: 'Gold', id: 9102, customer_name: 'श्रीमंत राजेंद्रसिंह विश्वासराव भोसले देशमुख', coupon_code: 'DMH7KQ2PX', prize_name: 'Honda Activa', loan_number: 'LN/2026/000004512', customer_mobile: '09822012345', shop_name: 'श्री गणेश इलेक्ट्रॉनिक्स आणि मोबाईल गॅलरी पंढरपूर', shop_contact: '+91 98220 99887' },
  { level: 'Platinum', id: 9103, customer_name: 'Ramesh {Patil} #1\nSangli', coupon_code: 'DMHZ0Z0Z0', prize_name: 'Maruti Suzuki Alto K10 VXI Plus', loan_number: 'PL#88213', customer_mobile: '9890011223', shop_name: 'Laxmi Auto & Finance {Main Branch}\r\nKolhapur Road', shop_contact: '7020012345' },
  { level: 'Diamond', id: 9104, customer_name: 'Venkataramanaiah Chinnaswamy Subramanian', coupon_code: 'DMH5555AA', prize_name: 'Mahindra Scorpio-N Z8L Diesel AT 4x4', loan_number: 'BR0001', customer_mobile: '8888877777', shop_name: 'SAI', shop_contact: '6000011111' },
  { level: 'Thar', id: 9105, customer_name: 'Akash Chandanshive', coupon_code: 'DMHTHAR01', prize_name: 'महिंद्रा थार रॉक्स', loan_number: 'BR193056999', customer_mobile: '919921221777', shop_name: 'Mahalaxmi Mobile, Electronics, Home Appliances & Furniture Mega Store', shop_contact: '9421234567' },
];

function checkMessage(label: string, w: any, s = SETTINGS) {
  const c = checkWinnerSms(w, s);
  const values = WINNER_SMS_VARIABLES.map((v) => c.values[v.key]);
  const alpOk = WINNER_SMS_VARIABLES.every((v) => v.type !== 'alp' || (c.values[v.key].length >= 1 && c.values[v.key].length <= 30));
  const numOk = WINNER_SMS_VARIABLES.every((v) => v.type !== 'num' || /^\d{10}$/.test(c.values[v.key]));
  const clean = values.every((v) => !/[{}#\r\n]/.test(v) && v === v.trim() && !/\s{2}/.test(v));
  const rebuilt = rebuildTemplate(c.message, values);
  const extracted = matchWinnerSmsTemplate(c.message);
  const parts = c.message.length <= 70 ? 1 : Math.ceil(c.message.length / 67);
  return { c, values, ok: { alpOk, numOk, clean, rebuilt: rebuilt === WINNER_SMS_TEMPLATE_TEXT, extracted: !!extracted && extracted.join('\u0001') === values.join('\u0001'), parts: c.parts === parts && c.parts === smsPartCount(c.message) }, rebuilt, label };
}

function partB() {
  console.log('B. preview for 5 winners (long names / long shop names)');
  for (const w of FIVE) {
    const r = checkMessage(w.level, w);
    console.log(`    ${w.level.padEnd(8)} ${r.c.chars} chars = ${r.c.parts} parts | ` + WINNER_SMS_VARIABLES.map((v) => `${v.key}=${JSON.stringify(r.c.values[v.key])}(${r.c.values[v.key].length})`).join(' '));
    check(r.ok.alpOk, `${w.level}: every {#alp#} value 1-30 characters`);
    check(r.ok.numOk, `${w.level}: every {#num#} value digits only (10)`);
    check(r.ok.clean, `${w.level}: no { } # or line break in any value`);
    check(r.ok.parts, `${w.level}: part count ${r.c.parts} (Unicode 70 / 67)`);
    check(r.ok.rebuilt, `${w.level}: message rebuilds to the exact template`, r.rebuilt.slice(0, 120));
    check(r.ok.extracted, `${w.level}: template matcher extracts the same 8 values`);
    check(r.c.sendable && r.c.problems.every((p) => !p.blocking), `${w.level}: sendable`, JSON.stringify(r.c.problems));
  }
  const silver = checkWinnerSms(FIVE[0], SETTINGS);
  check(silver.values.customer_name === 'Shrimant Rajendrasinh' && silver.values.dealer_name === 'Shri Venkatesh Electronics', 'long English name / shop cut at a word boundary', JSON.stringify([silver.values.customer_name, silver.values.dealer_name]));
  check(silver.problems.filter((p) => p.code === 'VALUE_CUT' && !p.blocking).map((p) => p.field).join() === 'customer_name,dealer_name', 'preview lists the shortened values as (non-blocking) "too long" problems');
  const gold = checkWinnerSms(FIVE[1], SETTINGS);
  check(gold.values.customer_name.length <= 30 && FIVE[1].customer_name.startsWith(gold.values.customer_name) && FIVE[1].customer_name[gold.values.customer_name.length] === ' ', 'Marathi name cut at a word (whole letters)', gold.values.customer_name);
  check(gold.values.contact_number === '9822099887' && gold.values.customer_mobile === '9822012345', 'dealer contact = shop contact_no; mobiles normalised (+91 / 0 dropped)');
  const plat = checkWinnerSms(FIVE[2], SETTINGS);
  check(plat.values.customer_name === 'Ramesh Patil 1 Sangli' && plat.values.loan_number === 'PL 88213' && plat.values.dealer_name === 'Laxmi Auto & Finance Main', '{ } # and line breaks removed from values', JSON.stringify([plat.values.customer_name, plat.values.loan_number, plat.values.dealer_name]));
  const thar = checkWinnerSms(FIVE[4], SETTINGS);
  check(thar.values.customer_mobile === '9921221777' && thar.values.prize_name === 'महिंद्रा थार रॉक्स', 'Thar: 91-prefixed mobile, Marathi prize name as shown');
  const maxLen = Math.max(...FIVE.map((w) => checkWinnerSms(w, SETTINGS).chars));
  const fixed = WINNER_SMS_TEMPLATE_TEXT.replace(/\{#(alp|num)#\}/g, '').length;
  console.log(`    fixed text ${fixed} chars; worst case (6 x 30 alp + 2 x 10 num) ${fixed + 6 * 30 + 20} chars = ${smsPartCount('क'.repeat(fixed + 200))} parts; longest of the 5: ${maxLen}`);
  check(FIVE.every((w) => checkWinnerSms(w, SETTINGS).parts <= smsPartCount('क'.repeat(fixed + 200))), 'no winner above the worst-case part count');
}

async function partC() {
  console.log('C. missing date / missing dealer number block sending');
  const noDate = checkWinnerSms(FIVE[0], { collection_date: '', contact_number: '' });
  check(!noDate.sendable && noDate.problems.some((p) => p.code === 'NO_COLLECTION_DATE' && p.blocking && /WINNER_PRIZE_COLLECTION_DATE/.test(p.message)), 'no collection date: blocking, names WINNER_PRIZE_COLLECTION_DATE');
  const noDealer = checkWinnerSms({ ...FIVE[3], shop_contact: 'N/A' }, SETTINGS);
  check(!noDealer.sendable && noDealer.problems.some((p) => p.code === 'NO_DEALER_CONTACT' && p.blocking && /No dealer contact number/.test(p.message)), 'no dealer number and no fallback: blocking, clear error');
  check(checkWinnerSms({ ...FIVE[3], shop_contact: 'N/A' }, { ...SETTINGS, contact_number: '9876543210' }).values.contact_number === '9876543210', 'fallback WINNER_SMS_CONTACT_NUMBER used when the shop has none');
  check(!checkWinnerSms({ ...FIVE[3], loan_number: '  ' }, SETTINGS).sendable, 'empty {#alp#} value (loan number) blocks');

  // through the send path (gateway mocked; winner treated as declared)
  const calls: any[] = [];
  setWinnerSmsProvider(async (p) => { calls.push(p); return { success: true, responseCode: '3001', requestId: 'MOCK' }; });
  setWinnerSmsEligibility(async (_pool, id) => ({ id }));
  setWinnerSmsClock(() => Date.UTC(2026, 11, 17, 6, 30)); // 12:00 IST
  const rows: any[] = [];
  const pool: any = {
    async query(sql: string, params: any[] = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (s.startsWith('CREATE TABLE')) return [{}];
      if (s.startsWith('SELECT COLUMN_NAME')) return [[{ c: 'provider_message_id' }, { c: 'provider_raw' }]];
      if (s.startsWith('INSERT INTO winner_sms_log')) { rows.push({ sql: s, params }); return [{ insertId: rows.length }]; }
      return [[]];
    },
  };
  const keep = process.env.WINNER_PRIZE_COLLECTION_DATE;
  process.env.WINNER_PRIZE_COLLECTION_DATE = '';
  const off = winnerSmsConfig();
  const r1 = await sendWinnerSms(pool, FIVE[0], { adminId: 1 });
  const t1 = await sendTestSms(pool, FIVE[0], '9876543210', 1);
  check(!off.enabled && off.reason === 'NOT_CONFIGURED' && r1.outcome === 'DISABLED' && t1.outcome === 'DISABLED' && calls.length === 0 && rows.length === 0, 'date empty: single + test refused (NOT_CONFIGURED), nothing sent, nothing logged', off.problems.join(' '));
  const pv = winnerSmsMessage(FIVE[0], off);
  check(!pv.sendable && pv.config_problems.some((m) => /WINNER_PRIZE_COLLECTION_DATE is not set/.test(m)) && pv.problems.some((p) => p.code === 'NO_COLLECTION_DATE'), 'preview shows the missing date');
  process.env.WINNER_PRIZE_COLLECTION_DATE = keep;
  const r2 = await sendWinnerSms(pool, { ...FIVE[3], shop_contact: '' }, { adminId: 1 });
  check(r2.outcome === 'FAILED' && r2.refused === true && /No dealer contact number/.test(r2.error || '') && calls.length === 0 && rows.length === 1 && /'FAILED'/.test(rows[0].sql), 'no dealer number: refused (422 in the API), logged FAILED, gateway not called', r2.error);
  const t2 = await sendTestSms(pool, { ...FIVE[3], shop_contact: '' }, '9876543210', 1);
  check(t2.outcome === 'FAILED' && t2.refused === true && calls.length === 0, 'test SMS refused the same way');
  const ok = await sendWinnerSms(pool, FIVE[4], { adminId: 1 });
  check(ok.outcome === 'SENT' && calls.length === 1 && calls[0].templateId === '1177179750642076885' && calls[0].senderId === 'DLMEVB' && calls[0].contentType === 'unicode' && rebuildTemplate(calls[0].message, WINNER_SMS_VARIABLES.map((v) => checkWinnerSms(FIVE[4], SETTINGS).values[v.key])) === WINNER_SMS_TEMPLATE_TEXT, 'sent (mock): DLT id, sender DLMEVB, unicode; sent text rebuilds to the template');
  setWinnerSmsProvider(null);
  setWinnerSmsEligibility(null);
  setWinnerSmsClock(null);
}

async function partD() {
  console.log('D. every declared winner on dhanlakshmi_local_test (read only)');
  const url = String(process.env.DATABASE_URL || '').replace(/^"|"$/g, '');
  let u: URL;
  try { u = new URL(url); } catch { console.log('  SKIP  no DATABASE_URL'); return; }
  if (!['localhost', '127.0.0.1'].includes(u.hostname) || u.pathname.replace(/^\//, '') !== 'dhanlakshmi_local_test') { console.log('  SKIP  not localhost/dhanlakshmi_local_test'); return; }
  const mysql = (await import('mysql2/promise')).default;
  const { listWinners, getAdminWinner } = await import('../src/server/winnersQueryService');
  const pool: any = mysql.createPool({ uri: url, connectionLimit: 4 });
  try {
    const list: any = { winners: [] as any[] };
    for (let page = 1; page < 1000; page++) {
      const p: any = await listWinners(pool, { kind: 'admin' }, {} as any, { page, limit: 100, maskMobiles: false });
      list.winners.push(...p.winners);
      if (page >= p.pagination.total_pages) break;
    }
    const s = { collection_date: '25 December 2026', contact_number: '9876543210' };
    let bad = 0;
    let blocked = 0;
    const parts = new Map<number, number>();
    for (const row of list.winners) {
      const w = await getAdminWinner(pool, row.id);
      const r = checkMessage(String(row.id), w, s);
      if (!r.c.sendable) { blocked++; continue; }
      parts.set(r.c.parts, (parts.get(r.c.parts) || 0) + 1);
      if (!Object.values(r.ok).every(Boolean)) { bad++; if (bad <= 3) console.log(`    winner ${row.id}: ${JSON.stringify(r.ok)} ${r.rebuilt.slice(0, 80)}`); }
    }
    console.log(`    ${list.winners.length} winners: parts ${[...parts].map(([p, n]) => `${p} parts x ${n}`).join(', ')}; blocked ${blocked}`);
    check(list.winners.length > 0 && bad === 0, `every sendable winner: lengths, digits, clean values, part count, rebuilds to the template (${list.winners.length - blocked})`);
  } finally {
    await pool.end();
  }
}

(async () => {
  partA();
  partB();
  await partC();
  await partD();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
