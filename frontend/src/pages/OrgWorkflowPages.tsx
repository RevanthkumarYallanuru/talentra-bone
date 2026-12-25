import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, XCircle, Building2, Search, UserX } from 'lucide-react';
import { apiRequest, ApiClientError } from '../lib/api';
import {
  PageHeader,
  StatusBadge,
  LoadingSkeleton,
  ErrorState,
  EmptyState,
  PaginationBar,
} from '../components/ui/primitives';

interface OrgRow {
  id: string;
  account_id: string;
  organisation_name: string;
  display_name: string | null;
  organisation_type: string;
  organisation_status: string;
  verification_status: string;
  website_url: string | null;
  created_at: string;
}

export function SuperAdminOrgsPage({
  typeFilter,
  title,
  description,
  canVerify = false,
}: {
  typeFilter?: 'EMPLOYER' | 'CONSULTANCY';
  title: string;
  description: string;
  canVerify?: boolean;
}) {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [verStatus, setVerStatus] = useState<string>('');
  const [page, setPage] = useState(1);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['orgs', typeFilter || 'ALL', verStatus, search, page],
    queryFn: () => {
      const qs = new URLSearchParams();
      if (typeFilter) qs.set('type', typeFilter);
      if (verStatus) qs.set('verification', verStatus);
      if (search.trim()) qs.set('search', search.trim());
      qs.set('limit', '25');
      qs.set('page', String(page));
      return apiRequest<{
        data: OrgRow[];
        pagination: { page: number; totalCount: number; totalPages: number; hasPrev: boolean; hasMore: boolean };
      }>(`/organisations?${qs.toString()}`);
    },
  });

  const [actionNotice, setActionNotice] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const showNotice = (type: 'ok' | 'err', msg: string) => {
    setActionNotice({ type, msg });
    setTimeout(() => setActionNotice(null), 4000);
  };

  const verifyMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'VERIFIED' | 'REJECTED' }) =>
      apiRequest(`/organisations/${id}/verify`, {
        method: 'POST',
        body: JSON.stringify({ status }),
      }),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['orgs'] });
      showNotice('ok', `Organisation #${vars.id} marked ${vars.status}.`);
    },
    onError: (e: Error) => showNotice('err', e.message),
  });

  const statusMutation = useMutation({
    mutationFn: ({ id, statusCode }: { id: string; statusCode: 'ACTIVE' | 'SUSPENDED' }) =>
      apiRequest(`/organisations/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ statusCode }),
      }),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['orgs'] });
      showNotice('ok', `Organisation #${vars.id} set to ${vars.statusCode}.`);
    },
    onError: (e: Error) => showNotice('err', e.message),
  });

  const badgeVariant = (v: string) =>
    v === 'VERIFIED' ? 'success' : v === 'PENDING' ? 'warning' : 'error';

  return (
    <div className="space-y-5">
      <PageHeader title={title} description={description} />

      {actionNotice && (
        <div className={`px-4 py-2 rounded-md text-xs font-medium border ${actionNotice.type === 'ok' ? 'bg-[#23845B]/10 border-[#23845B]/30 text-[#23845B]' : 'bg-[#C24141]/10 border-[#C24141]/30 text-[#C24141]'}`}>
          {actionNotice.msg}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative">
          <Search className="w-4 h-4 text-[#98A2B3] absolute left-3 top-2.5" />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search by organisation name..."
            className="pl-9 pr-3 py-2 text-xs bg-white border border-[#E5E7EB] rounded-md w-64 focus:outline-none focus:border-[#315C75]"
          />
        </div>
        <select
          value={verStatus}
          onChange={(e) => {
            setVerStatus(e.target.value);
            setPage(1);
          }}
          className="px-3 py-2 text-xs bg-white border border-[#E5E7EB] rounded-md"
        >
          <option value="">All verification states</option>
          <option value="PENDING">Pending</option>
          <option value="VERIFIED">Verified</option>
          <option value="REJECTED">Rejected</option>
        </select>
      </div>

      {isLoading && <LoadingSkeleton rows={6} />}
      {error && (
        <ErrorState
          message={error instanceof Error ? error.message : 'Unable to load organisations.'}
          onRetry={() => refetch()}
        />
      )}

      {data && data.data.length === 0 && (
        <EmptyState
          title="No matching organisations"
          description="Try clearing your search or verification status filter."
          icon={<Building2 className="w-7 h-7" />}
        />
      )}

      {data && data.data.length > 0 && (
        <>
        <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-[#F1F3F5] text-[#667085] border-b border-[#E5E7EB]">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium">Organisation</th>
                <th className="text-left px-4 py-2.5 font-medium">Type</th>
                <th className="text-left px-4 py-2.5 font-medium">Verification</th>
                <th className="text-left px-4 py-2.5 font-medium">Status</th>
                {canVerify && <th className="text-right px-4 py-2.5 font-medium">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {data.data.map((org) => (
                <tr key={org.id} className="hover:bg-[#F7F8FA]">
                  <td className="px-4 py-3 font-medium text-[#20252D]">
                    <Link to={`/super-admin/organisations/${org.id}`} className="hover:text-[#315C75] hover:underline">
                      {org.display_name || org.organisation_name}
                    </Link>
                    <div className="text-[11px] text-[#98A2B3]">ID #{org.id} · Account #{org.account_id}</div>
                  </td>
                  <td className="px-4 py-3 text-[#667085]">{org.organisation_type}</td>
                  <td className="px-4 py-3">
                    <StatusBadge variant={badgeVariant(org.verification_status)}>
                      {org.verification_status}
                    </StatusBadge>
                  </td>
                  <td className="px-4 py-3 text-[#667085]">{org.organisation_status}</td>
                  {canVerify && (
                    <td className="px-4 py-3 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {org.verification_status === 'PENDING' && (
                          <>
                            <button
                              onClick={() => verifyMutation.mutate({ id: org.id, status: 'VERIFIED' })}
                              disabled={verifyMutation.isPending}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium bg-[#23845B]/10 text-[#23845B] hover:bg-[#23845B]/20"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" /> Approve
                            </button>
                            <button
                              onClick={() => verifyMutation.mutate({ id: org.id, status: 'REJECTED' })}
                              disabled={verifyMutation.isPending}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium bg-[#C24141]/10 text-[#C24141] hover:bg-[#C24141]/20"
                            >
                              <XCircle className="w-3.5 h-3.5" /> Reject
                            </button>
                          </>
                        )}
                        {org.organisation_status === 'ACTIVE' ? (
                          <button
                            onClick={() => statusMutation.mutate({ id: org.id, statusCode: 'SUSPENDED' })}
                            disabled={statusMutation.isPending}
                            className="px-2.5 py-1 rounded text-[11px] font-medium border border-[#C24141]/30 text-[#C24141] hover:bg-[#C24141]/10"
                          >
                            Suspend
                          </button>
                        ) : (
                          <button
                            onClick={() => statusMutation.mutate({ id: org.id, statusCode: 'ACTIVE' })}
                            disabled={statusMutation.isPending}
                            className="px-2.5 py-1 rounded text-[11px] font-medium border border-[#23845B]/30 text-[#23845B] hover:bg-[#23845B]/10"
                          >
                            Activate
                          </button>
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

export function OrgProfilePage() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['org-profile'],
    queryFn: () => apiRequest<{ data: OrgRow[] }>('/organisation/profile'),
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Organisation Profile"
        description="Tenant-scoped organisation details enforced by PostgreSQL RLS."
      />
      {isLoading && <LoadingSkeleton rows={3} />}
      {error && (
        <ErrorState
          message={error instanceof Error ? error.message : 'Unable to load organisation profile.'}
          onRetry={() => refetch()}
        />
      )}
      {data && data.data.length === 0 && (
        <EmptyState
          title="No organisation linked"
          description="Your account is not currently scoped to an organisation."
          icon={<Building2 className="w-7 h-7" />}
        />
      )}
      {data &&
        data.data.map((org) => (
          <div key={org.id} className="bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-2">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-[#20252D]">{org.organisation_name}</h2>
              <StatusBadge variant={org.verification_status === 'VERIFIED' ? 'success' : 'warning'}>
                {org.verification_status}
              </StatusBadge>
            </div>
            <div className="text-xs text-[#667085]">
              Type: {org.organisation_type} · Status: {org.organisation_status} · Account #{org.account_id}
            </div>
          </div>
        ))}
    </div>
  );
}

interface RecruiterRow {
  id: string;
  organisation_id: string;
  organisation_name: string;
  recruiter_user_account_id: string;
  login_email: string;
  display_name: string | null;
  valid_from: string;
  revoked_at: string | null;
  assigned_jobs_count?: number;
}

export function OrgRecruitersPage() {
  const qc = useQueryClient();
  const [recruiterEmail, setRecruiterEmail] = useState('');
  const [assignMsg, setAssignMsg] = useState<string | null>(null);
  const [assignErr, setAssignErr] = useState<string | null>(null);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['org-recruiters'],
    queryFn: () => apiRequest<{ data: RecruiterRow[] }>('/organisation/recruiters'),
  });

  const assignMutation = useMutation({
    mutationFn: (email: string) =>
      apiRequest('/organisation/employees', {
        method: 'POST',
        body: JSON.stringify({ email, roleCode: 'RECRUITER' }),
      }),
    onSuccess: () => {
      setRecruiterEmail('');
      setAssignErr(null);
      setAssignMsg('Recruiter assigned to your organisation.');
      qc.invalidateQueries({ queryKey: ['org-recruiters'] });
      qc.invalidateQueries({ queryKey: ['org-employees'] });
    },
    onError: (e) => {
      setAssignMsg(null);
      setAssignErr(e instanceof Error ? e.message : 'Unable to assign recruiter.');
    },
  });

  const endMutation = useMutation({
    mutationFn: ({ recruiterUserId, organisationId }: { recruiterUserId: string; organisationId: string }) =>
      apiRequest(`/organisation/recruiters/${recruiterUserId}/end`, {
        method: 'POST',
        body: JSON.stringify({ organisationId: Number(organisationId) }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['org-recruiters'] });
      qc.invalidateQueries({ queryKey: ['org-employees'] });
    },
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Recruiters"
        description="Assign registered users as organisation-scoped recruiters, track workload, and manage active memberships."
      />

      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!recruiterEmail.trim()) return;
          assignMutation.mutate(recruiterEmail.trim());
        }}
        className="bg-white border border-[#E5E7EB] rounded-lg p-4 flex flex-wrap items-center gap-3"
      >
        <input
          type="email"
          required
          value={recruiterEmail}
          onChange={(e) => setRecruiterEmail(e.target.value)}
          placeholder="Registered user email to assign as Recruiter..."
          className="flex-1 min-w-[240px] px-3 py-2 text-xs bg-white border border-[#E5E7EB] rounded-md"
        />
        <button
          type="submit"
          disabled={assignMutation.isPending}
          className="px-4 py-2 text-xs font-medium text-white bg-[#315C75] hover:bg-[#274B60] rounded-md disabled:opacity-50"
        >
          {assignMutation.isPending ? 'Assigning...' : 'Assign Recruiter'}
        </button>
        {assignMsg && <span className="text-xs text-[#23845B] font-medium">{assignMsg}</span>}
        {assignErr && <span className="text-xs text-[#C24141] font-medium">{assignErr}</span>}
      </form>

      {isLoading && <LoadingSkeleton rows={4} />}
      {error && (
        <ErrorState
          message={error instanceof Error ? error.message : 'Unable to load recruiters.'}
          onRetry={() => refetch()}
        />
      )}
      {data && data.data.length === 0 && (
        <EmptyState
          title="No recruiters assigned"
          description="Assign a registered user above to add an active recruiter to your organisation."
        />
      )}
      {data && data.data.length > 0 && (
        <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-[#F1F3F5] text-[#667085] border-b border-[#E5E7EB]">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium">Recruiter</th>
                <th className="text-left px-4 py-2.5 font-medium">Organisation</th>
                <th className="text-left px-4 py-2.5 font-medium">Assigned Jobs</th>
                <th className="text-left px-4 py-2.5 font-medium">Status</th>
                <th className="text-right px-4 py-2.5 font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {data.data.map((r) => (
                <tr key={r.id}>
                  <td className="px-4 py-3 font-medium text-[#20252D]">
                    {r.display_name || r.login_email}
                    <div className="text-[11px] text-[#98A2B3]">{r.login_email}</div>
                  </td>
                  <td className="px-4 py-3 text-[#667085]">{r.organisation_name}</td>
                  <td className="px-4 py-3 font-mono text-[#315C75]">{r.assigned_jobs_count ?? 0}</td>
                  <td className="px-4 py-3">
                    <StatusBadge variant={r.revoked_at ? 'neutral' : 'success'}>
                      {r.revoked_at ? 'Ended' : 'Active'}
                    </StatusBadge>
                  </td>
                  <td className="px-4 py-3 text-right">
                    {!r.revoked_at && (
                      <button
                        onClick={() =>
                          endMutation.mutate({
                            recruiterUserId: r.recruiter_user_account_id,
                            organisationId: r.organisation_id,
                          })
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-medium bg-[#C24141]/10 text-[#C24141] hover:bg-[#C24141]/20"
                      >
                        <UserX className="w-3.5 h-3.5" /> End membership
                      </button>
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

export function LiveOnboardingForm({ type }: { type: 'organisation' | 'consultancy' }) {
  const [name, setName] = useState('');
  const [website, setWebsite] = useState('');
  const [description, setDescription] = useState('');
  const [result, setResult] = useState<{ organisationId: number; verificationStatus: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiRequest<{ data: { organisationId: number; verificationStatus: string } }>(
        `/onboarding/${type}`,
        {
          method: 'POST',
          body: JSON.stringify({
            organisationName: name,
            websiteUrl: website || undefined,
            description: description || undefined,
          }),
        }
      );
      setResult(res.data);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Submission failed. Please sign in first.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F7F8FA] flex items-center justify-center px-4 py-12">
      <div className="w-full max-w-lg bg-white border border-[#E5E7EB] rounded-lg p-7">
        <div className="text-lg font-semibold text-[#315C75]">Talentra</div>
        <h1 className="text-xl font-semibold text-[#20252D] mt-2 capitalize">{type} Onboarding</h1>
        <p className="text-sm text-[#667085] mt-1">
          Submit details to register your {type} in <code>PENDING</code> verification state.
        </p>

        {result ? (
          <div className="mt-5 p-4 rounded-md bg-[#23845B]/10 border border-[#23845B]/25 text-xs text-[#23845B]">
            Submitted successfully! Organisation #{result.organisationId} is now <strong>{result.verificationStatus}</strong> pending Super Admin approval.
          </div>
        ) : (
          <form onSubmit={onSubmit} className="mt-5 space-y-4">
            {error && (
              <div className="p-3 rounded-md bg-[#C24141]/10 border border-[#C24141]/25 text-xs text-[#C24141]">
                {error}
              </div>
            )}
            <div>
              <label className="block text-xs font-medium text-[#20252D] mb-1 capitalize">{type} Name</label>
              <input
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#315C75]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#20252D] mb-1">Website URL (optional)</label>
              <input
                type="url"
                value={website}
                onChange={(e) => setWebsite(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#315C75]"
                placeholder="https://example.com"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-[#20252D] mb-1">Description (optional)</label>
              <textarea
                rows={3}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-[#E5E7EB] rounded-md focus:outline-none focus:border-[#315C75]"
              />
            </div>
            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2 px-4 rounded-md bg-[#315C75] hover:bg-[#274B60] text-white text-sm font-medium disabled:opacity-60"
            >
              {submitting ? 'Submitting...' : `Submit ${type} for verification`}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
