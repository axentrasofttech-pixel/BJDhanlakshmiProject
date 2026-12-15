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
  ChevronLeft,
  ChevronRight,
  ArrowLeft,
  ArrowRight,
  IndianRupee,
  Phone,
  Copy,
  Check,
  X,
  FileText,
  Calendar,
  Layers,
  Sparkles,
  ShieldCheck
} from 'lucide-react';
import { useAdminDiamondScope } from '../../context/DiamondScopeContext';
import { formatISTDateTime } from '../../utils/timezone';
import { exportToExcel, buildExportFilename } from '../../utils/excelExport';
import AdminExcelExportButton from '../../components/admin/AdminExcelExportButton';
import { useSystemSettings, RevenueTooltip } from '../../context/SystemSettingsContext';

interface LocationDistributionItem {
  location_id: number | null;
  location_name: string;
  display_order: number;
  total_coupons: number;
  assigned_coupons: number;
  unassigned_coupons: number;
  assignment_rate: number;
  zsm_id?: number | null;
  zsm_name?: string | null;
}

interface RetailerDistributionItem {
  retailer_id: number;
  shop_name: string;
  owner_name: string;
  contact_no: string;
  total_coupons: number;
  assigned_coupons: number;
  unassigned_coupons: number;
  assignment_rate: number;
}

interface CustomerCouponAssignmentItem {
  assignment_id: number;
  coupon_id: string;
  coupon_number: string;
  loan_number: string | null;
  coupon_amount: number;
  assigned_at: string | null;
  customer_id: number;
  customer_name: string;
  customer_mobile: string;
  territory_name: string;
}

interface DistributionSummary {
  total_coupons: number;
  assigned_coupons: number;
  unassigned_coupons: number;
}

interface CustomerSummary {
  total_customer_coupons: number;
  total_customers: number;
  total_coupon_value: number;
}

