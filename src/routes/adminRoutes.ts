import { Router } from 'express';
import { z } from 'zod';
import { withRlsTransaction } from '../config/db.js';
import { requireAuth, requirePermission, requireRole } from '../middleware/authMiddleware.js';
import { ApiError } from '../types/auth.js';

export const adminRouter = Router();

const userStatusSchema = z.object({
  statusCode: z.enum(['ACTIVE', 'SUSPENDED', 'DEACTIVATED']),
});

// 1. Paginated Platform Users (safe keyset/offset for 1M+ rows)
adminRouter.get(
  '/admin/users',
  requireAuth,
  requireRole('SYSTEM_ADMIN', 'ADMIN', 'SUPPORT', 'AUDITOR'),
  requirePermission('USER_READ'),
  async (req, res, next) => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const status = typeof req.query.status === 'string' && req.query.status ? req.query.status.toUpperCase() : null;
      const roleFilter = typeof req.query.role === 'string' && req.query.role ? req.query.role.toUpperCase() : null;
      const limit = Math.min(Math.max(Number(req.query.limit || 25), 1), 50);
      const page = Math.max(Number(req.query.page || 1), 1);
      const offset = (page - 1) * limit;

      const { rows, totalCount } = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const [r, cnt] = await Promise.all([
            client.query(
              `SELECT
                  ua.id,
                  ua.login_email,
                  ua.display_name,
                  ast.code AS account_status,
                  ua.last_login_at,
                  ua.failed_login_attempts,
                  ua.created_at,
                  COALESCE(
                    (SELECT string_agg(ar.code, ', ' ORDER BY ar.id)
                     FROM public.user_role ur
                     JOIN public.access_role ar ON ar.id = ur.access_role_id
                     WHERE ur.user_account_id = ua.id AND ur.revoked_at IS NULL),
                    'NONE'
                  ) AS roles
               FROM public.user_account ua
               JOIN public.account_status ast ON ast.id = ua.account_status_id
               WHERE ua.deleted_at IS NULL
                 AND ($1::text IS NULL OR ast.code = $1)
                 AND ($2 = '' OR ua.login_email ILIKE '%' || $2 || '%' OR COALESCE(ua.display_name, '') ILIKE '%' || $2 || '%')
                 AND ($3::text IS NULL OR EXISTS (
                   SELECT 1 FROM public.user_role ur
                   JOIN public.access_role ar ON ar.id = ur.access_role_id
                   WHERE ur.user_account_id = ua.id AND ur.revoked_at IS NULL AND ar.code = $3
                 ))
               ORDER BY ua.id DESC
               LIMIT $4 OFFSET $5`,
              [status, search, roleFilter, limit, offset]
            ),
            client.query(
              `SELECT count(*)::bigint AS total
               FROM public.user_account ua
               JOIN public.account_status ast ON ast.id = ua.account_status_id
               WHERE ua.deleted_at IS NULL
                 AND ($1::text IS NULL OR ast.code = $1)
                 AND ($2 = '' OR ua.login_email ILIKE '%' || $2 || '%' OR COALESCE(ua.display_name, '') ILIKE '%' || $2 || '%')
                 AND ($3::text IS NULL OR EXISTS (
                   SELECT 1 FROM public.user_role ur
                   JOIN public.access_role ar ON ar.id = ur.access_role_id
                   WHERE ur.user_account_id = ua.id AND ur.revoked_at IS NULL AND ar.code = $3
                 ))`,
              [status, search, roleFilter]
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

// Update user account status (Super Admin only)
adminRouter.patch(
  '/admin/users/:id/status',
  requireAuth,
  requireRole('SYSTEM_ADMIN'),
  requirePermission('USER_MANAGE'),
  async (req, res, next) => {
    try {
      const targetId = Number(req.params.id);
      if (!Number.isInteger(targetId) || targetId <= 0) {
        throw new ApiError(400, 'INVALID_ID', 'Invalid user ID.');
      }
      if (targetId === req.auth!.userId) {
        throw new ApiError(400, 'SELF_ACTION_BLOCKED', 'You cannot suspend or deactivate your own Super Admin account.');
      }
      const parsed = userStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid status code.');
      }

      await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const st = await client.query(
            'SELECT id FROM public.account_status WHERE code = $1 LIMIT 1',
            [parsed.data.statusCode]
          );
          await client.query(
            'UPDATE public.user_account SET account_status_id = $1, updated_at = now(), updated_by = $2 WHERE id = $3',
            [st.rows[0].id, req.auth!.userId, targetId]
          );
          await client.query(
            `SELECT public.fn_write_audit_log('UPDATE', 'SUCCESS', 'USER', $1, NULL, NULL, NULL, jsonb_build_object('status', $2::text), NULL, NULL)`,
            [targetId, parsed.data.statusCode]
          );
        }
      );

      res.json({ message: `User #${targetId} updated to ${parsed.data.statusCode}.` });
    } catch (err) {
      next(err);
    }
  }
);

// Single User Detail & Statistics (Super Admin only)
adminRouter.get(
  '/admin/users/:id',
  requireAuth,
  requireRole('SYSTEM_ADMIN', 'SUPPORT', 'AUDITOR'),
  requirePermission('USER_MANAGE'),
  async (req, res, next) => {
    try {
      const targetId = Number(req.params.id);
      if (!Number.isInteger(targetId) || targetId <= 0) {
        throw new ApiError(400, 'INVALID_ID', 'Invalid user ID.');
      }

      const data = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const uRes = await client.query(
            `SELECT ua.id, ua.login_email, ua.display_name, ua.last_login_at, ua.created_at,
                    ast.code AS account_status
             FROM public.user_account ua
             JOIN public.account_status ast ON ast.id = ua.account_status_id
             WHERE ua.id = $1 AND ua.deleted_at IS NULL LIMIT 1`,
            [targetId]
          );
          if (!uRes.rows[0]) throw new ApiError(404, 'NOT_FOUND', 'User not found.');

          const [rolesRes, candRes, orgsRes, auditRes] = await Promise.all([
            client.query(
              `SELECT ar.code AS role_code, ur.account_id, ur.organisation_id, ur.valid_from
               FROM public.user_role ur
               JOIN public.access_role ar ON ar.id = ur.access_role_id
               WHERE ur.user_account_id = $1 AND ur.revoked_at IS NULL
               ORDER BY ar.id`,
              [targetId]
            ),
            client.query(
              `SELECT cp.id, cp.full_name, cp.headline, cp.total_experience_yrs, cp.is_open_to_work,
                      (SELECT count(*)::int FROM public.job_application ja WHERE ja.candidate_profile_id = cp.id AND ja.deleted_at IS NULL) AS applications_count,
                      (SELECT count(*)::int FROM public.candidate_skill cs WHERE cs.candidate_profile_id = cp.id AND cs.deleted_at IS NULL) AS skills_count,
                      (SELECT count(*)::int FROM public.candidate_resume cr WHERE cr.candidate_profile_id = cp.id AND cr.deleted_at IS NULL) AS resumes_count
               FROM public.candidate_profile cp
               WHERE cp.user_account_id = $1 AND cp.deleted_at IS NULL LIMIT 1`,
              [targetId]
            ),
            client.query(
              `SELECT DISTINCT o.id, COALESCE(o.display_name, o.organisation_name) AS name, vs.code AS verification_status
               FROM public.user_role ur
               JOIN public.organisation o ON o.account_id = ur.account_id OR o.id = ur.organisation_id
               JOIN public.verification_status vs ON vs.id = o.verification_status_id
               WHERE ur.user_account_id = $1 AND ur.revoked_at IS NULL AND o.deleted_at IS NULL
               LIMIT 10`,
              [targetId]
            ),
            client.query(
              `SELECT id, created_at, after_data
               FROM public.audit_log
               WHERE actor_user_account_id = $1
               ORDER BY id DESC LIMIT 10`,
              [targetId]
            ),
          ]);

          return {
            user: uRes.rows[0],
            roles: rolesRes.rows,
            candidateProfile: candRes.rows[0] || null,
            organisations: orgsRes.rows,
            recentAudit: auditRes.rows,
          };
        }
      );

      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// 2. Subscriptions, Plans & Licences overview
adminRouter.get(
  '/admin/subscriptions',
  requireAuth,
  requireRole('SYSTEM_ADMIN', 'ADMIN'),
  async (req, res, next) => {
    try {
      // talentra_admin lacks SELECT on subscription_period; use talentra_app with SUPER_ADMIN/ADMIN role context
      const data = await withRlsTransaction(
        { dbRole: 'talentra_app', userId: req.auth!.userId, roleCode: 'SUPER_ADMIN' },
        async (client) => {
          const [plans, periods, recentPeriods, licences] = await Promise.all([
            client.query(
              `SELECT id, plan_code, plan_name, billing_cycle_code AS billing_interval, price_amount, is_active
               FROM public.subscription_plan
               ORDER BY id`
            ),
            client.query(
              `SELECT count(*)::int AS total_periods,
                      count(*) FILTER (WHERE sps.code = 'ACTIVE')::int AS active_periods,
                      count(*) FILTER (WHERE sps.code = 'EXPIRED')::int AS expired_periods,
                      count(*) FILTER (WHERE sps.code = 'PENDING')::int AS pending_periods,
                      count(*) FILTER (WHERE sps.code = 'CANCELLED')::int AS cancelled_periods
               FROM public.subscription_period sp
               LEFT JOIN public.subscription_period_status sps ON sps.id = sp.subscription_status_id`
            ),
            client.query(
              `SELECT sp.id, l.account_id, a.account_name, pl.plan_name, pl.plan_code, sps.code AS status_code,
                      sp.starts_at, sp.ends_at
               FROM public.subscription_period sp
               JOIN public.licence l ON l.id = sp.licence_id
               JOIN public.account a ON a.id = l.account_id
               JOIN public.subscription_plan pl ON pl.id = sp.subscription_plan_id
               LEFT JOIN public.subscription_period_status sps ON sps.id = sp.subscription_status_id
               ORDER BY sp.id DESC LIMIT 25`
            ),
            client.query(
              `SELECT count(*)::int AS total_licences,
                      COALESCE(sum(max_seats), 0)::int AS total_seats
               FROM public.licence`
            ),
          ]);
          return {
            plans: plans.rows,
            periods: periods.rows[0],
            recentPeriods: recentPeriods.rows,
            licences: licences.rows[0],
          };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// 3. Live Security & RBAC posture
adminRouter.get(
  '/admin/security',
  requireAuth,
  requireRole('SYSTEM_ADMIN', 'AUDITOR'),
  requirePermission('AUDIT_READ'),
  async (req, res, next) => {
    try {
      const data = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const [rls, roles] = await Promise.all([
            client.query(`
              SELECT
                count(*)::int AS total_tables,
                count(*) FILTER (WHERE c.relrowsecurity)::int AS rls_enabled,
                (SELECT count(*)::int FROM pg_policies WHERE schemaname IN ('public', 'analytics')) AS total_policies
              FROM pg_class c
              JOIN pg_namespace n ON n.oid = c.relnamespace
              WHERE n.nspname IN ('public', 'analytics') AND c.relkind IN ('r', 'p')
            `),
            client.query(`
              SELECT
                ar.id,
                ar.code AS role_code,
                st.code AS scope_code,
                count(rp.id) FILTER (WHERE rp.revoked_at IS NULL)::int AS active_permissions,
                count(rp.id) FILTER (WHERE rp.revoked_at IS NOT NULL)::int AS revoked_permissions
              FROM public.access_role ar
              JOIN public.scope_type st ON st.id = ar.scope_type_id
              LEFT JOIN public.role_permission rp ON rp.access_role_id = ar.id
              GROUP BY ar.id, ar.code, st.code
              ORDER BY ar.id
            `),
          ]);
          return { rls: rls.rows[0], roles: roles.rows };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// 4. Partitioned Audit Logs stream (read-only, filtered, paginated)
adminRouter.get(
  '/admin/audit-logs',
  requireAuth,
  requireRole('SYSTEM_ADMIN', 'ADMIN', 'AUDITOR'),
  requirePermission('AUDIT_READ'),
  async (req, res, next) => {
    try {
      const limit = Math.min(Math.max(Number(req.query.limit || 25), 1), 100);
      const page = Math.max(Number(req.query.page || 1), 1);
      const offset = (page - 1) * limit;
      const action = typeof req.query.action === 'string' && req.query.action ? req.query.action.toUpperCase() : null;
      const outcome = typeof req.query.outcome === 'string' && req.query.outcome ? req.query.outcome.toUpperCase() : null;
      const actor = typeof req.query.actor === 'string' ? req.query.actor.trim() : '';
      const entityId = req.query.entityId && /^\d+$/.test(String(req.query.entityId)) ? Number(req.query.entityId) : null;

      const { rows, totalCount } = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const [r, cnt] = await Promise.all([
            client.query(
              `SELECT
                  al.id,
                  al.occurred_at,
                  aa.code AS action_code,
                  ao.code AS outcome_code,
                  aet.code AS entity_type_code,
                  al.entity_id,
                  ua.login_email AS actor_email,
                  al.after_data,
                  al.metadata
               FROM public.audit_log al
               JOIN public.audit_action aa ON aa.id = al.audit_action_id
               JOIN public.audit_outcome ao ON ao.id = al.audit_outcome_id
               LEFT JOIN public.audit_entity_type aet ON aet.id = al.audit_entity_type_id
               LEFT JOIN public.user_account ua ON ua.id = al.actor_user_account_id
               WHERE ($1::text IS NULL OR aa.code = $1)
                 AND ($2::text IS NULL OR ao.code = $2)
                 AND ($3 = '' OR COALESCE(ua.login_email, '') ILIKE '%' || $3 || '%')
                 AND ($4::bigint IS NULL OR al.entity_id = $4)
               ORDER BY al.occurred_at DESC, al.id DESC
               LIMIT $5 OFFSET $6`,
              [action, outcome, actor, entityId, limit, offset]
            ),
            client.query(
              `SELECT count(*)::int AS cnt
               FROM public.audit_log al
               JOIN public.audit_action aa ON aa.id = al.audit_action_id
               JOIN public.audit_outcome ao ON ao.id = al.audit_outcome_id
               LEFT JOIN public.user_account ua ON ua.id = al.actor_user_account_id
               WHERE ($1::text IS NULL OR aa.code = $1)
                 AND ($2::text IS NULL OR ao.code = $2)
                 AND ($3 = '' OR COALESCE(ua.login_email, '') ILIKE '%' || $3 || '%')
                 AND ($4::bigint IS NULL OR al.entity_id = $4)`,
              [action, outcome, actor, entityId]
            ),
          ]);
          return { rows: r.rows, totalCount: cnt.rows[0]?.cnt ?? 0 };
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
