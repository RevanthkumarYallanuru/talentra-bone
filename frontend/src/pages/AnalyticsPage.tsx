import { useState } from 'react';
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
import { apiRequest } from '../lib/api';
import { PageHeader, KPIStatCard, DashboardSkeleton, ErrorState, StatusBadge } from '../components/ui/primitives';

ChartJS.register(CategoryScale, LinearScale, BarElement, LineElement, PointElement, ArcElement, Filler, Tooltip, Legend);

type Granularity = 'daily' | 'weekly' | 'monthly' | 'yearly';

interface FunnelPoint {
  period: string;
  submitted: string;
  shortlisted: string;
  interviews: string;
  offers: string;
  hires: string;
}

interface GrowthPoint {
  period: string;
  avg_active_users_dau: string;
}

const TOOLTIP_STYLE = {
  backgroundColor: '#20252D',
  titleColor: '#FFFFFF',
  bodyColor: '#E5E7EB',
  padding: 10,
  cornerRadius: 6,
};

export function AnalyticsPage({ title, description }: { title: string; description: string }) {
  const [granularity, setGranularity] = useState<Granularity>('monthly');
  const [yearPreset, setYearPreset] = useState<'ALL' | '2024' | '2025' | '2026' | 'CUSTOM'>('ALL');
  const [dateFrom, setDateFrom] = useState('2024-01-01');
  const [dateTo, setDateTo] = useState('2026-12-31');
  const [chartType, setChartType] = useState<'line' | 'bar'>('line');

  const granularityLabel =
    granularity === 'daily'
      ? 'Daily'
      : granularity === 'weekly'
        ? 'Weekly'
        : granularity === 'yearly'
          ? 'Yearly'
          : 'Monthly';

  const applyYearPreset = (preset: 'ALL' | '2024' | '2025' | '2026') => {
    setYearPreset(preset);
    if (preset === 'ALL') {
      setDateFrom('2024-01-01');
      setDateTo('2026-12-31');
    } else {
      setDateFrom(`${preset}-01-01`);
      setDateTo(`${preset}-12-31`);
    }
  };

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['analytics-funnel', granularity, dateFrom, dateTo],
    queryFn: () =>
      apiRequest<{ data: FunnelPoint[]; scope: string; granularity: Granularity }>(
        `/analytics/hiring-funnel?granularity=${granularity}&dateFrom=${dateFrom}&dateTo=${dateTo}`
      ),
  });

  const isGlobalScope = data?.scope === 'GLOBAL';

  const { data: growthData } = useQuery({
    queryKey: ['analytics-growth', granularity, dateFrom, dateTo],
    queryFn: () =>
      apiRequest<{ data: GrowthPoint[]; granularity: Granularity }>(
        `/analytics/platform-growth?granularity=${granularity}&dateFrom=${dateFrom}&dateTo=${dateTo}`
      ),
    enabled: isGlobalScope,
  });

  const totals = (data?.data || []).reduce(
    (acc, p) => ({
      submitted: acc.submitted + Number(p.submitted),
      shortlisted: acc.shortlisted + Number(p.shortlisted),
      interviews: acc.interviews + Number(p.interviews),
      offers: acc.offers + Number(p.offers),
      hires: acc.hires + Number(p.hires),
    }),
    { submitted: 0, shortlisted: 0, interviews: 0, offers: 0, hires: 0 }
  );

  const pct = (n: number, d: number) => (d > 0 ? `${((n / d) * 100).toFixed(1)}%` : '0.0%');
  const labels = (data?.data || []).map((p) => p.period);

  const seriesData = {
    labels,
    datasets: [
      {
        label: 'Submitted',
        data: (data?.data || []).map((p) => Number(p.submitted)),
        borderColor: '#315C75',
        backgroundColor: chartType === 'line' ? 'rgba(49, 92, 117, 0.14)' : '#315C75',
        fill: chartType === 'line',
        tension: 0.35,
        pointRadius: granularity === 'daily' ? 0 : 2.5,
        borderRadius: 3,
      },
      {
        label: 'Shortlisted',
        data: (data?.data || []).map((p) => Number(p.shortlisted)),
        borderColor: '#527F83',
        backgroundColor: chartType === 'line' ? 'rgba(82, 127, 131, 0.10)' : '#527F83',
        fill: false,
        tension: 0.35,
        pointRadius: granularity === 'daily' ? 0 : 2.5,
        borderRadius: 3,
      },
      {
        label: 'Interviews',
        data: (data?.data || []).map((p) => Number(p.interviews)),
        borderColor: '#3B6FB6',
        backgroundColor: '#3B6FB6',
        fill: false,
        tension: 0.35,
        pointRadius: granularity === 'daily' ? 0 : 2.5,
        borderRadius: 3,
      },
      {
        label: 'Hires',
        data: (data?.data || []).map((p) => Number(p.hires)),
        borderColor: '#23845B',
        backgroundColor: '#23845B',
        fill: false,
        tension: 0.35,
        pointRadius: granularity === 'daily' ? 0 : 2.5,
        borderRadius: 3,
      },
    ],
  };

  const growthChart = {
    labels: (growthData?.data || []).map((g) => g.period),
    datasets: [
      {
        label: 'Average daily DAU (by account/role)',
        data: (growthData?.data || []).map((g) => Number(g.avg_active_users_dau)),
        borderColor: '#315C75',
        backgroundColor: chartType === 'line' ? 'rgba(49, 92, 117, 0.14)' : '#315C75',
        fill: chartType === 'line',
        tension: 0.35,
        pointRadius: granularity === 'daily' ? 0 : 2,
        borderRadius: 3,
      },
    ],
  };

  const doughnutData = {
    labels: ['Shortlisted', 'Interviewed', 'Offered', 'Hired'],
    datasets: [
      {
        data: [totals.shortlisted, totals.interviews, totals.offers, totals.hires],
        backgroundColor: ['#527F83', '#3B6FB6', '#B7791F', '#23845B'],
        borderWidth: 1,
        borderColor: '#FFFFFF',
      },
    ],
  };

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index' as const, intersect: false },
    plugins: {
      legend: { position: 'top' as const, labels: { color: '#667085', font: { size: 11 } } },
      tooltip: TOOLTIP_STYLE,
    },
    scales: {
      x: { grid: { display: false }, ticks: { color: '#667085', font: { size: 10 }, maxTicksLimit: 12 } },
      y: { grid: { color: '#E5E7EB' }, ticks: { color: '#667085', font: { size: 10 } } },
    },
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={title}
        description={description}
        actions={data ? <StatusBadge variant="info">Scope: {data.scope}</StatusBadge> : undefined}
      />

      <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-md border border-[#E5E7EB] bg-white p-0.5">
            {(['daily', 'weekly', 'monthly', 'yearly'] as const).map((g) => (
              <button
                key={g}
                onClick={() => setGranularity(g)}
                className={`px-2.5 py-1 rounded font-medium capitalize ${
                  granularity === g ? 'bg-[#527F83] text-white' : 'text-[#667085] hover:text-[#20252D]'
                }`}
              >
                {g}
              </button>
            ))}
          </div>

          <div className="inline-flex rounded-md border border-[#E5E7EB] bg-white p-0.5">
            {(['ALL', '2024', '2025', '2026'] as const).map((y) => (
              <button
                key={y}
                onClick={() => applyYearPreset(y)}
                className={`px-2.5 py-1 rounded font-medium ${
                  yearPreset === y ? 'bg-[#315C75] text-white' : 'text-[#667085] hover:text-[#20252D]'
                }`}
              >
                {y === 'ALL' ? 'All Time' : y}
              </button>
            ))}
          </div>

          <label className="flex items-center gap-1.5 text-[#667085]">
            From
            <input
              type="date"
              value={dateFrom}
              onChange={(e) => {
                setYearPreset('CUSTOM');
                setDateFrom(e.target.value);
              }}
              className="px-2.5 py-1.5 bg-white border border-[#E5E7EB] rounded-md text-[#20252D]"
            />
          </label>
          <label className="flex items-center gap-1.5 text-[#667085]">
            To
            <input
              type="date"
              value={dateTo}
              onChange={(e) => {
                setYearPreset('CUSTOM');
                setDateTo(e.target.value);
              }}
              className="px-2.5 py-1.5 bg-white border border-[#E5E7EB] rounded-md text-[#20252D]"
            />
          </label>
        </div>

        <div className="inline-flex rounded-md border border-[#E5E7EB] bg-white p-0.5">
          <button
            onClick={() => setChartType('line')}
            className={`px-3 py-1 rounded font-medium ${chartType === 'line' ? 'bg-[#315C75] text-white' : 'text-[#667085]'}`}
          >
            Trend Line
          </button>
          <button
            onClick={() => setChartType('bar')}
            className={`px-3 py-1 rounded font-medium ${chartType === 'bar' ? 'bg-[#315C75] text-white' : 'text-[#667085]'}`}
          >
            Grouped Bar
          </button>
        </div>
      </div>

      {isLoading && <DashboardSkeleton />}
      {error && <ErrorState message={(error as Error).message} onRetry={() => refetch()} />}
      {data && data.data.length === 0 && (
        <div className="space-y-4">
          <div className="px-4 py-3 rounded-lg bg-[#F1F3F5] border border-[#E5E7EB] text-xs text-[#667085] flex flex-wrap items-center justify-between gap-2">
            <span>No analytics data available for this period ({dateFrom} to {dateTo}). Try widening the date range.</span>
            <button onClick={() => applyYearPreset('ALL')} className="text-[#315C75] font-medium hover:underline">Reset to All Time</button>
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <KPIStatCard label="Applications Submitted" value="0" />
            <KPIStatCard label="Shortlist Rate" value="0.0%" meta="0 shortlisted" />
            <KPIStatCard label="Interview Rate" value="0.0%" meta="0 interviewed" />
            <KPIStatCard label="Hire Conversion" value="0.0%" meta="0 hired" />
          </div>
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
            <h2 className="text-sm font-semibold text-[#20252D] mb-1">{granularityLabel} Hiring Funnel Trend (Zero Baseline)</h2>
            <p className="text-[11px] text-[#667085] mb-4">No recorded activity in selected date window.</p>
            <div className="h-64">
              <Line
                data={{
                  labels: [dateFrom, dateTo],
                  datasets: [{ label: 'Submitted', data: [0, 0], borderColor: '#98A2B3', backgroundColor: 'rgba(152,162,179,0.08)', fill: true }],
                }}
                options={{ ...chartOptions, scales: { ...chartOptions.scales, y: { ...chartOptions.scales.y, min: 0, suggestedMax: 10 } } }}
              />
            </div>
          </div>
        </div>
      )}

      {data && data.data.length > 0 && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <KPIStatCard label="Applications Submitted" value={totals.submitted.toLocaleString()} />
            <KPIStatCard label="Shortlist Rate" value={pct(totals.shortlisted, totals.submitted)} meta={`${totals.shortlisted.toLocaleString()} shortlisted`} />
            <KPIStatCard label="Interview Rate" value={pct(totals.interviews, totals.submitted)} meta={`${totals.interviews.toLocaleString()} interviewed`} />
            <KPIStatCard label="Hire Conversion" value={pct(totals.hires, totals.submitted)} meta={`${totals.hires.toLocaleString()} hired`} />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="lg:col-span-2 bg-white border border-[#E5E7EB] rounded-lg p-5">
              <h2 className="text-sm font-semibold text-[#20252D] mb-1">{granularityLabel} Hiring Funnel Trend</h2>
              <p className="text-[11px] text-[#667085] mb-4">
                Hiring funnel · {dateFrom} to {dateTo} ({labels.length} periods)
              </p>
              <div className="h-72">
                {chartType === 'line' ? (
                  <Line data={seriesData} options={chartOptions} />
                ) : (
                  <Bar data={seriesData} options={chartOptions} />
                )}
              </div>
            </div>

            <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
              <h2 className="text-sm font-semibold text-[#20252D] mb-4">Funnel Stage Mix</h2>
              <div className="h-72">
                <Doughnut
                  data={doughnutData}
                  options={{
                    responsive: true,
                    maintainAspectRatio: false,
                    cutout: '60%',
                    plugins: {
                      tooltip: TOOLTIP_STYLE,
                      legend: { position: 'bottom', labels: { color: '#667085', font: { size: 11 } } },
                    },
                  }}
                />
              </div>
            </div>
          </div>

          {isGlobalScope && growthData && growthData.data.length > 0 && (
            <div className="bg-white border border-[#E5E7EB] rounded-lg p-5">
              <h2 className="text-sm font-semibold text-[#20252D] mb-1">Platform Activity ({granularityLabel})</h2>
              <p className="text-[11px] text-[#667085] mb-4">
                Average daily active-user counts by account/role segment · {dateFrom} to {dateTo} ({growthData.data.length} periods)
              </p>
              <div className="h-64">
                {chartType === 'line' ? (
                  <Line data={growthChart} options={chartOptions} />
                ) : (
                  <Bar data={growthChart} options={chartOptions} />
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
