import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { withRlsTransaction } from '../config/db.js';
import { requireAuth, requireRole } from '../middleware/authMiddleware.js';
import { ApiError } from '../types/auth.js';

export const workflowRouter = Router();

// ============================================================================
// 1. ACCOUNT_ADMIN: Licence Seat Allocation (SELECT ... FOR UPDATE)
// ============================================================================
workflowRouter.get(
  '/organisation/seats',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const isGlobal = req.auth!.roleCode === 'SYSTEM_ADMIN';
      const accountId = req.auth!.accountId;
      const data = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          const [licencesRes, seatsRes] = await Promise.all([
            client.query(
              `SELECT l.id, l.account_id, l.licence_code, l.max_seats, l.max_devices_per_user,
                      l.valid_from, l.valid_to, l.licence_status_id,
                      (SELECT count(*)::int FROM public.licence_seat_allocation lsa
                       WHERE lsa.licence_id = l.id AND lsa.released_at IS NULL AND lsa.revoked_at IS NULL) AS active_seats
               FROM public.licence l
               WHERE ($1::boolean OR l.account_id = $2)
               ORDER BY l.id ASC
               LIMIT 25`,
              [isGlobal, accountId]
            ),
            client.query(
              `SELECT lsa.id, lsa.licence_id, l.licence_code, lsa.user_account_id,
                      ua.login_email, ua.display_name, sas.code AS status_code, sas.name AS status_name,
                      lsa.allocated_from, lsa.released_at, lsa.revoked_at
               FROM public.licence_seat_allocation lsa
               JOIN public.licence l ON l.id = lsa.licence_id
               JOIN public.user_account ua ON ua.id = lsa.user_account_id
               JOIN public.seat_allocation_status sas ON sas.id = lsa.seat_allocation_status_id
               WHERE ($1::boolean OR l.account_id = $2)
               ORDER BY (lsa.released_at IS NULL AND lsa.revoked_at IS NULL) DESC, lsa.id DESC
               LIMIT 50`,
              [isGlobal, accountId]
            ),
          ]);
          return { licences: licencesRes.rows, seats: seatsRes.rows };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

const allocateSeatSchema = z.object({
  licenceId: z.number().int().positive(),
  userEmail: z.string().email(),
});

workflowRouter.post(
  '/organisation/seats',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const parsed = allocateSeatSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid seat allocation payload.');
      }
      const { licenceId, userEmail } = parsed.data;
      const isGlobal = req.auth!.roleCode === 'SYSTEM_ADMIN';

      const created = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, accountId: req.auth!.accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          // Lock licence row to enforce max_seats atomically
          const licRes = await client.query(
            `SELECT id, account_id, max_seats FROM public.licence WHERE id = $1 FOR UPDATE`,
            [licenceId]
          );
          const lic = licRes.rows[0];
          if (!lic) throw new ApiError(404, 'NOT_FOUND', 'Licence not found.');
          if (!isGlobal && Number(lic.account_id) !== Number(req.auth!.accountId)) {
            throw new ApiError(403, 'FORBIDDEN', 'Licence does not belong to your account.');
          }

          const activeCntRes = await client.query(
            `SELECT count(*)::int AS cnt FROM public.licence_seat_allocation
             WHERE licence_id = $1 AND released_at IS NULL AND revoked_at IS NULL`,
            [licenceId]
          );
          if (Number(activeCntRes.rows[0].cnt) >= Number(lic.max_seats)) {
            throw new ApiError(409, 'SEAT_LIMIT_REACHED', `All ${lic.max_seats} seats on this licence are currently allocated.`);
          }

          const userRes = await client.query(
            `SELECT id, login_email, display_name FROM public.user_account WHERE lower(login_email) = lower($1) AND deleted_at IS NULL LIMIT 1`,
            [userEmail]
          );
          const targetUser = userRes.rows[0];
          if (!targetUser) throw new ApiError(404, 'USER_NOT_FOUND', 'No active user found with that email.');

          const dupRes = await client.query(
            `SELECT id FROM public.licence_seat_allocation
             WHERE licence_id = $1 AND user_account_id = $2 AND released_at IS NULL AND revoked_at IS NULL LIMIT 1`,
            [licenceId, targetUser.id]
          );
          if (dupRes.rows[0]) {
            throw new ApiError(409, 'SEAT_ALREADY_ALLOCATED', 'This user already holds an active seat on this licence.');
          }

          const ins = await client.query(
            `INSERT INTO public.licence_seat_allocation (
               licence_id, user_account_id, seat_allocation_status_id, allocated_from, created_by, updated_by
             ) VALUES ($1, $2, 1, now(), $3, $3)
             RETURNING id, licence_id, user_account_id, allocated_from`,
            [licenceId, targetUser.id, req.auth!.userId]
          );

          await client.query(
            `SELECT public.fn_write_audit_log('CREATE', 'SUCCESS', 'USER', $1, 'ACCOUNT', $2, NULL, jsonb_build_object('event', 'SEAT_ALLOCATED', 'licence_id', $3::bigint, 'user_id', $4::bigint), NULL, NULL)`,
            [targetUser.id, lic.account_id, licenceId, targetUser.id]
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

workflowRouter.delete(
  '/organisation/seats/:id',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const seatId = Number(req.params.id);
      if (!Number.isInteger(seatId) || seatId <= 0) {
        throw new ApiError(400, 'INVALID_ID', 'Invalid seat allocation ID.');
      }
      const isGlobal = req.auth!.roleCode === 'SYSTEM_ADMIN';

      await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, accountId: req.auth!.accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          const seatRes = await client.query(
            `SELECT lsa.id, lsa.licence_id, lsa.user_account_id, lsa.released_at, lsa.revoked_at, l.account_id
             FROM public.licence_seat_allocation lsa
             JOIN public.licence l ON l.id = lsa.licence_id
             WHERE lsa.id = $1 LIMIT 1`,
            [seatId]
          );
          const seat = seatRes.rows[0];
          if (!seat) throw new ApiError(404, 'NOT_FOUND', 'Seat allocation not found.');
          if (!isGlobal && Number(seat.account_id) !== Number(req.auth!.accountId)) {
            throw new ApiError(403, 'FORBIDDEN', 'Seat does not belong to your account.');
          }
          if (seat.released_at || seat.revoked_at) {
            throw new ApiError(400, 'ALREADY_RELEASED', 'Seat has already been released or revoked.');
          }

          await client.query(
            `UPDATE public.licence_seat_allocation
             SET seat_allocation_status_id = 2, released_at = now(), release_reason = 'Released by Account Admin',
                 updated_at = now(), updated_by = $2
             WHERE id = $1`,
            [seatId, req.auth!.userId]
          );

          await client.query(
            `SELECT public.fn_write_audit_log('UPDATE', 'SUCCESS', 'USER', $1, 'ACCOUNT', $2, NULL, jsonb_build_object('event', 'SEAT_RELEASED', 'seat_id', $3::bigint), NULL, NULL)`,
            [seat.user_account_id, seat.account_id, seatId]
          );
        }
      );

      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

// ============================================================================
// 2. EMPLOYER: Sourcing Requests & Consultant Invitations (Rule 3)
// ============================================================================
workflowRouter.get(
  '/employer/sourcing-requests',
  requireAuth,
  requireRole('EMPLOYER', 'ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const isGlobal = req.auth!.roleCode === 'SYSTEM_ADMIN';
      const orgId = req.auth!.organisationId;
      const accountId = req.auth!.accountId;

      // Resolve scoped org IDs via talentra_admin first
      const orgIds = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, accountId, organisationId: orgId, roleCode: req.auth!.roleCode },
        async (client) => {
          const oRes = await client.query(
            `SELECT id FROM public.organisation
             WHERE deleted_at IS NULL
               AND ($1::boolean OR ($2::bigint IS NOT NULL AND id = $2) OR ($3::bigint IS NOT NULL AND account_id = $3))
             ORDER BY id ASC LIMIT 50`,
            [isGlobal, orgId, accountId]
          );
          return oRes.rows.map((r) => Number(r.id));
        }
      );

      if (!isGlobal && orgIds.length === 0) {
        res.json({ data: { sourcingRequests: [], jobs: [] } });
        return;
      }

      // Query sourcing_request & consultant_request via talentra_app (talentra_admin lacks grants)
      const srRows = await withRlsTransaction(
        { dbRole: 'talentra_app', userId: req.auth!.userId, roleCode: 'ADMIN' },
        async (client) => {
          const q = await client.query(
            `SELECT sr.id, sr.organisation_id, sr.job_requirement_id, sr.title, sr.request_description,
                    sr.required_candidate_count, sr.requested_at, sr.response_deadline,
                    srs.code AS status_code,
                    (SELECT count(*)::int FROM public.consultant_request cr WHERE cr.sourcing_request_id = sr.id AND cr.deleted_at IS NULL) AS invitation_count,
                    (SELECT string_agg(crs.code, ', ') FROM public.consultant_request cr JOIN public.consultant_request_status crs ON crs.id = cr.consultant_request_status_id WHERE cr.sourcing_request_id = sr.id AND cr.deleted_at IS NULL) AS invitation_statuses
             FROM public.sourcing_request sr
             JOIN public.sourcing_request_status srs ON srs.id = sr.sourcing_request_status_id
             WHERE sr.deleted_at IS NULL
               AND ($1::boolean OR sr.organisation_id = ANY($2::bigint[]))
             ORDER BY sr.id DESC
             LIMIT 40`,
            [isGlobal, orgIds]
          );
          return q.rows;
        }
      );

      // Enrich job titles & available org jobs via talentra_admin
      const jobs = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const jRes = await client.query(
            `SELECT id, reference_code, title, is_open_to_consultants, organisation_id
             FROM public.job_requirement
             WHERE deleted_at IS NULL AND job_status_id = 1
               AND ($1::boolean OR organisation_id = ANY($2::bigint[]))
             ORDER BY id DESC LIMIT 50`,
            [isGlobal, orgIds]
          );
          return jRes.rows;
        }
      );

      const jobMap = new Map(jobs.map((j) => [Number(j.id), j]));
      const enriched = srRows.map((sr) => ({
        ...sr,
        job_title: jobMap.get(Number(sr.job_requirement_id))?.title || `Job #${sr.job_requirement_id}`,
      }));

      res.json({ data: { sourcingRequests: enriched, jobs } });
    } catch (err) {
      next(err);
    }
  }
);

