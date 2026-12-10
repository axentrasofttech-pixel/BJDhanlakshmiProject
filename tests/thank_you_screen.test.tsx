/**
 * Thank You screen: shown only when EVERY draw of the campaign is completed; a revert brings the
 * draw list back. No numbers on the screen.
 *
 * A. computeLevelCompletion (the server's allLevelsCompleted rule), level order off AND on:
 *    everything done -> complete; one Thar / one Diamond 116-prize draw / one Silver pending -> not
 *    complete; a revert (a completed draw becomes pending again) -> not complete.
 * B. Display rules: operator / synced devices only on the list screen after the last NEXT, never over a
 *    draw or reveal; the live screen only on the idle stage; a revert -> the list again.
 * C. Render: logo, "Thank You", message, contact note; no digits; no buttons without `actions`;
 *    every language (en / hi / mr) has the texts.
 * D. Wiring (source): the endpoint answers a yes/no only; the live screen re-checks after every NEXT
 *    (CLEAR_LIVE_SCREEN) and revert; the operator hides the list popup under it; cheer.mp3 never loops;
 *    the admin preview ?preview=thankyou.
 * E. dhanlakshmi_local_test (read-only, skipped without a DB): the status's allLevelsCompleted equals
 *    computeLevelCompletion over its own progress.
 *
 * Run: npx tsx tests/thank_you_screen.test.tsx
 */
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import i18n from '../src/i18n';
import ThankYouScreen from '../src/components/draw/ThankYouScreen';
import { computeLevelCompletion } from '../src/server/drawWorkflowService';
import { operatorShowsThankYou, liveShowsThankYou, isThankYouPreview } from '../src/utils/thankYou';

