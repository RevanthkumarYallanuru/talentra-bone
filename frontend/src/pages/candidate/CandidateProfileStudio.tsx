import { useState, useEffect } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import {
  User,
  GraduationCap,
  Award,
  Briefcase,
  FolderGit2,
  SlidersHorizontal,
  FileUp,
  Trash2,
  Download,
  Star,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { apiRequest } from '../../lib/api';
import { PageHeader, LoadingSkeleton, ErrorState, StatusBadge } from '../../components/ui/primitives';

type SectionKey = 'basic' | 'education' | 'skills' | 'experience' | 'projects' | 'preferences' | 'resume';

interface CompletionData {
  percentage: number;
  sections: Array<{ key: string; label: string; weight: number; completed: boolean; missing: string[] }>;
  recommendations: string[];
}

export function CandidateProfileStudio() {
  const qc = useQueryClient();
  const [active, setActive] = useState<SectionKey>('basic');
  const [skillSearch, setSkillSearch] = useState('');
  const [debouncedSkillSearch, setDebouncedSkillSearch] = useState('');
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSkillSearch(skillSearch), 250);
    return () => clearTimeout(t);
  }, [skillSearch]);

  const notify = (type: 'ok' | 'err', msg: string) => {
    setToast({ type, msg });
    setTimeout(() => setToast(null), 3500);
  };

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['candidate-full-profile'],
    queryFn: () => apiRequest<{ data: any }>('/candidate/full-profile'),
  });

  const { data: lookups } = useQuery({
    queryKey: ['candidate-lookups', debouncedSkillSearch],
    queryFn: () => apiRequest<{ data: any }>(`/candidate/lookups?skillSearch=${encodeURIComponent(debouncedSkillSearch)}`),
    staleTime: 60_000,
  });

  // Basic form state
  const [headline, setHeadline] = useState('');
  const [summary, setSummary] = useState('');
  const [expYrs, setExpYrs] = useState('');
  const [openToWork, setOpenToWork] = useState(true);

  // Education form
  const [edu, setEdu] = useState({ qualificationId: 2, institutionName: '', fieldOfStudy: '', startDate: '2020-08-01', endDate: '2024-05-01', isCurrent: false, gradeValue: '' });
  // Skill form
  const [selSkillId, setSelSkillId] = useState('');
  const [selSkillName, setSelSkillName] = useState('');
  const [skillDropOpen, setSkillDropOpen] = useState(false);
  const [selProfId, setSelProfId] = useState(2);
  const [skillYrs, setSkillYrs] = useState('1');
  // Experience form
  const [exp, setExp] = useState({ employerName: '', jobTitle: '', employmentTypeId: 1, startDate: '2024-06-01', endDate: '', isCurrent: true, responsibilities: '' });
  // Project form
  const [proj, setProj] = useState({ projectTitle: '', rolePlayed: '', description: '', startDate: '2024-01-01', endDate: '', outcomeSummary: '', projectUrl: '', repoUrl: '' });
  // Preferences form
  const [pref, setPref] = useState({ employmentTypeId: 1, workTypeId: 2, minimumSalary: '', maximumSalary: '', noticePeriodDays: '30', isWillingToRelocate: false });
  // Resume form
  const [resumeTitle, setResumeTitle] = useState('');
  const [resumeFile, setResumeFile] = useState<File | null>(null);

  useEffect(() => {
    const p = data?.data?.profile;
    if (p) {
      setHeadline(p.headline || '');
      setSummary(p.professional_summary || '');
      setExpYrs(p.total_experience_yrs ? String(p.total_experience_yrs) : '');
      setOpenToWork(Boolean(p.is_open_to_work));
    }
    const pr = data?.data?.preferences;
    if (pr) {
      setPref({
        employmentTypeId: Number(pr.employment_type_id || 1),
        workTypeId: Number(pr.work_type_id || 2),
        minimumSalary: pr.minimum_salary ? String(pr.minimum_salary) : '',
        maximumSalary: pr.maximum_salary ? String(pr.maximum_salary) : '',
        noticePeriodDays: pr.notice_period_days != null ? String(pr.notice_period_days) : '30',
        isWillingToRelocate: Boolean(pr.is_willing_to_relocate),
      });
    }
  }, [data]);

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['candidate-full-profile'] });
    qc.invalidateQueries({ queryKey: ['candidate-dashboard-summary'] });
  };

  const saveBasic = useMutation({
    mutationFn: () =>
      apiRequest('/candidate/profile', {
        method: 'PATCH',
        body: JSON.stringify({ headline, professionalSummary: summary, totalExperienceYrs: expYrs ? Number(expYrs) : undefined, isOpenToWork: openToWork }),
      }),
    onSuccess: () => { invalidate(); notify('ok', 'Basic profile saved.'); },
    onError: (e: Error) => notify('err', e.message),
  });

  const addEdu = useMutation({
    mutationFn: () => apiRequest('/candidate/education', { method: 'POST', body: JSON.stringify({ ...edu, endDate: edu.isCurrent ? null : edu.endDate || null }) }),
    onSuccess: () => { invalidate(); setEdu({ ...edu, institutionName: '', fieldOfStudy: '', gradeValue: '' }); notify('ok', 'Education added.'); },
    onError: (e: Error) => notify('err', e.message),
  });

  const addSkill = useMutation({
    mutationFn: () => apiRequest('/candidate/skills', { method: 'POST', body: JSON.stringify({ skillId: Number(selSkillId), proficiencyLevelId: selProfId, yearsExperience: Number(skillYrs) || 0 }) }),
    onSuccess: () => {
      invalidate();
      setSelSkillId('');
      setSelSkillName('');
      setSkillSearch('');
      setSkillDropOpen(false);
      notify('ok', 'Skill added.');
    },
    onError: (e: Error) => notify('err', e.message),
  });

  const addExp = useMutation({
    mutationFn: () => apiRequest('/candidate/experience', { method: 'POST', body: JSON.stringify({ ...exp, endDate: exp.isCurrent ? null : exp.endDate || null }) }),
    onSuccess: () => { invalidate(); setExp({ ...exp, employerName: '', jobTitle: '', responsibilities: '' }); notify('ok', 'Experience added.'); },
    onError: (e: Error) => notify('err', e.message),
  });

  const addProj = useMutation({
    mutationFn: () => apiRequest('/candidate/projects', { method: 'POST', body: JSON.stringify({ ...proj, endDate: proj.endDate || null }) }),
    onSuccess: () => { invalidate(); setProj({ projectTitle: '', rolePlayed: '', description: '', startDate: '2024-01-01', endDate: '', outcomeSummary: '', projectUrl: '', repoUrl: '' }); notify('ok', 'Project added.'); },
    onError: (e: Error) => notify('err', e.message),
  });

  const savePref = useMutation({
    mutationFn: () =>
      apiRequest('/candidate/preferences', {
        method: 'PUT',
        body: JSON.stringify({
          employmentTypeId: pref.employmentTypeId,
          workTypeId: pref.workTypeId,
          minimumSalary: pref.minimumSalary ? Number(pref.minimumSalary) : null,
          maximumSalary: pref.maximumSalary ? Number(pref.maximumSalary) : null,
          noticePeriodDays: pref.noticePeriodDays ? Number(pref.noticePeriodDays) : null,
          isWillingToRelocate: pref.isWillingToRelocate,
        }),
      }),
    onSuccess: () => { invalidate(); notify('ok', 'Career preferences saved.'); },
    onError: (e: Error) => notify('err', e.message),
  });

  const uploadResume = useMutation({
    mutationFn: async () => {
      if (!resumeFile) throw new Error('Select a PDF, DOC, DOCX, or TXT file first.');
      const b64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
        reader.onerror = reject;
        reader.readAsDataURL(resumeFile);
      });
      return apiRequest('/candidate/resumes', {
        method: 'POST',
        body: JSON.stringify({ title: resumeTitle.trim() || resumeFile.name, mimeType: resumeFile.type || 'application/pdf', contentBase64: b64, setPrimary: true }),
      });
    },
    onSuccess: () => { invalidate(); setResumeTitle(''); setResumeFile(null); notify('ok', 'Resume uploaded securely.'); },
    onError: (e: Error) => notify('err', e.message),
  });

  if (isLoading) return <LoadingSkeleton rows={6} />;
  if (error) return <ErrorState message={(error as Error).message} onRetry={() => refetch()} />;

  const d = data!.data;
  const completion: CompletionData = d.completion;
  const l = lookups?.data;

  const tabs: Array<{ key: SectionKey; label: string; icon: typeof User }> = [
    { key: 'basic', label: 'Basic & Summary', icon: User },
    { key: 'education', label: 'Education', icon: GraduationCap },
    { key: 'skills', label: 'Skills', icon: Award },
    { key: 'experience', label: 'Experience', icon: Briefcase },
    { key: 'projects', label: 'Projects', icon: FolderGit2 },
    { key: 'preferences', label: 'Preferences', icon: SlidersHorizontal },
    { key: 'resume', label: 'Resumes', icon: FileUp },
  ];

  return (
    <div className="space-y-6">
      <PageHeader
        title="My Professional Profile"
        description="Build a complete LinkedIn/Naukri-style profile powered by real PostgreSQL records."
        actions={<StatusBadge variant={completion.percentage >= 80 ? 'success' : 'warning'}>{completion.percentage}% Complete</StatusBadge>}
      />

      {toast && (
        <div className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-xs font-medium border ${toast.type === 'ok' ? 'bg-[#23845B]/10 border-[#23845B]/30 text-[#23845B]' : 'bg-[#C24141]/10 border-[#C24141]/30 text-[#C24141]'}`}>
          {toast.type === 'ok' ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
          {toast.msg}
        </div>
      )}

      {/* Backend-driven Completion Bar */}
      <div className="bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-3">
        <div className="flex items-center justify-between text-xs">
          <span className="font-semibold text-[#20252D]">Profile Strength</span>
          <span className="font-mono text-[#315C75] font-semibold">{completion.percentage}%</span>
        </div>
        <div className="h-2.5 bg-[#F1F3F5] rounded-full overflow-hidden">
          <div className="h-full bg-[#315C75] rounded-full transition-all duration-300" style={{ width: `${completion.percentage}%` }} />
        </div>
        <div className="flex flex-wrap gap-2 pt-1">
          {completion.sections.map((s) => (
            <button
              key={s.key}
              onClick={() => setActive((s.key === 'summary' ? 'basic' : s.key) as SectionKey)}
              className={`text-[11px] px-2.5 py-1 rounded-full border ${s.completed ? 'bg-[#23845B]/10 border-[#23845B]/20 text-[#23845B]' : 'bg-[#F7F8FA] border-[#E5E7EB] text-[#667085] hover:border-[#315C75]'}`}
            >
              {s.completed ? '✓ ' : '+ '} {s.label} ({s.weight}%)
            </button>
          ))}
        </div>
      </div>

      {/* Section Tabs */}
      <div className="flex flex-wrap gap-1 bg-white border border-[#E5E7EB] rounded-lg p-1">
        {tabs.map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            onClick={() => setActive(key)}
            className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-md text-xs font-medium transition-colors ${active === key ? 'bg-[#315C75] text-white' : 'text-[#667085] hover:bg-[#F1F3F5]'}`}
          >
            <Icon className="w-3.5 h-3.5" /> {label}
          </button>
        ))}
      </div>

      {/* Section Panels */}
      <div className="bg-white border border-[#E5E7EB] rounded-lg p-6 space-y-5">
        {active === 'basic' && (
          <div className="space-y-4 max-w-2xl">
            <h2 className="text-sm font-semibold text-[#20252D]">Basic Information & Summary</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-md bg-[#F7F8FA] border border-[#E5E7EB]">
                <div className="text-[#667085]">Full Name</div>
                <div className="font-semibold text-[#20252D] mt-0.5">{d.profile.full_name}</div>
              </div>
              <div className="p-3 rounded-md bg-[#F7F8FA] border border-[#E5E7EB]">
                <div className="text-[#667085]">Account Email</div>
                <div className="font-semibold text-[#20252D] mt-0.5">{d.email}</div>
              </div>
            </div>
            <label className="block text-xs text-[#667085]">
              Professional Headline
              <input value={headline} onChange={(e) => setHeadline(e.target.value)} placeholder="e.g., Full-Stack Engineer | React, TypeScript & PostgreSQL" className="mt-1 w-full px-3 py-2 border border-[#E5E7EB] rounded-md text-sm text-[#20252D]" />
            </label>
            <label className="block text-xs text-[#667085]">
              About Me / Career Summary
              <textarea value={summary} onChange={(e) => setSummary(e.target.value)} rows={4} placeholder="Summarize your strengths, impact, and target roles..." className="mt-1 w-full px-3 py-2 border border-[#E5E7EB] rounded-md text-sm text-[#20252D]" />
            </label>
            <div className="flex flex-wrap items-center gap-6">
              <label className="block text-xs text-[#667085]">
                Total Experience (Years)
                <input type="number" step="0.5" min="0" value={expYrs} onChange={(e) => setExpYrs(e.target.value)} className="mt-1 w-32 px-3 py-2 border border-[#E5E7EB] rounded-md text-sm text-[#20252D]" />
              </label>
              <label className="flex items-center gap-2 text-xs text-[#20252D] pt-5">
                <input type="checkbox" checked={openToWork} onChange={(e) => setOpenToWork(e.target.checked)} />
                Open to new opportunities
              </label>
            </div>
            <button onClick={() => saveBasic.mutate()} disabled={saveBasic.isPending} className="px-4 py-2 rounded-md bg-[#315C75] text-white text-xs font-medium hover:bg-[#274B60] disabled:opacity-50">
              {saveBasic.isPending ? 'Saving...' : 'Save Basic Info'}
            </button>
          </div>
        )}

        {active === 'education' && (
          <div className="space-y-5">
            <h2 className="text-sm font-semibold text-[#20252D]">Education</h2>
            <div className="space-y-2">
              {d.education.map((e: any) => (
                <div key={e.id} className="flex items-start justify-between p-3.5 rounded-lg border border-[#E5E7EB] bg-[#F7F8FA]">
                  <div>
                    <div className="text-sm font-semibold text-[#20252D]">{e.institution_name}</div>
                    <div className="text-xs text-[#667085]">{e.qualification_name} · {e.field_of_study} {e.grade_value ? `· ${e.grade_value}` : ''}</div>
                    <div className="text-[11px] text-[#98A2B3] mt-0.5">{e.start_date} – {e.is_current ? 'Present' : e.end_date || '—'}</div>
                  </div>
                  <button onClick={() => apiRequest(`/candidate/education/${e.id}`, { method: 'DELETE' }).then(invalidate)} className="p-1.5 text-[#C24141] hover:bg-[#C24141]/10 rounded" aria-label="Delete education">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-[#E5E7EB] text-xs">
              <select value={edu.qualificationId} onChange={(e) => setEdu({ ...edu, qualificationId: Number(e.target.value) })} className="px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]">
                {(l?.qualifications || []).map((q: any) => <option key={q.id} value={q.id}>{q.name}</option>)}
              </select>
              <input value={edu.institutionName} onChange={(e) => setEdu({ ...edu, institutionName: e.target.value })} placeholder="Institution / University" className="px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]" />
              <input value={edu.fieldOfStudy} onChange={(e) => setEdu({ ...edu, fieldOfStudy: e.target.value })} placeholder="Degree & Specialization" className="px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]" />
              <input value={edu.gradeValue} onChange={(e) => setEdu({ ...edu, gradeValue: e.target.value })} placeholder="CGPA / Percentage" className="px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]" />
              <input type="date" value={edu.startDate} onChange={(e) => setEdu({ ...edu, startDate: e.target.value })} className="px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]" />
              <input type="date" value={edu.endDate} disabled={edu.isCurrent} onChange={(e) => setEdu({ ...edu, endDate: e.target.value })} className="px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D] disabled:opacity-50" />
            </div>
            <label className="flex items-center gap-2 text-xs text-[#20252D]">
              <input type="checkbox" checked={edu.isCurrent} onChange={(e) => setEdu({ ...edu, isCurrent: e.target.checked })} /> Currently pursuing
            </label>
            <button onClick={() => addEdu.mutate()} disabled={!edu.institutionName || !edu.fieldOfStudy} className="px-4 py-2 rounded-md bg-[#315C75] text-white text-xs font-medium disabled:opacity-50">
              Add Education
            </button>
          </div>
        )}

        {active === 'skills' && (
          <div className="space-y-5">
            <div>
              <h2 className="text-sm font-semibold text-[#20252D]">Skills</h2>
              <p className="text-xs text-[#667085] mt-0.5">Type a skill name and pick from the suggestions below.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              {d.skills.map((s: any) => (
                <div key={s.id} className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-[#315C75]/10 text-[#315C75] text-xs font-medium">
                  {s.skill_name} {s.proficiency_name ? `· ${s.proficiency_name}` : ''}
                  <button onClick={() => apiRequest(`/candidate/skills/${s.id}`, { method: 'DELETE' }).then(invalidate)} className="hover:text-[#C24141]" aria-label={`Remove ${s.skill_name}`}>×</button>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 pt-3 border-t border-[#E5E7EB] text-xs items-end">
              <div className="sm:col-span-6 relative">
                <label className="block text-[#667085] mb-1">Skill</label>
                <input
                  value={skillSearch}
                  onFocus={() => setSkillDropOpen(true)}
                  onChange={(e) => {
                    setSkillSearch(e.target.value);
                    setSelSkillId('');
                    setSelSkillName('');
                    setSkillDropOpen(true);
                  }}
                  placeholder="Type a skill (e.g., AI, GenAI, Java, Python, React)..."
                  className="w-full px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D] focus:border-[#315C75] outline-none"
                />
                {skillDropOpen && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setSkillDropOpen(false)} />
                    <ul className="absolute left-0 right-0 mt-1 max-h-56 overflow-y-auto bg-white border border-[#E5E7EB] rounded-md shadow-lg z-20 divide-y divide-[#F1F3F5]">
                      {(l?.skills || []).length === 0 ? (
                        <li className="px-3 py-2.5 text-[#98A2B3]">No matching skills found</li>
                      ) : (
                        (l?.skills || []).map((s: any) => {
                          const alreadyAdded = d.skills.some((ex: any) => Number(ex.skill_id) === Number(s.id));
                          return (
                            <li key={s.id}>
                              <button
                                type="button"
                                disabled={alreadyAdded}
                                onClick={() => {
                                  setSelSkillId(String(s.id));
                                  setSelSkillName(s.name);
                                  setSkillSearch(s.name);
                                  setSkillDropOpen(false);
                                }}
                                className={`w-full text-left px-3 py-2 flex items-center justify-between transition-colors ${
                                  alreadyAdded
                                    ? 'text-[#98A2B3] bg-[#F7F8FA] cursor-not-allowed'
                                    : 'text-[#20252D] hover:bg-[#315C75]/10 hover:text-[#315C75]'
                                }`}
                              >
                                <span>{s.name}</span>
                                {alreadyAdded && <span className="text-[10px]">Added</span>}
                              </button>
                            </li>
                          );
                        })
                      )}
                    </ul>
                  </>
                )}
              </div>
              <div className="sm:col-span-3">
                <label className="block text-[#667085] mb-1">Proficiency</label>
                <select value={selProfId} onChange={(e) => setSelProfId(Number(e.target.value))} className="w-full px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D] bg-white">
                  {(l?.proficiencyLevels || []).map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
              <div className="sm:col-span-3">
                <label className="block text-[#667085] mb-1">Years</label>
                <input type="number" step="0.5" min="0" value={skillYrs} onChange={(e) => setSkillYrs(e.target.value)} placeholder="Years" className="w-full px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]" />
              </div>
            </div>
            <div className="flex items-center gap-3">
              <button onClick={() => addSkill.mutate()} disabled={!selSkillId || addSkill.isPending} className="px-4 py-2 rounded-md bg-[#315C75] text-white text-xs font-medium hover:bg-[#274B60] disabled:opacity-50">
                {addSkill.isPending ? 'Adding...' : selSkillName ? `Add "${selSkillName}"` : 'Add Skill'}
              </button>
              {!selSkillId && skillSearch.trim().length > 0 && (
                <span className="text-[11px] text-[#667085]">Select a skill from the list above to add it.</span>
              )}
            </div>
          </div>
        )}

        {active === 'experience' && (
          <div className="space-y-5">
            <h2 className="text-sm font-semibold text-[#20252D]">Work Experience</h2>
            <div className="space-y-2">
              {d.experience.map((w: any) => (
                <div key={w.id} className="flex items-start justify-between p-3.5 rounded-lg border border-[#E5E7EB] bg-[#F7F8FA]">
                  <div>
                    <div className="text-sm font-semibold text-[#20252D]">{w.job_title}</div>
                    <div className="text-xs text-[#667085]">{w.employer_name} {w.employment_type_name ? `· ${w.employment_type_name}` : ''}</div>
                    <div className="text-[11px] text-[#98A2B3] mt-0.5">{w.start_date} – {w.is_current ? 'Present' : w.end_date || '—'}</div>
                    {w.responsibilities && <p className="text-xs text-[#667085] mt-1.5">{w.responsibilities}</p>}
                  </div>
                  <button onClick={() => apiRequest(`/candidate/experience/${w.id}`, { method: 'DELETE' }).then(invalidate)} className="p-1.5 text-[#C24141] hover:bg-[#C24141]/10 rounded">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-[#E5E7EB] text-xs">
              <input value={exp.employerName} onChange={(e) => setExp({ ...exp, employerName: e.target.value })} placeholder="Company name" className="px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]" />
              <input value={exp.jobTitle} onChange={(e) => setExp({ ...exp, jobTitle: e.target.value })} placeholder="Job title" className="px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]" />
              <input type="date" value={exp.startDate} onChange={(e) => setExp({ ...exp, startDate: e.target.value })} className="px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]" />
              <input type="date" value={exp.endDate} disabled={exp.isCurrent} onChange={(e) => setExp({ ...exp, endDate: e.target.value })} className="px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D] disabled:opacity-50" />
            </div>
            <textarea value={exp.responsibilities} onChange={(e) => setExp({ ...exp, responsibilities: e.target.value })} rows={3} placeholder="Key responsibilities and achievements..." className="w-full px-3 py-2 border border-[#E5E7EB] rounded-md text-xs text-[#20252D]" />
            <label className="flex items-center gap-2 text-xs text-[#20252D]">
              <input type="checkbox" checked={exp.isCurrent} onChange={(e) => setExp({ ...exp, isCurrent: e.target.checked })} /> Currently working here
            </label>
            <button onClick={() => addExp.mutate()} disabled={!exp.employerName || !exp.jobTitle} className="px-4 py-2 rounded-md bg-[#315C75] text-white text-xs font-medium disabled:opacity-50">
              Add Experience
            </button>
          </div>
        )}

        {active === 'projects' && (
          <div className="space-y-5">
            <h2 className="text-sm font-semibold text-[#20252D]">Portfolio Projects</h2>
            <div className="space-y-2">
              {d.projects.map((p: any) => (
                <div key={p.id} className="flex items-start justify-between p-3.5 rounded-lg border border-[#E5E7EB] bg-[#F7F8FA]">
                  <div className="space-y-1">
                    <div className="text-sm font-semibold text-[#20252D]">{p.project_title} <span className="text-xs font-normal text-[#667085]">· {p.role_played}</span></div>
                    {p.description && <p className="text-xs text-[#667085]">{p.description}</p>}
                    <div className="flex gap-3 text-[11px]">
                      {p.project_url && <a href={p.project_url} target="_blank" rel="noreferrer" className="text-[#315C75] hover:underline">Live Demo</a>}
                      {p.repo_url && <a href={p.repo_url} target="_blank" rel="noreferrer" className="text-[#315C75] hover:underline">Repository</a>}
                    </div>
                  </div>
                  <button onClick={() => apiRequest(`/candidate/projects/${p.id}`, { method: 'DELETE' }).then(invalidate)} className="p-1.5 text-[#C24141] hover:bg-[#C24141]/10 rounded">
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-[#E5E7EB] text-xs">
              <input value={proj.projectTitle} onChange={(e) => setProj({ ...proj, projectTitle: e.target.value })} placeholder="Project title" className="px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]" />
              <input value={proj.rolePlayed} onChange={(e) => setProj({ ...proj, rolePlayed: e.target.value })} placeholder="Your role" className="px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]" />
              <input value={proj.projectUrl} onChange={(e) => setProj({ ...proj, projectUrl: e.target.value })} placeholder="https://project-demo.com (optional)" className="px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]" />
              <input value={proj.repoUrl} onChange={(e) => setProj({ ...proj, repoUrl: e.target.value })} placeholder="https://github.com/user/repo (optional)" className="px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]" />
              <input type="date" value={proj.startDate} onChange={(e) => setProj({ ...proj, startDate: e.target.value })} className="px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]" />
              <input type="date" value={proj.endDate} onChange={(e) => setProj({ ...proj, endDate: e.target.value })} className="px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]" />
            </div>
            <textarea value={proj.description} onChange={(e) => setProj({ ...proj, description: e.target.value })} rows={2} placeholder="Description & technologies used..." className="w-full px-3 py-2 border border-[#E5E7EB] rounded-md text-xs text-[#20252D]" />
            <button onClick={() => addProj.mutate()} disabled={!proj.projectTitle || !proj.rolePlayed} className="px-4 py-2 rounded-md bg-[#315C75] text-white text-xs font-medium disabled:opacity-50">
              Add Project
            </button>
          </div>
        )}

        {active === 'preferences' && (
          <div className="space-y-4 max-w-2xl text-xs">
            <h2 className="text-sm font-semibold text-[#20252D]">Career Preferences</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="text-[#667085]">
                Employment Type
                <select value={pref.employmentTypeId} onChange={(e) => setPref({ ...pref, employmentTypeId: Number(e.target.value) })} className="mt-1 w-full px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]">
                  {(l?.employmentTypes || []).map((e: any) => <option key={e.id} value={e.id}>{e.name}</option>)}
                </select>
              </label>
              <label className="text-[#667085]">
                Work Mode
                <select value={pref.workTypeId} onChange={(e) => setPref({ ...pref, workTypeId: Number(e.target.value) })} className="mt-1 w-full px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]">
                  {(l?.workTypes || []).map((w: any) => <option key={w.id} value={w.id}>{w.name}</option>)}
                </select>
              </label>
              <label className="text-[#667085]">
                Minimum Expected Salary
                <input type="number" value={pref.minimumSalary} onChange={(e) => setPref({ ...pref, minimumSalary: e.target.value })} className="mt-1 w-full px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]" />
              </label>
              <label className="text-[#667085]">
                Maximum Expected Salary
                <input type="number" value={pref.maximumSalary} onChange={(e) => setPref({ ...pref, maximumSalary: e.target.value })} className="mt-1 w-full px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]" />
              </label>
              <label className="text-[#667085]">
                Notice Period (Days)
                <input type="number" value={pref.noticePeriodDays} onChange={(e) => setPref({ ...pref, noticePeriodDays: e.target.value })} className="mt-1 w-full px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]" />
              </label>
            </div>
            <label className="flex items-center gap-2 text-[#20252D]">
              <input type="checkbox" checked={pref.isWillingToRelocate} onChange={(e) => setPref({ ...pref, isWillingToRelocate: e.target.checked })} /> Willing to relocate
            </label>
            <button onClick={() => savePref.mutate()} className="px-4 py-2 rounded-md bg-[#315C75] text-white font-medium">
              Save Preferences
            </button>
          </div>
        )}

        {active === 'resume' && (
          <div className="space-y-5">
            <h2 className="text-sm font-semibold text-[#20252D]">Resume Management & Versioning</h2>
            <div className="space-y-2">
              {d.resumes.map((r: any) => (
                <div key={r.id} className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-lg border border-[#E5E7EB] bg-[#F7F8FA]">
                  <div>
                    <div className="text-sm font-semibold text-[#20252D] flex items-center gap-2">
                      {r.title}
                      {r.is_primary && <StatusBadge variant="success">Primary</StatusBadge>}
                    </div>
                    <div className="text-[11px] text-[#667085] mt-0.5">
                      v{r.version_number || 1} · {r.file_type_code || 'PDF'} · {r.file_size_bytes ? `${Math.round(r.file_size_bytes / 1024)} KB` : '—'}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {!r.is_primary && (
                      <button onClick={() => apiRequest(`/candidate/resumes/${r.id}/primary`, { method: 'PATCH' }).then(invalidate)} className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-[#E5E7EB] bg-white text-xs text-[#20252D] hover:border-[#315C75]">
                        <Star className="w-3 h-3" /> Set Primary
                      </button>
                    )}
                    {r.latest_version_id && (
                      <a href={`/api/v1/resumes/${r.latest_version_id}/download`} className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#315C75] text-white text-xs hover:bg-[#274B60]">
                        <Download className="w-3 h-3" /> Download
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-3 border-t border-[#E5E7EB] text-xs">
              <input value={resumeTitle} onChange={(e) => setResumeTitle(e.target.value)} placeholder="Resume title (e.g., Software Engineer 2026)" className="px-3 py-2 border border-[#E5E7EB] rounded-md text-[#20252D]" />
              <input type="file" accept=".pdf,.doc,.docx,.txt" onChange={(e) => setResumeFile(e.target.files?.[0] || null)} className="px-3 py-1.5 border border-[#E5E7EB] rounded-md text-[#20252D] bg-white" />
            </div>
            <button onClick={() => uploadResume.mutate()} disabled={!resumeFile || uploadResume.isPending} className="px-4 py-2 rounded-md bg-[#315C75] text-white text-xs font-medium disabled:opacity-50">
              {uploadResume.isPending ? 'Uploading...' : 'Upload Resume (Max 5 MB)'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
