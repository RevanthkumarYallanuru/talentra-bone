import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { withRlsTransaction } from '../config/db.js';
import { requireAuth, requirePermission, requireRole } from '../middleware/authMiddleware.js';
import { ApiError } from '../types/auth.js';

export const orgRouter = Router();

const onboardingSchema = z.object({
  organisationName: z.string().min(2).max(180),
  displayName: z.string().min(2).max(180).optional(),
  websiteUrl: z.string().url().max(255).optional().or(z.literal('')),
  description: z.string().max(1000).optional(),
  primaryContactEmail: z.string().email().optional().or(z.literal('')),
});

const verifySchema = z.object({
  status: z.enum(['VERIFIED', 'REJECTED']),
  decisionNote: z.string().max(500).optional(),
});

async function handleOnboarding(
  typeCode: 'EMPLOYER' | 'CONSULTANCY',
  roleCodeToAssign: 'ACCOUNT_ADMIN' | 'CONSULTANT',
  reqBody: unknown,
  userId: number,
  userEmail: string
) {
  const parsed = onboardingSchema.safeParse(reqBody);
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid onboarding data');
  }

  const d = parsed.data;
  const accountCode = `ACC-${typeCode.slice(0, 3)}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  return withRlsTransaction(
    { dbRole: 'talentra_admin', userId, roleCode: 'SYSTEM_ADMIN' },
    async (client) => {
      const lifeStatus = await client.query("SELECT id FROM public.account_lifecycle_status WHERE code = 'ACTIVE' LIMIT 1");
      const orgType = await client.query('SELECT id FROM public.organisation_type WHERE code = $1 LIMIT 1', [typeCode]);
      const orgStatus = await client.query("SELECT id FROM public.organisation_status WHERE code = 'ACTIVE' LIMIT 1");
      const verStatus = await client.query("SELECT id FROM public.verification_status WHERE code = 'PENDING' LIMIT 1");
      const roleRes = await client.query('SELECT id FROM public.access_role WHERE code = $1 LIMIT 1', [roleCodeToAssign]);

      const accRes = await client.query(
        `INSERT INTO public.account (
          account_name, account_code, account_lifecycle_status_id,
          primary_contact_email, created_by, updated_by
        ) VALUES ($1, $2, $3, $4, $5, $5)
        RETURNING id, account_code`,
        [
          d.organisationName.trim(),
          accountCode,
          lifeStatus.rows[0].id,
          (d.primaryContactEmail || userEmail).toLowerCase(),
          userId,
        ]
      );
      const accountId: number = accRes.rows[0].id;

      const orgRes = await client.query(
        `INSERT INTO public.organisation (
          account_id, organisation_type_id, organisation_status_id, verification_status_id,
          organisation_name, display_name, website_url, description,
          created_by, updated_by
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)
        RETURNING id, organisation_name, verification_status_id`,
        [
          accountId,
          orgType.rows[0].id,
          orgStatus.rows[0].id,
          verStatus.rows[0].id,
          d.organisationName.trim(),
          (d.displayName || d.organisationName).trim(),
          d.websiteUrl || null,
          d.description || null,
          userId,
        ]
      );
      const orgId: number = orgRes.rows[0].id;

      // Assign creator scoped ACCOUNT role (honors trg_user_role_validate_scope)
      await client.query(
        `INSERT INTO public.user_role (
          user_account_id, access_role_id, account_id, organisation_id,
          assigned_by_user_account_id, valid_from, created_by, updated_by
        ) VALUES ($1, $2, $3, NULL, $1, now(), $1, $1)`,
        [userId, roleRes.rows[0].id, accountId]
      );

      await client.query(
        `SELECT public.fn_write_audit_log('CREATE', 'SUCCESS', 'ORGANISATION', $1, 'ACCOUNT', $2, NULL, jsonb_build_object('type', $3::text, 'status', 'PENDING'), NULL, NULL)`,
        [orgId, accountId, typeCode]
      );

      return {
        accountId,
        accountCode: accRes.rows[0].account_code,
        organisationId: orgId,
        organisationName: orgRes.rows[0].organisation_name,
        type: typeCode,
        verificationStatus: 'PENDING',
      };
    }
  );
}

// Authenticated onboarding endpoints
orgRouter.post('/onboarding/organisation', requireAuth, async (req, res, next) => {
  try {
    const result = await handleOnboarding(
      'EMPLOYER',
      'ACCOUNT_ADMIN',
      req.body,
      req.auth!.userId,
      req.auth!.email
    );
    res.status(201).json({ data: result });
  } catch (err) {
    next(err);
  }
});

orgRouter.post('/onboarding/consultancy', requireAuth, async (req, res, next) => {
  try {
    const result = await handleOnboarding(
      'CONSULTANCY',
      'CONSULTANT',
      req.body,
      req.auth!.userId,
      req.auth!.email
    );
    res.status(201).json({ data: result });
  } catch (err) {
    next(err);
  }
});

// Super Admin / Admin listing of organisations & consultancies (paginated)
orgRouter.get(
  '/organisations',
  requireAuth,
  requirePermission('ORG_READ'),
  requireRole('SYSTEM_ADMIN', 'ADMIN', 'SUPPORT', 'AUDITOR', 'ANALYST'),
  async (req, res, next) => {
    try {
      const typeFilter = typeof req.query.type === 'string' && req.query.type ? req.query.type.toUpperCase() : null;
      const verFilter = typeof req.query.verification === 'string' && req.query.verification ? req.query.verification.toUpperCase() : null;
      const statusFilter = typeof req.query.status === 'string' && req.query.status ? req.query.status.toUpperCase() : null;
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const limit = Math.min(Math.max(Number(req.query.limit || 25), 1), 50);
      const page = Math.max(Number(req.query.page || 1), 1);
      const offset = (page - 1) * limit;

      const { rows, totalCount } = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const [r, cnt] = await Promise.all([
            client.query(
              `SELECT
                  o.id,
                  o.account_id,
                  o.organisation_name,
                  o.display_name,
                  ot.code AS organisation_type,
                  os.code AS organisation_status,
                  vs.code AS verification_status,
                  o.website_url,
                  o.created_at,
                  vrm.identifier_masked AS registration_masked,
                  ov.decision_note AS last_decision_note,
                  ov.decided_at AS last_decided_at
               FROM public.organisation o
               JOIN public.organisation_type ot ON ot.id = o.organisation_type_id
               JOIN public.organisation_status os ON os.id = o.organisation_status_id
               JOIN public.verification_status vs ON vs.id = o.verification_status_id
               LEFT JOIN LATERAL (
                 SELECT identifier_masked FROM public.v_organisation_registration_masked
                 WHERE organisation_id = o.id ORDER BY id DESC LIMIT 1
               ) vrm ON true
               LEFT JOIN LATERAL (
                 SELECT decision_note, decided_at FROM public.organisation_verification
                 WHERE organisation_id = o.id ORDER BY id DESC LIMIT 1
               ) ov ON true
               WHERE o.deleted_at IS NULL
                 AND ($1::text IS NULL OR ot.code = $1)
                 AND ($2::text IS NULL OR vs.code = $2)
                 AND ($3::text IS NULL OR os.code = $3)
                 AND ($4 = '' OR o.organisation_name ILIKE '%' || $4 || '%' OR COALESCE(o.display_name, '') ILIKE '%' || $4 || '%')
               ORDER BY (vs.code = 'PENDING') DESC, o.created_at DESC, o.id DESC
               LIMIT $5 OFFSET $6`,
              [typeFilter, verFilter, statusFilter, search, limit, offset]
            ),
            client.query(
              `SELECT count(*)::bigint AS total
               FROM public.organisation o
               JOIN public.organisation_type ot ON ot.id = o.organisation_type_id
               JOIN public.organisation_status os ON os.id = o.organisation_status_id
               JOIN public.verification_status vs ON vs.id = o.verification_status_id
               WHERE o.deleted_at IS NULL
                 AND ($1::text IS NULL OR ot.code = $1)
                 AND ($2::text IS NULL OR vs.code = $2)
                 AND ($3::text IS NULL OR os.code = $3)
                 AND ($4 = '' OR o.organisation_name ILIKE '%' || $4 || '%' OR COALESCE(o.display_name, '') ILIKE '%' || $4 || '%')`,
              [typeFilter, verFilter, statusFilter, search]
            ),
          ]);
          return { rows: r.rows, totalCount: Number(cnt.rows[0].total) };
        }
      );

      const totalPages = Math.max(1, Math.ceil(totalCount / limit));
      res.json({
        data: rows,
        pagination: { page, limit, totalCount, totalPages, hasPrev: page > 1, hasMore: page < totalPages },
      });
    } catch (err) {
      next(err);
    }
  }
);

// Super Admin verification approval / rejection (atomic update + valid audit log action)
orgRouter.post(
  '/organisations/:id/verify',
  requireAuth,
  requirePermission('ORG_VERIFY'),
  requireRole('SYSTEM_ADMIN', 'ADMIN'),
  async (req, res, next) => {
    try {
      const orgId = Number(req.params.id);
      if (!Number.isInteger(orgId) || orgId <= 0) {
        throw new ApiError(400, 'INVALID_ID', 'Invalid organisation ID.');
      }
      const parsed = verifySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid verification payload');
      }

      const result = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const vs = await client.query(`SELECT id FROM public.verification_status WHERE code = $1 LIMIT 1`, [parsed.data.status]);
          if (!vs.rows[0]) throw new ApiError(400, 'INVALID_STATUS', 'Unknown verification status.');

          const upd = await client.query(
            `UPDATE public.organisation
             SET verification_status_id = $1,
                 verified_at = CASE WHEN $2::text = 'VERIFIED' THEN now() ELSE verified_at END,
                 updated_at = now(),
                 updated_by = $3
             WHERE id = $4 AND deleted_at IS NULL
             RETURNING id, account_id, organisation_name`,
            [vs.rows[0].id, parsed.data.status, req.auth!.userId, orgId]
          );
          if (!upd.rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Organisation not found.');

          const decisionNote = parsed.data.decisionNote || 'Reviewed via Verification Queue';
          await client.query(
            `INSERT INTO public.organisation_verification (
               organisation_id, verification_status_id, verification_method_id,
               reviewed_by_user_account_id, submitted_at, decided_at, decision_note,
               created_by, updated_by
             ) VALUES ($1, $2, 1, $3, now(), now(), $4, $3, $3)`,
            [orgId, vs.rows[0].id, req.auth!.userId, decisionNote]
          );

          await client.query(
            `SELECT public.fn_write_audit_log('UPDATE', 'SUCCESS', 'ORGANISATION', $1, 'ACCOUNT', $2, NULL, jsonb_build_object('verification_status', $3::text, 'note', $4::text), NULL, NULL)`,
            [orgId, upd.rows[0].account_id, parsed.data.status, decisionNote]
          );
          return { organisationId: orgId, status: parsed.data.status };
        }
      );

      res.json({ data: result });
    } catch (err) {
      next(err);
    }
  }
);

// Super Admin organisation Suspend / Activate / Inactivate
const orgStatusSchema = z.object({ statusCode: z.enum(['ACTIVE', 'SUSPENDED', 'INACTIVE']) });

orgRouter.patch(
  '/organisations/:id/status',
  requireAuth,
  requireRole('SYSTEM_ADMIN', 'ADMIN'),
  requirePermission('ORG_VERIFY'),
  async (req, res, next) => {
    try {
      const orgId = Number(req.params.id);
      if (!Number.isInteger(orgId) || orgId <= 0) {
        throw new ApiError(400, 'INVALID_ID', 'Invalid organisation ID.');
      }
      const parsed = orgStatusSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid organisation status.');

      const result = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const st = await client.query(`SELECT id FROM public.organisation_status WHERE code = $1 LIMIT 1`, [parsed.data.statusCode]);
          const upd = await client.query(
            `UPDATE public.organisation
             SET organisation_status_id = $1, updated_at = now(), updated_by = $2
             WHERE id = $3 AND deleted_at IS NULL
             RETURNING id, account_id, organisation_name`,
            [st.rows[0].id, req.auth!.userId, orgId]
          );
          if (!upd.rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Organisation not found.');

          await client.query(
            `SELECT public.fn_write_audit_log('UPDATE', 'SUCCESS', 'ORGANISATION', $1, 'ACCOUNT', $2, NULL, jsonb_build_object('organisation_status', $3::text), NULL, NULL)`,
            [orgId, upd.rows[0].account_id, parsed.data.statusCode]
          );
          return { organisationId: orgId, status: parsed.data.statusCode };
        }
      );

      res.json({ data: result });
    } catch (err) {
      next(err);
    }
  }
);

// Super Admin: Single Organisation Detail & Statistics
orgRouter.get(
  '/admin/organisations/:id',
  requireAuth,
  requireRole('SYSTEM_ADMIN', 'ADMIN', 'SUPPORT', 'AUDITOR', 'ANALYST'),
  requirePermission('ORG_READ'),
  async (req, res, next) => {
    try {
      const orgId = Number(req.params.id);
      if (!Number.isInteger(orgId) || orgId <= 0) {
        throw new ApiError(400, 'INVALID_ID', 'Invalid organisation ID.');
      }

      const data = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const orgRes = await client.query(
            `SELECT o.id, o.account_id, o.organisation_name, o.display_name, o.website_url, o.description,
                    o.verified_at, o.created_at, o.updated_at,
                    ot.code AS organisation_type, os.code AS organisation_status, vs.code AS verification_status,
                    a.account_code, a.primary_contact_email
             FROM public.organisation o
             JOIN public.organisation_type ot ON ot.id = o.organisation_type_id
             JOIN public.organisation_status os ON os.id = o.organisation_status_id
             JOIN public.verification_status vs ON vs.id = o.verification_status_id
             JOIN public.account a ON a.id = o.account_id
             WHERE o.id = $1 AND o.deleted_at IS NULL LIMIT 1`,
            [orgId]
          );
          if (!orgRes.rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Organisation not found.');

          const [statsRes, jobsRes] = await Promise.all([
            client.query(
              `SELECT
                 (SELECT count(*)::int FROM public.job_requirement WHERE organisation_id = $1 AND deleted_at IS NULL) AS total_jobs,
                 (SELECT count(*)::int FROM public.job_requirement WHERE organisation_id = $1 AND deleted_at IS NULL AND job_status_id = 1) AS active_jobs,
                 (SELECT count(*)::int FROM public.organisation_recruiter WHERE organisation_id = $1 AND revoked_at IS NULL) AS active_recruiters,
                 (SELECT count(*)::int FROM public.job_application ja JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id WHERE jr.organisation_id = $1 AND ja.deleted_at IS NULL) AS total_applications`,
              [orgId]
            ),
            client.query(
              `SELECT id, title, reference_code, job_status_id, published_at, is_open_to_consultants
               FROM public.job_requirement
               WHERE organisation_id = $1 AND deleted_at IS NULL
               ORDER BY id DESC LIMIT 10`,
              [orgId]
            ),
          ]);
          return { organisation: orgRes.rows[0], stats: statsRes.rows[0], recentJobs: jobsRes.rows };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// Scoped Organisation Admin / Employer: own organisation profile
orgRouter.get(
  '/organisation/profile',
  requireAuth,
  requirePermission('ORG_READ'),
  async (req, res, next) => {
    try {
      const role = req.auth!.roleCode;
      const isGlobal = ['SYSTEM_ADMIN', 'ADMIN', 'SUPPORT', 'AUDITOR', 'ANALYST'].includes(role);
      const data = await withRlsTransaction(
        {
          dbRole: isGlobal ? 'talentra_admin' : 'talentra_admin',
          userId: req.auth!.userId,
          accountId: req.auth!.accountId,
          organisationId: req.auth!.organisationId,
          roleCode: role,
        },
        async (client) => {
          const orgRes = await client.query(
            `SELECT
                o.id, o.account_id, o.organisation_name, o.display_name,
                ot.code AS organisation_type, os.code AS organisation_status,
                vs.code AS verification_status, o.website_url, o.description, o.verified_at
             FROM public.organisation o
             JOIN public.organisation_type ot ON ot.id = o.organisation_type_id
             JOIN public.organisation_status os ON os.id = o.organisation_status_id
             JOIN public.verification_status vs ON vs.id = o.verification_status_id
             WHERE o.deleted_at IS NULL
               AND (
                 $1::boolean
                 OR ($2::bigint IS NOT NULL AND o.id = $2)
                 OR ($3::bigint IS NOT NULL AND o.account_id = $3)
               )
             ORDER BY o.id ASC
             LIMIT 10`,
            [isGlobal, req.auth!.organisationId, req.auth!.accountId]
          );
          return orgRes.rows;
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// Scoped Organisation Admin / Employer: list recruiters in own organisation with workload count
orgRouter.get(
  '/organisation/recruiters',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'EMPLOYER', 'HIRING_MANAGER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const role = req.auth!.roleCode;
      const isAdmin = role === 'SYSTEM_ADMIN';
      const isOrgScoped = role === 'EMPLOYER' || role === 'HIRING_MANAGER';
      const data = await withRlsTransaction(
        {
          dbRole: 'talentra_admin',
          userId: req.auth!.userId,
          accountId: req.auth!.accountId,
          organisationId: req.auth!.organisationId,
          roleCode: role,
        },
        async (client) => {
          const rows = await client.query(
            `SELECT
                or2.id,
                or2.organisation_id,
                COALESCE(o.display_name, o.organisation_name) AS organisation_name,
                or2.recruiter_user_account_id,
                ua.login_email,
                ua.display_name,
                or2.valid_from,
                or2.valid_to,
                or2.revoked_at,
                (SELECT count(*)::int FROM public.job_recruiter_assignment jra
                 JOIN public.job_requirement jr ON jr.id = jra.job_requirement_id
                 WHERE jra.recruiter_user_id = or2.recruiter_user_account_id
                   AND jr.organisation_id = or2.organisation_id
                   AND jr.deleted_at IS NULL
                   AND (jra.effective_to IS NULL OR jra.effective_to > now())) AS assigned_jobs_count
             FROM public.organisation_recruiter or2
             JOIN public.organisation o ON o.id = or2.organisation_id
             JOIN public.user_account ua ON ua.id = or2.recruiter_user_account_id
             WHERE ($1::boolean OR ($2::bigint IS NOT NULL AND or2.organisation_id = $2) OR ($2::bigint IS NULL AND o.account_id = $3))
               AND or2.revoked_at IS NULL
             ORDER BY or2.valid_from DESC
             LIMIT 100`,
            [isAdmin, isOrgScoped ? req.auth!.organisationId : null, req.auth!.accountId]
          );
          return rows.rows;
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// Scoped Organisation Admin: end recruiter membership using existing fn_end_recruiter + revoke org RECRUITER role
orgRouter.post(
  '/organisation/recruiters/:recruiterUserId/end',
  requireAuth,
  requirePermission('RECRUITER_MANAGE'),
  requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const recruiterUserId = Number(req.params.recruiterUserId);
      const organisationId = Number(req.body?.organisationId);
      if (!Number.isInteger(recruiterUserId) || !Number.isInteger(organisationId)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Valid recruiterUserId and organisationId are required.');
      }
      const isAdmin = req.auth!.roleCode === 'SYSTEM_ADMIN';

      await withRlsTransaction(
        {
          dbRole: 'talentra_admin',
          userId: req.auth!.userId,
          accountId: req.auth!.accountId,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          if (!isAdmin) {
            const own = await client.query(
              `SELECT id FROM public.organisation WHERE id = $1 AND account_id = $2 AND deleted_at IS NULL LIMIT 1`,
              [organisationId, req.auth!.accountId]
            );
            if (!own.rows[0]) {
              throw new ApiError(403, 'FORBIDDEN', 'You do not administer this organisation.');
            }
          }
          const mapping = await client.query(
            `SELECT id FROM public.organisation_recruiter
             WHERE recruiter_user_account_id = $1 AND organisation_id = $2
               AND revoked_at IS NULL AND (valid_to IS NULL OR valid_to > now())
             FOR UPDATE`,
            [recruiterUserId, organisationId]
          );
          if (!mapping.rows[0]) {
            throw new ApiError(404, 'NOT_FOUND', 'No active recruiter membership found for this organisation.');
          }
          await client.query(
            `UPDATE public.organisation_recruiter
             SET revoked_at = now(), updated_at = now(), updated_by = $2
             WHERE id = $1`,
            [mapping.rows[0].id, req.auth!.userId]
          );
          // End active job assignments in this organisation & revoke org-scoped RECRUITER role
          await client.query(
            `UPDATE public.job_recruiter_assignment jra
             SET effective_to = now(), updated_at = now(), updated_by = $3
             FROM public.job_requirement jr
             WHERE jra.job_requirement_id = jr.id
               AND jr.organisation_id = $2
               AND jra.recruiter_user_id = $1
               AND (jra.effective_to IS NULL OR jra.effective_to > now())`,
            [recruiterUserId, organisationId, req.auth!.userId]
          );
          await client.query(
            `UPDATE public.user_role
             SET revoked_at = now(), updated_at = now(), updated_by = $3
             WHERE user_account_id = $1 AND organisation_id = $2
               AND access_role_id = (SELECT id FROM public.access_role WHERE code = 'RECRUITER')
               AND revoked_at IS NULL`,
            [recruiterUserId, organisationId, req.auth!.userId]
          );
          await client.query(
            `SELECT public.fn_write_audit_log('REVOKE', 'SUCCESS', 'USER', $1, 'ORGANISATION', $2, NULL, jsonb_build_object('revoked_role', 'RECRUITER'::text), NULL, NULL)`,
            [recruiterUserId, organisationId]
          );
        }
      );
      res.json({ message: 'Recruiter membership ended.' });
    } catch (err) {
      next(err);
    }
  }
);
