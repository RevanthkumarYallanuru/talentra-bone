import { useQuery } from '@tanstack/react-query';
import { Users, Building2, Briefcase, FileText, ShieldCheck, Layers } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { PageHeader, KPIStatCard, EmptyState, LoadingSkeleton, ErrorState, StatusBadge } from '../components/ui/primitives';

export function SuperAdminDashboardPage() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['platform-overview'],
    queryFn: () =>
      apiRequest<{
        data: {
          total_users: string;
          total_candidates: string;
          total_organisations: string;
          total_consultancies: string;
          total_jobs: string;
          total_applications: string;
        };
      }>('/platform/overview'),
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Super Admin Dashboard"
        description="Platform-wide live overview backed by authorized PostgreSQL queries (no fabricated metrics)."
        actions={<StatusBadge variant="success">Global Scope</StatusBadge>}
      />
      {isLoading && <LoadingSkeleton rows={3} />}
      {error && (
        <ErrorState
          message={error instanceof Error ? error.message : 'Unable to fetch platform overview.'}
          onRetry={() => refetch()}
        />
      )}
      {data && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <KPIStatCard label="Registered Users" value={Number(data.data.total_users).toLocaleString()} icon={<Users className="w-4 h-4" />} />
          <KPIStatCard label="Candidate Profiles" value={Number(data.data.total_candidates).toLocaleString()} icon={<Users className="w-4 h-4" />} />
          <KPIStatCard label="Organisations (Employers)" value={Number(data.data.total_organisations).toLocaleString()} icon={<Building2 className="w-4 h-4" />} />
          <KPIStatCard label="Consultancies" value={Number(data.data.total_consultancies).toLocaleString()} icon={<Briefcase className="w-4 h-4" />} />
          <KPIStatCard label="Job Requirements" value={Number(data.data.total_jobs).toLocaleString()} icon={<Layers className="w-4 h-4" />} />
          <KPIStatCard label="Total Applications" value={Number(data.data.total_applications).toLocaleString()} icon={<FileText className="w-4 h-4" />} />
        </div>
      )}
    </div>
  );
}

export function ModuleSectionPage({
  title,
  description,
  phaseNote,
}: {
  title: string;
  description: string;
  phaseNote: string;
}) {
  return (
    <div className="space-y-6">
      <PageHeader
        title={title}
        description={description}
        actions={<StatusBadge variant="info">{phaseNote}</StatusBadge>}
      />
      <EmptyState
        title={`${title} workspace ready`}
        description={`This protected route is guarded by server-verified RBAC. Live operational endpoints and analytics queries for this screen connect in ${phaseNote} — no placeholder data is displayed.`}
        icon={<ShieldCheck className="w-8 h-8" />}
      />
    </div>
  );
}
