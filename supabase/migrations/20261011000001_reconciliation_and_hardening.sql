-- Migration: 20261011000001_reconciliation_and_hardening.sql
-- Description: Milestone 7 Hardening: Background reconciliation, lease & TTL recovery, heartbeat monitoring, storage purge queue, and join code rate limiting.

-- 1. Storage Purge Safety Net Queue
CREATE TABLE IF NOT EXISTS public.storage_cleanup_queue (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    job_id UUID NOT NULL REFERENCES public.print_jobs(id) ON DELETE CASCADE,
    storage_paths TEXT[] NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'purged', 'failed')),
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    purged_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_cleanup_status ON public.storage_cleanup_queue(status, created_at ASC) WHERE status = 'pending';

-- Trigger: Automatically stage files for deletion when a job transitions to a terminal state
CREATE OR REPLACE FUNCTION public.handle_job_terminal_cleanup()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status IN ('printed', 'cancelled', 'expired') AND (OLD.status IS NULL OR OLD.status NOT IN ('printed', 'cancelled', 'expired')) THEN
        INSERT INTO public.storage_cleanup_queue (job_id, storage_paths)
        VALUES (
            NEW.id,
            ARRAY[NEW.manifest_storage_path] || NEW.file_storage_paths
        );
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trigger_job_terminal_cleanup ON public.print_jobs;
CREATE TRIGGER trigger_job_terminal_cleanup
AFTER UPDATE OF status ON public.print_jobs
FOR EACH ROW
EXECUTE FUNCTION public.handle_job_terminal_cleanup();

-- 2. Join Code Brute-Force Rate Limiting Table
CREATE TABLE IF NOT EXISTS public.join_code_attempts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE,
    ip_address TEXT,
    attempted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    success BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX IF NOT EXISTS idx_join_attempts_user ON public.join_code_attempts(user_id, attempted_at DESC);
CREATE INDEX IF NOT EXISTS idx_join_attempts_ip ON public.join_code_attempts(ip_address, attempted_at DESC);

