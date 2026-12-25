import crypto from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { withRlsTransaction } from '../config/db.js';
import { requireAuth, requireRole } from '../middleware/authMiddleware.js';
import { ApiError } from '../types/auth.js';

export const accountAndEmployerRouter = Router();

function resolveScopedAccountId(req: Request): number {
  if (req.auth!.roleCode === 'SYSTEM_ADMIN') {
    const qAcc = Number(req.query.accountId || req.body?.accountId);
    if (Number.isInteger(qAcc) && qAcc > 0) return qAcc;
  }
  const accRule = req.auth!.roles.find(
    (r) => r.roleCode === 'ACCOUNT_ADMIN' && r.accountId !== null && (!req.auth!.accountId || r.accountId === req.auth!.accountId)
  );
  const accountId = accRule?.accountId ?? req.auth!.accountId;
  if (!accountId) {
    throw new ApiError(403, 'ACCOUNT_SCOPE_REQUIRED', 'An active Account Admin scope (account_id) is required.');
  }
  return accountId;
}

function resolveEmployerOrgId(req: Request): number {
  if (req.auth!.roleCode === 'SYSTEM_ADMIN') {
    const qOrg = Number(req.query.organisationId || req.body?.organisationId);
    if (Number.isInteger(qOrg) && qOrg > 0) return qOrg;
  }
  const empRole = req.auth!.roles.find(
    (r) =>
      r.roleCode === 'HIRING_MANAGER' &&
      r.organisationId !== null &&
      (!req.auth!.organisationId || r.organisationId === req.auth!.organisationId)
  );
  if (!empRole?.organisationId) {
    throw new ApiError(
      403,
      'ORGANISATION_SCOPE_REQUIRED',
      'Employer authority requires an active organisation-scoped assignment (organisation_id).'
    );
  }
  return empRole.organisationId;
}

const PRIVACY_CONSENT_OK_SQL = `NOT EXISTS (
  SELECT 1
  FROM (
    SELECT ca.code
    FROM public.user_consent uc
    JOIN public.consent_policy_version cpv ON cpv.id = uc.consent_policy_version_id
    JOIN public.consent_type ct ON ct.id = cpv.consent_type_id AND ct.code = 'PRIVACY'
    JOIN public.consent_action ca ON ca.id = uc.consent_action_id
    WHERE uc.user_account_id = cp.user_account_id
    ORDER BY uc.recorded_at DESC, uc.id DESC
    LIMIT 1
  ) latest_c
  WHERE latest_c.code = 'REVOKED'
)`;

async function assertVerifiedActiveEmployerOrg(
  client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> },
  orgId: number
): Promise<void> {
  const res = await client.query(
    `SELECT ot.code AS org_type, os.code AS org_status, vs.code AS ver_status
     FROM public.organisation o
     JOIN public.organisation_type ot ON ot.id = o.organisation_type_id
     JOIN public.organisation_status os ON os.id = o.organisation_status_id
     JOIN public.verification_status vs ON vs.id = o.verification_status_id
     WHERE o.id = $1 AND o.deleted_at IS NULL LIMIT 1`,
    [orgId]
  );
  if (!res.rows[0]) throw new ApiError(404, 'ORG_NOT_FOUND', 'Organisation not found.');
  if (res.rows[0].org_type === 'PUBLIC_SECTOR') {
    throw new ApiError(403, 'TPO_RESTRICTED', 'Placement Officers (TPO) cannot perform employer hiring actions.');
  }
  if (res.rows[0].org_status !== 'ACTIVE') {
    throw new ApiError(403, 'ORG_INACTIVE', 'Organisation is suspended or inactive.');
  }
  if (res.rows[0].ver_status !== 'VERIFIED') {
    throw new ApiError(403, 'ORG_UNVERIFIED', 'Admin verification approval is required before enabling hiring actions.');
  }
}

function buildRegistrationRecord(rawIdentifier: string) {
  const clean = rawIdentifier.trim();
  const tail = clean.slice(-4) || '0000';
  const masked = `***-**-${tail}`;
  const encrypted = crypto.createHash('sha256').update(`enc:${clean}`).digest();
  const hmac = crypto.createHmac('sha256', 'talentra-reg-hmac').update(clean.toUpperCase()).digest();
  return { masked, encrypted, hmac };
}

// ============================================================================
// 1. ACCOUNT ADMIN CONSOLE — strictly scoped by account_id
//    Commercial capacity: subscriptions, wallet, invoices, seats, child orgs.
//    Never exposes organisation candidate pipelines or unrestricted job mutations.
// ============================================================================

