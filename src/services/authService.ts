import crypto from 'node:crypto';
import argon2 from 'argon2';
import { pool, withRlsTransaction } from '../config/db.js';
import { ApiError, type AuthContext } from '../types/auth.js';

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;
const SESSION_TTL_HOURS = Number(process.env.SESSION_TTL_HOURS || 12);

const ROLE_BASELINE_PERMISSIONS: Record<string, string[]> = {
  SYSTEM_ADMIN: [
    'USER_READ', 'USER_WRITE', 'USER_MANAGE', 'ROLE_ASSIGN', 'AUDIT_READ',
    'ACCOUNT_READ', 'ACCOUNT_WRITE', 'ORG_READ', 'ORG_WRITE', 'ORG_VERIFY',
    'ORG_HIERARCHY_MANAGE', 'RECRUITER_MANAGE', 'JOB_READ', 'JOB_WRITE',
    'JOB_PUBLISH', 'APP_READ', 'APP_WRITE', 'APP_SHORTLIST', 'INTERVIEW_MANAGE',
    'OFFER_MANAGE', 'CANDIDATE_READ', 'CANDIDATE_WRITE', 'RESUME_DOWNLOAD',
    'GIG_READ', 'GIG_WRITE', 'LICENCE_MANAGE', 'WALLET_READ', 'PAYMENT_MANAGE',
    'ANALYTICS_READ',
  ],
  ADMIN: [
    'USER_READ', 'AUDIT_READ', 'ACCOUNT_READ', 'ORG_READ', 'ORG_WRITE',
    'ORG_VERIFY', 'JOB_READ', 'JOB_WRITE', 'APP_READ', 'CANDIDATE_READ',
    'GIG_READ', 'ANALYTICS_READ',
  ],
  ACCOUNT_ADMIN: [
    'ACCOUNT_READ', 'ACCOUNT_WRITE', 'ORG_READ', 'ORG_WRITE',
    'ORG_HIERARCHY_MANAGE', 'RECRUITER_MANAGE', 'JOB_READ', 'JOB_WRITE',
    'JOB_PUBLISH', 'APP_READ', 'APP_SHORTLIST', 'INTERVIEW_MANAGE',
    'OFFER_MANAGE', 'CANDIDATE_READ', 'RESUME_DOWNLOAD', 'ANALYTICS_READ',
  ],
  EMPLOYER: [
    'ORG_READ', 'JOB_READ', 'JOB_WRITE', 'JOB_PUBLISH', 'APP_READ',
    'APP_SHORTLIST', 'INTERVIEW_MANAGE', 'OFFER_MANAGE', 'CANDIDATE_READ',
    'RESUME_DOWNLOAD', 'ANALYTICS_READ',
  ],
  PLACEMENT_OFFICER: [
    'ORG_READ', 'JOB_READ', 'APP_READ', 'CANDIDATE_READ', 'ANALYTICS_READ',
  ],
  RECRUITER: [
    'ORG_READ', 'JOB_READ', 'JOB_WRITE', 'APP_READ', 'APP_SHORTLIST',
    'INTERVIEW_MANAGE', 'OFFER_MANAGE', 'CANDIDATE_READ', 'RESUME_DOWNLOAD',
  ],
  HIRING_MANAGER: [
    'ORG_READ', 'JOB_READ', 'APP_READ', 'APP_SHORTLIST',
    'INTERVIEW_MANAGE', 'CANDIDATE_READ', 'RESUME_DOWNLOAD',
  ],
  CANDIDATE: [
    'JOB_READ', 'APP_READ', 'APP_WRITE', 'CANDIDATE_READ', 'CANDIDATE_WRITE',
    'GIG_READ', 'GIG_WRITE', 'WALLET_READ',
  ],
  GIG_WORKER: [
    'JOB_READ', 'APP_READ', 'APP_WRITE', 'CANDIDATE_READ', 'CANDIDATE_WRITE',
    'GIG_READ', 'GIG_WRITE', 'WALLET_READ',
  ],
  CONSULTANT: ['ORG_READ', 'JOB_READ', 'APP_READ', 'CANDIDATE_READ'],
  AUDITOR: ['AUDIT_READ', 'ORG_READ', 'JOB_READ', 'APP_READ'],
  SUPPORT: ['ORG_READ', 'ORG_VERIFY', 'JOB_READ', 'APP_READ'],
  ANALYST: ['ANALYTICS_READ', 'ORG_READ', 'JOB_READ', 'APP_READ'],
};

export function hashToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function generateSessionToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