let passed = 0;
let failed = 0;
function check(cond: boolean, name: string, detail = '') {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');

type L = 'BSM' | 'ASM' | 'RSM' | 'ZSM';
const prog = (pending: Partial<Record<L, number>> = {}, completed: Partial<Record<L, number>> = {}) => ({
  BSM: { pending: pending.BSM ?? 0, completed: completed.BSM ?? 17 },
  ASM: { pending: pending.ASM ?? 0, completed: completed.ASM ?? 4 },
  RSM: { pending: pending.RSM ?? 0, completed: completed.RSM ?? 2 },
  // Diamond: both 116-prize draws + both Thar draws
  ZSM: { pending: pending.ZSM ?? 0, completed: completed.ZSM ?? 4 },
});
const noLock = () => null;
const all = (r: Record<L, boolean>) => r.BSM && r.ASM && r.RSM && r.ZSM;

function partA() {
  console.log('A. completion rule (allLevelsCompleted), order off and on');
  for (const order of [false, true]) {
    const tag = order ? 'order ON' : 'order OFF';
    check(all(computeLevelCompletion(prog(), order, noLock)), `${tag}: every draw done -> complete`);
    check(!all(computeLevelCompletion(prog({ ZSM: 1 }, { ZSM: 3 }), order, noLock)), `${tag}: one Thar pending -> NOT complete`);
    check(!all(computeLevelCompletion(prog({ ZSM: 3 }, { ZSM: 1 }), order, noLock)), `${tag}: a Diamond 116-prize draw pending -> NOT complete`);
    check(!all(computeLevelCompletion(prog({ BSM: 1 }, { BSM: 16 }), order, noLock)), `${tag}: one Silver location pending (e.g. reverted) -> NOT complete`);
    check(!all(computeLevelCompletion(prog({ ASM: 1 }, { ASM: 3 }), order, noLock)), `${tag}: one Gold draw pending -> NOT complete`);
    check(!all(computeLevelCompletion(prog({}, { BSM: 0, ASM: 0, RSM: 0, ZSM: 0 }), order, noLock)), `${tag}: nothing drawn -> NOT complete`);
  }
  check(!all(computeLevelCompletion(prog(), true, (l) => (l === 'ZSM' ? 'locked' : null))), 'order ON: a locked level is never complete');
}

function partB() {
  console.log('B. when the screen shows');
  const base = { allLevelsCompleted: true, stage: 'SELECTING_LOCATION', hasActiveBatch: false, hasRemoteDraw: false };
  check(!operatorShowsThankYou({ ...base, stage: 'WINNERS_SCREEN', hasActiveBatch: true }), 'operator: last draw\'s winners still on screen -> no Thank You');
  check(!operatorShowsThankYou({ ...base, stage: 'SPINNING', hasActiveBatch: true }), 'operator: spinning -> no Thank You');
  check(operatorShowsThankYou(base), 'operator / synced device: after the last NEXT (list screen, all complete) -> Thank You');
  check(!operatorShowsThankYou({ ...base, hasRemoteDraw: true }), 'synced device: a draw running on another device -> no Thank You');
  check(!operatorShowsThankYou({ ...base, allLevelsCompleted: false }), 'operator: after a revert (not complete) -> the draw list again');
  check(!operatorShowsThankYou({ ...base, allLevelsCompleted: undefined }), 'operator: status not loaded -> no Thank You');

  const idle = { campaignComplete: true, batchId: null, isSpinning: false, countdown: null, hasWheel: false };
  check(liveShowsThankYou(idle), 'live screen: idle stage, all complete -> Thank You');
  check(!liveShowsThankYou({ ...idle, batchId: 'B1' }), 'live screen: winners of the last draw still showing -> no Thank You');
  check(!liveShowsThankYou({ ...idle, countdown: 3 }) && !liveShowsThankYou({ ...idle, isSpinning: true }) && !liveShowsThankYou({ ...idle, hasWheel: true }),
    'live screen: countdown / spin / wheel -> no Thank You');
  check(!liveShowsThankYou({ ...idle, campaignComplete: false }), 'live screen: after a revert -> normal stage');
  check(isThankYouPreview('?preview=thankyou') && !isThankYouPreview('?tab=draws') && !isThankYouPreview(''), 'preview only with ?preview=thankyou');
}

async function partC() {
  console.log('C. render');
  for (const lng of ['en', 'hi', 'mr']) {
    await i18n.changeLanguage(lng);
    const html = renderToStaticMarkup(<ThankYouScreen soundOn={false} />);
    const text = html.replace(/<[^>]+>/g, ' ');
    const T = (k: string) => String(i18n.t(`thankYou.${k}`));
    check(['heading', 'message', 'contactNote', 'eventName'].every((k) => T(k) && !T(k).startsWith('thankYou.') && text.includes(T(k))),
      `${lng}: heading, message, event name and contact note shown`);
    check(!/[0-9०-९]/.test(text), `${lng}: no numbers on the screen (date loads later from /api/draw-settings)`, text.match(/[0-9०-९]+/g)?.join(',') || '');
    check(!/<button|<a /.test(html), `${lng}: no buttons / links without actions (live screen)`);
    check(html.includes('/logo_dhanlakshmi_transparent.png'), `${lng}: Dhanlakshmi Mahaevents logo`);
  }
  await i18n.changeLanguage('en');
  check(String(i18n.t('thankYou.heading')) === 'Thank You', 'en heading is "Thank You"');
  const withActions = renderToStaticMarkup(<ThankYouScreen soundOn={false} actions={<a href="/admin/winners">View winners</a>} />);
  check(withActions.includes('thank-you-actions') && withActions.includes('/admin/winners'), 'operator: actions in the corner (View winners)');
}

function partD() {
  console.log('D. wiring');
  const server = read('server.ts');
  const ep = server.slice(server.indexOf('"/api/draw/campaign-complete"'), server.indexOf('"/api/draw/campaign-complete"') + 600);
  check(/authenticateDrawWorkflowToken/.test(ep) && /allCompleted: Boolean\(result\.allLevelsCompleted\)/.test(ep) && !/progress|count/i.test(ep.split('res.json')[1]?.split(')')[0] || ''),
    'GET /api/draw/campaign-complete: authenticated, same allLevelsCompleted, a yes/no only');
  const wf = read('src/server/drawWorkflowService.ts');
  check(/computeLevelCompletion\(progress, orderEnforced, lockReason\)/.test(wf), 'workflow status uses computeLevelCompletion');
  const live = read('src/pages/LiveScreen.tsx');
  const clear = live.slice(live.indexOf("s.on('CLEAR_LIVE_SCREEN'"), live.indexOf("s.on('BATCH_DRAW_REVERTED'"));
  check(clear.includes('refreshCampaignComplete()'), 'live screen re-checks after every finished reveal (NEXT)');
  const rev = live.slice(live.indexOf("s.on('BATCH_DRAW_REVERTED'"), live.indexOf("s.on('BATCH_DRAW_REVERTED'") + 300);
  check(rev.includes('setCampaignComplete(false)') && rev.includes('refreshCampaignComplete()'), 'live screen: a revert hides the Thank You screen at once');
  check(/<ThankYouScreen soundOn=\{!isMuted\} \/>/.test(live), 'live screen: no buttons');
  const op = read('src/pages/admin/HierarchicalDrawWorkflow.tsx');
  check(/showLocationPopup && !showThankYou/.test(op) && /href="\/admin\/winners"/.test(op), 'operator: list popup hidden under it, View winners -> /admin/winners');
  const comp = read('src/components/draw/ThankYouScreen.tsx');
  check(/new Audio\('\/cheer\.mp3'\)/.test(comp) && /a\.loop = false/.test(comp) && /playedRef/.test(comp), 'sound: cheer.mp3 once, never looping');
  const app = read('src/App.tsx');
  const wfSrc = read('src/pages/admin/HierarchicalDrawWorkflow.tsx');
  check(/<Route path="\/admin\/draws" element=\{<DrawsEntry \/>\} \/>/.test(app) &&
    /previewThankYou = typeof window !== 'undefined' && isThankYouPreview\(window\.location\.search\) && Boolean\(getAdminSessionToken\(\)\)/.test(wfSrc),
    'preview ?preview=thankyou on /admin/draws is admin-only (others get the draw-key screen)');
}

async function partE() {
  console.log('E. dhanlakshmi_local_test (read-only)');
  const url = String(process.env.DATABASE_URL || '').replace(/^"|"$/g, '');
  let u: URL;
  try { u = new URL(url); } catch { console.log('  SKIP  no DATABASE_URL'); return; }
  if (!['localhost', '127.0.0.1'].includes(u.hostname) || u.pathname.replace(/^\//, '') !== 'dhanlakshmi_local_test') {
    console.log('  SKIP  DATABASE_URL is not localhost/dhanlakshmi_local_test'); return;
  }
  const mysql = (await import('mysql2/promise')).default;
  const { getWorkflowStatus } = await import('../src/server/drawWorkflowService');
  const { isLevelOrderEnforced } = await import('../src/server/drawLevelOrder');
  const { campaignLevelLockReason } = await import('../src/server/luckyDrawService');
  const pool = mysql.createPool({ uri: url, connectionLimit: 4 });
  try {
    const st: any = await getWorkflowStatus(pool as any);
    const r = computeLevelCompletion(st.progress, isLevelOrderEnforced(), (l) => campaignLevelLockReason(l, st.progress));
    check(st.allLevelsCompleted === all(r), `status allLevelsCompleted (${st.allLevelsCompleted}) = computeLevelCompletion`);
    const anyPending = ['BSM', 'ASM', 'RSM', 'ZSM'].some((l) => st.progress[l].pending > 0);
    check(!anyPending || st.allLevelsCompleted === false, 'any pending draw -> no Thank You');
  } catch (e: any) {
    console.log(`  SKIP  database not reachable (${e?.code || e?.message})`);
  } finally {
    await pool.end();
  }
}

(async () => {
  partA();
  partB();
  await partC();
  partD();
  await partE();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
