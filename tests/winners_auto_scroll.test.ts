/**
 * Unit + source-contract checks for automatic scrolling on the Winners Announced views.
 *
 * Run: npx tsx tests/winners_auto_scroll.test.ts
 */
import fs from 'fs';
import path from 'path';
import {
  computeAutoScrollTiming,
  easeAutoScrollProgress,
  easeInOutCubic,
} from '../src/hooks/useAutoScrollAnnouncement';

let passed = 0;
let failed = 0;
function check(cond: boolean, name: string, detail = '') {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// 1. Timing calculation & no-overflow guard
console.log('1. timing calculation & easing');
check(computeAutoScrollTiming(0) === null, 'zero overflow returns null (does nothing)');
check(computeAutoScrollTiming(-20) === null, 'negative overflow returns null');
check(computeAutoScrollTiming(2) === null, 'sub-threshold <=2px overflow returns null');

const shortTiming = computeAutoScrollTiming(350);
check(
  Boolean(shortTiming) &&
    shortTiming!.downDurationMs >= 6000 &&
    shortTiming!.holdDurationMs === 2000 &&
    shortTiming!.returnDurationMs >= 1200,
  'short overflow uses comfortable minimum scroll duration & ~2s bottom hold',
  JSON.stringify(shortTiming)
);

const normalTiming = computeAutoScrollTiming(2100);
check(
  Boolean(normalTiming) && normalTiming!.downDurationMs >= 12000 && normalTiming!.downDurationMs <= 20000,
  'normal winners page (~2100px scroll) targets 12-20 seconds downward scroll',
  JSON.stringify(normalTiming)
);

const longTiming = computeAutoScrollTiming(6500);
check(
  Boolean(longTiming) && longTiming!.downDurationMs > normalTiming!.downDurationMs,
  'longer winners list increases scroll duration proportionally',
  JSON.stringify({ normal: normalTiming?.downDurationMs, long: longTiming?.downDurationMs })
);

// Easing curves remain smooth, monotonic, and clamped at [0, 1]
check(easeAutoScrollProgress(-0.5) === 0 && easeAutoScrollProgress(0) === 0, 'cruise easing starts cleanly at 0');
check(easeAutoScrollProgress(1) === 1 && easeAutoScrollProgress(1.5) === 1, 'cruise easing lands cleanly at 1');
let prev = 0;
let mono = true;
for (let i = 1; i <= 20; i++) {
  const val = easeAutoScrollProgress(i / 20);
  if (val < prev) mono = false;
  prev = val;
}
check(mono, 'cruise easing is monotonically non-decreasing across [0, 1]');
check(easeInOutCubic(0) === 0 && easeInOutCubic(1) === 1, 'return easing lands cleanly at endpoints');

// 2. Source & integration checks (single scroll owner, no extra scrollbars, reduced motion, interruptors)
console.log('2. integration & cleanup guards');
const hookSrc = fs.readFileSync(path.join(process.cwd(), 'src/hooks/useAutoScrollAnnouncement.ts'), 'utf8');
const wfSrc = fs.readFileSync(path.join(process.cwd(), 'src/pages/admin/HierarchicalDrawWorkflow.tsx'), 'utf8');
const liveSrc = fs.readFileSync(path.join(process.cwd(), 'src/pages/LiveScreen.tsx'), 'utf8');

check(
  hookSrc.includes('prefers-reduced-motion: reduce') && hookSrc.includes("removeEventListener('change'"),
  'hook respects prefers-reduced-motion and cleans up media listener'
);
check(
  hookSrc.includes('requestAnimationFrame') && hookSrc.includes('cancelAnimationFrame'),
  'hook uses cleanup-safe requestAnimationFrame loop'
);
check(
  hookSrc.includes("'wheel'") &&
    hookSrc.includes("'touchstart'") &&
    hookSrc.includes("'touchmove'") &&
    hookSrc.includes("'pointerdown'") &&
    hookSrc.includes("'keydown'") &&
    hookSrc.includes("'scroll'"),
  'hook cancels auto-scroll on manual wheel, touch, pointer, keyboard, and manual scroll delta'
);
check(
  hookSrc.includes("'mouseenter'") &&
    hookSrc.includes("'mouseleave'") &&
    hookSrc.includes('hoverPaused'),
  'hook pauses auto-scroll while the mouse hovers over the list and resumes on leave'
);

const slowReadableTiming = computeAutoScrollTiming(600, {
  pxPerSec: 30,
  holdDurationMs: 5000,
  minDownDurationMs: 0,
});
check(
  Boolean(slowReadableTiming) &&
    slowReadableTiming!.downDurationMs === 20000 &&
    slowReadableTiming!.holdDurationMs === 5000 &&
    slowReadableTiming!.returnDurationMs >= 1200,
  'readable 30 px/s timing scrolls ~20s for 600px, holds 5s at bottom, and returns smoothly to top',
  JSON.stringify(slowReadableTiming)
);
check(
  wfSrc.includes('const WINNERS_AUTO_SCROLL =') &&
    wfSrc.slice(0, wfSrc.indexOf('const WINNERS_AUTO_SCROLL =')).split('\n').length <= 60 &&
    wfSrc.includes('pxPerSec: 30') &&
    wfSrc.includes('topPauseMs: 5000') &&
    wfSrc.includes('bottomPauseMs: 5000'),
  'HierarchicalDrawWorkflow defines WINNERS_AUTO_SCROLL speed and 5s pause config near top of file'
);
check(
  hookSrc.includes("closest('button, a, [role=\"button\"], input, select, [data-stop-autoscroll]')"),
  'hook stops immediately when clicking interactive buttons (e.g. NEXT draw)'
);
check(
  hookSrc.includes('ResizeObserver') && hookSrc.includes('resizeObserver.disconnect()'),
  'hook observes container height updates cleanly and disconnects ResizeObserver'
);
check(
  wfSrc.includes('useAutoScrollAnnouncement(winnersScrollRef') &&
    wfSrc.includes('ref={winnersScrollRef}') &&
    wfSrc.indexOf('useAutoScrollAnnouncement(winnersScrollRef') < wfSrc.indexOf('if (previewThankYou)'),
  'HierarchicalDrawWorkflow attaches auto-scroll hook to existing winners scroll container above early returns'
);
check(
  liveSrc.includes('useAutoScrollAnnouncement(overlayWinnersScrollRef') &&
    liveSrc.includes('ref={overlayWinnersScrollRef}') &&
    liveSrc.indexOf('useAutoScrollAnnouncement(overlayWinnersScrollRef') < liveSrc.indexOf("if (authStatus === 'CHECKING')"),
  'LiveScreen attaches auto-scroll hook to existing multi-winner roster container above early returns'
);

console.log(`\nRESULTS: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
