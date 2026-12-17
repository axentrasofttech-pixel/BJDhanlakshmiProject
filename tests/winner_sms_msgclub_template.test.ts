/**
 * Winner SMS: MsgClub template "Dhan-BJ-Winners" (DLT 1177179750642076885, Service Implicit, Marathi, Unicode).
 *   A. the filled text = the DLT template with the 8 variables in order; cleaning + truncation
 *   B. SMS part count (Unicode 70 / 67)
 *   C. gateway request (axios stubbed: never reaches MsgClub): tmid as text, smsContentType=unicode,
 *      promotional route, sender, message id + raw response returned
 *   D. flags off -> nothing sent; quiet hours (9 PM - 9 AM IST) -> SCHEDULED, sent at 9 AM
 *   F. variable 8 = the dealer's (shop's) contact_no, fallback WINNER_SMS_CONTACT_NUMBER
 *   E. coupon SMS request unchanged (english/unicode by its own template rules)
 * Run: npx tsx tests/winner_sms_msgclub_template.test.ts
 */
process.env.MSGCLUB_AUTH_KEY = 'test-key-not-real';
process.env.MSGCLUB_ENDPOINT = 'http://127.0.0.1:9/blocked';
process.env.MSGCLUB_SENDER_ID = 'DLMEVB';
process.env.MSGCLUB_ROUTE_ID = '1';
process.env.MSGCLUB_ENTITY_ID = '';
process.env.MSGCLUB_TMID = '';
process.env.WINNER_PRIZE_COLLECTION_DATE = '25/12/2026';
process.env.WINNER_SMS_TEMPLATE_ID = '1177179750642076885';
process.env.WINNER_SMS_CONTACT_NUMBER = '+91 98765-43210';
process.env.WINNER_SMS_RATE_PER_SEC = '20';
delete process.env.MSGCLUB_WINNER_DLT_TEMPLATE_ID;
delete process.env.WINNER_SMS_DLT_TEMPLATE_ID;
delete process.env.MSGCLUB_WINNER_ROUTE_ID;

import axios from 'axios';
import {
  WINNER_SMS_DLT_TEMPLATE_ID, WINNER_SMS_TEMPLATE_TEXT,
} from '../src/config/winnerSmsTemplate';
import {
  cleanSmsDigits, cleanSmsText, fillWinnerSms, isUnicodeSms, renderWinnerSms, smsPartCount, winnerSmsContact, winnerSmsValues,
} from '../src/utils/winnerSms';
import { sendTemplateSms, sendCouponSms } from '../src/server/smsService';
import {
  drainQueue, quietUntil, scheduledSmsWinners, sendTestSms, sendWinnerSms, setWinnerSmsClock, setWinnerSmsEligibility, setWinnerSmsProvider, NOT_ELIGIBLE,
  smsStatusFor, startSmsJob, getSmsJob, winnerSmsConfig, winnerSmsMessage, _resetSmsJobsForTests,
} from '../src/server/winnerSmsService';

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

// IST = UTC+5:30
const IST = (y: number, mo: number, d: number, h: number, mi = 0) => Date.UTC(y, mo - 1, d, h, mi) - 330 * 60 * 1000;

const EXPECTED_TEMPLATE =
  'अभिनंदन {#alp#}! आपण लकी ड्रॉमध्ये कूपन क्रमांक {#alp#} द्वारे {#alp#} हे बक्षीस जिंकले आहे. आपला तपशील खालीलप्रमाणे: * कर्ज क्रमांक: {#alp#} * ग्राहक मोबाईल क्रमांक: {#num#} * बक्षीस संकलनाची तारीख: {#alp#} * डीलरचे नाव: {#alp#} महत्त्वाची सूचना: ₹10,000 पेक्षा जास्त किमतीच्या बक्षिसांवर नियमानुसार 30% TDS लागू आहे. कृपया विशेष नोंद घ्यावी: लागू असलेली 30% TDS रक्कम केवळ संबंधित अधिकृत डीलरच्या काउंटरवरच जमा करावी. कोणत्याही व्यक्तीने फोन कॉल, WhatsApp किंवा इतर कोणत्याही माध्यमातून TDS रक्कम भरण्याची मागणी केल्यास पैसे भरू नयेत. अशा कोणत्याही अनधिकृत मागणीला प्रतिसाद देऊ नये. ग्राहकांनी आर्थिक फसवणूक टाळण्यासाठी ही सूचना गांभीर्याने घ्यावी. अधिक माहितीसाठी डीलर संपर्क: {#num#} धनलक्ष्मी महा इव्हेंट्स – Dhanlakshmi Mahaevents';

