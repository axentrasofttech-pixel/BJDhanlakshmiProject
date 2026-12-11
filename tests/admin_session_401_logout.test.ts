/**
 * Admin was logged out right after a successful login: the Lucky Draw screen restored an old draw-key
 * operator session from sessionStorage and sent its expired/invalid operator token to
 * GET /api/draw/workflow/status; the 401 for THAT token made the global fetch interceptor log the
 * (valid) admin out.
 *
 * Checks (no DB, no server):
 *  1. The real global fetch interceptor (src/utils/authSession.ts) against a fake fetch:
 *     - 401 INVALID_TOKEN / TOKEN_EXPIRED for an old operator token   -> admin stays logged in
 *     - 401 TOKEN_MISSING (call sent no token), 403, 500, network error -> admin stays logged in
 *     - non-JSON 401                                                   -> admin stays logged in
 *     - 401 TOKEN_EXPIRED / INVALID_TOKEN for the admin's OWN token    -> logged out (once)
 *  2. Header parsing (Headers, plain object, array, Request) and axios-style header values.
 *  3. Source guards: the draw screen prefers the admin token, drops an expired draw-key session,
 *     ends only the draw-key session on its own 401; admin logout clears the draw-key session;
 *     LiveScreen no longer logs out on a socket Forbidden.
 *
 * Run: npx tsx tests/admin_session_401_logout.test.ts
 */
import fs from 'fs';
import path from 'path';

let passed = 0;
let failed = 0;
function check(cond: boolean, name: string, detail = '') {
  if (cond) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

class MemStorage {
  private m = new Map<string, string>();
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null; }
  setItem(k: string, v: string) { this.m.set(k, String(v)); }
  removeItem(k: string) { this.m.delete(k); }
  clear() { this.m.clear(); }
}

const jwtLike = (payload: object) =>
  `${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.sig`;

