import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import type { PoolClient } from 'pg';
import { withRlsTransaction } from '../config/db.js';
import { requireAuth, requireRole } from '../middleware/authMiddleware.js';
import { ApiError } from '../types/auth.js';

export const candidatePortalRouter = Router();

const RESUME_UPLOAD_DIR = path.resolve(process.cwd(), 'uploads', 'resumes');
const MAX_RESUME_BYTES = 5 * 1024 * 1024; // 5 MB

const ALLOWED_RESUME_TYPES: Record<string, { code: string; ext: string; mime: string }> = {
  'application/pdf': { code: 'PDF', ext: '.pdf', mime: 'application/pdf' },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
    code: 'DOCX',
    ext: '.docx',
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  },
  'application/msword': { code: 'DOCX', ext: '.doc', mime: 'application/msword' },
  'text/plain': { code: 'TXT', ext: '.txt', mime: 'text/plain' },
};

// Helper: ensure authenticated user owns a candidate_profile row (creates one on first use)
async function getOrCreateCandidateProfileId(client: PoolClient, userId: number): Promise<number> {
  const existing = await client.query(
    `SELECT id FROM public.candidate_profile WHERE user_account_id = $1 AND deleted_at IS NULL LIMIT 1`,
    [userId]
  );
  if (existing.rows[0]?.id) return Number(existing.rows[0].id);

  const uRes = await client.query(`SELECT display_name FROM public.user_account WHERE id = $1 LIMIT 1`, [userId]);
  const fullName = uRes.rows[0]?.display_name || 'Talentra Candidate';
  // pol_candidate_profile_insert_self_only checks lowercase 'candidate'/'admin'/'super_admin'
  // and enforces user_account_id = app.current_user_id.
  const prevRoleRes = await client.query(`SELECT current_setting('app.current_role', true) AS role`);
  const prevRole = String(prevRoleRes.rows[0]?.role ?? '');
  const needsRoleOverride = !['candidate', 'admin', 'super_admin'].includes(prevRole);
  if (needsRoleOverride) {
    await client.query(`SELECT set_config('app.current_role', 'candidate', true)`);
  }
  const ins = await client.query(
    `INSERT INTO public.candidate_profile (
       user_account_id, full_name, profile_visibility_id, profile_status_id, is_open_to_work, created_by, updated_by
     ) VALUES ($1, $2, 1, 1, true, $1, $1)
     RETURNING id`,
    [userId, fullName]
  );
  if (needsRoleOverride) {
    await client.query(`SELECT set_config('app.current_role', $1, true)`, [prevRole]);
  }
  return Number(ins.rows[0].id);
}

// Single authoritative backend profile completion calculation
export interface CompletionSection {
  key: string;
  label: string;
  weight: number;
  completed: boolean;
  missing: string[];
}

async function computeProfileCompletion(client: PoolClient, profileId: number) {
  const q = await client.query(
    `SELECT
       cp.full_name, cp.headline, cp.professional_summary, cp.total_experience_yrs,
       (SELECT count(*)::int FROM public.candidate_education e WHERE e.candidate_profile_id = cp.id AND e.deleted_at IS NULL) AS edu_cnt,
       (SELECT count(*)::int FROM public.candidate_skill s WHERE s.candidate_profile_id = cp.id AND s.deleted_at IS NULL) AS skill_cnt,
       (SELECT count(*)::int FROM public.candidate_work_experience w WHERE w.candidate_profile_id = cp.id AND w.deleted_at IS NULL) AS exp_cnt,
       (SELECT count(*)::int FROM public.profile_project p WHERE p.candidate_profile_id = cp.id AND p.deleted_at IS NULL) AS proj_cnt,
       (SELECT count(*)::int FROM public.candidate_work_preference pr WHERE pr.candidate_profile_id = cp.id AND pr.deleted_at IS NULL) AS pref_cnt,
       (SELECT count(*)::int FROM public.candidate_resume r WHERE r.candidate_profile_id = cp.id AND r.deleted_at IS NULL) AS resume_cnt
     FROM public.candidate_profile cp
     WHERE cp.id = $1`,
    [profileId]
  );
  const row = q.rows[0];
  if (!row) return { percentage: 0, sections: [] as CompletionSection[], recommendations: [] as string[] };

  const sections: CompletionSection[] = [
    {
      key: 'basic',
      label: 'Basic Info & Headline',
      weight: 20,
      completed: Boolean(row.full_name && row.headline && String(row.headline).trim().length >= 3),
      missing: [!row.full_name ? 'Full name' : null, !row.headline ? 'Professional headline' : null].filter(Boolean) as string[],
    },
    {
      key: 'summary',
      label: 'Professional Summary',
      weight: 15,
      completed: Boolean(row.professional_summary && String(row.professional_summary).trim().length >= 20),
      missing: [!row.professional_summary ? 'About / professional summary (20+ chars)' : null].filter(Boolean) as string[],
    },
    {
      key: 'education',
      label: 'Education',
      weight: 15,
      completed: Number(row.edu_cnt) > 0,
      missing: Number(row.edu_cnt) === 0 ? ['Add at least one education record'] : [],
    },
    {
      key: 'skills',
      label: 'Skills',
      weight: 15,
      completed: Number(row.skill_cnt) >= 3,
      missing: Number(row.skill_cnt) < 3 ? [`Add at least ${3 - Number(row.skill_cnt)} more skill(s)`] : [],
    },
    {
      key: 'experience',
      label: 'Work Experience',
      weight: 10,
      completed: Number(row.exp_cnt) > 0,
      missing: Number(row.exp_cnt) === 0 ? ['Add work experience or internship'] : [],
    },
    {
      key: 'projects',
      label: 'Projects',
      weight: 5,
      completed: Number(row.proj_cnt) > 0,
      missing: Number(row.proj_cnt) === 0 ? ['Add a portfolio project'] : [],
    },
    {
      key: 'preferences',
      label: 'Career Preferences',
      weight: 5,
      completed: Number(row.pref_cnt) > 0,
      missing: Number(row.pref_cnt) === 0 ? ['Set expected salary, work mode & notice period'] : [],
    },
    {
      key: 'resume',
      label: 'Resume',
      weight: 15,
      completed: Number(row.resume_cnt) > 0,
      missing: Number(row.resume_cnt) === 0 ? ['Upload your latest PDF/DOCX resume'] : [],
    },
  ];

  const percentage = sections.reduce((sum, s) => sum + (s.completed ? s.weight : 0), 0);
  const recommendations = sections.filter((s) => !s.completed).map((s) => s.missing[0] || `Complete ${s.label}`);
  return { percentage, sections, recommendations };
}