const W: any = {
  id: 715, customer_id: 11, prize_id: 3, customer_name: 'Akash Chandanshive', coupon_code: 'DMH0FHW9K', prize_name: 'Dinner Set',
  loan_number: 'BR193056732', customer_mobile: '+91 99212 21009', shop_name: 'BIG BOSS MOBILE',
};
const SETTINGS = { collection_date: '25/12/2026', contact_number: '9876543210' };

function partA() {
  console.log('A. template fill + cleaning');
  check(WINNER_SMS_TEMPLATE_TEXT === EXPECTED_TEMPLATE, 'config text = the DLT-approved template, character for character');
  check(WINNER_SMS_DLT_TEMPLATE_ID === '1177179750642076885', 'DLT template id 1177179750642076885');
  check((WINNER_SMS_TEMPLATE_TEXT.match(/\{#(alp|num)#\}/g) || []).join(',') === '{#alp#},{#alp#},{#alp#},{#alp#},{#num#},{#alp#},{#alp#},{#num#}', '8 placeholders, num at 5 and 8');

  const text = renderWinnerSms(W, SETTINGS);
  const values = ['Akash Chandanshive', 'DMH0FHW9K', 'Dinner Set', 'BR193056732', '9921221009', '25/12/2026', 'BIG BOSS MOBILE', '9876543210'];
  let i = 0;
  const expected = EXPECTED_TEMPLATE.replace(/\{#(alp|num)#\}/g, () => values[i++]);
  check(text === expected, 'filled text = template with variables 1-8 in order', text);
  check(text.startsWith('अभिनंदन Akash Chandanshive! ') && text.endsWith('डीलर संपर्क: 9876543210 धनलक्ष्मी महा इव्हेंट्स – Dhanlakshmi Mahaevents'), 'starts with the name, ends with the contact');
  // order: replacing each value back by its placeholder gives the template again
  let back = text;
  for (const v of values) back = back.replace(v, '\u0000');
  check(back.replace(/\u0000/g, '{#x#}') === EXPECTED_TEMPLATE.replace(/\{#(alp|num)#\}/g, '{#x#}'), 'no extra or missing text around variables');

  check(cleanSmsText('a<b>c{d}e|f^g~h\\i[j]k`l') === 'a b c d e f g h i j k l', 'rejected characters < > { } | ^ ~ \\ [ ] ` removed', cleanSmsText('a<b>c{d}e|f^g~h\\i[j]k`l'));
  check(cleanSmsText('Ramesh\r\nPatil\t ') === 'Ramesh Patil', 'line breaks / tabs -> one space, trimmed');
  const long = cleanSmsText('Shri Venkatesh Electronics And Mobile Gallery');
  check(long.length <= 30 && long === 'Shri Venkatesh Electronics', 'long value cut at a word, <= 30', long);
  const noSpace = cleanSmsText('ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
  check(noSpace === 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123', 'no space -> hard cut at 30', noSpace);
  const src = 'श्री गणेश इलेक्ट्रॉनिक्स आणि मोबाईल गॅलरी पंढरपूर';
  const marathi = cleanSmsText(src);
  check(marathi.length <= 30 && src.startsWith(marathi) && !/\s$/.test(marathi) && src[marathi.length] === ' ', 'Devanagari value cut at a word, <= 30, whole letters', `${marathi} (${marathi.length})`);
  check(cleanSmsDigits('+91 98765-43210') === '919876543210' && cleanSmsDigits('a1b2') === '12', 'num values: digits only');
  const v = winnerSmsValues({ ...W, customer_mobile: '+91 99212 21009' }, { collection_date: '25/12/2026', contact_number: '+91 98765-43210' });
  check(v.customer_mobile === '9921221009', 'mobile variable = 10 digits (+91 dropped)', v.customer_mobile);
  check(v.contact_number === '9876543210' && winnerSmsValues(W, { collection_date: '', contact_number: '020-2345 6789' }).contact_number === '', 'fallback contact: +91 mobile -> 10 digits; not a 10-digit mobile -> unused', v.contact_number);
  const dirty = renderWinnerSms({ ...W, customer_name: 'Ra<m>esh {Patil}\n', shop_name: 'A|B^C~D' }, SETTINGS);
  check(!/[<>{}|^~\n]/.test(dirty) && dirty.includes('अभिनंदन Ra m esh Patil! ') && dirty.includes('डीलरचे नाव: A B C D महत्त्वाची'), 'dirty values cleaned in the final text');
  const max = fillWinnerSms({ customer_name: 'x'.repeat(40), coupon_code: 'x'.repeat(40), prize_name: 'x'.repeat(40), loan_number: 'x'.repeat(40), customer_mobile: '9'.repeat(40), collection_date: 'x'.repeat(40), dealer_name: 'x'.repeat(40), contact_number: '9'.repeat(40) } as any);
  check(!/x{31}|9{31}/.test(max), 'every variable capped at 30');
}

function partB() {
  console.log('B. SMS parts (Unicode)');
  check(smsPartCount('क'.repeat(70)) === 1 && smsPartCount('क'.repeat(71)) === 2 && smsPartCount('क'.repeat(134)) === 2 && smsPartCount('क'.repeat(135)) === 3, 'Unicode: 70 in one part, 67 per part when split');
  check(smsPartCount('a'.repeat(160)) === 1 && smsPartCount('a'.repeat(161)) === 2, 'plain text: 160 / 153');
  const typical = renderWinnerSms(W, SETTINGS);
  const statics = EXPECTED_TEMPLATE.replace(/\{#(alp|num)#\}/g, '').length;
  const max = fillWinnerSms({ customer_name: 'x'.repeat(30), coupon_code: 'x'.repeat(30), prize_name: 'x'.repeat(30), loan_number: 'x'.repeat(30), customer_mobile: '9'.repeat(10), collection_date: 'x'.repeat(30), dealer_name: 'x'.repeat(30), contact_number: '9'.repeat(10) } as any);
  console.log(`    fixed text ${statics} chars; typical ${typical.length} chars = ${smsPartCount(typical)} parts; maximum ${max.length} chars = ${smsPartCount(max)} parts`);
  check(isUnicodeSms(typical) && smsPartCount(typical) === Math.ceil(typical.length / 67), `typical winner: ${smsPartCount(typical)} parts`);
  const m = winnerSmsMessage(W, winnerSmsConfig());
  check(m.message === typical && m.parts === smsPartCount(typical), 'server preview = same text + part count');
}

type Req = { url: string; params: Record<string, string> };
const requests: Req[] = [];
let nextResponse: any = { responseCode: '3001', response: 'MSGCLUB-REQ-001' };
(axios as any).get = async (url: string, cfg: any) => {
  requests.push({ url, params: { ...cfg.params } });
  return { status: 200, data: nextResponse };
};

async function partC() {
  console.log('C. MsgClub request (axios stubbed)');
  flags('true', 'false');
  requests.length = 0;
  const text = renderWinnerSms(W, SETTINGS);
  const r = await sendTemplateSms({ mobile: '9921221009', message: text, templateId: WINNER_SMS_DLT_TEMPLATE_ID, routeId: '7', senderId: 'DLMEVB', contentType: 'unicode' });
  const p = requests[0]?.params || {};
  check(requests.length === 1 && p.smsContentType === 'unicode', 'smsContentType=unicode (same parameter as the Marathi coupon template)', JSON.stringify({ ...p, AUTH_KEY: '***' }));
  check(p.tmid === '1177179750642076885' && typeof p.tmid === 'string', 'tmid sent as the 19-digit text (not a rounded number)');
  check(p.routeId === '7' && p.senderId === 'DLMEVB' && p.mobileNos === '9921221009' && p.message === text, 'route, sender, mobile, exact message');
  check(r.success && r.requestId === 'MSGCLUB-REQ-001' && r.raw === JSON.stringify(nextResponse), 'message id + raw response returned');
  nextResponse = { responseCode: '3002', response: 'Invalid template' };
  const bad = await sendTemplateSms({ mobile: '9921221009', message: text, templateId: '1', contentType: 'unicode' });
  check(!bad.success && bad.error === 'Invalid template' && bad.raw?.includes('3002') === true, 'failure: error + raw response kept');
  nextResponse = { responseCode: '3001', response: 'MSGCLUB-REQ-001' };

  // config -> gateway params
  process.env.MSGCLUB_WINNER_ROUTE_ID = '9';
  const cfg = winnerSmsConfig();
  check(cfg.route_id === '9' && cfg.content_type === 'unicode' && cfg.template_id === '1177179750642076885' && cfg.sender_id === 'DLMEVB' && cfg.enabled && cfg.problems.length === 0, 'config: route from MSGCLUB_WINNER_ROUTE_ID, unicode, DLT id from WINNER_SMS_TEMPLATE_ID');
  delete process.env.MSGCLUB_WINNER_ROUTE_ID;
  check(winnerSmsConfig().route_id === '1', 'route falls back to MSGCLUB_ROUTE_ID');
  const keepId = process.env.WINNER_SMS_TEMPLATE_ID;
  process.env.WINNER_SMS_TEMPLATE_ID = '';
  process.env.MSGCLUB_WINNER_DLT_TEMPLATE_ID = '1177179750642076885';
  process.env.WINNER_SMS_DLT_TEMPLATE_ID = '1177179750642076885';
  let c = winnerSmsConfig();
  check(!c.enabled && c.reason === 'NOT_CONFIGURED' && c.template_id === '' && c.missing.includes('WINNER_SMS_TEMPLATE_ID'), 'WINNER_SMS_TEMPLATE_ID empty -> refused (old keys MSGCLUB_WINNER_DLT_TEMPLATE_ID / WINNER_SMS_DLT_TEMPLATE_ID not read)', c.problems.join(' '));
  delete process.env.MSGCLUB_WINNER_DLT_TEMPLATE_ID;
  delete process.env.WINNER_SMS_DLT_TEMPLATE_ID;
  process.env.WINNER_SMS_TEMPLATE_ID = '1177179663944744225';
  c = winnerSmsConfig();
  check(!c.enabled && c.reason === 'NOT_CONFIGURED' && /1177179663944744225.*1177179750642076885/.test(c.problems.join(' ')), 'old template id 1177179663944744225 -> refused (text is the new template)', c.problems.join(' '));
  process.env.WINNER_SMS_TEMPLATE_ID = keepId;
  const keep = process.env.WINNER_PRIZE_COLLECTION_DATE;
  process.env.WINNER_PRIZE_COLLECTION_DATE = '';
  process.env.WINNER_SMS_COLLECTION_DATE = '25/12/2026';
  const nc = winnerSmsConfig();
  check(!nc.enabled && nc.reason === 'NOT_CONFIGURED' && nc.missing.join() === 'WINNER_PRIZE_COLLECTION_DATE' && /WINNER_PRIZE_COLLECTION_DATE/.test(nc.problems.join(' ')), 'collection date missing -> NOT_CONFIGURED (names the key; old WINNER_SMS_COLLECTION_DATE not read)');
  delete process.env.WINNER_SMS_COLLECTION_DATE;
  process.env.WINNER_PRIZE_COLLECTION_DATE = 'Saturday the 25th of December 2026 at noon';
  const lc = winnerSmsConfig();
  check(!lc.enabled && lc.reason === 'NOT_CONFIGURED' && /longer than/.test(lc.problems.join(' ')), 'collection date over 30 characters -> refused (never cut a date)');
  process.env.WINNER_PRIZE_COLLECTION_DATE = keep;
}

/** In-memory stand-in for the winner_sms_log queries the service runs. */
function fakePool() {
  const rows: any[] = [];
  let id = 0;
  const pool: any = {
    rows,
    async query(sql: string, params: any[] = []) {
      const s = sql.replace(/\s+/g, ' ').trim();
      if (s.startsWith('CREATE TABLE')) return [{}];
      if (s.startsWith('SELECT COLUMN_NAME')) return [[{ c: 'provider_message_id' }, { c: 'provider_raw' }]];
      if (s.startsWith('INSERT INTO winner_sms_log')) {
        const kind = /VALUES \('TEST'/.test(s) ? 'TEST' : 'WINNER';
        const status = /'FAILED'/.test(s.split('VALUES')[1]) ? 'FAILED' : 'SENDING';
        const r: any = { id: ++id, kind, status, winner_id: kind === 'WINNER' ? params[0] : null, created_at: new Date() };
        if (kind === 'WINNER' && status === 'SENDING' && rows.some((x) => x.winner_id === r.winner_id && x.status === 'SENDING')) {
          throw Object.assign(new Error('dup'), { code: 'ER_DUP_ENTRY' });
        }
        rows.push(r);
        return [{ insertId: r.id }];
      }
      if (s.startsWith('UPDATE winner_sms_log SET status = ?')) {
        const r = rows.find((x) => x.id === params[params.length - 1]);
        Object.assign(r, { status: params[0], provider_code: params[1], provider_response: params[2], provider_message_id: params[3], provider_raw: params[4], sent_at: params[0] === 'SENT' ? new Date() : null });
        return [{}];
      }
      if (s.startsWith("UPDATE winner_sms_log SET status = 'FAILED'")) return [{}];
      if (s.startsWith('SELECT id, sent_at FROM winner_sms_log')) {
        const r = rows.filter((x) => x.winner_id === params[0] && x.kind === 'WINNER' && x.status === 'SENT' && x.id !== params[1]).pop();
        return [[r].filter(Boolean)];
      }
      if (s.startsWith('SELECT sent_at FROM winner_sms_log')) return [[rows.find((x) => x.id === params[0])]];
      if (s.startsWith('DELETE FROM winner_sms_log')) { const i = rows.findIndex((x) => x.id === params[0]); if (i >= 0) rows.splice(i, 1); return [{}]; }
      if (s.startsWith('SELECT winner_id,')) {
        const out: any[] = [];
        for (const wid of params) {
          const mine = rows.filter((x) => x.winner_id === wid && x.kind === 'WINNER');
          if (!mine.length) continue;
          const sent = mine.filter((x) => x.status === 'SENT');
          out.push({ winner_id: wid, sent_count: sent.length, last_sent_at: sent.length ? sent[sent.length - 1].sent_at : null, attempts: mine.length, last_status: mine[mine.length - 1].status, last_response: mine[mine.length - 1].provider_response || '' });
        }
        return [out];
      }
      throw new Error('unexpected SQL: ' + s.slice(0, 80));
    },
  };
  return pool;
}

// every winner is still declared unless a test says otherwise (the real lookup is getAdminWinner)
const reverted = new Set<number>();
setWinnerSmsEligibility(async (_pool, id) => (reverted.has(id) ? null : { id }));

const calls: any[] = [];
setWinnerSmsProvider(async (p) => {
  calls.push(p);
  return { success: true, responseCode: '3001', requestId: `REQ${calls.length}`, raw: `{"responseCode":"3001","response":"REQ${calls.length}"}` };
});

async function partD() {
  console.log('D. send rules (gateway mocked)');
  const NOON = IST(2026, 12, 8, 12, 0);
  setWinnerSmsClock(() => NOON);
  // flags off -> nothing sent
  for (const [en, dis, name] of [['false', 'false', 'WINNER_NOTIFICATIONS_ENABLED=false'], ['true', 'true', 'NOTIFICATIONS_DISABLED=true'], ['', '', 'flags missing']]) {
    flags(en, dis);
    const pool = fakePool();
    calls.length = 0;
    const r = await sendWinnerSms(pool, W, { adminId: 1 });
    const t = await sendTestSms(pool, W, '9876543210', 1);
    check(r.outcome === 'DISABLED' && t.outcome === 'DISABLED' && calls.length === 0 && pool.rows.length === 0, `${name}: nothing sent, nothing logged`);
  }
  // global kill switch also stops the real gateway function
  flags('true', 'true');
  requests.length = 0;
  const g = await sendTemplateSms({ mobile: '9921221009', message: 'x', templateId: '1', contentType: 'unicode' });
  check(!g.success && requests.length === 0, 'NOTIFICATIONS_DISABLED=true: gateway function sends nothing');

  flags('true', 'false');
  let pool = fakePool();
  calls.length = 0;
  const r1 = await sendWinnerSms(pool, W, { adminId: 1 });
  const row = pool.rows[0];
  check(r1.outcome === 'SENT' && calls.length === 1 && calls[0].message === renderWinnerSms(W, SETTINGS) && calls[0].contentType === 'unicode' && calls[0].templateId === '1177179750642076885', 'flags on: sent once, exact text, unicode, DLT id');
  check(row.provider_message_id === 'REQ1' && /REQ1/.test(row.provider_raw) && row.provider_response === 'REQ1' && row.status === 'SENT', 'winner_sms_log keeps the MsgClub message id + raw response');
  check(r1.parts === smsPartCount(r1.message || '') && r1.message_id === 'REQ1', 'result carries part count + message id');
  const r2 = await sendWinnerSms(pool, W, { adminId: 1 });
  check(r2.outcome === 'ALREADY_SENT' && calls.length === 1, 'no accidental duplicate');
  reverted.add(4242);
  const rv = await sendWinnerSms(pool, { ...W, id: 4242 }, { adminId: 1, resend: true });
  check(rv.outcome === 'FAILED' && rv.refused === true && rv.error === NOT_ELIGIBLE && calls.length === 1 && !pool.rows.some((x: any) => x.winner_id === 4242), 'reverted winner (read again before sending): never sent, nothing logged');

  // quiet hours: 21:00 - 08:59 IST
  check(quietUntil(IST(2026, 12, 8, 20, 59)) === null && quietUntil(IST(2026, 12, 8, 9, 0)) === null, '09:00 and 20:59 IST: allowed');
  check(quietUntil(IST(2026, 12, 8, 21, 0))?.getTime() === IST(2026, 12, 9, 9, 0), '21:00 IST -> next day 09:00');
  check(quietUntil(IST(2026, 12, 9, 2, 30))?.getTime() === IST(2026, 12, 9, 9, 0), '02:30 IST -> same day 09:00');
  let now = IST(2026, 12, 8, 22, 15);
  setWinnerSmsClock(() => now);
  _resetSmsJobsForTests();
  pool = fakePool();
  calls.length = 0;
  const W2 = { ...W, id: 900 };
  const q1 = await sendWinnerSms(pool, W2, { adminId: 1 });
  const q2 = await sendWinnerSms(pool, W2, { adminId: 1 });
  const qt = await sendTestSms(pool, W2, '9876543210', 1);
  check(q1.outcome === 'SCHEDULED' && q1.scheduled_for === new Date(IST(2026, 12, 9, 9, 0)).toISOString() && calls.length === 0 && pool.rows.length === 0, '22:15 IST: winner SMS SCHEDULED for 9 AM, nothing sent');
  check(q2.outcome === 'SCHEDULED' && qt.outcome === 'SCHEDULED' && scheduledSmsWinners().size === 1, 'queued once per winner; test SMS queued too');
  const st = await smsStatusFor(pool, [900]);
  check(st.get(900)?.state === 'SCHEDULED' && st.get(900)?.scheduled_for === q1.scheduled_for, 'status shows "Scheduled" (9 AM)');
  check(winnerSmsConfig().quiet_now && winnerSmsConfig().resumes_at === q1.scheduled_for, 'config tells the UI it is quiet now');
  check((await drainQueue()) === 0 && calls.length === 0, 'still quiet: queue not sent');
  now = IST(2026, 12, 9, 9, 0);
  const n = await drainQueue();
  check(n === 2 && calls.length === 2 && pool.rows.filter((x: any) => x.status === 'SENT').length === 2, 'at 9 AM: queued winner + test SMS sent');
  check((await smsStatusFor(pool, [900])).get(900)?.state === 'SENT' && scheduledSmsWinners().size === 0, 'after 9 AM: winner SENT, queue empty');

  // bulk job in quiet hours waits, then runs
  now = IST(2026, 12, 9, 23, 0);
  _resetSmsJobsForTests();
  pool = fakePool();
  calls.length = 0;
  const ws = [1, 2, 3].map((i) => ({ ...W, id: 1000 + i, customer_mobile: `98220120${10 + i}` }));
  const job = startSmsJob(pool, { prizeId: 3, winners: ws, includeSent: false, adminId: 1 });
  await new Promise((r) => setTimeout(r, 150));
  let j = getSmsJob(job.id)!;
  check(job.status === 'SCHEDULED' && j.status === 'SCHEDULED' && j.scheduled_for === new Date(IST(2026, 12, 10, 9, 0)).toISOString() && calls.length === 0, '23:00 IST: bulk job SCHEDULED for 9 AM, nothing sent');
  check((await smsStatusFor(pool, ws.map((w) => w.id))).get(1002)?.state === 'SCHEDULED', 'job winners show Scheduled');
  let threw = false;
  try { startSmsJob(pool, { prizeId: 3, winners: ws, includeSent: false }); } catch (e: any) { threw = e.code === 'JOB_RUNNING'; }
  check(threw, 'a scheduled job blocks a second job');
  now = IST(2026, 12, 10, 9, 0);
  for (let i = 0; i < 100 && getSmsJob(job.id)!.status !== 'DONE'; i++) await new Promise((r) => setTimeout(r, 50));
  j = getSmsJob(job.id)!;
  check(j.status === 'DONE' && j.sent === 3 && calls.length === 3, `at 9 AM the job runs: ${j.sent} sent`);
  setWinnerSmsClock(null);
  _resetSmsJobsForTests();
}

async function partF() {
  console.log('F. contact = dealer (shop) number');
  const shopW = { ...W, shop_contact: '+91 99700 11223' };
  check(winnerSmsContact(shopW, '9876543210').number === '9970011223' && winnerSmsContact(shopW, '9876543210').source === 'shop', "dealer's number used (10 digits, +91 dropped), env ignored");
  const text = renderWinnerSms(shopW, SETTINGS);
  check(text.endsWith('डीलर संपर्क: 9970011223 धनलक्ष्मी महा इव्हेंट्स – Dhanlakshmi Mahaevents'), 'last variable = dealer number', text.slice(-50));
  for (const bad of ['', null, '12345', '99700 1122', 'N/A', '5970011223']) {
    const c = winnerSmsContact({ shop_contact: bad as any }, '+91 98765 43210');
    if (c.number !== '9876543210' || c.source !== 'fallback') { check(false, `invalid shop number ${JSON.stringify(bad)} -> fallback`, JSON.stringify(c)); return; }
  }
  check(true, 'shop number missing / invalid -> WINNER_SMS_CONTACT_NUMBER fallback');
  check(winnerSmsContact({ shop_contact: '' }, '').number === '' && winnerSmsContact({ shop_contact: '' }, '').source === '', 'neither -> no contact');

  const keep = process.env.WINNER_SMS_CONTACT_NUMBER;
  process.env.WINNER_SMS_CONTACT_NUMBER = '';
  flags('true', 'false');
  check(winnerSmsConfig().enabled && winnerSmsConfig().missing.length === 0, 'WINNER_SMS_CONTACT_NUMBER is optional (SMS still enabled)');
  setWinnerSmsClock(() => IST(2026, 12, 8, 12, 0));
  _resetSmsJobsForTests();
  let pool = fakePool();
  calls.length = 0;
  const ok = await sendWinnerSms(pool, { ...W, id: 2001, shop_contact: '9970011223' }, { adminId: 1 });
  check(ok.outcome === 'SENT' && calls.length === 1 && calls[0].message.endsWith('डीलर संपर्क: 9970011223 धनलक्ष्मी महा इव्हेंट्स – Dhanlakshmi Mahaevents'), 'no env fallback: shop number sent');
  const pv = winnerSmsMessage({ ...W, shop_contact: '9970011223' }, winnerSmsConfig());
  check(pv.contact === '9970011223' && pv.contact_source === 'shop', 'server preview reports the contact + its source');
  pool = fakePool();
  calls.length = 0;
  const none = await sendWinnerSms(pool, { ...W, id: 2002, shop_contact: 'N/A' }, { adminId: 1 });
  check(none.outcome === 'FAILED' && /No dealer contact/.test(none.error || '') && calls.length === 0 && pool.rows[0]?.status === 'FAILED', 'no shop number and no fallback: not sent, logged FAILED');
  const t = await sendTestSms(pool, { ...W, shop_contact: '' }, '9876543210', 1);
  check(t.outcome === 'FAILED' && calls.length === 0, 'test SMS also refused without a contact');
  process.env.WINNER_SMS_CONTACT_NUMBER = keep;
  setWinnerSmsClock(null);
}

async function partE() {
  console.log('E. coupon SMS unchanged');
  flags('false', 'false');
  requests.length = 0;
  process.env.MSGCLUB_TMID = '1177179195827408749';
  const r = await sendCouponSms({ customerName: 'Ramesh', couponCode: 'DMH0FHW9K', mobile: '9921221009', shopName: 'BIG BOSS', downloadUrl: 'https://x.y/c' } as any);
  const p = requests[0]?.params || {};
  check(r.success && requests.length === 1 && p.tmid === '1177179195827408749' && p.routeId === '1' && p.smsContentType === 'english', 'coupon SMS: own template, route 1, english', JSON.stringify({ ...p, AUTH_KEY: '***' }));
}

(async () => {
  partA();
  partB();
  await partC();
  await partD();
  await partF();
  await partE();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
