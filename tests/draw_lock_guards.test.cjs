/**
 * DRAW LOCK guards (static, no DB): system_settings.draws_locked.
 *
 * Run: node tests/draw_lock_guards.test.cjs
 *
 * 1. Every SQL write to winners / winners_reverted / draw_batches / draw_batch_proofs /
 *    zsm_prize_inventory / prizes.drawn_quantity in server code sits in a function that checks the
 *    lock (executePoolSelectionAndInsert, revertDrawBatchOnConnection: SELECT ... FOR UPDATE inside
 *    the transaction) or is the allowed completion of an IN_PROGRESS batch / the start-up backfill.
 * 2. Every route that starts a draw or reverts answers 423 (respondIfDrawsLocked).
 * 3. Nothing in the server writes draws_locked except the INSERT IGNORE seed ('1'), and the
 *    system-settings API cannot change it.
 */
const fs = require('fs');
const path = require('path');


const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
let passed = 0;
let failed = 0;
const check = (cond, name, detail = '') => {
  if (cond) { passed++; console.log(`  ✅ [PASS] ${name}`); }
  else { failed++; console.error(`  ❌ [FAIL] ${name}${detail ? ` — ${detail}` : ''}`); }
};

const walk = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((d) =>
  d.isDirectory() ? walk(`${dir}/${d.name}`) : /\.ts$/.test(d.name) ? [`${dir}/${d.name}`] : []);
const files = ['server.ts', ...walk('src/server')];

