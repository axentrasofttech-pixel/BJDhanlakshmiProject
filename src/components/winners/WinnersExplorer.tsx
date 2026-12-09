/**
 * Declared-winners browser shared by the hierarchy portals (Silver / Gold / Platinum / Diamond users)
 * and the admin Winners page. Everything is filtered, searched and paged on the server.
 *  - summary: total winners + count per prize (follows the filters and the search);
 *  - filters: prize (multi), draw level, location, shop, date range (+ Diamond for admin);
 *  - search box (name, mobile, loan no., coupon code), 300 ms debounce;
 *  - shop-wise view (hierarchy) or flat list; Excel export of the filtered list.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronRight, Download, Filter, List, RefreshCw, Store, Trophy, X } from 'lucide-react';
import { levelLabel } from '../../utils/levelLabels';
import AdminWinnersTable, { splitDateTime } from './AdminWinnersTable';
import { RetailerPager, RetailerSearchBar, RetailerSearchEmpty, useRetailerListSearch } from '../retailer/RetailerListSearch';

export interface WinnerRow {
  id: number;
  customer_name: string;
  customer_mobile: string;
  loan_number: string;
  coupon_code: string;
  /** "07 Dec 2026, 03:45 pm" (IST): when the winning coupon was assigned to the customer; '' when unknown */
  coupon_assigned_ist?: string;
  prize_id: number;
  prize_name: string;
  draw_level: string;
  location_name: string;
  shop_id: number;
  shop_name: string;
  declared_at_ist: string;
  /** "Diamond — Sandip Karale" (from the winner's draw-time snapshot) */
  diamond_name?: string;
}
interface PrizeCount { prize_id: number; prize_name: string; count: number }
interface ShopRow { shop_id: number; shop_name: string; location_name: string; winner_count: number }
interface Options {
  prizes: { id: number; name: string }[];
  locations: { id: number; name: string }[];
  shops: { id: number; name: string }[];
  draw_levels: string[];
  zsms: { id: number; name: string }[];
}
interface FilterState {
  prizeIds: number[];
  drawLevel: string;
  locationId: string;
  shopId: string;
  zsmId: string;
  dateFrom: string;
  dateTo: string;
}
const EMPTY_FILTERS: FilterState = { prizeIds: [], drawLevel: '', locationId: '', shopId: '', zsmId: '', dateFrom: '', dateTo: '' };
const PAGE_SIZE = 25;

export interface WinnersExplorerProps {
  /** '/api/hierarchy/winners' or '/api/admin/winners' */
  apiBase: string;
  getToken: () => string;
  /** Shop-wise view + toggle (hierarchy portals). */
  allowShopView?: boolean;
  /** Diamond filter (admin). */
  showZsmFilter?: boolean;
  /** Admin Winners page: data table with hierarchy names + Columns menu (cards under 1024 px). */
  adminTable?: boolean;
  /** Called on 401 (session expired). */
  onUnauthorized?: () => void;
}

function buildParams(filters: FilterState, search: string, extra: Record<string, string | number>) {
  const p = new URLSearchParams();
  Object.entries(extra).forEach(([k, v]) => p.set(k, String(v)));
  if (filters.prizeIds.length) p.set('prize_ids', filters.prizeIds.join(','));
  if (filters.drawLevel) p.set('draw_level', filters.drawLevel);
  if (filters.locationId) p.set('location_id', filters.locationId);
  if (filters.shopId) p.set('shop_id', filters.shopId);
  if (filters.zsmId) p.set('zsm_id', filters.zsmId);
  if (filters.dateFrom) p.set('date_from', filters.dateFrom);
  if (filters.dateTo) p.set('date_to', filters.dateTo);
  if (search) p.set('search', search);
  return p;
}

