-- Migration: 20261217000001_fix_printer_events_rls_and_revoke_redundant_grants.sql
-- Description: DDR 0021 - Fix printer_events active member RLS check, revoke redundant
--              authenticated write grants, and lock down internal security/cleanup tables.

-- ============================================================================
-- 1. Fix printer_events SELECT policy (pm.status = 'active', not 'approved')
-- ============================================================================
CREATE OR REPLACE FUNCTION public.is_current_user_active_printer_member(p_printer_id UUID)
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public
LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.printer_members
        WHERE printer_id = p_printer_id
          AND user_id = auth.uid()
          AND status = 'active'
    );
$$;

REVOKE ALL ON FUNCTION public.is_current_user_active_printer_member(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_current_user_active_printer_member(UUID) TO authenticated;

DROP POLICY IF EXISTS "Printer members and owners can read printer events" ON public.printer_events;
CREATE POLICY "Printer members and owners can read printer events"
ON public.printer_events
FOR SELECT
TO authenticated
USING (
    public.is_current_user_printer_owner(printer_id)
    OR public.is_current_user_active_printer_member(printer_id)
);

-- ============================================================================
-- 2. Revoke redundant authenticated write grants from 20261012000004
-- ============================================================================
REVOKE INSERT, UPDATE, DELETE ON public.print_jobs FROM authenticated;
REVOKE INSERT, UPDATE ON public.printer_members FROM authenticated;

-- ============================================================================
-- 3. Enable RLS & revoke direct access on internal security/cleanup tables
-- ============================================================================
ALTER TABLE public.security_attempt_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_cleanup_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.join_code_attempts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.security_attempt_counters FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.storage_cleanup_queue FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.join_code_attempts FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE public.security_attempt_counters TO service_role;
GRANT ALL ON TABLE public.storage_cleanup_queue TO service_role;
GRANT ALL ON TABLE public.join_code_attempts TO service_role;

-- Ensure terminal cleanup trigger can always enqueue into storage_cleanup_queue
CREATE OR REPLACE FUNCTION public.handle_job_terminal_cleanup()
RETURNS TRIGGER
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status IN ('printed', 'failed', 'cancelled', 'expired')
       AND (OLD.status IS NULL OR OLD.status NOT IN ('printed', 'failed', 'cancelled', 'expired')) THEN
        INSERT INTO public.storage_cleanup_queue (job_id, storage_paths)
        VALUES (
            NEW.id,
            ARRAY[NEW.manifest_storage_path] || NEW.file_storage_paths
        );
    END IF;
    RETURN NEW;
END;
$$;

-- ============================================================================
-- 4. Support daemon_token authentication in rpc_report_printer_event
-- ============================================================================
DROP FUNCTION IF EXISTS public.rpc_report_printer_event(UUID, TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.rpc_report_printer_event(
    p_printer_id UUID,
    p_event_type TEXT,
    p_severity TEXT,
    p_message TEXT,
    p_daemon_token TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_caller_printer_id TEXT;
    v_is_owner BOOLEAN := FALSE;
    v_is_daemon BOOLEAN := FALSE;
    v_calculated_hash TEXT;
    v_event_id UUID;
BEGIN
    IF p_daemon_token IS NOT NULL THEN
        v_calculated_hash := encode(sha256(p_daemon_token::bytea), 'hex');
        SELECT EXISTS (
            SELECT 1 FROM public.printer_secrets
            WHERE printer_id = p_printer_id AND auth_token_hash = v_calculated_hash
        ) INTO v_is_daemon;
    ELSE
        v_caller_printer_id := auth.jwt() -> 'app_metadata' ->> 'printer_id';
        IF v_caller_printer_id IS NOT NULL AND v_caller_printer_id = p_printer_id::text THEN
            v_is_daemon := TRUE;
        END IF;

        IF auth.uid() IS NOT NULL THEN
            SELECT EXISTS (
                SELECT 1 FROM public.printers WHERE id = p_printer_id AND owner_id = auth.uid()
            ) INTO v_is_owner;
        END IF;
    END IF;

    IF NOT v_is_daemon AND NOT v_is_owner THEN
        RAISE EXCEPTION 'Unauthorized: Caller is not authorized to report events for printer %', p_printer_id;
    END IF;

    IF p_event_type NOT IN ('paper_jam', 'out_of_paper', 'door_open', 'offline', 'resumed', 'low_ink') THEN
        RAISE EXCEPTION 'Invalid event type: %', p_event_type;
    END IF;

    IF p_severity NOT IN ('info', 'warning', 'error') THEN
        RAISE EXCEPTION 'Invalid severity: %', p_severity;
    END IF;

    INSERT INTO public.printer_events (printer_id, event_type, severity, message)
    VALUES (p_printer_id, p_event_type, p_severity, left(p_message, 250))
    RETURNING id INTO v_event_id;

    RETURN jsonb_build_object(
        'success', true,
        'event_id', v_event_id,
        'printer_id', p_printer_id,
        'event_type', p_event_type
    );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_report_printer_event(UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.rpc_report_printer_event(UUID, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated;