export const CouponDistributionView: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { selectedDiamond, isAllDiamonds, selectedDiamondUser, scopeHeader } = useAdminDiamondScope();
  const { applyRevenueAdjustment, formatAdjustedRevenue } = useSystemSettings();

  // Route extraction
  // Level 3: /admin/coupons/distribution/location/:locationId/retailer/:retailerId
  // Level 2: /admin/coupons/distribution/location/:locationId
  // Level 1: /admin/coupons/distribution
  const retMatch = location.pathname.match(/\/admin\/coupons\/distribution\/location\/([^/]+)\/retailer\/([^/]+)/);
  const locMatch = location.pathname.match(/\/admin\/coupons\/distribution\/location\/([^/]+)/);

  const routeLocationId = locMatch ? locMatch[1] : null;
  const routeRetailerId = retMatch ? retMatch[2] : null;

  const currentLevel: 1 | 2 | 3 = retMatch ? 3 : (locMatch ? 2 : 1);

  // Common Token Helper
  const getAuthToken = () => {
    return (
      localStorage.getItem('token') ||
      localStorage.getItem('adminToken') ||
      sessionStorage.getItem('admin_token') ||
      sessionStorage.getItem('admin') ||
      ''
    );
  };

  const getAdminId = () => {
    return sessionStorage.getItem('admin_id') || localStorage.getItem('admin_id') || '';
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
  const [locationActiveOnly, setLocationActiveOnly] = useState<boolean>(false);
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

  // Reset pagination on diamond scope change
  useEffect(() => {
    setLocationPage(1);
    setRetailerPage(1);
    setCustomerPage(1);
  }, [selectedDiamond]);

  // Handle Copy to Clipboard
  const handleCopyCode = (code: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    navigator.clipboard.writeText(code);
    setCopiedCouponId(code);
    setTimeout(() => setCopiedCouponId(null), 2000);
  };

  const fetchLocationsSeqRef = React.useRef(0);
  const fetchRetailersSeqRef = React.useRef(0);
  const fetchCustomersSeqRef = React.useRef(0);

  // -------------------------------------------------------------
  // FETCH LEVEL 1: LOCATIONS
  // -------------------------------------------------------------
  const fetchLocations = useCallback(async () => {
    const seq = ++fetchLocationsSeqRef.current;
    setLoadingLocations(true);
    setErrorMessage(null);
    try {
      const token = getAuthToken();
      const adminId = getAdminId();
      const headers: Record<string, string> = { ...scopeHeader };
      if (token) headers['Authorization'] = `Bearer ${token}`;
      if (adminId) headers['x-admin-id'] = String(adminId);

      const qs = !isAllDiamonds && selectedDiamond ? `?zsm_id=${encodeURIComponent(selectedDiamond)}` : '';
      const res = await fetch(`/api/admin/coupons/distribution/locations${qs}`, { headers });
      if (!res.ok) {
        throw new Error(`Failed to load location distribution (HTTP ${res.status})`);
      }
      const data = await res.json();
      if (seq !== fetchLocationsSeqRef.current) return;

      if (data.success) {
        setLocations(data.locations || []);
        if (data.summary) {
          setLevel1Summary(data.summary);
        }
      } else {
        throw new Error(data.error || 'Failed to load locations');
      }
    } catch (err: any) {
      if (seq !== fetchLocationsSeqRef.current) return;
      console.error('Error fetching locations:', err);
      setErrorMessage(err.message || 'Failed to load territory distribution.');
    } finally {
      if (seq === fetchLocationsSeqRef.current) {
        setLoadingLocations(false);
      }
    }
  }, [isAllDiamonds, selectedDiamond, scopeHeader]);

  // -------------------------------------------------------------
  // FETCH LEVEL 2: RETAILERS FOR LOCATION
  // -------------------------------------------------------------
  const fetchRetailers = useCallback(async (locId: string, search: string = '') => {
    const seq = ++fetchRetailersSeqRef.current;
    setLoadingRetailers(true);
    setErrorMessage(null);
    try {
      const token = getAuthToken();
      const adminId = getAdminId();
      const headers: Record<string, string> = { ...scopeHeader };
      if (token) headers['Authorization'] = `Bearer ${token}`;
      if (adminId) headers['x-admin-id'] = String(adminId);

      const params = new URLSearchParams();
      params.append('location_id', locId);
      if (!isAllDiamonds && selectedDiamond) {
        params.append('zsm_id', selectedDiamond);
      }
      if (search.trim()) params.append('search', search.trim());

      const res = await fetch(`/api/admin/coupons/distribution/retailers?${params.toString()}`, { headers });
      if (!res.ok) {
        throw new Error(`Failed to load retailer distribution (HTTP ${res.status})`);
      }
      const data = await res.json();
      if (seq !== fetchRetailersSeqRef.current) return;

      if (data.success) {
        setRetailers(data.retailers || []);
        setLevel2LocationName(data.location?.name || 'Territory');
        if (data.summary) {
          setLevel2Summary(data.summary);
        }
      } else {
        throw new Error(data.error || 'Failed to load retailers');
      }
    } catch (err: any) {
      if (seq !== fetchRetailersSeqRef.current) return;
      console.error('Error fetching retailers:', err);
      setErrorMessage(err.message || 'Failed to load retailer distribution.');
    } finally {
      if (seq === fetchRetailersSeqRef.current) {
        setLoadingRetailers(false);
      }
    }
  }, [isAllDiamonds, selectedDiamond, scopeHeader]);

  // -------------------------------------------------------------
  // FETCH LEVEL 3: CUSTOMERS FOR RETAILER
  // -------------------------------------------------------------
  const fetchCustomers = useCallback(async (retId: string, search: string = '') => {
    const seq = ++fetchCustomersSeqRef.current;
    setLoadingCustomers(true);
    setErrorMessage(null);
    try {
      const token = getAuthToken();
      const adminId = getAdminId();
      const headers: Record<string, string> = { ...scopeHeader };
      if (token) headers['Authorization'] = `Bearer ${token}`;
      if (adminId) headers['x-admin-id'] = String(adminId);

      const params = new URLSearchParams();
      params.append('retailer_id', retId);
      if (!isAllDiamonds && selectedDiamond) {
        params.append('zsm_id', selectedDiamond);
      }
      if (search.trim()) params.append('search', search.trim());

      const res = await fetch(`/api/admin/coupons/distribution/customers?${params.toString()}`, { headers });
      if (!res.ok) {
        throw new Error(`Failed to load customer coupons (HTTP ${res.status})`);
      }
      const data = await res.json();
      if (seq !== fetchCustomersSeqRef.current) return;

      if (data.success) {
        setCustomers(data.customers || []);
        if (data.retailer) {
          setCustomerRetailerInfo(data.retailer);
        }
        if (data.summary) {
          setLevel3Summary(data.summary);
        }
      } else {
        throw new Error(data.error || 'Failed to load customer coupons');
      }
    } catch (err: any) {
      if (seq !== fetchCustomersSeqRef.current) return;
      console.error('Error fetching customers:', err);
      setErrorMessage(err.message || 'Failed to load customer coupons.');
    } finally {
      if (seq === fetchCustomersSeqRef.current) {
        setLoadingCustomers(false);
      }
    }
  }, [isAllDiamonds, selectedDiamond, scopeHeader]);

  // Level-based Fetch Trigger
  useEffect(() => {
    if (currentLevel === 1) {
      fetchLocations();
    } else if (currentLevel === 2 && routeLocationId) {
      fetchRetailers(routeLocationId, debouncedRetailerSearch);
    } else if (currentLevel === 3 && routeRetailerId) {
      fetchCustomers(routeRetailerId, debouncedCustomerSearch);
    }
  }, [currentLevel, routeLocationId, routeRetailerId, debouncedRetailerSearch, debouncedCustomerSearch, fetchLocations, fetchRetailers, fetchCustomers]);

  // -------------------------------------------------------------
  // FILTERED & PAGINATED DATA
  // -------------------------------------------------------------

  // Level 1: Filtered Locations
  const filteredLocations = useMemo(() => {
    let list = locations;
    if (locationActiveOnly) {
      list = list.filter(loc => loc.total_coupons > 0 || loc.assigned_coupons > 0);
    }
    if (locationSearch.trim()) {
      const q = locationSearch.trim().toLowerCase();
      list = list.filter(loc => loc.location_name.toLowerCase().includes(q));
    }
    return list;
  }, [locations, locationActiveOnly, locationSearch]);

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

  // Helper date formatter
  const formatDateTime = (dateStr: string | null) => {
    return formatISTDateTime(dateStr);
  };

  const [exportingL1, setExportingL1] = useState(false);
  const handleExportLevel1Excel = async () => {
    if (filteredLocations.length === 0) {
      alert('No territory distribution data to export.');
      return;
    }
    setExportingL1(true);
    try {
      const scopeName = !isAllDiamonds && selectedDiamond ? 'Diamond_' + selectedDiamond : 'All';
      const filename = buildExportFilename('Coupon_Distribution_Territories', scopeName);

      const rows = filteredLocations.map((loc: any, idx: number) => [
        idx + 1,
        loc.location_name,
        loc.zsm_name || '—',
        Number(loc.total_coupons || 0),
        Number(loc.assigned_coupons || 0),
        Number(loc.unassigned_coupons || 0),
        (Number(loc.assignment_rate || 0)).toFixed(2) + '%'
      ]);

      const totalRow = [
        'TOTAL',
        filteredLocations.length + ' Territories',
        '',
        Number(level1Summary.total_coupons || 0),
        Number(level1Summary.assigned_coupons || 0),
        Number(level1Summary.unassigned_coupons || 0),
        level1Summary.total_coupons > 0 ? ((level1Summary.assigned_coupons / level1Summary.total_coupons) * 100).toFixed(2) + '%' : '0.00%'
      ];

      await exportToExcel({
        filename,
        sheetName: 'Territories',
        title: 'B.J. DHANLAKSHMI MAHAEVENTS — TERRITORY COUPON DISTRIBUTION',
        subtitle: 'Scope: ' + scopeName + ' | Search: ' + (locationSearch || 'None') + ' | Filter: ' + (locationActiveOnly ? 'Active Only' : 'All'),
        columns: [
          { header: '#', width: 8, align: 'center' },
          { header: 'Location / Territory', width: 28 },
          { header: 'Diamond Zone', width: 20 },
          { header: 'Total Coupons', width: 16, align: 'right' },
          { header: 'Assigned to Customers', width: 22, align: 'right' },
          { header: 'Unassigned Inventory', width: 22, align: 'right' },
          { header: 'Assignment Rate', width: 18, align: 'center' }
        ],
        rows,
        totalRow
      });
    } catch (err: any) {
      alert(err.message || 'Failed to export territory distribution');
    } finally {
      setExportingL1(false);
    }
  };

  const [exportingL2, setExportingL2] = useState(false);
  const handleExportLevel2Excel = async () => {
    if (retailers.length === 0) {
      alert('No retailers to export in this territory.');
      return;
    }
    setExportingL2(true);
    try {
      const locName = level2LocationName || 'Territory';
      const filename = buildExportFilename('Coupon_Distribution_Retailers', locName);

      const rows = retailers.map((r: any, idx: number) => [
        idx + 1,
        r.shop_name,
        r.owner_name || '—',
        r.contact_no || '—',
        Number(r.total_coupons || 0),
        Number(r.assigned_coupons || 0),
        Number(r.unassigned_coupons || 0),
        (Number(r.assignment_rate || 0)).toFixed(2) + '%'
      ]);

      const totalCoupons = retailers.reduce((acc: number, r: any) => acc + Number(r.total_coupons || 0), 0);
      const totalAssigned = retailers.reduce((acc: number, r: any) => acc + Number(r.assigned_coupons || 0), 0);
      const totalUnassigned = retailers.reduce((acc: number, r: any) => acc + Number(r.unassigned_coupons || 0), 0);
      const totalRow = [
        'TOTAL',
        retailers.length + ' Retailers',
        '',
        '',
        totalCoupons,
        totalAssigned,
        totalUnassigned,
        totalCoupons > 0 ? ((totalAssigned / totalCoupons) * 100).toFixed(2) + '%' : '0.00%'
      ];

      await exportToExcel({
        filename,
        sheetName: 'Retailers',
        title: 'B.J. DHANLAKSHMI MAHAEVENTS — ' + locName.toUpperCase() + ' RETAILERS DISTRIBUTION',
        subtitle: 'Territory: ' + locName + ' | Search: ' + (retailerSearch || 'None'),
        columns: [
          { header: '#', width: 8, align: 'center' },
          { header: 'Shop Name', width: 28 },
          { header: 'Owner Name', width: 22 },
          { header: 'Mobile Number', width: 16, align: 'center' },
          { header: 'Total Coupons', width: 16, align: 'right' },
          { header: 'Assigned to Customers', width: 22, align: 'right' },
          { header: 'Unassigned Inventory', width: 22, align: 'right' },
          { header: 'Assignment Rate', width: 18, align: 'center' }
        ],
        rows,
        totalRow
      });
    } catch (err: any) {
      alert(err.message || 'Failed to export retailer distribution');
    } finally {
      setExportingL2(false);
    }
  };

  const [exportingL3, setExportingL3] = useState(false);
  const handleExportLevel3Excel = async () => {
    if (customers.length === 0) {
      alert('No customer assignments to export.');
      return;
    }
    setExportingL3(true);
    try {
      const shopName = customerRetailerInfo?.shop_name || 'Retailer';
      const filename = buildExportFilename('Customer_Coupon_Assignments', shopName);

      const rows = customers.map((c: any, idx: number) => [
        idx + 1,
        c.coupon_number || c.coupon_id,
        c.customer_name || '—',
        c.customer_mobile || '—',
        c.loan_number || '—',
        parseFloat(String(c.coupon_amount || 0)),
        c.territory_name || '—'
      ]);

      const totalAmount = customers.reduce((acc: number, c: any) => acc + parseFloat(String(c.coupon_amount || 0)), 0);
      const totalRow = [
        'TOTAL',
        customers.length + ' Coupons',
        '',
        '',
        'Total Value:',
        totalAmount,
        ''
      ];

      await exportToExcel({
        filename,
        sheetName: 'Customer Coupons',
        title: 'B.J. DHANLAKSHMI MAHAEVENTS — ' + shopName.toUpperCase() + ' CUSTOMER COUPON ASSIGNMENTS',
        subtitle: 'Shop: ' + shopName + ' (Owner: ' + (customerRetailerInfo?.owner_name || '—') + ') | Search: ' + (customerSearch || 'None'),
        columns: [
          { header: '#', width: 8, align: 'center' },
          { header: 'Coupon Code', width: 16, align: 'center' },
          { header: 'Customer Name', width: 22 },
          { header: 'Customer Mobile', width: 16, align: 'center' },
          { header: 'Loan Number', width: 18, align: 'center' },
          { header: 'Amount (₹)', width: 16, align: 'right', numFmt: '₹#,##0.00' },
          { header: 'Territory', width: 20 }
        ],
        rows,
        totalRow
      });
    } catch (err: any) {
      alert(err.message || 'Failed to export customer coupon assignments');
    } finally {
      setExportingL3(false);
    }
  };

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

              <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap sm:flex-nowrap">
                {!isAllDiamonds && selectedDiamondUser ? (
                  <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#1557B0]/10 text-[#1557B0] border border-[#1557B0]/20 shadow-2xs shrink-0">
                    <span>💎 Scope:</span>
                    <strong>{selectedDiamondUser.name} (#{selectedDiamondUser.id})</strong>
                  </div>
                ) : null}

                <button
                  type="button"
                  onClick={fetchLocations}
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
                    Verified customer_coupons records
                  </p>
                </div>

                {/* 3. UNASSIGNED COUPONS */}
                <div className="bg-white p-4 rounded-xl shadow-xs border border-amber-200 relative overflow-hidden min-w-0">
                  <div className="flex items-center justify-between gap-2.5 min-w-0">
                    <span className="text-[11px] font-bold text-amber-800 uppercase tracking-wider min-w-0 flex-1 break-words">
                      UNASSIGNED COUPONS
                    </span>
                    <div className="w-7 h-7 rounded-lg bg-amber-50 text-[#C79A3B] flex items-center justify-center shrink-0">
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
                <div className="p-3 sm:p-4 bg-slate-50/80 border-b border-slate-200 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-2.5">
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

                  <div className="flex flex-wrap items-center gap-2">
                    {/* Search */}
                    <div className="relative min-w-[200px] sm:min-w-[240px]">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={locationSearch}
                        onChange={(e) => { setLocationSearch(e.target.value); setLocationPage(1); }}
                        placeholder="Search territories..."
                        className="w-full pl-8 pr-6 py-1.5 bg-white border border-slate-200 rounded-lg text-xs font-medium placeholder-slate-400 focus:outline-none focus:border-[#1557B0]"
                      />
                      {locationSearch && (
                        <button
                          onClick={() => { setLocationSearch(''); setLocationPage(1); }}
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>

                    {/* Toggle Active Only */}
                    <button
                      type="button"
                      onClick={() => { setLocationActiveOnly(!locationActiveOnly); setLocationPage(1); }}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${
                        locationActiveOnly
                          ? 'bg-[#1557B0] text-white border-[#1557B0]'
                          : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                    >
                      {locationActiveOnly ? 'Showing Active Only' : 'Show Active Only'}
                    </button>
                    <AdminExcelExportButton
                      onClick={handleExportLevel1Excel}
                      loading={exportingL1}
                      disabled={filteredLocations.length === 0}
                      size="sm"
                    />
                  </div>
                </div>

                {/* Table */}
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-600 uppercase tracking-wider font-bold">
                        <th className="py-3 px-4">Location / Territory</th>
                        <th className="py-3 px-4 text-right">Total Coupons</th>
                        <th className="py-3 px-4 text-right">Assigned to Customer</th>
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
                            No territories found matching your filters.
                          </td>
                        </tr>
                      ) : (
                        paginatedLocations.map((loc) => {
                          const targetPath = `/admin/coupons/distribution/location/${loc.location_id === null ? 'unassigned' : loc.location_id}`;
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
                                  {isAllDiamonds && loc.zsm_name && (
                                    <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
                                      💎 {loc.zsm_name}
                                    </span>
                                  )}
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
                  onClick={() => navigate('/admin/coupons/distribution')}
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

              <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap sm:flex-nowrap">
                {!isAllDiamonds && selectedDiamondUser ? (
                  <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#1557B0]/10 text-[#1557B0] border border-[#1557B0]/20 shadow-2xs shrink-0">
                    <span>💎 Scope:</span>
                    <strong>{selectedDiamondUser.name} (#{selectedDiamondUser.id})</strong>
                  </div>
                ) : null}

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
                    Issued by retailers in this territory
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

                  <div className="flex items-center gap-2.5">
                    <AdminExcelExportButton
                      onClick={handleExportLevel2Excel}
                      loading={exportingL2}
                      disabled={retailers.length === 0}
                      size="sm"
                    />
                    <div className="relative min-w-[220px] sm:min-w-[280px]">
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

                {/* Table */}
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead>
                      <tr className="bg-slate-50/80 border-b border-slate-200 text-slate-600 uppercase tracking-wider font-bold">
                        <th className="py-3 px-4">Retailer / Shop</th>
                        <th className="py-3 px-4">Owner</th>
                        <th className="py-3 px-4">Mobile</th>
                        <th className="py-3 px-4 text-right">Total Coupons</th>
                        <th className="py-3 px-4 text-right">Assigned to Customer</th>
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
                          const targetPath = `/admin/coupons/distribution/location/${routeLocationId}/retailer/${ret.retailer_id}`;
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
                      navigate(`/admin/coupons/distribution/location/${routeLocationId}`);
                    } else {
                      navigate('/admin/coupons/distribution');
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

              <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap sm:flex-nowrap">
                {!isAllDiamonds && selectedDiamondUser ? (
                  <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#1557B0]/10 text-[#1557B0] border border-[#1557B0]/20 shadow-2xs shrink-0">
                    <span>💎 Scope:</span>
                    <strong>{selectedDiamondUser.name} (#{selectedDiamondUser.id})</strong>
                  </div>
                ) : null}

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
                    Total coupons issued by this shop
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
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] font-bold text-amber-800 uppercase tracking-wider">
                        TOTAL COUPON VALUE
                      </span>
                      {applyRevenueAdjustment && <RevenueTooltip />}
                    </div>
                    <div className="w-7 h-7 rounded-lg bg-amber-50 text-[#C79A3B] flex items-center justify-center">
                      <IndianRupee className="w-4 h-4 text-[#C79A3B]" />
                    </div>
                  </div>
                  <div className="text-2xl sm:text-3xl font-black mt-2 tracking-tight text-slate-900">
                    ₹{loadingCustomers ? '—' : formatAdjustedRevenue(Number(level3Summary.total_coupon_value), false)}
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

                  <div className="flex items-center gap-2.5">
                    <AdminExcelExportButton
                      onClick={handleExportLevel3Excel}
                      loading={exportingL3}
                      disabled={customers.length === 0}
                      size="sm"
                    />
                    <div className="relative min-w-[240px] sm:min-w-[320px]">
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
                            No customer coupons assigned from this retailer.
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
export default CouponDistributionView;
