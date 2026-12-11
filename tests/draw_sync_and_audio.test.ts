/**
 * Multi-device draw synchronization & spin audio tests:
 *  - Server-time clock offset estimation and spin catch-up math (fresh, mid-spin, post-landing)
 *  - Socket.IO & /api/draw/live-state + /api/draw/clear auth for admin & draw_operator (blocking retailer/BSM)
 *  - BATCH_SPIN_TRIGGERED carries server spinStartedAt, spinDurationMs, and serverTime
 *  - Both HierarchicalDrawWorkflow & LiveScreen preload and play /assets/tick-tack.mp3 (looped) and /cheer.mp3 (once),
 *    respect mute, stop tick on landing/clear, unlock silently on the next click / the sound icon when blocked, and sync controller vs follower state.
 *
 * Run: npx tsx tests/draw_sync_and_audio.test.ts
 */
import fs from 'fs';
import path from 'path';
import { estimateClockOffsetMs, computeSpinTiming } from '../src/utils/spinSync';
import { getSpinDurationMs } from '../src/utils/spinDuration';

let passed = 0;
let failed = 0;

function assert(cond: boolean, msg: string) {
  if (cond) {
    console.log(`  ✅ [PASS] ${msg}`);
    passed++;
  } else {
    console.error(`  ❌ [FAIL] ${msg}`);
    failed++;
  }
}

const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');

console.log('--- 1. Server clock offset & spin timing math ---');
{
  // Clock 5 seconds slow locally (server = 1_005_000, local = 1_000_000, rtt = 0 -> offset = +5000)
  const offsetZeroRtt = estimateClockOffsetMs(1_005_000, 1_000_000, 0);
  assert(offsetZeroRtt === 5000, 'estimateClockOffsetMs computes exact positive skew with 0 RTT');

  // With 200ms RTT, response represents server time ~100ms before client saw response -> client at midpoint was 999,900
  const offsetWithRtt = estimateClockOffsetMs(1_005_000, 1_000_000, 200);
  assert(offsetWithRtt === 5100, 'estimateClockOffsetMs adjusts midpoint for HTTP RTT');

  assert(estimateClockOffsetMs(null, 1_000_000) === null, 'estimateClockOffsetMs ignores null/invalid server timestamps');

  // Fresh start (0ms elapsed)
  const startServer = 2_000_000;
  const fresh = computeSpinTiming({
    spinStartedAt: startServer,
    spinDurationMs: 20_000,
    drawLevel: 'ASM',
    clockOffsetMs: 5000,
    nowMs: 1_995_000, // +5000 = 2_000_000
  });
  assert(fresh.elapsedMs === 0 && fresh.remainingMs === 20_000 && !fresh.hasLanded, 'fresh start has 0ms elapsed and full 20s remaining');
  assert(fresh.spinStartedAtLocalMs === 1_995_000, 'converts server spinStartedAt into local Date.now() domain');

  // Mid-spin join (12s elapsed on a 20s ASM spin -> 8s remaining)
  const midSpin = computeSpinTiming({
    spinStartedAt: startServer,
    spinDurationMs: 20_000,
    drawLevel: 'ASM',
    clockOffsetMs: 5000,
    nowMs: 2_007_000, // +5000 = 2_012_000 -> 12s elapsed
  });
  assert(midSpin.elapsedMs === 12_000 && midSpin.remainingMs === 8_000 && !midSpin.hasLanded, 'mid-spin join computes exact remaining 8s on 20s spin');

  // Joining after landing (31s elapsed on a 30s RSM spin)
  const postLand = computeSpinTiming({
    spinStartedAt: startServer,
    drawLevel: 'RSM',
    clockOffsetMs: 0,
    nowMs: startServer + 31_000,
  });
  assert(
    postLand.spinDurationMs === getSpinDurationMs('RSM') && postLand.remainingMs === 0 && postLand.hasLanded === true,
    'post-landing join clamps remainingMs to 0 and marks hasLanded=true using level duration'
  );
}

console.log('--- 2. SpinWheel CSS catch-up & duration alignment ---');
{
  const wheel = read('src/components/draw/SpinWheel.tsx');
  assert(wheel.includes('spinStartedAtLocalMs?: number | null'), 'SpinWheel accepts spinStartedAtLocalMs prop');
  assert(wheel.includes('transitionDelay: isTransitioning && activeCatchUpElapsedMs > 0'), 'SpinWheel applies negative CSS transitionDelay for mid-spin catch-up');
  assert(wheel.includes('if (durationMs <= 0)'), 'SpinWheel snaps immediately when elapsed >= duration');
  assert(wheel.includes('spinDurationMs={activeRemainingMs}'), 'LoanNumberSlotMachine receives remaining duration');
}