// 1. Master-data lookups for profile editor
candidatePortalRouter.get('/candidate/lookups', requireAuth, async (req, res, next) => {
  try {
    const q = typeof req.query.skillSearch === 'string' ? req.query.skillSearch.trim() : '';
    const data = await withRlsTransaction(
      { dbRole: 'talentra_app', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
      async (client) => {
        const [qual, prof, emp, work, skills] = await Promise.all([
          client.query(`SELECT id, code, name FROM public.qualification ORDER BY id`),
          client.query(`SELECT id, code, name FROM public.proficiency_level ORDER BY id`),
          client.query(`SELECT id, code, name FROM public.employment_type ORDER BY id`),
          client.query(`SELECT id, code, name FROM public.work_type ORDER BY id`),
          client.query(
            `SELECT id, name FROM public.skill
             WHERE ($1 = '' OR name ILIKE '%' || $1 || '%')
             ORDER BY
               CASE
                 WHEN $1 = '' THEN 0
                 WHEN lower(name) = lower($1) THEN 0
                 WHEN lower(name) LIKE lower($1) || '%' THEN 1
                 ELSE 2
               END,
               length(name) ASC,
               name ASC
             LIMIT 25`,
            [q]
          ),
        ]);
        return {
          qualifications: qual.rows,
          proficiencyLevels: prof.rows,
          employmentTypes: emp.rows,
          workTypes: work.rows,
          skills: skills.rows,
        };
      }
    );
    res.json({ data });
  } catch (err) {
    next(err);
  }
});

// 2. Full candidate profile + completion
candidatePortalRouter.get(
  '/candidate/full-profile',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const data = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode === 'SYSTEM_ADMIN' ? 'SYSTEM_ADMIN' : 'CANDIDATE' },
        async (client) => {
          const profileId = await getOrCreateCandidateProfileId(client, userId);
          const [pRes, eduRes, skillRes, expRes, projRes, prefRes, resumeRes, completion] = await Promise.all([
            client.query(
              `SELECT cp.id, cp.full_name, cp.headline, cp.professional_summary, cp.total_experience_yrs,
                      cp.is_open_to_work, cp.updated_at
               FROM public.candidate_profile cp WHERE cp.id = $1`,
              [profileId]
            ),
            client.query(
              `SELECT e.id, e.qualification_id, q.name AS qualification_name, e.institution_name,
                      e.field_of_study, e.start_date, e.end_date, e.is_current, e.grade_value
               FROM public.candidate_education e
               LEFT JOIN public.qualification q ON q.id = e.qualification_id
               WHERE e.candidate_profile_id = $1 AND e.deleted_at IS NULL
               ORDER BY e.start_date DESC NULLS LAST, e.id DESC`,
              [profileId]
            ),
            client.query(
              `SELECT cs.id, cs.skill_id, s.name AS skill_name, cs.proficiency_level_id,
                      pl.name AS proficiency_name, cs.years_experience, cs.last_used_year
               FROM public.candidate_skill cs
               JOIN public.skill s ON s.id = cs.skill_id
               LEFT JOIN public.proficiency_level pl ON pl.id = cs.proficiency_level_id
               WHERE cs.candidate_profile_id = $1 AND cs.deleted_at IS NULL
               ORDER BY cs.years_experience DESC NULLS LAST, s.name ASC`,
              [profileId]
            ),
            client.query(
              `SELECT w.id, w.employer_name, w.job_title, w.employment_type_id, et.name AS employment_type_name,
                      w.start_date, w.end_date, w.is_current, w.responsibilities
               FROM public.candidate_work_experience w
               LEFT JOIN public.employment_type et ON et.id = w.employment_type_id
               WHERE w.candidate_profile_id = $1 AND w.deleted_at IS NULL
               ORDER BY w.is_current DESC, w.start_date DESC`,
              [profileId]
            ),
            client.query(
              `SELECT id, project_title, role_played, description, start_date, end_date,
                      outcome_summary, NULL::text AS project_url, NULL::text AS repo_url
               FROM public.profile_project
               WHERE candidate_profile_id = $1 AND deleted_at IS NULL
               ORDER BY start_date DESC, id DESC`,
              [profileId]
            ),
            client.query(
              `SELECT id, employment_type_id, work_type_id, minimum_salary, maximum_salary,
                      notice_period_days, is_willing_to_relocate
               FROM public.candidate_work_preference
               WHERE candidate_profile_id = $1 AND deleted_at IS NULL
               ORDER BY id DESC LIMIT 1`,
              [profileId]
            ),
            client.query(
              `SELECT cr.id, cr.title, cr.is_primary, cr.created_at,
                      rv.id AS latest_version_id, rv.version_number, rv.file_size_bytes,
                      ft.code AS file_type_code, rv.created_at AS uploaded_at
               FROM public.candidate_resume cr
               LEFT JOIN LATERAL (
                 SELECT id, version_number, file_size_bytes, file_type_id, created_at
                 FROM public.resume_version rv2
                 WHERE rv2.candidate_resume_id = cr.id
                 ORDER BY rv2.version_number DESC LIMIT 1
               ) rv ON true
               LEFT JOIN public.file_type ft ON ft.id = rv.file_type_id
               WHERE cr.candidate_profile_id = $1 AND cr.deleted_at IS NULL
               ORDER BY cr.is_primary DESC, cr.id DESC`,
              [profileId]
            ),
            computeProfileCompletion(client, profileId),
          ]);
          return {
            profile: pRes.rows[0],
            email: req.auth!.email,
            education: eduRes.rows,
            skills: skillRes.rows,
            experience: expRes.rows,
            projects: projRes.rows,
            preferences: prefRes.rows[0] || null,
            resumes: resumeRes.rows,
            completion,
          };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

candidatePortalRouter.get(
  '/candidate/profile-completion',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const data = await withRlsTransaction(
        { dbRole: 'talentra_app', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const profileId = await getOrCreateCandidateProfileId(client, req.auth!.userId);
          return computeProfileCompletion(client, profileId);
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// 3. Education CRUD
const educationSchema = z.object({
  qualificationId: z.number().int().positive(),
  institutionName: z.string().min(2).max(200),
  fieldOfStudy: z.string().min(2).max(200),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  isCurrent: z.boolean().default(false),
  gradeValue: z.string().max(40).optional(),
});

candidatePortalRouter.post(
  '/candidate/education',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const parsed = educationSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid education');
      const d = parsed.data;
      const userId = req.auth!.userId;
      const row = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const profileId = await getOrCreateCandidateProfileId(client, userId);
          const ins = await client.query(
            `INSERT INTO public.candidate_education (
               candidate_profile_id, qualification_id, institution_name, field_of_study,
               start_date, end_date, is_current, grade_value, created_by, updated_by
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)
             RETURNING id`,
            [profileId, d.qualificationId, d.institutionName, d.fieldOfStudy, d.startDate, d.isCurrent ? null : d.endDate ?? null, d.isCurrent, d.gradeValue ?? null, userId]
          );
          return ins.rows[0];
        }
      );
      res.status(201).json({ data: row });
    } catch (err) {
      next(err);
    }
  }
);

candidatePortalRouter.delete(
  '/candidate/education/:id',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const userId = req.auth!.userId;
      await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const profileId = await getOrCreateCandidateProfileId(client, userId);
          await client.query(
            `UPDATE public.candidate_education SET deleted_at = now(), updated_by = $3
             WHERE id = $1 AND candidate_profile_id = $2 AND deleted_at IS NULL`,
            [id, profileId, userId]
          );
        }
      );
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

