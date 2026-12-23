import 'dotenv/config';
import pg from 'pg';

const { Pool } = pg;
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

async function main() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Seed 2 PENDING organisations for the Verification & Approvals queue
    const pendingOrgs = [
      {
        name: 'Apex Cloud Systems',
        code: 'APEX-CLOUD-PEND',
        email: 'compliance@apexcloud.example',
        typeId: 1, // EMPLOYER
        website: 'https://apexcloud.example',
        note: 'Pending KYB verification — submitted corporate registration documents.',
      },
      {
        name: 'TalentBridge Partners',
        code: 'TALENTBRIDGE-PEND',
        email: 'verify@talentbridge.example',
        typeId: 3, // CONSULTANCY
        website: 'https://talentbridge.example',
        note: 'Pending consultancy licence review.',
      },
    ];

    for (const o of pendingOrgs) {
      const ex = await client.query(
        `SELECT id FROM public.organisation WHERE lower(organisation_name) = lower($1) AND deleted_at IS NULL LIMIT 1`,
        [o.name]
      );
      if (ex.rows[0]) {
        console.log(`EXISTS pending org: ${o.name} (id=${ex.rows[0].id})`);
        continue;
      }
      const aIns = await client.query(
        `INSERT INTO public.account (
           account_name, account_code, account_lifecycle_status_id, primary_contact_email, created_by, updated_by
         ) VALUES ($1, $2, 1, $3, 1, 1)
         RETURNING id`,
        [o.name, o.code, o.email]
      );
      const nextAcctId = Number(aIns.rows[0].id);
      const oIns = await client.query(
        `INSERT INTO public.organisation (
           account_id, organisation_name, display_name, organisation_type_id,
           organisation_status_id, verification_status_id, website_url, created_by, updated_by
         ) VALUES ($1, $2, $2, $3, 1, 2, $4, 1, 1)
         RETURNING id`,
        [nextAcctId, o.name, o.typeId, o.website]
      );
      const nextOrgId = Number(oIns.rows[0].id);
      await client.query(
        `INSERT INTO public.organisation_verification (
           organisation_id, verification_status_id, verification_method_id,
           submitted_at, decision_note, created_by, updated_by
         ) VALUES ($1, 2, 1, now(), $2, 1, 1)`,
        [nextOrgId, o.note]
      );
      console.log(`CREATED pending org: ${o.name} (org_id=${nextOrgId}, account_id=${nextAcctId})`);
    }

    // 2. Ensure at least 1 Deloitte (org 7) job is open to consultants + seed sourcing_request & consultant_request
    const deloitteJob = (
      await client.query(
        `SELECT id, title FROM public.job_requirement WHERE organisation_id = 7 AND deleted_at IS NULL AND job_status_id = 1 ORDER BY id DESC LIMIT 1`
      )
    ).rows[0];

    const empUser = (await client.query(`SELECT id FROM public.user_account WHERE lower(login_email) = 'employer@talentra.dev' LIMIT 1`)).rows[0];
    const consUser = (await client.query(`SELECT id FROM public.user_account WHERE lower(login_email) = 'consultant@talentra.dev' LIMIT 1`)).rows[0];
    const candUser = (await client.query(`SELECT id FROM public.user_account WHERE lower(login_email) = 'candidate@talentra.dev' LIMIT 1`)).rows[0];

    if (deloitteJob && empUser && consUser) {
      await client.query(`UPDATE public.job_requirement SET is_open_to_consultants = true WHERE id = $1`, [deloitteJob.id]);
      const exCr = await client.query(
        `SELECT id FROM public.consultant_request WHERE consultant_user_account_id = $1 AND deleted_at IS NULL LIMIT 1`,
        [consUser.id]
      );
      if (!exCr.rows[0]) {
        const srIns = await client.query(
          `INSERT INTO public.sourcing_request (
             organisation_id, job_requirement_id, requested_by_user_account_id,
             sourcing_request_status_id, title, request_description,
             required_candidate_count, requested_at, response_deadline, created_by, updated_by
           ) VALUES (7, $1, $2, 1, $3, 'External consultant sourcing brief for priority Deloitte hiring.', 3, now(), now() + interval '14 days', $2, $2)
           RETURNING id`,
          [deloitteJob.id, empUser.id, `Sourcing Brief: ${deloitteJob.title}`]
        );
        await client.query(
          `INSERT INTO public.consultant_request (
             sourcing_request_id, consultant_user_account_id, consultant_request_status_id,
             offered_at, response_due_at, created_by, updated_by
           ) VALUES ($1, $2, 1, now(), now() + interval '7 days', $3, $3)`,
          [srIns.rows[0].id, consUser.id, empUser.id]
        );
        console.log(`CREATED sourcing_request + PENDING consultant_request for job #${deloitteJob.id}`);
      } else {
        console.log(`EXISTS consultant_request for consultant@talentra.dev`);
      }
    }

    // 3. Seed 1 EXTENDED job offer for candidate@talentra.dev on Deloitte job
    if (deloitteJob && candUser && empUser) {
      const cp = (
        await client.query(`SELECT id FROM public.candidate_profile WHERE user_account_id = $1 AND deleted_at IS NULL LIMIT 1`, [candUser.id])
      ).rows[0];
      if (cp) {
        const exOff = await client.query(
          `SELECT ao.id FROM public.application_offer ao
           JOIN public.job_application ja ON ja.id = ao.job_application_id
           WHERE ja.candidate_profile_id = $1 AND ao.deleted_at IS NULL LIMIT 1`,
          [cp.id]
        );
        if (!exOff.rows[0]) {
          let appRow = (
            await client.query(
              `SELECT id FROM public.job_application WHERE job_requirement_id = $1 AND candidate_profile_id = $2 AND deleted_at IS NULL LIMIT 1`,
              [deloitteJob.id, cp.id]
            )
          ).rows[0];
          const offeredStatus = (await client.query(`SELECT id FROM public.application_status WHERE code = 'OFFERED' LIMIT 1`)).rows[0].id;
          if (!appRow) {
            appRow = (
              await client.query(
                `INSERT INTO public.job_application (
                   job_requirement_id, candidate_profile_id, application_status_id,
                   application_source_id, cover_letter, is_active, applied_at, created_by, updated_by
                 ) VALUES ($1, $2, $3, 1, 'Demo application for offer workflow testing.', true, now(), $4, $4)
                 RETURNING id`,
                [deloitteJob.id, cp.id, offeredStatus, candUser.id]
              )
            ).rows[0];
          }
          const offIns = await client.query(
            `INSERT INTO public.application_offer (
               job_application_id, offer_status_id, offered_salary, currency_id,
               offer_date, expiry_date, proposed_join_date, is_active, created_by, updated_by
             ) VALUES ($1, 2, 125000, 1, CURRENT_DATE, CURRENT_DATE + 14, CURRENT_DATE + 30, true, $2, $2)
             RETURNING id`,
            [appRow.id, empUser.id]
          );
          console.log(`CREATED EXTENDED application_offer #${offIns.rows[0].id} for candidate@talentra.dev`);
        } else {
          console.log(`EXISTS application_offer for candidate@talentra.dev`);
        }
      }
    }

    await client.query('COMMIT');
    console.log('\nDONE: Workflow sample records seeded.');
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
