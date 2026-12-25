import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  BarElement,
  LineElement,
  PointElement,
  ArcElement,
  Filler,
  Tooltip,
  Legend,
} from 'chart.js';
import { Bar, Line, Doughnut } from 'react-chartjs-2';
import {
  Users,
  Building2,
  Briefcase,
  FileText,
  Layers,
  Calendar,
  Award,
  CheckCircle2,
  Clock,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  PageHeader,
  KPIStatCard,
  LoadingSkeleton,
  DashboardSkeleton,
  ErrorState,
  EmptyState,
  StatusBadge,
} from '../components/ui/primitives';

ChartJS.register(CategoryScale, LinearScale, BarElement, LineElement, PointElement, ArcElement, Filler, Tooltip, Legend);

const PALETTE = ['#315C75', '#527F83', '#3B6FB6', '#23845B', '#B7791F', '#C24141', '#667085', '#475467', '#7F8C9A', '#98A2B3'];

const INTERACTIVE_TOOLTIP = {
  backgroundColor: '#20252D',
  titleColor: '#FFFFFF',
  bodyColor: '#E5E7EB',
  padding: 10,
  cornerRadius: 6,
  displayColors: true,
};

const BAR_OPTS = {
  responsive: true,
  maintainAspectRatio: false,
  interaction: { mode: 'index' as const, intersect: false },
  plugins: { legend: { display: false }, tooltip: INTERACTIVE_TOOLTIP },
  scales: {
    x: { grid: { display: false }, ticks: { color: '#667085', font: { size: 11 } } },
    y: { grid: { color: '#E5E7EB' }, ticks: { color: '#667085', font: { size: 11 } } },
  },
};

type Granularity = 'daily' | 'weekly' | 'monthly' | 'yearly';