// 4. Skills CRUD (duplicate-safe)
const skillSchema = z.object({
  skillId: z.number().int().positive(),
  proficiencyLevelId: z.number().int().positive().default(2),
  yearsExperience: z.number().min(0).max(50).optional(),
  lastUsedYear: z.number().int().min(1970).max(2030).optional(),
});

candidatePortalRouter.post(
  '/candidate/skills',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const parsed = skillSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid skill');
      const d = parsed.data;
      const userId = req.auth!.userId;
      const row = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const profileId = await getOrCreateCandidateProfileId(client, userId);
          const dup = await client.query(
            `SELECT id FROM public.candidate_skill WHERE candidate_profile_id = $1 AND skill_id = $2 AND deleted_at IS NULL LIMIT 1`,
            [profileId, d.skillId]
          );
          if (dup.rows[0]) throw new ApiError(409, 'DUPLICATE_SKILL', 'This skill is already added to your profile.');
          const ins = await client.query(
            `INSERT INTO public.candidate_skill (
               candidate_profile_id, skill_id, proficiency_level_id, years_experience, last_used_year, created_by, updated_by
             ) VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING id`,
            [profileId, d.skillId, d.proficiencyLevelId, d.yearsExperience ?? null, d.lastUsedYear ?? new Date().getFullYear(), userId]
          );
          return ins.rows[0];
        }
      );
      res.status(201).json({ data: row });
    } catch (err) {
      next(err);
    }
  }
);

candidatePortalRouter.delete(
  '/candidate/skills/:id',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const userId = req.auth!.userId;
      await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const profileId = await getOrCreateCandidateProfileId(client, userId);
          await client.query(
            `UPDATE public.candidate_skill SET deleted_at = now(), updated_by = $3
             WHERE id = $1 AND candidate_profile_id = $2 AND deleted_at IS NULL`,
            [id, profileId, userId]
          );
        }
      );
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

// 5. Work Experience CRUD
const expSchema = z.object({
  employerName: z.string().min(2).max(200),
  jobTitle: z.string().min(2).max(200),
  employmentTypeId: z.number().int().positive().optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  isCurrent: z.boolean().default(false),
  responsibilities: z.string().max(4000).optional(),
});

candidatePortalRouter.post(
  '/candidate/experience',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const parsed = expSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid experience');
      const d = parsed.data;
      const userId = req.auth!.userId;
      const row = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const profileId = await getOrCreateCandidateProfileId(client, userId);
          const ins = await client.query(
            `INSERT INTO public.candidate_work_experience (
               candidate_profile_id, employer_name, job_title, employment_type_id,
               start_date, end_date, is_current, responsibilities, created_by, updated_by
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9) RETURNING id`,
            [profileId, d.employerName, d.jobTitle, d.employmentTypeId ?? null, d.startDate, d.isCurrent ? null : d.endDate ?? null, d.isCurrent, d.responsibilities ?? null, userId]
          );
          return ins.rows[0];
        }
      );
      res.status(201).json({ data: row });
    } catch (err) {
      next(err);
    }
  }
);

candidatePortalRouter.delete(
  '/candidate/experience/:id',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const userId = req.auth!.userId;
      await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const profileId = await getOrCreateCandidateProfileId(client, userId);
          await client.query(
            `UPDATE public.candidate_work_experience SET deleted_at = now(), updated_by = $3
             WHERE id = $1 AND candidate_profile_id = $2 AND deleted_at IS NULL`,
            [id, profileId, userId]
          );
        }
      );
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

// 6. Projects CRUD (with project_url & repo_url)
const projSchema = z.object({
  projectTitle: z.string().min(2).max(200),
  rolePlayed: z.string().min(2).max(150),
  description: z.string().max(4000).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  outcomeSummary: z.string().max(500).optional(),
  projectUrl: z.string().url().max(500).optional().or(z.literal('')),
  repoUrl: z.string().url().max(500).optional().or(z.literal('')),
});

