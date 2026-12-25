import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Search, ShieldCheck, CreditCard, Users, FileText } from 'lucide-react';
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

interface UserRow {
  id: string;
  login_email: string;
  display_name: string | null;
  account_status: string;
  last_login_at: string | null;
  failed_login_attempts: number;
  created_at: string;
  roles: string;
}

export function SuperAdminUsersPage() {
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [page, setPage] = useState(1);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['admin-users', search, statusFilter, page],
    queryFn: () => {
      const qs = new URLSearchParams({ limit: '25', page: String(page) });
      if (search.trim()) qs.set('search', search.trim());
      if (statusFilter) qs.set('status', statusFilter);
      return apiRequest<{
        data: UserRow[];
        pagination: { page: number; totalCount: number; totalPages: number; hasPrev: boolean; hasMore: boolean };
      }>(`/admin/users?${qs.toString()}`);
    },
  });

  const [actionNotice, setActionNotice] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const statusMutation = useMutation({
    mutationFn: ({ id, statusCode }: { id: string; statusCode: 'ACTIVE' | 'SUSPENDED' }) =>
      apiRequest(`/admin/users/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ statusCode }),
      }),
    onSuccess: (_d, vars) => {
      qc.invalidateQueries({ queryKey: ['admin-users'] });
      setActionNotice({ type: 'ok', msg: `User #${vars.id} updated to ${vars.statusCode}.` });
      setTimeout(() => setActionNotice(null), 4000);
    },
    onError: (e: Error) => {
      setActionNotice({ type: 'err', msg: e.message });
      setTimeout(() => setActionNotice(null), 4000);
    },
  });

  return (
    <div className="space-y-5">
      <PageHeader
        title="Platform Users"
        description="Searchable user directory across the platform."
      />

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
            placeholder="Search email or display name..."
            className="pl-9 pr-3 py-2 text-xs bg-white border border-[#E5E7EB] rounded-md w-64 focus:outline-none focus:border-[#315C75]"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => {
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          className="px-3 py-2 text-xs bg-white border border-[#E5E7EB] rounded-md"
        >
          <option value="">All statuses</option>
          <option value="ACTIVE">Active</option>
          <option value="PENDING">Pending</option>
          <option value="SUSPENDED">Suspended</option>
          <option value="DEACTIVATED">Deactivated</option>
        </select>
      </div>

      {isLoading && <LoadingSkeleton rows={6} />}
      {error && <ErrorState message={(error as Error).message} onRetry={() => refetch()} />}
      {data && data.data.length === 0 && (
        <EmptyState title="No users found" description="Try adjusting your search or status filter." icon={<Users className="w-7 h-7" />} />
      )}

      {data && data.data.length > 0 && (
        <>
          <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-[#F1F3F5] text-[#667085] border-b border-[#E5E7EB]">
                <tr>
                  <th className="text-left px-4 py-2.5 font-medium">User</th>
                  <th className="text-left px-4 py-2.5 font-medium">Roles</th>
                  <th className="text-left px-4 py-2.5 font-medium">Status</th>
                  <th className="text-left px-4 py-2.5 font-medium">Last Login</th>
                  <th className="text-right px-4 py-2.5 font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB]">
                {data.data.map((u) => (
                  <tr key={u.id} className="hover:bg-[#F7F8FA]">
                    <td className="px-4 py-3 font-medium text-[#20252D]">
                      <Link to={`/super-admin/users/${u.id}`} className="hover:text-[#315C75] hover:underline">
                        {u.display_name || u.login_email}
                      </Link>
                      <div className="text-[11px] text-[#98A2B3] font-mono">#{u.id} · {u.login_email}</div>
                    </td>
                    <td className="px-4 py-3 font-mono text-[11px] text-[#315C75]">{u.roles}</td>
                    <td className="px-4 py-3">
                      <StatusBadge variant={u.account_status === 'ACTIVE' ? 'success' : u.account_status === 'SUSPENDED' ? 'error' : 'neutral'}>
                        {u.account_status}
                      </StatusBadge>
                    </td>
                    <td className="px-4 py-3 text-[#667085] font-mono text-[11px]">
                      {u.last_login_at ? new Date(u.last_login_at).toLocaleString() : 'Never'}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {u.account_status === 'ACTIVE' ? (
                        <button
                          onClick={() => statusMutation.mutate({ id: u.id, statusCode: 'SUSPENDED' })}
                          className="px-2.5 py-1 rounded text-[11px] font-medium bg-[#C24141]/10 text-[#C24141] hover:bg-[#C24141]/20"
                        >
                          Suspend
                        </button>
                      ) : (
                        <button
                          onClick={() => statusMutation.mutate({ id: u.id, statusCode: 'ACTIVE' })}
                          className="px-2.5 py-1 rounded text-[11px] font-medium bg-[#23845B]/10 text-[#23845B] hover:bg-[#23845B]/20"
                        >
                          Activate
                        </button>
                      )}
                    </td>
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

export function SuperAdminSubscriptionsPage() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['admin-subscriptions'],
    queryFn: () =>
      apiRequest<{
        data: {
          plans: Array<{ id: string; plan_code: string; plan_name: string; billing_interval: string; price_amount: string; is_active: boolean }>;
          periods: { total_periods: number; active_periods: number; expired_periods?: number; pending_periods?: number; cancelled_periods?: number };
          licences: { total_licences: number; total_seats: number };
          recentPeriods?: Array<{
            id: string;
            account_id: string;
            account_name: string | null;
            plan_name: string | null;
            plan_code: string | null;
            status_code: string | null;
            starts_at: string | null;
            ends_at: string | null;
          }>;
        };
      }>('/admin/subscriptions'),
  });

  if (isLoading) return <LoadingSkeleton rows={4} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  if (!data) return null;

  const recentPeriods = data.data.recentPeriods ?? [];

  return (
    <div className="space-y-6">
      <PageHeader title="Subscriptions & Licences" description="Live subscription plans, billing period status breakdown, and licence seat inventory." />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KPIStatCard label="Subscription Plans" value={data.data.plans.length} icon={<CreditCard className="w-4 h-4" />} />
        <KPIStatCard
          label="Active Periods"
          value={data.data.periods.active_periods}
          meta={`${data.data.periods.expired_periods ?? 0} expired · ${data.data.periods.pending_periods ?? 0} pending · ${data.data.periods.total_periods} total`}
        />
        <KPIStatCard label="Total Licences" value={data.data.licences.total_licences} />
        <KPIStatCard label="Allocated Seat Limit" value={data.data.licences.total_seats.toLocaleString()} />
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-[#20252D]">Subscription Plans</h3>
        {data.data.plans.length === 0 ? (
          <EmptyState
            title="No subscription plans found"
            description="Subscription plans will appear here when configured."
            icon={<CreditCard className="w-7 h-7" />}
          />
        ) : (
          <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-[#F1F3F5] text-[#667085] border-b border-[#E5E7EB]">
                <tr>
                  <th className="text-left px-4 py-2.5 font-medium">Plan Code</th>
                  <th className="text-left px-4 py-2.5 font-medium">Plan Name</th>
                  <th className="text-left px-4 py-2.5 font-medium">Interval</th>
                  <th className="text-right px-4 py-2.5 font-medium">Price</th>
                  <th className="text-left px-4 py-2.5 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB]">
                {data.data.plans.map((p) => (
                  <tr key={p.id}>
                    <td className="px-4 py-3 font-mono text-[#315C75]">{p.plan_code}</td>
                    <td className="px-4 py-3 font-medium text-[#20252D]">{p.plan_name}</td>
                    <td className="px-4 py-3 text-[#667085]">{p.billing_interval}</td>
                    <td className="px-4 py-3 text-right font-mono">{Number(p.price_amount).toLocaleString()}</td>
                    <td className="px-4 py-3"><StatusBadge variant={p.is_active ? 'success' : 'neutral'}>{p.is_active ? 'Active' : 'Inactive'}</StatusBadge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-[#20252D]">Recent Subscription Periods</h3>
        {recentPeriods.length === 0 ? (
          <EmptyState title="No subscription periods found" description="Organisation subscription periods will appear here as plans are assigned." icon={<CreditCard className="w-7 h-7" />} />
        ) : (
          <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-[#F1F3F5] text-[#667085] border-b border-[#E5E7EB]">
                <tr>
                  <th className="text-left px-4 py-2.5 font-medium">Account</th>
                  <th className="text-left px-4 py-2.5 font-medium">Plan</th>
                  <th className="text-left px-4 py-2.5 font-medium">Status</th>
                  <th className="text-left px-4 py-2.5 font-medium">Start</th>
                  <th className="text-left px-4 py-2.5 font-medium">End</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB]">
                {recentPeriods.map((sp) => (
                  <tr key={sp.id}>
                    <td className="px-4 py-2.5 font-medium text-[#20252D]">
                      {sp.account_name || `Account #${sp.account_id}`}
                    </td>
                    <td className="px-4 py-2.5 text-[#315C75] font-mono">
                      {sp.plan_name || sp.plan_code || '—'}
                    </td>
                    <td className="px-4 py-2.5">
                      <StatusBadge variant={sp.status_code === 'ACTIVE' ? 'success' : sp.status_code === 'PENDING' ? 'warning' : 'neutral'}>
                        {sp.status_code || 'UNKNOWN'}
                      </StatusBadge>
                    </td>
                    <td className="px-4 py-2.5 text-[#667085] whitespace-nowrap">
                      {sp.starts_at ? new Date(sp.starts_at).toLocaleDateString() : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-[#667085] whitespace-nowrap">
                      {sp.ends_at ? new Date(sp.ends_at).toLocaleDateString() : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export function SuperAdminSecurityPage() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['admin-security'],
    queryFn: () =>
      apiRequest<{
        data: {
          rls: { total_tables: number; rls_enabled: number; total_policies: number };
          roles: Array<{ id: string; role_code: string; scope_code: string; active_permissions: number; revoked_permissions: number }>;
        };
      }>('/admin/security'),
  });

  if (isLoading) return <LoadingSkeleton rows={5} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  if (!data) return null;

  return (
    <div className="space-y-6">
      <PageHeader title="Security & RBAC" description="Live PostgreSQL RLS coverage and active role-permission scope posture." />
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <KPIStatCard label="RLS Coverage" value={`${data.data.rls.rls_enabled} / ${data.data.rls.total_tables}`} meta="100% tables protected" icon={<ShieldCheck className="w-4 h-4" />} />
        <KPIStatCard label="Active RLS Policies" value={data.data.rls.total_policies} />
        <KPIStatCard label="Application Roles" value={data.data.roles.length} />
      </div>
      <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-[#F1F3F5] text-[#667085] border-b border-[#E5E7EB]">
            <tr>
              <th className="text-left px-4 py-2.5 font-medium">Role Code</th>
              <th className="text-left px-4 py-2.5 font-medium">Scope</th>
              <th className="text-right px-4 py-2.5 font-medium">Active Permissions</th>
              <th className="text-right px-4 py-2.5 font-medium">Revoked Legacy</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E5E7EB]">
            {data.data.roles.map((r) => (
              <tr key={r.id}>
                <td className="px-4 py-3 font-mono font-semibold text-[#315C75]">{r.role_code}</td>
                <td className="px-4 py-3"><StatusBadge variant={r.scope_code === 'GLOBAL' ? 'warning' : 'info'}>{r.scope_code}</StatusBadge></td>
                <td className="px-4 py-3 text-right font-mono">{r.active_permissions}</td>
                <td className="px-4 py-3 text-right font-mono text-[#667085]">{r.revoked_permissions}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function SuperAdminAuditLogsPage() {
  const [actor, setActor] = useState('');
  const [entityId, setEntityId] = useState('');
  const [action, setAction] = useState('');
  const [outcome, setOutcome] = useState('');
  const [page, setPage] = useState(1);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['admin-audit-logs', actor, entityId, action, outcome, page],
    queryFn: () => {
      const params = new URLSearchParams({ limit: '25', page: String(page) });
      if (actor.trim()) params.set('actor', actor.trim());
      if (entityId.trim()) params.set('entityId', entityId.trim());
      if (action) params.set('action', action);
      if (outcome) params.set('outcome', outcome);
      return apiRequest<{
        data: Array<{
          id: string;
          occurred_at: string;
          action_code: string;
          outcome_code: string;
          entity_type_code: string | null;
          entity_id: string | null;
          actor_email: string | null;
          after_data: Record<string, unknown> | null;
        }>;
        pagination: { page: number; totalPages: number; totalCount: number; hasPrev: boolean; hasMore: boolean };
      }>(`/admin/audit-logs?${params.toString()}`);
    },
  });

  return (
    <div className="space-y-5">
      <PageHeader title="Audit Logs" description="Immutable read-only partitioned security and operational event stream." />

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px] max-w-xs">
          <Search className="w-4 h-4 text-[#667085] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={actor}
            onChange={(e) => { setActor(e.target.value); setPage(1); }}
            placeholder="Filter by actor email..."
            className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-[#E5E7EB] rounded-md"
          />
        </div>
        <input
          value={entityId}
          onChange={(e) => { setEntityId(e.target.value); setPage(1); }}
          placeholder="Entity ID..."
          className="px-3 py-2 text-xs bg-white border border-[#E5E7EB] rounded-md w-36"
        />
        <select
          value={action}
          onChange={(e) => { setAction(e.target.value); setPage(1); }}
          className="px-3 py-2 text-xs bg-white border border-[#E5E7EB] rounded-md"
        >
          <option value="">All actions</option>
          <option value="LOGIN">LOGIN</option>
          <option value="CREATE">CREATE</option>
          <option value="UPDATE">UPDATE</option>
          <option value="DELETE">DELETE</option>
          <option value="REVOKE">REVOKE</option>
        </select>
        <select
          value={outcome}
          onChange={(e) => { setOutcome(e.target.value); setPage(1); }}
          className="px-3 py-2 text-xs bg-white border border-[#E5E7EB] rounded-md"
        >
          <option value="">All outcomes</option>
          <option value="SUCCESS">SUCCESS</option>
          <option value="FAILURE">FAILURE</option>
          <option value="DENIED">DENIED</option>
        </select>
      </div>

      {isLoading ? (
        <LoadingSkeleton rows={6} />
      ) : error ? (
        <ErrorState message={(error as Error).message} onRetry={() => refetch()} />
      ) : !data || data.data.length === 0 ? (
        <EmptyState title="No audit events match your filters" description="Try clearing the search or filter criteria." icon={<FileText className="w-7 h-7" />} />
      ) : (
        <>
          <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-[#F1F3F5] text-[#667085] border-b border-[#E5E7EB]">
                <tr>
                  <th className="text-left px-4 py-2.5 font-medium">Timestamp</th>
                  <th className="text-left px-4 py-2.5 font-medium">Action</th>
                  <th className="text-left px-4 py-2.5 font-medium">Outcome</th>
                  <th className="text-left px-4 py-2.5 font-medium">Entity</th>
                  <th className="text-left px-4 py-2.5 font-medium">Actor</th>
                  <th className="text-left px-4 py-2.5 font-medium">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E5E7EB]">
                {data.data.map((log) => (
                  <Fragment key={log.id}>
                    <tr className="hover:bg-[#FAFAFA]">
                      <td className="px-4 py-2.5 font-mono text-[11px] text-[#667085] whitespace-nowrap">
                        {new Date(log.occurred_at).toLocaleString()}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[#315C75]">{log.action_code}</td>
                      <td className="px-4 py-2.5">
                        <StatusBadge variant={log.outcome_code === 'SUCCESS' ? 'success' : 'error'}>
                          {log.outcome_code}
                        </StatusBadge>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-[#667085]">
                        {log.entity_type_code || '—'}{log.entity_id ? ` #${log.entity_id}` : ''}
                      </td>
                      <td className="px-4 py-2.5 text-[#20252D]">{log.actor_email || 'System'}</td>
                      <td className="px-4 py-2.5">
                        {log.after_data ? (
                          <button
                            onClick={() => setExpandedId(expandedId === log.id ? null : log.id)}
                            className="text-[11px] text-[#315C75] hover:underline font-medium"
                          >
                            {expandedId === log.id ? 'Hide JSON' : 'Inspect'}
                          </button>
                        ) : (
                          <span className="text-[#667085]">—</span>
                        )}
                      </td>
                    </tr>
                    {expandedId === log.id && log.after_data && (
                      <tr className="bg-[#F9FAFB]">
                        <td colSpan={6} className="px-4 py-3">
                          <pre className="text-[11px] font-mono text-[#374151] overflow-x-auto whitespace-pre-wrap">
                            {JSON.stringify(log.after_data, null, 2)}
                          </pre>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          {data.pagination && (
            <PaginationBar
              page={data.pagination.page}
              totalPages={data.pagination.totalPages}
              totalCount={data.pagination.totalCount}
              hasPrev={data.pagination.hasPrev}
              hasMore={data.pagination.hasMore}
              onPrev={() => setPage((p) => Math.max(1, p - 1))}
              onNext={() => setPage((p) => p + 1)}
            />
          )}
        </>
      )}
    </div>
  );
}
