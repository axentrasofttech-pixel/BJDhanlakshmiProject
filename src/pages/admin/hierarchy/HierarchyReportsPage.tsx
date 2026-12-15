import React, { useState, useEffect, useCallback } from 'react';
import { PageHeader } from '../../../components/layout/PageHeader';
import { HierarchyBreadcrumb } from '../../../components/hierarchy/HierarchyBreadcrumb';
import { Tabs, TabItem } from '../../../components/ui/Tabs';
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '../../../components/ui/Table';
import { Pagination } from '../../../components/ui/Pagination';
import { Card, StatCard } from '../../../components/ui/Card';
import { Badge, StatusBadge, BadgeVariant } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { Alert } from '../../../components/ui/Alert';
import { Skeleton } from '../../../components/ui/Skeleton';
import { EmptyState } from '../../../components/ui/EmptyState';
import { Select } from '../../../components/ui/Select';
import {
  ReportOverviewData,
  PerformanceItem,
  ReportShopItem,
  ReportCustomerItem,
  ReportCouponItem,
  ReportInvoiceItem,
  ReportBsmItem,
  hierarchyService,
} from '../../../services/hierarchyService';
import { formatISTDate } from '../../../utils/timezone';
import { getHierarchyShortLabel } from '../../../config/hierarchyRoles';
import { levelLabel } from '../../../utils/levelLabels';
import {
  BarChart3,
  TrendingUp,
  Store,
  Users,
  Ticket,
  FileText,
  UserCheck,
  Search,
  IndianRupee,
  CheckCircle2,
  Award,
  Info,
} from 'lucide-react';
import { useSystemSettings } from '../../../context/SystemSettingsContext';
import { exportToExcel, buildExportFilename } from '../../../utils/excelExport';
import { AdminExcelExportButton } from '../../../components/admin/AdminExcelExportButton';

interface ManagerPerformanceTableProps {
  title: string;
  roleDisplayName: string;
  items: PerformanceItem[];
  loading: boolean;
  onRefresh: () => void;
  badgeVariant?: BadgeVariant;
}

