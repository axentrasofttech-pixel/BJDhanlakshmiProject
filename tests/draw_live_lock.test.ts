/**
 * "Draw in progress" lock of the live stage: it expires when the controlling device is gone, and the
 * interrupted draw can be resumed (no server, no database).
 *
 *  1. liveLockExpiry: stale 20 s after the last heartbeat, or spin duration + 30 s after the spin
 *     started, whichever comes first; a finished draw (winners showing) is not a lock.
 *  2. server.ts: heartbeat endpoint, the expiry timer, DRAW_INTERRUPTED, and expiry checked wherever the
 *     live state is handed out.
 *  3. Operator screen: heartbeat every 5 s, "Interrupted — resume" + Resume button, the lock is dropped
 *     on DRAW_INTERRUPTED / NO_LIVE_DRAW, and Resume goes through the same create (recovery) call.
 *
 * The browser test (kill the browser mid-spin, resume from a new one) is
 * tests/draw_interrupted_resume_e2e.test.cjs.
 * Run: npx tsx tests/draw_live_lock.test.ts
 */
import fs from 'fs';
import path from 'path';
import { CONTROLLER_STALE_MS, HEARTBEAT_INTERVAL_MS, SPIN_GRACE_MS, liveLockExpiry } from '../src/server/drawLiveLock';
import { isInterruptedItem } from '../src/utils/drawInterrupted';

let passed = 0;
let failed = 0;
function check(ok: boolean, name: string, detail = '') {
  if (ok) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
}
const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n');

console.log('1. liveLockExpiry');
{
  const T = 1_800_000_000_000;
  check(HEARTBEAT_INTERVAL_MS === 5000 && CONTROLLER_STALE_MS === 20000 && SPIN_GRACE_MS === 30000, 'heartbeat 5 s, stale after 20 s, spin grace 30 s');
  check(!liveLockExpiry(null, T).expired, 'no live state: nothing to expire');
  const idle = { batchId: 'B1', isSpinning: false, isBatchCompleted: false, controllerSeenAt: T };
  check(!liveLockExpiry(idle, T + 19_999).expired, 'wheel waiting, heartbeat 19.9 s ago: still locked');
  const e1 = liveLockExpiry(idle, T + 20_001);
  check(e1.expired && e1.reason === 'CONTROLLER_SILENT', 'no heartbeat for 20 s: expired (CONTROLLER_SILENT)');
  check(!liveLockExpiry({ ...idle, controllerSeenAt: T + 15_000 }, T + 30_000).expired, 'a heartbeat keeps the lock');
  // spinning: 25 s spin, controller alive
  const spin = { batchId: 'B1', isSpinning: true, isBatchCompleted: false, spinStartedAt: T, spinDurationMs: 25_000, controllerSeenAt: T };
  const dead = liveLockExpiry(spin, T + 20_001);
  check(dead.expired && dead.reason === 'CONTROLLER_SILENT', 'killed mid-spin: expired 20 s after the last heartbeat (before the spin deadline)');
  const alive = (now: number) => liveLockExpiry({ ...spin, controllerSeenAt: now - 1000 }, now);
  check(!alive(T + 54_999).expired, 'heartbeats still coming, spin + 30 s not reached: locked');
  const over = alive(T + 55_001);
  check(over.expired && over.reason === 'SPIN_OVERDUE', 'spin duration + 30 s passed: expired even with heartbeats (SPIN_OVERDUE)');
  check(!liveLockExpiry({ ...spin, isSpinning: false, isBatchCompleted: true, controllerSeenAt: T }, T + 3_600_000).expired, 'winners showing (completed): never expires here, NEXT clears it');
  check(!liveLockExpiry({ batchId: 'B1', updatedAt: T }, T + 10_000).expired && liveLockExpiry({ batchId: 'B1', updatedAt: T }, T + 20_001).expired, 'a state without controllerSeenAt uses updatedAt');
  check(liveLockExpiry({ batchId: 'B1' }, T).expired, 'a state with no timestamp at all is not kept');
}