async function main() {
  // ---- browser-like globals BEFORE importing authSession (it installs the interceptor on import)
  const session = new MemStorage();
  const local = new MemStorage();
  const redirects: string[] = [];
  let nextResponse: () => Promise<Response> = async () => new Response('{}', { status: 200 });
  const fakeWindow: any = {
    location: { pathname: '/admin/draws', replace: (u: string) => redirects.push(u) },
    dispatchEvent: () => true,
    fetch: (..._a: any[]) => nextResponse(),
  };
  (globalThis as any).window = fakeWindow;
  (globalThis as any).sessionStorage = session;
  (globalThis as any).localStorage = local;

  const auth = await import('../src/utils/authSession');
  const f = fakeWindow.fetch as typeof fetch;

  const adminToken = jwtLike({ id: 1, role: 'admin', exp: Math.floor(Date.now() / 1000) + 3600 });
  const oldOperatorToken = jwtLike({ id: 1, role: 'draw_operator', exp: Math.floor(Date.now() / 1000) - 60 });
  const login = () => {
    session.setItem('admin_token', adminToken);
    local.setItem('admin_token', adminToken);
    local.setItem('token', adminToken);
    session.setItem('draw_access_verified', 'true');
    session.setItem('workflow_operator', '{"id":1}');
    session.setItem('draw_operator_token', oldOperatorToken);
  };
  login();
  const json401 = (body: object) => async () =>
    new Response(JSON.stringify(body), { status: 401, headers: { 'Content-Type': 'application/json' } });
  const loggedIn = () => session.getItem('admin_token') === adminToken && redirects.length === 0;

  console.log('1. global fetch interceptor');
  nextResponse = json401({ success: false, code: 'INVALID_TOKEN', message: 'Invalid or expired token' });
  await f('/api/draw/workflow/status', { headers: { Authorization: `Bearer ${oldOperatorToken}` } });
  check(loggedIn(), 'workflow/status 401 INVALID_TOKEN for an old operator token: admin stays logged in');
  nextResponse = json401({ success: false, code: 'TOKEN_EXPIRED', message: 'Your session has expired. Please log in again.' });
  await f('/api/draw/live-state', { headers: { Authorization: `Bearer ${oldOperatorToken}` } });
  check(loggedIn(), '401 TOKEN_EXPIRED for an old operator token: admin stays logged in');
  nextResponse = json401({ success: false, code: 'TOKEN_MISSING', message: 'Unauthorized: Authentication token required' });
  await f('/api/admin/something');
  check(loggedIn(), '401 TOKEN_MISSING (the call sent no token): admin stays logged in');
  nextResponse = async () => new Response('{"success":false,"code":"FORBIDDEN","message":"Forbidden: Admin role required"}', { status: 403, headers: { 'Content-Type': 'application/json' } });
  await f('/api/admin/draw-revert/level-reset-all/status', { headers: { Authorization: `Bearer ${adminToken}` } });
  check(loggedIn(), '403 on one page: admin stays logged in');
  nextResponse = async () => new Response('{"success":false}', { status: 500, headers: { 'Content-Type': 'application/json' } });
  await f('/api/draw/workflow/status', { headers: { Authorization: `Bearer ${adminToken}` } });
  check(loggedIn(), '500: admin stays logged in');
  nextResponse = async () => { throw new TypeError('Failed to fetch'); };
  await f('/api/draw/workflow/status', { headers: { Authorization: `Bearer ${adminToken}` } }).catch(() => null);
  check(loggedIn(), 'network error: admin stays logged in');
  nextResponse = async () => new Response('<html>401</html>', { status: 401, headers: { 'Content-Type': 'text/html' } });
  await f('/api/draw/workflow/status', { headers: { Authorization: `Bearer ${adminToken}` } });
  check(loggedIn(), 'non-JSON 401 (proxy page): admin stays logged in');

  nextResponse = json401({ success: false, code: 'TOKEN_EXPIRED', message: 'Your session has expired. Please log in again.' });
  await f('/api/admin/winners', { headers: new Headers({ Authorization: `Bearer ${adminToken}` }) });
  check(redirects.length === 1 && redirects[0] === '/admin-login', 'TOKEN_EXPIRED for the admin\'s own token: logged out to /admin-login', JSON.stringify(redirects));
  check(session.getItem('admin_token') === null && local.getItem('token') === null, 'admin tokens cleared');
  check(
    session.getItem('draw_operator_token') === oldOperatorToken && session.getItem('draw_access_verified') === 'true',
    'admin logout does NOT clear the independent draw-operator session'
  );
  check(session.getItem('auth_session_expired_message') === 'Your session has expired. Please log in again.', 'login page shows the expiry message');

  console.log('2. decision + header parsing');
  login();
  check(auth.isSessionInvalid401({ code: 'INVALID_TOKEN' }, adminToken).logout === true, 'INVALID_TOKEN for own admin token -> logout');
  check(auth.isSessionInvalid401({ code: 'INVALID_TOKEN' }, adminToken).role === 'ADMIN', 'logout role = ADMIN');
  check(auth.isSessionInvalid401({ code: 'INVALID_TOKEN' }, oldOperatorToken).logout === false, 'INVALID_TOKEN for operator token -> no logout');
  check(auth.isSessionInvalid401({ message: 'Unauthorized: Admin authentication token or broadcast passcode required' }, adminToken).logout === false,
    'generic "Unauthorized" message without a token code -> no logout');
  session.setItem('hierarchy_token', 'hier.tok.en');
  check(auth.isSessionInvalid401({ code: 'TOKEN_EXPIRED' }, 'hier.tok.en').role === 'OPERATOR', 'hierarchy token expiry -> hierarchy logout');
  local.setItem('retailerToken', 'ret.tok.en');
  check(auth.isSessionInvalid401({ code: 'TOKEN_EXPIRED' }, 'ret.tok.en').role === 'RETAILER', 'retailer token expiry -> retailer logout');
  check(auth.isSessionInvalid401({ code: 'USER_NOT_FOUND' }, '').logout === true, 'retailer account gone (USER_NOT_FOUND) -> logout');
  check(auth.getRequestBearerToken('/x', { headers: { authorization: 'Bearer abc' } }) === 'abc', 'plain-object headers');
  check(auth.getRequestBearerToken('/x', { headers: [['Authorization', 'Bearer abc']] }) === 'abc', 'array headers');
  check(auth.getRequestBearerToken(new Request('http://h/x', { headers: { Authorization: 'Bearer abc' } })) === 'abc', 'Request object');
  check(auth.getRequestBearerToken('/x') === '' && auth.bearerFromHeaderValue('Basic xyz') === '', 'no / non-bearer header -> empty');

  console.log('3. source guards');
  const read = (p: string) => fs.readFileSync(path.join(process.cwd(), p), 'utf8');
  const wf = read('src/pages/admin/HierarchicalDrawWorkflow.tsx');
  const gat = wf.slice(wf.indexOf('const getAuthToken = (): string => {'), wf.indexOf('const getAuthToken = (): string => {') + 500);
  const dp = read('src/components/draw/DrawPasscodeScreen.tsx');
  check(!gat.includes('getAdminSessionToken') && gat.includes('getDrawOperatorToken()'),
    'draw screen uses ONLY the independent draw-operator token (never falls back to admin login)');
  check(/getDrawOperatorToken[\s\S]*!isJwtExpired\(t\)/.test(dp),
    'an expired draw-key token is never returned by getDrawOperatorToken');
  check(/if \(!hasUsableDrawSession\(\)\) \{\s*clearDrawOperatorSession\(\);\s*return null;/.test(wf), 'an expired draw-key session is not restored');
  check(/res\.status === 401 \|\| res\.status === 403/.test(wf) && /Draw access has expired/.test(wf),
    "a 401/403 ends only the draw-key session without logging out Admin");
  const live = read('src/pages/LiveScreen.tsx');
  check(!/err\.message\?\.includes\('Forbidden'\)/.test(live), 'LiveScreen: a socket Forbidden no longer logs out');

  console.log(`\nRESULTS: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error('❌ [FAIL] suite error:', e?.message || e);
  process.exit(1);
});
