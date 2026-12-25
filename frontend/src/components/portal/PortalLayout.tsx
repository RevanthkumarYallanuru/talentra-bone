import { useState, type ReactNode } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { Menu, X, Briefcase, Building2, ArrowRight } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { getHomeRouteForRole } from '../../types/auth';

const NAV_ITEMS = [
  { to: '/', label: 'Home', end: true },
  { to: '/jobs', label: 'Jobs', icon: Briefcase },
  { to: '/companies', label: 'Companies', icon: Building2 },
];

export function PortalLayout({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);

  return (
    <div className="min-h-screen flex flex-col bg-[#F7F8FA] text-[#20252D]">
      {/* Sticky Navbar */}
      <header className="sticky top-0 z-40 bg-white/85 backdrop-blur-md border-b border-[#E5E7EB]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between">
          <Link to="/" className="flex items-center gap-2.5 group">
            <div className="w-8 h-8 rounded-lg bg-[#315C75] text-white flex items-center justify-center font-bold text-sm tracking-tight transition-transform duration-200 group-hover:scale-105">
              T
            </div>
            <div className="leading-tight">
              <div className="text-sm font-semibold tracking-tight text-[#20252D]">Talentra</div>
              <div className="text-[10px] text-[#667085]">Jobs & Workforce</div>
            </div>
          </Link>

          {/* Desktop Nav */}
          <nav className="hidden md:flex items-center gap-1">
            {NAV_ITEMS.map((item) => (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `px-3.5 py-2 rounded-md text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-[#315C75]/10 text-[#315C75]'
                      : 'text-[#667085] hover:text-[#20252D] hover:bg-[#F1F3F5]'
                  }`
                }
              >
                {item.label}
              </NavLink>
            ))}
          </nav>

          {/* Auth Actions */}
          <div className="hidden md:flex items-center gap-2.5">
            {user ? (
              <Link
                to={getHomeRouteForRole(user.roleCode)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#315C75] text-white text-sm font-medium hover:bg-[#274B60] transition-colors"
              >
                Dashboard <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            ) : (
              <>
                <Link
                  to="/login"
                  className="px-3.5 py-2 rounded-md text-sm font-medium text-[#20252D] hover:bg-[#F1F3F5] transition-colors"
                >
                  Sign in
                </Link>
                <Link
                  to="/register"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#315C75] text-white text-sm font-medium hover:bg-[#274B60] transition-colors shadow-sm"
                >
                  Get started <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </>
            )}
          </div>

          {/* Mobile Menu Toggle */}
          <button
            onClick={() => setMobileOpen((v) => !v)}
            className="md:hidden p-2 rounded-md text-[#667085] hover:bg-[#F1F3F5]"
            aria-label="Toggle navigation"
          >
            {mobileOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
          </button>
        </div>

        {/* Mobile Drawer */}
        <AnimatePresence>
          {mobileOpen && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="md:hidden overflow-hidden border-t border-[#E5E7EB] bg-white"
            >
              <div className="px-4 py-3 space-y-1">
                {NAV_ITEMS.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    onClick={() => setMobileOpen(false)}
                    className={({ isActive }) =>
                      `block px-3 py-2 rounded-md text-sm font-medium ${
                        isActive ? 'bg-[#315C75]/10 text-[#315C75]' : 'text-[#667085]'
                      }`
                    }
                  >
                    {item.label}
                  </NavLink>
                ))}
                <div className="pt-2 border-t border-[#E5E7EB] flex gap-2">
                  {user ? (
                    <Link
                      to={getHomeRouteForRole(user.roleCode)}
                      onClick={() => setMobileOpen(false)}
                      className="flex-1 text-center px-3 py-2 rounded-md bg-[#315C75] text-white text-sm font-medium"
                    >
                      Dashboard
                    </Link>
                  ) : (
                    <>
                      <Link to="/login" onClick={() => setMobileOpen(false)} className="flex-1 text-center px-3 py-2 rounded-md border border-[#E5E7EB] text-sm font-medium">
                        Sign in
                      </Link>
                      <Link to="/register" onClick={() => setMobileOpen(false)} className="flex-1 text-center px-3 py-2 rounded-md bg-[#315C75] text-white text-sm font-medium">
                        Get started
                      </Link>
                    </>
                  )}
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </header>

      {/* Main Content with gentle page entrance */}
      <motion.main
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.28, ease: 'easeOut' }}
        className="flex-1"
      >
        {children}
      </motion.main>

      {/* Professional Footer */}
      <footer className="bg-white border-t border-[#E5E7EB] mt-16">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 grid grid-cols-1 md:grid-cols-4 gap-8 text-sm">
          <div className="space-y-2.5">
            <div className="flex items-center gap-2">
              <div className="w-7 h-7 rounded-md bg-[#315C75] text-white flex items-center justify-center font-bold text-xs">T</div>
              <span className="font-semibold text-[#20252D]">Talentra</span>
            </div>
            <p className="text-xs text-[#667085] leading-relaxed">
              Enterprise recruitment, multi-tenant workforce management, and role-based analytics platform powered by PostgreSQL 18.
            </p>
          </div>
          <div>
            <h4 className="font-semibold text-[#20252D] text-xs uppercase tracking-wider mb-3">Explore</h4>
            <ul className="space-y-2 text-xs text-[#667085]">
              <li><Link to="/jobs" className="hover:text-[#315C75]">Browse Jobs</Link></li>
              <li><Link to="/companies" className="hover:text-[#315C75]">Companies & Employers</Link></li>
              <li><Link to="/talent" className="hover:text-[#315C75]">Talent Directory</Link></li>
            </ul>
          </div>
          <div>
            <h4 className="font-semibold text-[#20252D] text-xs uppercase tracking-wider mb-3">Onboarding</h4>
            <ul className="space-y-2 text-xs text-[#667085]">
              <li><Link to="/register" className="hover:text-[#315C75]">Candidate Sign Up</Link></li>
              <li><Link to="/organisation/onboarding" className="hover:text-[#315C75]">Register Organisation</Link></li>
              <li><Link to="/consultancy/onboarding" className="hover:text-[#315C75]">Register Consultancy</Link></li>
            </ul>
          </div>
          <div>
            <h4 className="font-semibold text-[#20252D] text-xs uppercase tracking-wider mb-3">Workspaces</h4>
            <ul className="space-y-2 text-xs text-[#667085]">
              <li><Link to="/login" className="hover:text-[#315C75]">Role-Based Sign In</Link></li>
              <li><Link to="/forgot-password" className="hover:text-[#315C75]">Reset Password</Link></li>
            </ul>
          </div>
        </div>
        <div className="border-t border-[#E5E7EB] py-4 px-4 text-center text-[11px] text-[#98A2B3]">
          © {new Date().getFullYear()} Talentra Enterprise Recruitment & Workforce Management Platform.
        </div>
      </footer>
    </div>
  );
}
