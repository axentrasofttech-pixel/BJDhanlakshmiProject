/**
 * Admin Winners (/admin/winners, both tabs): a compact data table (≥1024 px) or cards (<1024 px), a
 * right-side detail drawer, and the pager. Display only: data, filters, paging and exports are the
 * caller's (AdminWinnersExplorer / WinnersByLocation).
 *  - Fixed layout, balanced column widths: no horizontal scroll at ≥1366 px; long text ellipsis + title.
 *  - Hierarchy in 2 lines: the Diamond, then Platinum › Gold › Silver (full breadcrumb on hover).
 *  - "Columns" menu shows / hides columns (kept in localStorage).
 *  - Clicking a row / card (or Enter) opens the drawer: copy / call, full hierarchy, batch, PDF export.
 */
import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Bike, Car, Check, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Columns3, Copy, Crown, Download, Gift,
  MapPin, Phone, RefreshCw, Store, X,
} from 'lucide-react';
import { levelLabel } from '../../utils/levelLabels';
import type { WinnerRow } from './WinnersExplorer';

export type AdminWinnerRow = WinnerRow & { silver_name?: string; gold_name?: string; platinum_name?: string; batch_id?: string };

/** Existing level badge colours (RetailerWinnersView). */
export const LEVEL_BADGE: Record<string, string> = {
  BSM: 'bg-blue-50 text-blue-700 border-blue-200',
  ASM: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  RSM: 'bg-purple-50 text-purple-700 border-purple-200',
  ZSM: 'bg-amber-50 text-amber-800 border-amber-200',
};
export const badgeCls = (level: string) => LEVEL_BADGE[String(level || '').toUpperCase()] || 'bg-gray-100 text-gray-700 border-gray-200';

type ColKey = 'loan' | 'assigned' | 'prize' | 'place' | 'hierarchy' | 'declared';
const COLS: ColKey[] = ['loan', 'assigned', 'prize', 'place', 'hierarchy', 'declared'];
/** Relative widths (%) of a full table; hidden columns give their share to the rest. */
const WIDTH: Record<'winner' | ColKey, number> = { winner: 19, loan: 12, assigned: 11, prize: 15, place: 14, hierarchy: 18, declared: 11 };
const STORAGE_KEY = 'dl_admin_winners_columns';

function loadHidden(): ColKey[] {
  try {
    const v = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    return Array.isArray(v) ? v.filter((k): k is ColKey => COLS.includes(k)) : [];
  } catch {
    return [];
  }
}
function saveHidden(hidden: ColKey[]) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(hidden)); } catch { /* storage unavailable */ }
}

/** "06 Dec 2026, 03:45 pm" -> ["06 Dec 2026", "03:45 pm"] */
export function splitDateTime(s: string): [string, string] {
  const v = String(s || '').trim();
  const m = v.match(/^(.*?)[,\s]+(\d{1,2}:\d{2}(?::\d{2})?\s*(?:[ap]\.?m\.?)?)$/i);
  return m ? [m[1], m[2]] : [v || '—', ''];
}

/** "Silver5 — Akshay Hanchate (current)" -> "Akshay Hanchate (current)": the person, for the compact line. */
export function personOf(s?: string | null): string {
  const v = String(s || '').trim();
  const i = v.indexOf(' — ');
  return i >= 0 ? v.slice(i + 3).trim() : v;
}

/** Line 2 of the Hierarchy column: "Platinum › Gold › Silver" person names. */
export function hierarchyLine(w: AdminWinnerRow): string {
  return [w.platinum_name, w.gold_name, w.silver_name].map(personOf).filter(Boolean).join(' › ');
}
/** Full breadcrumb for the tooltip: "Diamond — … › Platinum: … › Gold: … › Silver: …" */
export function hierarchyTitle(w: AdminWinnerRow): string {
  const parts = [w.diamond_name || ''];
  ([['RSM', w.platinum_name], ['ASM', w.gold_name], ['BSM', w.silver_name]] as const).forEach(([l, n]) => {
    if (n) parts.push(`${levelLabel(l)}: ${n}`);
  });
  return parts.filter(Boolean).join(' › ');
}

