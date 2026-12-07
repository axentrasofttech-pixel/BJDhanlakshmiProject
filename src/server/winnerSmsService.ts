/**
 * Winner SMS from the admin Winners page ("Prize-wise" tab): single send, bulk background job and
 * test message, all through the existing MsgClub gateway with ONE DLT-approved template.
 *
 * Config (server .env, never hard-coded):
 *   WINNER_SMS_TEMPLATE         the approved text, with {name} {prize} {location} {loan_no}
 *   WINNER_SMS_DLT_TEMPLATE_ID  its DLT template id (MsgClub tmid)
 *   WINNER_SMS_RATE_PER_SEC     bulk rate limit (default 5 per second)
 * Sending is allowed only when WINNER_NOTIFICATIONS_ENABLED=true and NOTIFICATIONS_DISABLED is not
 * true (and the template is configured); otherwise every send is refused.
 *
 * Every attempt is a row in winner_sms_log (migration 20261207_001). Duplicates are prevented by:
 *  - a per-winner lock: the row is inserted as SENDING first, and the table's UNIQUE generated column
 *    allows only one SENDING row per winner, so two sends can never run for the same winner at once;
 *  - after taking the lock, a winner that already has a SENT row is refused (ALREADY_SENT) unless the
 *    admin explicitly asked to resend.
 * A lock left by a crash (SENDING older than 2 minutes) is closed as FAILED before the next attempt.
 *
 * Bulk jobs run in this server process (pm2 runs one instance), keep going when the admin closes the
 * page, and can be followed again with GET /api/admin/winners/sms/jobs/:id. One job at a time.
 */
import crypto from 'crypto';
import { isNotificationsDisabled } from './outboundGuard';
import { isWinnerNotificationsEnabled } from './winnerNotificationService';
import { sendTemplateSms, SendTemplateSmsParams, SmsSendResult } from './smsService';
import { normalizeIndianMobile, renderWinnerSms, winnerSmsVars } from '../utils/winnerSms';

export type WinnerSmsState = 'NOT_SENT' | 'SENDING' | 'SENT' | 'FAILED';

export interface WinnerSmsConfig {
  enabled: boolean;
  /** '' when enabled; SWITCHED_OFF (flags) or NOT_CONFIGURED (template / template id missing). */
  reason: '' | 'SWITCHED_OFF' | 'NOT_CONFIGURED';
  template: string;
  template_id: string;
  rate_per_sec: number;
}

export function winnerSmsConfig(): WinnerSmsConfig {
  const template = String(process.env.WINNER_SMS_TEMPLATE || '').trim();
  const templateId = String(process.env.WINNER_SMS_DLT_TEMPLATE_ID || '').trim();
  const rate = Number(process.env.WINNER_SMS_RATE_PER_SEC);
  const flagsOn = isWinnerNotificationsEnabled() && !isNotificationsDisabled();
  const reason: WinnerSmsConfig['reason'] = !flagsOn ? 'SWITCHED_OFF' : !template || !templateId ? 'NOT_CONFIGURED' : '';
  return {
    enabled: reason === '',
    reason,
    template,
    template_id: templateId,
    rate_per_sec: Number.isFinite(rate) && rate > 0 ? Math.min(rate, 20) : 5,
  };
}

// ─── provider (replaceable in tests: tests never reach MsgClub) ───────────────────────────────────

type SmsProvider = (p: SendTemplateSmsParams) => Promise<SmsSendResult>;
let provider: SmsProvider = sendTemplateSms;
/** Tests only: replace the gateway with a mock (null restores MsgClub). */
export function setWinnerSmsProvider(p: SmsProvider | null) {
  provider = p || sendTemplateSms;
}

// ─── table ───────────────────────────────────────────────────────────────────────────────────────