export function LiveSuperAdminDashboard() {
  const [granularity, setGranularity] = useState<Granularity>('monthly');
  const [yearPreset, setYearPreset] = useState<'ALL' | '2024' | '2025' | '2026' | 'CUSTOM'>('ALL');
  const [customFrom, setCustomFrom] = useState('2024-01-01');
  const [customTo, setCustomTo] = useState('2026-12-31');
  const [activeSeries, setActiveSeries] = useState({
    submitted: true,
    shortlisted: true,
    interviews: true,
    hires: true,
  });

  const dateFrom =
    yearPreset === 'CUSTOM' ? customFrom : yearPreset === 'ALL' ? '2024-01-01' : `${yearPreset}-01-01`;
  const dateTo =
    yearPreset === 'CUSTOM' ? customTo : yearPreset === 'ALL' ? '2026-12-31' : `${yearPreset}-12-31`;

  const granularityLabel =
    granularity === 'daily'
      ? 'Daily'
      : granularity === 'weekly'
        ? 'Weekly'
        : granularity === 'yearly'
          ? 'Yearly'
          : 'Monthly';

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['dash-super-admin', granularity, dateFrom, dateTo],
    queryFn: () =>
      apiRequest<{
        data: {
          granularity: Granularity;
          kpis: Record<string, string>;
          funnel: Record<string, string>;
          roles: Array<{ role_code: string; active_assignments: number }>;
          monthlyFunnel: Array<{ period: string; submitted: string; shortlisted: string; interviews: string; offers: string; hires: string }>;
          monthlyGrowth: Array<{ period: string; avg_active_users_dau: string }>;
        };
      }>(`/dashboards/super-admin?granularity=${granularity}&dateFrom=${dateFrom}&dateTo=${dateTo}`),
  });

  if (isLoading) return <DashboardSkeleton />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  if (!data) return null;

  const { kpis, funnel, roles, monthlyFunnel, monthlyGrowth } = data.data;
  const submittedTotal = Number(funnel.submitted || 0);
  const convPct = (n: string | number) =>
    submittedTotal > 0 ? `${((Number(n) / submittedTotal) * 100).toFixed(1)}%` : '0.0%';

  const periodLabels = monthlyFunnel.map((p) => p.period);

  const trendDatasets = [
    activeSeries.submitted && {
      label: 'Submitted',
      data: monthlyFunnel.map((p) => Number(p.submitted)),
      borderColor: '#315C75',
      backgroundColor: 'rgba(49, 92, 117, 0.12)',
      fill: true,
      tension: 0.35,
      pointRadius: granularity === 'daily' ? 0 : 2.5,
      pointHoverRadius: 5,
    },
    activeSeries.shortlisted && {
      label: 'Shortlisted',
      data: monthlyFunnel.map((p) => Number(p.shortlisted)),
      borderColor: '#527F83',
      backgroundColor: 'rgba(82, 127, 131, 0.10)',
      fill: true,
      tension: 0.35,
      pointRadius: granularity === 'daily' ? 0 : 2.5,
      pointHoverRadius: 5,
    },
    activeSeries.interviews && {
      label: 'Interviews',
      data: monthlyFunnel.map((p) => Number(p.interviews)),
      borderColor: '#3B6FB6',
      backgroundColor: 'rgba(59, 111, 182, 0.08)',
      fill: false,
      tension: 0.35,
      pointRadius: granularity === 'daily' ? 0 : 2.5,
      pointHoverRadius: 5,
    },
    activeSeries.hires && {
      label: 'Hires',
      data: monthlyFunnel.map((p) => Number(p.hires)),
      borderColor: '#23845B',
      backgroundColor: 'rgba(35, 132, 91, 0.10)',
      fill: false,
      tension: 0.35,
      pointRadius: granularity === 'daily' ? 0 : 2.5,
      pointHoverRadius: 5,
    },
  ].filter(Boolean) as Array<{
    label: string;
    data: number[];
    borderColor: string;
    backgroundColor: string;
    fill: boolean;
    tension: number;
    pointRadius: number;
    pointHoverRadius: number;
  }>;

  const funnelStages = [
    { label: 'Submitted', val: Number(funnel.submitted), pct: '100%', color: '#315C75' },
    { label: 'Shortlisted', val: Number(funnel.shortlisted), pct: convPct(funnel.shortlisted), color: '#527F83' },
    { label: 'Interviews', val: Number(funnel.interviews), pct: convPct(funnel.interviews), color: '#3B6FB6' },
    { label: 'Offers', val: Number(funnel.offers), pct: convPct(funnel.offers), color: '#B7791F' },
    { label: 'Hires', val: Number(funnel.hires), pct: convPct(funnel.hires), color: '#23845B' },
  ];

  const growthChart = {
    labels: monthlyGrowth.map((g) => g.period),
    datasets: [
      {
        label: 'Average daily DAU (by account/role)',
        data: monthlyGrowth.map((g) => Number(g.avg_active_users_dau)),
        borderColor: '#315C75',
        backgroundColor: 'rgba(49, 92, 117, 0.14)',
        fill: true,
        tension: 0.35,
        pointRadius: granularity === 'daily' ? 0 : 2,
        pointHoverRadius: 5,
      },
    ],
  };

  const roleDoughnut = {
    labels: roles.map((r) => r.role_code),
    datasets: [
      {
        data: roles.map((r) => Number(r.active_assignments)),
        backgroundColor: PALETTE.slice(0, roles.length),
        borderWidth: 1,
        borderColor: '#FFFFFF',
      },
    ],
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Super Admin Dashboard"
        description="Interactive executive analytics backed live by PostgreSQL public & analytics warehouse."
        actions={
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <div className="inline-flex items-center rounded-md border border-[#E5E7EB] bg-white p-0.5">
              {(['daily', 'weekly', 'monthly', 'yearly'] as const).map((g) => (
                <button
                  key={g}
                  onClick={() => setGranularity(g)}
                  className={`px-2.5 py-1 rounded font-medium capitalize transition-colors ${
                    granularity === g ? 'bg-[#527F83] text-white' : 'text-[#667085] hover:text-[#20252D]'
                  }`}
                >
                  {g}
                </button>
              ))}
            </div>

            <div className="inline-flex items-center rounded-md border border-[#E5E7EB] bg-white p-0.5">
              {(['ALL', '2024', '2025', '2026'] as const).map((y) => (
                <button
                  key={y}
                  onClick={() => setYearPreset(y)}
                  className={`px-2.5 py-1 rounded font-medium transition-colors ${
                    yearPreset === y ? 'bg-[#315C75] text-white' : 'text-[#667085] hover:text-[#20252D]'
                  }`}
                >
                  {y === 'ALL' ? 'All Time' : y}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5">
              <input
                type="date"
                value={dateFrom}
                onChange={(e) => {
                  setYearPreset('CUSTOM');
                  setCustomFrom(e.target.value);
                }}
                aria-label="From date"
                className="px-2 py-1 bg-white border border-[#E5E7EB] rounded-md text-[#20252D]"
              />
              <span className="text-[#98A2B3]">–</span>
              <input
                type="date"
                value={dateTo}
                onChange={(e) => {
                  setYearPreset('CUSTOM');
                  setCustomTo(e.target.value);
                }}
                aria-label="To date"
                className="px-2 py-1 bg-white border border-[#E5E7EB] rounded-md text-[#20252D]"
              />
            </div>
          </div>
        }
      />

      {/* Primary KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KPIStatCard label="Registered Users" value={Number(kpis.total_users).toLocaleString()} meta="All non-deleted accounts" icon={<Users className="w-4 h-4" />} />
        <KPIStatCard label="Candidate Profiles" value={Number(kpis.total_candidates).toLocaleString()} meta="Searchable talent pool" icon={<Users className="w-4 h-4" />} />
        <KPIStatCard label="Organisations" value={Number(kpis.total_organisations).toLocaleString()} meta={`${Number(kpis.total_consultancies).toLocaleString()} consultancies`} icon={<Building2 className="w-4 h-4" />} />
        <KPIStatCard label="Job Requirements" value={Number(kpis.total_jobs).toLocaleString()} meta={`${Number(kpis.pending_verifications).toLocaleString()} pending approvals`} icon={<Layers className="w-4 h-4" />} />
      </div>

      {/* Interactive Trend & Funnel Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 bg-white border border-[#E5E7EB] rounded-lg p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div>
              <h2 className="text-sm font-semibold text-[#20252D]">{granularityLabel} Hiring Funnel Trend</h2>
              <p className="text-[11px] text-[#667085]">
                Hiring funnel · {dateFrom} to {dateTo} ({periodLabels.length} periods)
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              {(
                [
                  { key: 'submitted', label: 'Submitted', color: '#315C75' },
                  { key: 'shortlisted', label: 'Shortlisted', color: '#527F83' },
                  { key: 'interviews', label: 'Interviews', color: '#3B6FB6' },
                  { key: 'hires', label: 'Hires', color: '#23845B' },
                ] as const
              ).map((s) => (
                <button
                  key={s.key}
                  onClick={() => setActiveSeries((prev) => ({ ...prev, [s.key]: !prev[s.key] }))}
                  className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded border transition-opacity ${
                    activeSeries[s.key]
                      ? 'bg-[#F7F8FA] border-[#E5E7EB] text-[#20252D]'
                      : 'opacity-40 border-transparent text-[#98A2B3]'
                  }`}
                >
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: s.color }} />
                  {s.label}
                </button>
              ))}
            </div>
          </div>
          <div className="h-72">
            <Line
              data={{ labels: periodLabels, datasets: trendDatasets }}
              options={{
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                plugins: { legend: { display: false }, tooltip: INTERACTIVE_TOOLTIP },
                scales: {
                  x: { grid: { display: false }, ticks: { color: '#667085', font: { size: 10 }, maxTicksLimit: 12 } },
                  y: { grid: { color: '#E5E7EB' }, ticks: { color: '#667085', font: { size: 10 } } },
                },
              }}
            />
          </div>
        </div>

        <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-sm font-semibold text-[#20252D]">Conversion Funnel</h2>
            <StatusBadge variant="success">Hire: {convPct(funnel.hires)}</StatusBadge>
          </div>
          <div className="space-y-3.5">
            {funnelStages.map((st) => {
              const widthPct = submittedTotal > 0 ? Math.max(4, (st.val / submittedTotal) * 100) : 0;
              return (
                <div key={st.label}>
                  <div className="flex items-center justify-between text-xs mb-1">
                    <span className="font-medium text-[#20252D]">{st.label}</span>
                    <span className="font-mono text-[#667085]">
                      {st.val.toLocaleString()} <span className="text-[#98A2B3]">({st.pct})</span>
                    </span>
                  </div>
                  <div className="h-2.5 bg-[#F1F3F5] rounded-full overflow-hidden">
                    <div
                      className="h-full rounded-full transition-all duration-300"
                      style={{ width: `${widthPct}%`, backgroundColor: st.color }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Growth & Role Distribution Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 bg-white border border-[#E5E7EB] rounded-lg p-5">
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-[#20252D]">Platform Activity ({granularityLabel})</h2>
            <p className="text-[11px] text-[#667085]">
              Average daily active-user counts by account/role segment · {dateFrom} to {dateTo} ({monthlyGrowth.length} periods)
            </p>
          </div>
          <div className="h-64">
            <Line
              data={growthChart}
              options={{
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                plugins: { legend: { display: false }, tooltip: INTERACTIVE_TOOLTIP },
                scales: {
                  x: { grid: { display: false }, ticks: { color: '#667085', font: { size: 10 }, maxTicksLimit: 12 } },
                  y: { grid: { color: '#E5E7EB' }, ticks: { color: '#667085', font: { size: 10 } } },
                },
              }}
            />
          </div>
        </div>

        <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
          <div className="mb-4">
            <h2 className="text-sm font-semibold text-[#20252D]">Active Role Assignments</h2>
            <p className="text-[11px] text-[#667085]">Current, non-revoked assignments only</p>
          </div>
          <div className="h-64">
            <Doughnut
              data={roleDoughnut}
              options={{
                responsive: true,
                maintainAspectRatio: false,
                cutout: '62%',
                plugins: {
                  tooltip: INTERACTIVE_TOOLTIP,
                  legend: { position: 'right', labels: { color: '#667085', boxWidth: 10, font: { size: 10 } } },
                },
              }}
            />
          </div>
        </div>
      </div>
    </div>
  );
}

export function LiveAdminDashboard() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['dash-admin'],
    queryFn: () => apiRequest<{ data: { kpis: Record<string, string> } }>('/dashboards/admin'),
  });

  if (isLoading) return <LoadingSkeleton rows={4} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  if (!data) return null;
  const k = data.data.kpis;

  return (
    <div className="space-y-6">
      <PageHeader title="Admin Operations Dashboard" description="Scoped operational overview and verification queue." />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
        <KPIStatCard label="Active Users" value={Number(k.active_users).toLocaleString()} icon={<Users className="w-4 h-4" />} />
        <KPIStatCard label="Pending Approvals" value={Number(k.pending_approvals).toLocaleString()} icon={<Clock className="w-4 h-4" />} />
        <KPIStatCard label="Verified Organisations" value={Number(k.verified_orgs).toLocaleString()} icon={<Building2 className="w-4 h-4" />} />
        <KPIStatCard label="Open Jobs" value={Number(k.open_jobs).toLocaleString()} icon={<Briefcase className="w-4 h-4" />} />
        <KPIStatCard label="Support Tickets" value={Number(k.support_tickets).toLocaleString()} icon={<FileText className="w-4 h-4" />} />
      </div>
    </div>
  );
}

export function LiveCandidateDashboard() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['dash-candidate'],
    queryFn: () =>
      apiRequest<{
        data: {
          profileCompletionPct: number;
          applicationsByStatus: Array<{ status_name: string; count: number }>;
          upcomingInterviews: number;
          offersReceived: number;
        };
      }>('/dashboards/candidate'),
  });

  if (isLoading) return <LoadingSkeleton rows={4} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  if (!data) return null;

  const d = data.data;
  const totalApps = d.applicationsByStatus.reduce((a, b) => a + b.count, 0);

  return (
    <div className="space-y-6">
      <PageHeader title="Candidate Dashboard" description="Personal career overview — strictly scoped to your account." />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KPIStatCard label="Profile Completion" value={`${d.profileCompletionPct}%`} icon={<Award className="w-4 h-4" />} />
        <KPIStatCard label="Total Applications" value={totalApps} icon={<FileText className="w-4 h-4" />} />
        <KPIStatCard label="Upcoming Interviews" value={d.upcomingInterviews} icon={<Calendar className="w-4 h-4" />} />
        <KPIStatCard label="Offers Received" value={d.offersReceived} icon={<CheckCircle2 className="w-4 h-4" />} />
      </div>
      {d.applicationsByStatus.length === 0 ? (
        <EmptyState
          title="No applications yet"
          description="Once you apply to published job requirements, your application pipeline breakdown will appear here."
          icon={<FileText className="w-7 h-7" />}
        />
      ) : (
        <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
          <h2 className="text-sm font-semibold text-[#20252D] mb-4">Applications by Status</h2>
          <div className="h-60">
            <Bar
              data={{
                labels: d.applicationsByStatus.map((x) => x.status_name),
                datasets: [{ data: d.applicationsByStatus.map((x) => x.count), backgroundColor: '#315C75', borderRadius: 4 }],
              }}
              options={BAR_OPTS}
            />
          </div>
        </div>
      )}
    </div>
  );
}

export function LiveOrganisationDashboard() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['dash-org'],
    queryFn: () =>
      apiRequest<{
        data: {
          kpis: {
            active_employees: number;
            active_recruiters: number;
            active_jobs: number;
            total_applications: number;
            upcoming_interviews: number;
          };
          funnel: Record<string, string>;
          topJobsByApplications: Array<{ id: string; title: string; status_code: string; application_count: number }>;
          employeeAndHiringGrowth: Array<{ period: string; applications: number; hires: number; team_headcount: number }>;
          recentJobs: Array<{ id: string; title: string; status_code: string; published_at: string | null; created_at: string; application_count: number }>;
          recentApplications: Array<{ id: string; candidate_name: string; job_title: string; status_code: string; applied_at: string }>;
          activeEmployees: Array<{ id: string; display_name: string | null; login_email: string; role_code: string; valid_from: string }>;
        };
      }>('/dashboards/organisation'),
  });

  if (isLoading) return <DashboardSkeleton />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  if (!data) return null;

  const {
    kpis,
    funnel,
    topJobsByApplications = [],
    employeeAndHiringGrowth = [],
    recentJobs = [],
    recentApplications = [],
    activeEmployees = [],
  } = data.data;

  const topJobsChartData = {
    labels: topJobsByApplications.map((j) => (j.title.length > 26 ? `${j.title.slice(0, 26)}…` : j.title)),
    datasets: [
      {
        label: 'Applications Received',
        data: topJobsByApplications.map((j) => Number(j.application_count)),
        backgroundColor: '#315C75',
        hoverBackgroundColor: '#527F83',
        borderRadius: 5,
        maxBarThickness: 32,
      },
    ],
  };

  const growthChartData = {
    labels: employeeAndHiringGrowth.map((g) => g.period),
    datasets: [
      {
        label: 'Team Headcount Growth',
        data: employeeAndHiringGrowth.map((g) => Number(g.team_headcount)),
        borderColor: '#23845B',
        backgroundColor: 'rgba(35, 132, 91, 0.12)',
        fill: true,
        tension: 0.35,
        pointRadius: 3.5,
      },
      {
        label: 'Applications Received',
        data: employeeAndHiringGrowth.map((g) => Number(g.applications)),
        borderColor: '#315C75',
        backgroundColor: 'rgba(49, 92, 117, 0.08)',
        fill: false,
        tension: 0.35,
        pointRadius: 3.5,
      },
    ],
  };

  return (
    <div className="space-y-6">
      <PageHeader title="Organisation Dashboard" description="Live tenant-scoped team growth, active job demand, and hiring pipeline metrics." />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
        <KPIStatCard label="Active Employees" value={kpis.active_employees ?? 0} icon={<Users className="w-4 h-4" />} />
        <KPIStatCard label="Active Recruiters" value={kpis.active_recruiters ?? 0} icon={<Users className="w-4 h-4" />} />
        <KPIStatCard label="Active Jobs" value={kpis.active_jobs ?? 0} icon={<Briefcase className="w-4 h-4" />} />
        <KPIStatCard label="Total Applications" value={kpis.total_applications ?? 0} icon={<FileText className="w-4 h-4" />} />
        <KPIStatCard label="Upcoming Interviews" value={kpis.upcoming_interviews ?? 0} icon={<Calendar className="w-4 h-4" />} />
        <KPIStatCard label="Hires (OLAP)" value={Number(funnel.hires ?? 0).toLocaleString()} icon={<CheckCircle2 className="w-4 h-4" />} />
      </div>

      {/* Interactive Analytics Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h2 className="text-sm font-semibold text-[#20252D]">Top Active Jobs by Applications</h2>
              <p className="text-[11px] text-[#667085]">Highest-demand open roles in your organisation</p>
            </div>
            <Link to="/organisation/jobs" className="text-xs font-medium text-[#315C75] hover:underline">
              View all jobs
            </Link>
          </div>
          <div className="h-64">
            {topJobsByApplications.length === 0 ? (
              <EmptyState title="No active jobs yet" description="Publish a job to track applicant demand." icon={<Briefcase className="w-6 h-6" />} />
            ) : (
              <Bar
                data={topJobsChartData}
                options={{
                  responsive: true,
                  maintainAspectRatio: false,
                  indexAxis: 'y',
                  plugins: { legend: { display: false } },
                  scales: {
                    x: { beginAtZero: true, ticks: { precision: 0, font: { size: 11 } }, grid: { color: '#F1F3F5' } },
                    y: { ticks: { font: { size: 11 } }, grid: { display: false } },
                  },
                }}
              />
            )}
          </div>
        </div>

        <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h2 className="text-sm font-semibold text-[#20252D]">Employee Growth & Monthly Applications</h2>
              <p className="text-[11px] text-[#667085]">6-month cumulative team growth vs. inbound candidate volume</p>
            </div>
            <Link to="/organisation/analytics" className="text-xs font-medium text-[#315C75] hover:underline">
              Deep analytics
            </Link>
          </div>
          <div className="h-64">
            <Line
              data={growthChartData}
              options={{
                responsive: true,
                maintainAspectRatio: false,
                interaction: { mode: 'index', intersect: false },
                plugins: {
                  legend: { position: 'bottom', labels: { boxWidth: 10, font: { size: 11 } } },
                },
                scales: {
                  y: { beginAtZero: true, ticks: { precision: 0, font: { size: 11 } }, grid: { color: '#F1F3F5' } },
                  x: { ticks: { font: { size: 11 } }, grid: { display: false } },
                },
              }}
            />
          </div>
        </div>
      </div>

      {/* Recent Job Postings & Recent Applications Received */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-[#20252D]">Recent Job Postings</h2>
            <Link to="/organisation/jobs" className="text-xs font-medium text-[#315C75] hover:underline">
              Manage jobs
            </Link>
          </div>
          {recentJobs.length === 0 ? (
            <EmptyState title="No job postings yet" description="Create your first job opening." icon={<Briefcase className="w-6 h-6" />} />
          ) : (
            <div className="divide-y divide-[#E5E7EB] text-xs">
              {recentJobs.map((j) => (
                <div key={j.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <Link to="/organisation/jobs" className="font-medium text-[#20252D] hover:text-[#315C75] truncate block">
                      {j.title}
                    </Link>
                    <p className="text-[11px] text-[#667085]">
                      Posted {new Date(j.published_at || j.created_at).toLocaleDateString()}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="font-mono text-[11px] text-[#315C75] bg-[#F1F3F5] px-2 py-0.5 rounded">
                      {j.application_count} apps
                    </span>
                    <StatusBadge variant={j.status_code === 'OPEN' ? 'success' : j.status_code === 'FILLED' ? 'info' : 'warning'}>
                      {j.status_code}
                    </StatusBadge>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-[#20252D]">Recent Applications Received</h2>
            <Link to="/organisation/applications" className="text-xs font-medium text-[#315C75] hover:underline">
              View pipeline
            </Link>
          </div>
          {recentApplications.length === 0 ? (
            <EmptyState title="No applications yet" description="Inbound candidate applications will appear here." icon={<FileText className="w-6 h-6" />} />
          ) : (
            <div className="divide-y divide-[#E5E7EB] text-xs">
              {recentApplications.map((a) => (
                <div key={a.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium text-[#20252D] truncate">{a.candidate_name}</p>
                    <p className="text-[11px] text-[#667085] truncate">
                      {a.job_title} · {new Date(a.applied_at).toLocaleDateString()}
                    </p>
                  </div>
                  <StatusBadge
                    variant={
                      a.status_code === 'HIRED' || a.status_code === 'OFFERED'
                        ? 'success'
                        : a.status_code === 'REJECTED' || a.status_code === 'WITHDRAWN'
                        ? 'error'
                        : 'info'
                    }
                  >
                    {a.status_code}
                  </StatusBadge>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Active Employees & Recruiters Directory Snapshot */}
      <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h2 className="text-sm font-semibold text-[#20252D]">Active Employees & Recruiters</h2>
            <p className="text-[11px] text-[#667085]">Affiliated team members scoped to your organisation</p>
          </div>
          <Link to="/organisation/employees" className="text-xs font-medium text-[#315C75] hover:underline">
            Manage team
          </Link>
        </div>
        {activeEmployees.length === 0 ? (
          <EmptyState title="No team members listed" description="Add recruiters or hiring managers from the Employees page." icon={<Users className="w-6 h-6" />} />
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {activeEmployees.map((emp) => (
              <div key={emp.id} className="border border-[#E5E7EB] rounded-md p-3 flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-medium text-[#20252D] truncate">{emp.display_name || emp.login_email}</p>
                  <p className="text-[11px] text-[#667085] truncate">{emp.login_email}</p>
                </div>
                <StatusBadge variant={emp.role_code === 'ACCOUNT_ADMIN' ? 'info' : 'success'}>
                  {emp.role_code}
                </StatusBadge>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function LiveRecruiterDashboard() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['dash-recruiter'],
    queryFn: () =>
      apiRequest<{
        data: { kpis: Record<string, number>; pipeline: Array<{ status_name: string; count: number }> };
      }>('/dashboards/recruiter'),
  });

  if (isLoading) return <LoadingSkeleton rows={4} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  if (!data) return null;

  return (
    <div className="space-y-6">
      <PageHeader title="Recruiter Dashboard" description="Scoped strictly to your assigned job requirements." />
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <KPIStatCard label="Assigned Jobs" value={data.data.kpis.assigned_jobs} icon={<Briefcase className="w-4 h-4" />} />
        <KPIStatCard label="Active Applications" value={data.data.kpis.active_applications} icon={<FileText className="w-4 h-4" />} />
      </div>
    </div>
  );
}

export function LiveConsultantDashboard() {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['dash-consultant'],
    queryFn: () => apiRequest<{ data: { kpis: Record<string, number> } }>('/dashboards/consultant'),
  });

  if (isLoading) return <LoadingSkeleton rows={4} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;
  if (!data) return null;
  const k = data.data.kpis;

  return (
    <div className="space-y-6">
      <PageHeader title="Consultant Dashboard" description="Sourcing requests and placements scoped to your account." />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <KPIStatCard label="Total Requests" value={k.total_requests} icon={<FileText className="w-4 h-4" />} />
        <KPIStatCard label="Accepted" value={k.accepted_requests} icon={<CheckCircle2 className="w-4 h-4" />} />
        <KPIStatCard label="Pending" value={k.pending_requests} icon={<Clock className="w-4 h-4" />} />
        <KPIStatCard label="Declined" value={k.declined_requests} icon={<Layers className="w-4 h-4" />} />
      </div>
    </div>
  );
}