export async function hashPassword(plain: string): Promise<string> {
  return argon2.hash(plain, {
    type: argon2.argon2id,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 4,
  });
}

export async function resolveUserAuth(sessionToken: string): Promise<AuthContext | null> {
  const tokenHash = hashToken(sessionToken);
  const res = await pool.query(
    `SELECT
        us.id AS session_id,
        ua.id AS user_id,
        ua.login_email,
        ua.display_name,
        ast.code AS account_status,
        uc.hash_parameters,
        ar.code AS role_code,
        ur.account_id,
        ur.organisation_id
     FROM public.user_session us
     JOIN public.user_account ua ON ua.id = us.user_account_id
     JOIN public.account_status ast ON ast.id = ua.account_status_id
     LEFT JOIN public.user_credential uc
       ON uc.user_account_id = ua.id AND uc.is_current = true
     LEFT JOIN LATERAL (
       SELECT ur2.access_role_id, ur2.account_id, ur2.organisation_id
       FROM public.user_role ur2
       WHERE ur2.user_account_id = ua.id
         AND ur2.revoked_at IS NULL
         AND ur2.valid_from <= now()
         AND (ur2.valid_to IS NULL OR ur2.valid_to > now())
       ORDER BY ur2.access_role_id ASC, ur2.id ASC
       LIMIT 1
     ) ur ON true
     LEFT JOIN public.access_role ar ON ar.id = ur.access_role_id
     WHERE us.session_token_hash = $1
       AND us.ended_at IS NULL
       AND us.expires_at > now()
       AND ua.deleted_at IS NULL
     LIMIT 1`,
    [tokenHash]
  );

  if (!res.rowCount) return null;
  const row = res.rows[0];
  if (row.account_status !== 'ACTIVE') return null;

  // Fetch ALL active, non-revoked roles for this user (supports multi-role & multi-org memberships)
  const rolesRes = await pool.query(
    `SELECT ar.code AS role_code, ur.account_id, ur.organisation_id
     FROM public.user_role ur
     JOIN public.access_role ar ON ar.id = ur.access_role_id AND ar.is_active = true
     WHERE ur.user_account_id = $1
       AND ur.revoked_at IS NULL
       AND ur.valid_from <= now()
       AND (ur.valid_to IS NULL OR ur.valid_to > now())
     ORDER BY ur.access_role_id ASC, ur.id ASC`,
    [row.user_id]
  );

  const roles = rolesRes.rows.length > 0
    ? rolesRes.rows.map((r) => ({
        roleCode: String(r.role_code),
        accountId: r.account_id ? Number(r.account_id) : null,
        organisationId: r.organisation_id ? Number(r.organisation_id) : null,
      }))
    : [{ roleCode: 'CANDIDATE', accountId: null, organisationId: null }];

  const roleCodes = [...new Set(roles.map((r) => r.roleCode))];
  const permRes = await pool.query(
    `SELECT DISTINCT p.code
     FROM public.role_permission rp
     JOIN public.permission p ON p.id = rp.permission_id AND p.is_active = true
     JOIN public.access_role ar ON ar.id = rp.access_role_id AND ar.is_active = true
     WHERE ar.code = ANY($1::text[]) AND rp.revoked_at IS NULL`,
    [roleCodes]
  );

  const permissions = new Set([
    ...permRes.rows.map((r) => String(r.code)),
    ...roleCodes.flatMap((rc) => ROLE_BASELINE_PERMISSIONS[rc] || []),
  ]);

  const primary = roles[0];
  const firstAccountId = roles.find((r) => r.accountId !== null)?.accountId ?? null;
  const firstOrgId = roles.find((r) => r.organisationId !== null)?.organisationId ?? null;
  const mustChange = Boolean(row.hash_parameters?.must_change_password === true);

  return {
    sessionId: Number(row.session_id),
    userId: Number(row.user_id),
    email: row.login_email,
    displayName: row.display_name,
    roleCode: primary.roleCode,
    roles,
    accountId: firstAccountId,
    organisationId: firstOrgId,
    mustChangePassword: mustChange,
    permissions: [...permissions],
  };
}

