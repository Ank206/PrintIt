-- Test Suite: test_anon_lockdown_and_rls.sql
-- Run inside Supabase SQL Editor after applying 20261215000001 & 20261217000001
-- Verifies anon lockdown, printer_secrets isolation, internal table RLS, and zero 42P17 recursion.

BEGIN;

DO $$
DECLARE
    v_tbl TEXT;
    v_rls_enabled BOOLEAN;
    v_bad_policies INT;
BEGIN
    RAISE NOTICE '1. Checking RLS is enabled on all public tables...';
    FOREACH v_tbl IN ARRAY ARRAY[
        'profiles',
        'printers',
        'printer_pairings',
        'printer_members',
        'printer_secrets',
        'print_jobs',
        'printer_events',
        'security_attempt_counters',
        'storage_cleanup_queue',
        'join_code_attempts'
    ] LOOP
        SELECT relrowsecurity INTO v_rls_enabled
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = v_tbl;

        IF v_rls_enabled IS NOT TRUE THEN
            RAISE EXCEPTION 'FAIL: RLS is NOT enabled on public.%', v_tbl;
        END IF;
    END LOOP;
    RAISE NOTICE 'PASS: RLS is enabled on all 10 public tables.';

    RAISE NOTICE '2. Checking anon has ZERO table privileges on protected tables...';
    FOREACH v_tbl IN ARRAY ARRAY[
        'profiles',
        'printers',
        'printer_pairings',
        'printer_members',
        'printer_secrets',
        'print_jobs',
        'printer_events',
        'security_attempt_counters',
        'storage_cleanup_queue',
        'join_code_attempts'
    ] LOOP
        IF has_table_privilege('anon', 'public.' || v_tbl, 'SELECT')
           OR has_table_privilege('anon', 'public.' || v_tbl, 'INSERT')
           OR has_table_privilege('anon', 'public.' || v_tbl, 'UPDATE')
           OR has_table_privilege('anon', 'public.' || v_tbl, 'DELETE') THEN
            RAISE EXCEPTION 'FAIL: anon still has privileges on public.%', v_tbl;
        END IF;
    END LOOP;
    RAISE NOTICE 'PASS: anon has zero SELECT/INSERT/UPDATE/DELETE table privileges.';

    RAISE NOTICE '3. Checking authenticated cannot access printer_secrets or internal tables...';
    FOREACH v_tbl IN ARRAY ARRAY[
        'printer_secrets',
        'security_attempt_counters',
        'storage_cleanup_queue',
        'join_code_attempts'
    ] LOOP
        IF has_table_privilege('authenticated', 'public.' || v_tbl, 'SELECT')
           OR has_table_privilege('authenticated', 'public.' || v_tbl, 'INSERT')
           OR has_table_privilege('authenticated', 'public.' || v_tbl, 'UPDATE')
           OR has_table_privilege('authenticated', 'public.' || v_tbl, 'DELETE') THEN
            RAISE EXCEPTION 'FAIL: authenticated has direct privileges on internal table public.%', v_tbl;
        END IF;
    END LOOP;
    RAISE NOTICE 'PASS: authenticated has zero direct privileges on internal/secret tables.';

    RAISE NOTICE '4. Checking authenticated cannot directly INSERT/UPDATE/DELETE print_jobs or INSERT/UPDATE printer_members...';
    IF has_table_privilege('authenticated', 'public.print_jobs', 'INSERT')
       OR has_table_privilege('authenticated', 'public.print_jobs', 'UPDATE')
       OR has_table_privilege('authenticated', 'public.print_jobs', 'DELETE') THEN
        RAISE EXCEPTION 'FAIL: authenticated has direct write privilege on public.print_jobs';
    END IF;
    IF has_table_privilege('authenticated', 'public.printer_members', 'INSERT')
       OR has_table_privilege('authenticated', 'public.printer_members', 'UPDATE') THEN
        RAISE EXCEPTION 'FAIL: authenticated has direct INSERT/UPDATE privilege on public.printer_members';
    END IF;
    RAISE NOTICE 'PASS: authenticated write grants on print_jobs and printer_members are locked down.';

    RAISE NOTICE '5. Checking hash-accepting & internal RPCs are revoked from anon/authenticated...';
    IF has_function_privilege('anon', 'public.rpc_submit_print_job(uuid, integer, integer, text, text, text[], bigint, boolean)', 'EXECUTE') THEN
        RAISE EXCEPTION 'FAIL: anon can execute rpc_submit_print_job';
    END IF;
    IF has_function_privilege('authenticated', 'public.rpc_internal_confirm_pairing(text, text, integer)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.rpc_internal_request_join(uuid, jsonb, text)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.rpc_internal_rotate_join_code(uuid, text, integer)', 'EXECUTE') THEN
        RAISE EXCEPTION 'FAIL: authenticated can execute internal service_role RPCs';
    END IF;
    IF has_function_privilege('anon', 'public.is_username_available(text)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.is_username_available(text)', 'EXECUTE')
       OR has_function_privilege('anon', 'public.is_display_name_available(text)', 'EXECUTE')
       OR has_function_privilege('authenticated', 'public.is_display_name_available(text)', 'EXECUTE') THEN
        RAISE EXCEPTION 'FAIL: anon or authenticated can enumerate usernames/display names';
    END IF;
    RAISE NOTICE 'PASS: sensitive RPC execution privileges are properly restricted.';

    RAISE NOTICE '6. Checking no legacy dev public/anon policies remain...';
    SELECT COUNT(*) INTO v_bad_policies
    FROM pg_policies
    WHERE (schemaname = 'public' AND policyname IN (
        'Public read printers', 'Allow anon to view printers',
        'Public select jobs', 'Allow anon to view jobs', 'Public insert jobs',
        'Public read profiles'
    ))
    OR (schemaname = 'storage' AND tablename = 'objects' AND policyname IN (
        'Public upload print-job-vault', 'Public download print-job-vault',
        'Allow uploads to print-job-vault', 'Allow downloads from print-job-vault',
        'Allow deletes from print-job-vault'
    ));
    IF v_bad_policies > 0 THEN
        RAISE EXCEPTION 'FAIL: % legacy dev RLS policies still exist!', v_bad_policies;
    END IF;
    IF EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public'
          AND tablename = 'profiles'
          AND policyname = 'Profiles are viewable by authenticated users'
    ) THEN
        RAISE EXCEPTION 'FAIL: Broad profiles SELECT policy still exists!';
    END IF;
    RAISE NOTICE 'PASS: Zero legacy dev policies or broad profile policies remain.';
END;
$$;

-- 7. Live 42P17 RLS recursion check as authenticated role
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT id, name FROM public.printers LIMIT 1;
SELECT id, status FROM public.printer_members LIMIT 1;
SELECT id, event_type FROM public.printer_events LIMIT 1;

SELECT 'ALL_RLS_AND_LOCKDOWN_CHECKS_PASSED' AS verification_result;

ROLLBACK;
