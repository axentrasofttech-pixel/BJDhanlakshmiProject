/**
 * Every draw screen path is full-viewport with the scope name once (header), and every wheel of an
 * in-progress batch is a full wheel (not a one-slice wheel).
 *
 *  - /admin/draws?batchId=..&view=wheel (legacy wheel stage in AdminDrawsDashboard): same grid as the operator
 *    screen (header / wheel sized by useWheelFit / action bar), no title above the wheel, no fixed 440px wheel,
 *    and no hook after the early return (that crashed the page: "Rendered fewer hooks than expected")
 *  - /live-screen: the Featured Grand Prize title is the prize, never "<scope> Lucky Draw"
 *  - server: a recovered / reopened IN_PROGRESS batch gets winners + the scope pool on its wheel
 *  - production: index.html is not cached; /api/build-info names the frontend bundle
 *
 * The real-viewport checks (8 sizes x 5 levels, operator + live screen) are done with Playwright.
 * Run: npx tsx tests/draw_screen_every_path.test.ts
 */
import fs from 'fs';
import path from 'path';
import { livePrizeTitle } from '../src/utils/livePrizeTitle';

let passed = 0;
let failed = 0;
function assert(cond: boolean, msg: string) {
  if (cond) {
    console.log(`  ✅ [PASS] ${msg}`);
    passed++;
  } else {
    console.error(`  ❌ [FAIL] ${msg}`);
    failed++;
  }
}
const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8').replace(/\r\n/g, '\n');

console.log('--- 1. Legacy wheel stage (AdminDrawsDashboard) ---');
{
  const dash = read('src/pages/admin/AdminDrawsDashboard.tsx');
  const earlyReturn = dash.indexOf('// Render Draw Execution & Completed Winners Screen if batch is active\n  if (activeBatch) {');
  const workflowHook = dash.indexOf("const [workflowMode, setWorkflowMode] = useState<boolean>");
  const fitHook = dash.indexOf('useWheelFit(legacyWheelStageRef, legacyWheelContentRef');
  assert(earlyReturn > 0, 'component has the active-batch early return');
  assert(workflowHook > 0 && workflowHook < earlyReturn, 'workflowMode hook is declared before the early return (no hook-count crash)');
  assert(fitHook > 0 && fitHook < earlyReturn, 'useWheelFit is called before the early return');
  // No React hook call between the early return and the end of the component body
  const afterReturn = dash.slice(earlyReturn);
  assert(!/\n  const \[[^\]]+\] = use(State|Ref|Memo|Callback)\b/.test(afterReturn) && !/\n  use(Effect|LayoutEffect)\(/.test(afterReturn), 'no top-level hook after the early return');

  const stageStart = dash.indexOf('data-testid="legacy-wheel-stage"');
  const stage = dash.slice(stageStart, dash.indexOf('{renderRevertModal()}', stageStart));
  assert(stageStart > 0, 'legacy wheel stage exists');
  assert(dash.slice(stageStart - 300, stageStart).includes('dl-screen-grid fixed inset-0'), 'legacy wheel stage is a full-viewport grid');
  assert(stage.includes('<header className="dl-topbar') && stage.includes('className="dl-action-bar dl-topbar"'), 'header + bottom action bar');
  assert((stage.match(/^\s*\{activeBatch\.scope_name\}\s*$/gm) || []).length === 1, 'scope name rendered once as text (header)');
  assert(stage.includes('size={legacyWheelSize}') && !stage.includes('layout='), 'wheel sized to the measured space');
  assert(stage.includes('showSpinButton={false}') && stage.includes('id="legacy-draw-button"'), 'DRAW lives in the action bar, not under the wheel');
  assert(!dash.includes('Ready to Draw Winners for') && !dash.includes('size={440}') && !dash.includes('— Lucky Draw</span>'), 'old title-above-wheel markup is gone');
}

console.log('--- 2. Live screen: scope name once ---');
{
  const live = read('src/pages/LiveScreen.tsx');
  assert(!/`\$\{(state|data)\.scopeName\} Lucky Draw`/.test(live), 'prize title is never "<scope> Lucky Draw"');
  assert(!live.includes('`${scopeName} Grand Prize`'), 'no "<scope> Grand Prize" fallback');
  assert(livePrizeTitle(null, '  Honda Activa ', 'x') === 'Honda Activa', 'livePrizeTitle uses the first prize name');
  assert(livePrizeTitle(undefined, '') === 'Grand Lucky Draw', 'livePrizeTitle has a neutral fallback');
  const op = read('src/pages/admin/HierarchicalDrawWorkflow.tsx');
  const wheelStage = op.slice(op.indexOf('id="wheel-only-stage"'), op.indexOf('/* VIEW C:'));
  assert(!/<h[12][^>]*>\s*\{activeScope\?\.scopeName\}/.test(wheelStage), 'operator wheel stage has no scope-name title above the wheel');
  assert(wheelStage.includes('sm:hidden block') , 'operator repeats the name above the wheel on phones only (header hides it there)');
}

console.log('--- 3. Full wheel for in-progress batches ---');
{
  const svc = read('src/server/luckyDrawService.ts');
  const server = read('server.ts');
  assert(svc.includes('export async function generateInProgressWheel('), 'generateInProgressWheel exists');
  const helper = svc.slice(svc.indexOf('export async function generateInProgressWheel('), svc.indexOf('export function generateWheelSegments('));
  assert(helper.includes('loadScopeLoanPool(') && helper.includes('[...wheelPool, ...poolResult.entries]'), 'helper adds the scope pool to the winners');
  assert(helper.includes('catch (err'), 'helper falls back to winners if the pool cannot load');
  assert(svc.includes('await generateInProgressWheel(pool, existing, nextWinner, winners, conflicts)'), 'recovered batch (createDrawBatch) uses the full wheel');
  assert(svc.includes('wheelData = await generateInProgressWheel(pool, batch, nextWinner, winners)'), 'active batch of a scope uses the full wheel');
  assert(!svc.includes('generateWheelSegments(nextWinner, winners)'), 'no one-slice wheel from winners only');
  assert(/status === 'IN_PROGRESS'\s*\n\s*\? await generateInProgressWheel\(pool, batchDetails, topWinner, winners\)/.test(server), '/api/draw/batch/winners: in-progress batch gets the full wheel');
}

console.log('--- 4. Deploys show at once ---');
{
  const server = read('server.ts');
  assert(server.includes("res.setHeader('Cache-Control', 'no-cache, must-revalidate')") && server.includes('noCacheHtml(res);\n      res.sendFile(path.join(distPath, \'index.html\'))'), 'index.html is sent with no-cache');
  const bi = server.indexOf("app.get('/api/build-info'");
  const api404 = server.indexOf("app.all('/api/*'");
  assert(bi > 0 && bi < api404, '/api/build-info is registered before the API 404 handler');
}

console.log(`\nRESULTS: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