candidatePortalRouter.post(
  '/candidate/projects',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const parsed = projSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid project');
      const d = parsed.data;
      const userId = req.auth!.userId;
      const row = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const profileId = await getOrCreateCandidateProfileId(client, userId);
          const ins = await client.query(
            `INSERT INTO public.profile_project (
               candidate_profile_id, project_title, role_played, description,
               start_date, end_date, outcome_summary, created_by, updated_by
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8) RETURNING id`,
            [
              profileId, d.projectTitle, d.rolePlayed, d.description ?? null,
              d.startDate, d.endDate ?? null, d.outcomeSummary ?? null, userId,
            ]
          );
          return ins.rows[0];
        }
      );
      res.status(201).json({ data: row });
    } catch (err) {
      next(err);
    }
  }
);

candidatePortalRouter.delete(
  '/candidate/projects/:id',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const id = Number(req.params.id);
      const userId = req.auth!.userId;
      await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const profileId = await getOrCreateCandidateProfileId(client, userId);
          await client.query(
            `UPDATE public.profile_project SET deleted_at = now(), updated_by = $3
             WHERE id = $1 AND candidate_profile_id = $2 AND deleted_at IS NULL`,
            [id, profileId, userId]
          );
        }
      );
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

// 7. Career Preferences UPSERT
const prefSchema = z.object({
  employmentTypeId: z.number().int().positive().nullable().optional(),
  workTypeId: z.number().int().positive().nullable().optional(),
  minimumSalary: z.number().min(0).nullable().optional(),
  maximumSalary: z.number().min(0).nullable().optional(),
  currencyId: z.number().int().positive().nullable().optional(),
  noticePeriodDays: z.number().int().min(0).max(365).nullable().optional(),
  isWillingToRelocate: z.boolean().default(false),
});

candidatePortalRouter.put(
  '/candidate/preferences',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const parsed = prefSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid preferences');
      const d = parsed.data;
      const userId = req.auth!.userId;
      const hasSalary = d.minimumSalary != null || d.maximumSalary != null;
      const currencyId = hasSalary ? (d.currencyId ?? 1) : null;
      await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const profileId = await getOrCreateCandidateProfileId(client, userId);
          const existing = await client.query(
            `SELECT id FROM public.candidate_work_preference WHERE candidate_profile_id = $1 AND deleted_at IS NULL LIMIT 1`,
            [profileId]
          );
          if (existing.rows[0]?.id) {
            await client.query(
              `UPDATE public.candidate_work_preference
               SET employment_type_id = $2, work_type_id = $3, minimum_salary = $4,
                   maximum_salary = $5, currency_id = $6, notice_period_days = $7, is_willing_to_relocate = $8,
                   updated_at = now(), updated_by = $9
               WHERE id = $1`,
              [existing.rows[0].id, d.employmentTypeId ?? null, d.workTypeId ?? null, d.minimumSalary ?? null, d.maximumSalary ?? null, currencyId, d.noticePeriodDays ?? null, d.isWillingToRelocate, userId]
            );
          } else {
            await client.query(
              `INSERT INTO public.candidate_work_preference (
                 candidate_profile_id, employment_type_id, work_type_id, minimum_salary,
                 maximum_salary, currency_id, notice_period_days, is_willing_to_relocate, created_by, updated_by
               ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)`,
              [profileId, d.employmentTypeId ?? null, d.workTypeId ?? null, d.minimumSalary ?? null, d.maximumSalary ?? null, currencyId, d.noticePeriodDays ?? null, d.isWillingToRelocate, userId]
            );
          }
        }
      );
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

// 8. Authenticated Resume Upload, Primary Selection & Download
const uploadResumeSchema = z.object({
  title: z.string().min(2).max(160),
  mimeType: z.string(),
  contentBase64: z.string().min(10),
  resumeId: z.number().int().positive().optional(), // pass to add a new version to an existing resume
  setPrimary: z.boolean().default(true),
});

candidatePortalRouter.post(
  '/candidate/resumes',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const parsed = uploadResumeSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid resume payload');
      const d = parsed.data;
      const meta = ALLOWED_RESUME_TYPES[d.mimeType];
      if (!meta) throw new ApiError(400, 'UNSUPPORTED_FILE', 'Only PDF, DOC, DOCX, or TXT resumes are allowed.');

      const buffer = Buffer.from(d.contentBase64, 'base64');
      if (buffer.length === 0 || buffer.length > MAX_RESUME_BYTES) {
        throw new ApiError(400, 'INVALID_SIZE', 'Resume must be between 1 byte and 5 MB.');
      }

      const checksum = crypto.createHash('sha256').update(buffer).digest('hex');
      const storageKey = `${crypto.randomUUID()}${meta.ext}`;
      await fs.mkdir(RESUME_UPLOAD_DIR, { recursive: true });
      await fs.writeFile(path.join(RESUME_UPLOAD_DIR, storageKey), buffer);

      const userId = req.auth!.userId;
      const result = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const profileId = await getOrCreateCandidateProfileId(client, userId);
          const ftRes = await client.query(`SELECT id FROM public.file_type WHERE code = $1 LIMIT 1`, [meta.code]);
          const fileTypeId = ftRes.rows[0]?.id ?? 1;

          let resumeId = d.resumeId;
          if (resumeId) {
            const own = await client.query(
              `SELECT id FROM public.candidate_resume WHERE id = $1 AND candidate_profile_id = $2 AND deleted_at IS NULL`,
              [resumeId, profileId]
            );
            if (!own.rows[0]) throw new ApiError(403, 'FORBIDDEN', 'Resume does not belong to your profile.');
          } else {
            if (d.setPrimary) {
              await client.query(`UPDATE public.candidate_resume SET is_primary = false WHERE candidate_profile_id = $1`, [profileId]);
            }
            const rIns = await client.query(
              `INSERT INTO public.candidate_resume (candidate_profile_id, title, is_primary, created_by, updated_by)
               VALUES ($1, $2, $3, $4, $4) RETURNING id`,
              [profileId, d.title.trim(), d.setPrimary, userId]
            );
            resumeId = Number(rIns.rows[0].id);
          }

          const verRes = await client.query(
            `SELECT COALESCE(MAX(version_number), 0)::int + 1 AS next_ver FROM public.resume_version WHERE candidate_resume_id = $1`,
            [resumeId]
          );
          const versionNumber = verRes.rows[0].next_ver;
          const rvIns = await client.query(
            `INSERT INTO public.resume_version (
               candidate_resume_id, version_number, file_type_id, storage_object_key,
               file_size_bytes, checksum_sha256, created_by
             ) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, version_number`,
            [resumeId, versionNumber, fileTypeId, storageKey, buffer.length, checksum, userId]
          );
          return { resumeId, versionId: Number(rvIns.rows[0].id), versionNumber };
        }
      );
      res.status(201).json({ data: result });
    } catch (err) {
      next(err);
    }
  }
);

