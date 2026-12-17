/**
 * Winners endpoints for the hierarchy portals and the admin Winners page (see winnersQueryService.ts).
 *
 * Hierarchy (Silver / Gold / Platinum / Diamond users): scope from the token only (own tree), full mobile.
 *   GET /api/hierarchy/winners           flat list (page, limit, filters, search) + per-prize summary
 *   GET /api/hierarchy/winners/shops     winners grouped by shop (page, limit, same filters)
 *   GET /api/hierarchy/winners/options   filter choices inside the caller's scope
 *   GET /api/hierarchy/winners/export    Excel of the filtered list
 * Admin: full mobile.
 *   GET /api/admin/winners?page=…        paged + filtered (the legacy call without page is in server.ts)
 *   GET /api/admin/winners/options
 *   GET /api/admin/winners/export
 *   GET /api/admin/winners/locations         one row per location with winners (same filters)
 *   GET /api/admin/winners/locations/export  ?format=pdf|xlsx [&location_id] [&mask_mobiles=1] (streamed)
 * Admin, Prize-wise tab (see winnersPrizeService.ts / winnerSmsService.ts):
 *   GET  /api/admin/winners/prizes                    ?zsm_id&draw_level&search (prize name)
 *   GET  /api/admin/winners/prizes/:prizeId           that prize's winners + SMS status
 *   GET  /api/admin/winners/prizes/:prizeId/export    ?format=pdf|xlsx [&mask_mobiles=1]
 *   GET  /api/admin/winners/sms/config                template + whether sending is allowed here
 *   GET  /api/admin/winners/:id/sms/preview           exact text + SMS part count for one winner
 *   POST /api/admin/winners/:id/sms                   { resend? }  one winner
 *   POST /api/admin/winners/sms/test                  { winner_id, mobile }  preview to any number
 *   POST /api/admin/winners/prizes/:prizeId/sms-jobs  { include_sent?, winner_ids? }  bulk (background)
 *   GET  /api/admin/winners/sms/jobs/latest           ?prize_id  running / last job (re-attach)
 *   GET  /api/admin/winners/sms/jobs/:jobId           progress + summary
 */
import jwt from 'jsonwebtoken';
import { JWT_SECRET, authenticateToken } from './authMiddleware';
import { authenticateHierarchyToken } from './hierarchy/hierarchyAuth';
import {
  WinnersScope,
  exportWinnersWorkbook,
  getAdminWinner,
  getWinnerFilterOptions,
  listWinnerShops,
  listWinners,
  parseWinnersFilters,
} from './winnersQueryService';
import { levelLabel } from '../utils/levelLabels';
import { diamondDisplayName } from '../utils/diamondName';
import {
  PrizeFilters, filterDiamondName, listPrizeGroups, loadPrizeWinners, prizeExportFilename, streamPrizePdf, streamPrizeWorkbook,
} from './winnersPrizeService';
import { getSmsJob, latestSmsJob, sendTestSms, sendWinnerSms, startSmsJob, winnerSmsConfig, winnerSmsMessage } from './winnerSmsService';
import { exportFilename, loadLocationGroups, locationOverview, streamLocationPdf, streamLocationWorkbook, streamWinnerPdf } from './winnersLocationService';

const HIERARCHY_ROLES = ['ZSM', 'RSM', 'ASM', 'BSM'];

/**
 * After authenticateHierarchyToken: the token itself must be a hierarchy token for this user's role
 * (an admin / retailer token whose id happens to match a hierarchy user id is refused).
 */
function requireHierarchyTokenRole(req: any, res: any, next: any) {
  try {
    const token = String(req.headers['authorization'] || '').split(' ')[1] || '';
    const decoded: any = jwt.verify(token, JWT_SECRET);
    const role = String(decoded?.role || '').toUpperCase();
    if (!HIERARCHY_ROLES.includes(role) || role !== req.hierarchyUser?.role || Number(decoded.id) !== Number(req.hierarchyUser?.id)) {
      return res.status(403).json({ success: false, message: 'Forbidden: hierarchy login required' });
    }
    next();
  } catch {
    return res.status(401).json({ success: false, message: 'Invalid or expired token' });
  }
}

