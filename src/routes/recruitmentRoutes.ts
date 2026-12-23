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

// 1. Role-scoped Jobs listing (paginated, search, filters, sort, assigned recruiters)
const JOB_SORT_SQL: Record<string, string> = {
  newest: 'jr.published_at DESC NULLS LAST, jr.id DESC',
  oldest: 'jr.published_at ASC NULLS LAST, jr.id ASC',
  salary_desc: 'jr.max_salary DESC NULLS LAST, jr.min_salary DESC NULLS LAST, jr.id DESC',
  salary_asc: 'jr.min_salary ASC NULLS LAST, jr.max_salary ASC NULLS LAST, jr.id DESC',
  title_asc: 'lower(jr.title) ASC, jr.id DESC',
};

const ASSIGNED_RECRUITERS_SQL = `COALESCE(
  (SELECT json_agg(
     json_build_object(
       'id', rua.id,
       'name', COALESCE(rua.display_name, rua.login_email),
       'email', rua.login_email
     ) ORDER BY jra_s.is_primary DESC, jra_s.id DESC
   )
   FROM public.job_recruiter_assignment jra_s
   JOIN public.user_account rua ON rua.id = jra_s.recruiter_user_id
   WHERE jra_s.job_requirement_id = jr.id
     AND (jra_s.effective_to IS NULL OR jra_s.effective_to > now())),
  '[]'::json
) AS assigned_recruiters`;

