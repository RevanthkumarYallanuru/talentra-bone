import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { withRlsTransaction } from '../config/db.js';
import { requireAuth, requireRole } from '../middleware/authMiddleware.js';
import { ApiError } from '../types/auth.js';

export const recruiterWorkflowRouter = Router();

// Helper: verify Employer (HIRING_MANAGER) owns job's organisation_id, OR Recruiter holds BOTH active organisation_recruiter & job_recruiter_assignment, OR SYSTEM_ADMIN
async function assertApplicationAccess(
  client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> },
  appId: number,
  userId: number,
  roleCode: string,
  organisationId: number | null
) {
  const res = await client.query(
    `SELECT ja.id, ja.job_requirement_id, ja.candidate_profile_id, ja.resume_version_id,
            ja.application_status_id, ja.cover_letter, ja.applied_at,
            jr.title AS job_title, o.id AS organisation_id, o.account_id AS org_account_id,
            COALESCE(o.display_name, o.organisation_name) AS org_name,
            cp.user_account_id AS candidate_user_id
     FROM public.job_application ja
     JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
     JOIN public.organisation o ON o.id = jr.organisation_id
     JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
     WHERE ja.id = $1 AND ja.deleted_at IS NULL LIMIT 1`,
    [appId]
  );
  const app = res.rows[0];
  if (!app) throw new ApiError(404, 'NOT_FOUND', 'Application not found.');

  if (roleCode === 'SYSTEM_ADMIN') return app;

  const blk = await client.query(
    `SELECT public.fn_is_blocked_by_user($1, $2, $3) AS blocked`,
    [app.candidate_user_id, userId, app.organisation_id]
  );
  if (blk.rows[0]?.blocked) {
    throw new ApiError(403, 'CANDIDATE_BLOCKED', 'Access denied due to candidate privacy/block settings.');
  }

  if (roleCode === 'HIRING_MANAGER') {
    if (!organisationId || Number(app.organisation_id) !== Number(organisationId)) {
      throw new ApiError(403, 'FORBIDDEN', 'Application does not belong to your assigned organisation.');
    }
    return app;
  }

  if (roleCode === 'RECRUITER') {
    const jra = await client.query(
      `SELECT 1
       FROM public.job_recruiter_assignment jra
       JOIN public.organisation_recruiter orec
         ON orec.organisation_id = $3
        AND orec.recruiter_user_account_id = jra.recruiter_user_id
        AND orec.revoked_at IS NULL AND orec.valid_from <= now() AND (orec.valid_to IS NULL OR orec.valid_to > now())
       WHERE jra.job_requirement_id = $1 AND jra.recruiter_user_id = $2
         AND jra.effective_from <= now() AND (jra.effective_to IS NULL OR jra.effective_to > now())
       LIMIT 1`,
      [app.job_requirement_id, userId, app.organisation_id]
    );
    if (!jra.rows[0]) {
      throw new ApiError(403, 'FORBIDDEN', 'Active recruiter-to-organisation membership and job assignment are required.');
    }
    return app;
  }

  throw new ApiError(403, 'FORBIDDEN', 'Account Admin does not have direct candidate pipeline access; switch to an Employer or Recruiter role.');
}