function hierarchyScope(req: any): WinnersScope {
  const u = req.hierarchyUser;
  return { kind: 'hierarchy', role: u.role, userId: Number(u.id), path: String(u.path || '') };
}

function fail(res: any, err: any, what: string) {
  if (err?.status === 400) return res.status(400).json({ success: false, message: err.message });
  console.error(`${what} error:`, err);
  return res.status(500).json({ success: false, message: `Failed to ${what}` });
}

function sendWorkbook(res: any, out: { buffer: Buffer; filename: string }) {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
  res.send(out.buffer);
}

export function registerWinnersRoutes(app: any, pool: any) {
  const hierarchyAuth = [authenticateHierarchyToken(pool), requireHierarchyTokenRole];

  app.get('/api/hierarchy/winners', ...hierarchyAuth, async (req: any, res: any) => {
    try {
      const data = await listWinners(pool, hierarchyScope(req), parseWinnersFilters(req.query, { allowZsm: false }), {
        page: req.query.page, limit: req.query.limit, maskMobiles: false,
      });
      res.json({ success: true, ...data });
    } catch (err) { fail(res, err, 'load winners'); }
  });

  app.get('/api/hierarchy/winners/shops', ...hierarchyAuth, async (req: any, res: any) => {
    try {
      const data = await listWinnerShops(pool, hierarchyScope(req), parseWinnersFilters(req.query, { allowZsm: false }), {
        page: req.query.page, limit: req.query.limit,
      });
      res.json({ success: true, ...data });
    } catch (err) { fail(res, err, 'load winner shops'); }
  });

  app.get('/api/hierarchy/winners/options', ...hierarchyAuth, async (req: any, res: any) => {
    try {
      res.json({ success: true, ...(await getWinnerFilterOptions(pool, hierarchyScope(req))) });
    } catch (err) { fail(res, err, 'load winner filters'); }
  });

  app.get('/api/hierarchy/winners/export', ...hierarchyAuth, async (req: any, res: any) => {
    try {
      const u = req.hierarchyUser;
      const out = await exportWinnersWorkbook(pool, hierarchyScope(req), parseWinnersFilters(req.query, { allowZsm: false }), {
        maskMobiles: false,
        title: `Lucky Draw Winners — ${levelLabel(u.role)}: ${u.full_name || u.name || ''}`.trim(),
      });
      sendWorkbook(res, out);
    } catch (err) { fail(res, err, 'export winners'); }
  });

  app.get('/api/admin/winners/options', authenticateToken, async (_req: any, res: any) => {
    try {
      res.json({ success: true, ...(await getWinnerFilterOptions(pool, { kind: 'admin' })) });
    } catch (err) { fail(res, err, 'load winner filters'); }
  });

  app.get('/api/admin/winners/locations', authenticateToken, async (req: any, res: any) => {
    try {
      res.json({ success: true, ...(await locationOverview(pool, parseWinnersFilters(req.query, { allowZsm: true }))) });
    } catch (err) { fail(res, err, 'load winners by location'); }
  });

  app.get('/api/admin/winners/locations/export', authenticateToken, (req: any, res: any) => handleLocationExport(pool, req, res));

  // One winner as a PDF (Winners drawer). Admin only, like the rest of /api/admin/winners.
  app.get('/api/admin/winners/:id/pdf', authenticateToken, async (req: any, res: any) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ success: false, message: 'Invalid winner id' });
    try {
      const w = await getAdminWinner(pool, id);
      if (!w) return res.status(404).json({ success: false, message: 'Winner not found' });
      const safe = String(w.customer_name || 'winner').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'winner';
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="winner_${id}_${safe}.pdf"`);
      res.setHeader('Cache-Control', 'no-store');
      await streamWinnerPdf(res, w);
    } catch (err: any) {
      if (res.headersSent) { console.error('winner PDF error:', err); res.destroy?.(err); return; }
      fail(res, err, 'export winner PDF');
    }
  });

  registerPrizeWiseRoutes(app, pool);

  app.get('/api/admin/winners/export', authenticateToken, async (req: any, res: any) => {
    try {
      const out = await exportWinnersWorkbook(pool, { kind: 'admin' }, parseWinnersFilters(req.query, { allowZsm: true }), {
        maskMobiles: false,
        title: 'Lucky Draw Winners — All',
      });
      sendWorkbook(res, out);
    } catch (err) { fail(res, err, 'export winners'); }
  });
}

/** Admin paged list: used by GET /api/admin/winners when `page` is given. */
export async function handleAdminWinnersPaged(pool: any, req: any, res: any) {
  try {
    const data = await listWinners(pool, { kind: 'admin' }, parseWinnersFilters(req.query, { allowZsm: true }), {
      page: req.query.page, limit: req.query.limit, maskMobiles: false,
    });
    res.json({ success: true, ...data });
  } catch (err) { fail(res, err, 'load winners'); }
}

/**
 * Location-wise export (admin): PDF or Excel, one location (location_id) or all locations, following
 * the filters. Streamed to the response; mobiles masked (98XXXXXX21) when mask_mobiles=1.
 */
export async function handleLocationExport(pool: any, req: any, res: any) {
  const format = String(req.query?.format || '').toLowerCase();
  if (format !== 'pdf' && format !== 'xlsx') {
    return res.status(400).json({ success: false, message: 'format must be pdf or xlsx' });
  }
  try {
    const filters = parseWinnersFilters(req.query, { allowZsm: true });
    const masked = ['1', 'true', 'yes'].includes(String(req.query?.mask_mobiles || '').toLowerCase());
    const { groups, truncated } = await loadLocationGroups(pool, filters, { maskMobiles: masked });
    if (groups.length === 0) return res.status(404).json({ success: false, message: 'No winners to export for these filters' });
    const single = Boolean(filters.locationId);
    let diamondName: string | undefined;
    if (filters.zsmId) {
      const [[z]]: any = await pool.query('SELECT name, full_name FROM hierarchy_users WHERE id = ?', [filters.zsmId]);
      if (z) diamondName = diamondDisplayName(z.name, z.full_name);
    }
    const opts = { single, filters, masked, diamondName };
    res.setHeader('Content-Type', format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${exportFilename(format, single ? groups[0] : null)}"`);
    res.setHeader('Cache-Control', 'no-store');
    if (truncated) res.setHeader('X-Export-Truncated', '1');
    if (format === 'pdf') await streamLocationPdf(res, groups, opts);
    else await streamLocationWorkbook(res, groups, opts);
  } catch (err: any) {
    if (res.headersSent) {
      console.error('location export error:', err);
      res.destroy?.(err);
      return;
    }
    fail(res, err, 'export winners by location');
  }
}

