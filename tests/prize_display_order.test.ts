/**
 * Winners display order by prize (DISPLAY ONLY): E-Scooty, Cycle, Cooler, Home Theatre, Mixer, Silver Coin,
 * Dinner Set, Induction, Table/Tower Fan, Gas Shegadi, Iron, Wall Clock; other prizes after, in their
 * current order; same prize keeps the reveal order.
 * A. config / sort; B. applied on the operator + live grids, gift chips, batch list + Excel, location
 * list + PDF/Excel; selection / proofs untouched; C. dhanlakshmi_local_test: SQL order = JS order.
 * Run: npx tsx tests/prize_display_order.test.ts
 */
import 'dotenv/config';
import fs from 'fs';
import { execSync } from 'child_process';
import { PRIZE_DISPLAY_ORDER, prizeDisplayRank, sortWinnersForDisplay, sortByPrizeDisplay } from '../src/utils/prizeDisplayOrder';

let passed = 0, failed = 0;
const check = (c: boolean, n: string, d = '') => { if (c) { passed++; console.log(`  PASS  ${n}`); } else { failed++; console.log(`  FAIL  ${n}${d ? ' — ' + d : ''}`); } };
const read = (p: string) => fs.readFileSync(p, 'utf8');
const ORDER = ['Electric Bike', 'Cycle', 'Cooler', 'Home Theatre', 'Mixer', 'Silver Coin', 'Dinner Set', 'Induction', 'Table Fan', 'Gas Shegadi', 'Iron', 'Wall Clock'];

console.log('A. config');
check(PRIZE_DISPLAY_ORDER.length === 12 && ORDER.every((n, i) => prizeDisplayRank(n) === i), '12 prizes in the requested order');
check(prizeDisplayRank('E-Scooty') === 0 && prizeDisplayRank('इ. स्कुटी') === 0 && prizeDisplayRank('Tower Fan') === 8 && prizeDisplayRank('घड्याळ') === 11 && prizeDisplayRank('WALL CLOCK') === 11, 'aliases / Marathi / case');
check(prizeDisplayRank('', 49) === 11 && prizeDisplayRank(undefined, 47) === 0, 'by id when no name');
check(prizeDisplayRank('Mobile', 65) === 12 && prizeDisplayRank('OTG Oven') === 12, 'Diamond prizes unlisted -> after');
const ws = [
  { id: 1, prize_name: 'Wall Clock' }, { id: 2, prize_name: 'Mobile' }, { id: 3, prize_name: 'Cycle' }, { id: 4, prize_name: 'Wall Clock' },
  { id: 5, prize_name: 'RO (water Purifier)' }, { id: 6, prize_name: 'Electric Bike' }, { id: 7, prize_name: 'Cycle' }, { id: 8, prize_name: 'Mobile' },
];
const s = sortWinnersForDisplay(ws).map((w) => w.id).join(',');
check(s === '6,3,7,1,4,2,5,8', 'E-Scooty first, same prize keeps reveal order, unlisted after in current order', s);
check(ws.map((w) => w.id).join(',') === '1,2,3,4,5,6,7,8', 'input not mutated');
check(sortByPrizeDisplay([{ name: 'Iron' }, { name: 'Cooler' }], (p) => ({ name: p.name })).map((p) => p.name).join() === 'Cooler,Iron', 'gift chips sort');
check(sortWinnersForDisplay(null).length === 0, 'empty-safe');

console.log('B. where it applies');
const op = read('src/pages/admin/HierarchicalDrawWorkflow.tsx');
check(/const winnersList: any\[\] = useMemo\(\(\) => sortWinnersForDisplay\(/.test(op) && /WINNER #\{idx \+ 1\}/.test(op), 'operator Winners Declared grid sorted, WINNER # follows it');
check(/sortByPrizeDisplay\(popupPrizesPreview/.test(op), 'gift chips of the selected scope sorted');
const live = read('src/pages/LiveScreen.tsx');
check(/displayWinners = useMemo\(\(\) => sortWinnersForDisplay\(currentWinners\)/.test(live) && (live.match(/displayWinners\.(map|slice)/g) || []).length === 2, 'live screen / synced devices lists sorted');
const post = read('src/components/draw/PostDrawWinnersAnnouncement.tsx');
check(/sortWinnersForDisplay\(winnersProp \|\| \[\]\)\.map\(\(w, i\) => \(\{ \.\.\.w, reveal_order: i \+ 1 \}\)\)/.test(post), 'batch winners list + Excel export: display order and numbering');
check(/g\.winners = sortWinnersForDisplay\(g\.winners\)/.test(read('src/server/winnersLocationService.ts')), 'location PDF / Excel sorted');
check(/winnersOrderBy\(filters\)/.test(read('src/server/winnersQueryService.ts')), 'location list (paged in SQL) sorted');
const changed = execSync('git diff --name-only HEAD', { encoding: 'utf8' });
check(!/luckyDrawService|drawProof|drawWorkflowService|drawBatch/i.test(changed), 'selection / assignment / proofs untouched', changed);

(async () => {
  console.log('C. dhanlakshmi_local_test (read-only)');
  const url = String(process.env.DATABASE_URL || '').replace(/^"|"$/g, '');
  let u: URL | null = null;
  try { u = new URL(url); } catch { /* skip */ }
  if (!u || !['localhost', '127.0.0.1'].includes(u.hostname) || u.pathname.slice(1) !== 'dhanlakshmi_local_test') console.log('  SKIP  no local test DB');
  else {
    const mysql = (await import('mysql2/promise')).default;
    const { listWinners } = await import('../src/server/winnersQueryService');
    const { loadLocationGroups } = await import('../src/server/winnersLocationService');
    const pool: any = mysql.createPool({ uri: url, connectionLimit: 3 });
    try {
      const [[loc]]: any = await pool.query(`SELECT COALESCE(w.location_id, r.location_id) id, COUNT(DISTINCT w.prize_id) np FROM winners w JOIN retailers r ON r.id=w.retailer_id
        JOIN draw_batches db ON db.batch_id=w.batch_id AND db.status='COMPLETED' WHERE w.announced=1 GROUP BY 1 ORDER BY np DESC LIMIT 1`);
      const r: any = await listWinners(pool, { kind: 'admin' }, { locationId: Number(loc.id) } as any, { page: 1, limit: 100, maskMobiles: false });
      const ranks = r.winners.map((w: any) => prizeDisplayRank(w.prize_name, w.prize_id));
      check(ranks.every((x: number, i: number) => i === 0 || ranks[i - 1] <= x), `location list in prize order (${loc.np} prizes, ${r.winners.length} rows)`);
      const all: any = await listWinners(pool, { kind: 'admin' }, {} as any, { page: 1, limit: 5, maskMobiles: false });
      const t = all.winners.map((w: any) => w.declared_at);
      check(t.every((x: string, i: number) => i === 0 || t[i - 1] >= x), 'All winners list unchanged (newest first)');
      const { groups } = await loadLocationGroups(pool, { locationId: Number(loc.id) } as any, { maskMobiles: false });
      const gr = groups[0].winners.map((w: any) => prizeDisplayRank(w.prize_name, w.prize_id));
      check(gr.every((x: number, i: number) => i === 0 || gr[i - 1] <= x) && groups[0].last_declared_at >= groups[0].winners[0].declared_at, 'location export rows in prize order; last declared still the newest');
    } finally { await pool.end(); }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