candidatePortalRouter.patch(
  '/candidate/resumes/:id/primary',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const resumeId = Number(req.params.id);
      const userId = req.auth!.userId;
      await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const profileId = await getOrCreateCandidateProfileId(client, userId);
          await client.query(`UPDATE public.candidate_resume SET is_primary = false WHERE candidate_profile_id = $1`, [profileId]);
          await client.query(
            `UPDATE public.candidate_resume SET is_primary = true, updated_at = now(), updated_by = $3
             WHERE id = $1 AND candidate_profile_id = $2 AND deleted_at IS NULL`,
            [resumeId, profileId, userId]
          );
        }
      );
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

// Authenticated resume download — strictly checks ownership OR active recruiter assignment / org admin
candidatePortalRouter.get('/resumes/:versionId/download', requireAuth, async (req, res, next) => {
  try {
    const versionId = Number(req.params.versionId);
    if (!Number.isFinite(versionId) || versionId <= 0) {
      throw new ApiError(400, 'INVALID_ID', 'Invalid resume version ID.');
    }
    const role = req.auth!.roleCode;
    const isAdmin = role === 'SYSTEM_ADMIN';
    const meta = await withRlsTransaction(
      {
        dbRole: isAdmin ? 'talentra_admin' : 'talentra_app',
        userId: req.auth!.userId,
        accountId: req.auth!.accountId,
        roleCode: role,
      },
      async (client) => {
        const rv = await client.query(
          `SELECT rv.storage_object_key, rv.version_number, cr.title, cp.user_account_id AS owner_user_id,
                  cp.id AS candidate_profile_id, ft.code AS file_type_code
           FROM public.resume_version rv
           JOIN public.candidate_resume cr ON cr.id = rv.candidate_resume_id
           JOIN public.candidate_profile cp ON cp.id = cr.candidate_profile_id
           LEFT JOIN public.file_type ft ON ft.id = rv.file_type_id
           WHERE rv.id = $1 LIMIT 1`,
          [versionId]
        );
        const row = rv.rows[0];
        if (!row) throw new ApiError(404, 'NOT_FOUND', 'Resume version not found.');

        const isOwner = Number(row.owner_user_id) === req.auth!.userId;
        if (!isOwner && !isAdmin) {
          if (role === 'RECRUITER' || role === 'HIRING_MANAGER') {
            const authz = await client.query(
              `SELECT 1 FROM public.job_application ja
               JOIN public.job_recruiter_assignment jra ON jra.job_requirement_id = ja.job_requirement_id
               WHERE ja.candidate_profile_id = $1 AND ja.deleted_at IS NULL
                 AND jra.recruiter_user_id = $2
                 AND (jra.effective_to IS NULL OR jra.effective_to > now())
               LIMIT 1`,
              [row.candidate_profile_id, req.auth!.userId]
            );
            if (!authz.rows[0]) throw new ApiError(403, 'FORBIDDEN', 'Not authorized to download this resume.');
          } else if (role === 'ACCOUNT_ADMIN') {
            const authz = await client.query(
              `SELECT 1 FROM public.job_application ja
               JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
               JOIN public.organisation o ON o.id = jr.organisation_id
               WHERE ja.candidate_profile_id = $1 AND o.account_id = $2
               LIMIT 1`,
              [row.candidate_profile_id, req.auth!.accountId]
            );
            if (!authz.rows[0]) throw new ApiError(403, 'FORBIDDEN', 'Not authorized to download this resume.');
          } else {
            throw new ApiError(403, 'FORBIDDEN', 'Not authorized to download this resume.');
          }
        }
        return row;
      }
    );

    const safeFile = path.basename(String(meta.storage_object_key));
    const fullPath = path.join(RESUME_UPLOAD_DIR, safeFile);
    try {
      await fs.access(fullPath);
    } catch {
      throw new ApiError(404, 'FILE_MISSING', 'Resume file is not stored on this local instance.');
    }
    res.download(fullPath, `${String(meta.title).replace(/[^a-zA-Z0-9_-]/g, '_')}_v${meta.version_number}${path.extname(safeFile)}`);
  } catch (err) {
    next(err);
  }
});

// 9. Saved Jobs (Bookmarks)
candidatePortalRouter.get(
  '/candidate/bookmarks',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const rows = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const profileId = await getOrCreateCandidateProfileId(client, userId);
          const q = await client.query(
            `SELECT b.id, b.job_requirement_id, b.created_at AS saved_at,
                    jr.title, COALESCE(o.display_name, o.organisation_name) AS organisation_name,
                    jr.min_experience_years, jr.max_experience_years, jr.is_open_to_consultants
             FROM public.candidate_job_bookmark b
             JOIN public.job_requirement jr ON jr.id = b.job_requirement_id AND jr.deleted_at IS NULL
             JOIN public.organisation o ON o.id = jr.organisation_id
             WHERE b.candidate_profile_id = $1 AND b.deleted_at IS NULL
             ORDER BY b.id DESC LIMIT 50`,
            [profileId]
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

candidatePortalRouter.post(
  '/candidate/bookmarks/:jobId',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const jobId = Number(req.params.jobId);
      const userId = req.auth!.userId;
      await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const profileId = await getOrCreateCandidateProfileId(client, userId);
          const existing = await client.query(
            `SELECT id FROM public.candidate_job_bookmark WHERE candidate_profile_id = $1 AND job_requirement_id = $2 LIMIT 1`,
            [profileId, jobId]
          );
          if (existing.rows[0]?.id) {
            await client.query(`UPDATE public.candidate_job_bookmark SET deleted_at = NULL, updated_at = now(), updated_by = $2 WHERE id = $1`, [existing.rows[0].id, userId]);
          } else {
            await client.query(
              `INSERT INTO public.candidate_job_bookmark (candidate_profile_id, job_requirement_id, created_by, updated_by)
               VALUES ($1, $2, $3, $3)`,
              [profileId, jobId, userId]
            );
          }
        }
      );
      res.status(201).json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

candidatePortalRouter.delete(
  '/candidate/bookmarks/:jobId',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const jobId = Number(req.params.jobId);
      const userId = req.auth!.userId;
      await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const profileId = await getOrCreateCandidateProfileId(client, userId);
          await client.query(
            `UPDATE public.candidate_job_bookmark SET deleted_at = now(), updated_at = now(), updated_by = $3
             WHERE candidate_profile_id = $1 AND job_requirement_id = $2 AND deleted_at IS NULL`,
            [profileId, jobId, userId]
          );
        }
      );
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);

