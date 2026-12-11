import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Routes, Route, Link, useNavigate, useLocation, Navigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  BarChart3,
  Store,
  Ticket,
  Users,
  Award,
  FileText,
  Bell,
  Globe,
  LogOut,
  Menu,
  X,
  ShieldAlert,
  Settings,
  Printer,
  Download,
  ChevronRight,
  ChevronLeft,
  UserPlus,
  Wallet,
  IndianRupee,
  Landmark,
  Search,
  GitFork,
  UserCheck,
  PlusCircle,
  Package,
  MessageSquare,
  CreditCard,
  Sliders,
  Percent,
  AlertTriangle,
  PlayCircle,
  FileSpreadsheet,
  Lock,
} from 'lucide-react';

import AdminInquiries from './AdminInquiries';
import AdminBsmRetailerRegistrationReport from './AdminBsmRetailerRegistrationReport';
import { sanitizeMobileInput, isValidIndianMobile } from '../../utils/mobileValidation';
import { clearAuthStorage } from '../../utils/authSession';
import { useAdminDiamondScope } from '../../context/DiamondScopeContext';
import { formatISTDate, formatISTDateTime } from '../../utils/timezone';
import { exportToExcel, buildExportFilename } from '../../utils/excelExport';
import AdminExcelExportButton from '../../components/admin/AdminExcelExportButton';

// Preserved for future restoration if needed:
// import HierarchyOverviewPage from './hierarchy/HierarchyOverviewPage';
import ZsmListPage from './hierarchy/ZsmListPage';
import ZsmDetailPage from './hierarchy/ZsmDetailPage';
import RsmListPage from './hierarchy/RsmListPage';
import RsmDetailPage from './hierarchy/RsmDetailPage';
import AsmListPage from './hierarchy/AsmListPage';
import AsmDetailPage from './hierarchy/AsmDetailPage';
import BsmListPage from './hierarchy/BsmListPage';
import BsmDetailPage from './hierarchy/BsmDetailPage';
import HierarchyTreePage from './hierarchy/HierarchyTreePage';
import ShopAssignmentPage from './hierarchy/ShopAssignmentPage';
import HierarchyReportsPage from './hierarchy/HierarchyReportsPage';
import AdminOverview from './AdminOverview';

import { AdminDrawsDashboard } from './AdminDrawsDashboard';
import { AdminDrawRevertPage } from './AdminDrawRevertPage';
import { AdminPreassignedPrizesPage } from './AdminPreassignedPrizesPage';
import { AdminSpinWheel } from './AdminSpinWheel';
import { AdminBatchDraw } from './AdminBatchDraw';
import LiveScreen from '../LiveScreen';
import { AdminPrizes } from './AdminPrizes';
import { PrizeWinners } from './PrizeWinners';
import { AdminWinnersListing } from '../../components/admin/AdminWinnersListing';
import { AdminResellers } from './AdminResellers';
import { AdminCommissions } from './AdminCommissions';
import { AdminCommissionGeneration } from './AdminCommissionGeneration';
import { AdminResellerPayments } from './AdminResellerPayments';
import { AdminEventPackages } from './AdminEventPackages';
import AdminRetailers from './AdminRetailers';
import { AdminCouponInventoryPage } from './AdminCouponInventoryPage';
import { PaymentSettingsTab } from './PaymentSettingsTab';
import { SystemSettingsTab } from './SystemSettingsTab';
import { useSystemSettings } from '../../context/SystemSettingsContext';
import SearchableSelect from '../../components/SearchableSelect';
import { useTransliteration, matchSearch } from '../../hooks/useTransliteration';
import { RESELLER_FEATURE_ENABLED, LEGACY_DRAW_ENABLED } from '../../config/features';
import { DiamondScopeProvider } from '../../context/DiamondScopeContext';
import GlobalDiamondSelector from '../../components/admin/GlobalDiamondSelector';

