import { Router } from 'express';
import { z } from 'zod';
import { withRlsTransaction } from '../config/db.js';
import { requireAuth, requireRole } from '../middleware/authMiddleware.js';

export const workspaceRouter = Router();

function parsePaging(query: Record<string, unknown>, defaultLimit = 20) {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(50, Math.max(1, Number(query.limit) || defaultLimit));
  const offset = (page - 1) * limit;
  return { page, limit, offset };
}

function pageMeta(page: number, limit: number, totalCount: number) {
  const totalPages = Math.max(1, Math.ceil(totalCount / limit));
  return {
    page,
    limit,
    totalCount,
    totalPages,
    hasPrev: page > 1,
    hasMore: page < totalPages,
  };
}

// ============================================================================
// 1. ADMIN OPERATIONS — Support Tickets
// ============================================================================
workspaceRouter.get(
  '/admin/operations/tickets',
  requireAuth,
  requireRole('SYSTEM_ADMIN', 'SUPPORT', 'AUDITOR', 'ANALYST'),
  async (req, res, next) => {
    try {
      const { page, limit, offset } = parsePaging(req.query);
      const data = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const [rowsRes, countRes] = await Promise.all([
            client.query(
              `SELECT id, ticket_reference, subject, description, account_id, organisation_id,
                      support_ticket_category_id, support_ticket_priority_id, support_ticket_status_id,
                      resolved_at, closed_at, created_at
               FROM public.support_ticket
               ORDER BY id DESC
               LIMIT $1 OFFSET $2`,
              [limit, offset]
            ),
            client.query(`SELECT count(*)::int AS cnt FROM public.support_ticket`),
          ]);
          const totalCount = countRes.rows[0]?.cnt ?? 0;
          return { rows: rowsRes.rows, ...pageMeta(page, limit, totalCount) };
        }
      );
      res.json(data);
    } catch (err) {
      next(err);
    }
  }
);

