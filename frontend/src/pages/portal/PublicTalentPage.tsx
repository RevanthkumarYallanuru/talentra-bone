import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { motion } from 'framer-motion';
import { Search, Users, ArrowLeft, ArrowRight, GraduationCap, Award } from 'lucide-react';
import { apiRequest } from '../../lib/api';
import { PortalLayout } from '../../components/portal/PortalLayout';
import { PaginationBar, LoadingSkeleton, ErrorState, EmptyState } from '../../components/ui/primitives';

interface PublicCandidateCard {
  id: string;
  full_name: string;
  headline: string | null;
  total_experience_yrs: string | null;
  is_open_to_work: boolean;
  top_skills: string[];
}

export function PublicTalentPage() {
  const [searchInput, setSearchInput] = useState('');
  const [appliedQ, setAppliedQ] = useState('');
  const [openOnly, setOpenOnly] = useState(false);
  const [page, setPage] = useState(1);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['public-talent', appliedQ, openOnly, page],
    queryFn: () =>
      apiRequest<{
        rows: PublicCandidateCard[];
        page: number;
        totalCount: number;
        totalPages: number;
        hasPrev: boolean;
        hasMore: boolean;
      }>(`/public/candidates?page=${page}&limit=12&q=${encodeURIComponent(appliedQ)}&openToWork=${openOnly}`),
  });

  return (
    <PortalLayout>
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-10 space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div>
            <h1 className="text-3xl font-bold tracking-tight text-[#20252D]">Talent Directory</h1>
            <p className="text-sm text-[#667085] mt-1">
              Discover professionals across Talentra (public, non-PII career profiles only).
            </p>
          </div>
          <label className="inline-flex items-center gap-2 text-xs font-medium text-[#20252D] bg-white border border-[#E5E7EB] px-3 py-2 rounded-lg cursor-pointer">
            <input
              type="checkbox"
              checked={openOnly}
              onChange={(e) => {
                setOpenOnly(e.target.checked);
                setPage(1);
              }}
            />
            Open to Work only
          </label>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setAppliedQ(searchInput.trim());
          }}
          className="flex flex-col sm:flex-row gap-2 bg-white p-2 rounded-xl border border-[#E5E7EB] shadow-xs"
        >
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[#98A2B3] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search by candidate name or headline..."
              className="w-full pl-10 pr-3 py-2 text-sm text-[#20252D] outline-none"
            />
          </div>
          <button type="submit" className="px-5 py-2 rounded-lg bg-[#315C75] text-white text-sm font-medium hover:bg-[#274B60]">
            Search
          </button>
        </form>

        {isLoading && <LoadingSkeleton rows={6} />}
        {error && <ErrorState message={(error as Error).message} onRetry={() => refetch()} />}
        {data && data.rows.length === 0 && (
          <EmptyState title="No candidate profiles matched" description="Try another name or headline keyword." icon={<Users className="w-6 h-6" />} />
        )}

        {data && data.rows.length > 0 && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {data.rows.map((c, idx) => (
                <motion.div
                  key={c.id}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.25, delay: Math.min(idx * 0.03, 0.25) }}
                >
                  <Link
                    to={`/talent/${c.id}`}
                    className="block h-full bg-white border border-[#E5E7EB] rounded-xl p-5 hover:border-[#315C75] hover:shadow-md transition-all group"
                  >
                    <div className="flex items-start justify-between gap-2 mb-3">
                      <div className="w-10 h-10 rounded-full bg-[#527F83]/15 text-[#315C75] flex items-center justify-center font-semibold text-sm">
                        {c.full_name.slice(0, 1).toUpperCase()}
                      </div>
                      {c.is_open_to_work && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[#23845B]/10 text-[#23845B]">
                          Open to Work
                        </span>
                      )}
                    </div>
                    <h2 className="text-sm font-semibold text-[#20252D] group-hover:text-[#315C75] truncate">{c.full_name}</h2>
                    <p className="text-xs text-[#667085] mt-1 line-clamp-1">{c.headline || 'Professional Candidate'}</p>
                    <div className="flex flex-wrap gap-1.5 mt-3 min-h-[22px]">
                      {(c.top_skills || []).slice(0, 3).map((s) => (
                        <span key={s} className="px-2 py-0.5 rounded bg-[#F1F3F5] text-[10px] text-[#20252D]">
                          {s}
                        </span>
                      ))}
                    </div>
                    <div className="mt-4 pt-3 border-t border-[#E5E7EB] flex items-center justify-between text-[11px] text-[#667085]">
                      <span>{c.total_experience_yrs ? `${c.total_experience_yrs} yrs experience` : 'Experience listed inside'}</span>
                      <span className="text-[#315C75] font-medium inline-flex items-center gap-1">
                        Profile <ArrowRight className="w-3 h-3" />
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

export function PublicTalentDetailPage() {
  const { id } = useParams();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['public-talent-detail', id],
    queryFn: () =>
      apiRequest<{
        data: {
          candidate: {
            id: string;
            full_name: string;
            headline: string | null;
            professional_summary: string | null;
            total_experience_yrs: string | null;
            is_open_to_work: boolean;
          };
          skills: Array<{ skill_name: string; years_experience: string | null }>;
          education: Array<{ institution_name: string; field_of_study: string; grade_value: string | null }>;
        };
      }>(`/public/candidates/${id}`),
  });

  return (
    <PortalLayout>
      <div className="max-w-4xl mx-auto px-4 sm:px-6 py-10 space-y-6">
        <Link to="/talent" className="inline-flex items-center gap-1.5 text-xs font-medium text-[#667085] hover:text-[#315C75]">
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Talent Directory
        </Link>

        {isLoading && <LoadingSkeleton rows={5} />}
        {error && <ErrorState message={(error as Error).message} onRetry={() => refetch()} />}
        {data && (
          <div className="space-y-5">
            <div className="bg-white border border-[#E5E7EB] rounded-xl p-6 sm:p-8 flex flex-col sm:flex-row items-start gap-5">
              <div className="w-16 h-16 rounded-full bg-[#315C75] text-white flex items-center justify-center font-bold text-2xl shrink-0">
                {data.data.candidate.full_name.slice(0, 1).toUpperCase()}
              </div>
              <div className="flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-2xl font-bold text-[#20252D]">{data.data.candidate.full_name}</h1>
                  {data.data.candidate.is_open_to_work && (
                    <span className="px-2.5 py-0.5 rounded-full bg-[#23845B]/10 text-[#23845B] text-xs font-medium">
                      Open to Work
                    </span>
                  )}
                </div>
                <p className="text-sm text-[#667085]">{data.data.candidate.headline || 'Professional Candidate'}</p>
                {data.data.candidate.total_experience_yrs && (
                  <p className="text-xs text-[#667085]">{data.data.candidate.total_experience_yrs} years total experience</p>
                )}
              </div>
            </div>

            <div className="bg-white border border-[#E5E7EB] rounded-xl p-6">
              <h2 className="text-sm font-semibold text-[#20252D] mb-2">About</h2>
              <p className="text-sm text-[#667085] leading-relaxed whitespace-pre-line">
                {data.data.candidate.professional_summary || 'No summary provided on this public profile.'}
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="bg-white border border-[#E5E7EB] rounded-xl p-6">
                <h2 className="text-sm font-semibold text-[#20252D] mb-3 flex items-center gap-2">
                  <Award className="w-4 h-4 text-[#315C75]" /> Skills
                </h2>
                {data.data.skills.length === 0 ? (
                  <p className="text-xs text-[#667085]">No public skills listed.</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {data.data.skills.map((s) => (
                      <span key={s.skill_name} className="px-3 py-1 rounded-md bg-[#F7F8FA] border border-[#E5E7EB] text-xs text-[#20252D]">
                        {s.skill_name} {s.years_experience ? `· ${s.years_experience}y` : ''}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <div className="bg-white border border-[#E5E7EB] rounded-xl p-6">
                <h2 className="text-sm font-semibold text-[#20252D] mb-3 flex items-center gap-2">
                  <GraduationCap className="w-4 h-4 text-[#315C75]" /> Education
                </h2>
                {data.data.education.length === 0 ? (
                  <p className="text-xs text-[#667085]">No education history listed.</p>
                ) : (
                  <ul className="space-y-2.5 text-xs">
                    {data.data.education.map((ed, i) => (
                      <li key={i} className="border-b border-[#E5E7EB] pb-2 last:border-0">
                        <div className="font-semibold text-[#20252D]">{ed.institution_name}</div>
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
    </PortalLayout>
  );
}