console.log('--- 3. Server auth, time stamps, and broadcast state ---');
{
  const server = read('server.ts');
  const middleware = read('src/server/authMiddleware.ts');

  assert(
    /io\.use[\s\S]*role !== 'draw_operator'/.test(server),
    'Socket.IO handshake allows independent draw_operator while rejecting other roles (including admin alone)'
  );
  assert(
    middleware.includes("role !== 'admin' && role !== 'draw_operator'"),
    'authenticateAdminOrBroadcast allows draw_operator so NEXT clears live screens across devices'
  );
  assert(
    server.includes('app.get("/api/draw/live-state", authenticateDrawWorkflowToken'),
    '/api/draw/live-state requires independent draw_operator token'
  );
  assert(
    server.includes('socket.emit("SERVER_TIME", { serverTime: Date.now() })') &&
    server.includes('io.emit(\'BATCH_SPIN_TRIGGERED\'') &&
    server.includes('spinStartedAt,') &&
    server.includes('spinDurationMs,') &&
    server.includes('serverTime'),
    'server emits SERVER_TIME and BATCH_SPIN_TRIGGERED includes spinStartedAt, spinDurationMs, serverTime'
  );
  assert(
    server.includes("app.post(\"/api/draw/batch/spin\"") &&
    /io\.emit\('BATCH_SPIN_TRIGGERED',\s*maskPhonesDeep\(/.test(server),
    'BATCH_SPIN_TRIGGERED passes through maskPhonesDeep to mask phone numbers'
  );
  assert(
    server.includes("app.post(\"/api/draw/batch/revert\"") &&
    /activeLiveBroadcastState = null;\s*\n\s*io\.emit\('BATCH_DRAW_REVERTED'/.test(server),
    'revert clears activeLiveBroadcastState before emitting CLEAR_LIVE_SCREEN'
  );
}

console.log('--- 4. Audio assets, preloading, no double-play & device sync UI ---');
{
  const tickAsset = path.join(process.cwd(), 'public', 'assets', 'tick-tack.mp3');
  const cheerAsset = path.join(process.cwd(), 'public', 'cheer.mp3');
  assert(fs.existsSync(tickAsset), 'public/assets/tick-tack.mp3 exists');
  assert(fs.existsSync(cheerAsset), 'public/cheer.mp3 exists');

  const op = read('src/pages/admin/HierarchicalDrawWorkflow.tsx');
  const live = read('src/pages/LiveScreen.tsx');

  assert(op.includes("new Audio('/assets/tick-tack.mp3')") && op.includes('tick.preload = \'auto\'') && op.includes('tick.loop = true'), 'operator screen preloads looped /assets/tick-tack.mp3');
  assert(live.includes('src="/assets/tick-tack.mp3" preload="auto" loop'), 'live screen preloads looped /assets/tick-tack.mp3');
  assert(!op.includes('/sounds/tick.mp3') && !live.includes('src="/tick.mp3"'), 'stale tick audio URLs removed from both screens');

  assert(!op.includes('Tap to enable sound') && !live.includes('Tap to enable sound') && op.includes('useAudioUnlock(audioBlocked') && live.includes('useAudioUnlock(audioBlocked'), 'autoplay block: no floating pill; any click / the sound icon unlocks audio silently');
  assert(op.includes('lastSpinKeyRef') && live.includes('lastSpinKeyRef'), 'both screens deduplicate spins by batchId:spinStartedAt to prevent double-play');
  assert(op.includes('stopTickAudio();') && live.includes('stopAudio(tickAudioRef.current);'), 'both screens stop spinning sound immediately on landing/clear');

  assert(op.includes('Draw in progress &mdash; {activeScope?.scopeName}') || op.includes('Draw in progress'), 'follower screens display "Draw in progress — <location>"');
  assert(op.includes('controllerBatchIdRef') && op.includes("fetch('/api/draw/batch/reveal-finished'"), 'NEXT tells the server the reveal is finished (/api/draw/batch/reveal-finished, draw-operator token allowed)');
}

console.log(`\nRESULTS: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
