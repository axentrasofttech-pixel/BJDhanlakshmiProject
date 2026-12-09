/**
 * Rules of Hooks, checked on the source (no browser, no server): in every React component / custom
 * hook under src/, a hook (useState / useEffect / useMemo / useCallback / useRef / use<Custom>) must
 * run on every render, in the same order. So no hook may be
 *   - called AFTER an early `return` of the component (the draw screen crashed with React error #310,
 *     "Rendered more hooks than during the previous render", at the draw-key login: a useMemo sat
 *     below the `if (!operator) return …` access screen), or
 *   - called inside an if / else / ?: / && / || / ?? / loop / switch / try, or in a nested callback.
 *
 * The draw screens (operator, legacy wheel stage, live screen, wheel / reveal components) are listed
 * explicitly so the test fails if one of them is not checked.
 *
 * Run: npx tsx tests/react_hook_order.test.ts
 */
import fs from 'fs';
import path from 'path';
import ts from 'typescript';

let passed = 0;
let failed = 0;
function check(ok: boolean, name: string, detail = '') {
  if (ok) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? `\n        ${detail}` : ''}`); }
}

export interface HookViolation { file: string; line: number; component: string; hook: string; reason: string }

const isHookName = (n: string) => /^use[A-Z0-9]/.test(n);
const isComponentName = (n: string) => /^[A-Z]/.test(n) || isHookName(n);

function calleeName(call: ts.CallExpression): string {
  const e = call.expression;
  if (ts.isIdentifier(e)) return e.text;
  // React.useMemo(...)
  if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'React') return e.name.text;
  return '';
}

/** Hook-order violations of one source text. */
export function findHookViolations(file: string, text: string): HookViolation[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: HookViolation[] = [];
  const lineOf = (n: ts.Node) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1;

  const containsReturn = (node: ts.Node): boolean => {
    let found = false;
    const walk = (n: ts.Node) => {
      if (found || ts.isFunctionLike(n)) return; // a return inside a nested function is not the component's
      if (ts.isReturnStatement(n)) { found = true; return; }
      ts.forEachChild(n, walk);
    };
    walk(node);
    return found;
  };

  function checkBody(component: string, body: ts.Block) {
    let earlyReturnLine = 0;
    // hooks nested in the statement: `conditional` = inside a branch / loop / nested function
    const visit = (n: ts.Node, conditional: string) => {
      if (ts.isFunctionLike(n)) {
        // a nested function: a hook inside is only fine when that function is itself a component / hook
        // (those are checked on their own); a hook in a plain callback is a violation
        const name = nestedName(n);
        if (name && isComponentName(name)) return;
        ts.forEachChild(n, (c) => visit(c, conditional || 'inside a nested function'));
        return;
      }
      if (ts.isCallExpression(n)) {
        const name = calleeName(n);
        if (isHookName(name)) {
          if (earlyReturnLine) out.push({ file, line: lineOf(n), component, hook: name, reason: `called after the early return at line ${earlyReturnLine}` });
          else if (conditional) out.push({ file, line: lineOf(n), component, hook: name, reason: `called ${conditional}` });
        }
      }
      if (ts.isIfStatement(n)) {
        visit(n.expression, conditional);
        visit(n.thenStatement, conditional || 'inside an if');
        if (n.elseStatement) visit(n.elseStatement, conditional || 'inside an else');
        return;
      }
      if (ts.isConditionalExpression(n)) {
        visit(n.condition, conditional);
        visit(n.whenTrue, conditional || 'inside a ?: branch');
        visit(n.whenFalse, conditional || 'inside a ?: branch');
        return;
      }
      if (ts.isBinaryExpression(n) && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(n.operatorToken.kind)) {
        visit(n.left, conditional);
        visit(n.right, conditional || 'on the right of && / || / ??');
        return;
      }
      if (ts.isIterationStatement(n, false) || ts.isSwitchStatement(n) || ts.isTryStatement(n)) {
        ts.forEachChild(n, (c) => visit(c, conditional || 'inside a loop / switch / try'));
        return;
      }
      ts.forEachChild(n, (c) => visit(c, conditional));
    };
    for (const st of body.statements) {
      visit(st, '');
      // any return that is not the last statement of the body ends some renders early
      if (!earlyReturnLine && st !== body.statements[body.statements.length - 1] && containsReturn(st)) earlyReturnLine = lineOf(st);
    }
  }

  function nestedName(fn: ts.Node): string {
    if (ts.isFunctionDeclaration(fn) && fn.name) return fn.name.text;
    const p = fn.parent;
    if (p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
    // const X = memo(function ...) / forwardRef((props, ref) => ...)
    if (p && ts.isCallExpression(p) && p.parent && ts.isVariableDeclaration(p.parent) && ts.isIdentifier(p.parent.name)) return p.parent.name.text;
    if ((ts.isFunctionExpression(fn) || ts.isArrowFunction(fn)) && ts.isFunctionExpression(fn) && fn.name) return fn.name.text;
    return '';
  }

  const walkAll = (n: ts.Node) => {
    if (ts.isFunctionLike(n)) {
      const name = nestedName(n);
      const body = (n as ts.FunctionLikeDeclaration).body;
      if (name && isComponentName(name) && body && ts.isBlock(body)) checkBody(name, body);
    }
    ts.forEachChild(n, walkAll);
  };
  walkAll(sf);
  return out;
}

function listSources(dir: string, acc: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== 'node_modules' && e.name !== 'server') listSources(p, acc); }
    else if (/\.(tsx|ts)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) acc.push(p);
  }
  return acc;
}

const root = process.cwd();
const rel = (p: string) => path.relative(root, p).replace(/\\/g, '/');

console.log('1. The checker itself');
{
  const bad = findHookViolations('Bad.tsx', `
    import React, { useMemo, useState } from 'react';
    export default function Screen({ operator }: any) {
      const [a] = useState(0);
      if (!operator) return <div>login</div>;
      const list = useMemo(() => [a], [a]);
      return <div>{list.length}</div>;
    }`);
  check(bad.length === 1 && bad[0].hook === 'useMemo' && /early return at line 5/.test(bad[0].reason), 'finds a hook after an early return (the #310 crash)', JSON.stringify(bad));
  const cond = findHookViolations('Cond.tsx', `
    import { useEffect, useState } from 'react';
    export function Panel({ on }: any) {
      if (on) { useEffect(() => {}, []); }
      const v = on ? useState(1) : null;
      [1].forEach(() => { useState(2); });
      return null;
    }`);
  check(cond.length === 3, 'finds hooks inside an if, a ?: branch and a callback', JSON.stringify(cond));
  const ok = findHookViolations('Ok.tsx', `
    import { useEffect, useMemo, useState } from 'react';
    function useThing(x: number) { const [s] = useState(x); useEffect(() => { if (s) return () => {}; }, [s]); return s; }
    export default function Fine({ operator }: any) {
      const t = useThing(1);
      const list = useMemo(() => { if (!t) return []; return [t]; }, [t]);
      const Row = (p: any) => { const [o] = useState(false); return <i>{String(o)}{p.x}</i>; };
      if (!operator) return <div>login</div>;
      return <div>{list.length}<Row x={1} /></div>;
    }`);
  check(ok.length === 0, 'no false alarm: returns inside effects / memo callbacks, nested components, a final early return', JSON.stringify(ok));
}

console.log('2. Draw screens: every hook above every early return, none conditional');
const DRAW_FILES = [
  'src/pages/admin/HierarchicalDrawWorkflow.tsx',
  'src/pages/admin/AdminDrawsDashboard.tsx',
  'src/pages/admin/AdminLiveScreenControlRoom.tsx',
  'src/pages/LiveScreen.tsx',
  'src/components/draw/SpinWheel.tsx',
  'src/components/draw/LoanNumberSlotMachine.tsx',
  'src/components/draw/PostDrawWinnersAnnouncement.tsx',
  'src/components/draw/PrizeVideoReveal.tsx',
  'src/components/draw/PrizeVideoBackdrop.tsx',
  'src/components/draw/ThankYouScreen.tsx',
  'src/components/draw/useWheelFit.ts',
];
for (const f of DRAW_FILES) {
  const p = path.join(root, f);
  if (!fs.existsSync(p)) { check(false, f, 'file not found'); continue; }
  const v = findHookViolations(f, fs.readFileSync(p, 'utf8'));
  check(v.length === 0, f, v.map((x) => `${x.file}:${x.line} ${x.component}: ${x.hook} ${x.reason}`).join('\n        '));
}
{
  const op = fs.readFileSync(path.join(root, 'src/pages/admin/HierarchicalDrawWorkflow.tsx'), 'utf8');
  const memo = op.indexOf('const winnersList: any[] = useMemo(');
  const preview = op.indexOf('if (previewThankYou) {');
  const login = op.indexOf('if (!operator) {');
  check(memo > 0 && preview > memo && login > memo, 'operator screen: the winnersList useMemo is above the thank-you preview and draw-key early returns');
}

console.log('3. Every other component and hook under src/');
{
  const all = listSources(path.join(root, 'src')).map(rel).filter((f) => !DRAW_FILES.includes(f));
  // Known and harmless: the early return there tests RESELLER_FEATURE_ENABLED, a build-time constant, so the
  // hook count is the same on every render of a given build.
  const CONSTANT_FLAG_RETURNS = new Set(['src/pages/reseller/ResellerDashboardPage.tsx']);
  const v = all
    .flatMap((f) => findHookViolations(f, fs.readFileSync(path.join(root, f), 'utf8')))
    .filter((x) => !(CONSTANT_FLAG_RETURNS.has(x.file) && /early return/.test(x.reason)));
  check(/if \(!RESELLER_FEATURE_ENABLED\) \{\s*return/.test(fs.readFileSync(path.join(root, 'src/pages/reseller/ResellerDashboardPage.tsx'), 'utf8')), 'reseller dashboard: its early return still tests only the build-time flag');
  check(all.length > 50, `${all.length} files scanned`);
  check(v.length === 0, 'no hook after an early return or inside a condition', v.map((x) => `${x.file}:${x.line} ${x.component}: ${x.hook} ${x.reason}`).join('\n        '));
}

console.log(`\nRESULTS: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
