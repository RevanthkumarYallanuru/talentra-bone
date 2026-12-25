import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { authRouter } from './routes/authRoutes.js';
import { orgRouter } from './routes/orgRoutes.js';
import { dashboardRouter } from './routes/dashboardRoutes.js';
import { recruitmentRouter } from './routes/recruitmentRoutes.js';
import { analyticsRouter } from './routes/analyticsRoutes.js';
import { adminRouter } from './routes/adminRoutes.js';
import { workspaceRouter } from './routes/workspaceRoutes.js';
import { publicRouter } from './routes/publicRoutes.js';
import { candidatePortalRouter } from './routes/candidatePortalRoutes.js';
import { recruiterWorkflowRouter } from './routes/recruiterWorkflowRoutes.js';
import { operationsRouter } from './routes/operationsRoutes.js';
import { gigRouter } from './routes/gigRoutes.js';
import { accountAndEmployerRouter } from './organisation/index.js';
import { requireAuth, requirePermission, requireRole } from './middleware/authMiddleware.js';
import { withRlsTransaction } from './config/db.js';
import { ApiError } from './types/auth.js';

const app = express();
const port = Number(process.env.PORT || 4000);
const allowedOrigins = (process.env.ALLOWED_ORIGINS || 'http://localhost:5173')
  .split(',')
  .map((s) => s.trim());

app.use(helmet());
app.use(cors({ origin: allowedOrigins, credentials: true }));
app.use(cookieParser());
app.use(express.json({ limit: '8mb' }));

// Health check (no sensitive metadata exposed)
app.get('/api/v1/health', (_req, res) => {
  res.json({ status: 'ok', service: 'talentra-api' });
});

// Public Job Portal & Workforce Directory routes (read-only, non-PII)
app.use('/api/v1', publicRouter);

// Phase 1 Auth routes
app.use('/api/v1/auth', authRouter);

// Phase 3 Organisation, Consultancy & Recruiter routes
app.use('/api/v1', orgRouter);

// Phase 4 Role-Specific Dashboard routes
app.use('/api/v1', dashboardRouter);

// Phase 5 Recruitment Operations routes
app.use('/api/v1', recruitmentRouter);

// Phase 6 Analytics routes
app.use('/api/v1', analyticsRouter);

// Super Admin Live Console routes (Users, Subscriptions, Security, Audit Logs)
app.use('/api/v1', adminRouter);

// Role Workspace routes (Admin Ops, Candidate, Org Settings/Employees, Recruiter, Consultant)
app.use('/api/v1', workspaceRouter);

// Candidate Experience, Resume Versioning, Bookmarks, Apply & Dashboard Summary
app.use('/api/v1', candidatePortalRouter);

// Recruiter Applicant Review, Notes, Interviews & Centralized Notifications
app.use('/api/v1', recruiterWorkflowRouter);

// Full Role-Based Business Operations (Job Create/Close, Recruiter Assign, Employee Add, Role Assign)
app.use('/api/v1', operationsRouter);

// Gig Marketplace Module (existing gig_* & wallet_* schema)
app.use('/api/v1', gigRouter);

// Separated Account Admin (account_id), Employer (organisation_id), Consultant Submission & TPO Module
app.use('/api/v1', accountAndEmployerRouter);

// Protected RBAC + RLS verification endpoints
app.get(
  '/api/v1/platform/overview',
  requireAuth,
  requireRole('SYSTEM_ADMIN'),
  requirePermission('ANALYTICS_READ'),
  async (req, res, next) => {
    try {
      const data = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, roleCode: req.auth!.roleCode },
        async (client) => {
          const counts = await client.query(`
            SELECT
              (SELECT count(*) FROM public.user_account WHERE deleted_at IS NULL) AS total_users,
              (SELECT count(*) FROM public.candidate_profile WHERE deleted_at IS NULL) AS total_candidates,
              (SELECT count(*) FROM public.organisation WHERE deleted_at IS NULL AND organisation_type_id = 1) AS total_organisations,
              (SELECT count(*) FROM public.organisation WHERE deleted_at IS NULL AND organisation_type_id IN (2, 3)) AS total_consultancies,
              (SELECT count(*) FROM public.job_requirement WHERE deleted_at IS NULL) AS total_jobs,
              (SELECT count(*) FROM public.job_application WHERE deleted_at IS NULL) AS total_applications
          `);
          return counts.rows[0];
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

app.get(
  '/api/v1/organisation/me',
  requireAuth,
  requirePermission('ORG_READ'),
  async (req, res, next) => {
    try {
      const data = await withRlsTransaction(
        {
          dbRole: 'talentra_app',
          userId: req.auth!.userId,
          accountId: req.auth!.accountId,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          const orgRes = await client.query(
            `SELECT id, account_id, organisation_name, display_name, organisation_type_id, verification_status_id
             FROM public.organisation
             LIMIT 25`
          );
          return orgRes.rows;
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// 404 handler
app.use((_req, res) => {
  res.status(404).json({ error: 'NOT_FOUND', message: 'Endpoint not found.' });
});

// Centralized error handler (never leaks stack traces or DB internals)
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof ApiError) {
    res.status(err.statusCode).json({ error: err.code, message: err.message });
    return;
  }
  console.error('[API ERROR]', err instanceof Error ? err.message : 'Unknown error');
  res.status(500).json({ error: 'INTERNAL_ERROR', message: 'An unexpected server error occurred.' });
});

app.listen(port, () => {
  console.log(`Talentra API listening on http://localhost:${port}`);
});