accountAndEmployerRouter.get(
  '/account/overview',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const accountId = resolveScopedAccountId(req);
      const data = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          const accRes = await client.query(
            `SELECT a.id, a.account_name, a.account_code, a.primary_contact_name, a.primary_contact_email,
                    als.code AS lifecycle_status, a.created_at
             FROM public.account a
             JOIN public.account_lifecycle_status als ON als.id = a.account_lifecycle_status_id
             WHERE a.id = $1 AND a.deleted_at IS NULL LIMIT 1`,
            [accountId]
          );
          if (!accRes.rows[0]) throw new ApiError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');

          const [orgsRes, licRes, subRes, walRes, jobSummaryRes] = await Promise.all([
            client.query(
              `SELECT o.id, o.organisation_name, COALESCE(o.display_name, o.organisation_name) AS display_name,
                      ot.code AS organisation_type, os.code AS organisation_status,
                      vs.code AS verification_status, o.website_url, o.verified_at,
                      vrm.identifier_masked,
                      (SELECT count(*)::int FROM public.job_requirement jr WHERE jr.organisation_id = o.id AND jr.deleted_at IS NULL) AS total_jobs,
                      (SELECT count(*)::int FROM public.job_requirement jr WHERE jr.organisation_id = o.id AND jr.deleted_at IS NULL AND jr.job_status_id = 1) AS open_jobs,
                      (SELECT count(*)::int FROM public.user_role ur JOIN public.access_role ar ON ar.id = ur.access_role_id
                       WHERE ur.organisation_id = o.id AND ar.code = 'HIRING_MANAGER' AND ur.revoked_at IS NULL AND (ur.valid_to IS NULL OR ur.valid_to > now())) AS active_employers,
                      (SELECT count(*)::int FROM public.organisation_recruiter orec
                       WHERE orec.organisation_id = o.id AND orec.revoked_at IS NULL AND (orec.valid_to IS NULL OR orec.valid_to > now())) AS active_recruiters
               FROM public.organisation o
               JOIN public.organisation_type ot ON ot.id = o.organisation_type_id
               JOIN public.organisation_status os ON os.id = o.organisation_status_id
               JOIN public.verification_status vs ON vs.id = o.verification_status_id
               LEFT JOIN LATERAL (
                 SELECT identifier_masked FROM public.v_organisation_registration_masked m
                 WHERE m.organisation_id = o.id ORDER BY m.id DESC LIMIT 1
               ) vrm ON true
               WHERE o.account_id = $1 AND o.deleted_at IS NULL
               ORDER BY o.id ASC`,
              [accountId]
            ),
            client.query(
              `SELECT l.id, l.licence_code, lt.code AS licence_type, ls.code AS status_code,
                      l.max_seats, l.max_devices_per_user, l.valid_from, l.valid_to,
                      (SELECT count(*)::int FROM public.licence_seat_allocation lsa
                       WHERE lsa.licence_id = l.id AND lsa.released_at IS NULL AND lsa.revoked_at IS NULL
                         AND (lsa.allocated_to IS NULL OR lsa.allocated_to > now())) AS allocated_seats
               FROM public.licence l
               JOIN public.licence_type lt ON lt.id = l.licence_type_id
               JOIN public.licence_status ls ON ls.id = l.licence_status_id
               WHERE l.account_id = $1
               ORDER BY (ls.code = 'ACTIVE') DESC, l.id DESC LIMIT 1`,
              [accountId]
            ),
            client.query(
              `SELECT sp.id, pl.plan_code, pl.plan_name, sps.code AS status_code,
                      sp.starts_at, sp.ends_at, sp.purchased_price_amount, sp.purchased_billing_cycle_code
               FROM public.subscription_period sp
               JOIN public.licence l ON l.id = sp.licence_id
               JOIN public.subscription_plan pl ON pl.id = sp.subscription_plan_id
               JOIN public.subscription_period_status sps ON sps.id = sp.subscription_status_id
               WHERE l.account_id = $1
               ORDER BY (sps.code = 'ACTIVE') DESC, sp.id DESC LIMIT 1`,
              [accountId]
            ),
            client.query(
              `SELECT w.id, w.wallet_code, ws.code AS status_code, w.available_balance, w.reserved_balance
               FROM public.wallet w
               JOIN public.wallet_status ws ON ws.id = w.wallet_status_id
               WHERE w.account_id = $1
               ORDER BY w.is_active DESC, w.id DESC LIMIT 1`,
              [accountId]
            ),
            // Account-level aggregate job counts ONLY (no candidate pipeline records exposed to Account Admin)
            client.query(
              `SELECT
                 count(*)::int AS total_jobs,
                 count(*) FILTER (WHERE jr.job_status_id = 1)::int AS open_jobs,
                 count(*) FILTER (WHERE jr.is_open_to_consultants = true)::int AS consultant_open_jobs
               FROM public.job_requirement jr
               JOIN public.organisation o ON o.id = jr.organisation_id
               WHERE o.account_id = $1 AND o.deleted_at IS NULL AND jr.deleted_at IS NULL`,
              [accountId]
            ),
          ]);

          return {
            account: accRes.rows[0],
            organisations: orgsRes.rows,
            activeLicence: licRes.rows[0] || null,
            activeSubscription: subRes.rows[0] || null,
            wallet: walRes.rows[0] || null,
            jobSummary: jobSummaryRes.rows[0],
          };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

const createChildOrgSchema = z.object({
  organisationName: z.string().min(2).max(180),
  displayName: z.string().min(2).max(180).optional(),
  organisationType: z.enum(['EMPLOYER', 'CONSULTANCY', 'AGENCY', 'PUBLIC_SECTOR']).default('EMPLOYER'),
  websiteUrl: z.string().url().max(255).optional().or(z.literal('')),
  description: z.string().max(1000).optional(),
  registrationTypeCode: z.enum(['TAX_ID', 'COMPANY_NO', 'VAT']).default('COMPANY_NO'),
  registrationIdentifier: z.string().min(4).max(60).optional().or(z.literal('')),
  parentOrganisationId: z.number().int().positive().nullable().optional(),
});

accountAndEmployerRouter.post(
  '/account/organisations',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const accountId = resolveScopedAccountId(req);
      const parsed = createChildOrgSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid child organisation payload');
      }
      const d = parsed.data;

      const created = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          const [otRes, osRes, vsRes] = await Promise.all([
            client.query(`SELECT id FROM public.organisation_type WHERE code = $1 LIMIT 1`, [d.organisationType]),
            client.query(`SELECT id FROM public.organisation_status WHERE code = 'ACTIVE' LIMIT 1`),
            client.query(`SELECT id FROM public.verification_status WHERE code = 'PENDING' LIMIT 1`),
          ]);

          const ins = await client.query(
            `INSERT INTO public.organisation (
               account_id, organisation_type_id, organisation_status_id, verification_status_id,
               organisation_name, display_name, website_url, description, created_by, updated_by
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)
             RETURNING id, organisation_name`,
            [
              accountId,
              otRes.rows[0].id,
              osRes.rows[0].id,
              vsRes.rows[0].id,
              d.organisationName.trim(),
              (d.displayName || d.organisationName).trim(),
              d.websiteUrl || null,
              d.description || null,
              req.auth!.userId,
            ]
          );
          const childOrgId = Number(ins.rows[0].id);

          if (d.registrationIdentifier && d.registrationIdentifier.trim().length >= 4) {
            const rt = await client.query(`SELECT id FROM public.registration_type WHERE code = $1 LIMIT 1`, [d.registrationTypeCode]);
            const reg = buildRegistrationRecord(d.registrationIdentifier);
            await client.query(
              `INSERT INTO public.organisation_registration (
                 organisation_id, registration_type_id, country_id,
                 identifier_encrypted, identifier_hmac, identifier_masked, key_version,
                 issued_date, created_by, updated_by
               ) VALUES ($1, $2, 1, $3, $4, $5, 1, CURRENT_DATE, $6, $6)`,
              [childOrgId, rt.rows[0].id, reg.encrypted, reg.hmac, reg.masked, req.auth!.userId]
            );
          }

          if (d.parentOrganisationId) {
            await client.query(
              `SELECT public.fn_set_organisation_parent($1, $2, now(), NULL)`,
              [d.parentOrganisationId, childOrgId]
            );
          }

          await client.query(
            `SELECT public.fn_write_audit_log('CREATE', 'SUCCESS', 'ORGANISATION', $1, 'ACCOUNT', $2, NULL, jsonb_build_object('type', $3::text, 'verification_status', 'PENDING'), NULL, NULL)`,
            [childOrgId, accountId, d.organisationType]
          );

          return { id: childOrgId, organisationName: ins.rows[0].organisation_name, verificationStatus: 'PENDING' };
        }
      );

      res.status(201).json({ data: created });
    } catch (err) {
      if ((err as { code?: string })?.code === '23P01' || (err instanceof Error && /ex_org_hier_single_parent_per_period|exclusion constraint/i.test(err.message))) {
        next(new ApiError(409, 'HIERARCHY_ALREADY_LINKED', 'This child organisation already has an active parent link.'));
        return;
      }
      if (err instanceof Error && /cycle|depth|Cross-account/i.test(err.message)) {
        next(new ApiError(400, 'HIERARCHY_VIOLATION', err.message));
        return;
      }
      next(err);
    }
  }
);

accountAndEmployerRouter.get(
  '/account/hierarchy',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const accountId = resolveScopedAccountId(req);
      const data = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          const edges = await client.query(
            `SELECT oh.id, oh.parent_organisation_id,
                    COALESCE(po.display_name, po.organisation_name) AS parent_name,
                    oh.child_organisation_id,
                    COALESCE(co.display_name, co.organisation_name) AS child_name,
                    oh.valid_from, oh.valid_to
             FROM public.organisation_hierarchy oh
             JOIN public.organisation po ON po.id = oh.parent_organisation_id AND po.deleted_at IS NULL
             JOIN public.organisation co ON co.id = oh.child_organisation_id AND co.deleted_at IS NULL
             WHERE po.account_id = $1 AND co.account_id = $1
               AND (oh.valid_to IS NULL OR oh.valid_to > now())
             ORDER BY oh.id DESC`,
            [accountId]
          );
          return edges.rows;
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

const linkHierarchySchema = z.object({
  parentOrganisationId: z.number().int().positive(),
  childOrganisationId: z.number().int().positive(),
});

accountAndEmployerRouter.post(
  '/account/hierarchy',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const accountId = resolveScopedAccountId(req);
      const parsed = linkHierarchySchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Valid parent and child organisation IDs are required.');
      const { parentOrganisationId, childOrganisationId } = parsed.data;
      if (parentOrganisationId === childOrganisationId) {
        throw new ApiError(400, 'HIERARCHY_CYCLE', 'An organisation cannot be its own parent.');
      }

      const result = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          const own = await client.query(
            `SELECT count(*)::int AS cnt FROM public.organisation
             WHERE account_id = $1 AND id IN ($2, $3) AND deleted_at IS NULL`,
            [accountId, parentOrganisationId, childOrganisationId]
          );
          if (own.rows[0]?.cnt !== 2) {
            throw new ApiError(403, 'FORBIDDEN', 'Both organisations must belong to your account.');
          }
          // Enforces cycle-free DAG, max depth <= 5, advisory lock, and audit log inside PostgreSQL
          const h = await client.query(
            `SELECT public.fn_set_organisation_parent($1, $2, now(), NULL) AS hierarchy_id`,
            [parentOrganisationId, childOrganisationId]
          );
          return { hierarchyId: h.rows[0].hierarchy_id };
        }
      );
      res.status(201).json({ data: result });
    } catch (err) {
      if ((err as { code?: string })?.code === '23P01' || (err instanceof Error && /ex_org_hier_single_parent_per_period|exclusion constraint/i.test(err.message))) {
        next(new ApiError(409, 'HIERARCHY_ALREADY_LINKED', 'This child organisation already has an active parent link.'));
        return;
      }
      if (err instanceof Error && /cycle|depth|Cross-account/i.test(err.message)) {
        next(new ApiError(400, 'HIERARCHY_VIOLATION', err.message));
        return;
      }
      next(err);
    }
  }
);

