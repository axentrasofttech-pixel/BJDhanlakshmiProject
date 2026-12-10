import { useEffect } from 'react';
import { BrowserRouter, Routes, Route, useLocation, Navigate, useParams } from 'react-router-dom';
import ErrorBoundary from './components/ui/ErrorBoundary';
import Navbar from './components/Navbar';
import Footer from './components/Footer';
import HomePage from './pages/HomePage';
import TermsPage from './pages/TermsPage';
import PrivacyPage from './pages/PrivacyPage';
import RegistrationPage from './pages/RegistrationPage';
import LoginPage from './pages/LoginPage';
import DashboardPage from './pages/DashboardPage';
import AdminDashboardPage from './pages/admin/AdminDashboardPage';
import AdminLoginPage from './pages/admin/AdminLoginPage';
import { AdminDrawsDashboard } from './pages/admin/AdminDrawsDashboard';
import AdminLiveScreenControlRoom from './pages/admin/AdminLiveScreenControlRoom';
import ResellerDashboardPage from './pages/reseller/ResellerDashboardPage';
import LiveScreen from './pages/LiveScreen';
import CouponVerifyPage from './pages/CouponVerifyPage';
import { RESELLER_FEATURE_ENABLED } from './config/features';

// Corporate Hierarchy Portal Pages
import HierarchyLoginPage from './pages/hierarchy/HierarchyLoginPage';
import HierarchyDashboardPage from './pages/hierarchy/HierarchyDashboardPage';
import HierarchyTeamPage from './pages/hierarchy/HierarchyTeamPage';
import HierarchyShopsPage from './pages/hierarchy/HierarchyShopsPage';
import HierarchyShopCustomersPage from './pages/hierarchy/HierarchyShopCustomersPage';
import HierarchyCustomersPage from './pages/hierarchy/HierarchyCustomersPage';
import HierarchyCouponsPage from './pages/hierarchy/HierarchyCouponsPage';
import HierarchyWinnersPage from './pages/hierarchy/HierarchyWinnersPage';
import HierarchyScopedReportsPage from './pages/hierarchy/HierarchyScopedReportsPage';
import HierarchyProfilePage from './pages/hierarchy/HierarchyProfilePage';
import ProtectedRoute from './components/auth/ProtectedRoute';
import HierarchicalDrawWorkflow from './pages/admin/HierarchicalDrawWorkflow';
import { getAdminSessionJwt } from './components/draw/DrawPasscodeScreen';

/**
 * /admin/draws needs NO admin login: access is controlled by the draw key (DRAW_OPERATOR_PASSCODE).
 * A logged-in admin gets the admin draw dashboard as before (draw key skipped); anyone else gets only
 * the draw screen behind the draw-key screen (no admin pages, menus or admin API calls).
 */
function DrawsEntry() {
  if (getAdminSessionJwt()) {
    return (
      <ProtectedRoute role="ADMIN">
        <AdminDrawsDashboard />
      </ProtectedRoute>
    );
  }
  return <HierarchicalDrawWorkflow />;
}

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

function DlShortRedirect() {
  const { couponId } = useParams();
  useEffect(() => {
    if (couponId) {
      window.location.href = `/dl/${encodeURIComponent(couponId)}`;
    }
  }, [couponId]);
  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-50 text-slate-700">
      <div className="text-center p-8 bg-white rounded-2xl shadow-lg border border-slate-200 max-w-sm mx-auto">
        <p className="text-base font-bold text-slate-800">Downloading your official coupon PDF...</p>
        <p className="text-xs text-slate-500 mt-2">If your download does not start automatically, please refresh the page.</p>
      </div>
    </div>
  );
}