// ============================================================================
// 2. CANDIDATE WORKSPACE — Profile, Skills, Learning, Analytics
// ============================================================================
workspaceRouter.get(
  '/candidate/profile',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const data = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const pRes = await client.query(
            `SELECT id, full_name, headline, professional_summary, total_experience_yrs, is_open_to_work, updated_at
             FROM public.candidate_profile
             WHERE user_account_id = $1 AND deleted_at IS NULL
             LIMIT 1`,
            [userId]
          );
          const profile = pRes.rows[0] || null;
          if (!profile) return { profile: null, education: [], resumes: [] };

          const [eduRes, resumeRes] = await Promise.all([
            client.query(
              `SELECT id, institution_name, field_of_study, start_date, end_date, is_current, grade_value
               FROM public.candidate_education
               WHERE candidate_profile_id = $1 AND deleted_at IS NULL
               ORDER BY start_date DESC NULLS LAST
               LIMIT 20`,
              [profile.id]
            ),
            client.query(
              `SELECT id, title, is_primary, created_at
               FROM public.candidate_resume
               WHERE candidate_profile_id = $1 AND deleted_at IS NULL
               ORDER BY is_primary DESC, id DESC
               LIMIT 10`,
              [profile.id]
            ),
          ]);
          return { profile, education: eduRes.rows, resumes: resumeRes.rows };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

const profilePatchSchema = z.object({
  headline: z.string().max(250).optional(),
  professionalSummary: z.string().max(4000).optional(),
  totalExperienceYrs: z.number().min(0).max(70).optional(),
  isOpenToWork: z.boolean().optional(),
});

workspaceRouter.patch(
  '/candidate/profile',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const parsed = profilePatchSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid profile fields.' });
        return;
      }
      const userId = req.auth!.userId;
      const b = parsed.data;
      const data = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const upd = await client.query(
            `UPDATE public.candidate_profile
             SET headline = COALESCE($2, headline),
                 professional_summary = COALESCE($3, professional_summary),
                 total_experience_yrs = COALESCE($4, total_experience_yrs),
                 is_open_to_work = COALESCE($5, is_open_to_work),
                 updated_at = now(),
                 updated_by = $1
             WHERE user_account_id = $1 AND deleted_at IS NULL
             RETURNING id, full_name, headline, professional_summary, total_experience_yrs, is_open_to_work, updated_at`,
            [userId, b.headline ?? null, b.professionalSummary ?? null, b.totalExperienceYrs ?? null, b.isOpenToWork ?? null]
          );
          return upd.rows[0] || null;
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

workspaceRouter.get(
  '/candidate/skills',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const data = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const pRes = await client.query(
            `SELECT id FROM public.candidate_profile WHERE user_account_id = $1 AND deleted_at IS NULL LIMIT 1`,
            [userId]
          );
          const profileId = pRes.rows[0]?.id;
          if (!profileId) return { skills: [], assessments: [] };

          const [skillsRes, assRes] = await Promise.all([
            client.query(
              `SELECT cs.id, s.name AS skill_name, cs.years_experience, cs.last_used_year, cs.proficiency_level_id
               FROM public.candidate_skill cs
               JOIN public.skill s ON s.id = cs.skill_id
               WHERE cs.candidate_profile_id = $1 AND cs.deleted_at IS NULL
               ORDER BY cs.years_experience DESC NULLS LAST
               LIMIT 50`,
              [profileId]
            ),
            client.query(
              `SELECT ca.id, a.title AS assessment_title, a.duration_minutes, ca.attempt_number,
                      ca.status_code, ca.started_at, ca.completed_at
               FROM public.candidate_assessment ca
               JOIN public.assessment a ON a.id = ca.assessment_id
               WHERE ca.candidate_profile_id = $1
               ORDER BY ca.started_at DESC NULLS LAST
               LIMIT 25`,
              [profileId]
            ),
          ]);
          return { skills: skillsRes.rows, assessments: assRes.rows };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

workspaceRouter.get(
  '/candidate/learning',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const data = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const pRes = await client.query(
            `SELECT id FROM public.candidate_profile WHERE user_account_id = $1 AND deleted_at IS NULL LIMIT 1`,
            [userId]
          );
          const profileId = pRes.rows[0]?.id;
          if (!profileId) return { enrolments: [] };

          const enRes = await client.query(
            `SELECT ce.id, c.title AS course_title, c.provider_name, c.duration_hours,
                    ce.progress_percentage, ce.enrolment_status_id, ce.enrolled_at, ce.completed_at
             FROM public.course_enrolment ce
             JOIN public.course c ON c.id = ce.course_id
             WHERE ce.candidate_profile_id = $1
             ORDER BY ce.enrolled_at DESC NULLS LAST
             LIMIT 30`,
            [profileId]
          );
          return { enrolments: enRes.rows };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

workspaceRouter.get(
  '/candidate/analytics',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const data = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const pRes = await client.query(
            `SELECT id FROM public.candidate_profile WHERE user_account_id = $1 AND deleted_at IS NULL LIMIT 1`,
            [userId]
          );
          const profileId = pRes.rows[0]?.id;
          if (!profileId) return { byStatus: [], monthly: [] };

          const [statusRes, monthlyRes] = await Promise.all([
            client.query(
              `SELECT ast.name AS status_name, count(*)::int AS count
               FROM public.job_application ja
               JOIN public.application_status ast ON ast.id = ja.application_status_id
               WHERE ja.candidate_profile_id = $1 AND ja.deleted_at IS NULL
               GROUP BY ast.id, ast.name
               ORDER BY ast.id`,
              [profileId]
            ),
            client.query(
              `SELECT to_char(date_trunc('month', ja.applied_at), 'YYYY-MM') AS period,
                      count(*)::int AS applications
               FROM public.job_application ja
               WHERE ja.candidate_profile_id = $1 AND ja.deleted_at IS NULL AND ja.applied_at IS NOT NULL
               GROUP BY date_trunc('month', ja.applied_at)
               ORDER BY date_trunc('month', ja.applied_at)`,
              [profileId]
            ),
          ]);
          return { byStatus: statusRes.rows, monthly: monthlyRes.rows };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// ============================================================================
// 3. ORGANISATION WORKSPACE — Employees & Settings (Licences / Invoices)
// ============================================================================
workspaceRouter.get(
  '/organisation/employees',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const accountId = req.auth!.accountId;
      const { page, limit, offset } = parsePaging(req.query);
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const roleFilter = typeof req.query.role === 'string' && req.query.role ? req.query.role.toUpperCase() : null;

      // Scoped strictly to req.auth.accountId (never exposes users from other organisations)
      const data = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          const [rowsRes, countRes] = await Promise.all([
            client.query(
              `SELECT ur.id, ua.id AS user_id, ua.display_name, ua.login_email,
                      ast.code AS account_status, ar.code AS role_code,
                      ur.account_id, ur.organisation_id,
                      COALESCE(o.display_name, o.organisation_name) AS organisation_name,
                      ur.valid_from, ur.revoked_at
               FROM public.user_role ur
               JOIN public.user_account ua ON ua.id = ur.user_account_id AND ua.deleted_at IS NULL
               JOIN public.account_status ast ON ast.id = ua.account_status_id
               JOIN public.access_role ar ON ar.id = ur.access_role_id
               LEFT JOIN public.organisation o ON o.id = ur.organisation_id
               WHERE ur.revoked_at IS NULL
                 AND (ur.account_id = $1 OR o.account_id = $1)
                 AND ($2::text IS NULL OR ar.code = $2)
                 AND ($3 = '' OR ua.login_email ILIKE '%' || $3 || '%' OR COALESCE(ua.display_name, '') ILIKE '%' || $3 || '%')
               ORDER BY ur.id DESC
               LIMIT $4 OFFSET $5`,
              [accountId, roleFilter, search, limit, offset]
            ),
            client.query(
              `SELECT count(*)::int AS cnt
               FROM public.user_role ur
               JOIN public.user_account ua ON ua.id = ur.user_account_id AND ua.deleted_at IS NULL
               JOIN public.access_role ar ON ar.id = ur.access_role_id
               LEFT JOIN public.organisation o ON o.id = ur.organisation_id
               WHERE ur.revoked_at IS NULL
                 AND (ur.account_id = $1 OR o.account_id = $1)
                 AND ($2::text IS NULL OR ar.code = $2)
                 AND ($3 = '' OR ua.login_email ILIKE '%' || $3 || '%' OR COALESCE(ua.display_name, '') ILIKE '%' || $3 || '%')`,
              [accountId, roleFilter, search]
            ),
          ]);
          const totalCount = countRes.rows[0]?.cnt ?? 0;
          return { rows: rowsRes.rows, ...pageMeta(page, limit, totalCount) };
        }
      );
      res.json(data);
    } catch (err) {
      next(err);
    }
  }
);