const createSourcingSchema = z.object({
  jobRequirementId: z.number().int().positive(),
  title: z.string().min(3).max(200),
  description: z.string().max(2000).optional(),
  requiredCandidateCount: z.number().int().min(1).max(100).default(3),
  consultantEmail: z.string().email().optional().or(z.literal('')),
});

workflowRouter.post(
  '/employer/sourcing-requests',
  requireAuth,
  requireRole('EMPLOYER', 'ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const parsed = createSourcingSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid sourcing request payload.');
      }
      const d = parsed.data;
      const isGlobal = req.auth!.roleCode === 'SYSTEM_ADMIN';

      // Verify job ownership & Rule 3 (is_open_to_consultants = true)
      const jobMeta = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, accountId: req.auth!.accountId, organisationId: req.auth!.organisationId, roleCode: req.auth!.roleCode },
        async (client) => {
          const jRes = await client.query(
            `SELECT jr.id, jr.title, jr.organisation_id, jr.is_open_to_consultants, o.account_id
             FROM public.job_requirement jr
             JOIN public.organisation o ON o.id = jr.organisation_id
             WHERE jr.id = $1 AND jr.deleted_at IS NULL LIMIT 1`,
            [d.jobRequirementId]
          );
          const j = jRes.rows[0];
          if (!j) throw new ApiError(404, 'JOB_NOT_FOUND', 'Job requirement not found.');
          if (!isGlobal && req.auth!.roleCode === 'EMPLOYER' && Number(j.organisation_id) !== Number(req.auth!.organisationId)) {
            throw new ApiError(403, 'FORBIDDEN', 'Job does not belong to your organisation.');
          }
          if (!isGlobal && req.auth!.roleCode === 'ACCOUNT_ADMIN' && Number(j.account_id) !== Number(req.auth!.accountId)) {
            throw new ApiError(403, 'FORBIDDEN', 'Job does not belong to your account.');
          }
          if (!j.is_open_to_consultants) {
            throw new ApiError(400, 'JOB_NOT_OPEN_TO_CONSULTANTS', 'Enable "Open to Consultants" on this job requirement before creating a sourcing request.');
          }

          let consultantUserId: number | null = null;
          if (d.consultantEmail && d.consultantEmail.trim()) {
            const cRes = await client.query(
              `SELECT ua.id FROM public.user_account ua
               JOIN public.user_role ur ON ur.user_account_id = ua.id AND ur.revoked_at IS NULL
               JOIN public.access_role ar ON ar.id = ur.access_role_id AND ar.code = 'CONSULTANT'
               WHERE lower(ua.login_email) = lower($1) AND ua.deleted_at IS NULL LIMIT 1`,
              [d.consultantEmail.trim()]
            );
            if (!cRes.rows[0]) {
              throw new ApiError(404, 'CONSULTANT_NOT_FOUND', 'No active CONSULTANT user found with that email.');
            }
            consultantUserId = Number(cRes.rows[0].id);
          }

          return {
            jobId: Number(j.id),
            jobTitle: String(j.title),
            organisationId: Number(j.organisation_id),
            consultantUserId,
          };
        }
      );

      // Insert sourcing_request, optional consultant_request, and notification via talentra_app
      const created = await withRlsTransaction(
        { dbRole: 'talentra_app', userId: req.auth!.userId, roleCode: 'ADMIN' },
        async (client) => {
          if (jobMeta.consultantUserId) {
            const openRes = await client.query(
              `SELECT cop.consultant_openness_status_id, cos.code AS status_code
               FROM public.consultant_openness_profile cop
               JOIN public.consultant_openness_status cos ON cos.id = cop.consultant_openness_status_id
               WHERE cop.consultant_user_account_id = $1 AND cop.deleted_at IS NULL LIMIT 1`,
              [jobMeta.consultantUserId]
            );
            if (openRes.rows[0] && String(openRes.rows[0].status_code).toUpperCase() === 'CLOSED') {
              throw new ApiError(400, 'CONSULTANT_CLOSED', 'This consultant is currently CLOSED to new invitations.');
            }
          }

          const srIns = await client.query(
            `INSERT INTO public.sourcing_request (
               organisation_id, job_requirement_id, requested_by_user_account_id,
               sourcing_request_status_id, title, request_description,
               required_candidate_count, requested_at, response_deadline, created_by, updated_by
             ) VALUES ($1, $2, $3, 1, $4, $5, $6, now(), now() + interval '14 days', $3, $3)
             RETURNING id, title, requested_at`,
            [
              jobMeta.organisationId,
              jobMeta.jobId,
              req.auth!.userId,
              d.title.trim(),
              d.description?.trim() || null,
              d.requiredCandidateCount,
            ]
          );
          const sourcingRequestId = Number(srIns.rows[0].id);

          let consultantRequestId: number | null = null;
          if (jobMeta.consultantUserId) {
            const crIns = await client.query(
              `INSERT INTO public.consultant_request (
                 sourcing_request_id, consultant_user_account_id, consultant_request_status_id,
                 offered_at, response_due_at, created_by, updated_by
               ) VALUES ($1, $2, 1, now(), now() + interval '7 days', $3, $3)
               RETURNING id`,
              [sourcingRequestId, jobMeta.consultantUserId, req.auth!.userId]
            );
            consultantRequestId = Number(crIns.rows[0].id);

            await client.query(
              `INSERT INTO public.notification (
                 recipient_user_account_id, notification_category_id, template_key, template_params,
                 priority_code, source_module_code, source_entity_type, source_entity_id,
                 idempotency_key, is_read, created_by, updated_by
               ) VALUES ($1, 1, 'CONSULTANT_INVITATION', jsonb_build_object('jobTitle', $2::text, 'sourcingTitle', $3::text),
                         'HIGH', 'SOURCING', 'CONSULTANT_REQUEST', $4, $5, false, $6, $6)`,
              [jobMeta.consultantUserId, jobMeta.jobTitle, d.title.trim(), consultantRequestId, crypto.randomUUID(), req.auth!.userId]
            );
          }

          return { sourcingRequestId, consultantRequestId };
        }
      );

      // Write audit log via talentra_admin
      await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          await client.query(
            `SELECT public.fn_write_audit_log('CREATE', 'SUCCESS', 'JOB', $1, NULL, NULL, NULL, jsonb_build_object('event', 'SOURCING_REQUEST_CREATED', 'sourcing_request_id', $2::bigint, 'consultant_request_id', $3::bigint), NULL, NULL)`,
            [jobMeta.jobId, created.sourcingRequestId, created.consultantRequestId]
          );
        }
      );

      res.status(201).json({ data: created });
    } catch (err) {
      next(err);
    }
  }
);