function AppContent() {
  const location = useLocation();
  const isDashboard =
    location.pathname.startsWith('/dashboard') ||
    location.pathname.startsWith('/admin') ||
    location.pathname.startsWith('/admin-login') ||
    location.pathname.startsWith('/reseller-dashboard') ||
    location.pathname.startsWith('/hierarchy') ||
    location.pathname.startsWith('/zsm') ||
    location.pathname.startsWith('/rsm') ||
    location.pathname.startsWith('/asm') ||
    location.pathname.startsWith('/bsm') ||
    location.pathname === '/live-screen' ||
    location.pathname === '/register' ||
    location.pathname === '/login' ||
    location.pathname === '/operator-login';

  return (
    <div className="flex min-h-screen flex-col font-sans">
      {!isDashboard && <Navbar />}
      <main className={isDashboard ? "flex-1 flex flex-col w-full" : "flex-1 flex flex-col w-full"}>
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/terms" element={<TermsPage />} />
          <Route path="/privacy" element={<PrivacyPage />} />
          <Route path="/register" element={<RegistrationPage />} />
          <Route path="/shop-register" element={<RegistrationPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/operator-login" element={<Navigate to="/login?type=operator" replace />} />
          <Route path="/admin-login" element={<AdminLoginPage />} />
          <Route path="/live-screen" element={<LiveScreen />} />
          <Route path="/verify" element={<CouponVerifyPage />} />
          <Route path="/dl/:couponId" element={<DlShortRedirect />} />
          <Route path="/dl" element={<Navigate to="/verify" replace />} />

          {/* Protected Merchant / Retailer Portal */}
          <Route
            path="/dashboard/*"
            element={
              <ProtectedRoute role="RETAILER">
                <DashboardPage />
              </ProtectedRoute>
            }
          />

          {/* Dedicated Full-Screen Admin Draw Control Room */}
          <Route
            path="/admin/live-screen"
            element={
              <ProtectedRoute role="ADMIN">
                <AdminLiveScreenControlRoom />
              </ProtectedRoute>
            }
          />

          {/* Dedicated Full-Screen Admin Lucky Draw Screen (No Sidebar) */}
          <Route path="/admin/draws" element={<DrawsEntry />} />

          {/* Protected System Admin Portal */}
          <Route
            path="/admin/*"
            element={
              <ProtectedRoute role="ADMIN">
                <AdminDashboardPage />
              </ProtectedRoute>
            }
          />

          {/* Protected Reseller Portal */}
          <Route
            path="/reseller-dashboard/*"
            element={
              RESELLER_FEATURE_ENABLED ? (
                <ProtectedRoute role="RESELLER">
                  <ResellerDashboardPage />
                </ProtectedRoute>
              ) : (
                <Navigate to="/login" replace />
              )
            }
          />

          {/* Corporate Hierarchy Portal Routes */}
          <Route path="/hierarchy/login" element={<HierarchyLoginPage />} />
          <Route
            path="/hierarchy/dashboard"
            element={
              <ProtectedRoute role="HIERARCHY">
                <HierarchyDashboardPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/hierarchy/team"
            element={
              <ProtectedRoute role="HIERARCHY">
                <HierarchyTeamPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/hierarchy/shops"
            element={
              <ProtectedRoute role="HIERARCHY">
                <HierarchyShopsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/hierarchy/shops/:id/customers"
            element={
              <ProtectedRoute role="HIERARCHY">
                <HierarchyShopCustomersPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/hierarchy/customers"
            element={
              <ProtectedRoute role="HIERARCHY">
                <HierarchyCustomersPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/hierarchy/coupons/*"
            element={
              <ProtectedRoute role="HIERARCHY">
                <HierarchyCouponsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/hierarchy/winners"
            element={
              <ProtectedRoute role="HIERARCHY">
                <HierarchyWinnersPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/hierarchy/reports"
            element={
              <ProtectedRoute role="HIERARCHY">
                <HierarchyScopedReportsPage />
              </ProtectedRoute>
            }
          />
          <Route
            path="/hierarchy/profile"
            element={
              <ProtectedRoute role="HIERARCHY">
                <HierarchyProfilePage />
              </ProtectedRoute>
            }
          />
          <Route path="/hierarchy" element={<Navigate to="/hierarchy/dashboard" replace />} />

          {/* Role Direct Routes Redirecting to Hierarchy Dashboard */}
          <Route path="/zsm/*" element={<Navigate to="/hierarchy/dashboard" replace />} />
          <Route path="/rsm/*" element={<Navigate to="/hierarchy/dashboard" replace />} />
          <Route path="/asm/*" element={<Navigate to="/hierarchy/dashboard" replace />} />
          <Route path="/bsm/*" element={<Navigate to="/hierarchy/dashboard" replace />} />

          {/* Fallbacks for routes not specifically built yet */}
          <Route path="*" element={<HomePage />} />
        </Routes>
      </main>
      {!isDashboard && <Footer />}
    </div>
  );
}

import { SystemSettingsProvider } from './context/SystemSettingsContext';

export default function App() {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <SystemSettingsProvider>
          <ScrollToTop />
          <AppContent />
        </SystemSettingsProvider>
      </BrowserRouter>
    </ErrorBoundary>
  );
}
