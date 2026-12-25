import React, { useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  LayoutDashboard,
  Users,
  Building2,
  Briefcase,
  BarChart3,
  CreditCard,
  ShieldCheck,
  FileText,
  UserCircle,
  Calendar,
  Award,
  BookOpen,
  UserCheck,
  Send,
  Settings,
  LogOut,
  Menu,
  X,
  PanelLeftClose,
  PanelLeftOpen,
  Layers,
  ClipboardCheck,
  Activity,
  Bell,
  Bookmark,
  Search,
  ChevronRight,
  ChevronDown,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { getHomeRouteForRole, getRoleDisplayLabel } from '../../types/auth';
import { apiRequest, cn } from '../../lib/api';

interface NavItem {
  to: string;
  label: string;
  icon: React.FC<{ className?: string }>;
}

const ROLE_NAV: Record<string, NavItem[]> = {
  SYSTEM_ADMIN: [
    { to: '/super-admin/dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/super-admin/users', label: 'Users', icon: Users },
    { to: '/super-admin/organisations', label: 'Organisations', icon: Building2 },
    { to: '/super-admin/consultancies', label: 'Consultancies', icon: Briefcase },
    { to: '/super-admin/analytics', label: 'Analytics', icon: BarChart3 },
    { to: '/super-admin/subscriptions', label: 'Subscriptions', icon: CreditCard },
    { to: '/super-admin/gigs', label: 'Gig Marketplace', icon: Layers },
    { to: '/super-admin/security', label: 'Security', icon: ShieldCheck },
    { to: '/super-admin/audit-logs', label: 'Audit Logs', icon: FileText },
  ],
  ADMIN: [
    { to: '/admin/dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/admin/users', label: 'Users', icon: Users },
    { to: '/admin/approvals', label: 'Approvals', icon: ClipboardCheck },
    { to: '/admin/operations', label: 'Operations', icon: Activity },
    { to: '/admin/analytics', label: 'Analytics', icon: BarChart3 },
  ],
  CANDIDATE: [
    { to: '/candidate/dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/candidate/profile', label: 'My Profile', icon: UserCircle },
    { to: '/jobs', label: 'Find Jobs', icon: Search },
    { to: '/candidate/saved-jobs', label: 'Saved Jobs', icon: Bookmark },
    { to: '/candidate/gigs', label: 'Gig Marketplace', icon: Layers },
    { to: '/candidate/applications', label: 'My Applications', icon: FileText },
    { to: '/candidate/interviews', label: 'Interviews', icon: Calendar },
    { to: '/candidate/notifications', label: 'Notifications', icon: Bell },
    { to: '/candidate/skills', label: 'Skills', icon: Award },
    { to: '/candidate/learning', label: 'Learning', icon: BookOpen },
    { to: '/candidate/settings', label: 'Account Settings', icon: Settings },
  ],
  ACCOUNT_ADMIN: [
    { to: '/organisation/dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/organisation/profile', label: 'Organisation', icon: Building2 },
    { to: '/organisation/employees', label: 'Employees', icon: Users },
    { to: '/organisation/recruiters', label: 'Recruiters', icon: UserCheck },
    { to: '/organisation/jobs', label: 'Jobs', icon: Briefcase },
    { to: '/organisation/gigs', label: 'Gig Marketplace', icon: Layers },
    { to: '/organisation/applications', label: 'Applications', icon: FileText },
    { to: '/organisation/interviews', label: 'Interviews', icon: Calendar },
    { to: '/organisation/analytics', label: 'Analytics', icon: BarChart3 },
    { to: '/organisation/settings', label: 'Settings', icon: Settings },
  ],
  RECRUITER: [
    { to: '/recruiter/dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/recruiter/jobs', label: 'Jobs', icon: Briefcase },
    { to: '/recruiter/candidates', label: 'Applicants', icon: Users },
    { to: '/recruiter/pipeline', label: 'Applications', icon: Layers },
    { to: '/recruiter/interviews', label: 'Interviews', icon: Calendar },
    { to: '/recruiter/organisation', label: 'Organisation Profile', icon: Building2 },
    { to: '/recruiter/notifications', label: 'Notifications', icon: Bell },
    { to: '/recruiter/settings', label: 'Account Settings', icon: Settings },
  ],
  CONSULTANT: [
    { to: '/consultant/dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { to: '/consultant/profile', label: 'Consultancy', icon: Briefcase },
    { to: '/consultant/clients', label: 'Clients', icon: Building2 },
    { to: '/consultant/requirements', label: 'Requirements', icon: FileText },
    { to: '/consultant/candidates', label: 'Candidates', icon: Users },
    { to: '/consultant/submissions', label: 'Submissions', icon: Send },
    { to: '/consultant/placements', label: 'Placements', icon: UserCheck },
    { to: '/consultant/analytics', label: 'Analytics', icon: BarChart3 },
  ],
};

function getNavForRole(roleCode: string): NavItem[] {
  if (roleCode === 'SUPPORT' || roleCode === 'AUDITOR' || roleCode === 'ANALYST') {
    return ROLE_NAV.ADMIN;
  }
  if (roleCode === 'HIRING_MANAGER') return ROLE_NAV.RECRUITER;
  if (roleCode === 'GIG_WORKER') return ROLE_NAV.CANDIDATE;
  return ROLE_NAV[roleCode] || ROLE_NAV.CANDIDATE;
}

function getNotificationsRoute(roleCode: string): string {
  if (roleCode === 'RECRUITER' || roleCode === 'HIRING_MANAGER') return '/recruiter/notifications';
  return '/candidate/notifications';
}

function getSettingsRoute(roleCode: string): string {
  if (roleCode === 'RECRUITER' || roleCode === 'HIRING_MANAGER') return '/recruiter/settings';
  if (roleCode === 'ACCOUNT_ADMIN') return '/organisation/settings';
  return '/candidate/settings';
}

function getProfileRoute(roleCode: string): string {
  if (roleCode === 'CANDIDATE' || roleCode === 'GIG_WORKER') return '/candidate/profile';
  if (roleCode === 'ACCOUNT_ADMIN') return '/organisation/profile';
  if (roleCode === 'CONSULTANT') return '/consultant/profile';
  return getHomeRouteForRole(roleCode);
}

function formatSegment(seg: string): string {
  return seg
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  const navItems = user ? getNavForRole(user.roleCode) : [];
  const homeRoute = user ? getHomeRouteForRole(user.roleCode) : '/';

  const { data: unreadData } = useQuery({
    queryKey: ['notifications-unread'],
    queryFn: () => apiRequest<{ unreadCount: number }>('/notifications/unread-count'),
    enabled: Boolean(user),
    refetchInterval: 30_000,
  });
  const unreadCount = unreadData?.unreadCount ?? 0;

  const segments = location.pathname.split('/').filter(Boolean);

  const handleLogout = async () => {
    setMenuOpen(false);
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <div className="min-h-screen flex bg-[#F7F8FA] text-[#20252D]">
      {/* Desktop Sidebar */}
      <aside
        className={cn(
          'hidden lg:flex flex-col bg-white border-r border-[#E5E7EB] shrink-0 sticky top-0 h-screen transition-all duration-150',
          collapsed ? 'w-16' : 'w-60'
        )}
      >
        <div className="h-14 flex items-center justify-between px-4 border-b border-[#E5E7EB]">
          {!collapsed && (
            <Link to={homeRoute} className="font-semibold tracking-tight text-[#315C75] text-base hover:opacity-80 transition-opacity">
              Talentra
            </Link>
          )}
          <button
            onClick={() => setCollapsed(!collapsed)}
            className="p-1.5 rounded text-[#667085] hover:bg-[#F1F3F5]"
            aria-label="Toggle sidebar"
          >
            {collapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto p-2.5 space-y-0.5">
          {navItems.map(({ to, label, icon: Icon }) => (
            <NavLink
              key={to}
              to={to}
              className={({ isActive }) =>
                cn(
                  'flex items-center gap-2.5 px-2.5 py-2 rounded-md text-sm font-medium transition-colors',
                  isActive
                    ? 'bg-[#315C75]/10 text-[#315C75]'
                    : 'text-[#667085] hover:text-[#20252D] hover:bg-[#F1F3F5]'
                )
              }
              title={collapsed ? label : undefined}
            >
              <Icon className="w-4 h-4 shrink-0" />
              {!collapsed && <span className="truncate">{label}</span>}
              {!collapsed && label === 'Notifications' && unreadCount > 0 && (
                <span className="ml-auto px-1.5 py-0.5 rounded-full text-[10px] font-semibold bg-[#315C75] text-white">
                  {unreadCount}
                </span>
              )}
            </NavLink>
          ))}
        </nav>

        <div className="p-3 border-t border-[#E5E7EB] space-y-1">
          <Link
            to="/"
            className="w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-xs font-medium text-[#667085] hover:text-[#20252D] hover:bg-[#F1F3F5]"
            title="Public Job Portal"
          >
            <Search className="w-3.5 h-3.5 shrink-0" />
            {!collapsed && <span>Public Portal</span>}
          </Link>
          <button
            onClick={handleLogout}
            className="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-md text-sm font-medium text-[#667085] hover:text-[#C24141] hover:bg-[#C24141]/5 transition-colors"
          >
            <LogOut className="w-4 h-4 shrink-0" />
            {!collapsed && <span>Sign out</span>}
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="fixed inset-0 bg-black/30" onClick={() => setMobileOpen(false)} />
          <div className="relative w-64 bg-white border-r border-[#E5E7EB] flex flex-col h-full">
            <div className="h-14 flex items-center justify-between px-4 border-b border-[#E5E7EB]">
              <Link to={homeRoute} onClick={() => setMobileOpen(false)} className="font-semibold text-[#315C75]">
                Talentra
              </Link>
              <button onClick={() => setMobileOpen(false)} className="p-1 text-[#667085]" aria-label="Close menu">
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 overflow-y-auto p-2.5 space-y-0.5">
              {navItems.map(({ to, label, icon: Icon }) => (
                <NavLink
                  key={to}
                  to={to}
                  onClick={() => setMobileOpen(false)}
                  className={({ isActive }) =>
                    cn(
                      'flex items-center gap-2.5 px-3 py-2 rounded-md text-sm font-medium',
                      isActive ? 'bg-[#315C75]/10 text-[#315C75]' : 'text-[#667085]'
                    )
                  }
                >
                  <Icon className="w-4 h-4" />
                  <span>{label}</span>
                </NavLink>
              ))}
            </nav>
            <div className="p-3 border-t border-[#E5E7EB]">
              <button onClick={handleLogout} className="w-full flex items-center gap-2 px-3 py-2 rounded-md text-sm text-[#C24141]">
                <LogOut className="w-4 h-4" /> Sign out
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 h-14 bg-white border-b border-[#E5E7EB] px-4 lg:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 min-w-0">
            <button
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-1.5 rounded text-[#667085] hover:bg-[#F1F3F5]"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-xs text-[#667085] truncate">
              <Link to={homeRoute} className="hover:text-[#315C75] font-medium shrink-0">
                {user ? getRoleDisplayLabel(user.roleCode) : 'Workspace'}
              </Link>
              {segments.slice(1).map((seg, i) => (
                <React.Fragment key={`${seg}-${i}`}>
                  <ChevronRight className="w-3.5 h-3.5 text-[#98A2B3] shrink-0" />
                  <span className={i === segments.length - 2 ? 'text-[#20252D] font-medium truncate' : 'truncate'}>
                    {formatSegment(seg)}
                  </span>
                </React.Fragment>
              ))}
            </nav>
          </div>

          {user && (
            <div className="flex items-center gap-2.5">
              <Link
                to={getNotificationsRoute(user.roleCode)}
                className="relative p-2 rounded-md text-[#667085] hover:bg-[#F1F3F5] hover:text-[#20252D]"
                aria-label="Notifications"
              >
                <Bell className="w-4 h-4" />
                {unreadCount > 0 && (
                  <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full bg-[#C24141] text-white text-[10px] font-semibold flex items-center justify-center">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </Link>

              <div className="relative">
                <button
                  onClick={() => setMenuOpen((o) => !o)}
                  className="flex items-center gap-2 pl-2 pr-1.5 py-1 rounded-md hover:bg-[#F1F3F5] transition-colors"
                >
                  <div className="text-right hidden sm:block">
                    <div className="text-xs font-semibold text-[#20252D] leading-tight">
                      {user.displayName || user.email}
                    </div>
                    <div className="text-[10px] text-[#667085] leading-tight">{user.email}</div>
                  </div>
                  <div className="w-8 h-8 rounded-full bg-[#315C75] text-white text-xs font-semibold flex items-center justify-center">
                    {(user.displayName || user.email).slice(0, 1).toUpperCase()}
                  </div>
                  <ChevronDown className="w-3.5 h-3.5 text-[#667085]" />
                </button>

                {menuOpen && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setMenuOpen(false)} />
                    <div className="absolute right-0 mt-1.5 w-48 bg-white border border-[#E5E7EB] rounded-lg shadow-md py-1 z-20 text-xs">
                      <Link to={homeRoute} onClick={() => setMenuOpen(false)} className="block px-3 py-2 text-[#20252D] hover:bg-[#F7F8FA]">
                        Dashboard
                      </Link>
                      <Link to={getProfileRoute(user.roleCode)} onClick={() => setMenuOpen(false)} className="block px-3 py-2 text-[#20252D] hover:bg-[#F7F8FA]">
                        My Profile
                      </Link>
                      <Link to={getSettingsRoute(user.roleCode)} onClick={() => setMenuOpen(false)} className="block px-3 py-2 text-[#20252D] hover:bg-[#F7F8FA]">
                        Account Settings
                      </Link>
                      <div className="my-1 border-t border-[#E5E7EB]" />
                      <button onClick={handleLogout} className="w-full text-left px-3 py-2 text-[#C24141] hover:bg-[#C24141]/5">
                        Sign out
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}
        </header>

        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
