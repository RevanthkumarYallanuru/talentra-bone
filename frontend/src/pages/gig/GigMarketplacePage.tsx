import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Briefcase, Plus, Search, Wallet, CheckCircle2, XCircle, Send } from 'lucide-react';
import { apiRequest } from '../../lib/api';
import { useAuth } from '../../context/AuthContext';
import { PageHeader, KPIStatCard, StatusBadge, LoadingSkeleton, ErrorState, EmptyState, PaginationBar } from '../../components/ui/primitives';

type GigTab = 'explore' | 'my-work' | 'proposals' | 'assignments' | 'wallet';

export function GigMarketplacePage() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const role = user?.roleCode || '';
  const isAdmin = role === 'SYSTEM_ADMIN' || role === 'SUPPORT' || role === 'AUDITOR' || role === 'ANALYST';
  const isOrgAdmin = role === 'ACCOUNT_ADMIN' || role === 'SYSTEM_ADMIN';
  // Strict separation: SYSTEM_ADMIN is a platform administrator, never a gig applicant (T02)
  const isWorker = role === 'GIG_WORKER' || role === 'CANDIDATE';

  const [tab, setTab] = useState<GigTab>('explore');
  const [search, setSearch] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [page, setPage] = useState(1);
  const [showCreate, setShowCreate] = useState(false);
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [coverNote, setCoverNote] = useState('');
  const [proposedRate, setProposedRate] = useState('');
  const [notice, setNotice] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);
  const [gigForm, setGigForm] = useState({
    title: '',
    description: '',
    gigCategoryId: 1,
    gigPricingTypeId: 1,
    fixedPriceAmount: '1500',
    rateAmount: '60',
    requiredWorkerCount: 1,
  });

  const flash = (type: 'ok' | 'err', msg: string) => {
    setNotice({ type, msg });
    setTimeout(() => setNotice(null), 4000);
  };

  const { data: lookups } = useQuery({
    queryKey: ['gig-lookups'],
    queryFn: () => apiRequest<{ data: any }>('/gigs/lookups'),
  });

  const { data: overview } = useQuery({
    queryKey: ['gig-overview'],
    queryFn: () => apiRequest<{ data: any }>('/admin/gigs/overview'),
    enabled: isAdmin,
  });

  const { data: gigsData, isLoading, error, refetch } = useQuery({
    queryKey: ['gigs-list', search, categoryId, page],
    queryFn: () => {
      const qs = new URLSearchParams({ page: String(page), limit: '12' });
      if (search.trim()) qs.set('q', search.trim());
      if (categoryId) qs.set('categoryId', categoryId);
      return apiRequest<{ rows: any[]; pagination: any }>(`/gigs?${qs.toString()}`);
    },
    enabled: tab === 'explore',
  });

  const { data: workerData } = useQuery({
    queryKey: ['gig-worker-me'],
    queryFn: () => apiRequest<{ data: any }>('/gig-worker/me'),
    enabled: tab === 'my-work' && isWorker,
  });

  const { data: orgProps } = useQuery({
    queryKey: ['org-gig-proposals'],
    queryFn: () => apiRequest<{ rows: any[] }>('/org/gigs/proposals'),
    enabled: tab === 'proposals' && isOrgAdmin,
  });

  const { data: orgAssigns } = useQuery({
    queryKey: ['org-gig-assignments'],
    queryFn: () => apiRequest<{ rows: any[] }>('/org/gigs/assignments'),
    enabled: tab === 'assignments' && isOrgAdmin,
  });

  const { data: walletData } = useQuery({
    queryKey: ['gig-wallet'],
    queryFn: () => apiRequest<{ data: any }>('/gigs/wallet'),
    enabled: tab === 'wallet' && isOrgAdmin,
  });

  const createGig = useMutation({
    mutationFn: () =>
      apiRequest('/gigs', {
        method: 'POST',
        body: JSON.stringify({
          ...gigForm,
          fixedPriceAmount: gigForm.gigPricingTypeId === 1 ? Number(gigForm.fixedPriceAmount) : null,
          rateAmount: gigForm.gigPricingTypeId !== 1 ? Number(gigForm.rateAmount) : null,
        }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['gigs-list'] });
      qc.invalidateQueries({ queryKey: ['gig-overview'] });
      setShowCreate(false);
      setGigForm({ title: '', description: '', gigCategoryId: 1, gigPricingTypeId: 1, fixedPriceAmount: '1500', rateAmount: '60', requiredWorkerCount: 1 });
      flash('ok', 'Gig published successfully.');
    },
    onError: (e: Error) => flash('err', e.message),
  });

  const submitProposal = useMutation({
    mutationFn: (gigId: string) =>
      apiRequest(`/gigs/${gigId}/apply`, {
        method: 'POST',
        body: JSON.stringify({
          coverNote: coverNote.trim() || undefined,
          proposedRateAmount: proposedRate ? Number(proposedRate) : undefined,
        }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['gigs-list'] });
      qc.invalidateQueries({ queryKey: ['gig-worker-me'] });
      setApplyingId(null);
      setCoverNote('');
      setProposedRate('');
      flash('ok', 'Proposal submitted!');
    },
    onError: (e: Error) => flash('err', e.message),
  });

  const decideProp = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'ACCEPTED' | 'REJECTED' }) =>
      apiRequest(`/org/gigs/proposals/${id}/decide`, { method: 'POST', body: JSON.stringify({ decision }) }),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ['org-gig-proposals'] });
      flash('ok', v.decision === 'ACCEPTED' ? 'Proposal accepted and gig assignment created.' : 'Proposal rejected.');
    },
    onError: (e: Error) => flash('err', e.message),
  });

  return (
    <div className="space-y-6">
      <PageHeader
        title="Gig Marketplace"
        description="Discover gigs, submit proposals, manage assignments, and track wallet credits."
        actions={
          isOrgAdmin ? (
            <button onClick={() => setShowCreate((v) => !v)} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-md bg-[#315C75] text-white text-xs font-medium hover:bg-[#274B60]">
              <Plus className="w-3.5 h-3.5" /> Create Gig
            </button>
          ) : undefined
        }
      />

      {notice && (
        <div className={`px-4 py-2 rounded-md text-xs font-medium border ${notice.type === 'ok' ? 'bg-[#23845B]/10 border-[#23845B]/30 text-[#23845B]' : 'bg-[#C24141]/10 border-[#C24141]/30 text-[#C24141]'}`}>
          {notice.msg}
        </div>
      )}

      {isAdmin && overview?.data && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          <KPIStatCard label="Gig Listings" value={overview.data.total_gigs} />
          <KPIStatCard label="Gig Workers" value={overview.data.total_workers} />
          <KPIStatCard label="Proposals" value={overview.data.total_proposals} />
          <KPIStatCard label="Assignments" value={overview.data.total_assignments} />
          <KPIStatCard label="Active Wallets" value={overview.data.total_wallets} icon={<Wallet className="w-4 h-4" />} />
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap gap-1 bg-white border border-[#E5E7EB] rounded-lg p-1 text-xs">
        <button onClick={() => setTab('explore')} className={`px-3 py-1.5 rounded-md font-medium ${tab === 'explore' ? 'bg-[#315C75] text-white' : 'text-[#667085]'}`}>
          {role === 'SYSTEM_ADMIN' ? 'Gig Listings & Oversight' : 'Explore Gigs'}
        </button>
        {isWorker && <button onClick={() => setTab('my-work')} className={`px-3 py-1.5 rounded-md font-medium ${tab === 'my-work' ? 'bg-[#315C75] text-white' : 'text-[#667085]'}`}>My Proposals & Work</button>}
        {isOrgAdmin && <button onClick={() => setTab('proposals')} className={`px-3 py-1.5 rounded-md font-medium ${tab === 'proposals' ? 'bg-[#315C75] text-white' : 'text-[#667085]'}`}>
          {role === 'SYSTEM_ADMIN' ? 'Proposal Monitoring' : 'Received Proposals'}
        </button>}
        {isOrgAdmin && <button onClick={() => setTab('assignments')} className={`px-3 py-1.5 rounded-md font-medium ${tab === 'assignments' ? 'bg-[#315C75] text-white' : 'text-[#667085]'}`}>
          {role === 'SYSTEM_ADMIN' ? 'Assignment Oversight' : 'Assignments & Deliverables'}
        </button>}
        {isOrgAdmin && <button onClick={() => setTab('wallet')} className={`px-3 py-1.5 rounded-md font-medium ${tab === 'wallet' ? 'bg-[#315C75] text-white' : 'text-[#667085]'}`}>Wallet & Ledger</button>}
      </div>

      {/* Create Gig Modal Form */}
      {showCreate && isOrgAdmin && (
        <div className="bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-3 text-xs">
          <div className="font-semibold text-sm text-[#20252D]">Publish New Gig Requirement</div>
          <input value={gigForm.title} onChange={(e) => setGigForm({ ...gigForm, title: e.target.value })} placeholder="Gig title" className="w-full px-3 py-2 border border-[#E5E7EB] rounded-md" />
          <textarea value={gigForm.description} onChange={(e) => setGigForm({ ...gigForm, description: e.target.value })} rows={3} placeholder="Scope, deliverables, and required skills..." className="w-full px-3 py-2 border border-[#E5E7EB] rounded-md" />
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
            <select value={gigForm.gigCategoryId} onChange={(e) => setGigForm({ ...gigForm, gigCategoryId: Number(e.target.value) })} className="px-3 py-2 border border-[#E5E7EB] rounded-md bg-white">
              {(lookups?.data?.categories || []).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <select value={gigForm.gigPricingTypeId} onChange={(e) => setGigForm({ ...gigForm, gigPricingTypeId: Number(e.target.value) })} className="px-3 py-2 border border-[#E5E7EB] rounded-md bg-white">
              {(lookups?.data?.pricingTypes || []).map((p: any) => <option key={p.id} value={p.id}>{p.code}</option>)}
            </select>
            {gigForm.gigPricingTypeId === 1 ? (
              <input type="number" value={gigForm.fixedPriceAmount} onChange={(e) => setGigForm({ ...gigForm, fixedPriceAmount: e.target.value })} placeholder="Fixed Budget (USD)" className="px-3 py-2 border border-[#E5E7EB] rounded-md" />
            ) : (
              <input type="number" value={gigForm.rateAmount} onChange={(e) => setGigForm({ ...gigForm, rateAmount: e.target.value })} placeholder="Rate (USD)" className="px-3 py-2 border border-[#E5E7EB] rounded-md" />
            )}
            <input type="number" min={1} max={20} value={gigForm.requiredWorkerCount} onChange={(e) => setGigForm({ ...gigForm, requiredWorkerCount: Number(e.target.value) })} placeholder="Workers Needed" className="px-3 py-2 border border-[#E5E7EB] rounded-md" />
          </div>
          <div className="flex gap-2">
            <button onClick={() => createGig.mutate()} disabled={!gigForm.title || gigForm.description.length < 10} className="px-4 py-2 rounded-md bg-[#315C75] text-white font-medium disabled:opacity-50">Publish Gig</button>
            <button onClick={() => setShowCreate(false)} className="px-4 py-2 rounded-md border border-[#E5E7EB]">Cancel</button>
          </div>
        </div>
      )}

      {/* EXPLORE TAB */}
      {tab === 'explore' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <div className="relative flex-1 max-w-sm">
              <Search className="w-4 h-4 text-[#98A2B3] absolute left-3 top-2.5" />
              <input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search gigs..." className="w-full pl-9 pr-3 py-2 text-xs bg-white border border-[#E5E7EB] rounded-md" />
            </div>
            <select value={categoryId} onChange={(e) => { setCategoryId(e.target.value); setPage(1); }} className="px-3 py-2 text-xs bg-white border border-[#E5E7EB] rounded-md">
              <option value="">All Categories</option>
              {(lookups?.data?.categories || []).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>

          {isLoading && <LoadingSkeleton rows={4} />}
          {error && <ErrorState message={(error as Error).message} onRetry={() => refetch()} />}
          {gigsData && gigsData.rows.length === 0 && (
            <EmptyState title="No gigs found" description="Try changing your search or category filter." icon={<Briefcase className="w-6 h-6" />} />
          )}
          {gigsData && gigsData.rows.length > 0 && (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {gigsData.rows.map((g) => (
                  <div key={g.id} className="bg-white border border-[#E5E7EB] rounded-lg p-5 flex flex-col justify-between gap-3">
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <span className="text-[11px] font-medium text-[#527F83]">{g.category_name}</span>
                        <StatusBadge variant={g.status_code === 'OPEN' ? 'success' : 'neutral'}>{g.status_code}</StatusBadge>
                      </div>
                      <h3 className="text-sm font-semibold text-[#20252D] mt-1">{g.title}</h3>
                      <p className="text-xs text-[#667085] mt-0.5">{g.organisation_name}</p>
                      <p className="text-xs text-[#667085] mt-2 line-clamp-2">{g.description}</p>
                    </div>

                    <div className="pt-3 border-t border-[#E5E7EB] space-y-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-[#20252D]">
                          {g.pricing_type === 'FIXED' ? `$${Number(g.fixed_price_amount || 0).toLocaleString()} fixed` : `$${Number(g.rate_amount || 0).toLocaleString()} / ${g.pricing_type.toLowerCase()}`}
                        </span>
                        <span className="text-[11px] text-[#98A2B3]">{g.proposal_count} proposals</span>
                      </div>

                      {isWorker && g.status_code === 'OPEN' && (
                        applyingId === g.id ? (
                          <div className="space-y-2 pt-1 text-xs">
                            <input type="number" value={proposedRate} onChange={(e) => setProposedRate(e.target.value)} placeholder="Proposed rate (optional)" className="w-full px-2.5 py-1.5 border border-[#E5E7EB] rounded" />
                            <textarea value={coverNote} onChange={(e) => setCoverNote(e.target.value)} rows={2} placeholder="Brief proposal note..." className="w-full px-2.5 py-1.5 border border-[#E5E7EB] rounded" />
                            <div className="flex gap-2">
                              <button onClick={() => submitProposal.mutate(g.id)} className="flex-1 inline-flex items-center justify-center gap-1 py-1.5 rounded bg-[#315C75] text-white font-medium"><Send className="w-3 h-3" /> Submit</button>
                              <button onClick={() => setApplyingId(null)} className="px-2.5 py-1.5 rounded border border-[#E5E7EB]">Cancel</button>
                            </div>
                          </div>
                        ) : (
                          <button onClick={() => setApplyingId(g.id)} className="w-full py-1.5 rounded-md bg-[#315C75] text-white text-xs font-medium hover:bg-[#274B60]">
                            Submit Proposal
                          </button>
                        )
                      )}
                    </div>
                  </div>
                ))}
              </div>
              <PaginationBar
                page={gigsData.pagination.page}
                totalPages={gigsData.pagination.totalPages}
                totalCount={gigsData.pagination.totalCount}
                hasPrev={gigsData.pagination.hasPrev}
                hasMore={gigsData.pagination.hasMore}
                onPrev={() => setPage((p) => Math.max(1, p - 1))}
                onNext={() => setPage((p) => p + 1)}
              />
            </>
          )}
        </div>
      )}

      {/* WORKER TAB */}
      {tab === 'my-work' && workerData?.data && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-3">
            <h2 className="text-sm font-semibold text-[#20252D]">My Proposals ({workerData.data.proposals.length})</h2>
            {workerData.data.proposals.length === 0 ? <p className="text-xs text-[#667085]">No proposals submitted yet.</p> : (
              <ul className="divide-y divide-[#E5E7EB] text-xs">
                {workerData.data.proposals.map((p: any) => (
                  <li key={p.id} className="py-2.5 flex items-center justify-between">
                    <div>
                      <div className="font-medium text-[#20252D]">{p.gig_title}</div>
                      <div className="text-[#667085]">{p.proposed_rate_amount ? `$${p.proposed_rate_amount}` : 'Default rate'}</div>
                    </div>
                    <StatusBadge variant={p.status_code === 'ACCEPTED' ? 'success' : p.status_code === 'REJECTED' ? 'error' : 'warning'}>{p.status_code}</StatusBadge>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-3">
            <h2 className="text-sm font-semibold text-[#20252D]">My Assignments ({workerData.data.assignments.length})</h2>
            {workerData.data.assignments.length === 0 ? <p className="text-xs text-[#667085]">No active gig assignments yet.</p> : (
              <ul className="divide-y divide-[#E5E7EB] text-xs">
                {workerData.data.assignments.map((a: any) => (
                  <li key={a.id} className="py-2.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-medium text-[#20252D]">{a.gig_title}</div>
                      <div className="text-[#667085]">{a.org_name} · ${Number(a.agreed_amount).toLocaleString()}</div>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusBadge variant={a.status_code === 'COMPLETED' ? 'success' : 'info'}>{a.status_code}</StatusBadge>
                      {a.status_code !== 'COMPLETED' && (
                        <button
                          onClick={() =>
                            apiRequest(`/gigs/assignments/${a.id}/submit`, {
                              method: 'POST',
                              body: JSON.stringify({ note: 'Completed deliverable submitted via Talentra.' }),
                            }).then(() => {
                              qc.invalidateQueries({ queryKey: ['gig-worker-me'] });
                              flash('ok', 'Deliverable submitted for review.');
                            })
                          }
                          className="px-2 py-1 rounded bg-[#315C75] text-white text-[11px] font-medium"
                        >
                          Submit Work
                        </button>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* ORG PROPOSALS TAB */}
      {tab === 'proposals' && orgProps?.rows && (
        <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#F1F3F5] text-[#667085] border-b border-[#E5E7EB]">
              <tr>
                <th className="px-4 py-2.5">Gig</th>
                <th className="px-4 py-2.5">Worker</th>
                <th className="px-4 py-2.5">Rate</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {orgProps.rows.map((p: any) => (
                <tr key={p.id}>
                  <td className="px-4 py-3 font-medium text-[#20252D]">{p.gig_title}</td>
                  <td className="px-4 py-3">{p.worker_name}</td>
                  <td className="px-4 py-3 font-mono">{p.proposed_rate_amount ? `$${p.proposed_rate_amount}` : '—'}</td>
                  <td className="px-4 py-3"><StatusBadge variant={p.status_code === 'ACCEPTED' ? 'success' : p.status_code === 'REJECTED' ? 'error' : 'warning'}>{p.status_code}</StatusBadge></td>
                  <td className="px-4 py-3 text-right">
                    {p.status_code === 'PENDING' && (
                      <div className="inline-flex gap-1.5">
                        <button onClick={() => decideProp.mutate({ id: p.id, decision: 'ACCEPTED' })} className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#23845B]/10 text-[#23845B] font-medium"><CheckCircle2 className="w-3.5 h-3.5" /> Accept</button>
                        <button onClick={() => decideProp.mutate({ id: p.id, decision: 'REJECTED' })} className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#C24141]/10 text-[#C24141] font-medium"><XCircle className="w-3.5 h-3.5" /> Reject</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ASSIGNMENTS & DELIVERABLES TAB */}
      {tab === 'assignments' && orgAssigns?.rows && (
        <div className="bg-white border border-[#E5E7EB] rounded-lg overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#F1F3F5] text-[#667085] border-b border-[#E5E7EB]">
              <tr>
                <th className="px-4 py-2.5">Gig</th>
                <th className="px-4 py-2.5">Organisation</th>
                <th className="px-4 py-2.5">Worker</th>
                <th className="px-4 py-2.5">Amount</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Deliverable Review</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E5E7EB]">
              {orgAssigns.rows.map((a: any) => (
                <tr key={a.id}>
                  <td className="px-4 py-3 font-medium text-[#20252D]">{a.gig_title}</td>
                  <td className="px-4 py-3 text-[#667085]">{a.org_name}</td>
                  <td className="px-4 py-3">{a.worker_name}</td>
                  <td className="px-4 py-3 font-mono">${Number(a.agreed_amount).toLocaleString()}</td>
                  <td className="px-4 py-3">
                    <StatusBadge variant={a.status_code === 'COMPLETED' ? 'success' : 'info'}>{a.status_code}</StatusBadge>
                  </td>
                  <td className="px-4 py-3 text-right">
                    {a.status_code !== 'COMPLETED' && a.handoff_status === 'SUBMITTED' ? (
                      <div className="inline-flex gap-1.5">
                        <button
                          onClick={() => apiRequest(`/gigs/assignments/${a.id}/review`, { method: 'POST', body: JSON.stringify({ decision: 'ACCEPT' }) }).then(() => { qc.invalidateQueries({ queryKey: ['org-gig-assignments'] }); flash('ok', 'Deliverable accepted and assignment completed.'); })}
                          className="px-2.5 py-1 rounded bg-[#23845B]/10 text-[#23845B] font-medium"
                        >
                          Approve
                        </button>
                        <button
                          onClick={() => apiRequest(`/gigs/assignments/${a.id}/review`, { method: 'POST', body: JSON.stringify({ decision: 'REVISION' }) }).then(() => { qc.invalidateQueries({ queryKey: ['org-gig-assignments'] }); flash('ok', 'Revision requested.'); })}
                          className="px-2.5 py-1 rounded bg-[#B7791F]/10 text-[#B7791F] font-medium"
                        >
                          Revision
                        </button>
                      </div>
                    ) : (
                      <span className="text-[#98A2B3]">{a.handoff_status || 'Awaiting work'}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* WALLET & LEDGER TAB */}
      {tab === 'wallet' && walletData?.data && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-3">
            <h2 className="text-sm font-semibold text-[#20252D]">Account Wallets ({walletData.data.wallets.length})</h2>
            <ul className="divide-y divide-[#E5E7EB] text-xs">
              {walletData.data.wallets.map((w: any) => (
                <li key={w.id} className="py-2.5 flex items-center justify-between">
                  <div>
                    <div className="font-mono font-medium text-[#20252D]">{w.wallet_code}</div>
                    <div className="text-[#667085]">Account #{w.account_id} · Reserved: {Number(w.reserved_balance).toLocaleString()}</div>
                  </div>
                  <div className="font-semibold text-[#23845B]">{Number(w.available_balance).toLocaleString()} credits</div>
                </li>
              ))}
            </ul>
          </div>
          <div className="bg-white border border-[#E5E7EB] rounded-lg p-5 space-y-3">
            <h2 className="text-sm font-semibold text-[#20252D]">Recent Ledger Entries ({walletData.data.ledger.length})</h2>
            <ul className="divide-y divide-[#E5E7EB] text-xs">
              {walletData.data.ledger.map((l: any) => (
                <li key={l.id} className="py-2 flex items-center justify-between">
                  <div>
                    <div className="font-medium text-[#20252D]">{l.transaction_type_code}</div>
                    <div className="text-[#667085]">{l.description || 'Ledger transaction'}</div>
                  </div>
                  <span className={`font-mono font-semibold ${l.transaction_direction === 'CREDIT' ? 'text-[#23845B]' : 'text-[#C24141]'}`}>
                    {l.transaction_direction === 'CREDIT' ? '+' : '-'}{Number(l.credit_amount).toLocaleString()}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
