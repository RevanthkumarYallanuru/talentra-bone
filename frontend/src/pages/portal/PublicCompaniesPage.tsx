import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { Search, Building2, CheckCircle2, Globe, ArrowLeft, ArrowRight, Briefcase } from 'lucide-react';
import { apiRequest } from '../../lib/api';
import { PortalLayout } from '../../components/portal/PortalLayout';
import { PaginationBar, LoadingSkeleton, ErrorState, EmptyState } from '../../components/ui/primitives';

interface OrgItem {
  id: string;
  name: string;
  description: string | null;
  website_url: string | null;
  organisation_type_id: string;
  verification_status_id: string;
  open_jobs: number;
}

export function PublicCompaniesPage() {
  const [searchInput, setSearchInput] = useState('');
  const [appliedQ, setAppliedQ] = useState('');
  const [typeFilter, setTypeFilter] = useState<'ALL' | 'EMPLOYER' | 'CONSULTANCY'>('ALL');
  const [page, setPage] = useState(1);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['public-orgs', appliedQ, typeFilter, page],
    queryFn: () =>
      apiRequest<{
        rows: OrgItem[];
        page: number;
        totalCount: number;
        totalPages: number;
        hasPrev: boolean;
        hasMore: boolean;
      }>(`/public/organisations?page=${page}&limit=12&q=${encodeURIComponent(appliedQ)}&type=${typeFilter === 'ALL' ? '' : typeFilter}`),
  });

  return (
    <PortalLayout>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-[#20252D]">Companies & Organisations</h1>
            <p className="text-sm text-[#667085] mt-1">
              {data ? `${data.totalCount.toLocaleString()} organisations on Talentra.` : 'Explore verified employers and staffing consultancies.'}
            </p>
          </div>
          <div className="inline-flex rounded-lg border border-[#E5E7EB] bg-white p-0.5 text-xs">
            {(['ALL', 'EMPLOYER', 'CONSULTANCY'] as const).map((t) => (
              <button
                key={t}
                onClick={() => {
                  setTypeFilter(t);
                  setPage(1);
                }}
                className={`px-3 py-1.5 rounded-md font-medium ${typeFilter === t ? 'bg-[#315C75] text-white' : 'text-[#667085]'}`}
              >
                {t === 'ALL' ? 'All' : t === 'EMPLOYER' ? 'Employers' : 'Consultancies'}
              </button>
            ))}
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setAppliedQ(searchInput.trim());
          }}
          className="flex flex-col sm:flex-row gap-2 bg-white p-2 rounded-xl border border-[#E5E7EB] shadow-xs"
        >
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[#98A2B3] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search organisation or consultancy name..."
              className="w-full pl-10 pr-3 py-2 text-sm text-[#20252D] outline-none"
            />
          </div>
          <button type="submit" className="px-5 py-2 rounded-lg bg-[#315C75] text-white text-sm font-medium hover:bg-[#274B60]">
            Search
          </button>
        </form>

        {isLoading && <LoadingSkeleton rows={6} />}
        {error && <ErrorState message={(error as Error).message} onRetry={() => refetch()} />}
        {data && data.rows.length === 0 && (
          <EmptyState title="No organisations found" description="Try broadening your search." icon={<Building2 className="w-6 h-6" />} />
        )}

        {data && data.rows.length > 0 && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {data.rows.map((org, idx) => (
                <motion.div
                  key={org.id}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.25, delay: Math.min(idx * 0.03, 0.25) }}
                >
                  <Link
                    to={`/companies/${org.id}`}
                    className="block h-full bg-white border border-[#E5E7EB] rounded-xl p-5 hover:border-[#315C75] hover:shadow-md transition-all group"
                  >
                    <div className="flex items-start gap-3">
                      <div className="w-11 h-11 rounded-lg bg-[#315C75] text-white flex items-center justify-center font-semibold text-sm shrink-0">
                        {org.name.slice(0, 2).toUpperCase()}
                      </div>
                      <div className="min-w-0 flex-1">
                        <h2 className="text-sm font-semibold text-[#20252D] group-hover:text-[#315C75] truncate flex items-center gap-1">
                          {org.name}
                          {String(org.verification_status_id) === '1' && <CheckCircle2 className="w-3.5 h-3.5 text-[#23845B] shrink-0" />}
                        </h2>
                        <p className="text-[11px] text-[#667085] mt-0.5">
                          {String(org.organisation_type_id) === '3' ? 'Consultancy' : 'Employer Organisation'}
                        </p>
                      </div>
                    </div>
                    <p className="text-xs text-[#667085] mt-3 line-clamp-2 min-h-[32px]">
                      {org.description || 'Verified organisation collaborating on the Talentra recruitment platform.'}
                    </p>
                    <div className="mt-4 pt-3 border-t border-[#E5E7EB] flex items-center justify-between text-xs">
                      <span className="font-medium text-[#20252D]">{org.open_jobs} open roles</span>
                      <span className="text-[#315C75] font-medium inline-flex items-center gap-1">
                        View Profile <ArrowRight className="w-3 h-3" />
                      </span>
                    </div>
                  </Link>
                </motion.div>
              ))}
            </div>

            <div className="bg-white border border-[#E5E7EB] rounded-xl overflow-hidden">
              <PaginationBar
                page={data.page}
                totalPages={data.totalPages}
                totalCount={data.totalCount}
                hasPrev={data.hasPrev}
                hasMore={data.hasMore}
                onPrev={() => setPage((p) => Math.max(1, p - 1))}
                onNext={() => setPage((p) => p + 1)}
              />
            </div>
          </div>
        )}
      </div>
    </PortalLayout>
  );
}

