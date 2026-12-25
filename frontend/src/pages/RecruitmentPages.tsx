import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Briefcase, FileText, Calendar, Search, CheckCircle2, XCircle, Plus } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { PageHeader, StatusBadge, LoadingSkeleton, ErrorState, EmptyState, PaginationBar } from '../components/ui/primitives';

interface JobRow {
  id: string;
  reference_code: string;
  title: string;
  organisation_name: string;
  job_status: string;
  min_salary: string | null;
  max_salary: string | null;
  published_at: string | null;
}

export function JobsListPage() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const canCreate = user?.roleCode === 'ACCOUNT_ADMIN' || user?.roleCode === 'SYSTEM_ADMIN';
  const canManageStatus = canCreate || user?.roleCode === 'RECRUITER';

  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [showModal, setShowModal] = useState(false);
  const [assignJobId, setAssignJobId] = useState<string | null>(null);
  const [recEmail, setRecEmail] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [form, setForm] = useState({
    title: '',
    description: '',
    minSalary: '',
    maxSalary: '',
    minExperienceYears: '0',
    maxExperienceYears: '5',
    isOpenToConsultants: true,
    publishNow: true,
  });

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['jobs', search, page],
    queryFn: () => {
      const qs = new URLSearchParams({ limit: '25', page: String(page) });
      if (search.trim()) qs.set('search', search.trim());
      return apiRequest<{
        data: JobRow[];
        pagination: { page: number; totalCount: number; totalPages: number; hasPrev: boolean; hasMore: boolean };
      }>(`/jobs?${qs.toString()}`);
    },
  });

  const createJob = useMutation({
    mutationFn: () =>
      apiRequest('/jobs', {
        method: 'POST',
        body: JSON.stringify({
          title: form.title,
          description: form.description,
          minSalary: form.minSalary ? Number(form.minSalary) : null,
          maxSalary: form.maxSalary ? Number(form.maxSalary) : null,
          minExperienceYears: form.minExperienceYears ? Number(form.minExperienceYears) : null,
          maxExperienceYears: form.maxExperienceYears ? Number(form.maxExperienceYears) : null,
          isOpenToConsultants: form.isOpenToConsultants,
          publishNow: form.publishNow,
        }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['jobs'] });
      setShowModal(false);
      setForm({ title: '', description: '', minSalary: '', maxSalary: '', minExperienceYears: '0', maxExperienceYears: '5', isOpenToConsultants: true, publishNow: true });
      setNotice('Job posted and published.');
      setTimeout(() => setNotice(null), 4000);
    },
  });

  const setJobStatus = useMutation({
    mutationFn: ({ id, statusCode }: { id: string; statusCode: 'OPEN' | 'PAUSED' | 'CLOSED' }) =>
      apiRequest(`/jobs/${id}/status`, { method: 'PATCH', body: JSON.stringify({ statusCode }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['jobs'] }),
  });

  const assignRecruiter = useMutation({
    mutationFn: ({ id, email }: { id: string; email: string }) =>
      apiRequest(`/jobs/${id}/recruiters`, { method: 'POST', body: JSON.stringify({ recruiterEmail: email }) }),
    onSuccess: () => {
      setAssignJobId(null);
      setRecEmail('');
      setNotice('Recruiter assigned to job.');
      setTimeout(() => setNotice(null), 4000);
    },
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Job Requirements"
        description="Manage and publish job openings for your organisation."
        actions={
          canCreate ? (
            <button
              onClick={() => setShowModal((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#315C75] text-white text-xs font-medium hover:bg-[#274B60]"
            >
              <Plus className="w-3.5 h-3.5" /> Post New Job
            </button>
          ) : undefined
        }
      />

      {notice && <div className="px-4 py-2 rounded-md bg-[#23845B]/10 text-[#23845B] text-xs font-medium">{notice}</div>}

      {showModal && (
        <div className="bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-3 text-xs">
          <div className="font-semibold text-sm text-[#20252D]">Post a New Job</div>
          {createJob.isError && <div className="text-[#C24141]">{(createJob.error as Error).message}</div>}
          <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Job title (e.g., Senior React Developer)" className="w-full px-3 py-2 border border-[#E5E7EB] rounded-md" />
          <textarea value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} rows={3} placeholder="Job description, responsibilities, and requirements..." className="w-full px-3 py-2 border border-[#E5E7EB] rounded-md" />
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <input type="number" value={form.minSalary} onChange={(e) => setForm({ ...form, minSalary: e.target.value })} placeholder="Min Salary" className="px-3 py-2 border border-[#E5E7EB] rounded-md" />
            <input type="number" value={form.maxSalary} onChange={(e) => setForm({ ...form, maxSalary: e.target.value })} placeholder="Max Salary" className="px-3 py-2 border border-[#E5E7EB] rounded-md" />
            <input type="number" value={form.minExperienceYears} onChange={(e) => setForm({ ...form, minExperienceYears: e.target.value })} placeholder="Min Yrs" className="px-3 py-2 border border-[#E5E7EB] rounded-md" />
            <input type="number" value={form.maxExperienceYears} onChange={(e) => setForm({ ...form, maxExperienceYears: e.target.value })} placeholder="Max Yrs" className="px-3 py-2 border border-[#E5E7EB] rounded-md" />
          </div>
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={form.isOpenToConsultants} onChange={(e) => setForm({ ...form, isOpenToConsultants: e.target.checked })} /> Open to Consultants</label>
            <label className="flex items-center gap-1.5"><input type="checkbox" checked={form.publishNow} onChange={(e) => setForm({ ...form, publishNow: e.target.checked })} /> Publish immediately</label>
          </div>
          <div className="flex gap-2">
            <button onClick={() => createJob.mutate()} disabled={!form.title || form.description.length < 10 || createJob.isPending} className="px-4 py-2 rounded-md bg-[#315C75] text-white font-medium disabled:opacity-50">
              {createJob.isPending ? 'Posting...' : 'Publish Job'}
            </button>
            <button onClick={() => setShowModal(false)} className="px-4 py-2 rounded-md border border-[#E5E7EB]">Cancel</button>
          </div>
        </div>
      )}

      <div className="relative max-w-xs">
        <Search className="w-4 h-4 text-[#98A2B3] absolute left-3 top-2.5" />
        <input
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          placeholder="Search job titles..."
          className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#315C75]"
        />
      </div>
      {isLoading && <LoadingSkeleton rows={5} />}
      {error && <ErrorState message={(error as Error).message} onRetry={() => refetch()} />}
      {data && data.data.length === 0 && (
        <EmptyState title="No jobs found" description="No authorized job requisitions match your current filter." icon={<Briefcase className="w-7 h-7" />} />
      )}
      {data && data.data.length > 0 && (
        <>
        <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-[#F1F3F5] text-[#667085] border-b border-[#E5E7EB]">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium">Reference</th>
                <th className="text-left px-4 py-2.5 font-medium">Title</th>
                <th className="text-left px-4 py-2.5 font-medium">Organisation</th>
                <th className="text-left px-4 py-2.5 font-medium">Status</th>
                {canManageStatus && <th className="text-right px-4 py-2.5 font-medium">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {data.data.map((j) => (
                <tr key={j.id} className="hover:bg-[#F7F8FA]">
                  <td className="px-4 py-3 font-mono text-[#667085]">{j.reference_code}</td>
                  <td className="px-4 py-3 font-medium text-[#20252D]">
                    <Link to={`/jobs/${j.id}`} className="hover:text-[#315C75] hover:underline">{j.title}</Link>
                  </td>
                  <td className="px-4 py-3 text-[#667085]">{j.organisation_name}</td>
                  <td className="px-4 py-3">
                    <StatusBadge variant={j.job_status === 'OPEN' ? 'success' : 'neutral'}>{j.job_status}</StatusBadge>
                  </td>
                  {canManageStatus && (
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-2">
                        {canCreate && (
                          assignJobId === j.id ? (
                            <div className="inline-flex items-center gap-1">
                              <input value={recEmail} onChange={(e) => setRecEmail(e.target.value)} placeholder="recruiter@email" className="px-2 py-0.5 border border-[#E5E7EB] rounded text-[11px] w-36" />
                              <button onClick={() => assignRecruiter.mutate({ id: j.id, email: recEmail })} className="text-[#315C75] font-medium">Save</button>
                              <button onClick={() => setAssignJobId(null)} className="text-[#98A2B3]">×</button>
                            </div>
                          ) : (
                            <button onClick={() => setAssignJobId(j.id)} className="text-[#315C75] hover:underline font-medium">Assign Recruiter</button>
                          )
                        )}
                        {j.job_status === 'OPEN' ? (
                          <button onClick={() => setJobStatus.mutate({ id: j.id, statusCode: 'CLOSED' })} className="text-[#C24141] hover:underline font-medium">Close</button>
                        ) : (
                          <button onClick={() => setJobStatus.mutate({ id: j.id, statusCode: 'OPEN' })} className="text-[#23845B] hover:underline font-medium">Reopen</button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <PaginationBar
          page={data.pagination.page}
          totalPages={data.pagination.totalPages}
          totalCount={data.pagination.totalCount}
          hasPrev={data.pagination.hasPrev}
          hasMore={data.pagination.hasMore}
          onPrev={() => setPage((p) => Math.max(1, p - 1))}
          onNext={() => setPage((p) => p + 1)}
        />
        </>
      )}
    </div>
  );
}

interface AppRow {
  id: string;
  job_requirement_id?: string;
  job_reference?: string | null;
  job_title: string;
  organisation_name: string;
  candidate_name: string;
  candidate_email?: string | null;
  assigned_recruiter?: string | null;
  status_code: string;
  status_name: string;
  applied_at: string;
  updated_at?: string;
}

export function ApplicationsPipelinePage({ canTransition = false }: { canTransition?: boolean }) {
  const qc = useQueryClient();
  const [cursorStack, setCursorStack] = useState<Array<number | null>>([null]);
  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [trackingAppId, setTrackingAppId] = useState<string | null>(null);
  const page = cursorStack.length;
  const cursorId = cursorStack[cursorStack.length - 1];

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['applications', canTransition ? 'org' : 'cand', page, cursorId, statusFilter, search, dateFrom, dateTo],
    queryFn: () => {
      const qs = new URLSearchParams({ limit: '25', page: String(page) });
      if (!canTransition) qs.set('view', 'candidate');
      if (cursorId) qs.set('cursorId', String(cursorId));
      if (statusFilter) qs.set('status', statusFilter);
      if (search.trim()) qs.set('search', search.trim());
      if (dateFrom) qs.set('dateFrom', dateFrom);
      if (dateTo) qs.set('dateTo', dateTo);
      return apiRequest<{
        data: AppRow[];
        pagination: { page: number; totalCount: number; totalPages: number; nextCursorId: number | null; hasMore: boolean };
      }>(`/applications?${qs.toString()}`);
    },
  });

  const { data: timelineData } = useQuery({
    queryKey: ['candidate-app-timeline', trackingAppId],
    queryFn: () => apiRequest<{ data: { application: any; timeline: Array<{ id: string; changed_at: string; remarks: string | null; new_status: string; new_status_code: string }> } }>(`/candidate/applications/${trackingAppId}/timeline`),
    enabled: Boolean(!canTransition && trackingAppId),
  });

  const transitionMutation = useMutation({
    mutationFn: ({ id, statusCode }: { id: string; statusCode: string }) =>
      apiRequest(`/applications/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ statusCode }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['applications'] }),
  });

  const withdrawMutation = useMutation({
    mutationFn: (id: string) => apiRequest(`/candidate/applications/${id}/withdraw`, { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['applications'] });
      qc.invalidateQueries({ queryKey: ['candidate-app-timeline', trackingAppId] });
    },
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title={canTransition ? 'Applications & Pipeline' : 'My Applications'}
        description={canTransition ? 'Review applicants, search & filter submissions, transition stages, and schedule interviews.' : 'Track every submitted application and its live status timeline.'}
      />

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-sm">
          <Search className="w-4 h-4 text-[#667085] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setCursorStack([null]);
            }}
            placeholder={canTransition ? 'Search candidate name, email, or job title...' : 'Search job title or company...'}
            className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-[#E5E7EB] rounded-md"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setCursorStack([null]);
          }}
          className="px-3 py-2 text-xs bg-white border border-[#E5E7EB] rounded-md"
        >
          <option value="">All stages</option>
          <option value="APPLIED">Applied</option>
          <option value="SHORTLISTED">Shortlisted</option>
          <option value="INTERVIEWED">Interviewed</option>
          <option value="OFFERED">Offered</option>
          <option value="HIRED">Hired</option>
          <option value="REJECTED">Rejected</option>
          <option value="WITHDRAWN">Withdrawn</option>
        </select>
        {canTransition && (
          <div className="flex items-center gap-1.5 text-xs">
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setDateFrom(e.target.value);
                setCursorStack([null]);
              }}
              aria-label="Submitted from"
              className="px-2.5 py-2 bg-white border border-[#E5E7EB] rounded-md"
            />
            <span className="text-[#98A2B3]">–</span>
            <input
              type="date"
              value={dateTo}
              onChange={(e) => {
                setDateTo(e.target.value);
                setCursorStack([null]);
              }}
              aria-label="Submitted to"
              className="px-2.5 py-2 bg-white border border-[#E5E7EB] rounded-md"
            />
          </div>
        )}
      </div>

      {isLoading && <LoadingSkeleton rows={6} />}
      {error && <ErrorState message={(error as Error).message} onRetry={() => refetch()} />}
      {data && data.data.length === 0 && (
        <EmptyState title="No applications found" description="No applications match your current scope and filters." icon={<FileText className="w-7 h-7" />} />
      )}
      {data && data.data.length > 0 && (
        <>
          <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-[#F1F3F5] text-[#667085] border-b border-[#E5E7EB]">
                <tr>
                  <th className="text-left px-4 py-2.5 font-medium">ID</th>
                  <th className="text-left px-4 py-2.5 font-medium">{canTransition ? 'Applicant' : 'Job & Company'}</th>
                  {canTransition && <th className="text-left px-4 py-2.5 font-medium">Job Title</th>}
                  {canTransition && <th className="text-left px-4 py-2.5 font-medium">Recruiter</th>}
                  <th className="text-left px-4 py-2.5 font-medium">Applied</th>
                  <th className="text-left px-4 py-2.5 font-medium">Stage</th>
                  <th className="text-right px-4 py-2.5 font-medium">{canTransition ? 'Move Stage' : 'Tracker'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB]">
                {data.data.map((a) => (
                  <tr key={a.id} className="hover:bg-[#F7F8FA]">
                    <td className="px-4 py-3 font-mono text-[#98A2B3]">#{a.id}</td>
                    <td className="px-4 py-3 font-medium text-[#20252D]">
                      {canTransition ? (
                        <div>
                          <Link to={`/recruiter/applications/${a.id}`} className="text-[#315C75] hover:underline">
                            {a.candidate_name}
                          </Link>
                          {a.candidate_email && <div className="text-[11px] text-[#667085] font-normal">{a.candidate_email}</div>}
                        </div>
                      ) : (
                        <div>
                          {a.job_requirement_id ? (
                            <Link to={`/jobs/${a.job_requirement_id}`} className="text-[#20252D] hover:text-[#315C75] hover:underline">{a.job_title}</Link>
                          ) : a.job_title}
                          <div className="text-[11px] text-[#667085]">{a.organisation_name}</div>
                        </div>
                      )}
                    </td>
                    {canTransition && (
                      <td className="px-4 py-3 text-[#20252D]">
                        <div>{a.job_title}</div>
                        {a.job_reference && <div className="text-[11px] font-mono text-[#98A2B3]">{a.job_reference}</div>}
                      </td>
                    )}
                    {canTransition && (
                      <td className="px-4 py-3 text-[#667085]">{a.assigned_recruiter || 'Unassigned'}</td>
                    )}
                    <td className="px-4 py-3 text-[#667085] font-mono text-[11px]">
                      {a.applied_at ? new Date(a.applied_at).toLocaleDateString() : '—'}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge variant={a.status_code === 'HIRED' || a.status_code === 'SHORTLISTED' ? 'success' : a.status_code === 'REJECTED' || a.status_code === 'WITHDRAWN' ? 'error' : 'info'}>
                        {a.status_name}
                      </StatusBadge>
                    </td>
                    <td className="px-4 py-3 text-right">
                      {canTransition ? (
                        <div className="inline-flex items-center gap-2">
                          <Link to={`/recruiter/applications/${a.id}`} className="text-[#315C75] hover:underline font-medium">Review</Link>
                          <select
                            defaultValue={a.status_code}
                            onChange={(e) => transitionMutation.mutate({ id: a.id, statusCode: e.target.value })}
                            className="px-2 py-1 text-[11px] bg-white border border-[#E5E7EB] rounded"
                          >
                            <option value="APPLIED">Applied</option>
                            <option value="SHORTLISTED">Shortlisted</option>
                            <option value="INTERVIEWED">Interviewed</option>
                            <option value="OFFERED">Offered</option>
                            <option value="HIRED">Hired</option>
                            <option value="REJECTED">Rejected</option>
                          </select>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-2">
                          <button onClick={() => setTrackingAppId(trackingAppId === a.id ? null : a.id)} className="text-[#315C75] hover:underline font-medium">
                            {trackingAppId === a.id ? 'Hide Timeline' : 'Track Status'}
                          </button>
                          {a.status_code !== 'WITHDRAWN' && a.status_code !== 'HIRED' && a.status_code !== 'REJECTED' && (
                            <button onClick={() => withdrawMutation.mutate(a.id)} className="text-[#C24141] hover:underline font-medium">
                              Withdraw
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {!canTransition && trackingAppId && timelineData?.data && (
            <div className="bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-[#20252D]">
                    Status Tracker — {timelineData.data.application.job_title}
                  </h3>
                  <p className="text-xs text-[#667085]">{timelineData.data.application.org_name}</p>
                </div>
                <StatusBadge variant="info">{timelineData.data.application.status_name}</StatusBadge>
              </div>
              <ol className="space-y-2.5 text-xs pt-2 border-t border-[#E5E7EB]">
                {timelineData.data.timeline.map((step) => (
                  <li key={step.id} className="border-l-2 border-[#315C75] pl-3">
                    <div className="font-semibold text-[#20252D]">{step.new_status}</div>
                    {step.remarks && <div className="text-[#667085]">{step.remarks}</div>}
                    <div className="text-[10px] text-[#98A2B3]">{new Date(step.changed_at).toLocaleString()}</div>
                  </li>
                ))}
              </ol>
            </div>
          )}

          <PaginationBar
            page={page}
            totalPages={data.pagination.totalPages}
            totalCount={data.pagination.totalCount}
            hasPrev={page > 1}
            hasMore={data.pagination.hasMore}
            onPrev={() => setCursorStack((s) => (s.length > 1 ? s.slice(0, -1) : s))}
            onNext={() => {
              if (data.pagination.nextCursorId !== null) {
                setCursorStack((s) => [...s, data.pagination.nextCursorId]);
              }
            }}
          />
        </>
      )}
    </div>
  );
}

interface InterviewRow {
  id: string;
  job_title: string;
  candidate_name: string;
  round_name: string;
  mode_name: string;
  status_name: string;
  scheduled_at: string;
  duration_minutes: number;
}

export function InterviewsPage() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['interviews'],
    queryFn: () => apiRequest<{ data: InterviewRow[] }>('/interviews'),
  });

  return (
    <div className="space-y-5">
      <PageHeader title="Interviews" description="Scheduled interviews inside your authorized scope." />
      {isLoading && <LoadingSkeleton rows={4} />}
      {error && <ErrorState message={(error as Error).message} onRetry={() => refetch()} />}
      {data && data.data.length === 0 && (
        <EmptyState title="No interviews scheduled" description="Scheduled interviews will appear here once booked." icon={<Calendar className="w-7 h-7" />} />
      )}
      {data && data.data.length > 0 && (
        <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-[#F1F3F5] text-[#667085] border-b border-[#E5E7EB]">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium">Candidate</th>
                <th className="text-left px-4 py-2.5 font-medium">Job</th>
                <th className="text-left px-4 py-2.5 font-medium">Round / Mode</th>
                <th className="text-left px-4 py-2.5 font-medium">Scheduled</th>
                <th className="text-left px-4 py-2.5 font-medium">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {data.data.map((i) => (
                <tr key={i.id}>
                  <td className="px-4 py-3 font-medium text-[#20252D]">{i.candidate_name}</td>
                  <td className="px-4 py-3 text-[#667085]">{i.job_title}</td>
                  <td className="px-4 py-3 text-[#667085]">{i.round_name} · {i.mode_name}</td>
                  <td className="px-4 py-3 font-mono text-[#667085]">{new Date(i.scheduled_at).toLocaleString()}</td>
                  <td className="px-4 py-3"><StatusBadge variant="info">{i.status_name}</StatusBadge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

interface ConsultantReqRow {
  id: string;
  sourcing_title: string;
  job_title: string;
  client_name: string;
  status_code: string;
  offered_at: string;
}

export function ConsultantRequestsPage() {
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['consultant-requests'],
    queryFn: () => apiRequest<{ data: ConsultantReqRow[] }>('/consultant/requests'),
  });

  const decisionMutation = useMutation({
    mutationFn: ({ id, decisionCode }: { id: string; decisionCode: 'ACCEPTED' | 'DECLINED' }) =>
      apiRequest(`/consultant/requests/${id}/decision`, {
        method: 'POST',
        body: JSON.stringify({ decisionCode }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['consultant-requests'] }),
  });

  return (
    <div className="space-y-5">
      <PageHeader title="Sourcing Requests & Submissions" description="Review and accept/decline client sourcing requests via fn_record_consultant_decision." />
      {isLoading && <LoadingSkeleton rows={4} />}
      {error && <ErrorState message={(error as Error).message} onRetry={() => refetch()} />}
      {data && data.data.length === 0 && (
        <EmptyState title="No sourcing requests assigned" description="Client sourcing requests assigned to you will appear here." />
      )}
      {data && data.data.length > 0 && (
        <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-[#F1F3F5] text-[#667085] border-b border-[#E5E7EB]">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium">Request</th>
                <th className="text-left px-4 py-2.5 font-medium">Client</th>
                <th className="text-left px-4 py-2.5 font-medium">Status</th>
                <th className="text-right px-4 py-2.5 font-medium">Decision</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {data.data.map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-3 font-medium text-[#20252D]">
                    {r.sourcing_title}
                    <div className="text-[11px] text-[#98A2B3]">{r.job_title}</div>
                  </td>
                  <td className="px-4 py-3 text-[#667085]">{r.client_name}</td>
                  <td className="px-4 py-3"><StatusBadge variant={r.status_code === 'ACCEPTED' ? 'success' : 'warning'}>{r.status_code}</StatusBadge></td>
                  <td className="px-4 py-3 text-right">
                    {r.status_code === 'PENDING' && (
                      <div className="inline-flex gap-1.5">
                        <button
                          onClick={() => decisionMutation.mutate({ id: r.id, decisionCode: 'ACCEPTED' })}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium bg-[#23845B]/10 text-[#23845B]"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" /> Accept
                        </button>
                        <button
                          onClick={() => decisionMutation.mutate({ id: r.id, decisionCode: 'DECLINED' })}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium bg-[#C24141]/10 text-[#C24141]"
                        >
                          <XCircle className="w-3.5 h-3.5" /> Decline
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
