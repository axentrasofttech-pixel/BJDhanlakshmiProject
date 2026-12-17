/**
 * Winner SMS from the admin Winners page ("Prize-wise" tab): single send, bulk background job and
 * test message, all through the existing MsgClub gateway with ONE DLT-approved template
 * (src/config/winnerSmsTemplate.ts: "Dhan-BJ-Winners", Service Implicit, Marathi, sent as Unicode).
 *
 * Config (server .env):
 *   WINNER_SMS_TEMPLATE_ID          MsgClub tmid = DLT id 1177179750642076885        (required)
 *   WINNER_PRIZE_COLLECTION_DATE    variable 6, text, e.g. 25 December 2026 (<= 30)  (required)
 *   WINNER_SMS_CONTACT_NUMBER       optional fallback for variable 8 (dealer contact), which is the
 *                                   dealer's retailers.contact_no; used when the shop has no valid number
 *   MSGCLUB_WINNER_ROUTE_ID         MsgClub route for this template; default MSGCLUB_ROUTE_ID
 *   WINNER_SMS_RATE_PER_SEC         bulk rate limit (default 5 per second)
 * The old keys WINNER_SMS_COLLECTION_DATE, MSGCLUB_WINNER_DLT_TEMPLATE_ID and WINNER_SMS_DLT_TEMPLATE_ID
 * are no longer read (they belonged to the retired template 1177179663944744225).
 * Sending is allowed only when WINNER_NOTIFICATIONS_ENABLED=true and NOTIFICATIONS_DISABLED is not
 * true, the template id is the approved one and the collection date is set; otherwise every send is
 * refused. A winner whose message has a blocking problem (no dealer number, invalid mobile, empty
 * value, ...: checkWinnerSms in src/utils/winnerSms.ts) is not sent (logged FAILED, "refused").
 * Right before each send the winner is read again: one that was reverted meanwhile (or whose batch
 * is no longer COMPLETED) is never sent.
 *
 * Quiet hours: nothing is sent between 9 PM and 9 AM IST. A send asked for in those hours
 * is queued and goes out at 9 AM ("Scheduled for 9 AM"); a bulk job waits and continues at 9 AM.
 * The queue lives in this server process (pm2 runs one instance): a restart before 9 AM drops it and
 * those winners show "Not sent" again (nothing is ever sent twice).
 *
 * Every attempt is a row in winner_sms_log (migration 20261207_001, + 20261208_001: the MsgClub
 * message id and raw response). Duplicates are prevented by:
 *  - a per-winner lock: the row is inserted as SENDING first, and the table's UNIQUE generated column
 *    allows only one SENDING row per winner, so two sends can never run for the same winner at once;
 *  - after taking the lock, a winner that already has a SENT row is refused (ALREADY_SENT) unless the
 *    admin explicitly asked to resend;
 *  - one queued (scheduled) send per winner.
 * A lock left by a crash (SENDING older than 2 minutes) is closed as FAILED before the next attempt.
 *
 * Bulk jobs run in this server process, keep going when the admin closes the page, and can be
 * followed again with GET /api/admin/winners/sms/jobs/:id. One job at a time.
 */
import crypto from 'crypto';
import { isNotificationsDisabled } from './outboundGuard';
import { isWinnerNotificationsEnabled } from './winnerNotificationService';
import { sendTemplateSms, SendTemplateSmsParams, SmsSendResult } from './smsService';
import { checkWinnerSms, cleanSmsText, normalizeIndianMobile, winnerSmsRefusal } from '../utils/winnerSms';
import { getAdminWinner } from './winnersQueryService';
import {
  WINNER_SMS_DLT_TEMPLATE_ID,
  WINNER_SMS_SENDER_ID,
  WINNER_SMS_TEMPLATE_NAME,
  WINNER_SMS_TEMPLATE_TEXT,
} from '../config/winnerSmsTemplate';

export type WinnerSmsState = 'NOT_SENT' | 'SENDING' | 'SENT' | 'FAILED' | 'SCHEDULED';

