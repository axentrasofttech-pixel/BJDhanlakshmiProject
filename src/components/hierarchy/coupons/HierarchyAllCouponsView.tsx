import React, { useState, useEffect, useMemo, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import {
  Ticket,
  Search,
  RotateCcw,
  FileSpreadsheet,
  CheckCircle2,
  AlertCircle,
  Store,
  MapPin,
  Calendar,
  Layers,
  Award
} from 'lucide-react';

import { Card, CardHeader, CardTitle, CardContent, StatCard } from '../../ui/Card';
import Button from '../../ui/Button';
import Badge from '../../ui/Badge';
import { Table, TableHeader, TableBody, TableHead, TableRow, TableCell } from '../../ui/Table';
import Pagination from '../../ui/Pagination';
import Skeleton from '../../ui/Skeleton';
import Alert from '../../ui/Alert';
import EmptyState from '../../ui/EmptyState';
import { formatISTDate, getTodayIST, getYesterdayIST } from '../../../utils/timezone';

import {
  HierarchyCurrentUser,
  getHierarchyCouponReports,
  exportHierarchyCouponsExcel,
  getActiveLocations,
  ReportCouponItem,
  LocationItem,
  Pagination as IPagination
} from '../../../services/hierarchyPortalService';

interface HierarchyAllCouponsViewProps {
  user?: HierarchyCurrentUser | null;
}

export default function HierarchyAllCouponsView({ user }: HierarchyAllCouponsViewProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [exportError, setExportError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [exporting, setExporting] = useState(false);

  const [coupons, setCoupons] = useState<ReportCouponItem[]>([]);
  const [summary, setSummary] = useState<any>(null);
  const [pagination, setPagination] = useState<IPagination>({ total: 0, page: 1, limit: 15, totalPages: 0 });

  // Authorized ZSM Territories
  const [locations, setLocations] = useState<LocationItem[]>(() => user?.locations || []);

  const location = useLocation();
  const searchParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const urlStatus = searchParams.get('status') || '';
  const urlTerritory = searchParams.get('territory') || searchParams.get('location_id') || 'all';
  const urlSearch = searchParams.get('search') || '';
  const urlDateFilter = searchParams.get('date_filter') || 'all';

  // Filter States
  const [statusFilter, setStatusFilter] = useState(urlStatus);
  const [territoryFilter, setTerritoryFilter] = useState(urlTerritory);
  const [dateFilter, setDateFilter] = useState(urlDateFilter);
  const [customDate, setCustomDate] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [dateFilterError, setDateFilterError] = useState<string | null>(null);

  // Search input and applied search
  const [searchInput, setSearchInput] = useState(urlSearch);
  const [appliedSearch, setAppliedSearch] = useState(urlSearch);

  // Active filter state snapshot used for queries & export
  const [appliedFilters, setAppliedFilters] = useState({
    status: urlStatus,
    territory: urlTerritory,
    dateFilter: urlDateFilter,
    customDate: '',
    fromDate: '',
    toDate: '',
    search: urlSearch
  });

  // Load locations if not already available on user prop
  useEffect(() => {
    if (user?.locations && user.locations.length > 0) {
      setLocations(user.locations);
    } else if (user?.id) {
      getActiveLocations({ zsm_id: user.id })
        .then((res) => {
          if (res.success && res.data?.locations) {
            setLocations(res.data.locations);
          }
        })
        .catch(() => {});
    }
  }, [user]);

  // Initial load
  useEffect(() => {
    loadCoupons(1, appliedFilters);
  }, []);

  // Sync on location.search update
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const newStatus = params.get('status') || '';
    const newTerritory = params.get('territory') || params.get('location_id') || 'all';
    const newSearch = params.get('search') || '';
    if (newStatus !== statusFilter || newTerritory !== territoryFilter || newSearch !== searchInput) {
      setStatusFilter(newStatus);
      setTerritoryFilter(newTerritory);
      setSearchInput(newSearch);
      setAppliedSearch(newSearch);
      const next = {
        ...appliedFilters,
        status: newStatus,
        territory: newTerritory,
        search: newSearch
      };
      setAppliedFilters(next);
      loadCoupons(1, next);
    }
  }, [location.search]);

  const loadCoupons = async (
    page = 1,
    filters = appliedFilters
  ) => {
    setLoading(true);
    setError('');

    try {
      let dateParam: string | undefined = undefined;
      let startDateParam: string | undefined = undefined;
      let endDateParam: string | undefined = undefined;

      if (filters.dateFilter === 'custom') {
        dateParam = filters.customDate || undefined;
      } else if (filters.dateFilter === 'custom_range') {
        startDateParam = filters.fromDate || undefined;
        endDateParam = filters.toDate || undefined;
      }

      const res = await getHierarchyCouponReports({
        page,
        limit: 15,
        status: filters.status || undefined,
        location_id: filters.territory !== 'all' ? filters.territory : undefined,
        date_filter: filters.dateFilter !== 'all' ? filters.dateFilter : undefined,
        date: dateParam,
        start_date: startDateParam,
        end_date: endDateParam,
        search: filters.search || undefined
      });

      if (res.success && res.data) {
        setCoupons(res.data.coupons || []);
        setSummary(res.data.summary);
        setPagination(res.data.pagination);
      } else {
        setError(res.message || 'Error loading coupons');
      }
    } catch (err: any) {
      setError(err.message || 'Failed to connect to coupon server');
    } finally {
      setLoading(false);
    }
  };

  const validateDateFilters = (): boolean => {
    if (dateFilter === 'custom') {
      if (!customDate) {
        setDateFilterError('Please select a custom date.');
        return false;
      }
    } else if (dateFilter === 'custom_range') {
      if (!fromDate || !toDate) {
        setDateFilterError('Please select both From Date and To Date.');
        return false;
      }
      if (fromDate > toDate) {
        setDateFilterError('From Date cannot be after To Date.');
        return false;
      }
    }
    setDateFilterError(null);
    return true;
  };

  const isInitialMount = useRef(true);
  const skipNextDebounce = useRef(false);

  const applyFilters = (overrides?: Partial<typeof appliedFilters>) => {
    const curStatus = overrides?.status !== undefined ? overrides.status : statusFilter;
    const curTerritory = overrides?.territory !== undefined ? overrides.territory : territoryFilter;
    const curDateFilter = overrides?.dateFilter !== undefined ? overrides.dateFilter : dateFilter;
    const curCustomDate = overrides?.customDate !== undefined ? overrides.customDate : customDate;
    const curFromDate = overrides?.fromDate !== undefined ? overrides.fromDate : fromDate;
    const curToDate = overrides?.toDate !== undefined ? overrides.toDate : toDate;
    const curSearch = overrides?.search !== undefined ? overrides.search : searchInput.trim();

    // Validate dates before triggering API
    if (curDateFilter === 'custom') {
      if (!curCustomDate) {
        return; // Incomplete custom date: do not trigger API
      }
    } else if (curDateFilter === 'custom_range') {
      if (!curFromDate || !curToDate) {
        return; // Incomplete date range: do not trigger API
      }
      if (curFromDate > curToDate) {
        setDateFilterError('From Date cannot be after To Date.');
        return;
      }
    }

    setDateFilterError(null);

    const nextFilters = {
      status: curStatus,
      territory: curTerritory,
      dateFilter: curDateFilter,
      customDate: curCustomDate,
      fromDate: curFromDate,
      toDate: curToDate,
      search: curSearch
    };

    setAppliedSearch(curSearch);
    setAppliedFilters(nextFilters);
    loadCoupons(1, nextFilters);
  };

  // 400ms debounced search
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
      if (searchInput.trim() !== appliedSearch) {
        applyFilters({ search: searchInput.trim() });
      }
    }, 400);

    return () => clearTimeout(timer);
  }, [searchInput]);

  const handleApplyFilter = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    applyFilters();
  };

  const handleResetFilters = () => {
    skipNextDebounce.current = true;
    setStatusFilter('');
    setTerritoryFilter('all');
    setDateFilter('all');
    setCustomDate('');
    setFromDate('');
    setToDate('');
    setDateFilterError(null);
    setSearchInput('');
    setAppliedSearch('');

    const emptyFilters = {
      status: '',
      territory: 'all',
      dateFilter: 'all',
      customDate: '',
      fromDate: '',
      toDate: '',
      search: ''
    };

    setAppliedFilters(emptyFilters);
    loadCoupons(1, emptyFilters);
  };

  const handleExportExcel = async () => {
    if (exporting) return;

    if (!validateDateFilters()) {
      return;
    }

    setExporting(true);
    setExportError('');
    setError('');

    try {
      let dateParam: string | undefined = undefined;
      let startDateParam: string | undefined = undefined;
      let endDateParam: string | undefined = undefined;

      if (appliedFilters.dateFilter === 'custom') {
        dateParam = appliedFilters.customDate || undefined;
      } else if (appliedFilters.dateFilter === 'custom_range') {
        startDateParam = appliedFilters.fromDate || undefined;
        endDateParam = appliedFilters.toDate || undefined;
      }

      await exportHierarchyCouponsExcel({
        status: appliedFilters.status || undefined,
        location_id: appliedFilters.territory !== 'all' ? appliedFilters.territory : undefined,
        date_filter: appliedFilters.dateFilter !== 'all' ? appliedFilters.dateFilter : undefined,
        date: dateParam,
        start_date: startDateParam,
        end_date: endDateParam,
        search: appliedFilters.search || undefined
      });

      setSuccessMessage('Coupons report exported to Excel successfully!');
      setTimeout(() => setSuccessMessage(''), 5000);
    } catch (err: any) {
      setExportError(err.message || 'Failed to export coupons report to Excel');
    } finally {
      setExporting(false);
    }
  };

  const hasActiveFilters = Boolean(
    statusFilter ||
    territoryFilter !== 'all' ||
    dateFilter !== 'all' ||
    customDate ||
    fromDate ||
    toDate ||
    searchInput.trim() ||
    appliedSearch
  );

  // Friendly description of active date filter
  const activeDateBannerText = useMemo(() => {
    if (appliedFilters.dateFilter === 'today') {
      return `Today (${formatISTDate(getTodayIST())})`;
    }
    if (appliedFilters.dateFilter === 'yesterday') {
      return `Yesterday (${formatISTDate(getYesterdayIST())})`;
    }
    if (appliedFilters.dateFilter === 'custom' && appliedFilters.customDate) {
      return formatISTDate(appliedFilters.customDate);
    }
    if (appliedFilters.dateFilter === 'custom_range' && appliedFilters.fromDate && appliedFilters.toDate) {
      return `${formatISTDate(appliedFilters.fromDate)} to ${formatISTDate(appliedFilters.toDate)}`;
    }
    return null;
  }, [appliedFilters]);

  // Selected territory name
  const selectedTerritoryName = useMemo(() => {
    if (appliedFilters.territory === 'all') return 'All Territories';
    const match = locations.find((l) => String(l.id) === String(appliedFilters.territory));
    return match ? match.location_name : `Territory #${appliedFilters.territory}`;
  }, [appliedFilters.territory, locations]);

  return (
    <div className="space-y-5">
      {/* ── Alerts ── */}
      {successMessage && (
        <Alert type="success" title="Success">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{successMessage}</span>
          </div>
        </Alert>
      )}

      {exportError && (
        <Alert type="error" title="Export Error">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
            <span>{exportError}</span>
          </div>
        </Alert>
      )}

      {error && (
        <Alert type="error" title="Error Loading Coupons">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
            <span>{error}</span>
          </div>
        </Alert>
      )}

      {/* ── Summary Cards ── */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">
        {/* Total Coupons */}
        <Card className="p-4 sm:p-5 flex flex-col justify-between border border-slate-200/80 shadow-xs hover:border-slate-300 transition-all bg-white rounded-xl">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider truncate">Total Coupons</p>
              <h4 className="text-2xl font-extrabold text-[#0B1F3A] tracking-tight">
                {(summary?.total ?? 0).toLocaleString()}
              </h4>
            </div>
            <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-blue-50/80 border border-blue-100/80 text-[#1557B0]">
              <Layers className="w-5 h-5" />
            </div>
          </div>
          <p className="text-xs text-slate-500 mt-2.5 pt-2.5 border-t border-slate-100 font-medium truncate">
            All authorized territory coupons
          </p>
        </Card>

        {/* Assigned to Customer */}
        <Card className="p-4 sm:p-5 flex flex-col justify-between border border-slate-200/80 shadow-xs hover:border-slate-300 transition-all bg-white rounded-xl">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider truncate">Assigned to Customer</p>
              <h4 className="text-2xl font-extrabold text-[#0B1F3A] tracking-tight">
                {(summary?.assigned ?? 0).toLocaleString()}
              </h4>
            </div>
            <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-emerald-50/80 border border-emerald-100/80 text-emerald-700">
              <CheckCircle2 className="w-5 h-5" />
            </div>
          </div>
          <p className="text-xs text-slate-500 mt-2.5 pt-2.5 border-t border-slate-100 font-medium truncate">
            Allocated to customers
          </p>
        </Card>

        {/* Generated in Shops */}
        <Card className="p-4 sm:p-5 flex flex-col justify-between border border-slate-200/80 shadow-xs hover:border-slate-300 transition-all bg-white rounded-xl">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider truncate">Generated in Shops</p>
              <h4 className="text-2xl font-extrabold text-[#0B1F3A] tracking-tight">
                {(summary?.available ?? 0).toLocaleString()}
              </h4>
            </div>
            <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-amber-50/80 border border-amber-100/80 text-[#C79A3B]">
              <Store className="w-5 h-5" />
            </div>
          </div>
          <p className="text-xs text-slate-500 mt-2.5 pt-2.5 border-t border-slate-100 font-medium truncate">
            Unassigned coupons
          </p>
        </Card>

        {/* Winning Coupons */}
        <Card className="p-4 sm:p-5 flex flex-col justify-between border border-slate-200/80 shadow-xs hover:border-slate-300 transition-all bg-white rounded-xl">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <p className="text-[11px] font-bold text-slate-500 uppercase tracking-wider truncate">Winning Coupons</p>
              <h4 className="text-2xl font-extrabold text-[#0B1F3A] tracking-tight">
                {(summary?.winners ?? 0).toLocaleString()}
              </h4>
            </div>
            <div className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0 bg-purple-50/80 border border-purple-100/80 text-purple-700">
              <Award className="w-5 h-5" />
            </div>
          </div>
          <p className="text-xs text-slate-500 mt-2.5 pt-2.5 border-t border-slate-100 font-medium truncate">
            Prize draw winners
          </p>
        </Card>
      </div>

      {/* ── Main Content Card ── */}
      <Card className="shadow-xs border border-slate-200/80 rounded-xl overflow-hidden bg-white">
        <CardHeader className="p-4 sm:p-5 pb-4 border-b border-slate-100 bg-white">
          <div className="flex flex-col gap-3.5">
            {/* Top Row: Title/Description on Left, Showing X of Y on Right */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex items-start sm:items-center gap-3">
                <div className="w-9 h-9 rounded-xl bg-blue-50/90 border border-blue-100/80 flex items-center justify-center text-[#1557B0] shrink-0">
                  <Ticket className="w-4 h-4" />
                </div>
                <div>
                  <CardTitle className="text-base font-bold text-[#0B1F3A] tracking-tight">
                    All Coupons
                  </CardTitle>
                  <p className="text-xs text-slate-500 mt-0.5 font-normal">
                    Complete coupon records for your authorized territories (both Generated and Customer-Assigned)
                  </p>
                </div>
              </div>

              {/* EXACTLY ONE Export Excel Button aligned to header top-right */}
              <div className="flex items-center gap-2 self-start sm:self-auto shrink-0">
                <Button
                  id="all-coupons-export-excel-btn"
                  type="button"
                  variant="outline"
                  onClick={handleExportExcel}
                  disabled={exporting || loading}
                  className="text-xs h-9 px-3 font-semibold border-emerald-600/30 text-emerald-800 bg-emerald-50/70 hover:bg-emerald-100/70 shadow-2xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors rounded-lg"
                  title="Export filtered coupons to Excel (.xlsx)"
                >
                  <FileSpreadsheet className={`w-3.5 h-3.5 text-emerald-700 ${exporting ? 'animate-bounce' : ''}`} />
                  <span>{exporting ? 'Exporting...' : 'Export Excel'}</span>
                </Button>
              </div>
            </div>

            {/* ── Filter Toolbar ── */}
            <form onSubmit={handleApplyFilter} className="flex flex-wrap items-center gap-2 pt-1">
              {/* 1. Search Box */}
              <div className="relative flex-1 min-w-[200px] sm:min-w-[240px]">
                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none" />
                <input
                  id="all-coupons-search-input"
                  type="text"
                  placeholder="Search code, retailer, customer..."
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  className="w-full h-9 pl-9 pr-3 text-xs border border-slate-200/90 rounded-lg bg-white text-slate-800 placeholder-slate-400 hover:border-slate-300 focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20 focus:border-[#1557B0] transition-colors shadow-2xs"
                />
              </div>

              {/* 2. Status Filter */}
              <div className="w-full sm:w-auto shrink-0">
                <select
                  id="all-coupons-status-filter"
                  value={statusFilter}
                  onChange={(e) => {
                    const val = e.target.value;
                    setStatusFilter(val);
                    applyFilters({ status: val });
                  }}
                  className="h-9 px-3 text-xs border border-slate-200/90 rounded-lg bg-white text-slate-700 hover:border-slate-300 focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20 focus:border-[#1557B0] transition-colors w-full sm:w-auto min-w-[125px] cursor-pointer shadow-2xs"
                  title="Filter by coupon status"
                >
                  <option value="">All Statuses</option>
                  <option value="Generated">Generated</option>
                  <option value="Assigned">Assigned</option>
                </select>
              </div>

              {/* 3. Territory Filter */}
              <div className="w-full sm:w-auto shrink-0">
                <select
                  id="all-coupons-territory-filter"
                  value={territoryFilter}
                  onChange={(e) => {
                    const val = e.target.value;
                    setTerritoryFilter(val);
                    applyFilters({ territory: val });
                  }}
                  className="h-9 px-3 text-xs border border-slate-200/90 rounded-lg bg-white text-slate-700 hover:border-slate-300 focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20 focus:border-[#1557B0] transition-colors w-full sm:w-auto min-w-[145px] cursor-pointer shadow-2xs"
                  title="Filter by authorized territory"
                >
                  <option value="all">All Territories</option>
                  {locations.map((loc) => (
                    <option key={loc.id} value={loc.id}>
                      {loc.location_name}
                    </option>
                  ))}
                </select>
              </div>

              {/* 4. Date Filter */}
              <div className="w-full sm:w-auto shrink-0">
                <select
                  id="all-coupons-date-filter"
                  value={dateFilter}
                  onChange={(e) => {
                    const val = e.target.value;
                    setDateFilter(val);
                    if (val === 'custom') {
                      setFromDate('');
                      setToDate('');
                      if (customDate) {
                        applyFilters({ dateFilter: val, fromDate: '', toDate: '' });
                      }
                    } else if (val === 'custom_range') {
                      setCustomDate('');
                      if (fromDate && toDate && fromDate <= toDate) {
                        applyFilters({ dateFilter: val, customDate: '' });
                      }
                    } else {
                      setCustomDate('');
                      setFromDate('');
                      setToDate('');
                      applyFilters({ dateFilter: val, customDate: '', fromDate: '', toDate: '' });
                    }
                    setDateFilterError(null);
                  }}
                  className="h-9 px-3 text-xs border border-slate-200/90 rounded-lg bg-white text-slate-700 hover:border-slate-300 focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20 focus:border-[#1557B0] transition-colors w-full sm:w-auto min-w-[135px] cursor-pointer shadow-2xs"
                  title="Filter by coupon lifecycle date"
                >
                  <option value="all">All Dates</option>
                  <option value="today">Today</option>
                  <option value="yesterday">Yesterday</option>
                  <option value="custom">Custom Date</option>
                  <option value="custom_range">Custom Date Range</option>
                </select>
              </div>

              {/* 4a. Custom Date Input */}
              {dateFilter === 'custom' && (
                <div className="w-full sm:w-auto shrink-0">
                  <input
                    id="all-coupons-custom-date"
                    type="date"
                    value={customDate}
                    onChange={(e) => {
                      const val = e.target.value;
                      setCustomDate(val);
                      setDateFilterError(null);
                      if (val) {
                        applyFilters({ customDate: val });
                      }
                    }}
                    className="h-9 px-2.5 text-xs border border-slate-200/90 rounded-lg bg-white text-slate-700 hover:border-slate-300 focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20 focus:border-[#1557B0] transition-colors w-full sm:w-[135px] cursor-pointer shadow-2xs"
                    title="Select custom date"
                  />
                </div>
              )}

              {/* 4b. Custom Date Range Inputs */}
              {dateFilter === 'custom_range' && (
                <div className="flex items-center gap-1.5 w-full sm:w-auto shrink-0">
                  <input
                    id="all-coupons-from-date"
                    type="date"
                    value={fromDate}
                    onChange={(e) => {
                      const val = e.target.value;
                      setFromDate(val);
                      if (val && toDate) {
                        if (val > toDate) {
                          setDateFilterError('From Date cannot be after To Date.');
                        } else {
                          setDateFilterError(null);
                          applyFilters({ fromDate: val });
                        }
                      } else {
                        setDateFilterError(null);
                      }
                    }}
                    className="h-9 px-2 text-xs border border-slate-200/90 rounded-lg bg-white text-slate-700 hover:border-slate-300 focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20 focus:border-[#1557B0] transition-colors flex-1 sm:w-[130px] cursor-pointer shadow-2xs"
                    title="From Date"
                  />
                  <span className="text-xs text-slate-500 font-medium shrink-0">to</span>
                  <input
                    id="all-coupons-to-date"
                    type="date"
                    value={toDate}
                    onChange={(e) => {
                      const val = e.target.value;
                      setToDate(val);
                      if (fromDate && val) {
                        if (fromDate > val) {
                          setDateFilterError('From Date cannot be after To Date.');
                        } else {
                          setDateFilterError(null);
                          applyFilters({ toDate: val });
                        }
                      } else {
                        setDateFilterError(null);
                      }
                    }}
                    className="h-9 px-2 text-xs border border-slate-200/90 rounded-lg bg-white text-slate-700 hover:border-slate-300 focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20 focus:border-[#1557B0] transition-colors flex-1 sm:w-[130px] cursor-pointer shadow-2xs"
                    title="To Date"
                  />
                </div>
              )}

              {/* Reset action (when filters are active) */}
              {hasActiveFilters && (
                <div className="flex items-center shrink-0 ml-auto sm:ml-0">
                  <Button
                    id="all-coupons-reset-btn"
                    type="button"
                    variant="outline"
                    onClick={handleResetFilters}
                    disabled={loading}
                    className="text-xs h-9 px-2.5 text-slate-600 hover:text-slate-900 border-slate-200/90 hover:bg-slate-50 shadow-2xs flex items-center justify-center gap-1 cursor-pointer rounded-lg"
                    title="Clear all filters"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset</span>
                  </Button>
                </div>
              )}
            </form>

            {/* Date Filter Validation Error Message */}
            {dateFilterError && (
              <div
                id="all-coupons-date-error"
                className="w-full text-xs text-red-600 bg-red-50 border border-red-200 px-3 py-1.5 rounded-md flex items-center gap-1.5 box-border"
              >
                <AlertCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                <span>{dateFilterError}</span>
              </div>
            )}

            {/* Active Filter Scope Indicator Banner */}
            {(activeDateBannerText || appliedFilters.status || appliedFilters.territory !== 'all' || appliedSearch) && (
              <div className="flex flex-wrap items-center gap-2 p-2.5 bg-slate-50 border border-slate-200/80 rounded-lg text-xs text-slate-600">
                <span className="font-bold text-[#0B1F3A]">Active Filters:</span>
                {appliedFilters.status && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700 font-medium">
                    Status: <strong className="text-slate-900">{appliedFilters.status.toUpperCase()}</strong>
                  </span>
                )}
                {appliedFilters.territory !== 'all' && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700 font-medium">
                    <MapPin className="w-3 h-3 text-[#1557B0]" />
                    <span>{selectedTerritoryName}</span>
                  </span>
                )}
                {activeDateBannerText && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700 font-medium">
                    <Calendar className="w-3 h-3 text-emerald-600" />
                    <span>Lifecycle Date: <strong>{activeDateBannerText}</strong></span>
                  </span>
                )}
                {appliedSearch && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-700 font-medium">
                    Search: &ldquo;{appliedSearch}&rdquo;
                  </span>
                )}
              </div>
            )}
          </div>
        </CardHeader>

        {/* ── Coupons Table Content ── */}
        <CardContent className="p-0">
          {loading ? (
            <div className="p-6 space-y-3">
              {Array.from({ length: 8 }).map((_, i) => (
                <Skeleton key={i} className="h-10 w-full" />
              ))}
            </div>
          ) : coupons.length === 0 ? (
            <EmptyState
              icon={<Ticket className="w-8 h-8 text-[#8E98A8]" />}
              title="No Coupons Found"
              description="No coupon records match the selected filters or territory scope."
              className="py-12"
            />
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="bg-[#F8FAFC] border-b border-slate-200/80">
                    <TableHead className="py-3 px-4 text-[11px] font-bold text-slate-600 uppercase tracking-wider text-left">Coupon Code</TableHead>
                    <TableHead className="py-3 px-4 text-[11px] font-bold text-slate-600 uppercase tracking-wider text-left">Retailer / Shop Name</TableHead>
                    <TableHead className="py-3 px-4 text-[11px] font-bold text-slate-600 uppercase tracking-wider text-left">Territory / Location</TableHead>
                    <TableHead className="py-3 px-4 text-[11px] font-bold text-slate-600 uppercase tracking-wider text-left">Assigned Customer</TableHead>
                    <TableHead className="py-3 px-4 text-[11px] font-bold text-slate-600 uppercase tracking-wider text-left">Customer Mobile</TableHead>
                    <TableHead className="py-3 px-4 text-[11px] font-bold text-slate-600 uppercase tracking-wider text-left">Status</TableHead>
                    <TableHead className="py-3 px-4 text-[11px] font-bold text-slate-600 uppercase tracking-wider text-left">Generated Date</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {coupons.map((coupon) => {
                    const isAssigned = coupon.status?.toUpperCase() === 'ASSIGNED' || Boolean(coupon.customer?.id);
                    const displayStatus = isAssigned ? 'ASSIGNED' : 'GENERATED';

                    return (
                      <TableRow key={coupon.id} className="hover:bg-slate-50/70 border-b border-slate-100 transition-colors">
                        {/* Coupon Code */}
                        <TableCell className="py-3 px-4">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-mono font-bold text-[#0B1F3A] bg-slate-100/90 px-2 py-0.5 rounded-md border border-slate-200/80 text-xs inline-block">
                              {coupon.serial_no || coupon.id}
                            </span>
                            {coupon.is_winner ? (
                              <Badge variant="accent" size="sm" className="font-bold inline-flex items-center gap-1 w-fit text-[10px]">
                                <Award className="w-3 h-3 text-[#C79A3B]" />
                                <span>WINNER</span>
                              </Badge>
                            ) : null}
                          </div>
                        </TableCell>

                        {/* Retailer / Shop Name */}
                        <TableCell className="py-3 px-4 text-xs font-semibold text-slate-800">
                          <span className="truncate max-w-[200px] block" title={coupon.shop?.name || ''}>
                            {coupon.shop?.name || '—'}
                          </span>
                          {coupon.bsm?.name && (
                            <span className="text-[10px] text-slate-500 font-normal truncate max-w-[200px] block" title={`Silver: ${coupon.bsm.name}`}>
                              Silver: {coupon.bsm.name}
                            </span>
                          )}
                        </TableCell>

                        {/* Territory / Location */}
                        <TableCell className="py-3 px-4 text-xs text-slate-600">
                          {coupon.location_name ? (
                            <span className="inline-flex items-center gap-1 truncate max-w-[150px]" title={coupon.location_name}>
                              <MapPin className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                              <span>{coupon.location_name}</span>
                            </span>
                          ) : (
                            '—'
                          )}
                        </TableCell>

                        {/* Customer Name */}
                        <TableCell className="py-3 px-4 text-xs text-slate-800">
                          <span className="truncate max-w-[160px] block" title={coupon.customer?.name || ''}>
                            {coupon.customer?.name || '—'}
                          </span>
                        </TableCell>

                        {/* Customer Mobile */}
                        <TableCell className="py-3 px-4 text-xs text-slate-600 font-mono">
                          {coupon.customer?.mobile || '—'}
                        </TableCell>

                        {/* Coupon Status Badge */}
                        <TableCell className="py-3 px-4">
                          {isAssigned ? (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200/70">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
                              <span>ASSIGNED</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-[#1557B0] border border-blue-200/70">
                              <span className="w-1.5 h-1.5 rounded-full bg-[#1557B0] shrink-0" />
                              <span>GENERATED</span>
                            </span>
                          )}
                        </TableCell>

                        {/* Generated Date */}
                        <TableCell className="py-3 px-4 text-xs text-slate-600 whitespace-nowrap">
                          {coupon.created_at ? formatISTDate(coupon.created_at) : '—'}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}

          {/* ── Pagination ── */}
          {pagination.totalPages > 1 && (
            <div className="p-4 border-t border-slate-100 flex items-center justify-between">
              <Pagination
                currentPage={pagination.page}
                totalPages={pagination.totalPages}
                onPageChange={(p) => loadCoupons(p, appliedFilters)}
                totalItems={pagination.total}
                pageSize={pagination.limit}
              />
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
