#!/usr/bin/env node
/**
 * Runs every tests/*.cjs suite plus the draw-integrity tests (npm run test:all).
 *
 * - Refuses to run unless .env DATABASE_URL points to localhost/dhanlakshmi_local_test.
 * - Refuses to run if port 5002 is already in use (stop your dev server first): the suites
 *   need a server, so this runner starts its OWN on the test DB with every outbound message
 *   blocked (NOTIFICATIONS_DISABLED=true, WINNER_NOTIFICATIONS_ENABLED=false) and stops it at the end.
 * - Suites that load TypeScript sources run through tsx.
 * - DRAW LOCK: the suites draw and revert, so the runner sets system_settings.draws_locked = '0' on the
 *   test DB for the run and puts the previous state back at the end (also when the row was missing).
 * Logs: scratch/test_logs/<suite>.log (gitignored). Exit code 1 if any suite fails.
 */
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const path = require('path');
const http = require('http');

const ROOT = path.join(__dirname, '..');
const LOG_DIR = path.join(ROOT, 'scratch', 'test_logs');
const PORT = 5002;
// Allow legacy synthetic test loan IDs while keeping numeric/short junk excluded.
const TEST_LOAN_PATTERN = '^(?:[A-Z]{2}[0-9]{9}|LN-[A-Z0-9_.-]+|ZZT[0-9]+-[A-Z0-9-]+|AUD[0-9_A-Z]+)$';
const REQUIRED_DB = 'dhanlakshmi_local_test';
const SUITE_TIMEOUT_MS = 240000;

/** Suites that must run through tsx because they require() .ts sources. */
const TSX_SUITES = new Set(['zsm_diamond_inventory_isolation.test.cjs', 'zsm_threshold_rules_regression.test.cjs', 'campaign_level_reset_all.test.cjs']);
/** TypeScript integration suites (npm run test:draw-integrity); they need no HTTP server. */
const TS_SUITES = [
  'tests/one_win_per_customer.test.ts',
  'tests/winner_notifications_gate.test.ts',
  'tests/draw_hardening_rules.test.ts',
  'tests/server_bundle_not_served.test.ts',
  'tests/mask_loan_number.test.ts',
  'tests/draw_screen_fullscreen_and_cheer.test.ts',
  'tests/campaign_wide_level_order.test.ts',
  'tests/no_internal_level_labels_in_ui.test.ts',
  'tests/diamond_independent_stock.test.ts',
  'tests/draw_sync_and_audio.test.ts',
  'tests/diamond_two_draws.test.ts',
  'tests/admin_session_401_logout.test.ts',
  'tests/draw_responsive_layout.test.ts',
  'tests/wheel_labels.test.ts',
  'tests/draw_any_level_order.test.ts',
  'tests/draw_next_returns_to_list.test.ts',
  'tests/draw_screen_every_path.test.ts',
  'tests/previous_winner_rule_in_code.test.ts',
  'tests/prize_videos_and_diamond_names.test.ts',
  'tests/winners_export_hierarchy.test.ts',
  // winner SMS: gateway mocked in every one of them, no real SMS can leave
  'tests/winner_sms_msgclub_template.test.ts',
  'tests/winner_sms_dhan_bj_winners.test.ts',
  'tests/admin_prize_wise_winners.test.tsx',
];
// Existing suites check the enforced campaign order: run them (and the test server) with
// DRAW_ENFORCE_LEVEL_ORDER=true. tests/draw_any_level_order.test.ts switches it off itself.
const LEVEL_ORDER_FOR_TESTS = 'true';

