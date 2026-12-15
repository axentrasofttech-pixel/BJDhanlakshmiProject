import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import {
  MapPin,
  Store,
  Users,
  Ticket,
  Clock,
  Search,
  RotateCw,
  RotateCcw,
  ChevronLeft,
  ChevronRight,
  ArrowLeft,
  ArrowRight,
  IndianRupee,
  Phone,
  Copy,
  Check,
  X,
  Calendar,
  Download,
  AlertCircle
} from 'lucide-react';

import {
  getHierarchyCouponDistributionLocations,
  getHierarchyCouponDistributionRetailers,
  getHierarchyCouponDistributionCustomers,
  LocationDistributionItem,
  RetailerDistributionItem,
  CustomerCouponAssignmentItem,
  DistributionSummary,
  CustomerSummary
} from '../../../services/hierarchyPortalService';
import { formatISTDate } from '../../../utils/timezone';

export const HierarchyCouponDistributionView: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();

  // Route extraction:
  // Level 3: /hierarchy/coupons/distribution/location/:locationId/retailer/:retailerId
  // Level 2: /hierarchy/coupons/distribution/location/:locationId
  // Level 1: /hierarchy/coupons/distribution (or /hierarchy/coupons)
  const retMatch = location.pathname.match(/\/hierarchy\/coupons\/distribution\/location\/([^/]+)\/retailer\/([^/]+)/);
  const locMatch = location.pathname.match(/\/hierarchy\/coupons\/distribution\/location\/([^/]+)/);

  const routeLocationId = locMatch ? locMatch[1] : null;
  const routeRetailerId = retMatch ? retMatch[2] : null;

  const currentLevel: 1 | 2 | 3 = retMatch ? 3 : (locMatch ? 2 : 1);

  // -------------------------------------------------------------
  // DATE FILTER STATE (Synchronized with URL params)
  // -------------------------------------------------------------
  type DateFilterType = 'all' | 'today' | 'yesterday' | 'custom' | 'custom_range';

  const queryParams = useMemo(() => new URLSearchParams(location.search), [location.search]);
  const initialDateFilter = (queryParams.get('date_filter') || 'all') as DateFilterType;
  const initialCustomDate = queryParams.get('date') || '';
  const initialFromDate = queryParams.get('start_date') || queryParams.get('from_date') || '';
  const initialToDate = queryParams.get('end_date') || queryParams.get('to_date') || '';

  const [dateFilter, setDateFilter] = useState<DateFilterType>(initialDateFilter);
  const [customDate, setCustomDate] = useState<string>(initialCustomDate);
  const [fromDate, setFromDate] = useState<string>(initialFromDate);
  const [toDate, setToDate] = useState<string>(initialToDate);

  const [appliedDateFilter, setAppliedDateFilter] = useState<DateFilterType>(initialDateFilter);
  const [appliedCustomDate, setAppliedCustomDate] = useState<string>(initialCustomDate);
  const [appliedFromDate, setAppliedFromDate] = useState<string>(initialFromDate);
  const [appliedToDate, setAppliedToDate] = useState<string>(initialToDate);

  const [dateFilterError, setDateFilterError] = useState<string | null>(null);
  const [exportingExcel, setExportingExcel] = useState<boolean>(false);

  // Keep internal state aligned if URL query changes externally
  useEffect(() => {
    const sp = new URLSearchParams(location.search);
    const df = (sp.get('date_filter') || 'all') as DateFilterType;
    const cd = sp.get('date') || '';
    const fd = sp.get('start_date') || sp.get('from_date') || '';
    const td = sp.get('end_date') || sp.get('to_date') || '';

    if (df !== appliedDateFilter || cd !== appliedCustomDate || fd !== appliedFromDate || td !== appliedToDate) {
      setDateFilter(df);
      setCustomDate(cd);
      setFromDate(fd);
      setToDate(td);
      setAppliedDateFilter(df);
      setAppliedCustomDate(cd);
      setAppliedFromDate(fd);
      setAppliedToDate(td);
      setDateFilterError(null);
    }
  }, [location.search]);

  // Synchronize active date filter to URL
  const syncDateFilterToUrl = useCallback((
    dFilter: DateFilterType,
    cDate: string,
    fDate: string,
    tDate: string
  ) => {
    const sp = new URLSearchParams(location.search);
    if (dFilter && dFilter !== 'all') {
      sp.set('date_filter', dFilter);
      if (dFilter === 'custom' && cDate) {
        sp.set('date', cDate);
        sp.delete('start_date');
        sp.delete('end_date');
        sp.delete('from_date');
        sp.delete('to_date');
      } else if (dFilter === 'custom_range' && fDate && tDate) {
        sp.delete('date');
        sp.set('start_date', fDate);
        sp.set('end_date', tDate);
      } else {
        sp.delete('date');
        sp.delete('start_date');
        sp.delete('end_date');
        sp.delete('from_date');
        sp.delete('to_date');
      }
    } else {
      sp.delete('date_filter');
      sp.delete('date');
      sp.delete('start_date');
      sp.delete('end_date');
      sp.delete('from_date');
      sp.delete('to_date');
    }
    const qs = sp.toString();
    navigate(`${location.pathname}${qs ? `?${qs}` : ''}`, { replace: true });
  }, [location.pathname, location.search, navigate]);

  const getDateFilterLabel = (
    filter: DateFilterType,
    cDate?: string,
    fDate?: string,
    tDate?: string
  ) => {
    if (filter === 'today') return 'Today';
    if (filter === 'yesterday') return 'Yesterday';
    if (filter === 'custom' && cDate) return formatISTDate(cDate);
    if (filter === 'custom_range') {
      if (fDate && tDate) {
        return fDate === tDate
          ? formatISTDate(fDate)
          : `${formatISTDate(fDate)} to ${formatISTDate(tDate)}`;
      }
      return 'Custom Date Range';
    }
    return 'All Dates';
  };

  const applyDateFilters = (
    nextFilter = dateFilter,
    nextCustom = customDate,
    nextFrom = fromDate,
    nextTo = toDate
  ) => {
    if (nextFilter === 'custom') {
      if (!nextCustom) {
        return;
      }
    } else if (nextFilter === 'custom_range') {
      if (!nextFrom || !nextTo) {
        return;
      }
      if (nextFrom > nextTo) {
        setDateFilterError('From Date cannot be later than To Date.');
        return;
      }
    }

    setDateFilterError(null);
    setAppliedDateFilter(nextFilter);
    setAppliedCustomDate(nextCustom);
    setAppliedFromDate(nextFrom);
    setAppliedToDate(nextTo);
    setLocationPage(1);
    setRetailerPage(1);
    setCustomerPage(1);
    syncDateFilterToUrl(nextFilter, nextCustom, nextFrom, nextTo);
  };

  const handleApplyDateFilter = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    applyDateFilters();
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
    setLocationPage(1);
    setRetailerPage(1);
    setCustomerPage(1);
    syncDateFilterToUrl('all', '', '', '');
  };

  const handleClearAllFilters = () => {
    setLocationSearch('');
    setRetailerSearch('');
    setCustomerSearch('');
    handleClearDateFilter();
  };

  // -------------------------------------------------------------
  // LEVEL 1 STATE: Location Summary
  // -------------------------------------------------------------
  const [locations, setLocations] = useState<LocationDistributionItem[]>([]);
  const [level1Summary, setLevel1Summary] = useState<DistributionSummary>({
    total_coupons: 0,
    assigned_coupons: 0,
    unassigned_coupons: 0
  });
  const [loadingLocations, setLoadingLocations] = useState<boolean>(true);
  const [locationSearch, setLocationSearch] = useState<string>('');
  const [locationPage, setLocationPage] = useState<number>(1);
  const locationPageSize = 15;

  // -------------------------------------------------------------
  // LEVEL 2 STATE: Retailer Distribution
  // -------------------------------------------------------------
  const [retailers, setRetailers] = useState<RetailerDistributionItem[]>([]);
  const [level2LocationName, setLevel2LocationName] = useState<string>('');
  const [level2Summary, setLevel2Summary] = useState<DistributionSummary>({
    total_coupons: 0,
    assigned_coupons: 0,
    unassigned_coupons: 0
  });
  const [loadingRetailers, setLoadingRetailers] = useState<boolean>(false);
  const [retailerSearch, setRetailerSearch] = useState<string>('');
  const [debouncedRetailerSearch, setDebouncedRetailerSearch] = useState<string>('');
  const [retailerPage, setRetailerPage] = useState<number>(1);
  const retailerPageSize = 15;

  // -------------------------------------------------------------
  // LEVEL 3 STATE: Customer Coupon List
  // -------------------------------------------------------------
  const [customers, setCustomers] = useState<CustomerCouponAssignmentItem[]>([]);
  const [customerRetailerInfo, setCustomerRetailerInfo] = useState<{
    id: number;
    shop_name: string;
    owner_name: string;
    contact_no: string;
    location_name: string;
  } | null>(null);
  const [level3Summary, setLevel3Summary] = useState<CustomerSummary>({
    total_customer_coupons: 0,
    total_customers: 0,
    total_coupon_value: 0
  });
  const [loadingCustomers, setLoadingCustomers] = useState<boolean>(false);
  const [customerSearch, setCustomerSearch] = useState<string>('');
  const [debouncedCustomerSearch, setDebouncedCustomerSearch] = useState<string>('');
  const [customerPage, setCustomerPage] = useState<number>(1);
  const customerPageSize = 15;
  const [copiedCouponId, setCopiedCouponId] = useState<string | null>(null);

  // Common Error state
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Debounce Retailer Search
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedRetailerSearch(retailerSearch);
      setRetailerPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [retailerSearch]);

  // Debounce Customer Search
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedCustomerSearch(customerSearch);
      setCustomerPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [customerSearch]);

  // Handle Copy to Clipboard
  const handleCopyCode = (code: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    navigator.clipboard.writeText(code);
    setCopiedCouponId(code);
    setTimeout(() => setCopiedCouponId(null), 2000);
  };

  // -------------------------------------------------------------
  // FETCH LEVEL 1: LOCATIONS
  // -------------------------------------------------------------
  const fetchLocations = useCallback(async (
    dFilter: DateFilterType = appliedDateFilter,
    cDate: string = appliedCustomDate,
    fDate: string = appliedFromDate,
    tDate: string = appliedToDate
  ) => {
    setLoadingLocations(true);
    setErrorMessage(null);
    try {
      const res = await getHierarchyCouponDistributionLocations({
        date_filter: dFilter,
        date: dFilter === 'custom' ? cDate : undefined,
        start_date: dFilter === 'custom_range' ? fDate : undefined,
        end_date: dFilter === 'custom_range' ? tDate : undefined
      });
      if (!res.success) {
        throw new Error(res.message || 'Failed to load territory distribution.');
      }
      if (res.data) {
        setLocations(res.data.locations || []);
        if (res.data.summary) {
          setLevel1Summary(res.data.summary);
        }
      }
    } catch (err: any) {
      console.error('Error fetching hierarchy locations:', err);
      setErrorMessage(err.message || 'Failed to load territory distribution.');
    } finally {
      setLoadingLocations(false);
    }
  }, [appliedDateFilter, appliedCustomDate, appliedFromDate, appliedToDate]);

  // -------------------------------------------------------------
  // FETCH LEVEL 2: RETAILERS FOR LOCATION
  // -------------------------------------------------------------
  const fetchRetailers = useCallback(async (
    locId: string,
    search: string = '',
    dFilter: DateFilterType = appliedDateFilter,
    cDate: string = appliedCustomDate,
    fDate: string = appliedFromDate,
    tDate: string = appliedToDate
  ) => {
    setLoadingRetailers(true);
    setErrorMessage(null);
    try {
      const res = await getHierarchyCouponDistributionRetailers(locId, {
        search,
        date_filter: dFilter,
        date: dFilter === 'custom' ? cDate : undefined,
        start_date: dFilter === 'custom_range' ? fDate : undefined,
        end_date: dFilter === 'custom_range' ? tDate : undefined
      });
      if (!res.success) {
        throw new Error(res.message || 'Failed to load retailer distribution.');
      }
      if (res.data) {
        setRetailers(res.data.retailers || []);
        setLevel2LocationName(res.data.location?.name || 'Territory');
        if (res.data.summary) {
          setLevel2Summary(res.data.summary);
        }
      }
    } catch (err: any) {
      console.error('Error fetching hierarchy retailers:', err);
      setErrorMessage(err.message || 'Failed to load retailer distribution.');
    } finally {
      setLoadingRetailers(false);
    }
  }, [appliedDateFilter, appliedCustomDate, appliedFromDate, appliedToDate]);

  // -------------------------------------------------------------
  // FETCH LEVEL 3: CUSTOMERS FOR RETAILER
  // -------------------------------------------------------------
  const fetchCustomers = useCallback(async (
    retId: string,
    search: string = '',
    dFilter: DateFilterType = appliedDateFilter,
    cDate: string = appliedCustomDate,
    fDate: string = appliedFromDate,
    tDate: string = appliedToDate
  ) => {
    setLoadingCustomers(true);
    setErrorMessage(null);
    try {
      const res = await getHierarchyCouponDistributionCustomers(Number(retId), {
        search,
        date_filter: dFilter,
        date: dFilter === 'custom' ? cDate : undefined,
        start_date: dFilter === 'custom_range' ? fDate : undefined,
        end_date: dFilter === 'custom_range' ? tDate : undefined
      });
      if (!res.success) {
        throw new Error(res.message || 'Failed to load customer coupons.');
      }
      if (res.data) {
        setCustomers(res.data.customers || []);
        if (res.data.retailer) {
          setCustomerRetailerInfo(res.data.retailer);
        }
        if (res.data.summary) {
          setLevel3Summary(res.data.summary);
        }
      }
    } catch (err: any) {
      console.error('Error fetching hierarchy customers:', err);
      setErrorMessage(err.message || 'Failed to load customer coupons.');
    } finally {
      setLoadingCustomers(false);
    }
  }, [appliedDateFilter, appliedCustomDate, appliedFromDate, appliedToDate]);

  // Level-based Fetch Trigger
  useEffect(() => {
    if (currentLevel === 1) {
      fetchLocations(appliedDateFilter, appliedCustomDate, appliedFromDate, appliedToDate);
    } else if (currentLevel === 2 && routeLocationId) {
      fetchRetailers(routeLocationId, debouncedRetailerSearch, appliedDateFilter, appliedCustomDate, appliedFromDate, appliedToDate);
    } else if (currentLevel === 3 && routeRetailerId) {
      fetchCustomers(routeRetailerId, debouncedCustomerSearch, appliedDateFilter, appliedCustomDate, appliedFromDate, appliedToDate);
    }
  }, [
    currentLevel,
    routeLocationId,
    routeRetailerId,
    debouncedRetailerSearch,
    debouncedCustomerSearch,
    appliedDateFilter,
    appliedCustomDate,
    appliedFromDate,
    appliedToDate,
    fetchLocations,
    fetchRetailers,
    fetchCustomers
  ]);

  // Excel Export Handler (Territory Breakdown)
  const handleExportExcel = async () => {
    setExportingExcel(true);
    try {
      const ExcelJS = (await import('exceljs')).default;
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('Coupon Distribution');

      const dateLabel = getDateFilterLabel(appliedDateFilter, appliedCustomDate, appliedFromDate, appliedToDate);

      // Title & metadata
      worksheet.mergeCells('A1:E1');
      worksheet.getCell('A1').value = 'DhanLakshmi - Territory Coupon Distribution';
      worksheet.getCell('A1').font = { size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
      worksheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B1F3A' } };
      worksheet.getCell('A1').alignment = { vertical: 'middle', horizontal: 'center' };
      worksheet.getRow(1).height = 28;

      worksheet.mergeCells('A2:E2');
      worksheet.getCell('A2').value = `Date Filter: ${dateLabel} | Total Territories: ${filteredLocations.length}`;
      worksheet.getCell('A2').font = { size: 10, italic: true, color: { argb: 'FF475569' } };
      worksheet.getCell('A2').alignment = { vertical: 'middle', horizontal: 'center' };
      worksheet.getRow(2).height = 20;

      // Header row
      worksheet.getRow(3).values = [
        'Territory / Location',
        'Total Coupons',
        appliedDateFilter !== 'all' ? `Assigned to Customer (${dateLabel})` : 'Assigned to Customer',
        'Unassigned Coupons (Current Inventory)',
        'Assignment Rate %'
      ];
      worksheet.getRow(3).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      worksheet.getRow(3).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1557B0' } };
      worksheet.getRow(3).height = 24;

      filteredLocations.forEach((loc) => {
        worksheet.addRow([
          loc.location_name,
          loc.total_coupons,
          loc.assigned_coupons,
          loc.unassigned_coupons,
          `${loc.assignment_rate.toFixed(2)}%`
        ]);
      });

      // Total row
      const totalRow = worksheet.addRow([
        'Total',
        level1Summary.total_coupons,
        level1Summary.assigned_coupons,
        level1Summary.unassigned_coupons,
        level1Summary.total_coupons > 0 ? `${((level1Summary.assigned_coupons / level1Summary.total_coupons) * 100).toFixed(2)}%` : '0.00%'
      ]);
      totalRow.font = { bold: true };
      totalRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };

      worksheet.columns = [
        { width: 32 },
        { width: 24 },
        { width: 28 },
        { width: 28 },
        { width: 18 }
      ];

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = window.URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `Coupon_Distribution_${appliedDateFilter}_${new Date().toISOString().slice(0, 10)}.xlsx`;
      anchor.click();
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      console.error('Failed to export Coupon Distribution excel:', err);
      setErrorMessage('Failed to export Excel report.');
    } finally {
      setExportingExcel(false);
    }
  };

  // Level 2 Excel Export Handler (Retailers in selected territory)
  const handleExportLevel2Excel = async () => {
    if (exportingExcel || retailers.length === 0) return;
    setExportingExcel(true);
    try {
      const ExcelJS = (await import('exceljs')).default;
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('Retailer Distribution');

      const dateLabel = getDateFilterLabel(appliedDateFilter, appliedCustomDate, appliedFromDate, appliedToDate);

      // Title & metadata
      worksheet.mergeCells('A1:G1');
      worksheet.getCell('A1').value = `DhanLakshmi - Retailer Coupon Distribution (${level2LocationName || 'Territory'})`;
      worksheet.getCell('A1').font = { size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
      worksheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B1F3A' } };
      worksheet.getCell('A1').alignment = { vertical: 'middle', horizontal: 'center' };
      worksheet.getRow(1).height = 28;

      worksheet.mergeCells('A2:G2');
      worksheet.getCell('A2').value = `Territory: ${level2LocationName || 'All'} | Date Filter: ${dateLabel} | Total Retailers: ${retailers.length}${debouncedRetailerSearch ? ` | Search: "${debouncedRetailerSearch}"` : ''}`;
      worksheet.getCell('A2').font = { size: 10, italic: true, color: { argb: 'FF475569' } };
      worksheet.getCell('A2').alignment = { vertical: 'middle', horizontal: 'center' };
      worksheet.getRow(2).height = 20;

      // Header row
      worksheet.getRow(3).values = [
        'Retailer / Shop',
        'Owner Name',
        'Mobile Number',
        'Total Coupons',
        appliedDateFilter !== 'all' ? `Assigned to Customer (${dateLabel})` : 'Assigned to Customer',
        'Unassigned Coupons',
        'Assignment Rate %'
      ];
      worksheet.getRow(3).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      worksheet.getRow(3).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1557B0' } };
      worksheet.getRow(3).height = 24;

      retailers.forEach((ret) => {
        worksheet.addRow([
          ret.shop_name,
          ret.owner_name || '—',
          ret.contact_no || '—',
          ret.total_coupons,
          ret.assigned_coupons,
          ret.unassigned_coupons,
          `${ret.assignment_rate.toFixed(2)}%`
        ]);
      });

      // Total row
      const totalRow = worksheet.addRow([
        'Total',
        '—',
        '—',
        level2Summary.total_coupons,
        level2Summary.assigned_coupons,
        level2Summary.unassigned_coupons,
        level2Summary.total_coupons > 0 ? `${((level2Summary.assigned_coupons / level2Summary.total_coupons) * 100).toFixed(2)}%` : '0.00%'
      ]);
      totalRow.font = { bold: true };
      totalRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };

      worksheet.columns = [
        { width: 32 },
        { width: 24 },
        { width: 20 },
        { width: 18 },
        { width: 28 },
        { width: 22 },
        { width: 18 }
      ];

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = window.URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `Retailer_Coupons_${(level2LocationName || 'territory').replace(/\s+/g, '_')}_${new Date().toISOString().slice(0, 10)}.xlsx`;
      anchor.click();
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      console.error('Failed to export Retailer Distribution excel:', err);
      setErrorMessage('Failed to export Retailer Distribution report.');
    } finally {
      setExportingExcel(false);
    }
  };

  // Level 3 Excel Export Handler (Customer coupons for selected retailer)
  const handleExportLevel3Excel = async () => {
    if (exportingExcel || customers.length === 0) return;
    setExportingExcel(true);
    try {
      const ExcelJS = (await import('exceljs')).default;
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('Customer Coupons');

      const dateLabel = getDateFilterLabel(appliedDateFilter, appliedCustomDate, appliedFromDate, appliedToDate);

      // Title & metadata
      worksheet.mergeCells('A1:F1');
      worksheet.getCell('A1').value = `DhanLakshmi - Customer Coupon Assignments (${customerRetailerInfo?.shop_name || 'Retailer'})`;
      worksheet.getCell('A1').font = { size: 14, bold: true, color: { argb: 'FFFFFFFF' } };
      worksheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0B1F3A' } };
      worksheet.getCell('A1').alignment = { vertical: 'middle', horizontal: 'center' };
      worksheet.getRow(1).height = 28;

      worksheet.mergeCells('A2:F2');
      worksheet.getCell('A2').value = `Shop: ${customerRetailerInfo?.shop_name || '—'} | Owner: ${customerRetailerInfo?.owner_name || '—'} | Territory: ${customerRetailerInfo?.location_name || '—'} | Date Filter: ${dateLabel} | Total Assignments: ${customers.length}`;
      worksheet.getCell('A2').font = { size: 10, italic: true, color: { argb: 'FF475569' } };
      worksheet.getCell('A2').alignment = { vertical: 'middle', horizontal: 'center' };
      worksheet.getRow(2).height = 20;

      // Header row
      worksheet.getRow(3).values = [
        'Customer Name',
        'Mobile Number',
        'Coupon Number',
        'Loan Number',
        'Coupon Amount',
        'Territory'
      ];
      worksheet.getRow(3).font = { bold: true, color: { argb: 'FFFFFFFF' } };
      worksheet.getRow(3).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1557B0' } };
      worksheet.getRow(3).height = 24;

      customers.forEach((c) => {
        worksheet.addRow([
          c.customer_name,
          c.customer_mobile,
          c.coupon_number,
          c.loan_number || '—',
          c.coupon_amount ? Number(c.coupon_amount) : 0,
          c.territory_name || customerRetailerInfo?.location_name || '—'
        ]);
      });

      // Total row
      const totalRow = worksheet.addRow([
        `Total (${customers.length} coupons)`,
        '—',
        '—',
        '—',
        Number(level3Summary.total_coupon_value) || 0,
        '—'
      ]);
      totalRow.font = { bold: true };
      totalRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };

      worksheet.columns = [
        { width: 28 },
        { width: 20 },
        { width: 22 },
        { width: 22 },
        { width: 18 },
        { width: 22 }
      ];

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const url = window.URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `Customer_Coupons_${(customerRetailerInfo?.shop_name || 'shop').replace(/\s+/g, '_')}_${new Date().toISOString().slice(0, 10)}.xlsx`;
      anchor.click();
      window.URL.revokeObjectURL(url);
    } catch (err: any) {
      console.error('Failed to export Customer Coupons excel:', err);
      setErrorMessage('Failed to export Customer Coupons report.');
    } finally {
      setExportingExcel(false);
    }
  };

  // -------------------------------------------------------------
  // FILTERED & PAGINATED DATA
  // -------------------------------------------------------------

  // Level 1: Filtered Locations
  const filteredLocations = useMemo(() => {
    let list = locations;
    if (locationSearch.trim()) {
      const q = locationSearch.trim().toLowerCase();
      list = list.filter(loc => loc.location_name.toLowerCase().includes(q));
    }
    return list;
  }, [locations, locationSearch]);

  const locationTotalPages = Math.max(1, Math.ceil(filteredLocations.length / locationPageSize));
  const paginatedLocations = useMemo(() => {
    const start = (locationPage - 1) * locationPageSize;
    return filteredLocations.slice(start, start + locationPageSize);
  }, [filteredLocations, locationPage]);

  // Level 2: Paginated Retailers
  const retailerTotalPages = Math.max(1, Math.ceil(retailers.length / retailerPageSize));
  const paginatedRetailers = useMemo(() => {
    const start = (retailerPage - 1) * retailerPageSize;
    return retailers.slice(start, start + retailerPageSize);
  }, [retailers, retailerPage]);

  // Level 3: Customer Coupon Counts Map (for customer grouping clarity)
  const customerCouponCounts = useMemo(() => {
    const map = new Map<number, number>();
    customers.forEach(item => {
      map.set(item.customer_id, (map.get(item.customer_id) || 0) + 1);
    });
    return map;
  }, [customers]);

  // Level 3: Paginated Customers
  const customerTotalPages = Math.max(1, Math.ceil(customers.length / customerPageSize));
  const paginatedCustomers = useMemo(() => {
    const start = (customerPage - 1) * customerPageSize;
    return customers.slice(start, start + customerPageSize);
  }, [customers, customerPage]);

  return (
    <div className="space-y-4 font-sans text-slate-800 animate-in fade-in duration-200">
      {errorMessage && (
        <div className="p-4 bg-rose-50 border border-rose-200 text-rose-800 rounded-xl text-xs flex items-center justify-between font-medium">
          <div className="flex items-center gap-2">
            <span className="font-bold">Error:</span>
            <span>{errorMessage}</span>
          </div>
          <button
            onClick={() => setErrorMessage(null)}
            className="text-rose-500 hover:text-rose-800 font-bold p-1 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* ─────────────────────────────────────────────────────────────
          LEVEL 1: LOCATION / TERRITORY SUMMARY
      ───────────────────────────────────────────────────────────── */}
      {currentLevel === 1 && (
        <div className="space-y-4">
          {/* Header Card */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-gradient-to-r from-slate-50/80 via-white to-slate-50/80">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-[#0B1F3A] text-[#C79A3B] flex items-center justify-center font-bold shadow-xs">
                  <MapPin className="w-5 h-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-base sm:text-lg font-black text-slate-900 tracking-tight">
                      Coupon Distribution
                    </h2>
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#1557B0]/10 text-[#1557B0] border border-[#1557B0]/20">
                      Authoritative
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    View coupon distribution by territory, retailer, and customer.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 self-start sm:self-auto">
                <button
                  type="button"
                  onClick={() => fetchLocations()}
                  disabled={loadingLocations}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-200 hover:border-slate-300 text-slate-700 rounded-lg text-xs font-semibold shadow-xs hover:bg-slate-50 transition-all cursor-pointer disabled:opacity-50"
                  title="Refresh location distribution"
                >
                  <RotateCw className={`w-3.5 h-3.5 ${loadingLocations ? 'animate-spin text-[#1557B0]' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>
            </div>

            <div className="p-4 sm:p-5 space-y-4">
              {/* 3 KPI Summary Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {/* 1. TOTAL COUPONS */}
                <div className="bg-[#0B1F3A] text-white p-4 rounded-xl shadow-xs border border-[#162B4D] relative overflow-hidden min-w-0">
                  <div className="flex items-center justify-between gap-2.5 min-w-0">
                    <span className="text-[11px] font-bold text-slate-300 uppercase tracking-wider min-w-0 flex-1 break-words">
                      TOTAL COUPONS
                    </span>
                    <div className="w-7 h-7 rounded-lg bg-white/10 text-white flex items-center justify-center shrink-0">
                      <Ticket className="w-4 h-4 text-[#C79A3B]" />
                    </div>
                  </div>
                  <div className="text-2xl sm:text-3xl font-black mt-2 tracking-tight text-white">
                    {loadingLocations ? '—' : level1Summary.total_coupons.toLocaleString('en-IN')}
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1 truncate">
                    Authoritative system inventory (Retailers only)
                  </p>
                </div>

                {/* 2. ASSIGNED TO CUSTOMERS */}
                <div className="bg-white p-4 rounded-xl shadow-xs border border-blue-200 relative overflow-hidden min-w-0">
                  <div className="flex items-center justify-between gap-2.5 min-w-0">
                    <span className="text-[11px] font-bold text-[#1557B0] uppercase tracking-wider min-w-0 flex-1 break-words">
                      ASSIGNED TO CUSTOMER
                    </span>
                    <div className="w-7 h-7 rounded-lg bg-blue-50 text-[#1557B0] flex items-center justify-center shrink-0">
                      <Users className="w-4 h-4" />
                    </div>
                  </div>
                  <div className="flex items-baseline gap-2 mt-2">
                    <div className="text-2xl sm:text-3xl font-black tracking-tight text-[#1557B0]">
                      {loadingLocations ? '—' : level1Summary.assigned_coupons.toLocaleString('en-IN')}
                    </div>
                    {!loadingLocations && (
                      <span className="text-xs font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                        {level1Summary.total_coupons > 0
                          ? `${((level1Summary.assigned_coupons / level1Summary.total_coupons) * 100).toFixed(2)}%`
                          : '0.00%'}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1 truncate">
                    {appliedDateFilter !== 'all'
                      ? `Assigned: ${getDateFilterLabel(appliedDateFilter, appliedCustomDate, appliedFromDate, appliedToDate)}`
                      : 'Verified customer_coupons records'}
                  </p>
                </div>

                {/* 3. UNASSIGNED COUPONS */}
                <div className="bg-white p-4 rounded-xl shadow-xs border border-amber-200 relative overflow-hidden">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-amber-800 uppercase tracking-wider">
                      UNASSIGNED COUPONS
                    </span>
                    <div className="w-7 h-7 rounded-lg bg-amber-50 text-[#C79A3B] flex items-center justify-center">
                      <Clock className="w-4 h-4 text-[#C79A3B]" />
                    </div>
                  </div>
                  <div className="text-2xl sm:text-3xl font-black mt-2 tracking-tight text-slate-900">
                    {loadingLocations ? '—' : level1Summary.unassigned_coupons.toLocaleString('en-IN')}
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1 truncate">
                    Available in retailer shop inventory
                  </p>
                </div>
              </div>

              {/* Table Container */}
              <div className="border border-slate-200 rounded-xl overflow-hidden bg-white shadow-xs">
                {/* Table Control Bar */}
                <div className="p-3 sm:p-4 bg-slate-50/80 border-b border-slate-200">
                  <div className="flex flex-col gap-3">
                    {/* Title & Actions Row */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                          Territory Breakdown
                        </span>
                        <span className="text-xs bg-slate-200 text-slate-700 px-2 py-0.5 rounded-full font-bold">
                          {filteredLocations.length} Territories
                        </span>
                        <span className="text-xs text-[#1557B0] font-semibold hidden sm:inline">
                          (Click row to view retailers)
                        </span>
                      </div>

                      <div className="flex items-center gap-2 self-start sm:self-auto">
                        <button
                          type="button"
                          id="coupon-dist-export-excel-btn"
                          onClick={handleExportExcel}
                          disabled={exportingExcel || loadingLocations || filteredLocations.length === 0}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-200 hover:border-slate-300 text-slate-700 rounded-lg text-xs font-semibold shadow-xs hover:bg-slate-50 transition-all cursor-pointer disabled:opacity-50"
                          title="Export Territory Coupon Distribution to Excel"
                        >
                          <Download className={`w-3.5 h-3.5 ${exportingExcel ? 'animate-bounce text-[#1557B0]' : ''}`} />
                          <span>{exportingExcel ? 'Exporting...' : 'Export Excel'}</span>
                        </button>
                      </div>
                    </div>

                    {/* Filter Controls Row */}
                    <form
                      onSubmit={handleApplyDateFilter}
                      className="w-full max-w-full min-w-0 box-border grid grid-cols-2 sm:grid-cols-2 lg:flex lg:flex-row lg:items-center lg:flex-wrap gap-2"
                    >
                      {/* Search */}
                      <div className="relative col-span-2 w-full lg:flex-1 lg:min-w-[180px] min-w-0 max-w-full box-border">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          id="coupon-dist-search-input"
                          type="text"
                          value={locationSearch}
                          onChange={(e) => { setLocationSearch(e.target.value); setLocationPage(1); }}
                          placeholder="Search territories..."
                          className="w-full pl-8 pr-6 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-medium placeholder-slate-400 focus:outline-none focus:border-[#1557B0] box-border"
                        />
                        {locationSearch && (
                          <button
                            type="button"
                            onClick={() => { setLocationSearch(''); setLocationPage(1); }}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        )}
                      </div>

                      {/* Date Filter Dropdown */}
                      <select
                        id="coupon-dist-date-filter"
                        value={dateFilter}
                        onChange={(e) => {
                          const val = e.target.value as DateFilterType;
                          setDateFilter(val);
                          if (val === 'custom') {
                            const initCustom = customDate || new Date().toLocaleDateString('en-CA');
                            setCustomDate(initCustom);
                            setFromDate('');
                            setToDate('');
                            setDateFilterError(null);
                            applyDateFilters(val, initCustom, '', '');
                          } else if (val === 'custom_range') {
                            const initFrom = fromDate || new Date().toLocaleDateString('en-CA');
                            const initTo = toDate || new Date().toLocaleDateString('en-CA');
                            setFromDate(initFrom);
                            setToDate(initTo);
                            setCustomDate('');
                            setDateFilterError(null);
                            if (initFrom <= initTo) {
                              applyDateFilters(val, '', initFrom, initTo);
                            }
                          } else {
                            setCustomDate('');
                            setFromDate('');
                            setToDate('');
                            setDateFilterError(null);
                            applyDateFilters(val, '', '', '');
                          }
                        }}
                        className="h-9 px-2.5 text-xs border border-slate-300 rounded-md bg-white text-slate-700 hover:border-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20 focus:border-[#1557B0] transition-colors col-span-1 w-full lg:w-auto lg:max-w-[145px] min-w-0 max-w-full truncate box-border shrink-0 cursor-pointer"
                        title="Filter assigned coupons by date"
                      >
                        <option value="all">All Dates</option>
                        <option value="today">Today</option>
                        <option value="yesterday">Yesterday</option>
                        <option value="custom">Custom Date</option>
                        <option value="custom_range">Custom Date Range</option>
                      </select>

                      {/* Conditional Custom Date Input */}
                      {dateFilter === 'custom' && (
                        <input
                          id="coupon-dist-custom-date-input"
                          type="date"
                          value={customDate}
                          onChange={(e) => {
                            const val = e.target.value;
                            setCustomDate(val);
                            setDateFilterError(null);
                            if (val) {
                              applyDateFilters(dateFilter, val, '', '');
                            }
                          }}
                          className="h-9 px-2.5 text-xs border border-slate-300 rounded-md bg-white text-slate-700 hover:border-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20 focus:border-[#1557B0] transition-colors col-span-2 sm:col-span-1 w-full lg:w-[130px] min-w-0 max-w-full box-border shrink-0 cursor-pointer"
                          title="Select custom assignment date"
                        />
                      )}

                      {/* Conditional Custom Date Range Inputs */}
                      {dateFilter === 'custom_range' && (
                        <div className="col-span-2 sm:col-span-2 w-full lg:w-auto flex items-center gap-1.5 min-w-0 max-w-full box-border">
                          <input
                            id="coupon-dist-from-date-input"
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
                                  applyDateFilters(dateFilter, '', val, toDate);
                                }
                              } else {
                                setDateFilterError(null);
                              }
                            }}
                            className="h-9 px-2 text-xs border border-slate-300 rounded-md bg-white text-slate-700 hover:border-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20 focus:border-[#1557B0] transition-colors flex-1 lg:w-[130px] min-w-0 max-w-full box-border shrink-0 cursor-pointer"
                            title="From Date"
                            placeholder="From Date"
                          />
                          <span className="text-xs text-slate-500 font-medium shrink-0">to</span>
                          <input
                            id="coupon-dist-to-date-input"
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
                                  applyDateFilters(dateFilter, '', fromDate, val);
                                }
                              } else {
                                setDateFilterError(null);
                              }
                            }}
                            className="h-9 px-2 text-xs border border-slate-300 rounded-md bg-white text-slate-700 hover:border-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20 focus:border-[#1557B0] transition-colors flex-1 lg:w-[130px] min-w-0 max-w-full box-border shrink-0 cursor-pointer"
                            title="To Date"
                            placeholder="To Date"
                          />
                        </div>
                      )}

                      {/* Reset Button (only shown when filters active) */}
                      {(appliedDateFilter !== 'all' || dateFilter !== 'all' || locationSearch) && (
                        <div className="col-span-1 w-auto flex items-center shrink-0">
                          <button
                            type="button"
                            id="coupon-dist-reset-btn"
                            onClick={handleClearAllFilters}
                            className="h-9 px-2.5 border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 rounded-md text-xs font-semibold shadow-xs flex items-center justify-center gap-1 cursor-pointer w-auto shrink-0 transition-colors"
                            title="Reset all filters"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>Reset</span>
                          </button>
                        </div>
                      )}

                      {/* Date Filter Error Message */}
                      {dateFilterError && (
                        <div
                          id="coupon-dist-date-filter-error"
                          className="col-span-2 w-full text-xs text-red-600 bg-red-50 border border-red-200 px-3 py-1.5 rounded-md flex items-center gap-1.5 box-border"
                        >
                          <AlertCircle className="w-3.5 h-3.5 text-red-500 shrink-0" />
                          <span>{dateFilterError}</span>
                        </div>
                      )}
                    </form>
                  </div>
                </div>

                {/* Active Date Filter Notice Banner */}
                {appliedDateFilter !== 'all' && (
                  <div className="w-full max-w-full box-border px-3 sm:px-4 py-2 bg-emerald-50/80 border-b border-emerald-100 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs text-emerald-900">
                    <div className="flex items-center gap-2 min-w-0">
                      <Calendar className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                      <span className="truncate">
                        Assigned to Customer on: <strong>{getDateFilterLabel(appliedDateFilter, appliedCustomDate, appliedFromDate, appliedToDate)}</strong>. Total Coupons &amp; Unassigned Coupons remain all-time / current inventory counts.
                      </span>
                    </div>
                    <button
                      type="button"
                      id="coupon-dist-banner-clear-date-btn"
                      onClick={handleClearDateFilter}
                      className="text-emerald-700 hover:text-emerald-900 font-bold underline text-[11px] self-start sm:self-auto cursor-pointer shrink-0"
                    >
                      Clear Date Filter
                    </button>
                  </div>
                )}

                {/* Table */}
                <div className="overflow-x-auto w-full max-w-full">
                  <table className="w-full text-left border-collapse text-xs min-w-[650px]">
                    <thead>
                      <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-600 uppercase tracking-wider font-bold">
                        <th className="py-3 px-4">Location / Territory</th>
                        <th className="py-3 px-4 text-right">Total Coupons</th>
                        <th className="py-3 px-4 text-right">
                          {appliedDateFilter !== 'all'
                            ? `Assigned to Customer (${getDateFilterLabel(appliedDateFilter, appliedCustomDate, appliedFromDate, appliedToDate)})`
                            : 'Assigned to Customer'}
                        </th>
                        <th className="py-3 px-4 text-right">Unassigned</th>
                        <th className="py-3 px-4 text-right">Assignment Rate %</th>
                        <th className="py-3 px-4 text-center">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {loadingLocations ? (
                        <tr>
                          <td colSpan={6} className="py-12 text-center text-slate-400">
                            <div className="inline-flex items-center gap-2 font-medium">
                              <RotateCw className="w-4 h-4 animate-spin text-[#1557B0]" />
                              <span>Loading territory distribution...</span>
                            </div>
                          </td>
                        </tr>
                      ) : paginatedLocations.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-12 text-center text-slate-400 font-medium">
                            No territories found in your hierarchy subtree matching filters.
                          </td>
                        </tr>
                      ) : (
                        paginatedLocations.map((loc) => {
                          const targetPath = `/hierarchy/coupons/distribution/location/${loc.location_id === null ? 'unassigned' : loc.location_id}${location.search}`;
                          return (
                            <tr
                              key={loc.location_id ?? 'unassigned'}
                              onClick={() => navigate(targetPath)}
                              className="hover:bg-blue-50/40 cursor-pointer transition-colors group"
                            >
                              <td className="py-3.5 px-4 font-bold text-slate-900">
                                <div className="flex items-center gap-2">
                                  <div className={`w-6 h-6 rounded-md flex items-center justify-center shrink-0 ${
                                    loc.total_coupons > 0 ? 'bg-[#0B1F3A]/10 text-[#0B1F3A]' : 'bg-slate-100 text-slate-400'
                                  }`}>
                                    <MapPin className="w-3.5 h-3.5" />
                                  </div>
                                  <span className="group-hover:text-[#1557B0] transition-colors">
                                    {loc.location_name}
                                  </span>
                                  {loc.location_id === null && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                                      Unmapped
                                    </span>
                                  )}
                                </div>
                              </td>

                              <td className="py-3.5 px-4 text-right font-black text-slate-900">
                                {loc.total_coupons.toLocaleString('en-IN')}
                              </td>

                              <td className="py-3.5 px-4 text-right font-black text-[#1557B0]">
                                {loc.assigned_coupons > 0 ? (
                                  <span className="inline-flex items-center gap-1 font-bold px-2 py-0.5 rounded-full bg-blue-50 text-[#1557B0] border border-blue-200">
                                    {loc.assigned_coupons.toLocaleString('en-IN')}
                                  </span>
                                ) : (
                                  <span className="text-slate-400 font-medium">0</span>
                                )}
                              </td>

                              <td className="py-3.5 px-4 text-right font-semibold text-slate-700">
                                {loc.unassigned_coupons.toLocaleString('en-IN')}
                              </td>

                              <td className="py-3.5 px-4 text-right">
                                {loc.total_coupons > 0 ? (
                                  <span className={`inline-flex items-center px-2 py-0.5 rounded-full font-bold text-[11px] ${
                                    loc.assignment_rate > 0
                                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                      : 'bg-slate-100 text-slate-500'
                                  }`}>
                                    {loc.assignment_rate.toFixed(2)}%
                                  </span>
                                ) : (
                                  <span className="text-slate-400 font-medium">0.00%</span>
                                )}
                              </td>

                              <td className="py-3.5 px-4 text-center">
                                <span className="inline-flex items-center gap-1 text-[#1557B0] group-hover:text-[#0B1F3A] font-bold text-xs">
                                  <span>View Retailers</span>
                                  <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
                                </span>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Pagination */}
                {!loadingLocations && locationTotalPages > 1 && (
                  <div className="px-4 py-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500 bg-slate-50/50">
                    <div>
                      Showing {((locationPage - 1) * locationPageSize) + 1} to {Math.min(locationPage * locationPageSize, filteredLocations.length)} of {filteredLocations.length} territories
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setLocationPage(p => Math.max(1, p - 1))}
                        disabled={locationPage <= 1}
                        className="p-1 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
                        title="Previous page"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </button>
                      <span className="font-semibold text-slate-700">
                        Page {locationPage} of {locationTotalPages}
                      </span>
                      <button
                        onClick={() => setLocationPage(p => Math.min(locationTotalPages, p + 1))}
                        disabled={locationPage >= locationTotalPages}
                        className="p-1 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
                        title="Next page"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ─────────────────────────────────────────────────────────────
          LEVEL 2: RETAILER DISTRIBUTION FOR SELECTED LOCATION
      ───────────────────────────────────────────────────────────── */}
      {currentLevel === 2 && routeLocationId && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            {/* Header & Back Button */}
            <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-gradient-to-r from-slate-50/80 via-white to-slate-50/80">
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => navigate('/hierarchy/coupons/distribution' + (location.search || ''))}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-bold transition-all cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to Coupon Distribution</span>
                </button>

                <div>
                  <h2 className="text-base sm:text-lg font-black text-slate-900 tracking-tight flex items-center gap-2">
                    <span>Coupon Distribution — {level2LocationName || 'Territory'}</span>
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Coupon distribution by retailer/shop in this territory.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 self-start sm:self-auto">
                <button
                  type="button"
                  onClick={() => fetchRetailers(routeLocationId, debouncedRetailerSearch)}
                  disabled={loadingRetailers}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-200 hover:border-slate-300 text-slate-700 rounded-lg text-xs font-semibold shadow-xs hover:bg-slate-50 transition-all cursor-pointer disabled:opacity-50"
                  title="Refresh retailer list"
                >
                  <RotateCw className={`w-3.5 h-3.5 ${loadingRetailers ? 'animate-spin text-[#1557B0]' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>
            </div>

            <div className="p-4 sm:p-5 space-y-4">
              {/* 3 Summary Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {/* 1. TOTAL COUPONS */}
                <div className="bg-[#0B1F3A] text-white p-4 rounded-xl shadow-xs border border-[#162B4D] relative overflow-hidden min-w-0">
                  <div className="flex items-center justify-between gap-2.5 min-w-0">
                    <span className="text-[11px] font-bold text-slate-300 uppercase tracking-wider min-w-0 flex-1 break-words">
                      TOTAL COUPONS
                    </span>
                    <div className="w-7 h-7 rounded-lg bg-white/10 text-white flex items-center justify-center shrink-0">
                      <Ticket className="w-4 h-4 text-[#C79A3B]" />
                    </div>
                  </div>
                  <div className="text-2xl sm:text-3xl font-black mt-2 tracking-tight text-white">
                    {loadingRetailers ? '—' : level2Summary.total_coupons.toLocaleString('en-IN')}
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1 truncate">
                    Allocated in {level2LocationName}
                  </p>
                </div>

                {/* 2. ASSIGNED TO CUSTOMERS */}
                <div className="bg-white p-4 rounded-xl shadow-xs border border-blue-200 relative overflow-hidden min-w-0">
                  <div className="flex items-center justify-between gap-2.5 min-w-0">
                    <span className="text-[11px] font-bold text-[#1557B0] uppercase tracking-wider min-w-0 flex-1 break-words">
                      ASSIGNED TO CUSTOMER
                    </span>
                    <div className="w-7 h-7 rounded-lg bg-blue-50 text-[#1557B0] flex items-center justify-center shrink-0">
                      <Users className="w-4 h-4" />
                    </div>
                  </div>
                  <div className="flex items-baseline gap-2 mt-2">
                    <div className="text-2xl sm:text-3xl font-black tracking-tight text-[#1557B0]">
                      {loadingRetailers ? '—' : level2Summary.assigned_coupons.toLocaleString('en-IN')}
                    </div>
                    {!loadingRetailers && (
                      <span className="text-xs font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                        {level2Summary.total_coupons > 0
                          ? `${((level2Summary.assigned_coupons / level2Summary.total_coupons) * 100).toFixed(2)}%`
                          : '0.00%'}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1 truncate">
                    {appliedDateFilter !== 'all'
                      ? `Assigned: ${getDateFilterLabel(appliedDateFilter, appliedCustomDate, appliedFromDate, appliedToDate)}`
                      : 'Issued by retailers in this territory'}
                  </p>
                </div>

                {/* 3. UNASSIGNED COUPONS */}
                <div className="bg-white p-4 rounded-xl shadow-xs border border-amber-200">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-amber-800 uppercase tracking-wider">
                      UNASSIGNED COUPONS
                    </span>
                    <div className="w-7 h-7 rounded-lg bg-amber-50 text-[#C79A3B] flex items-center justify-center">
                      <Clock className="w-4 h-4 text-[#C79A3B]" />
                    </div>
                  </div>
                  <div className="text-2xl sm:text-3xl font-black mt-2 tracking-tight text-slate-900">
                    {loadingRetailers ? '—' : level2Summary.unassigned_coupons.toLocaleString('en-IN')}
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1 truncate">
                    Available in shop inventories
                  </p>
                </div>
              </div>

              {/* Table Container */}
              <div className="border border-slate-200 rounded-xl overflow-hidden bg-white shadow-xs">
                {/* Control bar */}
                <div className="p-3 sm:p-4 bg-slate-50/80 border-b border-slate-200 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                      Retailer / Shop List
                    </span>
                    <span className="text-xs bg-slate-200 text-slate-700 px-2 py-0.5 rounded-full font-bold">
                      {retailers.length} Retailers
                    </span>
                    <span className="text-xs text-[#1557B0] font-semibold hidden sm:inline">
                      (Click row to view customer coupons)
                    </span>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
                    <button
                      type="button"
                      onClick={handleExportLevel2Excel}
                      disabled={exportingExcel || loadingRetailers || retailers.length === 0}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-emerald-600/40 text-emerald-800 bg-emerald-50/50 hover:bg-emerald-100/60 rounded-lg text-xs font-semibold shadow-xs transition-all cursor-pointer disabled:opacity-50 shrink-0"
                      title="Export Retailers to Excel"
                    >
                      <Download className={`w-3.5 h-3.5 text-emerald-700 ${exportingExcel ? 'animate-bounce' : ''}`} />
                      <span>{exportingExcel ? 'Exporting...' : 'Export Excel'}</span>
                    </button>

                    <div className="relative min-w-[200px] sm:min-w-[260px]">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={retailerSearch}
                        onChange={(e) => setRetailerSearch(e.target.value)}
                        placeholder="Search shop, owner, or mobile..."
                        className="w-full pl-8 pr-6 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-medium placeholder-slate-400 focus:outline-none focus:border-[#1557B0]"
                      />
                      {retailerSearch && (
                        <button
                          onClick={() => setRetailerSearch('')}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Active Date Filter Notice Banner */}
                {appliedDateFilter !== 'all' && (
                  <div className="w-full max-w-full box-border px-3 sm:px-4 py-2 bg-emerald-50/80 border-b border-emerald-100 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs text-emerald-900">
                    <div className="flex items-center gap-2 min-w-0">
                      <Calendar className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                      <span className="truncate">
                        Assigned to Customer on: <strong>{getDateFilterLabel(appliedDateFilter, appliedCustomDate, appliedFromDate, appliedToDate)}</strong>. Total Coupons &amp; Unassigned Coupons remain all-time / current inventory counts.
                      </span>
                    </div>
                    <button
                      type="button"
                      id="coupon-dist-l2-banner-clear-date-btn"
                      onClick={handleClearDateFilter}
                      className="text-emerald-700 hover:text-emerald-900 font-bold underline text-[11px] self-start sm:self-auto cursor-pointer shrink-0"
                    >
                      Clear Date Filter
                    </button>
                  </div>
                )}

                {/* Table */}
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-600 uppercase tracking-wider font-bold">
                        <th className="py-3 px-4">Retailer / Shop</th>
                        <th className="py-3 px-4">Owner</th>
                        <th className="py-3 px-4">Mobile</th>
                        <th className="py-3 px-4 text-right">Total Coupons</th>
                        <th className="py-3 px-4 text-right">
                          {appliedDateFilter !== 'all'
                            ? `Assigned to Customer (${getDateFilterLabel(appliedDateFilter, appliedCustomDate, appliedFromDate, appliedToDate)})`
                            : 'Assigned to Customer'}
                        </th>
                        <th className="py-3 px-4 text-right">Unassigned</th>
                        <th className="py-3 px-4 text-right">Assignment Rate %</th>
                        <th className="py-3 px-4 text-center">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {loadingRetailers ? (
                        <tr>
                          <td colSpan={8} className="py-12 text-center text-slate-400">
                            <div className="inline-flex items-center gap-2 font-medium">
                              <RotateCw className="w-4 h-4 animate-spin text-[#1557B0]" />
                              <span>Loading retailers...</span>
                            </div>
                          </td>
                        </tr>
                      ) : retailers.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="py-12 text-center text-slate-400 font-medium">
                            {level2Summary.total_coupons === 0
                              ? 'No coupons found for this territory.'
                              : 'No retailers match your search criteria.'}
                          </td>
                        </tr>
                      ) : (
                        paginatedRetailers.map((ret) => {
                          const targetPath = `/hierarchy/coupons/distribution/location/${routeLocationId}/retailer/${ret.retailer_id}${location.search}`;
                          return (
                            <tr
                              key={ret.retailer_id}
                              onClick={() => navigate(targetPath)}
                              className="hover:bg-blue-50/40 cursor-pointer transition-colors group"
                            >
                              <td className="py-3.5 px-4 font-bold text-slate-900">
                                <div className="flex items-center gap-2">
                                  <div className="w-6 h-6 rounded-md bg-[#1557B0]/10 text-[#1557B0] flex items-center justify-center shrink-0">
                                    <Store className="w-3.5 h-3.5" />
                                  </div>
                                  <span className="group-hover:text-[#1557B0] transition-colors">
                                    {ret.shop_name}
                                  </span>
                                </div>
                              </td>

                              <td className="py-3.5 px-4 font-medium text-slate-700">
                                {ret.owner_name}
                              </td>

                              <td className="py-3.5 px-4 font-mono text-slate-600">
                                {ret.contact_no}
                              </td>

                              <td className="py-3.5 px-4 text-right font-black text-slate-900">
                                {ret.total_coupons.toLocaleString('en-IN')}
                              </td>

                              <td className="py-3.5 px-4 text-right font-black text-[#1557B0]">
                                {ret.assigned_coupons > 0 ? (
                                  <span className="inline-flex items-center gap-1 font-bold px-2 py-0.5 rounded-full bg-blue-50 text-[#1557B0] border border-blue-200">
                                    {ret.assigned_coupons.toLocaleString('en-IN')}
                                  </span>
                                ) : (
                                  <span className="text-slate-400 font-medium">0</span>
                                )}
                              </td>

                              <td className="py-3.5 px-4 text-right font-semibold text-slate-700">
                                {ret.unassigned_coupons.toLocaleString('en-IN')}
                              </td>

                              <td className="py-3.5 px-4 text-right">
                                {ret.total_coupons > 0 ? (
                                  <span className={`inline-flex items-center px-2 py-0.5 rounded-full font-bold text-[11px] ${
                                    ret.assignment_rate > 0
                                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                      : 'bg-slate-100 text-slate-500'
                                  }`}>
                                    {ret.assignment_rate.toFixed(2)}%
                                  </span>
                                ) : (
                                  <span className="text-slate-400 font-medium">0.00%</span>
                                )}
                              </td>

                              <td className="py-3.5 px-4 text-center">
                                <span className="inline-flex items-center gap-1 text-[#1557B0] group-hover:text-[#0B1F3A] font-bold text-xs">
                                  <span>View Customers</span>
                                  <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
                                </span>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Pagination */}
                {!loadingRetailers && retailerTotalPages > 1 && (
                  <div className="px-4 py-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500 bg-slate-50/50">
                    <div>
                      Showing {((retailerPage - 1) * retailerPageSize) + 1} to {Math.min(retailerPage * retailerPageSize, retailers.length)} of {retailers.length} retailers
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setRetailerPage(p => Math.max(1, p - 1))}
                        disabled={retailerPage <= 1}
                        className="p-1 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
                        title="Previous page"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </button>
                      <span className="font-semibold text-slate-700">
                        Page {retailerPage} of {retailerTotalPages}
                      </span>
                      <button
                        onClick={() => setRetailerPage(p => Math.min(retailerTotalPages, p + 1))}
                        disabled={retailerPage >= retailerTotalPages}
                        className="p-1 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
                        title="Next page"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ─────────────────────────────────────────────────────────────
          LEVEL 3: CUSTOMER COUPON LIST FOR SELECTED RETAILER
      ───────────────────────────────────────────────────────────── */}
      {currentLevel === 3 && routeRetailerId && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            {/* Header & Back Button */}
            <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-gradient-to-r from-slate-50/80 via-white to-slate-50/80">
              <div className="space-y-2">
                <button
                  type="button"
                  onClick={() => {
                    if (routeLocationId) {
                      navigate(`/hierarchy/coupons/distribution/location/${routeLocationId}${location.search}`);
                    } else {
                      navigate(`/hierarchy/coupons/distribution${location.search}`);
                    }
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-bold transition-all cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to Retailer Distribution</span>
                </button>

                <div>
                  <h2 className="text-base sm:text-lg font-black text-slate-900 tracking-tight flex items-center gap-2">
                    <span>Customer Coupons — {customerRetailerInfo?.shop_name || 'Retailer'}</span>
                    {customerRetailerInfo?.location_name && (
                      <span className="text-xs font-bold text-slate-500 bg-slate-100 px-2 py-0.5 rounded-full border border-slate-200">
                        {customerRetailerInfo.location_name}
                      </span>
                    )}
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Customers who have received coupons from this retailer.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 self-start sm:self-auto">
                <button
                  type="button"
                  onClick={() => fetchCustomers(routeRetailerId, debouncedCustomerSearch)}
                  disabled={loadingCustomers}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-slate-200 hover:border-slate-300 text-slate-700 rounded-lg text-xs font-semibold shadow-xs hover:bg-slate-50 transition-all cursor-pointer disabled:opacity-50"
                  title="Refresh customer coupons"
                >
                  <RotateCw className={`w-3.5 h-3.5 ${loadingCustomers ? 'animate-spin text-[#1557B0]' : ''}`} />
                  <span>Refresh</span>
                </button>
              </div>
            </div>

            <div className="p-4 sm:p-5 space-y-4">
              {/* 3 Summary Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {/* 1. TOTAL CUSTOMER COUPONS */}
                <div className="bg-[#0B1F3A] text-white p-4 rounded-xl shadow-xs border border-[#162B4D] relative overflow-hidden min-w-0">
                  <div className="flex items-center justify-between gap-2.5 min-w-0">
                    <span className="text-[11px] font-bold text-slate-300 uppercase tracking-wider min-w-0 flex-1 break-words">
                      TOTAL CUSTOMER COUPONS
                    </span>
                    <div className="w-7 h-7 rounded-lg bg-white/10 text-white flex items-center justify-center shrink-0">
                      <Ticket className="w-4 h-4 text-[#C79A3B]" />
                    </div>
                  </div>
                  <div className="text-2xl sm:text-3xl font-black mt-2 tracking-tight text-white">
                    {loadingCustomers ? '—' : level3Summary.total_customer_coupons.toLocaleString('en-IN')}
                  </div>
                  <p className="text-[11px] text-slate-400 mt-1 truncate">
                    {appliedDateFilter !== 'all'
                      ? `Assigned: ${getDateFilterLabel(appliedDateFilter, appliedCustomDate, appliedFromDate, appliedToDate)}`
                      : 'Total coupons issued by this shop'}
                  </p>
                </div>

                {/* 2. TOTAL CUSTOMERS */}
                <div className="bg-white p-4 rounded-xl shadow-xs border border-blue-200 relative overflow-hidden min-w-0">
                  <div className="flex items-center justify-between gap-2.5 min-w-0">
                    <span className="text-[11px] font-bold text-[#1557B0] uppercase tracking-wider min-w-0 flex-1 break-words">
                      TOTAL CUSTOMERS
                    </span>
                    <div className="w-7 h-7 rounded-lg bg-blue-50 text-[#1557B0] flex items-center justify-center shrink-0">
                      <Users className="w-4 h-4" />
                    </div>
                  </div>
                  <div className="text-2xl sm:text-3xl font-black mt-2 tracking-tight text-[#1557B0]">
                    {loadingCustomers ? '—' : level3Summary.total_customers.toLocaleString('en-IN')}
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1 truncate">
                    Unique verified customers
                  </p>
                </div>

                {/* 3. TOTAL COUPON VALUE */}
                <div className="bg-white p-4 rounded-xl shadow-xs border border-amber-200">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-amber-800 uppercase tracking-wider">
                      TOTAL COUPON VALUE
                    </span>
                    <div className="w-7 h-7 rounded-lg bg-amber-50 text-[#C79A3B] flex items-center justify-center">
                      <IndianRupee className="w-4 h-4 text-[#C79A3B]" />
                    </div>
                  </div>
                  <div className="text-2xl sm:text-3xl font-black mt-2 tracking-tight text-slate-900">
                    ₹{loadingCustomers ? '—' : Number(level3Summary.total_coupon_value).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1 truncate">
                    Aggregate value of customer coupons
                  </p>
                </div>
              </div>

              {/* Table Container */}
              <div className="border border-slate-200 rounded-xl overflow-hidden bg-white shadow-xs">
                {/* Control bar */}
                <div className="p-3 sm:p-4 bg-slate-50/80 border-b border-slate-200 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-2.5">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                      Customer Coupon Assignments
                    </span>
                    <span className="text-xs bg-slate-200 text-slate-700 px-2 py-0.5 rounded-full font-bold">
                      {customers.length} Assignments
                    </span>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
                    <button
                      type="button"
                      onClick={handleExportLevel3Excel}
                      disabled={exportingExcel || loadingCustomers || customers.length === 0}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-emerald-600/40 text-emerald-800 bg-emerald-50/50 hover:bg-emerald-100/60 rounded-lg text-xs font-semibold shadow-xs transition-all cursor-pointer disabled:opacity-50 shrink-0"
                      title="Export Customer Coupons to Excel"
                    >
                      <Download className={`w-3.5 h-3.5 text-emerald-700 ${exportingExcel ? 'animate-bounce' : ''}`} />
                      <span>{exportingExcel ? 'Exporting...' : 'Export Excel'}</span>
                    </button>

                    <div className="relative min-w-[220px] sm:min-w-[280px]">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={customerSearch}
                        onChange={(e) => setCustomerSearch(e.target.value)}
                        placeholder="Search customer, mobile, coupon, or loan #..."
                        className="w-full pl-8 pr-6 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-medium placeholder-slate-400 focus:outline-none focus:border-[#1557B0]"
                      />
                      {customerSearch && (
                        <button
                          onClick={() => setCustomerSearch('')}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Active Date Filter Notice Banner */}
                {appliedDateFilter !== 'all' && (
                  <div className="w-full max-w-full box-border px-3 sm:px-4 py-2 bg-emerald-50/80 border-b border-emerald-100 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs text-emerald-900">
                    <div className="flex items-center gap-2 min-w-0">
                      <Calendar className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                      <span className="truncate">
                        Showing coupons assigned on: <strong>{getDateFilterLabel(appliedDateFilter, appliedCustomDate, appliedFromDate, appliedToDate)}</strong>.
                      </span>
                    </div>
                    <button
                      type="button"
                      id="coupon-dist-l3-banner-clear-date-btn"
                      onClick={handleClearDateFilter}
                      className="text-emerald-700 hover:text-emerald-900 font-bold underline text-[11px] self-start sm:self-auto cursor-pointer shrink-0"
                    >
                      Clear Date Filter
                    </button>
                  </div>
                )}

                {/* Table */}
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-600 uppercase tracking-wider font-bold">
                        <th className="py-3 px-4">Customer Name</th>
                        <th className="py-3 px-4">Mobile</th>
                        <th className="py-3 px-4">Coupon Number</th>
                        <th className="py-3 px-4">Loan Number</th>
                        <th className="py-3 px-4 text-right">Coupon Amount</th>
                        <th className="py-3 px-4">Territory</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {loadingCustomers ? (
                        <tr>
                          <td colSpan={6} className="py-12 text-center text-slate-400">
                            <div className="inline-flex items-center gap-2 font-medium">
                              <RotateCw className="w-4 h-4 animate-spin text-[#1557B0]" />
                              <span>Loading customer coupon assignments...</span>
                            </div>
                          </td>
                        </tr>
                      ) : customers.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-12 text-center text-slate-400 font-medium">
                            {appliedDateFilter !== 'all'
                              ? `No customer coupons assigned from this retailer on ${getDateFilterLabel(appliedDateFilter, appliedCustomDate, appliedFromDate, appliedToDate)}.`
                              : 'No customer coupons assigned from this retailer.'}
                          </td>
                        </tr>
                      ) : (
                        paginatedCustomers.map((c) => {
                          const multiCount = customerCouponCounts.get(c.customer_id) || 1;
                          return (
                            <tr
                              key={c.assignment_id}
                              className="hover:bg-slate-50/70 transition-colors"
                            >
                              <td className="py-3.5 px-4 font-bold text-slate-900">
                                <div className="flex items-center gap-2">
                                  <div className="w-6 h-6 rounded-md bg-indigo-50 text-indigo-700 flex items-center justify-center shrink-0">
                                    <Users className="w-3.5 h-3.5" />
                                  </div>
                                  <div>
                                    <span className="font-bold text-slate-900">{c.customer_name}</span>
                                    {multiCount > 1 && (
                                      <span className="ml-2 inline-flex items-center px-1.5 py-0.2 rounded text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                                        {multiCount} coupons
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </td>

                              <td className="py-3.5 px-4 font-mono text-slate-700">
                                <div className="flex items-center gap-1.5">
                                  <Phone className="w-3 h-3 text-slate-400" />
                                  <span>{c.customer_mobile}</span>
                                </div>
                              </td>

                              <td className="py-3.5 px-4 font-mono font-bold text-[#1557B0]">
                                <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-lg bg-blue-50/80 border border-blue-200/80">
                                  <span>{c.coupon_number}</span>
                                  <button
                                    onClick={(e) => handleCopyCode(c.coupon_number, e)}
                                    className="text-slate-400 hover:text-slate-700 cursor-pointer ml-0.5"
                                    title="Copy coupon number"
                                  >
                                    {copiedCouponId === c.coupon_number ? (
                                      <Check className="w-3 h-3 text-emerald-600" />
                                    ) : (
                                      <Copy className="w-3 h-3" />
                                    )}
                                  </button>
                                </div>
                              </td>

                              <td className="py-3.5 px-4 font-mono text-slate-700 font-semibold">
                                {c.loan_number ? (
                                  <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 text-[11px]">
                                    {c.loan_number}
                                  </span>
                                ) : (
                                  <span className="text-slate-400">—</span>
                                )}
                              </td>

                              <td className="py-3.5 px-4 text-right font-black text-slate-900">
                                ₹{Number(c.coupon_amount).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </td>

                              <td className="py-3.5 px-4">
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-bold text-[10px] bg-slate-100 text-slate-700 border border-slate-200">
                                  <MapPin className="w-2.5 h-2.5 text-slate-500" />
                                  <span>{c.territory_name}</span>
                                </span>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Pagination */}
                {!loadingCustomers && customerTotalPages > 1 && (
                  <div className="px-4 py-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500 bg-slate-50/50">
                    <div>
                      Showing {((customerPage - 1) * customerPageSize) + 1} to {Math.min(customerPage * customerPageSize, customers.length)} of {customers.length} assignments
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => setCustomerPage(p => Math.max(1, p - 1))}
                        disabled={customerPage <= 1}
                        className="p-1 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
                        title="Previous page"
                      >
                        <ChevronLeft className="w-3.5 h-3.5" />
                      </button>
                      <span className="font-semibold text-slate-700">
                        Page {customerPage} of {customerTotalPages}
                      </span>
                      <button
                        onClick={() => setCustomerPage(p => Math.min(customerTotalPages, p + 1))}
                        disabled={customerPage >= customerTotalPages}
                        className="p-1 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
                        title="Next page"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default HierarchyCouponDistributionView;
