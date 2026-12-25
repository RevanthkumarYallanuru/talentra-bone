import { Router } from 'express';
import { withRlsTransaction } from '../config/db.js';

export const publicRouter = Router();

function parsePaging(query: Record<string, unknown>, defaultLimit = 12) {
  const page = Math.max(1, Number(query.page) || 1);
  const limit = Math.min(36, Math.max(1, Number(query.limit) || defaultLimit));
  const offset = (page - 1) * limit;
  return { page, limit, offset };
}

function pageMeta(page: number, limit: number, totalCount: number) {
  const totalPages = Math.max(1, Math.ceil(totalCount / limit));
  return { page, limit, totalCount, totalPages, hasPrev: page > 1, hasMore: page < totalPages };
}

// Safe read-only context for public catalog endpoints (no PII returned)
const PUBLIC_CTX = { dbRole: 'talentra_admin' as const, userId: 0, roleCode: 'PUBLIC_PORTAL' };

// Lightweight 60s in-memory cache for expensive global counts & home stats
let statsCache: { data: unknown; expiresAt: number } | null = null;

// 1. Live Portal Stats + Featured Jobs + Featured Organisations
publicRouter.get('/public/stats', async (_req, res, next) => {
  try {
    if (statsCache && statsCache.expiresAt > Date.now()) {
      res.json({ data: statsCache.data, cached: true });
      return;
    }
    const data = await withRlsTransaction(PUBLIC_CTX, async (client) => {
      const [statsRes, jobsRes, orgsRes] = await Promise.all([
        client.query(`
          SELECT
            (SELECT count(*)::bigint FROM public.job_requirement WHERE deleted_at IS NULL) AS total_jobs,
            (SELECT count(*)::bigint FROM public.candidate_profile WHERE deleted_at IS NULL) AS total_candidates,
            (SELECT count(*)::bigint FROM public.organisation WHERE deleted_at IS NULL AND organisation_type_id = 1 AND verification_status_id = 1 AND organisation_status_id = 1) AS total_organisations,
            (SELECT count(*)::bigint FROM public.organisation WHERE deleted_at IS NULL AND organisation_type_id IN (2, 3) AND verification_status_id = 1 AND organisation_status_id = 1) AS total_consultancies,
            (SELECT count(*)::bigint FROM public.job_application WHERE deleted_at IS NULL) AS total_applications
        `),
        client.query(`
          SELECT jr.id, jr.reference_code, jr.title, jr.min_salary, jr.max_salary,
                 jr.min_experience_years, jr.max_experience_years, jr.published_at,
                 jr.is_open_to_consultants,
                 o.id AS organisation_id, COALESCE(o.display_name, o.organisation_name) AS organisation_name,
                 o.verification_status_id
          FROM public.job_requirement jr
          JOIN public.organisation o ON o.id = jr.organisation_id AND o.deleted_at IS NULL AND o.verification_status_id = 1 AND o.organisation_status_id = 1
          WHERE jr.deleted_at IS NULL
          ORDER BY jr.published_at DESC NULLS LAST, jr.id DESC
          LIMIT 6
        `),
        client.query(`
          SELECT o.id, COALESCE(o.display_name, o.organisation_name) AS name,
                 o.description, o.website_url, o.organisation_type_id, o.verification_status_id,
                 (SELECT count(*)::int FROM public.job_requirement jr WHERE jr.organisation_id = o.id AND jr.deleted_at IS NULL) AS open_jobs
          FROM public.organisation o
          WHERE o.deleted_at IS NULL AND o.organisation_type_id = 1 AND o.verification_status_id = 1 AND o.organisation_status_id = 1
          ORDER BY open_jobs DESC, o.id ASC
          LIMIT 6
        `),
      ]);
      return {
        stats: statsRes.rows[0],
        featuredJobs: jobsRes.rows,
        featuredOrganisations: orgsRes.rows,
      };
    });
    statsCache = { data, expiresAt: Date.now() + 60_000 };
    res.json({ data, cached: false });
  } catch (err) {
    next(err);
  }
});

