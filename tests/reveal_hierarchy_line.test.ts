/**
 * Single-winner prize video reveal, header line 3 (under the scope name):
 * the winner's OTHER levels, top-down, starting with Diamond, never the draw's own level; names as
 * stored in hierarchy_users (same source as line 2), on the operator and live screens.
 * Run: npx tsx tests/reveal_hierarchy_line.test.ts
 */
import 'dotenv/config';
import fs from 'fs';
import { revealHierarchyText } from '../src/utils/prizeVideos';

let passed = 0, failed = 0;
const check = (c: boolean, n: string, d = '') => { if (c) { passed++; console.log(`  PASS  ${n}`); } else { failed++; console.log(`  FAIL  ${n}${d ? ' — ' + d : ''}`); } };
const W = { reveal_diamond_name: 'Sandip karale', reveal_platinum_name: 'Ashwath deshmukh', reveal_gold_name: 'Vaibhav chavan', reveal_silver_name: 'Akshay Hanchate' };

console.log('A. line 3 per draw level');
check(revealHierarchyText(W, 'ZSM') === 'Platinum: Ashwath deshmukh · Gold: Vaibhav chavan · Silver: Akshay Hanchate', 'Diamond draw (Thar): Platinum · Gold · Silver', revealHierarchyText(W, 'ZSM'));
check(revealHierarchyText(W, 'RSM') === 'Diamond: Sandip karale · Gold: Vaibhav chavan · Silver: Akshay Hanchate', 'Platinum draw (Alto): Diamond · Gold · Silver');
check(revealHierarchyText(W, 'ASM') === 'Diamond: Sandip karale · Platinum: Ashwath deshmukh · Silver: Akshay Hanchate', 'Gold draw (Activa): Diamond · Platinum · Silver');
check(revealHierarchyText(W, 'bsm') === 'Diamond: Sandip karale · Platinum: Ashwath deshmukh · Gold: Vaibhav chavan', 'Silver draw: Diamond · Platinum · Gold');
check(revealHierarchyText({ ...W, reveal_platinum_name: '' }, 'ASM') === 'Diamond: Sandip karale · Silver: Akshay Hanchate', 'missing name skipped');
check(revealHierarchyText(null, 'ASM') === '', 'no winner -> empty');

console.log('B. source');
const info = fs.readFileSync('src/server/revealWinnerInfo.ts', 'utf8');
check(!/titleCaseName/.test(info) && /reveal_diamond_name/.test(info), 'names as stored (no re-capitalisation), Diamond added');
check(/hz ON hz\.id = w\.zsm_id/.test(info) && /fz ON fz\.id = fr\.parent_id/.test(info), 'Diamond from the snapshot zsm_id, fallback current mapping');
check(/revealHierarchyText\(winnersVideo\.winner as any, activeScope\?\.drawLevel \|\| activeLevel\)/.test(fs.readFileSync('src/pages/admin/HierarchicalDrawWorkflow.tsx', 'utf8')), 'operator screen passes the draw level');
check(/revealHierarchyText\(spotlightWinner as any, drawLevel \|\| 'ASM'\)/.test(fs.readFileSync('src/pages/LiveScreen.tsx', 'utf8')), 'live screen / synced devices pass the draw level');

(async () => {
  console.log('C. dhanlakshmi_local_test (read-only)');
  const url = String(process.env.DATABASE_URL || '').replace(/^"|"$/g, '');
  let u: URL | null = null;
  try { u = new URL(url); } catch { /* skip */ }
  if (!u || !['localhost', '127.0.0.1'].includes(u.hostname) || u.pathname.slice(1) !== 'dhanlakshmi_local_test') console.log('  SKIP  no local test DB');
  else {
    const mysql = (await import('mysql2/promise')).default;
    const { attachRevealInfo } = await import('../src/server/revealWinnerInfo');
    const pool: any = mysql.createPool({ uri: url, connectionLimit: 2 });
    try {
      const [[r]]: any = await pool.query(`SELECT w.id, w.coupon_id, hz.full_name AS z, ha.full_name AS a FROM winners w
        JOIN hierarchy_users hz ON hz.id = w.zsm_id JOIN hierarchy_users ha ON ha.id = w.asm_id LIMIT 1`);
      if (!r) console.log('  SKIP  no winner with a snapshot');
      else {
        const o: any = { id: r.id, coupon_id: r.coupon_id };
        await attachRevealInfo(pool, o);
        const clean = (s: string) => String(s || '').replace(/\s+/g, ' ').trim();
        check(o.reveal_diamond_name === clean(r.z) && o.reveal_gold_name === clean(r.a), `names exactly as stored ("${o.reveal_diamond_name}", "${o.reveal_gold_name}")`);
      }
    } finally { await pool.end(); }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