export const getRealCouponCount = (invoice: any) => {
  if (Number(invoice?.qty) >= 999999) return 'Unlimited';
  if (Number(invoice?.qty) > 1) return invoice.qty;
  if (invoice?.invoice_no?.startsWith('INV-REG-') && Number(invoice?.qty) === 1) {
    const fee = Number(invoice.amount);
    if (fee === 11000) return 40;
    if (fee === 21000) return 105;
    if (fee === 51000) return 340;
    if (fee === 100000) return 1000;
    if (fee === 150000) return 2000;
    if (fee >= 200000) return 'Unlimited';
  }
  return Number(invoice?.qty) >= 999999 ? 'Unlimited' : (invoice?.qty || 1);
};
export default function AdminDashboardPage() {
  const { t } = useTranslation();
  const { pauseOperations } = useSystemSettings();
  const [notifications, setNotifications] = useState<any[]>([]);
  const [newInquiriesCount, setNewInquiriesCount] = useState<number>(0);
  const [pendingCouponsCount, setPendingCouponsCount] = useState<number>(0);
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const navigate = useNavigate();
  const location = useLocation();

  const unreadCount = notifications.filter(
    (n: any) => n.type === "LOW_COUPON" && !n.is_read
  ).length;

  const adminId = sessionStorage.getItem("admin_id");

  useEffect(() => {
    if (!adminId) {
      navigate('/admin-login');
      return;
    }

    const loadNotifications = () => {
      const token = sessionStorage.getItem('admin_token') || localStorage.getItem('admin_token') || localStorage.getItem('token') || '';
      fetch("/api/admin/notifications", {
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      })
        .then(res => res.json())
        .then(data => setNotifications(Array.isArray(data) ? data : []))
        .catch(console.error);
    };

    const loadInquiriesCount = () => {
      const token = sessionStorage.getItem('admin_token') || localStorage.getItem('token') || localStorage.getItem('adminToken') || sessionStorage.getItem('admin');
      fetch("/api/admin/contact-messages?status=new&limit=1", {
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      })
        .then(res => res.json())
        .then(data => {
          if (data.success && data.counts?.new !== undefined) {
            setNewInquiriesCount(data.counts.new);
          }
        })
        .catch(() => { });
    };

    const loadPendingCouponsCount = () => {
      const token = sessionStorage.getItem('admin_token') || localStorage.getItem('token') || localStorage.getItem('adminToken') || sessionStorage.getItem('admin');
      fetch("/api/admin/coupon-purchases/manual-summary", {
        headers: token ? { Authorization: `Bearer ${token}` } : {}
      })
        .then(res => res.json())
        .then(data => {
          if (data.success && data.summary?.pendingCount !== undefined) {
            setPendingCouponsCount(data.summary.pendingCount);
          }
        })
        .catch(() => { });
    };

    loadNotifications();
    loadInquiriesCount();
    loadPendingCouponsCount();
    const interval = setInterval(() => {
      loadNotifications();
      loadInquiriesCount();
      loadPendingCouponsCount();
    }, 30000);
    return () => clearInterval(interval);
  }, []);

  const handleLogout = () => {
    clearAuthStorage('ADMIN');
    navigate('/admin-login');
  };

  const rawNavItems = [
    { name: t('adminDashboard.navDashboard'), path: '/admin', icon: BarChart3 },
    { name: 'Diamond Management', path: '/admin/hierarchy/zsms', icon: UserCheck },
    { name: 'Hierarchy Tree', path: '/admin/hierarchy/tree', icon: GitFork },
    { name: 'Hierarchy Reports', path: '/admin/hierarchy/reports', icon: BarChart3 },
    { name: 'Retailer Registration Report', path: '/admin/retailer-registration-report', icon: FileSpreadsheet },
    { name: 'Event Packages', path: '/admin/event-packages', icon: Package },
    { name: t('adminDashboard.navRetailers'), path: '/admin/retailers', icon: Store },
    { name: t('adminDashboard.navCoupons'), path: '/admin/coupons', icon: Ticket, badge: pendingCouponsCount },
    { name: t('adminDashboard.navInvoices'), path: '/admin/invoices', icon: FileText },
    { name: t('adminDashboard.navCustomers'), path: '/admin/customers', icon: Users },
    { name: t('adminDashboard.navResellers'), path: '/admin/resellers', icon: UserPlus },
    { name: t('adminDashboard.navResellerPayments'), path: '/admin/reseller-payments', icon: Landmark },
    { name: t('adminDashboard.navCommissionSettings'), path: '/admin/commissions', icon: Wallet },
    { name: t('adminDashboard.navCommissionGeneration'), path: '/admin/commission-generation', icon: IndianRupee },
    { name: t('adminDashboard.navWinners'), path: '/admin/winners', icon: Award },
    { name: 'Lucky Draw', path: '/admin/draws', icon: Award },
    // Hidden from sidebar navigation; direct routes (/admin/preassigned-prizes, /admin/draw-revert) remain active:
    // { name: 'Preassigned Vehicles', path: '/admin/preassigned-prizes', icon: Award },
    // { name: 'Draw Revert / Reset', path: '/admin/draw-revert', icon: RotateCcw },
    { name: t('adminDashboard.navPrizes'), path: '/admin/prizes', icon: Award },
    { name: t('adminDashboard.navNotifications'), path: '/admin/notifications', icon: Bell },
    { name: 'Contact Messages', path: '/admin/inquiries', icon: MessageSquare, badge: newInquiriesCount },
    { name: t('adminDashboard.navLanguages'), path: '/admin/languages', icon: Globe },
    { name: t('adminDashboard.navSettings'), path: '/admin/settings', icon: Settings },
    // Temporarily hidden per user request; easily restored by uncommenting:
    // { name: 'Live Screen', path: '/admin/live-screen', icon: PlayCircle },
    { name: t('adminDashboard.navGallery'), path: '/admin/gallery', icon: Award }
  ];

  const [legacyDrawEnabled, setLegacyDrawEnabled] = useState<boolean>(LEGACY_DRAW_ENABLED);

  useEffect(() => {
    fetch('/api/system-status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (data && typeof data.legacy_draw_enabled === 'boolean') {
          setLegacyDrawEnabled(LEGACY_DRAW_ENABLED || data.legacy_draw_enabled);
        }
      })
      .catch(() => { });
  }, []);

  const resellerNavPaths = ['/admin/resellers', '/admin/reseller-payments', '/admin/commissions', '/admin/commission-generation'];
  const legacyDrawNavPaths = ['/admin/draws/spin', '/admin/draws/batch'];
  const navItems = rawNavItems.filter((item) => {
    if (!RESELLER_FEATURE_ENABLED && resellerNavPaths.includes(item.path)) return false;
    if (!legacyDrawEnabled && legacyDrawNavPaths.some((p) => item.path.startsWith(p))) return false;
    return true;
  });

  if (!adminId) {
    return null; // Prevents the dashboard from rendering before redirect
  }

  return (
    <DiamondScopeProvider>
      <div className="min-h-screen bg-[#F5F6FA] flex font-sans">
        {/* Sidebar Overlay (Mobile) */}
        {sidebarOpen && (
          <div
            className="fixed inset-0 bg-black/60 z-40 lg:hidden backdrop-blur-sm transition-opacity"
            onClick={() => setSidebarOpen(false)}
          />
        )}

        {/* ── Sidebar ── */}
        <aside className={`
        fixed lg:sticky top-0 left-0 z-50 h-screen w-64
        bg-[#0B1F3A] border-r border-[#162B4D]
        text-white flex flex-col transition-transform duration-300 shadow-2xl
        ${sidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'}
      `}>
          {/* Brand */}
          <div className="px-6 py-5 border-b border-[#162B4D] flex justify-between items-center bg-[#071426]/50 shrink-0">
            <div>
              <div className="flex items-center gap-2.5 mb-0.5">
                <div className="w-8 h-8 rounded-lg bg-[#1557B0]/25 border border-[#1557B0]/50 flex items-center justify-center text-[#C79A3B] shrink-0">
                  <ShieldAlert className="w-4 h-4" />
                </div>
                <h2 className="text-base font-bold tracking-tight leading-none text-white">
                  {t('adminDashboard.superAdmin')}
                </h2>
              </div>
              <p className="text-[11px] text-[#C79A3B] font-semibold pl-10 tracking-wider uppercase">
                {t('adminDashboard.platform')}
              </p>
            </div>
            <button
              className="lg:hidden text-white/50 hover:text-white transition-colors p-1"
              onClick={() => setSidebarOpen(false)}
              aria-label="Close sidebar"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Nav */}
          <nav className="flex-1 min-h-0 py-3 px-3 space-y-0.5 overflow-y-auto admin-sidebar-scroll">
            {navItems.map((item) => {
              const isActive = (item.path === '/admin' || item.path === '/admin/hierarchy')
                ? location.pathname === item.path
                : location.pathname.startsWith(item.path);

              return (
                <Link
                  key={item.name}
                  to={item.path}
                  onClick={() => setSidebarOpen(false)}
                  className={`
                  flex items-center gap-3 px-3.5 py-2 rounded-xl text-xs font-semibold
                  transition-all duration-150 group
                  ${isActive
                      ? 'bg-[#1557B0] text-white shadow-sm font-bold border-l-4 border-[#C79A3B]'
                      : 'text-neutral-300 hover:bg-[#162B4D] hover:text-white'}
                `}
                >
                  <item.icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-white' : 'text-neutral-400 group-hover:text-white'}`} />
                  <span className="truncate">{item.name}</span>
                  {(item as any).badge !== undefined && (item as any).badge > 0 && (
                    <span className="ml-auto px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-blue-500 text-white shadow-xs">
                      {(item as any).badge}
                    </span>
                  )}
                  {isActive && !((item as any).badge > 0) && <ChevronRight className="w-3.5 h-3.5 ml-auto opacity-80" />}
                </Link>
              );
            })}
          </nav>

          {/* Logout */}
          <div className="p-3 border-t border-white/10 shrink-0">
            <button
              onClick={handleLogout}
              className="flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium
              text-red-400 hover:bg-red-500/10 hover:text-red-300 transition-all w-full"
            >
              <LogOut className="w-4 h-4 shrink-0" />
              {t('adminDashboard.logout')}
            </button>
          </div>
        </aside>

        {/* ── Main Content ── */}
        <div className="flex-1 flex flex-col min-w-0">
          {/* Top Header */}
          <header className="bg-white border-b border-gray-100 sticky top-0 z-30 shadow-xs">
            {/* Main Top Bar */}
            <div className="px-3.5 sm:px-6 lg:px-8 py-2.5 sm:py-3 flex items-center justify-between gap-2 sm:gap-4">

              {/* Left: Mobile Menu Toggle + Title */}
              <div className="flex items-center gap-2 sm:gap-3 min-w-0">
                <button
                  className="lg:hidden w-10 h-10 -ml-1 rounded-xl text-gray-600 hover:text-gray-900 hover:bg-gray-100 active:bg-gray-200 transition-colors shrink-0 flex items-center justify-center cursor-pointer"
                  onClick={() => setSidebarOpen(true)}
                  aria-label="Open navigation menu"
                >
                  <Menu className="w-5 h-5" />
                </button>
                <div className="flex flex-col justify-center min-w-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="w-2 h-2 rounded-full bg-emerald-500 shadow-[0_0_6px_rgba(16,185,129,0.6)] animate-pulse shrink-0" />
                    <h1 className="text-xs sm:text-sm font-bold text-gray-800 tracking-wider uppercase leading-tight truncate">
                      {t('adminDashboard.systemControl', 'SYSTEM CONTROL CENTER')}
                    </h1>
                  </div>
                  <span className="text-[11px] font-medium text-gray-500 pl-4 leading-none mt-0.5 truncate hidden sm:block">
                    Welcome back, <strong className="text-gray-800 font-semibold">Super Admin</strong> 👋
                  </span>
                </div>
              </div>

              {/* Right: Controls & Indicators */}
              <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
                {pauseOperations && (
                  <Link
                    to="/admin/settings?tab=system"
                    className="hidden md:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-bold bg-rose-50 text-rose-700 border border-rose-200 shadow-2xs hover:bg-rose-100 transition-colors animate-pulse shrink-0"
                    title="Operations Paused: Registrations and coupon operations are locked down"
                  >
                    <AlertTriangle className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                    <span>OPERATIONS PAUSED</span>
                  </Link>
                )}
                {/* Desktop Global Diamond Selector */}
                <div className="hidden md:block">
                  <GlobalDiamondSelector />
                </div>

                {/* Notification Bell */}
                <Link
                  to="/admin/notifications"
                  className="relative w-10 h-10 flex items-center justify-center text-gray-500 hover:text-gray-800 hover:bg-gray-100 active:bg-gray-200 rounded-xl transition-colors shrink-0 cursor-pointer"
                  aria-label="View notifications"
                >
                  <Bell className="w-5 h-5" />
                  {unreadCount > 0 && (
                    <span className="absolute top-1.5 right-1.5 bg-red-500 text-white
                    text-[10px] w-4.5 h-4.5 min-w-[18px] min-h-[18px] rounded-full
                    flex items-center justify-center font-bold leading-none shadow">
                      {unreadCount > 99 ? '99+' : unreadCount}
                    </span>
                  )}
                </Link>

                {/* Admin Profile */}
                <div className="flex items-center gap-2 pl-1.5 sm:pl-2 border-l border-gray-100 shrink-0">
                  <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-gray-800 to-gray-900
                  text-white flex items-center justify-center text-xs font-bold shadow-xs shrink-0 select-none">
                    SA
                  </div>
                  <div className="hidden lg:flex flex-col text-left">
                    <span className="text-xs font-bold text-gray-800 leading-tight">Super Admin</span>
                    <span className="text-[10px] text-gray-400 font-medium leading-none">Master Control</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Mobile Scope & Status Bar (Visible strictly on screens < md) */}
            <div className="md:hidden px-3.5 pb-2.5 pt-0.5 border-t border-gray-100/90 bg-[#FBFBFC] flex flex-col gap-1.5">
              <div className="flex items-center gap-2 w-full min-w-0">
                <div className="flex-1 min-w-0">
                  <GlobalDiamondSelector />
                </div>
              </div>

              {/* Mobile Status Badges when active */}
              {pauseOperations && (
                <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                  <Link
                    to="/admin/settings?tab=system"
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200 shadow-2xs hover:bg-rose-100 transition-colors animate-pulse"
                    title="Operations Paused: Registrations and coupon operations are locked down"
                  >
                    <AlertTriangle className="w-3 h-3 text-rose-600 shrink-0" />
                    <span>OPERATIONS PAUSED</span>
                  </Link>
                </div>
              )}
            </div>
          </header>

          {/* Page Content Routes Switching Matrix */}
          <main className="flex-1 p-4 sm:p-6 lg:p-8 overflow-y-auto">
            <Routes>
              <Route path="/" element={<AdminOverview />} />
              <Route path="/hierarchy" element={<Navigate to="/admin" replace />} />
              <Route path="/hierarchy/diamond" element={<Navigate to="/admin/hierarchy/zsms" replace />} />
              <Route path="/hierarchy/zsms" element={<ZsmListPage />} />
              <Route path="/hierarchy/zsms/:id" element={<ZsmDetailPage />} />
              <Route path="/hierarchy/platinum" element={<Navigate to="/admin/hierarchy/rsms" replace />} />
              <Route path="/hierarchy/rsms" element={<RsmListPage />} />
              <Route path="/hierarchy/rsms/:id" element={<RsmDetailPage />} />
              <Route path="/hierarchy/gold" element={<Navigate to="/admin/hierarchy/asms" replace />} />
              <Route path="/hierarchy/asms" element={<AsmListPage />} />
              <Route path="/hierarchy/asms/:id" element={<AsmDetailPage />} />
              <Route path="/hierarchy/silver" element={<Navigate to="/admin/hierarchy/bsms" replace />} />
              <Route path="/hierarchy/bsms" element={<BsmListPage />} />
              <Route path="/hierarchy/bsms/:id" element={<BsmDetailPage />} />
              <Route path="/hierarchy/tree" element={<HierarchyTreePage />} />
              <Route path="/hierarchy/shop-assignment" element={<Navigate to="/admin/retailers" replace />} />
              <Route path="/hierarchy/reports" element={<HierarchyReportsPage />} />
              <Route path="/reports/*" element={<Navigate to="/admin/hierarchy/reports" replace />} />
              <Route path="/reports" element={<Navigate to="/admin/hierarchy/reports" replace />} />
              <Route path="/retailer-registration-report" element={<AdminBsmRetailerRegistrationReport />} />
              <Route path="/event-packages" element={<AdminEventPackages />} />
              <Route path="/retailers/*" element={<AdminRetailers />} />
              <Route path="/draws" element={<AdminDrawsDashboard />} />
              <Route path="/preassigned-prizes" element={<AdminPreassignedPrizesPage />} />
              <Route path="/draw-revert" element={<AdminDrawRevertPage />} />
              <Route path="/draws/spin/:prizeId" element={legacyDrawEnabled ? <AdminSpinWheel /> : <Navigate to="/admin/draws" replace />} />
              <Route path="/draws/batch/:prizeId" element={legacyDrawEnabled ? <AdminBatchDraw /> : <Navigate to="/admin/draws" replace />} />
              <Route path="/live-screen" element={<Navigate to="/admin/live-screen" replace />} />
              <Route path="/coupons/*" element={<AdminCoupons />} />
              <Route path="/customers" element={<AdminCustomers />} />
              <Route path="/resellers" element={RESELLER_FEATURE_ENABLED ? <AdminResellers /> : <Navigate to="/admin" replace />} />
              <Route path="/reseller-payments" element={RESELLER_FEATURE_ENABLED ? <AdminResellerPayments /> : <Navigate to="/admin" replace />} />
              <Route path="/commissions" element={RESELLER_FEATURE_ENABLED ? <AdminCommissions /> : <Navigate to="/admin" replace />} />
              <Route path="/commission-generation" element={RESELLER_FEATURE_ENABLED ? <AdminCommissionGeneration /> : <Navigate to="/admin" replace />} />
              <Route path="/notifications" element={<AdminNotifications />} />
              <Route path="/inquiries" element={<AdminInquiries />} />
              <Route path="/languages" element={<AdminLanguages />} />
              <Route path="/settings" element={<AdminSettings />} />
              <Route path="/prizes" element={<AdminPrizes />} />
              <Route path="/winners" element={<AdminWinners />} />
              <Route path="/winners/:prizeId" element={<PrizeWinners />} />
              <Route path="/invoices" element={<AdminInvoices />} />
              <Route path="/coupon-allocation" element={<AdminCouponAllocation />} />
              <Route path="/gallery" element={<AdminGallery />} />
              <Route path="*" element={
                <div className="bg-white p-16 text-center rounded-2xl border border-gray-100 shadow-sm">
                  <div className="w-16 h-16 rounded-2xl bg-gray-50 border border-gray-100
                  flex items-center justify-center mx-auto mb-5">
                    <Settings className="w-8 h-8 text-gray-300" />
                  </div>
                  <h3 className="text-xl font-bold text-gray-800 mb-2">
                    {t('adminDashboard.moduleUnderDev')}
                  </h3>
                  <p className="text-sm text-gray-400">{t('adminDashboard.moduleUnderDevDesc')}</p>
                </div>
              } />
            </Routes>
          </main>
        </div>
      </div>
    </DiamondScopeProvider>
  );
}

