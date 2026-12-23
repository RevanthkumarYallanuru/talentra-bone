-- =============================================================================
-- Migration: 002_jit_revocation_impersonation.sql
-- Purpose  : Real-world role lifecycle, instant session revocation freshness,
--            Just-In-Time (JIT) role elevation (<= 24h), audited support
--            impersonation, and scheduled expired-role cleanup.
-- Target   : PostgreSQL 18.7 (Talentra public schema)
-- Safety   : Non-breaking, idempotent, preserves all existing RESTRICT FKs.
--            All new foreign keys enforce ON UPDATE RESTRICT ON DELETE RESTRICT.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Role Lifecycle & JIT Elevation Columns on public.user_role
-- -----------------------------------------------------------------------------
ALTER TABLE public.user_role
    ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NULL,
    ADD COLUMN IF NOT EXISTS elevation_reason TEXT NULL,
    ADD COLUMN IF NOT EXISTS approved_by_user_account_id BIGINT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'fk_user_role_approved_by'
          AND conrelid = 'public.user_role'::regclass
    ) THEN
        ALTER TABLE public.user_role
            ADD CONSTRAINT fk_user_role_approved_by
            FOREIGN KEY (approved_by_user_account_id)
            REFERENCES public.user_account(id)
            ON UPDATE RESTRICT ON DELETE RESTRICT;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'ck_user_role_jit_expiry'
          AND conrelid = 'public.user_role'::regclass
    ) THEN
        ALTER TABLE public.user_role
            ADD CONSTRAINT ck_user_role_jit_expiry
            CHECK (elevation_reason IS NULL OR expires_at IS NOT NULL);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'ck_user_role_expires_after_valid_from'
          AND conrelid = 'public.user_role'::regclass
    ) THEN
        ALTER TABLE public.user_role
            ADD CONSTRAINT ck_user_role_expires_after_valid_from
            CHECK (expires_at IS NULL OR expires_at > valid_from);
    END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_user_role_jit_expiring
    ON public.user_role (expires_at)
    WHERE revoked_at IS NULL AND expires_at IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 2. Instant Session Revocation Epoch on public.user_account
-- -----------------------------------------------------------------------------
ALTER TABLE public.user_account
    ADD COLUMN IF NOT EXISTS session_epoch BIGINT NOT NULL DEFAULT 1;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'ck_user_account_session_epoch_positive'
          AND conrelid = 'public.user_account'::regclass
    ) THEN
        ALTER TABLE public.user_account
            ADD CONSTRAINT ck_user_account_session_epoch_positive
            CHECK (session_epoch >= 1);
    END IF;
END;
$$;

