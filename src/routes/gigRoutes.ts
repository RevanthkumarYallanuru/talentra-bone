import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { PoolClient } from 'pg';
import { withRlsTransaction } from '../config/db.js';
import { requireAuth, requireRole } from '../middleware/authMiddleware.js';
import { ApiError } from '../types/auth.js';

export const gigRouter = Router();

async function getOrCreateGigWorkerProfileId(client: PoolClient, userId: number): Promise<number> {
  const existing = await client.query(
    `SELECT id FROM public.gig_worker_profile WHERE user_account_id = $1 AND deleted_at IS NULL LIMIT 1`,
    [userId]
  );
  if (existing.rows[0]?.id) return Number(existing.rows[0].id);

  const ins = await client.query(
    `INSERT INTO public.gig_worker_profile (
       user_account_id, gig_worker_status_id, verification_status_id, is_discoverable, created_by, updated_by
     ) VALUES ($1, 1, 2, true, $1, $1) RETURNING id`,
    [userId]
  );
  return Number(ins.rows[0].id);
}

// 1. Gig Marketplace master lookups
gigRouter.get('/gigs/lookups', requireAuth, async (req, res, next) => {
  try {
    const data = await withRlsTransaction(
      { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
      async (client) => {
        const [cats, pricing, reqSt, appSt, assSt] = await Promise.all([
          client.query(`SELECT id, code, name FROM public.gig_category ORDER BY id`),
          client.query(`SELECT id, code FROM public.gig_pricing_type ORDER BY id`),
          client.query(`SELECT id, code FROM public.gig_request_status ORDER BY id`),
          client.query(`SELECT id, code FROM public.gig_application_status ORDER BY id`),
          client.query(`SELECT id, code FROM public.gig_assignment_status ORDER BY id`),
        ]);
        return {
          categories: cats.rows,
          pricingTypes: pricing.rows,
          requestStatuses: reqSt.rows,
          applicationStatuses: appSt.rows,
          assignmentStatuses: assSt.rows,
        };
      }
    );
    res.json({ data });
  } catch (err) {
    next(err);
  }
});

// 2. Browse / Search / Filter Gigs
gigRouter.get('/gigs', requireAuth, async (req, res, next) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const categoryId = req.query.categoryId ? Number(req.query.categoryId) : null;
    const mine = req.query.mine === 'true';
    const role = req.auth!.roleCode;
    const limit = Math.min(Math.max(Number(req.query.limit || 20), 1), 50);
    const page = Math.max(Number(req.query.page || 1), 1);
    const offset = (page - 1) * limit;

    const data = await withRlsTransaction(
      { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: role },
      async (client) => {
        const params: unknown[] = [];
        const where: string[] = ['gr.deleted_at IS NULL'];
        if (q) {
          params.push(`%${q}%`);
          where.push(`(gr.title ILIKE $${params.length} OR gr.description ILIKE $${params.length})`);
        }
        if (categoryId) {
          params.push(categoryId);
          where.push(`gr.gig_category_id = $${params.length}`);
        }
        if (mine && role === 'ACCOUNT_ADMIN') {
          params.push(req.auth!.accountId);
          where.push(`o.account_id = $${params.length}`);
        }
        const whereSql = where.join(' AND ');

        const [rowsRes, cntRes] = await Promise.all([
          client.query(
            `SELECT gr.id, gr.title, gr.description, gr.fixed_price_amount, gr.rate_amount,
                    gr.required_worker_count, gr.window_start_at, gr.window_end_at, gr.published_at,
                    gc.name AS category_name, gpt.code AS pricing_type, grs.code AS status_code,
                    COALESCE(o.display_name, o.organisation_name) AS organisation_name,
                    (SELECT count(*)::int FROM public.gig_application ga WHERE ga.gig_request_id = gr.id) AS proposal_count
             FROM public.gig_request gr
             JOIN public.organisation o ON o.id = gr.organisation_id
             JOIN public.gig_category gc ON gc.id = gr.gig_category_id
             JOIN public.gig_pricing_type gpt ON gpt.id = gr.gig_pricing_type_id
             JOIN public.gig_request_status grs ON grs.id = gr.gig_request_status_id
             WHERE ${whereSql}
             ORDER BY gr.id DESC
             LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
            [...params, limit, offset]
          ),
          client.query(
            `SELECT count(*)::int AS cnt FROM public.gig_request gr JOIN public.organisation o ON o.id = gr.organisation_id WHERE ${whereSql}`,
            params
          ),
        ]);
        const totalCount = cntRes.rows[0]?.cnt ?? 0;
        const totalPages = Math.max(1, Math.ceil(totalCount / limit));
        return {
          rows: rowsRes.rows,
          pagination: { page, limit, totalCount, totalPages, hasPrev: page > 1, hasMore: page < totalPages },
        };
      }
    );
    res.json(data);
  } catch (err) {
    next(err);
  }
});

// 3. Create & Publish a Gig Request (Organisation Admin / Super Admin)
const createGigSchema = z.object({
  title: z.string().min(3).max(200),
  description: z.string().min(10).max(2000),
  gigCategoryId: z.number().int().min(1).max(10).default(1),
  gigPricingTypeId: z.number().int().min(1).max(3).default(1),
  fixedPriceAmount: z.number().positive().nullable().optional(),
  rateAmount: z.number().positive().nullable().optional(),
  requiredWorkerCount: z.number().int().min(1).max(20).default(1),
  windowStartAt: z.string().optional(),
  windowEndAt: z.string().optional(),
});

gigRouter.post(
  '/gigs',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const parsed = createGigSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid gig data');
      const d = parsed.data;
      const isAdmin = req.auth!.roleCode === 'SYSTEM_ADMIN';

      const created = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          let orgId: number;
          if (!isAdmin) {
            const orgRes = await client.query(`SELECT id FROM public.organisation WHERE account_id = $1 AND deleted_at IS NULL ORDER BY id ASC LIMIT 1`, [req.auth!.accountId]);
            if (!orgRes.rows[0]) throw new ApiError(403, 'FORBIDDEN', 'No active organisation found for your account.');
            orgId = Number(orgRes.rows[0].id);
          } else {
            const orgRes = await client.query(`SELECT id FROM public.organisation WHERE deleted_at IS NULL ORDER BY id DESC LIMIT 1`);
            orgId = Number(orgRes.rows[0].id);
          }

          const startAt = d.windowStartAt || new Date(Date.now() + 86400000).toISOString();
          const endAt = d.windowEndAt || new Date(Date.now() + 86400000 * 30).toISOString();
          const rateUnitId = d.gigPricingTypeId === 1 ? null : 1;

          const ins = await client.query(
            `INSERT INTO public.gig_request (
               organisation_id, posted_by_user_account_id, gig_category_id, gig_request_status_id,
               gig_pricing_type_id, work_mode_id, content_language_id, time_zone_id,
               title, description, fixed_price_amount, rate_amount, rate_unit_id, currency_id,
               required_worker_count, window_start_at, window_end_at, published_at,
               created_by, updated_by
             ) VALUES ($1, $2, $3, 1, $4, 1, 1, 1, $5, $6, $7, $8, $9, 1, $10, $11::timestamptz, $12::timestamptz, now(), $2, $2)
             RETURNING id, title, organisation_id`,
            [
              orgId, req.auth!.userId, d.gigCategoryId, d.gigPricingTypeId,
              d.title.trim(), d.description.trim(),
              d.gigPricingTypeId === 1 ? d.fixedPriceAmount ?? 500 : null,
              d.gigPricingTypeId !== 1 ? d.rateAmount ?? 50 : null,
              rateUnitId, d.requiredWorkerCount, startAt, endAt,
            ]
          );
          await client.query(
            `SELECT public.fn_write_audit_log('CREATE', 'SUCCESS', 'JOB', $1, NULL, NULL, NULL, jsonb_build_object('gig_title', $2::text), NULL, NULL)`,
            [ins.rows[0].id, d.title.trim()]
          );
          return ins.rows[0];
        }
      );
      res.status(201).json({ data: created });
    } catch (err) {
      next(err);
    }
  }
);

// 4. Gig Worker submits a Proposal
const gigApplySchema = z.object({
  coverNote: z.string().max(1000).optional(),
  proposedRateAmount: z.number().positive().optional(),
});

// Strict participant-only route: SYSTEM_ADMIN cannot submit gig proposals by virtue of admin role (T02)
gigRouter.post(
  '/gigs/:id/apply',
  requireAuth,
  requireRole('GIG_WORKER', 'CANDIDATE'),
  async (req, res, next) => {
    try {
      const gigId = Number(req.params.id);
      const parsed = gigApplySchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid proposal');

      const created = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const workerId = await getOrCreateGigWorkerProfileId(client, req.auth!.userId);
          const gig = await client.query(`SELECT id, title, posted_by_user_account_id FROM public.gig_request WHERE id = $1 AND deleted_at IS NULL LIMIT 1`, [gigId]);
          if (!gig.rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Gig not found.');

          const dup = await client.query(
            `SELECT id FROM public.gig_application WHERE gig_request_id = $1 AND gig_worker_profile_id = $2 LIMIT 1`,
            [gigId, workerId]
          );
          if (dup.rows[0]) throw new ApiError(409, 'DUPLICATE_PROPOSAL', 'You already submitted a proposal for this gig.');

          const ins = await client.query(
            `INSERT INTO public.gig_application (
               gig_request_id, gig_worker_profile_id, gig_application_status_id,
               cover_note, proposed_rate_amount, currency_id, created_by, updated_by
             ) VALUES ($1, $2, 1, $3, $4, $5, $6, $6) RETURNING id`,
            [gigId, workerId, parsed.data.coverNote ?? null, parsed.data.proposedRateAmount ?? null, parsed.data.proposedRateAmount ? 1 : null, req.auth!.userId]
          );

          return { proposalId: Number(ins.rows[0].id), recipientId: gig.rows[0].posted_by_user_account_id, gigTitle: gig.rows[0].title };
        }
      );

      await withRlsTransaction(
        { dbRole: 'talentra_app', userId: req.auth!.userId, roleCode: 'ADMIN' },
        async (client) => {
          await client.query(
            `INSERT INTO public.notification (
               recipient_user_account_id, notification_category_id, template_key, template_params,
               priority_code, source_module_code, source_entity_type, source_entity_id,
               idempotency_key, is_read, created_by, updated_by
             ) VALUES ($1, 1, 'GIG_PROPOSAL_RECEIVED', jsonb_build_object('gigTitle', $2::text),
                       'NORMAL', 'GIG', 'GIG_APPLICATION', $3, $4, false, $5, $5)`,
            [created.recipientId, created.gigTitle, created.proposalId, crypto.randomUUID(), req.auth!.userId]
          );
        }
      );
      res.status(201).json({ data: { proposalId: created.proposalId } });
    } catch (err) {
      next(err);
    }
  }
);

// 5. Gig Worker Profile, Proposals, Assignments & Earnings
gigRouter.get('/gig-worker/me', requireAuth, async (req, res, next) => {
  try {
    const userId = req.auth!.userId;
    const data = await withRlsTransaction(
      { dbRole: 'talentra_admin', userId, roleCode: req.auth!.roleCode },
      async (client) => {
        const workerId = await getOrCreateGigWorkerProfileId(client, userId);
        const [prof, projects, proposals, assignments, earnings] = await Promise.all([
          client.query(`SELECT id, headline, summary, years_experience, is_discoverable FROM public.gig_worker_profile WHERE id = $1`, [workerId]),
          client.query(`SELECT id, project_title, role_title, project_summary, project_url, is_ongoing FROM public.gig_project WHERE gig_worker_profile_id = $1 AND deleted_at IS NULL ORDER BY id DESC`, [workerId]),
          client.query(
            `SELECT ga.id, ga.gig_request_id, gr.title AS gig_title, ga.proposed_rate_amount, ga.cover_note,
                    gas.code AS status_code, ga.created_at
             FROM public.gig_application ga
             JOIN public.gig_request gr ON gr.id = ga.gig_request_id
             JOIN public.gig_application_status gas ON gas.id = ga.gig_application_status_id
             WHERE ga.gig_worker_profile_id = $1 ORDER BY ga.id DESC`,
            [workerId]
          ),
          client.query(
            `SELECT gass.id, gr.title AS gig_title, gass.agreed_amount, gass.start_at, gass.end_at,
                    gast.code AS status_code, COALESCE(o.display_name, o.organisation_name) AS org_name
             FROM public.gig_assignment gass
             JOIN public.gig_request gr ON gr.id = gass.gig_request_id
             JOIN public.organisation o ON o.id = gass.organisation_id
             JOIN public.gig_assignment_status gast ON gast.id = gass.gig_assignment_status_id
             WHERE gass.gig_worker_profile_id = $1 ORDER BY gass.id DESC`,
            [workerId]
          ),
          client.query(
            `SELECT ger.id, ger.amount, ger.external_occurred_at, get.code AS earning_type, grs.code AS status_code
             FROM public.gig_earning_reference ger
             JOIN public.gig_assignment gass ON gass.id = ger.gig_assignment_id
             JOIN public.gig_earning_type get ON get.id = ger.gig_earning_type_id
             JOIN public.gig_reconciliation_status grs ON grs.id = ger.gig_reconciliation_status_id
             WHERE gass.gig_worker_profile_id = $1 ORDER BY ger.id DESC LIMIT 25`,
            [workerId]
          ),
        ]);
        return {
          profile: prof.rows[0],
          projects: projects.rows,
          proposals: proposals.rows,
          assignments: assignments.rows,
          earnings: earnings.rows,
        };
      }
    );
    res.json({ data });
  } catch (err) {
    next(err);
  }
});

// 6. Organisation: Proposals, Accept/Reject -> Assignment, Assignments, Wallet
gigRouter.get('/org/gigs/proposals', requireAuth, requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'), async (req, res, next) => {
  try {
    const isAdmin = req.auth!.roleCode === 'SYSTEM_ADMIN';
    const rows = await withRlsTransaction(
      { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
      async (client) => {
        const q = await client.query(
          `SELECT ga.id, ga.gig_request_id, gr.title AS gig_title, ga.proposed_rate_amount,
                  ga.cover_note, gas.code AS status_code, ga.created_at,
                  ua.display_name AS worker_name, gwp.headline AS worker_headline
           FROM public.gig_application ga
           JOIN public.gig_request gr ON gr.id = ga.gig_request_id
           JOIN public.organisation o ON o.id = gr.organisation_id
           JOIN public.gig_application_status gas ON gas.id = ga.gig_application_status_id
           JOIN public.gig_worker_profile gwp ON gwp.id = ga.gig_worker_profile_id
           JOIN public.user_account ua ON ua.id = gwp.user_account_id
           WHERE ($1::boolean OR o.account_id = $2)
           ORDER BY ga.id DESC LIMIT 40`,
          [isAdmin, req.auth!.accountId]
        );
        return q.rows;
      }
    );
    res.json({ rows });
  } catch (err) {
    next(err);
  }
});

const decideSchema = z.object({ decision: z.enum(['ACCEPTED', 'REJECTED']), reason: z.string().max(400).optional() });

gigRouter.post('/org/gigs/proposals/:id/decide', requireAuth, requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'), async (req, res, next) => {
  try {
    const propId = Number(req.params.id);
    const parsed = decideSchema.safeParse(req.body);
    if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid decision.');
    const isAdmin = req.auth!.roleCode === 'SYSTEM_ADMIN';

    const result = await withRlsTransaction(
      { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
      async (client) => {
        const propRes = await client.query(
          `SELECT ga.id, ga.gig_request_id, ga.gig_worker_profile_id, ga.proposed_rate_amount,
                  gr.organisation_id, gr.title AS gig_title, gr.gig_pricing_type_id, gr.rate_unit_id,
                  gr.fixed_price_amount, gr.rate_amount, gr.currency_id, gr.time_zone_id,
                  gr.window_start_at, gr.window_end_at, o.account_id, gwp.user_account_id AS worker_user_id
           FROM public.gig_application ga
           JOIN public.gig_request gr ON gr.id = ga.gig_request_id
           JOIN public.organisation o ON o.id = gr.organisation_id
           JOIN public.gig_worker_profile gwp ON gwp.id = ga.gig_worker_profile_id
           WHERE ga.id = $1 LIMIT 1`,
          [propId]
        );
        const p = propRes.rows[0];
        if (!p) throw new ApiError(404, 'NOT_FOUND', 'Proposal not found.');
        if (!isAdmin && Number(p.account_id) !== Number(req.auth!.accountId)) {
          throw new ApiError(403, 'FORBIDDEN', 'Proposal does not belong to your organisation.');
        }

        const st = await client.query(`SELECT id FROM public.gig_application_status WHERE code = $1 LIMIT 1`, [parsed.data.decision]);
        await client.query(
          `UPDATE public.gig_application
           SET gig_application_status_id = $1, decided_by_user_account_id = $2, decided_at = now(),
               decision_reason = $3, updated_at = now(), updated_by = $2
           WHERE id = $4`,
          [st.rows[0].id, req.auth!.userId, parsed.data.reason ?? null, propId]
        );

        let assignmentId: number | null = null;
        if (parsed.data.decision === 'ACCEPTED') {
          const amount = Number(p.proposed_rate_amount ?? p.fixed_price_amount ?? p.rate_amount ?? 100);
          const aIns = await client.query(
            `INSERT INTO public.gig_assignment (
               gig_application_id, gig_request_id, gig_worker_profile_id, organisation_id,
               gig_pricing_type_id, rate_unit_id, agreed_amount, currency_id, time_zone_id,
               start_at, end_at, gig_assignment_status_id, is_window_blocking, created_by, updated_by
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 1, false, $12, $12)
             RETURNING id`,
            [p.id, p.gig_request_id, p.gig_worker_profile_id, p.organisation_id, p.gig_pricing_type_id, p.rate_unit_id, amount, p.currency_id, p.time_zone_id, p.window_start_at, p.window_end_at, req.auth!.userId]
          );
          assignmentId = Number(aIns.rows[0].id);
        }

        return { proposalId: propId, decision: parsed.data.decision, assignmentId, workerUserId: p.worker_user_id, gigTitle: p.gig_title };
      }
    );

    await withRlsTransaction(
      { dbRole: 'talentra_app', userId: req.auth!.userId, roleCode: 'ADMIN' },
      async (client) => {
        await client.query(
          `INSERT INTO public.notification (
             recipient_user_account_id, notification_category_id, template_key, template_params,
             priority_code, source_module_code, source_entity_type, source_entity_id,
             idempotency_key, is_read, created_by, updated_by
           ) VALUES ($1, 1, $2, jsonb_build_object('gigTitle', $3::text),
                     'HIGH', 'GIG', 'GIG_APPLICATION', $4, $5, false, $6, $6)`,
          [result.workerUserId, parsed.data.decision === 'ACCEPTED' ? 'GIG_ASSIGNED' : 'GIG_PROPOSAL_REJECTED', result.gigTitle, propId, crypto.randomUUID(), req.auth!.userId]
        );
      }
    );
    res.json({ data: { proposalId: result.proposalId, decision: result.decision, assignmentId: result.assignmentId } });
  } catch (err) {
    next(err);
  }
});

// 6b. Organisation & Super Admin: Monitor Assignments & Deliverables
gigRouter.get('/org/gigs/assignments', requireAuth, requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'), async (req, res, next) => {
  try {
    const isAdmin = req.auth!.roleCode === 'SYSTEM_ADMIN';
    const rows = await withRlsTransaction(
      { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
      async (client) => {
        const q = await client.query(
          `SELECT gass.id, gr.title AS gig_title, gass.agreed_amount, gass.start_at, gass.end_at,
                  gast.code AS status_code, COALESCE(o.display_name, o.organisation_name) AS org_name,
                  ua.display_name AS worker_name,
                  (SELECT ghs.code FROM public.gig_handoff gh
                   JOIN public.gig_handoff_status ghs ON ghs.id = gh.gig_handoff_status_id
                   WHERE gh.gig_assignment_id = gass.id ORDER BY gh.id DESC LIMIT 1) AS handoff_status
           FROM public.gig_assignment gass
           JOIN public.gig_request gr ON gr.id = gass.gig_request_id
           JOIN public.organisation o ON o.id = gass.organisation_id
           JOIN public.gig_assignment_status gast ON gast.id = gass.gig_assignment_status_id
           JOIN public.gig_worker_profile gwp ON gwp.id = gass.gig_worker_profile_id
           JOIN public.user_account ua ON ua.id = gwp.user_account_id
           WHERE ($1::boolean OR o.account_id = $2)
           ORDER BY gass.id DESC LIMIT 40`,
          [isAdmin, req.auth!.accountId]
        );
        return q.rows;
      }
    );
    res.json({ rows });
  } catch (err) {
    next(err);
  }
});

// 7. Existing Wallet & Ledger (strictly scoped to caller's accountId or global for SYSTEM_ADMIN)
gigRouter.get('/gigs/wallet', requireAuth, requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'), async (req, res, next) => {
  try {
    const isAdmin = req.auth!.roleCode === 'SYSTEM_ADMIN';
    // talentra_admin lacks SELECT on wallet; query via talentra_app with proper account/role context
    const data = await withRlsTransaction(
      {
        dbRole: 'talentra_app',
        userId: req.auth!.userId,
        accountId: req.auth!.accountId,
        roleCode: isAdmin ? 'SUPER_ADMIN' : req.auth!.roleCode,
      },
      async (client) => {
        const [wallets, ledger] = await Promise.all([
          client.query(
            `SELECT w.id, w.account_id, w.wallet_code, w.available_balance, w.reserved_balance, w.is_active, ws.code AS status_code
             FROM public.wallet w
             JOIN public.wallet_status ws ON ws.id = w.wallet_status_id
             WHERE ($1::boolean OR w.account_id = $2)
             ORDER BY w.id ASC LIMIT 10`,
            [isAdmin, req.auth!.accountId]
          ),
          client.query(
            `SELECT wle.id, wle.wallet_id, wle.transaction_type_code, wle.transaction_direction,
                    wle.credit_amount, wle.balance_after, wle.description, wle.created_at
             FROM public.wallet_ledger_entry wle
             JOIN public.wallet w ON w.id = wle.wallet_id
             WHERE ($1::boolean OR w.account_id = $2)
             ORDER BY wle.id DESC LIMIT 25`,
            [isAdmin, req.auth!.accountId]
          ),
        ]);
        return { wallets: wallets.rows, ledger: ledger.rows };
      }
    );
    res.json({ data });
  } catch (err) {
    next(err);
  }
});

// 8. Gig Worker submits deliverable (uses existing gig_handoff + gig_assignment_status_history)
const submitDelivSchema = z.object({ note: z.string().max(1000).optional() });

gigRouter.post('/gigs/assignments/:id/submit', requireAuth, async (req, res, next) => {
  try {
    const assignId = Number(req.params.id);
    const parsed = submitDelivSchema.safeParse(req.body || {});
    const note = parsed.success ? parsed.data.note || 'Deliverable submitted' : 'Deliverable submitted';
    const userId = req.auth!.userId;

    const notify = await withRlsTransaction(
      { dbRole: 'talentra_admin', userId, roleCode: req.auth!.roleCode },
      async (client) => {
        const aRes = await client.query(
          `SELECT gass.id, gass.gig_assignment_status_id, gwp.user_account_id AS worker_user_id,
                  gr.title AS gig_title, gr.posted_by_user_account_id AS org_user_id
           FROM public.gig_assignment gass
           JOIN public.gig_worker_profile gwp ON gwp.id = gass.gig_worker_profile_id
           JOIN public.gig_request gr ON gr.id = gass.gig_request_id
           WHERE gass.id = $1 LIMIT 1`,
          [assignId]
        );
        const a = aRes.rows[0];
        if (!a) throw new ApiError(404, 'NOT_FOUND', 'Assignment not found.');
        if (Number(a.worker_user_id) !== userId && req.auth!.roleCode !== 'SYSTEM_ADMIN') {
          throw new ApiError(403, 'FORBIDDEN', 'You can only submit deliverables for your own assignment.');
        }

        await client.query(
          `INSERT INTO public.gig_handoff (
             gig_assignment_id, external_source_system_id, gig_handoff_status_id, gig_reconciliation_status_id,
             idempotency_key, external_fulfilment_ref, attempt_count, last_attempt_at, last_synced_at, created_by, updated_by
           ) VALUES ($1, 4, 2, 1, $2, $3, 1, now(), now(), $4, $4)`,
          [assignId, crypto.randomUUID(), `${note.slice(0, 90)}-${assignId}`, userId]
        );

        await client.query(
          `UPDATE public.gig_assignment SET gig_assignment_status_id = 2, updated_at = now(), updated_by = $2 WHERE id = $1`,
          [assignId, userId]
        );
        await client.query(
          `INSERT INTO public.gig_assignment_status_history (
             gig_assignment_id, from_gig_assignment_status_id, to_gig_assignment_status_id, transition_reason, transitioned_at, created_by
           ) VALUES ($1, $2, 2, $3, now(), $4)`,
          [assignId, a.gig_assignment_status_id, note.slice(0, 200), userId]
        );
        return { orgUserId: a.org_user_id, gigTitle: a.gig_title };
      }
    );

    await withRlsTransaction(
      { dbRole: 'talentra_app', userId, roleCode: 'ADMIN' },
      async (client) => {
        await client.query(
          `INSERT INTO public.notification (
             recipient_user_account_id, notification_category_id, template_key, template_params,
             priority_code, source_module_code, source_entity_type, source_entity_id,
             idempotency_key, is_read, created_by, updated_by
           ) VALUES ($1, 1, 'GIG_DELIVERABLE_SUBMITTED', jsonb_build_object('gigTitle', $2::text),
                     'HIGH', 'GIG', 'GIG_ASSIGNMENT', $3, $4, false, $5, $5)`,
          [notify.orgUserId, notify.gigTitle, assignId, crypto.randomUUID(), userId]
        );
      }
    );
    res.status(201).json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// 9. Organisation Admin reviews deliverable (ACCEPT -> COMPLETED, REVISION -> PENDING)
const reviewDelivSchema = z.object({
  decision: z.enum(['ACCEPT', 'REVISION']),
  note: z.string().max(500).optional(),
});

gigRouter.post('/gigs/assignments/:id/review', requireAuth, requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'), async (req, res, next) => {
  try {
    const assignId = Number(req.params.id);
    const parsed = reviewDelivSchema.safeParse(req.body);
    if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid review decision.');
    const isAdmin = req.auth!.roleCode === 'SYSTEM_ADMIN';

    const notify = await withRlsTransaction(
      { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
      async (client) => {
        const aRes = await client.query(
          `SELECT gass.id, gass.gig_assignment_status_id, o.account_id,
                  gwp.user_account_id AS worker_user_id, gr.title AS gig_title
           FROM public.gig_assignment gass
           JOIN public.organisation o ON o.id = gass.organisation_id
           JOIN public.gig_worker_profile gwp ON gwp.id = gass.gig_worker_profile_id
           JOIN public.gig_request gr ON gr.id = gass.gig_request_id
           WHERE gass.id = $1 LIMIT 1`,
          [assignId]
        );
        const a = aRes.rows[0];
        if (!a) throw new ApiError(404, 'NOT_FOUND', 'Assignment not found.');
        if (!isAdmin && Number(a.account_id) !== Number(req.auth!.accountId)) {
          throw new ApiError(403, 'FORBIDDEN', 'Assignment does not belong to your organisation.');
        }

        const isAccept = parsed.data.decision === 'ACCEPT';
        const nextAssignStatus = isAccept ? 3 : 2;
        const nextHandoffStatus = isAccept ? 3 : 1;

        await client.query(
          `UPDATE public.gig_handoff SET gig_handoff_status_id = $2, gig_reconciliation_status_id = $3, updated_at = now(), updated_by = $4
           WHERE id = (SELECT id FROM public.gig_handoff WHERE gig_assignment_id = $1 ORDER BY id DESC LIMIT 1)`,
          [assignId, nextHandoffStatus, isAccept ? 3 : 1, req.auth!.userId]
        );
        await client.query(
          `UPDATE public.gig_assignment
           SET gig_assignment_status_id = $2, completed_at = CASE WHEN $3::boolean THEN now() ELSE completed_at END,
               updated_at = now(), updated_by = $4
           WHERE id = $1`,
          [assignId, nextAssignStatus, isAccept, req.auth!.userId]
        );
        await client.query(
          `INSERT INTO public.gig_assignment_status_history (
             gig_assignment_id, from_gig_assignment_status_id, to_gig_assignment_status_id, transition_reason, transitioned_at, created_by
           ) VALUES ($1, $2, $3, $4, now(), $5)`,
          [assignId, a.gig_assignment_status_id, nextAssignStatus, parsed.data.note || parsed.data.decision, req.auth!.userId]
        );
        return { workerUserId: a.worker_user_id, gigTitle: a.gig_title, isAccept };
      }
    );

    await withRlsTransaction(
      { dbRole: 'talentra_app', userId: req.auth!.userId, roleCode: 'ADMIN' },
      async (client) => {
        await client.query(
          `INSERT INTO public.notification (
             recipient_user_account_id, notification_category_id, template_key, template_params,
             priority_code, source_module_code, source_entity_type, source_entity_id,
             idempotency_key, is_read, created_by, updated_by
           ) VALUES ($1, 1, $2, jsonb_build_object('gigTitle', $3::text),
                     'HIGH', 'GIG', 'GIG_ASSIGNMENT', $4, $5, false, $6, $6)`,
          [notify.workerUserId, notify.isAccept ? 'GIG_COMPLETED' : 'GIG_REVISION_REQUESTED', notify.gigTitle, assignId, crypto.randomUUID(), req.auth!.userId]
        );
      }
    );
    res.json({ ok: true, decision: parsed.data.decision });
  } catch (err) {
    next(err);
  }
});

// 10. Admin / Super Admin Gig Marketplace Overview
gigRouter.get('/admin/gigs/overview', requireAuth, requireRole('SYSTEM_ADMIN', 'ADMIN', 'SUPPORT', 'AUDITOR', 'ANALYST'), async (req, res, next) => {
  try {
    const [core, totalWallets] = await Promise.all([
      withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const stats = await client.query(`
            SELECT
              (SELECT count(*)::int FROM public.gig_request WHERE deleted_at IS NULL) AS total_gigs,
              (SELECT count(*)::int FROM public.gig_worker_profile WHERE deleted_at IS NULL) AS total_workers,
              (SELECT count(*)::int FROM public.gig_application) AS total_proposals,
              (SELECT count(*)::int FROM public.gig_assignment) AS total_assignments
          `);
          return stats.rows[0];
        }
      ),
      withRlsTransaction(
        { dbRole: 'talentra_app', userId: req.auth!.userId, roleCode: 'ADMIN' },
        async (client) => {
          const w = await client.query(`SELECT count(*)::int AS cnt FROM public.wallet`);
          return w.rows[0]?.cnt ?? 0;
        }
      ),
    ]);
    res.json({ data: { ...core, total_wallets: totalWallets } });
  } catch (err) {
    next(err);
  }
});