-- 3. Hardened Join Printer RPC with Rate Limiting Enforcement
CREATE OR REPLACE FUNCTION public.rpc_request_join_printer(
    p_candidate_hash TEXT,
    p_fingerprint TEXT,
    p_ip_address TEXT DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_printer RECORD;
    v_member RECORD;
    v_failed_attempts INT;
BEGIN
    -- Rate limit check: Maximum 5 failed attempts in the last 15 minutes
    SELECT COUNT(*) INTO v_failed_attempts
    FROM public.join_code_attempts
    WHERE success = FALSE
      AND attempted_at > (NOW() - INTERVAL '15 minutes')
      AND (
          (user_id IS NOT NULL AND user_id = auth.uid()) OR
          (p_ip_address IS NOT NULL AND ip_address = p_ip_address)
      );

    IF v_failed_attempts >= 5 THEN
        RAISE EXCEPTION 'Rate limit exceeded: Too many failed join attempts. Please wait 15 minutes before retrying.';
    END IF;

    -- Look up printer matching candidate hash and key fingerprint
    SELECT * INTO v_printer
    FROM public.printers
    WHERE join_code_hash = p_candidate_hash
      AND UPPER(key_fingerprint) = UPPER(p_fingerprint);

    IF NOT FOUND THEN
        -- Log failed attempt
        INSERT INTO public.join_code_attempts (user_id, ip_address, success)
        VALUES (auth.uid(), p_ip_address, FALSE);

        RAISE EXCEPTION 'Invalid join code or printer not found.';
    END IF;

    -- Log successful attempt
    INSERT INTO public.join_code_attempts (user_id, ip_address, success)
    VALUES (auth.uid(), p_ip_address, TRUE);

    -- Check if membership already exists
    SELECT * INTO v_member
    FROM public.printer_members
    WHERE printer_id = v_printer.id AND user_id = auth.uid();

    IF FOUND THEN
        IF v_member.status = 'active' THEN
            RETURN jsonb_build_object('status', 'already_active', 'printer_id', v_printer.id, 'printer_name', v_printer.name);
        ELSIF v_member.status = 'pending_approval' THEN
            RETURN jsonb_build_object('status', 'already_pending', 'printer_id', v_printer.id, 'printer_name', v_printer.name);
        ELSE
            -- Re-request if previously rejected or removed
            UPDATE public.printer_members
            SET status = 'pending_approval', requested_at = NOW(), pinned_key_fingerprint = v_printer.key_fingerprint
            WHERE id = v_member.id;
            RETURN jsonb_build_object('status', 'requested', 'printer_id', v_printer.id, 'printer_name', v_printer.name);
        END IF;
    END IF;

    -- Create pending membership
    INSERT INTO public.printer_members (
        printer_id,
        user_id,
        status,
        pinned_key_fingerprint
    ) VALUES (
        v_printer.id,
        auth.uid(),
        'pending_approval',
        v_printer.key_fingerprint
    );

    RETURN jsonb_build_object('status', 'requested', 'printer_id', v_printer.id, 'printer_name', v_printer.name);
END;
$$;

-- 4. RPC: Daemon Heartbeat
CREATE OR REPLACE FUNCTION public.rpc_heartbeat_printer(p_status TEXT DEFAULT 'online')
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_daemon_printer_id UUID;
BEGIN
    v_daemon_printer_id := public.get_authenticated_daemon_printer_id();

    IF p_status NOT IN ('online', 'offline', 'paused') THEN
        p_status := 'online';
    END IF;

    UPDATE public.printers
    SET 
        status = p_status,
        last_seen_at = NOW()
    WHERE id = v_daemon_printer_id;

    RETURN jsonb_build_object('success', true, 'printer_id', v_daemon_printer_id, 'status', p_status, 'last_seen_at', NOW());
END;
$$;

-- 5. Reconciler: 72-Hour Job TTL Expiration
CREATE OR REPLACE FUNCTION public.cron_reconcile_expired_jobs_ttl()
RETURNS INT
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_expired_count INT;
BEGIN
    UPDATE public.print_jobs
    SET 
        status = 'expired',
        error_code = 'ERR_JOB_TTL_EXPIRED',
        error_message = 'Job expired after 72 hours without being printed'
    WHERE status IN ('pending', 'claimed')
      AND created_at < (NOW() - INTERVAL '72 hours');

    GET DIAGNOSTICS v_expired_count = ROW_COUNT;
    RETURN v_expired_count;
END;
$$;

-- 6. Reconciler: Daemon Heartbeat Offline Detection (> 90s inactive)
CREATE OR REPLACE FUNCTION public.cron_reconcile_printer_heartbeats()
RETURNS INT
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_offline_count INT;
BEGIN
    UPDATE public.printers
    SET status = 'offline'
    WHERE status = 'online'
      AND last_seen_at < (NOW() - INTERVAL '90 seconds');

    GET DIAGNOSTICS v_offline_count = ROW_COUNT;
    RETURN v_offline_count;
END;
$$;

-- 7. Automated pg_cron Registration (Safe fallback if pg_cron is unavailable)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        -- Run stale lease reconciler every minute
        PERFORM cron.schedule('reconcile-stale-leases', '* * * * *', 'SELECT public.cron_reconcile_expired_leases();');
        -- Run heartbeat reconciler every minute
        PERFORM cron.schedule('reconcile-printer-heartbeats', '* * * * *', 'SELECT public.cron_reconcile_printer_heartbeats();');
        -- Run 72h TTL reconciler every 10 minutes
        PERFORM cron.schedule('reconcile-expired-jobs-ttl', '*/10 * * * *', 'SELECT public.cron_reconcile_expired_jobs_ttl();');
    END IF;
EXCEPTION
    WHEN OTHERS THEN
        RAISE NOTICE 'pg_cron schedule notice: %', SQLERRM;
END;
$$;

-- 8. Execution Grants
REVOKE EXECUTE ON FUNCTION public.rpc_heartbeat_printer FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_heartbeat_printer TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_request_join_printer TO authenticated;
