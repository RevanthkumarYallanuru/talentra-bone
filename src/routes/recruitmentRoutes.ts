import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { withRlsTransaction } from '../config/db.js';
import { requireAuth, requirePermission, requireRole } from '../middleware/authMiddleware.js';
import { ApiError } from '../types/auth.js';

export const recruitmentRouter = Router();

const statusUpdateSchema = z.object({
  statusCode: z.enum(['APPLIED', 'SHORTLISTED', 'INTERVIEWED', 'OFFERED', 'HIRED', 'REJECTED', 'WITHDRAWN']),
  remarks: z.string().max(500).optional(),
});

const consultantDecisionSchema = z.object({
  decisionCode: z.enum(['ACCEPTED', 'DECLINED']),
  note: z.string().max(500).optional(),
});

// 1. Role-scoped Jobs listing (paginated, search)
recruitmentRouter.get('/jobs', requireAuth, requirePermission('JOB_READ'), async (req, res, next) => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const limit = Math.min(Math.max(Number(req.query.limit || 25), 1), 50);
    const page = Math.max(Number(req.query.page || 1), 1);
    const offset = (page - 1) * limit;
    const role = req.auth!.roleCode;
    const isAdmin = ['SYSTEM_ADMIN', 'SUPPORT', 'AUDITOR', 'ANALYST'].includes(role);

    const { rows, totalCount } = await withRlsTransaction(
      {
        dbRole: 'talentra_admin',
        userId: req.auth!.userId,
        accountId: req.auth!.accountId,
        organisationId: req.auth!.organisationId,
        roleCode: role,
      },
      async (client) => {
        // Recruiter: requires BOTH active organisation_recruiter membership AND active effective-dated job_recruiter_assignment
        if (role === 'RECRUITER') {
          const [r, cnt] = await Promise.all([
            client.query(
              `SELECT jr.id, jr.reference_code, jr.title, o.organisation_name, js.code AS job_status,
                      jr.min_salary, jr.max_salary, jr.published_at, jr.is_open_to_consultants
               FROM public.job_recruiter_assignment jra
               JOIN public.job_requirement jr ON jr.id = jra.job_requirement_id
               JOIN public.organisation o ON o.id = jr.organisation_id
               JOIN public.organisation_recruiter orec
                 ON orec.organisation_id = jr.organisation_id
                AND orec.recruiter_user_account_id = jra.recruiter_user_id
                AND orec.revoked_at IS NULL
                AND orec.valid_from <= now()
                AND (orec.valid_to IS NULL OR orec.valid_to > now())
               JOIN public.job_status js ON js.id = jr.job_status_id
               WHERE jra.recruiter_user_id = $1
                 AND ($5::bigint IS NULL OR jr.organisation_id = $5)
                 AND jra.effective_from <= now()
                 AND (jra.effective_to IS NULL OR jra.effective_to > now())
                 AND jr.deleted_at IS NULL
                 AND ($2 = '' OR jr.title ILIKE '%' || $2 || '%')
               ORDER BY jr.published_at DESC NULLS LAST, jr.id DESC
               LIMIT $3 OFFSET $4`,
              [req.auth!.userId, search, limit, offset, req.auth!.organisationId]
            ),
            client.query(
              `SELECT count(*)::bigint AS total
               FROM public.job_recruiter_assignment jra
               JOIN public.job_requirement jr ON jr.id = jra.job_requirement_id
               JOIN public.organisation_recruiter orec
                 ON orec.organisation_id = jr.organisation_id
                AND orec.recruiter_user_account_id = jra.recruiter_user_id
                AND orec.revoked_at IS NULL
                AND orec.valid_from <= now()
                AND (orec.valid_to IS NULL OR orec.valid_to > now())
               WHERE jra.recruiter_user_id = $1
                 AND ($3::bigint IS NULL OR jr.organisation_id = $3)
                 AND jra.effective_from <= now()
                 AND (jra.effective_to IS NULL OR jra.effective_to > now())
                 AND jr.deleted_at IS NULL
                 AND ($2 = '' OR jr.title ILIKE '%' || $2 || '%')`,
              [req.auth!.userId, search, req.auth!.organisationId]
            ),
          ]);
          return { rows: r.rows, totalCount: Number(cnt.rows[0].total) };
        }

        // Employer (HIRING_MANAGER): strictly scoped to own organisation_id
        if (role === 'HIRING_MANAGER') {
          if (!req.auth!.organisationId) {
            throw new ApiError(403, 'ORG_SCOPE_REQUIRED', 'Active organisation_id is required for Employer job access.');
          }
          const [r, cnt] = await Promise.all([
            client.query(
              `SELECT jr.id, jr.reference_code, jr.title, o.organisation_name, js.code AS job_status,
                      jr.min_salary, jr.max_salary, jr.published_at, jr.is_open_to_consultants
               FROM public.job_requirement jr
               JOIN public.organisation o ON o.id = jr.organisation_id
               JOIN public.job_status js ON js.id = jr.job_status_id
               WHERE jr.organisation_id = $1 AND jr.deleted_at IS NULL
                 AND ($2 = '' OR jr.title ILIKE '%' || $2 || '%')
               ORDER BY jr.id DESC
               LIMIT $3 OFFSET $4`,
              [req.auth!.organisationId, search, limit, offset]
            ),
            client.query(
              `SELECT count(*)::bigint AS total
               FROM public.job_requirement jr
               WHERE jr.organisation_id = $1 AND jr.deleted_at IS NULL
                 AND ($2 = '' OR jr.title ILIKE '%' || $2 || '%')`,
              [req.auth!.organisationId, search]
            ),
          ]);
          return { rows: r.rows, totalCount: Number(cnt.rows[0].total) };
        }

        // Account Admin: read-only account-level job overview across child organisations in account_id
        if (role === 'ACCOUNT_ADMIN') {
          const [r, cnt] = await Promise.all([
            client.query(
              `SELECT jr.id, jr.reference_code, jr.title, o.organisation_name, js.code AS job_status,
                      jr.min_salary, jr.max_salary, jr.published_at, jr.is_open_to_consultants
               FROM public.job_requirement jr
               JOIN public.organisation o ON o.id = jr.organisation_id
               JOIN public.job_status js ON js.id = jr.job_status_id
               WHERE o.account_id = $1 AND o.deleted_at IS NULL AND jr.deleted_at IS NULL
                 AND ($2 = '' OR jr.title ILIKE '%' || $2 || '%')
               ORDER BY jr.id DESC
               LIMIT $3 OFFSET $4`,
              [req.auth!.accountId, search, limit, offset]
            ),
            client.query(
              `SELECT count(*)::bigint AS total
               FROM public.job_requirement jr
               JOIN public.organisation o ON o.id = jr.organisation_id
               WHERE o.account_id = $1 AND o.deleted_at IS NULL AND jr.deleted_at IS NULL
                 AND ($2 = '' OR jr.title ILIKE '%' || $2 || '%')`,
              [req.auth!.accountId, search]
            ),
          ]);
          return { rows: r.rows, totalCount: Number(cnt.rows[0].total) };
        }

        const [r, cnt] = await Promise.all([
          client.query(
            `SELECT jr.id, jr.reference_code, jr.title, o.organisation_name, js.code AS job_status,
                    jr.min_salary, jr.max_salary, jr.published_at, jr.is_open_to_consultants
             FROM public.job_requirement jr
             JOIN public.organisation o ON o.id = jr.organisation_id
             JOIN public.job_status js ON js.id = jr.job_status_id
             WHERE jr.deleted_at IS NULL
               AND ($1 = '' OR jr.title ILIKE '%' || $1 || '%')
             ORDER BY jr.published_at DESC NULLS LAST, jr.id DESC
             LIMIT $2 OFFSET $3`,
            [search, limit, offset]
          ),
          client.query(
            `SELECT count(*)::bigint AS total
             FROM public.job_requirement jr
             WHERE jr.deleted_at IS NULL
               AND ($1 = '' OR jr.title ILIKE '%' || $1 || '%')`,
            [search]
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
});

// 2. Role-scoped Applications list with search, filters & pagination
recruitmentRouter.get('/applications', requireAuth, requirePermission('APP_READ'), async (req, res, next) => {
  try {
    const limit = Math.min(Math.max(Number(req.query.limit || 25), 1), 50);
    const page = Math.max(Number(req.query.page || 1), 1);
    const offset = (page - 1) * limit;
    const cursorId = req.query.cursorId ? Number(req.query.cursorId) : null;
    const statusFilter = typeof req.query.status === 'string' && req.query.status ? req.query.status.toUpperCase() : null;
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const jobIdFilter = req.query.jobId && Number.isFinite(Number(req.query.jobId)) ? Number(req.query.jobId) : null;
    const recruiterIdFilter = req.query.recruiterId && Number.isFinite(Number(req.query.recruiterId)) ? Number(req.query.recruiterId) : null;
    const dateFrom = typeof req.query.dateFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.dateFrom) ? req.query.dateFrom : null;
    const dateTo = typeof req.query.dateTo === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.dateTo) ? req.query.dateTo : null;
    const viewMode = typeof req.query.view === 'string' ? req.query.view : '';
    const role = req.auth!.roleCode;
    const allRoleCodes = req.auth!.roles?.length ? req.auth!.roles.map((r) => r.roleCode) : [role];
    const isCandidateView = viewMode === 'candidate' || role === 'CANDIDATE' || role === 'GIG_WORKER';
    const isGlobalAdmin = !isCandidateView && ['SYSTEM_ADMIN', 'SUPPORT', 'AUDITOR', 'ANALYST'].includes(role);
    const isEmployerScope = !isCandidateView && !isGlobalAdmin && role === 'HIRING_MANAGER';
    const isRecruiterScope = !isCandidateView && !isGlobalAdmin && role === 'RECRUITER';

    if (!isCandidateView && role === 'ACCOUNT_ADMIN') {
      throw new ApiError(
        403,
        'ACCOUNT_PIPELINE_RESTRICTED',
        'Access to an account does not automatically grant access to organisation candidate hiring pipelines. Switch to an organisation-scoped Employer or Recruiter role.'
      );
    }

    if (isEmployerScope && req.auth!.organisationType === 'PUBLIC_SECTOR') {
      throw new ApiError(
        403,
        'TPO_AGGREGATE_ONLY',
        'Placement Officers (TPO) have aggregate placement tracking only and cannot access individual candidate applications.'
      );
    }

    const { rows, totalCount } = await withRlsTransaction(
      {
        dbRole: isCandidateView ? 'talentra_app' : 'talentra_admin',
        userId: req.auth!.userId,
        accountId: req.auth!.accountId,
        organisationId: req.auth!.organisationId,
        roleCode: isCandidateView ? 'CANDIDATE' : role,
      },
      async (client) => {
        if (isCandidateView && (allRoleCodes.includes('CANDIDATE') || allRoleCodes.includes('GIG_WORKER'))) {
          const [r, cnt] = await Promise.all([
            client.query(
              `SELECT ja.id, ja.job_requirement_id, jr.reference_code AS job_reference, jr.title AS job_title,
                      COALESCE(o.display_name, o.organisation_name) AS organisation_name,
                      cp.full_name AS candidate_name,
                      ast.code AS status_code, ast.name AS status_name,
                      ja.applied_at, ja.updated_at
               FROM public.job_application ja
               JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
               JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
               JOIN public.organisation o ON o.id = jr.organisation_id
               JOIN public.application_status ast ON ast.id = ja.application_status_id
               WHERE cp.user_account_id = $1 AND ja.deleted_at IS NULL
                 AND ($2::bigint IS NULL OR ja.id < $2)
                 AND ($3::text IS NULL OR ast.code = $3)
                 AND ($4 = '' OR jr.title ILIKE '%' || $4 || '%' OR COALESCE(o.display_name, o.organisation_name) ILIKE '%' || $4 || '%')
               ORDER BY ja.id DESC
               LIMIT $5`,
              [req.auth!.userId, cursorId, statusFilter, search, limit]
            ),
            client.query(
              `SELECT count(*)::bigint AS total
               FROM public.job_application ja
               JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
               JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
               JOIN public.organisation o ON o.id = jr.organisation_id
               JOIN public.application_status ast ON ast.id = ja.application_status_id
               WHERE cp.user_account_id = $1 AND ja.deleted_at IS NULL
                 AND ($2::text IS NULL OR ast.code = $2)
                 AND ($3 = '' OR jr.title ILIKE '%' || $3 || '%' OR COALESCE(o.display_name, o.organisation_name) ILIKE '%' || $3 || '%')`,
              [req.auth!.userId, statusFilter, search]
            ),
          ]);
          return { rows: r.rows, totalCount: Number(cnt.rows[0].total) };
        }

        if (isRecruiterScope) {
          const [r, cnt] = await Promise.all([
            client.query(
              `SELECT ja.id, ja.job_requirement_id, jr.reference_code AS job_reference, jr.title AS job_title,
                      COALESCE(o.display_name, o.organisation_name) AS organisation_name,
                      cp.full_name AS candidate_name, cua.login_email AS candidate_email,
                      ast.code AS status_code, ast.name AS status_name,
                      rua.display_name AS assigned_recruiter,
                      ja.applied_at, ja.updated_at
               FROM public.job_recruiter_assignment jra
               JOIN public.job_application ja ON ja.job_requirement_id = jra.job_requirement_id
               JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
               LEFT JOIN public.user_account cua ON cua.id = cp.user_account_id
               LEFT JOIN public.user_account rua ON rua.id = jra.recruiter_user_id
               JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
               JOIN public.organisation o ON o.id = jr.organisation_id
               JOIN public.organisation_recruiter orec
                 ON orec.organisation_id = jr.organisation_id
                AND orec.recruiter_user_account_id = jra.recruiter_user_id
                AND orec.revoked_at IS NULL AND orec.valid_from <= now() AND (orec.valid_to IS NULL OR orec.valid_to > now())
               JOIN public.application_status ast ON ast.id = ja.application_status_id
               WHERE jra.recruiter_user_id = $1
                 AND ($10::bigint IS NULL OR jr.organisation_id = $10)
                 AND jra.effective_from <= now() AND (jra.effective_to IS NULL OR jra.effective_to > now())
                 AND ja.deleted_at IS NULL
                 AND NOT public.fn_is_blocked_by_user(cp.user_account_id, $1, jr.organisation_id)
                 AND ($2::bigint IS NULL OR ja.id < $2)
                 AND ($3::text IS NULL OR ast.code = $3)
                 AND ($4::bigint IS NULL OR jr.id = $4)
                 AND ($5 = '' OR cp.full_name ILIKE '%' || $5 || '%' OR COALESCE(cua.login_email, '') ILIKE '%' || $5 || '%' OR jr.title ILIKE '%' || $5 || '%')
                 AND ($6::date IS NULL OR ja.applied_at::date >= $6::date)
                 AND ($7::date IS NULL OR ja.applied_at::date <= $7::date)
               ORDER BY ja.id DESC
               LIMIT $8 OFFSET $9`,
              [req.auth!.userId, cursorId, statusFilter, jobIdFilter, search, dateFrom, dateTo, limit, cursorId ? 0 : offset, req.auth!.organisationId]
            ),
            client.query(
              `SELECT count(*)::bigint AS total
               FROM public.job_recruiter_assignment jra
               JOIN public.job_application ja ON ja.job_requirement_id = jra.job_requirement_id
               JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
               LEFT JOIN public.user_account cua ON cua.id = cp.user_account_id
               JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
               JOIN public.organisation_recruiter orec
                 ON orec.organisation_id = jr.organisation_id
                AND orec.recruiter_user_account_id = jra.recruiter_user_id
                AND orec.revoked_at IS NULL AND orec.valid_from <= now() AND (orec.valid_to IS NULL OR orec.valid_to > now())
               JOIN public.application_status ast ON ast.id = ja.application_status_id
               WHERE jra.recruiter_user_id = $1
                 AND ($7::bigint IS NULL OR jr.organisation_id = $7)
                 AND jra.effective_from <= now() AND (jra.effective_to IS NULL OR jra.effective_to > now())
                 AND ja.deleted_at IS NULL
                 AND NOT public.fn_is_blocked_by_user(cp.user_account_id, $1, jr.organisation_id)
                 AND ($2::text IS NULL OR ast.code = $2)
                 AND ($3::bigint IS NULL OR jr.id = $3)
                 AND ($4 = '' OR cp.full_name ILIKE '%' || $4 || '%' OR COALESCE(cua.login_email, '') ILIKE '%' || $4 || '%' OR jr.title ILIKE '%' || $4 || '%')
                 AND ($5::date IS NULL OR ja.applied_at::date >= $5::date)
                 AND ($6::date IS NULL OR ja.applied_at::date <= $6::date)`,
              [req.auth!.userId, statusFilter, jobIdFilter, search, dateFrom, dateTo, req.auth!.organisationId]
            ),
          ]);
          return { rows: r.rows, totalCount: Number(cnt.rows[0].total) };
        }

        if (isEmployerScope) {
          if (!req.auth!.organisationId) {
            throw new ApiError(403, 'ORG_SCOPE_REQUIRED', 'Employer pipeline access requires an active organisation_id.');
          }
          const [r, cnt] = await Promise.all([
            client.query(
              `SELECT ja.id, ja.job_requirement_id, jr.reference_code AS job_reference, jr.title AS job_title,
                      COALESCE(o.display_name, o.organisation_name) AS organisation_name,
                      cp.full_name AS candidate_name, cua.login_email AS candidate_email,
                      ast.code AS status_code, ast.name AS status_name,
                      (SELECT COALESCE(rua.display_name, rua.login_email)
                       FROM public.job_recruiter_assignment jra
                       JOIN public.user_account rua ON rua.id = jra.recruiter_user_id
                       WHERE jra.job_requirement_id = jr.id AND (jra.effective_to IS NULL OR jra.effective_to > now())
                       ORDER BY jra.is_primary DESC, jra.id DESC LIMIT 1) AS assigned_recruiter,
                      ja.applied_at, ja.updated_at
               FROM public.job_application ja
               JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
               LEFT JOIN public.user_account cua ON cua.id = cp.user_account_id
               JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
               JOIN public.organisation o ON o.id = jr.organisation_id
               JOIN public.application_status ast ON ast.id = ja.application_status_id
               WHERE jr.organisation_id = $1 AND ja.deleted_at IS NULL
                 AND NOT public.fn_is_blocked_by_user(cp.user_account_id, $11, $1)
                 AND ($2::bigint IS NULL OR ja.id < $2)
                 AND ($3::text IS NULL OR ast.code = $3)
                 AND ($4::bigint IS NULL OR jr.id = $4)
                 AND ($5::bigint IS NULL OR EXISTS (
                   SELECT 1 FROM public.job_recruiter_assignment jra
                   WHERE jra.job_requirement_id = jr.id AND jra.recruiter_user_id = $5
                     AND (jra.effective_to IS NULL OR jra.effective_to > now())
                 ))
                 AND ($6 = '' OR cp.full_name ILIKE '%' || $6 || '%' OR COALESCE(cua.login_email, '') ILIKE '%' || $6 || '%' OR jr.title ILIKE '%' || $6 || '%')
                 AND ($7::date IS NULL OR ja.applied_at::date >= $7::date)
                 AND ($8::date IS NULL OR ja.applied_at::date <= $8::date)
               ORDER BY ja.id DESC
               LIMIT $9 OFFSET $10`,
              [req.auth!.organisationId, cursorId, statusFilter, jobIdFilter, recruiterIdFilter, search, dateFrom, dateTo, limit, cursorId ? 0 : offset, req.auth!.userId]
            ),
            client.query(
              `SELECT count(*)::bigint AS total
               FROM public.job_application ja
               JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
               LEFT JOIN public.user_account cua ON cua.id = cp.user_account_id
               JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
               JOIN public.organisation o ON o.id = jr.organisation_id
               JOIN public.application_status ast ON ast.id = ja.application_status_id
               WHERE jr.organisation_id = $1 AND ja.deleted_at IS NULL
                 AND NOT public.fn_is_blocked_by_user(cp.user_account_id, $8, $1)
                 AND ($2::text IS NULL OR ast.code = $2)
                 AND ($3::bigint IS NULL OR jr.id = $3)
                 AND ($4::bigint IS NULL OR EXISTS (
                   SELECT 1 FROM public.job_recruiter_assignment jra
                   WHERE jra.job_requirement_id = jr.id AND jra.recruiter_user_id = $4
                     AND (jra.effective_to IS NULL OR jra.effective_to > now())
                 ))
                 AND ($5 = '' OR cp.full_name ILIKE '%' || $5 || '%' OR COALESCE(cua.login_email, '') ILIKE '%' || $5 || '%' OR jr.title ILIKE '%' || $5 || '%')
                 AND ($6::date IS NULL OR ja.applied_at::date >= $6::date)
                 AND ($7::date IS NULL OR ja.applied_at::date <= $7::date)`,
              [req.auth!.organisationId, statusFilter, jobIdFilter, recruiterIdFilter, search, dateFrom, dateTo, req.auth!.userId]
            ),
          ]);
          return { rows: r.rows, totalCount: Number(cnt.rows[0].total) };
        }

        const [r, cnt] = await Promise.all([
          client.query(
            `SELECT ja.id, ja.job_requirement_id, jr.reference_code AS job_reference, jr.title AS job_title,
                    COALESCE(o.display_name, o.organisation_name) AS organisation_name,
                    cp.full_name AS candidate_name,
                    ast.code AS status_code, ast.name AS status_name,
                    ja.applied_at, ja.updated_at
             FROM public.job_application ja
             JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
             JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
             JOIN public.organisation o ON o.id = jr.organisation_id
             JOIN public.application_status ast ON ast.id = ja.application_status_id
             WHERE ja.deleted_at IS NULL
               AND ($1::bigint IS NULL OR ja.id < $1)
               AND ($2::text IS NULL OR ast.code = $2)
             ORDER BY ja.id DESC
             LIMIT $3`,
            [cursorId, statusFilter, limit]
          ),
          client.query(
            `SELECT count(*)::bigint AS total
             FROM public.job_application ja
             JOIN public.application_status ast ON ast.id = ja.application_status_id
             WHERE ja.deleted_at IS NULL
               AND ($1::text IS NULL OR ast.code = $1)`,
            [statusFilter]
          ),
        ]);
        return { rows: r.rows, totalCount: Number(cnt.rows[0].total) };
      }
    );

    const nextCursorId = rows.length === limit ? Number(rows[rows.length - 1].id) : null;
    const totalPages = Math.max(1, Math.ceil(totalCount / limit));
    res.json({
      data: rows,
      pagination: { page, limit, totalCount, totalPages, nextCursorId, hasPrev: page > 1, hasMore: page < totalPages },
    });
  } catch (err) {
    next(err);
  }
});

// 3. Transition application stage — Employer owns OFFERED/HIRED decisions; Recruiter manages operational screening
recruitmentRouter.patch(
  '/applications/:id/status',
  requireAuth,
  requireRole('HIRING_MANAGER', 'RECRUITER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const appId = Number(req.params.id);
      if (!Number.isInteger(appId) || appId <= 0) {
        throw new ApiError(400, 'INVALID_ID', 'Invalid application ID.');
      }
      const parsed = statusUpdateSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid status payload');
      }

      const activeRole = req.auth!.roleCode;
      const isAdmin = activeRole === 'SYSTEM_ADMIN';
      const isEmployer = activeRole === 'HIRING_MANAGER';

      if (activeRole === 'RECRUITER' && (parsed.data.statusCode === 'OFFERED' || parsed.data.statusCode === 'HIRED')) {
        throw new ApiError(
          403,
          'EMPLOYER_DECISION_REQUIRED',
          'Offer and hire decisions belong to the Employer for this organisation.'
        );
      }

      const result = await withRlsTransaction(
        {
          dbRole: 'talentra_admin',
          userId: req.auth!.userId,
          organisationId: req.auth!.organisationId,
          roleCode: activeRole,
        },
        async (client) => {
          const cur = await client.query(
            `SELECT ja.id, ja.application_status_id, cur_st.code AS current_status_code,
                    cp.user_account_id AS candidate_user_id,
                    jr.title AS job_title, jr.organisation_id, jr.id AS job_requirement_id,
                    os.code AS org_status, vs.code AS ver_status
             FROM public.job_application ja
             JOIN public.application_status cur_st ON cur_st.id = ja.application_status_id
             JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
             JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
             JOIN public.organisation o ON o.id = jr.organisation_id
             JOIN public.organisation_status os ON os.id = o.organisation_status_id
             JOIN public.verification_status vs ON vs.id = o.verification_status_id
             WHERE ja.id = $1 AND ja.deleted_at IS NULL LIMIT 1`,
            [appId]
          );
          if (!cur.rowCount) {
            throw new ApiError(404, 'NOT_FOUND', 'Application not found in your authorized scope.');
          }
          const currentCode = String(cur.rows[0].current_status_code);
          if (currentCode === parsed.data.statusCode) {
            throw new ApiError(400, 'INVALID_TRANSITION', `Application is already in ${currentCode} status.`);
          }
          if (currentCode === 'WITHDRAWN' || currentCode === 'HIRED') {
            throw new ApiError(400, 'INVALID_TRANSITION', `Cannot transition application out of terminal status ${currentCode}.`);
          }
          if (!isAdmin) {
            if (isEmployer) {
              if (Number(cur.rows[0].organisation_id) !== Number(req.auth!.organisationId)) {
                throw new ApiError(403, 'FORBIDDEN', 'Application belongs to a different organisation.');
              }
              if (
                (parsed.data.statusCode === 'OFFERED' || parsed.data.statusCode === 'HIRED') &&
                (cur.rows[0].org_status !== 'ACTIVE' || cur.rows[0].ver_status !== 'VERIFIED')
              ) {
                throw new ApiError(403, 'ORG_UNVERIFIED', 'Admin verification approval is required before making offer or hire decisions.');
              }
            } else {
              const assigned = await client.query(
                `SELECT 1
                 FROM public.job_recruiter_assignment jra
                 JOIN public.organisation_recruiter orec
                   ON orec.organisation_id = $3
                  AND orec.recruiter_user_account_id = jra.recruiter_user_id
                  AND orec.revoked_at IS NULL AND orec.valid_from <= now() AND (orec.valid_to IS NULL OR orec.valid_to > now())
                 WHERE jra.job_requirement_id = $1 AND jra.recruiter_user_id = $2
                   AND jra.effective_from <= now() AND (jra.effective_to IS NULL OR jra.effective_to > now())
                 LIMIT 1`,
                [cur.rows[0].job_requirement_id, req.auth!.userId, cur.rows[0].organisation_id]
              );
              if (!assigned.rowCount) {
                throw new ApiError(403, 'FORBIDDEN', 'Active recruiter-to-organisation membership and job assignment are both required.');
              }
            }
          }
          const newStatus = await client.query(
            'SELECT id, code, name FROM public.application_status WHERE code = $1 LIMIT 1',
            [parsed.data.statusCode]
          );
          const prevStatusId = cur.rows[0].application_status_id;
          const nextStatusId = newStatus.rows[0].id;

          await client.query(
            'UPDATE public.job_application SET application_status_id = $1, updated_at = now(), updated_by = $2 WHERE id = $3',
            [nextStatusId, req.auth!.userId, appId]
          );
          await client.query(
            `INSERT INTO public.application_status_history (
              job_application_id, previous_status_id, new_status_id, remarks, changed_at, created_at, created_by
            ) VALUES ($1, $2, $3, $4, now(), now(), $5)`,
            [appId, prevStatusId, nextStatusId, parsed.data.remarks || null, req.auth!.userId]
          );
          await client.query(
            `INSERT INTO public.notification (
              recipient_user_account_id, notification_category_id, template_key, template_params,
              priority_code, source_module_code, source_entity_type, source_entity_id,
              idempotency_key, is_read, created_by, updated_by
            ) VALUES ($1, 1, 'APPLICATION_STATUS_UPDATED', jsonb_build_object('jobTitle', $2::text, 'status', $3::text, 'statusName', $4::text),
                      'HIGH', 'JOBS', 'JOB_APPLICATION', $5, $6, false, $7, $7)`,
            [
              cur.rows[0].candidate_user_id,
              cur.rows[0].job_title,
              parsed.data.statusCode,
              newStatus.rows[0].name,
              appId,
              crypto.randomUUID(),
              req.auth!.userId,
            ]
          );
          await client.query(
            `SELECT public.fn_write_audit_log('UPDATE', 'SUCCESS', 'APPLICATION', $1, NULL, NULL, NULL, jsonb_build_object('status', $2::text), NULL, NULL)`,
            [appId, parsed.data.statusCode]
          );
          return { applicationId: appId, statusCode: parsed.data.statusCode };
        }
      );

      res.json({ data: result });
    } catch (err) {
      next(err);
    }
  }
);

