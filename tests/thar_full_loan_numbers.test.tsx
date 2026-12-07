/**
 * Thar draw only: the spin screen's slider shows FULL loan numbers; every other draw stays masked.
 * A. Server helper (fake pool): a Thar batch (ZSM + sub_draw THAR, read from draw_batches) gets the full
 *    loan numbers back into its segments (by coupon id, only when the mask matches); MAIN Diamond,
 *    Silver / Gold / Platinum, unknown batches and an old schema stay masked.
 * B. Slider (SSR): full numbers only with the Thar opt-in AND an unmasked wheel; no opt-in, or any
 *    masked candidate -> masked. The winner too.
 * C. Wiring (source): every batch payload with wheel segments goes through revealTharLoans after the
 *    masking; the wheel text stays "Dhanlakshmi Mahaevents"; the screens opt in for Thar only.
 * D. dhanlakshmi_local_test (read-only, skipped without it): a real non-Thar batch stays masked; a Thar
 *    batch (if one exists) gets full numbers.
 *
 * Run: npx tsx tests/thar_full_loan_numbers.test.tsx
 */
import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { revealTharLoans, isTharDraw } from '../src/server/tharLoanReveal';
import { maskWheelSegments } from '../src/utils/maskLoanNumber';
import LoanNumberSlotMachine, { isFullLoanList } from '../src/components/draw/LoanNumberSlotMachine';

let passed = 0;
let failed = 0;
function check(cond: boolean, name: string, detail = '') {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}
const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');

const FULL = { C1: 'BR189209959', C2: 'BR190000123', C3: 'BR191111777' };
const fakePool = (batches: Record<string, { draw_level: string; sub_draw: string } | 'nocol'>) => ({
  query: async (sql: string, params: any[]) => {
    if (/FROM draw_batches/.test(sql)) {
      const b = batches[params[0]];
      if (b === 'nocol') throw Object.assign(new Error("Unknown column 'sub_draw'"), { code: 'ER_BAD_FIELD_ERROR' });
      return [b ? [b] : []];
    }
    if (/FROM customer_coupons/.test(sql)) return [params.slice(1).filter((c: string) => c in FULL).map((c: string) => ({ coupon_id: c, loan: (FULL as any)[c] }))];
    throw new Error('unexpected query');
  },
});
const segs = () => maskWheelSegments([
  { id: 'a', couponId: 'C1', loanNumber: FULL.C1, customerName: 'A' },
  { id: 'b', couponId: 'C2', loanNumber: FULL.C2, customerName: 'B' },
  { id: 'c', couponId: 'C3', loanNumber: FULL.C3, customerName: 'C' },
]) as any[];

async function partA() {
  console.log('A. server helper');
  check(isTharDraw('ZSM', 'THAR') && isTharDraw('zsm', ' thar ') && !isTharDraw('ZSM', 'MAIN') && !isTharDraw('ASM', 'THAR') && !isTharDraw('BSM', null), 'Thar = Diamond level + THAR sub-draw');
  const pool = fakePool({ T1: { draw_level: 'ZSM', sub_draw: 'THAR' }, M1: { draw_level: 'ZSM', sub_draw: 'MAIN' }, S1: { draw_level: 'BSM', sub_draw: 'MAIN' }, G1: { draw_level: 'ASM', sub_draw: 'MAIN' }, P1: { draw_level: 'RSM', sub_draw: 'MAIN' }, OLD: 'nocol' });

  const thar = { wheel_segments: segs() };
  const r = await revealTharLoans(pool, 'T1', thar);
  check(r && thar.wheel_segments.map((s) => s.loanNumber).join() === [FULL.C1, FULL.C2, FULL.C3].join(), 'Thar batch: full loan numbers in wheel_segments');
  const camel = { wheelSegments: segs() };
  await revealTharLoans(pool, 'T1', camel);
  check(camel.wheelSegments[0].loanNumber === FULL.C1, 'Thar: socket payload (wheelSegments) too');
  const arr = segs();
  await revealTharLoans(pool, 'T1', arr);
  check(arr[2].loanNumber === FULL.C3, 'Thar: relayed segment array (spin / completed)');
  check(arr.every((s) => /^seg_\d+$/.test(s.id)), 'segment ids never embed the loan number');

  for (const id of ['M1', 'S1', 'G1', 'P1', 'NOPE', 'OLD', '']) {
    const p = { wheel_segments: segs() };
    const res = await revealTharLoans(pool, id, p);
    check(!res && p.wheel_segments.every((s) => /XXXX$/.test(s.loanNumber)), `batch ${id || '(none)'}: stays masked`);
  }
  const wrong = [{ couponId: 'C1', loanNumber: 'ZZ99999XXXX' }];
  await revealTharLoans(pool, 'T1', wrong);
  check(wrong[0].loanNumber === 'ZZ99999XXXX', 'Thar: a loan whose mask does not match is not replaced');
  const unknown = [{ couponId: 'C9', loanNumber: 'BR18920XXXX' }];
  await revealTharLoans(pool, 'T1', unknown);
  check(unknown[0].loanNumber === 'BR18920XXXX', 'Thar: unknown coupon stays masked');
}