// ============================================================================
// 3. JOB OFFERS WORKFLOW (EMPLOYER -> CANDIDATE)
// ============================================================================
const createOfferSchema = z.object({
  offeredSalary: z.number().positive(),
  expiryDays: z.number().int().min(1).max(90).default(14),
  proposedJoinDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

workflowRouter.post(
  '/applications/:id/offer',
  requireAuth,
  requireRole('EMPLOYER', 'ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const appId = Number(req.params.id);
      const parsed = createOfferSchema.safeParse(req.body);
      if (!Number.isInteger(appId) || appId <= 0 || !parsed.success) {
        throw new ApiError(400, 'VALIDATION_ERROR', parsed.error?.issues[0]?.message || 'Invalid offer payload.');
      }
      const d = parsed.data;
      const isGlobal = req.auth!.roleCode === 'SYSTEM_ADMIN';

      const created = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, accountId: req.auth!.accountId, organisationId: req.auth!.organisationId, roleCode: req.auth!.roleCode },
        async (client) => {
          const appRes = await client.query(
            `SELECT ja.id, ja.application_status_id, jr.title AS job_title, jr.organisation_id,
                    o.account_id, cp.user_account_id AS candidate_user_id
             FROM public.job_application ja
             JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
             JOIN public.organisation o ON o.id = jr.organisation_id
             JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
             WHERE ja.id = $1 AND ja.deleted_at IS NULL LIMIT 1`,
            [appId]
          );
          const app = appRes.rows[0];
          if (!app) throw new ApiError(404, 'NOT_FOUND', 'Application not found.');
          if (!isGlobal && req.auth!.roleCode === 'EMPLOYER' && Number(app.organisation_id) !== Number(req.auth!.organisationId)) {
            throw new ApiError(403, 'FORBIDDEN', 'Application does not belong to your organisation.');
          }
          if (!isGlobal && req.auth!.roleCode === 'ACCOUNT_ADMIN' && Number(app.account_id) !== Number(req.auth!.accountId)) {
            throw new ApiError(403, 'FORBIDDEN', 'Application does not belong to your account.');
          }

          const offIns = await client.query(
            `INSERT INTO public.application_offer (
               job_application_id, offer_status_id, offered_salary, currency_id,
               offer_date, expiry_date, proposed_join_date, is_active, created_by, updated_by
             ) VALUES ($1, 2, $2, 1, CURRENT_DATE, CURRENT_DATE + ($3::int * interval '1 day'), $4::date, true, $5, $5)
             RETURNING id, offered_salary, offer_date, expiry_date`,
            [appId, d.offeredSalary, d.expiryDays, d.proposedJoinDate ?? null, req.auth!.userId]
          );

          const offeredStatus = await client.query(`SELECT id FROM public.application_status WHERE code = 'OFFERED' LIMIT 1`);
          if (offeredStatus.rows[0]) {
            await client.query(
              `UPDATE public.job_application SET application_status_id = $1, updated_at = now(), updated_by = $2 WHERE id = $3`,
              [offeredStatus.rows[0].id, req.auth!.userId, appId]
            );
            await client.query(
              `INSERT INTO public.application_status_history (
                 job_application_id, previous_status_id, new_status_id, remarks, changed_at, created_at, created_by
               ) VALUES ($1, $2, $3, 'Formal job offer extended', now(), now(), $4)`,
              [appId, app.application_status_id, offeredStatus.rows[0].id, req.auth!.userId]
            );
          }

          await client.query(
            `SELECT public.fn_write_audit_log('CREATE', 'SUCCESS', 'APPLICATION', $1, NULL, NULL, NULL, jsonb_build_object('event', 'OFFER_EXTENDED', 'offer_id', $2::bigint, 'salary', $3::numeric), NULL, NULL)`,
            [appId, offIns.rows[0].id, d.offeredSalary]
          );

          return {
            offer: offIns.rows[0],
            candidateUserId: app.candidate_user_id,
            jobTitle: String(app.job_title),
          };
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
             ) VALUES ($1, 1, 'OFFER_EXTENDED', jsonb_build_object('jobTitle', $2::text, 'salary', $3::numeric),
                       'HIGH', 'JOBS', 'APPLICATION_OFFER', $4, $5, false, $6, $6)`,
            [created.candidateUserId, created.jobTitle, d.offeredSalary, created.offer.id, crypto.randomUUID(), req.auth!.userId]
          );
        }
      );

      res.status(201).json({ data: created.offer });
    } catch (err) {
      next(err);
    }
  }
);

workflowRouter.get(
  '/candidate/offers',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const isGlobal = req.auth!.roleCode === 'SYSTEM_ADMIN';
      const rows = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const q = await client.query(
            `SELECT ao.id, ao.job_application_id, ao.offered_salary, ao.offer_date, ao.expiry_date,
                    ao.proposed_join_date, os.code AS status_code, os.name AS status_name,
                    jr.title AS job_title, COALESCE(o.display_name, o.organisation_name) AS organisation_name
             FROM public.application_offer ao
             JOIN public.offer_status os ON os.id = ao.offer_status_id
             JOIN public.job_application ja ON ja.id = ao.job_application_id
             JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
             JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
             JOIN public.organisation o ON o.id = jr.organisation_id
             WHERE ao.deleted_at IS NULL
               AND ($1::boolean OR cp.user_account_id = $2)
             ORDER BY ao.id DESC
             LIMIT 30`,
            [isGlobal, userId]
          );
          return q.rows;
        }
      );
      res.json({ rows });
    } catch (err) {
      next(err);
    }
  }
);

const offerRespondSchema = z.object({ decision: z.enum(['ACCEPTED', 'DECLINED']) });

workflowRouter.post(
  '/candidate/offers/:id/respond',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER'),
  async (req, res, next) => {
    try {
      const offerId = Number(req.params.id);
      const parsed = offerRespondSchema.safeParse(req.body);
      if (!Number.isInteger(offerId) || offerId <= 0 || !parsed.success) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Valid offer ID and decision (ACCEPTED or DECLINED) required.');
      }
      const userId = req.auth!.userId;
      const isAccept = parsed.data.decision === 'ACCEPTED';

      await withRlsTransaction(
        { dbRole: 'talentra_admin', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const oRes = await client.query(
            `SELECT ao.id, ao.job_application_id, os.code AS status_code, ja.application_status_id
             FROM public.application_offer ao
             JOIN public.offer_status os ON os.id = ao.offer_status_id
             JOIN public.job_application ja ON ja.id = ao.job_application_id
             JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
             WHERE ao.id = $1 AND cp.user_account_id = $2 AND ao.deleted_at IS NULL LIMIT 1`,
            [offerId, userId]
          );
          const off = oRes.rows[0];
          if (!off) throw new ApiError(404, 'NOT_FOUND', 'Offer not found.');
          if (String(off.status_code) !== 'EXTENDED') {
            throw new ApiError(400, 'OFFER_ALREADY_DECIDED', `Offer is already in ${off.status_code} status.`);
          }

          const newOfferStatusId = isAccept ? 3 : 4;
          await client.query(
            `UPDATE public.application_offer SET offer_status_id = $1, is_active = $2, updated_at = now(), updated_by = $3 WHERE id = $4`,
            [newOfferStatusId, isAccept, userId, offerId]
          );

          if (isAccept) {
            const hiredSt = await client.query(`SELECT id FROM public.application_status WHERE code = 'HIRED' LIMIT 1`);
            if (hiredSt.rows[0]) {
              await client.query(
                `UPDATE public.job_application SET application_status_id = $1, updated_at = now(), updated_by = $2 WHERE id = $3`,
                [hiredSt.rows[0].id, userId, off.job_application_id]
              );
              await client.query(
                `INSERT INTO public.application_status_history (
                   job_application_id, previous_status_id, new_status_id, remarks, changed_at, created_at, created_by
                 ) VALUES ($1, $2, $3, 'Offer accepted by candidate', now(), now(), $4)`,
                [off.job_application_id, off.application_status_id, hiredSt.rows[0].id, userId]
              );
            }
          }

          await client.query(
            `SELECT public.fn_write_audit_log('UPDATE', 'SUCCESS', 'APPLICATION', $1, NULL, NULL, NULL, jsonb_build_object('event', 'OFFER_RESPONDED', 'offer_id', $2::bigint, 'decision', $3::text), NULL, NULL)`,
            [off.job_application_id, offerId, parsed.data.decision]
          );
        }
      );

      res.json({ ok: true, decision: parsed.data.decision });
    } catch (err) {
      next(err);
    }
  }
);
