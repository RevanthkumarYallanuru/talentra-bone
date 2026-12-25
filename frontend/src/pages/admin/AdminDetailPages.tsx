import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, XCircle, Building2, Briefcase, Users, FileText, Globe, AlertCircle } from 'lucide-react';
import { apiRequest } from '../../lib/api';
import { PageHeader, KPIStatCard, StatusBadge, LoadingSkeleton, ErrorState } from '../../components/ui/primitives';

export function AdminOrganisationDetailPage() {
  const { id } = useParams();
  const qc = useQueryClient();
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['admin-org-detail', id],
    queryFn: () => apiRequest<{ data: any }>(`/admin/organisations/${id}`),
  });

  const show = (type: 'ok' | 'err', msg: string) => {
    setNotice({ type, msg });
    setTimeout(() => setNotice(null), 4000);
  };

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['admin-org-detail', id] });
    qc.invalidateQueries({ queryKey: ['admin-orgs'] });
  };

  const verify = useMutation({
    mutationFn: (status: 'VERIFIED' | 'REJECTED') =>
      apiRequest(`/organisations/${id}/verify`, { method: 'POST', body: JSON.stringify({ status }) }),
    onSuccess: (_d, status) => { refresh(); show('ok', `Organisation marked ${status}.`); },
    onError: (e: Error) => show('err', e.message),
  });

  const setStatus = useMutation({
    mutationFn: (statusCode: 'ACTIVE' | 'SUSPENDED') =>
      apiRequest(`/organisations/${id}/status`, { method: 'PATCH', body: JSON.stringify({ statusCode }) }),
    onSuccess: (_d, s) => { refresh(); show('ok', `Organisation status updated to ${s}.`); },
    onError: (e: Error) => show('err', e.message),
  });

  if (isLoading) return <LoadingSkeleton rows={6} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;

  const org = data!.data.organisation;
  const stats = data!.data.stats;
  const jobs = data!.data.recentJobs || [];

  return (
    <div className="space-y-6">
      <Link to="/super-admin/organisations" className="inline-flex items-center gap-1.5 text-xs font-medium text-[#667085] hover:text-[#315C75]">
        <ArrowLeft className="w-3.5 h-3.5" /> Back to Organisations
      </Link>

      <PageHeader
        title={org.organisation_name}
        description={`ID #${org.id} · Account #${org.account_id} (${org.account_code}) · ${org.organisation_type}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {org.verification_status === 'PENDING' && (
              <>
                <button
                  onClick={() => verify.mutate('VERIFIED')}
                  disabled={verify.isPending}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-[#23845B] text-white text-xs font-medium hover:bg-[#1d6e4c]"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" /> Approve
                </button>
                <button
                  onClick={() => verify.mutate('REJECTED')}
                  disabled={verify.isPending}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-[#C24141] text-white text-xs font-medium hover:bg-[#a53535]"
                >
                  <XCircle className="w-3.5 h-3.5" /> Reject
                </button>
              </>
            )}
            {org.organisation_status === 'ACTIVE' ? (
              <button
                onClick={() => setStatus.mutate('SUSPENDED')}
                disabled={setStatus.isPending}
                className="px-3 py-1.5 rounded-md border border-[#C24141]/40 text-[#C24141] bg-white text-xs font-medium hover:bg-[#C24141]/5"
              >
                Suspend Organisation
              </button>
            ) : (
              <button
                onClick={() => setStatus.mutate('ACTIVE')}
                disabled={setStatus.isPending}
                className="px-3 py-1.5 rounded-md border border-[#23845B]/40 text-[#23845B] bg-white text-xs font-medium hover:bg-[#23845B]/5"
              >
                Activate Organisation
              </button>
            )}
          </div>
        }
      />

      {notice && (
        <div className={`flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium border ${notice.type === 'ok' ? 'bg-[#23845B]/10 border-[#23845B]/30 text-[#23845B]' : 'bg-[#C24141]/10 border-[#C24141]/30 text-[#C24141]'}`}>
          {notice.type === 'ok' ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          {notice.msg}
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KPIStatCard label="Total Jobs" value={stats.total_jobs} icon={<Briefcase className="w-4 h-4" />} />
        <KPIStatCard label="Active Jobs" value={stats.active_jobs} icon={<Building2 className="w-4 h-4" />} />
        <KPIStatCard label="Active Recruiters" value={stats.active_recruiters} icon={<Users className="w-4 h-4" />} />
        <KPIStatCard label="Total Applications" value={stats.total_applications} icon={<FileText className="w-4 h-4" />} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-3 text-xs">
          <h2 className="text-sm font-semibold text-[#20252D]">Organisation Profile</h2>
          <div className="flex gap-2">
            <StatusBadge variant={org.verification_status === 'VERIFIED' ? 'success' : org.verification_status === 'REJECTED' ? 'error' : 'warning'}>
              {org.verification_status}
            </StatusBadge>
            <StatusBadge variant={org.organisation_status === 'ACTIVE' ? 'success' : 'error'}>
              {org.organisation_status}
            </StatusBadge>
          </div>
          <p className="text-[#667085] leading-relaxed">{org.description || 'No description provided.'}</p>
          <div className="space-y-1.5 pt-2 border-t border-[#E5E7EB]">
            <div><span className="text-[#667085]">Contact Email:</span> <span className="font-medium text-[#20252D]">{org.primary_contact_email || '—'}</span></div>
            {org.website_url && (
              <a href={org.website_url.startsWith('http') ? org.website_url : `https://${org.website_url}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[#315C75] hover:underline">
                <Globe className="w-3.5 h-3.5" /> {org.website_url}
              </a>
            )}
            <div><span className="text-[#667085]">Created:</span> {new Date(org.created_at).toLocaleString()}</div>
            {org.verified_at && <div><span className="text-[#667085]">Verified:</span> {new Date(org.verified_at).toLocaleString()}</div>}
          </div>
        </div>

        <div className="lg:col-span-2 bg-white border border-[#E5E7EB] rounded-lg p-5">
          <h2 className="text-sm font-semibold text-[#20252D] mb-3">Recent Jobs ({jobs.length})</h2>
          {jobs.length === 0 ? (
            <p className="text-xs text-[#667085]">No job requirements posted by this organisation yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-[#F1F3F5] text-[#667085]">
                  <tr>
                    <th className="px-3 py-2">Title</th>
                    <th className="px-3 py-2">Reference</th>
                    <th className="px-3 py-2">Consultants</th>
                    <th className="px-3 py-2">Posted</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E7EB]">
                  {jobs.map((j: any) => (
                    <tr key={j.id}>
                      <td className="px-3 py-2.5 font-medium text-[#20252D]">
                        <Link to={`/jobs/${j.id}`} className="hover:text-[#315C75] hover:underline">{j.title}</Link>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[#667085]">{j.reference_code || `#${j.id}`}</td>
                      <td className="px-3 py-2.5">{j.is_open_to_consultants ? 'Open' : 'Direct'}</td>
                      <td className="px-3 py-2.5 text-[#667085]">{j.published_at ? new Date(j.published_at).toLocaleDateString() : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function AdminUserDetailPage() {
  const { id } = useParams();
  const qc = useQueryClient();
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const [roleForm, setRoleForm] = useState({ roleCode: 'RECRUITER', accountId: '', organisationId: '' });

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['admin-user-detail', id],
    queryFn: () => apiRequest<{ data: any }>(`/admin/users/${id}`),
  });

  const show = (type: 'ok' | 'err', msg: string) => {
    setNotice({ type, msg });
    setTimeout(() => setNotice(null), 4000);
  };

  const setStatus = useMutation({
    mutationFn: (statusCode: 'ACTIVE' | 'SUSPENDED') =>
      apiRequest(`/admin/users/${id}/status`, { method: 'PATCH', body: JSON.stringify({ statusCode }) }),
    onSuccess: (_d, s) => {
      qc.invalidateQueries({ queryKey: ['admin-user-detail', id] });
      qc.invalidateQueries({ queryKey: ['admin-users'] });
      show('ok', `User status updated to ${s}.`);
    },
    onError: (e: Error) => show('err', e.message),
  });

  const assignRole = useMutation({
    mutationFn: () =>
      apiRequest(`/admin/users/${id}/roles`, {
        method: 'POST',
        body: JSON.stringify({
          roleCode: roleForm.roleCode,
          accountId: roleForm.accountId ? Number(roleForm.accountId) : null,
          organisationId: roleForm.organisationId ? Number(roleForm.organisationId) : null,
        }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-user-detail', id] });
      qc.invalidateQueries({ queryKey: ['admin-users'] });
      setRoleForm({ roleCode: 'RECRUITER', accountId: '', organisationId: '' });
      show('ok', 'Role assigned successfully.');
    },
    onError: (e: Error) => show('err', e.message),
  });

  if (isLoading) return <LoadingSkeleton rows={5} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;

  const u = data!.data.user;
  const roles = data!.data.roles || [];
  const cp = data!.data.candidateProfile;
  const orgs = data!.data.organisations || [];
  const audit = data!.data.recentAudit || [];

  return (
    <div className="space-y-6">
      <Link to="/super-admin/users" className="inline-flex items-center gap-1.5 text-xs font-medium text-[#667085] hover:text-[#315C75]">
        <ArrowLeft className="w-3.5 h-3.5" /> Back to Users
      </Link>

      <PageHeader
        title={u.display_name || u.login_email}
        description={`User #${u.id} · ${u.login_email}`}
        actions={
          u.account_status === 'ACTIVE' ? (
            <button
              onClick={() => setStatus.mutate('SUSPENDED')}
              disabled={setStatus.isPending}
              className="px-3.5 py-1.5 rounded-md border border-[#C24141]/40 text-[#C24141] bg-white text-xs font-medium hover:bg-[#C24141]/5"
            >
              Suspend User
            </button>
          ) : (
            <button
              onClick={() => setStatus.mutate('ACTIVE')}
              disabled={setStatus.isPending}
              className="px-3.5 py-1.5 rounded-md border border-[#23845B]/40 text-[#23845B] bg-white text-xs font-medium hover:bg-[#23845B]/5"
            >
              Activate User
            </button>
          )
        }
      />

      {notice && (
        <div className={`flex items-center gap-2 px-4 py-2 rounded-md text-xs font-medium border ${notice.type === 'ok' ? 'bg-[#23845B]/10 border-[#23845B]/30 text-[#23845B]' : 'bg-[#C24141]/10 border-[#C24141]/30 text-[#C24141]'}`}>
          {notice.type === 'ok' ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          {notice.msg}
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <KPIStatCard label="Account Status" value={u.account_status} />
        <KPIStatCard label="Assigned Roles" value={roles.length} />
        <KPIStatCard label="Applications" value={cp?.applications_count ?? 0} />
        <KPIStatCard label="Skills Listed" value={cp?.skills_count ?? 0} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-3 text-xs">
          <h2 className="text-sm font-semibold text-[#20252D]">Assigned Roles & Scopes</h2>
          {roles.length === 0 ? (
            <p className="text-[#667085]">No active roles assigned.</p>
          ) : (
            <ul className="divide-y divide-[#E5E7EB]">
              {roles.map((r: any, i: number) => (
                <li key={i} className="py-2 flex items-center justify-between">
                  <StatusBadge variant="info">{r.role_code}</StatusBadge>
                  <span className="text-[#667085]">
                    {r.organisation_id ? `Org #${r.organisation_id}` : r.account_id ? `Account #${r.account_id}` : 'Global'}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="pt-2 border-t border-[#E5E7EB] text-[#667085] space-y-1">
            <div>Created: {new Date(u.created_at).toLocaleString()}</div>
            <div>Last Login: {u.last_login_at ? new Date(u.last_login_at).toLocaleString() : 'Never'}</div>
          </div>

          <div className="pt-3 border-t border-[#E5E7EB] space-y-2">
            <h3 className="font-semibold text-[#20252D]">Assign Role</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <select value={roleForm.roleCode} onChange={(e) => setRoleForm({ ...roleForm, roleCode: e.target.value })} className="px-2.5 py-1.5 border border-[#E5E7EB] rounded bg-white">
                {['CANDIDATE', 'GIG_WORKER', 'RECRUITER', 'HIRING_MANAGER', 'ACCOUNT_ADMIN', 'CONSULTANT', 'SUPPORT', 'AUDITOR', 'ANALYST'].map((rc) => (
                  <option key={rc} value={rc}>{rc}</option>
                ))}
              </select>
              {['ACCOUNT_ADMIN', 'CONSULTANT'].includes(roleForm.roleCode) && (
                <input type="number" value={roleForm.accountId} onChange={(e) => setRoleForm({ ...roleForm, accountId: e.target.value })} placeholder="Account ID" className="px-2.5 py-1.5 border border-[#E5E7EB] rounded" />
              )}
              {['RECRUITER', 'HIRING_MANAGER'].includes(roleForm.roleCode) && (
                <input type="number" value={roleForm.organisationId} onChange={(e) => setRoleForm({ ...roleForm, organisationId: e.target.value })} placeholder="Organisation ID" className="px-2.5 py-1.5 border border-[#E5E7EB] rounded" />
              )}
              <button onClick={() => assignRole.mutate()} disabled={assignRole.isPending} className="px-3 py-1.5 rounded bg-[#315C75] text-white font-medium disabled:opacity-50">
                {assignRole.isPending ? 'Assigning...' : 'Assign Role'}
              </button>
            </div>
          </div>
        </div>

        <div className="bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-3 text-xs">
          <h2 className="text-sm font-semibold text-[#20252D]">Affiliated Organisations & Activity</h2>
          {orgs.length > 0 && (
            <ul className="space-y-1.5">
              {orgs.map((o: any) => (
                <li key={o.id} className="flex items-center justify-between p-2 rounded bg-[#F7F8FA] border border-[#E5E7EB]">
                  <Link to={`/super-admin/organisations/${o.id}`} className="font-medium text-[#315C75] hover:underline">{o.name}</Link>
                  <StatusBadge variant={o.verification_status === 'VERIFIED' ? 'success' : 'warning'}>{o.verification_status}</StatusBadge>
                </li>
              ))}
            </ul>
          )}
          <h3 className="font-semibold text-[#20252D] pt-2">Recent Audit Events ({audit.length})</h3>
          {audit.length === 0 ? (
            <p className="text-[#667085]">No audit events recorded for this user.</p>
          ) : (
            <ul className="divide-y divide-[#E5E7EB]">
              {audit.map((a: any) => (
                <li key={a.id} className="py-1.5 flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] text-[#20252D] truncate">{JSON.stringify(a.after_data || {})}</span>
                  <span className="text-[10px] text-[#98A2B3] shrink-0">{new Date(a.created_at).toLocaleDateString()}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