/* ─────────────────────────────────────────
    Shared UI Primitives
───────────────────────────────────────── */
function PageHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="mb-6">
      <h2 className="text-xl font-bold text-gray-900">{title}</h2>
      {subtitle && <p className="text-sm text-gray-500 mt-1">{subtitle}</p>}
    </div>
  );
}

function Card({ children, className = '', ...props }: { children: React.ReactNode; className?: string;[key: string]: any }) {
  return (
    <div className={`bg-white rounded-2xl border border-gray-100 shadow-sm ${className}`} {...props}>
      {children}
    </div>
  );
}

function StatusBadge({ label, variant }: { label: string; variant: 'success' | 'warning' | 'danger' | 'neutral' }) {
  const styles = {
    success: 'bg-emerald-50 text-emerald-700 border border-emerald-100',
    warning: 'bg-amber-50 text-amber-700 border border-amber-100',
    danger: 'bg-red-50 text-red-600 border border-red-100',
    neutral: 'bg-gray-100 text-gray-600 border border-gray-200',
  };
  return (
    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold ${styles[variant]}`}>
      {label}
    </span>
  );
}

/* ─────────────────────────────────────────
    AdminRetailers Section (Modularized to ./AdminRetailers.tsx)
───────────────────────────────────────── */

/* ─────────────────────────────────────────
    AdminCoupons Component View (Inventory Dashboard)
───────────────────────────────────────── */
function AdminCoupons() {
  return <AdminCouponInventoryPage />;
}




/* ─────────────────────────────────────────
    AdminWinners Tab (Official Event Listing)
───────────────────────────────────────── */
function AdminWinners() {
  return <AdminWinnersListing />;
}

/* ─────────────────────────────────────────
    AdminCustomers Panel
───────────────────────────────────────── */
export function AdminCustomers() {
  const { t } = useTranslation();
  const { selectedDiamond, selectedDiamondId, isAllDiamonds, selectedDiamondUser, scopeHeader } = useAdminDiamondScope();
  const activeRequestRef = useRef(0);

  const [customers, setCustomers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [limit, setLimit] = useState<number>(25);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [exportingCustomers, setExportingCustomers] = useState<boolean>(false);

  const handleExportCustomersExcel = async () => {
    setExportingCustomers(true);
    try {
      const params = new URLSearchParams();
      if (debouncedSearch) params.set('search', debouncedSearch);
      if (!isAllDiamonds && selectedDiamond) {
        params.set('zsm_id', String(selectedDiamond));
      }

      const token = sessionStorage.getItem('admin_token') || localStorage.getItem('token') || localStorage.getItem('adminToken') || sessionStorage.getItem('admin') || '';
      const headers: Record<string, string> = { ...scopeHeader };
      if (token) {
        headers['Authorization'] = `Bearer ${token}`;
      }

      const res = await fetch(`/api/admin/customers?${params.toString()}`, { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}: Failed to fetch customers`);
      const data = await res.json();
      const exportList: any[] = Array.isArray(data) ? data : (data.customers || []);

      if (exportList.length === 0) {
        alert('No customers found to export with the current filters.');
        return;
      }

      const scopeName = !isAllDiamonds && selectedDiamondUser ? selectedDiamondUser.name : 'All';
      const filename = buildExportFilename('Customers', scopeName);

      const rows = exportList.map((c, idx) => [
        idx + 1,
        c.name || '—',
        c.mobile || '—',
        c.loan_number || '—',
        c.serial_no || c.coupon_id || '—',
        c.shop_name || '—',
        c.retailer_name || '—',
        c.retailer_mobile || '—',
        Number(c.purchase || 0),
        c.created_at ? formatISTDate(c.created_at) : '—'
      ]);

      const totalPurchase = exportList.reduce((acc, c) => acc + Number(c.purchase || 0), 0);
      const totalRow = [
        'TOTAL',
        `${exportList.length} Customers`,
        '',
        '',
        '',
        '',
        '',
        'Total Purchase:',
        totalPurchase,
        ''
      ];

      await exportToExcel({
        filename,
        sheetName: 'Customers',
        title: 'B.J. DHANLAKSHMI MAHAEVENTS — CUSTOMERS REPORT',
        subtitle: `Scope: ${scopeName} | Search: ${debouncedSearch || 'None'}`,
        columns: [
          { header: '#', width: 8, align: 'center' },
          { header: 'Customer Name', width: 22 },
          { header: 'Mobile Number', width: 16, align: 'center' },
          { header: 'Loan Number', width: 18, align: 'center' },
          { header: 'Coupon Code', width: 16, align: 'center' },
          { header: 'Shop Name', width: 24 },
          { header: 'Retailer Name', width: 20 },
          { header: 'Retailer Phone', width: 16, align: 'center' },
          { header: 'Purchase (₹)', width: 16, align: 'right', numFmt: '₹#,##0.00' },
          { header: 'Assigned Date', width: 18, align: 'center' }
        ],
        rows,
        totalRow
      });
    } catch (err: any) {
      console.error('Failed to export customers to Excel:', err);
      alert(err.message || 'Failed to export customers to Excel');
    } finally {
      setExportingCustomers(false);
    }
  };

  // Debounce search input by 300ms
  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(searchTerm.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(handler);
  }, [searchTerm]);

  // Reset page when diamond scope changes
  useEffect(() => {
    setPage(1);
  }, [selectedDiamond]);

  useEffect(() => {
    const requestId = ++activeRequestRef.current;
    setLoading(true);

    const params = new URLSearchParams();
    params.set('page', String(page));
    params.set('limit', String(limit));
    if (debouncedSearch) params.set('search', debouncedSearch);

    if (!isAllDiamonds && selectedDiamond) {
      params.set('zsm_id', String(selectedDiamond));
    }

    const token = sessionStorage.getItem('admin_token') || localStorage.getItem('token') || localStorage.getItem('adminToken') || sessionStorage.getItem('admin') || '';
    const headers: Record<string, string> = { ...scopeHeader };
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    fetch(`/api/admin/customers?${params.toString()}`, { headers })
      .then(res => {
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        return res.json();
      })
      .then(data => {
        if (requestId !== activeRequestRef.current) return;
        if (data && data.success && data.pagination) {
          setCustomers(data.customers || []);
          setTotalCount(data.pagination.total || 0);
          setTotalPages(data.pagination.totalPages || 1);
        } else if (Array.isArray(data)) {
          setCustomers(data);
          setTotalCount(data.length);
          setTotalPages(Math.ceil(data.length / limit) || 1);
        } else {
          setCustomers([]);
          setTotalCount(0);
          setTotalPages(1);
        }
      })
      .catch(err => {
        if (requestId === activeRequestRef.current) {
          console.error('Failed to fetch admin customers:', err);
          setCustomers([]);
          setTotalCount(0);
          setTotalPages(1);
        }
      })
      .finally(() => {
        if (requestId === activeRequestRef.current) {
          setLoading(false);
        }
      });
  }, [page, limit, debouncedSearch, selectedDiamond, isAllDiamonds, scopeHeader]);

  return (
    <Card className="overflow-hidden">
      <div className="px-6 py-5 border-b border-gray-100 flex justify-between items-center flex-wrap gap-4">
        <div>
          <h2 className="text-lg font-bold text-gray-900">{t('adminCustomers.title')}</h2>
          <p className="text-sm text-gray-400 mt-0.5">
            {t('adminCustomers.subtitle')}
            {!isAllDiamonds && selectedDiamondUser && (
              <span className="ml-2 inline-flex items-center text-xs font-semibold text-[#1557B0] bg-[#1557B0]/10 px-2.5 py-0.5 rounded-full">
                Diamond: {selectedDiamondUser.name} (#{selectedDiamondUser.id})
              </span>
            )}
          </p>
        </div>
        <div className="flex gap-4 items-center">
          <div className="relative">
            <Search className="w-4 h-4 text-gray-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder={t('adminCustomers.searchPlaceholder')}
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
              className="pl-9 pr-8 py-2 bg-gray-50 border border-gray-200 rounded-xl text-xs font-semibold w-full sm:w-64 focus:border-[#1557B0] focus:bg-white focus:ring-1 focus:ring-[#1557B0] outline-none transition-all"
            />
            {searchTerm && (
              <button
                onClick={() => { setSearchTerm(''); setPage(1); }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 p-0.5"
                title="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <span className="bg-[#1557B0]/10 text-[#1557B0] border border-[#1557B0]/20 text-xs font-bold px-3 py-1 rounded-full">
            {totalCount} {t('adminCustomers.total')}
          </span>
          <AdminExcelExportButton
            onClick={handleExportCustomersExcel}
            loading={exportingCustomers}
            disabled={totalCount === 0}
          />
        </div>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-gray-50/80 border-b border-gray-100 text-xs uppercase tracking-wider text-gray-500">
              <th className="px-5 py-3.5 font-semibold text-center w-12">{t('adminCustomers.tableSrNo')}</th>
              <th className="px-5 py-3.5 font-semibold">{t('adminCustomers.tableCustomerName')}</th>
              <th className="px-5 py-3.5 font-semibold">{t('adminCustomers.tableCustomerPhone')}</th>
              <th className="px-5 py-3.5 font-semibold">LOAN NUMBER</th>
              <th className="px-5 py-3.5 font-semibold">{t('adminCustomers.tableRetailerName')}</th>
              <th className="px-5 py-3.5 font-semibold">{t('adminCustomers.tableShopName')}</th>
              <th className="px-5 py-3.5 font-semibold">{t('adminCustomers.tableRetailerPhone')}</th>
              <th className="px-5 py-3.5 text-right font-semibold">{t('adminCustomers.tablePurchaseAmount')}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-50 font-medium text-slate-600 bg-white">
            {loading ? (
              <tr>
                <td colSpan={8} className="p-12 text-center">
                  <div className="flex flex-col items-center justify-center space-y-2">
                    <div className="w-7 h-7 border-2 border-[#1557B0] border-t-transparent rounded-full animate-spin" />
                    <p className="text-xs text-gray-400 font-medium">Loading customers...</p>
                  </div>
                </td>
              </tr>
            ) : customers.length > 0 ? (
              customers.map((customer, i) => (
                <tr key={customer.cc_id || i} className="hover:bg-gray-50/50 transition-colors text-sm">
                  <td className="px-5 py-3.5 text-center text-gray-500 font-semibold">{(page - 1) * limit + i + 1}</td>
                  <td className="px-5 py-3.5 font-bold text-gray-900 text-xs">{customer.name}</td>
                  <td className="px-5 py-3.5 text-gray-400 font-mono">{customer.mobile}</td>
                  <td className="px-5 py-3.5 font-mono text-xs font-semibold text-[#1557B0]">{customer.loan_number || '—'}</td>
                  <td className="px-5 py-3.5 text-gray-600 font-medium">{customer.retailer_name}</td>
                  <td className="px-5 py-3.5 text-gray-900 font-bold">{customer.shop_name}</td>
                  <td className="px-5 py-3.5 text-gray-400 font-mono">{customer.retailer_mobile}</td>
                  <td className="px-5 py-3.5 font-black text-gray-900 text-right">₹{Number(customer.purchase || 0).toLocaleString('en-IN')}</td>
                </tr>
              ))
            ) : (
              <tr>
                <td colSpan={8} className="p-12 text-center text-gray-400">No customers found.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination Footer */}
      <div className="px-6 py-4 bg-gray-50/70 border-t border-gray-100 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-gray-600">
        <div className="flex items-center gap-3">
          <span>
            Showing <strong className="text-gray-900 font-semibold">{totalCount === 0 ? 0 : (page - 1) * limit + 1}</strong> to{' '}
            <strong className="text-gray-900 font-semibold">{Math.min(page * limit, totalCount)}</strong> of{' '}
            <strong className="text-gray-900 font-semibold">{totalCount}</strong> customers
          </span>
          <div className="flex items-center gap-1.5 ml-2 border-l border-gray-300 pl-3">
            <span className="text-gray-500 font-medium">Per page:</span>
            <select
              value={limit}
              onChange={(e) => {
                setLimit(Number(e.target.value));
                setPage(1);
              }}
              className="h-8 px-2 bg-white border border-gray-200 rounded-lg text-xs font-semibold text-gray-700 focus:outline-none focus:ring-1 focus:ring-[#1557B0] cursor-pointer"
            >
              <option value={25}>25</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page <= 1 || loading}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-gray-200 bg-white font-semibold text-gray-700 hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>Previous</span>
          </button>
          <span className="px-2 py-1 font-medium text-gray-700">
            Page <strong className="font-semibold text-gray-900">{page}</strong> of <strong className="font-semibold text-gray-900">{totalPages}</strong>
          </span>
          <button
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            disabled={page >= totalPages || loading}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-gray-200 bg-white font-semibold text-gray-700 hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            <span>Next</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </Card>
  );
}

/* ─────────────────────────────────────────
    AdminCouponAllocation Form Interface
───────────────────────────────────────── */
function AdminCouponAllocation() {
  const { t } = useTranslation();
  const [retailers, setRetailers] = useState<any[]>([]);
  const [retailer, setRetailer] = useState("");
  const [couponType, setCouponType] = useState("limited");
  const [couponLimit, setCouponLimit] = useState<number | "">("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    fetch("/api/retailers").then(res => res.json()).then(data => setRetailers(Array.isArray(data) ? data : [])).catch(console.error);
  }, []);

  const handleAllocate = async () => {
    if (!retailer) { alert(t('adminCouponAllocationView.alertRetailer')); return; }
    if (couponType === "limited" && (couponLimit === "" || Number(couponLimit) < 1)) {
      alert("Please enter a valid coupon limit");
      return;
    }
    setLoading(true);
    try {
      const token = sessionStorage.getItem('admin_token') || localStorage.getItem('admin_token') || localStorage.getItem('token') || '';
      const res = await fetch("/api/admin/coupon-allocation", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        body: JSON.stringify({
          retailer_id: retailer,
          coupon_type: couponType,
          coupon_limit: couponType === "limited" ? couponLimit : null,
        })
      });
      const data = await res.json();
      if (!res.ok) { alert(data.error || "Failed"); return; }
      alert(t('adminCouponAllocationView.successMsg'));
      setRetailer(""); setCouponType("limited"); setCouponLimit("");
    } catch (err) { alert("Something went wrong"); } finally { setLoading(false); }
  };

  return (
    <div className="max-w-xl mx-auto">
      <Card className="p-6">
        <PageHeader title={t('adminCouponAllocationView.title')} subtitle={t('adminCouponAllocationView.subtitle')} />

        <div className="space-y-5">
          <div>
            <label className="block text-xs font-semibold text-gray-600 uppercase tracking-wider mb-2">
              {t('adminCouponAllocationView.selectRetailer')}
            </label>
            <SearchableSelect
              value={retailer}
              onChange={(val) => setRetailer(val)}
              className="bg-white"
              placeholder={t('adminCouponAllocationView.selectRetailer')}
              options={retailers.map((r) => ({ value: String(r.id), label: r.shop_name }))}
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-600 uppercase tracking-wider mb-2">
              {t('adminCouponAllocationView.couponType')}
            </label>
            <div className="grid grid-cols-2 gap-3">
              {['limited', 'unlimited'].map(type => (
                <button
                  key={type}
                  type="button"
                  onClick={() => setCouponType(type)}
                  className={`py-2.5 px-4 rounded-xl text-sm font-bold border transition-all ${couponType === type
                    ? 'bg-[#1557B0] border-[#1557B0] text-white shadow-md shadow-blue-100'
                    : 'bg-white border-gray-200 text-gray-600 hover:border-[#1557B0]'
                    }`}
                >
                  {type === 'limited' ? t('adminCouponAllocationView.limited') : t('adminCouponAllocationView.unlimited')}
                </button>
              ))}
            </div>
          </div>

          {couponType === "limited" && (
            <div>
              <label className="block text-xs font-semibold text-gray-600 uppercase tracking-wider mb-2">
                {t('adminCouponAllocationView.couponLimit')}
              </label>
              <input
                type="number" min="1" value={couponLimit}
                onChange={(e) => setCouponLimit(e.target.value === "" ? "" : Number(e.target.value))}
                className="w-full px-4 py-2.5 border border-gray-200 bg-gray-50 rounded-xl
                  text-sm outline-none focus:border-[#1557B0] focus:ring-2 focus:ring-[#1557B0]/20"
              />
            </div>
          )}

          <div className="bg-gray-50 border border-gray-100 rounded-2xl p-4">
            <h3 className="text-xs font-bold text-gray-500 uppercase tracking-wider mb-3">
              {t('adminCouponAllocationView.summaryTitle')}
            </h3>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-gray-500">{t('adminCouponAllocationView.summaryType')}</span>
                <span className="font-bold text-gray-900 capitalize">{couponType}</span>
              </div>
              {couponType === "limited" && (
                <div className="flex justify-between">
                  <span className="text-gray-500">{t('adminCouponAllocationView.summaryAllowed')}</span>
                  <span className="font-bold text-gray-900">{couponLimit}</span>
                </div>
              )}
            </div>
          </div>

          <button
            onClick={handleAllocate}
            disabled={!retailer || loading}
            className="w-full bg-[#1557B0] hover:bg-[#1557B0]/90 disabled:opacity-50 disabled:cursor-not-allowed
              text-white py-3.5 rounded-xl font-bold text-sm transition-colors shadow-md shadow-blue-100"
          >
            {loading ? t('adminCouponAllocationView.saving') : t('adminCouponAllocationView.allocateBtn')}
          </button>
        </div>
      </Card>
    </div>
  );
}

/* ─────────────────────────────────────────
    AdminGallery Component Layout
───────────────────────────────────────── */
function AdminGallery() {
  const { t } = useTranslation();
  const [gallery, setGallery] = useState<any[]>([]);
  const [title, setTitle] = useState("");
  const [mediaType, setMediaType] = useState("image");
  const [file, setFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const fileInputRef = React.useRef<HTMLInputElement>(null);

  const loadGallery = () => {
    fetch("/api/gallery")
      .then(res => res.json())
      .then(data => setGallery(data || []))
      .catch(console.error);
  };

  useEffect(() => { loadGallery(); }, []);

  // --- ADDED THIS FUNCTION BACK ---
  const handleAdd = async () => {
    if (!file) {
      alert(t('adminGalleryView.alertFile'));
      return;
    }

    setIsUploading(true);
    try {
      const formData = new FormData();
      formData.append("file", file);

      // 1. Upload the file: DO NOT set headers here!
      const uploadRes = await fetch("/api/upload", {
        method: "POST",
        body: formData
      });

      if (!uploadRes.ok) throw new Error("File upload failed");

      const uploadData = await uploadRes.json();
      const admin_id = sessionStorage.getItem("admin_id");

      // 2. Save metadata to database
      const res = await fetch("/api/gallery", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          admin_id,
          title,
          media_url: uploadData.url,
          media_type: mediaType
        })
      });

      if (res.ok) {
        loadGallery();
        setTitle("");
        setFile(null); // Clear the file input state
        if (fileInputRef.current) {
          fileInputRef.current.value = ""; // Clear the physical input
        }
        alert(t('adminGalleryView.addBtn') + " Success");
      } else {
        alert("Failed to save gallery item.");
      }
    } catch (err) {
      console.error(err);
      alert("Error adding gallery item");
    } finally {
      setIsUploading(false);
    }
  };

  // --- ADDED THIS FUNCTION BACK ---
  const handleDelete = async (id: number) => {
    const admin_id = sessionStorage.getItem("admin_id");
    await fetch(`/api/gallery/${id}`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ admin_id })
    });
    loadGallery();
  };

  return (
    <div className="space-y-5">
      <PageHeader title={t('adminGallery.title')} />

      <Card className="p-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
          <div className="space-y-1.5 md:col-span-2">
            <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">{t('adminGallery.titlePlaceholder')}</label>
            <input type="text" placeholder={t('adminGallery.titlePlaceholder')} value={title} onChange={(e) => setTitle(e.target.value)} className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-xl text-xs font-semibold outline-none focus:border-[#1557B0]" />
          </div>
          <div className="space-y-1.5">
            <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">{t('adminGallery.classification')}</label>
            <select value={mediaType} onChange={(e) => setMediaType(e.target.value)} className="w-full px-3 py-2 bg-gray-50 border border-gray-200 rounded-xl text-xs font-semibold outline-none cursor-pointer">
              <option value="image">{t('adminGallery.image')}</option>
              <option value="video">{t('adminGallery.video')}</option>
            </select>
          </div>
          <button
            onClick={handleAdd}
            disabled={isUploading}
            className={`w-full text-white py-2 rounded-xl text-xs font-bold shadow-xs h-9 transition-colors ${isUploading ? 'bg-gray-400 cursor-not-allowed' : 'bg-[#1557B0] hover:bg-[#1557B0]/90'}`}
          >
            {isUploading ? "Uploading..." : t('adminGallery.btnAdd')}
          </button>
          <div className="md:col-span-4 mt-1">
            <input type="file" ref={fileInputRef} accept="image/*,video/mp4,video/webm,video/ogg,video/quicktime" className="text-xs text-gray-400 file:mr-3 file:py-1.5 file:px-3 file:rounded-xl file:border-0 file:text-[11px] file:font-bold file:bg-gray-100 file:text-gray-700" onChange={(e) => setFile(e.target.files?.[0] || null)} />
          </div>
        </div>
      </Card>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
        {gallery.map((item) => (
          <div key={item.id} className="bg-white border border-gray-100 rounded-2xl overflow-hidden shadow-sm group">
            <div className="relative aspect-video w-full bg-slate-950 flex items-center justify-center border-b">
              {item.media_type === "image" ? <img src={item.media_url} alt="" className="w-full h-full object-cover" /> : <video controls playsInline className="w-full h-full object-cover"><source src={item.media_url} />Your browser does not support the video tag.</video>}
            </div>
            <div className="p-3.5 flex items-center justify-between gap-4">
              <span className="font-bold text-gray-800 text-xs truncate">{item.title}</span>
              <button onClick={() => handleDelete(item.id)} className="px-3 py-1.5 bg-red-50 text-red-600 hover:bg-red-100 font-bold text-[10px] uppercase tracking-wider rounded-lg transition-colors flex items-center gap-1">
                {t('adminGallery.btnDelete')}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
/* Fallback stub layouts */
function AdminLanguages() {
  const { t, i18n } = useTranslation();

  const languages = [
    { code: 'en', name: 'English' },
    { code: 'hi', name: 'हिंदी (Hindi)' },
    { code: 'mr', name: 'मराठी (Marathi)' }
  ];

  return (
    <div className="space-y-6">
      <Card className="overflow-hidden">
        <div className="px-6 py-5 border-b border-gray-100">
          <h2 className="text-lg font-bold text-gray-900">{t('adminLanguages.title', 'Language Settings')}</h2>
          <p className="text-sm text-gray-400 mt-0.5">{t('adminLanguages.subtitle', 'Select the default language for the admin dashboard.')}</p>
        </div>
        <div className="p-6">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {languages.map((lang) => (
              <button
                key={lang.code}
                onClick={() => i18n.changeLanguage(lang.code)}
                className={`p-4 rounded-xl border-2 transition-all text-left ${i18n.language === lang.code
                  ? 'border-[#1557B0] bg-[#1557B0]/5'
                  : 'border-gray-200 hover:border-[#1557B0]/40 bg-white'
                  }`}
              >
                <div className="font-bold text-gray-900">{lang.name}</div>
                <div className="text-xs text-gray-500 mt-1 uppercase tracking-wider">{lang.code}</div>
              </button>
            ))}
          </div>
        </div>
      </Card>
    </div>
  );
}

function AdminSettings() {
  const { t } = useTranslation();
  const location = useLocation();
  const [activeTab, setActiveTab] = useState<'profile' | 'payment' | 'system'>(() => {
    if (location.search.includes('tab=system')) return 'system';
    if (location.search.includes('tab=payment')) return 'payment';
    return 'profile';
  });

  const [admin, setAdmin] = useState<any>(null);
  const [formData, setFormData] = useState({ name: '', mobile: '', pin: '', password: '' });
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    const adminData = sessionStorage.getItem('admin');
    if (adminData) {
      const parsed = JSON.parse(adminData);
      setAdmin(parsed);
      setFormData({ name: parsed.name || '', mobile: parsed.mobile || '', pin: '', password: '' });
    }
  }, []);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const { name, value } = e.target;
    setFormData({ ...formData, [name]: name === 'mobile' ? sanitizeMobileInput(value) : value });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!admin) return;

    if (!isValidIndianMobile(formData.mobile)) {
      alert("Enter a valid 10-digit mobile number starting with 6, 7, 8, or 9.");
      return;
    }

    setLoading(true);

    try {
      const adminToken = sessionStorage.getItem('admin_token') || localStorage.getItem('token') || localStorage.getItem('adminToken') || '';
      const response = await fetch('/api/admin/profile', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...(adminToken ? { 'Authorization': `Bearer ${adminToken}` } : {})
        },
        body: JSON.stringify({
          id: admin.id,
          name: formData.name,
          mobile: formData.mobile,
          ...(formData.pin && { pin: formData.pin }),
          ...(formData.password && { password: formData.password })
        })
      });

      const data = await response.json();
      if (data.success) {
        alert("Profile Settings Updated Successfully!");

        // Update session storage
        const updatedAdmin = { ...admin, name: formData.name, mobile: formData.mobile };
        sessionStorage.setItem('admin', JSON.stringify(updatedAdmin));
        setAdmin(updatedAdmin);

        // Clear sensitive fields
        setFormData(prev => ({ ...prev, pin: '', password: '' }));
      } else {
        alert(data.message || "Failed to update settings");
      }
    } catch (err) {
      console.error(err);
      alert("Error saving settings");
    } finally {
      setLoading(false);
    }
  };

  if (!admin) return <div className="p-8 text-center text-gray-500">Loading...</div>;

  return (
    <div className="space-y-6">
      {/* Settings Tab Navigation Bar */}
      <div className="flex items-center gap-2 border-b border-gray-200 pb-3">
        <button
          type="button"
          onClick={() => setActiveTab('profile')}
          className={`px-4 py-2.5 rounded-xl text-xs font-semibold transition-all cursor-pointer inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 ${activeTab === 'profile'
            ? 'bg-[#0B1F3A] text-white shadow-xs'
            : 'bg-white text-gray-600 hover:bg-gray-100 border border-gray-200'
            }`}
        >
          <UserCheck className="w-4 h-4 shrink-0" />
          <span>Profile Settings</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('payment')}
          className={`px-4 py-2.5 rounded-xl text-xs font-semibold transition-all cursor-pointer inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 ${activeTab === 'payment'
            ? 'bg-[#0B1F3A] text-white shadow-xs'
            : 'bg-white text-gray-600 hover:bg-gray-100 border border-gray-200'
            }`}
        >
          <CreditCard className="w-4 h-4 text-[#C79A3B] shrink-0" />
          <span>Payment Settings</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('system')}
          className={`px-4 py-2.5 rounded-xl text-xs font-semibold transition-all cursor-pointer inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 ${activeTab === 'system'
            ? 'bg-[#0B1F3A] text-white shadow-xs'
            : 'bg-white text-gray-600 hover:bg-gray-100 border border-gray-200'
            }`}
        >
          <Sliders className="w-4 h-4 text-[#C79A3B] shrink-0" />
          <span>System Settings</span>
        </button>
      </div>

      {activeTab === 'system' ? (
        <SystemSettingsTab />
      ) : activeTab === 'payment' ? (
        <PaymentSettingsTab />
      ) : (
        <Card className="overflow-hidden">
          <div className="px-6 py-5 border-b border-gray-100">
            <h2 className="text-lg font-bold text-gray-900">{t('adminSettings.title')}</h2>
            <p className="text-sm text-gray-400 mt-0.5">{t('adminSettings.subtitle')}</p>
          </div>

          <div className="p-6">
            <form onSubmit={handleSubmit} className="space-y-6 max-w-2xl">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                <div className="space-y-1.5">
                  <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">{t('adminSettings.adminName')}</label>
                  <input
                    type="text"
                    name="name"
                    value={formData.name}
                    onChange={handleChange}
                    required
                    className="w-full px-4 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-sm font-semibold outline-none focus:border-orange-400 focus:ring-1 focus:ring-orange-400 transition-colors"
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">{t('adminSettings.mobileNumber')}</label>
                    <span className="flex items-center gap-1 text-[10px] font-semibold text-gray-500 bg-gray-100 px-1.5 py-0.5 rounded border border-gray-200">
                      <Lock className="w-3 h-3 text-gray-500" />
                      Read-Only
                    </span>
                  </div>
                  <div className="w-full px-4 py-2.5 bg-gray-100/90 border border-gray-200 rounded-xl text-sm font-semibold font-mono text-gray-700 flex items-center justify-between cursor-not-allowed select-none">
                    <span>{formData.mobile || admin.mobile || '—'}</span>
                    <Lock className="w-4 h-4 text-gray-400" />
                  </div>
                  <p className="text-[11px] text-gray-500">Permanent administrator login identifier.</p>
                </div>

                <div className="space-y-1.5">
                  <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">{t('adminSettings.newPin')}</label>
                  <input
                    type="text"
                    name="pin"
                    value={formData.pin}
                    onChange={handleChange}
                    placeholder={t('adminSettings.newPinPlaceholder')}
                    className="w-full px-4 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-sm font-semibold outline-none focus:border-orange-400 focus:ring-1 focus:ring-orange-400 transition-colors tracking-widest"
                  />
                </div>

                <div className="space-y-1.5">
                  <label className="text-[10px] font-bold text-gray-400 uppercase tracking-wider">{t('adminSettings.newPassword')}</label>
                  <input
                    type="password"
                    name="password"
                    value={formData.password}
                    onChange={handleChange}
                    placeholder={t('adminSettings.newPasswordPlaceholder')}
                    className="w-full px-4 py-2.5 bg-gray-50 border border-gray-200 rounded-xl text-sm font-semibold outline-none focus:border-[#1557B0] focus:ring-1 focus:ring-[#1557B0] transition-colors"
                  />
                </div>
              </div>

              <div className="pt-4 border-t border-gray-100 flex justify-end">
                <button
                  type="submit"
                  disabled={loading}
                  className="bg-[#1557B0] hover:bg-[#1557B0]/90 text-white px-8 py-2.5 rounded-xl font-bold text-sm shadow-md transition-colors disabled:opacity-50"
                >
                  {loading ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </Card>
      )}
    </div>
  );
}