export async function loginWithPassword(
  email: string,
  plainPassword: string,
  ip?: string,
  userAgent?: string
): Promise<{ rawToken: string; auth: AuthContext }> {
  const normalizedEmail = email.trim().toLowerCase();

  const userRes = await pool.query(
    `SELECT
        ua.id, ua.login_email, ua.display_name, ua.failed_login_attempts,
        ua.locked_until, ast.code AS status_code,
        uc.credential_hash, uc.expires_at, uc.hash_parameters
     FROM public.user_account ua
     JOIN public.account_status ast ON ast.id = ua.account_status_id
     LEFT JOIN public.user_credential uc
       ON uc.user_account_id = ua.id AND uc.is_current = true
     WHERE lower(ua.login_email) = $1
       AND ua.deleted_at IS NULL
     LIMIT 1`,
    [normalizedEmail]
  );

  if (!userRes.rowCount) {
    throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
  }

  const user = userRes.rows[0];
  if (user.status_code !== 'ACTIVE') {
    throw new ApiError(403, 'ACCOUNT_INACTIVE', 'Account is not active.');
  }

  if (user.locked_until && new Date(user.locked_until) > new Date()) {
    throw new ApiError(423, 'ACCOUNT_LOCKED', 'Account is temporarily locked due to failed login attempts.');
  }

  if (user.expires_at && new Date(user.expires_at) <= new Date()) {
    throw new ApiError(403, 'CREDENTIAL_EXPIRED', 'Password has expired. Please reset your password.');
  }

  let verified = false;
  if (user.credential_hash && typeof user.credential_hash === 'string' && user.credential_hash.startsWith('$argon2')) {
    try {
      verified = await argon2.verify(user.credential_hash, plainPassword);
    } catch {
      verified = false;
    }
  }

  if (!verified) {
    const attempts = Number(user.failed_login_attempts || 0) + 1;
    const lockUntil = attempts >= MAX_FAILED_ATTEMPTS
      ? new Date(Date.now() + LOCKOUT_MINUTES * 60_000)
      : null;

    await pool.query(
      `UPDATE public.user_account
       SET failed_login_attempts = $1, locked_until = COALESCE($2, locked_until), updated_at = now()
       WHERE id = $3`,
      [attempts, lockUntil, user.id]
    );
    throw new ApiError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
  }

  const rawToken = generateSessionToken();
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_HOURS * 3600_000);

  await pool.query('BEGIN');
  try {
    await pool.query(
      `UPDATE public.user_account
       SET failed_login_attempts = 0, locked_until = NULL, last_login_at = now(), updated_at = now()
       WHERE id = $1`,
      [user.id]
    );
    await pool.query(
      `INSERT INTO public.user_session (
        user_account_id, session_token_hash, started_at, last_activity_at, expires_at,
        ip_address, user_agent, created_by, updated_by
      ) VALUES ($1, $2, now(), now(), $3, $4, $5, $1, $1)`,
      [user.id, tokenHash, expiresAt, ip || null, userAgent?.slice(0, 250) || null]
    );
    await pool.query('COMMIT');
  } catch (err) {
    await pool.query('ROLLBACK');
    throw err;
  }

  const auth = await resolveUserAuth(rawToken);
  if (!auth) {
    throw new ApiError(500, 'SESSION_ERROR', 'Unable to initialize authenticated session.');
  }
  return { rawToken, auth };
}

export async function registerCandidate(
  email: string,
  plainPassword: string,
  displayName: string
): Promise<{ userId: number; email: string }> {
  const normalizedEmail = email.trim().toLowerCase();
  const passwordHash = await hashPassword(plainPassword);

  return withRlsTransaction(
    { dbRole: 'talentra_admin', roleCode: 'SYSTEM_ADMIN' },
    async (client) => {
      const exists = await client.query(
        'SELECT 1 FROM public.user_account WHERE lower(login_email) = $1 LIMIT 1',
        [normalizedEmail]
      );
      if (exists.rowCount) {
        throw new ApiError(409, 'EMAIL_EXISTS', 'An account with this email already exists.');
      }

      const activeStatus = await client.query("SELECT id FROM public.account_status WHERE code = 'ACTIVE' LIMIT 1");
      const credType = await client.query("SELECT id FROM public.credential_type WHERE code = 'PASSWORD' LIMIT 1");
      const hashAlgo = await client.query("SELECT id FROM public.hash_algorithm WHERE code = 'ARGON2ID' LIMIT 1");
      const candidateRole = await client.query("SELECT id FROM public.access_role WHERE code = 'CANDIDATE' LIMIT 1");

      const userRes = await client.query(
        `INSERT INTO public.user_account (
          login_email, display_name, account_status_id, failed_login_attempts, created_by, updated_by
        ) VALUES ($1, $2, $3, 0, 1, 1)
        RETURNING id`,
        [normalizedEmail, displayName.trim(), activeStatus.rows[0].id]
      );
      const userId: number = userRes.rows[0].id;

      await client.query(
        `INSERT INTO public.user_credential (
          user_account_id, credential_type_id, credential_hash, hash_algorithm_id,
          hash_parameters, is_current, created_by, updated_by
        ) VALUES ($1, $2, $3, $4, $5::jsonb, true, $1, $1)`,
        [
          userId,
          credType.rows[0].id,
          passwordHash,
          hashAlgo.rows[0].id,
          JSON.stringify({ must_change_password: false, memoryCost: 65536, timeCost: 3, parallelism: 4 }),
        ]
      );

      // Strictly CANDIDATE only — self-registration can NEVER assign elevated roles
      await client.query(
        `INSERT INTO public.user_role (
          user_account_id, access_role_id, assigned_by_user_account_id,
          valid_from, created_by, updated_by
        ) VALUES ($1, $2, $1, now(), $1, $1)`,
        [userId, candidateRole.rows[0].id]
      );

      await client.query(
        `SELECT public.fn_write_audit_log('CREATE', 'SUCCESS', 'USER', $1, NULL, NULL, NULL, jsonb_build_object('role', 'CANDIDATE'), NULL, NULL)`,
        [userId]
      );

      return { userId, email: normalizedEmail };
    }
  );
}