workspaceRouter.delete(
  '/organisation/employees/:roleId',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const roleId = Number(req.params.roleId);
      if (!Number.isFinite(roleId) || roleId <= 0) {
        res.status(400).json({ error: 'VALIDATION_ERROR', message: 'Invalid role assignment ID.' });
        return;
      }
      const accountId = req.auth!.accountId;
      await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const own = await client.query(
            `SELECT ur.id, ur.user_account_id, ar.code AS role_code
             FROM public.user_role ur
             JOIN public.access_role ar ON ar.id = ur.access_role_id
             LEFT JOIN public.organisation o ON o.id = ur.organisation_id
             WHERE ur.id = $1 AND ur.revoked_at IS NULL
               AND (ur.account_id = $2 OR o.account_id = $2) LIMIT 1`,
            [roleId, accountId]
          );
          if (!own.rows[0]) {
            res.status(404).json({ error: 'NOT_FOUND', message: 'Role assignment not found in your organisation.' });
            return;
          }
          if (Number(own.rows[0].user_account_id) === req.auth!.userId && own.rows[0].role_code === 'ACCOUNT_ADMIN') {
            res.status(400).json({ error: 'SELF_REVOKE_BLOCKED', message: 'You cannot revoke your own Account Admin role.' });
            return;
          }
          await client.query(
            `UPDATE public.user_role SET revoked_at = now(), updated_at = now(), updated_by = $2 WHERE id = $1`,
            [roleId, req.auth!.userId]
          );
          await client.query(
            `SELECT public.fn_write_audit_log('REVOKE', 'SUCCESS', 'USER', $1, 'ACCOUNT', $2, NULL, jsonb_build_object('revoked_role', $3::text), NULL, NULL)`,
            [own.rows[0].user_account_id, accountId, own.rows[0].role_code]
          );
        }
      );
      if (!res.headersSent) res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

