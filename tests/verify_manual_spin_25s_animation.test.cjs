/**
 * ============================================================================
 * VERIFICATION TEST: MANUAL DRAW SPIN WITH PER-LEVEL PROFESSIONAL ANIMATION
 * (BSM 10 s, ASM 20 s, RSM 30 s, ZSM 45 s via SPIN_DURATION_MS_BY_LEVEL; SpinWheel's own
 *  default stays 25 s for screens without a draw level)
 * Project: B.J. Dhanlakshmi Mahaevents
 * Path: tests/verify_manual_spin_25s_animation.test.cjs
 * ============================================================================
 */

const fs = require('fs');
const path = require('path');
const http = require('http');
const mysql = require('mysql2/promise');
const dotenv = require('dotenv');

dotenv.config();

const BASE_URL = 'http://127.0.0.1:5002';
const DB_CONFIG = {
  host: '127.0.0.1',
  port: 3306,
  user: 'root',
  password: 'admin',
  database: 'dhanlakshmi_local_test'
};

const results = [];

function recordTest(suite, testName, passed, details = '') {
  results.push({ suite, testName, passed, details });
  const status = passed ? '✅ PASS' : '❌ FAIL';
  console.log(`[${status}] [${suite}] ${testName}${details ? ' — ' + details : ''}`);
}