// Account Billing, Subscriptions, Licences, Wallet, Payment Orders & Invoices
accountAndEmployerRouter.get(
  '/account/billing',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const accountId = resolveScopedAccountId(req);
      const data = await withRlsTransaction(
        {
          dbRole: req.auth!.roleCode === 'SYSTEM_ADMIN' ? 'talentra_admin' : 'talentra_app',
          userId: req.auth!.userId,
          accountId,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          const [licRes, subRes, planRes, walRes, ledgerRes, invRes, payRes] = await Promise.all([
            client.query(
              `SELECT l.id, l.licence_code, lt.code AS licence_type, ls.code AS status_code,
                      l.max_seats, l.max_devices_per_user, l.valid_from, l.valid_to,
                      (SELECT count(*)::int FROM public.licence_seat_allocation lsa
                       WHERE lsa.licence_id = l.id AND lsa.released_at IS NULL AND lsa.revoked_at IS NULL
                         AND (lsa.allocated_to IS NULL OR lsa.allocated_to > now())) AS allocated_seats
               FROM public.licence l
               JOIN public.licence_type lt ON lt.id = l.licence_type_id
               JOIN public.licence_status ls ON ls.id = l.licence_status_id
               WHERE l.account_id = $1 ORDER BY l.id DESC LIMIT 10`,
              [accountId]
            ),
            client.query(
              `SELECT sp.id, sp.licence_id, pl.plan_code, pl.plan_name, sps.code AS status_code,
                      sp.starts_at, sp.ends_at, sp.purchased_price_amount, sp.purchased_billing_cycle_code
               FROM public.subscription_period sp
               JOIN public.licence l ON l.id = sp.licence_id
               JOIN public.subscription_plan pl ON pl.id = sp.subscription_plan_id
               JOIN public.subscription_period_status sps ON sps.id = sp.subscription_status_id
               WHERE l.account_id = $1 ORDER BY sp.id DESC LIMIT 10`,
              [accountId]
            ),
            client.query(
              `SELECT id, plan_code, plan_name, plan_description, billing_cycle_code, price_amount
               FROM public.subscription_plan WHERE is_active = true ORDER BY price_amount ASC, id ASC`
            ),
            client.query(
              `SELECT w.id, w.wallet_code, ws.code AS status_code, w.available_balance, w.reserved_balance
               FROM public.wallet w
               JOIN public.wallet_status ws ON ws.id = w.wallet_status_id
               WHERE w.account_id = $1 ORDER BY w.is_active DESC, w.id DESC LIMIT 1`,
              [accountId]
            ),
            client.query(
              `SELECT wle.id, wle.transaction_type_code, wle.transaction_direction,
                      wle.credit_amount, wle.balance_after, wle.description, wle.created_at
               FROM public.wallet_ledger_entry wle
               JOIN public.wallet w ON w.id = wle.wallet_id
               WHERE w.account_id = $1
               ORDER BY wle.id DESC LIMIT 20`,
              [accountId]
            ),
            client.query(
              `SELECT i.id, i.invoice_number, i.invoice_type_code, ist.code AS status_code,
                      i.total_amount, i.issued_at, i.due_at, i.paid_at
               FROM public.invoice i
               JOIN public.invoice_status ist ON ist.id = i.invoice_status_id
               WHERE i.account_id = $1 ORDER BY i.id DESC LIMIT 15`,
              [accountId]
            ),
            client.query(
              `SELECT po.id, po.payment_purpose_code, pos.code AS status_code,
                      po.amount, po.payment_method_code, po.provider_order_reference,
                      po.initiated_at, po.settled_at
               FROM public.payment_order po
               JOIN public.payment_order_status pos ON pos.id = po.payment_status_id
               WHERE po.account_id = $1 ORDER BY po.id DESC LIMIT 15`,
              [accountId]
            ),
          ]);

          return {
            licences: licRes.rows,
            subscriptions: subRes.rows,
            plans: planRes.rows,
            wallet: walRes.rows[0] || null,
            walletLedger: ledgerRes.rows,
            invoices: invRes.rows,
            paymentOrders: payRes.rows,
          };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

const purchaseSubSchema = z.object({
  planId: z.number().int().positive(),
  maxSeats: z.number().int().min(1).max(500).default(15),
  maxDevicesPerUser: z.number().int().min(1).max(10).default(3),
});

accountAndEmployerRouter.post(
  '/account/subscriptions/purchase',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const accountId = resolveScopedAccountId(req);
      const parsed = purchaseSubSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid plan purchase');
      const d = parsed.data;

      const result = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          const planRes = await client.query(
            `SELECT id, plan_code, plan_name, billing_cycle_code, billing_cycle_count, price_amount, currency_id
             FROM public.subscription_plan WHERE id = $1 AND is_active = true LIMIT 1`,
            [d.planId]
          );
          if (!planRes.rows[0]) throw new ApiError(404, 'PLAN_NOT_FOUND', 'Subscription plan not found.');
          const plan = planRes.rows[0];

          const accRes = await client.query(`SELECT account_name FROM public.account WHERE id = $1 LIMIT 1`, [accountId]);

          // Ensure active licence exists or create/upgrade one for this account
          const existingLic = await client.query(
            `SELECT id FROM public.licence WHERE account_id = $1 AND licence_status_id = 1 ORDER BY id DESC LIMIT 1`,
            [accountId]
          );
          let licenceId: number;
          if (existingLic.rows[0]) {
            licenceId = Number(existingLic.rows[0].id);
            await client.query(
              `UPDATE public.licence
               SET max_seats = GREATEST(max_seats, $1),
                   max_devices_per_user = $2,
                   valid_to = now() + interval '1 year',
                   updated_at = now(), updated_by = $3
               WHERE id = $4`,
              [d.maxSeats, d.maxDevicesPerUser, req.auth!.userId, licenceId]
            );
          } else {
            const licCode = `LIC-${accountId}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
            const insLic = await client.query(
              `INSERT INTO public.licence (
                 account_id, licence_type_id, licence_status_id, licence_code,
                 max_seats, max_devices_per_user, valid_from, valid_to, activated_at, created_by, updated_by
               ) VALUES ($1, 2, 1, $2, $3, $4, now(), now() + interval '1 year', now(), $5, $5)
               RETURNING id`,
              [accountId, licCode, d.maxSeats, d.maxDevicesPerUser, req.auth!.userId]
            );
            licenceId = Number(insLic.rows[0].id);
          }

          const intervalSql = plan.billing_cycle_code === 'ANNUAL' ? '1 year' : '1 month';
          const subIns = await client.query(
            `INSERT INTO public.subscription_period (
               licence_id, subscription_plan_id, subscription_status_id,
               starts_at, ends_at, activated_at, purchased_price_amount, purchased_currency_id,
               purchased_billing_cycle_code, purchased_billing_cycle_count, plan_snapshot, created_by, updated_by
             ) VALUES (
               $1, $2, 1, now(), now() + $3::interval, now(), $4, $5, $6, $7,
               jsonb_build_object('plan_code', $8::text, 'plan_name', $9::text), $10, $10
             ) RETURNING id`,
            [
              licenceId, plan.id, intervalSql, plan.price_amount, plan.currency_id,
              plan.billing_cycle_code, plan.billing_cycle_count || 1, plan.plan_code, plan.plan_name, req.auth!.userId,
            ]
          );
          const subId = Number(subIns.rows[0].id);

          const ordRef = `ORD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
          const payIns = await client.query(
            `INSERT INTO public.payment_order (
               account_id, subscription_period_id, payment_purpose_code, payment_status_id,
               payment_provider_code, provider_order_reference, provider_payment_reference,
               idempotency_key, amount, currency_id, base_amount, base_currency_id, exchange_rate,
               payment_method_code, initiated_at, settled_at, created_by, updated_by
             ) VALUES (
               $1, $2, 'SUBSCRIPTION', 2, 'INTERNAL_BILLING', $3, $4, $5,
               $6, $7, $6, $7, 1.0, 'CARD', now(), now(), $8, $8
             ) RETURNING id`,
            [accountId, subId, ordRef, `PAY-${ordRef}`, crypto.randomUUID(), plan.price_amount, plan.currency_id, req.auth!.userId]
          );

          const invNum = `INV-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
          await client.query(
            `INSERT INTO public.invoice (
               account_id, payment_order_id, subscription_period_id, invoice_number,
               invoice_status_id, invoice_type_code, billing_name_snapshot, billing_address_snapshot, invoice_currency_id,
               subtotal_amount, discount_amount, tax_amount, total_amount,
               invoice_items_snapshot, issued_at, due_at, paid_at, created_by, updated_by
             ) VALUES (
               $1, $2, $3, $4, 3, 'STANDARD', $5, '{}'::jsonb, $6,
               $7::numeric, 0, 0, $7::numeric,
               jsonb_build_array(jsonb_build_object('description', $8::text, 'amount', $7::numeric)),
               now(), now(), now(), $9, $9
             )`,
            [accountId, payIns.rows[0].id, subId, invNum, accRes.rows[0]?.account_name || 'Account', plan.currency_id, plan.price_amount, plan.plan_name, req.auth!.userId]
          );

          await client.query(
            `SELECT public.fn_write_audit_log('CREATE', 'SUCCESS', 'ACCOUNT', $1, 'ACCOUNT', $1, NULL, jsonb_build_object('subscription_period_id', $2::bigint, 'plan_code', $3::text, 'max_seats', $4::int), NULL, NULL)`,
            [accountId, subId, plan.plan_code, d.maxSeats]
          );

          return { licenceId, subscriptionPeriodId: subId, invoiceNumber: invNum };
        }
      );

      res.status(201).json({ data: result });
    } catch (err) {
      next(err);
    }
  }
);

const topupSchema = z.object({
  credits: z.number().min(10).max(100000),
});

accountAndEmployerRouter.post(
  '/account/wallet/topup',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const accountId = resolveScopedAccountId(req);
      const parsed = topupSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Top-up credits must be between 10 and 100,000.');
      const credits = parsed.data.credits;

      const result = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          let walRes = await client.query(
            `SELECT id FROM public.wallet WHERE account_id = $1 AND is_active = true ORDER BY id DESC LIMIT 1`,
            [accountId]
          );
          let walletId: number;
          if (walRes.rows[0]) {
            walletId = Number(walRes.rows[0].id);
          } else {
            const wCode = `WAL-${accountId}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
            const insW = await client.query(
              `INSERT INTO public.wallet (
                 account_id, wallet_code, wallet_status_id, available_balance, reserved_balance,
                 is_active, opened_at, created_by, updated_by
               ) VALUES ($1, $2, 1, 0, 0, true, now(), $3, $3) RETURNING id`,
              [accountId, wCode, req.auth!.userId]
            );
            walletId = Number(insW.rows[0].id);
          }

          const ordRef = `TOP-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
          const payIns = await client.query(
            `INSERT INTO public.payment_order (
               account_id, wallet_id, payment_purpose_code, payment_status_id,
               payment_provider_code, provider_order_reference, idempotency_key,
               amount, currency_id, base_amount, base_currency_id, exchange_rate,
               payment_method_code, initiated_at, created_by, updated_by
             ) VALUES (
               $1, $2, 'WALLET_TOPUP', 1, 'INTERNAL_BILLING', $3, $4,
               $5, 1, $5, 1, 1.0, 'CARD', now(), $6, $6
             ) RETURNING id`,
            [accountId, walletId, ordRef, crypto.randomUUID(), credits, req.auth!.userId]
          );
          const paymentOrderId = Number(payIns.rows[0].id);

          await client.query(
            `SELECT public.fn_settle_payment_order_topup($1, $2, $3, $4)`,
            [paymentOrderId, `SETTLED-${ordRef}`, credits, crypto.randomUUID()]
          );

          const updatedWal = await client.query(
            `SELECT available_balance, reserved_balance FROM public.wallet WHERE id = $1`,
            [walletId]
          );
          return { walletId, availableBalance: updatedWal.rows[0].available_balance };
        }
      );

      res.status(201).json({ data: result });
    } catch (err) {
      next(err);
    }
  }
);

// Account Seat Allocations, Device Counts & Child-Organisation Role Assignment
accountAndEmployerRouter.get(
  '/account/seats',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const accountId = resolveScopedAccountId(req);
      const data = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          const [licRes, membersRes] = await Promise.all([
            client.query(
              `SELECT l.id, l.licence_code, l.max_seats, l.max_devices_per_user, ls.code AS status_code,
                      (SELECT count(*)::int FROM public.licence_seat_allocation lsa
                       WHERE lsa.licence_id = l.id AND lsa.released_at IS NULL AND lsa.revoked_at IS NULL
                         AND (lsa.allocated_to IS NULL OR lsa.allocated_to > now())) AS allocated_seats
               FROM public.licence l
               JOIN public.licence_status ls ON ls.id = l.licence_status_id
               WHERE l.account_id = $1 AND ls.code = 'ACTIVE'
               ORDER BY l.id DESC LIMIT 1`,
              [accountId]
            ),
            client.query(
              `SELECT ur.id AS user_role_id, ua.id AS user_id, ua.display_name, ua.login_email,
                      ar.code AS role_code, ur.account_id, ur.organisation_id,
                      COALESCE(o.display_name, o.organisation_name) AS organisation_name,
                      ot.code AS organisation_type,
                      ur.valid_from, ur.valid_to,
                      (SELECT count(*)::int FROM public.user_device ud
                       WHERE ud.user_account_id = ua.id AND ud.revoked_at IS NULL) AS active_devices,
                      EXISTS (
                        SELECT 1 FROM public.licence_seat_allocation lsa
                        JOIN public.licence l ON l.id = lsa.licence_id
                        WHERE l.account_id = $1 AND lsa.user_account_id = ua.id
                          AND lsa.released_at IS NULL AND lsa.revoked_at IS NULL
                          AND (lsa.allocated_to IS NULL OR lsa.allocated_to > now())
                      ) AS has_seat_allocated
               FROM public.user_role ur
               JOIN public.user_account ua ON ua.id = ur.user_account_id AND ua.deleted_at IS NULL
               JOIN public.access_role ar ON ar.id = ur.access_role_id
               LEFT JOIN public.organisation o ON o.id = ur.organisation_id
               LEFT JOIN public.organisation_type ot ON ot.id = o.organisation_type_id
               WHERE ur.revoked_at IS NULL
                 AND (ur.valid_to IS NULL OR ur.valid_to > now())
                 AND (ur.account_id = $1 OR o.account_id = $1)
               ORDER BY ur.organisation_id NULLS FIRST, ar.sort_order ASC, ur.id DESC`,
              [accountId]
            ),
          ]);
          return {
            licence: licRes.rows[0] || null,
            members: membersRes.rows,
          };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

const assignSeatSchema = z.object({
  email: z.string().email(),
  organisationId: z.number().int().positive(),
  persona: z.enum(['EMPLOYER', 'RECRUITER', 'TPO']),
  validTo: z.string().optional().nullable(),
});

accountAndEmployerRouter.post(
  '/account/seats/assign',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const accountId = resolveScopedAccountId(req);
      const parsed = assignSeatSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Valid email, organisationId, and role are required.');
      }
      const d = parsed.data;
      let resolvedValidTo: string | null = null;
      if (d.validTo && d.validTo.trim().length > 0) {
        const raw = d.validTo.trim();
        const normalized = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T23:59:59.999Z` : raw;
        const parsedDate = new Date(normalized);
        if (Number.isNaN(parsedDate.getTime()) || parsedDate.getTime() <= Date.now()) {
          throw new ApiError(400, 'VALIDATION_ERROR', 'Expiry date must be in the future.');
        }
        resolvedValidTo = parsedDate.toISOString();
      }
      // Employer and Institutional TPO use ORGANISATION-scoped HIRING_MANAGER role in DB; Recruiter uses RECRUITER
      const dbRoleCode = d.persona === 'RECRUITER' ? 'RECRUITER' : 'HIRING_MANAGER';

      const result = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          const orgRes = await client.query(
            `SELECT o.id, COALESCE(o.display_name, o.organisation_name) AS org_name,
                    ot.code AS org_type, os.code AS org_status
             FROM public.organisation o
             JOIN public.organisation_type ot ON ot.id = o.organisation_type_id
             JOIN public.organisation_status os ON os.id = o.organisation_status_id
             WHERE o.id = $1 AND o.account_id = $2 AND o.deleted_at IS NULL LIMIT 1`,
            [d.organisationId, accountId]
          );
          if (!orgRes.rows[0]) {
            throw new ApiError(403, 'FORBIDDEN', 'Target organisation does not belong to your account.');
          }
          if (orgRes.rows[0].org_status !== 'ACTIVE') {
            throw new ApiError(400, 'ORG_INACTIVE', 'Cannot assign seats to an inactive or suspended organisation.');
          }
          if (d.persona === 'TPO' && orgRes.rows[0].org_type !== 'PUBLIC_SECTOR') {
            throw new ApiError(400, 'INSTITUTION_REQUIRED', 'Placement Officer (TPO) seats must be assigned to an Institutional (PUBLIC_SECTOR) child organisation.');
          }

          const uRes = await client.query(
            `SELECT ua.id, ast.code AS status_code
             FROM public.user_account ua
             JOIN public.account_status ast ON ast.id = ua.account_status_id
             WHERE lower(ua.login_email) = lower($1) AND ua.deleted_at IS NULL LIMIT 1`,
            [d.email.trim()]
          );
          if (!uRes.rows[0]) throw new ApiError(404, 'USER_NOT_FOUND', 'User must register an account on Talentra first.');
          const targetUserId = Number(uRes.rows[0].id);

          const roleRow = await client.query(`SELECT id FROM public.access_role WHERE code = $1 LIMIT 1`, [dbRoleCode]);
          const dup = await client.query(
            `SELECT id FROM public.user_role
             WHERE user_account_id = $1 AND access_role_id = $2 AND organisation_id = $3
               AND revoked_at IS NULL AND (valid_to IS NULL OR valid_to > now()) LIMIT 1`,
            [targetUserId, roleRow.rows[0].id, d.organisationId]
          );
          if (dup.rows[0]) {
            throw new ApiError(409, 'DUPLICATE_ASSIGNMENT', 'User already holds this active role in the selected organisation.');
          }

          // Check active licence seat capacity & device count policy
          const licRes = await client.query(
            `SELECT id, max_seats, max_devices_per_user FROM public.licence
             WHERE account_id = $1 AND licence_status_id = 1
               AND valid_from <= now() AND (valid_to IS NULL OR valid_to > now())
             ORDER BY id DESC LIMIT 1 FOR UPDATE`,
            [accountId]
          );

          // 1. Insert organisation-scoped role first (required by fn_allocate_licence_seat account membership check)
          const urIns = await client.query(
            `INSERT INTO public.user_role (
               user_account_id, access_role_id, account_id, organisation_id,
               assigned_by_user_account_id, valid_from, valid_to, created_by, updated_by
             ) VALUES ($1, $2, NULL, $3, $4, now(), $5::timestamptz, $4, $4)
             RETURNING id`,
            [targetUserId, roleRow.rows[0].id, d.organisationId, req.auth!.userId, resolvedValidTo]
          );

          if (dbRoleCode === 'RECRUITER') {
            const hasRec = await client.query(
              `SELECT id FROM public.organisation_recruiter
               WHERE organisation_id = $1 AND recruiter_user_account_id = $2
                 AND revoked_at IS NULL AND (valid_to IS NULL OR valid_to > now()) LIMIT 1`,
              [d.organisationId, targetUserId]
            );
            if (!hasRec.rows[0]) {
              await client.query(
                `INSERT INTO public.organisation_recruiter (
                   organisation_id, recruiter_user_account_id, valid_from, valid_to, created_by, updated_by
                 ) VALUES ($1, $2, now(), $3::timestamptz, $4, $4)`,
                [d.organisationId, targetUserId, resolvedValidTo, req.auth!.userId]
              );
            }
          }

          // 2. Enforce max_seats & max_devices_per_user against active account licence
          let seatAllocationId: number | null = null;
          let deviceWarning: string | null = null;
          if (licRes.rows[0]) {
            const lic = licRes.rows[0];
            const alreadySeated = await client.query(
              `SELECT id FROM public.licence_seat_allocation
               WHERE licence_id = $1 AND user_account_id = $2
                 AND released_at IS NULL AND revoked_at IS NULL
                 AND (allocated_to IS NULL OR allocated_to > now()) LIMIT 1`,
              [lic.id, targetUserId]
            );
            if (!alreadySeated.rows[0]) {
              const alloc = await client.query(
                `SELECT public.fn_allocate_licence_seat($1, $2, now(), $3::timestamptz) AS alloc_id`,
                [lic.id, targetUserId, resolvedValidTo]
              );
              seatAllocationId = Number(alloc.rows[0].alloc_id);
            } else {
              seatAllocationId = Number(alreadySeated.rows[0].id);
            }

            const devCntRes = await client.query(
              `SELECT count(*)::int AS cnt FROM public.user_device WHERE user_account_id = $1 AND revoked_at IS NULL`,
              [targetUserId]
            );
            const activeDevices = devCntRes.rows[0]?.cnt ?? 0;
            if (activeDevices > Number(lic.max_devices_per_user)) {
              deviceWarning = `User currently has ${activeDevices} active devices (licence limit: ${lic.max_devices_per_user}). Excess sessions will be restricted.`;
            }
          }

          await client.query(
            `SELECT public.fn_write_audit_log('CREATE', 'SUCCESS', 'USER', $1, 'ORGANISATION', $2, NULL, jsonb_build_object('persona', $3::text, 'role_code', $4::text, 'seat_allocation_id', $5::bigint), NULL, NULL)`,
            [targetUserId, d.organisationId, d.persona, dbRoleCode, seatAllocationId]
          );

          return { userRoleId: urIns.rows[0].id, seatAllocationId, deviceWarning };
        }
      );

      res.status(201).json({ data: result });
    } catch (err) {
      if (err instanceof Error && /seat capacity reached/i.test(err.message)) {
        next(new ApiError(409, 'SEAT_LIMIT_REACHED', err.message));
        return;
      }
      next(err);
    }
  }
);

