/**
 * NEXT on the Winners Declared screen: POST /api/draw/batch/reveal-finished (needs the test server).
 *
 * The live snapshot of a finished batch must be cleared by a draw-key operator token (role draw_operator),
 * every synced screen must get CLEAR_LIVE_SCREEN { batchId }, a reconnect / reload must not get the winners
 * back, and a newer draw on the live stage must not be cleared by a late NEXT for an older batch.
 * No database rows are written (the live snapshot is in memory).
 *
 * Run (server on :5002): node tests/draw_next_reveal_finished.test.cjs
 */
const http = require('http');
const jwt = require('jsonwebtoken');
const { io } = require('socket.io-client');
require('dotenv').config();

const JWT_SECRET = process.env.JWT_SECRET || 'super_secret_jwt_key_for_dhanlakshmi';
const PORT = Number(process.env.PORT || 5002);
const BASE = `http://127.0.0.1:${PORT}`;

let passed = 0;
let failed = 0;
function assert(cond, msg) {
  if (cond) {
    console.log(`  ✅ [PASS] ${msg}`);
    passed++;
  } else {
    console.error(`  ❌ [FAIL] ${msg}`);
    failed++;
  }
}

function request(method, path, token, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: PORT,
        path,
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
        },
        timeout: 15000,
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(data); } catch { /* not json */ }
          resolve({ status: res.statusCode, body: json });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('request timeout')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function connect(token) {
  return new Promise((resolve, reject) => {
    const events = [];
    const s = io(BASE, { auth: { token }, transports: ['websocket'], reconnection: false, timeout: 8000 });
    s.onAny((name, data) => events.push({ name, data }));
    s.once('connect', () => resolve({ s, events }));
    s.once('connect_error', reject);
  });
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function completedBody(batchId, level) {
  const winner = {
    id: null,
    customer_name: 'Test Winner',
    customer_mobile: '9999999999',
    coupon_id: `CPN-${batchId}`,
    loan_number: 'LN-TEST-NEXT-1',
    prize_name: `${level} Test Prize`,
  };
  return {
    batchId,
    drawLevel: level,
    scopeName: `NEXT test ${level}`,
    scopeId: 999999,
    totalWinnersCount: 1,
    winners: [winner],
    featuredWinner: winner,
    wheelSegments: [],
    winningIndex: 0,
  };
}

(async () => {
  const operatorToken = jwt.sign(
    { id: 1, role: 'draw_operator', isSuperAdmin: false, username: 'Draw Operator', scope: 'draw_operator' },
    JWT_SECRET,
    { expiresIn: '1h' }
  );
  const adminToken = jwt.sign({ id: 1, role: 'admin' }, JWT_SECRET, { expiresIn: '1h' });
  const sockets = [];

  try {
    // Start from an empty live stage (other suites may have left a snapshot in server memory)
    const reset = await request('POST', '/api/draw/clear', adminToken, {});
    assert(reset.status === 200, `live stage reset by admin before the test (got ${reset.status})`);

    console.log('--- 1. Auth & validation ---');
    const noAuth = await request('POST', '/api/draw/batch/reveal-finished', null, { batchId: 'X' });
    assert(noAuth.status === 401, `reveal-finished without token is refused (got ${noAuth.status})`);
    const adminRejected = await request('POST', '/api/draw/batch/reveal-finished', adminToken, { batchId: 'X' });
    assert(adminRejected.status === 403, `reveal-finished refuses admin-only token (got ${adminRejected.status})`);
    const socketAdminRejected = await connect(adminToken).then(() => false).catch(() => true);
    assert(socketAdminRejected, 'Socket.IO handshake refuses admin-only token without draw_operator login');
    const noBatch = await request('POST', '/api/draw/batch/reveal-finished', operatorToken, {});
    assert(noBatch.status === 400, `reveal-finished without batchId is 400 (got ${noBatch.status})`);

    // Levels: Silver (BSM), Gold (ASM), Platinum (RSM), Diamond (ZSM main) and Thar (ZSM sub-draw)
    const levels = ['BSM', 'ASM', 'RSM', 'ZSM', 'ZSM'];
    let n = 0;
    for (const level of levels) {
      n++;
      const batchId = `TEST-NEXT-${Date.now()}-${n}`;
      console.log(`--- 2.${n} ${level}${n === 5 ? ' (Thar)' : ''}: winners shown, then NEXT ---`);

      // Operator window + a second synced window + the live screen (draw_operator)
      const opWin = await connect(operatorToken);
      const syncWin = await connect(operatorToken);
      const liveWin = await connect(operatorToken);
      sockets.push(opWin.s, syncWin.s, liveWin.s);

      const done = await request('POST', '/api/draw/batch/completed', operatorToken, completedBody(batchId, level));
      assert(done.status === 200 && done.body?.success, `batch completed broadcast accepted (got ${done.status})`);
      const ls1 = await request('GET', '/api/draw/live-state', operatorToken);
      assert(ls1.body?.liveState?.batchId === batchId && ls1.body.liveState.isBatchCompleted === true, 'live snapshot says winners showing for this batch');

      const t0 = Date.now();
      const fin = await request('POST', '/api/draw/batch/reveal-finished', operatorToken, { batchId });
      const ms = Date.now() - t0;
      assert(fin.status === 200 && fin.body?.success && fin.body.cleared === true, `draw-operator NEXT clears the reveal (got ${fin.status})`);
      assert(ms < 1000, `reveal-finished answers in under 1 s (${ms} ms)`);

      await wait(300);
      for (const [name, w] of [['operator', opWin], ['synced window', syncWin], ['live screen', liveWin]]) {
        const clear = w.events.find((e) => e.name === 'CLEAR_LIVE_SCREEN');
        assert(Boolean(clear) && clear.data?.batchId === batchId, `${name} receives CLEAR_LIVE_SCREEN { batchId }`);
      }

      const ls2 = await request('GET', '/api/draw/live-state', operatorToken);
      assert(ls2.status === 200 && ls2.body?.liveState === null, 'live snapshot is cleared (a reload gets no winners back)');

      // Reload / reconnect: the new socket must not be sent the winners again
      const reload = await connect(operatorToken);
      sockets.push(reload.s);
      reload.s.emit('REQUEST_LIVE_STATE');
      await wait(400);
      assert(!reload.events.some((e) => e.name === 'SYNC_LIVE_STATE'), 'reconnecting screen gets no SYNC_LIVE_STATE for the finished batch');

      for (const s of [opWin.s, syncWin.s, liveWin.s, reload.s]) s.disconnect();
    }

    console.log('--- 3. A late NEXT never clears a NEWER draw ---');
    {
      const older = `TEST-NEXT-OLD-${Date.now()}`;
      const newer = `TEST-NEXT-NEW-${Date.now()}`;
      await request('POST', '/api/draw/batch/completed', operatorToken, completedBody(older, 'ASM'));
      await request('POST', '/api/draw/batch/completed', operatorToken, completedBody(newer, 'ASM'));
      const swapped = await request('GET', '/api/draw/live-state', operatorToken);
      assert(swapped.body?.liveState?.batchId === newer, 'a completion for another batch replaces the old snapshot');
      const w = await connect(operatorToken);
      sockets.push(w.s);
      const late = await request('POST', '/api/draw/batch/reveal-finished', operatorToken, { batchId: older });
      assert(late.status === 200 && late.body?.cleared === false, 'NEXT for an older batch does not clear the newer one');
      await wait(300);
      assert(!w.events.some((e) => e.name === 'CLEAR_LIVE_SCREEN'), 'no CLEAR_LIVE_SCREEN is sent for it');
      const ls = await request('GET', '/api/draw/live-state', operatorToken);
      assert(ls.body?.liveState?.batchId === newer, 'newer draw is still on the live stage');
      // Tidy up the in-memory snapshot
      await request('POST', '/api/draw/batch/reveal-finished', operatorToken, { batchId: newer });
      w.s.disconnect();
    }
  } catch (err) {
    console.error('Unexpected error:', err);
    failed++;
  } finally {
    for (const s of sockets) {
      try { s.disconnect(); } catch { /* ignore */ }
    }
  }

  console.log(`\nRESULTS: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
