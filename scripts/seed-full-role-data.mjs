import 'dotenv/config';
import crypto from 'node:crypto';
import pg from 'pg';

const { Pool } = pg;
const pool = new Pool({ connectionString: process.env.DATABASE_URL });

async function getUserId(client, email) {
  const r = await client.query(`SELECT id FROM public.user_account WHERE lower(login_email) = lower($1) LIMIT 1`, [email]);
  return r.rows[0] ? Number(r.rows[0].id) : null;
}

async function addNotif(client, recipientId, templateKey, params, moduleCode, entityType, entityId, actorId, priority = 'NORMAL') {
  const exists = await client.query(
    `SELECT id FROM public.notification WHERE recipient_user_account_id = $1 AND template_key = $2 AND source_entity_id = $3 LIMIT 1`,
    [recipientId, templateKey, entityId]
  );
  if (exists.rows[0]) return;
  await client.query(
    `INSERT INTO public.notification (
       recipient_user_account_id, notification_category_id, template_key, template_params,
       priority_code, source_module_code, source_entity_type, source_entity_id,
       idempotency_key, is_read, created_by, updated_by
     ) VALUES ($1, 1, $2, $3::jsonb, $4, $5, $6, $7, $8, false, $9, $9)`,
    [recipientId, templateKey, JSON.stringify(params), priority, moduleCode, entityType, entityId, crypto.randomUUID(), actorId]
  );
}

