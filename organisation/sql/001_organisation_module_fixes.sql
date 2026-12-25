-- Talentra Organisation & Account Module — PostgreSQL 18 Idempotent Fixes
-- Apply once against a restored Talentra database before using Account Admin billing,
-- wallet top-ups, licence seat allocation, or child-organisation hierarchy links.
--
-- Usage:
--   psql -v ON_ERROR_STOP=1 -U postgres -h localhost -p <port> -d Talentra -f organisation/sql/001_organisation_module_fixes.sql

BEGIN;

-- 1. Table & sequence grants for talentra_admin (RLS policies pol_*_admin already permit ALL)
GRANT SELECT, INSERT, UPDATE ON TABLE
  public.subscription_period,
  public.payment_order,
  public.invoice,
  public.wallet,
  public.sourcing_request,
  public.consultant_request
TO talentra_admin;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO talentra_admin;

-- 2. fn_write_audit_log: normalize app.current_role and match/map audit lookup codes
--    case-insensitively while preserving fine-grained names in audit_log.metadata.
CREATE OR REPLACE FUNCTION public.fn_write_audit_log(
    p_audit_action_code character varying,
    p_audit_outcome_code character varying,
    p_entity_type_code character varying DEFAULT NULL::character varying,
    p_entity_id bigint DEFAULT NULL::bigint,
    p_scope_type_code character varying DEFAULT NULL::character varying,
    p_scope_id bigint DEFAULT NULL::bigint,
    p_before_data jsonb DEFAULT NULL::jsonb,
    p_after_data jsonb DEFAULT NULL::jsonb,
    p_metadata jsonb DEFAULT NULL::jsonb,
    p_correlation_id uuid DEFAULT NULL::uuid
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_actor_id       BIGINT;
    v_created_by     BIGINT;
    v_role_raw       TEXT;
    v_role_code      TEXT;
    v_role_id        BIGINT;
    v_action_raw     TEXT;
    v_action_code    TEXT;
    v_action_id      BIGINT;
    v_outcome_id     BIGINT;
    v_entity_raw     TEXT;
    v_entity_code    TEXT;
    v_entity_type_id BIGINT;
    v_scope_type_id  BIGINT;
    v_extra_meta     JSONB := '{}'::jsonb;
    v_metadata       JSONB;
    v_new_id         BIGINT;
BEGIN
    v_actor_id := NULLIF(current_setting('app.current_user_id', true), '')::BIGINT;
    v_created_by := COALESCE(v_actor_id, 1);

    v_role_raw := lower(btrim(COALESCE(NULLIF(current_setting('app.current_role', true), ''), '')));
    v_role_code := CASE
        WHEN v_role_raw = '' THEN NULL
        WHEN v_role_raw = 'super_admin' THEN 'SYSTEM_ADMIN'
        WHEN v_role_raw IN ('employer', 'placement_officer') THEN 'HIRING_MANAGER'
        ELSE upper(v_role_raw)
    END;

    IF v_role_code IS NOT NULL THEN
        SELECT id INTO v_role_id
        FROM public.access_role
        WHERE code = v_role_code;
    END IF;

    v_action_raw := lower(btrim(COALESCE(p_audit_action_code, '')));
    SELECT id INTO v_action_id
    FROM public.audit_action
    WHERE lower(code) = v_action_raw AND is_active = TRUE;

    IF v_action_id IS NULL THEN
        v_action_code := CASE
            WHEN v_action_raw = '' THEN NULL
            WHEN v_action_raw LIKE '%delete%' THEN 'DELETE'
            WHEN v_action_raw LIKE '%revoke%' OR v_action_raw LIKE '%end%' THEN 'REVOKE'
            WHEN v_action_raw LIKE '%login%' OR v_action_raw LIKE '%session%' OR v_action_raw LIKE '%device%' THEN 'LOGIN'
            WHEN v_action_raw LIKE '%create%' OR v_action_raw LIKE '%allocat%' OR v_action_raw LIKE '%assign%' OR v_action_raw LIKE '%post%' THEN 'CREATE'
            ELSE 'UPDATE'
        END;

        IF v_action_code IS NOT NULL THEN
            SELECT id INTO v_action_id
            FROM public.audit_action
            WHERE code = v_action_code AND is_active = TRUE;
        END IF;

        IF v_action_id IS NOT NULL THEN
            v_extra_meta := v_extra_meta || jsonb_build_object('action_detail', p_audit_action_code);
        ELSE
            RAISE EXCEPTION 'Invalid audit_action code: %', p_audit_action_code USING ERRCODE = '22023';
        END IF;
    END IF;

    SELECT id INTO v_outcome_id
    FROM public.audit_outcome
    WHERE lower(code) = lower(btrim(COALESCE(p_audit_outcome_code, ''))) AND is_active = TRUE;

    IF v_outcome_id IS NULL THEN
        RAISE EXCEPTION 'Invalid audit_outcome code: %', p_audit_outcome_code USING ERRCODE = '22023';
    END IF;

    IF p_entity_type_code IS NOT NULL THEN
        v_entity_raw := lower(btrim(p_entity_type_code));
        SELECT id INTO v_entity_type_id
        FROM public.audit_entity_type
        WHERE lower(code) = v_entity_raw;

        IF v_entity_type_id IS NULL THEN
            v_entity_code := CASE
                WHEN v_entity_raw LIKE '%payment%' OR v_entity_raw LIKE '%wallet%' OR v_entity_raw LIKE '%refund%' OR v_entity_raw LIKE '%invoice%' OR v_entity_raw LIKE '%licence%' THEN 'PAYMENT'
                WHEN v_entity_raw LIKE '%application%' OR v_entity_raw LIKE '%gig%' THEN 'APPLICATION'
                WHEN v_entity_raw LIKE '%job%' OR v_entity_raw LIKE '%consultant%' OR v_entity_raw LIKE '%sourcing%' THEN 'JOB'
                WHEN v_entity_raw LIKE '%user%' OR v_entity_raw LIKE '%session%' OR v_entity_raw LIKE '%access%' THEN 'USER'
                ELSE 'ORGANISATION'
            END;

            SELECT id INTO v_entity_type_id
            FROM public.audit_entity_type
            WHERE code = v_entity_code;

            IF v_entity_type_id IS NOT NULL THEN
                v_extra_meta := v_extra_meta || jsonb_build_object('entity_type_detail', p_entity_type_code);
            ELSE
                RAISE EXCEPTION 'Invalid audit_entity_type code: %', p_entity_type_code USING ERRCODE = '22023';
            END IF;
        END IF;
    END IF;

    IF p_scope_type_code IS NOT NULL THEN
        SELECT id INTO v_scope_type_id
        FROM public.scope_type
        WHERE lower(code) = lower(btrim(p_scope_type_code));

        IF v_scope_type_id IS NULL THEN
            RAISE EXCEPTION 'Invalid scope_type code: %', p_scope_type_code USING ERRCODE = '22023';
        END IF;
    END IF;

    IF p_metadata IS NULL AND v_extra_meta = '{}'::jsonb THEN
        v_metadata := NULL;
    ELSE
        v_metadata := COALESCE(p_metadata, '{}'::jsonb) || v_extra_meta;
    END IF;

    INSERT INTO public.audit_log (
        actor_user_account_id, access_role_id, audit_action_id, audit_outcome_id,
        audit_entity_type_id, entity_id, scope_type_id, scope_id,
        correlation_id, before_data, after_data, metadata, created_by
    ) VALUES (
        v_actor_id, v_role_id, v_action_id, v_outcome_id,
        v_entity_type_id, p_entity_id, v_scope_type_id, p_scope_id,
        p_correlation_id, p_before_data, p_after_data, v_metadata, v_created_by
    ) RETURNING id INTO v_new_id;

    RETURN v_new_id;
END;
$function$;

-- 3. fn_settle_payment_order_topup: support canonical SETTLED status code
CREATE OR REPLACE FUNCTION public.fn_settle_payment_order_topup(
    p_payment_order_id bigint,
    p_provider_payment_reference character varying,
    p_credits_to_grant numeric,
    p_ledger_idempotency_key uuid
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_actor_id          BIGINT;
    v_account_id        BIGINT;
    v_wallet_id         BIGINT;
    v_purpose           VARCHAR(40);
    v_cur_status        VARCHAR(50);
    v_succeeded_id      BIGINT;
    v_ledger_id         BIGINT;
BEGIN
    v_actor_id := COALESCE(NULLIF(current_setting('app.current_user_id', true), '')::BIGINT, 1);

    SELECT po.account_id, po.wallet_id, po.payment_purpose_code, pos.code
      INTO v_account_id, v_wallet_id, v_purpose, v_cur_status
      FROM payment_order po
      JOIN payment_order_status pos ON pos.id = po.payment_status_id
     WHERE po.id = p_payment_order_id
       FOR UPDATE OF po;

    IF v_account_id IS NULL THEN
        RAISE EXCEPTION 'Payment order % not found', p_payment_order_id USING ERRCODE = 'P0002';
    END IF;

    IF v_purpose <> 'WALLET_TOPUP' OR v_wallet_id IS NULL THEN
        RAISE EXCEPTION 'Payment order % is not a WALLET_TOPUP order', p_payment_order_id
            USING ERRCODE = 'P0001';
    END IF;

    -- Already settled -> return existing ledger entry idempotently (no double credit)
    IF v_cur_status IN ('SETTLED', 'SUCCEEDED') THEN
        SELECT id INTO v_ledger_id FROM wallet_ledger_entry WHERE payment_order_id = p_payment_order_id;
        RETURN v_ledger_id;
    END IF;

    IF v_cur_status IN ('FAILED', 'CANCELLED') THEN
        RAISE EXCEPTION 'Cannot settle % payment order %', v_cur_status, p_payment_order_id
            USING ERRCODE = 'P0001';
    END IF;

    SELECT id INTO v_succeeded_id
      FROM payment_order_status
     WHERE code IN ('SETTLED', 'SUCCEEDED')
     ORDER BY (code = 'SETTLED') DESC
     LIMIT 1;

    UPDATE payment_order
       SET payment_status_id          = v_succeeded_id,
           provider_payment_reference = COALESCE(provider_payment_reference, p_provider_payment_reference),
           settled_at                 = now(),
           updated_by                 = v_actor_id
     WHERE id = p_payment_order_id;

    v_ledger_id := fn_post_wallet_ledger_entry(
        v_wallet_id,
        'TOPUP',
        'CREDIT',
        p_credits_to_grant,
        p_ledger_idempotency_key,
        p_payment_order_id,
        NULL, NULL, NULL, NULL,
        'Wallet top-up from settled payment order ' || p_payment_order_id
    );

    RETURN v_ledger_id;
END;
$function$;

-- 4. fn_allocate_licence_seat: support canonical ALLOCATED status code
CREATE OR REPLACE FUNCTION public.fn_allocate_licence_seat(
    p_licence_id bigint,
    p_user_account_id bigint,
    p_allocated_from timestamp with time zone DEFAULT now(),
    p_allocated_to timestamp with time zone DEFAULT NULL::timestamp with time zone
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
    v_actor_id     BIGINT := COALESCE(NULLIF(current_setting('app.current_user_id', true), '')::BIGINT, 1);
    v_lic          RECORD;
    v_in_account   BOOLEAN;
    v_active_seats INTEGER;
    v_status_act   BIGINT := (
        SELECT id
          FROM public.seat_allocation_status
         WHERE upper(code) IN ('ALLOCATED', 'ACTIVE')
         ORDER BY (upper(code) = 'ALLOCATED') DESC
         LIMIT 1
    );
    v_alloc_id     BIGINT;
BEGIN
    -- 1. Lock parent licence row to serialize concurrent seat allocations
    SELECT l.*, upper(ls.code) AS status_code
      INTO v_lic
    FROM public.licence l
    JOIN public.licence_status ls ON ls.id = l.licence_status_id
    WHERE l.id = p_licence_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Licence % not found.', p_licence_id USING ERRCODE = 'P0002';
    END IF;

    IF v_lic.status_code <> 'ACTIVE'
       OR v_lic.valid_from > p_allocated_from
       OR (v_lic.valid_to IS NOT NULL AND v_lic.valid_to <= p_allocated_from) THEN
        RAISE EXCEPTION 'Licence % is not active or valid for allocation.', p_licence_id USING ERRCODE = '23514';
    END IF;

    -- 2. Verify user belongs to the licence-owning account (via account-scoped user_role OR org-scoped user_role / organisation_recruiter)
    SELECT EXISTS (
        SELECT 1 FROM public.user_role ur
        WHERE ur.user_account_id = p_user_account_id
          AND ur.revoked_at IS NULL
          AND (ur.valid_to IS NULL OR ur.valid_to > now())
          AND (
              ur.account_id = v_lic.account_id
              OR ur.organisation_id IN (SELECT id FROM public.organisation WHERE account_id = v_lic.account_id AND deleted_at IS NULL)
          )
        UNION ALL
        SELECT 1 FROM public.organisation_recruiter orec
        JOIN public.organisation o ON o.id = orec.organisation_id AND o.account_id = v_lic.account_id AND o.deleted_at IS NULL
        WHERE orec.recruiter_user_account_id = p_user_account_id
          AND orec.revoked_at IS NULL
          AND (orec.valid_to IS NULL OR orec.valid_to > now())
    ) INTO v_in_account;

    IF NOT v_in_account THEN
        RAISE EXCEPTION 'User % does not belong to account % owning licence %.',
            p_user_account_id, v_lic.account_id, p_licence_id USING ERRCODE = '42501';
    END IF;

    -- 3. Count active seat allocations under licence row lock
    SELECT COUNT(*) INTO v_active_seats
    FROM public.licence_seat_allocation
    WHERE licence_id = p_licence_id
      AND released_at IS NULL
      AND revoked_at IS NULL
      AND (allocated_to IS NULL OR allocated_to > now());

    IF v_active_seats >= v_lic.max_seats THEN
        RAISE EXCEPTION 'Licence % seat capacity reached (%/%).', p_licence_id, v_active_seats, v_lic.max_seats
            USING ERRCODE = '23514';
    END IF;

    INSERT INTO public.licence_seat_allocation (
        licence_id, user_account_id, seat_allocation_status_id,
        allocated_from, allocated_to, created_by, updated_by
    ) VALUES (
        p_licence_id, p_user_account_id, v_status_act,
        p_allocated_from, p_allocated_to, v_actor_id, v_actor_id
    ) RETURNING id INTO v_alloc_id;

    PERFORM public.fn_write_audit_log(
        'licence.seat_allocated', 'success', 'licence_seat_allocation', v_alloc_id,
        'account', v_lic.account_id, NULL,
        jsonb_build_object('licence_id', p_licence_id, 'user_account_id', p_user_account_id)
    );

    RETURN v_alloc_id;
END;
$function$;

COMMIT;