export interface WinnerSmsConfig {
  enabled: boolean;
  /** '' when enabled; SWITCHED_OFF (flags) or NOT_CONFIGURED (template id / collection date). */
  reason: '' | 'SWITCHED_OFF' | 'NOT_CONFIGURED';
  /** env keys to set or fix (also listed while switched off, so the preview can show them) */
  missing: string[];
  /** one sentence per configuration problem (what the preview and a NOT_CONFIGURED refusal show) */
  problems: string[];
  template: string;
  template_name: string;
  template_id: string;
  sender_id: string;
  route_id: string;
  content_type: 'unicode';
  collection_date: string;
  contact_number: string;
  rate_per_sec: number;
  /** quiet hours: no sending 21:00-09:00 IST */
  quiet_now: boolean;
  /** ISO time sending resumes (9 AM IST) when quiet_now, else '' */
  resumes_at: string;
}

const envStr = (k: string) => String(process.env[k] ?? '').trim();

export function winnerSmsConfig(): WinnerSmsConfig {
  const rawDate = envStr('WINNER_PRIZE_COLLECTION_DATE');
  const collectionDate = cleanSmsText(rawDate);
  // optional: only for winners whose dealer (shop) has no valid contact number
  const contact = normalizeIndianMobile(envStr('WINNER_SMS_CONTACT_NUMBER'));
  const templateId = envStr('WINNER_SMS_TEMPLATE_ID').replace(/\D/g, '');
  const rate = Number(process.env.WINNER_SMS_RATE_PER_SEC);
  const flagsOn = isWinnerNotificationsEnabled() && !isNotificationsDisabled();
  const missing: string[] = [];
  const problems: string[] = [];
  if (!templateId) {
    missing.push('WINNER_SMS_TEMPLATE_ID');
    problems.push(`WINNER_SMS_TEMPLATE_ID is not set (DLT template id ${WINNER_SMS_DLT_TEMPLATE_ID}, ${WINNER_SMS_TEMPLATE_NAME}).`);
  } else if (templateId !== WINNER_SMS_DLT_TEMPLATE_ID) {
    missing.push('WINNER_SMS_TEMPLATE_ID');
    problems.push(`WINNER_SMS_TEMPLATE_ID is ${templateId}, but the message text in this build is DLT template ${WINNER_SMS_DLT_TEMPLATE_ID} (${WINNER_SMS_TEMPLATE_NAME}).`);
  }
  if (!collectionDate) {
    missing.push('WINNER_PRIZE_COLLECTION_DATE');
    problems.push('WINNER_PRIZE_COLLECTION_DATE is not set (prize collection date, e.g. 25 December 2026).');
  } else if (cleanSmsText(rawDate, 1000).length > collectionDate.length) {
    missing.push('WINNER_PRIZE_COLLECTION_DATE');
    problems.push(`WINNER_PRIZE_COLLECTION_DATE is longer than the DLT limit of 30 characters.`);
  }
  const reason: WinnerSmsConfig['reason'] = !flagsOn ? 'SWITCHED_OFF' : problems.length ? 'NOT_CONFIGURED' : '';
  const resume = quietUntil();
  return {
    enabled: reason === '',
    reason,
    missing,
    problems,
    template: WINNER_SMS_TEMPLATE_TEXT,
    template_name: WINNER_SMS_TEMPLATE_NAME,
    template_id: templateId,
    sender_id: envStr('MSGCLUB_SENDER_ID') || WINNER_SMS_SENDER_ID,
    route_id: envStr('MSGCLUB_WINNER_ROUTE_ID') || envStr('MSGCLUB_ROUTE_ID') || '1',
    content_type: 'unicode',
    collection_date: collectionDate,
    contact_number: contact,
    rate_per_sec: Number.isFinite(rate) && rate > 0 ? Math.min(rate, 20) : 5,
    quiet_now: !!resume,
    resumes_at: resume ? resume.toISOString() : '',
  };
}

/**
 * The exact message for one winner (what the preview shows and what is sent): text, length, SMS
 * part count, variable values, dealer contact used, and every problem. `problems` are this winner's
 * (blocking ones refuse the send); `config_problems` are the server's (template id, collection date).
 */
export function winnerSmsMessage(w: any, cfg: WinnerSmsConfig = winnerSmsConfig()) {
  const check = checkWinnerSms(w || {}, { collection_date: cfg.collection_date, contact_number: cfg.contact_number });
  return {
    ...check,
    template_id: cfg.template_id,
    template_name: cfg.template_name,
    config_problems: cfg.problems,
    sendable: check.sendable && cfg.problems.length === 0,
  };
}

// ─── clock + quiet hours (9 PM - 9 AM IST) ────────────────────────────────────────────────────────

let clock: () => number = () => Date.now();
/** Tests only: a fixed clock (null restores the real one). */
export function setWinnerSmsClock(fn: (() => number) | null) {
  clock = fn || (() => Date.now());
}