workspaceRouter.get(
  '/organisation/settings',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const accountId = req.auth!.accountId;
      const data = await withRlsTransaction(
        { dbRole: 'talentra_app', userId: req.auth!.userId, accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          const [licRes, invRes, planRes] = await Promise.all([
            client.query(
              `SELECT id, licence_code, max_seats, max_devices_per_user, licence_status_id, valid_from, valid_to
               FROM public.licence
               WHERE account_id = $1
               ORDER BY id DESC
               LIMIT 10`,
              [accountId]
            ),
            client.query(
              `SELECT id, invoice_number, invoice_type_code, total_amount, issued_at, due_at, paid_at
               FROM public.invoice
               WHERE account_id = $1
               ORDER BY id DESC
               LIMIT 15`,
              [accountId]
            ),
            client.query(
              `SELECT id, plan_code AS code, plan_name AS name, billing_cycle_code AS billing_interval, price_amount, is_active
               FROM public.subscription_plan
               WHERE is_active = true
               ORDER BY id
               LIMIT 10`
            ),
          ]);
          return { licences: licRes.rows, invoices: invRes.rows, plans: planRes.rows };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// ============================================================================
// 4. RECRUITER WORKSPACE — Assigned Candidates & Personal Analytics
// ============================================================================
workspaceRouter.get(
  '/recruiter/candidates',
  requireAuth,
  requireRole('RECRUITER', 'HIRING_MANAGER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const { page, limit, offset } = parsePaging(req.query);
      const data = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId, accountId: req.auth!.accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          const [rowsRes, countRes] = await Promise.all([
            client.query(
              `SELECT DISTINCT cp.id, cp.full_name, cp.headline, cp.total_experience_yrs, cp.is_open_to_work,
                      ja.id AS application_id, ja.job_requirement_id, jr.title AS job_title, ast.name AS status_name
               FROM public.job_recruiter_assignment jra
               JOIN public.job_application ja ON ja.job_requirement_id = jra.job_requirement_id AND ja.deleted_at IS NULL
               JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
               JOIN public.organisation_recruiter orec
                 ON orec.organisation_id = jr.organisation_id
                AND orec.recruiter_user_account_id = jra.recruiter_user_id
                AND orec.revoked_at IS NULL AND orec.valid_from <= now() AND (orec.valid_to IS NULL OR orec.valid_to > now())
               JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id AND cp.deleted_at IS NULL
               JOIN public.application_status ast ON ast.id = ja.application_status_id
               WHERE jra.recruiter_user_id = $1 AND jra.effective_from <= now() AND (jra.effective_to IS NULL OR jra.effective_to > now())
                 AND NOT public.fn_is_blocked_by_user(cp.user_account_id, $1, jr.organisation_id)
               ORDER BY cp.id DESC
               LIMIT $2 OFFSET $3`,
              [userId, limit, offset]
            ),
            client.query(
              `SELECT count(DISTINCT cp.id)::int AS cnt
               FROM public.job_recruiter_assignment jra
               JOIN public.job_application ja ON ja.job_requirement_id = jra.job_requirement_id AND ja.deleted_at IS NULL
               JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
               JOIN public.organisation_recruiter orec
                 ON orec.organisation_id = jr.organisation_id
                AND orec.recruiter_user_account_id = jra.recruiter_user_id
                AND orec.revoked_at IS NULL AND orec.valid_from <= now() AND (orec.valid_to IS NULL OR orec.valid_to > now())
               JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id AND cp.deleted_at IS NULL
               WHERE jra.recruiter_user_id = $1 AND jra.effective_from <= now() AND (jra.effective_to IS NULL OR jra.effective_to > now())
                 AND NOT public.fn_is_blocked_by_user(cp.user_account_id, $1, jr.organisation_id)`,
              [userId]
            ),
          ]);
          const totalCount = countRes.rows[0]?.cnt ?? 0;
          return { rows: rowsRes.rows, ...pageMeta(page, limit, totalCount) };
        }
      );
      res.json(data);
    } catch (err) {
      next(err);
    }
  }
);

