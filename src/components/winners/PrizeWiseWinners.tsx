/**
 * Admin Winners page — "Prize-wise" tab (admin only).
 *  1. Prize list: KPI cards, filters (Diamond, level, prize-name search), one row per prize sorted by
 *     winners (Prize · Levels · Winners · Diamond split · SMS sent · "See winners →"); cards on phones.
 *  2. Selected prize: header card (total, per-Diamond, SMS sent / failed / not sent), actions
 *     (Send SMS to all · Export PDF · Export Excel · Back), the winners table with SMS status and a
 *     per-row "Send SMS"; a row opens the same drawer as the main Winners table.
 *  3. SMS: preview modal (exact message, recipients, test SMS), resend confirmation, bulk background
 *     job with progress (re-attached after a reload) and a summary with "Retry failed".
 * Sending is refused by the server unless enabled there; the buttons are disabled with the reason.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle, ArrowLeft, ArrowRight, CheckCircle2, Clock, Download, FileText, Gift, MessageSquare, RefreshCw, Search, Send,
  Smartphone, Trophy, Users, X, XCircle,
} from 'lucide-react';
import { levelLabel } from '../../utils/levelLabels';
import { checkWinnerSms, normalizeIndianMobile, winnerSmsContact } from '../../utils/winnerSms';
import {
  AdminWinnerRow, Avatar, LevelPill, PrizeIcon, WinnerDrawer, WinnersPager, hierarchyLine, hierarchyTitle, splitDateTime,
} from './AdminWinnersTable';

const API = '/api/admin/winners';
const LEVELS = ['BSM', 'ASM', 'RSM', 'ZSM'] as const;

interface DiamondCount { zsm_id: number; name: string; full_name: string; count: number }
export interface PrizeGroup {
  prize_id: number;
  prize_name: string;
  levels: string[];
  total: number;
  sms_sent: number;
  diamonds: DiamondCount[];
}
type SmsState = 'NOT_SENT' | 'SENDING' | 'SENT' | 'FAILED' | 'SCHEDULED';
export type PrizeWinnerRow = AdminWinnerRow & { diamond_short?: string; sms_status: SmsState; sms_sent_at: string; sms_error: string; sms_scheduled_for?: string; shop_contact?: string };
export interface SmsConfig {
  enabled: boolean; reason: '' | 'SWITCHED_OFF' | 'NOT_CONFIGURED'; missing?: string[]; problems?: string[]; template: string; template_name?: string; template_id: string; sender_id?: string;
  content_type?: string; collection_date: string; contact_number: string; rate_per_sec: number; quiet_now?: boolean; resumes_at?: string;
}
interface PrizeDetail {
  prize: { prize_id: number; prize_name: string };
  total: number;
  levels: string[];
  diamonds: DiamondCount[];
  sms: { sent: number; failed: number; not_sent: number; sending: number; scheduled?: number };
  winners: PrizeWinnerRow[];
  sms_config: SmsConfig;
}
export interface SmsJob {
  id: string; prize_id: number; status: 'RUNNING' | 'SCHEDULED' | 'DONE' | 'STOPPED'; stop_reason: string; scheduled_for?: string;
  total: number; done: number; sent: number; failed: number; skipped: number; failed_winner_ids: number[];
}
interface Filters { zsmId: string; drawLevel: string }

/** "07-12 15:42" in IST. */
export function smsSentLabel(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d);
  const v = (k: string) => p.find((x) => x.type === k)?.value || '';
  return `${v('day')}-${v('month')} ${v('hour')}:${v('minute')}`;
}

export const diamondSplitText = (d: DiamondCount[]) => d.map((x) => `${x.name} ${x.count}`).join(' · ');