// 1. Recruiter Applicant Detail (structured profile + resume + notes + confidential feedback + timeline)
recruiterWorkflowRouter.get(
  '/recruiter/applications/:id',
  requireAuth,
  requireRole('RECRUITER', 'HIRING_MANAGER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const appId = Number(req.params.id);
      const data = await withRlsTransaction(
        {
          dbRole: 'talentra_admin',
          userId: req.auth!.userId,
          accountId: req.auth!.accountId,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          const app = await assertApplicationAccess(
            client, appId, req.auth!.userId, req.auth!.roleCode, req.auth!.organisationId
          );
          const candId = Number(app.candidate_profile_id);

          const [cand, skills, edu, exp, projects, resume, timeline, notes, interviews] = await Promise.all([
            client.query(
              `SELECT id, full_name, headline, professional_summary, total_experience_yrs, is_open_to_work
               FROM public.candidate_profile WHERE id = $1`,
              [candId]
            ),
            client.query(
              `SELECT s.name AS skill_name, cs.years_experience, pl.name AS proficiency_name
               FROM public.candidate_skill cs
               JOIN public.skill s ON s.id = cs.skill_id
               LEFT JOIN public.proficiency_level pl ON pl.id = cs.proficiency_level_id
               WHERE cs.candidate_profile_id = $1 AND cs.deleted_at IS NULL`,
              [candId]
            ),
            client.query(
              `SELECT institution_name, field_of_study, start_date, end_date, is_current, grade_value
               FROM public.candidate_education WHERE candidate_profile_id = $1 AND deleted_at IS NULL
               ORDER BY start_date DESC NULLS LAST`,
              [candId]
            ),
            client.query(
              `SELECT employer_name, job_title, start_date, end_date, is_current, responsibilities
               FROM public.candidate_work_experience WHERE candidate_profile_id = $1 AND deleted_at IS NULL
               ORDER BY is_current DESC, start_date DESC`,
              [candId]
            ),
            client.query(
              `SELECT project_title, role_played, description, project_url, repo_url, outcome_summary
               FROM public.profile_project WHERE candidate_profile_id = $1 AND deleted_at IS NULL`,
              [candId]
            ),
            app.resume_version_id
              ? client.query(
                  `SELECT rv.id AS version_id, rv.version_number, rv.file_size_bytes, cr.title, ft.code AS file_type_code
                   FROM public.resume_version rv
                   JOIN public.candidate_resume cr ON cr.id = rv.candidate_resume_id
                   LEFT JOIN public.file_type ft ON ft.id = rv.file_type_id
                   WHERE rv.id = $1`,
                  [app.resume_version_id]
                )
              : Promise.resolve({ rows: [] }),
            client.query(
              `SELECT ash.id, ash.changed_at, ash.remarks, ns.code AS status_code, ns.name AS status_name
               FROM public.application_status_history ash
               JOIN public.application_status ns ON ns.id = ash.new_status_id
               WHERE ash.job_application_id = $1 ORDER BY ash.changed_at ASC`,
              [appId]
            ),
            client.query(
              `SELECT an.id, an.note_body, an.created_at, ua.display_name AS author_name
               FROM public.application_note an
               LEFT JOIN public.user_account ua ON ua.id = an.created_by
               WHERE an.job_application_id = $1 AND an.deleted_at IS NULL
               ORDER BY an.id DESC`,
              [appId]
            ),
            client.query(
              `SELECT ai.id, ai.scheduled_at, ai.source_timezone, ai.duration_minutes,
                      ai.meeting_link_or_loc, ai.instructions, im.name AS mode_name,
                      ir.name AS round_name, ist.code AS status_code, ist.name AS status_name,
                      COALESCE(json_agg(json_build_object(
                        'rating', inf.rating, 'strengths', inf.strengths, 'concerns', inf.concerns,
                        'recommendation_id', inf.recommendation_id, 'submitted_at', inf.submitted_at
                      )) FILTER (WHERE inf.id IS NOT NULL), '[]'::json) AS feedback
               FROM public.application_interview ai
               JOIN public.interview_mode im ON im.id = ai.interview_mode_id
               JOIN public.interview_round ir ON ir.id = ai.interview_round_id
               JOIN public.interview_status ist ON ist.id = ai.interview_status_id
               LEFT JOIN public.interview_feedback inf ON inf.application_interview_id = ai.id
               WHERE ai.job_application_id = $1 AND ai.deleted_at IS NULL
               GROUP BY ai.id, im.name, ir.name, ist.code, ist.name
               ORDER BY ai.scheduled_at DESC`,
              [appId]
            ),
          ]);

          return {
            application: app,
            candidate: cand.rows[0],
            skills: skills.rows,
            education: edu.rows,
            experience: exp.rows,
            projects: projects.rows,
            resume: resume.rows[0] || null,
            timeline: timeline.rows,
            internalNotes: notes.rows,
            interviews: interviews.rows,
          };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// 2. Add internal recruiter note (strictly confidential, never exposed to candidates)
const noteSchema = z.object({ noteBody: z.string().min(2).max(2000) });

recruiterWorkflowRouter.post(
  '/recruiter/applications/:id/notes',
  requireAuth,
  requireRole('RECRUITER', 'HIRING_MANAGER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const appId = Number(req.params.id);
      const parsed = noteSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid note');
      const data = await withRlsTransaction(
        {
          dbRole: 'talentra_admin',
          userId: req.auth!.userId,
          accountId: req.auth!.accountId,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          await assertApplicationAccess(client, appId, req.auth!.userId, req.auth!.roleCode, req.auth!.organisationId);
          const ins = await client.query(
            `INSERT INTO public.application_note (job_application_id, note_visibility_id, note_body, created_by, updated_by)
             VALUES ($1, 1, $2, $3, $3) RETURNING id, note_body, created_at`,
            [appId, parsed.data.noteBody.trim(), req.auth!.userId]
          );
          return ins.rows[0];
        }
      );
      res.status(201).json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// 3. Schedule Interview + notify candidate
const scheduleInterviewSchema = z.object({
  jobApplicationId: z.number().int().positive(),
  interviewRoundId: z.number().int().min(1).max(4).default(1),
  interviewModeId: z.number().int().min(1).max(3).default(1),
  scheduledAt: z.string(),
  sourceTimezone: z.string().min(2).max(60).default('Asia/Kolkata'),
  durationMinutes: z.number().int().min(15).max(240).default(45),
  meetingLinkOrLoc: z.string().max(500).optional(),
  instructions: z.string().max(2000).optional(),
});

recruiterWorkflowRouter.post(
  '/recruiter/interviews',
  requireAuth,
  requireRole('RECRUITER', 'HIRING_MANAGER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const parsed = scheduleInterviewSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid interview');
      const d = parsed.data;
      const created = await withRlsTransaction(
        {
          dbRole: 'talentra_admin',
          userId: req.auth!.userId,
          accountId: req.auth!.accountId,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          const app = await assertApplicationAccess(client, d.jobApplicationId, req.auth!.userId, req.auth!.roleCode, req.auth!.organisationId);
          const ins = await client.query(
            `INSERT INTO public.application_interview (
               job_application_id, interview_round_id, interview_mode_id, interview_status_id,
               scheduled_at, source_timezone, duration_minutes, meeting_link_or_loc, instructions,
               created_by, updated_by
             ) VALUES ($1, $2, $3, 1, $4::timestamptz, $5, $6, $7, $8, $9, $9)
             RETURNING id, scheduled_at`,
            [d.jobApplicationId, d.interviewRoundId, d.interviewModeId, d.scheduledAt, d.sourceTimezone, d.durationMinutes, d.meetingLinkOrLoc ?? null, d.instructions ?? null, req.auth!.userId]
          );
          const interviewId = Number(ins.rows[0].id);

          // Notify candidate
          await client.query(
            `INSERT INTO public.notification (
               recipient_user_account_id, notification_category_id, template_key, template_params,
               priority_code, source_module_code, source_entity_type, source_entity_id,
               idempotency_key, is_read, created_by, updated_by
             ) VALUES ($1, 1, 'INTERVIEW_SCHEDULED', jsonb_build_object('jobTitle', $2::text, 'scheduledAt', $3::text),
                       'HIGH', 'INTERVIEWS', 'APPLICATION_INTERVIEW', $4, $5, false, $6, $6)`,
            [app.candidate_user_id, String(app.job_title), d.scheduledAt, interviewId, crypto.randomUUID(), req.auth!.userId]
          );
          return { interviewId, scheduledAt: ins.rows[0].scheduled_at };
        }
      );
      res.status(201).json({ data: created });
    } catch (err) {
      next(err);
    }
  }
);

// 4. Reschedule / Update / Cancel / Complete Interview + notify candidate
const updateInterviewSchema = z.object({
  scheduledAt: z.string().optional(),
  meetingLinkOrLoc: z.string().max(500).optional(),
  instructions: z.string().max(2000).optional(),
  interviewStatusId: z.number().int().min(1).max(3).optional(), // 1=SCHEDULED, 2=COMPLETED, 3=CANCELLED
});

recruiterWorkflowRouter.patch(
  '/recruiter/interviews/:id',
  requireAuth,
  requireRole('RECRUITER', 'HIRING_MANAGER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const interviewId = Number(req.params.id);
      const parsed = updateInterviewSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid update');
      const d = parsed.data;
      const isAdmin = req.auth!.roleCode === 'SYSTEM_ADMIN';

      await withRlsTransaction(
        {
          dbRole: isAdmin ? 'talentra_admin' : 'talentra_app',
          userId: req.auth!.userId,
          accountId: req.auth!.accountId,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          const ivRes = await client.query(`SELECT job_application_id FROM public.application_interview WHERE id = $1 AND deleted_at IS NULL`, [interviewId]);
          if (!ivRes.rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Interview not found.');
          const app = await assertApplicationAccess(client, Number(ivRes.rows[0].job_application_id), req.auth!.userId, req.auth!.roleCode, req.auth!.organisationId);

          await client.query(
            `UPDATE public.application_interview
             SET scheduled_at = COALESCE($2::timestamptz, scheduled_at),
                 meeting_link_or_loc = COALESCE($3, meeting_link_or_loc),
                 instructions = COALESCE($4, instructions),
                 interview_status_id = COALESCE($5, interview_status_id),
                 updated_at = now(), updated_by = $6
             WHERE id = $1`,
            [interviewId, d.scheduledAt ?? null, d.meetingLinkOrLoc ?? null, d.instructions ?? null, d.interviewStatusId ?? null, req.auth!.userId]
          );

          const tmpl = d.interviewStatusId === 3 ? 'INTERVIEW_CANCELLED' : d.scheduledAt ? 'INTERVIEW_RESCHEDULED' : 'INTERVIEW_UPDATED';
          await client.query(
            `INSERT INTO public.notification (
               recipient_user_account_id, notification_category_id, template_key, template_params,
               priority_code, source_module_code, source_entity_type, source_entity_id,
               idempotency_key, is_read, created_by, updated_by
             ) VALUES ($1, 1, $2, jsonb_build_object('jobTitle', $3::text),
                       'HIGH', 'INTERVIEWS', 'APPLICATION_INTERVIEW', $4, $5, false, $6, $6)`,
            [app.candidate_user_id, tmpl, String(app.job_title), interviewId, crypto.randomUUID(), req.auth!.userId]
          );
        }
      );
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

// 5. Submit confidential interview feedback (never exposed to candidates)
const feedbackSchema = z.object({
  rating: z.number().min(1).max(5),
  recommendationId: z.number().int().min(1).max(3), // 1=STRONG_HIRE, 2=HIRE, 3=NO_HIRE
  strengths: z.string().max(1000).optional(),
  concerns: z.string().max(1000).optional(),
});

recruiterWorkflowRouter.post(
  '/recruiter/interviews/:id/feedback',
  requireAuth,
  requireRole('RECRUITER', 'HIRING_MANAGER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const interviewId = Number(req.params.id);
      const parsed = feedbackSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid feedback');
      const d = parsed.data;
      const isAdmin = req.auth!.roleCode === 'SYSTEM_ADMIN';

      await withRlsTransaction(
        {
          dbRole: isAdmin ? 'talentra_admin' : 'talentra_app',
          userId: req.auth!.userId,
          accountId: req.auth!.accountId,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          const ivRes = await client.query(`SELECT job_application_id FROM public.application_interview WHERE id = $1 AND deleted_at IS NULL`, [interviewId]);
          if (!ivRes.rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Interview not found.');
          await assertApplicationAccess(client, Number(ivRes.rows[0].job_application_id), req.auth!.userId, req.auth!.roleCode, req.auth!.organisationId);

          await client.query(
            `INSERT INTO public.interview_feedback (
               application_interview_id, interviewer_user_id, rating, recommendation_id,
               strengths, concerns, submitted_at, created_by, updated_by
             ) VALUES ($1, $2, $3, $4, $5, $6, now(), $2, $2)`,
            [interviewId, req.auth!.userId, d.rating, d.recommendationId, d.strengths ?? null, d.concerns ?? null]
          );
        }
      );
      res.status(201).json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

// 6. Centralized Notifications (strictly recipient_user_account_id = req.auth.userId)
recruiterWorkflowRouter.get('/notifications', requireAuth, async (req, res, next) => {
  try {
    const userId = req.auth!.userId;
    const data = await withRlsTransaction(
      { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
      async (client) => {
        const [rowsRes, unreadRes] = await Promise.all([
          client.query(
            `SELECT id, template_key, template_params, priority_code, source_module_code,
                    source_entity_type, source_entity_id, is_read, read_at, created_at
             FROM public.notification
             WHERE recipient_user_account_id = $1
             ORDER BY id DESC LIMIT 50`,
            [userId]
          ),
          client.query(
            `SELECT count(*)::int AS cnt FROM public.notification
             WHERE recipient_user_account_id = $1 AND is_read = false`,
            [userId]
          ),
        ]);
        return { rows: rowsRes.rows, unreadCount: unreadRes.rows[0]?.cnt ?? 0 };
      }
    );
    res.json({ data });
  } catch (err) {
    next(err);
  }
});

recruiterWorkflowRouter.get('/notifications/unread-count', requireAuth, async (req, res, next) => {
  try {
    const userId = req.auth!.userId;
    const count = await withRlsTransaction(
      { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
      async (client) => {
        const r = await client.query(
          `SELECT count(*)::int AS cnt FROM public.notification
           WHERE recipient_user_account_id = $1 AND is_read = false`,
          [userId]
        );
        return r.rows[0]?.cnt ?? 0;
      }
    );
    res.json({ unreadCount: count });
  } catch (err) {
    next(err);
  }
});

recruiterWorkflowRouter.patch('/notifications/:id/read', requireAuth, async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    const userId = req.auth!.userId;
    await withRlsTransaction(
      { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
      async (client) => {
        await client.query(
          `UPDATE public.notification SET is_read = true, read_at = now(), updated_at = now(), updated_by = $2
           WHERE id = $1 AND recipient_user_account_id = $2`,
          [id, userId]
        );
      }
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

recruiterWorkflowRouter.post('/notifications/mark-all-read', requireAuth, async (req, res, next) => {
  try {
    const userId = req.auth!.userId;
    await withRlsTransaction(
      { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
      async (client) => {
        await client.query(
          `UPDATE public.notification SET is_read = true, read_at = now(), updated_at = now(), updated_by = $1
           WHERE recipient_user_account_id = $1 AND is_read = false`,
          [userId]
        );
      }
    );
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