// 4. Role-scoped Interviews list (strictly scoped by Candidate, Employer org, or active Recruiter assignment)
recruitmentRouter.get('/interviews', requireAuth, async (req, res, next) => {
  try {
    const role = req.auth!.roleCode;
    if (role === 'ACCOUNT_ADMIN') {
      throw new ApiError(403, 'ACCOUNT_PIPELINE_RESTRICTED', 'Account Admin does not have direct organisation interview access.');
    }
    const isAdmin = ['SYSTEM_ADMIN', 'SUPPORT', 'AUDITOR', 'ANALYST'].includes(role);
    const data = await withRlsTransaction(
      {
        dbRole: 'talentra_admin',
        userId: req.auth!.userId,
        organisationId: req.auth!.organisationId,
        roleCode: role,
      },
      async (client) => {
        if (role === 'CANDIDATE' || role === 'GIG_WORKER') {
          const r = await client.query(
            `SELECT ai.id, ai.job_application_id, jr.title AS job_title, cp.full_name AS candidate_name,
                    ir.name AS round_name, im.name AS mode_name, ist.name AS status_name,
                    ai.scheduled_at, ai.duration_minutes, ai.source_timezone
             FROM public.application_interview ai
             JOIN public.job_application ja ON ja.id = ai.job_application_id
             JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
             JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
             JOIN public.interview_round ir ON ir.id = ai.interview_round_id
             JOIN public.interview_mode im ON im.id = ai.interview_mode_id
             JOIN public.interview_status ist ON ist.id = ai.interview_status_id
             WHERE ai.deleted_at IS NULL AND cp.user_account_id = $1
             ORDER BY ai.scheduled_at DESC LIMIT 30`,
            [req.auth!.userId]
          );
          return r.rows;
        }
        if (role === 'HIRING_MANAGER') {
          const r = await client.query(
            `SELECT ai.id, ai.job_application_id, jr.title AS job_title, cp.full_name AS candidate_name,
                    ir.name AS round_name, im.name AS mode_name, ist.name AS status_name,
                    ai.scheduled_at, ai.duration_minutes, ai.source_timezone
             FROM public.application_interview ai
             JOIN public.job_application ja ON ja.id = ai.job_application_id
             JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
             JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
             JOIN public.interview_round ir ON ir.id = ai.interview_round_id
             JOIN public.interview_mode im ON im.id = ai.interview_mode_id
             JOIN public.interview_status ist ON ist.id = ai.interview_status_id
             WHERE ai.deleted_at IS NULL AND jr.organisation_id = $1
               AND NOT public.fn_is_blocked_by_user(cp.user_account_id, $2, $1)
             ORDER BY ai.scheduled_at DESC LIMIT 30`,
            [req.auth!.organisationId, req.auth!.userId]
          );
          return r.rows;
        }
        if (role === 'RECRUITER') {
          const r = await client.query(
            `SELECT ai.id, ai.job_application_id, jr.title AS job_title, cp.full_name AS candidate_name,
                    ir.name AS round_name, im.name AS mode_name, ist.name AS status_name,
                    ai.scheduled_at, ai.duration_minutes, ai.source_timezone
             FROM public.application_interview ai
             JOIN public.job_application ja ON ja.id = ai.job_application_id
             JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
             JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
             JOIN public.job_recruiter_assignment jra ON jra.job_requirement_id = jr.id
             JOIN public.organisation_recruiter orec
               ON orec.organisation_id = jr.organisation_id
              AND orec.recruiter_user_account_id = jra.recruiter_user_id
              AND orec.revoked_at IS NULL AND orec.valid_from <= now() AND (orec.valid_to IS NULL OR orec.valid_to > now())
             JOIN public.interview_round ir ON ir.id = ai.interview_round_id
             JOIN public.interview_mode im ON im.id = ai.interview_mode_id
             JOIN public.interview_status ist ON ist.id = ai.interview_status_id
             WHERE ai.deleted_at IS NULL
               AND jra.recruiter_user_id = $1
               AND jra.effective_from <= now() AND (jra.effective_to IS NULL OR jra.effective_to > now())
               AND NOT public.fn_is_blocked_by_user(cp.user_account_id, $1, jr.organisation_id)
             ORDER BY ai.scheduled_at DESC LIMIT 30`,
            [req.auth!.userId]
          );
          return r.rows;
        }
        if (!isAdmin) return [];
        const r = await client.query(
          `SELECT ai.id, ai.job_application_id, jr.title AS job_title, cp.full_name AS candidate_name,
                  ir.name AS round_name, im.name AS mode_name, ist.name AS status_name,
                  ai.scheduled_at, ai.duration_minutes, ai.source_timezone
           FROM public.application_interview ai
           JOIN public.job_application ja ON ja.id = ai.job_application_id
           JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
           JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
           JOIN public.interview_round ir ON ir.id = ai.interview_round_id
           JOIN public.interview_mode im ON im.id = ai.interview_mode_id
           JOIN public.interview_status ist ON ist.id = ai.interview_status_id
           WHERE ai.deleted_at IS NULL
           ORDER BY ai.scheduled_at DESC
           LIMIT 30`
        );
        return r.rows;
      }
    );
    res.json({ data });
  } catch (err) {
    next(err);
  }
});

