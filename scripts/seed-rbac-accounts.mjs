import 'dotenv/config';
import pg from 'pg';
import argon2 from 'argon2';

const { Pool } = pg;
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

const NEW_ROLES = [
  { code: 'ADMIN', labelKey: 'role.admin', desc: 'UI display label for Role — Platform Admin', scopeTypeId: 1, sortOrder: 15 },
  { code: 'EMPLOYER', labelKey: 'role.employer', desc: 'UI display label for Role — Employer', scopeTypeId: 3, sortOrder: 25 },
  { code: 'PLACEMENT_OFFICER', labelKey: 'role.placement_officer', desc: 'UI display label for Role — Placement Officer (TPO)', scopeTypeId: 3, sortOrder: 55 },
];

const DEMO_ACCOUNTS = [
  { email: 'superadmin@talentra.dev', password: 'Talentra@Super2026', displayName: 'Super Admin', roleCode: 'SYSTEM_ADMIN', accountId: null, orgId: null },
  { email: 'admin@talentra.dev', password: 'Talentra@Admin2026', displayName: 'Platform Admin', roleCode: 'ADMIN', accountId: null, orgId: null },
  { email: 'accountadmin@talentra.dev', password: 'Talentra@Acct2026', displayName: 'Deloitte Account Admin', roleCode: 'ACCOUNT_ADMIN', accountId: 7, orgId: null },
  { email: 'employer@talentra.dev', password: 'Talentra@Emp2026!', displayName: 'Deloitte Hiring Lead', roleCode: 'EMPLOYER', accountId: null, orgId: 7 },
  { email: 'recruiter@talentra.dev', password: 'Talentra@Rec2026!', displayName: 'Deloitte Recruiter', roleCode: 'RECRUITER', accountId: null, orgId: 7, linkRecruiterOrg: 7 },
  { email: 'consultant@talentra.dev', password: 'Talentra@Cons2026', displayName: 'External Consultant', roleCode: 'CONSULTANT', accountId: null, orgId: null, seedConsultantOpenness: true },
  { email: 'tpo@talentra.dev', password: 'Talentra@Tpo2026!', displayName: 'Placement Officer (TPO)', roleCode: 'PLACEMENT_OFFICER', accountId: null, orgId: 4 },
  { email: 'candidate@talentra.dev', password: 'Talentra@Cand2026', displayName: 'Demo Candidate', roleCode: 'CANDIDATE', accountId: null, orgId: null, seedCandidateProfile: true },
];

async function hashPassword(plain) {
  return argon2.hash(plain, {
    type: argon2.argon2id,
    memoryCost: 65536,
    timeCost: 3,
    parallelism: 4,
  });
}