console.log('2. server.ts');
{
  const srv = read('server.ts');
  check(/app\.post\("\/api\/draw\/batch\/heartbeat", authenticateDrawWorkflowToken/.test(srv), 'POST /api/draw/batch/heartbeat (admin or draw-key operator)');
  check(/'\/api\/draw\/batch\/heartbeat',/.test(srv), 'heartbeat does not invalidate the draw list snapshot');
  check(/setInterval\(expireLiveLockIfStale, LIVE_LOCK_CHECK_MS\)/.test(srv), 'expiry timer');
  const exp = srv.slice(srv.indexOf('const expireLiveLockIfStale'), srv.indexOf('const liveLockTimer'));
  check(/activeLiveBroadcastState = null;/.test(exp) && /io\.emit\('DRAW_INTERRUPTED'/.test(exp), 'expiry drops the lock and tells every screen (DRAW_INTERRUPTED)');
  check(!/UPDATE|DELETE|pool\.query/.test(exp), 'expiry touches no database row: the batch stays IN_PROGRESS with its winners');
  check((srv.match(/expireLiveLockIfStale\(\);/g) || []).length >= 4, 'expiry checked on socket connect, REQUEST_LIVE_STATE, GET live-state and heartbeat');
  check(/touchLiveController\(\); \/\/ the device that started \(or resumed\) this draw controls it/.test(srv) && /touchLiveController\(\);\n    io\.emit\('BATCH_SPIN_TRIGGERED'/.test(srv), 'create (start / resume) and spin count as a sign of life');
  check(/socket\.emit\("NO_LIVE_DRAW"/.test(srv), 'a reconnecting screen is told when nothing is on the live stage');
}

console.log('3. Operator screen');
{
  const op = read('src/pages/admin/HierarchicalDrawWorkflow.tsx');
  check(/const DRAW_HEARTBEAT_MS = 5000;/.test(op) && /fetch\('\/api\/draw\/batch\/heartbeat'/.test(op) && /window\.setInterval\(beat, DRAW_HEARTBEAT_MS\)/.test(op), 'the controlling tab sends a heartbeat every 5 s');
  check(/s\.on\('DRAW_INTERRUPTED'/.test(op) && /s\.on\('NO_LIVE_DRAW'/.test(op), 'handles DRAW_INTERRUPTED and NO_LIVE_DRAW');
  check(/\? ' — Interrupted — resume'/.test(op) && /data-testid="selected-draw-interrupted"/.test(op), 'list: "Interrupted — resume" on the scope');
  check(/\{selectedIsInterrupted \? 'RESUME DRAW' : 'START DRAW'\} FOR/.test(op) && /data-resume=\{selectedIsInterrupted \? 'true' : undefined\}/.test(op), 'Resume draw button for an interrupted scope');
  check(/await initializeScopeDraw\(activeLevel, targetId, null, false, isInterruptedItem\(item, liveBatchId\)\);/.test(op), 'Resume uses the same create call (server recovery: same batch, saved winners)');
  check(/resumeSpinBatchRef\.current = resume && !isDone \? String\(batchData\.batch_id\) : null;/.test(op) && /handleClickDrawRef\.current\(\);/.test(op), 'a resumed draw spins by itself to the saved winners');
  // only a LIVE draw of another device disables START; an interrupted one does not
  check(/disabled=\{\(startingBatch && !startSlow\) \|\| statusRefreshing \|\| Boolean\(allocationError\) \|\| Boolean\(isRemoteDrawRunning\)\}/.test(op), 'START is disabled only while another device is really drawing');
  const item = { active_batch: { batch_id: 'BATCH_BSM_5_1' }, is_completed: false };
  check(isInterruptedItem(item, null) && isInterruptedItem(item, 'BATCH_BSM_9_2'), 'IN_PROGRESS batch that is not on the live stage: interrupted');
  check(!isInterruptedItem(item, 'BATCH_BSM_5_1'), 'the batch a live device controls: not interrupted (draw in progress)');
  check(!isInterruptedItem({ active_batch: null }, null) && !isInterruptedItem({ ...item, is_completed: true }, null), 'no batch / completed: not interrupted');
  const live = read('src/pages/LiveScreen.tsx');
  check(/s\.on\('DRAW_INTERRUPTED'/.test(live), 'live screen goes idle on DRAW_INTERRUPTED');
}

console.log(`\nRESULTS: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