console.log('1. Every write to the draw tables is behind the lock');
const WRITE = /(INSERT\s+(IGNORE\s+)?INTO|UPDATE|DELETE\s+(\w+\s+)?FROM|TRUNCATE(\s+TABLE)?|REPLACE\s+INTO)\s+`?(winners|winners_reverted|draw_batches|zsm_prize_inventory|draw_batch_proofs)`?\b|UPDATE\s+prizes\s+SET\s+drawn_quantity/gi;
const GUARDED = new Set(['executePoolSelectionAndInsert', 'revertDrawBatchOnConnection']);
const ALLOWED = new Set(['createDrawBatch', 'revealNextWinner', 'completeBatchAllWinners', 'migrateDB']);
const seen = new Set();
for (const f of files) {
  const s = read(f);
  let m;
  while ((m = WRITE.exec(s))) {
    const fm = [...s.slice(0, m.index).matchAll(/(?:async\s+)?function\s+(\w+)\s*\(/g)].pop();
    const fn = fm ? fm[1] : '(top level)';
    seen.add(fn);
    const line = s.slice(0, m.index).split('\n').length;
    check(GUARDED.has(fn) || ALLOWED.has(fn), `${f}:${line} ${m[0].replace(/\s+/g, ' ')} in ${fn}`, 'not behind the draw lock');
  }
}
check(seen.has('executePoolSelectionAndInsert') && seen.has('revertDrawBatchOnConnection'), 'the insert and revert functions were found');
const lds = read('src/server/luckyDrawService.ts');
for (const fn of GUARDED) {
  const start = lds.indexOf(`function ${fn}(`);
  const body = lds.slice(start, start + 2500);
  const guard = body.indexOf('await assertDrawsUnlocked(connection, { forUpdate: true })');
  const firstQuery = body.search(/await (connection|hasSubDrawColumn)\b[^;]*\(/);
  check(guard > 0 && (firstQuery < 0 || guard <= firstQuery), `${fn}: lock read FOR UPDATE on the transaction connection before its first query`);
}
// The callers open the transaction (after the global draw lock) and call the insert first
for (const fn of ['createDrawBatch', 'executeCompleteDrawBatch']) {
  const start = lds.indexOf(`export async function ${fn}(`);
  const body = lds.slice(start, lds.indexOf('\nexport async function', start + 10));
  check(/await acquireGlobalDrawLock\(lockConn\);[\s\S]*?await connection\.beginTransaction\(\);\s*const \{[^}]*\} = await executePoolSelectionAndInsert\(/.test(body),
    `${fn}: GET_LOCK global -> BEGIN -> executePoolSelectionAndInsert (lock read is the first statement)`);
  check(/Recovered|recovered: true/.test(body.slice(0, body.indexOf('await assertDrawsUnlocked(pool)'))),
    `${fn}: the IN_PROGRESS resume path comes before the lock check`);
}
const drs = read('src/server/drawRevertService.ts');
check(/await acquireGlobalDrawLock\(conn\);[\s\S]*?await conn\.beginTransaction\(\);\s*try \{\s*\/\/[^\n]*\n\s*await assertDrawsUnlocked\(conn, \{ forUpdate: true \}\);/.test(drs),
  'Level Reset ALL: GET_LOCK global -> BEGIN -> lock read FOR UPDATE');
check(/export async function executeRevertOperation[\s\S]*?\{\s*\/\/[^\n]*\n\s*await assertDrawsUnlocked\(pool\);/.test(drs), 'executeRevertOperation checks before writing anything (no FAILED audit row)');

console.log('2. Routes answer 423');
const srv = read('server.ts');
const ROUTES = [
  ['post', '/api/draw/batch/create'],
  ['post', '/api/draw/batch/execute-complete'],
  ['post', '/api/draw/workflow/execute-draw'],
  ['post', '/api/draw/batch/revert'],
  ['post', '/api/admin/draw-revert/execute'],
];
for (const [method, route] of ROUTES) {
  const i = srv.indexOf(`app.${method}("${route}"`);
  const next = srv.indexOf('\n  app.', i + 10);
  const body = srv.slice(i, next);
  const n = (body.match(/respondIfDrawsLocked\(res, err\)/g) || []).length;
  check(i > 0 && n >= 1, `${method.toUpperCase()} ${route} maps the draw lock to 423 (${n} catch block(s))`);
}
check((srv.slice(srv.indexOf('app.post("/api/admin/draw-revert/execute"')).match(/respondIfDrawsLocked/g) || []).length >= 2,
  'draw-revert/execute: both the LEVEL_RESET_ALL and the BATCH/LOCATION/LEVEL branch answer 423');
const lockMod = read('src/server/drawLock.ts');
check(/DRAWS_LOCKED_HTTP_STATUS = 423/.test(lockMod) && /'Draws are locked\. Contact the administrator\.'/.test(lockMod), '423 + "Draws are locked. Contact the administrator."');
check(/if \(!rows \|\| rows\.length === 0\) return true;/.test(lockMod) && /!== '0'/.test(lockMod), 'fail closed: missing row or any value but 0 = locked');
check(!/cache/i.test(lockMod.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), 'drawLock.ts keeps no cache');

console.log('3. Only the database changes the lock');
// Every mention of the setting in server code: the SELECT key constant in drawLock.ts, or the
// VALUES ('draws_locked', '1', ...) line of an INSERT IGNORE seed. No UPDATE / REPLACE / DELETE anywhere.
let mentions = 0;
for (const f of files) {
  const lines = read(f).split('\n');
  lines.forEach((ln, i) => {
    if (!/draws_locked/.test(ln) || /^\s*(\*|\/\/|\/\*)/.test(ln)) return;
    mentions++;
    const prev = lines.slice(Math.max(0, i - 3), i).join(' ');
    const isKeyConst = f === 'src/server/drawLock.ts' && /export const DRAWS_LOCKED_SETTING_KEY = 'draws_locked';/.test(ln);
    const isSeed = /VALUES \('draws_locked', '1',/.test(ln) && /INSERT IGNORE INTO/.test(prev);
    const isComment = /^\s*\/\/|DRAW LOCK \(system_settings\.draws_locked/.test(ln);
    // JSON answer key of the 423 / lock-status responses (not SQL)
    if (/\bdraws_locked: (true|drawsLocked)\b/.test(ln) && !/system_settings|setting_value/.test(ln)) return;
    check(isKeyConst || isSeed || isComment, `${f}:${i + 1} mentions draws_locked only as the read key or an INSERT IGNORE '1' seed`, ln.trim().slice(0, 100));
  });
}
check(mentions >= 2, `draws_locked found in server code (${mentions} line(s))`);
const sqlWriters = files.filter((f) =>
  /(UPDATE|REPLACE INTO|DELETE FROM)\s+\\?`?system_settings\\?`?[^;]*(draws_locked|DRAWS_LOCKED_SETTING_KEY)/i.test(read(f))
);
check(sqlWriters.length === 0, `no UPDATE/REPLACE/DELETE of draws_locked in ${files.length} server files`, sqlWriters.join(', '));
const sss = read('src/server/systemSettingsService.ts');
const upd = sss.slice(sss.indexOf('export async function updateSystemSettings'), sss.indexOf('export function checkOperationsNotPaused'));
check(upd.length > 100 && !/draws_locked/.test(upd), 'updateSystemSettings (the settings API) cannot write draws_locked');
check(!/app\.(post|put|patch|delete)\([^)]*lock-status/.test(srv) && /app\.get\("\/api\/draw\/lock-status"/.test(srv), '/api/draw/lock-status is read-only (GET only)');

console.log(`\nRESULT: ${passed} PASSED, ${failed} FAILED`);
process.exit(failed ? 1 : 0);
