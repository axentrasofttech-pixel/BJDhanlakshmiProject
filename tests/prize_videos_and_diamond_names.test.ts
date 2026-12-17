/**
 * Prize videos on the winners display + Diamond names instead of "#id".
 *
 * Run: npx tsx tests/prize_videos_and_diamond_names.test.ts
 *
 * A. Video mapping (src/utils/prizeVideos.ts): Thar -> thar.mp4, Alto -> alto.mp4, Honda Activa ->
 *    activa.mp4 (by name, id as fallback), nothing for other prizes; the files are served from
 *    public/assets/videos/ and the odd-named originals are gone from public/.
 * B. Render: the winners-screen video layer renders a muted / looped / inline / autoplay <video> for
 *    a Thar, Alto or Activa winner and NOTHING for any other prize; it stays hidden (preloading)
 *    until the reveal; both the operator winners screen and the live screen mount it.
 * C. Diamond names: diamondDisplayName, no "Diamond #id" / "#{zsmId}" left in the draw screens'
 *    visible text; on the test DB (when reachable) every Diamond list item, the Diamond picker and
 *    the preview carry the Diamond's name and no "#<id>".
 */
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import mysql from 'mysql2/promise';
import { PRIZE_VIDEOS, prizeVideoFor, prizeVideoHasSound, firstVideoWinner } from '../src/utils/prizeVideos';
import PrizeVideoBackdrop from '../src/components/draw/PrizeVideoBackdrop';
import { diamondDisplayName, titleCaseName } from '../src/utils/diamondName';
import { getDrawScopes, getActiveZsms, previewDrawScope } from '../src/server/luckyDrawService';
import { loadConflictingLoans } from '../src/server/drawPool';

