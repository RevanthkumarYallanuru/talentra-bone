-- =============================================================================
-- Migration: 001_rls_pooling_and_column_hardening.sql
-- Target:    Talentra (PostgreSQL 18.7 / Neon / PgBouncer transaction pooling)
-- Schema:    public
-- Purpose:
--   1. Transaction-local tenant context wrapper (public.fn_set_tenant_context)
--   2. Fail-closed RLS predicates, FORCE ROW LEVEL SECURITY, security_invoker views
--   3. Column-level UPDATE grants for talentra_app on mutable tenant tables
--   4. Immutable ownership-key trigger (public.fn_block_ownership_mutation)
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. TRANSACTION-LOCAL CONTEXT WRAPPER (PgBouncer / Neon pooler safe)
-- =============================================================================
-- Uses set_config(..., true) (equivalent to SET LOCAL) so values are strictly
-- scoped to the current transaction and automatically reset on COMMIT/ROLLBACK.
-- Calling this outside an explicit transaction block is a no-op by the end of
-- the statement, so session-level state can NEVER leak across pooled connections.

CREATE OR REPLACE FUNCTION public.fn_set_tenant_context(
    p_user_id    bigint,
    p_account_id bigint DEFAULT NULL,
    p_org_id     bigint DEFAULT NULL,
    p_role       text   DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
    PERFORM pg_catalog.set_config(
        'app.current_user_id',
        COALESCE(p_user_id::text, ''),
        true
    );
    PERFORM pg_catalog.set_config(
        'app.current_account_id',
        COALESCE(p_account_id::text, ''),
        true
    );
    PERFORM pg_catalog.set_config(
        'app.current_org_id',
        COALESCE(p_org_id::text, ''),
        true
    );
    IF p_role IS NOT NULL THEN
        PERFORM pg_catalog.set_config(
            'app.current_role',
            pg_catalog.lower(pg_catalog.btrim(p_role)),
            true
        );
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_set_tenant_context(bigint, bigint, bigint, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fn_set_tenant_context(bigint, bigint, bigint, text)
    TO talentra_app, talentra_admin, talentra_analytics, talentra_auditor, talentra_bi_reader;

-- =============================================================================
-- 2. FAIL-CLOSED RLS POLICY PATTERN, FORCE RLS & SECURITY INVOKER VIEWS
-- =============================================================================

-- 2a. Rewrite any RLS policy predicate in public that casts
--     current_setting('app.current_*')::bigint without NULLIF(..., '').
--     This ensures an unset or empty GUC evaluates to NULL (0 rows matched)
--     instead of raising a cast error or bypassing isolation.
DO $$
DECLARE
    pol         record;
    new_qual    text;
    new_check   text;
    roles_sql   text;
    alter_sql   text;
BEGIN
    FOR pol IN
        SELECT schemaname, tablename, policyname, roles, qual, with_check
        FROM pg_catalog.pg_policies
        WHERE schemaname = 'public'
          AND (
              (qual IS NOT NULL
               AND qual ~ 'current_setting\(''app\.current_(user_id|account_id|org_id)''(\s*,\s*true)?\)::bigint'
               AND qual !~* 'NULLIF\(\s*current_setting\(''app\.current_(user_id|account_id|org_id)''')
              OR
              (with_check IS NOT NULL
               AND with_check ~ 'current_setting\(''app\.current_(user_id|account_id|org_id)''(\s*,\s*true)?\)::bigint'
               AND with_check !~* 'NULLIF\(\s*current_setting\(''app\.current_(user_id|account_id|org_id)''')
          )
    LOOP
        new_qual := pol.qual;
        new_check := pol.with_check;

        IF new_qual IS NOT NULL THEN
            new_qual := regexp_replace(
                new_qual,
                'current_setting\(''(app\.current_(?:user_id|account_id|org_id))''(?:\s*,\s*true)?\)::bigint',
                'NULLIF(current_setting(''\1'', true), '''')::bigint',
                'g'
            );
        END IF;

        IF new_check IS NOT NULL THEN
            new_check := regexp_replace(
                new_check,
                'current_setting\(''(app\.current_(?:user_id|account_id|org_id))''(?:\s*,\s*true)?\)::bigint',
                'NULLIF(current_setting(''\1'', true), '''')::bigint',
                'g'
            );
        END IF;

        SELECT string_agg(quote_ident(r), ', ')
          INTO roles_sql
          FROM unnest(pol.roles) AS r;

        alter_sql := format(
            'ALTER POLICY %I ON %I.%I TO %s',
            pol.policyname, pol.schemaname, pol.tablename, roles_sql
        );
        IF new_qual IS NOT NULL THEN
            alter_sql := alter_sql || format(' USING (%s)', new_qual);
        END IF;
        IF new_check IS NOT NULL THEN
            alter_sql := alter_sql || format(' WITH CHECK (%s)', new_check);
        END IF;

        EXECUTE alter_sql;
        RAISE NOTICE 'Hardened policy %.%.%', pol.schemaname, pol.tablename, pol.policyname;
    END LOOP;
END;
$$;

-- 2b. Enable and FORCE ROW LEVEL SECURITY on all tenant/user-scoped base tables
--     in public (both explicitly listed core tables and any RLS-enabled table
--     whose policy references app.current_account_id / org_id / user_id).
DO $$
DECLARE
    tbl         text;
    core_tables text[] := ARRAY[
        'account',
        'organisation',
        'job_requirement',
        'job_application',
        'candidate_profile',
        'sourcing_request',
        'consultant_request',
        'licence',
        'licence_seat_allocation',
        'wallet',
        'wallet_ledger_entry',
        'invoice',
        'payment_order',
        'notification',
        'support_ticket',
        'user_block',
        'user_consent',
        'user_role',
        'user_session',
        'user_device'
    ];
BEGIN
    -- Explicit core tenant/security tables
    FOREACH tbl IN ARRAY core_tables LOOP
        IF EXISTS (
            SELECT 1
            FROM pg_catalog.pg_class c
            JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relname = tbl AND c.relkind IN ('r', 'p')
        ) THEN
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
            EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);
        END IF;
    END LOOP;

    -- Every other base table in public with a tenant/user-scoped RLS policy
    FOR tbl IN
        SELECT DISTINCT p.tablename
        FROM pg_catalog.pg_policies p
        JOIN pg_catalog.pg_class c ON c.relname = p.tablename
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
        WHERE p.schemaname = 'public'
          AND c.relkind = 'r'
          AND c.relrowsecurity = true
          AND c.relforcerowsecurity = false
          AND (
              COALESCE(p.qual, '') ~ 'app\.current_(account_id|org_id|user_id)'
              OR COALESCE(p.with_check, '') ~ 'app\.current_(account_id|org_id|user_id)'
          )
        ORDER BY p.tablename
    LOOP
        EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);
    END LOOP;
