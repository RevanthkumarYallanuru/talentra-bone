import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import {
  Search,
  Briefcase,
  Building2,
  Users,
  ArrowRight,
  CheckCircle2,
  Sparkles,
  TrendingUp,
  ShieldCheck,
  UserCheck,
  Handshake,
} from 'lucide-react';
import { apiRequest } from '../../lib/api';
import { PortalLayout } from '../../components/portal/PortalLayout';

interface StatsResponse {
  data: {
    stats: {
      total_jobs: string;
      total_candidates: string;
      total_organisations: string;
      total_consultancies: string;
      total_applications: string;
    };
    featuredJobs: Array<{
      id: string;
      title: string;
      min_salary: string | null;
      max_salary: string | null;
      min_experience_years: string | null;
      max_experience_years: string | null;
      is_open_to_consultants: boolean;
      organisation_id: string;
      organisation_name: string;
      verification_status_id: string;
    }>;
    featuredOrganisations: Array<{
      id: string;
      name: string;
      description: string | null;
      open_jobs: number;
      verification_status_id: string;
    }>;
  };
}

function fmtCompact(val: string | number | undefined): string {
  const n = Number(val || 0);
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M+`;
  if (n >= 1_000) return `${Math.round(n / 1_000).toLocaleString()}K+`;
  return n.toLocaleString();
}

const fadeUp = {
  initial: { opacity: 0, y: 18 },
  whileInView: { opacity: 1, y: 0 },
  viewport: { once: true, amount: 0.2 },
  transition: { duration: 0.45, ease: 'easeOut' as const },
};

export function HomePage() {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');

  const { data } = useQuery({
    queryKey: ['public-home-stats'],
    queryFn: () => apiRequest<StatsResponse>('/public/stats'),
    staleTime: 60_000,
  });

  const stats = data?.data.stats;
  const featuredJobs = data?.data.featuredJobs ?? [];
  const featuredOrgs = data?.data.featuredOrganisations ?? [];

  const handleSearch = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    navigate(trimmed ? `/jobs?q=${encodeURIComponent(trimmed)}` : '/jobs');
  };

  return (
    <PortalLayout>
      {/* Hero Section */}
      <section className="portal-grid-bg border-b border-[#E5E7EB]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 pt-16 pb-20 lg:pt-24 lg:pb-24">
          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5 }}
            className="max-w-3xl mx-auto text-center space-y-6"
          >
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white border border-[#E5E7EB] text-xs font-medium text-[#315C75] shadow-xs">
              <Sparkles className="w-3.5 h-3.5" />
              Enterprise Recruitment & Workforce Management
            </div>

            <h1 className="text-4xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-[#20252D] leading-[1.08]">
              Connect top talent with{' '}
              <span className="text-[#315C75]">verified organisations</span>
            </h1>

            <p className="text-base sm:text-lg text-[#667085] max-w-2xl mx-auto leading-relaxed">
              Explore live job openings, inspect company profiles, discover skilled professionals,
              and run end-to-end hiring pipelines in one unified platform.
            </p>

            {/* Search Bar */}
            <form
              onSubmit={handleSearch}
              className="max-w-2xl mx-auto flex flex-col sm:flex-row gap-2 bg-white p-2 rounded-xl border border-[#E5E7EB] shadow-sm focus-within:border-[#315C75] transition-colors"
            >
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-[#98A2B3] absolute left-3.5 top-1/2 -translate-y-1/2" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search job title, role, or company name..."
                  className="w-full pl-10 pr-3 py-2.5 text-sm text-[#20252D] bg-transparent outline-none"
                />
              </div>
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-2 px-6 py-2.5 rounded-lg bg-[#315C75] text-white text-sm font-medium hover:bg-[#274B60] transition-colors cursor-pointer"
              >
                Search Jobs <ArrowRight className="w-4 h-4" />
              </button>
            </form>

            {/* Quick Links */}
            <div className="flex flex-wrap items-center justify-center gap-4 text-xs text-[#667085] pt-1">
              <span>Quick explore:</span>
              <Link to="/jobs" className="font-medium text-[#315C75] hover:underline">Open Positions</Link>
              <Link to="/companies" className="font-medium text-[#315C75] hover:underline">Top Employers</Link>
              <Link to="/organisation/onboarding" className="font-medium text-[#527F83] hover:underline">Hire with Talentra</Link>
            </div>
          </motion.div>

          {/* Live Metric Strip */}
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, delay: 0.15 }}
            className="mt-14 grid grid-cols-2 lg:grid-cols-4 gap-4 max-w-5xl mx-auto"
          >
            {[
              { label: 'Active Job Openings', val: fmtCompact(stats?.total_jobs), icon: Briefcase },
              { label: 'Registered Candidates', val: fmtCompact(stats?.total_candidates), icon: Users },
              { label: 'Employer Organisations', val: fmtCompact(stats?.total_organisations), icon: Building2 },
              { label: 'Applications Processed', val: fmtCompact(stats?.total_applications), icon: TrendingUp },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.label}
                  className="bg-white/95 border border-[#E5E7EB] rounded-xl p-5 text-center hover:border-[#315C75]/40 hover:shadow-sm transition-all"
                >
                  <Icon className="w-5 h-5 text-[#315C75] mx-auto mb-2" />
                  <div className="text-2xl sm:text-3xl font-bold text-[#20252D] tracking-tight">
                    {stats ? item.val : '—'}
                  </div>
                  <div className="text-xs text-[#667085] mt-1">{item.label}</div>
                </div>
              );
            })}
          </motion.div>
        </div>
      </section>

      {/* Featured Jobs */}
      <section id="featured-jobs" className="max-w-7xl mx-auto px-4 sm:px-6 py-16">
        <motion.div {...fadeUp} className="flex flex-wrap items-end justify-between gap-4 mb-8">
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-[#20252D]">Featured Job Openings</h2>
            <p className="text-sm text-[#667085] mt-1">Explore the latest open positions across verified employers.</p>
          </div>
          <Link to="/jobs" className="inline-flex items-center gap-1.5 text-sm font-medium text-[#315C75] hover:underline">
            View all jobs <ArrowRight className="w-4 h-4" />
          </Link>
        </motion.div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {featuredJobs.map((job, idx) => (
            <motion.div
              key={job.id}
              initial={{ opacity: 0, y: 14 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true }}
              transition={{ duration: 0.35, delay: idx * 0.05 }}
            >
              <Link
                to={`/jobs/${job.id}`}
                className="block h-full bg-white border border-[#E5E7EB] rounded-xl p-5 hover:border-[#315C75] hover:shadow-md transition-all group"
              >
                <div className="flex items-start justify-between gap-2 mb-3">
                  <div className="w-10 h-10 rounded-lg bg-[#315C75]/10 text-[#315C75] flex items-center justify-center font-semibold text-sm shrink-0">
                    {job.organisation_name.slice(0, 2).toUpperCase()}
                  </div>
                  {job.is_open_to_consultants && (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#527F83]/10 text-[#527F83]">
                      Consultant Open
                    </span>
                  )}
                </div>
                <h3 className="text-sm font-semibold text-[#20252D] group-hover:text-[#315C75] transition-colors line-clamp-1">
                  {job.title}
                </h3>
                <p className="text-xs text-[#667085] mt-1 flex items-center gap-1">
                  {job.organisation_name}
                  {String(job.verification_status_id) === '1' && <CheckCircle2 className="w-3.5 h-3.5 text-[#23845B]" />}
                </p>
                <div className="mt-4 pt-3 border-t border-[#E5E7EB] flex items-center justify-between text-[11px] text-[#667085]">
                  <span>
                    {job.min_experience_years != null
                      ? `${job.min_experience_years}–${job.max_experience_years ?? '+'} yrs`
                      : 'Experience flexible'}
                  </span>
                  <span className="font-medium text-[#315C75] inline-flex items-center gap-1">
                    View Role <ArrowRight className="w-3 h-3 transition-transform group-hover:translate-x-0.5" />
                  </span>
                </div>
              </Link>
            </motion.div>
          ))}
        </div>
      </section>

      {/* Top Hiring Companies */}
      <section className="bg-white border-y border-[#E5E7EB]">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-16">
          <motion.div {...fadeUp} className="flex flex-wrap items-end justify-between gap-4 mb-8">
            <div>
              <h2 className="text-2xl font-bold tracking-tight text-[#20252D]">Top Hiring Organisations</h2>
              <p className="text-sm text-[#667085] mt-1">Browse verified employer profiles and explore their open roles.</p>
            </div>
            <Link to="/companies" className="inline-flex items-center gap-1.5 text-sm font-medium text-[#315C75] hover:underline">
              Explore all companies <ArrowRight className="w-4 h-4" />
            </Link>
          </motion.div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {featuredOrgs.map((org, idx) => (
              <motion.div
                key={org.id}
                initial={{ opacity: 0, y: 14 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true }}
                transition={{ duration: 0.35, delay: idx * 0.05 }}
              >
                <Link
                  to={`/companies/${org.id}`}
                  className="block h-full bg-[#F7F8FA] border border-[#E5E7EB] rounded-xl p-5 hover:bg-white hover:border-[#315C75] hover:shadow-sm transition-all group"
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-lg bg-[#315C75] text-white flex items-center justify-center font-semibold text-sm shrink-0">
                        {org.name.slice(0, 2).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-[#20252D] truncate flex items-center gap-1">
                          {org.name}
                          {String(org.verification_status_id) === '1' && <CheckCircle2 className="w-3.5 h-3.5 text-[#23845B] shrink-0" />}
                        </div>
                        <div className="text-xs text-[#667085]">{org.open_jobs} open positions</div>
                      </div>
                    </div>
                    <ArrowRight className="w-4 h-4 text-[#98A2B3] group-hover:text-[#315C75] group-hover:translate-x-0.5 transition-all shrink-0" />
                  </div>
                </Link>
              </motion.div>
            ))}
          </div>
        </div>
      </section>

      {/* Workforce Management Capabilities */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 py-16">
        <motion.div {...fadeUp} className="text-center max-w-2xl mx-auto mb-12">
          <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#20252D]">
            One platform for every workforce role
          </h2>
          <p className="text-sm text-[#667085] mt-2">
            Dedicated, RLS-isolated dashboards for candidates, employers, recruiters, consultants, and platform admins.
          </p>
        </motion.div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            { icon: UserCheck, title: 'For Candidates', desc: 'Build your profile, showcase skills, track interviews, and apply to verified organisations.', link: '/register', cta: 'Create Profile' },
            { icon: Building2, title: 'For Organisations', desc: 'Manage employees, recruiters, licences, hiring pipelines, and tenant-scoped analytics.', link: '/organisation/onboarding', cta: 'Onboard Company' },
            { icon: ShieldCheck, title: 'For Recruiters', desc: 'Track assigned roles, shortlist candidates, coordinate interviews, and close hires faster.', link: '/login', cta: 'Recruiter Login' },
            { icon: Handshake, title: 'For Consultancies', desc: 'Connect with client organisations, manage sourcing requests, and track placements.', link: '/consultancy/onboarding', cta: 'Partner With Us' },
          ].map((card, idx) => {
            const Icon = card.icon;
            return (
              <motion.div
                key={card.title}
                initial={{ opacity: 0, y: 16 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true }}
                transition={{ duration: 0.35, delay: idx * 0.06 }}
                className="bg-white border border-[#E5E7EB] rounded-xl p-6 flex flex-col hover:border-[#315C75]/50 hover:shadow-sm transition-all"
              >
                <div className="w-10 h-10 rounded-lg bg-[#315C75]/10 text-[#315C75] flex items-center justify-center mb-4">
                  <Icon className="w-5 h-5" />
                </div>
                <h3 className="text-sm font-semibold text-[#20252D]">{card.title}</h3>
                <p className="text-xs text-[#667085] leading-relaxed mt-2 flex-1">{card.desc}</p>
                <Link to={card.link} className="mt-5 inline-flex items-center gap-1.5 text-xs font-semibold text-[#315C75] hover:underline">
                  {card.cta} <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </motion.div>
            );
          })}
        </div>
      </section>

      {/* Bottom CTA Banner */}
      <section className="max-w-7xl mx-auto px-4 sm:px-6 pb-8">
        <motion.div
          {...fadeUp}
          className="rounded-2xl bg-[#315C75] text-white p-8 sm:p-12 flex flex-col lg:flex-row items-center justify-between gap-6"
        >
          <div className="max-w-xl text-center lg:text-left">
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight">Ready to build your career or hiring team?</h2>
            <p className="text-sm text-white/80 mt-2">
              Join Talentra today for role-based dashboards, verified organisations, and real-time analytics.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Link to="/jobs" className="px-5 py-2.5 rounded-lg bg-white text-[#315C75] text-sm font-semibold hover:bg-[#F7F8FA] transition-colors">
              Browse Jobs
            </Link>
            <Link to="/register" className="px-5 py-2.5 rounded-lg border border-white/40 text-white text-sm font-semibold hover:bg-white/10 transition-colors">
              Create Free Account
            </Link>
          </div>
        </motion.div>
      </section>
    </PortalLayout>
  );
}