export async function changePasswordAndRotateSessions(
  auth: AuthContext,
  currentPassword: string,
  newPassword: string
): Promise<void> {
  if (newPassword.length < 12) {
    throw new ApiError(400, 'WEAK_PASSWORD', 'New password must be at least 12 characters long.');
  }

  const credRes = await pool.query(
    `SELECT id, credential_hash, credential_type_id, hash_algorithm_id
     FROM public.user_credential
     WHERE user_account_id = $1 AND is_current = true
     LIMIT 1`,
    [auth.userId]
  );
  if (!credRes.rowCount) {
    throw new ApiError(400, 'NO_CREDENTIAL', 'Active password credential not found.');
  }

  const cred = credRes.rows[0];
  const valid = await argon2.verify(cred.credential_hash, currentPassword);
  if (!valid) {
    throw new ApiError(401, 'INVALID_CREDENTIALS', 'Current password is incorrect.');
  }

  const newHash = await hashPassword(newPassword);

  await pool.query('BEGIN');
  try {
    // Retire previous credential (honors chk_user_cred_current_retired)
    await pool.query(
      `UPDATE public.user_credential
       SET is_current = false, retired_at = now(), updated_at = now(), updated_by = $1
       WHERE id = $2`,
      [auth.userId, cred.id]
    );
    // Insert new credential clearing must_change_password
    await pool.query(
      `INSERT INTO public.user_credential (
        user_account_id, credential_type_id, credential_hash, hash_algorithm_id,
        hash_parameters, is_current, created_by, updated_by
      ) VALUES ($1, $2, $3, $4, $5::jsonb, true, $1, $1)`,
      [
        auth.userId,
        cred.credential_type_id,
        newHash,
        cred.hash_algorithm_id,
        JSON.stringify({ must_change_password: false, memoryCost: 65536, timeCost: 3, parallelism: 4 }),
      ]
    );
    // Invalidate all other active sessions for this user (honors chk_user_session_end_pair)
    await pool.query(
      `UPDATE public.user_session
       SET ended_at = now(),
           session_end_reason_id = (SELECT id FROM public.session_end_reason WHERE code = 'REVOKED' LIMIT 1),
           revoked_by_user_account_id = $1,
           updated_at = now(),
           updated_by = $1
       WHERE user_account_id = $1 AND id <> $2 AND ended_at IS NULL`,
      [auth.userId, auth.sessionId]
    );
    await pool.query(
      `SELECT public.fn_write_audit_log('UPDATE', 'SUCCESS', 'USER', $1, NULL, NULL, NULL, jsonb_build_object('event', 'PASSWORD_CHANGED', 'sessions_rotated', true), NULL, NULL)`,
      [auth.userId]
    );
    await pool.query('COMMIT');
  } catch (err) {
    await pool.query('ROLLBACK');
    throw err;
  }
}

export async function logoutSession(sessionId: number, userId: number): Promise<void> {
  await pool.query(
    `UPDATE public.user_session
     SET ended_at = now(),
         session_end_reason_id = (SELECT id FROM public.session_end_reason WHERE code = 'LOGOUT' LIMIT 1),
         updated_at = now(),
         updated_by = $2
     WHERE id = $1 AND ended_at IS NULL`,
    [sessionId, userId]
  );
}