const SMS_OFF_MESSAGE = 'SMS sending is switched off on this server';

function prizeFilters(query: any): PrizeFilters {
  const f = parseWinnersFilters(query, { allowZsm: true });
  return { zsmId: f.zsmId, drawLevel: f.drawLevel, prizeSearch: typeof query?.search === 'string' ? query.search : undefined };
}
const prizeIdOf = (v: unknown) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : 0;
};
const truthy = (v: unknown) => v === true || ['1', 'true', 'yes'].includes(String(v ?? '').toLowerCase());

/** 403 body when sending is not allowed on this server (flags off or template missing). */
function smsRefusal(res: any, reason: string) {
  return res.status(403).json({
    success: false,
    code: reason === 'NOT_CONFIGURED' ? 'SMS_NOT_CONFIGURED' : 'SMS_DISABLED',
    message: reason === 'NOT_CONFIGURED' ? winnerSmsConfig().problems.join(' ') || 'The winner SMS is not configured on this server' : SMS_OFF_MESSAGE,
  });
}

function sendResultResponse(res: any, r: any) {
  switch (r.outcome) {
    case 'SENT': return res.json({ success: true, status: 'SENT', sent_at: r.sent_at, log_id: r.log_id, message_id: r.message_id || '', parts: r.parts });
    case 'SCHEDULED': return res.status(202).json({ success: true, status: 'SCHEDULED', scheduled_for: r.scheduled_for, parts: r.parts, message: 'Winner SMS is not sent between 9 PM and 9 AM: scheduled for 9 AM' });
    case 'FAILED':
      if (r.refused) return res.status(422).json({ success: false, code: 'SMS_NOT_SENDABLE', status: 'FAILED', message: r.error, log_id: r.log_id });
      return res.status(502).json({ success: false, code: 'SMS_FAILED', status: 'FAILED', message: r.error || 'SMS failed', log_id: r.log_id });
    case 'ALREADY_SENT': return res.status(409).json({ success: false, code: 'ALREADY_SENT', status: 'SENT', sent_at: r.sent_at, message: 'This winner has already been sent the SMS' });
    case 'IN_PROGRESS': return res.status(409).json({ success: false, code: 'IN_PROGRESS', status: 'SENDING', message: 'An SMS to this winner is being sent right now' });
    case 'UNAVAILABLE': return res.status(503).json({ success: false, code: 'SMS_LOG_MISSING', message: 'Run the winner SMS migration (winner_sms_log) on this server' });
    default: return smsRefusal(res, r.error);
  }
}

