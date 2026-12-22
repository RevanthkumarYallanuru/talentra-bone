import { Router } from 'express';
import { withRlsTransaction } from '../config/db.js';
import { requireAuth, requirePermission, requireRole } from '../middleware/authMiddleware.js';

export const analyticsRouter = Router();

const funnelCache = new Map<string, { data: unknown; expiresAt: number }>();
const growthCache = new Map<string, { data: unknown; expiresAt: number }>();

function toDateId(val: unknown, fallback: number): number {
  if (typeof val !== 'string') return fallback;
  const cleaned = val.replaceAll('-', '');
  return /^\d{8}$/.test(cleaned) ? Number(cleaned) : fallback;
}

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

// Hiring funnel time-series from analytics.agg_hiring_funnel_daily
// Strictly denied for CANDIDATE / RECRUITER / CONSULTANT (no direct warehouse exposure)
analyticsRouter.get(
  '/analytics/hiring-funnel',
  requireAuth,
  requirePermission('ANALYTICS_READ'),
  requireRole('SYSTEM_ADMIN', 'SUPPORT', 'AUDITOR', 'ANALYST', 'ACCOUNT_ADMIN'),
  async (req, res, next) => {
    try {
      const fromId = toDateId(req.query.dateFrom, 20240101);
      const toId = toDateId(req.query.dateTo, 20271231);
      const { granularity, truncUnit, format } = resolveGranularity(req.query.granularity);
      const isGlobal = req.auth!.roleCode !== 'ACCOUNT_ADMIN';
      const cacheKey = `${isGlobal ? 'G' : req.auth!.accountId}:${granularity}:${fromId}:${toId}`;
      const hit = funnelCache.get(cacheKey);
      if (hit && hit.expiresAt > Date.now()) {
        res.json({ data: hit.data, scope: isGlobal ? 'GLOBAL' : 'ACCOUNT', granularity, range: { fromId, toId }, cached: true });
        return;
      }

      const data = await withRlsTransaction(
        {
          dbRole: isGlobal ? 'talentra_admin' : 'talentra_bi_reader',
          userId: req.auth!.userId,
          accountId: req.auth!.accountId,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          const rows = await client.query(
            `SELECT
                to_char(date_trunc('${truncUnit}', dd.calendar_date), '${format}') AS period,
                COALESCE(SUM(a.applications_submitted_cnt), 0)::bigint AS submitted,
                COALESCE(SUM(a.shortlisted_cnt), 0)::bigint AS shortlisted,
                COALESCE(SUM(a.interviews_cnt), 0)::bigint AS interviews,
                COALESCE(SUM(a.offers_cnt), 0)::bigint AS offers,
                COALESCE(SUM(a.hires_cnt), 0)::bigint AS hires
             FROM analytics.agg_hiring_funnel_daily a
             JOIN analytics.dim_date dd ON dd.id = a.date_id
             LEFT JOIN analytics.dim_account da ON da.id = a.account_id
             WHERE dd.calendar_date IS NOT NULL
               AND a.date_id BETWEEN $1 AND $2
               AND ($3::boolean OR da.source_account_id = $4)
             GROUP BY date_trunc('${truncUnit}', dd.calendar_date)
             ORDER BY date_trunc('${truncUnit}', dd.calendar_date)`,
            [fromId, toId, isGlobal, req.auth!.accountId]
          );
          return rows.rows;
        }
      );

      funnelCache.set(cacheKey, { data, expiresAt: Date.now() + 60_000 });
      res.json({ data, scope: isGlobal ? 'GLOBAL' : 'ACCOUNT', granularity, range: { fromId, toId }, cached: false });
    } catch (err) {
      next(err);
    }
  }
);

// Platform growth time-series (global admins / analysts / auditors only)
analyticsRouter.get(
  '/analytics/platform-growth',
  requireAuth,
  requirePermission('ANALYTICS_READ'),
  requireRole('SYSTEM_ADMIN', 'AUDITOR', 'ANALYST'),
  async (req, res, next) => {
    try {
      const fromId = toDateId(req.query.dateFrom, 20240101);
      const toId = toDateId(req.query.dateTo, 20271231);
      const { granularity, truncUnit, format } = resolveGranularity(req.query.granularity);
      const gKey = `${granularity}:${fromId}:${toId}`;
      const gHit = growthCache.get(gKey);
      if (gHit && gHit.expiresAt > Date.now()) {
        res.json({ data: gHit.data, granularity, range: { fromId, toId }, cached: true });
        return;
      }

      const data = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const rows = await client.query(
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
          );
          return rows.rows;
        }
      );
      growthCache.set(gKey, { data, expiresAt: Date.now() + 60_000 });
      res.json({ data, granularity, range: { fromId, toId }, cached: false });
    } catch (err) {
      next(err);
    }
  }
);