workspaceRouter.get(
  '/recruiter/analytics',
  requireAuth,
  requireRole('RECRUITER', 'HIRING_MANAGER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const data = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId, accountId: req.auth!.accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          const [pipelineRes, byJobRes] = await Promise.all([
            client.query(
              `SELECT ast.name AS status_name, count(*)::int AS count
               FROM public.job_recruiter_assignment jra
               JOIN public.job_application ja ON ja.job_requirement_id = jra.job_requirement_id AND ja.deleted_at IS NULL
               JOIN public.application_status ast ON ast.id = ja.application_status_id
               WHERE jra.recruiter_user_id = $1 AND (jra.effective_to IS NULL OR jra.effective_to > now())
               GROUP BY ast.id, ast.name
               ORDER BY ast.id`,
              [userId]
            ),
            client.query(
              `SELECT jr.id, jr.title AS job_title, count(ja.id)::int AS applications
               FROM public.job_recruiter_assignment jra
               JOIN public.job_requirement jr ON jr.id = jra.job_requirement_id AND jr.deleted_at IS NULL
               LEFT JOIN public.job_application ja ON ja.job_requirement_id = jr.id AND ja.deleted_at IS NULL
               WHERE jra.recruiter_user_id = $1 AND (jra.effective_to IS NULL OR jra.effective_to > now())
               GROUP BY jr.id, jr.title
               ORDER BY applications DESC
               LIMIT 10`,
              [userId]
            ),
          ]);
          return { pipeline: pipelineRes.rows, byJob: byJobRes.rows };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// ============================================================================
// 5. CONSULTANT WORKSPACE — Profile, Clients, Candidates, Placements, Analytics
// ============================================================================
workspaceRouter.get(
  '/consultant/profile',
  requireAuth,
  requireRole('CONSULTANT', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const data = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, accountId: req.auth!.accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          const uRes = await client.query(
            `SELECT id, display_name, account_status_id, last_login_at, created_at
             FROM public.user_account
             WHERE id = $1 AND deleted_at IS NULL`,
            [userId]
          );
          const oRes = await client.query(
            `SELECT id, organisation_name, display_name, verification_status_id
             FROM public.organisation
             WHERE account_id = $1 AND deleted_at IS NULL
             LIMIT 10`,
            [req.auth!.accountId]
          );
          return { user: uRes.rows[0] || null, organisations: oRes.rows };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

workspaceRouter.get(
  '/consultant/clients',
  requireAuth,
  requireRole('CONSULTANT', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const data = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, accountId: req.auth!.accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          const resQ = await client.query(
            `SELECT o.id, o.organisation_name, o.display_name, count(DISTINCT sr.id)::int AS sourcing_requests
             FROM public.consultant_request cr
             JOIN public.sourcing_request sr ON sr.id = cr.sourcing_request_id AND sr.deleted_at IS NULL
             JOIN public.organisation o ON o.id = sr.organisation_id AND o.deleted_at IS NULL
             WHERE cr.consultant_user_account_id = $1 AND cr.deleted_at IS NULL
             GROUP BY o.id, o.organisation_name, o.display_name
             ORDER BY sourcing_requests DESC`,
            [userId]
          );
          return { rows: resQ.rows };
        }
      );
      res.json(data);
    } catch (err) {
      next(err);
    }
  }
);

