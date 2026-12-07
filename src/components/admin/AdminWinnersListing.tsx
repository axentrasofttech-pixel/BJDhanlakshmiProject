/**
 * Admin Winners page (/admin/winners): all declared winners, filtered / searched / paged on the
 * server (Diamond, draw level, location, shop, prize, date range + search). Full mobile numbers,
 * loan number on every row; the summary and the Excel export follow the filters.
 * Tabs: All winners · Location-wise · Prize-wise (per-prize winners, winner SMS, PDF / Excel).
 */
import React, { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Gift, List, MapPin, ShieldCheck } from 'lucide-react';
import AdminWinnersExplorer from '../winners/AdminWinnersExplorer';
import WinnersByLocation from '../winners/WinnersByLocation';
import PrizeWiseWinners from '../winners/PrizeWiseWinners';

const getAdminToken = (): string =>
  sessionStorage.getItem('admin_token') ||
  localStorage.getItem('admin_token') ||
  localStorage.getItem('token') ||
  localStorage.getItem('adminToken') ||
  '';

export const AdminWinnersListing: React.FC = () => {
  const { t } = useTranslation();
  const getToken = useCallback(() => getAdminToken(), []);
  const [tab, setTab] = useState<'all' | 'location' | 'prize'>('all');
  const tabs = [
    { id: 'all' as const, label: t('winnersExplorer.tabAll'), Icon: List },
    { id: 'location' as const, label: t('winnersExplorer.tabLocation'), Icon: MapPin },
    { id: 'prize' as const, label: t('prizeWise.tab'), Icon: Gift },
  ];

  return (
    <div className="space-y-5">
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-3" data-testid="winners-page-header">
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-[28px] font-bold tracking-tight text-slate-900">{t('winnersExplorer.pageTitle')}</h1>
          <p className="mt-1 text-sm text-slate-500 max-w-2xl">{t('winnersExplorer.pageSubtitle')}</p>
        </div>
        <span className="inline-flex items-center gap-1.5 self-start sm:self-auto px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-[11px] font-semibold text-amber-800">
          <ShieldCheck className="w-3.5 h-3.5" /> {t('winnersExplorer.adminBadge')}
        </span>
      </header>
      <div className="flex items-center gap-1 border-b border-slate-200" role="tablist" aria-label={t('winnersExplorer.adminTitle')}>
        {tabs.map(({ id, label, Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            data-testid={`winners-tab-${id}`}
            onClick={() => setTab(id)}
            className={`-mb-px inline-flex items-center gap-2 px-3 py-2.5 border-b-2 text-sm font-semibold cursor-pointer transition-colors ${tab === id ? 'border-[#1557B0] text-[#1557B0]' : 'border-transparent text-slate-500 hover:text-slate-800'}`}
          >
            <Icon className="w-4 h-4" /> {label}
          </button>
        ))}
      </div>
      {tab === 'all' && <AdminWinnersExplorer getToken={getToken} />}
      {tab === 'location' && <WinnersByLocation getToken={getToken} />}
      {tab === 'prize' && <PrizeWiseWinners getToken={getToken} />}
    </div>
  );
};

export default AdminWinnersListing;