async function main() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const candUserId = await getUserId(client, 'candidate@talentra.dev');
    const empUserId = await getUserId(client, 'employer@talentra.dev');
    const recUserId = await getUserId(client, 'recruiter@talentra.dev');
    const consUserId = await getUserId(client, 'consultant@talentra.dev');
    const acctAdminId = await getUserId(client, 'accountadmin@talentra.dev');

    if (!candUserId || !empUserId || !recUserId || !consUserId || !acctAdminId) {
      throw new Error('Missing one or more @talentra.dev accounts. Run seed-rbac-accounts.mjs first.');
    }

    // ------------------------------------------------------------------
    // 1. CANDIDATE (candidate@talentra.dev) — fully populated profile
    // ------------------------------------------------------------------
    const cpRow = (await client.query(`SELECT id FROM public.candidate_profile WHERE user_account_id = $1 AND deleted_at IS NULL LIMIT 1`, [candUserId])).rows[0];
    const cpId = Number(cpRow.id);

    // 1a. Education (2 records)
    const eduCount = Number((await client.query(`SELECT count(*) FROM public.candidate_education WHERE candidate_profile_id = $1 AND deleted_at IS NULL`, [cpId])).rows[0].count);
    if (eduCount === 0) {
      await client.query(
        `INSERT INTO public.candidate_education (candidate_profile_id, qualification_id, institution_name, field_of_study, start_date, end_date, is_current, grade_value, created_by, updated_by)
         VALUES
           ($1, 2, 'National Institute of Technology', 'Computer Science & Engineering', '2019-08-01', '2023-05-15', false, '8.9 CGPA', $2, $2),
           ($1, 3, 'Indian Institute of Technology', 'Software Systems & Distributed Data', '2023-08-01', '2025-05-20', false, '9.1 CGPA', $2, $2)`,
        [cpId, candUserId]
      );
      console.log('SEEDED candidate_education (2)');
    }

    // 1b. Skills (5 records: Python, Java, JavaScript, TypeScript, C)
    for (const [skillId, profId, yrs] of [[1, 4, 4], [2, 3, 2], [3, 4, 3], [4, 4, 3], [5, 2, 1]]) {
      const ex = await client.query(`SELECT id FROM public.candidate_skill WHERE candidate_profile_id = $1 AND skill_id = $2 AND deleted_at IS NULL LIMIT 1`, [cpId, skillId]);
      if (!ex.rows[0]) {
        await client.query(
          `INSERT INTO public.candidate_skill (candidate_profile_id, skill_id, proficiency_level_id, years_experience, last_used_year, created_by, updated_by)
           VALUES ($1, $2, $3, $4, 2026, $5, $5)`,
          [cpId, skillId, profId, yrs, candUserId]
        );
      }
    }
    console.log('SEEDED candidate_skill (up to 5)');

    // 1c. Work Experience (2 records)
    const expCount = Number((await client.query(`SELECT count(*) FROM public.candidate_work_experience WHERE candidate_profile_id = $1 AND deleted_at IS NULL`, [cpId])).rows[0].count);
    if (expCount === 0) {
      await client.query(
        `INSERT INTO public.candidate_work_experience (candidate_profile_id, employer_name, job_title, employment_type_id, start_date, end_date, is_current, responsibilities, created_by, updated_by)
         VALUES
           ($1, 'CloudNova Technologies', 'Software Engineer', 1, '2023-06-01', '2024-12-31', false, 'Built multi-tenant REST APIs in Node.js/TypeScript and PostgreSQL, optimized query latencies by 40%.', $2, $2),
           ($1, 'Helios Analytics', 'Senior Full Stack Developer', 1, '2025-01-15', NULL, true, 'Lead React + TypeScript analytics dashboards, RLS security hardening, and CI/CD pipelines.', $2, $2)`,
        [cpId, candUserId]
      );
      console.log('SEEDED candidate_work_experience (2)');
    }

    // 1d. Portfolio Projects (2 records)
    const projCount = Number((await client.query(`SELECT count(*) FROM public.profile_project WHERE candidate_profile_id = $1 AND deleted_at IS NULL`, [cpId])).rows[0].count);
    if (projCount === 0) {
      await client.query(
        `INSERT INTO public.profile_project (candidate_profile_id, project_title, role_played, description, start_date, end_date, outcome_summary, created_by, updated_by)
         VALUES
           ($1, 'Multi-Tenant Recruitment Analytics Engine', 'Lead Architect', 'Designed PostgreSQL RLS + PgBouncer pooling layer powering real-time hiring funnel analytics.', '2025-02-01', '2025-09-30', 'Sub-200ms queries over 5M applications', $2, $2),
           ($1, 'Smart Resume Versioning Portal', 'Full Stack Developer', 'Built React + Express portal for versioned resume uploads, checksum verification, and application tracking.', '2024-03-01', '2024-08-15', 'Used by 1,200+ applicants', $2, $2)`,
        [cpId, candUserId]
      );
      console.log('SEEDED profile_project (2)');
    }

    // 1e. Work Preference (1 record)
    const prefCount = Number((await client.query(`SELECT count(*) FROM public.candidate_work_preference WHERE candidate_profile_id = $1 AND deleted_at IS NULL`, [cpId])).rows[0].count);
    if (prefCount === 0) {
      await client.query(
        `INSERT INTO public.candidate_work_preference (candidate_profile_id, employment_type_id, work_type_id, minimum_salary, maximum_salary, currency_id, notice_period_days, is_willing_to_relocate, created_by, updated_by)
         VALUES ($1, 1, 1, 95000, 140000, 1, 30, true, $2, $2)`,
        [cpId, candUserId]
      );
      console.log('SEEDED candidate_work_preference (1)');
    }

    // 1f. Bookmarks (3 open jobs across Deloitte, Oracle, Microsoft)
    for (const orgId of [7, 4, 6]) {
      const j = (await client.query(`SELECT id FROM public.job_requirement WHERE organisation_id = $1 AND deleted_at IS NULL AND job_status_id = 1 ORDER BY id DESC LIMIT 1`, [orgId])).rows[0];
      if (!j) continue;
      const ex = await client.query(`SELECT id FROM public.candidate_job_bookmark WHERE candidate_profile_id = $1 AND job_requirement_id = $2 LIMIT 1`, [cpId, j.id]);
      if (!ex.rows[0]) {
        await client.query(
          `INSERT INTO public.candidate_job_bookmark (candidate_profile_id, job_requirement_id, created_by, updated_by) VALUES ($1, $2, $3, $3)`,
          [cpId, j.id, candUserId]
        );
      }
    }
    console.log('SEEDED candidate_job_bookmark (up to 3)');

    // 1g. Cross-role Applications on Deloitte assigned recruiter jobs (#70750, #70751, #99099)
    const statusMap = {};
    for (const r of (await client.query(`SELECT id, code FROM public.application_status`)).rows) {
      statusMap[r.code] = Number(r.id);
    }
    const deloitteJobs = [
      { id: 70750, status: 'APPLIED' },
      { id: 70751, status: 'SHORTLISTED' },
      { id: 99099, status: 'OFFERED' },
    ];
    const appIdsByJob = {};
    for (const dj of deloitteJobs) {
      let a = (await client.query(`SELECT id FROM public.job_application WHERE job_requirement_id = $1 AND candidate_profile_id = $2 AND deleted_at IS NULL LIMIT 1`, [dj.id, cpId])).rows[0];
      if (!a) {
        const ins = await client.query(
          `INSERT INTO public.job_application (job_requirement_id, candidate_profile_id, application_status_id, application_source_id, cover_letter, is_active, applied_at, created_by, updated_by)
           VALUES ($1, $2, $3, 1, 'Excited to contribute full-stack and analytics expertise to Deloitte.', true, now() - interval '5 days', $4, $4)
           RETURNING id`,
          [dj.id, cpId, statusMap[dj.status], candUserId]
        );
        a = ins.rows[0];
        await client.query(
          `INSERT INTO public.application_status_history (job_application_id, previous_status_id, new_status_id, remarks, changed_at, created_by)
           VALUES ($1, NULL, $2, 'Application submitted via Talentra Portal', now() - interval '5 days', $3)`,
          [a.id, statusMap['APPLIED'], candUserId]
        );
        if (dj.status !== 'APPLIED') {
          await client.query(
            `INSERT INTO public.application_status_history (job_application_id, previous_status_id, new_status_id, remarks, changed_at, created_by)
             VALUES ($1, $2, $3, $4, now() - interval '2 days', $5)`,
            [a.id, statusMap['APPLIED'], statusMap[dj.status], `Moved to ${dj.status} during demo setup`, recUserId]
          );
        }
      }
      appIdsByJob[dj.id] = Number(a.id);
    }
    console.log('SEEDED candidate job_application + history across #70750, #70751, #99099');

    // 1h. Upcoming Interviews (2 on Deloitte jobs for candidate + recruiter + employer + accountadmin)
    for (const [jobId, roundId, daysOut] of [[70751, 1, 2], [99099, 2, 4]]) {
      const appId = appIdsByJob[jobId];
      const exIv = await client.query(`SELECT id FROM public.application_interview WHERE job_application_id = $1 AND deleted_at IS NULL LIMIT 1`, [appId]);
      if (!exIv.rows[0]) {
        await client.query(
          `INSERT INTO public.application_interview (job_application_id, interview_round_id, interview_mode_id, interview_status_id, scheduled_at, source_timezone, duration_minutes, meeting_link_or_loc, created_by, updated_by)
           VALUES ($1, $2, 1, 1, now() + ($3::int * interval '1 day'), 'Asia/Kolkata', 45, 'https://meet.talentra.dev/room-101', $4, $4)`,
          [appId, roundId, daysOut, recUserId]
        );
      }
    }
    console.log('SEEDED 2 upcoming Deloitte interviews');

    // 1i. Course Enrolments (2 records)
    for (const [courseId, pct, statusId] of [[1, 100, 3], [2, 60, 2]]) {
      const ex = await client.query(`SELECT id FROM public.course_enrolment WHERE candidate_profile_id = $1 AND course_id = $2 LIMIT 1`, [cpId, courseId]);
      if (!ex.rows[0]) {
        await client.query(
          `INSERT INTO public.course_enrolment (candidate_profile_id, course_id, attempt_number, enrolment_status_id, progress_percentage, enrolled_at, completed_at, created_by, updated_by)
           VALUES ($1, $2, 1, $3, $4::numeric, now() - interval '30 days', CASE WHEN $4::numeric = 100 THEN now() - interval '5 days' ELSE NULL END, $5, $5)`,
          [cpId, courseId, statusId, pct, candUserId]
        );
      }
    }
    console.log('SEEDED course_enrolment (up to 2)');

    // 1j. Candidate Assessment (1 record)
    const exAss = await client.query(`SELECT id FROM public.candidate_assessment WHERE candidate_profile_id = $1 AND assessment_id = 1 LIMIT 1`, [cpId]);
    if (!exAss.rows[0]) {
      await client.query(
        `INSERT INTO public.candidate_assessment (candidate_profile_id, assessment_id, attempt_number, started_at, completed_at, status_code, created_by, updated_by)
         VALUES ($1, 1, 1, now() - interval '10 days', now() - interval '10 days' + interval '40 minutes', 'COMPLETED', $2, $2)`,
        [cpId, candUserId]
      );
      console.log('SEEDED candidate_assessment (1)');
    }

    // 1k. Candidate User Block (1 blocked org: JPMorgan Chase #15)
    const exBlk = await client.query(`SELECT id FROM public.user_block WHERE blocker_user_account_id = $1 AND blocked_organisation_id = 15 AND deleted_at IS NULL LIMIT 1`, [candUserId]);
    if (!exBlk.rows[0]) {
      await client.query(
        `INSERT INTO public.user_block (blocker_user_account_id, blocked_organisation_id, created_by, updated_by) VALUES ($1, 15, $1, $1)`,
        [candUserId]
      );
      console.log('SEEDED user_block (1 org)');
    }

    // 1l. Candidate Notifications (3)
    await addNotif(client, candUserId, 'APPLICATION_SUBMITTED', { jobTitle: 'Energy Threat Operations Lead', orgName: 'Deloitte' }, 'JOBS', 'JOB_APPLICATION', appIdsByJob[70750], candUserId);
    await addNotif(client, candUserId, 'INTERVIEW_SCHEDULED', { jobTitle: 'Training, Design and Delivery Analyst' }, 'INTERVIEWS', 'JOB_APPLICATION', appIdsByJob[70751], recUserId, 'HIGH');
    await addNotif(client, candUserId, 'OFFER_EXTENDED', { jobTitle: 'Contractor - SAP Consultant', salary: 125000 }, 'JOBS', 'JOB_APPLICATION', appIdsByJob[99099], empUserId, 'HIGH');

    // ------------------------------------------------------------------
    // 2. ACCOUNT_ADMIN / EMPLOYER (Deloitte acct 7 / org 7)
    // ------------------------------------------------------------------
    for (const uId of [empUserId, recUserId]) {
      const exSeat = await client.query(
        `SELECT id FROM public.licence_seat_allocation WHERE licence_id = 7 AND user_account_id = $1 AND released_at IS NULL AND revoked_at IS NULL LIMIT 1`,
        [uId]
      );
      if (!exSeat.rows[0]) {
        await client.query(
          `INSERT INTO public.licence_seat_allocation (licence_id, user_account_id, seat_allocation_status_id, allocated_from, created_by, updated_by)
           VALUES (7, $1, 1, now(), $2, $2)`,
          [uId, acctAdminId]
        );
      }
    }
    console.log('SEEDED Deloitte licence seats for employer & recruiter');

    // Open #70750 and #70751 to external consultants too
    await client.query(`UPDATE public.job_requirement SET is_open_to_consultants = true WHERE id IN (70750, 70751)`);

    // Second sourcing request + APPROVED consultant request on #70750 so Consultant sees Clients & Candidates
    const exSr2 = await client.query(`SELECT id FROM public.sourcing_request WHERE organisation_id = 7 AND job_requirement_id = 70750 AND deleted_at IS NULL LIMIT 1`);
    if (!exSr2.rows[0]) {
      const srIns = await client.query(
        `INSERT INTO public.sourcing_request (organisation_id, job_requirement_id, requested_by_user_account_id, sourcing_request_status_id, title, request_description, required_candidate_count, requested_at, response_deadline, created_by, updated_by)
         VALUES (7, 70750, $1, 2, 'Sourcing Brief: Energy Threat Operations Lead', 'Active approved external sourcing mandate for Deloitte.', 5, now() - interval '6 days', now() + interval '14 days', $1, $1)
         RETURNING id`,
        [empUserId]
      );
      await client.query(
        `INSERT INTO public.consultant_request (sourcing_request_id, consultant_user_account_id, consultant_request_status_id, offered_at, response_due_at, responded_at, created_by, updated_by)
         VALUES ($1, $2, 2, now() - interval '6 days', now() + interval '7 days', now() - interval '5 days', $3, $3)`,
        [srIns.rows[0].id, consUserId, empUserId]
      );
      console.log('SEEDED APPROVED sourcing_request + consultant_request on #70750');
    }

    // ------------------------------------------------------------------
    // 3. RECRUITER & CONSULTANT Notifications
    // ------------------------------------------------------------------
    await addNotif(client, recUserId, 'NEW_JOB_ASSIGNMENT', { jobTitle: 'Contractor - SAP Consultant', jobId: 99099 }, 'JOBS', 'JOB_REQUIREMENT', 99099, acctAdminId);
    await addNotif(client, recUserId, 'NEW_APPLICATION_RECEIVED', { jobTitle: 'Energy Threat Operations Lead', applicationId: appIdsByJob[70750] }, 'JOBS', 'JOB_APPLICATION', appIdsByJob[70750], candUserId);
    await addNotif(client, consUserId, 'CONSULTANT_INVITATION', { jobTitle: 'Contractor - SAP Consultant', sourcingTitle: 'Sourcing Brief: Contractor - SAP Consultant' }, 'SOURCING', 'CONSULTANT_REQUEST', 26, empUserId, 'HIGH');
    await addNotif(client, consUserId, 'CONSULTANT_APPROVED', { jobTitle: 'Energy Threat Operations Lead', clientName: 'Deloitte' }, 'SOURCING', 'JOB_REQUIREMENT', 70750, empUserId);

    // ------------------------------------------------------------------
    // 4. TPO / PLACEMENT_OFFICER (Oracle org #4) — 2 upcoming interviews
    // ------------------------------------------------------------------
    const oracleApps = (
      await client.query(
        `SELECT ja.id FROM public.job_application ja
         JOIN public.job_requirement jr ON jr.id = ja.job_requirement_id
         WHERE jr.organisation_id = 4 AND ja.deleted_at IS NULL
         ORDER BY ja.id DESC LIMIT 2`
      )
    ).rows;
    for (let i = 0; i < oracleApps.length; i++) {
      const appId = oracleApps[i].id;
      const exIv = await client.query(`SELECT id FROM public.application_interview WHERE job_application_id = $1 AND deleted_at IS NULL LIMIT 1`, [appId]);
      if (!exIv.rows[0]) {
        await client.query(
          `INSERT INTO public.application_interview (job_application_id, interview_round_id, interview_mode_id, interview_status_id, scheduled_at, source_timezone, duration_minutes, meeting_link_or_loc, created_by, updated_by)
           VALUES ($1, $2, 1, 1, now() + ($3::int * interval '1 day'), 'Asia/Kolkata', 60, 'https://meet.talentra.dev/oracle-campus', 1, 1)`,
          [appId, i + 1, i + 3]
        );
      }
    }
    console.log(`SEEDED ${oracleApps.length} upcoming Oracle interviews for TPO`);

    await client.query('COMMIT');
    console.log('\nDONE: All role accounts enriched with full mapped data.');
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
