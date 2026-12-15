import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { CouponDistributionView } from './CouponDistributionView';
import { exportToExcel, buildExportFilename } from '../../utils/excelExport';
import AdminExcelExportButton from '../../components/admin/AdminExcelExportButton';
import { levelLabel, levelManagerLabel } from '../../utils/levelLabels';
import {
  Ticket,
  CheckCircle2,
  Users,
  Crown,
  Search,
  RotateCw,
  Download,
  Copy,
  Check,
  X,
  ChevronLeft,
  ChevronRight,
  Calendar,
  Store,
  FileText,
  Clock,
  AlertCircle,
  Eye,
  Edit2,
  IndianRupee,
  Percent,
  Building,
  ExternalLink,
  ShieldCheck,
  QrCode,
  Phone,
  ArrowRight,
  MapPin,
  Filter,
  PlusCircle,
  Sparkles,
  Layers
} from 'lucide-react';
import SearchableSelect from '../../components/SearchableSelect';
import { useAdminDiamondScope } from '../../context/DiamondScopeContext';
import {
  formatISTDate,
  formatISTDateTime,
  formatISTDateOnly,
  formatISTTimeOnly,
  getTodayIST
} from '../../utils/timezone';
import { useSystemSettings, RevenueTooltip } from '../../context/SystemSettingsContext';

export interface TerritoryStatItem {
  location_id: number | null;
  location_name: string;
  display_order: number;
  total_coupons: number;
  assigned_coupons: number;
  unassigned_coupons: number;
  zsm_id?: number | null;
  zsm_name?: string | null;
}

export interface TerritoryStatsData {
  locations: TerritoryStatItem[];
  overall: {
    total_coupons: number;
    assigned_coupons: number;
    unassigned_coupons: number;
  };
}

interface SingleCouponPricingConfig {
  id?: number;
  price: number;
  gst_applicable: boolean;
  gst_rate: number;
  status: 'Active' | 'Inactive';
  updated_at?: string;
}

export interface ManualCouponRequestItem {
  id: number;
  purchase_ref: string;
  retailer_id: number;
  quantity: number;
  single_coupon_price: string | number;
  subtotal: string | number;
  gst_applicable: boolean | number;
  gst_rate: string | number;
  gst_amount: string | number;
  total_amount: string | number;
  payment_method: 'MANUAL';
  transaction_id: string;
  payment_proof: string;
  payment_status: 'PENDING' | 'PAID' | 'REJECTED';
  rejection_reason?: string | null;
  reviewed_by?: number | null;
  reviewed_at?: string | null;
  invoice_id?: number | null;
  payment_settings_id?: number | null;
  bank_name_snapshot?: string | null;
  account_number_snapshot?: string | null;
  ifsc_code_snapshot?: string | null;
  upi_id_snapshot?: string | null;
  beneficiary_name_snapshot?: string | null;
  qr_code_snapshot?: string | null;
  created_at: string;
  completed_at?: string | null;
  shop_name: string;
  owner_name: string;
  contact_no: string;
  email?: string | null;
  invoice_no?: string | null;
  reviewer_username?: string | null;
}

export interface ManualCouponSummary {
  pendingCount: number;
  approvedTodayCount: number;
  rejectedTodayCount: number;
  totalPendingAmount: number;
}

interface CouponItem {
  id: string;
  serial_no: string;
  expiry: string | null;
  status: string;
  invoice_id: number | null;
  retailer_id: number;
  location_id?: number | null;
  location_name?: string | null;
  created_at: string;
  is_winner: number;
  prize_name: string | null;
  prize_tier: number | null;
  won_at: string | null;
  retailer_name: string | null;
  retailer_owner: string | null;
  retailer_mobile: string | null;
  customer_id: number | null;
  customer_name: string | null;
  customer_mobile: string | null;
  customer_loan_number?: string | null;
  customer_amount: string | number | null;
  assigned_at: string | null;
  invoice_no: string | null;
  invoice_total: string | number | null;
  source_type: string;
}

interface InventoryStats {
  totalCoupons: number;
  availableCoupons: number;
  assignedCoupons: number;
  winnerCoupons: number;
  packageRegCoupons: number;
  additionalPurchaseCoupons: number;
  directSetupCoupons: number;
}

interface RetailerOption {
  id: number;
  shop_name: string;
  owner_name: string;
}