// 5. Consultant requests scoped strictly to consultant_user_account_id
recruitmentRouter.get(
  '/consultant/requests',
  requireAuth,
  requireRole('CONSULTANT', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const data = await withRlsTransaction(
        {
          dbRole: req.auth!.roleCode === 'SYSTEM_ADMIN' ? 'talentra_admin' : 'talentra_app',
          userId: req.auth!.userId,
          accountId: req.auth!.accountId,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          const r = await client.query(
            `SELECT cr.id, sr.title AS sourcing_title, jr.title AS job_title,
                    o.organisation_name AS client_name, crs.code AS status_code,
                    cr.offered_at, cr.response_due_at
             FROM public.consultant_request cr
             JOIN public.sourcing_request sr ON sr.id = cr.sourcing_request_id
             JOIN public.job_requirement jr ON jr.id = sr.job_requirement_id
             JOIN public.organisation o ON o.id = sr.organisation_id
             JOIN public.consultant_request_status crs ON crs.id = cr.consultant_request_status_id
             WHERE cr.deleted_at IS NULL
               AND ($1 = 'SYSTEM_ADMIN' OR cr.consultant_user_account_id = $2)
             ORDER BY cr.offered_at DESC
             LIMIT 30`,
            [req.auth!.roleCode, req.auth!.userId]
          );
          return r.rows;
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// 6. Consultant decision using existing fn_record_consultant_decision
recruitmentRouter.post(
  '/consultant/requests/:id/decision',
  requireAuth,
  requireRole('CONSULTANT', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const reqId = Number(req.params.id);
      const parsed = consultantDecisionSchema.safeParse(req.body);
      if (!Number.isInteger(reqId) || !parsed.success) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Valid request ID and decisionCode are required.');
      }

      await withRlsTransaction(
        {
          dbRole: 'talentra_admin',
          userId: req.auth!.userId,
          accountId: req.auth!.accountId,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          const chk = await client.query(
            `SELECT cr.consultant_user_account_id, jr.is_open_to_consultants, js.code AS job_status
             FROM public.consultant_request cr
             JOIN public.sourcing_request sr ON sr.id = cr.sourcing_request_id AND sr.deleted_at IS NULL
             JOIN public.job_requirement jr ON jr.id = sr.job_requirement_id AND jr.deleted_at IS NULL
             JOIN public.job_status js ON js.id = jr.job_status_id
             WHERE cr.id = $1 AND cr.deleted_at IS NULL LIMIT 1`,
            [reqId]
          );
          if (!chk.rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Consultant invitation not found.');
          if (req.auth!.roleCode !== 'SYSTEM_ADMIN' && Number(chk.rows[0].consultant_user_account_id) !== req.auth!.userId) {
            throw new ApiError(403, 'FORBIDDEN', 'You cannot decide on another consultant’s invitation.');
          }
          if (chk.rows[0].job_status !== 'OPEN' || !chk.rows[0].is_open_to_consultants) {
            throw new ApiError(400, 'JOB_NOT_ELIGIBLE', 'Cannot record decision: job is closed or no longer open to consultants.');
          }
          await client.query(
            `SELECT public.fn_record_consultant_decision($1, $2, NULL, $3)`,
            [reqId, parsed.data.decisionCode, parsed.data.note || null]
          );
        }
      );
      res.json({ message: `Request ${parsed.data.decisionCode.toLowerCase()}.` });
    } catch (err) {
      next(err);
    }
  }
);