-- -----------------------------------------------------------------------------
-- 3. Audited Support Impersonation Session Table
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.support_impersonation_session (
    id                        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_user_account_id     BIGINT NOT NULL,
    effective_user_account_id BIGINT NOT NULL,
    account_id                BIGINT NULL,
    reason                    TEXT NOT NULL,
    mode                      VARCHAR(16) NOT NULL,
    started_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at                TIMESTAMPTZ NOT NULL,
    ended_at                  TIMESTAMPTZ NULL,

    CONSTRAINT fk_impersonation_actor
        FOREIGN KEY (actor_user_account_id)
        REFERENCES public.user_account(id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_impersonation_effective_user
        FOREIGN KEY (effective_user_account_id)
        REFERENCES public.user_account(id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
    CONSTRAINT fk_impersonation_account
        FOREIGN KEY (account_id)
        REFERENCES public.account(id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,

    CONSTRAINT ck_impersonation_mode
        CHECK (mode IN ('READ_ONLY', 'READ_WRITE')),
    CONSTRAINT ck_impersonation_reason_nonempty
        CHECK (length(btrim(reason)) >= 5),
    CONSTRAINT ck_impersonation_distinct_users
        CHECK (actor_user_account_id <> effective_user_account_id),
    CONSTRAINT ck_impersonation_window
        CHECK (expires_at > started_at AND expires_at <= started_at + interval '4 hours'),
    CONSTRAINT ck_impersonation_end_after_start
        CHECK (ended_at IS NULL OR ended_at >= started_at)
);

CREATE INDEX IF NOT EXISTS idx_impersonation_actor_started
    ON public.support_impersonation_session (actor_user_account_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_impersonation_effective_started
    ON public.support_impersonation_session (effective_user_account_id, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_impersonation_active_expiring
    ON public.support_impersonation_session (expires_at)
    WHERE ended_at IS NULL;

-- Fail-closed RLS on support_impersonation_session
ALTER TABLE public.support_impersonation_session ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.support_impersonation_session FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_impersonation_select ON public.support_impersonation_session;
CREATE POLICY p_impersonation_select
    ON public.support_impersonation_session
    FOR SELECT
    USING (
        upper(COALESCE(current_setting('app.current_role', true), '')) IN ('SYSTEM_ADMIN', 'ADMIN', 'SUPER_ADMIN', 'AUDITOR')
        OR actor_user_account_id = NULLIF(current_setting('app.current_user_id', true), '')::bigint
    );

-- -----------------------------------------------------------------------------
-- 4. Non-Breaking Extensions to Append-Only Revocation & Audit Tables
-- -----------------------------------------------------------------------------
ALTER TABLE public.access_revocation_event
    ADD COLUMN IF NOT EXISTS target_user_account_id BIGINT NULL;

ALTER TABLE public.access_revocation_event
    ALTER COLUMN account_id DROP NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'fk_revocation_target_user'
          AND conrelid = 'public.access_revocation_event'::regclass
    ) THEN
        ALTER TABLE public.access_revocation_event
            ADD CONSTRAINT fk_revocation_target_user
            FOREIGN KEY (target_user_account_id)
            REFERENCES public.user_account(id)
            ON UPDATE RESTRICT ON DELETE RESTRICT;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'ck_revocation_account_required'
          AND conrelid = 'public.access_revocation_event'::regclass
    ) THEN
        ALTER TABLE public.access_revocation_event
            ADD CONSTRAINT ck_revocation_account_required
            CHECK (account_id IS NOT NULL OR target_user_account_id IS NOT NULL);
    END IF;

    -- Replace target XOR check to include user-level revocation target
    ALTER TABLE public.access_revocation_event
        DROP CONSTRAINT IF EXISTS ck_revocation_target_xor;

    ALTER TABLE public.access_revocation_event
        ADD CONSTRAINT ck_revocation_target_xor
        CHECK (
            num_nonnulls(
                target_licence_id,
                target_seat_allocation_id,
                target_user_device_id,
                target_user_session_id,
                target_user_account_id
            ) = 1
        );
END;
$$;

ALTER TABLE public.audit_log
    ADD COLUMN IF NOT EXISTS effective_user_account_id BIGINT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'fk_audit_log_effective_user'
          AND conrelid = 'public.audit_log'::regclass
    ) THEN
        ALTER TABLE public.audit_log
            ADD CONSTRAINT fk_audit_log_effective_user
            FOREIGN KEY (effective_user_account_id)
            REFERENCES public.user_account(id)
            ON UPDATE RESTRICT ON DELETE RESTRICT;
    END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_audit_log_effective_user
    ON public.audit_log (effective_user_account_id, occurred_at DESC)
    WHERE effective_user_account_id IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 5. Controlled SECURITY DEFINER Functions (pinned search_path)
-- -----------------------------------------------------------------------------

-- 5a. Grant a Just-In-Time (JIT) elevated role (<= 24 hours, mandatory reason,
--     four-eyes approval, immutable audit log entry)
CREATE OR REPLACE FUNCTION public.fn_grant_jit_role(
    p_user_account_id             BIGINT,
    p_access_role_code            VARCHAR,
    p_elevation_reason            TEXT,
    p_expires_at                  TIMESTAMPTZ,
    p_approved_by_user_account_id BIGINT,
    p_account_id                  BIGINT DEFAULT NULL,
    p_organisation_id             BIGINT DEFAULT NULL
)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_role_id         BIGINT;
    v_role_code       VARCHAR(64);
    v_new_ur_id       BIGINT;
    v_action_id       BIGINT;
    v_outcome_id      BIGINT;
    v_entity_type_id  BIGINT;
    v_approver_ok     BOOLEAN;
BEGIN
    IF p_user_account_id IS NULL THEN
        RAISE EXCEPTION 'Target user_account_id is required.' USING ERRCODE = '22023';
    END IF;

    IF p_elevation_reason IS NULL OR length(btrim(p_elevation_reason)) < 5 THEN
        RAISE EXCEPTION 'JIT elevation requires a non-empty elevation_reason (minimum 5 characters).'
            USING ERRCODE = '22023';
    END IF;

    IF p_expires_at IS NULL OR p_expires_at <= now() THEN
        RAISE EXCEPTION 'JIT elevation expires_at must be in the future.'
            USING ERRCODE = '22023';
    END IF;

    IF p_expires_at > now() + interval '24 hours' THEN
        RAISE EXCEPTION 'JIT elevation expires_at cannot exceed 24 hours from now.'
            USING ERRCODE = '22023';
    END IF;

    IF p_approved_by_user_account_id IS NULL THEN
        RAISE EXCEPTION 'approved_by_user_account_id is required for JIT elevation.'
            USING ERRCODE = '22023';
    END IF;

    IF p_approved_by_user_account_id = p_user_account_id THEN
        RAISE EXCEPTION 'Self-approval of JIT role elevation is not permitted.'
            USING ERRCODE = '42501';
    END IF;

    -- Confirm approver holds an active, non-expired privileged role
    SELECT EXISTS (
        SELECT 1
        FROM public.user_role ur
        JOIN public.access_role ar ON ar.id = ur.access_role_id
        WHERE ur.user_account_id = p_approved_by_user_account_id
          AND ur.revoked_at IS NULL
          AND (ur.expires_at IS NULL OR ur.expires_at > now())
          AND (ur.valid_to IS NULL OR ur.valid_to > now())
          AND upper(ar.code) IN ('SYSTEM_ADMIN', 'SUPER_ADMIN', 'ADMIN', 'ACCOUNT_ADMIN')
    ) INTO v_approver_ok;

    IF NOT v_approver_ok THEN
        RAISE EXCEPTION 'Approver user % is not authorized to approve JIT role elevations.', p_approved_by_user_account_id
            USING ERRCODE = '42501';
    END IF;

    SELECT id, code INTO v_role_id, v_role_code
    FROM public.access_role
    WHERE upper(code) = upper(p_access_role_code) AND is_active = TRUE
    LIMIT 1;

    IF v_role_id IS NULL THEN
        RAISE EXCEPTION 'Unknown or inactive access_role code: %', p_access_role_code
            USING ERRCODE = '22023';
    END IF;

    INSERT INTO public.user_role (
        user_account_id,
        access_role_id,
        account_id,
        organisation_id,
        assigned_by_user_account_id,
        approved_by_user_account_id,
        elevation_reason,
        valid_from,
        valid_to,
        expires_at,
        created_by,
        updated_by
    ) VALUES (
        p_user_account_id,
        v_role_id,
        p_account_id,
        p_organisation_id,
        p_approved_by_user_account_id,
        p_approved_by_user_account_id,
        btrim(p_elevation_reason),
        now(),
        p_expires_at,
        p_expires_at,
        p_approved_by_user_account_id,
        p_approved_by_user_account_id
    )
    RETURNING id INTO v_new_ur_id;

    SELECT id INTO v_action_id FROM public.audit_action WHERE code = 'CREATE' AND is_active = TRUE LIMIT 1;
    SELECT id INTO v_outcome_id FROM public.audit_outcome WHERE code = 'SUCCESS' AND is_active = TRUE LIMIT 1;
    SELECT id INTO v_entity_type_id FROM public.audit_entity_type WHERE code = 'USER' LIMIT 1;

    INSERT INTO public.audit_log (
        actor_user_account_id,
        effective_user_account_id,
        access_role_id,
        audit_action_id,
        audit_outcome_id,
        audit_entity_type_id,
        entity_id,
        after_data,
        created_by
    ) VALUES (
        p_approved_by_user_account_id,
        p_user_account_id,
        v_role_id,
        v_action_id,
        v_outcome_id,
        v_entity_type_id,
        p_user_account_id,
        jsonb_build_object(
            'event', 'JIT_ROLE_GRANTED',
            'user_role_id', v_new_ur_id,
            'role_code', v_role_code,
            'account_id', p_account_id,
            'organisation_id', p_organisation_id,
            'elevation_reason', btrim(p_elevation_reason),
            'expires_at', p_expires_at,
            'approved_by_user_account_id', p_approved_by_user_account_id
        ),
        p_approved_by_user_account_id
    );

    RETURN v_new_ur_id;
END;
$$;

-- 5b. Instant user access revocation: increments user_account.session_epoch,
--     optionally revokes active roles, closes any active impersonation sessions,
--     and appends immutable records to access_revocation_event & audit_log.
CREATE OR REPLACE FUNCTION public.fn_revoke_user_access(
    p_target_user_account_id   BIGINT,
    p_revocation_reason_code   VARCHAR DEFAULT 'SECURITY',
    p_note                     TEXT DEFAULT NULL,
    p_revoked_by_user_account_id BIGINT DEFAULT NULL,
    p_account_id               BIGINT DEFAULT NULL,
    p_revoke_active_roles      BOOLEAN DEFAULT FALSE
)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_new_epoch       BIGINT;
    v_reason_id       BIGINT;
    v_account_id      BIGINT;
    v_rev_event_id    BIGINT;
    v_action_id       BIGINT;
    v_outcome_id      BIGINT;
    v_entity_type_id  BIGINT;
    v_revoked_roles   INTEGER := 0;
    v_closed_imps     INTEGER := 0;
    v_actor_id        BIGINT := COALESCE(p_revoked_by_user_account_id, 1);
    v_is_system       BOOLEAN := (p_revoked_by_user_account_id IS NULL);
BEGIN
    IF p_target_user_account_id IS NULL THEN
        RAISE EXCEPTION 'target_user_account_id is required.' USING ERRCODE = '22023';
    END IF;

    SELECT id INTO v_reason_id
    FROM public.revocation_reason
    WHERE upper(code) = upper(p_revocation_reason_code)
    LIMIT 1;

    IF v_reason_id IS NULL THEN
        RAISE EXCEPTION 'Invalid revocation_reason code: %', p_revocation_reason_code
            USING ERRCODE = '22023';
    END IF;

    -- Lock row and bump session_epoch to invalidate all active sessions immediately
    UPDATE public.user_account
    SET session_epoch = session_epoch + 1,
        updated_at    = now(),
        updated_by    = v_actor_id
    WHERE id = p_target_user_account_id
      AND deleted_at IS NULL
    RETURNING session_epoch INTO v_new_epoch;

    IF v_new_epoch IS NULL THEN
        RAISE EXCEPTION 'User account % not found or deleted.', p_target_user_account_id
            USING ERRCODE = 'P0002';
    END IF;

    -- Optionally revoke all active user_role rows
    IF p_revoke_active_roles THEN
        UPDATE public.user_role
        SET revoked_at = now(),
            updated_at = now(),
            updated_by = v_actor_id
        WHERE user_account_id = p_target_user_account_id
          AND revoked_at IS NULL;
        GET DIAGNOSTICS v_revoked_roles = ROW_COUNT;
    END IF;

    -- Close any open support impersonation sessions involving this user
    UPDATE public.support_impersonation_session
    SET ended_at = now()
    WHERE ended_at IS NULL
      AND (actor_user_account_id = p_target_user_account_id
           OR effective_user_account_id = p_target_user_account_id);
    GET DIAGNOSTICS v_closed_imps = ROW_COUNT;

    -- Resolve best-effort tenant account_id (may be NULL for unscoped global/candidate users)
    v_account_id := p_account_id;
    IF v_account_id IS NULL THEN
        SELECT COALESCE(ur.account_id, o.account_id)
        INTO v_account_id
        FROM public.user_role ur
        LEFT JOIN public.organisation o ON o.id = ur.organisation_id
        WHERE ur.user_account_id = p_target_user_account_id
          AND (ur.account_id IS NOT NULL OR ur.organisation_id IS NOT NULL)
        ORDER BY ur.revoked_at IS NULL DESC, ur.id DESC
        LIMIT 1;
    END IF;

    INSERT INTO public.access_revocation_event (
        account_id,
        revocation_reason_id,
        revoked_by_user_account_id,
        is_system_initiated,
        target_user_account_id,
        note,
        revoked_at
    ) VALUES (
        v_account_id,
        v_reason_id,
        p_revoked_by_user_account_id,
        v_is_system,
        p_target_user_account_id,
        left(COALESCE(p_note, 'Instant session revocation via session_epoch increment'), 500),
        now()
    )
    RETURNING id INTO v_rev_event_id;

    SELECT id INTO v_action_id FROM public.audit_action WHERE code = 'REVOKE' AND is_active = TRUE LIMIT 1;
    SELECT id INTO v_outcome_id FROM public.audit_outcome WHERE code = 'SUCCESS' AND is_active = TRUE LIMIT 1;
    SELECT id INTO v_entity_type_id FROM public.audit_entity_type WHERE code = 'USER' LIMIT 1;

    INSERT INTO public.audit_log (
        actor_user_account_id,
        effective_user_account_id,
        audit_action_id,
        audit_outcome_id,
        audit_entity_type_id,
        entity_id,
        after_data,
        created_by
    ) VALUES (
        p_revoked_by_user_account_id,
        p_target_user_account_id,
        v_action_id,
        v_outcome_id,
        v_entity_type_id,
        p_target_user_account_id,
        jsonb_build_object(
            'event', 'USER_ACCESS_REVOKED',
            'new_session_epoch', v_new_epoch,
            'revocation_event_id', v_rev_event_id,
            'revocation_reason_code', upper(p_revocation_reason_code),
            'revoke_active_roles', p_revoke_active_roles,
            'revoked_roles_count', v_revoked_roles,
            'closed_impersonation_sessions', v_closed_imps,
            'note', p_note
        ),
        v_actor_id
    );

    RETURN v_new_epoch;
END;
$$;

-- 5c. Start Audited Support Impersonation (ADMIN / SYSTEM_ADMIN / SUPER_ADMIN only)
CREATE OR REPLACE FUNCTION public.fn_start_impersonation(
    p_actor_user_account_id     BIGINT,
    p_effective_user_account_id BIGINT,
    p_reason                    TEXT,
    p_mode                      VARCHAR DEFAULT 'READ_ONLY',
    p_account_id                BIGINT DEFAULT NULL,
    p_duration                  INTERVAL DEFAULT interval '1 hour'
)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_actor_ok        BOOLEAN;
    v_target_is_admin BOOLEAN;
    v_session_id      BIGINT;
    v_expires_at      TIMESTAMPTZ;
    v_action_id       BIGINT;
    v_outcome_id      BIGINT;
    v_entity_type_id  BIGINT;
BEGIN
    IF p_actor_user_account_id IS NULL OR p_effective_user_account_id IS NULL THEN
        RAISE EXCEPTION 'Both actor_user_account_id and effective_user_account_id are required.'
            USING ERRCODE = '22023';
    END IF;

    IF p_actor_user_account_id = p_effective_user_account_id THEN
        RAISE EXCEPTION 'Self-impersonation is not permitted.'
            USING ERRCODE = '22023';
    END IF;

    IF p_reason IS NULL OR length(btrim(p_reason)) < 5 THEN
        RAISE EXCEPTION 'Impersonation requires a reason of at least 5 characters.'
            USING ERRCODE = '22023';
    END IF;

    IF upper(p_mode) NOT IN ('READ_ONLY', 'READ_WRITE') THEN
        RAISE EXCEPTION 'Invalid impersonation mode: %. Allowed: READ_ONLY, READ_WRITE.', p_mode
            USING ERRCODE = '22023';
    END IF;

    IF p_duration IS NULL OR p_duration <= interval '0 seconds' OR p_duration > interval '4 hours' THEN
        RAISE EXCEPTION 'Impersonation duration must be > 0 and <= 4 hours.'
            USING ERRCODE = '22023';
    END IF;

    -- Restrict strictly to active ADMIN / SYSTEM_ADMIN / SUPER_ADMIN
    SELECT EXISTS (
        SELECT 1
        FROM public.user_role ur
        JOIN public.access_role ar ON ar.id = ur.access_role_id
        WHERE ur.user_account_id = p_actor_user_account_id
          AND ur.revoked_at IS NULL
          AND (ur.expires_at IS NULL OR ur.expires_at > now())
          AND (ur.valid_to IS NULL OR ur.valid_to > now())
          AND upper(ar.code) IN ('ADMIN', 'SYSTEM_ADMIN', 'SUPER_ADMIN')
    ) INTO v_actor_ok;

    IF NOT v_actor_ok THEN
        RAISE EXCEPTION 'Only active ADMIN or SUPER_ADMIN/SYSTEM_ADMIN users may start support impersonation.'
            USING ERRCODE = '42501';
    END IF;

    -- Block impersonating top-level system administrators
    SELECT EXISTS (
        SELECT 1
        FROM public.user_role ur
        JOIN public.access_role ar ON ar.id = ur.access_role_id
        WHERE ur.user_account_id = p_effective_user_account_id
          AND ur.revoked_at IS NULL
          AND (ur.expires_at IS NULL OR ur.expires_at > now())
          AND upper(ar.code) IN ('SYSTEM_ADMIN', 'SUPER_ADMIN')
    ) INTO v_target_is_admin;

    IF v_target_is_admin THEN
        RAISE EXCEPTION 'Impersonation of SYSTEM_ADMIN / SUPER_ADMIN accounts is forbidden.'
            USING ERRCODE = '42501';
    END IF;

    v_expires_at := now() + p_duration;

    INSERT INTO public.support_impersonation_session (
        actor_user_account_id,
        effective_user_account_id,
        account_id,
        reason,
        mode,
        started_at,
        expires_at
    ) VALUES (
        p_actor_user_account_id,
        p_effective_user_account_id,
        p_account_id,
        btrim(p_reason),
        upper(p_mode),
        now(),
        v_expires_at
    )
    RETURNING id INTO v_session_id;

    SELECT id INTO v_action_id FROM public.audit_action WHERE code = 'LOGIN' AND is_active = TRUE LIMIT 1;
    SELECT id INTO v_outcome_id FROM public.audit_outcome WHERE code = 'SUCCESS' AND is_active = TRUE LIMIT 1;
    SELECT id INTO v_entity_type_id FROM public.audit_entity_type WHERE code = 'USER' LIMIT 1;

    INSERT INTO public.audit_log (
        actor_user_account_id,
        effective_user_account_id,
        audit_action_id,
        audit_outcome_id,
        audit_entity_type_id,
        entity_id,
        after_data,
        created_by
    ) VALUES (
        p_actor_user_account_id,
        p_effective_user_account_id,
        v_action_id,
        v_outcome_id,
        v_entity_type_id,
        p_effective_user_account_id,
        jsonb_build_object(
            'event', 'IMPERSONATION_STARTED',
            'impersonation_session_id', v_session_id,
            'actor_user_id', p_actor_user_account_id,
            'effective_user_id', p_effective_user_account_id,
            'account_id', p_account_id,
            'mode', upper(p_mode),
            'reason', btrim(p_reason),
            'expires_at', v_expires_at
        ),
        p_actor_user_account_id
    );

    RETURN v_session_id;
END;
$$;

-- 5d. End Audited Support Impersonation (records both actor_user_id and effective_user_id)
CREATE OR REPLACE FUNCTION public.fn_end_impersonation(
    p_session_id            BIGINT,
    p_actor_user_account_id BIGINT,
    p_end_reason            TEXT DEFAULT 'Session ended by operator'
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_sess           RECORD;
    v_actor_ok       BOOLEAN;
    v_action_id      BIGINT;
    v_outcome_id     BIGINT;
    v_entity_type_id BIGINT;
    v_ended_at       TIMESTAMPTZ := now();
BEGIN
    SELECT * INTO v_sess
    FROM public.support_impersonation_session
    WHERE id = p_session_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Impersonation session % not found.', p_session_id
            USING ERRCODE = 'P0002';
    END IF;

    -- Allowed: original actor OR any active ADMIN / SYSTEM_ADMIN / SUPER_ADMIN
    SELECT (
        p_actor_user_account_id = v_sess.actor_user_account_id
        OR EXISTS (
            SELECT 1
            FROM public.user_role ur
            JOIN public.access_role ar ON ar.id = ur.access_role_id
            WHERE ur.user_account_id = p_actor_user_account_id
              AND ur.revoked_at IS NULL
              AND (ur.expires_at IS NULL OR ur.expires_at > now())
              AND (ur.valid_to IS NULL OR ur.valid_to > now())
              AND upper(ar.code) IN ('ADMIN', 'SYSTEM_ADMIN', 'SUPER_ADMIN')
        )
    ) INTO v_actor_ok;

    IF NOT v_actor_ok THEN
        RAISE EXCEPTION 'User % is not authorized to end impersonation session %.', p_actor_user_account_id, p_session_id
            USING ERRCODE = '42501';
    END IF;

    IF v_sess.ended_at IS NOT NULL THEN
        RETURN FALSE;
    END IF;

    UPDATE public.support_impersonation_session
    SET ended_at = v_ended_at
    WHERE id = p_session_id;

    SELECT id INTO v_action_id FROM public.audit_action WHERE code = 'REVOKE' AND is_active = TRUE LIMIT 1;
    SELECT id INTO v_outcome_id FROM public.audit_outcome WHERE code = 'SUCCESS' AND is_active = TRUE LIMIT 1;
    SELECT id INTO v_entity_type_id FROM public.audit_entity_type WHERE code = 'USER' LIMIT 1;

    INSERT INTO public.audit_log (
        actor_user_account_id,
        effective_user_account_id,
        audit_action_id,
        audit_outcome_id,
        audit_entity_type_id,
        entity_id,
        after_data,
        created_by
    ) VALUES (
        p_actor_user_account_id,
        v_sess.effective_user_account_id,
        v_action_id,
        v_outcome_id,
        v_entity_type_id,
        v_sess.effective_user_account_id,
        jsonb_build_object(
            'event', 'IMPERSONATION_ENDED',
            'impersonation_session_id', p_session_id,
            'actor_user_id', p_actor_user_account_id,
            'original_actor_user_id', v_sess.actor_user_account_id,
            'effective_user_id', v_sess.effective_user_account_id,
            'mode', v_sess.mode,
            'end_reason', COALESCE(NULLIF(btrim(p_end_reason), ''), 'Session ended by operator'),
            'ended_at', v_ended_at
        ),
        p_actor_user_account_id
    );

    RETURN TRUE;
END;
$$;

-- 5e. Scheduled Cleanup: Revoke Expired JIT Roles & Log Each Expiration
CREATE OR REPLACE FUNCTION public.fn_expire_jit_roles()
RETURNS TABLE (
    revoked_user_role_id BIGINT,
    user_account_id      BIGINT,
    role_code            VARCHAR,
    expired_at           TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_rec            RECORD;
    v_action_id      BIGINT;
    v_outcome_id     BIGINT;
    v_entity_type_id BIGINT;
    v_now            TIMESTAMPTZ := now();
BEGIN
    SELECT id INTO v_action_id FROM public.audit_action WHERE code = 'REVOKE' AND is_active = TRUE LIMIT 1;
    SELECT id INTO v_outcome_id FROM public.audit_outcome WHERE code = 'SUCCESS' AND is_active = TRUE LIMIT 1;
    SELECT id INTO v_entity_type_id FROM public.audit_entity_type WHERE code = 'USER' LIMIT 1;

    FOR v_rec IN
        SELECT ur.id AS ur_id,
               ur.user_account_id AS uid,
               ur.access_role_id AS rid,
               ar.code AS rcode,
               ur.expires_at AS exp_at,
               ur.elevation_reason AS ereason,
               ur.approved_by_user_account_id AS approver_id
        FROM public.user_role ur
        JOIN public.access_role ar ON ar.id = ur.access_role_id
        WHERE ur.revoked_at IS NULL
          AND ur.expires_at IS NOT NULL
          AND ur.expires_at <= v_now
        FOR UPDATE OF ur SKIP LOCKED
    LOOP
        UPDATE public.user_role
        SET revoked_at = v_now,
            updated_at = v_now,
            updated_by = 1
        WHERE id = v_rec.ur_id;

        INSERT INTO public.audit_log (
            actor_user_account_id,
            effective_user_account_id,
            access_role_id,
            audit_action_id,
            audit_outcome_id,
            audit_entity_type_id,
            entity_id,
            after_data,
            created_by
        ) VALUES (
            NULL,
            v_rec.uid,
            v_rec.rid,
            v_action_id,
            v_outcome_id,
            v_entity_type_id,
            v_rec.uid,
            jsonb_build_object(
                'event', 'JIT_ROLE_EXPIRED',
                'user_role_id', v_rec.ur_id,
                'role_code', v_rec.rcode,
                'expires_at', v_rec.exp_at,
                'revoked_at', v_now,
                'elevation_reason', v_rec.ereason,
                'approved_by_user_account_id', v_rec.approver_id
            ),
            1
        );

        revoked_user_role_id := v_rec.ur_id;
        user_account_id      := v_rec.uid;
        role_code            := v_rec.rcode;
        expired_at           := v_rec.exp_at;
        RETURN NEXT;
    END LOOP;
END;
$$;

-- -----------------------------------------------------------------------------
-- 6. Least-Privilege Grants & Public Execution Lockdown
-- -----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.fn_grant_jit_role(BIGINT, VARCHAR, TEXT, TIMESTAMPTZ, BIGINT, BIGINT, BIGINT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fn_revoke_user_access(BIGINT, VARCHAR, TEXT, BIGINT, BIGINT, BOOLEAN) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fn_start_impersonation(BIGINT, BIGINT, TEXT, VARCHAR, BIGINT, INTERVAL) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fn_end_impersonation(BIGINT, BIGINT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.fn_expire_jit_roles() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.fn_grant_jit_role(BIGINT, VARCHAR, TEXT, TIMESTAMPTZ, BIGINT, BIGINT, BIGINT) TO talentra_app, talentra_admin;
GRANT EXECUTE ON FUNCTION public.fn_revoke_user_access(BIGINT, VARCHAR, TEXT, BIGINT, BIGINT, BOOLEAN) TO talentra_app, talentra_admin;
GRANT EXECUTE ON FUNCTION public.fn_start_impersonation(BIGINT, BIGINT, TEXT, VARCHAR, BIGINT, INTERVAL) TO talentra_app, talentra_admin;
GRANT EXECUTE ON FUNCTION public.fn_end_impersonation(BIGINT, BIGINT, TEXT) TO talentra_app, talentra_admin;
GRANT EXECUTE ON FUNCTION public.fn_expire_jit_roles() TO talentra_admin;

REVOKE INSERT, UPDATE, DELETE ON public.support_impersonation_session FROM talentra_app;
GRANT SELECT ON public.support_impersonation_session TO talentra_app, talentra_admin, talentra_auditor;

COMMIT;

-- -----------------------------------------------------------------------------
-- Scheduled Cleanup Reference (run every 5 minutes via pg_cron or external job)
-- -----------------------------------------------------------------------------
-- SELECT cron.schedule(
--     'talentra_expire_jit_roles',
--     '*/5 * * * *',
--     $$SELECT * FROM public.fn_expire_jit_roles();$$
-- );
--
-- Standalone SQL query if running outside pg_cron:
-- SELECT * FROM public.fn_expire_jit_roles();
