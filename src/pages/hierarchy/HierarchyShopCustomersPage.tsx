import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, useLocation, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Store,
  User as UserIcon,
  MapPin,
  Users,
  Search,
  Calendar,
  RotateCcw,
  AlertCircle,
  X,
  FileSpreadsheet,
  Ticket,
  Phone,
  CheckCircle2,
} from 'lucide-react';

import { PageHeader } from '../../components/layout/PageHeader';
import { Card, CardHeader, CardContent } from '../../components/ui/Card';
import Button from '../../components/ui/Button';
import Input from '../../components/ui/Input';
import { Table, TableHeader, TableBody, TableHead, TableRow, TableCell } from '../../components/ui/Table';
import Pagination from '../../components/ui/Pagination';
import Skeleton from '../../components/ui/Skeleton';
import Alert from '../../components/ui/Alert';
import EmptyState from '../../components/ui/EmptyState';
import Badge from '../../components/ui/Badge';

import HierarchyDashboardLayout from '../../components/hierarchy/dashboard/HierarchyDashboardLayout';
import { formatISTDate } from '../../utils/timezone';

import {
  HierarchyCurrentUser,
  getHierarchyMe,
  getHierarchyCustomers,
  exportHierarchyCustomersExcel,
  getHierarchyShopDetails,
  CustomerItem,
  RetailShopItem,
  Pagination as IPagination,
} from '../../services/hierarchyPortalService';
import { getOperatorLoginRoute } from '../../utils/authSession';

export interface HierarchyShopCustomersPageProps {
  initialUser?: HierarchyCurrentUser | null;
  initialShop?: RetailShopItem | null;
  initialCustomers?: CustomerItem[];
  initialPagination?: IPagination;
  initialLoading?: boolean;
  initialDateFilter?: string;
  initialCustomDate?: string;
  initialFromDate?: string;
  initialToDate?: string;
}

