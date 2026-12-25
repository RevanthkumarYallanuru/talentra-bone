import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Bar, Line } from 'react-chartjs-2';
import {
  LifeBuoy,
  Award,
  BookOpen,
  Users,
  Building2,
  Briefcase,
  CreditCard,
  CheckCircle2,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  PageHeader,
  KPIStatCard,
  StatusBadge,
  LoadingSkeleton,
  ErrorState,
  EmptyState,
  PaginationBar,
} from '../components/ui/primitives';

// 1. Admin Operations — Support Tickets
export function AdminOperationsPage() {
  const [page, setPage] = useState(1);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['admin-ops-tickets', page],
    queryFn: () =>
      apiRequest<{
        rows: Array<{
          id: string;
          ticket_reference: string;
          subject: string;
          support_ticket_priority_id: string;
          support_ticket_status_id: string;
          created_at: string;
          resolved_at: string | null;
        }>;
        page: number;
        totalCount: number;
        totalPages: number;
        hasPrev: boolean;
        hasMore: boolean;
      }>(`/admin/operations/tickets?page=${page}&limit=20`),
  });

  if (isLoading) return <LoadingSkeleton rows={6} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;

  const rows = data?.rows ?? [];
  return (
    <div className="space-y-6">
      <PageHeader
        title="Operations & Support Tickets"
        description="Live operational monitoring and ticket queues."
      />
      {rows.length === 0 ? (
        <EmptyState title="No support tickets found" description="All operational queues are clear." icon={<LifeBuoy className="w-6 h-6" />} />
      ) : (
        <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-[#F1F3F5] text-xs font-medium text-[#667085] border-b border-[#E5E7EB]">
                <tr>
                  <th className="px-4 py-2.5">Reference</th>
                  <th className="px-4 py-2.5">Subject</th>
                  <th className="px-4 py-2.5">Priority</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Created</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB]">
                {rows.map((t) => (
                  <tr key={t.id} className="hover:bg-[#F7F8FA]">
                    <td className="px-4 py-3 font-mono text-xs text-[#315C75]">{t.ticket_reference || `#${t.id}`}</td>
                    <td className="px-4 py-3 font-medium text-[#20252D]">{t.subject}</td>
                    <td className="px-4 py-3 text-xs text-[#667085]">P{t.support_ticket_priority_id}</td>
                    <td className="px-4 py-3">
                      <StatusBadge variant={t.resolved_at ? 'success' : 'warning'}>
                        {t.resolved_at ? 'RESOLVED' : `STATUS ${t.support_ticket_status_id}`}
                      </StatusBadge>
                    </td>
                    <td className="px-4 py-3 text-xs text-[#667085]">{new Date(t.created_at).toLocaleDateString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {data && (
            <PaginationBar
              page={data.page}
              totalPages={data.totalPages}
              totalCount={data.totalCount}
              hasPrev={data.hasPrev}
              hasMore={data.hasMore}
              onPrev={() => setPage((p) => Math.max(1, p - 1))}
              onNext={() => setPage((p) => p + 1)}
            />
          )}
        </div>
      )}
    </div>
  );
}

// 2. Candidate Profile Page
export function CandidateProfilePage() {
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['candidate-profile'],
    queryFn: () =>
      apiRequest<{
        data: {
          profile: {
            id: string;
            full_name: string;
            headline: string | null;
            professional_summary: string | null;
            total_experience_yrs: string | null;
            is_open_to_work: boolean;
          } | null;
          education: Array<{ id: string; institution_name: string; field_of_study: string; grade_value: string | null }>;
          resumes: Array<{ id: string; title: string; is_primary: boolean; created_at: string }>;
        };
      }>('/candidate/profile'),
  });

  const [headline, setHeadline] = useState('');
  const [summary, setSummary] = useState('');
  const [expYrs, setExpYrs] = useState('');
  const [openToWork, setOpenToWork] = useState(false);

  useEffect(() => {
    const p = data?.data.profile;
    if (p) {
      setHeadline(p.headline || '');
      setSummary(p.professional_summary || '');
      setExpYrs(p.total_experience_yrs ? String(p.total_experience_yrs) : '');
      setOpenToWork(Boolean(p.is_open_to_work));
    }
  }, [data]);

  const mutation = useMutation({
    mutationFn: () =>
      apiRequest('/candidate/profile', {
        method: 'PATCH',
        body: JSON.stringify({
          headline,
          professionalSummary: summary,
          totalExperienceYrs: expYrs ? Number(expYrs) : undefined,
          isOpenToWork: openToWork,
        }),
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['candidate-profile'] }),
  });

  if (isLoading) return <LoadingSkeleton rows={5} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  const profile = data?.data.profile;

  return (
    <div className="space-y-6">
      <PageHeader title="My Profile" description="Manage your personal career profile, education, and resumes." />
      {!profile ? (
        <EmptyState title="No candidate profile linked" description="Contact support or complete onboarding to link your candidate profile." />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-4">
            <h2 className="text-sm font-semibold text-[#20252D]">{profile.full_name}</h2>
            <label className="block text-xs text-[#667085]">
              Headline
              <input value={headline} onChange={(e) => setHeadline(e.target.value)} className="mt-1 w-full px-3 py-2 border border-[#E5E7EB] rounded-md text-sm text-[#20252D]" />
            </label>
            <label className="block text-xs text-[#667085]">
              Professional Summary
              <textarea value={summary} onChange={(e) => setSummary(e.target.value)} rows={4} className="mt-1 w-full px-3 py-2 border border-[#E5E7EB] rounded-md text-sm text-[#20252D]" />
            </label>
            <div className="flex flex-wrap items-center gap-4">
              <label className="block text-xs text-[#667085]">
                Experience (Years)
                <input type="number" step="0.5" value={expYrs} onChange={(e) => setExpYrs(e.target.value)} className="mt-1 w-32 px-3 py-2 border border-[#E5E7EB] rounded-md text-sm text-[#20252D]" />
              </label>
              <label className="flex items-center gap-2 text-xs text-[#20252D] pt-5">
                <input type="checkbox" checked={openToWork} onChange={(e) => setOpenToWork(e.target.checked)} />
                Open to Work
              </label>
            </div>
            <div className="flex items-center gap-3">
              <button
                onClick={() => mutation.mutate()}
                disabled={mutation.isPending}
                className="px-4 py-2 rounded-md bg-[#315C75] text-white text-xs font-medium hover:bg-[#274b60] disabled:opacity-50"
              >
                {mutation.isPending ? 'Saving...' : 'Save Changes'}
              </button>
              {mutation.isSuccess && <span className="text-xs text-[#23845B]">Saved successfully.</span>}
            </div>
          </div>

          <div className="space-y-4">
            <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
              <h3 className="text-sm font-semibold text-[#20252D] mb-3">Resumes</h3>
              {data!.data.resumes.length === 0 ? (
                <p className="text-xs text-[#667085]">No resumes uploaded yet.</p>
              ) : (
                <ul className="space-y-2 text-xs">
                  {data!.data.resumes.map((r) => (
                    <li key={r.id} className="flex items-center justify-between border border-[#E5E7EB] rounded p-2">
                      <span className="font-medium text-[#20252D]">{r.title}</span>
                      {r.is_primary && <StatusBadge variant="info">Primary</StatusBadge>}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
              <h3 className="text-sm font-semibold text-[#20252D] mb-3">Education</h3>
              {data!.data.education.length === 0 ? (
                <p className="text-xs text-[#667085]">No education records added.</p>
              ) : (
                <ul className="space-y-2 text-xs">
                  {data!.data.education.map((ed) => (
                    <li key={ed.id} className="border-b border-[#E5E7EB] pb-2 last:border-0">
                      <div className="font-medium text-[#20252D]">{ed.institution_name}</div>
                      <div className="text-[#667085]">{ed.field_of_study} {ed.grade_value ? `· ${ed.grade_value}` : ''}</div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// 3. Candidate Skills & Assessments
export function CandidateSkillsPage() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['candidate-skills'],
    queryFn: () =>
      apiRequest<{
        data: {
          skills: Array<{ id: string; skill_name: string; years_experience: string | null; last_used_year: number | null }>;
          assessments: Array<{ id: string; assessment_title: string; status_code: string; duration_minutes: number | null }>;
        };
      }>('/candidate/skills'),
  });

  if (isLoading) return <LoadingSkeleton rows={4} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;

  const skills = data?.data.skills ?? [];
  const assessments = data?.data.assessments ?? [];

  return (
    <div className="space-y-6">
      <PageHeader title="Skills & Assessments" description="Verified skills and assessment attempts linked to your profile." />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
          <h2 className="text-sm font-semibold text-[#20252D] mb-3">Skills ({skills.length})</h2>
          {skills.length === 0 ? (
            <EmptyState title="No skills recorded" description="Your linked skills will appear here." icon={<Award className="w-6 h-6" />} />
          ) : (
            <div className="flex flex-wrap gap-2">
              {skills.map((s) => (
                <div key={s.id} className="px-3 py-1.5 rounded-md border border-[#E5E7EB] bg-[#F7F8FA] text-xs">
                  <span className="font-medium text-[#20252D]">{s.skill_name}</span>
                  {s.years_experience && <span className="text-[#667085]"> · {s.years_experience}y</span>}
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
          <h2 className="text-sm font-semibold text-[#20252D] mb-3">Assessments ({assessments.length})</h2>
          {assessments.length === 0 ? (
            <EmptyState title="No assessments yet" description="Completed skill assessments will appear here." />
          ) : (
            <ul className="divide-y divide-[#E5E7EB] text-xs">
              {assessments.map((a) => (
                <li key={a.id} className="py-2.5 flex items-center justify-between">
                  <span className="font-medium text-[#20252D]">{a.assessment_title}</span>
                  <StatusBadge variant="info">{a.status_code}</StatusBadge>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

// 4. Candidate Learning Progress
export function CandidateLearningPage() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['candidate-learning'],
    queryFn: () =>
      apiRequest<{
        data: {
          enrolments: Array<{
            id: string;
            course_title: string;
            provider_name: string | null;
            duration_hours: string | null;
            progress_percentage: string | null;
            completed_at: string | null;
          }>;
        };
      }>('/candidate/learning'),
  });

  if (isLoading) return <LoadingSkeleton rows={4} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  const enrolments = data?.data.enrolments ?? [];

  return (
    <div className="space-y-6">
      <PageHeader title="Learning Progress" description="Your enrolled courses and completion progress." />
      {enrolments.length === 0 ? (
        <EmptyState title="No course enrolments" description="Enrolled courses and completion progress will appear here." icon={<BookOpen className="w-6 h-6" />} />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {enrolments.map((e) => {
            const pct = Math.min(100, Math.max(0, Number(e.progress_percentage || 0)));
            return (
              <div key={e.id} className="bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-[#20252D]">{e.course_title}</h3>
                    <p className="text-xs text-[#667085]">{e.provider_name || 'Talentra Learning'} {e.duration_hours ? `· ${e.duration_hours}h` : ''}</p>
                  </div>
                  <StatusBadge variant={e.completed_at ? 'success' : 'info'}>{e.completed_at ? 'Completed' : `${pct}%`}</StatusBadge>
                </div>
                <div className="h-2 bg-[#F1F3F5] rounded-full overflow-hidden">
                  <div className="h-full bg-[#315C75] rounded-full" style={{ width: `${pct}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// 5. Candidate Analytics
export function CandidateAnalyticsPage() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['candidate-analytics'],
    queryFn: () =>
      apiRequest<{
        data: {
          byStatus: Array<{ status_name: string; count: number }>;
          monthly: Array<{ period: string; applications: number }>;
        };
      }>('/candidate/analytics'),
  });

  if (isLoading) return <LoadingSkeleton rows={4} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  const byStatus = data?.data.byStatus ?? [];
  const monthly = data?.data.monthly ?? [];

  return (
    <div className="space-y-6">
      <PageHeader title="Career Analytics" description="Application activity and pipeline breakdown scoped to your account." />
      {byStatus.length === 0 && monthly.length === 0 ? (
        <EmptyState title="No application history yet" description="Submit job applications to unlock personal trend charts." />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
            <h2 className="text-sm font-semibold text-[#20252D] mb-4">Applications by Status</h2>
            <div className="h-64">
              <Bar
                data={{
                  labels: byStatus.map((x) => x.status_name),
                  datasets: [{ label: 'Applications', data: byStatus.map((x) => x.count), backgroundColor: '#315C75', borderRadius: 4 }],
                }}
                options={{ responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }}
              />
            </div>
          </div>
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
            <h2 className="text-sm font-semibold text-[#20252D] mb-4">Monthly Application Trend</h2>
            <div className="h-64">
              <Line
                data={{
                  labels: monthly.map((x) => x.period),
                  datasets: [{ label: 'Applications', data: monthly.map((x) => x.applications), borderColor: '#527F83', fill: true, backgroundColor: 'rgba(82,127,131,0.12)', tension: 0.35 }],
                }}
                options={{ responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// 6. Organisation Employees
export function OrgEmployeesPage() {
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [email, setEmail] = useState('');
  const [roleCode, setRoleCode] = useState<'RECRUITER' | 'HIRING_MANAGER'>('RECRUITER');
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['org-employees', page, search, roleFilter],
    queryFn: () => {
      const qs = new URLSearchParams({ page: String(page), limit: '20' });
      if (search.trim()) qs.set('search', search.trim());
      if (roleFilter) qs.set('role', roleFilter);
      return apiRequest<{
        rows: Array<{ id: string; user_id: string; display_name: string; login_email: string; account_status: string; role_code: string; organisation_name: string | null; valid_from: string }>;
        page: number;
        totalCount: number;
        totalPages: number;
        hasPrev: boolean;
        hasMore: boolean;
      }>(`/organisation/employees?${qs.toString()}`);
    },
  });

  const addEmployee = useMutation({
    mutationFn: () =>
      apiRequest('/organisation/employees', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), roleCode }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['org-employees'] });
      setEmail('');
      setNotice({ type: 'ok', msg: `Assigned ${roleCode} role inside your organisation.` });
      setTimeout(() => setNotice(null), 4000);
    },
    onError: (e: Error) => {
      setNotice({ type: 'err', msg: e.message });
      setTimeout(() => setNotice(null), 4000);
    },
  });

  const revokeRole = useMutation({
    mutationFn: (roleId: string) => apiRequest(`/organisation/employees/${roleId}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['org-employees'] });
      setNotice({ type: 'ok', msg: 'Role assignment revoked.' });
      setTimeout(() => setNotice(null), 4000);
    },
    onError: (e: Error) => {
      setNotice({ type: 'err', msg: e.message });
      setTimeout(() => setNotice(null), 4000);
    },
  });

  if (isLoading) return <LoadingSkeleton rows={5} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  const rows = data?.rows ?? [];

  return (
    <div className="space-y-6">
      <PageHeader title="Organisation Employees" description="Tenant-scoped members and role assignments within your account." />

      {notice && (
        <div className={`px-4 py-2 rounded-md text-xs font-medium border ${notice.type === 'ok' ? 'bg-[#23845B]/10 border-[#23845B]/30 text-[#23845B]' : 'bg-[#C24141]/10 border-[#C24141]/30 text-[#C24141]'}`}>
          {notice.msg}
        </div>
      )}

      <div className="bg-white border border-[#E5E7EB] rounded-lg p-4 flex flex-wrap items-center gap-2 text-xs">
        <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Registered user email to assign..." className="flex-1 min-w-[220px] px-3 py-2 border border-[#E5E7EB] rounded-md" />
        <select value={roleCode} onChange={(e) => setRoleCode(e.target.value as 'RECRUITER' | 'HIRING_MANAGER')} className="px-3 py-2 border border-[#E5E7EB] rounded-md bg-white">
          <option value="RECRUITER">Recruiter</option>
          <option value="HIRING_MANAGER">Hiring Manager</option>
        </select>
        <button onClick={() => addEmployee.mutate()} disabled={!email.trim() || addEmployee.isPending} className="px-4 py-2 rounded-md bg-[#315C75] text-white font-medium disabled:opacity-50">
          {addEmployee.isPending ? 'Assigning...' : 'Add Employee'}
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs">
        <input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search by name or email..." className="px-3 py-2 bg-white border border-[#E5E7EB] rounded-md w-64" />
        <select value={roleFilter} onChange={(e) => { setRoleFilter(e.target.value); setPage(1); }} className="px-3 py-2 bg-white border border-[#E5E7EB] rounded-md">
          <option value="">All roles</option>
          <option value="ACCOUNT_ADMIN">Account Admin</option>
          <option value="RECRUITER">Recruiter</option>
          <option value="HIRING_MANAGER">Hiring Manager</option>
        </select>
      </div>

      {rows.length === 0 ? (
        <EmptyState title="No employees found" description="Assign a registered user above as a Recruiter or Hiring Manager." icon={<Users className="w-6 h-6" />} />
      ) : (
        <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
          <table className="w-full text-sm text-left">
            <thead className="bg-[#F1F3F5] text-xs font-medium text-[#667085] border-b border-[#E5E7EB]">
              <tr>
                <th className="px-4 py-2.5">Member</th>
                <th className="px-4 py-2.5">Role</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Assigned</th>
                <th className="px-4 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {rows.map((r) => (
                <tr key={r.id} className="hover:bg-[#F7F8FA]">
                  <td className="px-4 py-3">
                    <div className="font-medium text-[#20252D]">{r.display_name || r.login_email}</div>
                    <div className="text-[11px] text-[#667085] font-mono">#{r.user_id} · {r.login_email}</div>
                  </td>
                  <td className="px-4 py-3"><StatusBadge variant="info">{r.role_code}</StatusBadge></td>
                  <td className="px-4 py-3"><StatusBadge variant={r.account_status === 'ACTIVE' ? 'success' : 'neutral'}>{r.account_status}</StatusBadge></td>
                  <td className="px-4 py-3 text-xs text-[#667085]">{new Date(r.valid_from).toLocaleDateString()}</td>
                  <td className="px-4 py-3 text-right">
                    <button onClick={() => revokeRole.mutate(r.id)} className="text-xs text-[#C24141] hover:underline font-medium">Revoke</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {data && (
            <PaginationBar
              page={data.page}
              totalPages={data.totalPages}
              totalCount={data.totalCount}
              hasPrev={data.hasPrev}
              hasMore={data.hasMore}
              onPrev={() => setPage((p) => Math.max(1, p - 1))}
              onNext={() => setPage((p) => p + 1)}
            />
          )}
        </div>
      )}
    </div>
  );
}

// 7. Organisation Settings & Subscriptions
export function OrgSettingsPage() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['org-settings'],
    queryFn: () =>
      apiRequest<{
        data: {
          licences: Array<{ id: string; licence_code: string; max_seats: number; max_devices_per_user: number; valid_to: string | null }>;
          invoices: Array<{ id: string; invoice_number: string; total_amount: string; issued_at: string; paid_at: string | null }>;
          plans: Array<{ id: string; code: string; name: string; billing_interval: string; price_amount: string }>;
        };
      }>('/organisation/settings'),
  });

  if (isLoading) return <LoadingSkeleton rows={5} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;

  return (
    <div className="space-y-6">
      <PageHeader title="Settings & Subscriptions" description="Licences, seats, and billing invoices scoped to your account." />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
          <h2 className="text-sm font-semibold text-[#20252D] mb-3">Active Licences</h2>
          {data!.data.licences.length === 0 ? (
            <EmptyState title="No licences found" description="Assigned seat licences will appear here." icon={<CreditCard className="w-6 h-6" />} />
          ) : (
            <ul className="divide-y divide-[#E5E7EB] text-xs">
              {data!.data.licences.map((l) => (
                <li key={l.id} className="py-2.5 flex items-center justify-between">
                  <div>
                    <div className="font-mono font-medium text-[#20252D]">{l.licence_code}</div>
                    <div className="text-[#667085]">{l.max_seats} seats · {l.max_devices_per_user} devices/user</div>
                  </div>
                  <StatusBadge variant="success">Active</StatusBadge>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
          <h2 className="text-sm font-semibold text-[#20252D] mb-3">Recent Invoices</h2>
          {data!.data.invoices.length === 0 ? (
            <p className="text-xs text-[#667085]">No invoices issued for this account yet.</p>
          ) : (
            <ul className="divide-y divide-[#E5E7EB] text-xs">
              {data!.data.invoices.map((inv) => (
                <li key={inv.id} className="py-2.5 flex items-center justify-between">
                  <div>
                    <div className="font-mono text-[#20252D]">{inv.invoice_number}</div>
                    <div className="text-[#667085]">{new Date(inv.issued_at).toLocaleDateString()}</div>
                  </div>
                  <div className="text-right">
                    <div className="font-semibold text-[#20252D]">{Number(inv.total_amount).toLocaleString()}</div>
                    <StatusBadge variant={inv.paid_at ? 'success' : 'warning'}>{inv.paid_at ? 'Paid' : 'Pending'}</StatusBadge>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

// 8. Recruiter Candidates
export function RecruiterCandidatesPage() {
  const [page, setPage] = useState(1);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['recruiter-candidates', page],
    queryFn: () =>
      apiRequest<{
        rows: Array<{ id: string; full_name: string; headline: string | null; total_experience_yrs: string | null; job_requirement_id: string; status_name: string }>;
        page: number;
        totalCount: number;
        totalPages: number;
        hasPrev: boolean;
        hasMore: boolean;
      }>(`/recruiter/candidates?page=${page}&limit=20`),
  });

  if (isLoading) return <LoadingSkeleton rows={5} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  const rows = data?.rows ?? [];

  return (
    <div className="space-y-6">
      <PageHeader title="Assigned Candidates" description="Candidates who applied to job requirements assigned to you." />
      {rows.length === 0 ? (
        <EmptyState title="No assigned candidates yet" description="Candidates applying to your assigned jobs will appear here." icon={<Users className="w-6 h-6" />} />
      ) : (
        <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
          <table className="w-full text-sm text-left">
            <thead className="bg-[#F1F3F5] text-xs font-medium text-[#667085] border-b border-[#E5E7EB]">
              <tr>
                <th className="px-4 py-2.5">Candidate</th>
                <th className="px-4 py-2.5">Job ID</th>
                <th className="px-4 py-2.5">Experience</th>
                <th className="px-4 py-2.5">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {rows.map((r, i) => (
                <tr key={`${r.id}-${r.job_requirement_id}-${i}`} className="hover:bg-[#F7F8FA]">
                  <td className="px-4 py-3">
                    <div className="font-medium text-[#20252D]">{r.full_name}</div>
                    <div className="text-xs text-[#667085]">{r.headline || '—'}</div>
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-[#315C75]">#{r.job_requirement_id}</td>
                  <td className="px-4 py-3 text-xs text-[#667085]">{r.total_experience_yrs ? `${r.total_experience_yrs} yrs` : '—'}</td>
                  <td className="px-4 py-3"><StatusBadge variant="info">{r.status_name}</StatusBadge></td>
                </tr>
              ))}
            </tbody>
          </table>
          {data && (
            <PaginationBar
              page={data.page}
              totalPages={data.totalPages}
              totalCount={data.totalCount}
              hasPrev={data.hasPrev}
              hasMore={data.hasMore}
              onPrev={() => setPage((p) => Math.max(1, p - 1))}
              onNext={() => setPage((p) => p + 1)}
            />
          )}
        </div>
      )}
    </div>
  );
}

// 9. Recruiter Analytics
export function RecruiterAnalyticsPage() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['recruiter-analytics'],
    queryFn: () =>
      apiRequest<{
        data: {
          pipeline: Array<{ status_name: string; count: number }>;
          byJob: Array<{ id: string; job_title: string; applications: number }>;
        };
      }>('/recruiter/analytics'),
  });

  if (isLoading) return <LoadingSkeleton rows={4} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  const pipeline = data?.data.pipeline ?? [];
  const byJob = data?.data.byJob ?? [];

  return (
    <div className="space-y-6">
      <PageHeader title="Recruiter Analytics" description="Personal pipeline metrics across your assigned job requirements." />
      {pipeline.length === 0 && byJob.length === 0 ? (
        <EmptyState title="No recruitment metrics yet" description="Once jobs are assigned to you, pipeline breakdowns will appear here." />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
            <h2 className="text-sm font-semibold text-[#20252D] mb-4">Pipeline by Status</h2>
            <div className="h-64">
              <Bar data={{ labels: pipeline.map((x) => x.status_name), datasets: [{ data: pipeline.map((x) => x.count), backgroundColor: '#315C75', borderRadius: 4 }] }} options={{ responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }} />
            </div>
          </div>
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
            <h2 className="text-sm font-semibold text-[#20252D] mb-4">Applications by Assigned Job</h2>
            <div className="h-64">
              <Bar data={{ labels: byJob.map((x) => x.job_title.slice(0, 22)), datasets: [{ data: byJob.map((x) => x.applications), backgroundColor: '#527F83', borderRadius: 4 }] }} options={{ responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// 10. Consultant Profile
export function ConsultantProfilePage() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['consultant-profile'],
    queryFn: () =>
      apiRequest<{
        data: {
          user: { id: string; display_name: string; last_login_at: string | null; created_at: string } | null;
          organisations: Array<{ id: string; organisation_name: string; display_name: string | null }>;
        };
      }>('/consultant/profile'),
  });

  if (isLoading) return <LoadingSkeleton rows={4} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;

  return (
    <div className="space-y-6">
      <PageHeader title="Consultancy Profile" description="Consultant identity and affiliated organisation details." />
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <KPIStatCard label="Consultant" value={data?.data.user?.display_name || '—'} meta={data?.data.user ? `User ID #${data.data.user.id}` : ''} icon={<Users className="w-4 h-4" />} />
        <KPIStatCard label="Affiliated Entities" value={data?.data.organisations.length ?? 0} icon={<Building2 className="w-4 h-4" />} />
      </div>
    </div>
  );
}

// 11. Consultant Clients
export function ConsultantClientsPage() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['consultant-clients'],
    queryFn: () => apiRequest<{ rows: Array<{ id: string; organisation_name: string; sourcing_requests: number }> }>('/consultant/clients'),
  });

  if (isLoading) return <LoadingSkeleton rows={4} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  const rows = data?.rows ?? [];

  return (
    <div className="space-y-6">
      <PageHeader title="Client Organisations" description="Authorized client relationships linked via sourcing requests." />
      {rows.length === 0 ? (
        <EmptyState title="No client organisations yet" description="Organisations sending you sourcing requests will appear here." icon={<Building2 className="w-6 h-6" />} />
      ) : (
        <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
          <table className="w-full text-sm text-left">
            <thead className="bg-[#F1F3F5] text-xs font-medium text-[#667085] border-b border-[#E5E7EB]">
              <tr>
                <th className="px-4 py-2.5">Organisation</th>
                <th className="px-4 py-2.5">Sourcing Requests</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-3 font-medium text-[#20252D]">{r.organisation_name}</td>
                  <td className="px-4 py-3 font-mono text-xs text-[#315C75]">{r.sourcing_requests}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// 12. Consultant Sourced Candidates
export function ConsultantCandidatesPage() {
  const [page, setPage] = useState(1);
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['consultant-candidates', page],
    queryFn: () =>
      apiRequest<{
        rows: Array<{ id: string; full_name: string; headline: string | null; total_experience_yrs: string | null; sourcing_title: string }>;
        page: number;
        totalCount: number;
        totalPages: number;
        hasPrev: boolean;
        hasMore: boolean;
      }>(`/consultant/candidates?page=${page}&limit=20`),
  });

  if (isLoading) return <LoadingSkeleton rows={4} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  const rows = data?.rows ?? [];

  return (
    <div className="space-y-6">
      <PageHeader title="Sourced Candidates" description="Candidates linked to your authorized sourcing requests." />
      {rows.length === 0 ? (
        <EmptyState title="No sourced candidates yet" description="Candidates on your assigned sourcing requirements will appear here." icon={<Briefcase className="w-6 h-6" />} />
      ) : (
        <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
          <table className="w-full text-sm text-left">
            <thead className="bg-[#F1F3F5] text-xs font-medium text-[#667085] border-b border-[#E5E7EB]">
              <tr>
                <th className="px-4 py-2.5">Candidate</th>
                <th className="px-4 py-2.5">Requirement</th>
                <th className="px-4 py-2.5">Experience</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {rows.map((r, i) => (
                <tr key={`${r.id}-${i}`}>
                  <td className="px-4 py-3 font-medium text-[#20252D]">{r.full_name}</td>
                  <td className="px-4 py-3 text-xs text-[#667085]">{r.sourcing_title}</td>
                  <td className="px-4 py-3 text-xs text-[#667085]">{r.total_experience_yrs ? `${r.total_experience_yrs} yrs` : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {data && (
            <PaginationBar
              page={data.page}
              totalPages={data.totalPages}
              totalCount={data.totalCount}
              hasPrev={data.hasPrev}
              hasMore={data.hasMore}
              onPrev={() => setPage((p) => Math.max(1, p - 1))}
              onNext={() => setPage((p) => p + 1)}
            />
          )}
        </div>
      )}
    </div>
  );
}

// 13. Consultant Placements
export function ConsultantPlacementsPage() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['consultant-placements'],
    queryFn: () =>
      apiRequest<{
        rows: Array<{ id: string; candidate_name: string; requirement_title: string; offered_salary: string | null; offer_date: string | null; is_active: boolean }>;
      }>('/consultant/placements'),
  });

  if (isLoading) return <LoadingSkeleton rows={4} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  const rows = data?.rows ?? [];

  return (
    <div className="space-y-6">
      <PageHeader title="Placements & Offers" description="Offers and placements linked to your sourcing requests." />
      {rows.length === 0 ? (
        <EmptyState title="No placements recorded yet" description="Successful candidate offers tied to your sourcing requests will appear here." icon={<CheckCircle2 className="w-6 h-6" />} />
      ) : (
        <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-hidden">
          <table className="w-full text-sm text-left">
            <thead className="bg-[#F1F3F5] text-xs font-medium text-[#667085] border-b border-[#E5E7EB]">
              <tr>
                <th className="px-4 py-2.5">Candidate</th>
                <th className="px-4 py-2.5">Requirement</th>
                <th className="px-4 py-2.5">Offered Salary</th>
                <th className="px-4 py-2.5">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-3 font-medium text-[#20252D]">{r.candidate_name}</td>
                  <td className="px-4 py-3 text-xs text-[#667085]">{r.requirement_title}</td>
                  <td className="px-4 py-3 font-mono text-xs">{r.offered_salary ? Number(r.offered_salary).toLocaleString() : '—'}</td>
                  <td className="px-4 py-3"><StatusBadge variant={r.is_active ? 'success' : 'neutral'}>{r.is_active ? 'Active' : 'Closed'}</StatusBadge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// 14. Consultant Analytics
export function ConsultantAnalyticsPage() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['consultant-analytics'],
    queryFn: () =>
      apiRequest<{
        data: {
          byStatus: Array<{ status_code: string; count: number }>;
          monthly: Array<{ period: string; requests: number }>;
        };
      }>('/consultant/analytics'),
  });

  if (isLoading) return <LoadingSkeleton rows={4} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  const byStatus = data?.data.byStatus ?? [];
  const monthly = data?.data.monthly ?? [];

  return (
    <div className="space-y-6">
      <PageHeader title="Consultancy Analytics" description="Sourcing request fulfilment and conversion trends." />
      {byStatus.length === 0 && monthly.length === 0 ? (
        <EmptyState title="No sourcing analytics yet" description="Once you receive sourcing requests, charts will appear here." />
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
            <h2 className="text-sm font-semibold text-[#20252D] mb-4">Requests by Status</h2>
            <div className="h-64">
              <Bar data={{ labels: byStatus.map((x) => x.status_code), datasets: [{ data: byStatus.map((x) => x.count), backgroundColor: '#315C75', borderRadius: 4 }] }} options={{ responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }} />
            </div>
          </div>
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
            <h2 className="text-sm font-semibold text-[#20252D] mb-4">Monthly Sourcing Activity</h2>
            <div className="h-64">
              <Line data={{ labels: monthly.map((x) => x.period), datasets: [{ data: monthly.map((x) => x.requests), borderColor: '#527F83', fill: true, backgroundColor: 'rgba(82,127,131,0.12)', tension: 0.35 }] }} options={{ responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } } }} />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
