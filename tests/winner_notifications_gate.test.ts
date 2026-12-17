/**
 * WINNER_NOTIFICATIONS_ENABLED gate test (TEST DB ONLY; never reaches a real gateway).
 *
 * Run:  npx tsx tests/winner_notifications_gate.test.ts
 *
 * Every outbound HTTP request is captured and rejected by an axios interceptor installed
 * before anything else, and the gateway URLs point at *.invalid hosts, so no message can
 * leave this machine even if a check fails.
 *
 * Checks:
 *  1. Flag missing/false -> winner sender is NOT called; row recorded with status BLOCKED.
 *  2. Flag true          -> winner sender IS called; row recorded with status SENT.
 *  3. Flag true, no approved sender -> FAILED (nothing sent).
 *  4. Flag false does NOT block coupon-issuance SMS (MSGClub) or WhatsApp (AiSensy):
 *     both still attempt their gateway call (captured by the interceptor).
 *  5. Static check: no draw/winner module imports the SMS/WhatsApp services or calls a gateway,
 *     and no Fidexon/legacy sender remains in server.ts.
 */
import 'dotenv/config';
import fs from 'fs';
import axios from 'axios';
import mysql from 'mysql2/promise';

const REQUIRED_DB = 'dhanlakshmi_local_test';
let failures = 0;
const results: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  results.push(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

// ---- network safety net FIRST ----
const captured: string[] = [];
axios.interceptors.request.use((config) => {
  captured.push(String(config.url));
  return Promise.reject(new Error('TEST_INTERCEPTED_NO_NETWORK'));
});
process.env.NOTIFICATIONS_DISABLED = 'false';
process.env.MSGCLUB_AUTH_KEY = 'test-dummy-key';
process.env.MSGCLUB_ENDPOINT = 'http://msgclub-test.invalid/send';
process.env.AISENSY_API_KEY = 'test-dummy-key';
process.env.AISENSY_API_URL = 'http://aisensy-test.invalid/api';
process.env.AISENSY_DRY_RUN = 'false';

async function main() {
  const url = String(process.env.DATABASE_URL || '').replace(/^"|"$/g, '');
  const u = new URL(url);
  if (u.pathname.replace(/^\//, '') !== REQUIRED_DB || !['127.0.0.1', 'localhost'].includes(u.hostname)) {
    throw new Error(`Refusing to run: DATABASE_URL must point to localhost/${REQUIRED_DB}`);
  }
  const pool = mysql.createPool({ uri: url, connectionLimit: 4 });
  const { sendWinnerNotification } = await import('../src/server/winnerNotificationService');
  const { sendCouponSms } = await import('../src/server/smsService');
  const { sendAiSensyCouponWhatsApp } = await import('../src/server/whatsappService');
  const tag = `ZZTN${Date.now().toString().slice(-7)}`;

  try {
    // 1. flag missing -> BLOCKED, sender not called
    delete process.env.WINNER_NOTIFICATIONS_ENABLED;
    let called = 0;
    const r1 = await sendWinnerNotification(pool, {
      winnerId: null, customerId: null, channel: 'WHATSAPP', template: `${tag}_T1`,
      payload: { mobile: '9999999999', message: 'test' }, send: async () => { called++; return { success: true }; },
    });
    const [[row1]]: any = await pool.query('SELECT status, sent_at, payload FROM winner_notifications_pending WHERE id = ?', [r1.pendingId]);
    check('T1: flag missing -> sender not called', called === 0);
    check('T1: recorded as BLOCKED with payload', r1.status === 'BLOCKED' && row1?.status === 'BLOCKED' && row1?.sent_at === null && !!row1?.payload);

    process.env.WINNER_NOTIFICATIONS_ENABLED = 'false';
    const r1b = await sendWinnerNotification(pool, { channel: 'SMS', template: `${tag}_T1b`, payload: {}, send: async () => { called++; } });
    check('T1b: flag=false -> BLOCKED, sender not called', r1b.status === 'BLOCKED' && called === 0);

    // 2. flag true -> SENT
    process.env.WINNER_NOTIFICATIONS_ENABLED = 'true';
    const r2 = await sendWinnerNotification(pool, { channel: 'WHATSAPP', template: `${tag}_T2`, payload: {}, send: async () => { called++; return { success: true }; } });
    const [[row2]]: any = await pool.query('SELECT status, sent_at FROM winner_notifications_pending WHERE id = ?', [r2.pendingId]);
    check('T2: flag=true -> sender called once, SENT recorded with sent_at', called === 1 && row2?.status === 'SENT' && row2?.sent_at !== null);

    // 3. flag true, no sender -> FAILED
    const r3 = await sendWinnerNotification(pool, { channel: 'WHATSAPP', template: `${tag}_T3`, payload: {} });
    check('T3: flag=true but no approved sender -> FAILED', r3.status === 'FAILED' && !r3.sent);

    // 4. coupon-issuance messages unaffected by WINNER_NOTIFICATIONS_ENABLED=false
    process.env.WINNER_NOTIFICATIONS_ENABLED = 'false';
    captured.length = 0;
    const sms = await sendCouponSms({ mobile: '9999999999', customerName: 'Test', couponCode: 'DMTEST001', shopName: 'Shop', downloadUrl: 'http://x.invalid/dl' } as any);
    check('T4: coupon SMS still attempts gateway when winner flag=false', captured.some((c) => c.includes('msgclub-test.invalid')), `result=${JSON.stringify(sms).slice(0, 80)}`);
    captured.length = 0;
    const wa = await sendAiSensyCouponWhatsApp({ mobile: '9999999999', customerName: 'Test', couponCode: 'DMTEST001', shopName: 'Shop' } as any);
    check('T4: coupon WhatsApp still attempts gateway when winner flag=false', captured.some((c) => c.includes('aisensy-test.invalid')), `result=${JSON.stringify(wa).slice(0, 80)}`);

    // 5. static checks
    const drawModules = ['src/server/luckyDrawService.ts', 'src/server/drawWorkflowService.ts', 'src/server/drawRevertService.ts'];
    const offenders = drawModules.filter((f) => /smsService|whatsappService|axios|sendCouponSms|sendAiSensy/.test(fs.readFileSync(f, 'utf8')));
    check('T5: draw/winner modules import no messaging service or HTTP client', offenders.length === 0, offenders.join(','));
    const server = fs.readFileSync('server.ts', 'utf8');
    check('T5: no Fidexon / legacy raw-IP sender / test-whatsapp route in server.ts',
      !/fidexon/i.test(server) && !/195\.201\.12\.47/.test(server) && !/\/api\/test-whatsapp/.test(server) && !/sendWhatsApp\(/.test(server));
    // The legacy winner paths (and their messages) were removed: winners come only from the V2-LOAN draw.
    const legacyRoutes = ['/api/draw/execute"', '/api/draw/batch"', '/api/admin/generate-prize-winners', '/api/draw/preview/'].filter((r) => server.includes(r));
    check('T5: legacy winner routes removed from server.ts', legacyRoutes.length === 0, legacyRoutes.join(','));
  } finally {
    await pool.query('DELETE FROM winner_notifications_pending WHERE template LIKE ?', [`${tag}%`]);
    await pool.end();
  }
}

main()
  .then(() => { console.log(results.join('\n')); console.log(failures === 0 ? '\nALL PASSED' : `\n${failures} FAILED`); process.exit(failures ? 1 : 0); })
  .catch((e) => { console.log(results.join('\n')); console.error('FATAL:', e?.message || e); process.exit(1); });