recruitmentRouter.get('/jobs', requireAuth, requirePermission('JOB_READ'), async (req, res, next) => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const statusFilter = typeof req.query.status === 'string' && req.query.status ? req.query.status.toUpperCase() : null;
    const openToConsultants =
      req.query.openToConsultants === 'true'
        ? true
        : req.query.openToConsultants === 'false'
          ? false
          : null;
    const sortKey = typeof req.query.sort === 'string' && req.query.sort in JOB_SORT_SQL ? req.query.sort : 'newest';
    const orderSql = JOB_SORT_SQL[sortKey];
    const limit = Math.min(Math.max(Number(req.query.limit || 25), 1), 50);
    const page = Math.max(Number(req.query.page || 1), 1);
    const offset = (page - 1) * limit;
    const role = req.auth!.roleCode;
    const isGlobalReader = ['SYSTEM_ADMIN', 'ADMIN', 'SUPPORT', 'AUDITOR', 'ANALYST', 'CANDIDATE', 'GIG_WORKER', 'PLACEMENT_OFFICER'].includes(role);
    const isConsultant = role === 'CONSULTANT';
    const isEmployer = role === 'EMPLOYER' || role === 'HIRING_MANAGER';
    const isAccountAdmin = role === 'ACCOUNT_ADMIN';
    const isRecruiter = role === 'RECRUITER';

    const { rows, totalCount } = await withRlsTransaction(
      {
        dbRole: 'talentra_admin',
        userId: req.auth!.userId,
        accountId: req.auth!.accountId,
        organisationId: req.auth!.organisationId,
        roleCode: role,
      },
      async (client) => {
        if (isRecruiter) {
          const [r, cnt] = await Promise.all([
            client.query(
              `SELECT jr.id, jr.reference_code, jr.title, o.organisation_name, js.code AS job_status,
                      jr.min_salary, jr.max_salary, jr.is_open_to_consultants, jr.published_at,
                      ${ASSIGNED_RECRUITERS_SQL}
               FROM public.job_recruiter_assignment jra
               JOIN public.job_requirement jr ON jr.id = jra.job_requirement_id
               JOIN public.organisation o ON o.id = jr.organisation_id
               JOIN public.job_status js ON js.id = jr.job_status_id
               WHERE jra.recruiter_user_id = $1 AND (jra.effective_to IS NULL OR jra.effective_to > now()) AND jr.deleted_at IS NULL
                 AND ($2 = '' OR jr.title ILIKE '%' || $2 || '%' OR COALESCE(jr.reference_code, '') ILIKE '%' || $2 || '%' OR o.organisation_name ILIKE '%' || $2 || '%')
                 AND ($3::text IS NULL OR js.code = $3)
                 AND ($4::boolean IS NULL OR jr.is_open_to_consultants = $4)
               ORDER BY ${orderSql}
               LIMIT $5 OFFSET $6`,
              [req.auth!.userId, search, statusFilter, openToConsultants, limit, offset]
            ),
            client.query(
              `SELECT count(*)::bigint AS total
               FROM public.job_recruiter_assignment jra
               JOIN public.job_requirement jr ON jr.id = jra.job_requirement_id
               JOIN public.organisation o ON o.id = jr.organisation_id
               JOIN public.job_status js ON js.id = jr.job_status_id
               WHERE jra.recruiter_user_id = $1 AND (jra.effective_to IS NULL OR jra.effective_to > now()) AND jr.deleted_at IS NULL
                 AND ($2 = '' OR jr.title ILIKE '%' || $2 || '%' OR COALESCE(jr.reference_code, '') ILIKE '%' || $2 || '%' OR o.organisation_name ILIKE '%' || $2 || '%')
                 AND ($3::text IS NULL OR js.code = $3)
                 AND ($4::boolean IS NULL OR jr.is_open_to_consultants = $4)`,
              [req.auth!.userId, search, statusFilter, openToConsultants]
            ),
          ]);
          return { rows: r.rows, totalCount: Number(cnt.rows[0].total) };
        }

        if (isConsultant) {
          // Mandatory Rule 3: Consultants ONLY see jobs explicitly opened to external consultants
          const [r, cnt] = await Promise.all([
            client.query(
              `SELECT jr.id, jr.reference_code, jr.title, o.organisation_name, js.code AS job_status,
                      jr.min_salary, jr.max_salary, jr.is_open_to_consultants, jr.published_at,
                      ${ASSIGNED_RECRUITERS_SQL}
               FROM public.job_requirement jr
               JOIN public.organisation o ON o.id = jr.organisation_id
               JOIN public.job_status js ON js.id = jr.job_status_id
               WHERE jr.deleted_at IS NULL AND jr.is_open_to_consultants = true
                 AND ($1 = '' OR jr.title ILIKE '%' || $1 || '%' OR COALESCE(jr.reference_code, '') ILIKE '%' || $1 || '%' OR o.organisation_name ILIKE '%' || $1 || '%')
                 AND ($2::text IS NULL OR js.code = $2)
               ORDER BY ${orderSql}
               LIMIT $3 OFFSET $4`,
              [search, statusFilter, limit, offset]
            ),
            client.query(
              `SELECT count(*)::bigint AS total
               FROM public.job_requirement jr
               JOIN public.organisation o ON o.id = jr.organisation_id
               JOIN public.job_status js ON js.id = jr.job_status_id
               WHERE jr.deleted_at IS NULL AND jr.is_open_to_consultants = true
                 AND ($1 = '' OR jr.title ILIKE '%' || $1 || '%' OR COALESCE(jr.reference_code, '') ILIKE '%' || $1 || '%' OR o.organisation_name ILIKE '%' || $1 || '%')
                 AND ($2::text IS NULL OR js.code = $2)`,
              [search, statusFilter]
            ),
          ]);
          return { rows: r.rows, totalCount: Number(cnt.rows[0].total) };
        }

        if (isEmployer || isAccountAdmin) {
          const [r, cnt] = await Promise.all([
            client.query(
              `SELECT jr.id, jr.reference_code, jr.title, o.organisation_name, js.code AS job_status,
                      jr.min_salary, jr.max_salary, jr.is_open_to_consultants, jr.published_at,
                      ${ASSIGNED_RECRUITERS_SQL}
               FROM public.job_requirement jr
               JOIN public.organisation o ON o.id = jr.organisation_id
               JOIN public.job_status js ON js.id = jr.job_status_id
               WHERE jr.deleted_at IS NULL
                 AND (($1::bigint IS NOT NULL AND jr.organisation_id = $1) OR ($1::bigint IS NULL AND o.account_id = $2))
                 AND ($3 = '' OR jr.title ILIKE '%' || $3 || '%' OR COALESCE(jr.reference_code, '') ILIKE '%' || $3 || '%' OR o.organisation_name ILIKE '%' || $3 || '%')
                 AND ($4::text IS NULL OR js.code = $4)
                 AND ($5::boolean IS NULL OR jr.is_open_to_consultants = $5)
               ORDER BY ${orderSql}
               LIMIT $6 OFFSET $7`,
              [isEmployer ? req.auth!.organisationId : null, req.auth!.accountId, search, statusFilter, openToConsultants, limit, offset]
            ),
            client.query(
              `SELECT count(*)::bigint AS total
               FROM public.job_requirement jr
               JOIN public.organisation o ON o.id = jr.organisation_id
               JOIN public.job_status js ON js.id = jr.job_status_id
               WHERE jr.deleted_at IS NULL
                 AND (($1::bigint IS NOT NULL AND jr.organisation_id = $1) OR ($1::bigint IS NULL AND o.account_id = $2))
                 AND ($3 = '' OR jr.title ILIKE '%' || $3 || '%' OR COALESCE(jr.reference_code, '') ILIKE '%' || $3 || '%' OR o.organisation_name ILIKE '%' || $3 || '%')
                 AND ($4::text IS NULL OR js.code = $4)
                 AND ($5::boolean IS NULL OR jr.is_open_to_consultants = $5)`,
              [isEmployer ? req.auth!.organisationId : null, req.auth!.accountId, search, statusFilter, openToConsultants]
            ),
          ]);
          return { rows: r.rows, totalCount: Number(cnt.rows[0].total) };
        }

        if (!isGlobalReader) {
          throw new ApiError(403, 'FORBIDDEN', 'Not authorized to list jobs.');
        }

        const [r, cnt] = await Promise.all([
          client.query(
            `SELECT jr.id, jr.reference_code, jr.title, o.organisation_name, js.code AS job_status,
                    jr.min_salary, jr.max_salary, jr.is_open_to_consultants, jr.published_at,
                    ${ASSIGNED_RECRUITERS_SQL}
             FROM public.job_requirement jr
             JOIN public.organisation o ON o.id = jr.organisation_id
             JOIN public.job_status js ON js.id = jr.job_status_id
             WHERE jr.deleted_at IS NULL
               AND ($1 = '' OR jr.title ILIKE '%' || $1 || '%' OR COALESCE(jr.reference_code, '') ILIKE '%' || $1 || '%' OR o.organisation_name ILIKE '%' || $1 || '%')
               AND ($2::text IS NULL OR js.code = $2)
               AND ($3::boolean IS NULL OR jr.is_open_to_consultants = $3)
             ORDER BY ${orderSql}
             LIMIT $4 OFFSET $5`,
            [search, statusFilter, openToConsultants, limit, offset]
          ),
          client.query(
            `SELECT count(*)::bigint AS total
             FROM public.job_requirement jr
             JOIN public.organisation o ON o.id = jr.organisation_id
             JOIN public.job_status js ON js.id = jr.job_status_id
             WHERE jr.deleted_at IS NULL
               AND ($1 = '' OR jr.title ILIKE '%' || $1 || '%' OR COALESCE(jr.reference_code, '') ILIKE '%' || $1 || '%' OR o.organisation_name ILIKE '%' || $1 || '%')
               AND ($2::text IS NULL OR js.code = $2)
               AND ($3::boolean IS NULL OR jr.is_open_to_consultants = $3)`,
            [search, statusFilter, openToConsultants]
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
    const isCandidateView = viewMode === 'candidate' || (role === 'CANDIDATE' || role === 'GIG_WORKER');
    const isGlobalAdmin = !isCandidateView && ['SYSTEM_ADMIN', 'ADMIN', 'SUPPORT', 'AUDITOR', 'ANALYST'].includes(role);
    const isAccountAdmin = !isCandidateView && !isGlobalAdmin && (role === 'ACCOUNT_ADMIN' || role === 'PLACEMENT_OFFICER' || allRoleCodes.includes('ACCOUNT_ADMIN'));
    const isEmployerScope = !isCandidateView && !isGlobalAdmin && !isAccountAdmin && (role === 'EMPLOYER' || allRoleCodes.includes('EMPLOYER'));
    const isRecruiterScope = !isCandidateView && !isGlobalAdmin && !isAccountAdmin && !isEmployerScope && (allRoleCodes.includes('RECRUITER') || allRoleCodes.includes('HIRING_MANAGER'));

    const { rows, totalCount } = await withRlsTransaction(
      {
        // Candidate view enforces strict cp.user_account_id = $1; talentra_admin allows JOIN public.organisation
        dbRole: 'talentra_admin',
        userId: req.auth!.userId,
        accountId: req.auth!.accountId,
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
               JOIN public.application_status ast ON ast.id = ja.application_status_id
               WHERE jra.recruiter_user_id = $1 AND (jra.effective_to IS NULL OR jra.effective_to > now()) AND ja.deleted_at IS NULL
                 AND NOT EXISTS (
                   SELECT 1 FROM public.user_block ub
                   WHERE ub.blocker_user_account_id = cp.user_account_id AND ub.deleted_at IS NULL
                     AND (ub.blocked_user_account_id = $1 OR ub.blocked_organisation_id = jr.organisation_id)
                 )
                 AND ($2::bigint IS NULL OR ja.id < $2)
                 AND ($3::text IS NULL OR ast.code = $3)
                 AND ($4::bigint IS NULL OR jr.id = $4)
                 AND ($5 = '' OR cp.full_name ILIKE '%' || $5 || '%' OR COALESCE(cua.login_email, '') ILIKE '%' || $5 || '%' OR jr.title ILIKE '%' || $5 || '%')
                 AND ($6::date IS NULL OR ja.applied_at::date >= $6::date)
                 AND ($7::date IS NULL OR ja.applied_at::date <= $7::date)
               ORDER BY ja.id DESC
               LIMIT $8 OFFSET $9`,
              [req.auth!.userId, cursorId, statusFilter, jobIdFilter, search, dateFrom, dateTo, limit, cursorId ? 0 : offset]
            ),
            client.query(
              `SELECT count(*)::bigint AS total
               FROM public.job_recruiter_assignment jra
               JOIN public.job_application ja ON ja.job_requirement_id = jra.job_requirement_id
               JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
               LEFT JOIN public.user_account cua ON cua.id = cp.user_account_id
               JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
               JOIN public.application_status ast ON ast.id = ja.application_status_id
               WHERE jra.recruiter_user_id = $1 AND (jra.effective_to IS NULL OR jra.effective_to > now()) AND ja.deleted_at IS NULL
                 AND ($2::text IS NULL OR ast.code = $2)
                 AND ($3::bigint IS NULL OR jr.id = $3)
                 AND ($4 = '' OR cp.full_name ILIKE '%' || $4 || '%' OR COALESCE(cua.login_email, '') ILIKE '%' || $4 || '%' OR jr.title ILIKE '%' || $4 || '%')
                 AND ($5::date IS NULL OR ja.applied_at::date >= $5::date)
                 AND ($6::date IS NULL OR ja.applied_at::date <= $6::date)`,
              [req.auth!.userId, statusFilter, jobIdFilter, search, dateFrom, dateTo]
            ),
          ]);
          return { rows: r.rows, totalCount: Number(cnt.rows[0].total) };
        }

        if (isEmployerScope) {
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
                 AND NOT EXISTS (
                   SELECT 1 FROM public.user_block ub
                   WHERE ub.blocker_user_account_id = cp.user_account_id AND ub.deleted_at IS NULL
                     AND (ub.blocked_user_account_id = $2 OR ub.blocked_organisation_id = jr.organisation_id)
                 )
                 AND ($3::bigint IS NULL OR ja.id < $3)
                 AND ($4::text IS NULL OR ast.code = $4)
                 AND ($5 = '' OR cp.full_name ILIKE '%' || $5 || '%' OR COALESCE(cua.login_email, '') ILIKE '%' || $5 || '%' OR jr.title ILIKE '%' || $5 || '%')
                 AND ($6::date IS NULL OR ja.applied_at::date >= $6::date)
                 AND ($7::date IS NULL OR ja.applied_at::date <= $7::date)
               ORDER BY ja.id DESC
               LIMIT $8`,
              [req.auth!.organisationId, req.auth!.userId, cursorId, statusFilter, search, dateFrom, dateTo, limit]
            ),
            client.query(
              `SELECT count(*)::bigint AS total
               FROM public.job_application ja
               JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
               LEFT JOIN public.user_account cua ON cua.id = cp.user_account_id
               JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
               JOIN public.application_status ast ON ast.id = ja.application_status_id
               WHERE jr.organisation_id = $1 AND ja.deleted_at IS NULL
                 AND NOT EXISTS (
                   SELECT 1 FROM public.user_block ub
                   WHERE ub.blocker_user_account_id = cp.user_account_id AND ub.deleted_at IS NULL
                     AND (ub.blocked_user_account_id = $2 OR ub.blocked_organisation_id = jr.organisation_id)
                 )
                 AND ($3::text IS NULL OR ast.code = $3)
                 AND ($4 = '' OR cp.full_name ILIKE '%' || $4 || '%' OR COALESCE(cua.login_email, '') ILIKE '%' || $4 || '%' OR jr.title ILIKE '%' || $4 || '%')
                 AND ($5::date IS NULL OR ja.applied_at::date >= $5::date)
                 AND ($6::date IS NULL OR ja.applied_at::date <= $6::date)`,
              [req.auth!.organisationId, req.auth!.userId, statusFilter, search, dateFrom, dateTo]
            ),
          ]);
          return { rows: r.rows, totalCount: Number(cnt.rows[0].total) };
        }

        if (isAccountAdmin) {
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
               WHERE o.account_id = $1 AND ja.deleted_at IS NULL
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
              [req.auth!.accountId, cursorId, statusFilter, jobIdFilter, recruiterIdFilter, search, dateFrom, dateTo, limit, cursorId ? 0 : offset]
            ),
            client.query(
              `SELECT count(*)::bigint AS total
               FROM public.job_application ja
               JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
               LEFT JOIN public.user_account cua ON cua.id = cp.user_account_id
               JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
               JOIN public.organisation o ON o.id = jr.organisation_id
               JOIN public.application_status ast ON ast.id = ja.application_status_id
               WHERE o.account_id = $1 AND ja.deleted_at IS NULL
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
              [req.auth!.accountId, statusFilter, jobIdFilter, recruiterIdFilter, search, dateFrom, dateTo]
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

// 3. Transition application stage (writes append-only history + audit log)
recruitmentRouter.patch(
  '/applications/:id/status',
  requireAuth,
  requirePermission('APP_SHORTLIST'),
  requireRole('ACCOUNT_ADMIN', 'EMPLOYER', 'RECRUITER', 'HIRING_MANAGER', 'SYSTEM_ADMIN'),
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

      const isAdmin = req.auth!.roleCode === 'SYSTEM_ADMIN';
      const isAccountAdmin = req.auth!.roles.some((r) => r.roleCode === 'ACCOUNT_ADMIN');
      const result = await withRlsTransaction(
        {
          dbRole: 'talentra_admin',
          userId: req.auth!.userId,
          accountId: req.auth!.accountId,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          const cur = await client.query(
            `SELECT ja.id, ja.application_status_id, cur_st.code AS current_status_code,
                    cp.user_account_id AS candidate_user_id,
                    jr.title AS job_title, o.account_id AS org_account_id, jr.id AS job_requirement_id
             FROM public.job_application ja
             JOIN public.application_status cur_st ON cur_st.id = ja.application_status_id
             JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
             JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
             JOIN public.organisation o ON o.id = jr.organisation_id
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
            if (isAccountAdmin) {
              if (Number(cur.rows[0].org_account_id) !== Number(req.auth!.accountId)) {
                throw new ApiError(403, 'FORBIDDEN', 'Application belongs to another organisation.');
              }
            } else if (req.auth!.roleCode === 'EMPLOYER') {
              const ownOrg = await client.query(
                `SELECT 1 FROM public.job_requirement WHERE id = $1 AND organisation_id = $2 LIMIT 1`,
                [cur.rows[0].job_requirement_id, req.auth!.organisationId]
              );
              if (!ownOrg.rows[0]) {
                throw new ApiError(403, 'FORBIDDEN', 'Application belongs to another organisation.');
              }
            } else {
              const assigned = await client.query(
                `SELECT 1 FROM public.job_recruiter_assignment
                 WHERE job_requirement_id = $1 AND recruiter_user_id = $2
                   AND (effective_to IS NULL OR effective_to > now()) LIMIT 1`,
                [cur.rows[0].job_requirement_id, req.auth!.userId]
              );
              if (!assigned.rowCount) {
                throw new ApiError(403, 'FORBIDDEN', 'You are not assigned to this job requirement.');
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
            `SELECT public.fn_write_audit_log('UPDATE', 'SUCCESS', 'APPLICATION', $1, NULL, NULL, NULL, jsonb_build_object('status', $2::text), NULL, NULL)`,
            [appId, parsed.data.statusCode]
          );
          return {
            applicationId: appId,
            statusCode: parsed.data.statusCode,
            candidateUserId: cur.rows[0].candidate_user_id,
            jobTitle: cur.rows[0].job_title,
            statusName: newStatus.rows[0].name,
          };
        }
      );

      // Notify candidate via talentra_app (talentra_admin lacks privileges on public.notification)
      await withRlsTransaction(
        { dbRole: 'talentra_app', userId: req.auth!.userId, roleCode: 'ADMIN' },
        async (client) => {
          await client.query(
            `INSERT INTO public.notification (
              recipient_user_account_id, notification_category_id, template_key, template_params,
              priority_code, source_module_code, source_entity_type, source_entity_id,
              idempotency_key, is_read, created_by, updated_by
            ) VALUES ($1, 1, 'APPLICATION_STATUS_UPDATED', jsonb_build_object('jobTitle', $2::text, 'status', $3::text, 'statusName', $4::text),
                      'HIGH', 'JOBS', 'JOB_APPLICATION', $5, $6, false, $7, $7)`,
            [
              result.candidateUserId,
              result.jobTitle,
              result.statusCode,
              result.statusName,
              result.applicationId,
              crypto.randomUUID(),
              req.auth!.userId,
            ]
          );
        }
      );

      res.json({ data: { applicationId: result.applicationId, statusCode: result.statusCode } });
    } catch (err) {
      next(err);
    }
  }
);

// 4. Role-scoped Interviews list (uses talentra_admin + explicit role WHERE clauses to avoid 5M-row RLS timeout)
recruitmentRouter.get('/interviews', requireAuth, async (req, res, next) => {
  try {
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const statusFilter = typeof req.query.status === 'string' && req.query.status ? req.query.status.toUpperCase() : null;
    const modeFilter = typeof req.query.mode === 'string' && req.query.mode ? req.query.mode.toUpperCase() : null;
    const role = req.auth!.roleCode;
    const isGlobal = ['SYSTEM_ADMIN', 'ADMIN', 'SUPPORT', 'AUDITOR', 'ANALYST'].includes(role);
    const isCandidate = role === 'CANDIDATE' || role === 'GIG_WORKER';
    const isRecruiter = role === 'RECRUITER';
    const isEmployer = role === 'EMPLOYER' || role === 'HIRING_MANAGER' || role === 'PLACEMENT_OFFICER';
    const isAccountScope = role === 'ACCOUNT_ADMIN';

    const data = await withRlsTransaction(
      {
        dbRole: 'talentra_admin',
        userId: req.auth!.userId,
        accountId: req.auth!.accountId,
        organisationId: req.auth!.organisationId,
        roleCode: role,
      },
      async (client) => {
        if (isCandidate) {
          const r = await client.query(
            `SELECT ai.id, ai.job_application_id, jr.title AS job_title,
                    COALESCE(o.display_name, o.organisation_name) AS organisation_name,
                    cp.full_name AS candidate_name,
                    ir.name AS round_name, im.code AS mode_code, im.name AS mode_name,
                    ist.code AS status_code, ist.name AS status_name,
                    ai.scheduled_at, ai.duration_minutes, ai.source_timezone
             FROM public.application_interview ai
             JOIN public.job_application ja ON ja.id = ai.job_application_id
             JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
             JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
             JOIN public.organisation o ON o.id = jr.organisation_id
             JOIN public.interview_round ir ON ir.id = ai.interview_round_id
             JOIN public.interview_mode im ON im.id = ai.interview_mode_id
             JOIN public.interview_status ist ON ist.id = ai.interview_status_id
             WHERE ai.deleted_at IS NULL AND cp.user_account_id = $1
               AND ($2::text IS NULL OR ist.code = $2)
               AND ($3::text IS NULL OR im.code = $3)
               AND ($4 = '' OR cp.full_name ILIKE '%' || $4 || '%' OR jr.title ILIKE '%' || $4 || '%' OR COALESCE(o.display_name, o.organisation_name) ILIKE '%' || $4 || '%')
             ORDER BY ai.scheduled_at DESC
             LIMIT 50`,
            [req.auth!.userId, statusFilter, modeFilter, search]
          );
          return r.rows;
        }

        if (isRecruiter) {
          const r = await client.query(
            `WITH assigned_jobs AS MATERIALIZED (
               SELECT DISTINCT jra.job_requirement_id
               FROM public.job_recruiter_assignment jra
               WHERE jra.recruiter_user_id = $1
                 AND (jra.effective_to IS NULL OR jra.effective_to > now())
             ),
             iv AS MATERIALIZED (
               SELECT ai.id, ai.job_application_id, ai.interview_round_id, ai.interview_mode_id,
                      ai.interview_status_id, ai.scheduled_at, ai.duration_minutes, ai.source_timezone
               FROM public.application_interview ai
               WHERE ai.deleted_at IS NULL
             )
             SELECT iv.id, iv.job_application_id, jr.title AS job_title,
                    COALESCE(o.display_name, o.organisation_name) AS organisation_name,
                    cp.full_name AS candidate_name,
                    ir.name AS round_name, im.code AS mode_code, im.name AS mode_name,
                    ist.code AS status_code, ist.name AS status_name,
                    iv.scheduled_at, iv.duration_minutes, iv.source_timezone
             FROM iv
             JOIN public.job_application ja ON ja.id = iv.job_application_id
             JOIN assigned_jobs aj ON aj.job_requirement_id = ja.job_requirement_id
             JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
             JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
             JOIN public.organisation o ON o.id = jr.organisation_id
             JOIN public.interview_round ir ON ir.id = iv.interview_round_id
             JOIN public.interview_mode im ON im.id = iv.interview_mode_id
             JOIN public.interview_status ist ON ist.id = iv.interview_status_id
             WHERE ($2::text IS NULL OR ist.code = $2)
               AND ($3::text IS NULL OR im.code = $3)
               AND ($4 = '' OR cp.full_name ILIKE '%' || $4 || '%' OR jr.title ILIKE '%' || $4 || '%' OR COALESCE(o.display_name, o.organisation_name) ILIKE '%' || $4 || '%')
             ORDER BY iv.scheduled_at DESC
             LIMIT 50`,
            [req.auth!.userId, statusFilter, modeFilter, search]
          );
          return r.rows;
        }

        if (isEmployer || isAccountScope) {
          const r = await client.query(
            `SELECT ai.id, ai.job_application_id, jr.title AS job_title,
                    COALESCE(o.display_name, o.organisation_name) AS organisation_name,
                    cp.full_name AS candidate_name,
                    ir.name AS round_name, im.code AS mode_code, im.name AS mode_name,
                    ist.code AS status_code, ist.name AS status_name,
                    ai.scheduled_at, ai.duration_minutes, ai.source_timezone
             FROM public.application_interview ai
             JOIN public.job_application ja ON ja.id = ai.job_application_id
             JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
             JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
             JOIN public.organisation o ON o.id = jr.organisation_id
             JOIN public.interview_round ir ON ir.id = ai.interview_round_id
             JOIN public.interview_mode im ON im.id = ai.interview_mode_id
             JOIN public.interview_status ist ON ist.id = ai.interview_status_id
             WHERE ai.deleted_at IS NULL
               AND (($1::bigint IS NOT NULL AND jr.organisation_id = $1) OR ($1::bigint IS NULL AND o.account_id = $2))
               AND ($3::text IS NULL OR ist.code = $3)
               AND ($4::text IS NULL OR im.code = $4)
               AND ($5 = '' OR cp.full_name ILIKE '%' || $5 || '%' OR jr.title ILIKE '%' || $5 || '%' OR COALESCE(o.display_name, o.organisation_name) ILIKE '%' || $5 || '%')
             ORDER BY ai.scheduled_at DESC
             LIMIT 50`,
            [isEmployer ? req.auth!.organisationId : null, req.auth!.accountId, statusFilter, modeFilter, search]
          );
          return r.rows;
        }

        if (!isGlobal) {
          return [];
        }

        const r = await client.query(
          `SELECT ai.id, ai.job_application_id, jr.title AS job_title,
                  COALESCE(o.display_name, o.organisation_name) AS organisation_name,
                  cp.full_name AS candidate_name,
                  ir.name AS round_name, im.code AS mode_code, im.name AS mode_name,
                  ist.code AS status_code, ist.name AS status_name,
                  ai.scheduled_at, ai.duration_minutes, ai.source_timezone
           FROM public.application_interview ai
           JOIN public.job_application ja ON ja.id = ai.job_application_id
           JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
           JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
           JOIN public.organisation o ON o.id = jr.organisation_id
           JOIN public.interview_round ir ON ir.id = ai.interview_round_id
           JOIN public.interview_mode im ON im.id = ai.interview_mode_id
           JOIN public.interview_status ist ON ist.id = ai.interview_status_id
           WHERE ai.deleted_at IS NULL
             AND ($1::text IS NULL OR ist.code = $1)
             AND ($2::text IS NULL OR im.code = $2)
             AND ($3 = '' OR cp.full_name ILIKE '%' || $3 || '%' OR jr.title ILIKE '%' || $3 || '%' OR COALESCE(o.display_name, o.organisation_name) ILIKE '%' || $3 || '%')
           ORDER BY ai.scheduled_at DESC
           LIMIT 50`,
          [statusFilter, modeFilter, search]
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
// talentra_app hides sourcing_request/organisation from CONSULTANT role, so query consultant_request
// scoped to caller first, then enrich sourcing/job/org metadata safely.
recruitmentRouter.get(
  '/consultant/requests',
  requireAuth,
  requireRole('CONSULTANT', 'ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const isGlobal = req.auth!.roleCode === 'SYSTEM_ADMIN' || req.auth!.roleCode === 'ADMIN';
      const userId = req.auth!.userId;

      const baseRows = await withRlsTransaction(
        {
          dbRole: 'talentra_app',
          userId,
          accountId: req.auth!.accountId,
          organisationId: req.auth!.organisationId,
          roleCode: isGlobal ? 'ADMIN' : 'CONSULTANT',
        },
        async (client) => {
          const r = await client.query(
            `SELECT cr.id, cr.sourcing_request_id, crs.code AS status_code,
                    cr.offered_at, cr.response_due_at
             FROM public.consultant_request cr
             JOIN public.consultant_request_status crs ON crs.id = cr.consultant_request_status_id
             WHERE cr.deleted_at IS NULL
               AND ($1::boolean OR cr.consultant_user_account_id = $2)
             ORDER BY cr.offered_at DESC
             LIMIT 30`,
            [isGlobal, userId]
          );
          return r.rows;
        }
      );

      if (baseRows.length === 0) {
        res.json({ data: [] });
        return;
      }

      const srIds = [...new Set(baseRows.map((r) => Number(r.sourcing_request_id)))];
      const srRows = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: 'ADMIN' },
        async (client) => {
          const q = await client.query(
            `SELECT id, title, job_requirement_id, organisation_id FROM public.sourcing_request WHERE id = ANY($1::bigint[])`,
            [srIds]
          );
          return q.rows;
        }
      );
      const srMap = new Map(srRows.map((s) => [Number(s.id), s]));
      const jobIds = [...new Set(srRows.map((s) => Number(s.job_requirement_id)))];
      const orgIds = [...new Set(srRows.map((s) => Number(s.organisation_id)))];

      const { jobMap, orgMap } = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId, roleCode: 'ADMIN' },
        async (client) => {
          const [jRes, oRes] = await Promise.all([
            client.query(`SELECT id, title FROM public.job_requirement WHERE id = ANY($1::bigint[])`, [jobIds]),
            client.query(`SELECT id, COALESCE(display_name, organisation_name) AS name FROM public.organisation WHERE id = ANY($1::bigint[])`, [orgIds]),
          ]);
          return {
            jobMap: new Map(jRes.rows.map((j) => [Number(j.id), String(j.title)])),
            orgMap: new Map(oRes.rows.map((o) => [Number(o.id), String(o.name)])),
          };
        }
      );

      const data = baseRows.map((cr) => {
        const sr = srMap.get(Number(cr.sourcing_request_id));
        return {
          id: cr.id,
          sourcing_title: sr?.title || `Sourcing #${cr.sourcing_request_id}`,
          job_title: sr ? jobMap.get(Number(sr.job_requirement_id)) || `Job #${sr.job_requirement_id}` : '—',
          client_name: sr ? orgMap.get(Number(sr.organisation_id)) || `Org #${sr.organisation_id}` : '—',
          status_code: cr.status_code,
          offered_at: cr.offered_at,
          response_due_at: cr.response_due_at,
        };
      });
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
          dbRole: 'talentra_app',
          userId: req.auth!.userId,
          accountId: req.auth!.accountId,
          organisationId: req.auth!.organisationId,
          roleCode: req.auth!.roleCode === 'SYSTEM_ADMIN' ? 'ADMIN' : 'CONSULTANT',
        },
        async (client) => {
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