function partB() {
  console.log('B. slider');
  const full = [FULL.C1, FULL.C2, FULL.C3];
  const masked = segs().map((s) => s.loanNumber);
  check(isFullLoanList(full) && !isFullLoanList(masked) && !isFullLoanList([FULL.C1, masked[1]]) && !isFullLoanList([]), 'isFullLoanList');
  const html = (props: any) => renderToStaticMarkup(<LoanNumberSlotMachine winningLoanNumber={FULL.C2} isSpinning={false} hasLanded {...props} />);
  const thar = html({ candidateLoanNumbers: full, showFullLoanNumbers: true });
  check(thar.includes(FULL.C2) && !thar.includes('XXXX'), 'Thar (opt-in + full wheel): full numbers, stops on the full winner');
  const noOpt = html({ candidateLoanNumbers: full });
  check(!noOpt.includes(FULL.C2) && noOpt.includes('BR19000XXXX'), 'no opt-in (any other draw): masked even with full input');
  const mixed = html({ candidateLoanNumbers: [FULL.C1, masked[1]], showFullLoanNumbers: true });
  check(!mixed.includes(FULL.C2) && !mixed.includes(FULL.C1), 'opt-in but a masked wheel: everything masked');
  const other = html({ candidateLoanNumbers: masked, showFullLoanNumbers: false });
  check(!other.includes(FULL.C2) && other.includes('BR19000XXXX'), 'other draws: winner masked (BR19000XXXX)');
}

