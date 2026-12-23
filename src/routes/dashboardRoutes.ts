import { Router } from 'express';
import { withRlsTransaction } from '../config/db.js';
import { requireAuth, requirePermission, requireRole } from '../middleware/authMiddleware.js';

export const dashboardRouter = Router();

// Lightweight 60s in-memory TTL cache for expensive global warehouse aggregations
const superAdminCache = new Map<string, { data: unknown; expiresAt: number }>();

type Granularity = 'daily' | 'weekly' | 'monthly' | 'yearly';

function resolveGranularity(val: unknown): { granularity: Granularity; truncUnit: string; format: string } {
  switch (val) {
    case 'daily':
      return { granularity: 'daily', truncUnit: 'day', format: 'YYYY-MM-DD' };
    case 'weekly':
      return { granularity: 'weekly', truncUnit: 'week', format: 'IYYY-"W"IW' };
    case 'yearly':
      return { granularity: 'yearly', truncUnit: 'year', format: 'YYYY' };
    case 'monthly':
    default:
      return { granularity: 'monthly', truncUnit: 'month', format: 'YYYY-MM' };
  }
}

// 1. SUPER ADMIN — global KPIs + warehouse hiring funnel + interactive time-series
dashboardRouter.get(
  '/dashboards/super-admin',
  requireAuth,
  requireRole('SYSTEM_ADMIN'),
  requirePermission('ANALYTICS_READ'),
  async (req, res, next) => {
    try {
      const fromId =
        typeof req.query.dateFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.dateFrom)
          ? Number(req.query.dateFrom.replaceAll('-', ''))
          : 20240101;
      const toId =
        typeof req.query.dateTo === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.dateTo)
          ? Number(req.query.dateTo.replaceAll('-', ''))
          : 20271231;
      const { granularity, truncUnit, format } = resolveGranularity(req.query.granularity);
      const cacheKey = `${granularity}:${fromId}:${toId}`;
      const hit = superAdminCache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        res.json({ data: hit.data, cached: true });
        return;
      }

      const data = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const [kpis, funnel, roles, monthlyFunnel, monthlyGrowth] = await Promise.all([
            client.query(`
              SELECT
                (SELECT count(*) FROM public.user_account WHERE deleted_at IS NULL) AS total_users,
                (SELECT count(*) FROM public.candidate_profile WHERE deleted_at IS NULL) AS total_candidates,
                (SELECT count(*) FROM public.organisation WHERE deleted_at IS NULL AND organisation_type_id = 1) AS total_organisations,
                (SELECT count(*) FROM public.organisation WHERE deleted_at IS NULL AND organisation_type_id = 3) AS total_consultancies,
                (SELECT count(*) FROM public.job_requirement WHERE deleted_at IS NULL) AS total_jobs,
                (SELECT count(*) FROM public.job_application WHERE deleted_at IS NULL) AS total_applications,
                (SELECT count(*) FROM public.organisation WHERE deleted_at IS NULL AND verification_status_id = 2) AS pending_verifications
            `),
            client.query(
              `SELECT
                 COALESCE(SUM(applications_submitted_cnt), 0) AS submitted,
                 COALESCE(SUM(shortlisted_cnt), 0) AS shortlisted,
                 COALESCE(SUM(interviews_cnt), 0) AS interviews,
                 COALESCE(SUM(offers_cnt), 0) AS offers,
                 COALESCE(SUM(hires_cnt), 0) AS hires,
                 COALESCE(SUM(rejected_cnt), 0) AS rejected
               FROM analytics.agg_hiring_funnel_daily
               WHERE date_id BETWEEN $1 AND $2`,
              [fromId, toId]
            ),
            client.query(`
              SELECT ar.code AS role_code, count(ur.id)::int AS active_users
              FROM public.access_role ar
              LEFT JOIN public.user_role ur ON ur.access_role_id = ar.id AND ur.revoked_at IS NULL
              GROUP BY ar.id, ar.code
              ORDER BY active_users DESC, ar.id
            `),
            client.query(
              `SELECT
                 to_char(date_trunc('${truncUnit}', dd.calendar_date), '${format}') AS period,
                 COALESCE(SUM(a.applications_submitted_cnt), 0)::bigint AS submitted,
                 COALESCE(SUM(a.shortlisted_cnt), 0)::bigint AS shortlisted,
                 COALESCE(SUM(a.interviews_cnt), 0)::bigint AS interviews,
                 COALESCE(SUM(a.offers_cnt), 0)::bigint AS offers,
                 COALESCE(SUM(a.hires_cnt), 0)::bigint AS hires
               FROM analytics.agg_hiring_funnel_daily a
               JOIN analytics.dim_date dd ON dd.id = a.date_id
               WHERE dd.calendar_date IS NOT NULL
                 AND a.date_id BETWEEN $1 AND $2
               GROUP BY date_trunc('${truncUnit}', dd.calendar_date)
               ORDER BY date_trunc('${truncUnit}', dd.calendar_date)`,
              [fromId, toId]
            ),
            client.query(
              `SELECT
                 to_char(date_trunc('${truncUnit}', dd.calendar_date), '${format}') AS period,
                 COALESCE(SUM(g.active_users_dau), 0)::bigint AS users_registered
               FROM analytics.agg_platform_growth_daily g
               JOIN analytics.dim_date dd ON dd.id = g.date_id
               WHERE dd.calendar_date IS NOT NULL
                 AND g.date_id BETWEEN $1 AND $2
               GROUP BY date_trunc('${truncUnit}', dd.calendar_date)
               ORDER BY date_trunc('${truncUnit}', dd.calendar_date)`,
              [fromId, toId]
            ),
          ]);
          return {
            granularity,
            kpis: kpis.rows[0],
            funnel: funnel.rows[0],
            roles: roles.rows,
            monthlyFunnel: monthlyFunnel.rows,
            monthlyGrowth: monthlyGrowth.rows,
          };
        }
      );
      superAdminCache.set(cacheKey, { data, expiresAt: Date.now() + 60_000 });
      res.json({ data, cached: false });
    } catch (err) {
      next(err);
    }
  }
);