async function main() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Ensure missing ui_label & access_role rows exist (strictly additive)
    for (const r of NEW_ROLES) {
      await client.query(
        `INSERT INTO public.ui_label (label_key, description, is_active, created_by, updated_by)
         VALUES ($1, $2, true, 1, 1)
         ON CONFLICT (label_key) DO NOTHING`,
        [r.labelKey, r.desc]
      );
      await client.query(
        `INSERT INTO public.access_role (code, label_key, scope_type_id, is_active, sort_order, created_by, updated_by)
         VALUES ($1, $2, $3, true, $4, 1, 1)
         ON CONFLICT (code) DO NOTHING`,
        [r.code, r.labelKey, r.scopeTypeId, r.sortOrder]
      );
    }

    const activeStatus = (await client.query(`SELECT id FROM public.account_status WHERE code = 'ACTIVE' LIMIT 1`)).rows[0].id;
    const credType = (await client.query(`SELECT id FROM public.credential_type WHERE code = 'PASSWORD' LIMIT 1`)).rows[0].id;
    const hashAlgo = (await client.query(`SELECT id FROM public.hash_algorithm WHERE code = 'ARGON2ID' LIMIT 1`)).rows[0].id;

    // 2. Provision dedicated demo accounts (idempotent)
    for (const acc of DEMO_ACCOUNTS) {
      const normalized = acc.email.toLowerCase();
      let userId;
      const existing = await client.query(`SELECT id FROM public.user_account WHERE lower(login_email) = $1 LIMIT 1`, [normalized]);
      if (existing.rows[0]) {
        userId = Number(existing.rows[0].id);
        await client.query(
          `UPDATE public.user_account SET account_status_id = $2, failed_login_attempts = 0, locked_until = NULL, deleted_at = NULL WHERE id = $1`,
          [userId, activeStatus]
        );
        console.log(`EXISTS user ${acc.email} (id=${userId})`);
      } else {
        const ins = await client.query(
          `INSERT INTO public.user_account (login_email, display_name, account_status_id, failed_login_attempts, created_by, updated_by)
           VALUES ($1, $2, $3, 0, 1, 1)
           RETURNING id`,
          [normalized, acc.displayName, activeStatus]
        );
        userId = Number(ins.rows[0].id);
        console.log(`CREATED user ${acc.email} (id=${userId})`);
      }

      // Ensure active Argon2id credential with must_change_password = false
      const pwHash = await hashPassword(acc.password);
      await client.query(
        `UPDATE public.user_credential SET is_current = false, retired_at = now(), updated_at = now(), updated_by = 1
         WHERE user_account_id = $1 AND is_current = true`,
        [userId]
      );
      await client.query(
        `INSERT INTO public.user_credential (
           user_account_id, credential_type_id, credential_hash, hash_algorithm_id,
           hash_parameters, is_current, created_by, updated_by
         ) VALUES ($1, $2, $3, $4, $5::jsonb, true, $1, $1)`,
        [userId, credType, pwHash, hashAlgo, JSON.stringify({ must_change_password: false, memoryCost: 65536, timeCost: 3, parallelism: 4 })]
      );

      // Ensure active role row
      const roleRow = (await client.query(`SELECT id, scope_type_id FROM public.access_role WHERE code = $1 LIMIT 1`, [acc.roleCode])).rows[0];
      const existingRole = await client.query(
        `SELECT id FROM public.user_role
         WHERE user_account_id = $1 AND access_role_id = $2 AND revoked_at IS NULL
           AND (account_id IS NOT DISTINCT FROM $3::bigint)
           AND (organisation_id IS NOT DISTINCT FROM $4::bigint)
         LIMIT 1`,
        [userId, roleRow.id, acc.accountId, acc.orgId]
      );
      if (!existingRole.rows[0]) {
        await client.query(
          `INSERT INTO public.user_role (user_account_id, access_role_id, account_id, organisation_id, assigned_by_user_account_id, valid_from, created_by, updated_by)
           VALUES ($1, $2, $3, $4, 1, now(), 1, 1)`,
          [userId, roleRow.id, acc.accountId, acc.orgId]
        );
        console.log(`  ASSIGNED role ${acc.roleCode} (acct=${acc.accountId}, org=${acc.orgId})`);
      }

      // Recruiter authoritative mapping + up to 3 open job assignments in org 7
      if (acc.linkRecruiterOrg) {
        const hasOrgRec = await client.query(
          `SELECT id FROM public.organisation_recruiter
           WHERE organisation_id = $1 AND recruiter_user_account_id = $2 AND revoked_at IS NULL LIMIT 1`,
          [acc.linkRecruiterOrg, userId]
        );
        if (!hasOrgRec.rows[0]) {
          await client.query(
            `INSERT INTO public.organisation_recruiter (organisation_id, recruiter_user_account_id, valid_from, created_by, updated_by)
             VALUES ($1, $2, now(), 1, 1)`,
            [acc.linkRecruiterOrg, userId]
          );
          console.log(`  LINKED organisation_recruiter org=${acc.linkRecruiterOrg}`);
        }
        const jobs = await client.query(
          `SELECT id FROM public.job_requirement WHERE organisation_id = $1 AND deleted_at IS NULL ORDER BY id DESC LIMIT 3`,
          [acc.linkRecruiterOrg]
        );
        for (const j of jobs.rows) {
          const hasJra = await client.query(
            `SELECT id FROM public.job_recruiter_assignment
             WHERE job_requirement_id = $1 AND recruiter_user_id = $2 AND (effective_to IS NULL OR effective_to > now()) LIMIT 1`,
            [j.id, userId]
          );
          if (!hasJra.rows[0]) {
            await client.query(
              `INSERT INTO public.job_recruiter_assignment (job_requirement_id, recruiter_user_id, effective_from, is_primary, created_by, updated_by)
               VALUES ($1, $2, now(), true, 1, 1)`,
              [j.id, userId]
            );
          }
        }
        console.log(`  ASSIGNED ${jobs.rows.length} jobs in org=${acc.linkRecruiterOrg}`);
      }

      // Consultant openness profile
      if (acc.seedConsultantOpenness) {
        const hasOpen = await client.query(
          `SELECT id FROM public.consultant_openness_profile WHERE consultant_user_account_id = $1 AND deleted_at IS NULL LIMIT 1`,
          [userId]
        );
        if (!hasOpen.rows[0]) {
          await client.query(
            `INSERT INTO public.consultant_openness_profile (
               consultant_user_account_id, consultant_openness_status_id, minimum_fee, currency_id, max_active_requests, effective_from, created_by, updated_by
             ) VALUES ($1, 1, 500, 1, 10, now(), $1, $1)`,
            [userId]
          );
          console.log(`  CREATED consultant_openness_profile`);
        }
      }

      // Demo Candidate profile
      if (acc.seedCandidateProfile) {
        const hasCp = await client.query(
          `SELECT id FROM public.candidate_profile WHERE user_account_id = $1 AND deleted_at IS NULL LIMIT 1`,
          [userId]
        );
        if (!hasCp.rows[0]) {
          await client.query(
            `INSERT INTO public.candidate_profile (
               user_account_id, full_name, headline, professional_summary, total_experience_yrs,
               profile_visibility_id, profile_status_id, is_open_to_work, created_by, updated_by
             ) VALUES ($1, $2, 'Full Stack Software Engineer', 'Demo candidate profile for local RBAC testing and job applications.', 3, 1, 1, true, $1, $1)`,
            [userId, acc.displayName]
          );
          console.log(`  CREATED candidate_profile`);
        }
      }
    }

    await client.query('COMMIT');
    console.log('\nDONE: All canonical roles and demo accounts provisioned successfully.');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('FAILED:', err);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

main();