export const AdminCouponInventoryPage: React.FC = () => {
  const { t } = useTranslation();
  const { selectedDiamond, isAllDiamonds, selectedDiamondUser, scopeHeader } = useAdminDiamondScope();
  const { applyRevenueAdjustment, pauseOperations, formatAdjustedRevenue } = useSystemSettings();

  // State: Data
  const [coupons, setCoupons] = useState<CouponItem[]>([]);
  const [stats, setStats] = useState<InventoryStats>({
    totalCoupons: 0,
    availableCoupons: 0,
    assignedCoupons: 0,
    winnerCoupons: 0,
    packageRegCoupons: 0,
    additionalPurchaseCoupons: 0,
    directSetupCoupons: 0
  });
  const [retailers, setRetailers] = useState<RetailerOption[]>([]);

  // State: Pagination
  const [page, setPage] = useState<number>(1);
  const [limit, setLimit] = useState<number>(25);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [totalCount, setTotalCount] = useState<number>(0);

  // State: Filters
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [selectedStatus, setSelectedStatus] = useState<string>('all');
  const [selectedWinner, setSelectedWinner] = useState<string>('all');
  const [selectedRetailer, setSelectedRetailer] = useState<string>('all');
  const [selectedLocation, setSelectedLocation] = useState<string>('all');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');

  // State: Territory Summary (Additive Feature)
  const [territoryStats, setTerritoryStats] = useState<TerritoryStatsData | null>(null);
  const [territorySearchTerm, setTerritorySearchTerm] = useState<string>('');
  const [territoryPage, setTerritoryPage] = useState<number>(1);
  const [territoryOnlyActive, setTerritoryOnlyActive] = useState<boolean>(false);


  // State: UI & Modal
  const [loading, setLoading] = useState<boolean>(true);
  const [exporting, setExporting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedCoupon, setSelectedCoupon] = useState<CouponItem | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  // State: Single Coupon Pricing
  const [pricingConfig, setPricingConfig] = useState<SingleCouponPricingConfig | null>(null);
  const [loadingPricing, setLoadingPricing] = useState<boolean>(true);
  const [pricingModalOpen, setPricingModalOpen] = useState<boolean>(false);
  const [editPrice, setEditPrice] = useState<string>('150.00');
  const [editGstApplicable, setEditGstApplicable] = useState<boolean>(true);
  const [editGstRate, setEditGstRate] = useState<string>('18.00');
  const [editStatus, setEditStatus] = useState<'Active' | 'Inactive'>('Active');
  const [pricingError, setPricingError] = useState<string | null>(null);
  const [pricingSubmitting, setPricingSubmitting] = useState<boolean>(false);
  const [pricingSuccessMsg, setPricingSuccessMsg] = useState<string | null>(null);

  // Router Hooks & Main Tab State
  const navigate = useNavigate();
  const location = useLocation();

  // Helper to determine active tab from route / search params deterministically
  const getMainTabFromLocation = useCallback((pathname: string, search: string): 'inventory' | 'manual_payments' | 'distribution' => {
    const params = new URLSearchParams(search);
    const tabParam = params.get('tab');
    if (tabParam === 'manual_payments' || tabParam === 'manual') {
      return 'manual_payments';
    }
    if (tabParam === 'distribution') {
      return 'distribution';
    }
    if (tabParam === 'inventory') {
      return 'inventory';
    }

    if (pathname.startsWith('/admin/coupons/distribution')) {
      return 'distribution';
    }
    if (pathname.startsWith('/admin/coupons/manual-payments') || pathname.startsWith('/admin/coupons/manual')) {
      return 'manual_payments';
    }
    return 'inventory';
  }, []);

  const [activeMainTab, setActiveMainTab] = useState<'inventory' | 'manual_payments' | 'distribution'>(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const tabParam = params.get('tab');
      if (tabParam === 'manual_payments' || tabParam === 'manual') return 'manual_payments';
      if (tabParam === 'distribution') return 'distribution';
      if (tabParam === 'inventory') return 'inventory';
      if (window.location.pathname.startsWith('/admin/coupons/distribution')) return 'distribution';
      if (window.location.pathname.startsWith('/admin/coupons/manual-payments') || window.location.pathname.startsWith('/admin/coupons/manual')) return 'manual_payments';
    }
    return 'inventory';
  });

  // Keep tab state synchronized with route navigation deterministically
  useEffect(() => {
    const targetTab = getMainTabFromLocation(location.pathname, location.search);
    if (activeMainTab !== targetTab) {
      setActiveMainTab(targetTab);
    }
  }, [location.pathname, location.search, activeMainTab, getMainTabFromLocation]);

  // Manual Payments State
  const [manualRequests, setManualRequests] = useState<ManualCouponRequestItem[]>([]);
  const [manualSummary, setManualSummary] = useState<ManualCouponSummary>({
    pendingCount: 0,
    approvedTodayCount: 0,
    rejectedTodayCount: 0,
    totalPendingAmount: 0
  });
  const [loadingManual, setLoadingManual] = useState<boolean>(false);
  const [manualStatusFilter, setManualStatusFilter] = useState<string>('ALL');
  const [manualSearch, setManualSearch] = useState<string>('');
  const [debouncedManualSearch, setDebouncedManualSearch] = useState<string>('');
  const [manualPage, setManualPage] = useState<number>(1);
  const [manualLimit, setManualLimit] = useState<number>(15);
  const [manualTotalPages, setManualTotalPages] = useState<number>(1);
  const [manualTotalCount, setManualTotalCount] = useState<number>(0);
  const [manualError, setManualError] = useState<string | null>(null);

  // Manual Review Modal State
  const [selectedManualRequest, setSelectedManualRequest] = useState<ManualCouponRequestItem | null>(null);
  const [rejectionReasonInput, setRejectionReasonInput] = useState<string>('');
  const [actionLoading, setActionLoading] = useState<boolean>(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [confirmApprove, setConfirmApprove] = useState<boolean>(false);
  const [showRejectBox, setShowRejectBox] = useState<boolean>(false);
  const [copiedUtr, setCopiedUtr] = useState<boolean>(false);

  // Bulk Coupon Generation Modal State
  const [bulkGenModalOpen, setBulkGenModalOpen] = useState<boolean>(false);
  const [bulkRetailers, setBulkRetailers] = useState<any[]>([]);
  const [loadingBulkRetailers, setLoadingBulkRetailers] = useState<boolean>(false);
  const [selectedBulkRetailerId, setSelectedBulkRetailerId] = useState<string>('');
  const [bulkQty, setBulkQty] = useState<number | ''>(1000);
  const [bulkGenLoading, setBulkGenLoading] = useState<boolean>(false);
  const [bulkGenError, setBulkGenError] = useState<string | null>(null);
  const [bulkGenResult, setBulkGenResult] = useState<any | null>(null);

  const getAdminToken = () => {
    return localStorage.getItem('token') || localStorage.getItem('adminToken') || sessionStorage.getItem('admin_token') || '';
  };

  // Load active retailers for bulk coupon generation modal
  const loadRetailersForBulk = useCallback(async () => {
    setLoadingBulkRetailers(true);
    setBulkGenError(null);
    try {
      const qs = !isAllDiamonds && selectedDiamond ? `?role=Retailer&zsm_id=${encodeURIComponent(selectedDiamond)}` : '?role=Retailer';
      const token = getAdminToken();
      const headers: Record<string, string> = { ...scopeHeader };
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const res = await fetch(`/api/retailers${qs}`, { headers });
      if (res.ok) {
        const data = await res.json();
        const list = Array.isArray(data) ? data : (data.retailers || []);
        // Active retailers with role=Retailer (excluding Resellers)
        const filtered = list.filter((r: any) => r.role === 'Retailer' && r.status === 'Active');
        setBulkRetailers(filtered);
      }
    } catch (err: any) {
      console.error('Error fetching retailers for bulk coupon generation:', err);
    } finally {
      setLoadingBulkRetailers(false);
    }
  }, [isAllDiamonds, selectedDiamond, scopeHeader]);

  // Handle bulk coupon generation submit
  const handleBulkGenerateCoupons = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pauseOperations) {
      setBulkGenError('Coupon operations and generation are currently paused by administration.');
      return;
    }
    if (!selectedBulkRetailerId) {
      setBulkGenError('Please select a retailer to assign coupons.');
      return;
    }
    const q = Number(bulkQty);
    if (!bulkQty || !Number.isInteger(q) || q <= 0) {
      setBulkGenError('Please enter a valid positive integer quantity.');
      return;
    }
    if (q > 50000) {
      setBulkGenError('Maximum batch limit is 50,000 coupons per request.');
      return;
    }

    setBulkGenLoading(true);
    setBulkGenError(null);
    setBulkGenResult(null);

    try {
      const token = getAdminToken();
      const adminId = sessionStorage.getItem('admin_id');
      const headers: Record<string, string> = {
        'Content-Type': 'application/json'
      };
      if (token) headers['Authorization'] = `Bearer ${token}`;
      if (adminId) headers['x-admin-id'] = String(adminId);

      const res = await fetch('/api/admin/coupons/generate', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          retailer_id: Number(selectedBulkRetailerId),
          qty: q
        })
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to generate coupons');
      }

      setBulkGenResult(data);
      // Refresh inventory and territory summary in the background
      loadCoupons();
    } catch (err: any) {
      console.error('Error in bulk coupon generation:', err);
      setBulkGenError(err.message || 'An error occurred during coupon generation.');
    } finally {
      setBulkGenLoading(false);
    }
  };

  // Debounce manual search
  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedManualSearch(manualSearch);
      setManualPage(1);
    }, 350);
    return () => clearTimeout(handler);
  }, [manualSearch]);

  // Load Manual Payments Summary
  const loadManualSummary = useCallback(async () => {
    try {
      const token = getAdminToken();
      const qs = !isAllDiamonds && selectedDiamond ? `?zsm_id=${encodeURIComponent(selectedDiamond)}` : '';
      const headers: Record<string, string> = { ...scopeHeader };
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const res = await fetch(`/api/admin/coupon-purchases/manual-summary${qs}`, {
        headers
      });
      if (res.ok) {
        const data = await res.json();
        if (data.success && data.summary) {
          setManualSummary(data.summary);
        }
      }
    } catch (e) {
      console.warn('Failed to load manual summary:', e);
    }
  }, [isAllDiamonds, selectedDiamond, scopeHeader]);

  // Load Manual Payment Requests
  const loadManualRequests = useCallback(async () => {
    setLoadingManual(true);
    setManualError(null);
    try {
      const token = getAdminToken();
      const params = new URLSearchParams();
      params.append('page', String(manualPage));
      params.append('limit', String(manualLimit));
      if (!isAllDiamonds && selectedDiamond) {
        params.append('zsm_id', selectedDiamond);
      }
      if (manualStatusFilter && manualStatusFilter !== 'ALL') {
        params.append('status', manualStatusFilter);
      }
      if (debouncedManualSearch.trim()) {
        params.append('search', debouncedManualSearch.trim());
      }

      const headers: Record<string, string> = { ...scopeHeader };
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const res = await fetch(`/api/admin/coupon-purchases/manual?${params.toString()}`, {
        headers
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}: Failed to fetch manual payment requests`);
      }
      const data = await res.json();
      if (data.success) {
        setManualRequests(data.requests || []);
        setManualTotalCount(data.pagination?.total || 0);
        setManualTotalPages(data.pagination?.totalPages || 1);
      }
    } catch (err: any) {
      console.error('Error loading manual coupon payments:', err);
      setManualError(err.message || 'Failed to load manual payment requests.');
    } finally {
      setLoadingManual(false);
    }
  }, [manualPage, manualLimit, manualStatusFilter, debouncedManualSearch, isAllDiamonds, selectedDiamond, scopeHeader]);

  useEffect(() => {
    loadManualSummary();
  }, [loadManualSummary]);

  useEffect(() => {
    if (activeMainTab === 'manual_payments') {
      loadManualRequests();
    }
  }, [activeMainTab, loadManualRequests]);

  // Approve Manual Payment Request
  const handleApproveManualRequest = async (purchaseId: number) => {
    if (pauseOperations) {
      setActionError('Coupon operations and generation are currently paused by administration. Approvals are suspended.');
      return;
    }
    setActionLoading(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const token = getAdminToken();
      const res = await fetch(`/api/admin/coupon-purchases/${purchaseId}/approve`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        }
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to approve manual coupon payment');
      }

      setActionSuccess(data.message || 'Payment successfully approved! Coupons generated.');
      loadManualSummary();
      loadManualRequests();
      loadCoupons();

      // Update selected modal item if open
      if (selectedManualRequest && selectedManualRequest.id === purchaseId) {
        setSelectedManualRequest(prev => prev ? {
          ...prev,
          payment_status: 'PAID',
          invoice_id: data.invoiceId || prev.invoice_id,
          invoice_no: data.invoiceNo || prev.invoice_no
        } : null);
      }

      setTimeout(() => {
        setConfirmApprove(false);
        setActionSuccess(null);
      }, 2000);
    } catch (err: any) {
      console.error('Approval error:', err);
      setActionError(err.message || 'Failed to approve payment.');
    } finally {
      setActionLoading(false);
    }
  };

  // Reject Manual Payment Request
  const handleRejectManualRequest = async (purchaseId: number) => {
    const reason = rejectionReasonInput.trim();
    if (!reason) {
      setActionError('Please provide a reason for rejecting this payment.');
      return;
    }

    setActionLoading(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const token = getAdminToken();
      const res = await fetch(`/api/admin/coupon-purchases/${purchaseId}/reject`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({ reason })
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to reject manual coupon payment');
      }

      setActionSuccess('Payment has been rejected.');
      loadManualSummary();
      loadManualRequests();

      // Update selected modal item if open
      if (selectedManualRequest && selectedManualRequest.id === purchaseId) {
        setSelectedManualRequest(prev => prev ? {
          ...prev,
          payment_status: 'REJECTED',
          rejection_reason: reason
        } : null);
      }

      setTimeout(() => {
        setShowRejectBox(false);
        setRejectionReasonInput('');
        setActionSuccess(null);
      }, 2000);
    } catch (err: any) {
      console.error('Rejection error:', err);
      setActionError(err.message || 'Failed to reject payment.');
    } finally {
      setActionLoading(false);
    }
  };

  const loadPricingConfig = useCallback(async () => {
    try {
      setLoadingPricing(true);
      const token = getAdminToken();
      const res = await fetch('/api/admin/single-coupon-price', {
        headers: {
          'Authorization': `Bearer ${token}`
        }
      });
      if (!res.ok) {
        throw new Error(`Failed to load single coupon pricing (status ${res.status})`);
      }
      const data = await res.json();
      if (data.success && data.data) {
        setPricingConfig(data.data);
      }
    } catch (err: any) {
      console.error('Failed to load single coupon pricing:', err);
    } finally {
      setLoadingPricing(false);
    }
  }, []);

  useEffect(() => {
    if (activeMainTab === 'inventory') {
      loadPricingConfig();
    }
  }, [activeMainTab, loadPricingConfig]);

  const openPricingModal = () => {
    if (pricingConfig) {
      setEditPrice(String(pricingConfig.price));
      setEditGstApplicable(pricingConfig.gst_applicable);
      setEditGstRate(String(pricingConfig.gst_rate));
      setEditStatus(pricingConfig.status);
    } else {
      setEditPrice('150.00');
      setEditGstApplicable(true);
      setEditGstRate('18.00');
      setEditStatus('Active');
    }
    setPricingError(null);
    setPricingModalOpen(true);
  };

  const handleSavePricing = async (e: React.FormEvent) => {
    e.preventDefault();
    setPricingError(null);

    const numPrice = Number(editPrice);
    if (isNaN(numPrice) || !isFinite(numPrice) || numPrice <= 0) {
      setPricingError('Price must be a valid positive number greater than 0.');
      return;
    }
    const parts = editPrice.trim().split('.');
    if (parts.length > 1 && parts[1].length > 2) {
      setPricingError('Price must have maximum 2 decimal places.');
      return;
    }

    const numGst = Number(editGstRate);
    if (isNaN(numGst) || !isFinite(numGst) || numGst < 0 || numGst > 100) {
      setPricingError('GST rate must be between 0 and 100.');
      return;
    }

    setPricingSubmitting(true);
    try {
      const token = getAdminToken();
      const res = await fetch('/api/admin/single-coupon-price', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${token}`
        },
        body: JSON.stringify({
          price: numPrice,
          gst_applicable: editGstApplicable,
          gst_rate: numGst,
          status: editStatus
        })
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Failed to update single coupon price');
      }

      setPricingConfig(data.data);
      setPricingSuccessMsg('Single coupon pricing updated successfully.');
      setTimeout(() => setPricingSuccessMsg(null), 4000);
      setPricingModalOpen(false);
    } catch (err: any) {
      console.error('Error updating pricing:', err);
      setPricingError(err.message || 'Failed to save single coupon pricing.');
    } finally {
      setPricingSubmitting(false);
    }
  };

  // Debounce search input
  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(searchTerm);
      setPage(1);
    }, 350);
    return () => clearTimeout(handler);
  }, [searchTerm]);

  // Reset page when diamond scope changes
  useEffect(() => {
    setPage(1);
    setManualPage(1);
  }, [selectedDiamond]);

  // Fetch Retailers list for filter dropdown (only when on inventory tab)
  useEffect(() => {
    if (activeMainTab === 'inventory') {
      const qs = !isAllDiamonds && selectedDiamond ? `?zsm_id=${encodeURIComponent(selectedDiamond)}` : '';
      fetch(`/api/retailers${qs}`, { headers: { ...scopeHeader } })
        .then(res => res.json())
        .then(data => {
          if (Array.isArray(data)) {
            setRetailers(data.filter((r: any) => r.role !== 'Reseller'));
          }
        })
        .catch(console.error);
    }
  }, [activeMainTab, isAllDiamonds, selectedDiamond, scopeHeader]);

  const loadCouponsSeqRef = React.useRef(0);

  // Fetch paginated coupons and stats
  const loadCoupons = useCallback(async () => {
    const seq = ++loadCouponsSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.append('page', String(page));
      params.append('limit', String(limit));

      if (!isAllDiamonds && selectedDiamond) {
        params.append('zsm_id', selectedDiamond);
      }

      if (debouncedSearch.trim()) params.append('search', debouncedSearch.trim());

      // If Winner filter is set to 'winner', status query overrides to 'Winner'
      if (selectedWinner === 'winner') {
        params.append('status', 'Winner');
      } else if (selectedStatus !== 'all') {
        params.append('status', selectedStatus);
      }

      if (selectedRetailer !== 'all') params.append('retailer_id', selectedRetailer);
      if (selectedLocation !== 'all') params.append('location_id', selectedLocation);
      if (startDate) params.append('startDate', startDate);
      if (endDate) params.append('endDate', endDate);

      const headers: Record<string, string> = { ...scopeHeader };
      const token = getAdminToken();
      if (token) headers['Authorization'] = `Bearer ${token}`;

      const res = await fetch(`/api/coupons?${params.toString()}`, { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to fetch coupon inventory`);

      const data = await res.json();
      if (seq !== loadCouponsSeqRef.current) return;

      if (data.success) {
        setCoupons(data.coupons || []);
        setTotalCount(data.pagination?.total || 0);
        setTotalPages(data.pagination?.totalPages || 1);
        if (data.stats) {
          setStats(data.stats);
        }
        if (data.territoryStats) {
          setTerritoryStats(data.territoryStats);
        }
      } else if (Array.isArray(data)) {
        setCoupons(data);
        setTotalCount(data.length);
      }
    } catch (err: any) {
      if (seq !== loadCouponsSeqRef.current) return;
      console.error('Error loading coupon inventory:', err);
      setError(err.message || 'Failed to load coupon inventory.');
    } finally {
      if (seq === loadCouponsSeqRef.current) {
        setLoading(false);
      }
    }
  }, [page, limit, debouncedSearch, selectedStatus, selectedWinner, selectedRetailer, selectedLocation, startDate, endDate, isAllDiamonds, selectedDiamond, scopeHeader]);

  useEffect(() => {
    if (activeMainTab === 'inventory') {
      loadCoupons();
    }
  }, [activeMainTab, loadCoupons]);

  // Handle Copy to Clipboard
  const handleCopy = (code: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    navigator.clipboard.writeText(code);
    setCopiedCode(code);
    setTimeout(() => setCopiedCode(null), 2000);
  };

  // Reset all filters
  const handleResetFilters = () => {
    setSearchTerm('');
    setDebouncedSearch('');
    setSelectedStatus('all');
    setSelectedWinner('all');
    setSelectedRetailer('all');
    setSelectedLocation('all');
    setTerritorySearchTerm('');
    setTerritoryOnlyActive(false);
    setStartDate('');
    setEndDate('');
    setPage(1);
    setTerritoryPage(1);
  };

  const hasActiveFilters = Boolean(
    searchTerm || selectedStatus !== 'all' || selectedWinner !== 'all' || selectedRetailer !== 'all' || selectedLocation !== 'all' || startDate || endDate
  );

  // Filtered territories based on search and active toggle
  const filteredTerritories = useMemo(() => {
    if (!territoryStats?.locations) return [];
    let list = territoryStats.locations;
    if (territoryOnlyActive) {
      list = list.filter(loc => loc.total_coupons > 0 || loc.assigned_coupons > 0);
    }
    if (territorySearchTerm.trim()) {
      const q = territorySearchTerm.trim().toLowerCase();
      list = list.filter(loc => loc.location_name.toLowerCase().includes(q));
    }
    return list;
  }, [territoryStats, territoryOnlyActive, territorySearchTerm]);

  const territoryPageSize = 10;
  const territoryTotalPages = Math.max(1, Math.ceil(filteredTerritories.length / territoryPageSize));
  const paginatedTerritories = useMemo(() => {
    const start = (territoryPage - 1) * territoryPageSize;
    return filteredTerritories.slice(start, start + territoryPageSize);
  }, [filteredTerritories, territoryPage]);

  // Current selected location stats for the 3 KPI cards (calculated from authoritative backend data)
  const activeTerritorySummary = useMemo(() => {
    if (!territoryStats) {
      return { total: 0, assigned: 0, unassigned: 0, label: 'All Territories (Combined)' };
    }
    if (selectedLocation === 'all') {
      return {
        total: territoryStats.overall.total_coupons,
        assigned: territoryStats.overall.assigned_coupons,
        unassigned: territoryStats.overall.unassigned_coupons,
        label: 'All Territories (Combined)'
      };
    }
    const found = territoryStats.locations.find(loc => {
      if (selectedLocation === 'unassigned' || selectedLocation === 'null') {
        return loc.location_id === null;
      }
      return String(loc.location_id) === String(selectedLocation);
    });
    if (found) {
      return {
        total: found.total_coupons,
        assigned: found.assigned_coupons,
        unassigned: found.unassigned_coupons,
        label: found.location_name
      };
    }
    return {
      total: territoryStats.overall.total_coupons,
      assigned: territoryStats.overall.assigned_coupons,
      unassigned: territoryStats.overall.unassigned_coupons,
      label: 'All Territories'
    };
  }, [territoryStats, selectedLocation]);

  // Export to CSV
  const [exportingManualExcel, setExportingManualExcel] = useState(false);

  // Export Inventory to Excel
  const handleExportExcel = async () => {
    setExporting(true);
    try {
      const params = new URLSearchParams();
      params.append('export', 'true');
      if (!isAllDiamonds && selectedDiamond) {
        params.append('zsm_id', selectedDiamond);
      }
      if (debouncedSearch.trim()) params.append('search', debouncedSearch.trim());

      if (selectedWinner === 'winner') {
        params.append('status', 'Winner');
      } else if (selectedStatus !== 'all') {
        params.append('status', selectedStatus);
      }

      if (selectedRetailer !== 'all') params.append('retailer_id', selectedRetailer);
      if (selectedLocation !== 'all') params.append('location_id', selectedLocation);
      if (startDate) params.append('startDate', startDate);
      if (endDate) params.append('endDate', endDate);

      const headersReq: Record<string, string> = { ...scopeHeader };
      const token = getAdminToken();
      if (token) headersReq['Authorization'] = 'Bearer ' + token;

      const res = await fetch('/api/coupons?' + params.toString(), { headers: headersReq });
      const data = await res.json();
      const exportList: CouponItem[] = data.coupons || [];

      if (exportList.length === 0) {
        alert('No coupons found to export with the current filters.');
        return;
      }

      const scopeName = !isAllDiamonds && selectedDiamond ? 'Diamond_' + selectedDiamond : 'All';
      const filename = buildExportFilename('Coupon_Inventory', scopeName);

      const rows = exportList.map((c, idx) => [
        idx + 1,
        c.serial_no || c.id || '—',
        c.retailer_id || '—',
        c.retailer_name || '—',
        c.retailer_owner || '—',
        c.status || 'Active',
        c.invoice_no || '—',
        c.customer_name || '—',
        c.customer_mobile || '—',
        c.customer_loan_number || '—',
        c.is_winner ? 'Yes' : 'No',
        c.prize_name || '—',
        c.created_at ? formatISTDate(c.created_at) : '—',
        c.expiry ? formatISTDate(c.expiry) : '—'
      ]);

      await exportToExcel({
        filename,
        sheetName: 'Coupon Inventory',
        title: 'B.J. DHANLAKSHMI MAHAEVENTS — COUPON INVENTORY REPORT',
        subtitle: 'Scope: ' + scopeName + ' | Status: ' + selectedStatus + ' | Winner Filter: ' + selectedWinner,
        columns: [
          { header: '#', width: 8, align: 'center' },
          { header: 'Coupon Code', width: 16, align: 'center' },
          { header: 'Shop ID', width: 12, align: 'center' },
          { header: 'Retailer Shop', width: 24 },
          { header: 'Retailer Owner', width: 20 },
          { header: 'Status', width: 14, align: 'center' },
          { header: 'Invoice Number', width: 18, align: 'center' },
          { header: 'Customer Name', width: 20 },
          { header: 'Customer Mobile', width: 16, align: 'center' },
          { header: 'Loan Number', width: 16, align: 'center' },
          { header: 'Is Winner', width: 12, align: 'center' },
          { header: 'Prize Name', width: 20 },
          { header: 'Issue Date', width: 16, align: 'center' },
          { header: 'Expiry Date', width: 16, align: 'center' }
        ],
        rows
      });
    } catch (err: any) {
      console.error('Export error:', err);
      alert('Failed to export Excel: ' + err.message);
    } finally {
      setExporting(false);
    }
  };

  // Export Manual Requests to Excel
  const handleExportManualExcel = async () => {
    setExportingManualExcel(true);
    try {
      const params = new URLSearchParams();
      if (!isAllDiamonds && selectedDiamond) {
        params.append('zsm_id', selectedDiamond);
      }
      if (manualStatusFilter && manualStatusFilter !== 'ALL') {
        params.append('status', manualStatusFilter);
      }
      if (debouncedManualSearch.trim()) {
        params.append('search', debouncedManualSearch.trim());
      }
      params.append('limit', '1000');

      const headers: Record<string, string> = { ...scopeHeader };
      const token = getAdminToken();
      if (token) headers['Authorization'] = 'Bearer ' + token;

      const res = await fetch('/api/admin/coupon-purchases/manual?' + params.toString(), { headers });
      const data = await res.json();
      const exportList: ManualCouponRequestItem[] = data.requests || [];

      if (exportList.length === 0) {
        alert('No manual coupon requests to export with current filters.');
        return;
      }

      const scopeName = !isAllDiamonds && selectedDiamond ? 'Diamond_' + selectedDiamond : 'All';
      const filename = buildExportFilename('Manual_Coupon_Requests', scopeName);

      const rows = exportList.map((req, idx) => [
        idx + 1,
        req.id,
        req.created_at ? formatISTDateTime(req.created_at) : '—',
        req.shop_name || '—',
        req.owner_name || '—',
        req.contact_no || '—',
        (req as any).territory_name || '—',
        Number(req.quantity || (req as any).coupons_requested || 0),
        parseFloat(String(req.total_amount || (req as any).amount || 0)),
        req.transaction_id || req.purchase_ref || (req as any).reference_number || (req as any).utr_number || '—',
        req.payment_status === 'PAID' ? 'Approved (Paid)' : req.payment_status === 'PENDING' ? 'Pending Review' : 'Rejected',
        req.reviewer_username || (req as any).reviewer_name || '—',
        req.reviewed_at ? formatISTDateTime(req.reviewed_at) : '—'
      ]);

      const totalCoupons = exportList.reduce((acc, r) => acc + Number(r.quantity || (r as any).coupons_requested || 0), 0);
      const totalAmount = exportList.reduce((acc, r) => acc + parseFloat(String(r.total_amount || (r as any).amount || 0)), 0);

      const totalRow = [
        'TOTAL',
        exportList.length + ' Requests',
        '',
        '',
        '',
        '',
        'Totals:',
        totalCoupons,
        totalAmount,
        '',
        '',
        '',
        ''
      ];

      await exportToExcel({
        filename,
        sheetName: 'Manual Coupon Requests',
        title: 'B.J. DHANLAKSHMI MAHAEVENTS — MANUAL COUPON REQUESTS',
        subtitle: 'Scope: ' + scopeName + ' | Status Filter: ' + manualStatusFilter,
        columns: [
          { header: '#', width: 8, align: 'center' },
          { header: 'Request ID', width: 14, align: 'center' },
          { header: 'Requested At (IST)', width: 22, align: 'center' },
          { header: 'Shop Name', width: 26 },
          { header: 'Owner Name', width: 22 },
          { header: 'Mobile Number', width: 16, align: 'center' },
          { header: 'Territory', width: 20 },
          { header: 'Coupons Requested', width: 18, align: 'right' },
          { header: 'Amount (₹)', width: 16, align: 'right', numFmt: '₹#,##0.00' },
          { header: 'Reference / UTR', width: 22, align: 'center' },
          { header: 'Status', width: 18, align: 'center' },
          { header: 'Reviewed By', width: 20 },
          { header: 'Reviewed At (IST)', width: 22, align: 'center' }
        ],
        rows,
        totalRow
      });
    } catch (err: any) {
      console.error('Failed to export manual coupon requests:', err);
      alert(err.message || 'Failed to export manual requests to Excel');
    } finally {
      setExportingManualExcel(false);
    }
  };

  // Format Helper
const formatDate = (dateStr: string | null) => {
  return formatISTDate(dateStr);
};

// Generate pagination buttons
const pageNumbers = useMemo(() => {
  const pages: (number | string)[] = [];
  if (totalPages <= 7) {
    for (let i = 1; i <= totalPages; i++) pages.push(i);
  } else {
    pages.push(1);
    if (page > 3) pages.push('...');
    const start = Math.max(2, page - 1);
    const end = Math.min(totalPages - 1, page + 1);
    for (let i = start; i <= end; i++) pages.push(i);
    if (page < totalPages - 2) pages.push('...');
    pages.push(totalPages);
  }
  return pages;
}, [page, totalPages]);

  return (
    <div className="space-y-4 font-sans text-slate-800">
      {/* ─────────────────────────────────────────────────────────────
          1. COMPACT PAGE HEADER
      ───────────────────────────────────────────────────────────── */}
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-1">
      <div>
        <h1 className="text-xl font-bold text-slate-900 tracking-tight">Coupons</h1>
        <p className="text-xs text-slate-500 mt-0.5">
          Manage and monitor coupon inventory across registered shops.
        </p>
      </div>

      <div className="flex items-center gap-2 self-start sm:self-auto flex-wrap sm:flex-nowrap">
        {!isAllDiamonds && selectedDiamondUser ? (
          <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#1557B0]/10 text-[#1557B0] border border-[#1557B0]/20 shadow-2xs shrink-0">
            <span>💎 Scope:</span>
            <strong>{selectedDiamondUser.name} (#{selectedDiamondUser.id})</strong>
          </div>
        ) : null}

        <button
          onClick={() => {
            loadCoupons();
            loadPricingConfig();
          }}
          disabled={loading}
          className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 bg-white border border-slate-200 hover:border-slate-300 text-slate-700 rounded-lg text-xs font-semibold shadow-xs hover:bg-slate-50 transition-all cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
          title="Refresh coupon inventory"
        >
          <RotateCw className={`w-3.5 h-3.5 shrink-0 ${loading ? 'animate-spin text-[#1557B0]' : ''}`} />
          <span>Refresh</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setBulkGenModalOpen(true);
            setBulkGenResult(null);
            setBulkGenError(null);
            loadRetailersForBulk();
          }}
          className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 bg-[#1557B0] hover:bg-[#0d47a1] text-white rounded-lg text-xs font-bold shadow-xs transition-all cursor-pointer whitespace-nowrap shrink-0"
          title="Generate and assign bulk coupons to a retailer"
        >
          <PlusCircle className="w-3.5 h-3.5 shrink-0" />
          <span>Generate Coupons</span>
        </button>

        <AdminExcelExportButton
          onClick={activeMainTab === 'manual_payments' ? handleExportManualExcel : handleExportExcel}
          loading={activeMainTab === 'manual_payments' ? exportingManualExcel : exporting}
          disabled={activeMainTab === 'manual_payments' ? (manualRequests.length === 0 || loadingManual) : (loading || coupons.length === 0)}
          totalCount={activeMainTab === 'manual_payments' ? manualRequests.length : stats.totalCoupons}
        />
      </div>
    </div>

    {/* ─────────────────────────────────────────────────────────────
          1.5 MAIN TAB SWITCHER: INVENTORY vs MANUAL PAYMENT REQUESTS vs COUPON DISTRIBUTION
      ───────────────────────────────────────────────────────────── */}
    <div className="flex items-center gap-2 border-b border-slate-200 pb-2 overflow-x-auto w-full no-scrollbar">
      <button
        type="button"
        onClick={() => {
          setActiveMainTab('inventory');
          if (location.pathname !== '/admin/coupons') {
            navigate('/admin/coupons');
          }
        }}
        className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${activeMainTab === 'inventory'
            ? 'bg-[#1557B0] text-white shadow-xs'
            : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
          }`}
      >
        <Ticket className="w-3.5 h-3.5" />
        <span>All Coupons Inventory</span>
      </button>

      <button
        type="button"
        onClick={() => {
          setActiveMainTab('manual_payments');
          loadManualRequests();
          loadManualSummary();
          if (location.pathname !== '/admin/coupons/manual-payments') {
            navigate('/admin/coupons/manual-payments');
          }
        }}
        className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${activeMainTab === 'manual_payments'
            ? 'bg-[#1557B0] text-white shadow-xs'
            : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
          }`}
      >
        <Building className="w-3.5 h-3.5" />
        <span>Manual Payment Requests</span>
        {manualSummary.pendingCount > 0 && (
          <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-black ${activeMainTab === 'manual_payments'
              ? 'bg-amber-400 text-slate-900'
              : 'bg-amber-100 text-amber-800 border border-amber-300'
            }`}>
            {manualSummary.pendingCount}
          </span>
        )}
      </button>

      <button
        type="button"
        onClick={() => {
          setActiveMainTab('distribution');
          if (!location.pathname.startsWith('/admin/coupons/distribution')) {
            navigate('/admin/coupons/distribution');
          }
        }}
        className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer ${activeMainTab === 'distribution'
            ? 'bg-[#1557B0] text-white shadow-xs'
            : 'bg-white text-slate-600 hover:bg-slate-100 border border-slate-200'
          }`}
      >
        <MapPin className="w-3.5 h-3.5" />
        <span>Coupon Distribution</span>
      </button>
    </div>

    {activeMainTab === 'inventory' ? (
      <>
        {/* ─────────────────────────────────────────────────────────────
              2. SINGLE COUPON PRICING (ADMIN CONFIGURATION)
          ───────────────────────────────────────────────────────────── */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-gradient-to-r from-slate-50/80 via-white to-slate-50/80">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#1557B0]/10 text-[#1557B0] flex items-center justify-center font-bold">
                <IndianRupee className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-bold text-slate-900 tracking-tight">Single Coupon Pricing</h2>
                  <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${pricingConfig?.status === 'Active'
                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      : 'bg-rose-50 text-rose-700 border border-rose-200'
                    }`}>
                    <span className={`w-1.5 h-1.5 rounded-full ${pricingConfig?.status === 'Active' ? 'bg-emerald-500 animate-pulse' : 'bg-rose-500'}`} />
                    {pricingConfig?.status || 'Active'}
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  Authoritative unit rate and statutory GST for retailer individual coupon purchases
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 self-start sm:self-auto">
              <button
                onClick={openPricingModal}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 bg-[#1557B0] hover:bg-[#0d47a1] text-white rounded-lg text-xs font-bold shadow-xs transition-all cursor-pointer whitespace-nowrap shrink-0"
              >
                <Edit2 className="w-3.5 h-3.5 shrink-0" />
                <span>Edit Price</span>
              </button>
            </div>
          </div>

          {pricingSuccessMsg && (
            <div className="mx-4 mt-3 p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs flex items-center gap-2 font-medium">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{pricingSuccessMsg}</span>
            </div>
          )}

          <div className="p-4 sm:p-5 grid grid-cols-2 sm:grid-cols-4 gap-4">
            <div className="bg-slate-50/70 p-3 rounded-xl border border-slate-100">
              <span className="text-[11px] font-semibold text-slate-500 block">Current Single Coupon Price</span>
              <div className="flex items-baseline gap-1 mt-1">
                <span className="text-xl font-black text-slate-900">
                  ₹{Number(pricingConfig?.price ?? 150).toFixed(2)}
                </span>
                <span className="text-[11px] text-slate-400 font-medium">/ coupon</span>
              </div>
            </div>

            <div className="bg-slate-50/70 p-3 rounded-xl border border-slate-100">
              <span className="text-[11px] font-semibold text-slate-500 block">GST</span>
              <div className="text-xl font-black text-slate-900 mt-1">
                {Number(pricingConfig?.gst_rate ?? 18)}%
              </div>
            </div>

            <div className="bg-slate-50/70 p-3 rounded-xl border border-slate-100">
              <span className="text-[11px] font-semibold text-slate-500 block">GST Status</span>
              <div className="mt-1 flex items-center gap-1.5">
                <span className={`inline-flex items-center px-2 py-0.5 rounded text-xs font-bold ${pricingConfig?.gst_applicable ? 'bg-blue-50 text-[#1557B0]' : 'bg-slate-100 text-slate-600'
                  }`}>
                  {pricingConfig?.gst_applicable ? 'Applicable' : 'Exempt'}
                </span>
              </div>
            </div>

            <div className="bg-slate-50/70 p-3 rounded-xl border border-slate-100">
              <span className="text-[11px] font-semibold text-slate-500 block">Last Updated</span>
              <div className="text-xs font-medium text-slate-700 mt-1">
                {pricingConfig?.updated_at ? new Date(pricingConfig.updated_at).toLocaleString('en-IN', {
                  dateStyle: 'medium',
                  timeStyle: 'short'
                }) : 'Default Seed'}
              </div>
            </div>
          </div>
        </div>

        {/* ─────────────────────────────────────────────────────────────
              2.5 CUSTOMER COUPONS BY TERRITORY (LOCATION-WISE SUMMARY)
          ───────────────────────────────────────────────────────────── */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          {/* Header */}
          <div className="p-4 sm:p-5 border-b border-slate-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-gradient-to-r from-slate-50/80 via-white to-slate-50/80">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#0B1F3A] text-[#C79A3B] flex items-center justify-center font-bold shadow-xs">
                <MapPin className="w-5 h-5" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-sm font-bold text-slate-900 tracking-tight">Customer Coupons by Territory</h2>
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#1557B0]/10 text-[#1557B0] border border-[#1557B0]/20">
                    Authoritative
                  </span>
                  {selectedLocation !== 'all' && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                      <span>Filtered: {activeTerritorySummary.label}</span>
                      <button
                        onClick={() => { setSelectedLocation('all'); setPage(1); }}
                        className="hover:text-amber-950 cursor-pointer ml-0.5"
                        title="Clear territory filter"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 mt-0.5">
                  Customer-assigned coupon count by territory location.
                </p>
              </div>
            </div>

            {/* Header Right Actions */}
            <div className="flex items-center gap-2 self-start sm:self-auto">
              {selectedLocation !== 'all' && (
                <button
                  onClick={() => { setSelectedLocation('all'); setPage(1); }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>Show All Territories</span>
                </button>
              )}
            </div>
          </div>

          <div className="p-4 sm:p-5 space-y-4">
            {/* 3 Compact Summary Cards */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {/* Total Coupons */}
              <div className="bg-[#0B1F3A] text-white p-4 rounded-xl shadow-xs border border-[#162B4D] relative overflow-hidden min-w-0">
                <div className="flex items-center justify-between gap-2.5 min-w-0">
                  <span className="text-[11px] font-bold text-slate-300 uppercase tracking-wider min-w-0 flex-1 break-words">TOTAL COUPONS</span>
                  <div className="w-7 h-7 rounded-lg bg-white/10 text-white flex items-center justify-center shrink-0">
                    <Ticket className="w-4 h-4 text-[#C79A3B]" />
                  </div>
                </div>
                <div className="text-2xl sm:text-3xl font-black mt-2 tracking-tight text-white">
                  {activeTerritorySummary.total.toLocaleString('en-IN')}
                </div>
                <p className="text-[11px] text-slate-400 mt-1 truncate">
                  {activeTerritorySummary.label}
                </p>
              </div>

              {/* Assigned to Customers */}
              <div className="bg-white p-4 rounded-xl shadow-xs border border-blue-200 relative overflow-hidden min-w-0">
                <div className="flex items-center justify-between gap-2.5 min-w-0">
                  <span className="text-[11px] font-bold text-[#1557B0] uppercase tracking-wider min-w-0 flex-1 break-words">ASSIGNED TO CUSTOMER</span>
                  <div className="w-7 h-7 rounded-lg bg-blue-50 text-[#1557B0] flex items-center justify-center shrink-0">
                    <Users className="w-4 h-4" />
                  </div>
                </div>
                <div className="flex items-baseline gap-2 mt-2">
                  <div className="text-2xl sm:text-3xl font-black tracking-tight text-[#1557B0]">
                    {activeTerritorySummary.assigned.toLocaleString('en-IN')}
                  </div>
                  <span className="text-xs font-bold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                    {activeTerritorySummary.total > 0
                      ? `${((activeTerritorySummary.assigned / activeTerritorySummary.total) * 100).toFixed(1)}%`
                      : '0%'}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500 mt-1 truncate">
                  Issued to verified customers
                </p>
              </div>

              {/* Unassigned */}
              <div className="bg-white p-4 rounded-xl shadow-xs border border-amber-200 relative overflow-hidden min-w-0">
                <div className="flex items-center justify-between gap-2.5 min-w-0">
                  <span className="text-[11px] font-bold text-amber-800 uppercase tracking-wider min-w-0 flex-1 break-words">UNASSIGNED</span>
                  <div className="w-7 h-7 rounded-lg bg-amber-50 text-[#C79A3B] flex items-center justify-center shrink-0">
                    <Clock className="w-4 h-4 text-[#C79A3B]" />
                  </div>
                </div>
                <div className="text-2xl sm:text-3xl font-black mt-2 tracking-tight text-slate-900">
                  {activeTerritorySummary.unassigned.toLocaleString('en-IN')}
                </div>
                <p className="text-[11px] text-slate-500 mt-1 truncate">
                  Available in retailer inventory
                </p>
              </div>
            </div>

            {/* Location / Territory Breakdown Table */}
            <div className="border border-slate-200 rounded-xl overflow-hidden bg-white shadow-xs">
              {/* Table Control Bar */}
              <div className="p-3 sm:p-4 bg-slate-50/80 border-b border-slate-200 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-2.5">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                    Territory Details
                  </span>
                  <span className="text-xs bg-slate-200 text-slate-700 px-2 py-0.5 rounded-full font-bold">
                    {filteredTerritories.length} {filteredTerritories.length === 1 ? 'Location' : 'Locations'}
                  </span>
                  {selectedLocation !== 'all' && (
                    <span className="text-xs text-[#1557B0] font-semibold hidden sm:inline">
                      (Click a row or dropdown to change)
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {/* Search Territory */}
                  <div className="relative min-w-[180px] sm:min-w-[220px]">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={territorySearchTerm}
                      onChange={(e) => { setTerritorySearchTerm(e.target.value); setTerritoryPage(1); }}
                      placeholder="Filter territories..."
                      className="w-full pl-8 pr-6 py-1 bg-white border border-slate-200 rounded-lg text-xs font-medium placeholder-slate-400 focus:outline-none focus:border-[#1557B0]"
                    />
                    {territorySearchTerm && (
                      <button
                        onClick={() => setTerritorySearchTerm('')}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>

                  {/* Toggle: All vs Active Only */}
                  <button
                    type="button"
                    onClick={() => { setTerritoryOnlyActive(!territoryOnlyActive); setTerritoryPage(1); }}
                    className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-all cursor-pointer ${territoryOnlyActive
                        ? 'bg-[#1557B0] text-white border-[#1557B0]'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                      }`}
                  >
                    {territoryOnlyActive ? 'Showing Active Only' : 'Show Active Only'}
                  </button>
                </div>
              </div>

              {/* Table */}
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#0B1F3A] text-white border-b border-[#162B4D]">
                      <th className="py-2.5 px-4 font-bold text-slate-200">Location / Territory</th>
                      <th className="py-2.5 px-4 font-bold text-slate-200 text-right">Total Coupons</th>
                      <th className="py-2.5 px-4 font-bold text-[#C79A3B] text-right">Assigned to Customer</th>
                      <th className="py-2.5 px-4 font-bold text-slate-200 text-right">Unassigned</th>
                      <th className="py-2.5 px-4 font-bold text-slate-200 text-center w-36">Progress</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {paginatedTerritories.map((loc) => {
                      const isSelected = selectedLocation === (loc.location_id ? String(loc.location_id) : 'unassigned');
                      const percent = loc.total_coupons > 0 ? (loc.assigned_coupons / loc.total_coupons) * 100 : 0;
                      return (
                        <tr
                          key={loc.location_id ?? 'unassigned'}
                          onClick={() => {
                            const targetVal = loc.location_id ? String(loc.location_id) : 'unassigned';
                            setSelectedLocation(isSelected ? 'all' : targetVal);
                            setPage(1);
                          }}
                          className={`transition-colors cursor-pointer ${isSelected
                              ? 'bg-blue-50/90 font-semibold ring-1 ring-[#1557B0]/30'
                              : 'hover:bg-slate-50/80'
                            }`}
                          title="Click to filter coupons table by this territory"
                        >
                          <td className="py-2.5 px-4">
                            <div className="flex items-center gap-2">
                              <MapPin className={`w-3.5 h-3.5 shrink-0 ${loc.total_coupons > 0 ? 'text-[#1557B0]' : 'text-slate-300'}`} />
                              <span className={`font-semibold ${loc.total_coupons > 0 ? 'text-slate-900' : 'text-slate-500'}`}>
                                {loc.location_name}
                              </span>
                              {isAllDiamonds && loc.zsm_name && (
                                <span className="text-[10px] bg-indigo-50 text-indigo-700 border border-indigo-200 px-1.5 py-0.5 rounded font-semibold shrink-0">
                                  💎 {loc.zsm_name}
                                </span>
                              )}
                              {loc.location_id === null && (
                                <span className="text-[10px] bg-amber-50 text-amber-800 border border-amber-200 px-1.5 py-0.5 rounded font-semibold shrink-0">
                                  Unmapped
                                </span>
                              )}
                              {isSelected && (
                                <span className="text-[10px] bg-[#1557B0] text-white px-1.5 py-0.2 rounded font-bold">
                                  Selected
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-4 text-right font-bold text-slate-800">
                            {loc.total_coupons.toLocaleString('en-IN')}
                          </td>
                          <td className="py-2.5 px-4 text-right font-black text-[#1557B0]">
                            {loc.assigned_coupons.toLocaleString('en-IN')}
                          </td>
                          <td className="py-2.5 px-4 text-right font-semibold text-slate-700">
                            {loc.unassigned_coupons.toLocaleString('en-IN')}
                          </td>
                          <td className="py-2.5 px-4 text-center">
                            <div className="flex items-center gap-2 justify-center">
                              <div className="w-16 bg-slate-100 rounded-full h-1.5 overflow-hidden">
                                <div
                                  className="bg-[#1557B0] h-1.5 rounded-full transition-all duration-300"
                                  style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
                                />
                              </div>
                              <span className="text-[11px] font-medium text-slate-500 w-10 text-right">
                                {percent.toFixed(0)}%
                              </span>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {paginatedTerritories.length === 0 && (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-slate-400">
                          No territory locations found matching "{territorySearchTerm}".
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              {/* Table Pagination */}
              {territoryTotalPages > 1 && (
                <div className="p-3 bg-slate-50/60 border-t border-slate-200 flex items-center justify-between text-xs text-slate-500">
                  <div>
                    Showing {(territoryPage - 1) * territoryPageSize + 1} to{' '}
                    {Math.min(territoryPage * territoryPageSize, filteredTerritories.length)} of {filteredTerritories.length}
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      onClick={() => setTerritoryPage(p => Math.max(1, p - 1))}
                      disabled={territoryPage === 1}
                      className="p-1 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                      title="Previous territory page"
                    >
                      <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                    <span className="px-2 font-semibold text-slate-700">
                      Page {territoryPage} of {territoryTotalPages}
                    </span>
                    <button
                      onClick={() => setTerritoryPage(p => Math.min(territoryTotalPages, p + 1))}
                      disabled={territoryPage === territoryTotalPages}
                      className="p-1 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
                      title="Next territory page"
                    >
                      <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* ─────────────────────────────────────────────────────────────
              3. COUPON SUMMARY CARDS (4 Clean KPI Cards)
          ───────────────────────────────────────────────────────────── */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">
          {/* Total Coupons */}
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs hover:shadow-sm transition-shadow relative overflow-hidden min-w-0">
            <div className="flex items-center justify-between gap-2.5 min-w-0">
              <span className="text-xs font-semibold text-slate-500 min-w-0 flex-1 break-words">Total Coupons</span>
              <div className="w-7 h-7 rounded-lg bg-blue-50 text-[#1557B0] flex items-center justify-center shrink-0">
                <Ticket className="w-4 h-4" />
              </div>
            </div>
            <div className="text-2xl font-black text-slate-900 mt-2 tracking-tight">
              {stats.totalCoupons.toLocaleString('en-IN')}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5 font-medium truncate">Physical inventory</p>
          </div>

          {/* Available Coupons */}
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs hover:shadow-sm transition-shadow relative overflow-hidden min-w-0">
            <div className="flex items-center justify-between gap-2.5 min-w-0">
              <span className="text-xs font-semibold text-slate-500 min-w-0 flex-1 break-words">Available Coupons</span>
              <div className="w-7 h-7 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
                <CheckCircle2 className="w-4 h-4" />
              </div>
            </div>
            <div className="text-2xl font-black text-emerald-600 mt-2 tracking-tight">
              {stats.availableCoupons.toLocaleString('en-IN')}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5 font-medium truncate">Ready to issue (Generated)</p>
          </div>

          {/* Assigned Coupons */}
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs hover:shadow-sm transition-shadow relative overflow-hidden min-w-0">
            <div className="flex items-center justify-between gap-2.5 min-w-0">
              <span className="text-xs font-semibold text-slate-500 min-w-0 flex-1 break-words">Assigned Coupons</span>
              <div className="w-7 h-7 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center shrink-0">
                <Users className="w-4 h-4" />
              </div>
            </div>
            <div className="text-2xl font-black text-indigo-600 mt-2 tracking-tight">
              {stats.assignedCoupons.toLocaleString('en-IN')}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5 font-medium truncate">Issued to customers</p>
          </div>

          {/* Winning Coupons */}
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs hover:shadow-sm transition-shadow relative overflow-hidden min-w-0">
            <div className="flex items-center justify-between gap-2.5 min-w-0">
              <span className="text-xs font-semibold text-slate-500 min-w-0 flex-1 break-words">Winning Coupons</span>
              <div className="w-7 h-7 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
                <Crown className="w-4 h-4" />
              </div>
            </div>
            <div className="text-2xl font-black text-amber-600 mt-2 tracking-tight">
              {stats.winnerCoupons.toLocaleString('en-IN')}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5 font-medium truncate">Won draw prizes</p>
          </div>
        </div>

        {/* ─────────────────────────────────────────────────────────────
              3. COMPACT FILTER & SEARCH BAR
          ───────────────────────────────────────────────────────────── */}
        <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-xs space-y-2.5">
          <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-2.5">
            {/* Search Input */}
            <div className="relative flex-1 min-w-[240px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Search coupon code, retailer, invoice..."
                className="w-full pl-9 pr-7 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-medium placeholder-slate-400 focus:outline-none focus:border-[#1557B0] focus:bg-white transition-all"
              />
              {searchTerm && (
                <button
                  onClick={() => setSearchTerm('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5 rounded"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            {/* Filters Row */}
            <div className="flex flex-wrap items-center gap-2">
              {/* Status Dropdown */}
              <select
                value={selectedStatus}
                onChange={(e) => { setSelectedStatus(e.target.value); setPage(1); }}
                disabled={selectedWinner === 'winner'}
                className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 focus:outline-none focus:border-[#1557B0] cursor-pointer disabled:opacity-50"
              >
                <option value="all">Status: All</option>
                <option value="Generated">Generated</option>
                <option value="Assigned">Assigned</option>
              </select>

              {/* Winner Dropdown */}
              <select
                value={selectedWinner}
                onChange={(e) => { setSelectedWinner(e.target.value); setPage(1); }}
                className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 focus:outline-none focus:border-[#1557B0] cursor-pointer"
              >
                <option value="all">Winner: All</option>
                <option value="winner">Winner Only</option>
              </select>

              {/* Retailer Dropdown */}
              <select
                value={selectedRetailer}
                onChange={(e) => { setSelectedRetailer(e.target.value); setPage(1); }}
                className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 focus:outline-none focus:border-[#1557B0] cursor-pointer max-w-[170px] truncate"
              >
                <option value="all">All Retailers</option>
                {retailers.map(r => (
                  <option key={r.id} value={r.id}>
                    {r.shop_name}
                  </option>
                ))}
              </select>

              {/* Territory / Location Dropdown */}
              <select
                value={selectedLocation}
                onChange={(e) => { setSelectedLocation(e.target.value); setPage(1); }}
                className="px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs font-semibold text-slate-700 focus:outline-none focus:border-[#1557B0] cursor-pointer max-w-[170px] truncate"
                title="Filter by territory location"
              >
                <option value="all">Territory: All</option>
                {territoryStats?.locations?.map(loc => (
                  <option key={loc.location_id ?? 'unassigned'} value={loc.location_id ?? 'unassigned'}>
                    {loc.location_name} {loc.total_coupons > 0 ? `(${loc.total_coupons})` : ''}
                  </option>
                ))}
              </select>

              <AdminExcelExportButton
                onClick={handleExportExcel}
                loading={exporting}
              />

              {/* Reset Filters */}
              {hasActiveFilters && (
                <button
                  onClick={handleResetFilters}
                  className="inline-flex items-center justify-center px-2.5 py-1.5 text-xs font-semibold text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  Reset
                </button>
              )}
            </div>
          </div>

          {/* Date Filter (Compact inline) */}
          <div className="flex flex-wrap items-center gap-2 pt-1.5 border-t border-slate-100 text-xs text-slate-500">
            <Calendar className="w-3 h-3 text-slate-400 shrink-0" />
            <span className="text-[11px] font-medium text-slate-600">Created:</span>
            <input
              type="date"
              value={startDate}
              onChange={(e) => { setStartDate(e.target.value); setPage(1); }}
              className="px-2 py-0.5 bg-slate-50 border border-slate-200 rounded text-[11px] font-medium text-slate-700 focus:outline-none focus:border-[#1557B0]"
            />
            <span className="text-slate-400 text-[11px]">to</span>
            <input
              type="date"
              value={endDate}
              onChange={(e) => { setEndDate(e.target.value); setPage(1); }}
              className="px-2 py-0.5 bg-slate-50 border border-slate-200 rounded text-[11px] font-medium text-slate-700 focus:outline-none focus:border-[#1557B0]"
            />
            {(startDate || endDate) && (
              <button
                onClick={() => { setStartDate(''); setEndDate(''); }}
                className="text-[11px] text-slate-400 hover:text-slate-600 underline"
              >
                Clear dates
              </button>
            )}
          </div>
        </div>

        {/* ─────────────────────────────────────────────────────────────
          4. COUPON INVENTORY TABLE
      ───────────────────────────────────────────────────────────── */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-xs overflow-hidden">
          {loading ? (
            <div className="py-16 text-center space-y-2">
              <RotateCw className="w-7 h-7 text-[#1557B0] animate-spin mx-auto" />
              <p className="text-xs font-bold text-slate-700">Loading coupon inventory...</p>
            </div>
          ) : error ? (
            <div className="py-12 text-center space-y-2 px-4">
              <AlertCircle className="w-8 h-8 text-red-500 mx-auto" />
              <p className="text-sm font-bold text-slate-900">Unable to load coupon inventory</p>
              <p className="text-xs text-slate-500 max-w-md mx-auto">{error}</p>
              <button
                onClick={() => loadCoupons()}
                className="px-3 py-1.5 bg-slate-900 text-white rounded-lg text-xs font-bold hover:bg-black transition-colors"
              >
                Retry
              </button>
            </div>
          ) : coupons.length === 0 ? (
            <div className="py-16 text-center space-y-2 px-4">
              <Ticket className="w-10 h-10 text-slate-300 mx-auto opacity-50" />
              <p className="text-sm font-bold text-slate-800">No coupons found</p>
              <p className="text-xs text-slate-400 max-w-md mx-auto">
                {hasActiveFilters
                  ? 'No coupon records matched your filter criteria.'
                  : 'No physical coupons have been generated yet.'}
              </p>
              {hasActiveFilters && (
                <button
                  onClick={handleResetFilters}
                  className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg text-xs font-semibold transition-colors"
                >
                  Clear Filters
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/80 text-slate-600 font-bold uppercase text-[11px] tracking-wider">
                    <th className="py-3 px-4">Coupon Code</th>
                    <th className="py-3 px-4">Retailer</th>
                    <th className="py-3 px-4">Location</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Invoice</th>
                    <th className="py-3 px-4">Created</th>
                    <th className="py-3 px-4">Expiry</th>
                    <th className="py-3 px-4">Winner</th>
                    <th className="py-3 px-4 text-center w-14">View</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-medium text-slate-700">
                  {coupons.map((c) => {
                    const isWinner = Boolean(c.is_winner === 1);
                    const isAssigned = c.status === 'Assigned';

                    return (
                      <tr
                        key={c.id}
                        onClick={() => setSelectedCoupon(c)}
                        className="hover:bg-slate-50/70 transition-colors cursor-pointer group"
                      >
                        {/* 1. Coupon Code */}
                        <td className="py-3 px-4 font-mono font-bold text-slate-900 text-xs">
                          <div className="flex items-center gap-1.5">
                            <span>{c.serial_no || c.id}</span>
                            <button
                              onClick={(e) => handleCopy(c.serial_no || c.id, e)}
                              className="text-slate-300 hover:text-slate-600 transition-colors p-0.5 rounded hover:bg-slate-100"
                              title="Copy code"
                            >
                              {copiedCode === (c.serial_no || c.id) ? (
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="w-3.5 h-3.5 opacity-60 group-hover:opacity-100" />
                              )}
                            </button>
                          </div>
                        </td>

                        {/* 2. Retailer */}
                        <td className="py-3 px-4">
                          <div className="font-semibold text-slate-900 text-xs truncate max-w-[180px]">
                            {c.retailer_name || '-'}
                          </div>
                          <div className="text-[10px] text-slate-400">
                            ID: #{c.retailer_id}
                          </div>
                        </td>

                        {/* 2b. Location */}
                        <td className="py-3 px-4">
                          {c.location_name ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold bg-blue-50 text-[#1557B0] border border-blue-200 whitespace-nowrap">
                              {c.location_name}
                            </span>
                          ) : (
                            <span className="text-slate-400 text-xs italic">Unassigned</span>
                          )}
                        </td>

                        {/* 3. Status */}
                        <td className="py-3 px-4">
                          {isAssigned ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                              Assigned
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              Generated
                            </span>
                          )}
                        </td>

                        {/* 4. Invoice */}
                        <td className="py-3 px-4">
                          {c.invoice_no ? (
                            <span className="font-mono text-[11px] font-medium text-slate-700 bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200">
                              {c.invoice_no}
                            </span>
                          ) : (
                            <span className="text-slate-400">-</span>
                          )}
                        </td>

                        {/* 5. Created Date */}
                        <td className="py-3 px-4 text-slate-600">
                          {formatDate(c.created_at)}
                        </td>

                        {/* 6. Expiry */}
                        <td className="py-3 px-4 text-slate-600">
                          {formatDate(c.expiry)}
                        </td>

                        {/* 7. Winner */}
                        <td className="py-3 px-4">
                          {isWinner ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                              <Crown className="w-3 h-3 text-amber-600" />
                              Winner
                            </span>
                          ) : (
                            <span className="text-slate-400 text-xs">-</span>
                          )}
                        </td>

                        {/* 8. Action */}
                        <td className="py-3 px-4 text-center" onClick={(e) => e.stopPropagation()}>
                          <button
                            onClick={() => setSelectedCoupon(c)}
                            className="p-1 text-slate-400 hover:text-[#1557B0] hover:bg-blue-50 rounded transition-colors cursor-pointer"
                            title="View details"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* ─────────────────────────────────────────────────────────────
            5. PAGINATION FOOTER
        ───────────────────────────────────────────────────────────── */}
          {!loading && coupons.length > 0 && (
            <div className="p-3 border-t border-slate-100 bg-slate-50/50 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-600">
              {/* Left: Summary */}
              <div className="flex items-center gap-3">
                <span>
                  Showing <strong className="font-bold text-slate-900">{(page - 1) * limit + 1}</strong>–
                  <strong className="font-bold text-slate-900">{Math.min(page * limit, totalCount)}</strong> of{' '}
                  <strong className="font-bold text-slate-900">{totalCount.toLocaleString('en-IN')}</strong> coupons
                </span>

                {/* Rows Per Page */}
                <div className="flex items-center gap-1.5">
                  <span className="text-slate-400 text-[11px]">Rows:</span>
                  <select
                    value={limit}
                    onChange={(e) => { setLimit(Number(e.target.value)); setPage(1); }}
                    className="px-1.5 py-0.5 bg-white border border-slate-200 rounded text-xs font-semibold focus:outline-none focus:border-[#1557B0] cursor-pointer"
                  >
                    <option value={10}>10</option>
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                  </select>
                </div>
              </div>

              {/* Right: Page Buttons */}
              <div className="flex items-center gap-1">
                <button
                  onClick={() => setPage(p => Math.max(1, p - 1))}
                  disabled={page <= 1}
                  className="p-1 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 disabled:pointer-events-none transition-colors"
                  title="Previous page"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>

                {pageNumbers.map((p, idx) => (
                  <React.Fragment key={idx}>
                    {typeof p === 'number' ? (
                      <button
                        onClick={() => setPage(p)}
                        className={`min-w-7 h-7 px-1.5 rounded text-xs font-semibold transition-all ${p === page
                            ? 'bg-[#1557B0] text-white shadow-xs'
                            : 'bg-white border border-slate-200 hover:bg-slate-50 text-slate-700'
                          }`}
                      >
                        {p}
                      </button>
                    ) : (
                      <span className="px-1 text-slate-400 font-bold">...</span>
                    )}
                  </React.Fragment>
                ))}

                <button
                  onClick={() => setPage(p => Math.min(totalPages, p + 1))}
                  disabled={page >= totalPages}
                  className="p-1 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 disabled:pointer-events-none transition-colors"
                  title="Next page"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      </>
    ) : activeMainTab === 'manual_payments' ? (
      <>
        {/* ─────────────────────────────────────────────────────────────
              MANUAL COUPON PAYMENTS: 4 EXECUTIVE KPI CARDS
          ───────────────────────────────────────────────────────────── */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Pending Requests */}
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs hover:shadow-sm transition-shadow">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-500">Pending Approvals</span>
              <div className="w-7 h-7 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center">
                <Clock className="w-4 h-4" />
              </div>
            </div>
            <div className="text-2xl font-black text-amber-600 mt-2 tracking-tight">
              {manualSummary.pendingCount.toLocaleString('en-IN')}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5 font-medium">Awaiting admin action</p>
          </div>

          {/* Approved Today */}
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs hover:shadow-sm transition-shadow">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-500">Approved Today</span>
              <div className="w-7 h-7 rounded-lg bg-emerald-50 text-emerald-600 flex items-center justify-center">
                <CheckCircle2 className="w-4 h-4" />
              </div>
            </div>
            <div className="text-2xl font-black text-emerald-600 mt-2 tracking-tight">
              {manualSummary.approvedTodayCount.toLocaleString('en-IN')}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5 font-medium">Coupons generated</p>
          </div>

          {/* Rejected Today */}
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs hover:shadow-sm transition-shadow">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-500">Rejected Today</span>
              <div className="w-7 h-7 rounded-lg bg-rose-50 text-rose-600 flex items-center justify-center">
                <X className="w-4 h-4" />
              </div>
            </div>
            <div className="text-2xl font-black text-rose-600 mt-2 tracking-tight">
              {manualSummary.rejectedTodayCount.toLocaleString('en-IN')}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5 font-medium">Zero coupons generated</p>
          </div>

          {/* Total Pending Value */}
          <div className="bg-white p-4 rounded-xl border border-slate-200 shadow-xs hover:shadow-sm transition-shadow">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <span className="text-xs font-semibold text-slate-500">
                  Pending Funds
                </span>
                {applyRevenueAdjustment && <RevenueTooltip />}
              </div>
              <div className="w-7 h-7 rounded-lg bg-blue-50 text-[#1557B0] flex items-center justify-center">
                <IndianRupee className="w-4 h-4" />
              </div>
            </div>
            <div className="text-2xl font-black text-slate-900 mt-2 tracking-tight">
              ₹{formatAdjustedRevenue(Number(manualSummary.totalPendingAmount || 0), false)}
            </div>
            <p className="text-[11px] text-slate-400 mt-0.5 font-medium">Total unsettled value</p>
          </div>
        </div>

        {/* Filter and Action Bar */}
        <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            {/* Search Bar */}
            <div className="relative flex-1 max-w-md">
              <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
              <input
                type="text"
                value={manualSearch}
                onChange={(e) => setManualSearch(e.target.value)}
                placeholder="Search shop, owner, mobile, or UTR..."
                className="w-full h-9 rounded-xl border border-slate-200 pl-9 pr-8 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1557B0] focus:border-transparent transition-all"
              />
              {manualSearch && (
                <button
                  onClick={() => setManualSearch('')}
                  className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-600 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Status Filter Buttons */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0">
              {(['ALL', 'PENDING', 'PAID', 'REJECTED'] as const).map((st) => (
                <button
                  key={st}
                  onClick={() => {
                    setManualStatusFilter(st);
                    setManualPage(1);
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer whitespace-nowrap ${manualStatusFilter === st
                      ? 'bg-[#1557B0] text-white shadow-xs'
                      : 'bg-slate-100 hover:bg-slate-200 text-slate-600'
                    }`}
                >
                  {st === 'ALL' ? 'All Requests' : st === 'PENDING' ? 'Pending Review' : st === 'PAID' ? 'Approved (Paid)' : 'Rejected'}
                  {st === 'PENDING' && manualSummary.pendingCount > 0 && (
                    <span className="ml-1.5 px-1.5 py-0.2 rounded-full text-[10px] bg-amber-400 text-slate-900">
                      {manualSummary.pendingCount}
                    </span>
                  )}
                </button>
              ))}

              <button
                onClick={() => {
                  loadManualRequests();
                  loadManualSummary();
                }}
                className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 ml-auto sm:ml-0 cursor-pointer"
                title="Refresh manual requests"
              >
                <RotateCw className={`w-3.5 h-3.5 ${loadingManual ? 'animate-spin text-[#1557B0]' : ''}`} />
              </button>
              <AdminExcelExportButton
                onClick={handleExportManualExcel}
                loading={exportingManualExcel}
                disabled={manualRequests.length === 0}
                size="sm"
              />
            </div>
          </div>
        </div>

        {/* Manual Requests Table */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="bg-slate-50/75 border-b border-slate-200 text-slate-600 font-bold uppercase tracking-wider text-[11px]">
                  <th className="py-3 px-4 w-[110px]">ID / Ref</th>
                  <th className="py-3 px-4 min-w-[200px]">Retailer / Shop</th>
                  <th className="py-3 px-3 text-center">Qty</th>
                  <th className="py-3 px-3 text-right">Unit Rate</th>
                  <th className="py-3 px-3 text-right">Subtotal</th>
                  <th className="py-3 px-3 text-right">GST</th>
                  <th className="py-3 px-4 text-right">Total (₹)</th>
                  <th className="py-3 px-4 min-w-[140px]">UTR / Txn ID</th>
                  <th className="py-3 px-4">Date</th>
                  <th className="py-3 px-3 text-center">Status</th>
                  <th className="py-3 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loadingManual ? (
                  <tr>
                    <td colSpan={11} className="py-12 text-center text-slate-400">
                      <div className="flex flex-col items-center justify-center gap-2">
                        <RotateCw className="w-5 h-5 animate-spin text-[#1557B0]" />
                        <span className="text-xs font-medium">Loading manual payment requests...</span>
                      </div>
                    </td>
                  </tr>
                ) : manualRequests.length === 0 ? (
                  <tr>
                    <td colSpan={11} className="py-12 text-center text-slate-400">
                      <div className="flex flex-col items-center justify-center gap-2">
                        <Building className="w-8 h-8 text-slate-300" />
                        <span className="text-xs font-semibold text-slate-600">No manual payment requests found</span>
                        <span className="text-[11px] text-slate-400">Requests submitted by retailers will appear here.</span>
                      </div>
                    </td>
                  </tr>
                ) : (
                  manualRequests.map((req) => (
                    <tr key={req.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-3 px-4">
                        <div className="font-bold text-slate-900">#{req.id}</div>
                        <div className="font-mono text-[10px] text-slate-400 truncate max-w-[100px]" title={req.purchase_ref}>
                          {req.purchase_ref}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-bold text-slate-900">{req.shop_name}</div>
                        <div className="text-[11px] text-slate-500">{req.owner_name}</div>
                        <div className="text-[11px] font-mono text-slate-600 flex items-center gap-1 mt-0.5">
                          <Phone className="w-3 h-3 text-slate-400" />
                          {req.contact_no}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-center">
                        <span className="inline-flex items-center gap-1 font-bold text-slate-900 bg-slate-100 px-2 py-0.5 rounded text-xs">
                          <Ticket className="w-3 h-3 text-[#1557B0]" />
                          {req.quantity}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-right font-medium text-slate-700">
                        ₹{Number(req.single_coupon_price).toFixed(2)}
                      </td>
                      <td className="py-3 px-3 text-right font-medium text-slate-700">
                        ₹{Number(req.subtotal).toFixed(2)}
                      </td>
                      <td className="py-3 px-3 text-right text-slate-500">
                        <div>₹{Number(req.gst_amount).toFixed(2)}</div>
                        <div className="text-[10px] text-slate-400">({req.gst_rate}%)</div>
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="font-bold text-slate-900 text-sm">
                          ₹{Number(req.total_amount).toFixed(2)}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-xs font-semibold text-slate-800 bg-slate-100 px-1.5 py-0.5 rounded select-all">
                            {req.transaction_id}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(req.transaction_id);
                              setCopiedUtr(true);
                              setTimeout(() => setCopiedUtr(false), 2000);
                            }}
                            className="text-slate-400 hover:text-slate-600 p-0.5 rounded cursor-pointer"
                            title="Copy UTR"
                          >
                            <Copy className="w-3 h-3" />
                          </button>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-600">
                        <div className="font-medium text-[11px]">{formatDate(req.created_at)}</div>
                        <div className="text-[10px] text-slate-400">
                          {formatISTTimeOnly(req.created_at)}
                        </div>
                      </td>
                      <td className="py-3 px-3 text-center">
                        {req.payment_status === 'PENDING' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                            <Clock className="w-3 h-3" />
                            Pending
                          </span>
                        )}
                        {req.payment_status === 'PAID' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <CheckCircle2 className="w-3 h-3" />
                            Approved
                          </span>
                        )}
                        {req.payment_status === 'REJECTED' && (
                          <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                            <X className="w-3 h-3" />
                            Rejected
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedManualRequest(req);
                            setActionError(null);
                            setActionSuccess(null);
                            setConfirmApprove(false);
                            setShowRejectBox(false);
                            setRejectionReasonInput('');
                          }}
                          className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${req.payment_status === 'PENDING'
                              ? 'bg-[#1557B0] hover:bg-[#0d47a1] text-white shadow-xs'
                              : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                            }`}
                        >
                          <Eye className="w-3 h-3" />
                          <span>{req.payment_status === 'PENDING' ? 'Review' : 'Details'}</span>
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination for manual requests */}
          {manualTotalCount > 0 && (
            <div className="px-4 py-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
              <div>
                Showing {((manualPage - 1) * manualLimit) + 1} to {Math.min(manualPage * manualLimit, manualTotalCount)} of {manualTotalCount} requests
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setManualPage(p => Math.max(1, p - 1))}
                  disabled={manualPage <= 1}
                  className="p-1 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <span className="font-semibold text-slate-700">
                  Page {manualPage} of {manualTotalPages}
                </span>
                <button
                  onClick={() => setManualPage(p => Math.min(manualTotalPages, p + 1))}
                  disabled={manualPage >= manualTotalPages}
                  className="p-1 rounded border border-slate-200 bg-white hover:bg-slate-50 disabled:opacity-40 disabled:pointer-events-none cursor-pointer"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          )}
        </div>
      </>
    ) : (
      <CouponDistributionView />
    )}

    {/* ─────────────────────────────────────────────────────────────
          6. COUPON DETAIL INSPECTION MODAL
      ───────────────────────────────────────────────────────────── */}
    {selectedCoupon && (
      <div
        className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center z-50 p-4 animate-in fade-in duration-150"
        onClick={() => setSelectedCoupon(null)}
      >
        <div
          className="bg-white rounded-2xl border border-slate-200 shadow-xl max-w-lg w-full max-h-[90vh] overflow-y-auto p-5 space-y-4 animate-in zoom-in-95 duration-150"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Modal Header */}
          <div className="flex items-start justify-between border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-[#1557B0]/10 text-[#1557B0] flex items-center justify-center font-black">
                <Ticket className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-lg font-black text-slate-900 tracking-tight">
                    {selectedCoupon.serial_no || selectedCoupon.id}
                  </span>
                  <button
                    onClick={() => handleCopy(selectedCoupon.serial_no || selectedCoupon.id)}
                    className="text-slate-400 hover:text-slate-600 p-0.5 rounded"
                    title="Copy code"
                  >
                    {copiedCode === (selectedCoupon.serial_no || selectedCoupon.id) ? (
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
                <div className="flex items-center gap-1.5 mt-0.5">
                  {selectedCoupon.is_winner === 1 ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.2 rounded text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                      <Crown className="w-2.5 h-2.5 text-amber-600" /> Winner
                    </span>
                  ) : selectedCoupon.status === 'Assigned' ? (
                    <span className="px-2 py-0.2 rounded text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200">
                      Assigned
                    </span>
                  ) : (
                    <span className="px-2 py-0.2 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                      Generated
                    </span>
                  )}
                  <span className="text-[11px] text-slate-400">
                    ID: {selectedCoupon.id}
                  </span>
                </div>
              </div>
            </div>

            <button
              onClick={() => setSelectedCoupon(null)}
              className="w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Winner Spotlight (If winner) */}
          {selectedCoupon.is_winner === 1 && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-amber-100 text-amber-600 flex items-center justify-center shrink-0">
                <Crown className="w-4 h-4" />
              </div>
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-amber-700">Winning Prize</p>
                <p className="text-sm font-black text-slate-900">
                  {selectedCoupon.prize_name || 'Event Prize'}
                  {selectedCoupon.prize_tier && (
                    <span className="text-xs font-semibold text-slate-500 ml-1.5">
                      (Tier {selectedCoupon.prize_tier})
                    </span>
                  )}
                </p>
              </div>
            </div>
          )}

          {/* Detail Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            {/* Retailer Section */}
            <div className="bg-slate-50 p-3 rounded-xl border border-slate-100 space-y-1.5">
              <div className="flex items-center gap-1.5 text-[#1557B0] font-bold uppercase text-[10px]">
                <Store className="w-3 h-3" />
                <span>Retailer Details</span>
              </div>
              <div>
                <span className="text-[11px] text-slate-400">Shop Name:</span>
                <p className="font-bold text-slate-900 text-xs">{selectedCoupon.retailer_name || '-'}</p>
              </div>
              <div>
                <span className="text-[11px] text-slate-400">Owner:</span>
                <p className="font-medium text-slate-800 text-xs">{selectedCoupon.retailer_owner || '-'}</p>
              </div>
              <div className="flex items-center justify-between pt-1">
                <div>
                  <span className="text-[10px] text-slate-400">ID:</span>
                  <p className="font-mono font-bold text-slate-700 text-xs">#{selectedCoupon.retailer_id}</p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400">Contact:</span>
                  <p className="font-mono text-slate-700 text-xs">{selectedCoupon.retailer_mobile || '-'}</p>
                </div>
              </div>
            </div>

            {/* Customer Section */}
            <div className="bg-slate-50 p-3 rounded-xl border border-slate-100 space-y-1.5">
              <div className="flex items-center gap-1.5 text-indigo-600 font-bold uppercase text-[10px]">
                <Users className="w-3 h-3" />
                <span>Customer Details</span>
              </div>
              {selectedCoupon.customer_name ? (
                <>
                  <div>
                    <span className="text-[11px] text-slate-400">Name:</span>
                    <p className="font-bold text-slate-900 text-xs">{selectedCoupon.customer_name}</p>
                  </div>
                  <div>
                    <span className="text-[11px] text-slate-400">Mobile:</span>
                    <p className="font-mono text-slate-800 text-xs">{selectedCoupon.customer_mobile || '-'}</p>
                  </div>
                  <div>
                    <span className="text-[11px] text-slate-400">Loan Number:</span>
                    <p className="font-mono font-bold text-slate-900 text-xs">{selectedCoupon.customer_loan_number || '—'}</p>
                  </div>
                  <div className="pt-1">
                    <span className="text-[10px] text-slate-400">Bill Amount:</span>
                    <p className="font-bold text-emerald-600 text-xs">
                      {selectedCoupon.customer_amount ? `₹${Number(selectedCoupon.customer_amount).toFixed(2)}` : '-'}
                    </p>
                  </div>
                </>
              ) : (
                <div className="py-4 text-center text-slate-400 italic text-xs">
                  Not yet assigned to a customer.
                </div>
              )}
            </div>

            {/* Origin Section */}
            <div className="bg-slate-50 p-3 rounded-xl border border-slate-100 space-y-1.5">
              <div className="flex items-center gap-1.5 text-slate-700 font-bold uppercase text-[10px]">
                <FileText className="w-3 h-3 text-[#1557B0]" />
                <span>Invoice & Origin</span>
              </div>
              <div>
                <span className="text-[11px] text-slate-400">Invoice Number:</span>
                <p className="font-mono font-bold text-slate-900 text-xs">{selectedCoupon.invoice_no || '-'}</p>
              </div>
              <div>
                <span className="text-[11px] text-slate-400">Origin Type:</span>
                <p className="font-semibold text-slate-700 text-xs">{selectedCoupon.source_type}</p>
              </div>
              <div>
                <span className="text-[11px] text-slate-400">Territory Location:</span>
                <p className="font-semibold text-[#1557B0] text-xs">{selectedCoupon.location_name || 'Unassigned'}</p>
              </div>
            </div>

            {/* Dates Section */}
            <div className="bg-slate-50 p-3 rounded-xl border border-slate-100 space-y-1.5">
              <div className="flex items-center gap-1.5 text-slate-700 font-bold uppercase text-[10px]">
                <Clock className="w-3 h-3 text-slate-500" />
                <span>Dates & Validity</span>
              </div>
              <div className="flex items-center justify-between">
                <div>
                  <span className="text-[10px] text-slate-400">Created:</span>
                  <p className="font-semibold text-slate-800 text-xs">{formatDate(selectedCoupon.created_at)}</p>
                </div>
                <div>
                  <span className="text-[10px] text-slate-400">Expiry:</span>
                  <p className="font-semibold text-slate-800 text-xs">{formatDate(selectedCoupon.expiry)}</p>
                </div>
              </div>
            </div>
          </div>

          {/* Modal Footer */}
          <div className="flex justify-end pt-2 border-t border-slate-100">
            <button
              onClick={() => setSelectedCoupon(null)}
              className="px-4 py-1.5 bg-slate-900 hover:bg-black text-white text-xs font-semibold rounded-lg shadow-xs transition-colors cursor-pointer"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    )}

    {/* ─────────────────────────────────────────────────────────────
          SINGLE COUPON PRICING EDIT MODAL
      ───────────────────────────────────────────────────────────── */}
    {pricingModalOpen && (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-xs">
        <div className="bg-white w-full max-w-md rounded-2xl shadow-2xl border border-slate-100 overflow-hidden animate-in fade-in zoom-in-95 duration-150">
          {/* Modal Header */}
          <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[#1557B0]/10 text-[#1557B0] flex items-center justify-center font-bold">
                <Edit2 className="w-4 h-4" />
              </div>
              <div>
                <h3 className="font-bold text-slate-900 text-sm">Edit Single Coupon Price</h3>
                <p className="text-[11px] text-slate-500">Configure global retailer single coupon rate</p>
              </div>
            </div>
            <button
              onClick={() => setPricingModalOpen(false)}
              disabled={pricingSubmitting}
              className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Modal Form */}
          <form onSubmit={handleSavePricing} className="p-5 space-y-4">
            {pricingError && (
              <div className="p-3 bg-red-50 border border-red-200 text-red-700 rounded-xl text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                <span>{pricingError}</span>
              </div>
            )}

            {/* Single Coupon Price */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Single Coupon Price (₹) *
              </label>
              <div className="relative">
                <IndianRupee className="w-3.5 h-3.5 absolute left-3 top-2.5 text-slate-400" />
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  value={editPrice}
                  onChange={(e) => setEditPrice(e.target.value)}
                  placeholder="150.00"
                  className="w-full h-9 rounded-lg border border-slate-300 pl-8 pr-3 text-xs text-slate-900 focus:ring-2 focus:ring-[#1557B0] focus:outline-none"
                />
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5">Must be greater than 0, maximum 2 decimal places.</p>
            </div>

            {/* GST Applicable */}
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between">
              <div>
                <p className="text-xs font-bold text-slate-800 flex items-center gap-1.5">
                  <Percent className="w-3.5 h-3.5 text-[#1557B0]" />
                  GST Applicable
                </p>
                <p className="text-[11px] text-slate-500">Enable statutory tax calculation</p>
              </div>
              <label className="relative inline-flex items-center cursor-pointer">
                <input
                  type="checkbox"
                  checked={editGstApplicable}
                  onChange={(e) => setEditGstApplicable(e.target.checked)}
                  className="sr-only peer"
                />
                <div className="w-9 h-5 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-[#1557B0]"></div>
              </label>
            </div>

            {/* GST Rate */}
            {editGstApplicable && (
              <div>
                <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                  GST Rate (%) *
                </label>
                <input
                  type="number"
                  min="0"
                  max="100"
                  step="0.01"
                  required
                  value={editGstRate}
                  onChange={(e) => setEditGstRate(e.target.value)}
                  placeholder="18.00"
                  className="w-full h-9 rounded-lg border border-slate-300 px-3 text-xs text-slate-900 focus:ring-2 focus:ring-[#1557B0] focus:outline-none"
                />
                <p className="text-[11px] text-slate-400 mt-0.5">Between 0.00% and 100.00%</p>
              </div>
            )}

            {/* Status */}
            <div>
              <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">
                Status *
              </label>
              <select
                value={editStatus}
                onChange={(e) => setEditStatus(e.target.value as 'Active' | 'Inactive')}
                className="w-full h-9 rounded-lg border border-slate-300 px-3 text-xs text-slate-900 focus:ring-2 focus:ring-[#1557B0] focus:outline-none bg-white"
              >
                <option value="Active">Active (Retailers can purchase coupons)</option>
                <option value="Inactive">Inactive (Single coupon purchases blocked)</option>
              </select>
              <p className="text-[11px] text-slate-400 mt-0.5">Setting Inactive immediately disables retailer purchases.</p>
            </div>

            {/* Actions */}
            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setPricingModalOpen(false)}
                disabled={pricingSubmitting}
                className="px-4 py-2 border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-semibold rounded-lg transition-colors cursor-pointer inline-flex items-center justify-center whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={pricingSubmitting}
                className="inline-flex items-center justify-center gap-1.5 px-5 py-2 bg-[#1557B0] hover:bg-[#0d47a1] disabled:opacity-50 text-white text-xs font-bold rounded-lg shadow-sm transition-all cursor-pointer whitespace-nowrap shrink-0"
              >
                {pricingSubmitting ? (
                  <>
                    <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin shrink-0" />
                    <span>Saving Changes...</span>
                  </>
                ) : (
                  <span>Save Changes</span>
                )}
              </button>
            </div>
          </form>
        </div>
      </div>
    )}

    {/* ─────────────────────────────────────────────────────────────
          7. MANUAL PAYMENT REVIEW MODAL
      ───────────────────────────────────────────────────────────── */}
    {selectedManualRequest && (
      <div
        className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center z-50 p-4 animate-in fade-in duration-150"
        onClick={() => {
          if (!actionLoading) setSelectedManualRequest(null);
        }}
      >
        <div
          className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-2xl w-full max-h-[92vh] overflow-y-auto p-5 space-y-4 animate-in zoom-in-95 duration-150"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Modal Header */}
          <div className="flex items-start justify-between border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-lg bg-[#1557B0]/10 text-[#1557B0] flex items-center justify-center font-bold">
                <Building className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-bold text-slate-900 text-sm sm:text-base">
                    Review Manual Coupon Purchase
                  </h3>
                  <span className="font-mono text-xs text-slate-500">
                    #{selectedManualRequest.purchase_ref}
                  </span>
                </div>
                <p className="text-xs text-slate-500">
                  Submitted on {formatISTDateTime(selectedManualRequest.created_at)}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2">
              {selectedManualRequest.payment_status === 'PENDING' && (
                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-50 text-amber-700 border border-amber-200">
                  Pending Review
                </span>
              )}
              {selectedManualRequest.payment_status === 'PAID' && (
                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                  Approved (Paid)
                </span>
              )}
              {selectedManualRequest.payment_status === 'REJECTED' && (
                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-50 text-rose-700 border border-rose-200">
                  Rejected
                </span>
              )}

              <button
                onClick={() => setSelectedManualRequest(null)}
                disabled={actionLoading}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Notification messages inside modal */}
          {actionError && (
            <div className="p-3 bg-red-50 border border-red-200 text-red-700 rounded-xl text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
              <span>{actionError}</span>
            </div>
          )}
          {actionSuccess && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{actionSuccess}</span>
            </div>
          )}

          {/* Grid 2-cols */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {/* Left Column: Retailer & Purchase Breakdown */}
            <div className="space-y-3">
              {/* Retailer Info */}
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-100 space-y-1.5">
                <div className="flex items-center gap-1.5 text-[#1557B0] font-bold uppercase text-[10px]">
                  <Store className="w-3.5 h-3.5" />
                  <span>Retailer Information</span>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400">Shop Name:</span>
                  <p className="font-bold text-slate-900 text-xs">{selectedManualRequest.shop_name}</p>
                </div>
                <div>
                  <span className="text-[11px] text-slate-400">Owner Name:</span>
                  <p className="font-medium text-slate-800 text-xs">{selectedManualRequest.owner_name}</p>
                </div>
                <div className="flex items-center justify-between pt-1">
                  <div>
                    <span className="text-[10px] text-slate-400">Retailer ID:</span>
                    <p className="font-mono font-bold text-slate-700 text-xs">#{selectedManualRequest.retailer_id}</p>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-400">Mobile:</span>
                    <p className="font-mono text-slate-700 text-xs">{selectedManualRequest.contact_no}</p>
                  </div>
                </div>
              </div>

              {/* Pricing & Financial Breakdown */}
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-100 space-y-2">
                <div className="flex items-center gap-1.5 text-slate-700 font-bold uppercase text-[10px]">
                  <IndianRupee className="w-3.5 h-3.5 text-[#1557B0]" />
                  <span>Purchase Financials</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-500">Requested Quantity:</span>
                  <span className="font-bold text-slate-900 inline-flex items-center gap-1">
                    <Ticket className="w-3.5 h-3.5 text-[#1557B0]" />
                    {selectedManualRequest.quantity} coupons
                  </span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-500">Unit Price:</span>
                  <span className="text-slate-800">₹{Number(selectedManualRequest.single_coupon_price).toFixed(2)}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-500">Subtotal:</span>
                  <span className="text-slate-800">₹{Number(selectedManualRequest.subtotal).toFixed(2)}</span>
                </div>
                <div className="flex items-center justify-between text-xs">
                  <span className="text-slate-500">GST ({selectedManualRequest.gst_rate}%):</span>
                  <span className="text-slate-800">₹{Number(selectedManualRequest.gst_amount).toFixed(2)}</span>
                </div>
                <div className="flex items-center justify-between text-xs pt-1.5 border-t border-slate-200">
                  <span className="font-bold text-slate-900">Total Payable:</span>
                  <span className="font-black text-sm text-[#1557B0]">₹{Number(selectedManualRequest.total_amount).toFixed(2)}</span>
                </div>
              </div>

              {/* UTR Reference */}
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-100">
                <span className="text-[10px] uppercase font-bold text-slate-400 block mb-1">Bank UTR / Transaction ID</span>
                <div className="flex items-center justify-between bg-white border border-slate-200 rounded-lg p-2">
                  <span className="font-mono text-xs font-bold text-slate-900 select-all">
                    {selectedManualRequest.transaction_id}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(selectedManualRequest.transaction_id);
                      setCopiedUtr(true);
                      setTimeout(() => setCopiedUtr(false), 2000);
                    }}
                    className="text-xs text-[#1557B0] hover:underline font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    {copiedUtr ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                    <span>{copiedUtr ? 'Copied' : 'Copy'}</span>
                  </button>
                </div>
              </div>

              {/* If already Approved */}
              {selectedManualRequest.payment_status === 'PAID' && (
                <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl space-y-1 text-xs">
                  <div className="font-bold text-emerald-800 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    <span>Payment Approved & Coupons Generated</span>
                  </div>
                  {selectedManualRequest.invoice_no && (
                    <div className="text-emerald-700 flex items-center justify-between pt-1">
                      <span>Invoice: <strong className="font-mono">{selectedManualRequest.invoice_no}</strong></span>
                      {selectedManualRequest.invoice_id && (
                        <a
                          href={`/api/invoices/download/${selectedManualRequest.invoice_id}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] font-bold text-[#1557B0] hover:underline"
                        >
                          <Download className="w-3 h-3" /> Download Invoice
                        </a>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* If Rejected */}
              {selectedManualRequest.payment_status === 'REJECTED' && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl space-y-1 text-xs text-rose-800">
                  <div className="font-bold flex items-center gap-1.5">
                    <AlertCircle className="w-4 h-4 text-rose-600" />
                    <span>Request Rejected</span>
                  </div>
                  <p className="text-rose-700 mt-1">
                    <strong>Reason:</strong> {selectedManualRequest.rejection_reason || 'Payment verification failed'}
                  </p>
                </div>
              )}
            </div>

            {/* Right Column: Platform Bank Snapshot & Payment Proof */}
            <div className="space-y-3">
              {/* Platform Bank Details Snapshot */}
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-100 space-y-2">
                <div className="flex items-center gap-1.5 text-slate-700 font-bold uppercase text-[10px]">
                  <Building className="w-3.5 h-3.5 text-[#1557B0]" />
                  <span>Platform Bank Account Snapshot</span>
                </div>
                <div className="text-xs space-y-1">
                  <div className="flex justify-between">
                    <span className="text-slate-400">Beneficiary:</span>
                    <span className="font-semibold text-slate-800">{selectedManualRequest.beneficiary_name_snapshot || 'DHANLAKSHMI'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Bank Name:</span>
                    <span className="font-semibold text-slate-800">{selectedManualRequest.bank_name_snapshot || '-'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">Account No:</span>
                    <span className="font-mono font-semibold text-slate-800">{selectedManualRequest.account_number_snapshot || '-'}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-400">IFSC Code:</span>
                    <span className="font-mono font-semibold text-slate-800">{selectedManualRequest.ifsc_code_snapshot || '-'}</span>
                  </div>
                  {selectedManualRequest.upi_id_snapshot && (
                    <div className="flex justify-between">
                      <span className="text-slate-400">UPI ID:</span>
                      <span className="font-mono font-semibold text-slate-800">{selectedManualRequest.upi_id_snapshot}</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Payment Proof Document */}
              <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-100 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-slate-700 font-bold uppercase text-[10px]">
                    <FileText className="w-3.5 h-3.5 text-[#1557B0]" />
                    <span>Payment Proof Document</span>
                  </div>
                  <a
                    href={selectedManualRequest.payment_proof}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[11px] text-[#1557B0] hover:underline font-bold inline-flex items-center gap-1"
                  >
                    <ExternalLink className="w-3 h-3" /> Open Full
                  </a>
                </div>

                {selectedManualRequest.payment_proof.match(/\.(jpg|jpeg|png|webp)$/i) ? (
                  <div className="border border-slate-200 rounded-lg overflow-hidden bg-white max-h-56 flex items-center justify-center p-1">
                    <img
                      src={selectedManualRequest.payment_proof}
                      alt="Payment Proof"
                      className="max-h-52 w-auto object-contain rounded cursor-pointer hover:opacity-95 transition-opacity"
                      onClick={() => window.open(selectedManualRequest.payment_proof, '_blank')}
                    />
                  </div>
                ) : (
                  <div className="p-6 bg-white border border-slate-200 rounded-lg text-center space-y-2">
                    <FileText className="w-8 h-8 mx-auto text-[#1557B0]" />
                    <p className="text-xs font-semibold text-slate-700">PDF / Document Receipt</p>
                    <a
                      href={selectedManualRequest.payment_proof}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#1557B0] text-white text-xs font-bold rounded-lg shadow-xs hover:bg-[#0d47a1]"
                    >
                      <Download className="w-3 h-3" /> View Document
                    </a>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Modal Actions Footer */}
          <div className="pt-3 border-t border-slate-100 flex flex-col gap-3">
            {selectedManualRequest.payment_status === 'PENDING' && (
              <>
                {/* Rejection Form Drawer */}
                {showRejectBox ? (
                  <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl space-y-2">
                    <label className="block text-xs font-bold text-rose-900">
                      Reason for Rejection *
                    </label>
                    <textarea
                      value={rejectionReasonInput}
                      onChange={(e) => setRejectionReasonInput(e.target.value)}
                      placeholder="e.g. UTR not reflected in bank account, incorrect amount transferred, unreadable proof..."
                      rows={2}
                      className="w-full text-xs rounded-lg border border-rose-300 p-2 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-500"
                    />
                    <div className="flex items-center justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setShowRejectBox(false)}
                        disabled={actionLoading}
                        className="px-3 py-1.5 bg-white border border-slate-200 text-slate-700 text-xs font-semibold rounded-lg hover:bg-slate-50 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => handleRejectManualRequest(selectedManualRequest.id)}
                        disabled={actionLoading || !rejectionReasonInput.trim()}
                        className="px-4 py-1.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold rounded-lg shadow-xs disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {actionLoading && <RotateCw className="w-3 h-3 animate-spin" />}
                        <span>Confirm Reject</span>
                      </button>
                    </div>
                  </div>
                ) : confirmApprove ? (
                  <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl space-y-2">
                    <p className="text-xs font-bold text-emerald-900">
                      Confirm Approval & Coupon Generation
                    </p>
                    <p className="text-[11px] text-emerald-700">
                      This will atomically generate <strong>{selectedManualRequest.quantity} coupons</strong> prefixed with DM, credit the retailer's coupon limit, create a Tax Invoice, and mark this request as <strong>PAID</strong>. This action is irreversible.
                    </p>
                    <div className="flex items-center justify-end gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => setConfirmApprove(false)}
                        disabled={actionLoading}
                        className="px-3 py-1.5 bg-white border border-slate-200 text-slate-700 text-xs font-semibold rounded-lg hover:bg-slate-50 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        onClick={() => handleApproveManualRequest(selectedManualRequest.id)}
                        disabled={actionLoading}
                        className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-lg shadow-xs disabled:opacity-50 inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {actionLoading && <RotateCw className="w-3 h-3 animate-spin" />}
                        <span>Yes, Approve & Generate Coupons</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between">
                    <button
                      type="button"
                      onClick={() => {
                        setShowRejectBox(true);
                        setConfirmApprove(false);
                      }}
                      className="px-4 py-2 border border-rose-300 text-rose-700 hover:bg-rose-50 text-xs font-bold rounded-xl transition-all cursor-pointer inline-flex items-center gap-1.5"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Reject Request</span>
                    </button>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedManualRequest(null)}
                        className="px-4 py-2 border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-semibold rounded-xl cursor-pointer"
                      >
                        Close
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          if (!pauseOperations) {
                            setConfirmApprove(true);
                            setShowRejectBox(false);
                          }
                        }}
                        disabled={pauseOperations}
                        title={pauseOperations ? "Coupon operations paused by administration" : undefined}
                        className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 disabled:cursor-not-allowed text-white text-xs font-bold rounded-xl shadow-xs transition-all cursor-pointer inline-flex items-center gap-1.5"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Approve Payment</span>
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}

            {selectedManualRequest.payment_status !== 'PENDING' && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setSelectedManualRequest(null)}
                  className="px-4 py-2 bg-slate-900 hover:bg-black text-white text-xs font-semibold rounded-xl shadow-xs cursor-pointer"
                >
                  Close
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
    )}

    {/* ─────────────────────────────────────────────────────────────
          4. BULK COUPON GENERATION & RETAILER ASSIGNMENT MODAL
      ───────────────────────────────────────────────────────────── */}
    {bulkGenModalOpen && (
      <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs overflow-y-auto">
        <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-xl w-full overflow-hidden my-auto animate-in fade-in zoom-in-95 duration-150">
          {/* Modal Header */}
          <div className="p-4 sm:p-5 bg-gradient-to-r from-[#0B1F3A] to-[#162B4D] text-white flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-white/10 text-[#C79A3B] flex items-center justify-center font-bold">
                <Ticket className="w-5 h-5" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-white tracking-tight">Bulk Coupon Generation</h3>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#C79A3B]/20 text-[#C79A3B] border border-[#C79A3B]/30">
                    Phase 1 Authoritative
                  </span>
                </div>
                <p className="text-xs text-slate-300 mt-0.5">
                  Generate N coupons and assign directly to retailer inventory
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setBulkGenModalOpen(false);
                setBulkGenResult(null);
                setBulkGenError(null);
              }}
              disabled={bulkGenLoading}
              className="text-slate-300 hover:text-white p-1 rounded-lg hover:bg-white/10 transition-colors cursor-pointer disabled:opacity-50"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Modal Content */}
          <div className="p-5 sm:p-6 space-y-5">
            {/* Success Result View */}
            {bulkGenResult ? (
              <div className="space-y-4">
                <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-xl flex items-start gap-3">
                  <div className="w-8 h-8 rounded-full bg-emerald-500 text-white flex items-center justify-center shrink-0 mt-0.5">
                    <Check className="w-5 h-5" />
                  </div>
                  <div className="flex-1">
                    <h4 className="text-sm font-bold text-emerald-900">
                      {bulkGenResult.generated_quantity.toLocaleString('en-IN')} Coupons Generated Successfully!
                    </h4>
                    <p className="text-xs text-emerald-700 mt-0.5">
                      Coupons are active in inventory and assigned to retailer with atomic safety.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3 text-xs bg-slate-50 p-4 rounded-xl border border-slate-100">
                  <div>
                    <span className="text-[11px] font-semibold text-slate-400 block">Retailer / Shop</span>
                    <span className="font-bold text-slate-800">{bulkGenResult.shop_name}</span>
                    <span className="text-[11px] text-slate-500 block">{bulkGenResult.owner_name}</span>
                  </div>
                  <div>
                    <span className="text-[11px] font-semibold text-slate-400 block">Assigned Territory</span>
                    <span className="font-bold text-slate-800">{bulkGenResult.location_name}</span>
                    <span className="text-[11px] text-slate-500 block">Location ID: {bulkGenResult.location_id}</span>
                  </div>
                  <div className="mt-2">
                    <span className="text-[11px] font-semibold text-slate-400 block">{levelManagerLabel('BSM')}</span>
                    <span className="font-bold text-slate-800">{bulkGenResult.bsm_name || 'Unassigned'}</span>
                  </div>
                  <div className="mt-2">
                    <span className="text-[11px] font-semibold text-slate-400 block">Execution Speed</span>
                    <span className="font-bold text-slate-800">{bulkGenResult.duration_ms} ms</span>
                  </div>
                </div>

                {bulkGenResult.sample_serials && bulkGenResult.sample_serials.length > 0 && (
                  <div className="p-3 bg-white border border-slate-200 rounded-xl">
                    <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider block mb-1.5">
                      Sample Generated Serial Numbers
                    </span>
                    <div className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                      {bulkGenResult.sample_serials.map((s: string, idx: number) => (
                        <span key={idx} className="px-2 py-0.5 bg-slate-100 text-slate-800 rounded border border-slate-200 font-bold">
                          {s}
                        </span>
                      ))}
                      {bulkGenResult.generated_quantity > bulkGenResult.sample_serials.length && (
                        <span className="px-2 py-0.5 text-slate-400 font-sans text-xs italic">
                          + {(bulkGenResult.generated_quantity - bulkGenResult.sample_serials.length).toLocaleString('en-IN')} more
                        </span>
                      )}
                    </div>
                  </div>
                )}

                <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => {
                      setBulkGenResult(null);
                      setBulkGenError(null);
                    }}
                    className="px-4 py-2 border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-bold rounded-xl cursor-pointer"
                  >
                    Generate Another Batch
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBulkGenModalOpen(false);
                      setBulkGenResult(null);
                    }}
                    className="px-5 py-2 bg-[#1557B0] hover:bg-[#0d47a1] text-white text-xs font-bold rounded-xl shadow-xs cursor-pointer"
                  >
                    Done & View Inventory
                  </button>
                </div>
              </div>
            ) : (
              /* Generator Form */
              <form onSubmit={handleBulkGenerateCoupons} className="space-y-4">
                {/* Retailer Selector */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                    Select Retailer / Shop <span className="text-rose-500">*</span>
                  </label>
                  <SearchableSelect
                    options={bulkRetailers.map(r => ({
                      value: String(r.id),
                      label: `${r.shop_name} — ${r.owner_name} (${r.location_name || 'No Location'})`
                    }))}
                    value={selectedBulkRetailerId}
                    onChange={(val) => {
                      setSelectedBulkRetailerId(val);
                      setBulkGenError(null);
                    }}
                    placeholder={loadingBulkRetailers ? "Loading retailers..." : "Search & Select Retailer..."}
                    disabled={loadingBulkRetailers || bulkGenLoading}
                  />
                </div>

                {/* Selected Retailer Preview Card */}
                {selectedBulkRetailerId && (() => {
                  const sel = bulkRetailers.find(r => String(r.id) === String(selectedBulkRetailerId));
                  if (!sel) return null;
                  return (
                    <div className="p-3.5 bg-slate-50 rounded-xl border border-slate-200 text-xs space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-slate-900 text-sm">{sel.shop_name}</span>
                        <span className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold bg-blue-50 text-[#1557B0] border border-blue-200">
                          {sel.role}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2 text-slate-600">
                        <div>
                          <span className="text-slate-400 block text-[10px]">Owner:</span>
                          <span className="font-medium text-slate-800">{sel.owner_name}</span>
                        </div>
                        <div>
                          <span className="text-slate-400 block text-[10px]">Contact:</span>
                          <span className="font-medium text-slate-800">{sel.contact_no}</span>
                        </div>
                        <div>
                          <span className="text-slate-400 block text-[10px]">Territory Location:</span>
                          <span className={`font-semibold ${sel.location_name ? 'text-slate-800' : 'text-rose-600 font-bold'}`}>
                            {sel.location_name || '⚠️ No Territory Location Assigned'}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-400 block text-[10px]">{levelManagerLabel('BSM')}:</span>
                          <span className="font-medium text-slate-800">{sel.bsm_name || 'Unassigned'}</span>
                        </div>
                        <div>
                          <span className="text-slate-400 block text-[10px]">Available Coupons:</span>
                          <span className="font-bold text-[#1557B0]">{sel.remaining_coupons ?? 0}</span>
                        </div>
                        <div>
                          <span className="text-slate-400 block text-[10px]">Coupon Quota:</span>
                          <span className="font-semibold text-slate-800">
                            {sel.unlimited_coupons ? 'Unlimited' : `${sel.coupon_limit || 0} limit`}
                          </span>
                        </div>
                      </div>

                      {!sel.location_id && (
                        <div className="mt-2 p-2 bg-rose-50 border border-rose-200 rounded text-rose-700 text-[11px] font-medium flex items-center gap-1.5">
                          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                          <span>Coupons cannot be generated without an authorized territory location.</span>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* Quantity Selection */}
                <div>
                  <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
                    Coupon Quantity <span className="text-rose-500">*</span>
                  </label>

                  {/* Presets */}
                  <div className="grid grid-cols-5 gap-2 mb-2">
                    {[100, 500, 1000, 5000, 10000].map(p => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setBulkQty(p)}
                        disabled={bulkGenLoading}
                        className={`py-1.5 px-2 rounded-lg text-xs font-bold border transition-all cursor-pointer ${bulkQty === p
                            ? 'bg-[#1557B0] border-[#1557B0] text-white shadow-xs'
                            : 'bg-white border-slate-200 text-slate-700 hover:border-slate-300 hover:bg-slate-50'
                          }`}
                      >
                        {p.toLocaleString('en-IN')}
                      </button>
                    ))}
                  </div>

                  <div className="relative">
                    <input
                      type="number"
                      min="1"
                      max="50000"
                      step="1"
                      required
                      value={bulkQty}
                      onChange={(e) => {
                        const val = e.target.value;
                        setBulkQty(val === '' ? '' : parseInt(val, 10) || '');
                        setBulkGenError(null);
                      }}
                      disabled={bulkGenLoading}
                      placeholder="Enter quantity (e.g. 10000)"
                      className="w-full px-3.5 py-2.5 bg-white border border-slate-200 rounded-xl text-xs font-bold text-slate-900 outline-none focus:border-[#1557B0] focus:ring-2 focus:ring-[#1557B0]/10 transition-all"
                    />
                    <span className="absolute right-3.5 top-1/2 -translate-y-1/2 text-xs text-slate-400 font-semibold pointer-events-none">
                      coupons
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-400 mt-1 block">
                    Max 50,000 coupons per batch. All coupons will be generated as status 'Generated'.
                  </span>
                </div>

                {/* Safety & Lifecycle Notice */}
                <div className="p-3 bg-blue-50/60 border border-blue-100 rounded-xl text-xs text-slate-600 space-y-1">
                  <div className="flex items-center gap-1.5 font-bold text-[#1557B0]">
                    <ShieldCheck className="w-4 h-4 shrink-0" />
                    <span>Atomic Bulk Generation Guarantees</span>
                  </div>
                  <p className="text-[11px] leading-relaxed">
                    Codes are generated in application memory (^DM[A-Z0-9]{'{7}'}), chunk-inserted in multi-row batches, and committed atomically. Retailer territory location and {levelLabel('BSM')} are inherited directly from the retailer's record.
                  </p>
                </div>

                {/* Error Banner */}
                {bulkGenError && (
                  <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-rose-700 text-xs font-medium flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                    <span className="flex-1">{bulkGenError}</span>
                  </div>
                )}

                {/* Actions Footer */}
                <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => {
                      setBulkGenModalOpen(false);
                      setBulkGenError(null);
                    }}
                    disabled={bulkGenLoading}
                    className="px-4 py-2 border border-slate-200 text-slate-700 hover:bg-slate-50 text-xs font-semibold rounded-xl cursor-pointer disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={bulkGenLoading || !selectedBulkRetailerId || !bulkQty || Number(bulkQty) <= 0 || pauseOperations}
                    className="px-5 py-2 bg-[#1557B0] hover:bg-[#0d47a1] text-white text-xs font-bold rounded-xl shadow-xs transition-all cursor-pointer disabled:opacity-50 inline-flex items-center gap-2"
                  >
                    {bulkGenLoading ? (
                      <>
                        <RotateCw className="w-3.5 h-3.5 animate-spin" />
                        <span>Generating {bulkQty ? Number(bulkQty).toLocaleString('en-IN') : ''} Coupons...</span>
                      </>
                    ) : (
                      <>
                        <PlusCircle className="w-3.5 h-3.5" />
                        <span>Generate {bulkQty ? Number(bulkQty).toLocaleString('en-IN') : ''} Coupons</span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      </div>
    )}
  </div>
);
};