workspaceRouter.get(
  '/consultant/candidates',
  requireAuth,
  requireRole('CONSULTANT', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const { page, limit, offset } = parsePaging(req.query);
      const data = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, accountId: req.auth!.accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          const [rowsRes, countRes] = await Promise.all([
            client.query(
              `SELECT DISTINCT cp.id, cp.full_name, cp.headline, cp.total_experience_yrs, sr.title AS sourcing_title
               FROM public.consultant_request cr
               JOIN public.sourcing_request sr ON sr.id = cr.sourcing_request_id AND sr.deleted_at IS NULL
               JOIN public.job_application ja ON ja.job_requirement_id = sr.job_requirement_id AND ja.deleted_at IS NULL
               JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id AND cp.deleted_at IS NULL
               WHERE cr.consultant_user_account_id = $1 AND cr.deleted_at IS NULL
               ORDER BY cp.id DESC
               LIMIT $2 OFFSET $3`,
              [userId, limit, offset]
            ),
            client.query(
              `SELECT count(DISTINCT cp.id)::int AS cnt
               FROM public.consultant_request cr
               JOIN public.sourcing_request sr ON sr.id = cr.sourcing_request_id AND sr.deleted_at IS NULL
               JOIN public.job_application ja ON ja.job_requirement_id = sr.job_requirement_id AND ja.deleted_at IS NULL
               JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id AND cp.deleted_at IS NULL
               WHERE cr.consultant_user_account_id = $1 AND cr.deleted_at IS NULL`,
              [userId]
            ),
          ]);
          const totalCount = countRes.rows[0]?.cnt ?? 0;
          return { rows: rowsRes.rows, ...pageMeta(page, limit, totalCount) };
        }
      );
      res.json(data);
    } catch (err) {
      next(err);
    }
  }
);

workspaceRouter.get(
  '/consultant/placements',
  requireAuth,
  requireRole('CONSULTANT', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const data = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, accountId: req.auth!.accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          const resQ = await client.query(
            `SELECT ao.id, cp.full_name AS candidate_name, sr.title AS requirement_title,
                    ao.offered_salary, ao.offer_date, ao.proposed_join_date, ao.is_active
             FROM public.consultant_request cr
             JOIN public.sourcing_request sr ON sr.id = cr.sourcing_request_id AND sr.deleted_at IS NULL
             JOIN public.job_application ja ON ja.job_requirement_id = sr.job_requirement_id AND ja.deleted_at IS NULL
             JOIN public.application_offer ao ON ao.job_application_id = ja.id AND ao.deleted_at IS NULL
             JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id AND cp.deleted_at IS NULL
             WHERE cr.consultant_user_account_id = $1 AND cr.deleted_at IS NULL
             ORDER BY ao.offer_date DESC NULLS LAST
             LIMIT 30`,
            [userId]
          );
          return { rows: resQ.rows };
        }
      );
      res.json(data);
    } catch (err) {
      next(err);
    }
  }
);

workspaceRouter.get(
  '/consultant/analytics',
  requireAuth,
  requireRole('CONSULTANT', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const data = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, accountId: req.auth!.accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          const [statusRes, monthlyRes] = await Promise.all([
            client.query(
              `SELECT crs.code AS status_code, count(*)::int AS count
               FROM public.consultant_request cr
               JOIN public.consultant_request_status crs ON crs.id = cr.consultant_request_status_id
               WHERE cr.consultant_user_account_id = $1 AND cr.deleted_at IS NULL
               GROUP BY crs.id, crs.code
               ORDER BY crs.id`,
              [userId]
            ),
            client.query(
              `SELECT to_char(date_trunc('month', cr.offered_at), 'YYYY-MM') AS period,
                      count(*)::int AS requests
               FROM public.consultant_request cr
               WHERE cr.consultant_user_account_id = $1 AND cr.deleted_at IS NULL AND cr.offered_at IS NOT NULL
               GROUP BY date_trunc('month', cr.offered_at)
               ORDER BY date_trunc('month', cr.offered_at)`,
              [userId]
            ),
          ]);
          return { byStatus: statusRes.rows, monthly: monthlyRes.rows };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);