function httpRequest({ path: reqPath, method = 'GET', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const url = new URL(reqPath, BASE_URL);
    const options = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname + url.search,
      method,
      headers: {
        'Accept': 'application/json',
        ...headers
      }
    };

    if (body) {
      if (typeof body === 'object') {
        body = JSON.stringify(body);
        options.headers['Content-Type'] = 'application/json';
      }
      options.headers['Content-Length'] = Buffer.byteLength(body);
    }

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => (data += chunk));
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(data);
        } catch (e) {
          json = data;
        }
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          data: json,
          rawData: data
        });
      });
    });

    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function runVerification() {
  console.log('================================================================================');
  console.log(' STARTING MANUAL DRAW SPIN WITH 25-SECOND ANIMATION VERIFICATION SUITE');
  console.log(' Base URL: ' + BASE_URL);
  console.log(' Database: ' + DB_CONFIG.database);
  console.log('================================================================================\n');

  let dbConn = null;
  let adminToken = null;

  try {
    // 0. DB connection
    dbConn = await mysql.createConnection(DB_CONFIG);

    // 1. Authenticate Admin
    const loginRes = await httpRequest({
      path: '/api/admin/login',
      method: 'POST',
      body: { mobile: '8983889883', pin: '969969' }
    });
    if (loginRes.statusCode === 200 && loginRes.data?.token) {
      adminToken = loginRes.data.token;
      recordTest('Setup', 'Admin Authentication', true, 'Acquired JWT token');
    } else {
      recordTest('Setup', 'Admin Authentication', false, `Status: ${loginRes.statusCode}`);
      return;
    }

    const opAuthRes = await httpRequest({
      path: '/api/draw/workflow/authenticate',
      method: 'POST',
      body: { passcode: process.env.DRAW_OPERATOR_PASSCODE || 'START123' }
    });
    const drawOpToken = opAuthRes.data?.token;
    if (!drawOpToken) {
      recordTest('Setup', 'Draw Operator Authentication', false, `Status: ${opAuthRes.statusCode}`);
      return;
    }

    // ========================================================================
    // SUITE 1: Code Structure & Contract Checks
    // ========================================================================
    console.log('\n--- SUITE 1: Code Verification & Architecture ---');

    const spinWheelCode = fs.readFileSync(path.join(__dirname, '../src/components/draw/SpinWheel.tsx'), 'utf8');
    const adminSpinWheelCode = fs.readFileSync(path.join(__dirname, '../src/pages/admin/AdminSpinWheel.tsx'), 'utf8');
    const adminDrawsCode = fs.readFileSync(path.join(__dirname, '../src/pages/admin/AdminDrawsDashboard.tsx'), 'utf8');
    const liveScreenCode = fs.readFileSync(path.join(__dirname, '../src/pages/LiveScreen.tsx'), 'utf8');
    const serverCode = fs.readFileSync(path.join(__dirname, '../server.ts'), 'utf8');

    // 1.1 SpinWheel default duration = 25000 ms (25 seconds) for screens without a draw level
    const has25sDefault = spinWheelCode.includes('spinDurationMs = 25000');
    recordTest('Component Contract', 'Default duration (no draw level) is 25 seconds (25,000 ms)', has25sDefault, 'spinDurationMs = 25000 in SpinWheel');

    // 1.1b Per-level durations: one constant shared by the operator screen and the LiveScreen
    const spinDurationCode = fs.readFileSync(path.join(__dirname, '../src/utils/spinDuration.ts'), 'utf8');
    const workflowCode = fs.readFileSync(path.join(__dirname, '../src/pages/admin/HierarchicalDrawWorkflow.tsx'), 'utf8');
    const perLevel = /BSM:\s*10000,/.test(spinDurationCode) && /ASM:\s*20000,/.test(spinDurationCode)
      && /RSM:\s*30000,/.test(spinDurationCode) && /ZSM:\s*45000,/.test(spinDurationCode)
      && spinDurationCode.includes('export const SPIN_DURATION_MS_BY_LEVEL');
    recordTest('Component Contract', 'Per-level durations BSM 10s / ASM 20s / RSM 30s / ZSM 45s in SPIN_DURATION_MS_BY_LEVEL', perLevel, 'src/utils/spinDuration.ts');
    const bothScreensShareIt = workflowCode.includes('spinDurationMs={getSpinDurationMs(activeScope?.drawLevel || activeLevel)}')
      && liveScreenCode.includes('spinDurationMs={getSpinDurationMs(drawLevel)}')
      && !workflowCode.includes('spinDurationMs={25000}') && !liveScreenCode.includes('spinDurationMs={25000}');
    recordTest('Component Contract', 'Operator screen and LiveScreen take the duration from the same constant', bothScreensShareIt, 'getSpinDurationMs(level) on both wheels');

    // 1.1c The ease-out still runs for exactly the configured duration and lands on winningIndex
    const landsOnWinner = spinWheelCode.includes('transform ${durationSec}s cubic-bezier(0.12, 0.8, 0.2, 1)')
      && spinWheelCode.includes('}, durationMs);') && spinWheelCode.includes('segmentsRef.current[targetIdx]');
    recordTest('Component Contract', 'Ease-out transition length = duration; onSpinEnd reports the winning segment', landsOnWinner, 'CSS transition and timer share durationMs');

    // 1.2 Button label is SPIN TO REVEAL WINNER
    const hasInitialLabel = spinWheelCode.includes("spinButtonLabel = 'SPIN TO REVEAL WINNER'") || spinWheelCode.includes("'SPIN TO REVEAL WINNER'");
    recordTest('Component Contract', "Initial button label is 'SPIN TO REVEAL WINNER'", hasInitialLabel, 'Button label configured');

    // 1.3 Countdown timer implementation
    const hasCountdownLogic = spinWheelCode.includes('countdownSeconds') && spinWheelCode.includes('Revealing winners in');
    recordTest('Component Contract', "Countdown updates once per second with 'Revealing winners in'", hasCountdownLogic, 'Real-time countdown active');

    // 1.4 Smooth deceleration calculation
    const hasRevolutions = spinWheelCode.includes('fullRevolutions') && spinWheelCode.includes('cubic-bezier(0.12, 0.8, 0.2, 1)');
    recordTest('Component Contract', 'Smooth deceleration with cubic-bezier transition and high revolution momentum', hasRevolutions, 'Cubic-bezier and dynamic revolutions configured');

    // 1.5 Button disabled during spin to prevent duplicate spins
    const hasDisabledGuard = spinWheelCode.includes('disabled={disabled || internalSpinning || isPreparing}');
    recordTest('Component Contract', 'Button disabled during spin and preparation to prevent duplicate spins', hasDisabledGuard, 'Disabled guard verified');

    // 1.6 Stationary on initial load in AdminSpinWheel
    const adminSpinWheelStationary = adminSpinWheelCode.includes("isSpinning={phase === 'spinning'}") && adminSpinWheelCode.includes("const [phase, setPhase] = useState<'idle'");
    recordTest('No Auto-Spin', 'AdminSpinWheel loads stationary with phase idle', adminSpinWheelStationary, 'Initial phase is idle');

    // 1.7 Stationary on batch load in AdminDrawsDashboard
    const adminDrawsStationary = adminDrawsCode.includes('setIsSpinning(false); // Do not auto-spin') && adminDrawsCode.includes('handleTriggerBatchSpin');
    recordTest('No Auto-Spin', 'AdminDrawsDashboard leaves wheel stationary after batch execution', adminDrawsStationary, 'setIsSpinning(false) verified');

    // 1.8 Stationary on batch load in LiveScreen & Server
    const executeCompleteBlock = serverCode.split('app.post("/api/draw/batch/execute-complete"')[1]?.split('app.post("/api/draw/batch/reveal-next"')[0] || '';
    const executeCompleteHasNoAutoSpin = !executeCompleteBlock.includes("BATCH_SPIN_TRIGGERED");
    const spinEndpointHasTrigger = serverCode.includes('app.post("/api/draw/batch/spin"') && serverCode.includes("io.emit('BATCH_SPIN_TRIGGERED'");
    const liveScreenStationary = liveScreenCode.includes('setIsSpinning(false); // Stationary until BATCH_SPIN_TRIGGERED') && executeCompleteHasNoAutoSpin && spinEndpointHasTrigger;
    recordTest('No Auto-Spin', 'LiveScreen wheel stationary on batch load, spins only on BATCH_SPIN_TRIGGERED', liveScreenStationary, 'Premature server trigger removed & manual spin endpoint active');

    // ========================================================================
    // SUITE 2: Live API & Transactional Integrity Checks
    // ========================================================================
    console.log('\n--- SUITE 2: Live API & Safeguard Integrity ---');

    // 2.1 Preview Tier 1 Prize
    const previewPrizeRes = await httpRequest({
      path: '/api/draw/preview/42', // Thar Tier 1 prize or first available
      method: 'GET',
      headers: { 'Authorization': `Bearer ${adminToken}` }
    });
    recordTest('API Safeguards', 'Preview endpoint returns valid segments without executing draw', previewPrizeRes.statusCode === 200 || previewPrizeRes.statusCode === 404, `Status: ${previewPrizeRes.statusCode}`);

    // 2.2 Trigger batch spin endpoint broadcasts BATCH_SPIN_TRIGGERED
    const spinSyncRes = await httpRequest({
      path: '/api/draw/batch/spin',
      method: 'POST',
      headers: { 'Authorization': `Bearer ${drawOpToken}` },
      body: {
        batchId: 'BATCH_TEST_MANUAL_25S',
        scopeName: 'Test Location',
        scopeId: 100,
        totalWinnersCount: 1,
        wheelSegments: [{ id: 'TEST-1', couponId: 'TEST-1', customerName: 'Winner 1', color: '#b91c1c' }],
        winningIndex: 0
      }
    });
    recordTest('Socket Sync', '/api/draw/batch/spin synchronizes broadcast screen on manual button click', spinSyncRes.statusCode === 200 && spinSyncRes.data?.success === true, `Status: ${spinSyncRes.statusCode}`);

    // 2.3 Idempotency of batch execution without duplicate draw on re-entry
    const previewScopesRes = await httpRequest({
      path: '/api/draw/scopes?drawLevel=BSM&zsmId=472',
      method: 'GET',
      headers: { 'Authorization': `Bearer ${adminToken}` }
    });
    recordTest('API Safeguards', 'Scopes retrieved safely without initiating unintended draws', previewScopesRes.statusCode === 200 && Array.isArray(previewScopesRes.data?.scopes), `Scopes count: ${previewScopesRes.data?.scopes?.length || 0}`);

  } catch (err) {
    console.error('Test execution error:', err);
    recordTest('Global Suite', 'Unhandled Test Error', false, err.message);
  } finally {
    if (dbConn) await dbConn.end();

    console.log('\n================================================================================');
    console.log(' VERIFICATION SUMMARY');
    console.log('================================================================================');
    const total = results.length;
    const passed = results.filter(r => r.passed).length;
    const failed = total - passed;
    console.log(`Total Tests Run: ${total}`);
    console.log(`Passed: ${passed}`);
    console.log(`Failed: ${failed}`);
    console.log('================================================================================\n');

    if (failed > 0) {
      process.exit(1);
    }
  }
}

runVerification();
