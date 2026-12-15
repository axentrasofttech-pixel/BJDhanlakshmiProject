import React, { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Users,
  Search,
  Calendar,
  RotateCcw,
  AlertCircle,
  X,
  FileSpreadsheet,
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
  CustomerItem,
  Pagination as IPagination,
} from '../../services/hierarchyPortalService';
import { getOperatorLoginRoute } from '../../utils/authSession';

export interface HierarchyCustomersPageProps {
  initialUser?: HierarchyCurrentUser | null;
  initialLoading?: boolean;
  initialCustomers?: CustomerItem[];
  initialPagination?: IPagination;
  initialDateFilter?: string;
  initialCustomDate?: string;
  initialFromDate?: string;
  initialToDate?: string;
}

export default function HierarchyCustomersPage({
  initialUser,
  initialLoading = false,
  initialCustomers,
  initialPagination,
  initialDateFilter = 'all',
  initialCustomDate = '',
  initialFromDate = '',
  initialToDate = '',
}: HierarchyCustomersPageProps = {}) {
  const navigate = useNavigate();

  const [user, setUser] = useState<HierarchyCurrentUser | null>(initialUser || null);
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

  // Date filters
  const [dateFilter, setDateFilter] = useState<string>(initialDateFilter);
  const [customDate, setCustomDate] = useState<string>(initialCustomDate);
  const [fromDate, setFromDate] = useState<string>(initialFromDate);
  const [toDate, setToDate] = useState<string>(initialToDate);

  const [appliedDateFilter, setAppliedDateFilter] = useState<string>(initialDateFilter);
  const [appliedCustomDate, setAppliedCustomDate] = useState<string>(initialCustomDate);
  const [appliedFromDate, setAppliedFromDate] = useState<string>(initialFromDate);
  const [appliedToDate, setAppliedToDate] = useState<string>(initialToDate);
  const [dateFilterError, setDateFilterError] = useState<string | null>(null);

  useEffect(() => {
    if (!initialUser && !initialCustomers) {
      initUser();
    }
  }, []);

  const initUser = async () => {
    try {
      const res = await getHierarchyMe();
      if (!res.success || !res.data?.user) {
        navigate(getOperatorLoginRoute());
        return;
      }
      setUser(res.data.user);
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
    setLoading(true);
    setError('');
    setExportError('');
    try {
      const res = await getHierarchyCustomers({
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
      } else {
        setError(res.message || 'Error retrieving territory customers');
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

  const isInitialMount = useRef(true);
  const skipNextDebounce = useRef(false);

  const applyFilters = (overrides?: {
    search?: string;
    dFilter?: string;
    cDate?: string;
    fDate?: string;
    tDate?: string;
  }) => {
    const curSearch = overrides?.search !== undefined ? overrides.search : searchTerm;
    const curDFilter = overrides?.dFilter !== undefined ? overrides.dFilter : dateFilter;
    const curCDate = overrides?.cDate !== undefined ? overrides.cDate : customDate;
    const curFDate = overrides?.fDate !== undefined ? overrides.fDate : fromDate;
    const curTDate = overrides?.tDate !== undefined ? overrides.tDate : toDate;

    if (curDFilter === 'custom') {
      if (!curCDate) {
        return; // Don't trigger incomplete custom date
      }
    } else if (curDFilter === 'custom_range') {
      if (!curFDate || !curTDate) {
        return; // Don't trigger incomplete date range
      }
      if (curFDate > curTDate) {
        setDateFilterError('From Date cannot be later than To Date.');
        return;
      }
    }

    setDateFilterError(null);
    setSuccessMessage('');
    setExportError('');

    setAppliedSearch(curSearch);
    setAppliedDateFilter(curDFilter);
    setAppliedCustomDate(curCDate);
    setAppliedFromDate(curFDate);
    setAppliedToDate(curTDate);

    loadCustomers(1, curSearch, curDFilter, curCDate, curFDate, curTDate);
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
      if (searchTerm.trim() !== appliedSearch) {
        applyFilters({ search: searchTerm.trim() });
      }
    }, 400);

    return () => clearTimeout(timer);
  }, [searchTerm]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    applyFilters();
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
    setSuccessMessage('');
    setExportError('');

    loadCustomers(1, '', 'all', '', '', '');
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

  const handleExportExcel = async () => {
    if (exporting) return;

    // Validate if user modified inputs without pressing Filter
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
      await exportHierarchyCustomersExcel({
        search: appliedSearch.trim() ? appliedSearch.trim() : undefined,
        date_filter: appliedDateFilter !== 'all' ? appliedDateFilter : undefined,
        date: appliedDateFilter === 'custom' && appliedCustomDate ? appliedCustomDate : undefined,
        start_date: appliedDateFilter === 'custom_range' && appliedFromDate ? appliedFromDate : undefined,
        end_date: appliedDateFilter === 'custom_range' && appliedToDate ? appliedToDate : undefined,
      });
      setSuccessMessage('Territory customers report exported to Excel successfully!');
    } catch (err: any) {
      setExportError(err.message || 'Failed to export customers to Excel');
    } finally {
      setExporting(false);
    }
  };

  const hasActiveFilters =
    appliedSearch.trim() !== '' ||
    appliedDateFilter !== 'all' ||
    searchTerm.trim() !== '' ||
    dateFilter !== 'all';

  const isZsm = user?.role === 'ZSM';

  return (
    <HierarchyDashboardLayout user={user}>
      <div className="space-y-6">
        {/* ── Page Header ── */}
        <PageHeader
          title="Territory Customers"
          subtitle="Customers linked to your territory through coupons issued by authorized merchant shops"
          actions={
            <div className="flex items-center gap-2.5 flex-wrap">
              <Button
                id="customers-refresh-btn"
                variant="outline"
                onClick={() =>
                  loadCustomers(
                    pagination.page,
                    appliedSearch,
                    appliedDateFilter,
                    appliedCustomDate,
                    appliedFromDate,
                    appliedToDate
                  )
                }
                disabled={loading || exporting}
                className="text-xs"
              >
                Refresh
              </Button>
            </div>
          }
        />

        {/* ── Alerts ── */}
        {error && (
          <Alert type="error" title="Error Loading Customers">
            {error}
          </Alert>
        )}

        {exportError && (
          <Alert id="customers-export-error-alert" type="error" title="Excel Export Failed">
            {exportError}
          </Alert>
        )}

        {successMessage && (
          <Alert id="customers-export-success-alert" type="success" title="Success">
            {successMessage}
          </Alert>
        )}

        {/* ── Filter & Search Card ── */}
        <Card>
          <CardHeader className="pb-3 border-b border-neutral-100">
            <form onSubmit={handleSearchSubmit} className="flex flex-col gap-2.5 w-full">
              {/* Filter controls flex / responsive wrapper */}
              <div className="flex flex-wrap lg:flex-nowrap items-center gap-2 w-full">
                {/* 1. Search Bar */}
                <div className="relative flex-1 min-w-[200px] w-full">
                  <Search className="w-4 h-4 text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <Input
                    id="customers-search-input"
                    placeholder="Search customers by name, mobile, or loan number..."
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

                {/* 2. Date Filter Dropdown */}
                <div className="w-full sm:w-auto shrink-0">
                  <select
                    id="customers-date-filter"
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
                    className="h-9 px-2.5 text-xs border border-slate-300 rounded-md bg-white text-slate-700 hover:border-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20 focus:border-[#1557B0] transition-colors w-full sm:w-auto min-w-[135px] cursor-pointer"
                    title="Filter customer coupon assignments by date"
                  >
                    <option value="all">All Dates</option>
                    <option value="today">Today</option>
                    <option value="yesterday">Yesterday</option>
                    <option value="custom">Custom Date</option>
                    <option value="custom_range">Custom Date Range</option>
                  </select>
                </div>

                {/* 3a. Custom Date Input (shown only if custom selected) */}
                {dateFilter === 'custom' && (
                  <div className="w-full sm:w-auto shrink-0">
                    <input
                      id="customers-custom-date-input"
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

                {/* 3b. Custom Date Range Inputs (shown only if custom_range selected) */}
                {dateFilter === 'custom_range' && (
                  <div className="flex items-center gap-1.5 w-full sm:w-auto shrink-0">
                    <input
                      id="customers-from-date-input"
                      type="date"
                      value={fromDate}
                      onChange={(e) => {
                        const val = e.target.value;
                        setFromDate(val);
                        if (val && toDate) {
                          if (val > toDate) {
                            setDateFilterError('From Date cannot be later than To Date.');
                          } else {
                            setDateFilterError(null);
                            applyFilters({ fDate: val });
                          }
                        } else {
                          setDateFilterError(null);
                        }
                      }}
                      className="h-9 px-2 text-xs border border-slate-300 rounded-md bg-white text-slate-700 hover:border-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20 focus:border-[#1557B0] transition-colors flex-1 sm:w-[130px] cursor-pointer"
                      title="From Date"
                      placeholder="From Date"
                    />
                    <span className="text-xs text-slate-500 font-medium shrink-0">to</span>
                    <input
                      id="customers-to-date-input"
                      type="date"
                      value={toDate}
                      onChange={(e) => {
                        const val = e.target.value;
                        setToDate(val);
                        if (fromDate && val) {
                          if (fromDate > val) {
                            setDateFilterError('From Date cannot be later than To Date.');
                          } else {
                            setDateFilterError(null);
                            applyFilters({ tDate: val });
                          }
                        } else {
                          setDateFilterError(null);
                        }
                      }}
                      className="h-9 px-2 text-xs border border-slate-300 rounded-md bg-white text-slate-700 hover:border-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20 focus:border-[#1557B0] transition-colors flex-1 sm:w-[130px] cursor-pointer"
                      title="To Date"
                      placeholder="To Date"
                    />
                  </div>
                )}

                {/* 4. Reset Action Button */}
                {hasActiveFilters && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                      id="customers-reset-btn"
                      type="button"
                      variant="outline"
                      onClick={handleClearFilters}
                      disabled={loading}
                      className="text-xs h-9 px-2.5 text-slate-600 hover:text-slate-900 border-slate-300 shadow-xs flex items-center justify-center gap-1 cursor-pointer"
                      title="Clear all active filters"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Reset</span>
                    </Button>
                  </div>
                )}

                {/* 5. In-filter Export Excel Button (Requirement 1: clearly visible near search & filter controls) */}
                <div className="shrink-0">
                  <Button
                    id="card-export-customers-excel-btn"
                    type="button"
                    variant="outline"
                    onClick={handleExportExcel}
                    disabled={exporting || loading}
                    className="text-xs h-9 px-3 font-semibold border-emerald-600/40 text-emerald-800 bg-emerald-50/60 hover:bg-emerald-100/60 shadow-xs flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
                    title="Export matching territory customer records to Excel (.xlsx)"
                  >
                    <FileSpreadsheet className={`w-3.5 h-3.5 text-emerald-700 ${exporting ? 'animate-bounce' : ''}`} />
                    <span>{exporting ? 'Exporting...' : 'Export Excel'}</span>
                  </Button>
                </div>
              </div>

              {/* Date Filter Validation Error Message */}
              {dateFilterError && (
                <div
                  id="customers-date-filter-error"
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
                  <span className="font-semibold shrink-0">Active Date Filter:</span>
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
                  id="customers-clear-date-filter-btn"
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
                    ? 'No customers match the specified filters or date range.'
                    : 'No customers have been registered or issued coupons through shops in your territory yet.'
                }
                actionLabel={hasActiveFilters ? 'Reset Filters' : undefined}
                onAction={hasActiveFilters ? handleClearFilters : undefined}
                className="py-12"
              />
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="text-xs">Customer Name</TableHead>
                      <TableHead className="text-xs">Mobile Number</TableHead>
                      <TableHead className="text-xs">Loan Number(s)</TableHead>
                      <TableHead className="text-xs">Assigned to Customer</TableHead>
                      <TableHead className="text-xs">Retailer / Shop</TableHead>
                      <TableHead className="text-xs">Registered Date</TableHead>
                      <TableHead className="text-xs text-center">Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {customers.map((cust) => (
                      <TableRow key={cust.id}>
                        <TableCell className="font-bold text-neutral-900 text-xs">
                          {cust.name}
                        </TableCell>
                        <TableCell className="text-xs font-mono text-neutral-700">
                          {cust.mobile}
                        </TableCell>
                        <TableCell className="text-xs font-mono text-neutral-700">
                          {cust.loan_numbers || cust.loan_number || '—'}
                        </TableCell>
                        <TableCell>
                          <Badge variant="primary" size="sm" className="font-semibold">
                            {cust.total_coupons} Coupons
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs text-neutral-700 max-w-[180px] truncate" title={cust.shop_names || undefined}>
                          {cust.shop_names || '—'}
                        </TableCell>
                        <TableCell className="text-xs text-neutral-500">
                          {formatISTDate(cust.created_at)}
                        </TableCell>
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