// 10. Apply for a Job (transactional + duplicate check + resume snapshot + notifications)
const applySchema = z.object({
  jobRequirementId: z.number().int().positive(),
  resumeVersionId: z.number().int().positive().nullable().optional(),
  coverLetter: z.string().max(4000).optional(),
});

// Strict participant-only route: SYSTEM_ADMIN cannot apply for jobs by virtue of admin role (T01)
candidatePortalRouter.post(
  '/applications',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER'),
  async (req, res, next) => {
    try {
      const parsed = applySchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid application');
      const d = parsed.data;
      const userId = req.auth!.userId;

      const created = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId, roleCode: 'CANDIDATE' },
        async (client) => {
          const profileId = await getOrCreateCandidateProfileId(client, userId);

          const jobRes = await client.query(
            `SELECT jr.id, jr.title, jr.job_status_id, o.account_id AS org_account_id,
                    COALESCE(o.display_name, o.organisation_name) AS org_name
             FROM public.job_requirement jr
             JOIN public.organisation o ON o.id = jr.organisation_id
             WHERE jr.id = $1 AND jr.deleted_at IS NULL LIMIT 1`,
            [d.jobRequirementId]
          );
          if (!jobRes.rows[0]) throw new ApiError(404, 'JOB_NOT_FOUND', 'Job requirement not found.');
          if (Number(jobRes.rows[0].job_status_id) !== 1) {
            throw new ApiError(400, 'JOB_CLOSED', 'This job is no longer accepting applications.');
          }

          const dup = await client.query(
            `SELECT id FROM public.job_application
             WHERE job_requirement_id = $1 AND candidate_profile_id = $2 AND deleted_at IS NULL LIMIT 1`,
            [d.jobRequirementId, profileId]
          );
          if (dup.rows[0]) throw new ApiError(409, 'DUPLICATE_APPLICATION', 'You have already applied to this job.');

          let resumeVersionId = d.resumeVersionId ?? null;
          if (resumeVersionId) {
            const rvOwn = await client.query(
              `SELECT rv.id FROM public.resume_version rv
               JOIN public.candidate_resume cr ON cr.id = rv.candidate_resume_id
               WHERE rv.id = $1 AND cr.candidate_profile_id = $2 LIMIT 1`,
              [resumeVersionId, profileId]
            );
            if (!rvOwn.rows[0]) throw new ApiError(403, 'INVALID_RESUME', 'Selected resume version does not belong to you.');
          }

          const appIns = await client.query(
            `INSERT INTO public.job_application (
               job_requirement_id, candidate_profile_id, resume_version_id,
               application_status_id, application_source_id, cover_letter,
               is_active, applied_at, created_by, updated_by
             ) VALUES ($1, $2, $3, 1, 1, $4, true, now(), $5, $5)
             RETURNING id, applied_at`,
            [d.jobRequirementId, profileId, resumeVersionId, d.coverLetter ?? null, userId]
          );
          const applicationId = Number(appIns.rows[0].id);

          await client.query(
            `INSERT INTO public.application_status_history (
               job_application_id, previous_status_id, new_status_id, remarks, changed_at, created_by
             ) VALUES ($1, NULL, 1, 'Application submitted via Talentra Portal', now(), $2)`,
            [applicationId, userId]
          );

          // Collect active assigned recruiters & org ACCOUNT_ADMIN(s) for notifications (sent via talentra_app below)
          const recruiters = await client.query(
            `SELECT DISTINCT recruiter_user_id FROM public.job_recruiter_assignment
             WHERE job_requirement_id = $1 AND (effective_to IS NULL OR effective_to > now())`,
            [d.jobRequirementId]
          );
          const orgAccountId = jobRes.rows[0].org_account_id ? Number(jobRes.rows[0].org_account_id) : null;
          let adminIds: number[] = [];
          if (orgAccountId) {
            const admins = await client.query(
              `SELECT DISTINCT ur.user_account_id
               FROM public.user_role ur
               JOIN public.access_role ar ON ar.id = ur.access_role_id
               WHERE ur.account_id = $1 AND ar.code = 'ACCOUNT_ADMIN' AND ur.revoked_at IS NULL`,
              [orgAccountId]
            );
            adminIds = admins.rows.map((a) => Number(a.user_account_id));
          }

          return {
            applicationId,
            status: 'APPLIED',
            appliedAt: appIns.rows[0].applied_at,
            orgName: String(jobRes.rows[0].org_name),
            jobTitle: String(jobRes.rows[0].title),
            recruiterIds: recruiters.rows.map((r) => Number(r.recruiter_user_id)),
            adminIds,
          };
        }
      );

      // Write notifications via talentra_app (talentra_admin lacks privileges on public.notification)
      await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: 'ADMIN' },
        async (client) => {
          await client.query(
            `INSERT INTO public.notification (
               recipient_user_account_id, notification_category_id, template_key, template_params,
               priority_code, source_module_code, source_entity_type, source_entity_id,
               idempotency_key, is_read, created_by, updated_by
             ) VALUES ($1, 1, 'APPLICATION_SUBMITTED', jsonb_build_object('jobTitle', $2::text, 'orgName', $3::text),
                       'NORMAL', 'JOBS', 'JOB_APPLICATION', $4, $5, false, $1, $1)`,
            [userId, created.jobTitle, created.orgName, created.applicationId, crypto.randomUUID()]
          );

          const recipientIds = [...new Set([...created.recruiterIds, ...created.adminIds])].filter(
            (id) => id !== userId
          );
          for (const recId of recipientIds) {
            await client.query(
              `INSERT INTO public.notification (
                 recipient_user_account_id, notification_category_id, template_key, template_params,
                 priority_code, source_module_code, source_entity_type, source_entity_id,
                 idempotency_key, is_read, created_by, updated_by
               ) VALUES ($1, 1, 'NEW_APPLICATION_RECEIVED', jsonb_build_object('jobTitle', $2::text, 'applicationId', $3::bigint),
                         'NORMAL', 'JOBS', 'JOB_APPLICATION', $3, $4, false, $5, $5)`,
              [recId, created.jobTitle, created.applicationId, crypto.randomUUID(), userId]
            );
          }
        }
      );

      res.status(201).json({
        data: { applicationId: created.applicationId, status: created.status, appliedAt: created.appliedAt },
      });
    } catch (err) {
      next(err);
    }
  }
);

