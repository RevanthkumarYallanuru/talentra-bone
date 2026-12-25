import { Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Bookmark,
  Bell,
  CheckCheck,
  ArrowRight,
  Calendar,
  FileText,
  UserCircle,
  Search,
  Settings,
} from 'lucide-react';
import { apiRequest } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { PageHeader, KPIStatCard, StatusBadge, LoadingSkeleton, ErrorState, EmptyState } from '../../components/ui/primitives';

// 1. Saved Jobs Page
export function SavedJobsPage() {
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['candidate-bookmarks'],
    queryFn: () => apiRequest<{ rows: any[] }>('/candidate/bookmarks'),
  });

  const remove = useMutation({
    mutationFn: (jobId: string) => apiRequest(`/candidate/bookmarks/${jobId}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['candidate-bookmarks'] }),
  });

  if (isLoading) return <LoadingSkeleton rows={4} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  const rows = data?.rows ?? [];

  return (
    <div className="space-y-6">
      <PageHeader
        title="Saved Jobs"
        description="Bookmarked roles saved from the Talentra job board."
        actions={<Link to="/jobs" className="px-3.5 py-2 rounded-md bg-[#315C75] text-white text-xs font-medium hover:bg-[#274B60]">Find More Jobs</Link>}
      />
      {rows.length === 0 ? (
        <EmptyState title="No saved jobs yet" description="Browse open positions and click Save to keep track of roles here." icon={<Bookmark className="w-6 h-6" />} />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {rows.map((b) => (
            <div key={b.id} className="bg-white border border-[#E5E7EB] rounded-lg p-5 flex items-start justify-between gap-3">
              <div>
                <Link to={`/jobs/${b.job_requirement_id}`} className="text-sm font-semibold text-[#20252D] hover:text-[#315C75]">
                  {b.title}
                </Link>
                <div className="text-xs text-[#667085] mt-0.5">{b.organisation_name}</div>
                <div className="text-[11px] text-[#98A2B3] mt-1">Saved {new Date(b.saved_at).toLocaleDateString()}</div>
              </div>
              <div className="flex flex-col gap-1.5 items-end">
                <Link to={`/jobs/${b.job_requirement_id}`} className="text-xs font-medium text-[#315C75] hover:underline inline-flex items-center gap-1">
                  Apply <ArrowRight className="w-3 h-3" />
                </Link>
                <button onClick={() => remove.mutate(b.job_requirement_id)} className="text-[11px] text-[#C24141] hover:underline">
                  Remove
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// 2. Centralized Notifications Page (Candidate & Recruiter)
function formatNotificationText(n: any): { title: string; subtitle: string; href: string } {
  const p = n.template_params || {};
  switch (n.template_key) {
    case 'APPLICATION_SUBMITTED':
      return { title: `Application submitted: ${p.jobTitle || 'Job'}`, subtitle: p.orgName ? `Sent to ${p.orgName}` : 'Your application is now active.', href: '/candidate/applications' };
    case 'NEW_APPLICATION_RECEIVED':
      return { title: `New application received: ${p.jobTitle || 'Job'}`, subtitle: `Application #${p.applicationId || n.source_entity_id}`, href: n.source_entity_id ? `/recruiter/applications/${n.source_entity_id}` : '/recruiter/pipeline' };
    case 'INTERVIEW_SCHEDULED':
      return { title: `Interview scheduled: ${p.jobTitle || 'Job'}`, subtitle: p.scheduledAt ? `Scheduled for ${new Date(p.scheduledAt).toLocaleString()}` : 'Check Interviews for details.', href: '/candidate/interviews' };
    case 'INTERVIEW_RESCHEDULED':
      return { title: `Interview rescheduled: ${p.jobTitle || 'Job'}`, subtitle: 'Updated interview timing is available.', href: '/candidate/interviews' };
    case 'INTERVIEW_CANCELLED':
      return { title: `Interview cancelled: ${p.jobTitle || 'Job'}`, subtitle: 'Contact your recruiter for updates.', href: '/candidate/interviews' };
    default:
      return { title: n.template_key.replaceAll('_', ' '), subtitle: 'Workflow notification update', href: '/' };
  }
}

export function NotificationsPage() {
  const qc = useQueryClient();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['notifications-list'],
    queryFn: () => apiRequest<{ data: { rows: any[]; unreadCount: number } }>('/notifications'),
  });

  const markRead = useMutation({
    mutationFn: (id: string) => apiRequest(`/notifications/${id}/read`, { method: 'PATCH' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['notifications-list'] });
      qc.invalidateQueries({ queryKey: ['notifications-unread'] });
    },
  });

  const markAll = useMutation({
    mutationFn: () => apiRequest('/notifications/mark-all-read', { method: 'POST' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['notifications-list'] });
      qc.invalidateQueries({ queryKey: ['notifications-unread'] });
    },
  });

  if (isLoading) return <LoadingSkeleton rows={5} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  const rows = data?.data.rows ?? [];
  const unread = data?.data.unreadCount ?? 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Notifications"
        description={`${unread} unread notification(s).`}
        actions={
          unread > 0 ? (
            <button onClick={() => markAll.mutate()} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[#E5E7EB] bg-white text-xs font-medium text-[#20252D] hover:bg-[#F7F8FA]">
              <CheckCheck className="w-3.5 h-3.5" /> Mark all as read
            </button>
          ) : undefined
        }
      />

      {rows.length === 0 ? (
        <EmptyState title="You're all caught up" description="Application and interview updates will appear here automatically." icon={<Bell className="w-6 h-6" />} />
      ) : (
        <div className="bg-white border border-[#E5E7EB] rounded-lg divide-y divide-[#E5E7EB]">
          {rows.map((n) => {
            const meta = formatNotificationText(n);
            return (
              <div key={n.id} className={`p-4 flex items-start justify-between gap-4 ${!n.is_read ? 'bg-[#315C75]/[0.03]' : ''}`}>
                <div className="space-y-0.5 min-w-0">
                  <Link to={meta.href} className="text-sm font-semibold text-[#20252D] hover:text-[#315C75] flex items-center gap-2">
                    {!n.is_read && <span className="w-2 h-2 rounded-full bg-[#315C75] shrink-0" />}
                    {meta.title}
                  </Link>
                  <p className="text-xs text-[#667085]">{meta.subtitle}</p>
                  <div className="text-[11px] text-[#98A2B3]">{new Date(n.created_at).toLocaleString()}</div>
                </div>
                {!n.is_read && (
                  <button onClick={() => markRead.mutate(n.id)} className="text-xs text-[#315C75] font-medium hover:underline shrink-0">
                    Mark read
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// 3. Account Settings Page
export function AccountSettingsPage() {
  const { user } = useAuth();
  return (
    <div className="space-y-6 max-w-2xl">
      <PageHeader title="Account Settings" description="Manage your authenticated Talentra account and security." />
      <div className="bg-white border border-[#E5E7EB] rounded-lg p-6 space-y-4 text-sm">
        <div className="flex items-center gap-3 pb-4 border-b border-[#E5E7EB]">
          <Settings className="w-5 h-5 text-[#315C75]" />
          <div>
            <div className="font-semibold text-[#20252D]">{user?.displayName || user?.email}</div>
            <div className="text-xs text-[#667085]">{user?.email} · {user?.roleCode}</div>
          </div>
        </div>
        <div className="flex items-center justify-between">
          <div>
            <div className="font-medium text-[#20252D]">Password & Security</div>
            <div className="text-xs text-[#667085]">Rotate your password and revoke other active sessions.</div>
          </div>
          <Link to="/change-password" className="px-3.5 py-2 rounded-md border border-[#E5E7EB] text-xs font-medium text-[#20252D] hover:bg-[#F7F8FA]">
            Change Password
          </Link>
        </div>
      </div>
    </div>
  );
}

// 4. Redesigned Candidate Dashboard (strictly personal PostgreSQL data)
export function CandidateDashboardRedesign() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['candidate-dashboard-summary'],
    queryFn: () => apiRequest<{ data: any }>('/candidate/dashboard-summary'),
  });

  if (isLoading) return <LoadingSkeleton rows={6} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  const d = data!.data;

  return (
    <div className="space-y-6">
      {/* Welcome Banner */}
      <div className="bg-white border border-[#E5E7EB] rounded-xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-xl font-bold text-[#20252D]">
            Welcome back, {d.profile?.full_name || 'Candidate'}
          </h1>
          <p className="text-xs text-[#667085]">{d.profile?.headline || 'Complete your professional profile to stand out to hiring teams.'}</p>
        </div>
        <div className="flex items-center gap-4">
          <div className="text-right">
            <div className="text-xs text-[#667085]">Profile Strength</div>
            <div className="text-lg font-bold text-[#315C75]">{d.completion.percentage}%</div>
          </div>
          <Link to="/candidate/profile" className="px-4 py-2 rounded-lg bg-[#315C75] text-white text-xs font-medium hover:bg-[#274B60]">
            Complete Profile
          </Link>
        </div>
      </div>

      {/* Personal Application KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KPIStatCard label="Total Applications" value={d.counts.total_applications} icon={<FileText className="w-4 h-4" />} />
        <KPIStatCard label="Under Review" value={d.counts.under_review} icon={<Search className="w-4 h-4" />} />
        <KPIStatCard label="Shortlisted" value={d.counts.shortlisted} icon={<UserCircle className="w-4 h-4" />} />
        <KPIStatCard label="Upcoming Interviews" value={d.upcomingInterviewCount} icon={<Calendar className="w-4 h-4" />} />
      </div>

      {/* Main Content Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 space-y-4">
          {/* Recent Applications */}
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-semibold text-[#20252D]">Recent Applications</h2>
              <Link to="/candidate/applications" className="text-xs text-[#315C75] hover:underline">View all</Link>
            </div>
            {d.recentApplications.length === 0 ? (
              <div className="text-xs text-[#667085] py-4">
                No applications submitted yet. <Link to="/jobs" className="text-[#315C75] font-medium hover:underline">Browse open jobs →</Link>
              </div>
            ) : (
              <div className="divide-y divide-[#E5E7EB]">
                {d.recentApplications.map((a: any) => (
                  <div key={a.id} className="py-3 flex items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-medium text-[#20252D]">{a.job_title}</div>
                      <div className="text-xs text-[#667085]">{a.org_name} · Applied {new Date(a.applied_at).toLocaleDateString()}</div>
                    </div>
                    <StatusBadge variant={a.status_code === 'SHORTLISTED' || a.status_code === 'HIRED' ? 'success' : 'info'}>
                      {a.status_name}
                    </StatusBadge>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Upcoming Interviews */}
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-semibold text-[#20252D]">Upcoming Interviews</h2>
              <Link to="/candidate/interviews" className="text-xs text-[#315C75] hover:underline">View all</Link>
            </div>
            {d.upcomingInterviews.length === 0 ? (
              <p className="text-xs text-[#667085] py-3">No upcoming interviews scheduled right now.</p>
            ) : (
              <div className="space-y-2.5">
                {d.upcomingInterviews.map((iv: any) => (
                  <div key={iv.id} className="p-3 rounded-lg border border-[#E5E7EB] bg-[#F7F8FA] flex items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-medium text-[#20252D]">{iv.job_title}</div>
                      <div className="text-xs text-[#667085]">{iv.org_name} · {iv.mode_name} · {new Date(iv.scheduled_at).toLocaleString()}</div>
                    </div>
                    <StatusBadge variant="info">{iv.status_code}</StatusBadge>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right Sidebar: Next Actions & Notifications */}
        <div className="space-y-4">
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-3">
            <h2 className="text-sm font-semibold text-[#20252D]">Recommended Next Actions</h2>
            {d.completion.recommendations.length === 0 ? (
              <p className="text-xs text-[#23845B]">Your profile is 100% complete! Explore new roles today.</p>
            ) : (
              <ul className="space-y-2 text-xs">
                {d.completion.recommendations.slice(0, 4).map((rec: string, i: number) => (
                  <li key={i} className="flex items-start gap-2 text-[#667085]">
                    <span className="text-[#315C75] font-bold">•</span>
                    <Link to="/candidate/profile" className="hover:text-[#315C75]">{rec}</Link>
                  </li>
                ))}
              </ul>
            )}
            <Link to="/jobs" className="block text-center mt-2 py-2 rounded-md border border-[#E5E7EB] text-xs font-medium text-[#20252D] hover:bg-[#F7F8FA]">
              Explore Open Jobs
            </Link>
          </div>

          <div className="bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#20252D]">Recent Updates</h2>
              <Link to="/candidate/notifications" className="text-xs text-[#315C75] hover:underline">All</Link>
            </div>
            {d.recentNotifications.length === 0 ? (
              <p className="text-xs text-[#667085]">No recent notifications.</p>
            ) : (
              <ul className="space-y-2.5 text-xs">
                {d.recentNotifications.map((n: any) => {
                  const meta = formatNotificationText(n);
                  return (
                    <li key={n.id} className="border-b border-[#E5E7EB] pb-2 last:border-0">
                      <div className="font-medium text-[#20252D]">{meta.title}</div>
                      <div className="text-[11px] text-[#98A2B3]">{new Date(n.created_at).toLocaleDateString()}</div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