const CREATE_SQL = `CREATE TABLE IF NOT EXISTS \`winner_sms_log\` (
  \`id\` BIGINT NOT NULL AUTO_INCREMENT,
  \`kind\` ENUM('WINNER','TEST') NOT NULL DEFAULT 'WINNER',
  \`winner_id\` BIGINT NULL DEFAULT NULL,
  \`customer_id\` INT NULL DEFAULT NULL,
  \`prize_id\` INT NULL DEFAULT NULL,
  \`mobile\` VARCHAR(20) NOT NULL,
  \`template_id\` VARCHAR(40) NOT NULL,
  \`message\` TEXT NOT NULL,
  \`status\` ENUM('SENDING','SENT','FAILED') NOT NULL DEFAULT 'SENDING',
  \`provider_code\` VARCHAR(20) NULL DEFAULT NULL,
  \`provider_response\` VARCHAR(500) NULL DEFAULT NULL,
  \`job_id\` VARCHAR(40) NULL DEFAULT NULL,
  \`admin_id\` INT NULL DEFAULT NULL,
  \`created_at\` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  \`sent_at\` TIMESTAMP NULL DEFAULT NULL,
  \`sending_winner_id\` BIGINT GENERATED ALWAYS AS (CASE WHEN \`status\` = 'SENDING' THEN \`winner_id\` ELSE NULL END) STORED,
  PRIMARY KEY (\`id\`),
  UNIQUE KEY \`uq_wsl_sending_winner\` (\`sending_winner_id\`),
  KEY \`idx_wsl_winner_status\` (\`winner_id\`, \`status\`),
  KEY \`idx_wsl_prize\` (\`prize_id\`),
  KEY \`idx_wsl_job\` (\`job_id\`),
  KEY \`idx_wsl_created\` (\`created_at\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;

const ready = new WeakMap<object, Promise<boolean>>();
/**
 * true when winner_sms_log exists. Same as migration 20261207_001; created here too when the DB user
 * may create tables, so a server where the SQL was not run yet still works (otherwise SMS is
 * unavailable and the tab shows every winner as "Not sent").
 */
export function smsLogReady(pool: any): Promise<boolean> {
  let p = ready.get(pool);
  if (!p) {
    p = (async () => {
      try {
        await pool.query(CREATE_SQL);
        return true;
      } catch {
        try {
          await pool.query('SELECT 1 FROM winner_sms_log LIMIT 1');
          return true;
        } catch (err: any) {
          console.warn('[winner SMS] winner_sms_log is missing (run migration 20261207_001):', err?.code || err?.message);
          return false;
        }
      }
    })();
    ready.set(pool, p);
    p.then((ok) => { if (!ok) ready.delete(pool); });
  }
  return p;
}

// ─── status per winner ───────────────────────────────────────────────────────────────────────────

export interface WinnerSmsStatus {
  state: WinnerSmsState;
  sent_at: string;
  error: string;
  attempts: number;
}

const SEP = '\u001f';
/** SMS state of each winner id: Sent (ever sent, last time), else the last attempt (Sending / Failed). */
export async function smsStatusFor(pool: any, winnerIds: number[]): Promise<Map<number, WinnerSmsStatus>> {
  const out = new Map<number, WinnerSmsStatus>();
  const ids = [...new Set(winnerIds.filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length || !(await smsLogReady(pool))) return out;
  for (let i = 0; i < ids.length; i += 1000) {
    const chunk = ids.slice(i, i + 1000);
    const [rows]: any = await pool.query(
      `SELECT winner_id,
              MAX(CASE WHEN status = 'SENT' THEN sent_at END) AS last_sent_at,
              SUM(status = 'SENT') AS sent_count,
              COUNT(*) AS attempts,
              SUBSTRING_INDEX(GROUP_CONCAT(status ORDER BY id DESC SEPARATOR ','), ',', 1) AS last_status,
              SUBSTRING_INDEX(GROUP_CONCAT(COALESCE(provider_response, '') ORDER BY id DESC SEPARATOR '${SEP}'), '${SEP}', 1) AS last_response
         FROM winner_sms_log
        WHERE kind = 'WINNER' AND winner_id IN (${chunk.map(() => '?').join(',')})
        GROUP BY winner_id`,
      chunk
    );
    for (const r of rows) {
      const sent = Number(r.sent_count) > 0;
      const last = String(r.last_status || '');
      out.set(Number(r.winner_id), {
        state: sent ? 'SENT' : last === 'SENDING' ? 'SENDING' : last === 'FAILED' ? 'FAILED' : 'NOT_SENT',
        sent_at: sent && r.last_sent_at ? new Date(r.last_sent_at).toISOString() : '',
        error: !sent && last === 'FAILED' ? String(r.last_response || '') : '',
        attempts: Number(r.attempts) || 0,
      });
    }
  }
  return out;
}

// ─── one send ────────────────────────────────────────────────────────────────────────────────────

export type SendOutcome = 'SENT' | 'FAILED' | 'ALREADY_SENT' | 'IN_PROGRESS' | 'DISABLED' | 'UNAVAILABLE';
export interface SendResult {
  outcome: SendOutcome;
  log_id?: number;
  sent_at?: string;
  error?: string;
  message?: string;
}

const STALE_LOCK_MINUTES = 2;
const short = (s: unknown, n = 500) => String(s ?? '').slice(0, n);

/**
 * Sends the winner SMS to one winner (a row from getAdminWinner / prize winners: FULL mobile).
 * `resend` must be true to send again to a winner who already received it.
 * `beforeSend` runs right before the gateway call (bulk rate limit).
 */
export async function sendWinnerSms(
  pool: any,
  w: any,
  opts: { adminId?: number | null; resend?: boolean; jobId?: string | null; beforeSend?: () => Promise<void> } = {}
): Promise<SendResult> {
  const cfg = winnerSmsConfig();
  if (!cfg.enabled) return { outcome: 'DISABLED', error: cfg.reason };
  if (!(await smsLogReady(pool))) return { outcome: 'UNAVAILABLE', error: 'winner_sms_log table is missing' };
  const winnerId = Number(w?.id);
  const message = renderWinnerSms(cfg.template, winnerSmsVars(w));
  const mobile = normalizeIndianMobile(w?.customer_mobile);
  const base = [w?.customer_id ?? null, w?.prize_id ?? null, cfg.template_id, message, opts.jobId || null, opts.adminId ?? null];

  if (!mobile) {
    const [r]: any = await pool.query(
      `INSERT INTO winner_sms_log (kind, winner_id, customer_id, prize_id, mobile, template_id, message, job_id, admin_id, status, provider_response)
       VALUES ('WINNER', ?, ?, ?, ?, ?, ?, ?, ?, 'FAILED', 'Invalid mobile number')`,
      [winnerId, base[0], base[1], short(w?.customer_mobile, 20), ...base.slice(2)]
    );
    return { outcome: 'FAILED', log_id: Number(r.insertId), error: 'Invalid mobile number', message };
  }

  // close a lock left by a crash / restart
  await pool.query(
    `UPDATE winner_sms_log SET status = 'FAILED', provider_response = 'Interrupted (no result from the gateway)'
      WHERE winner_id = ? AND status = 'SENDING' AND created_at < (NOW() - INTERVAL ${STALE_LOCK_MINUTES} MINUTE)`,
    [winnerId]
  );

  // take the per-winner lock (UNIQUE sending_winner_id)
  let logId: number;
  try {
    const [r]: any = await pool.query(
      `INSERT INTO winner_sms_log (kind, winner_id, customer_id, prize_id, mobile, template_id, message, job_id, admin_id, status)
       VALUES ('WINNER', ?, ?, ?, ?, ?, ?, ?, ?, 'SENDING')`,
      [winnerId, base[0], base[1], mobile, ...base.slice(2)]
    );
    logId = Number(r.insertId);
  } catch (err: any) {
    if (err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062) return { outcome: 'IN_PROGRESS', message };
    throw err;
  }

  // with the lock held: never send twice by accident
  if (!opts.resend) {
    const [[prev]]: any = await pool.query(
      `SELECT id, sent_at FROM winner_sms_log WHERE winner_id = ? AND kind = 'WINNER' AND status = 'SENT' AND id <> ? ORDER BY id DESC LIMIT 1`,
      [winnerId, logId]
    );
    if (prev) {
      await pool.query('DELETE FROM winner_sms_log WHERE id = ? AND status = ?', [logId, 'SENDING']);
      return { outcome: 'ALREADY_SENT', sent_at: prev.sent_at ? new Date(prev.sent_at).toISOString() : '', message };
    }
  }

  let res: SmsSendResult;
  try {
    if (opts.beforeSend) await opts.beforeSend();
    res = await provider({ mobile, message, templateId: cfg.template_id });
  } catch (err: any) {
    res = { success: false, error: String(err?.message || 'Gateway error') };
  }
  const status = res.success ? 'SENT' : 'FAILED';
  await pool.query(
    `UPDATE winner_sms_log SET status = ?, provider_code = ?, provider_response = ?, sent_at = ${res.success ? 'NOW()' : 'NULL'} WHERE id = ?`,
    [status, short(res.responseCode, 20) || null, short(res.success ? res.requestId || 'OK' : res.error || 'Failed'), logId]
  );
  if (!res.success) return { outcome: 'FAILED', log_id: logId, error: short(res.error || 'Failed', 200), message };
  const [[row]]: any = await pool.query('SELECT sent_at FROM winner_sms_log WHERE id = ?', [logId]);
  return { outcome: 'SENT', log_id: logId, sent_at: row?.sent_at ? new Date(row.sent_at).toISOString() : new Date().toISOString(), message };
}

/** The preview message sent to a number the admin types (logged as TEST; winner status unchanged). */
export async function sendTestSms(pool: any, w: any, rawMobile: unknown, adminId?: number | null): Promise<SendResult> {
  const cfg = winnerSmsConfig();
  if (!cfg.enabled) return { outcome: 'DISABLED', error: cfg.reason };
  if (!(await smsLogReady(pool))) return { outcome: 'UNAVAILABLE', error: 'winner_sms_log table is missing' };
  const mobile = normalizeIndianMobile(rawMobile);
  if (!mobile) return { outcome: 'FAILED', error: 'Invalid mobile number' };
  const message = renderWinnerSms(cfg.template, winnerSmsVars(w));
  const [r]: any = await pool.query(
    `INSERT INTO winner_sms_log (kind, winner_id, customer_id, prize_id, mobile, template_id, message, admin_id, status)
     VALUES ('TEST', NULL, NULL, ?, ?, ?, ?, ?, 'SENDING')`,
    [w?.prize_id ?? null, mobile, cfg.template_id, message, adminId ?? null]
  );
  const logId = Number(r.insertId);
  let res: SmsSendResult;
  try {
    res = await provider({ mobile, message, templateId: cfg.template_id });
  } catch (err: any) {
    res = { success: false, error: String(err?.message || 'Gateway error') };
  }
  await pool.query(
    `UPDATE winner_sms_log SET status = ?, provider_code = ?, provider_response = ?, sent_at = ${res.success ? 'NOW()' : 'NULL'} WHERE id = ?`,
    [res.success ? 'SENT' : 'FAILED', short(res.responseCode, 20) || null, short(res.success ? res.requestId || 'OK' : res.error || 'Failed'), logId]
  );
  return res.success
    ? { outcome: 'SENT', log_id: logId, message }
    : { outcome: 'FAILED', log_id: logId, error: short(res.error || 'Failed', 200), message };
}

// ─── bulk job ────────────────────────────────────────────────────────────────────────────────────

export interface SmsJob {
  id: string;
  prize_id: number;
  status: 'RUNNING' | 'DONE' | 'STOPPED';
  stop_reason: string;
  include_sent: boolean;
  total: number;
  done: number;
  sent: number;
  failed: number;
  skipped: number;
  failed_winner_ids: number[];
  started_at: string;
  finished_at: string;
  admin_id: number | null;
}

const jobs = new Map<string, SmsJob>();
const MAX_KEPT_JOBS = 50;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function getSmsJob(id: string): SmsJob | null {
  const j = jobs.get(String(id));
  return j ? { ...j, failed_winner_ids: [...j.failed_winner_ids] } : null;
}
/** The running job (if any), else the newest job of this prize: the tab re-attaches after a reload. */
export function latestSmsJob(prizeId?: number): SmsJob | null {
  const all = [...jobs.values()].reverse();
  const j = all.find((x) => x.status === 'RUNNING') || (prizeId ? all.find((x) => x.prize_id === prizeId) : null);
  return j ? getSmsJob(j.id) : null;
}

/**
 * Starts a bulk send in the background and returns at once. `winners` are the target rows (full
 * mobiles). Not-yet-sent only unless includeSent; already-sent winners are counted as skipped.
 * Throws { code: 'JOB_RUNNING', job } when another job is running.
 */
export function startSmsJob(
  pool: any,
  input: { prizeId: number; winners: any[]; includeSent: boolean; adminId?: number | null }
): SmsJob {
  const running = [...jobs.values()].find((j) => j.status === 'RUNNING');
  if (running) throw Object.assign(new Error('Another SMS job is running'), { code: 'JOB_RUNNING', job: getSmsJob(running.id) });
  const cfg = winnerSmsConfig();
  const job: SmsJob = {
    id: `sms_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
    prize_id: input.prizeId,
    status: 'RUNNING',
    stop_reason: '',
    include_sent: input.includeSent,
    total: input.winners.length,
    done: 0, sent: 0, failed: 0, skipped: 0,
    failed_winner_ids: [],
    started_at: new Date().toISOString(),
    finished_at: '',
    admin_id: input.adminId ?? null,
  };
  jobs.set(job.id, job);
  while (jobs.size > MAX_KEPT_JOBS) jobs.delete(jobs.keys().next().value as string);

  const gap = 1000 / cfg.rate_per_sec;
  let nextAt = 0;
  const gate = async () => {
    const wait = nextAt - Date.now();
    if (wait > 0) await sleep(wait);
    nextAt = Date.now() + gap;
  };

  (async () => {
    for (const w of input.winners) {
      try {
        const r = await sendWinnerSms(pool, w, { adminId: job.admin_id, resend: input.includeSent, jobId: job.id, beforeSend: gate });
        if (r.outcome === 'SENT') job.sent++;
        else if (r.outcome === 'ALREADY_SENT' || r.outcome === 'IN_PROGRESS') job.skipped++;
        else if (r.outcome === 'DISABLED' || r.outcome === 'UNAVAILABLE') {
          // switched off while running: stop, the rest is not attempted
          job.status = 'STOPPED';
          job.stop_reason = r.error || r.outcome;
          job.skipped += job.total - job.done;
          job.done = job.total;
          break;
        } else {
          job.failed++;
          job.failed_winner_ids.push(Number(w.id));
        }
      } catch (err: any) {
        console.error('[winner SMS] bulk send error:', err?.message);
        job.failed++;
        job.failed_winner_ids.push(Number(w.id));
      }
      job.done++;
    }
    if (job.status === 'RUNNING') job.status = 'DONE';
    job.finished_at = new Date().toISOString();
    console.log(`[winner SMS] job ${job.id} prize=${job.prize_id} ${job.status}: sent ${job.sent}, failed ${job.failed}, skipped ${job.skipped} of ${job.total}`);
  })();
  return getSmsJob(job.id)!;
}

/** Tests only. */
export function _resetSmsJobsForTests() {
  jobs.clear();
}