// 11. Candidate Application Timeline (strictly zero internal notes or feedback!)
candidatePortalRouter.get(
  '/candidate/applications/:id/timeline',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const appId = Number(req.params.id);
      const userId = req.auth!.userId;
      const data = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId, roleCode: req.auth!.roleCode === 'SYSTEM_ADMIN' ? 'SYSTEM_ADMIN' : 'CANDIDATE' },
        async (client) => {
          const own = await client.query(
            `SELECT ja.id, jr.title AS job_title, COALESCE(o.display_name, o.organisation_name) AS org_name,
                    ast.code AS status_code, ast.name AS status_name, ja.applied_at, ja.resume_version_id,
                    rv.version_number, cr.title AS resume_title
             FROM public.job_application ja
             JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
             JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
             JOIN public.organisation o ON o.id = jr.organisation_id
             JOIN public.application_status ast ON ast.id = ja.application_status_id
             LEFT JOIN public.resume_version rv ON rv.id = ja.resume_version_id
             LEFT JOIN public.candidate_resume cr ON cr.id = rv.candidate_resume_id
             WHERE ja.id = $1 AND cp.user_account_id = $2 AND ja.deleted_at IS NULL LIMIT 1`,
            [appId, userId]
          );
          if (!own.rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Application not found.');
          const hist = await client.query(
            `SELECT ash.id, ash.changed_at, ash.remarks,
                    ps.name AS previous_status, ns.code AS new_status_code, ns.name AS new_status
             FROM public.application_status_history ash
             LEFT JOIN public.application_status ps ON ps.id = ash.previous_status_id
             JOIN public.application_status ns ON ns.id = ash.new_status_id
             WHERE ash.job_application_id = $1
             ORDER BY ash.changed_at ASC, ash.id ASC`,
            [appId]
          );
          return { application: own.rows[0], timeline: hist.rows };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// 11b. Candidate withdraws own application (writes status history + audit log)
candidatePortalRouter.post(
  '/candidate/applications/:id/withdraw',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER'),
  async (req, res, next) => {
    try {
      const appId = Number(req.params.id);
      const userId = req.auth!.userId;
      await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: 'CANDIDATE' },
        async (client) => {
          const cur = await client.query(
            `SELECT ja.id, ja.application_status_id
             FROM public.job_application ja
             JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
             WHERE ja.id = $1 AND cp.user_account_id = $2 AND ja.deleted_at IS NULL LIMIT 1`,
            [appId, userId]
          );
          if (!cur.rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Application not found.');
          const st = await client.query(`SELECT id FROM public.application_status WHERE code = 'WITHDRAWN' LIMIT 1`);
          const withdrawnId = st.rows[0].id;
          await client.query(
            `UPDATE public.job_application SET application_status_id = $1, is_active = false, updated_at = now(), updated_by = $2 WHERE id = $3`,
            [withdrawnId, userId, appId]
          );
          await client.query(
            `INSERT INTO public.application_status_history (
               job_application_id, previous_status_id, new_status_id, remarks, changed_at, created_by
             ) VALUES ($1, $2, $3, 'Withdrawn by candidate', now(), $4)`,
            [appId, cur.rows[0].application_status_id, withdrawnId, userId]
          );
        }
      );
      res.json({ ok: true, statusCode: 'WITHDRAWN' });
    } catch (err) {
      next(err);
    }
  }
);

// 12. Redesigned Personal Candidate Dashboard Summary
candidatePortalRouter.get(
  '/candidate/dashboard-summary',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const data = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId, roleCode: req.auth!.roleCode === 'SYSTEM_ADMIN' ? 'SYSTEM_ADMIN' : 'CANDIDATE' },
        async (client) => {
          const profileId = await getOrCreateCandidateProfileId(client, userId);
          const [profRes, countsRes, recentApps, upcomingInts, completion] = await Promise.all([
            client.query(`SELECT full_name, headline FROM public.candidate_profile WHERE id = $1`, [profileId]),
            client.query(
              `SELECT
                 count(*)::int AS total_applications,
                 count(*) FILTER (WHERE application_status_id = 1)::int AS under_review,
                 count(*) FILTER (WHERE application_status_id = 2)::int AS shortlisted,
                 count(*) FILTER (WHERE application_status_id IN (4,5))::int AS offers_or_hires
               FROM public.job_application
               WHERE candidate_profile_id = $1 AND deleted_at IS NULL`,
              [profileId]
            ),
            client.query(
              `SELECT ja.id, jr.title AS job_title, COALESCE(o.display_name, o.organisation_name) AS org_name,
                      ast.code AS status_code, ast.name AS status_name, ja.applied_at, ja.updated_at
               FROM public.job_application ja
               JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
               JOIN public.organisation o ON o.id = jr.organisation_id
               JOIN public.application_status ast ON ast.id = ja.application_status_id
               WHERE ja.candidate_profile_id = $1 AND ja.deleted_at IS NULL
               ORDER BY ja.id DESC LIMIT 5`,
              [profileId]
            ),
            client.query(
              `SELECT ai.id, ai.scheduled_at, ai.source_timezone, ai.duration_minutes,
                      ai.meeting_link_or_loc, NULL::text AS instructions,
                      im.name AS mode_name, ist.code AS status_code,
                      jr.title AS job_title, COALESCE(o.display_name, o.organisation_name) AS org_name
               FROM public.application_interview ai
               JOIN public.job_application ja ON ja.id = ai.job_application_id
               JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
               JOIN public.organisation o ON o.id = jr.organisation_id
               JOIN public.interview_mode im ON im.id = ai.interview_mode_id
               JOIN public.interview_status ist ON ist.id = ai.interview_status_id
               WHERE ja.candidate_profile_id = $1 AND ai.deleted_at IS NULL AND ai.scheduled_at >= now() - interval '1 day'
               ORDER BY ai.scheduled_at ASC LIMIT 5`,
              [profileId]
            ),
            computeProfileCompletion(client, profileId),
          ]);
          return {
            profile: profRes.rows[0],
            counts: countsRes.rows[0],
            upcomingInterviewCount: upcomingInts.rows.length,
            recentApplications: recentApps.rows,
            upcomingInterviews: upcomingInts.rows,
            completion,
          };
        }
      );

      // Query notifications via talentra_app (talentra_admin lacks privileges on public.notification)
      const recentNotifications = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const notifRes = await client.query(
            `SELECT id, template_key, template_params, is_read, created_at, source_entity_type, source_entity_id
             FROM public.notification
             WHERE recipient_user_account_id = $1
             ORDER BY id DESC LIMIT 5`,
            [userId]
          );
          return notifRes.rows;
        }
      );

      res.json({ data: { ...data, recentNotifications } });
    } catch (err) {
      next(err);
    }
  }
);