let passed = 0;
let failed = 0;
function check(cond: boolean, name: string, detail = '') {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
const ROOT = process.cwd();
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// ------------------------------------------------------------------ A. mapping
function partA() {
  console.log('A. prize -> video mapping');
  const cases: [string, number | null, string | null][] = [
    ['Mahindra Thar 4×4', null, '/assets/videos/thar.mp4'],
    ['Thar', 42, '/assets/videos/thar.mp4'],
    ['MAHINDRA THAR', null, '/assets/videos/thar.mp4'],
    ['Maruti Alto K10', null, '/assets/videos/alto.mp4'],
    ['Maruti Alto Car', 44, '/assets/videos/alto.mp4'],
    ['Honda Activa', 70, '/assets/videos/activa.mp4'],
    ['Honda Activa 6G', null, '/assets/videos/activa.mp4'],
    ['Gold Coin', 12, null],
    ['Wall Clock', null, null],
    ['Mobile', null, null],
    ['Smart TV', null, null],
    ['Altogether Mixer', null, '/assets/videos/alto.mp4'], // name backup: case-insensitive "contains"
    ['Lucky Prize', 42, '/assets/videos/thar.mp4'], // prize id first, whatever the name
    ['Thar', 70, '/assets/videos/activa.mp4'], // id wins over the name
    ['', null, null],
  ];
  for (const [name, id, want] of cases) {
    const got = prizeVideoFor(name, id);
    check(got === want, `"${name}"${id ? ` (#${id})` : ''} -> ${want ?? 'no video'}`, String(got));
  }
  check(prizeVideoFor('', 42) === '/assets/videos/thar.mp4' && prizeVideoFor(null, 44) === '/assets/videos/alto.mp4' && prizeVideoFor(undefined, 70) === '/assets/videos/activa.mp4',
    'prize id fallback when the name is missing');
  const fw = firstVideoWinner([{ prize_name: 'Wall Clock' }, { prize_name: 'Honda Activa' }, { prize_name: 'Thar' }]);
  check(fw?.src === '/assets/videos/activa.mp4' && fw.winner.prize_name === 'Honda Activa', 'firstVideoWinner: first winner (display order) with a video');
  check(firstVideoWinner([{ prize_name: 'Wall Clock' }, { prize_name: 'Mobile' }]) === null && firstVideoWinner(null) === null, 'firstVideoWinner: none for other prizes');

  for (const v of PRIZE_VIDEOS) {
    const f = path.join(ROOT, 'public', v.src.replace(/^\//, ''));
    check(fs.existsSync(f) && fs.statSync(f).size > 100_000, `${v.label}: ${v.src} exists`, f);
  }
  const odd = fs.readdirSync(path.join(ROOT, 'public', 'assets')).filter((n) => /\.mp4$/i.test(n));
  check(odd.length === 0, 'odd-named originals removed from public/assets (no video ships twice)', odd.join(', '));
}

// ------------------------------------------------------------------ B. render
function partB() {
  console.log('B. winners-screen video layer');
  const winnerScreen = (prize: string, active = true) =>
    renderToStaticMarkup(React.createElement(PrizeVideoBackdrop, { src: prizeVideoFor(prize), active }));
  for (const [prize, file] of [['Mahindra Thar 4×4', 'thar.mp4'], ['Maruti Alto K10', 'alto.mp4'], ['Honda Activa', 'activa.mp4']]) {
    const html = winnerScreen(prize);
    check(/<video\b/.test(html) && html.includes(`/assets/videos/${file}`), `${prize}: renders a <video> (${file})`);
    check(/\bmuted\b/.test(html) && /\bloop\b/.test(html) && /playsInline|playsinline/.test(html) && /autoPlay|autoplay/.test(html) && /preload="auto"/.test(html),
      `${prize}: muted, looped, inline, autoplay, preloaded`);
    check(/data-active="true"/.test(html) && /opacity:1/.test(html), `${prize}: visible at the reveal`);
  }
  // Reveal audio: Thar, Alto and Activa all play with sound (muted only when
  // the caller passes muted, or while the reveal is hidden / the tab is in the background)
  check(prizeVideoHasSound('/assets/videos/thar.mp4') && prizeVideoHasSound('/assets/videos/alto.mp4') && prizeVideoHasSound('/assets/videos/activa.mp4'),
    'prizeVideoHasSound is true for thar.mp4, alto.mp4 and activa.mp4');
  check(!prizeVideoHasSound('') && !prizeVideoHasSound(null) && !prizeVideoHasSound('/assets/videos/thar.MP4'),
    'prizeVideoHasSound is false for empty / unknown file names');
  for (const prize of ['Mahindra Thar 4×4', 'Maruti Alto K10', 'Honda Activa']) {
    const src = prizeVideoFor(prize);
    const html = renderToStaticMarkup(React.createElement(PrizeVideoBackdrop, { src, active: true, muted: !prizeVideoHasSound(src) }));
    const tag = html.match(/<video\b[^>]*>/)?.[0] || '';
    check(Boolean(tag) && !/\bmuted\b/.test(tag) && /data-audio-muted="false"/.test(html), `${prize}: visible reveal renders unmuted`);
    const hiddenHtml = renderToStaticMarkup(React.createElement(PrizeVideoBackdrop, { src, active: false, muted: false }));
    check(/\bmuted\b/.test(hiddenHtml.match(/<video\b[^>]*>/)?.[0] || '') && /data-audio-muted="true"/.test(hiddenHtml), `${prize}: hidden reveal stays muted`);
  }
  for (const prize of ['Gold Coin', 'Wall Clock', 'Mobile', 'Smart TV', '']) {
    check(!/<video\b/.test(winnerScreen(prize)), `"${prize || '(none)'}": no <video>`);
  }
  const hidden = winnerScreen('Thar', false);
  check(/<video\b/.test(hidden) && /data-active="false"/.test(hidden) && /opacity:0/.test(hidden) && !/autoPlay|autoplay/.test(hidden),
    'during the spin: loaded hidden, not playing');

  const op = read('src/pages/admin/HierarchicalDrawWorkflow.tsx');
  check(/<PrizeVideoBackdrop\s+src=\{prizeVideoSrc\}\s+active=\{prizeVideoActive\}/.test(op), 'operator / synced screens: video layer mounted');
  check(/firstVideoWinner\(activeBatch\?\.revealedWinners\)/.test(op) && /const prizeVideoActive = winnersScreenShowing && Boolean\(winnersVideo\)/.test(op),
    'operator: video from the declared winners, shown on the winners screen only');
  check(/if \(isWheelSpinPhase && spinVideoSrc && activeBatch\?\.batchId\)/.test(op), 'operator: preloaded from the spin start');
  check(/dl-winners-on-video/.test(op) && /\.dl-winners-on-video \.dl-winner-card/.test(read('src/styles/draw-tokens.css')), 'operator: winner cards readable on top of the video');
  const live = read('src/pages/LiveScreen.tsx');
  check(/<PrizeVideoBackdrop\s+src=\{prizeVideoSrc\}\s+active=\{revealMode\}/.test(live) &&
    /<PrizeVideoBackdrop[\s\S]{0,120}src=\{\(isSpinning \|\| isBatchCompleted\) && !singleVideoDraw \? prizeVideoSrc : null\}[\s\S]{0,60}active=\{prizeVideoActive\}/.test(live),
    'live screen: video loads from the spin, plays at the reveal');
  check(/const prizeVideoActive = Boolean\(isBatchCompleted && spotlightWinner && prizeVideoSrc\)/.test(live), 'live screen: shown with the winner spotlight only');
  check(/winAudioRef\.current\.play\(\)/.test(live), 'cheer sound unchanged');
}

// ------------------------------------------------------------------ C. names
async function partC() {
  console.log('C. Diamond names');
  check(diamondDisplayName('Diamond', 'Sandip karale') === 'Diamond — Sandip Karale', 'Diamond — Sandip Karale');
  check(diamondDisplayName('Diamond1', 'Praveen mishra') === 'Diamond1 — Praveen Mishra', 'Diamond1 — Praveen Mishra');
  check(titleCaseName('  sandip   karale ') === 'Sandip Karale', 'title case, spaces collapsed');

  const files = [
    'src/pages/admin/HierarchicalDrawWorkflow.tsx',
    'src/pages/LiveScreen.tsx',
    'src/pages/admin/AdminDrawsDashboard.tsx',
    'src/pages/admin/AdminLiveScreenControlRoom.tsx',
    'src/server/zsmSubDraw.ts',
  ];
  for (const f of files) {
    const src = read(f).replace(/^\s*(\/\/|\*).*$/gm, '');
    const bad = src.match(/levelLabel\('ZSM'\)\}? ?#|Diamond #\$?\{|\{levelLabel\('ZSM'\)\} #\{/g);
    check(!bad, `${f}: no "Diamond #<id>" in visible text`, (bad || []).join(' '));
  }
  const svc = read('src/server/luckyDrawService.ts');
  check(/const display_label = diamondDisplayName\(r\.name, r\.full_name\)/.test(svc), 'Diamond picker label = Diamond name');
  check(/zsmName = diamondDisplayName\(z\.name, z\.full_name\)/.test(read('src/server/drawWorkflowService.ts'))
    && /zsmName = diamondDisplayName\(z\.name, z\.full_name\)/.test(read('src/server/drawListSnapshot.ts')), 'workflow + list snapshot: Diamond name on every item / progress line');
  const ui = read('src/pages/admin/AdminDrawsDashboard.tsx');
  check(/title=\{`ID \$\{selectedZsmId\}`\}/.test(ui), 'admin: the id stays in a tooltip only');

  // test DB (read-only)
  const url = String(process.env.DATABASE_URL || '').replace(/^"|"$/g, '');
  let u: URL;
  try { u = new URL(url); } catch { console.log('  SKIP  no DATABASE_URL'); return; }
  if (!['localhost', '127.0.0.1'].includes(u.hostname) || u.pathname.replace(/^\//, '') !== 'dhanlakshmi_local_test') {
    console.log('  SKIP  DATABASE_URL is not localhost/dhanlakshmi_local_test'); return;
  }
  const pool: any = mysql.createPool({ uri: url, connectionLimit: 4 });
  try {
    try { await pool.query('SELECT 1'); } catch (e: any) { console.log(`  SKIP  test DB unreachable (${e.message})`); return; }
    const zsms = await getActiveZsms(pool);
    check(zsms.length > 0, 'test DB has active Diamonds', String(zsms.length));
    const conflicts = await loadConflictingLoans(pool);
    for (const z of zsms.slice(0, 4)) {
      const want = diamondDisplayName(z.name, z.full_name);
      check(z.display_label === want && !new RegExp(`#${z.id}\\b`).test(z.display_label), `picker: "${z.display_label}"`);
      const items = await getDrawScopes(pool, 'ZSM', z.id, conflicts);
      check(items.length > 0 && items.every((i: any) => String(i.scope_name).startsWith(want) && !new RegExp(`#${z.id}\\b`).test(i.scope_name)),
        `list items named "${want}…"`, items.map((i: any) => i.scope_name).join(' | '));
      const pv = await previewDrawScope(pool, 'ZSM', z.id, z.id, conflicts, items[0]?.sub_draw || null);
      check(String(pv.scope_name).startsWith(want) && pv.zsm_name === want && !new RegExp(`#${z.id}\\b`).test(pv.scope_name), `preview named "${pv.scope_name}"`);
    }
  } finally {
    await pool.end();
  }
}

(async () => {
  partA();
  partB();
  await partC();
  console.log(`\nRESULTS: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})().catch((e) => {
  console.error('❌ [FAIL] suite error:', e?.stack || e);
  process.exit(1);
});
