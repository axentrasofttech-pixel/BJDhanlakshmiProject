import React from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { X, LogOut, ChevronRight } from 'lucide-react';
import { cn } from '../../../lib/utils';
import { NavItem, DashboardPortalVariant, UserProfile } from './types';
import { Badge } from '../../ui/Badge';

interface DashboardSidebarProps {
  portalVariant: DashboardPortalVariant;
  portalTitle: string;
  portalSubtitle?: string;
  navItems: NavItem[];
  isOpen: boolean;
  onClose: () => void;
  onLogout: () => void;
  user?: UserProfile;
}

export const DashboardSidebar: React.FC<DashboardSidebarProps> = ({
  portalVariant,
  portalTitle,
  portalSubtitle,
  navItems,
  isOpen,
  onClose,
  onLogout,
  user,
}) => {
  const { t } = useTranslation();
  const location = useLocation();

  // Portal-specific visual tags
  const portalBadgeStyles: Record<DashboardPortalVariant, string> = {
    retailer: 'bg-primary-900/60 text-primary-200 border-primary-700/50',
    reseller: 'bg-emerald-950/60 text-emerald-300 border-emerald-800/50',
    admin: 'bg-amber-950/60 text-gold-300 border-gold-700/50',
  };

  return (
    <>
      {/* Mobile Backdrop */}
      {isOpen && (
        <div
          className="fixed inset-0 bg-navy-950/70 z-40 lg:hidden backdrop-blur-xs transition-opacity duration-200"
          onClick={onClose}
          aria-hidden="true"
        />
      )}

      {/* Sidebar Container */}
      <aside
        className={cn(
          'fixed lg:sticky top-0 left-0 z-50 h-screen w-64 bg-navy-950 text-white flex flex-col transition-transform duration-300 ease-in-out border-r border-navy-900 shadow-xl lg:shadow-none shrink-0',
          isOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        )}
        aria-label="Dashboard Navigation"
      >
        {/* Brand Header */}
        <div className="p-4 sm:p-5 border-b border-white/10 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-lg overflow-hidden border border-gold-400 bg-white/10 shrink-0 shadow-xs">
              <img
                src="/logo2.png"
                alt="Dhanlakshmi Logo"
                className="w-full h-full object-cover"
                referrerPolicy="no-referrer"
              />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="text-sm font-bold text-white tracking-tight truncate leading-none">
                {portalTitle}
              </h2>
              {portalSubtitle && (
                <span
                  className={cn(
                    'inline-block text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded border mt-1',
                    portalBadgeStyles[portalVariant]
                  )}
                >
                  {portalSubtitle}
                </span>
              )}
            </div>
          </div>
          <button
            className="lg:hidden p-1.5 rounded-md text-white/60 hover:text-white hover:bg-white/10 transition-colors"
            onClick={onClose}
            aria-label="Close sidebar"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* User Summary Snippet (if provided) */}
        {user && (
          <div className="px-4 py-3 border-b border-white/5 bg-white/[0.02]">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-full bg-primary-700 text-white flex items-center justify-center text-xs font-bold shrink-0 shadow-xs border border-white/10">
                {user.initials || (user.name ? user.name.charAt(0).toUpperCase() : 'U')}
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-xs font-semibold text-white truncate">{user.name}</p>
                {user.idDisplay && (
                  <p className="text-[11px] text-neutral-400 truncate">{user.idDisplay}</p>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Navigation Items */}
        <nav
          className={cn(
            'flex-1 min-h-0 py-3 px-3 space-y-1 overflow-y-auto',
            portalVariant === 'admin' ? 'admin-sidebar-scroll' : 'scrollbar-thin scrollbar-thumb-white/10'
          )}
        >
          {navItems.map((item) => {
            const isActive = item.exact
              ? location.pathname === item.path
              : item.path === '/dashboard' || item.path === '/reseller-dashboard' || item.path === '/admin'
              ? location.pathname === item.path
              : location.pathname.startsWith(item.path);

            const Icon = item.icon;

            return (
              <Link
                key={item.name}
                to={item.path}
                onClick={onClose}
                className={cn(
                  'flex items-center gap-3 px-3 py-2.5 rounded-lg text-xs sm:text-sm font-medium transition-all duration-150 group',
                  isActive
                    ? 'bg-primary-600 text-white shadow-xs font-semibold'
                    : 'text-neutral-300 hover:bg-white/5 hover:text-white'
                )}
              >
                <Icon
                  className={cn(
                    'w-4 h-4 shrink-0 transition-colors',
                    isActive ? 'text-white' : 'text-neutral-400 group-hover:text-white'
                  )}
                />
                <span className="truncate flex-1">{item.name}</span>
                {item.badge !== undefined && (
                  <Badge
                    variant={item.badgeVariant || (isActive ? 'default' : 'primary')}
                    size="sm"
                    className="ml-auto"
                  >
                    {item.badge}
                  </Badge>
                )}
                {isActive && (
                  <ChevronRight className="w-3.5 h-3.5 opacity-70 ml-auto shrink-0" />
                )}
              </Link>
            );
          })}
        </nav>

        {/* Footer with Logout */}
        <div className="p-3 border-t border-white/10 bg-navy-950 shrink-0">
          <button
            onClick={onLogout}
            className="flex items-center gap-3 px-3 py-2.5 rounded-lg text-xs sm:text-sm font-medium text-rose-400 hover:bg-rose-950/40 hover:text-rose-300 transition-colors w-full cursor-pointer"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            <span>{t('dashboard.logout', 'Sign Out')}</span>
          </button>
        </div>
      </aside>
    </>
  );
};