// 2. Public Jobs Directory (search + pagination)
publicRouter.get('/public/jobs', async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePaging(req.query, 12);
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const openToConsultants = req.query.consultants === 'true';

    const params: unknown[] = [];
    const where: string[] = ['jr.deleted_at IS NULL', 'o.verification_status_id = 1', 'o.organisation_status_id = 1'];
    if (q) {
      params.push(`%${q}%`);
      where.push(`(jr.title ILIKE $${params.length} OR o.organisation_name ILIKE $${params.length} OR COALESCE(o.display_name, '') ILIKE $${params.length})`);
    }
    if (openToConsultants) {
      where.push('jr.is_open_to_consultants = true');
    }
    const whereSql = where.join(' AND ');

    const data = await withRlsTransaction(PUBLIC_CTX, async (client) => {
      const [rowsRes, countRes] = await Promise.all([
        client.query(
          `SELECT jr.id, jr.reference_code, jr.title, jr.min_salary, jr.max_salary,
                  jr.min_experience_years, jr.max_experience_years, jr.published_at,
                  jr.is_open_to_consultants,
                  o.id AS organisation_id, COALESCE(o.display_name, o.organisation_name) AS organisation_name,
                  o.verification_status_id
           FROM public.job_requirement jr
           JOIN public.organisation o ON o.id = jr.organisation_id AND o.deleted_at IS NULL
           WHERE ${whereSql}
           ORDER BY jr.published_at DESC NULLS LAST, jr.id DESC
           LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
          [...params, limit, offset]
        ),
        client.query(
          `SELECT count(*)::int AS cnt
           FROM public.job_requirement jr
           JOIN public.organisation o ON o.id = jr.organisation_id AND o.deleted_at IS NULL
           WHERE ${whereSql}`,
          params
        ),
      ]);
      const totalCount = countRes.rows[0]?.cnt ?? 0;
      return { rows: rowsRes.rows, ...pageMeta(page, limit, totalCount) };
    });
    res.json(data);
  } catch (err) {
    next(err);
  }
});

// 3. Public Job Detail
publicRouter.get('/public/jobs/:id', async (req, res, next) => {
  try {
    const jobId = Number(req.params.id);
    if (!Number.isFinite(jobId) || jobId <= 0) {
      res.status(400).json({ error: 'INVALID_ID', message: 'Invalid job ID.' });
      return;
    }
    const data = await withRlsTransaction(PUBLIC_CTX, async (client) => {
      const jobRes = await client.query(
        `SELECT jr.id, jr.reference_code, jr.title, jr.description, jr.min_salary, jr.max_salary,
                jr.min_experience_years, jr.max_experience_years, jr.published_at, jr.closes_at,
                jr.is_open_to_consultants,
                o.id AS organisation_id, COALESCE(o.display_name, o.organisation_name) AS organisation_name,
                o.description AS organisation_description, o.website_url, o.verification_status_id
         FROM public.job_requirement jr
         JOIN public.organisation o ON o.id = jr.organisation_id AND o.deleted_at IS NULL AND o.verification_status_id = 1 AND o.organisation_status_id = 1
         WHERE jr.id = $1 AND jr.deleted_at IS NULL
         LIMIT 1`,
        [jobId]
      );
      const job = jobRes.rows[0];
      if (!job) return null;

      const simRes = await client.query(
        `SELECT jr.id, jr.title, jr.min_salary, jr.max_salary, jr.min_experience_years, jr.max_experience_years,
                COALESCE(o.display_name, o.organisation_name) AS organisation_name
         FROM public.job_requirement jr
         JOIN public.organisation o ON o.id = jr.organisation_id AND o.deleted_at IS NULL
         WHERE jr.deleted_at IS NULL AND jr.id <> $1 AND jr.organisation_id = $2
         ORDER BY jr.published_at DESC NULLS LAST
         LIMIT 4`,
        [jobId, job.organisation_id]
      );
      return { job, moreFromOrganisation: simRes.rows };
    });
    if (!data) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Job not found.' });
      return;
    }
    res.json({ data });
  } catch (err) {
    next(err);
  }
});

// 4. Public Organisations & Consultancies Directory
publicRouter.get('/public/organisations', async (req, res, next) => {
  try {
    const { page, limit, offset } = parsePaging(req.query, 12);
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const typeFilter = req.query.type === 'CONSULTANCY' ? 'CONSULTANCY' : req.query.type === 'EMPLOYER' ? 'EMPLOYER' : null;

    const params: unknown[] = [];
    const where: string[] = ['o.deleted_at IS NULL', 'o.verification_status_id = 1', 'o.organisation_status_id = 1'];
    if (typeFilter === 'EMPLOYER') {
      where.push(`o.organisation_type_id = 1`);
    } else if (typeFilter === 'CONSULTANCY') {
      where.push(`o.organisation_type_id IN (2, 3)`);
    }
    if (q) {
      params.push(`%${q}%`);
      where.push(`(o.organisation_name ILIKE $${params.length} OR COALESCE(o.display_name, '') ILIKE $${params.length})`);
    }
    const whereSql = where.join(' AND ');

    const data = await withRlsTransaction(PUBLIC_CTX, async (client) => {
      const [rowsRes, countRes] = await Promise.all([
        client.query(
          `SELECT o.id, COALESCE(o.display_name, o.organisation_name) AS name,
                  o.description, o.website_url, o.organisation_type_id, o.verification_status_id, o.verified_at,
                  (SELECT count(*)::int FROM public.job_requirement jr WHERE jr.organisation_id = o.id AND jr.deleted_at IS NULL) AS open_jobs
           FROM public.organisation o
           WHERE ${whereSql}
           ORDER BY open_jobs DESC, o.id ASC
           LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
          [...params, limit, offset]
        ),
        client.query(`SELECT count(*)::int AS cnt FROM public.organisation o WHERE ${whereSql}`, params),
      ]);
      const totalCount = countRes.rows[0]?.cnt ?? 0;
      return { rows: rowsRes.rows, ...pageMeta(page, limit, totalCount) };
    });
    res.json(data);
  } catch (err) {
    next(err);
  }
});