function InvoiceTemplate({ invoice, buildAddressString }: { invoice: any, buildAddressString: (inv: any) => string }) {
  return (
    <div className="bg-white p-4 sm:p-6 mx-auto rounded-xl border border-black shadow-sm w-full max-w-3xl mb-6 relative shrink-0 print:shadow-none print:border-none print:p-0 text-black leading-relaxed">
      {/* Top Header Row */}
      <div className="flex flex-row justify-between items-start border-b-2 border-black pb-4 mb-4 gap-2">
        <div className="flex items-start justify-start w-[20%] sm:w-1/4">
          <div className="flex flex-col items-center text-center">
            <img src="/logo2.png" alt="Dhanlakshmi Mahaevents Logo" className="w-12 sm:w-20 h-auto object-contain" />
          </div>
        </div>
        <div className="text-center w-[60%] sm:w-1/2 px-1">
          <h2 className="text-xs sm:text-xl font-bold text-red-600 tracking-wide uppercase leading-tight mb-1">Dhanlakshmi Mahaevents</h2>
          <p className="text-[8px] sm:text-[10px] font-bold text-gray-800 leading-tight">Akluj ta.malshiras districts Solapur</p>
          <p className="text-[8px] sm:text-[10px] font-bold text-gray-800 leading-tight">GSTIN : 27CCWPB4315H1ZI</p>
          <p className="text-[8px] sm:text-[10px] font-bold text-gray-800 leading-tight break-all">E-MAIL : dhanlkshmimahaevents@gmail.com</p>
          <p className="text-[8px] sm:text-[10px] font-bold text-gray-800 leading-tight">Mo no : 9604025645</p>
        </div>
        <div className="w-[20%] sm:w-1/4 flex justify-end">
          <div className="border border-black px-1 sm:px-4 py-1 sm:py-2 text-center font-bold text-[8px] sm:text-md uppercase tracking-wider">
            Tax Invoice
          </div>
        </div>
      </div>

      {/* Client & Invoice Info Section */}
      <div className="grid grid-cols-12 border-2 border-black mb-4 text-[8px] sm:text-xs">
        <div className="col-span-8 min-w-0 border-r border-black p-2 sm:p-3 space-y-1">
          <div className="break-words"><span className="font-bold text-gray-800">Client Name :-</span> <span className="font-semibold">{invoice.owner_name || invoice.retailer} ({invoice.retailer})</span></div>
          <div className="break-words"><span className="font-bold text-gray-800">Address :</span> <span className="text-gray-700">{buildAddressString(invoice)}</span></div>
          <div className="break-words"><span className="font-bold text-gray-800">GSTIN No :</span> <span className="font-semibold">{invoice.retailer_gst || invoice.gst_number || 'N/A'}</span></div>
        </div>
        <div className="col-span-4 min-w-0 p-2 sm:p-3 space-y-1">
          <div><span className="font-bold text-gray-800 break-all">Invoice No :</span> <span className="font-semibold break-all">{invoice.invoice_no}</span></div>
          <div><span className="font-bold text-gray-800 break-all">Invoice Date :</span> <span className="font-semibold">{formatISTDate(invoice.date)}</span></div>
          <div><span className="font-bold text-gray-800 break-all">Payment Mode :</span> <span className="font-semibold">{String(invoice.payment_method || invoice.payment_mode).toUpperCase() === 'RAZORPAY' ? 'Online Payment' : String(invoice.payment_method || invoice.payment_mode).toUpperCase() === 'MANUAL' ? 'Manual Payment' : 'N/A'}</span></div>
        </div>
      </div>

      {/* Goods/Services Table */}
      <div className="overflow-x-auto w-full">
        <table className="w-full text-left border-2 border-black mb-4 text-[8px] sm:text-xs">
          <thead>
            <tr className="border-b border-black bg-gray-50 font-bold">
              <th className="border-r border-black p-1 sm:p-2 text-center w-8 sm:w-12">Sr No</th>
              <th className="border-r border-black p-1 sm:p-2">Description of Goods</th>
              <th className="border-r border-black p-1 sm:p-2 text-center w-12 sm:w-24">SAC Code</th>
              <th className="border-r border-black p-1 sm:p-2 text-center w-8 sm:w-16">Qty</th>
              <th className="border-r border-black p-1 sm:p-2 text-right w-16 sm:w-24">Rate</th>
              <th className="p-1 sm:p-2 text-right w-16 sm:w-28">Amount</th>
            </tr>
          </thead>
          <tbody>
            <tr className="h-20 sm:h-32 align-top">
              <td className="border-r border-black p-1 sm:p-2 text-center">1</td>
              <td className="border-r border-black p-1 sm:p-2 font-semibold text-gray-800">
                Event Management Marketing, Promotion, Advertising Charges
              </td>
              <td className="border-r border-black p-1 sm:p-2 text-center">998396</td>
              <td className="border-r border-black p-1 sm:p-2 text-center">1</td>
              <td className="border-r border-black p-1 sm:p-2 text-right">₹{parseFloat(invoice.amount).toFixed(2)}</td>
              <td className="p-1 sm:p-2 text-right">₹{parseFloat(invoice.amount).toFixed(2)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* GST and Calculation Totals Section */}
      <div className="grid grid-cols-1 sm:grid-cols-12 border-2 border-black mb-4 text-[8px] sm:text-xs">
        <div className="col-span-1 sm:col-span-7 border-b sm:border-b-0 sm:border-r border-black p-2 sm:p-3 flex flex-col justify-between">
          <div className="text-[8px] sm:text-[10px] text-gray-500 font-medium">
            GST Registered Event Management Agency
          </div>
          <div className="flex items-center gap-2 mt-2 sm:mt-4 opacity-30 select-none">
            <span className="font-serif font-black text-lg sm:text-2xl tracking-widest text-red-700">GST</span>
            <span className="text-[8px] sm:text-xs font-bold text-gray-600">APPROVED</span>
          </div>
        </div>
        <div className="col-span-1 sm:col-span-5">
          <div className="overflow-x-auto overflow-y-hidden">
            <table className="w-full border-collapse">
              <tbody>
                <tr className="border-b border-black">
                  <td className="border-r border-black p-1 sm:p-2 font-bold bg-gray-50 w-1/3">Taxable Amt</td>
                  <td className="p-1 sm:p-2 text-right font-semibold">₹{parseFloat(invoice.amount || 0).toFixed(2)}</td>
                </tr>
                <tr className="border-b border-black">
                  <td className="border-r border-black p-1 sm:p-2 font-bold bg-gray-50 w-1/3">CGST (9%)</td>
                  <td className="p-1 sm:p-2 text-right font-semibold">₹{(parseFloat(invoice.gst || 0) / 2).toFixed(2)}</td>
                </tr>
                <tr className="border-b border-black">
                  <td className="border-r border-black p-1 sm:p-2 font-bold bg-gray-50">SGST (9%)</td>
                  <td className="p-1 sm:p-2 text-right font-semibold">₹{(parseFloat(invoice.gst || 0) / 2).toFixed(2)}</td>
                </tr>
                <tr className="border-b border-black">
                  <td className="border-r border-black p-1 sm:p-2 font-bold bg-gray-50">Total GST</td>
                  <td className="p-1 sm:p-2 text-right font-semibold text-gray-900">₹{parseFloat(invoice.gst || 0).toFixed(2)}</td>
                </tr>
                <tr className="bg-gray-100 font-bold">
                  <td className="border-r border-black p-1 sm:p-2">Total Amt</td>
                  <td className="p-1 sm:p-2 text-right text-indigo-900 text-[10px] sm:text-sm">₹{parseFloat(invoice.grand_total || 0).toFixed(2)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Bank Details & Signatory Section */}
      <div className="grid grid-cols-1 sm:grid-cols-12 border-2 border-black text-[8px] sm:text-xs">
        <div className="col-span-1 sm:col-span-7 border-b sm:border-b-0 sm:border-r border-black p-2 sm:p-3">
          <h4 className="font-bold text-[8px] sm:text-xs uppercase mb-2 text-gray-800">Bank Details :-</h4>
          <div className="overflow-x-auto overflow-y-hidden">
            <table className="w-full border border-gray-400">
              <tbody>
                <tr className="border-b border-gray-400">
                  <td className="border-r border-gray-400 p-1 sm:p-1.5 font-bold bg-gray-50 w-1/3">Bank Name</td>
                  <td className="p-1 sm:p-1.5 font-semibold">Axis Bank</td>
                </tr>
                <tr className="border-b border-gray-400">
                  <td className="border-r border-gray-400 p-1 sm:p-1.5 font-bold bg-gray-50">Branch Name</td>
                  <td className="p-1 sm:p-1.5 font-semibold">Akluj</td>
                </tr>
                <tr className="border-b border-gray-400">
                  <td className="border-r border-gray-400 p-1 sm:p-1.5 font-bold bg-gray-50">Bank Account No</td>
                  <td className="p-1 sm:p-1.5 font-semibold font-mono tracking-wide">926020029028853</td>
                </tr>
                <tr>
                  <td className="border-r border-gray-400 p-1 sm:p-1.5 font-bold bg-gray-50">Bank IFSC Code</td>
                  <td className="p-1 sm:p-1.5 font-semibold font-mono">UTIB0001256</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
        <div className="col-span-1 sm:col-span-5 p-2 sm:p-3 flex flex-col justify-between text-right">
          <div className="text-[8px] sm:text-[10px] text-gray-500 font-medium">
            For Dhanlakshmi Mahaevents
          </div>
          <div className="mt-6 sm:mt-8">
            <div className="w-32 sm:w-40 ml-auto border-t border-black pb-1"></div>
            <span className="font-bold text-[8px] sm:text-xs text-gray-800 pr-2">Auth. Signatory</span>
          </div>
        </div>
      </div>
    </div>
  );
}

