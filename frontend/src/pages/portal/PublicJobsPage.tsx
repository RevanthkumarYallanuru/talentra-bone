import { useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { Search, Briefcase, CheckCircle2, ArrowLeft, ArrowRight, Building2, Clock, Sparkles, Bookmark } from 'lucide-react';
import { apiRequest } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { PortalLayout } from '../../components/portal/PortalLayout';
import { PaginationBar, LoadingSkeleton, ErrorState, EmptyState } from '../../components/ui/primitives';

interface JobItem {
  id: string;
  reference_code: string | null;
  title: string;
  min_salary: string | null;
  max_salary: string | null;
  min_experience_years: string | null;
  max_experience_years: string | null;
  published_at: string | null;
  is_open_to_consultants: boolean;
  organisation_id: string;
  organisation_name: string;
  verification_status_id: string;
}

export function PublicJobsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const initialQ = searchParams.get('q') || '';
  const [searchInput, setSearchInput] = useState(initialQ);
  const [appliedQ, setAppliedQ] = useState(initialQ);
  const [consultantsOnly, setConsultantsOnly] = useState(false);
  const [page, setPage] = useState(1);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['public-jobs', appliedQ, consultantsOnly, page],
    queryFn: () =>
      apiRequest<{
        rows: JobItem[];
        page: number;
        totalCount: number;
        totalPages: number;
        hasPrev: boolean;
        hasMore: boolean;
      }>(`/public/jobs?page=${page}&limit=12&q=${encodeURIComponent(appliedQ)}&consultants=${consultantsOnly}`),
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    setAppliedQ(searchInput.trim());
    if (searchInput.trim()) setSearchParams({ q: searchInput.trim() });
    else setSearchParams({});
  };

  return (
    <PortalLayout>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-[#20252D]">Explore Jobs</h1>
            <p className="text-sm text-[#667085] mt-1">
              {data ? `${data.totalCount.toLocaleString()} open positions across verified organisations.` : 'Discover your next career opportunity.'}
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-xs font-medium text-[#20252D] bg-white border border-[#E5E7EB] px-3 py-2 rounded-lg cursor-pointer">
            <input
              type="checkbox"
              checked={consultantsOnly}
              onChange={(e) => {
                setConsultantsOnly(e.target.checked);
                setPage(1);
              }}
            />
            Open to Consultants only
          </label>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col sm:flex-row gap-2 bg-white p-2 rounded-xl border border-[#E5E7EB] shadow-xs">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[#98A2B3] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search by job title or organisation name..."
              className="w-full pl-10 pr-3 py-2 text-sm text-[#20252D] outline-none"
            />
          </div>
          <button type="submit" className="px-5 py-2 rounded-lg bg-[#315C75] text-white text-sm font-medium hover:bg-[#274B60] transition-colors">
            Search
          </button>
        </form>

        {isLoading && <LoadingSkeleton rows={6} />}
        {error && <ErrorState message={(error as Error).message} onRetry={() => refetch()} />}
        {data && data.rows.length === 0 && (
          <EmptyState title="No jobs matched your search" description="Try another keyword or clear your filters." icon={<Briefcase className="w-6 h-6" />} />
        )}

        {data && data.rows.length > 0 && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {data.rows.map((job, idx) => (
                <motion.div
                  key={job.id}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.25, delay: Math.min(idx * 0.03, 0.25) }}
                >
                  <Link
                    to={`/jobs/${job.id}`}
                    className="block h-full bg-white border border-[#E5E7EB] rounded-xl p-5 hover:border-[#315C75] hover:shadow-md transition-all group"
                  >
                    <div className="flex items-start justify-between gap-2 mb-3">
                      <div className="w-9 h-9 rounded-lg bg-[#315C75]/10 text-[#315C75] flex items-center justify-center font-semibold text-xs">
                        {job.organisation_name.slice(0, 2).toUpperCase()}
                      </div>
                      {job.is_open_to_consultants && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#527F83]/10 text-[#527F83]">
                          Consultant Open
                        </span>
                      )}
                    </div>
                    <h2 className="text-sm font-semibold text-[#20252D] group-hover:text-[#315C75] line-clamp-1">{job.title}</h2>
                    <p className="text-xs text-[#667085] mt-1 flex items-center gap-1">
                      {job.organisation_name}
                      {String(job.verification_status_id) === '1' && <CheckCircle2 className="w-3.5 h-3.5 text-[#23845B]" />}
                    </p>
                    <div className="mt-4 pt-3 border-t border-[#E5E7EB] flex items-center justify-between text-[11px] text-[#667085]">
                      <span>
                        {job.min_experience_years != null
                          ? `${job.min_experience_years}–${job.max_experience_years ?? '+'} yrs exp`
                          : 'Flexible exp'}
                      </span>
                      <span className="text-[#315C75] font-medium inline-flex items-center gap-1">
                        Details <ArrowRight className="w-3 h-3" />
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

export function PublicJobDetailPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const isCandidate = user?.roleCode === 'CANDIDATE' || user?.roleCode === 'GIG_WORKER';
  const [applyOpen, setApplyOpen] = useState(false);
  const [coverLetter, setCoverLetter] = useState('');
  const [resumeVersionId, setResumeVersionId] = useState<string>('');
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['public-job-detail', id],
    queryFn: () =>
      apiRequest<{
        data: {
          job: JobItem & { description: string | null; organisation_description: string | null; website_url: string | null };
          moreFromOrganisation: Array<{ id: string; title: string; min_experience_years: string | null; max_experience_years: string | null }>;
        };
      }>(`/public/jobs/${id}`),
  });

  const { data: profileData } = useQuery({
    queryKey: ['candidate-full-profile'],
    queryFn: () => apiRequest<{ data: { resumes: Array<{ id: string; title: string; is_primary: boolean; latest_version_id: string | null; version_number: number | null }> } }>('/candidate/full-profile'),
    enabled: Boolean(isCandidate && applyOpen),
  });

  const handleSave = async () => {
    setActionErr(null);
    try {
      await apiRequest(`/candidate/bookmarks/${id}`, { method: 'POST' });
      setActionMsg('Job saved to Saved Jobs.');
    } catch (e) {
      setActionErr((e as Error).message);
    }
  };

  const handleApply = async (e: React.FormEvent) => {
    e.preventDefault();
    setActionErr(null);
    try {
      await apiRequest('/applications', {
        method: 'POST',
        body: JSON.stringify({
          jobRequirementId: Number(id),
          resumeVersionId: resumeVersionId ? Number(resumeVersionId) : null,
          coverLetter: coverLetter.trim() || undefined,
        }),
      });
      setActionMsg('Application submitted! View it in My Applications.');
      setApplyOpen(false);
    } catch (e) {
      setActionErr((e as Error).message);
    }
  };

  return (
    <PortalLayout>
      <div className="max-w-5xl mx-auto px-4 sm:px-6 py-10 space-y-6">
        <Link to="/jobs" className="inline-flex items-center gap-1.5 text-xs font-medium text-[#667085] hover:text-[#315C75]">
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Jobs
        </Link>

        {isLoading && <LoadingSkeleton rows={6} />}
        {error && <ErrorState message={(error as Error).message} onRetry={() => refetch()} />}
        {data && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 bg-white border border-[#E5E7EB] rounded-xl p-6 sm:p-8 space-y-6">
              <div>
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  {data.data.job.reference_code && (
                    <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-[#F1F3F5] text-[#667085]">
                      {data.data.job.reference_code}
                    </span>
                  )}
                  {data.data.job.is_open_to_consultants && (
                    <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-[#527F83]/10 text-[#527F83]">
                      <Sparkles className="w-3 h-3" /> Open to Consultants
                    </span>
                  )}
                </div>
                <h1 className="text-2xl sm:text-3xl font-bold text-[#20252D]">{data.data.job.title}</h1>
                <Link to={`/companies/${data.data.job.organisation_id}`} className="inline-flex items-center gap-1.5 text-sm text-[#315C75] font-medium mt-2 hover:underline">
                  <Building2 className="w-4 h-4" />
                  {data.data.job.organisation_name}
                  {String(data.data.job.verification_status_id) === '1' && <CheckCircle2 className="w-4 h-4 text-[#23845B]" />}
                </Link>
              </div>

              <div className="flex flex-wrap gap-3 text-xs">
                <span className="px-3 py-1.5 rounded-lg bg-[#F7F8FA] border border-[#E5E7EB] text-[#20252D]">
                  Experience: {data.data.job.min_experience_years ?? 0}–{data.data.job.max_experience_years ?? '+'} yrs
                </span>
                {(data.data.job.min_salary || data.data.job.max_salary) && (
                  <span className="px-3 py-1.5 rounded-lg bg-[#F7F8FA] border border-[#E5E7EB] text-[#20252D]">
                    Compensation: {data.data.job.min_salary ? Number(data.data.job.min_salary).toLocaleString() : '—'} – {data.data.job.max_salary ? Number(data.data.job.max_salary).toLocaleString() : '—'}
                  </span>
                )}
                {data.data.job.published_at && (
                  <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#F7F8FA] border border-[#E5E7EB] text-[#667085]">
                    <Clock className="w-3.5 h-3.5" />
                    Posted {new Date(data.data.job.published_at).toLocaleDateString()}
                  </span>
                )}
              </div>

              <div className="pt-4 border-t border-[#E5E7EB]">
                <h2 className="text-sm font-semibold text-[#20252D] mb-2">Role Description</h2>
                <p className="text-sm text-[#667085] leading-relaxed whitespace-pre-line">
                  {data.data.job.description || 'Detailed job description will be shared during the screening process.'}
                </p>
              </div>
            </div>

            <div className="space-y-4">
              <div className="bg-white border border-[#E5E7EB] rounded-xl p-6 space-y-4">
                <h3 className="text-sm font-semibold text-[#20252D]">Ready to apply?</h3>
                <p className="text-xs text-[#667085] leading-relaxed">
                  {isCandidate
                    ? 'Submit your application with your selected resume version and track every update live.'
                    : 'Sign in or create a candidate account to submit your application and track interview progress.'}
                </p>
                {actionMsg && <div className="text-xs p-2.5 rounded bg-[#23845B]/10 text-[#23845B] font-medium">{actionMsg}</div>}
                {actionErr && <div className="text-xs p-2.5 rounded bg-[#C24141]/10 text-[#C24141] font-medium">{actionErr}</div>}

                {isCandidate ? (
                  <>
                    {!applyOpen ? (
                      <button onClick={() => setApplyOpen(true)} className="block text-center w-full py-2.5 rounded-lg bg-[#315C75] text-white text-sm font-medium hover:bg-[#274B60] transition-colors">
                        Apply Now
                      </button>
                    ) : (
                      <form onSubmit={handleApply} className="space-y-3 text-xs pt-2 border-t border-[#E5E7EB]">
                        <select value={resumeVersionId} onChange={(e) => setResumeVersionId(e.target.value)} className="w-full px-2.5 py-2 border border-[#E5E7EB] rounded-md">
                          <option value="">Default / No resume attached</option>
                          {(profileData?.data?.resumes || []).filter((r) => r.latest_version_id).map((r) => (
                            <option key={r.id} value={r.latest_version_id!}>
                              {r.title} (v{r.version_number || 1}){r.is_primary ? ' · Primary' : ''}
                            </option>
                          ))}
                        </select>
                        <textarea value={coverLetter} onChange={(e) => setCoverLetter(e.target.value)} rows={3} placeholder="Optional cover letter..." className="w-full px-2.5 py-2 border border-[#E5E7EB] rounded-md" />
                        <div className="flex gap-2">
                          <button type="submit" className="flex-1 py-2 rounded-md bg-[#315C75] text-white font-medium">Submit Application</button>
                          <button type="button" onClick={() => setApplyOpen(false)} className="px-3 py-2 rounded-md border border-[#E5E7EB]">Cancel</button>
                        </div>
                      </form>
                    )}
                    <button onClick={handleSave} className="w-full inline-flex items-center justify-center gap-1.5 py-2 rounded-lg border border-[#E5E7EB] text-xs font-medium text-[#20252D] hover:bg-[#F7F8FA]">
                      <Bookmark className="w-3.5 h-3.5" /> Save Job
                    </button>
                  </>
                ) : (
                  <Link to="/register" className="block text-center w-full py-2.5 rounded-lg bg-[#315C75] text-white text-sm font-medium hover:bg-[#274B60] transition-colors">
                    Apply with Talentra
                  </Link>
                )}
                <Link to={`/companies/${data.data.job.organisation_id}`} className="block text-center w-full py-2 rounded-lg border border-[#E5E7EB] text-xs font-medium text-[#20252D] hover:bg-[#F7F8FA]">
                  View Company Profile
                </Link>
              </div>

              {data.data.moreFromOrganisation.length > 0 && (
                <div className="bg-white border border-[#E5E7EB] rounded-xl p-5 space-y-3">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[#667085]">More at this company</h3>
                  <ul className="space-y-2">
                    {data.data.moreFromOrganisation.map((m) => (
                      <li key={m.id}>
                        <Link to={`/jobs/${m.id}`} className="block p-2.5 rounded-lg border border-[#E5E7EB] hover:border-[#315C75] transition-colors">
                          <div className="text-xs font-semibold text-[#20252D] line-clamp-1">{m.title}</div>
                          <div className="text-[11px] text-[#667085] mt-0.5">{m.min_experience_years ?? 0}–{m.max_experience_years ?? '+'} yrs exp</div>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </PortalLayout>
  );
}