// 5. Public Organisation Profile + Open Jobs
publicRouter.get('/public/organisations/:id', async (req, res, next) => {
  try {
    const orgId = Number(req.params.id);
    if (!Number.isFinite(orgId) || orgId <= 0) {
      res.status(400).json({ error: 'INVALID_ID', message: 'Invalid organisation ID.' });
      return;
    }
    const data = await withRlsTransaction(PUBLIC_CTX, async (client) => {
      const orgRes = await client.query(
        `SELECT o.id, COALESCE(o.display_name, o.organisation_name) AS name,
                o.organisation_name, o.description, o.website_url, o.organisation_type_id,
                o.verification_status_id, o.verified_at, o.created_at
         FROM public.organisation o
         WHERE o.id = $1 AND o.deleted_at IS NULL AND o.verification_status_id = 1 AND o.organisation_status_id = 1
         LIMIT 1`,
        [orgId]
      );
      const organisation = orgRes.rows[0];
      if (!organisation) return null;

      const jobsRes = await client.query(
        `SELECT id, reference_code, title, min_salary, max_salary, min_experience_years, max_experience_years,
                published_at, is_open_to_consultants
         FROM public.job_requirement
         WHERE organisation_id = $1 AND deleted_at IS NULL
         ORDER BY published_at DESC NULLS LAST, id DESC
         LIMIT 20`,
        [orgId]
      );
      return { organisation, jobs: jobsRes.rows };
    });
    if (!data) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Organisation not found.' });
      return;
    }
    res.json({ data });
  } catch (err) {
    next(err);
  }
});

// 6 & 7. Public Candidate Directory & Profile — DISABLED for privacy compliance.
// Candidate profiles and resumes are strictly private to the owning candidate,
// Super Admin, and actively authorized recruiters/organisation admins.
publicRouter.get('/public/candidates', (_req, res) => {
  res.status(403).json({
    error: 'PRIVATE_DATA',
    message: 'Candidate profiles are private. Sign in as an authorized recruiter, organisation admin, or administrator.',
  });
});

publicRouter.get('/public/candidates/:id', (_req, res) => {
  res.status(403).json({
    error: 'PRIVATE_DATA',
    message: 'Candidate profiles are private. Sign in as an authorized recruiter, organisation admin, or administrator.',
  });
});