accountAndEmployerRouter.delete(
  '/account/seats/:userRoleId',
  requireAuth,
  requireRole('ACCOUNT_ADMIN', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const accountId = resolveScopedAccountId(req);
      const userRoleId = Number(req.params.userRoleId);
      if (!Number.isInteger(userRoleId) || userRoleId <= 0) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid seat role assignment ID.');
      }

      await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          const own = await client.query(
            `SELECT ur.id, ur.user_account_id, ur.organisation_id, ar.code AS role_code
             FROM public.user_role ur
             JOIN public.access_role ar ON ar.id = ur.access_role_id
             LEFT JOIN public.organisation o ON o.id = ur.organisation_id
             WHERE ur.id = $1 AND ur.revoked_at IS NULL
               AND (ur.account_id = $2 OR o.account_id = $2) LIMIT 1`,
            [userRoleId, accountId]
          );
          if (!own.rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Role assignment not found in your account.');
          if (Number(own.rows[0].user_account_id) === req.auth!.userId && own.rows[0].role_code === 'ACCOUNT_ADMIN') {
            throw new ApiError(400, 'SELF_REVOKE_BLOCKED', 'You cannot revoke your own Account Admin assignment.');
          }

          const targetUserId = Number(own.rows[0].user_account_id);
          const orgId = own.rows[0].organisation_id ? Number(own.rows[0].organisation_id) : null;

          await client.query(
            `UPDATE public.user_role SET revoked_at = now(), updated_at = now(), updated_by = $2 WHERE id = $1`,
            [userRoleId, req.auth!.userId]
          );

          if (own.rows[0].role_code === 'RECRUITER' && orgId) {
            await client.query(
              `UPDATE public.organisation_recruiter
               SET revoked_at = now(), updated_at = now(), updated_by = $3
               WHERE recruiter_user_account_id = $1 AND organisation_id = $2 AND revoked_at IS NULL`,
              [targetUserId, orgId, req.auth!.userId]
            );
            await client.query(
              `UPDATE public.job_recruiter_assignment jra
               SET effective_to = now(), updated_at = now(), updated_by = $3
               FROM public.job_requirement jr
               WHERE jra.job_requirement_id = jr.id AND jr.organisation_id = $2
                 AND jra.recruiter_user_id = $1 AND (jra.effective_to IS NULL OR jra.effective_to > now())`,
              [targetUserId, orgId, req.auth!.userId]
            );
          }

          // If user has no remaining active roles under this account, release their licence seat
          const remaining = await client.query(
            `SELECT count(*)::int AS cnt
             FROM public.user_role ur
             LEFT JOIN public.organisation o ON o.id = ur.organisation_id
             WHERE ur.user_account_id = $1 AND ur.revoked_at IS NULL
               AND (ur.valid_to IS NULL OR ur.valid_to > now())
               AND (ur.account_id = $2 OR o.account_id = $2)`,
            [targetUserId, accountId]
          );
          if ((remaining.rows[0]?.cnt ?? 0) === 0) {
            await client.query(
              `UPDATE public.licence_seat_allocation lsa
               SET released_at = now(), release_reason = 'REVOKED_BY_ACCOUNT_ADMIN',
                   updated_at = now(), updated_by = $3
               FROM public.licence l
               WHERE lsa.licence_id = l.id AND l.account_id = $2 AND lsa.user_account_id = $1
                 AND lsa.released_at IS NULL AND lsa.revoked_at IS NULL`,
              [targetUserId, accountId, req.auth!.userId]
            );
          }

          await client.query(
            `SELECT public.fn_write_audit_log('REVOKE', 'SUCCESS', 'USER', $1, 'ACCOUNT', $2, NULL, jsonb_build_object('revoked_role', $3::text, 'organisation_id', $4::bigint), NULL, NULL)`,
            [targetUserId, accountId, own.rows[0].role_code, orgId]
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
// 2. EMPLOYER ORGANISATION WORKSPACE — strictly scoped by organisation_id
//    Employer (HIRING_MANAGER) manages own org's jobs, questionnaires,
//    recruiter assignments, consultant sourcing requests, and offer/hire decisions.
// ============================================================================

accountAndEmployerRouter.get(
  '/employer/dashboard',
  requireAuth,
  requireRole('HIRING_MANAGER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const orgId = resolveEmployerOrgId(req);
      const data = await withRlsTransaction(
        {
          dbRole: 'talentra_admin',
          userId: req.auth!.userId,
          organisationId: orgId,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          const orgRes = await client.query(
            `SELECT o.id, o.account_id, o.organisation_name, COALESCE(o.display_name, o.organisation_name) AS display_name,
                    ot.code AS organisation_type, os.code AS organisation_status,
                    vs.code AS verification_status, o.website_url, o.description, o.verified_at
             FROM public.organisation o
             JOIN public.organisation_type ot ON ot.id = o.organisation_type_id
             JOIN public.organisation_status os ON os.id = o.organisation_status_id
             JOIN public.verification_status vs ON vs.id = o.verification_status_id
             WHERE o.id = $1 AND o.deleted_at IS NULL LIMIT 1`,
            [orgId]
          );
          if (!orgRes.rows[0]) throw new ApiError(404, 'ORG_NOT_FOUND', 'Assigned organisation not found.');

          const [kpisRes, pipelineRes, jobsRes, appsRes] = await Promise.all([
            client.query(
              `SELECT
                 (SELECT count(*)::int FROM public.job_requirement WHERE organisation_id = $1 AND deleted_at IS NULL AND job_status_id = 1) AS open_jobs,
                 (SELECT count(*)::int FROM public.job_requirement WHERE organisation_id = $1 AND deleted_at IS NULL AND job_status_id <> 1) AS closed_or_paused_jobs,
                 (SELECT count(*)::int FROM public.organisation_recruiter WHERE organisation_id = $1 AND revoked_at IS NULL AND (valid_to IS NULL OR valid_to > now())) AS active_recruiters,
                 (SELECT count(*)::int FROM public.sourcing_request WHERE organisation_id = $1 AND deleted_at IS NULL AND sourcing_request_status_id = 1) AS open_sourcing_requests,
                 (SELECT count(*)::int FROM public.job_application ja JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
                  WHERE jr.organisation_id = $1 AND ja.deleted_at IS NULL) AS total_applications,
                 (SELECT count(*)::int FROM public.application_interview ai JOIN public.job_application ja ON ja.id = ai.job_application_id JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
                  WHERE jr.organisation_id = $1 AND ai.deleted_at IS NULL AND ai.interview_status_id = 1) AS upcoming_interviews`,
              [orgId]
            ),
            client.query(
              `SELECT ast.code AS status_code, ast.name AS status_name, count(ja.id)::int AS count
               FROM public.application_status ast
               LEFT JOIN public.job_application ja ON ja.application_status_id = ast.id AND ja.deleted_at IS NULL
                 AND ja.job_requirement_id IN (SELECT id FROM public.job_requirement WHERE organisation_id = $1 AND deleted_at IS NULL)
               GROUP BY ast.id, ast.code, ast.name
               ORDER BY ast.id ASC`,
              [orgId]
            ),
            client.query(
              `SELECT jr.id, jr.reference_code, jr.title, js.code AS job_status, jr.is_open_to_consultants, jr.published_at,
                      (SELECT count(*)::int FROM public.job_application ja WHERE ja.job_requirement_id = jr.id AND ja.deleted_at IS NULL) AS application_count,
                      (SELECT count(*)::int FROM public.job_recruiter_assignment jra WHERE jra.job_requirement_id = jr.id AND (jra.effective_to IS NULL OR jra.effective_to > now())) AS assigned_recruiters
               FROM public.job_requirement jr
               JOIN public.job_status js ON js.id = jr.job_status_id
               WHERE jr.organisation_id = $1 AND jr.deleted_at IS NULL
               ORDER BY jr.id DESC LIMIT 8`,
              [orgId]
            ),
            client.query(
              `SELECT ja.id, cp.full_name AS candidate_name, jr.title AS job_title,
                      ast.code AS status_code, ast.name AS status_name, ja.applied_at
               FROM public.job_application ja
               JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
               JOIN public.candidate_profile cp ON cp.id = ja.candidate_profile_id
               JOIN public.application_status ast ON ast.id = ja.application_status_id
               WHERE jr.organisation_id = $1 AND ja.deleted_at IS NULL
                 AND NOT public.fn_is_blocked_by_user(cp.user_account_id)
               ORDER BY ja.id DESC LIMIT 8`,
              [orgId]
            ),
          ]);

          return {
            organisation: orgRes.rows[0],
            kpis: kpisRes.rows[0],
            pipeline: pipelineRes.rows,
            recentJobs: jobsRes.rows,
            recentApplications: appsRes.rows,
          };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

accountAndEmployerRouter.get(
  '/employer/recruiters',
  requireAuth,
  requireRole('HIRING_MANAGER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const orgId = resolveEmployerOrgId(req);
      const data = await withRlsTransaction(
        {
          dbRole: req.auth!.roleCode === 'SYSTEM_ADMIN' ? 'talentra_admin' : 'talentra_app',
          userId: req.auth!.userId,
          organisationId: orgId,
          organisationType: req.auth!.organisationType,
          roleCode: req.auth!.roleCode,
        },
        async (client) => {
          const rows = await client.query(
            `SELECT orec.id, orec.organisation_id, orec.recruiter_user_account_id,
                    ua.display_name, ua.login_email, orec.valid_from, orec.valid_to,
                    (SELECT count(*)::int FROM public.job_recruiter_assignment jra
                     JOIN public.job_requirement jr ON jr.id = jra.job_requirement_id
                     WHERE jra.recruiter_user_id = orec.recruiter_user_account_id
                       AND jr.organisation_id = $1 AND jr.deleted_at IS NULL
                       AND (jra.effective_to IS NULL OR jra.effective_to > now())) AS assigned_jobs_count,
                    COALESCE((
                      SELECT json_agg(json_build_object('jobId', jr.id, 'title', jr.title, 'referenceCode', jr.reference_code))
                      FROM public.job_recruiter_assignment jra
                      JOIN public.job_requirement jr ON jr.id = jra.job_requirement_id
                      WHERE jra.recruiter_user_id = orec.recruiter_user_account_id
                        AND jr.organisation_id = $1 AND jr.deleted_at IS NULL
                        AND (jra.effective_to IS NULL OR jra.effective_to > now())
                    ), '[]'::json) AS assigned_jobs
             FROM public.organisation_recruiter orec
             JOIN public.user_account ua ON ua.id = orec.recruiter_user_account_id
             WHERE orec.organisation_id = $1
               AND orec.revoked_at IS NULL
               AND (orec.valid_to IS NULL OR orec.valid_to > now())
             ORDER BY orec.valid_from DESC`,
            [orgId]
          );
          return rows.rows;
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// Job Questionnaires attached to an Employer's Job Requirement
const questionnaireSchema = z.object({
  title: z.string().min(3).max(200),
  description: z.string().max(2000).optional(),
});

accountAndEmployerRouter.get(
  '/jobs/:id/questionnaires',
  requireAuth,
  async (req, res, next) => {
    try {
      const jobId = Number(req.params.id);
      const data = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, organisationId: req.auth!.organisationId, roleCode: req.auth!.roleCode },
        async (client) => {
          const rows = await client.query(
            `SELECT id, job_requirement_id, title, description, is_active, created_at
             FROM public.job_questionnaire
             WHERE job_requirement_id = $1 AND deleted_at IS NULL
             ORDER BY id ASC`,
            [jobId]
          );
          return rows.rows;
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

accountAndEmployerRouter.post(
  '/jobs/:id/questionnaires',
  requireAuth,
  requireRole('HIRING_MANAGER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const orgId = resolveEmployerOrgId(req);
      const jobId = Number(req.params.id);
      const parsed = questionnaireSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid questionnaire');

      const created = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, organisationId: orgId, organisationType: req.auth!.organisationType, roleCode: req.auth!.roleCode },
        async (client) => {
          const orgCheck = await client.query(
            `SELECT ot.code AS org_type, os.code AS org_status
             FROM public.organisation o
             JOIN public.organisation_type ot ON ot.id = o.organisation_type_id
             JOIN public.organisation_status os ON os.id = o.organisation_status_id
             WHERE o.id = $1 AND o.deleted_at IS NULL LIMIT 1`,
            [orgId]
          );
          if (!orgCheck.rows[0]) throw new ApiError(404, 'ORG_NOT_FOUND', 'Organisation not found.');
          if (orgCheck.rows[0].org_type === 'PUBLIC_SECTOR') {
            throw new ApiError(403, 'TPO_RESTRICTED', 'Placement Officers (TPO) cannot attach employer questionnaires.');
          }
          if (orgCheck.rows[0].org_status !== 'ACTIVE') {
            throw new ApiError(403, 'ORG_INACTIVE', 'Organisation is suspended or inactive.');
          }
          const own = await client.query(
            `SELECT id FROM public.job_requirement WHERE id = $1 AND organisation_id = $2 AND deleted_at IS NULL LIMIT 1`,
            [jobId, orgId]
          );
          if (!own.rows[0]) throw new ApiError(403, 'FORBIDDEN', 'Job requirement does not belong to your organisation.');

          const ins = await client.query(
            `INSERT INTO public.job_questionnaire (
               job_requirement_id, title, description, is_active, created_by, updated_by
             ) VALUES ($1, $2, $3, true, $4, $4)
             RETURNING id, title, description, is_active, created_at`,
            [jobId, parsed.data.title.trim(), parsed.data.description?.trim() || null, req.auth!.userId]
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

// External Consultant Sourcing Requests & Invitations (Employer -> Consultant)
accountAndEmployerRouter.get(
  '/employer/sourcing-requests',
  requireAuth,
  requireRole('HIRING_MANAGER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const orgId = resolveEmployerOrgId(req);
      const data = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, organisationId: orgId, roleCode: req.auth!.roleCode },
        async (client) => {
          const [reqRes, eligibleJobsRes, consultantsRes] = await Promise.all([
            client.query(
              `SELECT sr.id, sr.job_requirement_id, jr.title AS job_title, jr.reference_code,
                      jr.is_open_to_consultants, sr.title, sr.request_description,
                      sr.required_candidate_count, srs.code AS status_code, sr.requested_at, sr.response_deadline,
                      COALESCE((
                        SELECT json_agg(json_build_object(
                          'id', cr.id,
                          'consultantEmail', ua.login_email,
                          'consultantName', ua.display_name,
                          'statusCode', crs.code,
                          'offeredAt', cr.offered_at
                        ))
                        FROM public.consultant_request cr
                        JOIN public.user_account ua ON ua.id = cr.consultant_user_account_id
                        JOIN public.consultant_request_status crs ON crs.id = cr.consultant_request_status_id
                        WHERE cr.sourcing_request_id = sr.id AND cr.deleted_at IS NULL
                      ), '[]'::json) AS invitations
               FROM public.sourcing_request sr
               JOIN public.job_requirement jr ON jr.id = sr.job_requirement_id
               JOIN public.sourcing_request_status srs ON srs.id = sr.sourcing_request_status_id
               WHERE sr.organisation_id = $1 AND sr.deleted_at IS NULL
               ORDER BY sr.id DESC LIMIT 30`,
              [orgId]
            ),
            client.query(
              `SELECT id, reference_code, title
               FROM public.job_requirement
               WHERE organisation_id = $1 AND deleted_at IS NULL
                 AND job_status_id = 1 AND is_open_to_consultants = true
               ORDER BY id DESC`,
              [orgId]
            ),
            client.query(
              `SELECT DISTINCT ua.id, ua.display_name, ua.login_email
               FROM public.user_role ur
               JOIN public.access_role ar ON ar.id = ur.access_role_id AND ar.code = 'CONSULTANT'
               JOIN public.user_account ua ON ua.id = ur.user_account_id AND ua.deleted_at IS NULL
               WHERE ur.revoked_at IS NULL AND (ur.valid_to IS NULL OR ur.valid_to > now())
               ORDER BY ua.id DESC LIMIT 25`
            ),
          ]);
          return {
            requests: reqRes.rows,
            eligibleJobs: eligibleJobsRes.rows,
            availableConsultants: consultantsRes.rows,
          };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

const createSourcingSchema = z.object({
  jobRequirementId: z.number().int().positive(),
  title: z.string().min(3).max(200),
  requestDescription: z.string().max(2000).optional(),
  requiredCandidateCount: z.number().int().min(1).max(100).default(3),
});

accountAndEmployerRouter.post(
  '/employer/sourcing-requests',
  requireAuth,
  requireRole('HIRING_MANAGER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const orgId = resolveEmployerOrgId(req);
      const parsed = createSourcingSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid sourcing request');
      const d = parsed.data;

      const created = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, organisationId: orgId, roleCode: req.auth!.roleCode },
        async (client) => {
          const jobRes = await client.query(
            `SELECT jr.id, jr.is_open_to_consultants, js.code AS job_status, vs.code AS verification_status
             FROM public.job_requirement jr
             JOIN public.job_status js ON js.id = jr.job_status_id
             JOIN public.organisation o ON o.id = jr.organisation_id
             JOIN public.verification_status vs ON vs.id = o.verification_status_id
             WHERE jr.id = $1 AND jr.organisation_id = $2 AND jr.deleted_at IS NULL LIMIT 1`,
            [d.jobRequirementId, orgId]
          );
          if (!jobRes.rows[0]) throw new ApiError(403, 'FORBIDDEN', 'Job does not belong to your organisation.');
          if (jobRes.rows[0].verification_status !== 'VERIFIED') {
            throw new ApiError(403, 'ORG_UNVERIFIED', 'Organisation must be verified before opening consultant sourcing.');
          }
          if (jobRes.rows[0].job_status !== 'OPEN') {
            throw new ApiError(400, 'JOB_NOT_OPEN', 'Consultant sourcing requires an OPEN job requirement.');
          }
          if (!jobRes.rows[0].is_open_to_consultants) {
            throw new ApiError(400, 'NOT_OPEN_TO_CONSULTANTS', 'Job requirement must have is_open_to_consultants enabled.');
          }

          const ins = await client.query(
            `INSERT INTO public.sourcing_request (
               organisation_id, job_requirement_id, requested_by_user_account_id,
               sourcing_request_status_id, title, request_description,
               required_candidate_count, requested_at, response_deadline, created_by, updated_by
             ) VALUES ($1, $2, $3, 1, $4, $5, $6, now(), now() + interval '14 days', $3, $3)
             RETURNING id, title`,
            [orgId, d.jobRequirementId, req.auth!.userId, d.title.trim(), d.requestDescription?.trim() || null, d.requiredCandidateCount]
          );

          await client.query(
            `SELECT public.fn_write_audit_log('CREATE', 'SUCCESS', 'JOB', $1, 'ORGANISATION', $2, NULL, jsonb_build_object('sourcing_request_id', $3::bigint), NULL, NULL)`,
            [d.jobRequirementId, orgId, ins.rows[0].id]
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

const inviteConsultantSchema = z.object({
  consultantUserId: z.number().int().positive(),
});

accountAndEmployerRouter.post(
  '/employer/sourcing-requests/:id/invite',
  requireAuth,
  requireRole('HIRING_MANAGER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const orgId = resolveEmployerOrgId(req);
      const sourcingRequestId = Number(req.params.id);
      const parsed = inviteConsultantSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Valid consultantUserId is required.');

      const created = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, organisationId: orgId, organisationType: req.auth!.organisationType, roleCode: req.auth!.roleCode },
        async (client) => {
          await assertVerifiedActiveEmployerOrg(client, orgId);
          const own = await client.query(
            `SELECT id FROM public.sourcing_request WHERE id = $1 AND organisation_id = $2 AND deleted_at IS NULL LIMIT 1`,
            [sourcingRequestId, orgId]
          );
          if (!own.rows[0]) throw new ApiError(403, 'FORBIDDEN', 'Sourcing request does not belong to your organisation.');

          // Calls DB stored procedure enforcing job openness, OPEN status, consultant role & block checks
          const inv = await client.query(
            `SELECT public.fn_create_consultant_request($1, $2, now() + interval '7 days') AS consultant_request_id`,
            [sourcingRequestId, parsed.data.consultantUserId]
          );
          return { consultantRequestId: inv.rows[0].consultant_request_id };
        }
      );
      res.status(201).json({ data: created });
    } catch (err) {
      if (err instanceof Error) {
        next(new ApiError(400, 'CONSULTANT_INVITE_REJECTED', err.message));
        return;
      }
      next(err);
    }
  }
);

// Authorised Candidate Talent Search for Employer & Active Assigned Recruiter (strictly respects candidate blocks & visibility)
accountAndEmployerRouter.get(
  '/employer/talent-search',
  requireAuth,
  requireRole('HIRING_MANAGER', 'RECRUITER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const orgId = req.auth!.organisationId;
      if (req.auth!.roleCode !== 'SYSTEM_ADMIN' && !orgId) {
        throw new ApiError(403, 'ORG_SCOPE_REQUIRED', 'Active organisation membership is required to search candidates.');
      }

      const data = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, organisationId: orgId, organisationType: req.auth!.organisationType, roleCode: req.auth!.roleCode },
        async (client) => {
          if (req.auth!.roleCode === 'HIRING_MANAGER' && orgId) {
            await assertVerifiedActiveEmployerOrg(client, orgId);
          }
          if (req.auth!.roleCode === 'RECRUITER') {
            const activeRec = await client.query(
              `SELECT os.code AS org_status, vs.code AS ver_status
               FROM public.organisation_recruiter orec
               JOIN public.organisation o ON o.id = orec.organisation_id
               JOIN public.organisation_status os ON os.id = o.organisation_status_id
               JOIN public.verification_status vs ON vs.id = o.verification_status_id
               WHERE orec.organisation_id = $1 AND orec.recruiter_user_account_id = $2
                 AND orec.revoked_at IS NULL AND orec.valid_from <= now() AND (orec.valid_to IS NULL OR orec.valid_to > now()) LIMIT 1`,
              [orgId, req.auth!.userId]
            );
            if (!activeRec.rows[0]) {
              throw new ApiError(403, 'RECRUITER_INACTIVE', 'Active recruiter-to-organisation assignment is required.');
            }
            if (activeRec.rows[0].org_status !== 'ACTIVE' || activeRec.rows[0].ver_status !== 'VERIFIED') {
              throw new ApiError(403, 'ORG_UNVERIFIED', 'Organisation must be active and verified by Admin before searching candidates.');
            }
          }

          const rows = await client.query(
            `SELECT cp.id, cp.full_name, cp.headline, cp.total_experience_yrs, cp.is_open_to_work
             FROM public.candidate_profile cp
             WHERE cp.deleted_at IS NULL
               AND cp.is_open_to_work = true
               AND cp.profile_visibility_id = 1
               AND NOT public.fn_is_blocked_by_user(cp.user_account_id, $1, $2)
               AND ${PRIVACY_CONSENT_OK_SQL}
               AND ($3 = '' OR cp.full_name ILIKE '%' || $3 || '%' OR COALESCE(cp.headline, '') ILIKE '%' || $3 || '%')
             ORDER BY cp.id DESC
             LIMIT 25`,
            [req.auth!.userId, orgId, q]
          );
          return rows.rows;
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);

// ============================================================================
// 3. CONSULTANT CANDIDATE SUBMISSION — strictly own ACCEPTED invitation,
//    OPEN job with is_open_to_consultants = true, and non-blocked candidate
// ============================================================================
const submitCandidateSchema = z.object({
  candidateEmail: z.string().email(),
  note: z.string().max(500).optional(),
});

accountAndEmployerRouter.post(
  '/consultant/requests/:id/submissions',
  requireAuth,
  requireRole('CONSULTANT', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const consultantRequestId = Number(req.params.id);
      const parsed = submitCandidateSchema.safeParse(req.body);
      if (!parsed.success) throw new ApiError(400, 'VALIDATION_ERROR', 'Valid registered candidateEmail is required.');

      const result = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, accountId: req.auth!.accountId, roleCode: req.auth!.roleCode },
        async (client) => {
          const invRes = await client.query(
            `SELECT cr.id, cr.consultant_user_account_id, crs.code AS inv_status,
                    sr.job_requirement_id, sr.organisation_id,
                    jr.is_open_to_consultants, js.code AS job_status
             FROM public.consultant_request cr
             JOIN public.consultant_request_status crs ON crs.id = cr.consultant_request_status_id
             JOIN public.sourcing_request sr ON sr.id = cr.sourcing_request_id AND sr.deleted_at IS NULL
             JOIN public.job_requirement jr ON jr.id = sr.job_requirement_id AND jr.deleted_at IS NULL
             JOIN public.job_status js ON js.id = jr.job_status_id
             WHERE cr.id = $1 AND cr.deleted_at IS NULL LIMIT 1`,
            [consultantRequestId]
          );
          if (!invRes.rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Consultant invitation not found.');
          const inv = invRes.rows[0];

          if (req.auth!.roleCode !== 'SYSTEM_ADMIN' && Number(inv.consultant_user_account_id) !== req.auth!.userId) {
            throw new ApiError(403, 'FORBIDDEN', 'Invitation does not belong to you.');
          }
          if (inv.inv_status !== 'ACCEPTED') {
            throw new ApiError(400, 'INVITATION_NOT_ACCEPTED', 'You must accept the sourcing invitation before submitting candidates.');
          }
          if (inv.job_status !== 'OPEN' || !inv.is_open_to_consultants) {
            throw new ApiError(400, 'JOB_CLOSED_TO_CONSULTANTS', 'Job requirement is no longer open to consultant submissions.');
          }

          const candRes = await client.query(
            `SELECT cp.id AS profile_id, cp.user_account_id
             FROM public.user_account ua
             JOIN public.candidate_profile cp ON cp.user_account_id = ua.id AND cp.deleted_at IS NULL
             WHERE lower(ua.login_email) = lower($1) AND ua.deleted_at IS NULL LIMIT 1`,
            [parsed.data.candidateEmail.trim()]
          );
          if (!candRes.rows[0]) {
            throw new ApiError(404, 'CANDIDATE_NOT_FOUND', 'Candidate must have an existing registered Talentra profile.');
          }
          const candProfileId = Number(candRes.rows[0].profile_id);
          const candUserId = Number(candRes.rows[0].user_account_id);

          // Check candidate privacy consent AND block against both acting consultant and target employer org
          const blk = await client.query(
            `SELECT
               public.fn_is_blocked_by_user($1, $2, $3) AS blocked,
               EXISTS (
                 SELECT 1 FROM (
                   SELECT ca.code
                   FROM public.user_consent uc
                   JOIN public.consent_policy_version cpv ON cpv.id = uc.consent_policy_version_id
                   JOIN public.consent_type ct ON ct.id = cpv.consent_type_id AND ct.code = 'PRIVACY'
                   JOIN public.consent_action ca ON ca.id = uc.consent_action_id
                   WHERE uc.user_account_id = $1
                   ORDER BY uc.recorded_at DESC, uc.id DESC
                   LIMIT 1
                 ) lc WHERE lc.code = 'REVOKED'
               ) AS consent_revoked`,
            [candUserId, req.auth!.userId, inv.organisation_id]
          );
          if (blk.rows[0]?.blocked || blk.rows[0]?.consent_revoked) {
            throw new ApiError(403, 'CANDIDATE_BLOCKED', 'This candidate cannot be submitted due to candidate privacy, consent, or block settings.');
          }

          const dup = await client.query(
            `SELECT id FROM public.job_application
             WHERE job_requirement_id = $1 AND candidate_profile_id = $2 AND deleted_at IS NULL LIMIT 1`,
            [inv.job_requirement_id, candProfileId]
          );
          if (dup.rows[0]) {
            throw new ApiError(409, 'ALREADY_SUBMITTED', 'Candidate has already applied or been submitted to this job.');
          }

          const appIns = await client.query(
            `INSERT INTO public.job_application (
               job_requirement_id, candidate_profile_id, application_status_id,
               applied_at, created_by, updated_by
             ) VALUES ($1, $2, 1, now(), $3, $3) RETURNING id`,
            [inv.job_requirement_id, candProfileId, req.auth!.userId]
          );
          await client.query(
            `INSERT INTO public.application_status_history (
               job_application_id, previous_status_id, new_status_id, remarks, changed_at, created_at, created_by
             ) VALUES ($1, NULL, 1, $2, now(), now(), $3)`,
            [appIns.rows[0].id, parsed.data.note ? `Consultant submission: ${parsed.data.note}` : 'Submitted via accepted Consultant sourcing request', req.auth!.userId]
          );
          await client.query(
            `SELECT public.fn_write_audit_log('CREATE', 'SUCCESS', 'APPLICATION', $1, 'ORGANISATION', $2, NULL, jsonb_build_object('consultant_request_id', $3::bigint), NULL, NULL)`,
            [appIns.rows[0].id, inv.organisation_id, consultantRequestId]
          );

          return { applicationId: appIns.rows[0].id };
        }
      );
      res.status(201).json({ data: result });
    } catch (err) {
      next(err);
    }
  }
);

// ============================================================================
// 4. PLACEMENT OFFICER (TPO) WORKSPACE — Institutional organisation scope
//    Aggregate cohort readiness, campus-eligible partner employer drives,
//    and aggregate placement statistics (no individual candidate PII leaks).
// ============================================================================
accountAndEmployerRouter.get(
  '/tpo/overview',
  requireAuth,
  requireRole('HIRING_MANAGER', 'SYSTEM_ADMIN'),
  async (req, res, next) => {
    try {
      const orgId = resolveEmployerOrgId(req);
      const data = await withRlsTransaction(
        { dbRole: 'talentra_admin', userId: req.auth!.userId, organisationId: orgId, roleCode: req.auth!.roleCode },
        async (client) => {
          const instRes = await client.query(
            `SELECT o.id, o.organisation_name, COALESCE(o.display_name, o.organisation_name) AS display_name,
                    ot.code AS organisation_type, vs.code AS verification_status
             FROM public.organisation o
             JOIN public.organisation_type ot ON ot.id = o.organisation_type_id
             JOIN public.verification_status vs ON vs.id = o.verification_status_id
             WHERE o.id = $1 AND o.deleted_at IS NULL LIMIT 1`,
            [orgId]
          );
          if (!instRes.rows[0]) throw new ApiError(404, 'INSTITUTION_NOT_FOUND', 'Institution not found.');

          const [readinessRes, campusDrivesRes, skillDemandRes, funnelRes] = await Promise.all([
            // Aggregate-only fresher/campus cohort readiness (0-2 yrs exp, non-blocked, discoverable)
            client.query(
              `SELECT
                 count(*)::int AS eligible_cohort_size,
                 count(*) FILTER (WHERE headline IS NOT NULL AND professional_summary IS NOT NULL)::int AS profile_complete_count,
                 count(*) FILTER (WHERE is_open_to_work = true)::int AS placement_ready_count
               FROM (
                 SELECT headline, professional_summary, is_open_to_work, user_account_id
                 FROM public.candidate_profile cp
                 WHERE cp.deleted_at IS NULL AND COALESCE(cp.total_experience_yrs, 0) <= 2
                   AND cp.profile_visibility_id = 1
                   AND ${PRIVACY_CONSENT_OK_SQL}
                 ORDER BY cp.id DESC LIMIT 5000
               ) cohort
               WHERE NOT public.fn_is_blocked_by_user(cohort.user_account_id, $1, $2)`,
              [req.auth!.userId, orgId]
            ),
            // Read-only Campus & Fresher partner Employer drives (TPO cannot modify employer jobs)
            client.query(
              `SELECT jr.id, jr.reference_code, jr.title,
                      COALESCE(o.display_name, o.organisation_name) AS employer_name,
                      jr.min_salary, jr.max_salary, jr.published_at
               FROM public.job_requirement jr
               JOIN public.organisation o ON o.id = jr.organisation_id AND o.deleted_at IS NULL
               WHERE jr.deleted_at IS NULL AND jr.job_status_id = 1
                 AND o.verification_status_id = 1
                 AND COALESCE(jr.min_experience_years, 0) <= 1
               ORDER BY jr.published_at DESC NULLS LAST, jr.id DESC
               LIMIT 12`
            ),
            // Skill-gap / top verified skills in demand across entry-level jobs
            client.query(
              `SELECT s.name AS skill_name, count(*)::int AS demand_count
               FROM public.job_skill js
               JOIN public.skill s ON s.id = js.skill_id
               JOIN public.job_requirement jr ON jr.id = js.job_requirement_id
               WHERE jr.deleted_at IS NULL AND jr.job_status_id = 1 AND COALESCE(jr.min_experience_years, 0) <= 1
               GROUP BY s.id, s.name
               ORDER BY demand_count DESC
               LIMIT 8`
            ),
            // Aggregate placement outcomes (fresher cohort sample)
            client.query(
              `SELECT ast.code AS status_code, ast.name AS status_name, count(*)::int AS count
               FROM (
                 SELECT ja.application_status_id
                 FROM public.job_application ja
                 JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
                 WHERE ja.deleted_at IS NULL AND COALESCE(jr.min_experience_years, 0) <= 1
                 ORDER BY ja.id DESC LIMIT 10000
               ) sample
               JOIN public.application_status ast ON ast.id = sample.application_status_id
               GROUP BY ast.id, ast.code, ast.name
               ORDER BY ast.id ASC`
            ),
          ]);

          return {
            institution: instRes.rows[0],
            cohortReadiness: readinessRes.rows[0],
            partnerCampusDrives: campusDrivesRes.rows,
            topSkillsInDemand: skillDemandRes.rows,
            aggregateOutcomes: funnelRes.rows,
          };
        }
      );
      res.json({ data });
    } catch (err) {
      next(err);
    }
  }
);
