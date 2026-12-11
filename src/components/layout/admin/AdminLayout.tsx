import React from 'react';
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
  Settings,
  UserPlus,
  Wallet,
  IndianRupee,
  Landmark,
  Layers,
  GitFork,
  UserCheck,
} from 'lucide-react';
import { DashboardLayout } from '../dashboard/DashboardLayout';
import { NavItem, UserProfile } from '../dashboard/types';

interface AdminLayoutProps {
  children: React.ReactNode;
  onLogout: () => void;
  unreadNotificationsCount?: number;
  onNotificationsClick?: () => void;
  topbarActions?: React.ReactNode;
}

export const AdminLayout: React.FC<AdminLayoutProps> = ({
  children,
  onLogout,
  unreadNotificationsCount = 0,
  onNotificationsClick,
  topbarActions,
}) => {
  const { t } = useTranslation();

  const navItems: NavItem[] = [
    {
      name: t('adminDashboard.navDashboard', 'Dashboard'),
      path: '/admin',
      icon: BarChart3,
      exact: true,
    },
    {
      name: 'Hierarchy Overview',
      path: '/admin/hierarchy',
      icon: Layers,
      exact: true,
    },
    {
      name: 'Diamond Management',
      path: '/admin/hierarchy/zsms',
      icon: UserCheck,
    },
    {
      name: 'Hierarchy Tree',
      path: '/admin/hierarchy/tree',
      icon: GitFork,
    },
    {
      name: 'Shop Assignment',
      path: '/admin/hierarchy/shop-assignment',
      icon: Store,
    },
    {
      name: 'Hierarchy Reports',
      path: '/admin/hierarchy/reports',
      icon: BarChart3,
    },
    {
      name: t('adminDashboard.navRetailers', 'Retailers'),
      path: '/admin/retailers',
      icon: Store,
    },
    {
      name: t('adminDashboard.navCoupons', 'Coupons'),
      path: '/admin/coupons',
      icon: Ticket,
    },
    {
      name: t('adminDashboard.navInvoices', 'Invoices'),
      path: '/admin/invoices',
      icon: FileText,
    },
    {
      name: t('adminDashboard.navCustomers', 'Customers'),
      path: '/admin/customers',
      icon: Users,
    },
    {
      name: t('adminDashboard.navResellers', 'Resellers'),
      path: '/admin/resellers',
      icon: UserPlus,
    },
    {
      name: t('adminDashboard.navResellerPayments', 'Reseller Payments'),
      path: '/admin/reseller-payments',
      icon: Landmark,
    },
    {
      name: t('adminDashboard.navCommissionSettings', 'Commission Settings'),
      path: '/admin/commissions',
      icon: Wallet,
    },
    {
      name: t('adminDashboard.navCommissionGeneration', 'Commission Gen'),
      path: '/admin/commission-generation',
      icon: IndianRupee,
    },
    {
      name: t('adminDashboard.navWinners', 'Winners'),
      path: '/admin/winners',
      icon: Award,
    },
    {
      name: t('adminDashboard.navNotifications', 'Notifications'),
      path: '/admin/notifications',
      icon: Bell,
      badge: unreadNotificationsCount > 0 ? unreadNotificationsCount : undefined,
      badgeVariant: 'danger',
    },
    {
      name: t('adminDashboard.navLanguages', 'Languages'),
      path: '/admin/languages',
      icon: Globe,
    },
    {
      name: t('adminDashboard.navSettings', 'Settings'),
      path: '/admin/settings',
      icon: Settings,
    },
    {
      name: t('adminDashboard.navPrizes', 'Prizes'),
      path: '/admin/prizes',
      icon: Award,
    },
    {
      name: 'Lucky Draw',
      path: '/admin/draws',
      icon: Award,
    },
    // Hidden from sidebar navigation; direct routes (/admin/preassigned-prizes, /admin/draw-revert) remain active:
    // {
    //   name: 'Preassigned Vehicles',
    //   path: '/admin/preassigned-prizes',
    //   icon: Award,
    // },
    // {
    //   name: 'Draw Revert / Reset',
    //   path: '/admin/draw-revert',
    //   icon: RotateCcw,
    // },
    {
      name: t('adminDashboard.navGallery', 'Gallery'),
      path: '/admin/gallery',
      icon: Award,
    },
  ];

  const user: UserProfile = {
    name: 'Super Admin',
    subtitle: 'System Administrator',
    role: 'Administrator',
    idDisplay: 'ADMIN-CORE',
    initials: 'SA',
  };

  return (
    <DashboardLayout
      portalVariant="admin"
      portalTitle="Dhanlakshmi"
      portalSubtitle={t('adminDashboard.superAdmin', 'Super Admin')}
      navItems={navItems}
      user={user}
      onLogout={onLogout}
      unreadNotificationsCount={unreadNotificationsCount}
      onNotificationsClick={onNotificationsClick}
      topbarActions={topbarActions}
    >
      {children}
    </DashboardLayout>
  );
};