export function PublicCompanyDetailPage() {
  const { id } = useParams();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['public-org-detail', id],
    queryFn: () =>
      apiRequest<{
        data: {
          organisation: OrgItem & { organisation_name: string };
          jobs: Array<{
            id: string;
            title: string;
            min_experience_years: string | null;
            max_experience_years: string | null;
            published_at: string | null;
          }>;
        };
      }>(`/public/organisations/${id}`),
  });

  return (
    <PortalLayout>
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-10 space-y-6">
        <Link to="/companies" className="inline-flex items-center gap-1.5 text-xs font-medium text-[#667085] hover:text-[#315C75]">
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Companies
        </Link>

        {isLoading && <LoadingSkeleton rows={6} />}
        {error && <ErrorState message={(error as Error).message} onRetry={() => refetch()} />}
        {data && (
          <div className="space-y-6">
            <div className="bg-white border border-[#E5E7EB] rounded-xl p-6 sm:p-8 flex flex-col sm:flex-row items-start gap-5">
              <div className="w-16 h-16 rounded-xl bg-[#315C75] text-white flex items-center justify-center font-bold text-xl shrink-0">
                {data.data.organisation.name.slice(0, 2).toUpperCase()}
              </div>
              <div className="flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-2xl font-bold text-[#20252D]">{data.data.organisation.name}</h1>
                  {String(data.data.organisation.verification_status_id) === '1' && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#23845B]/10 text-[#23845B] text-[11px] font-medium">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Verified
                    </span>
                  )}
                </div>
                <p className="text-sm text-[#667085] leading-relaxed">
                  {data.data.organisation.description || 'Enterprise organisation operating on Talentra.'}
                </p>
                {data.data.organisation.website_url && (
                  <a
                    href={data.data.organisation.website_url.startsWith('http') ? data.data.organisation.website_url : `https://${data.data.organisation.website_url}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[#315C75] hover:underline pt-1"
                  >
                    <Globe className="w-3.5 h-3.5" /> {data.data.organisation.website_url}
                  </a>
                )}
              </div>
            </div>

            <div className="space-y-3">
              <h2 className="text-lg font-bold text-[#20252D]">Open Roles ({data.data.jobs.length})</h2>
              {data.data.jobs.length === 0 ? (
                <EmptyState title="No open positions right now" description="Check back later for new job postings from this organisation." icon={<Briefcase className="w-6 h-6" />} />
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {data.data.jobs.map((j) => (
                    <Link key={j.id} to={`/jobs/${j.id}`} className="bg-white border border-[#E5E7EB] rounded-xl p-4 hover:border-[#315C75] hover:shadow-sm transition-all flex items-center justify-between">
                      <div>
                        <div className="text-sm font-semibold text-[#20252D]">{j.title}</div>
                        <div className="text-xs text-[#667085] mt-0.5">{j.min_experience_years ?? 0}–{j.max_experience_years ?? '+'} yrs exp</div>
                      </div>
                      <ArrowRight className="w-4 h-4 text-[#315C75]" />
                    </Link>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </PortalLayout>
  );
}
