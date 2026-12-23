import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { withRlsTransaction } from '../config/db.js';
import { requireAuth, requireRole } from '../middleware/authMiddleware.js';
import { ApiError } from '../types/auth.js';

export const operationsRouter = Router();

const createJobSchema = z.object({
  title: z.string().min(3).max(200),
  description: z.string().min(10).max(10000),
  organisationId: z.number().int().positive().optional(),
  minSalary: z.number().min(0).nullable().optional(),
  maxSalary: z.number().min(0).nullable().optional(),
  minExperienceYears: z.number().min(0).max(50).nullable().optional(),
  maxExperienceYears: z.number().min(0).max(50).nullable().optional(),
  employmentTypeId: z.number().int().positive().default(1),
  workTypeId: z.number().int().positive().default(1),
  isOpenToConsultants: z.boolean().default(false),
  publishNow: z.boolean().default(true),
});

// 1. Create & Publish a new Job Requirement (Employer / Account Admin / Super Admin — NOT Recruiter)
operationsRouter.post(
  '/jobs',
  requireAuth,
  requireRole('EMPLOYER', 'ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const parsed = createJobSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid job data');
      }
      const d = parsed.data;
      const isAdmin = req.auth!.roleCode === 'SYSTEM_ADMIN';
      const isEmployer = req.auth!.roleCode === 'EMPLOYER';
      const refCode = `JOB-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

      const created = await withRlsTransaction(
        {
          dbRole: 'talentra_admin',
          userId: req.auth!.userId,
          accountId: req.auth!.accountId,
          organisationId: req.auth!.organisationId,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          let orgId = d.organisationId ?? (isEmployer ? req.auth!.organisationId : null);
          if (!isAdmin) {
            const orgRes = await client.query(
              `SELECT id FROM public.organisation
               WHERE deleted_at IS NULL
                 AND (
                   ($1::bigint IS NOT NULL AND id = $1)
                   OR ($1::bigint IS NULL AND account_id = $2)
                 )
               ORDER BY id ASC LIMIT 1`,
              [isEmployer ? req.auth!.organisationId : orgId, req.auth!.accountId]
            );
            if (!orgRes.rows[0]) {
              throw new ApiError(403, 'FORBIDDEN', 'No active organisation found for your account.');
            }
            orgId = Number(orgRes.rows[0].id);
          } else if (!orgId) {
            const orgRes = await client.query(`SELECT id FROM public.organisation WHERE deleted_at IS NULL ORDER BY id DESC LIMIT 1`);
            orgId = Number(orgRes.rows[0].id);
          }

          const hasSalary = d.minSalary != null || d.maxSalary != null;
          const ins = await client.query(
            `INSERT INTO public.job_requirement (
               organisation_id, reference_code, title, description, description_language_id,
               job_role_id, industry_id,
               employment_type_id, work_type_id,
               min_salary, max_salary, salary_currency_id,
               min_experience_years, max_experience_years,
               job_status_id, publish_status_id, is_open_to_consultants,
               published_at, created_by, updated_by
             ) VALUES (
               $1, $2, $3, $4, 1,
               1, 1,
               $5, $6,
               $7, $8, $9,
               $10, $11,
               1, $12, $13,
               CASE WHEN $12::bigint = 2 THEN now() ELSE NULL END,
               $14, $14
             )
             RETURNING id, reference_code, title, organisation_id, publish_status_id, is_open_to_consultants`,
            [
              orgId,
              refCode,
              d.title.trim(),
              d.description.trim(),
              d.employmentTypeId,
              d.workTypeId,
              d.minSalary ?? null,
              d.maxSalary ?? null,
              hasSalary ? 1 : null,
              d.minExperienceYears ?? null,
              d.maxExperienceYears ?? null,
              d.publishNow ? 2 : 1,
              d.isOpenToConsultants,
              req.auth!.userId,
            ]
          );

          await client.query(
            `SELECT public.fn_write_audit_log('CREATE', 'SUCCESS', 'JOB', $1, NULL, NULL, NULL, jsonb_build_object('title', $2::text, 'published', $3::boolean), NULL, NULL)`,
            [ins.rows[0].id, d.title.trim(), d.publishNow]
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

// 2. Transition Job Status (OPEN / PAUSED / CLOSED)
const jobStatusSchema = z.object({ statusCode: z.enum(['OPEN', 'PAUSED', 'CLOSED']) });

operationsRouter.patch(
  '/jobs/:id/status',
  requireAuth,
  requireRole('EMPLOYER', 'ACCOUNT_ADMIN', 'ADMIN', 'RECRUITER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const jobId = Number(req.params.id);
      const parsed = jobStatusSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid job status.');
      const isAdmin = req.auth!.roleCode === 'SYSTEM_ADMIN' || req.auth!.roleCode === 'ADMIN';

      await withRlsTransaction(
        {
          dbRole: 'talentra_admin',
          userId: req.auth!.userId,
          accountId: req.auth!.accountId,
          organisationId: req.auth!.organisationId,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          const own = await client.query(
            `SELECT jr.id, jr.organisation_id, o.account_id
             FROM public.job_requirement jr
             JOIN public.organisation o ON o.id = jr.organisation_id
             WHERE jr.id = $1 AND jr.deleted_at IS NULL LIMIT 1`,
            [jobId]
          );
          if (!own.rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Job not found.');
          if (!isAdmin && req.auth!.roleCode === 'EMPLOYER' && Number(own.rows[0].organisation_id) !== Number(req.auth!.organisationId)) {
            throw new ApiError(403, 'FORBIDDEN', 'Job does not belong to your organisation.');
          }
          if (!isAdmin && req.auth!.roleCode === 'ACCOUNT_ADMIN' && Number(own.rows[0].account_id) !== Number(req.auth!.accountId)) {
            throw new ApiError(403, 'FORBIDDEN', 'Job does not belong to your organisation.');
          }
          if (req.auth!.roleCode === 'RECRUITER') {
            const jra = await client.query(
              `SELECT 1 FROM public.job_recruiter_assignment
               WHERE job_requirement_id = $1 AND recruiter_user_id = $2
                 AND (effective_to IS NULL OR effective_to > now()) LIMIT 1`,
              [jobId, req.auth!.userId]
            );
            if (!jra.rows[0]) throw new ApiError(403, 'FORBIDDEN', 'Not actively assigned to this job.');
          }
          const st = await client.query(`SELECT id FROM public.job_status WHERE code = $1 LIMIT 1`, [parsed.data.statusCode]);
          await client.query(
            `UPDATE public.job_requirement SET job_status_id = $1, updated_at = now(), updated_by = $2 WHERE id = $3`,
            [st.rows[0].id, req.auth!.userId, jobId]
          );
          await client.query(
            `SELECT public.fn_write_audit_log('UPDATE', 'SUCCESS', 'JOB', $1, NULL, NULL, NULL, jsonb_build_object('status', $2::text), NULL, NULL)`,
            [jobId, parsed.data.statusCode]
          );
        }
      );

      res.json({ ok: true, statusCode: parsed.data.statusCode });
    } catch (err) {
      next(err);
    }
  }
);

// 2b. Toggle is_open_to_consultants on own org job (Mandatory Rule 3 — Employer / Account Admin / Super Admin)
const toggleConsultantsSchema = z.object({ isOpenToConsultants: z.boolean() });

operationsRouter.patch(
  '/jobs/:id/consultants-toggle',
  requireAuth,
  requireRole('EMPLOYER', 'ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const jobId = Number(req.params.id);
      const parsed = toggleConsultantsSchema.safeParse(req.body);
      if (!Number.isInteger(jobId) || jobId <= 0 || !parsed.success) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Valid job ID and boolean isOpenToConsultants required.');
      }
      const isAdmin = req.auth!.roleCode === 'SYSTEM_ADMIN';

      const updated = await withRlsTransaction(
        {
          dbRole: 'talentra_admin',
          userId: req.auth!.userId,
          accountId: req.auth!.accountId,
          organisationId: req.auth!.organisationId,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          const own = await client.query(
            `SELECT jr.id, jr.organisation_id, o.account_id
             FROM public.job_requirement jr
             JOIN public.organisation o ON o.id = jr.organisation_id
             WHERE jr.id = $1 AND jr.deleted_at IS NULL LIMIT 1`,
            [jobId]
          );
          if (!own.rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Job not found.');
          if (!isAdmin && req.auth!.roleCode === 'EMPLOYER' && Number(own.rows[0].organisation_id) !== Number(req.auth!.organisationId)) {
            throw new ApiError(403, 'FORBIDDEN', 'Job does not belong to your organisation.');
          }
          if (!isAdmin && req.auth!.roleCode === 'ACCOUNT_ADMIN' && Number(own.rows[0].account_id) !== Number(req.auth!.accountId)) {
            throw new ApiError(403, 'FORBIDDEN', 'Job does not belong to your organisation.');
          }
          const upd = await client.query(
            `UPDATE public.job_requirement SET is_open_to_consultants = $1, updated_at = now(), updated_by = $2 WHERE id = $3 RETURNING id, is_open_to_consultants`,
            [parsed.data.isOpenToConsultants, req.auth!.userId, jobId]
          );
          await client.query(
            `SELECT public.fn_write_audit_log('UPDATE', 'SUCCESS', 'JOB', $1, NULL, NULL, NULL, jsonb_build_object('is_open_to_consultants', $2::boolean), NULL, NULL)`,
            [jobId, parsed.data.isOpenToConsultants]
          );
          return upd.rows[0];
        }
      );

      res.json({ data: updated });
    } catch (err) {
      next(err);
    }
  }
);

// 3. Assign Recruiter to a Job inside Organisation
const assignRecSchema = z.object({ recruiterEmail: z.string().email() });

operationsRouter.post(
  '/jobs/:id/recruiters',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'EMPLOYER', 'HIRING_MANAGER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const jobId = Number(req.params.id);
      const parsed = assignRecSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Valid recruiter email required.');
      const role = req.auth!.roleCode;
      const isAdmin = role === 'SYSTEM_ADMIN';
      const isOrgScoped = role === 'EMPLOYER' || role === 'HIRING_MANAGER';

      const notify = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: role },
        async (client) => {
          const own = await client.query(
            `SELECT jr.id, jr.title, jr.organisation_id, o.account_id
             FROM public.job_requirement jr
             JOIN public.organisation o ON o.id = jr.organisation_id
             WHERE jr.id = $1 AND jr.deleted_at IS NULL LIMIT 1`,
            [jobId]
          );
          if (!own.rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Job not found.');
          if (!isAdmin) {
            if (isOrgScoped) {
              if (Number(own.rows[0].organisation_id) !== Number(req.auth!.organisationId)) {
                throw new ApiError(403, 'FORBIDDEN', 'Job does not belong to your organisation.');
              }
            } else if (Number(own.rows[0].account_id) !== Number(req.auth!.accountId)) {
              throw new ApiError(403, 'FORBIDDEN', 'Job does not belong to your organisation.');
            }
          }
          const rec = await client.query(
            `SELECT id, login_email, COALESCE(display_name, login_email) AS display_name
             FROM public.user_account WHERE lower(login_email) = lower($1) AND deleted_at IS NULL LIMIT 1`,
            [parsed.data.recruiterEmail.trim()]
          );
          if (!rec.rows[0]) throw new ApiError(404, 'USER_NOT_FOUND', 'No user found with that email.');

          // Ensure recruiter has an active authoritative organisation_recruiter membership in this organisation
          const orgRec = await client.query(
            `SELECT id FROM public.organisation_recruiter
             WHERE organisation_id = $1 AND recruiter_user_account_id = $2
               AND revoked_at IS NULL AND (valid_to IS NULL OR valid_to > now()) LIMIT 1`,
            [own.rows[0].organisation_id, rec.rows[0].id]
          );
          if (!orgRec.rows[0]) {
            throw new ApiError(400, 'RECRUITER_NOT_IN_ORG', 'User must be assigned the RECRUITER role in your organisation before being assigned to a job.');
          }

          const dup = await client.query(
            `SELECT id FROM public.job_recruiter_assignment
             WHERE job_requirement_id = $1 AND recruiter_user_id = $2
               AND (effective_to IS NULL OR effective_to > now()) LIMIT 1`,
            [jobId, rec.rows[0].id]
          );
          if (dup.rows[0]) {
            throw new ApiError(409, 'DUPLICATE_ASSIGNMENT', 'Recruiter is already actively assigned to this job.');
          }

          await client.query(
            `INSERT INTO public.job_recruiter_assignment (job_requirement_id, recruiter_user_id, effective_from, is_primary, created_by, updated_by)
             VALUES ($1, $2, now(), true, $3, $3)`,
            [jobId, rec.rows[0].id, req.auth!.userId]
          );

          await client.query(
            `SELECT public.fn_write_audit_log('CREATE', 'SUCCESS', 'JOB', $1, NULL, NULL, NULL, jsonb_build_object('assigned_recruiter_id', $2::bigint), NULL, NULL)`,
            [jobId, rec.rows[0].id]
          );
          return {
            recruiterId: rec.rows[0].id,
            recruiterEmail: rec.rows[0].login_email,
            recruiterName: rec.rows[0].display_name,
            jobTitle: own.rows[0].title,
          };
        }
      );

      // Notify recruiter via talentra_app (talentra_admin lacks privileges on public.notification)
      await withRlsTransaction(
        { dbRole: 'talentra_app', userId: req.auth!.userId, roleCode: 'ADMIN' },
        async (client) => {
          await client.query(
            `INSERT INTO public.notification (
               recipient_user_account_id, notification_category_id, template_key, template_params,
               priority_code, source_module_code, source_entity_type, source_entity_id,
               idempotency_key, is_read, created_by, updated_by
             ) VALUES ($1, 1, 'NEW_JOB_ASSIGNMENT', jsonb_build_object('jobTitle', $2::text, 'jobId', $3::bigint),
                       'NORMAL', 'JOBS', 'JOB_REQUIREMENT', $3, $4, false, $5, $5)`,
            [notify.recruiterId, notify.jobTitle, jobId, crypto.randomUUID(), req.auth!.userId]
          );
        }
      );

      res.status(201).json({
        ok: true,
        data: {
          jobId,
          recruiterId: notify.recruiterId,
          recruiterEmail: notify.recruiterEmail,
          recruiterName: notify.recruiterName,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

// 3b. Remove Recruiter Assignment from a Job
operationsRouter.delete(
  '/jobs/:id/recruiters/:recruiterUserId',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'EMPLOYER', 'HIRING_MANAGER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const jobId = Number(req.params.id);
      const recruiterUserId = Number(req.params.recruiterUserId);
      if (!Number.isFinite(jobId) || !Number.isFinite(recruiterUserId)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Valid job ID and recruiter ID required.');
      }
      const role = req.auth!.roleCode;
      const isAdmin = role === 'SYSTEM_ADMIN';
      const isOrgScoped = role === 'EMPLOYER' || role === 'HIRING_MANAGER';

      await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: role },
        async (client) => {
          const own = await client.query(
            `SELECT jr.id, jr.organisation_id, o.account_id FROM public.job_requirement jr JOIN public.organisation o ON o.id = jr.organisation_id WHERE jr.id = $1 AND jr.deleted_at IS NULL LIMIT 1`,
            [jobId]
          );
          if (!own.rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Job not found.');
          if (!isAdmin) {
            if (isOrgScoped) {
              if (Number(own.rows[0].organisation_id) !== Number(req.auth!.organisationId)) {
                throw new ApiError(403, 'FORBIDDEN', 'Job does not belong to your organisation.');
              }
            } else if (Number(own.rows[0].account_id) !== Number(req.auth!.accountId)) {
              throw new ApiError(403, 'FORBIDDEN', 'Job does not belong to your organisation.');
            }
          }
          await client.query(
            `UPDATE public.job_recruiter_assignment
             SET effective_to = now(), updated_at = now(), updated_by = $3
             WHERE job_requirement_id = $1 AND recruiter_user_id = $2
               AND (effective_to IS NULL OR effective_to > now())`,
            [jobId, recruiterUserId, req.auth!.userId]
          );
          await client.query(
            `SELECT public.fn_write_audit_log('REVOKE', 'SUCCESS', 'JOB', $1, NULL, NULL, NULL, jsonb_build_object('removed_recruiter_id', $2::bigint), NULL, NULL)`,
            [jobId, recruiterUserId]
          );
        }
      );
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

// 4. Organisation Admin: Add/assign employee role (EMPLOYER / RECRUITER / HIRING_MANAGER / PLACEMENT_OFFICER) inside own org
const addEmpSchema = z.object({
  email: z.string().email(),
  roleCode: z.enum(['EMPLOYER', 'RECRUITER', 'HIRING_MANAGER', 'PLACEMENT_OFFICER']),
});

operationsRouter.post(
  '/organisation/employees',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const parsed = addEmpSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid employee data');
      const d = parsed.data;

      const notify = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const org = await client.query(
            `SELECT id, COALESCE(display_name, organisation_name) AS org_name
             FROM public.organisation WHERE account_id = $1 AND deleted_at IS NULL ORDER BY id ASC LIMIT 1`,
            [req.auth!.accountId]
          );
          if (!org.rows[0]) throw new ApiError(404, 'ORG_NOT_FOUND', 'No organisation linked to your account.');
          const u = await client.query(
            `SELECT id FROM public.user_account WHERE lower(login_email) = lower($1) AND deleted_at IS NULL LIMIT 1`,
            [d.email]
          );
          if (!u.rows[0]) throw new ApiError(404, 'USER_NOT_FOUND', 'User must register an account first.');
          const role = await client.query(`SELECT id FROM public.access_role WHERE code = $1 LIMIT 1`, [d.roleCode]);

          const dupRole = await client.query(
            `SELECT id FROM public.user_role
             WHERE user_account_id = $1 AND access_role_id = $2 AND organisation_id = $3
               AND revoked_at IS NULL AND (valid_to IS NULL OR valid_to > now()) LIMIT 1`,
            [u.rows[0].id, role.rows[0].id, org.rows[0].id]
          );
          if (dupRole.rows[0]) {
            throw new ApiError(409, 'DUPLICATE_ROLE', `User already holds the ${d.roleCode} role in your organisation.`);
          }

          await client.query(
            `INSERT INTO public.user_role (user_account_id, access_role_id, account_id, organisation_id, assigned_by_user_account_id, valid_from, created_by, updated_by)
             VALUES ($1, $2, NULL, $3, $4, now(), $4, $4)`,
            [u.rows[0].id, role.rows[0].id, org.rows[0].id, req.auth!.userId]
          );

          // For RECRUITER role, also create authoritative organisation_recruiter mapping required by fn_check_recruiter_org_membership
          if (d.roleCode === 'RECRUITER') {
            const hasOrgRec = await client.query(
              `SELECT id FROM public.organisation_recruiter
               WHERE organisation_id = $1 AND recruiter_user_account_id = $2
                 AND revoked_at IS NULL AND (valid_to IS NULL OR valid_to > now()) LIMIT 1`,
              [org.rows[0].id, u.rows[0].id]
            );
            if (!hasOrgRec.rows[0]) {
              await client.query(
                `INSERT INTO public.organisation_recruiter (organisation_id, recruiter_user_account_id, valid_from, created_by, updated_by)
                 VALUES ($1, $2, now(), $3, $3)`,
                [org.rows[0].id, u.rows[0].id, req.auth!.userId]
              );
            }
          }

          await client.query(
            `SELECT public.fn_write_audit_log('CREATE', 'SUCCESS', 'USER', $1, 'ACCOUNT', $2, NULL, jsonb_build_object('role_assigned', $3::text, 'organisation_id', $4::bigint), NULL, NULL)`,
            [u.rows[0].id, req.auth!.accountId, d.roleCode, org.rows[0].id]
          );
          return { targetUserId: u.rows[0].id, orgId: org.rows[0].id, orgName: org.rows[0].org_name };
        }
      );

      // Notify assigned employee via talentra_app (talentra_admin lacks privileges on public.notification)
      await withRlsTransaction(
        { dbRole: 'talentra_app', userId: req.auth!.userId, roleCode: 'ADMIN' },
        async (client) => {
          await client.query(
            `INSERT INTO public.notification (
               recipient_user_account_id, notification_category_id, template_key, template_params,
               priority_code, source_module_code, source_entity_type, source_entity_id,
               idempotency_key, is_read, created_by, updated_by
             ) VALUES ($1, 1, 'ORG_ROLE_ASSIGNED', jsonb_build_object('role', $2::text, 'orgName', $3::text),
                       'NORMAL', 'ORGANISATION', 'ORGANISATION', $4, $5, false, $6, $6)`,
            [notify.targetUserId, d.roleCode, notify.orgName, notify.orgId, crypto.randomUUID(), req.auth!.userId]
          );
        }
      );

      res.status(201).json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

// 5. Super Admin: Assign Role to any user (respects scope_type triggers)
const assignRoleSchema = z.object({
  roleCode: z.enum(['ADMIN', 'ACCOUNT_ADMIN', 'EMPLOYER', 'RECRUITER', 'HIRING_MANAGER', 'PLACEMENT_OFFICER', 'CONSULTANT', 'SUPPORT', 'AUDITOR', 'ANALYST', 'CANDIDATE', 'GIG_WORKER']),
  accountId: z.number().int().positive().nullable().optional(),
  organisationId: z.number().int().positive().nullable().optional(),
});

operationsRouter.post(
  '/admin/users/:id/roles',
  requireAuth,
  requireRole('SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const targetUserId = Number(req.params.id);
      const parsed = assignRoleSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid role assignment');
      const d = parsed.data;

      await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const roleRes = await client.query(`SELECT id, scope_type_id FROM public.access_role WHERE code = $1 LIMIT 1`, [d.roleCode]);
          const roleRow = roleRes.rows[0];
          const scopeId = Number(roleRow.scope_type_id);
          const accountId = scopeId === 2 ? d.accountId ?? null : null;
          const orgId = scopeId === 3 ? d.organisationId ?? null : null;

          if (scopeId === 2 && !accountId) throw new ApiError(400, 'SCOPE_REQUIRED', `${d.roleCode} requires an Account ID.`);
          if (scopeId === 3 && !orgId) throw new ApiError(400, 'SCOPE_REQUIRED', `${d.roleCode} requires an Organisation ID.`);

          await client.query(
            `INSERT INTO public.user_role (user_account_id, access_role_id, account_id, organisation_id, assigned_by_user_account_id, valid_from, created_by, updated_by)
             VALUES ($1, $2, $3, $4, $5, now(), $5, $5)`,
            [targetUserId, roleRow.id, accountId, orgId, req.auth!.userId]
          );

          await client.query(
            `SELECT public.fn_write_audit_log('CREATE', 'SUCCESS', 'USER', $1, NULL, NULL, NULL, jsonb_build_object('role_assigned', $2::text), NULL, NULL)`,
            [targetUserId, d.roleCode]
          );
        }
      );

      res.status(201).json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);