function readEnvDbUrl() {
  require('dotenv').config({ path: path.join(ROOT, '.env') });
  const raw = String(process.env.DATABASE_URL || '').replace(/^"|"$/g, '');
  const u = new URL(raw);
  const db = u.pathname.replace(/^\//, '');
  if (db !== REQUIRED_DB || !['127.0.0.1', 'localhost'].includes(u.hostname)) {
    throw new Error(`Refusing to run: .env DATABASE_URL must be localhost/${REQUIRED_DB} (got ${u.hostname}/${db}).`);
  }
}

function portInUse(port) {
  return new Promise((resolve) => {
    const c = net.createConnection({ port, host: '127.0.0.1' }, () => {
      c.destroy();
      resolve(true);
    });
    c.once('error', () => {
      const s = net.createServer();
      s.once('error', () => resolve(true));
      s.once('listening', () => s.close(() => resolve(false)));
      s.listen(port, '0.0.0.0');
    });
  });
}

function ping() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/draw/status', timeout: 3000 }, (res) => {
      res.resume(); resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

async function startServer() {
  const logFile = path.join(LOG_DIR, '_server_default.log');
  const out = fs.openSync(logFile, 'w');
  const env = {
    ...process.env,
    PORT: String(PORT),
    NOTIFICATIONS_DISABLED: 'true',
    WINNER_NOTIFICATIONS_ENABLED: 'false',
    DRAW_ENFORCE_LEVEL_ORDER: LEVEL_ORDER_FOR_TESTS,
    LOAN_NUMBER_PATTERN: process.env.LOAN_NUMBER_PATTERN || TEST_LOAN_PATTERN,
  };
  const tsxCli = path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const child = spawn(process.execPath, [tsxCli, 'server.ts'], { cwd: ROOT, env, stdio: ['ignore', out, out] });
  const deadline = Date.now() + 240000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Test server exited early (code ${child.exitCode}); see ${logFile}`);
    if (await ping()) return child;
    await new Promise((r) => setTimeout(r, 1500));
  }
  child.kill();
  throw new Error(`Test server did not become ready within 240s; see ${logFile}`);
}

async function stopServer(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  else child.kill('SIGTERM');
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline && (await portInUse(PORT))) await new Promise((r) => setTimeout(r, 500));
}

function firstError(text) {
  const lines = text.split(/\r?\n/);
  const hit = lines.find((l) => /❌|\[FAIL\]|FAIL\b|AssertionError|Error:|ECONNREFUSED|ECONNRESET/.test(l)
    && !/✅|\[PASS\]|0 failed|FAILED:\s+0\b|Failed:\s+0\b/i.test(l));
  return hit ? hit.trim().slice(0, 160) : '';
}

function runSuite(file, runner) {
  const name = path.basename(file);
  // Suites are written for one-connection-per-request HTTP; disable Node's keep-alive global agent
  // (otherwise an idle pause > server keepAliveTimeout can surface as "read ECONNRESET").
  const noKeepAlive = path.join(ROOT, 'tests', 'helpers', 'http-no-keepalive.cjs');
  const args = runner === 'tsx'
    ? ['-r', noKeepAlive, path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), file]
    : ['-r', noKeepAlive, file];
  const started = Date.now();
  const r = spawnSync(process.execPath, args, {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      NOTIFICATIONS_DISABLED: 'true',
      WINNER_NOTIFICATIONS_ENABLED: 'false',
      DRAW_ENFORCE_LEVEL_ORDER: LEVEL_ORDER_FOR_TESTS,
      LOAN_NUMBER_PATTERN: process.env.LOAN_NUMBER_PATTERN || TEST_LOAN_PATTERN,
    },
    encoding: 'utf8',
    timeout: SUITE_TIMEOUT_MS,
    maxBuffer: 1 << 26,
  });
  const text = `${r.stdout || ''}\n${r.stderr || ''}`;
  fs.writeFileSync(path.join(LOG_DIR, `${name}.log`), text);
  const timedOut = r.error && r.error.code === 'ETIMEDOUT';
  const pass = !timedOut && r.status === 0;
  return { name, runner, pass, secs: Math.round((Date.now() - started) / 1000), error: pass ? '' : (timedOut ? 'TIMEOUT' : firstError(text) || `exit code ${r.status}`) };
}

/** Test DB only (readEnvDbUrl ran first). Returns the previous value, or null when the row was missing. */
async function setTestDrawLock(value) {
  const mysql = require('mysql2/promise');
  const conn = await mysql.createConnection(String(process.env.DATABASE_URL).replace(/^"|"$/g, '').replace('@localhost:', '@127.0.0.1:'));
  try {
    const [rows] = await conn.query("SELECT setting_value FROM system_settings WHERE setting_key = 'draws_locked'");
    const prev = rows.length ? String(rows[0].setting_value) : null;
    if (value === null) await conn.query("DELETE FROM system_settings WHERE setting_key = 'draws_locked'");
    else await conn.query(
      "INSERT INTO system_settings (setting_key, setting_value) VALUES ('draws_locked', ?) ON DUPLICATE KEY UPDATE setting_value = VALUES(setting_value)",
      [value]
    );
    return prev;
  } finally {
    await conn.end();
  }
}

async function main() {
  readEnvDbUrl();
  fs.mkdirSync(LOG_DIR, { recursive: true });
  if (await portInUse(PORT)) {
    console.error(`Port ${PORT} is in use. Stop the running dev server first (this runner starts its own test server).`);
    process.exit(2);
  }
  const only = process.argv.slice(2);
  const all = fs.readdirSync(path.join(ROOT, 'tests')).filter((f) => f.endsWith('.cjs')).sort()
    .filter((f) => !only.length || only.some((o) => f.includes(o)));
  const results = [];
  let server = null;
  const prevDrawLock = await setTestDrawLock('0');
  console.log(`Draw lock on the test DB: ${prevDrawLock === null ? '(no row)' : prevDrawLock} -> 0 for this run`);
  try {
    if (all.length) {
      console.log(`Starting test server on :${PORT} ...`);
      server = await startServer();
      for (const f of all) {
        const res = runSuite(path.join('tests', f), TSX_SUITES.has(f) ? 'tsx' : 'node');
        results.push(res); console.log(`${res.pass ? 'PASS' : 'FAIL'}  ${f}${res.error ? '  — ' + res.error : ''}`);
      }
      await stopServer(server); server = null;
    }
    if (!only.length || only.some((o) => 'draw-integrity'.includes(o))) {
      for (const f of TS_SUITES) {
        const res = runSuite(f, 'tsx');
        results.push(res); console.log(`${res.pass ? 'PASS' : 'FAIL'}  ${path.basename(f)}${res.error ? '  — ' + res.error : ''}`);
      }
    }
  } finally {
    await stopServer(server);
    await setTestDrawLock(prevDrawLock).catch((e) => console.error('Could not restore the draw lock:', e.message));
  }

  const passed = results.filter((r) => r.pass).length;
  const table = ['| Suite | Runner | Result | Time | First error |', '|---|---|---|---|---|',
    ...results.map((r) => `| ${r.name} | ${r.runner} | ${r.pass ? 'PASS' : 'FAIL'} | ${r.secs}s | ${r.error.replace(/\|/g, '\\|')} |`)].join('\n');
  fs.writeFileSync(path.join(LOG_DIR, '_summary.md'), `${table}\n\n**${passed}/${results.length} passed**\n`);
  console.log(`\n${passed}/${results.length} suites passed. Table: scratch/test_logs/_summary.md`);
  process.exit(passed === results.length ? 0 : 1);
}

main().catch((e) => { console.error('RUNNER ERROR:', e.message); process.exit(1); });