function useAuthFetch(getToken: () => string) {
  return useCallback(
    (url: string, init: RequestInit = {}) => {
      const token = getToken();
      const headers: Record<string, string> = { ...(init.headers as any) };
      if (token) headers.Authorization = `Bearer ${token}`;
      if (init.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
      return fetch(url, { ...init, headers });
    },
    [getToken]
  );
}

function filterParams(f: Filters, extra: Record<string, string> = {}) {
  const p = new URLSearchParams(extra);
  if (f.zsmId) p.set('zsm_id', f.zsmId);
  if (f.drawLevel) p.set('draw_level', f.drawLevel);
  return p.toString();
}

async function download(res: Response, fallback: string) {
  if (!res.ok) {
    const d = await res.json().catch(() => null);
    throw new Error(d?.message || `HTTP ${res.status}`);
  }
  const blob = await res.blob();
  const name = (res.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/)?.[1] || fallback;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const card = 'bg-white rounded-xl border border-slate-200/80 shadow-[0_1px_2px_rgba(15,23,42,0.04),0_4px_16px_rgba(15,23,42,0.04)]';
const ctl = 'h-9 w-full px-3 text-sm bg-white border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20 focus:border-[#1557B0]';
const btnPrimary = 'h-9 inline-flex items-center justify-center gap-2 px-3.5 rounded-lg bg-[#1557B0] text-white text-sm font-semibold hover:bg-[#0f4591] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap';
const btnGhost = 'h-9 inline-flex items-center justify-center gap-2 px-3 rounded-lg border border-slate-200 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap';

function Kpi(props: { label: string; value: React.ReactNode; icon: React.ElementType; tint: string; testId: string }) {
  const Icon = props.icon;
  return (
    <div className={`${card} p-3 sm:p-4 min-w-0`} data-testid={props.testId}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-slate-500 truncate">{props.label}</span>
        <span className={`w-7 h-7 sm:w-8 sm:h-8 rounded-lg inline-flex items-center justify-center shrink-0 ${props.tint}`}><Icon className="w-4 h-4" /></span>
      </div>
      <div className="mt-1.5 sm:mt-2 text-xl sm:text-2xl font-bold text-slate-900 tabular-nums">{props.value}</div>
    </div>
  );
}

/** SMS status badge; `stacked` puts the sent time on a second line (narrow table column). */
export function SmsBadge(props: { status: SmsState; sentAt?: string; error?: string; stacked?: boolean }) {
  const { t } = useTranslation();
  const s = props.status;
  const cls =
    s === 'SENT' ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : s === 'FAILED' ? 'bg-red-50 text-red-700 border-red-200'
        : s === 'SENDING' ? 'bg-blue-50 text-blue-700 border-blue-200'
          : s === 'SCHEDULED' ? 'bg-amber-50 text-amber-800 border-amber-200'
            : 'bg-slate-50 text-slate-600 border-slate-200';
  const when = s === 'SENT' ? smsSentLabel(props.sentAt || '') : '';
  const label =
    s === 'SENT' ? `${t('prizeWise.statusSent')} ${props.stacked ? '' : when}`.trim()
      : s === 'FAILED' ? t('prizeWise.statusFailed')
        : s === 'SENDING' ? t('prizeWise.statusSending')
          : s === 'SCHEDULED' ? t('prizeWise.statusScheduled')
            : t('prizeWise.statusNotSent');
  const Icon = s === 'SENT' ? CheckCircle2 : s === 'FAILED' ? XCircle : s === 'SENDING' ? RefreshCw : s === 'SCHEDULED' ? Clock : MessageSquare;
  const badge = (
    <span
      className={`inline-flex items-center gap-1 max-w-full px-2 py-0.5 rounded-full border text-[11px] font-semibold leading-4 whitespace-nowrap ${cls}`}
      title={s === 'FAILED' && props.error ? props.error : `${label}${props.stacked && when ? ` ${when}` : ''}`}
      data-testid="sms-badge"
      data-status={s}
    >
      <Icon className={`w-3 h-3 shrink-0 ${s === 'SENDING' ? 'animate-spin' : ''}`} />
      <span className="truncate tabular-nums">{label}</span>
    </span>
  );
  if (!props.stacked) return badge;
  return (
    <div className="min-w-0">
      {badge}
      {when && <span className="block truncate text-[11px] text-slate-500 tabular-nums mt-1 pl-1" data-testid="sms-sent-at">{when}</span>}
    </div>
  );
}

// ─── 1. prize list ───────────────────────────────────────────────────────────────────────────────

export default function PrizeWiseWinners(props: { getToken: () => string }) {
  const { t } = useTranslation();
  const authFetch = useAuthFetch(props.getToken);
  const [filters, setFilters] = useState<Filters>({ zsmId: '', drawLevel: '' });
  const [query, setQuery] = useState('');
  const [prizes, setPrizes] = useState<PrizeGroup[] | null>(null);
  const [smsOn, setSmsOn] = useState<{ enabled: boolean; reason: string }>({ enabled: false, reason: 'SWITCHED_OFF' });
  const [zsms, setZsms] = useState<{ id: number; name: string }[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<number | null>(null);
  const reqId = useRef(0);

  useEffect(() => {
    authFetch(`${API}/options`).then((r) => r.json()).then((d) => { if (d?.success) setZsms(d.zsms || []); }).catch(() => {});
  }, [authFetch]);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    setLoading(true);
    setError('');
    try {
      const res = await authFetch(`${API}/prizes?${filterParams(filters)}`);
      const d = await res.json().catch(() => null);
      if (id !== reqId.current) return;
      if (!res.ok || !d?.success) throw new Error(d?.message || `HTTP ${res.status}`);
      setPrizes(d.prizes || []);
      setSmsOn(d.sms || { enabled: false, reason: 'SWITCHED_OFF' });
    } catch (e: any) {
      if (id === reqId.current) { setError(e?.message || t('winnersExplorer.loadError')); setPrizes([]); }
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, [authFetch, filters, t]);

  useEffect(() => { if (selected === null) load(); }, [load, selected]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (prizes || []).filter((p) => !q || p.prize_name.toLowerCase().includes(q));
  }, [prizes, query]);
  const totals = useMemo(() => shown.reduce((a, p) => ({ winners: a.winners + p.total, sent: a.sent + p.sms_sent }), { winners: 0, sent: 0 }), [shown]);

  if (selected !== null) {
    return <PrizeDetailView prizeId={selected} filters={filters} getToken={props.getToken} onBack={() => setSelected(null)} />;
  }

  const fmt = (n: number) => (prizes === null ? '…' : n.toLocaleString('en-IN'));
  return (
    <div className="space-y-4" data-testid="prize-wise">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Kpi testId="prize-kpi-prizes" label={t('prizeWise.kpiPrizes')} value={fmt(shown.length)} icon={Gift} tint="bg-amber-50 text-[#C79A3B]" />
        <Kpi testId="prize-kpi-winners" label={t('prizeWise.kpiWinners')} value={fmt(totals.winners)} icon={Trophy} tint="bg-blue-50 text-blue-600" />
        <Kpi testId="prize-kpi-sent" label={t('prizeWise.kpiSmsSent')} value={fmt(totals.sent)} icon={CheckCircle2} tint="bg-emerald-50 text-emerald-600" />
        <Kpi testId="prize-kpi-pending" label={t('prizeWise.kpiSmsPending')} value={fmt(totals.winners - totals.sent)} icon={MessageSquare} tint="bg-slate-100 text-slate-600" />
      </div>

      <div className={`${card} overflow-hidden`}>
        <div className="p-3 sm:p-4 border-b border-slate-100 grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_200px_180px] gap-2" data-testid="prize-filter-bar">
          <label className="relative min-w-0">
            <span className="sr-only">{t('prizeWise.searchPrize')}</span>
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('prizeWise.searchPrize')} className={`${ctl} pl-9`} data-testid="prize-search" />
          </label>
          <select aria-label={levelLabel('ZSM')} className={ctl} value={filters.zsmId} onChange={(e) => setFilters((f) => ({ ...f, zsmId: e.target.value }))} data-testid="prize-filter-diamond">
            <option value="">{levelLabel('ZSM')}: {t('winnersExplorer.allDiamonds')}</option>
            {zsms.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
          </select>
          <select aria-label={t('winnersExplorer.drawLevel')} className={ctl} value={filters.drawLevel} onChange={(e) => setFilters((f) => ({ ...f, drawLevel: e.target.value }))} data-testid="prize-filter-level">
            <option value="">{t('winnersExplorer.allLevels')}</option>
            {LEVELS.map((l) => <option key={l} value={l}>{levelLabel(l)}</option>)}
          </select>
        </div>

        {error && (
          <div className="m-4 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm flex items-center justify-between gap-3">
            <span>{error}</span>
            <button type="button" onClick={load} className="text-xs font-bold underline cursor-pointer">{t('winnersExplorer.retry')}</button>
          </div>
        )}
        {loading && prizes === null ? (
          <div className="py-14 flex items-center justify-center gap-2 text-slate-500 text-sm"><RefreshCw className="w-5 h-5 animate-spin text-[#1557B0]" /> {t('retailerSearch.loading')}</div>
        ) : shown.length === 0 ? (
          <div className="py-14 text-center text-slate-500"><Gift className="w-8 h-8 mx-auto text-slate-300 mb-3" /><p className="font-semibold">{t('prizeWise.noPrizes')}</p></div>
        ) : (
          <div className={loading ? 'opacity-60 transition-opacity' : 'transition-opacity'}>
            <PrizeTable prizes={shown} onOpen={setSelected} />
          </div>
        )}
      </div>
      {!smsOn.enabled && (
        <p className="text-xs text-slate-500 flex items-center gap-1.5" data-testid="sms-off-note">
          <AlertTriangle className="w-3.5 h-3.5 text-amber-500" /> {smsOn.reason === 'NOT_CONFIGURED' ? t('prizeWise.smsNotConfigured') : t('prizeWise.smsOff')}
        </p>
      )}
    </div>
  );
}

function SentMeter(props: { sent: number; total: number }) {
  const pct = props.total ? Math.round((props.sent / props.total) * 100) : 0;
  return (
    <div className="min-w-0" data-testid="prize-sms-sent">
      <span className="text-sm font-semibold text-slate-800 tabular-nums">{props.sent} / {props.total}</span>
      <div className="mt-1 h-1.5 rounded-full bg-slate-100 overflow-hidden" aria-hidden="true">
        <div className={`h-full rounded-full ${pct === 100 ? 'bg-emerald-500' : 'bg-[#1557B0]'}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function PrizeTable(props: { prizes: PrizeGroup[]; onOpen: (id: number) => void }) {
  const { t } = useTranslation();
  const th = 'sticky top-0 z-10 bg-slate-50/95 backdrop-blur px-4 h-10 text-left text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500 border-b border-slate-200';
  const td = 'px-4 py-3 align-middle border-b border-slate-100';
  return (
    <>
      <div className="hidden lg:block overflow-y-auto overflow-x-hidden max-h-[70vh]">
        <table className="w-full table-fixed border-separate border-spacing-0 text-sm text-slate-800" data-testid="prize-table">
          <colgroup>
            <col style={{ width: '27%' }} /><col style={{ width: '15%' }} /><col style={{ width: '9%' }} />
            <col style={{ width: '22%' }} /><col style={{ width: '12%' }} /><col style={{ width: '15%' }} />
          </colgroup>
          <thead>
            <tr>
              <th className={th}>{t('prizeWise.colPrize')}</th>
              <th className={th}>{t('prizeWise.colLevels')}</th>
              <th className={`${th} text-right`}>{t('prizeWise.colWinners')}</th>
              <th className={th}>{t('prizeWise.colDiamonds')}</th>
              <th className={th}>{t('prizeWise.colSmsSent')}</th>
              <th className={`${th} text-right`}><span className="sr-only">{t('prizeWise.colAction')}</span></th>
            </tr>
          </thead>
          <tbody>
            {props.prizes.map((p, i) => {
              const bg = `${i % 2 ? 'bg-slate-50/60' : 'bg-white'} group-hover:bg-blue-50/70`;
              const split = diamondSplitText(p.diamonds);
              return (
                <tr key={p.prize_id} className="group cursor-pointer" onClick={() => props.onOpen(p.prize_id)} data-testid="prize-row" data-prize-id={p.prize_id}>
                  <td className={`${td} ${bg}`}>
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="w-9 h-9 rounded-lg bg-amber-50 text-[#C79A3B] inline-flex items-center justify-center shrink-0"><PrizeIcon name={p.prize_name} level={p.levels[p.levels.length - 1] || ''} /></span>
                      <span className="truncate font-semibold text-slate-900" title={p.prize_name} data-testid="prize-name">{p.prize_name}</span>
                    </div>
                  </td>
                  <td className={`${td} ${bg}`}><div className="flex flex-wrap gap-1">{p.levels.map((l) => <LevelPill key={l} level={l} />)}</div></td>
                  <td className={`${td} ${bg} text-right font-bold text-slate-900 tabular-nums`} data-testid="prize-count">{p.total.toLocaleString('en-IN')}</td>
                  <td className={`${td} ${bg}`}><span className="block truncate text-[13px] text-slate-700 tabular-nums" title={p.diamonds.map((d) => `${d.name}${d.full_name ? ` — ${d.full_name}` : ''}: ${d.count}`).join('\n')} data-testid="prize-diamonds">{split || '—'}</span></td>
                  <td className={`${td} ${bg}`}><SentMeter sent={p.sms_sent} total={p.total} /></td>
                  <td className={`${td} ${bg} text-right`}>
                    <button type="button" onClick={(e) => { e.stopPropagation(); props.onOpen(p.prize_id); }} className="inline-flex items-center gap-1 text-sm font-semibold text-[#1557B0] hover:underline cursor-pointer whitespace-nowrap" data-testid="prize-see-winners">
                      {t('prizeWise.seeWinners')} <ArrowRight className="w-4 h-4" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <ul className="lg:hidden divide-y divide-slate-100" data-testid="prize-cards">
        {props.prizes.map((p) => (
          <li key={p.prize_id}>
            <button type="button" onClick={() => props.onOpen(p.prize_id)} className="w-full text-left p-4 hover:bg-slate-50 cursor-pointer" data-testid="prize-card">
              <div className="flex items-start gap-3">
                <span className="w-9 h-9 rounded-lg bg-amber-50 text-[#C79A3B] inline-flex items-center justify-center shrink-0"><PrizeIcon name={p.prize_name} level={p.levels[p.levels.length - 1] || ''} /></span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold text-slate-900 leading-5 break-words min-w-0">{p.prize_name}</span>
                    <span className="text-lg font-bold text-slate-900 tabular-nums leading-5">{p.total}</span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap gap-1">{p.levels.map((l) => <LevelPill key={l} level={l} />)}</div>
                  <div className="mt-1.5 text-xs text-slate-600 break-words">{diamondSplitText(p.diamonds) || '—'}</div>
                  <div className="mt-2 grid grid-cols-[1fr_auto] items-end gap-3">
                    <SentMeter sent={p.sms_sent} total={p.total} />
                    <span className="inline-flex items-center gap-1 text-sm font-semibold text-[#1557B0]">{t('prizeWise.seeWinners')} <ArrowRight className="w-4 h-4" /></span>
                  </div>
                </div>
              </div>
            </button>
          </li>
        ))}
      </ul>
    </>
  );
}

// ─── 2. selected prize ───────────────────────────────────────────────────────────────────────────

export type ModalState = { kind: 'one'; winner: PrizeWinnerRow } | { kind: 'all' } | null;

function PrizeDetailView(props: { prizeId: number; filters: Filters; getToken: () => string; onBack: () => void }) {
  const { t } = useTranslation();
  const authFetch = useAuthFetch(props.getToken);
  const [data, setData] = useState<PrizeDetail | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [mask, setMask] = useState(false);
  const [exporting, setExporting] = useState<'' | 'pdf' | 'xlsx'>('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(25);
  const [modal, setModal] = useState<ModalState>(null);
  const [drawer, setDrawer] = useState<PrizeWinnerRow | null>(null);
  const [job, setJob] = useState<SmsJob | null>(null);

  const load = useCallback(async () => {
    setError('');
    try {
      const res = await authFetch(`${API}/prizes/${props.prizeId}?${filterParams(props.filters)}`);
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.success) throw new Error(d?.message || `HTTP ${res.status}`);
      setData(d);
    } catch (e: any) {
      setError(e?.message || t('winnersExplorer.loadError'));
    }
  }, [authFetch, props.prizeId, props.filters, t]);
  useEffect(() => { load(); }, [load]);

  // re-attach to a running bulk job (the page may have been closed while it ran)
  useEffect(() => {
    authFetch(`${API}/sms/jobs/latest?prize_id=${props.prizeId}`).then((r) => r.json()).then((d) => {
      if (d?.job && (d.job.status === 'RUNNING' || d.job.status === 'SCHEDULED') && d.job.prize_id === props.prizeId) setJob(d.job);
    }).catch(() => {});
  }, [authFetch, props.prizeId]);

  // follow the job until it ends, then refresh the badges
  useEffect(() => {
    if (!job || (job.status !== 'RUNNING' && job.status !== 'SCHEDULED')) return;
    const timer = setTimeout(async () => {
      try {
        const d = await (await authFetch(`${API}/sms/jobs/${job.id}`)).json();
        if (d?.job) {
          setJob(d.job);
          if (d.job.status !== 'RUNNING' && d.job.status !== 'SCHEDULED') load();
        }
      } catch { /* keep polling */ setJob((j) => (j ? { ...j } : j)); }
    }, job.status === 'SCHEDULED' ? 15000 : 1000);
    return () => clearTimeout(timer);
  }, [job, authFetch, load]);

  const cfg = data?.sms_config;
  const smsOffText = cfg && !cfg.enabled ? (cfg.reason === 'NOT_CONFIGURED' ? t('prizeWise.smsNotConfigured', { keys: (cfg.problems || []).join(' ') || (cfg.missing || []).join(', ') }) : t('prizeWise.smsOff')) : '';
  const jobRunning = job?.status === 'RUNNING' || job?.status === 'SCHEDULED';
  const winners = data?.winners || [];
  const totalPages = Math.max(1, Math.ceil(winners.length / pageSize));
  const pageRows = winners.slice((page - 1) * pageSize, page * pageSize);

  const exportAs = async (format: 'pdf' | 'xlsx') => {
    if (exporting) return;
    setExporting(format);
    try {
      const qs = filterParams(props.filters, { format, ...(mask ? { mask_mobiles: '1' } : {}) });
      await download(await authFetch(`${API}/prizes/${props.prizeId}/export?${qs}`), `winners.${format}`);
    } catch (e: any) {
      setNotice({ ok: false, text: e?.message || t('winnersExplorer.exportError') });
    } finally {
      setExporting('');
    }
  };

  const startJob = async (includeSent: boolean, winnerIds?: number[]) => {
    const res = await authFetch(`${API}/prizes/${props.prizeId}/sms-jobs`, {
      method: 'POST',
      body: JSON.stringify({ include_sent: includeSent, zsm_id: props.filters.zsmId || undefined, draw_level: props.filters.drawLevel || undefined, ...(winnerIds ? { winner_ids: winnerIds } : {}) }),
    });
    const d = await res.json().catch(() => null);
    if (d?.job) setJob(d.job);
    if (!res.ok || !d?.success) throw new Error(d?.code === 'JOB_RUNNING' ? t('prizeWise.jobRunning') : d?.message || `HTTP ${res.status}`);
  };

  const sendOne = async (w: PrizeWinnerRow, resend: boolean) => {
    const res = await authFetch(`${API}/${w.id}/sms`, { method: 'POST', body: JSON.stringify({ resend }) });
    const d = await res.json().catch(() => null);
    setData((cur) => cur && {
      ...cur,
      winners: cur.winners.map((x) => x.id === w.id
        ? { ...x, sms_status: d?.status === 'SENT' ? 'SENT' : d?.status === 'SCHEDULED' ? (x.sms_status === 'SENT' ? 'SENT' : 'SCHEDULED') : d?.status === 'FAILED' ? (x.sms_status === 'SENT' ? 'SENT' : 'FAILED') : x.sms_status, sms_sent_at: d?.sent_at || x.sms_sent_at, sms_error: d?.status === 'FAILED' ? d?.message || '' : x.sms_error, sms_scheduled_for: d?.scheduled_for || x.sms_scheduled_for }
        : x),
    });
    load();
    if (!res.ok || !d?.success) throw new Error(d?.message || `HTTP ${res.status}`);
    setNotice({ ok: true, text: d?.status === 'SCHEDULED' ? t('prizeWise.scheduledOk', { name: w.customer_name }) : t('prizeWise.sentOk', { name: w.customer_name }) });
  };

  if (error && !data) {
    return (
      <div className="space-y-4">
        <button type="button" onClick={props.onBack} className={btnGhost}><ArrowLeft className="w-4 h-4" /> {t('prizeWise.back')}</button>
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm flex items-center justify-between gap-3">
          <span>{error}</span><button type="button" onClick={load} className="text-xs font-bold underline cursor-pointer">{t('winnersExplorer.retry')}</button>
        </div>
      </div>
    );
  }
  if (!data) {
    return <div className="py-14 flex items-center justify-center gap-2 text-slate-500 text-sm"><RefreshCw className="w-5 h-5 animate-spin text-[#1557B0]" /> {t('retailerSearch.loading')}</div>;
  }

  const smsDisabled = !cfg?.enabled || jobRunning;
  const smsTitle = smsOffText || (jobRunning ? t('prizeWise.jobRunning') : undefined);
  return (
    <div className="space-y-4" data-testid="prize-detail">
      {/* header card + actions */}
      <div className={`${card} p-4 sm:p-5`}>
        <div className="flex flex-col xl:flex-row xl:items-start justify-between gap-4">
          <div className="flex items-start gap-3 sm:gap-4 min-w-0">
            <span className="w-12 h-12 rounded-xl bg-amber-50 text-[#C79A3B] inline-flex items-center justify-center shrink-0"><PrizeIcon name={data.prize.prize_name} level={data.levels[0] || ''} className="w-6 h-6" /></span>
            <div className="min-w-0">
              <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-slate-900 break-words" data-testid="prize-detail-name">{data.prize.prize_name}</h2>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-slate-600">
                <span className="inline-flex items-center gap-1.5 font-semibold text-slate-900" data-testid="prize-detail-total"><Users className="w-4 h-4 text-slate-400" />{t('prizeWise.winnersCount', { count: data.total })}</span>
                {data.levels.map((l) => <LevelPill key={l} level={l} />)}
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5" data-testid="prize-detail-diamonds">
                {data.diamonds.map((d) => (
                  <span key={d.zsm_id} title={d.full_name || d.name} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-[11px] font-semibold text-amber-800 tabular-nums">{d.name} {d.count}</span>
                ))}
              </div>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs font-medium" data-testid="prize-detail-sms">
                <span className="text-emerald-700 tabular-nums">● {data.sms.sent} {t('prizeWise.smsSent')}</span>
                <span className="text-red-600 tabular-nums">● {data.sms.failed} {t('prizeWise.smsFailed')}</span>
                <span className="text-slate-500 tabular-nums">● {data.sms.not_sent + data.sms.sending} {t('prizeWise.smsNotSent')}</span>
                {!!data.sms.scheduled && <span className="text-amber-700 tabular-nums" data-testid="prize-detail-scheduled">● {data.sms.scheduled} {t('prizeWise.statusScheduled')}</span>}
              </div>
            </div>
          </div>
          <div className="flex flex-col items-stretch sm:items-end gap-2 shrink-0">
            <div className="grid grid-cols-2 sm:flex sm:flex-wrap sm:justify-end gap-2">
              <span title={smsTitle} className="col-span-2 sm:col-span-1 inline-flex">
                <button type="button" className={`${btnPrimary} w-full`} disabled={smsDisabled || !data.total} onClick={() => setModal({ kind: 'all' })} data-testid="prize-send-all">
                  <Send className="w-4 h-4" /> {t('prizeWise.sendAll')}
                </button>
              </span>
              <button type="button" className={btnGhost} disabled={!!exporting || !data.total} onClick={() => exportAs('pdf')} data-testid="prize-export-pdf">
                {exporting === 'pdf' ? <RefreshCw className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />} {t('winnersExplorer.exportPdf')}
              </button>
              <button type="button" className={btnGhost} disabled={!!exporting || !data.total} onClick={() => exportAs('xlsx')} data-testid="prize-export-xlsx">
                {exporting === 'xlsx' ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />} {t('winnersExplorer.exportExcel')}
              </button>
              <button type="button" className={`${btnGhost} col-span-2 sm:col-span-1`} onClick={props.onBack} data-testid="prize-back">
                <ArrowLeft className="w-4 h-4" /> {t('prizeWise.back')}
              </button>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
              <input type="checkbox" checked={mask} onChange={(e) => setMask(e.target.checked)} className="w-3.5 h-3.5 accent-[#1557B0]" data-testid="prize-mask-mobiles" />
              {t('winnersExplorer.hideMobiles')}
            </label>
          </div>
        </div>
        {smsOffText && (
          <p className="mt-3 text-xs text-slate-500 flex items-center gap-1.5" data-testid="sms-off-note"><AlertTriangle className="w-3.5 h-3.5 text-amber-500" /> {smsOffText}</p>
        )}
      </div>

      {notice && (
        <div className={`px-4 py-2.5 rounded-lg text-sm flex items-center justify-between gap-3 border ${notice.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-red-50 border-red-200 text-red-700'}`} role="status" data-testid="prize-notice">
          <span className="min-w-0 break-words">{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} aria-label={t('prizeWise.dismiss')} className="cursor-pointer"><X className="w-4 h-4" /></button>
        </div>
      )}

      {job && <JobPanel job={job} onRetry={() => startJob(false, job.failed_winner_ids).catch((e) => setNotice({ ok: false, text: e.message }))} onDismiss={() => setJob(null)} canRetry={!!cfg?.enabled} />}

      <div className={`${card} overflow-hidden`}>
        {winners.length === 0 ? (
          <div className="py-14 text-center text-slate-500"><Trophy className="w-8 h-8 mx-auto text-slate-300 mb-3" /><p className="font-semibold">{t('prizeWise.noWinners')}</p></div>
        ) : (
          <PrizeWinnersTable rows={pageRows} smsDisabled={smsDisabled} smsTitle={smsTitle} onOpen={setDrawer} onSend={(w) => setModal({ kind: 'one', winner: w })} />
        )}
        <WinnersPager page={page} totalPages={totalPages} total={winners.length} pageSize={pageSize} onPage={setPage} onPageSize={(n) => { setPageSize(n); setPage(1); }} />
      </div>

      {drawer && <WinnerDrawer w={drawer} getToken={props.getToken} onClose={() => setDrawer(null)} />}
      {modal && cfg && (
        <SmsModal
          state={modal}
          cfg={cfg}
          winners={winners}
          prizeName={data.prize.prize_name}
          authFetch={authFetch}
          onClose={() => setModal(null)}
          onSendOne={async (w, resend) => { await sendOne(w, resend); setModal(null); }}
          onSendAll={async (includeSent) => { await startJob(includeSent); setModal(null); }}
        />
      )}
    </div>
  );
}

export function JobPanel(props: { job: SmsJob; canRetry: boolean; onRetry: () => void; onDismiss: () => void }) {
  const { t } = useTranslation();
  const j = props.job;
  const pct = j.total ? Math.round((j.done / j.total) * 100) : 100;
  const running = j.status === 'RUNNING' || j.status === 'SCHEDULED';
  return (
    <div className={`${card} p-4`} data-testid="sms-job" data-status={j.status} role="status" aria-live="polite">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-semibold text-slate-900 tabular-nums" data-testid="sms-job-text">
          {j.status === 'SCHEDULED' ? t('prizeWise.jobScheduled', { done: j.done, total: j.total })
            : running ? t('prizeWise.sending', { done: j.done, total: j.total })
            : j.status === 'STOPPED' ? t('prizeWise.jobStopped')
              : t('prizeWise.jobDone', { sent: j.sent, failed: j.failed, skipped: j.skipped })}
        </span>
        <div className="flex items-center gap-2">
          {!running && j.failed_winner_ids.length > 0 && (
            <button type="button" className={btnGhost} disabled={!props.canRetry} onClick={props.onRetry} data-testid="sms-job-retry">
              <RefreshCw className="w-4 h-4" /> {t('prizeWise.retryFailed', { count: j.failed_winner_ids.length })}
            </button>
          )}
          {!running && <button type="button" onClick={props.onDismiss} aria-label={t('prizeWise.dismiss')} className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"><X className="w-4 h-4" /></button>}
        </div>
      </div>
      <div className="mt-2 h-2 rounded-full bg-slate-100 overflow-hidden"><div className={`h-full rounded-full transition-all ${j.status === 'SCHEDULED' ? 'bg-amber-500' : running ? 'bg-[#1557B0]' : j.failed ? 'bg-amber-500' : 'bg-emerald-500'}`} style={{ width: `${pct}%` }} /></div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500 tabular-nums">
        <span className="text-emerald-700">✓ {j.sent} {t('prizeWise.smsSent')}</span>
        <span className="text-red-600">✕ {j.failed} {t('prizeWise.smsFailed')}</span>
        <span>↷ {j.skipped} {t('prizeWise.smsSkipped')}</span>
        {running && <span>{t('prizeWise.safeToClose')}</span>}
      </div>
    </div>
  );
}

export function PrizeWinnersTable(props: { rows: PrizeWinnerRow[]; smsDisabled: boolean; smsTitle?: string; onOpen: (w: PrizeWinnerRow) => void; onSend: (w: PrizeWinnerRow) => void }) {
  const { t } = useTranslation();
  const th = 'sticky top-0 z-10 bg-slate-50/95 backdrop-blur px-2.5 h-10 text-left text-[11px] leading-[1.15] font-semibold uppercase tracking-[0.04em] text-slate-500 border-b border-slate-200 overflow-hidden';
  const td = 'px-2.5 py-3 align-middle border-b border-slate-100';
  const sub = 'block truncate text-xs text-slate-500 mt-0.5';
  /** compact: icon only below 1536 px (table column), label from 2xl; cards always show the label. */
  const sendBtn = (w: PrizeWinnerRow, compact = false) => (
    <span title={props.smsTitle || (compact ? t('prizeWise.sendSms') : undefined)} className="inline-flex">
      <button
        type="button"
        aria-label={t('prizeWise.sendSms')}
        disabled={props.smsDisabled || w.sms_status === 'SENDING'}
        onClick={(e) => { e.stopPropagation(); props.onSend(w); }}
        className="h-8 inline-flex items-center gap-1.5 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-[#1557B0] hover:bg-blue-50 disabled:opacity-45 disabled:text-slate-500 disabled:hover:bg-white disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
        data-testid="winner-send-sms"
      >
        <Send className="w-3.5 h-3.5 shrink-0" /> <span className={compact ? 'hidden 2xl:inline' : ''}>{t('prizeWise.sendSms')}</span>
      </button>
    </span>
  );
  return (
    <div data-testid="prize-winners-table">
      <div className="hidden lg:block overflow-y-auto overflow-x-hidden max-h-[70vh]">
        <table className="w-full table-fixed border-separate border-spacing-0 text-sm text-slate-800">
          <colgroup>
            <col style={{ width: '18%' }} /><col style={{ width: '13%' }} /><col style={{ width: '9%' }} /><col style={{ width: '13.5%' }} />
            <col style={{ width: '13.5%' }} /><col style={{ width: '12%' }} /><col style={{ width: '11%' }} /><col className="w-14 2xl:w-32" />
          </colgroup>
          <thead>
            <tr>
              <th className={th}>{t('winnersExplorer.colWinner')}</th>
              <th className={th}>{t('winnersExplorer.colLoan')}</th>
              <th className={th}>{t('prizeWise.colLevel')}</th>
              <th className={th}>{t('winnersExplorer.colLocation')}</th>
              <th className={th}>{t('winnersExplorer.colHierarchy')}</th>
              <th className={th}>{t('winnersExplorer.colDate')}</th>
              <th className={th}>{t('prizeWise.colSms')}</th>
              <th className={th}><span className="sr-only">{t('prizeWise.colAction')}</span></th>
            </tr>
          </thead>
          <tbody>
            {props.rows.map((w, i) => {
              const bg = `${i % 2 ? 'bg-slate-50/60' : 'bg-white'} group-hover:bg-blue-50/70 group-focus-visible:bg-blue-50/70`;
              const [date, time] = splitDateTime(w.declared_at_ist);
              return (
                <tr
                  key={w.id}
                  className="group cursor-pointer outline-none"
                  tabIndex={0}
                  data-testid="prize-winner-row"
                  data-winner-id={w.id}
                  aria-label={`${t('winnersExplorer.openDetails')}: ${w.customer_name}`}
                  onClick={() => props.onOpen(w)}
                  onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); props.onOpen(w); } }}
                >
                  <td className={`${td} ${bg}`}>
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Avatar name={w.customer_name} />
                      <div className="min-w-0">
                        <span className="block truncate font-semibold text-slate-900" title={w.customer_name}>{w.customer_name}</span>
                        <span className={`${sub} tabular-nums`}>{w.customer_mobile}</span>
                      </div>
                    </div>
                  </td>
                  <td className={`${td} ${bg}`}>
                    <span className="block truncate font-mono text-[13px] font-semibold text-[#1557B0]" title={w.loan_number}>{w.loan_number || '—'}</span>
                    <span className={`${sub} font-mono text-[11px]`} title={w.coupon_code}>{w.coupon_code || '—'}</span>
                  </td>
                  <td className={`${td} ${bg}`}><LevelPill level={w.draw_level} /></td>
                  <td className={`${td} ${bg}`}>
                    <span className="block truncate text-slate-800" title={w.location_name}>{w.location_name || '—'}</span>
                    <span className={sub} title={w.shop_name}>{w.shop_name || '—'}</span>
                  </td>
                  <td className={`${td} ${bg}`} title={hierarchyTitle(w)}>
                    <span className="block truncate text-[13px] text-slate-800">{w.diamond_name || '—'}</span>
                    <span className={sub}>{hierarchyLine(w) || '—'}</span>
                  </td>
                  <td className={`${td} ${bg}`} title={w.declared_at_ist}>
                    <span className="block truncate text-slate-800 tabular-nums">{date}</span>
                    {time && <span className={`${sub} tabular-nums`}>{time}</span>}
                  </td>
                  <td className={`${td} ${bg}`}><SmsBadge stacked status={w.sms_status} sentAt={w.sms_sent_at} error={w.sms_error} /></td>
                  <td className={`${td} ${bg} text-right`}>{sendBtn(w, true)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <ul className="lg:hidden divide-y divide-slate-100" data-testid="prize-winner-cards">
        {props.rows.map((w) => (
          <li key={w.id} className="p-4">
            <div className="flex items-start gap-3">
              <Avatar name={w.customer_name} />
              <div className="min-w-0 flex-1">
                <button type="button" onClick={() => props.onOpen(w)} className="w-full text-left cursor-pointer" data-testid="prize-winner-card">
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold text-slate-900 leading-5 break-words min-w-0">{w.customer_name}</span>
                    <LevelPill level={w.draw_level} />
                  </div>
                  <div className="text-xs text-slate-500 tabular-nums mt-0.5">{w.customer_mobile}</div>
                  <div className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                    <span className="min-w-0 truncate font-mono font-semibold text-[#1557B0]">{w.loan_number || '—'}</span>
                    <span className="min-w-0 truncate font-mono text-slate-500 text-right">{w.coupon_code || '—'}</span>
                    <span className="min-w-0 truncate text-slate-700">{w.location_name || '—'}</span>
                    <span className="min-w-0 truncate text-slate-500 text-right">{w.shop_name || '—'}</span>
                  </div>
                </button>
                <div className="mt-2.5 flex items-center justify-between gap-2">
                  <SmsBadge status={w.sms_status} sentAt={w.sms_sent_at} error={w.sms_error} />
                  {sendBtn(w)}
                </div>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ─── 3. SMS modal ────────────────────────────────────────────────────────────────────────────────

export function SmsModal(props: {
  state: NonNullable<ModalState>;
  cfg: SmsConfig;
  winners: PrizeWinnerRow[];
  prizeName: string;
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onClose: () => void;
  onSendOne: (w: PrizeWinnerRow, resend: boolean) => Promise<void>;
  onSendAll: (includeSent: boolean) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [includeSent, setIncludeSent] = useState(false);
  const [confirmResend, setConfirmResend] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [testMobile, setTestMobile] = useState('');
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [testBusy, setTestBusy] = useState(false);

  const one = props.state.kind === 'one' ? props.state.winner : null;
  const alreadySent = props.winners.filter((w) => w.sms_status === 'SENT');
  const targets = one ? [one] : includeSent ? props.winners : props.winners.filter((w) => w.sms_status !== 'SENT');
  const first = targets[0] || one || props.winners[0];
  const settings = { collection_date: props.cfg.collection_date, contact_number: props.cfg.contact_number };
  // same function the server uses to build, check and send: the preview is the exact message
  const check = first ? checkWinnerSms(first, settings) : null;
  const message = check?.message || '';
  const parts = check?.parts || 0;
  const contact = first ? winnerSmsContact(first, props.cfg.contact_number) : { number: '', source: '' as const };
  const configProblems = props.cfg.problems || [];
  const contactStats = useMemo(() => {
    let fallback = 0;
    let none = 0;
    let blocked = 0;
    for (const w of targets) {
      const c = winnerSmsContact(w, props.cfg.contact_number);
      if (c.source === 'fallback') fallback++;
      else if (!c.source) none++;
      if (!checkWinnerSms(w, { collection_date: props.cfg.collection_date, contact_number: props.cfg.contact_number }).sendable) blocked++;
    }
    return { fallback, none, blocked };
  }, [targets, props.cfg.contact_number, props.cfg.collection_date]);
  const needsResendConfirm = !!one && one.sms_status === 'SENT';
  const canSend = targets.length > 0 && (!needsResendConfirm || confirmResend) && !busy;

  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && !busy) props.onClose(); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [busy, props]);

  const send = async () => {
    if (!canSend) return;
    setBusy(true);
    setErr('');
    try {
      if (one) await props.onSendOne(one, needsResendConfirm);
      else await props.onSendAll(includeSent);
    } catch (e: any) {
      setErr(t('prizeWise.sendFailed', { error: e?.message || '' }));
    } finally {
      setBusy(false);
    }
  };

  const sendTest = async () => {
    const m = normalizeIndianMobile(testMobile);
    if (!m) { setTestMsg({ ok: false, text: t('prizeWise.invalidMobile') }); return; }
    if (!first) return;
    setTestBusy(true);
    setTestMsg(null);
    try {
      const res = await props.authFetch(`${API}/sms/test`, { method: 'POST', body: JSON.stringify({ winner_id: first.id, mobile: m }) });
      const d = await res.json().catch(() => null);
      if (!res.ok || !d?.success) throw new Error(d?.message || `HTTP ${res.status}`);
      setTestMsg({ ok: true, text: d?.status === 'SCHEDULED' ? t('prizeWise.testScheduled', { mobile: m }) : t('prizeWise.testSent', { mobile: m }) });
    } catch (e: any) {
      setTestMsg({ ok: false, text: t('prizeWise.sendFailed', { error: e?.message || '' }) });
    } finally {
      setTestBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="sms-modal-title" data-testid="sms-modal">
      <div className="absolute inset-0 bg-slate-900/40" onClick={() => !busy && props.onClose()} />
      <div className="relative w-full sm:max-w-lg bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl max-h-[92vh] overflow-y-auto">
        <div className="flex items-start justify-between gap-3 px-5 pt-5">
          <div className="min-w-0">
            <h3 id="sms-modal-title" className="text-lg font-bold text-slate-900 break-words">
              {one ? t('prizeWise.modalTitleOne', { name: one.customer_name }) : t('prizeWise.modalTitleAll', { prize: props.prizeName })}
            </h3>
            <p className="text-xs text-slate-500 mt-0.5" data-testid="sms-template-line">{t('prizeWise.template', { id: props.cfg.template_id || '—' })}{props.cfg.template_name ? ` · ${props.cfg.template_name}` : ''} · {t('prizeWise.sender', { id: props.cfg.sender_id || '—' })}</p>
          </div>
          <button type="button" onClick={props.onClose} disabled={busy} aria-label={t('prizeWise.cancel')} className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 cursor-pointer"><X className="w-4 h-4" /></button>
        </div>

        <div className="px-5 py-4 space-y-4">
          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">{t('prizeWise.preview')}</span>
              {first && <span className="text-[11px] text-slate-400 truncate">{t('prizeWise.previewFor', { name: first.customer_name })}</span>}
            </div>
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-sm text-slate-800 whitespace-pre-wrap break-words" data-testid="sms-preview">{message}</div>
            <div className="mt-1 text-[11px] text-slate-400 text-right tabular-nums" data-testid="sms-parts" data-parts={parts}>
              {t('prizeWise.smsParts', { chars: message.length, count: parts })}
            </div>
          </div>

          {(() => {
            const items = [
              ...configProblems.map((m) => ({ blocking: true, message: m })),
              ...(check?.problems || []).filter((p) => !(configProblems.length && p.code === 'NO_COLLECTION_DATE')),
            ];
            return (
              <div className={`rounded-xl border px-3 py-2 text-xs ${items.some((p) => p.blocking) ? 'bg-red-50 border-red-200 text-red-800' : items.length ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-emerald-50 border-emerald-200 text-emerald-800'}`} data-testid="sms-problems" data-count={items.length}>
                {items.length ? (
                  <>
                    <p className="font-semibold mb-1 flex items-center gap-1.5"><AlertTriangle className="w-3.5 h-3.5" /> {t('prizeWise.problemsTitle')}</p>
                    <ul className="list-disc pl-5 space-y-0.5">
                      {items.map((p, i) => <li key={i} className={p.blocking ? 'font-semibold' : ''}>{p.message}</li>)}
                    </ul>
                  </>
                ) : t('prizeWise.noProblems')}
                {!one && contactStats.blocked > 0 && <p className="mt-1 font-semibold" data-testid="sms-blocked-count">{t('prizeWise.smsBlocked', { count: contactStats.blocked })}</p>}
              </div>
            );
          })()}

          <div className="rounded-xl border border-slate-200 px-3 py-2.5 text-sm" data-testid="sms-contact" data-source={contact.source || 'none'}>
            <div className="flex items-center justify-between gap-3">
              <span className="text-slate-600">{t('prizeWise.contactLabel')}</span>
              <span className={`font-semibold tabular-nums ${contact.number ? 'text-slate-900' : 'text-red-600'}`} data-testid="sms-contact-number">{contact.number || t('prizeWise.contactNone')}</span>
            </div>
            <p className="mt-0.5 text-xs text-slate-500 text-right truncate">
              {contact.source === 'shop' ? t('prizeWise.contactFromShop', { shop: first?.shop_name || '' })
                : contact.source === 'fallback' ? t('prizeWise.contactFallback')
                  : t('prizeWise.contactMissing')}
            </p>
            {!one && (contactStats.fallback > 0 || contactStats.none > 0) && (
              <p className="mt-1 text-xs text-amber-700" data-testid="sms-contact-stats">{t('prizeWise.contactStats', { fallback: contactStats.fallback, none: contactStats.none })}</p>
            )}
          </div>

          {props.cfg.quiet_now && (
            <p className="rounded-xl bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900 flex items-start gap-2" data-testid="sms-quiet-note">
              <Clock className="w-4 h-4 shrink-0" /> {t('prizeWise.quietHours')}
            </p>
          )}

          <div className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 px-3 py-2.5">
            <span className="text-sm text-slate-600 inline-flex items-center gap-2"><Users className="w-4 h-4 text-slate-400" /> {t('prizeWise.recipients')}</span>
            <span className="text-lg font-bold text-slate-900 tabular-nums" data-testid="sms-recipients">{targets.length}</span>
          </div>

          {!one && (
            <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer select-none">
              <input type="checkbox" checked={includeSent} onChange={(e) => setIncludeSent(e.target.checked)} className="w-4 h-4 accent-[#1557B0]" data-testid="sms-include-sent" />
              {t('prizeWise.includeSent', { count: alreadySent.length })}
            </label>
          )}
          {!one && targets.length === 0 && <p className="text-sm text-slate-500">{t('prizeWise.nothingToSend')}</p>}

          {needsResendConfirm && (
            <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-sm text-amber-900 space-y-2" data-testid="sms-resend-warning">
              <p className="flex items-start gap-2"><AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /> {t('prizeWise.alreadySent', { name: one!.customer_name, when: smsSentLabel(one!.sms_sent_at) })}</p>
              <label className="flex items-center gap-2 font-semibold cursor-pointer select-none">
                <input type="checkbox" checked={confirmResend} onChange={(e) => setConfirmResend(e.target.checked)} className="w-4 h-4 accent-amber-600" data-testid="sms-confirm-resend" />
                {t('prizeWise.confirmResend')}
              </label>
            </div>
          )}

          <details className="rounded-xl border border-slate-200 group" data-testid="sms-test">
            <summary className="px-3 py-2.5 text-sm font-semibold text-slate-700 cursor-pointer select-none inline-flex items-center gap-2 w-full"><Smartphone className="w-4 h-4 text-slate-400" /> {t('prizeWise.testSms')}</summary>
            <div className="px-3 pb-3 space-y-2">
              <p className="text-xs text-slate-500">{t('prizeWise.testHint')}</p>
              <div className="flex gap-2">
                <input type="tel" inputMode="numeric" value={testMobile} onChange={(e) => setTestMobile(e.target.value)} placeholder={t('prizeWise.testPlaceholder')} className={ctl} data-testid="sms-test-mobile" />
                <button type="button" className={btnGhost} disabled={testBusy || !testMobile.trim()} onClick={sendTest} data-testid="sms-test-send">
                  {testBusy ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} {t('prizeWise.testSend')}
                </button>
              </div>
              {testMsg && <p className={`text-xs ${testMsg.ok ? 'text-emerald-700' : 'text-red-600'}`} data-testid="sms-test-result">{testMsg.text}</p>}
            </div>
          </details>

          {err && <p className="text-sm text-red-600" data-testid="sms-modal-error">{err}</p>}
        </div>

        <div className="flex justify-end gap-2 px-5 py-4 border-t border-slate-100 bg-slate-50/60 sticky bottom-0">
          <button type="button" className={btnGhost} onClick={props.onClose} disabled={busy} data-testid="sms-cancel">{t('prizeWise.cancel')}</button>
          <button type="button" className={btnPrimary} onClick={send} disabled={!canSend} data-testid="sms-send">
            {busy ? <RefreshCw className="w-4 h-4 animate-spin" /> : props.cfg.quiet_now ? <Clock className="w-4 h-4" /> : <Send className="w-4 h-4" />} {props.cfg.quiet_now ? t('prizeWise.schedule') : t('prizeWise.send')}
          </button>
        </div>
      </div>
    </div>
  );
}