export function registerPrizeWiseRoutes(app: any, pool: any) {
  app.get('/api/admin/winners/prizes', authenticateToken, async (req: any, res: any) => {
    try {
      const data = await listPrizeGroups(pool, prizeFilters(req.query));
      const cfg = winnerSmsConfig();
      res.json({ success: true, ...data, sms: { enabled: cfg.enabled, reason: cfg.reason } });
    } catch (err) { fail(res, err, 'load prizes'); }
  });

  /** The exact text for one winner + its SMS part count (server-side, same function that sends). */
  app.get('/api/admin/winners/:id/sms/preview', authenticateToken, async (req: any, res: any) => {
    const id = prizeIdOf(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Invalid winner id' });
    try {
      const w = await getAdminWinner(pool, id);
      if (!w) return res.status(404).json({ success: false, message: 'Winner not found' });
      const cfg = winnerSmsConfig();
      // nothing is sent here: the message, its length, part count, cut variables and every reason it would be refused
      res.json({ success: true, ...winnerSmsMessage(w, cfg), sender_id: cfg.sender_id, content_type: cfg.content_type, enabled: cfg.enabled, reason: cfg.reason });
    } catch (err) { fail(res, err, 'preview winner SMS'); }
  });

  app.get('/api/admin/winners/sms/config', authenticateToken, (_req: any, res: any) => {
    const cfg = winnerSmsConfig();
    res.json({ success: true, ...cfg, message: cfg.enabled ? '' : SMS_OFF_MESSAGE });
  });

  app.get('/api/admin/winners/prizes/:prizeId', authenticateToken, async (req: any, res: any) => {
    const prizeId = prizeIdOf(req.params.prizeId);
    if (!prizeId) return res.status(400).json({ success: false, message: 'Invalid prize id' });
    try {
      const data = await loadPrizeWinners(pool, prizeId, prizeFilters(req.query));
      if (!data) return res.status(404).json({ success: false, message: 'Prize not found' });
      const cfg = winnerSmsConfig();
      res.json({ success: true, ...data, sms_config: cfg });
    } catch (err) { fail(res, err, 'load prize winners'); }
  });

  app.get('/api/admin/winners/prizes/:prizeId/export', authenticateToken, async (req: any, res: any) => {
    const prizeId = prizeIdOf(req.params.prizeId);
    const format = String(req.query?.format || '').toLowerCase();
    if (!prizeId) return res.status(400).json({ success: false, message: 'Invalid prize id' });
    if (format !== 'pdf' && format !== 'xlsx') return res.status(400).json({ success: false, message: 'format must be pdf or xlsx' });
    try {
      const filters = prizeFilters(req.query);
      const masked = truthy(req.query?.mask_mobiles);
      const data = await loadPrizeWinners(pool, prizeId, filters, { maskMobiles: masked });
      if (!data) return res.status(404).json({ success: false, message: 'Prize not found' });
      if (!data.total) return res.status(404).json({ success: false, message: 'No winners to export for this prize' });
      const opts = { masked, filters, diamondName: await filterDiamondName(pool, filters) };
      res.setHeader('Content-Type', format === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="${prizeExportFilename(format, data.prize.prize_name)}"`);
      res.setHeader('Cache-Control', 'no-store');
      if (data.truncated) res.setHeader('X-Export-Truncated', '1');
      if (format === 'pdf') await streamPrizePdf(res, data, opts);
      else await streamPrizeWorkbook(res, data, opts);
    } catch (err: any) {
      if (res.headersSent) { console.error('prize export error:', err); res.destroy?.(err); return; }
      fail(res, err, 'export prize winners');
    }
  });

  app.post('/api/admin/winners/sms/test', authenticateToken, async (req: any, res: any) => {
    const cfg = winnerSmsConfig();
    if (!cfg.enabled) return smsRefusal(res, cfg.reason);
    const winnerId = prizeIdOf(req.body?.winner_id);
    if (!winnerId) return res.status(400).json({ success: false, message: 'winner_id is required' });
    try {
      const w = await getAdminWinner(pool, winnerId);
      if (!w) return res.status(404).json({ success: false, message: 'Winner not found' });
      const r = await sendTestSms(pool, w, req.body?.mobile, req.user?.id ?? null);
      if (r.outcome === 'SENT') return res.json({ success: true, status: 'SENT', log_id: r.log_id, message_id: r.message_id || '', parts: r.parts });
      if (r.outcome === 'FAILED' && r.error === 'Invalid mobile number') return res.status(400).json({ success: false, code: 'INVALID_MOBILE', message: 'Enter a valid 10-digit mobile number' });
      return sendResultResponse(res, r);
    } catch (err) { fail(res, err, 'send test SMS'); }
  });

  app.get('/api/admin/winners/sms/jobs/latest', authenticateToken, (req: any, res: any) => {
    res.json({ success: true, job: latestSmsJob(prizeIdOf(req.query?.prize_id) || undefined) });
  });

  app.get('/api/admin/winners/sms/jobs/:jobId', authenticateToken, (req: any, res: any) => {
    const job = getSmsJob(String(req.params.jobId || ''));
    if (!job) return res.status(404).json({ success: false, message: 'Job not found (the server may have restarted)' });
    res.json({ success: true, job });
  });

  app.post('/api/admin/winners/:id/sms', authenticateToken, async (req: any, res: any) => {
    const id = prizeIdOf(req.params.id);
    if (!id) return res.status(400).json({ success: false, message: 'Invalid winner id' });
    const cfg = winnerSmsConfig();
    if (!cfg.enabled) return smsRefusal(res, cfg.reason);
    try {
      const w = await getAdminWinner(pool, id);
      if (!w) return res.status(404).json({ success: false, message: 'Winner not found' });
      sendResultResponse(res, await sendWinnerSms(pool, w, { adminId: req.user?.id ?? null, resend: truthy(req.body?.resend) }));
    } catch (err) { fail(res, err, 'send winner SMS'); }
  });

  app.post('/api/admin/winners/prizes/:prizeId/sms-jobs', authenticateToken, async (req: any, res: any) => {
    const prizeId = prizeIdOf(req.params.prizeId);
    if (!prizeId) return res.status(400).json({ success: false, message: 'Invalid prize id' });
    const cfg = winnerSmsConfig();
    if (!cfg.enabled) return smsRefusal(res, cfg.reason);
    try {
      const data = await loadPrizeWinners(pool, prizeId, prizeFilters({ ...(req.body || {}), search: undefined }));
      if (!data) return res.status(404).json({ success: false, message: 'Prize not found' });
      let targets = data.winners;
      if (Array.isArray(req.body?.winner_ids)) {
        const only = new Set(req.body.winner_ids.map((x: unknown) => prizeIdOf(x)).filter(Boolean));
        targets = targets.filter((w: any) => only.has(Number(w.id)));
      }
      if (!targets.length) return res.status(400).json({ success: false, message: 'No winners to send to' });
      const job = startSmsJob(pool, { prizeId, winners: targets, includeSent: truthy(req.body?.include_sent), adminId: req.user?.id ?? null });
      res.status(202).json({ success: true, job });
    } catch (err: any) {
      if (err?.code === 'JOB_RUNNING') return res.status(409).json({ success: false, code: 'JOB_RUNNING', message: err.message, job: err.job });
      fail(res, err, 'start SMS job');
    }
  });
}