const AVATAR = ['bg-blue-100 text-blue-700', 'bg-emerald-100 text-emerald-700', 'bg-violet-100 text-violet-700', 'bg-amber-100 text-amber-800', 'bg-rose-100 text-rose-700', 'bg-cyan-100 text-cyan-700', 'bg-indigo-100 text-indigo-700', 'bg-teal-100 text-teal-700'];
export function initials(name: string): string {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return ((parts[0][0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}
const avatarCls = (name: string) => {
  let h = 0;
  for (const ch of String(name || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR[h % AVATAR.length];
};
export function Avatar(props: { name: string; size?: 'sm' | 'lg' }) {
  const big = props.size === 'lg';
  return (
    <span aria-hidden="true" className={`shrink-0 inline-flex items-center justify-center rounded-full font-bold ${avatarCls(props.name)} ${big ? 'w-14 h-14 text-lg' : 'w-9 h-9 text-[13px]'}`}>
      {initials(props.name)}
    </span>
  );
}

export function PrizeIcon(props: { name: string; level: string; className?: string }) {
  const n = String(props.name || '').toLowerCase();
  const cls = props.className || 'w-4 h-4';
  if (/thar|alto|car/.test(n)) return <Car className={cls} />;
  if (/activa|bike|scooter|splendor/.test(n)) return <Bike className={cls} />;
  if (String(props.level).toUpperCase() === 'ZSM') return <Crown className={cls} />;
  return <Gift className={cls} />;
}

export function LevelPill(props: { level: string }) {
  return (
    <span className={`inline-flex items-center px-2 py-px rounded-full border text-[11px] font-semibold leading-4 whitespace-nowrap ${badgeCls(props.level)}`}>
      {levelLabel(props.level)}
    </span>
  );
}

function ColumnsMenu(props: { hidden: ColKey[]; labels: Record<ColKey, string>; onChange: (h: ColKey[]) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  const toggle = (k: ColKey) =>
    props.onChange(props.hidden.includes(k) ? props.hidden.filter((x) => x !== k) : [...props.hidden, k]);
  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="menu"
        data-testid="winners-columns-button"
        className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-600 hover:bg-slate-50 hover:text-slate-900 cursor-pointer"
      >
        <Columns3 className="w-3.5 h-3.5" /> {t('winnersExplorer.columns')}
        {props.hidden.length > 0 && <span className="px-1.5 rounded-full bg-slate-100 text-slate-600 text-[10px] tabular-nums">{COLS.length - props.hidden.length}/{COLS.length}</span>}
      </button>
      {open && (
        <div role="menu" className="absolute right-0 z-40 mt-1 w-52 bg-white border border-slate-200 rounded-xl shadow-lg p-1">
          {COLS.map((k) => {
            const on = !props.hidden.includes(k);
            return (
              <button
                key={k}
                type="button"
                role="menuitemcheckbox"
                aria-checked={on}
                onClick={() => toggle(k)}
                className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-slate-700 hover:bg-slate-50 cursor-pointer text-left"
              >
                <span className={`w-4 h-4 rounded border flex items-center justify-center ${on ? 'bg-[#1557B0] border-[#1557B0] text-white' : 'border-slate-300'}`}>
                  {on && <Check className="w-3 h-3" />}
                </span>
                {props.labels[k]}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function AdminWinnersTable(props: {
  rows: AdminWinnerRow[];
  getToken: () => string;
  /** Shown left of the Columns menu (e.g. the result count). */
  toolbarLeft?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const [hidden, setHidden] = useState<ColKey[]>(loadHidden);
  const [open, setOpen] = useState<AdminWinnerRow | null>(null);
  const setHiddenAndSave = (h: ColKey[]) => { setHidden(h); saveHidden(h); };
  const show = (k: ColKey) => !hidden.includes(k);
  const labels: Record<ColKey, string> = {
    loan: t('winnersExplorer.colLoan'),
    assigned: t('winnersExplorer.colCouponAssigned'),
    prize: t('winnersExplorer.colPrize'),
    place: t('winnersExplorer.colLocation'),
    hierarchy: t('winnersExplorer.colHierarchy'),
    declared: t('winnersExplorer.colDate'),
  };
  const visible: ('winner' | ColKey)[] = ['winner', ...COLS.filter(show)];
  const sum = visible.reduce((a, k) => a + WIDTH[k], 0);
  const pct = (k: 'winner' | ColKey) => `${((WIDTH[k] / sum) * 100).toFixed(2)}%`;

  // narrow gutters + two-line headers: every column (Declared included) fits without sideways scroll from 1366 px
  const th = 'sticky top-0 z-10 bg-slate-50/95 backdrop-blur px-2.5 first:pl-4 last:pr-4 h-10 text-left text-[11px] leading-[1.15] font-semibold uppercase tracking-[0.04em] text-slate-500 border-b border-slate-200';
  const td = 'px-2.5 first:pl-4 last:pr-4 py-3 align-middle border-b border-slate-100';
  const sub = 'block truncate text-xs text-slate-500 mt-0.5';

  return (
    <div data-testid="admin-winners-table">
      {/* ≥1024 px: data table */}
      <div className="hidden lg:block">
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-100">
          <div className="min-w-0 text-xs text-slate-500">{props.toolbarLeft}</div>
          <ColumnsMenu hidden={hidden} labels={labels} onChange={setHiddenAndSave} />
        </div>
        <div className="overflow-y-auto overflow-x-hidden max-h-[70vh]" data-testid="winners-table-scroll">
          <table className="w-full table-fixed border-separate border-spacing-0 text-sm text-slate-800">
            <colgroup>
              {visible.map((k) => <col key={k} style={{ width: pct(k) }} />)}
            </colgroup>
            <thead>
              <tr>
                <th className={th}>{t('winnersExplorer.colWinner')}</th>
                {show('loan') && <th className={th}>{labels.loan}</th>}
                {show('assigned') && <th className={th}>{labels.assigned}</th>}
                {show('prize') && <th className={th}>{labels.prize}</th>}
                {show('place') && <th className={th}>{labels.place}</th>}
                {show('hierarchy') && <th className={th}>{labels.hierarchy}</th>}
                {show('declared') && <th className={`${th} text-right`}>{labels.declared}</th>}
              </tr>
            </thead>
            <tbody>
              {props.rows.map((w, i) => {
                const bg = `${i % 2 ? 'bg-slate-50/60' : 'bg-white'} group-hover:bg-blue-50/70 group-focus-visible:bg-blue-50/70`;
                const [date, time] = splitDateTime(w.declared_at_ist);
                const [aDate, aTime] = splitDateTime(w.coupon_assigned_ist || '');
                const hLine = hierarchyLine(w);
                return (
                  <tr
                    key={w.id}
                    className="group cursor-pointer outline-none"
                    data-testid="winner-row"
                    tabIndex={0}
                    aria-label={`${t('winnersExplorer.openDetails')}: ${w.customer_name}`}
                    onClick={() => setOpen(w)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(w); } }}
                  >
                    <td className={`${td} ${bg}`}>
                      <div className="flex items-center gap-3 min-w-0">
                        <Avatar name={w.customer_name} />
                        <div className="min-w-0">
                          <span className="block truncate font-semibold text-slate-900" title={w.customer_name}>{w.customer_name}</span>
                          <span className={`${sub} tabular-nums`}>{w.customer_mobile}</span>
                        </div>
                      </div>
                    </td>
                    {show('loan') && (
                      <td className={`${td} ${bg}`} data-testid="winner-loan">
                        <span className="block truncate font-mono text-[13px] font-semibold text-[#1557B0]" title={w.loan_number}>{w.loan_number || '—'}</span>
                        <span className={`${sub} font-mono text-[11px]`} title={w.coupon_code}>{w.coupon_code || '—'}</span>
                      </td>
                    )}
                    {show('assigned') && (
                      <td className={`${td} ${bg}`} title={w.coupon_assigned_ist || undefined} data-testid="winner-coupon-assigned">
                        <span className="block truncate text-slate-800 tabular-nums">{aDate}</span>
                        {aTime && <span className={`${sub} tabular-nums`}>{aTime}</span>}
                      </td>
                    )}
                    {show('prize') && (
                      <td className={`${td} ${bg}`}>
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="text-[#C79A3B] shrink-0"><PrizeIcon name={w.prize_name} level={w.draw_level} /></span>
                          <span className="truncate font-medium text-slate-900" title={w.prize_name}>{w.prize_name}</span>
                        </div>
                        <div className="mt-1"><LevelPill level={w.draw_level} /></div>
                      </td>
                    )}
                    {show('place') && (
                      <td className={`${td} ${bg}`}>
                        <span className="block truncate text-slate-800" title={w.location_name}>{w.location_name || '—'}</span>
                        <span className={sub} title={w.shop_name}>{w.shop_name || '—'}</span>
                      </td>
                    )}
                    {show('hierarchy') && (
                      <td className={`${td} ${bg}`} data-testid="winner-hierarchy" title={hierarchyTitle(w)}>
                        <span className="block truncate text-[13px] text-slate-800">{w.diamond_name || '—'}</span>
                        <span className={sub}>{hLine || '—'}</span>
                      </td>
                    )}
                    {show('declared') && (
                      <td className={`${td} ${bg} text-right`} title={w.declared_at_ist}>
                        <span className="block truncate text-slate-800 tabular-nums">{date}</span>
                        {time && <span className={`${sub} tabular-nums`}>{time}</span>}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* <1024 px: one card per winner */}
      <ul className="lg:hidden divide-y divide-slate-100" data-testid="winner-cards">
        {props.rows.map((w) => {
          const [date, time] = splitDateTime(w.declared_at_ist);
          return (
            <li key={w.id}>
              <button
                type="button"
                onClick={() => setOpen(w)}
                className="w-full text-left p-4 hover:bg-slate-50 cursor-pointer"
                data-testid="winner-card"
              >
                <div className="flex items-start gap-3">
                  <Avatar name={w.customer_name} />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-semibold text-slate-900 leading-5 break-words min-w-0">{w.customer_name}</span>
                      <LevelPill level={w.draw_level} />
                    </div>
                    <div className="text-xs text-slate-500 tabular-nums mt-0.5">{w.customer_mobile}</div>
                    <div className="mt-2 flex items-center gap-1.5 text-sm font-medium text-slate-900 min-w-0">
                      <span className="text-[#C79A3B] shrink-0"><PrizeIcon name={w.prize_name} level={w.draw_level} /></span>
                      <span className="truncate">{w.prize_name}</span>
                    </div>
                    <div className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
                      <span className="min-w-0 truncate font-mono font-semibold text-[#1557B0]">{w.loan_number || '—'}</span>
                      <span className="min-w-0 truncate font-mono text-slate-500 text-right">{w.coupon_code || '—'}</span>
                      <span className="min-w-0 truncate text-slate-700">{w.location_name || '—'}</span>
                      <span className="min-w-0 truncate text-slate-500 text-right tabular-nums">{date}{time ? `, ${time}` : ''}</span>
                      <span className="col-span-2 min-w-0 truncate text-slate-500">{t('winnersExplorer.colCouponAssigned')}: <span className="tabular-nums text-slate-700">{w.coupon_assigned_ist || '—'}</span></span>
                    </div>
                  </div>
                </div>
              </button>
            </li>
          );
        })}
      </ul>

      {open && <WinnerDrawer w={open} getToken={props.getToken} onClose={() => setOpen(null)} />}
    </div>
  );
}

function CopyButton(props: { value: string; label: string }) {
  const { t } = useTranslation();
  const [done, setDone] = useState(false);
  if (!props.value) return null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(props.value);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = props.value;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch { /* ignore */ }
      ta.remove();
    }
    setDone(true);
    setTimeout(() => setDone(false), 1400);
  };
  return (
    <button
      type="button"
      onClick={copy}
      title={`${t('winnersExplorer.copy')} ${props.label}`}
      aria-label={`${t('winnersExplorer.copy')} ${props.label}`}
      className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-slate-200 bg-white text-[11px] font-semibold text-slate-600 hover:bg-slate-50 cursor-pointer shrink-0"
    >
      {done ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
      {done ? t('winnersExplorer.copied') : t('winnersExplorer.copy')}
    </button>
  );
}

/** Right-side drawer with one winner's full details. */
export function WinnerDrawer(props: { w: AdminWinnerRow; getToken: () => string; onClose: () => void }) {
  const { t } = useTranslation();
  const { w } = props;
  const [exporting, setExporting] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [date, time] = splitDateTime(w.declared_at_ist);

  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    panelRef.current?.focus();
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') props.onClose(); };
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('keydown', esc); prev?.focus?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const exportPdf = async () => {
    if (exporting) return;
    setExporting(true);
    setErr(null);
    try {
      const token = props.getToken();
      const res = await fetch(`/api/admin/winners/${w.id}/pdf`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) {
        const d = await res.json().catch(() => null);
        throw new Error(d?.message || `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const name = (res.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/)?.[1] || `winner_${w.id}.pdf`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (e: any) {
      setErr(e?.message || t('winnersExplorer.exportError'));
    } finally {
      setExporting(false);
    }
  };

  const field = (label: string, value: React.ReactNode, extra?: React.ReactNode) => (
    <div className="py-3 flex items-start justify-between gap-3 border-b border-slate-100">
      <div className="min-w-0">
        <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">{label}</div>
        <div className="mt-0.5 text-sm text-slate-900 break-words">{value || '—'}</div>
      </div>
      {extra}
    </div>
  );
  const chain = [
    { level: 'BSM', name: w.silver_name },
    { level: 'ASM', name: w.gold_name },
    { level: 'RSM', name: w.platinum_name },
    { level: 'ZSM', name: w.diamond_name },
  ];

  return (
    <div className="fixed inset-0 z-[60]" role="dialog" aria-modal="true" aria-label={t('winnersExplorer.winnerDetails')} data-testid="winner-drawer">
      <div className="absolute inset-0 bg-slate-900/30 backdrop-blur-[1px]" onClick={props.onClose} data-testid="winner-drawer-backdrop" />
      <div
        ref={panelRef}
        tabIndex={-1}
        className="absolute right-0 top-0 h-full w-full sm:w-[440px] bg-white shadow-2xl flex flex-col outline-none animate-[dl-drawer-in_.22s_ease-out]"
      >
        <div className="flex items-center justify-between px-5 h-14 border-b border-slate-100 shrink-0">
          <span className="text-xs font-semibold uppercase tracking-[0.08em] text-slate-500">{t('winnersExplorer.winnerDetails')}</span>
          <button type="button" onClick={props.onClose} aria-label={t('winnersExplorer.close')} className="w-8 h-8 inline-flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 pb-5">
          <div className="pt-5 pb-4 flex items-center gap-4 border-b border-slate-100">
            <Avatar name={w.customer_name} size="lg" />
            <div className="min-w-0">
              <h2 className="text-xl font-bold text-slate-900 leading-tight break-words" data-testid="winner-drawer-name">{w.customer_name}</h2>
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                <a href={`tel:${String(w.customer_mobile || '').replace(/[^\d+]/g, '')}`} className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#1557B0] hover:underline tabular-nums" title={t('winnersExplorer.call')}>
                  <Phone className="w-3.5 h-3.5" /> {w.customer_mobile || '—'}
                </a>
                <CopyButton value={w.customer_mobile} label={t('winnersExplorer.colMobile')} />
              </div>
            </div>
          </div>

          {field(t('winnersExplorer.colLoan'), <span className="font-mono font-semibold">{w.loan_number}</span>, <CopyButton value={w.loan_number} label={t('winnersExplorer.colLoan')} />)}
          {field(t('winnersExplorer.colCoupon'), <span className="font-mono">{w.coupon_code}</span>, <CopyButton value={w.coupon_code} label={t('winnersExplorer.colCoupon')} />)}
          {field(t('winnersExplorer.colCouponAssigned'), <span className="tabular-nums">{w.coupon_assigned_ist || '—'}</span>)}
          {field(
            t('winnersExplorer.colPrize'),
            <span className="inline-flex items-center gap-2 flex-wrap">
              <span className="text-[#C79A3B]"><PrizeIcon name={w.prize_name} level={w.draw_level} /></span>
              <span className="font-semibold">{w.prize_name}</span>
              <LevelPill level={w.draw_level} />
            </span>
          )}
          {field(t('winnersExplorer.colLocation'), <span className="inline-flex items-center gap-1.5"><MapPin className="w-3.5 h-3.5 text-slate-400" />{w.location_name}</span>)}
          {field(t('winnersExplorer.colShop'), <span className="inline-flex items-start gap-1.5"><Store className="w-3.5 h-3.5 mt-0.5 text-slate-400 shrink-0" />{w.shop_name}</span>)}

          <div className="py-3 border-b border-slate-100">
            <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">{t('winnersExplorer.colHierarchy')}</div>
            <ol className="mt-2 relative" data-testid="winner-drawer-hierarchy">
              {chain.map((c, i) => (
                <li key={c.level} className="relative pl-6 pb-3 last:pb-0">
                  {i < chain.length - 1 && <span className="absolute left-[7px] top-4 bottom-0 w-px bg-slate-200" aria-hidden="true" />}
                  <span className={`absolute left-0 top-1 w-[15px] h-[15px] rounded-full border-2 ${LEVEL_BADGE[c.level]}`} aria-hidden="true" />
                  <div className="text-[11px] font-semibold text-slate-500">{levelLabel(c.level)}</div>
                  <div className="text-sm text-slate-900 break-words">{c.name || '—'}</div>
                </li>
              ))}
            </ol>
          </div>

          {field(t('winnersExplorer.batchId'), <span className="font-mono text-xs break-all">{w.batch_id}</span>, <CopyButton value={String(w.batch_id || '')} label={t('winnersExplorer.batchId')} />)}
          {field(t('winnersExplorer.colDate'), <span className="tabular-nums">{date}{time ? `, ${time}` : ''}</span>)}
          {err && <p className="mt-3 text-sm text-red-600" role="alert">{err}</p>}
        </div>

        <div className="shrink-0 border-t border-slate-100 px-5 py-3 flex items-center justify-end gap-2 bg-slate-50/60">
          <button type="button" onClick={props.onClose} className="h-9 px-4 rounded-lg border border-slate-200 bg-white text-sm font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer">
            {t('winnersExplorer.close')}
          </button>
          <button
            type="button"
            onClick={exportPdf}
            disabled={exporting}
            data-testid="winner-drawer-pdf"
            className="h-9 px-4 rounded-lg bg-[#1557B0] text-white text-sm font-semibold hover:bg-[#0f4591] disabled:opacity-60 inline-flex items-center gap-2 cursor-pointer"
          >
            {exporting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            {t('winnersExplorer.exportWinnerPdf')}
          </button>
        </div>
      </div>
    </div>
  );
}

export const PAGE_SIZES = [25, 50, 100] as const;

/** Rows per page, "Showing 1–25 of 243", First / Prev / Next / Last. */
export function WinnersPager(props: {
  page: number;
  totalPages: number;
  total: number;
  pageSize: number;
  onPage: (p: number) => void;
  onPageSize?: (n: number) => void;
}) {
  const { t } = useTranslation();
  const { page, totalPages, total, pageSize } = props;
  if (total <= 0) return null;
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  const btn = 'h-8 min-w-8 px-2 inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer';
  return (
    <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 py-3 border-t border-slate-100 text-xs text-slate-500" data-testid="winners-pager">
      <div className="flex items-center gap-3">
        {props.onPageSize && (
          <label className="inline-flex items-center gap-2">
            {t('winnersExplorer.rowsPerPage')}
            <select
              value={pageSize}
              onChange={(e) => props.onPageSize?.(Number(e.target.value))}
              className="h-8 px-2 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold"
              data-testid="winners-page-size"
            >
              {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        )}
        <span className="tabular-nums" data-testid="winners-showing">{t('winnersExplorer.showingRange', { from, to, total })}</span>
      </div>
      <div className="flex items-center gap-1">
        <button type="button" className={btn} disabled={page <= 1} onClick={() => props.onPage(1)} title={t('winnersExplorer.first')} aria-label={t('winnersExplorer.first')}><ChevronsLeft className="w-4 h-4" /></button>
        <button type="button" className={btn} disabled={page <= 1} onClick={() => props.onPage(page - 1)} title={t('winnersExplorer.prev')} aria-label={t('winnersExplorer.prev')}><ChevronLeft className="w-4 h-4" /></button>
        <span className="px-2 tabular-nums text-slate-600">{t('retailerSearch.pageOf', { page, totalPages })}</span>
        <button type="button" className={btn} disabled={page >= totalPages} onClick={() => props.onPage(page + 1)} title={t('winnersExplorer.next')} aria-label={t('winnersExplorer.next')}><ChevronRight className="w-4 h-4" /></button>
        <button type="button" className={btn} disabled={page >= totalPages} onClick={() => props.onPage(totalPages)} title={t('winnersExplorer.last')} aria-label={t('winnersExplorer.last')}><ChevronsRight className="w-4 h-4" /></button>
      </div>
    </div>
  );
}