export default function WinnersExplorer(props: WinnersExplorerProps) {
  const { t } = useTranslation();
  const [view, setView] = useState<'shops' | 'list'>(props.allowShopView ? 'shops' : 'list');
  const [filters, setFilters] = useState<FilterState>(EMPTY_FILTERS);
  const [page, setPage] = useState(1);
  const search = useRetailerListSearch(() => setPage(1));
  const [options, setOptions] = useState<Options | null>(null);
  const [rows, setRows] = useState<WinnerRow[]>([]);
  const [shops, setShops] = useState<ShopRow[]>([]);
  const [prizeCounts, setPrizeCounts] = useState<PrizeCount[]>([]);
  const [totalWinners, setTotalWinners] = useState(0);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const reqId = useRef(0);

  const authFetch = useCallback(
    async (url: string) => {
      const token = props.getToken();
      const res = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (res.status === 401) props.onUnauthorized?.();
      return res;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [props.getToken]
  );

  useEffect(() => {
    authFetch(`${props.apiBase}/options`)
      .then((r) => r.json())
      .then((d) => { if (d?.success) setOptions(d); })
      .catch(() => {});
  }, [authFetch, props.apiBase]);

  const load = useCallback(async () => {
    const id = ++reqId.current;
    setLoading(true);
    setError(null);
    try {
      const url = view === 'shops'
        ? `${props.apiBase}/shops?${buildParams(filters, search.activeSearch, { page, limit: 20 })}`
        : `${props.apiBase}?${buildParams(filters, search.activeSearch, { page, limit: PAGE_SIZE })}`;
      const res = await authFetch(url);
      const data = await res.json().catch(() => null);
      if (id !== reqId.current) return;
      if (!res.ok || !data?.success) throw new Error(data?.message || `HTTP ${res.status}`);
      if (view === 'shops') setShops(data.shops || []);
      else setRows(data.winners || []);
      setPrizeCounts(data.summary?.prize_counts || []);
      setTotalWinners(Number(data.summary?.total_winners || 0));
      setTotal(Number(data.pagination?.total || 0));
      setTotalPages(Math.max(1, Number(data.pagination?.total_pages || 1)));
    } catch (err: any) {
      if (id !== reqId.current) return;
      setError(err?.message || t('winnersExplorer.loadError'));
      setRows([]);
      setShops([]);
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, [authFetch, filters, page, props.apiBase, search.activeSearch, t, view]);

  useEffect(() => { load(); }, [load]);

  const setFilter = (patch: Partial<FilterState>) => { setFilters((f) => ({ ...f, ...patch })); setPage(1); };
  const activeFilterCount = useMemo(
    () => [filters.prizeIds.length > 0, filters.drawLevel, filters.locationId, filters.shopId, filters.zsmId, filters.dateFrom, filters.dateTo].filter(Boolean).length,
    [filters]
  );

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const res = await authFetch(`${props.apiBase}/export?${buildParams(filters, search.activeSearch, {})}`);
      if (!res.ok) {
        const d = await res.json().catch(() => null);
        throw new Error(d?.message || `HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const name = (res.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/)?.[1] || 'winners.xlsx';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      setError(err?.message || t('winnersExplorer.exportError'));
    } finally {
      setExporting(false);
    }
  };

  const selectCls = 'w-full px-3 py-2 text-sm bg-white border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#1557B0]/30 focus:border-[#1557B0]';
  const isEmpty = !loading && (view === 'shops' ? shops.length === 0 : rows.length === 0);

  return (
    <div className="space-y-4">
      {/* Summary */}
      <div className="bg-white rounded-2xl border border-gray-100 shadow-xs p-4 sm:p-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-amber-50 text-[#C79A3B] flex items-center justify-center shrink-0">
              <Trophy className="w-6 h-6" />
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">{t('winnersExplorer.totalWinners')}</p>
              <p className="text-2xl font-extrabold text-[#0B1F3A]" data-testid="winners-total">{loading && !totalWinners ? '…' : totalWinners}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleExport}
            disabled={exporting || totalWinners === 0}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#1557B0] text-white text-sm font-bold hover:bg-[#0f4591] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer w-full sm:w-auto"
          >
            {exporting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            {exporting ? t('winnersExplorer.exporting') : t('winnersExplorer.exportExcel')}
          </button>
        </div>
        {prizeCounts.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-2">
            {prizeCounts.map((p) => (
              <span key={p.prize_id} data-testid="winners-prize-count" className={props.adminTable
                ? 'inline-flex items-center gap-2 pl-3 pr-1.5 py-1 rounded-lg bg-slate-50 border border-slate-200 text-sm'
                : 'inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-gray-50 border border-gray-200 text-xs sm:text-sm'}>
                <span className="font-semibold text-gray-800 truncate max-w-[12rem]" title={p.prize_name}>{p.prize_name}</span>
                <span className={`px-2 py-0.5 rounded-full bg-[#1557B0] text-white font-bold text-xs${props.adminTable ? ' tabular-nums min-w-[1.75rem] text-center' : ''}`}>{p.count}</span>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Search, filters, view toggle */}
      <div className="bg-white rounded-2xl border border-gray-100 shadow-xs overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-gray-100 bg-gray-50/70 space-y-3">
          <RetailerSearchBar
            input={search.input}
            onInput={search.setInput}
            onClear={search.clear}
            activeSearch={search.activeSearch}
            tooShort={search.tooShort}
            total={totalWinners}
            loading={loading}
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setShowFilters((v) => !v)}
              aria-expanded={showFilters}
              className="inline-flex items-center gap-2 px-3 py-2 rounded-xl border border-gray-200 bg-white text-xs font-bold text-gray-700 hover:bg-gray-100 cursor-pointer"
            >
              <Filter className="w-4 h-4" />
              {t('winnersExplorer.filters')}
              {activeFilterCount > 0 && <span className="px-1.5 py-0.5 rounded-full bg-[#1557B0] text-white text-[10px]">{activeFilterCount}</span>}
            </button>
            {activeFilterCount > 0 && (
              <button type="button" onClick={() => { setFilters(EMPTY_FILTERS); setPage(1); }} className="inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-bold text-gray-500 hover:text-gray-800 cursor-pointer">
                <X className="w-3.5 h-3.5" /> {t('winnersExplorer.clearFilters')}
              </button>
            )}
            {props.allowShopView && (
              <div className="ml-auto inline-flex p-1 rounded-xl bg-gray-100 border border-gray-200" role="tablist">
                {(['shops', 'list'] as const).map((v) => (
                  <button
                    key={v}
                    type="button"
                    role="tab"
                    aria-selected={view === v}
                    onClick={() => { setView(v); setPage(1); }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${view === v ? 'bg-white text-[#1557B0] shadow-xs' : 'text-gray-600'}`}
                  >
                    {v === 'shops' ? <Store className="w-3.5 h-3.5" /> : <List className="w-3.5 h-3.5" />}
                    {v === 'shops' ? t('winnersExplorer.viewShops') : t('winnersExplorer.viewList')}
                  </button>
                ))}
              </div>
            )}
          </div>
          {showFilters && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <PrizeMultiSelect
                prizes={options?.prizes || []}
                selected={filters.prizeIds}
                onChange={(ids) => setFilter({ prizeIds: ids })}
              />
              <label className="block text-xs font-semibold text-gray-600">
                {t('winnersExplorer.drawLevel')}
                <select className={`${selectCls} mt-1`} value={filters.drawLevel} onChange={(e) => setFilter({ drawLevel: e.target.value })}>
                  <option value="">{t('winnersExplorer.allLevels')}</option>
                  {(options?.draw_levels || ['BSM', 'ASM', 'RSM', 'ZSM']).map((l) => <option key={l} value={l}>{levelLabel(l)}</option>)}
                </select>
              </label>
              {props.showZsmFilter && (
                <label className="block text-xs font-semibold text-gray-600">
                  {levelLabel('ZSM')}
                  <select className={`${selectCls} mt-1`} value={filters.zsmId} onChange={(e) => setFilter({ zsmId: e.target.value })}>
                    <option value="">{t('winnersExplorer.allDiamonds')}</option>
                    {(options?.zsms || []).map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
                  </select>
                </label>
              )}
              <label className="block text-xs font-semibold text-gray-600">
                {t('winnersExplorer.location')}
                <select className={`${selectCls} mt-1`} value={filters.locationId} onChange={(e) => setFilter({ locationId: e.target.value })}>
                  <option value="">{t('winnersExplorer.allLocations')}</option>
                  {(options?.locations || []).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
                </select>
              </label>
              <label className="block text-xs font-semibold text-gray-600">
                {t('winnersExplorer.shop')}
                <select className={`${selectCls} mt-1`} value={filters.shopId} onChange={(e) => setFilter({ shopId: e.target.value })}>
                  <option value="">{t('winnersExplorer.allShops')}</option>
                  {(options?.shops || []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </label>
              <label className="block text-xs font-semibold text-gray-600">
                {t('winnersExplorer.dateFrom')}
                <input type="date" className={`${selectCls} mt-1`} value={filters.dateFrom} max={filters.dateTo || undefined} onChange={(e) => setFilter({ dateFrom: e.target.value })} />
              </label>
              <label className="block text-xs font-semibold text-gray-600">
                {t('winnersExplorer.dateTo')}
                <input type="date" className={`${selectCls} mt-1`} value={filters.dateTo} min={filters.dateFrom || undefined} onChange={(e) => setFilter({ dateTo: e.target.value })} />
              </label>
            </div>
          )}
        </div>

        {error && !loading && (
          <div className="m-4 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-sm flex items-center justify-between gap-3">
            <span>{error}</span>
            <button type="button" onClick={load} className="text-xs font-bold underline cursor-pointer">{t('winnersExplorer.retry')}</button>
          </div>
        )}

        {loading && (view === 'shops' ? shops.length === 0 : rows.length === 0) ? (
          <div className="py-14 flex items-center justify-center gap-2 text-gray-500 text-sm">
            <RefreshCw className="w-5 h-5 animate-spin text-[#1557B0]" /> {t('retailerSearch.loading')}
          </div>
        ) : isEmpty && search.activeSearch ? (
          <RetailerSearchEmpty query={search.activeSearch} onClear={search.clear} />
        ) : isEmpty ? (
          <div className="py-14 px-6 text-center text-gray-500">
            <Trophy className="w-8 h-8 mx-auto text-gray-300 mb-3" />
            <p className="font-semibold">{activeFilterCount ? t('winnersExplorer.noMatch') : t('winnersExplorer.noWinners')}</p>
          </div>
        ) : view === 'shops' ? (
          <ShopList shops={shops} renderWinners={(shopId) => (
            <ShopWinners key={shopId} apiBase={props.apiBase} authFetch={authFetch} params={buildParams({ ...filters, shopId: String(shopId) }, search.activeSearch, {})} />
          )} />
        ) : (
          props.adminTable ? <AdminWinnersTable rows={rows} getToken={props.getToken} /> : <WinnersTable rows={rows} showDiamond={props.showZsmFilter} />
        )}

        <RetailerPager page={page} totalPages={totalPages} onPage={setPage} />
        {!loading && total > 0 && (
          <p className="px-4 pb-3 text-[11px] text-gray-400 text-right">
            {view === 'shops' ? t('winnersExplorer.shopsCount', { count: total }) : t('winnersExplorer.winnersCount', { count: total })}
          </p>
        )}
      </div>
    </div>
  );
}

export function PrizeMultiSelect(props: { prizes: { id: number; name: string }[]; selected: number[]; onChange: (ids: number[]) => void; compact?: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const label = props.selected.length === 0
    ? t('winnersExplorer.allPrizes')
    : props.selected.length === 1
      ? props.prizes.find((p) => p.id === props.selected[0])?.name || t('winnersExplorer.prizesSelected', { count: 1 })
      : t('winnersExplorer.prizesSelected', { count: props.selected.length });
  const toggle = (id: number) =>
    props.onChange(props.selected.includes(id) ? props.selected.filter((x) => x !== id) : [...props.selected, id]);
  return (
    <div className="block text-xs font-semibold text-gray-600 relative" ref={boxRef}>
      {props.compact ? <span className="sr-only">{t('winnersExplorer.prize')}</span> : t('winnersExplorer.prize')}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={props.compact
          ? 'w-full h-9 px-3 text-sm bg-white border border-slate-200 rounded-lg flex items-center justify-between gap-2 text-left font-normal text-slate-700 cursor-pointer'
          : 'mt-1 w-full px-3 py-2 text-sm bg-white border border-gray-200 rounded-xl flex items-center justify-between gap-2 text-left font-normal text-gray-800 cursor-pointer'}
      >
        <span className="truncate">{label}</span>
        <ChevronDown className="w-4 h-4 text-gray-400 shrink-0" />
      </button>
      {open && (
        <div className="absolute z-30 mt-1 w-full max-h-64 overflow-y-auto bg-white border border-gray-200 rounded-xl shadow-lg p-1">
          {props.prizes.length === 0 && <p className="px-3 py-2 text-gray-400 font-normal">—</p>}
          {props.prizes.map((p) => (
            <label key={p.id} className="flex items-center gap-2 px-3 py-2 rounded-lg hover:bg-gray-50 font-normal text-sm text-gray-800 cursor-pointer">
              <input type="checkbox" checked={props.selected.includes(p.id)} onChange={() => toggle(p.id)} />
              <span className="truncate" title={p.name}>{p.name}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

function ShopList(props: { shops: ShopRow[]; renderWinners: (shopId: number) => React.ReactNode }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState<number | null>(null);
  return (
    <ul className="divide-y divide-gray-100">
      {props.shops.map((s) => (
        <li key={s.shop_id}>
          <button
            type="button"
            onClick={() => setOpen(open === s.shop_id ? null : s.shop_id)}
            aria-expanded={open === s.shop_id}
            className="w-full px-4 py-3.5 flex items-center gap-3 text-left hover:bg-gray-50 cursor-pointer"
          >
            {open === s.shop_id ? <ChevronDown className="w-4 h-4 text-gray-400 shrink-0" /> : <ChevronRight className="w-4 h-4 text-gray-400 shrink-0" />}
            <Store className="w-4 h-4 text-[#C79A3B] shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="block font-semibold text-gray-900 truncate" title={s.shop_name}>{s.shop_name}</span>
              <span className="block text-xs text-gray-500 truncate" title={s.location_name}>{s.location_name || '—'}</span>
            </span>
            <span className="shrink-0 px-2.5 py-1 rounded-full bg-[#1557B0] text-white text-xs font-bold" title={t('winnersExplorer.winnersCount', { count: s.winner_count })}>
              {s.winner_count}
            </span>
          </button>
          {open === s.shop_id && <div className="bg-gray-50/60 border-t border-gray-100">{props.renderWinners(s.shop_id)}</div>}
        </li>
      ))}
    </ul>
  );
}

function ShopWinners(props: { apiBase: string; authFetch: (url: string) => Promise<Response>; params: URLSearchParams }) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const [rows, setRows] = useState<WinnerRow[]>([]);
  const [pages, setPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const qs = props.params.toString();
  useEffect(() => {
    let alive = true;
    setLoading(true);
    const p = new URLSearchParams(qs);
    p.set('page', String(page));
    p.set('limit', String(PAGE_SIZE));
    props.authFetch(`${props.apiBase}?${p}`)
      .then((r) => r.json())
      .then((d) => {
        if (!alive) return;
        setRows(d?.winners || []);
        setPages(Math.max(1, Number(d?.pagination?.total_pages || 1)));
      })
      .catch(() => alive && setRows([]))
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qs, page, props.apiBase]);
  if (loading && rows.length === 0) return <p className="px-4 py-4 text-sm text-gray-500">{t('retailerSearch.loading')}</p>;
  return (
    <>
      <WinnersTable rows={rows} hideShop />
      <RetailerPager page={page} totalPages={pages} onPage={setPage} />
    </>
  );
}

/** "07 Dec 2026" with the time on a second, small grey line; "—" when empty. */
function dateTwoLines(ist?: string) {
  const [date, time] = splitDateTime(ist || '');
  return (
    <>
      <span className="block text-gray-700">{date}</span>
      {time && <span className="block text-[11px] text-gray-500">{time}</span>}
    </>
  );
}

function WinnersTable(props: { rows: WinnerRow[]; hideShop?: boolean; showDiamond?: boolean }) {
  const { t } = useTranslation();
  const cell = 'py-3 px-3 align-top';
  return (
    <>
      {/* phones: cards */}
      <div className="md:hidden divide-y divide-gray-100">
        {props.rows.map((w) => (
          <div key={w.id} className="p-4 space-y-1.5 text-sm">
            <div className="flex items-start justify-between gap-2">
              <span className="font-bold text-gray-900 break-words min-w-0">{w.customer_name}</span>
              <span className="shrink-0 px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[11px] font-bold">{levelLabel(w.draw_level)}</span>
            </div>
            <div className="font-semibold text-[#1557B0] break-words">{w.prize_name}</div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-gray-600">
              <span>{t('winnersExplorer.colLoan')}: <b className="font-mono text-gray-800 break-all">{w.loan_number || '—'}</b></span>
              <span>{t('winnersExplorer.colMobile')}: <b className="font-mono text-gray-800">{w.customer_mobile}</b></span>
              <span>{t('winnersExplorer.colCoupon')}: <b className="font-mono text-gray-800 break-all">{w.coupon_code}</b></span>
              <span>{t('winnersExplorer.colLocation')}: <b className="text-gray-800">{w.location_name || '—'}</b></span>
              <span className="col-span-2">{t('winnersExplorer.colCouponAssigned')}: <b className="text-gray-800">{w.coupon_assigned_ist || '—'}</b></span>
              {!props.hideShop && <span className="col-span-2">{t('winnersExplorer.colShop')}: <b className="text-gray-800">{w.shop_name}</b></span>}
              {props.showDiamond && <span className="col-span-2">{t('winnersExplorer.colDiamond')}: <b className="text-gray-800">{w.diamond_name || '—'}</b></span>}
              <span className="col-span-2">{t('winnersExplorer.colDate')}: <b className="text-gray-800">{w.declared_at_ist}</b></span>
            </div>
          </div>
        ))}
      </div>
      {/* tablets / desktop: table */}
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead>
            <tr className="bg-gray-50 border-b border-gray-200 text-xs text-gray-600">
              <th className={`${cell} font-bold`}>{t('winnersExplorer.colName')}</th>
              <th className={`${cell} font-bold`}>{t('winnersExplorer.colMobile')}</th>
              <th className={`${cell} font-bold`}>{t('winnersExplorer.colLoan')}</th>
              <th className={`${cell} font-bold`}>{t('winnersExplorer.colCoupon')}</th>
              <th className={`${cell} font-bold`}>{t('winnersExplorer.colCouponAssigned')}</th>
              <th className={`${cell} font-bold`}>{t('winnersExplorer.colPrize')}</th>
              <th className={`${cell} font-bold`}>{t('winnersExplorer.colLevel')}</th>
              <th className={`${cell} font-bold`}>{t('winnersExplorer.colLocation')}</th>
              {!props.hideShop && <th className={`${cell} font-bold`}>{t('winnersExplorer.colShop')}</th>}
              {/* optional column: only where there is room */}
              {props.showDiamond && <th className={`${cell} font-bold hidden lg:table-cell`} data-testid="winners-col-diamond">{t('winnersExplorer.colDiamond')}</th>}
              <th className={`${cell} font-bold whitespace-nowrap`}>{t('winnersExplorer.colDate')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {props.rows.map((w) => (
              <tr key={w.id} className="hover:bg-gray-50/70">
                <td className={`${cell} font-semibold text-gray-900`}>{w.customer_name}</td>
                <td className={`${cell} font-mono text-xs text-gray-700 whitespace-nowrap`}>{w.customer_mobile}</td>
                <td className={`${cell} font-mono text-xs font-semibold text-[#1557B0] break-all`}>{w.loan_number || '—'}</td>
                <td className={`${cell} font-mono text-xs text-gray-700 break-all`}>{w.coupon_code}</td>
                <td className={`${cell} text-xs text-gray-600 whitespace-nowrap`} title={w.coupon_assigned_ist || undefined}>{dateTwoLines(w.coupon_assigned_ist)}</td>
                <td className={`${cell} font-semibold text-gray-800`}>{w.prize_name}</td>
                <td className={`${cell} whitespace-nowrap`}><span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[11px] font-bold">{levelLabel(w.draw_level)}</span></td>
                <td className={`${cell} text-gray-700`}>{w.location_name || '—'}</td>
                {!props.hideShop && <td className={`${cell} text-gray-700`}>{w.shop_name}</td>}
                {props.showDiamond && <td className={`${cell} text-gray-700 hidden lg:table-cell`}>{w.diamond_name || '—'}</td>}
                <td className={`${cell} text-xs text-gray-600 whitespace-nowrap`} title={w.declared_at_ist}>{dateTwoLines(w.declared_at_ist)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
