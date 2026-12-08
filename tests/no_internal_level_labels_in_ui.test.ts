/**
 * Regression guard: ensures NO visible UI / user-facing string displays internal hierarchy
 * or draw level codes (BSM, ASM, RSM, ZSM). Users must always see Silver, Gold, Platinum,
 * and Diamond via `src/utils/levelLabels.ts` / `src/config/hierarchyRoles.ts`.
 *
 * Run standalone: npx tsx tests/no_internal_level_labels_in_ui.test.ts
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import ts from 'typescript';
import {
  levelLabel,
  levelManagerLabel,
  levelPluralLabel,
  replaceLevelCodesInText,
} from '../src/utils/levelLabels';
import {
  getHierarchyRoleLabel,
  getHierarchyManagerLabel,
  getHierarchyPortalLabel,
  getHierarchyDashboardLabel,
  getHierarchyTeamLabel,
  getHierarchyRolePlural,
  getHierarchyRoleDescription,
} from '../src/config/hierarchyRoles';
import {
  campaignLevelLockReason,
  summarizeCampaignLevel,
  UPPER_LEVEL_FALLBACKS,
  resolveApplicableRule,
} from '../src/server/luckyDrawService';
import { levelResetConfirmPhrase } from '../src/server/drawRevertService';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const LEVEL_WORD_RX = /\b(BSM|ASM|RSM|ZSM|BSMs|ASMs|RSMs|ZSMs)\b/i;

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`FAIL: ${msg}`);
}

function collectSourceFiles(dir: string, acc: string[]) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', '.git', 'scratch', 'tests', 'scripts'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectSourceFiles(full, acc);
    else if (/\.(ts|tsx)$/.test(entry.name)) acc.push(full);
  }
}

function auditSourceAst(): string[] {
  const files: string[] = [];
  collectSourceFiles(path.join(ROOT, 'src'), files);
  const serverEntry = path.join(ROOT, 'server.ts');
  if (fs.existsSync(serverEntry)) files.push(serverEntry);

  const violations: string[] = [];
  const UI_PROPS = new Set([
    'title',
    'placeholder',
    'aria-label',
    'label',
    'description',
    'actionLabel',
    'subtitle',
    'heading',
  ]);
  const UI_OBJ_KEYS = new Set([
    'title',
    'subtitle',
    'sheetName',
    'header',
    'label',
    'message',
    'error',
    'lockReason',
    'lock_reason',
    'exclusion_reason',
    'failure_reason',
    'condition',
    'description',
  ]);

  for (const file of files.sort()) {
    const src = fs.readFileSync(file, 'utf8');
    if (!LEVEL_WORD_RX.test(src)) continue;
    const rel = path.relative(ROOT, file).replace(/\\/g, '/');
    const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
    const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, kind);

    const visit = (node: ts.Node) => {
      if (ts.isJsxText(node)) {
        const txt = node.getText(sf).replace(/\s+/g, ' ').trim();
        if (LEVEL_WORD_RX.test(txt)) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          violations.push(`${rel}:${line} [JSX_TEXT] ${txt}`);
        }
      } else if (ts.isJsxAttribute(node) && UI_PROPS.has(node.name.getText(sf)) && node.initializer) {
        const exprText = node.initializer.getText(sf);
        if (
          ts.isStringLiteral(node.initializer) &&
          LEVEL_WORD_RX.test(node.initializer.text)
        ) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
          violations.push(`${rel}:${line} [JSX_PROP:${node.name.getText(sf)}] ${exprText}`);
        } else if (ts.isJsxExpression(node.initializer) && node.initializer.expression) {
          const checkInner = (inner: ts.Node) => {
            if (
              (ts.isStringLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner)) &&
              LEVEL_WORD_RX.test(inner.text) &&
              !/^(BSM|ASM|RSM|ZSM)$/i.test(inner.text.trim())
            ) {
              const line = sf.getLineAndCharacterOfPosition(inner.getStart(sf)).line + 1;
              violations.push(`${rel}:${line} [JSX_EXPR_PROP:${node.name.getText(sf)}] ${inner.text}`);
            }
            ts.forEachChild(inner, checkInner);
          };
          checkInner(node.initializer.expression);
        }
      } else if (ts.isPropertyAssignment(node)) {
        const key = node.name.getText(sf).replace(/['"]/g, '');
        if (UI_OBJ_KEYS.has(key)) {
          const checkVal = (inner: ts.Node) => {
            if (
              (ts.isStringLiteral(inner) ||
                ts.isNoSubstitutionTemplateLiteral(inner) ||
                ts.isTemplateHead(inner) ||
                ts.isTemplateMiddle(inner) ||
                ts.isTemplateTail(inner)) &&
              LEVEL_WORD_RX.test(inner.text)
            ) {
              const isPureCode = /^(BSM|ASM|RSM|ZSM)$/i.test(inner.text.trim());
              if (!isPureCode || key === 'header' || key === 'label') {
                // Skip pure role/level argument inside levelLabel(...) / lockReason(...)
                const parentCall =
                  inner.parent && ts.isCallExpression(inner.parent)
                    ? inner.parent.expression.getText(sf)
                    : '';
                if (!/levelLabel|levelPluralLabel|levelManagerLabel|getHierarchy|lockReason/.test(parentCall)) {
                  const line = sf.getLineAndCharacterOfPosition(inner.getStart(sf)).line + 1;
                  violations.push(`${rel}:${line} [OBJ:${key}] ${JSON.stringify(inner.text)}`);
                }
              }
            }
            ts.forEachChild(inner, checkVal);
          };
          checkVal(node.initializer);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  return violations;
}

function auditDistBundle(): string[] {
  const assetsDir = path.join(ROOT, 'dist', 'assets');
  if (!fs.existsSync(assetsDir)) return [];
  const violations: string[] = [];
  for (const file of fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js'))) {
    const code = fs.readFileSync(path.join(assetsDir, file), 'utf8');
    const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const visit = (n: ts.Node) => {
      if (
        ts.isStringLiteral(n) ||
        ts.isNoSubstitutionTemplateLiteral(n) ||
        ts.isTemplateHead(n) ||
        ts.isTemplateMiddle(n) ||
        ts.isTemplateTail(n)
      ) {
        const text = n.text;
        if (LEVEL_WORD_RX.test(text)) {
          const parentText = n.parent ? n.parent.getText(sf).slice(0, 80) : '';
          const isLog = ts.isCallExpression(n.parent) && n.parent.expression.getText(sf).startsWith('console.');
          const isRouteOrApi =
            /^\/|drawLevel=|zsm_id=|\?zsm|\?bsm|\?rsm|\?asm|zsm-payment-settings|assign-bsm|bsm-retailer-registrations/.test(
              text
            );
          const isIdOrKey =
            /^(bsm|asm|rsm|zsm|bsms|asms|rsms|zsms|perf-(ZSM|RSM|ASM|BSM)|edit-bsm-.*|bsm-view-.*|zsm-.*)$/i.test(
              text.trim()
            );
          const isSourceMeta = /\\src\\|\/src\//.test(text);
          const isJsxChild = /children\s*:\s*["'](BSM|ASM|RSM|ZSM)/i.test(parentText);
          if (isJsxChild) {
            violations.push(`${file} [JSX_CHILD]: ${JSON.stringify(text)}`);
          } else if (!isLog && !isRouteOrApi && !isIdOrKey && !isSourceMeta) {
            violations.push(`${file} [STR]: ${JSON.stringify(text.slice(0, 120))}`);
          }
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  return violations;
}

async function main() {
  // 1. Helper mapping checks
  assert(levelLabel('BSM') === 'Silver', 'BSM -> Silver');
  assert(levelLabel('ASM') === 'Gold', 'ASM -> Gold');
  assert(levelLabel('RSM') === 'Platinum', 'RSM -> Platinum');
  assert(levelLabel('ZSM') === 'Diamond', 'ZSM -> Diamond');
  assert(levelLabel('bsm', 'upper') === 'SILVER', 'bsm upper -> SILVER');
  assert(levelManagerLabel('BSM') === 'Silver Manager', 'levelManagerLabel BSM');
  assert(levelPluralLabel('ZSM') === 'Diamonds', 'levelPluralLabel ZSM');
  assert(
    replaceLevelCodesInText('BSM location') === 'Silver location' &&
      replaceLevelCodesInText('BSM / ASM / RSM / ZSM') === 'SILVER / GOLD / PLATINUM / DIAMOND',
    'replaceLevelCodesInText'
  );

  // 2. Hierarchy role helper checks
  for (const code of ['BSM', 'ASM', 'RSM', 'ZSM'] as const) {
    for (const fn of [
      getHierarchyRoleLabel,
      getHierarchyManagerLabel,
      getHierarchyPortalLabel,
      getHierarchyDashboardLabel,
      getHierarchyTeamLabel,
      getHierarchyRolePlural,
      getHierarchyRoleDescription,
    ]) {
      const val = fn(code);
      assert(!LEVEL_WORD_RX.test(val), `hierarchyRoles leaked internal code in "${val}"`);
    }
  }

  // 3. Server user-facing helper checks
  const p = summarizeCampaignLevel('BSM', [
    { zsm_id: 589, zsm_name: 'Diamond 1', scopes: [{ is_eligible: true, is_completed: false }] },
  ]);
  assert(!LEVEL_WORD_RX.test(p.label), `progress label leaked code: "${p.label}"`);
  assert(p.label.startsWith('Silver: '), `progress label starts with Silver: "${p.label}"`);

  // The campaign lock message only exists when the level order is enforced
  // (DRAW_ENFORCE_LEVEL_ORDER=true); check its text there, then restore the flag.
  const savedOrderFlag = process.env.DRAW_ENFORCE_LEVEL_ORDER;
  try {
    process.env.DRAW_ENFORCE_LEVEL_ORDER = 'true';
    const lock = campaignLevelLockReason('ASM', { BSM: p });
    assert(Boolean(lock && !LEVEL_WORD_RX.test(lock)), `lockReason leaked code: "${lock}"`);
    assert(
      lock === 'Gold locked: 1 Silver location pending (Diamond 589: 1)',
      `unexpected lockReason format: "${lock}"`
    );
    const none = campaignLevelLockReason('ASM', { BSM: { ...p, pending: 0, completed: 0 } });
    assert(Boolean(none && !LEVEL_WORD_RX.test(none)), `no-completed lockReason leaked code: "${none}"`);
    assert(
      none === 'Gold locked: no Silver location has been completed yet',
      `unexpected no-completed lockReason: "${none}"`
    );
    process.env.DRAW_ENFORCE_LEVEL_ORDER = 'false';
    assert(campaignLevelLockReason('ASM', { BSM: p }) === null, 'no level order: no lock message');
  } finally {
    if (savedOrderFlag === undefined) delete process.env.DRAW_ENFORCE_LEVEL_ORDER;
    else process.env.DRAW_ENFORCE_LEVEL_ORDER = savedOrderFlag;
  }

  // Server lock message for a level without configured rules (no DB: empty rule set)
  const noRulesPool: any = { query: async () => [[]], execute: async () => [[]] };
  for (const [lvl, word] of [['ASM', 'Gold'], ['RSM', 'Platinum'], ['ZSM', 'Diamond']] as const) {
    const res = await resolveApplicableRule(noRulesPool, 589, lvl, 0);
    assert(!LEVEL_WORD_RX.test(String(res.lockReason)), `rule lockReason(${lvl}) leaked code: "${res.lockReason}"`);
    assert(res.lockReason === `No rules configured for ${word} level`, `unexpected rule lockReason(${lvl}): "${res.lockReason}"`);
  }

  for (const lvl of ['ASM', 'RSM', 'ZSM'] as const) {
    assert(
      !LEVEL_WORD_RX.test(UPPER_LEVEL_FALLBACKS[lvl].condition),
      `UPPER_LEVEL_FALLBACKS[${lvl}] leaked code`
    );
  }
  for (const lvl of ['BSM', 'ASM', 'RSM', 'ZSM'] as const) {
    const phrase = levelResetConfirmPhrase(lvl);
    assert(!LEVEL_WORD_RX.test(phrase), `levelResetConfirmPhrase(${lvl}) leaked code: "${phrase}"`);
  }

  // 4. Winners page checks ("Recent" badge & "Tier 1/2/3" sub-text removed from AdminWinnersListing & PostDrawWinnersAnnouncement)
  const winnersListing = fs.readFileSync(
    path.join(ROOT, 'src/components/admin/AdminWinnersListing.tsx'),
    'utf8'
  );
  assert(!/Gift Item \(Tier 3\)|Major Prize \(Tier 2\)|Grand Prize \(Tier 1\)/.test(winnersListing),
    'AdminWinnersListing must not contain Tier sub-text under prize name');
  assert(!/>\s*Recent\s*</.test(winnersListing),
    'AdminWinnersListing must not render green Recent badge');

  // 5. AST source audit
  const srcViolations = auditSourceAst();
  assert(srcViolations.length === 0, `Source UI violations:\n  ${srcViolations.join('\n  ')}`);

  // 6. Built dist audit (if dist exists)
  const distViolations = auditDistBundle();
  assert(distViolations.length === 0, `Built dist violations:\n  ${distViolations.join('\n  ')}`);

  console.log('PASS: No internal level codes (BSM/ASM/RSM/ZSM) found in user-facing UI or server messages.');
}

main().catch((e) => { console.error(e); process.exit(1); });