function partC() {
  console.log('C. wiring');
  const s = read('server.ts');
  check((s.match(/await revealTharLoans\(/g) || []).length === 8, 'revealTharLoans on create (x2), execute-complete, reveal-next, spin, completed, batch/winners, batch/active');
  const spin = s.slice(s.indexOf('app.post("/api/draw/batch/spin"'), s.indexOf('app.post("/api/draw/batch/spin"') + 600);
  check(/maskWheelSegments\(req\.body\.wheelSegments\);\s*\n\s*await revealTharLoans\(pool, batchId, wheelSegments\)/.test(spin), 'spin: client segments re-masked first, then Thar-only refill from the DB');
  const done = s.slice(s.indexOf('app.post("/api/draw/batch/completed"'), s.indexOf('app.post("/api/draw/batch/completed"') + 600);
  check(/maskWheelSegments\(req\.body\.wheelSegments\);\s*\n\s*await revealTharLoans\(pool, batchId, wheelSegments\)/.test(done), 'completed: same');
  const helper = read('src/server/tharLoanReveal.ts');
  check(/FROM draw_batches WHERE batch_id = \?/.test(helper) && !/req\.body/.test(helper), 'Thar decided from draw_batches, never from the client');
  const wheel = read('src/components/draw/SpinWheel.tsx');
  check(/WHEEL_SEGMENT_TEXT/.test(wheel) && /Dhanlakshmi Mahaevents/.test(wheel), 'wheel text unchanged ("Dhanlakshmi Mahaevents")');
  const op = read('src/pages/admin/HierarchicalDrawWorkflow.tsx');
  check(/showSlotMachine=\{isTharPrize\}\s*\n\s*showFullLoanNumbers=\{isTharPrize\}/.test(op), 'operator / synced devices: opt in for the Thar only');
  const live = read('src/pages/LiveScreen.tsx');
  check(/showFullLoanNumbers=\{[\s\S]{0,200}=== 'ZSM' &&[\s\S]{0,40}\/thar\/i\.test/.test(live), 'live screen: opt in for the Diamond Thar only');
}

async function partD() {
  console.log('D. dhanlakshmi_local_test (read-only)');
  const url = String(process.env.DATABASE_URL || '').replace(/^"|"$/g, '');
  let u: URL;
  try { u = new URL(url); } catch { console.log('  SKIP  no DATABASE_URL'); return; }
  if (!['localhost', '127.0.0.1'].includes(u.hostname) || u.pathname.replace(/^\//, '') !== 'dhanlakshmi_local_test') {
    console.log('  SKIP  DATABASE_URL is not localhost/dhanlakshmi_local_test'); return;
  }
  const mysql = (await import('mysql2/promise')).default;
  const { generateWheelSegments } = await import('../src/server/luckyDrawService');
  const pool: any = mysql.createPool({ uri: url, connectionLimit: 4 });
  try {
    const [batches]: any = await pool.query(
      "SELECT b.batch_id, b.draw_level, b.sub_draw FROM draw_batches b WHERE EXISTS (SELECT 1 FROM winners w WHERE w.batch_id = b.batch_id) ORDER BY (b.sub_draw = 'THAR') DESC, b.created_at DESC LIMIT 40"
    ).catch(() => [[]]);
    const pick = (thar: boolean) => (batches || []).find((b: any) => isTharDraw(b.draw_level, b.sub_draw) === thar);
    for (const [label, b] of [['non-Thar', pick(false)], ['Thar', pick(true)]] as const) {
      if (!b) { console.log(`  SKIP  no ${label} batch with winners in the test DB`); continue; }
      const [ws]: any = await pool.query(
        `SELECT w.coupon_id, w.customer_name, UPPER(COALESCE(NULLIF(TRIM(w.loan_number), ''), NULLIF(TRIM(cc.loan_number), ''))) AS loan_number
           FROM winners w LEFT JOIN customer_coupons cc ON cc.coupon_id = w.coupon_id WHERE w.batch_id = ? LIMIT 12`, [b.batch_id]
      ).catch(async () => pool.query(
        `SELECT w.coupon_id, UPPER(COALESCE(NULLIF(TRIM(w.loan_number), ''), NULLIF(TRIM(cc.loan_number), ''))) AS loan_number
           FROM winners w LEFT JOIN customer_coupons cc ON cc.coupon_id = w.coupon_id WHERE w.batch_id = ? LIMIT 12`, [b.batch_id]));
      const wheel = generateWheelSegments(ws[0], ws);
      const before = wheel.segments.map((s: any) => s.loanNumber).filter(Boolean);
      const r = await revealTharLoans(pool, b.batch_id, wheel);
      const after = wheel.segments.map((s: any) => s.loanNumber).filter(Boolean);
      if (label === 'Thar') check(r && after.length > 0 && after.every((x: string) => !/XXXX$/.test(x)), `real Thar batch ${b.batch_id}: full numbers (${after[0]})`);
      else check(!r && before.every((x: string) => /XXXX$/.test(x)) && after.join() === before.join(), `real ${b.draw_level} batch ${b.batch_id}: stays masked (${after[0] || 'no loans'})`);
    }
  } finally {
    await pool.end();
  }
}

(async () => {
  await partA();
  partB();
  partC();
  await partD();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