// 13. Candidate Blocking Rights (Mandatory Rule 4: user_block hides candidate from employers/recruiters/consultants)
candidatePortalRouter.get(
  '/candidate/blocks',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const rows = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const q = await client.query(
            `SELECT ub.id, ub.blocked_organisation_id, ub.blocked_user_account_id, ub.blocked_at
             FROM public.user_block ub
             WHERE ub.blocker_user_account_id = $1 AND ub.deleted_at IS NULL
             ORDER BY ub.blocked_at DESC`,
            [userId]
          );
          return q.rows;
        }
      );

      // Enrich organisation / user names via talentra_admin (talentra_app hides orgs from candidates)
      const orgIds = rows.map((r) => r.blocked_organisation_id).filter(Boolean).map(Number);
      const userIds = rows.map((r) => r.blocked_user_account_id).filter(Boolean).map(Number);
      const orgMap = new Map<number, string>();
      const userMap = new Map<number, string>();

      if (orgIds.length > 0 || userIds.length > 0) {
        await withRlsTransaction({ dbRole: 'talentra_admin', userId, roleCode: 'ADMIN' }, async (client) => {
          if (orgIds.length > 0) {
            const oRes = await client.query(
              `SELECT id, COALESCE(display_name, organisation_name) AS name FROM public.organisation WHERE id = ANY($1::bigint[])`,
              [orgIds]
            );
            for (const o of oRes.rows) orgMap.set(Number(o.id), String(o.name));
          }
          if (userIds.length > 0) {
            const uRes = await client.query(
              `SELECT id, COALESCE(display_name, login_email) AS name FROM public.user_account WHERE id = ANY($1::bigint[])`,
              [userIds]
            );
            for (const u of uRes.rows) userMap.set(Number(u.id), String(u.name));
          }
        });
      }

      const enriched = rows.map((r) => ({
        ...r,
        blocked_organisation_name: r.blocked_organisation_id ? orgMap.get(Number(r.blocked_organisation_id)) || `Organisation #${r.blocked_organisation_id}` : null,
        blocked_user_name: r.blocked_user_account_id ? userMap.get(Number(r.blocked_user_account_id)) || `User #${r.blocked_user_account_id}` : null,
      }));
      res.json({ rows: enriched });
    } catch (err) {
      next(err);
    }
  }
);

const createBlockSchema = z.object({
  organisationId: z.number().int().positive().optional(),
  userId: z.number().int().positive().optional(),
});

candidatePortalRouter.post(
  '/candidate/blocks',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER'),
  async (req, res, next) => {
    try {
      const parsed = createBlockSchema.safeParse(req.body);
      if (!parsed.success || (Boolean(parsed.data.organisationId) === Boolean(parsed.data.userId))) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Provide exactly one of organisationId or userId to block.');
      }
      const userId = req.auth!.userId;
      const orgId = parsed.data.organisationId ?? null;
      const blockedUserId = parsed.data.userId ?? null;
      if (blockedUserId === userId) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'You cannot block yourself.');
      }

      const row = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const ex = await client.query(
            `SELECT id FROM public.user_block
             WHERE blocker_user_account_id = $1
               AND (
                 ($2::bigint IS NOT NULL AND blocked_organisation_id = $2)
                 OR ($3::bigint IS NOT NULL AND blocked_user_account_id = $3)
               )
               AND deleted_at IS NULL
             LIMIT 1`,
            [userId, orgId, blockedUserId]
          );
          if (ex.rows[0]) return ex.rows[0];
          const ins = await client.query(
            `INSERT INTO public.user_block (
               blocker_user_account_id, blocked_organisation_id, blocked_user_account_id, created_by, updated_by
             ) VALUES ($1, $2, $3, $1, $1)
             RETURNING id, blocked_organisation_id, blocked_user_account_id, blocked_at`,
            [userId, orgId, blockedUserId]
          );
          return ins.rows[0];
        }
      );
      res.status(201).json({ data: row });
    } catch (err) {
      next(err);
    }
  }
);

candidatePortalRouter.delete(
  '/candidate/blocks/:id',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER'),
  async (req, res, next) => {
    try {
      const blockId = Number(req.params.id);
      if (!Number.isInteger(blockId) || blockId <= 0) {
        throw new ApiError(400, 'INVALID_ID', 'Invalid block ID.');
      }
      const userId = req.auth!.userId;
      await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          await client.query(
            `UPDATE public.user_block SET deleted_at = now(), updated_at = now(), updated_by = $2
             WHERE id = $1 AND blocker_user_account_id = $2 AND deleted_at IS NULL`,
            [blockId, userId]
          );
        }
      );
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  }
);