const formatINR = (val: any) => {
  const num = Number(val);
  return `₹${(isNaN(num) ? 0 : num).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

function AdminInvoices() {
  const { t } = useTranslation();
  const { selectedDiamond, isAllDiamonds, selectedDiamondUser, scopeHeader } = useAdminDiamondScope();
  const [invoices, setInvoices] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [selectedInvoice, setSelectedInvoice] = useState<any>(null);
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [searchTerm, setSearchTerm] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [paymentMode, setPaymentMode] = useState('ALL');
  const [page, setPage] = useState<number>(1);
  const [limit, setLimit] = useState<number>(25);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [totalPages, setTotalPages] = useState<number>(1);
  const [exportingInvoices, setExportingInvoices] = useState<boolean>(false);

  const handleExportInvoicesExcel = async () => {
    try {
      setExportingInvoices(true);
      const params = new URLSearchParams();
      if (!isAllDiamonds && selectedDiamond) {
        params.set('zsm_id', selectedDiamond);
      }
      if (debouncedSearch) params.set('search', debouncedSearch);
      if (startDate) params.set('startDate', startDate);
      if (endDate) params.set('endDate', endDate);
      if (paymentMode && paymentMode !== 'ALL') {
        params.set('payment_mode', paymentMode.toLowerCase());
      }

      const adminToken = sessionStorage.getItem('admin_token') || localStorage.getItem('token') || localStorage.getItem('adminToken') || '';
      const headersReq: Record<string, string> = { ...scopeHeader };
      if (adminToken) {
        headersReq['Authorization'] = `Bearer ${adminToken}`;
      }

      const res = await fetch(`/api/invoices?${params.toString()}`, { headers: headersReq });
      const data = await res.json();
      const exportRows = data.invoices || [];
      if (exportRows.length === 0) {
        alert('No invoices to export with current filters.');
        return;
      }

      const scopeName = !isAllDiamonds && selectedDiamondUser ? selectedDiamondUser.name : 'All';
      const filename = buildExportFilename('Invoices', scopeName);

      const rows = exportRows.map((invoice: any, idx: number) => [
        idx + 1,
        invoice.invoice_no || '—',
        invoice.date ? formatISTDate(invoice.date) : '—',
        invoice.retailer || '—',
        getRealCouponCount(invoice),
        parseFloat(invoice.amount || 0),
        parseFloat(invoice.gst || 0),
        parseFloat(invoice.grand_total || 0),
        formatPaymentMode(invoice.payment_method || invoice.payment_mode),
        'Paid'
      ]);

      const totalTaxable = exportRows.reduce((acc: number, inv: any) => acc + parseFloat(inv.amount || 0), 0);
      const totalGst = exportRows.reduce((acc: number, inv: any) => acc + parseFloat(inv.gst || 0), 0);
      const totalAmount = exportRows.reduce((acc: number, inv: any) => acc + parseFloat(inv.grand_total || 0), 0);

      const totalRow = [
        'TOTAL',
        `${exportRows.length} Invoices`,
        '',
        '',
        '',
        totalTaxable,
        totalGst,
        totalAmount,
        '',
        ''
      ];

      await exportToExcel({
        filename,
        sheetName: 'Invoices',
        title: 'B.J. DHANLAKSHMI MAHAEVENTS — INVOICES & PAYMENTS REPORT',
        subtitle: `Scope: ${scopeName} | Payment Mode: ${paymentMode} | Date Range: ${startDate || 'Start'} to ${endDate || 'Latest'}`,
        columns: [
          { header: '#', width: 8, align: 'center' },
          { header: 'Invoice Number', width: 22, align: 'center' },
          { header: 'Date', width: 16, align: 'center' },
          { header: 'Retailer / Shop', width: 26 },
          { header: 'Coupons Issued', width: 16, align: 'center' },
          { header: 'Taxable Amount (₹)', width: 18, align: 'right', numFmt: '₹#,##0.00' },
          { header: 'GST Amount (₹)', width: 16, align: 'right', numFmt: '₹#,##0.00' },
          { header: 'Total Amount (₹)', width: 18, align: 'right', numFmt: '₹#,##0.00' },
          { header: 'Payment Mode', width: 18, align: 'center' },
          { header: 'Status', width: 12, align: 'center' }
        ],
        rows,
        totalRow
      });
    } catch (e: any) {
      console.error("Failed to export invoices:", e);
      alert(e.message || "Failed to export invoices");
    } finally {
      setExportingInvoices(false);
    }
  };

  // Debounce search input by 300ms
  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(searchTerm.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(handler);
  }, [searchTerm]);

  // Reset page when diamond scope changes
  useEffect(() => {
    setPage(1);
  }, [selectedDiamond]);

  const fetchInvoices = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      params.set('page', String(page));
      params.set('limit', String(limit));
      if (!isAllDiamonds && selectedDiamond) {
        params.set('zsm_id', selectedDiamond);
      }
      if (debouncedSearch) params.set('search', debouncedSearch);
      if (startDate) params.set('startDate', startDate);
      if (endDate) params.set('endDate', endDate);
      if (paymentMode && paymentMode !== 'ALL') {
        params.set('payment_mode', paymentMode.toLowerCase());
      }

      const adminToken = sessionStorage.getItem('admin_token') || localStorage.getItem('token') || localStorage.getItem('adminToken') || '';
      const headers: Record<string, string> = { ...scopeHeader };
      if (adminToken) {
        headers['Authorization'] = `Bearer ${adminToken}`;
      }

      const res = await fetch(`/api/invoices?${params.toString()}`, { headers });
      const data = await res.json();
      if (data && data.success && data.pagination) {
        setInvoices(data.invoices || []);
        setTotalCount(data.pagination.total || 0);
        setTotalPages(data.pagination.totalPages || 1);
      } else if (data && data.invoices) {
        setInvoices(data.invoices);
        setTotalCount(data.invoices.length);
        setTotalPages(Math.ceil(data.invoices.length / limit) || 1);
      } else {
        setInvoices([]);
        setTotalCount(0);
        setTotalPages(1);
      }
    } catch (err) {
      console.error("Error fetching invoices:", err);
    } finally {
      setLoading(false);
    }
  }, [page, limit, debouncedSearch, startDate, endDate, paymentMode, isAllDiamonds, selectedDiamond, scopeHeader]);

  useEffect(() => {
    fetchInvoices();
  }, [fetchInvoices]);

  const [isDownloading, setIsDownloading] = useState(false);

  const handleDownloadInvoice = async (targetId: string | number, defaultFilename: string = 'Invoice') => {
    try {
      setIsDownloading(true);

      const adminToken = sessionStorage.getItem('admin_token') || localStorage.getItem('token') || localStorage.getItem('adminToken') || '';
      const headers: Record<string, string> = { ...scopeHeader };
      if (adminToken) {
        headers['Authorization'] = `Bearer ${adminToken}`;
      }

      let url = '';
      if (targetId === 'all-invoices-print-area' || targetId === 'filtered') {
        const params = new URLSearchParams();
        if (!isAllDiamonds && selectedDiamond) {
          params.set('zsm_id', selectedDiamond);
        }
        if (debouncedSearch) params.set('search', debouncedSearch);
        if (startDate) params.set('startDate', startDate);
        if (endDate) params.set('endDate', endDate);
        if (paymentMode && paymentMode !== 'ALL') {
          params.set('payment_mode', paymentMode.toLowerCase());
        }
        const qs = params.toString();
        url = `/api/admin/invoices/filtered/pdf${qs ? `?${qs}` : ''}`;
      } else {
        const id = (targetId === 'single-invoice-print-area' && selectedInvoice?.id) ? selectedInvoice.id : targetId;
        const qs = !isAllDiamonds && selectedDiamond ? `?zsm_id=${encodeURIComponent(selectedDiamond)}` : '';
        url = `/api/admin/invoices/${id}/pdf${qs}`;
      }

      const res = await fetch(url, { headers });

      if (!res.ok) {
        let errorMsg = `Download failed with status ${res.status}`;
        try {
          const contentType = res.headers.get('content-type') || '';
          if (contentType.includes('application/json')) {
            const errData = await res.json();
            errorMsg = errData.message || errData.error || errorMsg;
          } else {
            const errText = await res.text();
            if (errText) errorMsg = errText;
          }
        } catch (_) { }
        throw new Error(errorMsg);
      }

      const blob = await res.blob();
      if (!blob || blob.size === 0) {
        throw new Error("Received empty invoice file");
      }

      let filename = `${defaultFilename.replace(/[^a-zA-Z0-9_-]/g, '_')}.pdf`;
      const disposition = res.headers.get('content-disposition');
      if (disposition) {
        const match = disposition.match(/filename[^;=\n]*=((['"]).*?\2|[^;\n]*)/);
        if (match && match[1]) {
          filename = match[1].replace(/['"]/g, '').trim();
        }
      }

      const objectUrl = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.URL.revokeObjectURL(objectUrl);
    } catch (err: any) {
      console.error("Failed to download invoice PDF:", err);
      alert(err?.message || "Failed to download invoice PDF");
    } finally {
      setIsDownloading(false);
    }
  };

  const handlePrint = handleDownloadInvoice;

  const buildAddressString = (invoice: any) => {
    const parts = [
      invoice.address,
      invoice.taluka,
      invoice.city,
      invoice.district,
      invoice.state
    ].filter(Boolean);
    let str = parts.join(', ');
    if (invoice.retailer_pin) str += ` - ${invoice.retailer_pin}`;
    return str;
  };

  const formatPaymentMode = (method?: string | null) => {
    if (!method) return 'Unknown';
    const upper = String(method).toUpperCase();
    if (upper === 'RAZORPAY') return 'Online Payment';
    if (upper === 'MANUAL') return 'Manual Payment';
    return 'Unknown';
  };

  const filteredInvoices = invoices;

  return (
    <div className="space-y-6">
      <Card className="overflow-hidden">
        <div className="px-6 py-5 border-b border-gray-100 flex justify-between items-center">
          <div>
            <h2 className="text-lg font-bold text-gray-900">{t('adminInvoices.title')}</h2>
            <p className="text-sm text-gray-400 mt-0.5">{t('adminInvoices.subtitle')}</p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {!isAllDiamonds && selectedDiamondUser ? (
              <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#1557B0]/10 text-[#1557B0] border border-[#1557B0]/20 shadow-2xs shrink-0">
                <span>💎 Scope:</span>
                <strong>{selectedDiamondUser.name} (#{selectedDiamondUser.id})</strong>
              </div>
            ) : null}
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                type="text"
                placeholder={t('adminInvoices.searchPlaceholder')}
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-8 pr-7 py-1.5 border border-gray-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 text-xs text-gray-600 w-full sm:w-44"
              />
              {searchTerm && (
                <button
                  onClick={() => { setSearchTerm(''); setPage(1); }}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600 p-0.5"
                  title="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <input
              type="date"
              value={startDate}
              onChange={(e) => { setStartDate(e.target.value); setPage(1); }}
              onClick={(e) => (e.target as HTMLInputElement).showPicker()}
              className="px-3 py-1.5 border border-gray-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 text-xs text-gray-600 cursor-pointer"
              title={t('adminInvoices.startDate')}
            />
            <span className="text-gray-400 text-xs font-medium">to</span>
            <input
              type="date"
              value={endDate}
              onChange={(e) => { setEndDate(e.target.value); setPage(1); }}
              onClick={(e) => (e.target as HTMLInputElement).showPicker()}
              className="px-3 py-1.5 border border-gray-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 text-xs text-gray-600 cursor-pointer"
              title={t('adminInvoices.endDate')}
            />
            {(startDate || endDate) && (
              <button
                onClick={() => { setStartDate(''); setEndDate(''); setPage(1); }}
                className="text-xs text-gray-500 hover:text-red-600 font-semibold px-1 py-1 transition-colors"
                title="Clear date range"
              >
                Clear
              </button>
            )}
            <select
              value={paymentMode}
              onChange={(e) => { setPaymentMode(e.target.value); setPage(1); }}
              className="px-3 py-1.5 border border-gray-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500 text-xs font-semibold text-gray-700 cursor-pointer"
              title={t('adminInvoices.paymentMode', 'Payment Mode')}
            >
              <option value="ALL">{t('adminInvoices.allPaymentModes', 'All Payment Modes')}</option>
              <option value="RAZORPAY">{t('adminInvoices.onlinePayment', 'Online Payment')}</option>
              <option value="MANUAL">{t('adminInvoices.manualPayment', 'Manual Payment')}</option>
            </select>
            <span className="bg-indigo-50 text-indigo-600 border border-indigo-100 text-xs font-bold px-3 py-1.5 rounded-full">{totalCount} {t('adminInvoices.invoicesCount')}</span>
            <AdminExcelExportButton
              onClick={handleExportInvoicesExcel}
              loading={exportingInvoices}
              disabled={totalCount === 0}
            />
            <button
              onClick={() => handlePrint('all-invoices-print-area', 'Filtered_Invoices')}
              disabled={isDownloading}
              className="inline-flex items-center justify-center gap-2 bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white px-3 py-1.5 rounded-lg text-xs font-semibold shadow-xs transition-colors disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0 cursor-pointer"
            >
              {isDownloading ? (
                <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin shrink-0" />
              ) : (
                <Printer className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{isDownloading ? 'Downloading...' : t('adminInvoices.printPdf')}</span>
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-gray-50/80 border-b border-gray-200 text-xs uppercase tracking-wider text-gray-500 font-semibold">
                <th className="p-4 text-center w-12">{t('adminInvoices.tableSrNo')}</th>
                <th className="p-4">{t('adminInvoices.tableInvoiceId')}</th>
                <th className="p-4">{t('adminInvoices.tableDate')}</th>
                <th className="p-4">{t('adminInvoices.tableRetailer')}</th>
                <th className="p-4 text-center">{t('adminInvoices.tableCoupons')}</th>
                <th className="p-4 text-right">{t('adminInvoices.tableTaxableAmount', 'Taxable Amount')}</th>
                <th className="p-4 text-right">{t('adminInvoices.tableGstAmount', 'GST Amount')}</th>
                <th className="p-4 text-right">{t('adminInvoices.tableTotalAmount')}</th>
                <th className="p-4 text-center">{t('adminInvoices.tablePaymentMode', 'Payment Mode')}</th>
                <th className="p-4 text-center">{t('adminInvoices.tableStatus')}</th>
                <th className="p-4 text-center">{t('adminInvoices.tableActions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50 text-sm">
              {loading ? (
                <tr>
                  <td colSpan={11} className="p-12 text-center">
                    <div className="flex flex-col items-center justify-center space-y-2">
                      <div className="w-7 h-7 border-2 border-indigo-600 border-t-transparent rounded-full animate-spin" />
                      <p className="text-xs text-gray-400 font-medium">Loading invoices...</p>
                    </div>
                  </td>
                </tr>
              ) : filteredInvoices.length > 0 ? (
                filteredInvoices.map((invoice, i) => (
                  <tr key={invoice.id || i} className="border-b border-gray-100 hover:bg-gray-50/50 transition-colors">
                    <td className="p-4 text-center text-gray-500 font-semibold">{(page - 1) * limit + i + 1}</td>
                    <td className="p-4 font-bold text-gray-900 whitespace-nowrap">{invoice.invoice_no}</td>
                    <td className="p-4 text-gray-600 whitespace-nowrap">{formatISTDate(invoice.date)}</td>
                    <td className="p-4">
                      <p className="font-semibold text-gray-900">{invoice.retailer}</p>
                      <p className="text-xs text-gray-400 mt-0.5">{invoice.owner_name} · {invoice.contact_no}</p>
                    </td>
                    <td className="p-4 text-center text-gray-600 font-medium">{getRealCouponCount(invoice)}</td>
                    <td className="p-4 text-right font-medium text-gray-700 whitespace-nowrap">{formatINR(invoice.amount)}</td>
                    <td className="p-4 text-right font-medium text-gray-700 whitespace-nowrap">{formatINR(invoice.gst)}</td>
                    <td className="p-4 text-right font-bold text-gray-900 whitespace-nowrap">{formatINR(invoice.grand_total)}</td>
                    <td className="p-4 text-center whitespace-nowrap">
                      {String(invoice.payment_method || invoice.payment_mode).toUpperCase() === 'RAZORPAY' ? (
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-50 text-[#1557B0] border border-blue-200">
                          {t('adminInvoices.onlinePayment', 'Online Payment')}
                        </span>
                      ) : String(invoice.payment_method || invoice.payment_mode).toUpperCase() === 'MANUAL' ? (
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                          {t('adminInvoices.manualPayment', 'Manual Payment')}
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-gray-100 text-gray-700 border border-gray-200">
                          Unknown
                        </span>
                      )}
                    </td>
                    <td className="p-4 text-center whitespace-nowrap">
                      {parseFloat(invoice.paid || 0) >= parseFloat(invoice.grand_total || 0) ? (
                        <StatusBadge label="Paid" variant="success" />
                      ) : (
                        <StatusBadge label="Pending" variant="warning" />
                      )}
                    </td>
                    <td className="p-4 text-center whitespace-nowrap">
                      <button
                        onClick={() => setSelectedInvoice(invoice)}
                        className="text-indigo-600 hover:text-indigo-900 font-semibold text-xs inline-flex items-center justify-center gap-1.5 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1.5 rounded-lg border border-indigo-100 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <FileText className="w-3.5 h-3.5 shrink-0" />
                        <span>{t('adminInvoices.btnView')}</span>
                      </button>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={11} className="p-12 text-center text-gray-400">No invoices found.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        <div className="px-6 py-4 bg-gray-50/70 border-t border-gray-100 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-gray-600">
          <div className="flex items-center gap-3">
            <span>
              Showing <strong className="text-gray-900 font-semibold">{totalCount === 0 ? 0 : (page - 1) * limit + 1}</strong> to{' '}
              <strong className="text-gray-900 font-semibold">{Math.min(page * limit, totalCount)}</strong> of{' '}
              <strong className="text-gray-900 font-semibold">{totalCount}</strong> invoices
            </span>
            <div className="flex items-center gap-1.5 ml-2 border-l border-gray-300 pl-3">
              <span className="text-gray-500 font-medium">Per page:</span>
              <select
                value={limit}
                onChange={(e) => {
                  setLimit(Number(e.target.value));
                  setPage(1);
                }}
                className="h-8 px-2 bg-white border border-gray-200 rounded-lg text-xs font-semibold text-gray-700 focus:outline-none focus:ring-1 focus:ring-indigo-500 cursor-pointer"
              >
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page <= 1 || loading}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-gray-200 bg-white font-semibold text-gray-700 hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Previous</span>
            </button>
            <span className="px-2 py-1 font-medium text-gray-700">
              Page <strong className="font-semibold text-gray-900">{page}</strong> of <strong className="font-semibold text-gray-900">{totalPages}</strong>
            </span>
            <button
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={page >= totalPages || loading}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-gray-200 bg-white font-semibold text-gray-700 hover:bg-gray-100 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
            >
              <span>Next</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </Card>

      {/* Hidden area to render all filtered invoices for bulk printing */}
      <div id="all-invoices-print-area" className="hidden">
        {filteredInvoices.map((inv, idx) => (
          <div key={idx} style={{ pageBreakAfter: 'always', paddingBottom: '2rem' }}>
            <InvoiceTemplate invoice={inv} buildAddressString={buildAddressString} />
          </div>
        ))}
      </div>

      {/* Invoice Modal */}
      {selectedInvoice && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 p-4">
          <div className="bg-white rounded-2xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden relative shadow-2xl">
            <div className="flex justify-between items-center p-4 border-b border-gray-100 bg-gray-50">
              <h3 className="font-bold text-lg text-gray-900">Invoice Preview</h3>
              <button
                onClick={() => setSelectedInvoice(null)}
                className="text-gray-400 hover:text-gray-600 p-2 rounded-full hover:bg-gray-200 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="overflow-auto w-full flex flex-col items-center p-2 sm:p-6 bg-gray-100">
              <div id="single-invoice-print-area">
                <InvoiceTemplate invoice={selectedInvoice} buildAddressString={buildAddressString} />
              </div>

              <button
                onClick={() => handlePrint(selectedInvoice.id, selectedInvoice.invoice_no)}
                disabled={isDownloading}
                className="w-full max-w-3xl bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 text-white font-semibold py-3 px-6 rounded-xl transition-colors inline-flex items-center justify-center gap-2 shadow-xs cursor-pointer mt-4 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
              >
                {isDownloading ? (
                  <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin shrink-0" />
                ) : (
                  <Download className="w-5 h-5 shrink-0" />
                )}
                <span>{isDownloading ? 'Downloading PDF...' : 'Download Invoice (PDF)'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function AdminNotifications() {
  const { t } = useTranslation();
  const [logs, setLogs] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [exportingLogs, setExportingLogs] = useState(false);

  const handleExportLogs = async () => {
    if (logs.length === 0) {
      alert('No notification logs to export.');
      return;
    }
    setExportingLogs(true);
    try {
      const rows = logs.map((log: any, idx: number) => [
        idx + 1,
        log.created_at ? formatISTDateTime(log.created_at) : '—',
        log.mobile || '—',
        log.message || '—'
      ]);

      await exportToExcel({
        filename: buildExportFilename('Notification_Logs'),
        sheetName: 'Notification Logs',
        title: 'B.J. DHANLAKSHMI MAHAEVENTS — NOTIFICATION & WHATSAPP LOGS',
        columns: [
          { header: '#', width: 8, align: 'center' },
          { header: 'Timestamp (IST)', width: 24, align: 'center' },
          { header: 'Mobile Number', width: 18, align: 'center' },
          { header: 'Message Content', width: 50, align: 'left' }
        ],
        rows
      });
    } catch (err: any) {
      alert(err.message || 'Failed to export logs');
    } finally {
      setExportingLogs(false);
    }
  };

  useEffect(() => {
    const token = sessionStorage.getItem('admin_token') || localStorage.getItem('admin_token') || localStorage.getItem('token') || '';
    fetch('/api/admin/whatsapp-logs', {
      headers: token ? { Authorization: `Bearer ${token}` } : {}
    })
      .then(res => res.json())
      .then(data => setLogs(data || []))
      .catch(console.error)
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="w-8 h-8 border-2 border-[#1557B0] border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Card className="overflow-hidden">
        <div className="px-6 py-5 border-b border-gray-100 flex justify-between items-center">
          <div>
            <h2 className="text-lg font-bold text-gray-900">{t('adminNotifications.title')}</h2>
            <p className="text-sm text-gray-400 mt-0.5">{t('adminNotifications.subtitle')}</p>
          </div>
          <div className="flex items-center gap-3">
            <span className="bg-[#1557B0]/10 text-[#1557B0] border border-[#1557B0]/20 text-xs font-bold px-3 py-1 rounded-full">{logs.length} {t('adminNotifications.logs')}</span>
            <AdminExcelExportButton
              onClick={handleExportLogs}
              loading={exportingLogs}
              disabled={logs.length === 0}
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-gray-50/80 border-b border-gray-200 text-xs uppercase tracking-wider text-gray-500 font-semibold">
                <th className="p-4">{t('adminNotifications.tableDate')}</th>
                <th className="p-4">{t('adminNotifications.tableMobile')}</th>
                <th className="p-4">{t('adminNotifications.tableMessage')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50 text-sm">
              {logs.map((log, i) => (
                <tr key={i} className="border-b border-gray-100 hover:bg-gray-50/50 transition-colors">
                  <td className="p-4 text-gray-600 whitespace-nowrap">{formatISTDateTime(log.created_at)}</td>
                  <td className="p-4 font-bold text-gray-900 font-mono">{log.mobile}</td>
                  <td className="p-4 text-gray-700 max-w-md truncate">{log.message}</td>
                </tr>
              ))}
              {logs.length === 0 && (
                <tr>
                  <td colSpan={3} className="p-12 text-center text-gray-400">No logs found.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
