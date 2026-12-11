/**
 * Draw screens: responsive layout guards (no DB, no server).
 *
 * The visual checks (every screen at 1920x1080 ... 1024x768 and 390x844, full screen and windowed,
 * zoom 100% and 125%) are done with Playwright screenshots; this suite keeps the layout rules from
 * quietly coming back:
 *  - the wheel is sized from the measured space (useWheelFit), not from window constants;
 *  - SpinWheel scales its pointer + medallion and supports the side layout;
 *  - the location popup fits the screen height and scrolls inside;
 *  - type tokens are fluid and never under 14px; live labels are >= 14px and reach 20px;
 *  - the live ticker does not scroll sideways; the live panel fits short windows.
 *
 * Run: npx tsx tests/draw_responsive_layout.test.ts
 */
import fs from 'fs';
import path from 'path';

let passed = 0;
let failed = 0;
function check(cond: boolean, name: string) {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}`); }
}
const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');

const wf = read('src/pages/admin/HierarchicalDrawWorkflow.tsx');
const live = read('src/pages/LiveScreen.tsx');
const wheel = read('src/components/draw/SpinWheel.tsx');
const slot = read('src/components/draw/LoanNumberSlotMachine.tsx');
const fit = read('src/components/draw/useWheelFit.ts');
const css = read('src/styles/draw-tokens.css');

console.log('1. wheel sizing');
check(/useWheelFit\(wheelStageElRef, wheelContentElRef/.test(wf), 'operator wheel sized by useWheelFit from the wheel stage');
check(/ref=\{wheelStageElRef\}/.test(wf) && /ref=\{wheelContentElRef\}/.test(wf), 'operator wheel stage + content are measured');
check(!/reservedVertical/.test(wf) && !/setWheelSize/.test(wf), 'operator: no window-constant wheel sizing left');
check(/useWheelFit\(liveWheelStageRef, liveWheelContentRef/.test(live), 'live wheel sized by useWheelFit from its column');
check(!/maxWheelFromH/.test(live) && !/setWheelSize/.test(live), 'live: no window-constant wheel sizing left');
check(/symmetricWidthLimit/.test(fit) && /pairedWidthLimit/.test(fit) && /heightLimit = H - overheadV/.test(fit), 'fit = stage height minus non-wheel overhead, within centered symmetric / paired width');
check(/data-wheel-box/.test(wheel) && /data-wheel-row/.test(wheel) && /data-wheel-rail/.test(wheel) && /data-wheel-under/.test(wheel), 'SpinWheel marks wheel row, centered box, right-side vertical rail, and under block');
check(/gridTemplateColumns:\s*'minmax\(0, 1fr\) auto minmax\(0, 1fr\)'/.test(wheel) && /wheelSymmetric=\{wheelSymmetric\}/.test(wf),
  'broadcast layout keeps wheel centered with right-side vertical loan rail');
check(/vertical\?: boolean/.test(slot) && /data-testid="loan-number-vertical-rail"/.test(slot) && /vertical/.test(wheel),
  'vertical loan-number slider renders on the right side of the wheel instead of under the countdown pill');

console.log('1b. full-viewport grid: header / content / action bar');
check(/dl-stage dl-stage-bg dl-screen-grid fixed inset-0/.test(wf), 'operator draw screen is the full-viewport grid');
check(/\.dl-screen-grid \{[^}]*grid-template-rows: auto minmax\(0, 1fr\) auto;[^}]*height: 100dvh;/.test(css), 'grid rows header / content / action bar, 100dvh');
check(/<div className="dl-action-bar dl-topbar">\{drawButtonBlock\}<\/div>/.test(wf), 'DRAW lives in the bottom action bar');
check(/<div className="dl-action-bar dl-topbar">\s*<button\s+id="winners-next-button"/.test(wf), 'NEXT lives in the bottom action bar');
check(!/<h2 className="dl-display dl-gold-text mt-1\.5 truncate max-w-\[80vw\]"/.test(wf), 'location name not repeated as a big title above the wheel');
check(/dl-stage dl-screen-grid w-full overflow-hidden/.test(live) && /dl-screen-content min-h-0 relative z-20/.test(live), 'live screen uses the same grid');
check(/dl-modal dl-modal-fit dl-enter w-full max-w-lg/.test(read('src/components/draw/DrawPasscodeScreen.tsx')), 'passcode box fits the screen height');
check(/fitWheelLabel\(\{/.test(wheel) && /pickVisibleSegments\(allSegments, rawWinningIndex\)/.test(wheel), 'wheel labels auto-fit; at most 16 segments, same winner');
check(/pointerW = Math\.round\(Math\.min\(60, Math\.max\(30, size \* 0\.092\)\)\)/.test(wheel) && /width=\{pointerW\}/.test(wheel),
  'pointer scales with the wheel');
check(/medallionPx = Math\.round/.test(wheel), 'centre medallion scales with the wheel');

console.log('2. location popup');
check(/dl-modal dl-modal-fit/.test(wf), 'popup uses the fit-to-screen modal rule');
check(/\.dl-modal-fit \{[^}]*max-height: calc\(100dvh - 24px\)/.test(css), 'popup max height = screen height');
check(/dl-modal-scroll flex-1 min-h-0 overflow-y-auto/.test(wf), 'list + selected scope scroll inside the popup');
check(/dl-btn-gold w-full py-4 px-6 shrink-0/.test(wf), 'START button stays visible (not in the scroll area)');
check(/@media \(max-width: 560px\) \{\s*\.dl-steps \{\s*display: grid;/.test(css), 'level steps wrap 2 x 2 on narrow screens');

console.log('3. text sizes');
const tokens = [...css.matchAll(/--dl-fs-[0-9a-z]+: clamp\((\d+)px,/g)].map((m) => Number(m[1]));
check(tokens.length === 9 && tokens.every((px) => px >= 14), 'all 9 type tokens are fluid clamp() and never under 14px');
check(!/clamp\(9px, 0\.75vw, 14px\)/.test(live) && /clamp\(14px, 1\.05vw, 20px\)/.test(live), 'live labels: 14px minimum, 20px at 1920');
check(/clamp\(28px, min\(4\.4vw, 7\.5vh\), 68px\)/.test(live), 'live winner name scales with width and height');

console.log('4. live screen');
check(!/overflow-x-auto no-scrollbar/.test(live), 'recent-winners ticker does not scroll sideways');
check(/useFitScale\(liveInfoBoxRef, liveInfoRef/.test(live), 'announcement panel fits short windows');
check(/flex-1 min-w-0 min-h-0 self-stretch/.test(live), 'announcement column cannot push past the screen edge');

console.log(`\nRESULTS: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