const IST_OFFSET_MS = 330 * 60 * 1000;
export const QUIET_FROM_HOUR = 21;
export const QUIET_TO_HOUR = 9;

/** When now is 21:00-08:59 IST: the next 09:00 IST; otherwise null (sending allowed). */
export function quietUntil(now: number = clock()): Date | null {
  const ist = new Date(now + IST_OFFSET_MS);
  const h = ist.getUTCHours();
  if (h >= QUIET_TO_HOUR && h < QUIET_FROM_HOUR) return null;
  const day = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + (h >= QUIET_FROM_HOUR ? 1 : 0), QUIET_TO_HOUR);
  return new Date(day - IST_OFFSET_MS);
}

// ─── provider (replaceable in tests: tests never reach MsgClub) ───────────────────────────────────

type SmsProvider = (p: SendTemplateSmsParams) => Promise<SmsSendResult>;
let provider: SmsProvider = sendTemplateSms;
/** Tests only: replace the gateway with a mock (null restores MsgClub). */
export function setWinnerSmsProvider(p: SmsProvider | null) {
  provider = p || sendTemplateSms;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function gatewayParams(cfg: WinnerSmsConfig, mobile: string, message: string): SendTemplateSmsParams {
  return { mobile, message, templateId: cfg.template_id, routeId: cfg.route_id, senderId: cfg.sender_id, contentType: cfg.content_type };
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
  \`provider_message_id\` VARCHAR(100) NULL DEFAULT NULL,
  \`provider_raw\` VARCHAR(1000) NULL DEFAULT NULL,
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
  KEY \`idx_wsl_created\` (\`created_at\`),
  KEY \`idx_wsl_provider_msg\` (\`provider_message_id\`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`;

/** Columns of migration 20261208_001 (added here too when the DB user may alter the table). */
const PROVIDER_COLUMNS: Array<[string, string]> = [
  ['provider_message_id', 'VARCHAR(100) NULL DEFAULT NULL AFTER `provider_response`'],
  ['provider_raw', 'VARCHAR(1000) NULL DEFAULT NULL AFTER `provider_message_id`'],
];

const ready = new WeakMap<object, Promise<boolean>>();
const providerCols = new WeakMap<object, boolean>();
/**
 * true when winner_sms_log exists. Same as migrations 20261207_001 + 20261208_001; created / extended
 * here too when the DB user may, so a server where the SQL was not run yet still works (otherwise
 * SMS is unavailable and the tab shows every winner as "Not sent"; without the 20261208 columns the
 * message id is kept in provider_response only).
 */
export function smsLogReady(pool: any): Promise<boolean> {
  let p = ready.get(pool);
  if (!p) {
    p = (async () => {
      let ok = false;
      try {
        await pool.query(CREATE_SQL);
        ok = true;
      } catch {
        try {
          await pool.query('SELECT 1 FROM winner_sms_log LIMIT 1');
          ok = true;
        } catch (err: any) {
          console.warn('[winner SMS] winner_sms_log is missing (run migration 20261207_001):', err?.code || err?.message);
          return false;
        }
      }
      try {
        const [cols]: any = await pool.query(
          `SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'winner_sms_log'`
        );
        const have = new Set((cols || []).map((r: any) => String(r.c || r.COLUMN_NAME)));
        for (const [name, def] of PROVIDER_COLUMNS) {
          if (have.has(name)) continue;
          try {
            await pool.query(`ALTER TABLE \`winner_sms_log\` ADD COLUMN \`${name}\` ${def}`);
            have.add(name);
          } catch (err: any) {
            console.warn(`[winner SMS] winner_sms_log.${name} is missing (run migration 20261208_001):`, err?.code || err?.message);
          }
        }
        providerCols.set(pool, PROVIDER_COLUMNS.every(([n]) => have.has(n)));
      } catch {
        providerCols.set(pool, false);
      }
      return ok;
    })();
    ready.set(pool, p);
    p.then((ok) => { if (!ok) ready.delete(pool); });
  }
  return p;
}

const short = (s: unknown, n = 500) => String(s ?? '').slice(0, n);

/** Writes the gateway result on a log row (status, code, response, message id, raw body). */
async function recordResult(pool: any, logId: number, res: SmsSendResult) {
  const extra = providerCols.get(pool) ? ', provider_message_id = ?, provider_raw = ?' : '';
  const params: any[] = [
    res.success ? 'SENT' : 'FAILED',
    short(res.responseCode, 20) || null,
    short(res.success ? res.requestId || 'OK' : res.error || 'Failed'),
  ];
  if (extra) params.push(res.success && res.requestId ? short(res.requestId, 100) : null, res.raw ? short(res.raw, 1000) : null);
  params.push(logId);
  await pool.query(
    `UPDATE winner_sms_log SET status = ?, provider_code = ?, provider_response = ?${extra}, sent_at = ${res.success ? 'NOW()' : 'NULL'} WHERE id = ?`,
    params
  );
}

// ─── queue for quiet hours (9 PM - 9 AM IST) ─────────────────────────────────────────────────────

interface QueuedSms {
  key: string;
  kind: 'WINNER' | 'TEST';
  winner_id: number | null;
  scheduled_for: string;
  run: () => Promise<SendResult>;
}
const queued = new Map<string, QueuedSms>();
let queueTimer: ReturnType<typeof setTimeout> | null = null;

function armQueue(at: Date) {
  if (queueTimer) return;
  const t = setTimeout(() => { queueTimer = null; void drainQueue(); }, Math.max(0, at.getTime() - clock()));
  (t as any).unref?.();
  queueTimer = t;
}

/** Sends everything queued (in order, at the bulk rate) once the quiet hours are over. */
export async function drainQueue(): Promise<number> {
  const resume = quietUntil();
  if (resume) {
    if (queued.size) armQueue(resume);
    return 0;
  }
  let n = 0;
  const gap = 1000 / winnerSmsConfig().rate_per_sec;
  for (const item of [...queued.values()]) {
    queued.delete(item.key);
    try {
      const r = await item.run();
      n++;
      console.log(`[winner SMS] queued ${item.kind.toLowerCase()} send ${item.key}: ${r.outcome}`);
    } catch (err: any) {
      console.error('[winner SMS] queued send error:', err?.message);
    }
    if (queued.size) await sleep(gap);
  }
  return n;
}

function enqueue(item: Omit<QueuedSms, 'scheduled_for'>, at: Date): string {
  const existing = queued.get(item.key);
  if (existing) return existing.scheduled_for;
  const scheduled_for = at.toISOString();
  queued.set(item.key, { ...item, scheduled_for });
  armQueue(at);
  return scheduled_for;
}

/** Winner id -> ISO time its SMS is scheduled for (queued single sends + pending winners of a waiting job). */
export function scheduledSmsWinners(): Map<number, string> {
  const out = new Map<number, string>();
  for (const q of queued.values()) if (q.kind === 'WINNER' && q.winner_id) out.set(q.winner_id, q.scheduled_for);
  for (const j of jobs.values()) {
    if (j.status !== 'SCHEDULED') continue;
    for (const id of jobPending.get(j.id) || []) if (!out.has(id)) out.set(id, j.scheduled_for);
  }
  return out;
}

// ─── status per winner ───────────────────────────────────────────────────────────────────────────

export interface WinnerSmsStatus {
  state: WinnerSmsState;
  sent_at: string;
  error: string;
  attempts: number;
  scheduled_for?: string;
}

const SEP = '\u001f';
/** SMS state of each winner id: Sent (ever sent, last time), else Scheduled (queued), else the last attempt (Sending / Failed). */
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
  const scheduled = scheduledSmsWinners();
  for (const id of ids) {
    const at = scheduled.get(id);
    if (!at) continue;
    const cur = out.get(id);
    if (cur?.state === 'SENT' || cur?.state === 'SENDING') continue;
    out.set(id, { state: 'SCHEDULED', sent_at: '', error: '', attempts: cur?.attempts || 0, scheduled_for: at });
  }
  return out;
}

// ─── one send ────────────────────────────────────────────────────────────────────────────────────

export type SendOutcome = 'SENT' | 'FAILED' | 'ALREADY_SENT' | 'IN_PROGRESS' | 'DISABLED' | 'UNAVAILABLE' | 'SCHEDULED' | 'QUIET';
export interface SendResult {
  outcome: SendOutcome;
  log_id?: number;
  sent_at?: string;
  error?: string;
  message?: string;
  parts?: number;
  /** SCHEDULED / QUIET: when it goes out (9 AM IST) */
  scheduled_for?: string;
  message_id?: string;
  /** FAILED without trying the gateway: the message has a blocking problem or the winner is not eligible */
  refused?: boolean;
}

const STALE_LOCK_MINUTES = 2;

export const NOT_ELIGIBLE = 'Not a declared winner any more (reverted, or the draw batch is not COMPLETED): no SMS';

/** The winner as it is now (declared, COMPLETED batch, not reverted), or null. Replaceable in tests. */
type Eligibility = (pool: any, winnerId: number) => Promise<any | null>;
let eligibility: Eligibility = (pool, id) => getAdminWinner(pool, id);
/** Tests only: replace the "is this still a declared winner" lookup (null restores the DB query). */
export function setWinnerSmsEligibility(fn: Eligibility | null) {
  eligibility = fn || ((pool, id) => getAdminWinner(pool, id));
}

async function alreadySent(pool: any, winnerId: number, exceptId = 0) {
  const [[prev]]: any = await pool.query(
    `SELECT id, sent_at FROM winner_sms_log WHERE winner_id = ? AND kind = 'WINNER' AND status = 'SENT' AND id <> ? ORDER BY id DESC LIMIT 1`,
    [winnerId, exceptId]
  );
  return prev ? { sent_at: prev.sent_at ? new Date(prev.sent_at).toISOString() : '' } : null;
}

/**
 * Sends the winner SMS to one winner (a row from getAdminWinner / prize winners: FULL mobile).
 * `resend` must be true to send again to a winner who already received it.
 * `beforeSend` runs right before the gateway call (bulk rate limit).
 * In quiet hours (9 PM - 9 AM IST) nothing is sent: `quiet: 'queue'` (default) queues it for 9 AM
 * (outcome SCHEDULED); `quiet: 'refuse'` returns QUIET (the bulk job waits itself).
 */
export async function sendWinnerSms(
  pool: any,
  w: any,
  opts: { adminId?: number | null; resend?: boolean; jobId?: string | null; beforeSend?: () => Promise<void>; quiet?: 'queue' | 'refuse' } = {}
): Promise<SendResult> {
  const cfg = winnerSmsConfig();
  if (!cfg.enabled) return { outcome: 'DISABLED', error: cfg.reason };
  if (!(await smsLogReady(pool))) return { outcome: 'UNAVAILABLE', error: 'winner_sms_log table is missing' };
  const winnerId = Number(w?.id);
  // read the winner again right before sending (a bulk job or a 9 AM queue may run long after the
  // list was loaded): a winner reverted meanwhile, or whose batch is not COMPLETED, is never sent
  const now = winnerId > 0 ? await eligibility(pool, winnerId) : null;
  if (!now) return { outcome: 'FAILED', refused: true, error: NOT_ELIGIBLE };
  w = { ...w, ...now };
  const { message, parts, problems } = winnerSmsMessage(w, cfg);
  const mobile = normalizeIndianMobile(w?.customer_mobile);
  const base = [w?.customer_id ?? null, w?.prize_id ?? null, cfg.template_id, message, opts.jobId || null, opts.adminId ?? null];

  const refusal = short(winnerSmsRefusal(problems));
  if (refusal) {
    const [r]: any = await pool.query(
      `INSERT INTO winner_sms_log (kind, winner_id, customer_id, prize_id, mobile, template_id, message, job_id, admin_id, status, provider_response)
       VALUES ('WINNER', ?, ?, ?, ?, ?, ?, ?, ?, 'FAILED', ?)`,
      [winnerId, base[0], base[1], mobile || short(w?.customer_mobile, 20), ...base.slice(2), refusal]
    );
    return { outcome: 'FAILED', refused: true, log_id: Number(r.insertId), error: refusal, message, parts };
  }

  const resume = quietUntil();
  if (resume) {
    if (opts.quiet === 'refuse') return { outcome: 'QUIET', scheduled_for: resume.toISOString(), message, parts };
    if (!opts.resend) {
      const prev = await alreadySent(pool, winnerId);
      if (prev) return { outcome: 'ALREADY_SENT', sent_at: prev.sent_at, message, parts };
    }
    const at = enqueue(
      {
        key: `winner:${winnerId}`,
        kind: 'WINNER',
        winner_id: winnerId,
        run: () => sendWinnerSms(pool, w, { ...opts, beforeSend: undefined, quiet: 'queue' }),
      },
      resume
    );
    return { outcome: 'SCHEDULED', scheduled_for: at, message, parts };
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
    if (err?.code === 'ER_DUP_ENTRY' || err?.errno === 1062) return { outcome: 'IN_PROGRESS', message, parts };
    throw err;
  }

  // with the lock held: never send twice by accident
  if (!opts.resend) {
    const prev = await alreadySent(pool, winnerId, logId);
    if (prev) {
      await pool.query('DELETE FROM winner_sms_log WHERE id = ? AND status = ?', [logId, 'SENDING']);
      return { outcome: 'ALREADY_SENT', sent_at: prev.sent_at, message, parts };
    }
  }

  let res: SmsSendResult;
  try {
    if (opts.beforeSend) await opts.beforeSend();
    res = await provider(gatewayParams(cfg, mobile, message));
  } catch (err: any) {
    res = { success: false, error: String(err?.message || 'Gateway error') };
  }
  await recordResult(pool, logId, res);
  if (!res.success) return { outcome: 'FAILED', log_id: logId, error: short(res.error || 'Failed', 200), message, parts };
  const [[row]]: any = await pool.query('SELECT sent_at FROM winner_sms_log WHERE id = ?', [logId]);
  return {
    outcome: 'SENT',
    log_id: logId,
    sent_at: row?.sent_at ? new Date(row.sent_at).toISOString() : new Date().toISOString(),
    message,
    parts,
    message_id: res.requestId || '',
  };
}

/**
 * "Send test SMS": the exact message of a real winner (the admin picks the winner) sent to ONE
 * number the admin types, to check delivery before the bulk send. Logged as TEST; the winner's own
 * status is unchanged. Same switches and checks as a real send.
 */
export async function sendTestSms(pool: any, w: any, rawMobile: unknown, adminId?: number | null): Promise<SendResult> {
  const cfg = winnerSmsConfig();
  if (!cfg.enabled) return { outcome: 'DISABLED', error: cfg.reason };
  if (!(await smsLogReady(pool))) return { outcome: 'UNAVAILABLE', error: 'winner_sms_log table is missing' };
  const mobile = normalizeIndianMobile(rawMobile);
  if (!mobile) return { outcome: 'FAILED', error: 'Invalid mobile number' };
  const { message, parts, problems } = winnerSmsMessage(w, cfg);
  const refusal = winnerSmsRefusal(problems);
  if (refusal) return { outcome: 'FAILED', refused: true, error: refusal, message, parts };
  const resume = quietUntil();
  if (resume) {
    const at = enqueue(
      { key: `test:${mobile}:${Number(w?.id) || 0}`, kind: 'TEST', winner_id: null, run: () => sendTestSms(pool, w, mobile, adminId) },
      resume
    );
    return { outcome: 'SCHEDULED', scheduled_for: at, message, parts };
  }
  const [r]: any = await pool.query(
    `INSERT INTO winner_sms_log (kind, winner_id, customer_id, prize_id, mobile, template_id, message, admin_id, status)
     VALUES ('TEST', NULL, NULL, ?, ?, ?, ?, ?, 'SENDING')`,
    [w?.prize_id ?? null, mobile, cfg.template_id, message, adminId ?? null]
  );
  const logId = Number(r.insertId);
  let res: SmsSendResult;
  try {
    res = await provider(gatewayParams(cfg, mobile, message));
  } catch (err: any) {
    res = { success: false, error: String(err?.message || 'Gateway error') };
  }
  await recordResult(pool, logId, res);
  return res.success
    ? { outcome: 'SENT', log_id: logId, message, parts, message_id: res.requestId || '' }
    : { outcome: 'FAILED', log_id: logId, error: short(res.error || 'Failed', 200), message, parts };
}

// ─── bulk job ────────────────────────────────────────────────────────────────────────────────────

export interface SmsJob {
  id: string;
  prize_id: number;
  /** SCHEDULED: waiting for 9 AM IST (quiet hours), continues by itself */
  status: 'RUNNING' | 'SCHEDULED' | 'DONE' | 'STOPPED';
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
  scheduled_for: string;
  admin_id: number | null;
}

const jobs = new Map<string, SmsJob>();
/** winner ids a job has not reached yet */
const jobPending = new Map<string, number[]>();
const MAX_KEPT_JOBS = 50;
const isActive = (j: SmsJob) => j.status === 'RUNNING' || j.status === 'SCHEDULED';

export function getSmsJob(id: string): SmsJob | null {
  const j = jobs.get(String(id));
  return j ? { ...j, failed_winner_ids: [...j.failed_winner_ids] } : null;
}
/** The active job (if any), else the newest job of this prize: the tab re-attaches after a reload. */
export function latestSmsJob(prizeId?: number): SmsJob | null {
  const all = [...jobs.values()].reverse();
  const j = all.find(isActive) || (prizeId ? all.find((x) => x.prize_id === prizeId) : null);
  return j ? getSmsJob(j.id) : null;
}

/** Waits until `at` (or until the test clock says it is past). */
async function waitUntil(at: Date) {
  while (clock() < at.getTime()) await sleep(Math.min(1000, Math.max(50, at.getTime() - clock())));
}

/**
 * Starts a bulk send in the background and returns at once. `winners` are the target rows (full
 * mobiles). Not-yet-sent only unless includeSent; already-sent winners are counted as skipped.
 * In quiet hours the job is SCHEDULED and starts (or continues) at 9 AM IST.
 * Throws { code: 'JOB_RUNNING', job } when another job is running or scheduled.
 */
export function startSmsJob(
  pool: any,
  input: { prizeId: number; winners: any[]; includeSent: boolean; adminId?: number | null }
): SmsJob {
  const running = [...jobs.values()].find(isActive);
  if (running) throw Object.assign(new Error('Another SMS job is running'), { code: 'JOB_RUNNING', job: getSmsJob(running.id) });
  const cfg = winnerSmsConfig();
  const resume = quietUntil();
  const job: SmsJob = {
    id: `sms_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
    prize_id: input.prizeId,
    status: resume ? 'SCHEDULED' : 'RUNNING',
    stop_reason: '',
    include_sent: input.includeSent,
    total: input.winners.length,
    done: 0, sent: 0, failed: 0, skipped: 0,
    failed_winner_ids: [],
    started_at: new Date(clock()).toISOString(),
    finished_at: '',
    scheduled_for: resume ? resume.toISOString() : '',
    admin_id: input.adminId ?? null,
  };
  jobs.set(job.id, job);
  jobPending.set(job.id, input.winners.map((w) => Number(w.id)));
  while (jobs.size > MAX_KEPT_JOBS) {
    const k = jobs.keys().next().value as string;
    jobs.delete(k);
    jobPending.delete(k);
  }

  const gap = 1000 / cfg.rate_per_sec;
  let nextAt = 0;
  const gate = async () => {
    const wait = nextAt - Date.now();
    if (wait > 0) await sleep(wait);
    nextAt = Date.now() + gap;
  };

  (async () => {
    const pending = jobPending.get(job.id)!;
    for (const w of input.winners) {
      try {
        let r = await sendWinnerSms(pool, w, { adminId: job.admin_id, resend: input.includeSent, jobId: job.id, beforeSend: gate, quiet: 'refuse' });
        while (r.outcome === 'QUIET') {
          // quiet hours: wait for 9 AM IST, then carry on with the same winner
          job.status = 'SCHEDULED';
          job.scheduled_for = r.scheduled_for || '';
          await waitUntil(new Date(job.scheduled_for));
          job.status = 'RUNNING';
          job.scheduled_for = '';
          r = await sendWinnerSms(pool, w, { adminId: job.admin_id, resend: input.includeSent, jobId: job.id, beforeSend: gate, quiet: 'refuse' });
        }
        if (r.outcome === 'SENT') job.sent++;
        else if (r.outcome === 'ALREADY_SENT' || r.outcome === 'IN_PROGRESS') job.skipped++;
        else if (r.outcome === 'DISABLED' || r.outcome === 'UNAVAILABLE') {
          // switched off while running: stop, the rest is not attempted
          job.status = 'STOPPED';
          job.stop_reason = r.error || r.outcome;
          job.skipped += job.total - job.done;
          job.done = job.total;
          pending.length = 0;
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
      pending.shift();
      job.done++;
    }
    if (isActive(job)) job.status = 'DONE';
    job.scheduled_for = '';
    job.finished_at = new Date(clock()).toISOString();
    console.log(`[winner SMS] job ${job.id} prize=${job.prize_id} ${job.status}: sent ${job.sent}, failed ${job.failed}, skipped ${job.skipped} of ${job.total}`);
  })();
  return getSmsJob(job.id)!;
}

/** Tests only. */
export function _resetSmsJobsForTests() {
  jobs.clear();
  jobPending.clear();
  queued.clear();
  if (queueTimer) clearTimeout(queueTimer);
  queueTimer = null;
}