export default function HierarchyShopCustomersPage({
  initialUser,
  initialShop,
  initialCustomers,
  initialPagination,
  initialLoading = false,
  initialDateFilter = 'all',
  initialCustomDate = '',
  initialFromDate = '',
  initialToDate = '',
}: HierarchyShopCustomersPageProps = {}) {
  const navigate = useNavigate();
  const location = useLocation();
  const params = useParams<{ id: string }>();

  // Extract shop id from URL params or location state
  const stateShop = (location.state as any)?.shop as RetailShopItem | undefined;
  const shopId = params.id ? parseInt(params.id, 10) : stateShop?.id;

  const [user, setUser] = useState<HierarchyCurrentUser | null>(initialUser || null);
  const [shop, setShop] = useState<RetailShopItem | null>(initialShop || stateShop || null);
  const [loading, setLoading] = useState<boolean>(initialLoading);
  const [error, setError] = useState<string>('');
  const [exportError, setExportError] = useState<string>('');
  const [successMessage, setSuccessMessage] = useState<string>('');
  const [exporting, setExporting] = useState<boolean>(false);

  const [customers, setCustomers] = useState<CustomerItem[]>(initialCustomers || []);
  const [pagination, setPagination] = useState<IPagination>(
    initialPagination || { total: 0, page: 1, limit: 10, totalPages: 0 }
  );

  // Search filter
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [appliedSearch, setAppliedSearch] = useState<string>('');

  // Date filters based on customer_coupons.assigned_at
  const [dateFilter, setDateFilter] = useState<string>(initialDateFilter);
  const [customDate, setCustomDate] = useState<string>(initialCustomDate);
  const [fromDate, setFromDate] = useState<string>(initialFromDate);
  const [toDate, setToDate] = useState<string>(initialToDate);

  const [appliedDateFilter, setAppliedDateFilter] = useState<string>(initialDateFilter);
  const [appliedCustomDate, setAppliedCustomDate] = useState<string>(initialCustomDate);
  const [appliedFromDate, setAppliedFromDate] = useState<string>(initialFromDate);
  const [appliedToDate, setAppliedToDate] = useState<string>(initialToDate);
  const [dateFilterError, setDateFilterError] = useState<string | null>(null);

  const isInitialMount = useRef(true);
  const skipNextDebounce = useRef(false);

  useEffect(() => {
    if (!initialUser && !initialCustomers) {
      initPage();
    }
  }, [shopId]);

  const initPage = async () => {
    try {
      const res = await getHierarchyMe();
      if (!res.success || !res.data?.user) {
        navigate(getOperatorLoginRoute());
        return;
      }
      setUser(res.data.user);

      if (!shopId) {
        setError('No valid retailer ID specified');
        return;
      }

      loadCustomers(1, '', 'all', '', '', '');
    } catch {
      setError('Failed to authenticate');
    }
  };

  const loadCustomers = async (
    page = 1,
    search = appliedSearch,
    dFilter = appliedDateFilter,
    cDate = appliedCustomDate,
    fDate = appliedFromDate,
    tDate = appliedToDate
  ) => {
    if (!shopId) return;
    setLoading(true);
    setError('');
    setExportError('');

    try {
      const res = await getHierarchyCustomers({
        retailer_id: shopId,
        page,
        limit: 10,
        search: search.trim() ? search.trim() : undefined,
        date_filter: dFilter !== 'all' ? dFilter : undefined,
        date: dFilter === 'custom' && cDate ? cDate : undefined,
        start_date: dFilter === 'custom_range' && fDate ? fDate : undefined,
        end_date: dFilter === 'custom_range' && tDate ? tDate : undefined,
      });

      if (res.success && res.data) {
        setCustomers(res.data.customers || []);
        setPagination(res.data.pagination);
        if (res.data.shop) {
          setShop(res.data.shop);
        }
      } else {
        setError(res.message || 'Error retrieving retailer customers');
      }
    } catch (err: any) {
      setError(err.message || 'Network communication error');
    } finally {
      setLoading(false);
    }
  };

  const getDateFilterLabel = (filter: string, date?: string, fDate?: string, tDate?: string) => {
    switch (filter) {
      case 'today':
        return 'Today';
      case 'yesterday':
        return 'Yesterday';
      case 'custom':
        return date ? formatISTDate(date) : 'Custom Date';
      case 'custom_range':
        if (fDate && tDate) {
          return fDate === tDate
            ? formatISTDate(fDate)
            : `${formatISTDate(fDate)} to ${formatISTDate(tDate)}`;
        }
        return 'Custom Date Range';
      default:
        return 'All Dates';
    }
  };

  const applyFilters = (overrides?: {
    search?: string;
    dFilter?: string;
    cDate?: string;
    fDate?: string;
    tDate?: string;
  }) => {
    const finalSearch = overrides?.search !== undefined ? overrides.search : searchTerm;
    const finalDFilter = overrides?.dFilter !== undefined ? overrides.dFilter : dateFilter;
    const finalCDate = overrides?.cDate !== undefined ? overrides.cDate : customDate;
    const finalFDate = overrides?.fDate !== undefined ? overrides.fDate : fromDate;
    const finalTDate = overrides?.tDate !== undefined ? overrides.tDate : toDate;

    // Validation for custom date ranges
    if (finalDFilter === 'custom_range' && finalFDate && finalTDate && finalFDate > finalTDate) {
      setDateFilterError('From Date cannot be later than To Date.');
      return;
    }

    setDateFilterError(null);
    setAppliedSearch(finalSearch);
    setAppliedDateFilter(finalDFilter);
    setAppliedCustomDate(finalCDate);
    setAppliedFromDate(finalFDate);
    setAppliedToDate(finalTDate);

    loadCustomers(1, finalSearch, finalDFilter, finalCDate, finalFDate, finalTDate);
  };

  // 400ms Debounce for text search
  useEffect(() => {
    if (isInitialMount.current) {
      isInitialMount.current = false;
      return;
    }
    if (skipNextDebounce.current) {
      skipNextDebounce.current = false;
      return;
    }
    const timer = setTimeout(() => {
      applyFilters({ search: searchTerm.trim() });
    }, 400);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    applyFilters({ search: searchTerm.trim() });
  };

  const handleClearDateFilter = () => {
    setDateFilter('all');
    setCustomDate('');
    setFromDate('');
    setToDate('');
    setAppliedDateFilter('all');
    setAppliedCustomDate('');
    setAppliedFromDate('');
    setAppliedToDate('');
    setDateFilterError(null);

    loadCustomers(1, appliedSearch, 'all', '', '', '');
  };

  const handleClearFilters = () => {
    skipNextDebounce.current = true;
    setSearchTerm('');
    setAppliedSearch('');
    setDateFilter('all');
    setCustomDate('');
    setFromDate('');
    setToDate('');
    setAppliedDateFilter('all');
    setAppliedCustomDate('');
    setAppliedFromDate('');
    setAppliedToDate('');
    setDateFilterError(null);

    loadCustomers(1, '', 'all', '', '', '');
  };

  const handleExportExcel = async () => {
    if (exporting || !shopId) return;

    // Validation
    if (dateFilter === 'custom' && !customDate && appliedDateFilter === 'custom') {
      setDateFilterError('Please select a custom date before exporting.');
      return;
    }
    if (dateFilter === 'custom_range' && (!fromDate || !toDate) && appliedDateFilter === 'custom_range') {
      setDateFilterError('Please select both From Date and To Date before exporting.');
      return;
    }
    if (dateFilter === 'custom_range' && fromDate > toDate && appliedDateFilter === 'custom_range') {
      setDateFilterError('From Date cannot be later than To Date.');
      return;
    }

    setExporting(true);
    setExportError('');
    setSuccessMessage('');

    try {
      const sanitizedShopName = (shop?.shop_name || `Retailer_${shopId}`)
        .replace(/[^a-zA-Z0-9_-]/g, '_')
        .toLowerCase();

      await exportHierarchyCustomersExcel({
        retailer_id: shopId,
        search: appliedSearch.trim() ? appliedSearch.trim() : undefined,
        date_filter: appliedDateFilter !== 'all' ? appliedDateFilter : undefined,
        date: appliedDateFilter === 'custom' && appliedCustomDate ? appliedCustomDate : undefined,
        start_date: appliedDateFilter === 'custom_range' && appliedFromDate ? appliedFromDate : undefined,
        end_date: appliedDateFilter === 'custom_range' && appliedToDate ? appliedToDate : undefined,
        filenamePrefix: `retailer_${sanitizedShopName}_customers`,
      });

      setSuccessMessage(`${shop?.shop_name || 'Retailer'} customers exported to Excel successfully!`);
    } catch (err: any) {
      setExportError(err.message || 'Failed to export retailer customers to Excel');
    } finally {
      setExporting(false);
    }
  };

  const handleBack = () => {
    if (location.state?.returnSearch) {
      navigate(`/hierarchy/shops${location.state.returnSearch}`, {
        state: location.state,
      });
    } else if (location.state?.filters) {
      navigate('/hierarchy/shops', {
        state: location.state,
      });
    } else {
      if (window.history.length > 1) {
        navigate(-1);
      } else {
        navigate('/hierarchy/shops');
      }
    }
  };

  const hasActiveFilters =
    appliedSearch.trim() !== '' ||
    appliedDateFilter !== 'all' ||
    searchTerm.trim() !== '' ||
    dateFilter !== 'all';

  return (
    <HierarchyDashboardLayout user={user}>
      <div className="space-y-5">
        {/* ── Top Navigation & Back Button ── */}
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <button
            id="back-to-territory-shops-btn"
            type="button"
            onClick={handleBack}
            className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 hover:text-[#1557B0] bg-white hover:bg-slate-50 border border-slate-200 hover:border-slate-300 rounded-lg px-3 py-1.5 shadow-2xs transition-all cursor-pointer group"
          >
            <ArrowLeft className="w-4 h-4 text-slate-500 group-hover:text-[#1557B0] group-hover:-translate-x-0.5 transition-transform" />
            <span>Back to Territory Retail Shops</span>
          </button>

          {/* Single Excel Export Button at Top / Header Right */}
          <div className="shrink-0">
            <Button
              id="retailer-customers-export-excel-btn"
              type="button"
              variant="outline"
              onClick={handleExportExcel}
              disabled={exporting || loading || customers.length === 0}
              className="text-xs h-8.5 px-3 font-semibold border-emerald-600/40 text-emerald-800 bg-emerald-50/70 hover:bg-emerald-100/70 shadow-2xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
              title="Export all matching retailer customer records to Excel (.xlsx)"
            >
              <FileSpreadsheet className={`w-3.5 h-3.5 text-emerald-700 ${exporting ? 'animate-bounce' : ''}`} />
              <span>{exporting ? 'Exporting...' : 'Export Excel'}</span>
            </Button>
          </div>
        </div>

        {/* ── Retailer Information Banner Card ── */}
        <div className="bg-white rounded-xl border border-slate-200/90 shadow-2xs p-4 sm:p-5 relative overflow-hidden">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-bold bg-[#1557B0]/10 text-[#1557B0]">
                  <Store className="w-3.5 h-3.5" />
                  <span>{shop?.shop_name || (loading ? 'Loading shop...' : `Retailer #${shopId}`)}</span>
                </span>
                {shop?.retailer_ref_id && (
                  <span className="font-mono text-xs px-2 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                    {shop.retailer_ref_id}
                  </span>
                )}
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  <CheckCircle2 className="w-3 h-3" />
                  <span>{shop?.status || 'Active'}</span>
                </span>
              </div>

              <div className="flex items-center gap-4 text-xs text-slate-600 flex-wrap pt-1">
                {shop?.owner_name && (
                  <div className="flex items-center gap-1 font-medium">
                    <UserIcon className="w-3.5 h-3.5 text-slate-400" />
                    <span>Owner: <strong className="text-slate-800">{shop.owner_name}</strong></span>
                  </div>
                )}
                {(shop?.location_name || shop?.city || shop?.district) && (
                  <div className="flex items-center gap-1">
                    <MapPin className="w-3.5 h-3.5 text-slate-400" />
                    <span>Territory: <strong className="text-slate-800">{shop.location_name || [shop.city, shop.district].filter(Boolean).join(', ')}</strong></span>
                  </div>
                )}
                {(shop?.contact_no || shop?.phone) && (
                  <div className="flex items-center gap-1 font-mono">
                    <Phone className="w-3.5 h-3.5 text-slate-400" />
                    <span>{shop?.contact_no || shop?.phone}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Total Customers Neatly Displayed */}
            <div className="flex items-center gap-3 shrink-0 self-start md:self-auto border-t md:border-t-0 md:border-l border-slate-200 pt-3 md:pt-0 md:pl-5">
              <div className="flex items-center gap-2.5 bg-purple-50/80 border border-purple-200/90 rounded-xl px-3.5 py-2">
                <div className="w-9 h-9 rounded-lg bg-purple-600 text-white flex items-center justify-center shrink-0 shadow-xs">
                  <Users className="w-5 h-5" />
                </div>
                <div>
                  <div className="text-[11px] font-semibold text-purple-900 uppercase tracking-wider">
                    Total Customers
                  </div>
                  <div className="text-lg font-black text-purple-950 font-mono leading-none">
                    {pagination.total.toLocaleString()}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* ── Alerts ── */}
        {error && (
          <Alert type="error" title="Error Loading Customers">
            {error}
          </Alert>
        )}

        {exportError && (
          <Alert id="retailer-customers-export-error-alert" type="error" title="Excel Export Failed">
            {exportError}
          </Alert>
        )}

        {successMessage && (
          <Alert id="retailer-customers-export-success-alert" type="success" title="Success">
            {successMessage}
          </Alert>
        )}

        {/* ── Filters & Search Toolbar Card ── */}
        <Card>
          <CardHeader className="pb-3 border-b border-neutral-100">
            <form onSubmit={handleSearchSubmit} className="flex flex-col gap-2.5 w-full">
              <div className="flex flex-wrap lg:flex-nowrap items-center gap-2 w-full">
                {/* 1. Search Bar */}
                <div className="relative flex-1 min-w-[200px] w-full">
                  <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <Input
                    id="retailer-customers-search-input"
                    placeholder="Search by customer name, mobile, or loan number..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    className="pl-9 h-9 text-xs w-full"
                  />
                  {searchTerm && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchTerm('');
                        applyFilters({ search: '' });
                      }}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-600 p-0.5 cursor-pointer"
                      title="Clear search input"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {/* 2. Customer Date Filter Dropdown (customer_coupons.assigned_at) */}
                <div className="w-full sm:w-auto shrink-0">
                  <select
                    id="retailer-customers-date-filter"
                    value={dateFilter}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDateFilter(val);
                      if (val === 'custom') {
                        setFromDate('');
                        setToDate('');
                        if (customDate) {
                          applyFilters({ dFilter: val, fDate: '', tDate: '' });
                        }
                      } else if (val === 'custom_range') {
                        setCustomDate('');
                        if (fromDate && toDate && fromDate <= toDate) {
                          applyFilters({ dFilter: val, cDate: '' });
                        }
                      } else {
                        setCustomDate('');
                        setFromDate('');
                        setToDate('');
                        applyFilters({ dFilter: val, cDate: '', fDate: '', tDate: '' });
                      }
                      setDateFilterError(null);
                    }}
                    className="h-9 px-2.5 text-xs border border-slate-300 rounded-md bg-white text-slate-700 hover:border-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20 focus:border-[#1557B0] transition-colors w-full sm:w-auto min-w-[145px] cursor-pointer"
                    title="Filter customers by coupon assignment date (IST)"
                  >
                    <option value="all">All Dates</option>
                    <option value="today">Today</option>
                    <option value="yesterday">Yesterday</option>
                    <option value="custom">Custom Date</option>
                    <option value="custom_range">Custom Date Range</option>
                  </select>
                </div>

                {/* 3a. Custom Date Input */}
                {dateFilter === 'custom' && (
                  <div className="w-full sm:w-auto shrink-0">
                    <input
                      id="retailer-customers-custom-date-input"
                      type="date"
                      value={customDate}
                      onChange={(e) => {
                        const val = e.target.value;
                        setCustomDate(val);
                        setDateFilterError(null);
                        if (val) {
                          applyFilters({ cDate: val });
                        }
                      }}
                      className="h-9 px-2.5 text-xs border border-slate-300 rounded-md bg-white text-slate-700 hover:border-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20 focus:border-[#1557B0] transition-colors w-full sm:w-[135px] cursor-pointer"
                      title="Select custom assignment date"
                    />
                  </div>
                )}

                {/* 3b. Custom Date Range Inputs */}
                {dateFilter === 'custom_range' && (
                  <div className="flex items-center gap-1.5 w-full sm:w-auto shrink-0">
                    <input
                      id="retailer-customers-from-date-input"
                      type="date"
                      value={fromDate}
                      onChange={(e) => {
                        const val = e.target.value;
                        setFromDate(val);
                        setDateFilterError(null);
                        if (val && toDate && val <= toDate) {
                          applyFilters({ fDate: val });
                        }
                      }}
                      className="h-9 px-2 text-xs border border-slate-300 rounded-md bg-white text-slate-700 hover:border-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20 focus:border-[#1557B0] transition-colors w-full sm:w-[130px] cursor-pointer"
                      title="From assignment date"
                    />
                    <span className="text-slate-400 text-xs shrink-0">to</span>
                    <input
                      id="retailer-customers-to-date-input"
                      type="date"
                      value={toDate}
                      onChange={(e) => {
                        const val = e.target.value;
                        setToDate(val);
                        setDateFilterError(null);
                        if (fromDate && val && fromDate <= val) {
                          applyFilters({ tDate: val });
                        }
                      }}
                      className="h-9 px-2 text-xs border border-slate-300 rounded-md bg-white text-slate-700 hover:border-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20 focus:border-[#1557B0] transition-colors w-full sm:w-[130px] cursor-pointer"
                      title="To assignment date"
                    />
                  </div>
                )}

                {/* 4. Reset Filters Button */}
                {hasActiveFilters && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                      id="retailer-customers-reset-btn"
                      type="button"
                      variant="outline"
                      onClick={handleClearFilters}
                      disabled={loading}
                      className="text-xs h-9 px-2.5 text-slate-600 hover:text-slate-900 border-slate-300 shadow-2xs flex items-center justify-center gap-1 cursor-pointer"
                      title="Clear all active filters"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Reset</span>
                    </Button>
                  </div>
                )}
              </div>

              {/* Date Filter Error Alert */}
              {dateFilterError && (
                <div
                  id="retailer-customers-date-filter-error"
                  className="w-full text-xs text-red-600 bg-red-50 border border-red-200 px-3 py-1.5 rounded-md flex items-center gap-1.5 box-border mt-1"
                >
                  <AlertCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                  <span>{dateFilterError}</span>
                </div>
              )}
            </form>
          </CardHeader>

          <CardContent className="p-0">
            {/* Active Date Filter Notice Banner */}
            {appliedDateFilter !== 'all' && (
              <div className="w-full max-w-full box-border px-4 py-2 bg-emerald-50/70 border-b border-emerald-100 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs text-emerald-900">
                <div className="flex items-center gap-2 min-w-0">
                  <Calendar className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span className="font-semibold shrink-0">Active Assignment Filter:</span>
                  <span className="truncate">
                    Coupons assigned during{' '}
                    <strong className="font-bold underline decoration-emerald-500">
                      {getDateFilterLabel(
                        appliedDateFilter,
                        appliedCustomDate,
                        appliedFromDate,
                        appliedToDate
                      )}
                    </strong>
                  </span>
                </div>
                <button
                  id="retailer-customers-clear-date-filter-btn"
                  type="button"
                  onClick={handleClearDateFilter}
                  className="text-xs font-semibold text-emerald-800 hover:text-emerald-950 underline flex items-center gap-1 shrink-0 self-start sm:self-auto cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Clear Date Filter</span>
                </button>
              </div>
            )}

            {/* Customers Data Table */}
            {loading ? (
              <div className="p-6 space-y-3">
                {Array.from({ length: 6 }).map((_, i) => (
                  <Skeleton key={i} className="h-10 w-full" />
                ))}
              </div>
            ) : customers.length === 0 ? (
              <EmptyState
                icon={<Users className="w-7 h-7 text-[#8E98A8]" />}
                title="No Customers Found"
                description={
                  hasActiveFilters
                    ? 'No customers match the specified search or assignment date filter.'
                    : `No customers have been assigned coupons by ${shop?.shop_name || 'this retailer'} yet.`
                }
                actionLabel={hasActiveFilters ? 'Reset Filters' : undefined}
                onAction={hasActiveFilters ? handleClearFilters : undefined}
                className="py-12"
              />
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow className="bg-slate-50/70 border-b border-slate-200">
                      <TableHead className="text-xs font-bold text-slate-700">Customer Name</TableHead>
                      <TableHead className="text-xs font-bold text-slate-700">Customer ID</TableHead>
                      <TableHead className="text-xs font-bold text-slate-700">Mobile Number</TableHead>
                      <TableHead className="text-xs font-bold text-slate-700">Assigned Coupons</TableHead>
                      <TableHead className="text-xs font-bold text-slate-700">Loan Number(s)</TableHead>
                      <TableHead className="text-xs font-bold text-slate-700">Registered Date</TableHead>
                      <TableHead className="text-xs font-bold text-slate-700 text-center">Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {customers.map((cust) => (
                      <TableRow key={cust.id} className="hover:bg-slate-50/80 transition-colors">
                        {/* 1. Customer Name */}
                        <TableCell className="font-bold text-neutral-900 text-xs">
                          {cust.name}
                        </TableCell>

                        {/* 2. Customer ID */}
                        <TableCell className="text-xs font-mono font-medium text-slate-600">
                          <span className="inline-block px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-[11px]">
                            #{cust.id}
                          </span>
                        </TableCell>

                        {/* 3. Mobile Number */}
                        <TableCell className="text-xs font-mono text-neutral-700">
                          {cust.mobile}
                        </TableCell>

                        {/* 4. Assigned Coupons */}
                        <TableCell>
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-bold bg-purple-50 text-purple-700 border border-purple-200 font-mono">
                            <Ticket className="w-3 h-3 text-purple-500" />
                            <span>{cust.total_coupons} Coupons</span>
                          </span>
                        </TableCell>

                        {/* 5. Loan Number(s) */}
                        <TableCell className="text-xs font-mono text-neutral-600 max-w-[150px] truncate" title={cust.loan_numbers || cust.loan_number || undefined}>
                          {cust.loan_numbers || cust.loan_number || '—'}
                        </TableCell>

                        {/* 7. Registered Date */}
                        <TableCell className="text-xs text-neutral-500">
                          {formatISTDate(cust.created_at)}
                        </TableCell>

                        {/* 8. Status */}
                        <TableCell className="text-xs text-center">
                          {cust.is_disqualified ? (
                            <Badge variant="danger" size="sm">
                              Disqualified
                            </Badge>
                          ) : (
                            <Badge variant="success" size="sm">
                              Active
                            </Badge>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}

            {/* Pagination Controls */}
            {pagination.totalPages > 1 && (
              <div className="p-4 border-t border-neutral-100">
                <Pagination
                  currentPage={pagination.page}
                  totalPages={pagination.totalPages}
                  onPageChange={(p) =>
                    loadCustomers(
                      p,
                      appliedSearch,
                      appliedDateFilter,
                      appliedCustomDate,
                      appliedFromDate,
                      appliedToDate
                    )
                  }
                />
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </HierarchyDashboardLayout>
  );
}