// 2. ADMIN — scoped platform operations overview
dashboardRouter.get(
  '/dashboards/admin',
  requireAuth,
  requireRole('SYSTEM_ADMIN', 'ADMIN', 'SUPPORT', 'AUDITOR', 'ANALYST'),
  requirePermission('ORG_READ'),
  async (req, res, next) => {
    try {
      const [coreKpis, ticketCnt] = await Promise.all([
        withRlsTransaction(
          { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
          async (client) => {
            const resQ = await client.query(`
              SELECT
                (SELECT count(*) FROM public.user_account WHERE deleted_at IS NULL AND account_status_id = 1) AS active_users,
                (SELECT count(*) FROM public.organisation WHERE deleted_at IS NULL AND verification_status_id = 2) AS pending_approvals,
                (SELECT count(*) FROM public.organisation WHERE deleted_at IS NULL AND verification_status_id = 1) AS verified_orgs,
                (SELECT count(*) FROM public.job_requirement WHERE deleted_at IS NULL AND job_status_id = 1) AS open_jobs
            `);
            return resQ.rows[0];
          }
        ),
        // talentra_admin lacks SELECT on support_ticket; query via talentra_app
        withRlsTransaction(
          { dbRole: 'talentra_app', userId: req.auth!.userId, roleCode: 'ADMIN' },
          async (client) => {
            const tQ = await client.query(`SELECT count(*)::int AS cnt FROM public.support_ticket`);
            return tQ.rows[0]?.cnt ?? 0;
          }
        ),
      ]);
      res.json({ data: { kpis: { ...coreKpis, support_tickets: ticketCnt } } });
    } catch (err) {
      next(err);
    }
  }
);

// 3. CANDIDATE — strictly own user_account_id data
dashboardRouter.get(
  '/dashboards/candidate',
  requireAuth,
  requireRole('CANDIDATE', 'GIG_WORKER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const data = await withRlsTransaction(
        { dbRole: 'talentra_app', userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const profileRes = await client.query(
            `SELECT id, full_name, headline, professional_summary, current_city_id, total_experience_yrs, is_open_to_work
             FROM public.candidate_profile
             WHERE user_account_id = $1 AND deleted_at IS NULL
             LIMIT 1`,
            [userId]
          );

          const profile = profileRes.rows[0] || null;
          if (!profile) {
            return {
              profile: null,
              profileCompletionPct: 0,
              applicationsByStatus: [],
              upcomingInterviews: 0,
              offersReceived: 0,
            };
          }

          const fields = [profile.full_name, profile.headline, profile.professional_summary, profile.current_city_id, profile.total_experience_yrs];
          const filled = fields.filter((f) => f !== null && String(f).trim() !== '').length;
          const pct = Math.round((filled / fields.length) * 100);

          const [statusRes, intRes, offRes] = await Promise.all([
            client.query(
              `SELECT ast.name AS status_name, count(*)::int AS count
               FROM public.job_application ja
               JOIN public.application_status ast ON ast.id = ja.application_status_id
               WHERE ja.candidate_profile_id = $1 AND ja.deleted_at IS NULL
               GROUP BY ast.id, ast.name
               ORDER BY ast.id`,
              [profile.id]
            ),
            client.query(
              `SELECT count(*)::int AS cnt
               FROM public.application_interview ai
               JOIN public.job_application ja ON ja.id = ai.job_application_id
               WHERE ja.candidate_profile_id = $1 AND ai.scheduled_at >= now() AND ai.deleted_at IS NULL`,
              [profile.id]
            ),
            client.query(
              `SELECT count(*)::int AS cnt
               FROM public.application_offer ao
               JOIN public.job_application ja ON ja.id = ao.job_application_id
               WHERE ja.candidate_profile_id = $1 AND ao.deleted_at IS NULL`,
              [profile.id]
            ),
          ]);

          return {
            profile,
            profileCompletionPct: pct,
            applicationsByStatus: statusRes.rows,
            upcomingInterviews: intRes.rows[0]?.cnt || 0,
            offersReceived: offRes.rows[0]?.cnt || 0,
          };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// 4. ORGANISATION ADMIN — strictly scoped to auth.accountId
dashboardRouter.get(
  '/dashboards/organisation',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  requirePermission('ANALYTICS_READ'),
  async (req, res, next) => {
    try {
      const accountId = req.auth!.accountId;
      const [orgData, funnel] = await Promise.all([
        withRlsTransaction(
          {
            dbRole: 'talentra_admin',
            userId: req.auth!.userId,
            accountId,
            roleCode: req.auth!.roleCode,
          },
          async (client) => {
            const [kpiRes, topJobsRes, growthRes, recentJobsRes, recentAppsRes, employeesRes] = await Promise.all([
              client.query(
                `SELECT
                   (SELECT count(DISTINCT ur.user_account_id)::int
                    FROM public.user_role ur
                    LEFT JOIN public.organisation o ON o.id = ur.organisation_id
                    WHERE ur.revoked_at IS NULL AND (ur.account_id = $1 OR o.account_id = $1)) AS active_employees,
                   (SELECT count(*)::int FROM public.organisation_recruiter or2
                    JOIN public.organisation o ON o.id = or2.organisation_id
                    WHERE o.account_id = $1 AND or2.revoked_at IS NULL) AS active_recruiters,
                   (SELECT count(*)::int FROM public.job_requirement jr
                    JOIN public.organisation o ON o.id = jr.organisation_id
                    WHERE o.account_id = $1 AND jr.deleted_at IS NULL AND jr.job_status_id = 1) AS active_jobs,
                   (SELECT count(*)::int FROM public.job_application ja
                    JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
                    JOIN public.organisation o ON o.id = jr.organisation_id
                    WHERE o.account_id = $1 AND ja.deleted_at IS NULL) AS total_applications,
                   (SELECT count(*)::int FROM public.application_interview ai
                    JOIN public.job_application ja ON ja.id = ai.job_application_id
                    JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
                    JOIN public.organisation o ON o.id = jr.organisation_id
                    WHERE o.account_id = $1 AND ai.deleted_at IS NULL AND ai.interview_status_id = 1) AS upcoming_interviews`,
                [accountId]
              ),
              client.query(
                `SELECT jr.id, jr.title, js.code AS status_code,
                        count(ja.id) FILTER (WHERE ja.deleted_at IS NULL)::int AS application_count
                 FROM public.job_requirement jr
                 JOIN public.organisation o ON o.id = jr.organisation_id
                 JOIN public.job_status js ON js.id = jr.job_status_id
                 LEFT JOIN public.job_application ja ON ja.job_requirement_id = jr.id
                 WHERE o.account_id = $1 AND jr.deleted_at IS NULL AND jr.job_status_id = 1
                 GROUP BY jr.id, jr.title, js.code
                 ORDER BY application_count DESC, jr.id DESC
                 LIMIT 8`,
                [accountId]
              ),
              client.query(
                `WITH months AS (
                   SELECT generate_series(
                     date_trunc('month', now()) - interval '5 months',
                     date_trunc('month', now()),
                     interval '1 month'
                   ) AS m
                 ),
                 app_m AS (
                   SELECT date_trunc('month', ja.applied_at) AS m,
                          count(*)::int AS applications,
                          count(*) FILTER (WHERE ja.application_status_id = 5)::int AS hires
                   FROM public.job_application ja
                   JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
                   JOIN public.organisation o ON o.id = jr.organisation_id
                   WHERE o.account_id = $1 AND ja.deleted_at IS NULL
                   GROUP BY 1
                 )
                 SELECT
                   to_char(months.m, 'YYYY-MM') AS period,
                   COALESCE(app_m.applications, 0)::int AS applications,
                   COALESCE(app_m.hires, 0)::int AS hires,
                   (SELECT count(DISTINCT ur.user_account_id)::int
                    FROM public.user_role ur
                    LEFT JOIN public.organisation o ON o.id = ur.organisation_id
                    WHERE ur.revoked_at IS NULL
                      AND (ur.account_id = $1 OR o.account_id = $1)
                      AND ur.valid_from < months.m + interval '1 month') AS team_headcount
                 FROM months
                 LEFT JOIN app_m ON app_m.m = months.m
                 ORDER BY months.m`,
                [accountId]
              ),
              client.query(
                `SELECT jr.id, jr.title, js.code AS status_code, jr.published_at, jr.created_at,
                        count(ja.id) FILTER (WHERE ja.deleted_at IS NULL)::int AS application_count
                 FROM public.job_requirement jr
                 JOIN public.organisation o ON o.id = jr.organisation_id
                 JOIN public.job_status js ON js.id = jr.job_status_id
                 LEFT JOIN public.job_application ja ON ja.job_requirement_id = jr.id
                 WHERE o.account_id = $1 AND jr.deleted_at IS NULL
                 GROUP BY jr.id, jr.title, js.code, jr.published_at, jr.created_at
                 ORDER BY COALESCE(jr.published_at, jr.created_at) DESC
                 LIMIT 6`,
                [accountId]
              ),
              client.query(
                `SELECT ja.id, cp.full_name AS candidate_name, jr.title AS job_title,
                        ast.code AS status_code, ja.applied_at
                 FROM public.job_application ja
                 JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
                 JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
                 JOIN public.organisation o ON o.id = jr.organisation_id
                 JOIN public.application_status ast ON ast.id = ja.application_status_id
                 WHERE o.account_id = $1 AND ja.deleted_at IS NULL
                 ORDER BY ja.applied_at DESC
                 LIMIT 6`,
                [accountId]
              ),
              client.query(
                `SELECT ur.id, ua.display_name, ua.login_email, ar.code AS role_code, ur.valid_from
                 FROM public.user_role ur
                 JOIN public.user_account ua ON ua.id = ur.user_account_id AND ua.deleted_at IS NULL
                 JOIN public.access_role ar ON ar.id = ur.access_role_id
                 LEFT JOIN public.organisation o ON o.id = ur.organisation_id
                 WHERE ur.revoked_at IS NULL AND (ur.account_id = $1 OR o.account_id = $1)
                 ORDER BY ur.id DESC
                 LIMIT 6`,
                [accountId]
              ),
            ]);
            return {
              kpis: kpiRes.rows[0],
              topJobsByApplications: topJobsRes.rows,
              employeeAndHiringGrowth: growthRes.rows,
              recentJobs: recentJobsRes.rows,
              recentApplications: recentAppsRes.rows,
              activeEmployees: employeesRes.rows,
            };
          }
        ),
        withRlsTransaction(
          {
            dbRole: 'talentra_bi_reader',
            userId: req.auth!.userId,
            accountId,
            roleCode: req.auth!.roleCode,
          },
          async (client) => {
            const q = await client.query(
              `SELECT
                 COALESCE(SUM(a.applications_submitted_cnt), 0) AS submitted,
                 COALESCE(SUM(a.shortlisted_cnt), 0) AS shortlisted,
                 COALESCE(SUM(a.interviews_cnt), 0) AS interviews,
                 COALESCE(SUM(a.offers_cnt), 0) AS offers,
                 COALESCE(SUM(a.hires_cnt), 0) AS hires
               FROM analytics.agg_hiring_funnel_daily a
               JOIN analytics.dim_account da ON da.id = a.account_id
               WHERE da.source_account_id = $1`,
              [accountId]
            );
            return q.rows[0];
          }
        ),
      ]);
      res.json({ data: { ...orgData, funnel } });
    } catch (err) {
      next(err);
    }
  }
);

// 5. RECRUITER — strictly assigned jobs via job_recruiter_assignment
dashboardRouter.get(
  '/dashboards/recruiter',
  requireAuth,
  requireRole('RECRUITER', 'EMPLOYER', 'HIRING_MANAGER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const data = await withRlsTransaction(
        {
          dbRole: 'talentra_admin',
          userId,
          accountId: req.auth!.accountId,
          organisationId: req.auth!.organisationId,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          const [kpis, pipeline] = await Promise.all([
            client.query(
              `SELECT
                 count(DISTINCT jra.job_requirement_id)::int AS assigned_jobs,
                 count(DISTINCT ja.id)::int AS active_applications
               FROM public.job_recruiter_assignment jra
               LEFT JOIN public.job_application ja
                 ON ja.job_requirement_id = jra.job_requirement_id AND ja.deleted_at IS NULL
               WHERE jra.recruiter_user_id = $1 AND (jra.effective_to IS NULL OR jra.effective_to > now())`,
              [userId]
            ),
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
          ]);
          return { kpis: kpis.rows[0], pipeline: pipeline.rows };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// 5b. EMPLOYER — org-scoped hiring lead dashboard with consultant-open toggle
dashboardRouter.get(
  '/dashboards/employer',
  requireAuth,
  requireRole('EMPLOYER', 'HIRING_MANAGER', 'ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const orgId = req.auth!.organisationId;
      const accountId = req.auth!.accountId;
      const isGlobal = req.auth!.roleCode === 'SYSTEM_ADMIN';
      const data = await withRlsTransaction(
        {
          dbRole: 'talentra_admin',
          userId: req.auth!.userId,
          accountId,
          organisationId: orgId,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          const [orgRes, kpiRes, jobsRes] = await Promise.all([
            client.query(
              `SELECT o.id, o.account_id, COALESCE(o.display_name, o.organisation_name) AS name
               FROM public.organisation o
               WHERE o.deleted_at IS NULL
                 AND ($1::boolean OR ($2::bigint IS NOT NULL AND o.id = $2) OR ($3::bigint IS NOT NULL AND o.account_id = $3))
               ORDER BY o.id ASC LIMIT 1`,
              [isGlobal, orgId, accountId]
            ),
            client.query(
              `SELECT
                 (SELECT count(*)::int FROM public.job_requirement jr JOIN public.organisation o ON o.id = jr.organisation_id
                  WHERE jr.deleted_at IS NULL AND jr.job_status_id = 1
                    AND ($1::boolean OR ($2::bigint IS NOT NULL AND jr.organisation_id = $2) OR ($3::bigint IS NOT NULL AND o.account_id = $3))) AS open_jobs,
                 (SELECT count(*)::int FROM public.job_requirement jr JOIN public.organisation o ON o.id = jr.organisation_id
                  WHERE jr.deleted_at IS NULL AND jr.is_open_to_consultants = true
                    AND ($1::boolean OR ($2::bigint IS NOT NULL AND jr.organisation_id = $2) OR ($3::bigint IS NOT NULL AND o.account_id = $3))) AS consultant_open_jobs,
                 (SELECT count(*)::int FROM public.job_application ja JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id JOIN public.organisation o ON o.id = jr.organisation_id
                  WHERE ja.deleted_at IS NULL
                    AND ($1::boolean OR ($2::bigint IS NOT NULL AND jr.organisation_id = $2) OR ($3::bigint IS NOT NULL AND o.account_id = $3))) AS total_applications,
                 (SELECT count(*)::int FROM public.job_application ja JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id JOIN public.organisation o ON o.id = jr.organisation_id
                  WHERE ja.deleted_at IS NULL AND ja.application_status_id = 2
                    AND ($1::boolean OR ($2::bigint IS NOT NULL AND jr.organisation_id = $2) OR ($3::bigint IS NOT NULL AND o.account_id = $3))) AS shortlisted,
                 (SELECT count(*)::int FROM public.application_interview ai JOIN public.job_application ja ON ja.id = ai.job_application_id JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id JOIN public.organisation o ON o.id = jr.organisation_id
                  WHERE ai.deleted_at IS NULL
                    AND ($1::boolean OR ($2::bigint IS NOT NULL AND jr.organisation_id = $2) OR ($3::bigint IS NOT NULL AND o.account_id = $3))) AS interviews,
                 (SELECT count(*)::int FROM public.organisation_recruiter orec JOIN public.organisation o ON o.id = orec.organisation_id
                  WHERE orec.revoked_at IS NULL
                    AND ($1::boolean OR ($2::bigint IS NOT NULL AND orec.organisation_id = $2) OR ($3::bigint IS NOT NULL AND o.account_id = $3))) AS active_recruiters`,
              [isGlobal, orgId, accountId]
            ),
            client.query(
              `SELECT jr.id, jr.reference_code, jr.title, js.code AS job_status,
                      jr.is_open_to_consultants, jr.published_at,
                      (SELECT count(*)::int FROM public.job_application ja WHERE ja.job_requirement_id = jr.id AND ja.deleted_at IS NULL) AS applications_count
               FROM public.job_requirement jr
               JOIN public.organisation o ON o.id = jr.organisation_id
               JOIN public.job_status js ON js.id = jr.job_status_id
               WHERE jr.deleted_at IS NULL
                 AND ($1::boolean OR ($2::bigint IS NOT NULL AND jr.organisation_id = $2) OR ($3::bigint IS NOT NULL AND o.account_id = $3))
               ORDER BY jr.id DESC LIMIT 15`,
              [isGlobal, orgId, accountId]
            ),
          ]);
          return {
            organisation: orgRes.rows[0] || null,
            kpis: kpiRes.rows[0],
            jobs: jobsRes.rows,
          };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// 5c. PLACEMENT_OFFICER (TPO) — read-only campus cohort & drive dashboard
dashboardRouter.get(
  '/dashboards/tpo',
  requireAuth,
  requireRole('PLACEMENT_OFFICER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const orgId = req.auth!.organisationId;
      const data = await withRlsTransaction(
        {
          dbRole: 'talentra_admin',
          userId: req.auth!.userId,
          accountId: req.auth!.accountId,
          organisationId: orgId,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          const [orgRes, statsRes, drivesRes, skillsRes] = await Promise.all([
            client.query(
              `SELECT id, COALESCE(display_name, organisation_name) AS name FROM public.organisation WHERE id = $1 AND deleted_at IS NULL LIMIT 1`,
              [orgId || 0]
            ),
            client.query(`
              SELECT
                (SELECT count(*)::int FROM public.job_requirement WHERE deleted_at IS NULL AND job_status_id = 1) AS active_drives,
                (SELECT count(*)::int FROM public.organisation WHERE deleted_at IS NULL AND verification_status_id = 1) AS partner_organisations,
                (SELECT count(*)::int FROM public.candidate_profile WHERE deleted_at IS NULL AND is_open_to_work = true) AS open_to_work_candidates,
                (SELECT count(*)::int FROM public.application_offer WHERE deleted_at IS NULL) AS total_offers
            `),
            client.query(
              `SELECT jr.id, jr.reference_code, jr.title, COALESCE(o.display_name, o.organisation_name) AS org_name,
                      jr.min_salary, jr.max_salary, jr.published_at, js.code AS job_status
               FROM public.job_requirement jr
               JOIN public.organisation o ON o.id = jr.organisation_id
               JOIN public.job_status js ON js.id = jr.job_status_id
               WHERE jr.deleted_at IS NULL AND jr.job_status_id = 1
               ORDER BY jr.published_at DESC NULLS LAST, jr.id DESC
               LIMIT 12`
            ),
            client.query(
              `SELECT s.name AS skill_name, count(*)::int AS demand_count
               FROM public.job_requirement_skill jrs
               JOIN public.skill s ON s.id = jrs.skill_id
               GROUP BY s.id, s.name
               ORDER BY demand_count DESC
               LIMIT 8`
            ),
          ]);
          return {
            institution: orgRes.rows[0] || { id: orgId, name: 'Campus Placement Cell' },
            kpis: statsRes.rows[0],
            campusDrives: drivesRes.rows,
            topSkills: skillsRes.rows,
          };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// 6. CONSULTANT — strictly own consultant_request records
dashboardRouter.get(
  '/dashboards/consultant',
  requireAuth,
  requireRole('CONSULTANT', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const data = await withRlsTransaction(
        {
          dbRole: 'talentra_app',
          userId,
          accountId: req.auth!.accountId,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          const q = await client.query(
            `SELECT
               count(*)::int AS total_requests,
               count(*) FILTER (WHERE crs.code = 'ACCEPTED')::int AS accepted_requests,
               count(*) FILTER (WHERE crs.code = 'PENDING')::int AS pending_requests,
               count(*) FILTER (WHERE crs.code = 'DECLINED')::int AS declined_requests
             FROM public.consultant_request cr
             JOIN public.consultant_request_status crs ON crs.id = cr.consultant_request_status_id
             WHERE cr.consultant_user_account_id = $1 AND cr.deleted_at IS NULL`,
            [userId]
          );
          return { kpis: q.rows[0] };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);
