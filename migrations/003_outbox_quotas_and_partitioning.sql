-- =============================================================================
-- Migration: 003_outbox_quotas_and_partitioning.sql
-- Purpose  : Real-world SaaS operational safeguards for Talentra:
--              1. Transactional Outbox (public.workflow_outbox_event) with
--                 partial retry B-Tree index & FOR UPDATE SKIP LOCKED workers.
--              2. Per-Tenant Noisy-Neighbor Quotas (public.account_quota_policy)
--                 wired into fn_set_tenant_context() via SET LOCAL statement_timeout.
--              3. Non-Destructive Partitioning Blueprint for
--                 public.application_status_history (monthly RANGE by changed_at)
--                 and public.job_application (quarterly RANGE by applied_at),
--                 plus optional HASH partitioning, dual-write triggers, atomic
--                 shadow-table swap runbook, and partition pruning EXPLAIN queries.
-- Target   : PostgreSQL 18.7 (Talentra public schema)
-- Safety   : Non-breaking, idempotent, zero locks on existing 10M/5M-row tables.
--            All new foreign keys enforce ON UPDATE RESTRICT ON DELETE RESTRICT.
-- =============================================================================

BEGIN;

-- =============================================================================
-- SECTION 1: Transactional Outbox (public.workflow_outbox_event)
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.workflow_outbox_event (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    account_id      BIGINT NULL,
    event_type      VARCHAR(100) NOT NULL,
    aggregate_type  VARCHAR(80) NOT NULL,
    aggregate_id    BIGINT NOT NULL,
    payload         JSONB NOT NULL DEFAULT '{}'::jsonb,
    status          VARCHAR(20) NOT NULL DEFAULT 'PENDING',
    attempts        INTEGER NOT NULL DEFAULT 0,
    max_attempts    INTEGER NOT NULL DEFAULT 5,
    last_error      TEXT NULL,
    next_retry_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    processed_at    TIMESTAMPTZ NULL,

    CONSTRAINT fk_outbox_account
        FOREIGN KEY (account_id)
        REFERENCES public.account(id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_outbox_status
        CHECK (status IN ('PENDING', 'PROCESSING', 'SENT', 'FAILED', 'DEAD_LETTER')),
    CONSTRAINT ck_outbox_attempts_nonneg
        CHECK (attempts >= 0),
    CONSTRAINT ck_outbox_max_attempts_pos
        CHECK (max_attempts >= 1),
    CONSTRAINT ck_outbox_event_type_nonempty
        CHECK (length(btrim(event_type)) >= 3)
);

-- Hot worker polling index: only touches PENDING and FAILED rows
CREATE INDEX IF NOT EXISTS idx_outbox_claimable
    ON public.workflow_outbox_event (next_retry_at)
    WHERE status IN ('PENDING', 'FAILED');

CREATE INDEX IF NOT EXISTS idx_outbox_account_created
    ON public.workflow_outbox_event (account_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_outbox_aggregate_lookup
    ON public.workflow_outbox_event (aggregate_type, aggregate_id);

-- Fail-closed tenant RLS on workflow_outbox_event
ALTER TABLE public.workflow_outbox_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_outbox_event FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_outbox_tenant_isolation ON public.workflow_outbox_event;
CREATE POLICY p_outbox_tenant_isolation
    ON public.workflow_outbox_event
    FOR ALL
    USING (
        upper(COALESCE(current_setting('app.current_role', true), '')) IN ('SYSTEM_ADMIN', 'SUPER_ADMIN', 'ADMIN')
        OR (
            account_id IS NOT NULL
            AND account_id = NULLIF(current_setting('app.current_account_id', true), '')::bigint
        )
    )
    WITH CHECK (
        upper(COALESCE(current_setting('app.current_role', true), '')) IN ('SYSTEM_ADMIN', 'SUPER_ADMIN', 'ADMIN')
        OR (
            account_id IS NOT NULL
            AND account_id = NULLIF(current_setting('app.current_account_id', true), '')::bigint
        )
    );

-- Worker Claim Helper using FOR UPDATE SKIP LOCKED (safe for N concurrent workers)
CREATE OR REPLACE FUNCTION public.fn_claim_outbox_events(
    p_batch_size INTEGER DEFAULT 25,
    p_event_type VARCHAR DEFAULT NULL
)
RETURNS SETOF public.workflow_outbox_event
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_limit INTEGER := LEAST(GREATEST(COALESCE(p_batch_size, 25), 1), 200);
BEGIN
    RETURN QUERY
    WITH claimable AS (
        SELECT e.id
        FROM public.workflow_outbox_event e
        WHERE e.status IN ('PENDING', 'FAILED')
          AND e.next_retry_at <= now()
          AND (p_event_type IS NULL OR e.event_type = p_event_type)
        ORDER BY e.next_retry_at ASC, e.id ASC
        LIMIT v_limit
        FOR UPDATE SKIP LOCKED
    )
    UPDATE public.workflow_outbox_event e
    SET status   = 'PROCESSING',
        attempts = e.attempts + 1
    FROM claimable c
    WHERE e.id = c.id
    RETURNING e.*;
END;
$$;

-- Mark claimed event successfully delivered
CREATE OR REPLACE FUNCTION public.fn_complete_outbox_event(
    p_event_id BIGINT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_updated INTEGER;
BEGIN
    UPDATE public.workflow_outbox_event
    SET status       = 'SENT',
        processed_at = now(),
        last_error   = NULL
    WHERE id = p_event_id
      AND status = 'PROCESSING';

    GET DIAGNOSTICS v_updated = ROW_COUNT;
    RETURN v_updated = 1;
END;
$$;

-- Mark claimed event failed with exponential backoff or move to DEAD_LETTER
CREATE OR REPLACE FUNCTION public.fn_fail_outbox_event(
    p_event_id             BIGINT,
    p_error                TEXT,
    p_base_backoff_seconds INTEGER DEFAULT 30
)
RETURNS VARCHAR
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_new_status VARCHAR(20);
    v_base       INTEGER := GREATEST(COALESCE(p_base_backoff_seconds, 30), 1);
BEGIN
    UPDATE public.workflow_outbox_event
    SET status = CASE
            WHEN attempts >= max_attempts THEN 'DEAD_LETTER'
            ELSE 'FAILED'
        END,
        last_error = left(COALESCE(p_error, 'Unknown worker error'), 2000),
        processed_at = CASE
            WHEN attempts >= max_attempts THEN now()
            ELSE NULL
        END,
        next_retry_at = CASE
            WHEN attempts >= max_attempts THEN next_retry_at
            ELSE now() + (v_base * power(2, GREATEST(attempts - 1, 0))) * interval '1 second'
        END
    WHERE id = p_event_id
      AND status = 'PROCESSING'
    RETURNING status INTO v_new_status;

    RETURN v_new_status;
END;
$$;

-- =============================================================================
-- SECTION 2: Per-Tenant Noisy-Neighbor Quotas (public.account_quota_policy)
-- =============================================================================
CREATE TABLE IF NOT EXISTS public.account_quota_policy (
    account_id             BIGINT PRIMARY KEY,
    statement_timeout_ms   INTEGER NOT NULL DEFAULT 5000,
    max_concurrent_exports INTEGER NOT NULL DEFAULT 2,
    daily_outreach_limit   INTEGER NOT NULL DEFAULT 500,
    max_active_sessions    INTEGER NOT NULL DEFAULT 25,
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_by             BIGINT NULL,

    CONSTRAINT fk_quota_account
        FOREIGN KEY (account_id)
        REFERENCES public.account(id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_quota_updated_by
        FOREIGN KEY (updated_by)
        REFERENCES public.user_account(id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT ck_quota_statement_timeout
        CHECK (statement_timeout_ms BETWEEN 500 AND 120000),
    CONSTRAINT ck_quota_max_exports
        CHECK (max_concurrent_exports BETWEEN 1 AND 50),
    CONSTRAINT ck_quota_daily_outreach
        CHECK (daily_outreach_limit >= 0),
    CONSTRAINT ck_quota_max_sessions
        CHECK (max_active_sessions >= 1)
);

ALTER TABLE public.account_quota_policy ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_quota_policy FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_quota_select ON public.account_quota_policy;
CREATE POLICY p_quota_select
    ON public.account_quota_policy
    FOR SELECT
    USING (
        upper(COALESCE(current_setting('app.current_role', true), '')) IN ('SYSTEM_ADMIN', 'SUPER_ADMIN', 'ADMIN', 'AUDITOR')
        OR account_id = NULLIF(current_setting('app.current_account_id', true), '')::bigint
    );

DROP POLICY IF EXISTS p_quota_admin_write ON public.account_quota_policy;
CREATE POLICY p_quota_admin_write
    ON public.account_quota_policy
    FOR ALL
    USING (
        upper(COALESCE(current_setting('app.current_role', true), '')) IN ('SYSTEM_ADMIN', 'SUPER_ADMIN', 'ADMIN')
    )
    WITH CHECK (
        upper(COALESCE(current_setting('app.current_role', true), '')) IN ('SYSTEM_ADMIN', 'SUPER_ADMIN', 'ADMIN')
    );

-- Apply transaction-local noisy-neighbor guardrails (safe under PgBouncer/Neon pooler)
CREATE OR REPLACE FUNCTION public.fn_apply_tenant_quota(
    p_account_id BIGINT
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_timeout_ms     INTEGER := 5000;
    v_max_exports    INTEGER := 2;
    v_daily_outreach INTEGER := 500;
    v_max_sessions   INTEGER := 25;
BEGIN
    IF p_account_id IS NOT NULL THEN
        SELECT
            q.statement_timeout_ms,
            q.max_concurrent_exports,
            q.daily_outreach_limit,
            q.max_active_sessions
        INTO
            v_timeout_ms,
            v_max_exports,
            v_daily_outreach,
            v_max_sessions
        FROM public.account_quota_policy q
        WHERE q.account_id = p_account_id;

        IF NOT FOUND THEN
            v_timeout_ms     := 5000;
            v_max_exports    := 2;
            v_daily_outreach := 500;
            v_max_sessions   := 25;
        END IF;
    END IF;

    -- Equivalent to SET LOCAL statement_timeout = '<N>ms'
    PERFORM pg_catalog.set_config('statement_timeout', v_timeout_ms::text || 'ms', true);
    PERFORM pg_catalog.set_config('app.quota_max_exports', v_max_exports::text, true);
    PERFORM pg_catalog.set_config('app.quota_daily_outreach', v_daily_outreach::text, true);
    PERFORM pg_catalog.set_config('app.quota_max_sessions', v_max_sessions::text, true);

    RETURN v_timeout_ms;
END;
$$;

-- Upgrade fn_set_tenant_context (preserving exact Migration 001 signature)
-- to automatically apply SET LOCAL statement_timeout from account_quota_policy
CREATE OR REPLACE FUNCTION public.fn_set_tenant_context(
    p_user_id    BIGINT,
    p_account_id BIGINT DEFAULT NULL,
    p_org_id     BIGINT DEFAULT NULL,
    p_role       TEXT   DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
    PERFORM pg_catalog.set_config('app.current_user_id',    COALESCE(p_user_id::text, ''),    true);
    PERFORM pg_catalog.set_config('app.current_account_id', COALESCE(p_account_id::text, ''), true);
    PERFORM pg_catalog.set_config('app.current_org_id',     COALESCE(p_org_id::text, ''),     true);
    IF p_role IS NOT NULL THEN
        PERFORM pg_catalog.set_config(
            'app.current_role',
            pg_catalog.lower(pg_catalog.btrim(p_role)),
            true
        );
    END IF;

    -- Enforce transaction-local noisy-neighbor statement_timeout & quota hints
    PERFORM public.fn_apply_tenant_quota(p_account_id);
END;
$$;

-- =============================================================================
-- SECTION 3: Non-Destructive Partitioning Blueprint (Shadow Tables)
-- =============================================================================
-- Live tables public.application_status_history (10M+ rows) and
-- public.job_application (5M+ rows) are NOT locked or altered by this migration.
-- We create declarative partitioned shadow tables, pre-create partitions covering
-- the full observed data range (2024-03..2027-06), provide a partition generator,
-- and document the zero-downtime dual-write & swap runbook below.

-- 3a. Shadow Table: public.application_status_history_p (Monthly RANGE by changed_at)
CREATE TABLE IF NOT EXISTS public.application_status_history_p (
    id                  BIGINT NOT NULL,
    job_application_id  BIGINT NOT NULL,
    previous_status_id  BIGINT NULL,
    new_status_id       BIGINT NOT NULL,
    rejection_reason_id BIGINT NULL,
    remarks             VARCHAR NULL,
    changed_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by          BIGINT NOT NULL,
    PRIMARY KEY (id, changed_at)
) PARTITION BY RANGE (changed_at);

CREATE INDEX IF NOT EXISTS idx_ash_p_app_changed
    ON public.application_status_history_p (job_application_id, changed_at DESC);

CREATE TABLE IF NOT EXISTS public.application_status_history_p_default
    PARTITION OF public.application_status_history_p DEFAULT;

-- 3b. Shadow Table: public.job_application_p (Quarterly RANGE by applied_at)
CREATE TABLE IF NOT EXISTS public.job_application_p (
    id                    BIGINT NOT NULL,
    job_requirement_id    BIGINT NOT NULL,
    candidate_profile_id  BIGINT NOT NULL,
    resume_version_id     BIGINT NULL,
    application_status_id BIGINT NOT NULL,
    application_source_id BIGINT NOT NULL,
    cover_letter          TEXT NULL,
    is_active             BOOLEAN NOT NULL DEFAULT true,
    applied_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by            BIGINT NOT NULL,
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_by            BIGINT NOT NULL,
    deleted_at            TIMESTAMPTZ NULL,
    PRIMARY KEY (id, applied_at)
) PARTITION BY RANGE (applied_at);

CREATE INDEX IF NOT EXISTS idx_ja_p_job_applied
    ON public.job_application_p (job_requirement_id, applied_at DESC)
    WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_ja_p_cand_applied
    ON public.job_application_p (candidate_profile_id, applied_at DESC)
    WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS public.job_application_p_default
    PARTITION OF public.job_application_p DEFAULT;

-- 3c. Pre-create monthly partitions (2024-03 .. 2027-06) & quarterly (2024-Q1 .. 2027-Q2)
DO $$
DECLARE
    v_month      DATE := DATE '2024-03-01';
    v_month_end  DATE := DATE '2027-06-01';
    v_part_name  TEXT;
    v_qtr        DATE := DATE '2024-01-01';
    v_qtr_end    DATE := DATE '2027-04-01';
    v_qtr_name   TEXT;
BEGIN
    WHILE v_month <= v_month_end LOOP
        v_part_name := format('application_status_history_p_%s', to_char(v_month, 'YYYY_MM'));
        IF to_regclass('public.' || v_part_name) IS NULL THEN
            EXECUTE format(
                'CREATE TABLE public.%I PARTITION OF public.application_status_history_p FOR VALUES FROM (%L) TO (%L)',
                v_part_name,
                (v_month::timestamp AT TIME ZONE 'UTC'),
                ((v_month + interval '1 month')::timestamp AT TIME ZONE 'UTC')
            );
        END IF;
        v_month := (v_month + interval '1 month')::date;
    END LOOP;

    WHILE v_qtr <= v_qtr_end LOOP
        v_qtr_name := format(
            'job_application_p_%s_q%s',
            to_char(v_qtr, 'YYYY'),
            extract(quarter FROM v_qtr)::int
        );
        IF to_regclass('public.' || v_qtr_name) IS NULL THEN
            EXECUTE format(
                'CREATE TABLE public.%I PARTITION OF public.job_application_p FOR VALUES FROM (%L) TO (%L)',
                v_qtr_name,
                (v_qtr::timestamp AT TIME ZONE 'UTC'),
                ((v_qtr + interval '3 months')::timestamp AT TIME ZONE 'UTC')
            );
        END IF;
        v_qtr := (v_qtr + interval '3 months')::date;
    END LOOP;
END;
$$;

-- 3d. Ongoing Partition Creator (run monthly via pg_cron or ops job)
CREATE OR REPLACE FUNCTION public.fn_create_future_partitions(
    p_months_ahead INTEGER DEFAULT 6
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_created   INTEGER := 0;
    v_start_m   DATE := date_trunc('month', now())::date;
    v_end_m     DATE := (date_trunc('month', now()) + make_interval(months => GREATEST(COALESCE(p_months_ahead, 6), 1)))::date;
    v_cur_m     DATE;
    v_name      TEXT;
    v_cur_q     DATE := date_trunc('quarter', now())::date;
    v_end_q     DATE := date_trunc('quarter', now() + make_interval(months => GREATEST(COALESCE(p_months_ahead, 6), 3)))::date;
BEGIN
    v_cur_m := v_start_m;
    WHILE v_cur_m <= v_end_m LOOP
        v_name := format('application_status_history_p_%s', to_char(v_cur_m, 'YYYY_MM'));
        IF to_regclass('public.' || v_name) IS NULL THEN
            EXECUTE format(
                'CREATE TABLE public.%I PARTITION OF public.application_status_history_p FOR VALUES FROM (%L) TO (%L)',
                v_name,
                (v_cur_m::timestamp AT TIME ZONE 'UTC'),
                ((v_cur_m + interval '1 month')::timestamp AT TIME ZONE 'UTC')
            );
            v_created := v_created + 1;
        END IF;
        v_cur_m := (v_cur_m + interval '1 month')::date;
    END LOOP;

    WHILE v_cur_q <= v_end_q LOOP
        v_name := format(
            'job_application_p_%s_q%s',
            to_char(v_cur_q, 'YYYY'),
            extract(quarter FROM v_cur_q)::int
        );
        IF to_regclass('public.' || v_name) IS NULL THEN
            EXECUTE format(
                'CREATE TABLE public.%I PARTITION OF public.job_application_p FOR VALUES FROM (%L) TO (%L)',
                v_name,
                (v_cur_q::timestamp AT TIME ZONE 'UTC'),
                ((v_cur_q + interval '3 months')::timestamp AT TIME ZONE 'UTC')
            );
            v_created := v_created + 1;
        END IF;
        v_cur_q := (v_cur_q + interval '3 months')::date;
    END LOOP;

    RETURN v_created;
END;
$$;

-- 3e. Dual-Write Trigger Functions (ready to attach during cutover window)
CREATE OR REPLACE FUNCTION public.fn_dual_write_app_status_history()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
    INSERT INTO public.application_status_history_p (
        id, job_application_id, previous_status_id, new_status_id,
        rejection_reason_id, remarks, changed_at, created_at, created_by
    ) VALUES (
        NEW.id, NEW.job_application_id, NEW.previous_status_id, NEW.new_status_id,
        NEW.rejection_reason_id, NEW.remarks, NEW.changed_at, NEW.created_at, NEW.created_by
    )
    ON CONFLICT (id, changed_at) DO NOTHING;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.fn_dual_write_job_application()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
    INSERT INTO public.job_application_p (
        id, job_requirement_id, candidate_profile_id, resume_version_id,
        application_status_id, application_source_id, cover_letter, is_active,
        applied_at, created_at, created_by, updated_at, updated_by, deleted_at
    ) VALUES (
        NEW.id, NEW.job_requirement_id, NEW.candidate_profile_id, NEW.resume_version_id,
        NEW.application_status_id, NEW.application_source_id, NEW.cover_letter, NEW.is_active,
        NEW.applied_at, NEW.created_at, NEW.created_by, NEW.updated_at, NEW.updated_by, NEW.deleted_at
    )
    ON CONFLICT (id, applied_at) DO UPDATE SET
        application_status_id = EXCLUDED.application_status_id,
        cover_letter          = EXCLUDED.cover_letter,
        is_active             = EXCLUDED.is_active,
        updated_at            = EXCLUDED.updated_at,
        updated_by            = EXCLUDED.updated_by,
        deleted_at            = EXCLUDED.deleted_at;
    RETURN NEW;
END;
$$;

-- =============================================================================
-- SECTION 4: Least-Privilege Grants & Public Execution Lockdown
-- =============================================================================
REVOKE ALL ON FUNCTION public.fn_claim_outbox_events(INTEGER, VARCHAR) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fn_complete_outbox_event(BIGINT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fn_fail_outbox_event(BIGINT, TEXT, INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fn_apply_tenant_quota(BIGINT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fn_set_tenant_context(BIGINT, BIGINT, BIGINT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fn_create_future_partitions(INTEGER) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.fn_claim_outbox_events(INTEGER, VARCHAR) TO talentra_app, talentra_admin;
GRANT EXECUTE ON FUNCTION public.fn_complete_outbox_event(BIGINT) TO talentra_app, talentra_admin;
GRANT EXECUTE ON FUNCTION public.fn_fail_outbox_event(BIGINT, TEXT, INTEGER) TO talentra_app, talentra_admin;
GRANT EXECUTE ON FUNCTION public.fn_apply_tenant_quota(BIGINT) TO talentra_app, talentra_admin;
GRANT EXECUTE ON FUNCTION public.fn_set_tenant_context(BIGINT, BIGINT, BIGINT, TEXT) TO talentra_app, talentra_admin;
GRANT EXECUTE ON FUNCTION public.fn_create_future_partitions(INTEGER) TO talentra_admin;

GRANT SELECT, INSERT, UPDATE ON public.workflow_outbox_event TO talentra_app, talentra_admin;
GRANT SELECT ON public.account_quota_policy TO talentra_app, talentra_admin;
GRANT ALL ON public.account_quota_policy TO talentra_admin;

COMMIT;

-- =============================================================================
-- CUTOVER RUNBOOK & VERIFICATION BLUEPRINT (DO NOT RUN BLINDLY — MAINTENANCE WINDOW)
-- =============================================================================
--
-- [STEP 1] Attach Dual-Write Triggers on Live Tables:
--   CREATE TRIGGER trg_ash_dual_write
--       AFTER INSERT ON public.application_status_history
--       FOR EACH ROW EXECUTE FUNCTION public.fn_dual_write_app_status_history();
--
--   CREATE TRIGGER trg_ja_dual_write
--       AFTER INSERT OR UPDATE ON public.job_application
--       FOR EACH ROW EXECUTE FUNCTION public.fn_dual_write_job_application();
--
-- [STEP 2] Chunked Keyset Backfill (repeat per 50,000-row batch until 0 rows):
--   INSERT INTO public.application_status_history_p
--   SELECT id, job_application_id, previous_status_id, new_status_id,
--          rejection_reason_id, remarks, changed_at, created_at, created_by
--   FROM public.application_status_history
--   WHERE id > :last_id
--   ORDER BY id
--   LIMIT 50000
--   ON CONFLICT (id, changed_at) DO NOTHING;
--
--   INSERT INTO public.job_application_p
--   SELECT id, job_requirement_id, candidate_profile_id, resume_version_id,
--          application_status_id, application_source_id, cover_letter, is_active,
--          applied_at, created_at, created_by, updated_at, updated_by, deleted_at
--   FROM public.job_application
--   WHERE id > :last_id
--   ORDER BY id
--   LIMIT 50000
--   ON CONFLICT (id, applied_at) DO NOTHING;
--
-- [STEP 3] Row-Count Parity Check:
--   SELECT
--     (SELECT count(*) FROM public.application_status_history)   AS ash_live,
--     (SELECT count(*) FROM public.application_status_history_p) AS ash_part,
--     (SELECT count(*) FROM public.job_application)              AS ja_live,
--     (SELECT count(*) FROM public.job_application_p)            AS ja_part;
--
-- [STEP 4] Atomic Shadow-Table Swap (brief lock_timeout = '3s'):
--   -- NOTE: For public.job_application, 8 child RESTRICT foreign keys must
--   -- either carry applied_at (composite FK referencing (id, applied_at)) or
--   -- keep job_application(id) backed by an unpartitioned identity-key lookup
--   -- table during the transition. The 8 referencing child tables are:
--   --   1. public.application_answer       (fk_app_answer_app)
--   --   2. public.application_document     (fk_app_doc_app)
--   --   3. public.application_interview    (fk_app_interview_app)
--   --   4. public.application_note         (fk_app_note_app)
--   --   5. public.application_offer        (fk_app_offer_app)
--   --   6. public.application_status_history (fk_app_stat_hist_app)
--   --   7. public.candidate_joining        (fk_cand_joining_app)
--   --   8. public.job_shortlist_candidate  (fk_job_shortlist_cand_app)
--   --
--   -- For public.application_status_history (leaf table, 0 inbound FKs):
--   BEGIN;
--     SET LOCAL lock_timeout = '3s';
--     DROP TRIGGER IF EXISTS trg_ash_dual_write ON public.application_status_history;
--     ALTER TABLE public.application_status_history RENAME TO application_status_history_legacy;
--     ALTER TABLE public.application_status_history_p RENAME TO application_status_history;
--   COMMIT;
--
-- [OPTION B] Alternative Tenant HASH Partitioning Blueprint (for single-tenant queries):
--   CREATE TABLE public.job_application_hash (
--       id                    BIGINT NOT NULL,
--       account_id            BIGINT NOT NULL, -- denormalised from organisation.account_id
--       organisation_id       BIGINT NOT NULL, -- denormalised from job_requirement.organisation_id
--       job_requirement_id    BIGINT NOT NULL,
--       candidate_profile_id  BIGINT NOT NULL,
--       application_status_id BIGINT NOT NULL,
--       applied_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
--       PRIMARY KEY (id, account_id)
--   ) PARTITION BY HASH (account_id);
--   -- Create 16 evenly balanced moduli:
--   -- FOR i IN 0..15 LOOP
--   --   CREATE TABLE job_application_hash_p{i} PARTITION OF job_application_hash
--   --     FOR VALUES WITH (MODULUS 16, REMAINDER i);
--   -- END LOOP;
--
-- [STEP 5] Partition Pruning Verification Queries:
--   EXPLAIN (ANALYZE, COSTS OFF)
--   SELECT count(*) FROM public.application_status_history_p
--   WHERE changed_at >= TIMESTAMPTZ '2026-06-01 00:00:00+00'
--     AND changed_at <  TIMESTAMPTZ '2026-07-01 00:00:00+00';
--   -- Expect ONLY: application_status_history_p_2026_06
--
--   EXPLAIN (ANALYZE, COSTS OFF)
--   SELECT count(*) FROM public.job_application_p
--   WHERE applied_at >= TIMESTAMPTZ '2026-04-01 00:00:00+00'
--     AND applied_at <  TIMESTAMPTZ '2026-07-01 00:00:00+00';
--   -- Expect ONLY: job_application_p_2026_q2
--
-- [STEP 6] Scheduled Maintenance (pg_cron):
--   SELECT cron.schedule('talentra_future_partitions', '0 2 1 * *',
--       $$SELECT public.fn_create_future_partitions(6);$$);