const ManagerPerformanceTable: React.FC<ManagerPerformanceTableProps> = ({
  title,
  roleDisplayName,
  items,
  loading,
  onRefresh,
  badgeVariant = 'gold',
}) => {
  const { applyRevenueAdjustment, revenueTooltip } = useSystemSettings();
  const [exporting, setExporting] = useState(false);

  const handleExportPerformanceExcel = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const rows = items.map((item: any, idx: number) => ({
        sr_no: idx + 1,
        name: item.name,
        role: roleDisplayName,
        status: item.status || 'Active',
        shops_assigned: Number(item.shops_count ?? item.shops_assigned ?? 0),
        active_shops: Number(item.active_shops_count ?? item.active_shops ?? 0),
        distinct_customers: Number(item.customers_count ?? item.distinct_customers ?? 0),
        coupons_issued: Number(item.coupons_count ?? item.coupons_issued ?? 0),
        invoices_count: Number(item.invoices_count ?? 0),
        total_revenue: parseFloat(String(item.revenue ?? item.total_revenue ?? 0)),
      }));

      const totalRevenueSum = rows.reduce((acc: number, r: any) => acc + r.total_revenue, 0);
      const totalShopsSum = rows.reduce((acc: number, r: any) => acc + r.shops_assigned, 0);
      const totalActiveShopsSum = rows.reduce((acc: number, r: any) => acc + r.active_shops, 0);
      const totalCustomersSum = rows.reduce((acc: number, r: any) => acc + r.distinct_customers, 0);
      const totalCouponsSum = rows.reduce((acc: number, r: any) => acc + r.coupons_issued, 0);
      const totalInvoicesSum = rows.reduce((acc: number, r: any) => acc + r.invoices_count, 0);

      await exportToExcel({
        sheetName: `${roleDisplayName} Performance`,
        title: `DHANLAKSHMI MAHA EVENTS - ${roleDisplayName.toUpperCase()} PERFORMANCE REPORT`,
        subtitle: `Generated on ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} | Total Managers: ${rows.length}`,
        filename: buildExportFilename(`${roleDisplayName}_Performance`, 'Summary'),
        columns: [
          { header: 'Sr. No', key: 'sr_no', width: 8, align: 'center' },
          { header: 'Manager Name', key: 'name', width: 22 },
          { header: 'Tier Role', key: 'role', width: 14 },
          { header: 'Status', key: 'status', width: 14 },
          { header: 'Shops Assigned', key: 'shops_assigned', width: 16, type: 'number' },
          { header: 'Active Shops', key: 'active_shops', width: 14, type: 'number' },
          { header: 'Distinct Customers', key: 'distinct_customers', width: 18, type: 'number' },
          { header: 'Coupons Issued', key: 'coupons_issued', width: 16, type: 'number' },
          { header: 'Invoices Count', key: 'invoices_count', width: 16, type: 'number' },
          { header: 'Total Revenue', key: 'total_revenue', width: 18, type: 'currency' },
        ],
        data: rows,
        summaryRows: [
          {
            labelColumn: 'status',
            label: 'Total Summary:',
            values: {
              shops_assigned: totalShopsSum,
              active_shops: totalActiveShopsSum,
              distinct_customers: totalCustomersSum,
              coupons_issued: totalCouponsSum,
              invoices_count: totalInvoicesSum,
              total_revenue: totalRevenueSum,
            },
          },
        ],
      });
    } catch (err) {
      console.error(`Failed to export ${roleDisplayName} performance:`, err);
      alert(`Failed to export ${roleDisplayName} performance to Excel`);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-4 pt-2">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-bold text-[#172033] uppercase tracking-wider">
          {title}
        </h3>
        <div className="flex items-center gap-2.5">
          <AdminExcelExportButton
            onClick={handleExportPerformanceExcel}
            loading={exporting}
            disabled={loading || items.length === 0}
            totalCount={items.length}
            label="Export Excel"
          />
          <Button variant="outline" size="sm" onClick={onRefresh} disabled={loading}>
            Refresh
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="bg-white p-6 rounded-xl border border-[#DDE2E8] space-y-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<TrendingUp className="w-8 h-8 text-[#8E98A8]" />}
          title={`No ${roleDisplayName} Records`}
          description={`No ${roleDisplayName} hierarchy managers were found to aggregate performance.`}
        />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Manager</TableHead>
              <TableHead>Role</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Shops Assigned</TableHead>
              <TableHead>Active Shops</TableHead>
              <TableHead>Distinct Customers</TableHead>
              <TableHead>Coupons Issued</TableHead>
              <TableHead>Invoices Count</TableHead>
              <TableHead className="text-right">
                {applyRevenueAdjustment ? (
                  <span className="inline-flex items-center gap-1 justify-end" title={revenueTooltip}>
                    <span>Total Revenue</span>
                    <Info className="w-3.5 h-3.5 text-blue-500 cursor-help" />
                  </span>
                ) : (
                  'Total Revenue'
                )}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((item) => (
              <TableRow key={item.id}>
                <TableCell className="font-bold text-[#172033]">{item.name}</TableCell>
                <TableCell>
                  <Badge variant={badgeVariant} size="sm" className="font-bold">
                    {getHierarchyShortLabel(roleDisplayName)}
                  </Badge>
                </TableCell>
                <TableCell>
                  <StatusBadge status={item.status} />
                </TableCell>
                <TableCell>{item.shops_count}</TableCell>
                <TableCell>{item.active_shops_count}</TableCell>
                <TableCell>{item.customers_count}</TableCell>
                <TableCell>{item.coupons_count}</TableCell>
                <TableCell>{item.invoices_count}</TableCell>
                <TableCell className="text-right font-semibold text-[#1557B0]">
                  ₹{item.revenue}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  );
};

export const HierarchyReportsPage: React.FC = () => {
  const { applyRevenueAdjustment, revenueTooltip } = useSystemSettings();
  const [activeTab, setActiveTab] = useState<string | number>('diamond');

  // ── Tab 1: Diamond Performance (ZSM) ──
  const [diamondItems, setDiamondItems] = useState<PerformanceItem[]>([]);
  const [loadingDiamond, setLoadingDiamond] = useState(false);

  // ── Tab 2: Platinum Performance (RSM) ──
  const [platinumItems, setPlatinumItems] = useState<PerformanceItem[]>([]);
  const [loadingPlatinum, setLoadingPlatinum] = useState(false);

  // ── Tab 3: Gold Performance (ASM) ──
  const [goldItems, setGoldItems] = useState<PerformanceItem[]>([]);
  const [loadingGold, setLoadingGold] = useState(false);

  // ── Overview State (Background / Direct access fallback) ──
  const [overviewData, setOverviewData] = useState<ReportOverviewData | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(false);
  const [overviewRange, setOverviewRange] = useState('');

  // ── Tab 5: Shops State ──
  const [shops, setShops] = useState<ReportShopItem[]>([]);
  const [shopsPagination, setShopsPagination] = useState({ page: 1, limit: 15, total: 0, totalPages: 1 });
  const [shopsSearch, setShopsSearch] = useState('');
  const [shopsStatus, setShopsStatus] = useState('All');
  const [loadingShops, setLoadingShops] = useState(false);

  // ── Tab 6: Customers State ──
  const [customers, setCustomers] = useState<ReportCustomerItem[]>([]);
  const [customersPagination, setCustomersPagination] = useState({ page: 1, limit: 15, total: 0, totalPages: 1 });
  const [customersSearch, setCustomersSearch] = useState('');
  const [loadingCustomers, setLoadingCustomers] = useState(false);

  // ── Tab 7: Coupons State ──
  const [coupons, setCoupons] = useState<ReportCouponItem[]>([]);
  const [couponsSummary, setCouponsSummary] = useState<{ total: number; assigned: number; available: number; winners: number } | null>(null);
  const [couponsPagination, setCouponsPagination] = useState({ page: 1, limit: 15, total: 0, totalPages: 1 });
  const [couponsSearch, setCouponsSearch] = useState('');
  const [loadingCoupons, setLoadingCoupons] = useState(false);

  // ── Tab 8: Invoices State ──
  const [invoices, setInvoices] = useState<ReportInvoiceItem[]>([]);
  const [invoicesSummary, setInvoicesSummary] = useState<{ total_invoices: number; total_revenue: string; paid_revenue: string; balance_revenue: string } | null>(null);
  const [invoicesPagination, setInvoicesPagination] = useState({ page: 1, limit: 15, total: 0, totalPages: 1 });
  const [invoicesSearch, setInvoicesSearch] = useState('');
  const [loadingInvoices, setLoadingInvoices] = useState(false);

  // ── Tab 4: BSMs State (Silver Performance) ──
  const [bsms, setBsms] = useState<ReportBsmItem[]>([]);
  const [bsmsPagination, setBsmsPagination] = useState({ page: 1, limit: 15, total: 0, totalPages: 1 });
  const [bsmsSearch, setBsmsSearch] = useState('');
  const [loadingBsms, setLoadingBsms] = useState(false);
  const [exportingTab, setExportingTab] = useState<string | null>(null);

  // Global Error
  const [error, setError] = useState<string | null>(null);

  const tabs: TabItem[] = [
    { id: 'diamond', label: 'Diamond Performance', icon: <TrendingUp className="w-4 h-4" /> },
    { id: 'platinum', label: 'Platinum Performance', icon: <TrendingUp className="w-4 h-4" /> },
    { id: 'gold', label: 'Gold Performance', icon: <TrendingUp className="w-4 h-4" /> },
    { id: 'silver', label: 'Silver Performance', icon: <UserCheck className="w-4 h-4" /> },
    { id: 'shops', label: 'Shops', icon: <Store className="w-4 h-4" /> },
    { id: 'customers', label: 'Customers', icon: <Users className="w-4 h-4" /> },
    { id: 'coupons', label: 'Coupons', icon: <Ticket className="w-4 h-4" /> },
    { id: 'invoices', label: 'Invoices', icon: <FileText className="w-4 h-4" /> },
  ];

  // ── Lazy Loading Handlers (Loads data only when tab is active) ──

  const loadOverview = useCallback(async (range = overviewRange) => {
    setLoadingOverview(true);
    setError(null);
    try {
      const res = await hierarchyService.getOverviewReport({ range: range || undefined });
      if (res.success && res.data?.overview) {
        setOverviewData(res.data.overview);
      } else {
        setError(res.message || 'Failed to load overview report');
      }
    } catch (err: any) {
      setError(err.message || 'Error loading overview');
    } finally {
      setLoadingOverview(false);
    }
  }, [overviewRange]);

  const loadDiamond = useCallback(async () => {
    setLoadingDiamond(true);
    setError(null);
    try {
      const res = await hierarchyService.getPerformanceReport({ role: 'ZSM' });
      if (res.success && res.data?.items) {
        setDiamondItems(res.data.items);
      } else {
        setError(res.message || 'Failed to load Diamond performance report');
      }
    } catch (err: any) {
      setError(err.message || 'Error loading Diamond performance');
    } finally {
      setLoadingDiamond(false);
    }
  }, []);

  const loadPlatinum = useCallback(async () => {
    setLoadingPlatinum(true);
    setError(null);
    try {
      const res = await hierarchyService.getPerformanceReport({ role: 'RSM' });
      if (res.success && res.data?.items) {
        setPlatinumItems(res.data.items);
      } else {
        setError(res.message || 'Failed to load Platinum performance report');
      }
    } catch (err: any) {
      setError(err.message || 'Error loading Platinum performance');
    } finally {
      setLoadingPlatinum(false);
    }
  }, []);

  const loadGold = useCallback(async () => {
    setLoadingGold(true);
    setError(null);
    try {
      const res = await hierarchyService.getPerformanceReport({ role: 'ASM' });
      if (res.success && res.data?.items) {
        setGoldItems(res.data.items);
      } else {
        setError(res.message || 'Failed to load Gold performance report');
      }
    } catch (err: any) {
      setError(err.message || 'Error loading Gold performance');
    } finally {
      setLoadingGold(false);
    }
  }, []);

  const loadShops = useCallback(async (page = 1, search = shopsSearch, status = shopsStatus) => {
    setLoadingShops(true);
    setError(null);
    try {
      const res = await hierarchyService.getShopsReport({
        page,
        limit: 15,
        search: search || undefined,
        status: status !== 'All' ? status : undefined,
      });
      if (res.success && res.data) {
        const payload: any = res.data;
        const shopList = Array.isArray(payload) ? payload : (payload.data || payload.shops || []);
        setShops(shopList);
        if (payload.pagination) setShopsPagination(payload.pagination);
      } else {
        setError(res.message || 'Failed to load shops report');
      }
    } catch (err: any) {
      setError(err.message || 'Error loading shops');
    } finally {
      setLoadingShops(false);
    }
  }, [shopsSearch, shopsStatus]);

  const loadCustomers = useCallback(async (page = 1, search = customersSearch) => {
    setLoadingCustomers(true);
    setError(null);
    try {
      const res = await hierarchyService.getCustomersReport({
        page,
        limit: 15,
        search: search || undefined,
      });
      if (res.success && res.data) {
        setCustomers(res.data.data || []);
        if (res.data.pagination) setCustomersPagination(res.data.pagination);
      } else {
        setError(res.message || 'Failed to load customers report');
      }
    } catch (err: any) {
      setError(err.message || 'Error loading customers');
    } finally {
      setLoadingCustomers(false);
    }
  }, [customersSearch]);

  const loadCoupons = useCallback(async (page = 1, search = couponsSearch) => {
    setLoadingCoupons(true);
    setError(null);
    try {
      const res = await hierarchyService.getCouponsReport({
        page,
        limit: 15,
        search: search || undefined,
      });
      if (res.success && res.data) {
        setCoupons(res.data.data || []);
        setCouponsSummary(res.data.summary);
        if (res.data.pagination) setCouponsPagination(res.data.pagination);
      } else {
        setError(res.message || 'Failed to load coupons report');
      }
    } catch (err: any) {
      setError(err.message || 'Error loading coupons');
    } finally {
      setLoadingCoupons(false);
    }
  }, [couponsSearch]);

  const loadInvoices = useCallback(async (page = 1, search = invoicesSearch) => {
    setLoadingInvoices(true);
    setError(null);
    try {
      const res = await hierarchyService.getInvoicesReport({
        page,
        limit: 15,
        search: search || undefined,
      });
      if (res.success && res.data) {
        setInvoices(res.data.data || []);
        setInvoicesSummary(res.data.summary);
        if (res.data.pagination) setInvoicesPagination(res.data.pagination);
      } else {
        setError(res.message || 'Failed to load invoices report');
      }
    } catch (err: any) {
      setError(err.message || 'Error loading invoices');
    } finally {
      setLoadingInvoices(false);
    }
  }, [invoicesSearch]);

  const loadBsms = useCallback(async (page = 1, search = bsmsSearch) => {
    setLoadingBsms(true);
    setError(null);
    try {
      const res = await hierarchyService.getBsmsReport({
        page,
        limit: 15,
        search: search || undefined,
      });
      if (res.success && res.data) {
        setBsms(res.data.bsms || []);
        if (res.data.pagination) setBsmsPagination(res.data.pagination);
      } else {
        setError(res.message || 'Failed to load Silver report');
      }
    } catch (err: any) {
      setError(err.message || 'Error loading Silver managers');
    } finally {
      setLoadingBsms(false);
    }
  }, [bsmsSearch]);

  // Trigger loading when tab changes
  useEffect(() => {
    if (activeTab === 'diamond' && diamondItems.length === 0) loadDiamond();
    if (activeTab === 'platinum' && platinumItems.length === 0) loadPlatinum();
    if (activeTab === 'gold' && goldItems.length === 0) loadGold();
    if ((activeTab === 'silver' || activeTab === 'bsms') && bsms.length === 0) loadBsms(1);
    if (activeTab === 'shops' && shops.length === 0) loadShops(1);
    if (activeTab === 'customers' && customers.length === 0) loadCustomers(1);
    if (activeTab === 'coupons' && coupons.length === 0) loadCoupons(1);
    if (activeTab === 'invoices' && invoices.length === 0) loadInvoices(1);
    if (activeTab === 'overview' && !overviewData) loadOverview();
  }, [activeTab]);

  const handleExportShopsExcel = async () => {
    if (exportingTab) return;
    setExportingTab('shops');
    try {
      const res = await hierarchyService.getShopsReport({
        page: 1,
        limit: 2000,
        search: shopsSearch || undefined,
        status: shopsStatus !== 'All' ? shopsStatus : undefined,
      });
      const list = res.success && Array.isArray(res.data) ? res.data : shops;
      const rows = list.map((s: any, idx: number) => ({
        sr_no: idx + 1,
        id: s.id,
        shop_name: s.shop_name || '—',
        owner_name: s.owner_name || '—',
        contact_no: s.contact_no || '—',
        city: s.city || '—',
        bsm_name: s.bsm_name || 'Unassigned',
        status: s.status || 'Active',
        coupon_count: Number(s.coupon_count || 0),
        customer_count: Number(s.customer_count || 0),
        total_revenue: Number(s.total_revenue || 0),
      }));

      const totalRevenueSum = rows.reduce((acc: number, r: any) => acc + r.total_revenue, 0);
      const totalCouponsSum = rows.reduce((acc: number, r: any) => acc + r.coupon_count, 0);
      const totalCustomersSum = rows.reduce((acc: number, r: any) => acc + r.customer_count, 0);

      await exportToExcel({
        sheetName: 'Shops Report',
        title: 'DHANLAKSHMI MAHA EVENTS - RETAIL SHOPS REPORT',
        subtitle: `Generated on ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} | Total Shops: ${rows.length}`,
        filename: buildExportFilename('Shops_Report', shopsSearch ? 'Filtered' : 'All'),
        columns: [
          { header: 'Sr. No', key: 'sr_no', width: 8, align: 'center' },
          { header: 'Shop ID', key: 'id', width: 12, type: 'string' },
          { header: 'Shop Name', key: 'shop_name', width: 24 },
          { header: 'Owner Name', key: 'owner_name', width: 20 },
          { header: 'Contact No', key: 'contact_no', width: 16, type: 'string' },
          { header: 'Location', key: 'city', width: 16 },
          { header: 'Assigned Silver', key: 'bsm_name', width: 22 },
          { header: 'Status', key: 'status', width: 14 },
          { header: 'Coupons', key: 'coupon_count', width: 14, type: 'number' },
          { header: 'Customers', key: 'customer_count', width: 14, type: 'number' },
          { header: 'Revenue', key: 'total_revenue', width: 16, type: 'currency' },
        ],
        data: rows,
        summaryRows: [
          {
            labelColumn: 'status',
            label: 'Total Summary:',
            values: {
              coupon_count: totalCouponsSum,
              customer_count: totalCustomersSum,
              total_revenue: totalRevenueSum,
            },
          },
        ],
      });
    } catch (err) {
      console.error('Failed to export shops report:', err);
      alert('Failed to export shops report to Excel');
    } finally {
      setExportingTab(null);
    }
  };

  const handleExportCustomersExcel = async () => {
    if (exportingTab) return;
    setExportingTab('customers');
    try {
      const res = await hierarchyService.getCustomersReport({
        page: 1,
        limit: 3000,
        search: customersSearch || undefined,
      });
      const list = res.success && Array.isArray(res.data) ? res.data : customers;
      const rows = list.map((c: any, idx: number) => ({
        sr_no: idx + 1,
        id: c.id,
        name: c.name || '—',
        mobile: c.mobile || '—',
        coupon_count: Number(c.coupon_count || 0),
        shop_name: c.shop_names || c.shop_name || '—',
        created_at: formatISTDate(c.created_at),
      }));

      const totalCouponsSum = rows.reduce((acc: number, r: any) => acc + r.coupon_count, 0);

      await exportToExcel({
        sheetName: 'Customers Report',
        title: 'DHANLAKSHMI MAHA EVENTS - REGISTERED CUSTOMERS REPORT',
        subtitle: `Generated on ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} | Total Customers: ${rows.length}`,
        filename: buildExportFilename('Customers_Report', customersSearch ? 'Filtered' : 'All'),
        columns: [
          { header: 'Sr. No', key: 'sr_no', width: 8, align: 'center' },
          { header: 'Customer ID', key: 'id', width: 14, type: 'string' },
          { header: 'Customer Name', key: 'name', width: 22 },
          { header: 'Mobile Number', key: 'mobile', width: 16, type: 'string' },
          { header: 'Total Coupons', key: 'coupon_count', width: 16, type: 'number' },
          { header: 'Associated Shop', key: 'shop_name', width: 24 },
          { header: 'Registered Date', key: 'created_at', width: 16 },
        ],
        data: rows,
        summaryRows: [
          {
            labelColumn: 'mobile',
            label: 'Total Coupons Issued:',
            values: {
              coupon_count: totalCouponsSum,
            },
          },
        ],
      });
    } catch (err) {
      console.error('Failed to export customers report:', err);
      alert('Failed to export customers report to Excel');
    } finally {
      setExportingTab(null);
    }
  };

  const handleExportCouponsExcel = async () => {
    if (exportingTab) return;
    setExportingTab('coupons');
    try {
      const res = await hierarchyService.getCouponsReport({
        page: 1,
        limit: 3000,
        search: couponsSearch || undefined,
      });
      const list = res.success && Array.isArray(res.data) ? res.data : coupons;
      const rows = list.map((c: any, idx: number) => ({
        sr_no: idx + 1,
        coupon_code: c.serial_no || c.coupon_code || '—',
        status: c.status || 'Available',
        customer_name: c.customer?.name || c.customer_name || '—',
        customer_mobile: c.customer?.mobile || c.customer_mobile || '—',
        shop_name: c.shop?.name || c.shop_name || '—',
        loan_number: c.loan_number || c.customer?.loan_number || '—',
        is_winner: c.is_winner ? 'Yes' : 'No',
      }));

      await exportToExcel({
        sheetName: 'Coupons Report',
        title: 'DHANLAKSHMI MAHA EVENTS - COUPONS AUDIT REPORT',
        subtitle: `Generated on ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} | Total Coupons: ${rows.length}`,
        filename: buildExportFilename('Coupons_Report', couponsSearch ? 'Filtered' : 'All'),
        columns: [
          { header: 'Sr. No', key: 'sr_no', width: 8, align: 'center' },
          { header: 'Coupon Code', key: 'coupon_code', width: 18, type: 'string' },
          { header: 'Status', key: 'status', width: 14 },
          { header: 'Customer Name', key: 'customer_name', width: 22 },
          { header: 'Customer Mobile', key: 'customer_mobile', width: 16, type: 'string' },
          { header: 'Shop Name', key: 'shop_name', width: 24 },
          { header: 'Loan Number', key: 'loan_number', width: 18, type: 'string' },
          { header: 'Winner?', key: 'is_winner', width: 12 },
        ],
        data: rows,
      });
    } catch (err) {
      console.error('Failed to export coupons report:', err);
      alert('Failed to export coupons report to Excel');
    } finally {
      setExportingTab(null);
    }
  };

  const handleExportInvoicesExcel = async () => {
    if (exportingTab) return;
    setExportingTab('invoices');
    try {
      const res = await hierarchyService.getInvoicesReport({
        page: 1,
        limit: 2000,
        search: invoicesSearch || undefined,
      });
      const list = res.success && Array.isArray(res.data) ? res.data : invoices;
      const rows = list.map((inv: any, idx: number) => ({
        sr_no: idx + 1,
        invoice_no: inv.invoice_no || '—',
        shop_name: inv.shop?.name || inv.shop_name || '—',
        package_name: inv.package_name || inv.package?.name || '—',
        amount: Number(inv.amount || 0),
        tax_amount: Number(inv.gst || inv.tax_amount || 0),
        total_amount: Number(inv.grand_total || inv.total_amount || 0),
        status: inv.status || '—',
        payment_mode: inv.payment_mode || '—',
        created_at: formatISTDate(inv.created_at || inv.date),
      }));

      const totalAmountSum = rows.reduce((acc: number, r: any) => acc + r.amount, 0);
      const totalTaxSum = rows.reduce((acc: number, r: any) => acc + r.tax_amount, 0);
      const grandTotalSum = rows.reduce((acc: number, r: any) => acc + r.total_amount, 0);

      await exportToExcel({
        sheetName: 'Invoices Report',
        title: 'DHANLAKSHMI MAHA EVENTS - INVOICES REVENUE REPORT',
        subtitle: `Generated on ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} | Total Invoices: ${rows.length}`,
        filename: buildExportFilename('Invoices_Report', invoicesSearch ? 'Filtered' : 'All'),
        columns: [
          { header: 'Sr. No', key: 'sr_no', width: 8, align: 'center' },
          { header: 'Invoice No', key: 'invoice_no', width: 18, type: 'string' },
          { header: 'Shop Name', key: 'shop_name', width: 24 },
          { header: 'Package', key: 'package_name', width: 16 },
          { header: 'Taxable Amount', key: 'amount', width: 16, type: 'currency' },
          { header: 'GST / Tax', key: 'tax_amount', width: 14, type: 'currency' },
          { header: 'Total Amount', key: 'total_amount', width: 16, type: 'currency' },
          { header: 'Status', key: 'status', width: 14 },
          { header: 'Payment Mode', key: 'payment_mode', width: 16 },
          { header: 'Date', key: 'created_at', width: 14 },
        ],
        data: rows,
        summaryRows: [
          {
            labelColumn: 'package_name',
            label: 'Grand Totals:',
            values: {
              amount: totalAmountSum,
              tax_amount: totalTaxSum,
              total_amount: grandTotalSum,
            },
          },
        ],
      });
    } catch (err) {
      console.error('Failed to export invoices report:', err);
      alert('Failed to export invoices report to Excel');
    } finally {
      setExportingTab(null);
    }
  };

  const handleExportBsmsExcel = async () => {
    if (exportingTab) return;
    setExportingTab('bsms');
    try {
      const res = await hierarchyService.getBsmsReport({
        page: 1,
        limit: 1000,
        search: bsmsSearch || undefined,
      });
      const list = res.success && Array.isArray((res as any).bsms)
        ? (res as any).bsms
        : (Array.isArray((res as any).data) ? (res as any).data : bsms);

      const rows = list.map((b: any, idx: number) => ({
        sr_no: idx + 1,
        name: b.name || '—',
        phone: b.phone || '—',
        email: b.email || '—',
        status: b.status || 'Active',
        shops_assigned: Number(b.shops_count ?? b.shops_assigned ?? 0),
        active_shops: Number(b.active_shops_count ?? b.active_shops ?? 0),
        distinct_customers: Number(b.customers_count ?? b.distinct_customers ?? 0),
        coupons_issued: Number(b.coupons_count ?? b.coupons_issued ?? 0),
        invoices_count: Number(b.invoices_count || 0),
        total_revenue: parseFloat(String(b.revenue ?? b.total_revenue ?? 0)),
      }));

      const totalRevenueSum = rows.reduce((acc: number, r: any) => acc + r.total_revenue, 0);
      const totalShopsSum = rows.reduce((acc: number, r: any) => acc + r.shops_assigned, 0);
      const totalActiveShopsSum = rows.reduce((acc: number, r: any) => acc + r.active_shops, 0);
      const totalCustomersSum = rows.reduce((acc: number, r: any) => acc + r.distinct_customers, 0);
      const totalCouponsSum = rows.reduce((acc: number, r: any) => acc + r.coupons_issued, 0);
      const totalInvoicesSum = rows.reduce((acc: number, r: any) => acc + r.invoices_count, 0);

      await exportToExcel({
        sheetName: `${levelLabel('BSM')} Performance`,
        title: `DHANLAKSHMI MAHA EVENTS - ${levelLabel('BSM', 'upper')} MANAGERS REPORT`,
        subtitle: `Generated on ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} | Total Silver Managers: ${rows.length}`,
        filename: buildExportFilename('Silver_Managers_Report', bsmsSearch ? 'Filtered' : 'All'),
        columns: [
          { header: 'Sr. No', key: 'sr_no', width: 8, align: 'center' },
          { header: 'Silver Manager', key: 'name', width: 22 },
          { header: 'Phone / Mobile', key: 'phone', width: 16, type: 'string' },
          { header: 'Email', key: 'email', width: 24 },
          { header: 'Status', key: 'status', width: 14 },
          { header: 'Shops Assigned', key: 'shops_assigned', width: 16, type: 'number' },
          { header: 'Active Shops', key: 'active_shops', width: 14, type: 'number' },
          { header: 'Distinct Customers', key: 'distinct_customers', width: 18, type: 'number' },
          { header: 'Coupons Issued', key: 'coupons_issued', width: 16, type: 'number' },
          { header: 'Invoices Count', key: 'invoices_count', width: 16, type: 'number' },
          { header: 'Total Revenue', key: 'total_revenue', width: 18, type: 'currency' },
        ],
        data: rows,
        summaryRows: [
          {
            labelColumn: 'status',
            label: 'Total Summary:',
            values: {
              shops_assigned: totalShopsSum,
              active_shops: totalActiveShopsSum,
              distinct_customers: totalCustomersSum,
              coupons_issued: totalCouponsSum,
              invoices_count: totalInvoicesSum,
              total_revenue: totalRevenueSum,
            },
          },
        ],
      });
    } catch (err) {
      console.error('Failed to export Silver report:', err);
      alert('Failed to export Silver report to Excel');
    } finally {
      setExportingTab(null);
    }
  };

  return (
    <div className="space-y-4">
      <HierarchyBreadcrumb items={[{ label: 'Hierarchy Reports' }]} />

      <PageHeader
        title="Hierarchy Analytics & Reports"
        subtitle="Territory-scoped operational intelligence, sales metrics, and field performance reports"
      />

      {error && (
        <Alert type="error" title="Report Notice" isDismissible onDismiss={() => setError(null)}>
          {error}
        </Alert>
      )}

      {/* Tabs Navigation */}
      <div className="bg-white rounded-xl border border-[#DDE2E8] p-1.5 shadow-xs">
        <Tabs
          tabs={tabs}
          activeTab={activeTab}
          onChange={(id) => setActiveTab(id)}
          variant="pills"
        />
      </div>

      {/* ══════════════════════════════════════════════════
          TAB 1: OVERVIEW
         ══════════════════════════════════════════════════ */}
      {activeTab === 'overview' && (
        <div className="space-y-6 pt-2">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-[#172033] uppercase tracking-wider">
              Executive Organization Overview
            </h3>
            <div className="flex items-center gap-2">
              <div className="w-44">
                <Select
                  value={overviewRange}
                  onChange={(e) => {
                    setOverviewRange(e.target.value);
                    loadOverview(e.target.value);
                  }}
                  className="text-xs bg-white"
                >
                  <option value="">All Time</option>
                  <option value="today">Today</option>
                  <option value="yesterday">Yesterday</option>
                  <option value="last_7_days">Last 7 Days</option>
                  <option value="last_30_days">Last 30 Days</option>
                  <option value="this_month">This Month</option>
                  <option value="previous_month">Previous Month</option>
                </Select>
              </div>
              <Button variant="outline" size="sm" onClick={() => loadOverview(overviewRange)} disabled={loadingOverview}>
                Refresh
              </Button>
            </div>
          </div>

          {loadingOverview ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">
              {Array.from({ length: 8 }).map((_, i) => (
                <Card key={i} className="p-4 space-y-2">
                  <Skeleton className="h-4 w-20" />
                  <Skeleton className="h-8 w-16" />
                </Card>
              ))}
            </div>
          ) : overviewData ? (
            <div className="space-y-6">
              {/* Hierarchy breakdown */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">
                <StatCard
                  title="Total Diamond Managers"
                  value={overviewData.hierarchy.zsm}
                  icon={<Users className="w-5 h-5 text-[#C79A3B]" />}
                  iconBg="bg-[#FBF6E9]"
                />
                <StatCard
                  title="Total Platinum Managers"
                  value={overviewData.hierarchy.rsm}
                  icon={<Users className="w-5 h-5 text-[#0B1F3A]" />}
                  iconBg="bg-[#0B1F3A]/10"
                />
                <StatCard
                  title="Total Gold Managers"
                  value={overviewData.hierarchy.asm}
                  icon={<Users className="w-5 h-5 text-[#1557B0]" />}
                  iconBg="bg-[#1557B0]/10"
                />
                <StatCard
                  title="Total Silver Managers"
                  value={overviewData.hierarchy.bsm}
                  icon={<Users className="w-5 h-5 text-[#218838]" />}
                  iconBg="bg-[#EAF5ED]"
                />
              </div>

              {/* Shops & Customers */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">
                <StatCard
                  title="Total Shops"
                  value={overviewData.shops.total}
                  subValue={`${overviewData.shops.active} Active`}
                  icon={<Store className="w-5 h-5 text-[#1557B0]" />}
                  iconBg="bg-[#1557B0]/10"
                />
                <StatCard
                  title="Total Customers"
                  value={overviewData.customers.total}
                  icon={<Users className="w-5 h-5 text-[#0B1F3A]" />}
                  iconBg="bg-[#0B1F3A]/10"
                />
                <StatCard
                  title="Total Coupons"
                  value={overviewData.coupons.total}
                  subValue={`${overviewData.coupons.assigned} Assigned`}
                  icon={<Ticket className="w-5 h-5 text-[#C79A3B]" />}
                  iconBg="bg-[#FBF6E9]"
                />
                <StatCard
                  title="Winners"
                  value={overviewData.coupons.winners}
                  icon={<Award className="w-5 h-5 text-[#218838]" />}
                  iconBg="bg-[#EAF5ED]"
                />
              </div>

              {/* Financial cards */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 sm:gap-4">
                <StatCard
                  title="Total Invoice Revenue"
                  value={`₹${overviewData.invoices.total_revenue}`}
                  subValue={`${overviewData.invoices.total_invoices} Invoices`}
                  icon={<IndianRupee className="w-5 h-5 text-[#1557B0]" />}
                  iconBg="bg-[#1557B0]/10"
                />
                <StatCard
                  title="Paid Invoice Revenue"
                  value={`₹${overviewData.invoices.paid_revenue}`}
                  subValue="Collected"
                  icon={<IndianRupee className="w-5 h-5 text-[#218838]" />}
                  iconBg="bg-[#EAF5ED]"
                />
                <StatCard
                  title="Outstanding Invoice Balance"
                  value={`₹${overviewData.invoices.balance_revenue}`}
                  subValue="Pending"
                  icon={<IndianRupee className="w-5 h-5 text-[#C62828]" />}
                  iconBg="bg-[#FDE8E8]"
                />
              </div>
            </div>
          ) : null}
        </div>
      )}

      {/* ══════════════════════════════════════════════════
          TAB 1: DIAMOND PERFORMANCE
         ══════════════════════════════════════════════════ */}
      {activeTab === 'diamond' && (
        <ManagerPerformanceTable
          title="Diamond Leadership Performance"
          roleDisplayName="Diamond"
          items={diamondItems}
          loading={loadingDiamond}
          onRefresh={loadDiamond}
          badgeVariant="gold"
        />
      )}

      {/* ══════════════════════════════════════════════════
          TAB 2: PLATINUM PERFORMANCE
         ══════════════════════════════════════════════════ */}
      {activeTab === 'platinum' && (
        <ManagerPerformanceTable
          title="Platinum Leadership Performance"
          roleDisplayName="Platinum"
          items={platinumItems}
          loading={loadingPlatinum}
          onRefresh={loadPlatinum}
          badgeVariant="navy"
        />
      )}

      {/* ══════════════════════════════════════════════════
          TAB 3: GOLD PERFORMANCE
         ══════════════════════════════════════════════════ */}
      {activeTab === 'gold' && (
        <ManagerPerformanceTable
          title="Gold Leadership Performance"
          roleDisplayName="Gold"
          items={goldItems}
          loading={loadingGold}
          badgeVariant="accent"
          onRefresh={loadGold}
        />
      )}

      {/* ══════════════════════════════════════════════════
          TAB 3: SHOPS REPORT
         ══════════════════════════════════════════════════ */}
      {activeTab === 'shops' && (
        <div className="space-y-4 pt-2">
          {/* Filter Bar */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 bg-white p-3.5 rounded-xl border border-[#DDE2E8]">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#8E98A8] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search by shop name, owner, contact, city..."
                value={shopsSearch}
                onChange={(e) => {
                  setShopsSearch(e.target.value);
                  loadShops(1, e.target.value, shopsStatus);
                }}
                className="w-full pl-9 pr-4 py-1.5 text-xs sm:text-sm border border-[#DDE2E8] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20"
              />
            </div>
            <div className="w-40">
              <Select
                value={shopsStatus}
                onChange={(e) => {
                  setShopsStatus(e.target.value);
                  loadShops(1, shopsSearch, e.target.value);
                }}
                className="text-xs sm:text-sm"
              >
                <option value="All">All Statuses</option>
                <option value="Approved">Approved</option>
                <option value="Pending">Pending</option>
                <option value="Rejected">Rejected</option>
              </Select>
            </div>
            <AdminExcelExportButton
              onClick={handleExportShopsExcel}
              loading={exportingTab === 'shops'}
              disabled={loadingShops || shopsPagination.total === 0}
              totalCount={shopsPagination.total}
              label="Export Excel"
            />
          </div>

          {loadingShops ? (
            <div className="bg-white p-6 rounded-xl border border-[#DDE2E8] space-y-4">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : shops.length === 0 ? (
            <EmptyState
              icon={<Store className="w-8 h-8 text-[#8E98A8]" />}
              title="No Shops Found"
              description="No shops matched your search or status filters."
            />
          ) : (
            <div className="space-y-4">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Shop Name</TableHead>
                    <TableHead>Owner & Contact</TableHead>
                    <TableHead>Location</TableHead>
                    <TableHead>Assigned Silver</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Customers</TableHead>
                    <TableHead>Coupons</TableHead>
                    <TableHead>Invoices</TableHead>
                    <TableHead className="text-right">
                      {applyRevenueAdjustment ? (
                        <span className="inline-flex items-center gap-1 justify-end" title={revenueTooltip}>
                          <span>Revenue</span>
                          <Info className="w-3.5 h-3.5 text-blue-500 cursor-help" />
                        </span>
                      ) : (
                        'Revenue'
                      )}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {shops.map((s) => (
                    <TableRow key={s.id}>
                      <TableCell className="font-bold text-[#172033]">{s.shop_name}</TableCell>
                      <TableCell className="text-xs">
                        <span className="block font-medium">{s.owner_name}</span>
                        <span className="text-[#8E98A8]">{s.contact_no}</span>
                      </TableCell>
                      <TableCell className="text-xs text-[#5F6878]">
                        {s.city}, {s.district || s.state}
                      </TableCell>
                      <TableCell className="text-xs">
                        {s.bsm_name ? (
                          <span className="font-medium text-[#172033]">{s.bsm_name}</span>
                        ) : (
                          <span className="text-[#8E98A8] italic">Unassigned</span>
                        )}
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={s.status} />
                      </TableCell>
                      <TableCell>{s.customer_count}</TableCell>
                      <TableCell>{s.coupon_count}</TableCell>
                      <TableCell>{s.invoice_count}</TableCell>
                      <TableCell className="text-right font-semibold text-[#1557B0]">
                        ₹{Number(s.total_revenue).toFixed(2)}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>

              <Pagination
                currentPage={shopsPagination.page}
                totalPages={shopsPagination.totalPages}
                totalItems={shopsPagination.total}
                pageSize={shopsPagination.limit}
                onPageChange={(p) => loadShops(p)}
              />
            </div>
          )}
        </div>
      )}

      {/* ══════════════════════════════════════════════════
          TAB 4: CUSTOMERS REPORT
         ══════════════════════════════════════════════════ */}
      {activeTab === 'customers' && (
        <div className="space-y-4 pt-2">
          <div className="flex items-center gap-3 bg-white p-3.5 rounded-xl border border-[#DDE2E8]">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#8E98A8] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search customers by name or mobile..."
                value={customersSearch}
                onChange={(e) => {
                  setCustomersSearch(e.target.value);
                  loadCustomers(1, e.target.value);
                }}
                className="w-full pl-9 pr-4 py-1.5 text-xs sm:text-sm border border-[#DDE2E8] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20"
              />
            </div>
            <AdminExcelExportButton
              onClick={handleExportCustomersExcel}
              loading={exportingTab === 'customers'}
              disabled={loadingCustomers || customersPagination.total === 0}
              totalCount={customersPagination.total}
              label="Export Excel"
            />
          </div>

          {loadingCustomers ? (
            <div className="bg-white p-6 rounded-xl border border-[#DDE2E8] space-y-4">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : customers.length === 0 ? (
            <EmptyState
              icon={<Users className="w-8 h-8 text-[#8E98A8]" />}
              title="No Customers Found"
              description="No customers found in authorized operational territory."
            />
          ) : (
            <div className="space-y-4">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Customer Name</TableHead>
                    <TableHead>Mobile</TableHead>
                    <TableHead>Loan Number(s)</TableHead>
                    <TableHead>Shopping Amount</TableHead>
                    <TableHead>Associated Shops</TableHead>
                    <TableHead>Territory Silvers</TableHead>
                    <TableHead>Created Date</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {customers.map((c) => (
                    <TableRow key={c.id}>
                      <TableCell className="font-bold text-[#172033]">{c.name}</TableCell>
                      <TableCell className="text-xs font-medium text-[#172033]">{c.mobile}</TableCell>
                      <TableCell className="font-mono text-xs text-[#172033]">{c.loan_numbers || '—'}</TableCell>
                      <TableCell className="font-bold text-xs text-[#218838]">
                        ₹{Number(c.shopping_amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </TableCell>
                      <TableCell className="text-xs text-[#5F6878] max-w-xs truncate">
                        {c.shop_names || 'N/A'}
                      </TableCell>
                      <TableCell className="text-xs text-[#5F6878]">
                        {c.bsm_names || 'Unassigned'}
                      </TableCell>
                      <TableCell className="text-xs text-[#5F6878] whitespace-nowrap">
                        {c.created_at ? formatISTDate(c.created_at) : 'N/A'}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>

              <Pagination
                currentPage={customersPagination.page}
                totalPages={customersPagination.totalPages}
                totalItems={customersPagination.total}
                pageSize={customersPagination.limit}
                onPageChange={(p) => loadCustomers(p)}
              />
            </div>
          )}
        </div>
      )}

      {/* ══════════════════════════════════════════════════
          TAB 5: COUPONS REPORT
         ══════════════════════════════════════════════════ */}
      {activeTab === 'coupons' && (
        <div className="space-y-4 pt-2">
          {/* Coupon Summary Cards */}
          {couponsSummary && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">
              <StatCard
                title="Total Coupons"
                value={couponsSummary.total}
                icon={<Ticket className="w-5 h-5 text-[#1557B0]" />}
                iconBg="bg-[#1557B0]/10"
              />
              <StatCard
                title="Assigned to Customer"
                value={couponsSummary.assigned}
                icon={<CheckCircle2 className="w-5 h-5 text-[#218838]" />}
                iconBg="bg-[#EAF5ED]"
              />
              <StatCard
                title="Available / Generated"
                value={couponsSummary.available}
                icon={<Ticket className="w-5 h-5 text-[#5F6878]" />}
                iconBg="bg-[#F1F3F6]"
              />
              <StatCard
                title="Winners"
                value={couponsSummary.winners}
                icon={<Award className="w-5 h-5 text-[#C79A3B]" />}
                iconBg="bg-[#FBF6E9]"
              />
            </div>
          )}

          <div className="flex items-center gap-3 bg-white p-3.5 rounded-xl border border-[#DDE2E8]">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#8E98A8] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search coupons by serial number, shop, customer name or mobile..."
                value={couponsSearch}
                onChange={(e) => {
                  setCouponsSearch(e.target.value);
                  loadCoupons(1, e.target.value);
                }}
                className="w-full pl-9 pr-4 py-1.5 text-xs sm:text-sm border border-[#DDE2E8] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20"
              />
            </div>
            <AdminExcelExportButton
              onClick={handleExportCouponsExcel}
              loading={exportingTab === 'coupons'}
              disabled={loadingCoupons || couponsPagination.total === 0}
              totalCount={couponsPagination.total}
              label="Export Excel"
            />
          </div>

          {loadingCoupons ? (
            <div className="bg-white p-6 rounded-xl border border-[#DDE2E8] space-y-4">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : coupons.length === 0 ? (
            <EmptyState
              icon={<Ticket className="w-8 h-8 text-[#8E98A8]" />}
              title="No Coupons Found"
              description="No coupons match your query."
            />
          ) : (
            <div className="space-y-4">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Serial No</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Winner</TableHead>
                    <TableHead>Shop</TableHead>
                    <TableHead>Silver</TableHead>
                    <TableHead>Customer</TableHead>
                    <TableHead>Created Date</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {coupons.map((cpn) => (
                    <TableRow key={cpn.id}>
                      <TableCell className="font-mono font-bold text-xs text-[#172033]">
                        {cpn.serial_no}
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={cpn.status} />
                      </TableCell>
                      <TableCell>
                        {cpn.is_winner ? (
                          <Badge variant="gold" size="sm">
                            Winner
                          </Badge>
                        ) : (
                          <span className="text-[#8E98A8] text-xs">—</span>
                        )}
                      </TableCell>
                      <TableCell className="text-xs font-medium text-[#172033]">
                        {cpn.shop?.name || 'N/A'}
                      </TableCell>
                      <TableCell className="text-xs text-[#5F6878]">
                        {cpn.bsm?.name || 'Unassigned'}
                      </TableCell>
                      <TableCell className="text-xs">
                        {cpn.customer ? (
                          <div>
                            <span className="font-medium text-[#172033] block">
                              {cpn.customer.name}
                            </span>
                            <span className="text-[#8E98A8] text-[11px] block">
                              {cpn.customer.mobile}
                            </span>
                            {(cpn.customer.loan_number || cpn.loan_number) && (
                              <span className="text-[#1557B0] text-[11px] font-mono block">
                                Loan: {cpn.customer.loan_number || cpn.loan_number}
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-[#8E98A8] italic">Unassigned</span>
                        )}
                      </TableCell>
                      <TableCell className="text-xs text-[#5F6878] whitespace-nowrap">
                        {cpn.created_at ? formatISTDate(cpn.created_at) : 'N/A'}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>

              <Pagination
                currentPage={couponsPagination.page}
                totalPages={couponsPagination.totalPages}
                totalItems={couponsPagination.total}
                pageSize={couponsPagination.limit}
                onPageChange={(p) => loadCoupons(p)}
              />
            </div>
          )}
        </div>
      )}

      {/* ══════════════════════════════════════════════════
          TAB 6: INVOICES REPORT
         ══════════════════════════════════════════════════ */}
      {activeTab === 'invoices' && (
        <div className="space-y-4 pt-2">
          {/* Invoice Revenue Summary Cards */}
          {invoicesSummary && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5 sm:gap-4">
              <StatCard
                title="Total Invoice Revenue"
                value={`₹${invoicesSummary.total_revenue}`}
                subValue={`${invoicesSummary.total_invoices} Invoices`}
                icon={<IndianRupee className="w-5 h-5 text-[#1557B0]" />}
                iconBg="bg-[#1557B0]/10"
              />
              <StatCard
                title="Paid Invoice Revenue"
                value={`₹${invoicesSummary.paid_revenue}`}
                subValue="Collected"
                icon={<IndianRupee className="w-5 h-5 text-[#218838]" />}
                iconBg="bg-[#EAF5ED]"
              />
              <StatCard
                title="Outstanding Invoice Balance"
                value={`₹${invoicesSummary.balance_revenue}`}
                subValue="Receivable"
                icon={<IndianRupee className="w-5 h-5 text-[#C62828]" />}
                iconBg="bg-[#FDE8E8]"
              />
            </div>
          )}

          <div className="flex items-center gap-3 bg-white p-3.5 rounded-xl border border-[#DDE2E8]">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#8E98A8] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search invoices by invoice number, shop name, or owner..."
                value={invoicesSearch}
                onChange={(e) => {
                  setInvoicesSearch(e.target.value);
                  loadInvoices(1, e.target.value);
                }}
                className="w-full pl-9 pr-4 py-1.5 text-xs sm:text-sm border border-[#DDE2E8] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20"
              />
            </div>
            <AdminExcelExportButton
              onClick={handleExportInvoicesExcel}
              loading={exportingTab === 'invoices'}
              disabled={loadingInvoices || invoicesPagination.total === 0}
              totalCount={invoicesPagination.total}
              label="Export Excel"
            />
          </div>

          {loadingInvoices ? (
            <div className="bg-white p-6 rounded-xl border border-[#DDE2E8] space-y-4">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : invoices.length === 0 ? (
            <EmptyState
              icon={<FileText className="w-8 h-8 text-[#8E98A8]" />}
              title="No Invoices Found"
              description="No invoice records found matching your filters."
            />
          ) : (
            <div className="space-y-4">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Invoice No</TableHead>
                    <TableHead>Shop Name</TableHead>
                    <TableHead>Date</TableHead>
                    <TableHead>Grand Total</TableHead>
                    <TableHead>Paid</TableHead>
                    <TableHead>Balance</TableHead>
                    <TableHead>Territory Silver</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {invoices.map((inv) => (
                    <TableRow key={inv.id}>
                      <TableCell className="font-mono font-bold text-xs text-[#172033]">
                        {inv.invoice_no}
                      </TableCell>
                      <TableCell className="text-xs font-semibold text-[#172033]">
                        {inv.shop?.name || 'N/A'}
                      </TableCell>
                      <TableCell className="text-xs text-[#5F6878] whitespace-nowrap">
                        {inv.date ? formatISTDate(inv.date) : 'N/A'}
                      </TableCell>
                      <TableCell className="font-semibold text-xs text-[#172033]">
                        ₹{Number(inv.grand_total).toFixed(2)}
                      </TableCell>
                      <TableCell className="font-semibold text-xs text-[#218838]">
                        ₹{Number(inv.paid).toFixed(2)}
                      </TableCell>
                      <TableCell className="font-semibold text-xs text-[#C62828]">
                        ₹{Number(inv.balance).toFixed(2)}
                      </TableCell>
                      <TableCell className="text-xs text-[#5F6878]">
                        {inv.bsm?.name || 'Unassigned'}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>

              <Pagination
                currentPage={invoicesPagination.page}
                totalPages={invoicesPagination.totalPages}
                totalItems={invoicesPagination.total}
                pageSize={invoicesPagination.limit}
                onPageChange={(p) => loadInvoices(p)}
              />
            </div>
          )}
        </div>
      )}

      {/* ══════════════════════════════════════════════════
          TAB 4: SILVER PERFORMANCE REPORT
         ══════════════════════════════════════════════════ */}
      {(activeTab === 'silver' || activeTab === 'bsms') && (
        <div className="space-y-4 pt-2">
          <div className="flex items-center gap-3 bg-white p-3.5 rounded-xl border border-[#DDE2E8]">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#8E98A8] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search Silver Manager by name, phone, or email..."
                value={bsmsSearch}
                onChange={(e) => {
                  setBsmsSearch(e.target.value);
                  loadBsms(1, e.target.value);
                }}
                className="w-full pl-9 pr-4 py-1.5 text-xs sm:text-sm border border-[#DDE2E8] rounded-xl focus:outline-none focus:ring-2 focus:ring-[#1557B0]/20"
              />
            </div>
            <AdminExcelExportButton
              onClick={handleExportBsmsExcel}
              loading={exportingTab === 'bsms'}
              disabled={loadingBsms || bsmsPagination.total === 0}
              totalCount={bsmsPagination.total}
              label="Export Excel"
            />
          </div>

          {loadingBsms ? (
            <div className="bg-white p-6 rounded-xl border border-[#DDE2E8] space-y-4">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-12 w-full" />
              ))}
            </div>
          ) : bsms.length === 0 ? (
            <EmptyState
              icon={<UserCheck className="w-8 h-8 text-[#8E98A8]" />}
              title="No Silver Managers Found"
              description="No Silver Managers found in the corporate hierarchy."
            />
          ) : (
            <div className="space-y-4">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Silver Manager</TableHead>
                    <TableHead>Contact</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Shops Assigned</TableHead>
                    <TableHead>Active Shops</TableHead>
                    <TableHead>Customers</TableHead>
                    <TableHead>Coupons</TableHead>
                    <TableHead>Invoices</TableHead>
                    <TableHead className="text-right">
                      {applyRevenueAdjustment ? (
                        <span className="inline-flex items-center gap-1 justify-end" title={revenueTooltip}>
                          <span>Total Revenue</span>
                          <Info className="w-3.5 h-3.5 text-blue-500 cursor-help" />
                        </span>
                      ) : (
                        'Total Revenue'
                      )}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {bsms.map((b) => (
                    <TableRow key={b.id}>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <div className="w-7 h-7 rounded bg-[#218838]/15 text-[#218838] font-bold text-xs flex items-center justify-center select-none">
                            {getHierarchyShortLabel('BSM')}
                          </div>
                          <span className="font-bold text-sm text-[#172033]">{b.name}</span>
                        </div>
                      </TableCell>
                      <TableCell className="text-xs text-[#5F6878]">
                        <span className="block font-medium text-[#172033]">{b.phone}</span>
                        {b.email && <span>{b.email}</span>}
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={b.status} />
                      </TableCell>
                      <TableCell>{b.shops_count}</TableCell>
                      <TableCell>{b.active_shops_count}</TableCell>
                      <TableCell>{b.customers_count}</TableCell>
                      <TableCell>{b.coupons_count}</TableCell>
                      <TableCell>{b.invoices_count}</TableCell>
                      <TableCell className="text-right font-semibold text-[#1557B0]">
                        ₹{b.revenue ?? b.total_revenue ?? '0.00'}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>

              <Pagination
                currentPage={bsmsPagination.page}
                totalPages={bsmsPagination.totalPages}
                totalItems={bsmsPagination.total}
                pageSize={bsmsPagination.limit}
                onPageChange={(p) => loadBsms(p)}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default HierarchyReportsPage;
