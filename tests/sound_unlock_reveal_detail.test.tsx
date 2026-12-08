/**
 * Draw screens: no "Tap to enable sound" pill; blocked audio is unlocked silently by the next click /
 * tap / key, or by the existing sound icon, which shows only a small dot while audio is blocked.
 * Reveal lower-third: the detail line (Loan No. · Coupon · Shop · Location) wraps and stays inside
 * the safe margin (layout checked in a browser at 1920x1080, 1920x914, 1366x768; CSS rules here).
 * Run: npx tsx tests/sound_unlock_reveal_detail.test.tsx
 */
import fs from 'fs';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SoundBlockedDot, primeAudio, unlockListener } from '../src/hooks/useAudioUnlock';

let passed = 0;
let failed = 0;
function check(cond: boolean, name: string, detail = '') {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
const read = (f: string) => fs.readFileSync(path.join(process.cwd(), f), 'utf8');

(async () => {
  console.log('A. screens');
  const op = read('src/pages/admin/HierarchicalDrawWorkflow.tsx');
  const live = read('src/pages/LiveScreen.tsx');
  for (const [name, src] of [['operator', op], ['live / synced', live]] as const) {
    check(!/Tap to enable sound/i.test(src) && !/fixed bottom-\d+ left-6/.test(src), `${name}: floating pill removed`);
    check(src.includes('useAudioUnlock(audioBlocked, () => unlockAudio(false))'), `${name}: any click / tap / key unlocks (mute setting kept)`);
    check(src.includes('data-sound-toggle=""') && src.includes('{audioBlocked && <SoundBlockedDot />}'), `${name}: the existing sound icon carries the blocked dot`);
    check(src.includes("Sound is blocked by the browser: click to enable"), `${name}: icon tooltip explains it`);
  }
  check((op.match(/onClick=\{handleSoundIcon\}/g) || []).length === 2 && /if \(audioBlocked\) unlockAudio\(true\);\s*else setIsMuted\(!isMuted\)/.test(op), 'operator: sound icon (top bar, reveal header, thank-you) unlocks while blocked, else mute toggle');
  check(/if \(audioBlocked\) \{ unlockAudio\(true\); return; \}/.test(live), 'live: sound icon unlocks while blocked, else mute toggle');

  console.log('B. unlock helpers');
  let n = 0;
  const on = unlockListener(() => { n++; });
  on({ target: { closest: (sel: string) => (sel === '[data-sound-toggle]' ? null : null) } } as any);
  check(n === 1, 'click anywhere -> unlock');
  on({ target: { closest: (sel: string) => (sel === '[data-sound-toggle]' ? {} : null) } } as any);
  check(n === 1, 'click on the sound icon -> left to the icon (no double toggle)');
  on({ target: null } as any);
  check(n === 2, 'key press (no element target) -> unlock');

  const log: string[] = [];
  const audio: any = {
    muted: false, currentTime: 3,
    play() { log.push(`play muted=${this.muted}`); return Promise.resolve(); },
    pause() { log.push('pause'); },
  };
  primeAudio(audio);
  await new Promise((r) => setTimeout(r, 0));
  check(log.join(',') === 'play muted=true,pause' && audio.muted === false && audio.currentTime === 0, 'priming plays muted (silent), pauses, restores', log.join(','));
  const refused: any = { muted: false, currentTime: 0, play: () => Promise.reject(new Error('NotAllowedError')), pause() {} };
  primeAudio(refused);
  await new Promise((r) => setTimeout(r, 0));
  check(refused.muted === false, 'still blocked: mute flag restored, no error');
  primeAudio(null);
  check(true, 'no audio element: no-op');

  const dot = renderToStaticMarkup(<SoundBlockedDot />);
  check(/data-testid="sound-blocked-dot"/.test(dot) && /absolute top-1 right-1/.test(dot) && /aria-hidden="true"/.test(dot) && !/<button/.test(dot) && !/[A-Za-z]{3,}<\/span>/.test(dot), 'indicator: a small dot only (no button, no text)');

  console.log('C. reveal detail line');
  const css = read('src/styles/draw-tokens.css');
  const rule = (sel: string) => (css.match(new RegExp(`\\n${sel.replace(/[.]/g, '\\.')} \\{([^}]*)\\}`)) || [])[1] || '';
  const detail = rule('.dl-reveal-detail');
  check(/flex-wrap: wrap/.test(detail) && /font-size: clamp\(18px, min\(1\.95vw, 3\.4vh\), 36px\)/.test(detail) && /line-height: 1\.3/.test(detail) && /padding-bottom: 0\.08em/.test(detail), 'detail wraps, sized by width and height, descenders kept inside');
  check(/bottom: max\(var\(--dl-safe-y\), env\(safe-area-inset-bottom, 0px\)\)/.test(rule('.dl-reveal-lower')), 'lower-third anchored inside the 5% safe margin (and any home bar)');
  check(/margin-top/.test(rule('.dl-reveal-rule')) && /dl-reveal-rule/.test(read('src/components/draw/PrizeVideoReveal.tsx')), 'gold accent line still below the detail');

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