END;
$$;

-- 2c. Ensure views serving tenant data execute with caller privileges & RLS
ALTER VIEW public.v_candidate_contact_masked         SET (security_invoker = true);
ALTER VIEW public.v_account_administrator            SET (security_invoker = true);
ALTER VIEW public.v_organisation_registration_masked SET (security_invoker = true);

-- =============================================================================
-- 3. COLUMN-LEVEL UPDATE GRANTS FOR talentra_app ON MUTABLE TENANT TABLES
-- =============================================================================
-- Revoke broad table-level UPDATE and grant UPDATE strictly on explicit
-- non-identity, non-ownership columns (excluding id, account_id,
-- organisation_id, user_account_id, created_at, created_by).

REVOKE UPDATE ON
    public.job_requirement,
    public.candidate_profile,
    public.sourcing_request,
    public.organisation
FROM talentra_app;

-- job_requirement (excludes: id, organisation_id, created_at, created_by)
GRANT UPDATE (
    reference_code,
    title,
    description,
    description_language_id,
    job_role_id,
    industry_id,
    employment_type_id,
    work_type_id,
    min_salary,
    max_salary,
    salary_currency_id,
    min_experience_years,
    max_experience_years,
    job_status_id,
    publish_status_id,
    job_closing_reason_id,
    is_open_to_consultants,
    published_at,
    closes_at,
    updated_at,
    updated_by,
    deleted_at
) ON public.job_requirement TO talentra_app;

-- candidate_profile (excludes: id, user_account_id, created_at, created_by)
GRANT UPDATE (
    full_name,
    headline,
    professional_summary,
    summary_language_id,
    date_of_birth,
    gender_id,
    current_city_id,
    total_experience_yrs,
    profile_visibility_id,
    profile_status_id,
    is_open_to_work,
    updated_at,
    updated_by,
    deleted_at
) ON public.candidate_profile TO talentra_app;

-- sourcing_request (excludes: id, organisation_id, job_requirement_id,
--                   requested_by_user_account_id, created_at, created_by)
GRANT UPDATE (
    sourcing_request_status_id,
    title,
    request_description,
    required_candidate_count,
    requested_at,
    response_deadline,
    closed_at,
    updated_at,
    updated_by,
    deleted_at
) ON public.sourcing_request TO talentra_app;

-- organisation (excludes: id, account_id, created_at, created_by)
GRANT UPDATE (
    organisation_name,
    organisation_type_id,
    organisation_status_id,
    verification_status_id,
    industry_id,
    display_name,
    website_url,
    description,
    description_language_id,
    verified_at,
    updated_at,
    updated_by,
    deleted_at
) ON public.organisation TO talentra_app;

-- =============================================================================
-- 4. IMMUTABLE OWNERSHIP-KEY TRIGGER (defense-in-depth beyond column grants)
-- =============================================================================
-- Blocks any role (including table owners / talentra_admin) from mutating
-- id, account_id, organisation_id, or user_account_id on tenant tables.

CREATE OR REPLACE FUNCTION public.fn_block_ownership_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
    old_j jsonb := pg_catalog.to_jsonb(OLD);
    new_j jsonb := pg_catalog.to_jsonb(NEW);
    col   text;
    cols  text[] := ARRAY['id', 'account_id', 'organisation_id', 'user_account_id'];
BEGIN
    FOREACH col IN ARRAY cols LOOP
        IF (old_j ? col) AND ((old_j -> col) IS DISTINCT FROM (new_j -> col)) THEN
            RAISE EXCEPTION 'Ownership/identity column %.% is immutable and cannot be modified',
                TG_TABLE_NAME, col
                USING ERRCODE = '42501';
        END IF;
    END LOOP;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_block_ownership_mutation ON public.job_requirement;
CREATE TRIGGER trg_block_ownership_mutation
    BEFORE UPDATE ON public.job_requirement
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_block_ownership_mutation();

DROP TRIGGER IF EXISTS trg_block_ownership_mutation ON public.candidate_profile;
CREATE TRIGGER trg_block_ownership_mutation
    BEFORE UPDATE ON public.candidate_profile
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_block_ownership_mutation();

DROP TRIGGER IF EXISTS trg_block_ownership_mutation ON public.sourcing_request;
CREATE TRIGGER trg_block_ownership_mutation
    BEFORE UPDATE ON public.sourcing_request
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_block_ownership_mutation();

DROP TRIGGER IF EXISTS trg_block_ownership_mutation ON public.organisation;
CREATE TRIGGER trg_block_ownership_mutation
    BEFORE UPDATE ON public.organisation
    FOR EACH ROW
    EXECUTE FUNCTION public.fn_block_ownership_mutation();

COMMIT;
