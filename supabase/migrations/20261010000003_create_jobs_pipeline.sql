-- Migration: 20261010000003_create_jobs_pipeline.sql
-- Description: Hardened print jobs queue, atomic leasing protocol, strict caller authentication, and transition state validation

CREATE TABLE IF NOT EXISTS public.print_jobs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    printer_id UUID NOT NULL REFERENCES public.printers(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    
    -- Immutable user snapshot fields stamped at submission
    owner_snapshot_name TEXT NOT NULL,
    owner_snapshot_phone TEXT,
    
    -- Versioning
    schema_version INT NOT NULL DEFAULT 1,
    key_version INT NOT NULL DEFAULT 1,
    
    -- State machine
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'claimed', 'printing', 'printed', 'failed', 'cancelled', 'expired', 'delayed')
    ),
    lease_expires_at TIMESTAMPTZ,
    claimed_at TIMESTAMPTZ,
    
    -- E2EE references
    wrapped_job_key TEXT NOT NULL,
    manifest_storage_path TEXT NOT NULL,
    file_storage_paths TEXT[] NOT NULL,
    file_count INT NOT NULL,
    total_cipher_bytes BIGINT NOT NULL,
    
    -- Error auditing (short standardized error codes)
    error_code TEXT,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes for fast queue polling and lease monitoring
CREATE INDEX IF NOT EXISTS idx_jobs_printer_pending ON public.print_jobs(printer_id, created_at ASC) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_jobs_user_recent ON public.print_jobs(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_jobs_active_leases ON public.print_jobs(status, lease_expires_at) WHERE status = 'claimed';

-- Trigger: update print_jobs updated_at
CREATE TRIGGER set_print_jobs_updated_at
BEFORE UPDATE ON public.print_jobs
FOR EACH ROW
EXECUTE FUNCTION public.handle_updated_at();

-- RLS Configuration
ALTER TABLE public.print_jobs ENABLE ROW LEVEL SECURITY;

-- Submitting users can view their own jobs
CREATE POLICY "Users can view own jobs"
ON public.print_jobs FOR SELECT TO authenticated
USING (user_id = auth.uid());

-- Printer owners can view all jobs targeted at their printers
CREATE POLICY "Owners can view jobs on their printers"
ON public.print_jobs FOR SELECT TO authenticated
USING (
    EXISTS (
        SELECT 1 FROM public.printers
        WHERE id = public.print_jobs.printer_id
        AND owner_id = auth.uid()
    )
);

-- Daemon can read jobs for its assigned printer (used by Supabase Realtime)
CREATE POLICY "Daemons can read assigned printer jobs"
ON public.print_jobs FOR SELECT TO authenticated
USING (
    (auth.jwt() -> 'app_metadata' ->> 'role') = 'printer'
    AND printer_id = (auth.jwt() -> 'app_metadata' ->> 'printer_id')::uuid
);

-- Direct client inserts and updates are blocked; mutations run strictly through security-definer RPCs.

-- Helper: Validate caller is the authenticated printer daemon
CREATE OR REPLACE FUNCTION public.get_authenticated_daemon_printer_id()
RETURNS UUID
LANGUAGE plpgsql STABLE AS $$
DECLARE
    v_role TEXT;
    v_printer_id_str TEXT;
BEGIN
    v_role := auth.jwt() -> 'app_metadata' ->> 'role';
    v_printer_id_str := auth.jwt() -> 'app_metadata' ->> 'printer_id';

    IF v_role <> 'printer' OR v_printer_id_str IS NULL THEN
        RAISE EXCEPTION 'Unauthorized: Caller is not an authenticated printer daemon.';
    END IF;

    RETURN v_printer_id_str::uuid;
END;
$$;

-- 1. RPC: Submit Print Job (Hardened)
CREATE OR REPLACE FUNCTION public.rpc_submit_print_job(
    p_printer_id UUID,
    p_key_version INT,
    p_schema_version INT,
    p_wrapped_job_key TEXT,
    p_manifest_storage_path TEXT,
    p_file_storage_paths TEXT[],
    p_total_cipher_bytes BIGINT,
    p_include_phone BOOLEAN DEFAULT FALSE
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_member RECORD;
    v_printer RECORD;
    v_profile RECORD;
    v_snapshot_phone TEXT := NULL;
    v_job_id UUID;
    v_file_count INT;
    v_path TEXT;
    v_expected_prefix TEXT;
    v_pending_count INT;
BEGIN
    -- Check printer existence & status
    SELECT * INTO v_printer FROM public.printers WHERE id = p_printer_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Target printer not found.';
    END IF;
    IF v_printer.status = 'paused' THEN
        RAISE EXCEPTION 'Target printer is currently paused by the owner.';
    END IF;

    -- Key Version Check: Must match printer's active key
    IF p_key_version <> v_printer.key_version THEN
        RAISE EXCEPTION 'Key version mismatch: printer key has rotated (used: %, active: %). Please rejoin printer.',
            p_key_version, v_printer.key_version;
    END IF;

    -- Schema Version Check: Must be supported by daemon
    IF NOT (p_schema_version = ANY(v_printer.supported_schemas)) THEN
        RAISE EXCEPTION 'Schema version % is not supported by target printer.', p_schema_version;
    END IF;

    -- Verify active membership
    SELECT * INTO v_member
    FROM public.printer_members
    WHERE printer_id = p_printer_id AND user_id = auth.uid();

    IF NOT FOUND OR v_member.status <> 'active' THEN
        RAISE EXCEPTION 'Unauthorized: User is not an active member of this printer.';
    END IF;

    -- Spam prevention: Limit active pending jobs per user
    SELECT count(*) INTO v_pending_count
    FROM public.print_jobs
    WHERE user_id = auth.uid() AND status = 'pending';

    IF v_pending_count >= 5 THEN
        RAISE EXCEPTION 'Queue limit reached: You have 5 pending jobs awaiting printing.';
    END IF;

    -- File count validation
    v_file_count := cardinality(p_file_storage_paths);
    IF v_file_count < 1 OR v_file_count > 4 THEN
        RAISE EXCEPTION 'File count must be between 1 and 4 files.';
    END IF;

    -- Total size cap (max 100 MB total across 4 files)
    IF p_total_cipher_bytes > (100 * 1024 * 1024) THEN
        RAISE EXCEPTION 'Total job payload exceeds the 100 MB limit.';
    END IF;

    -- Storage path validation: Enforce isolation under user's own path
    v_expected_prefix := 'jobs/' || auth.uid()::text || '/';
    IF NOT (p_manifest_storage_path LIKE v_expected_prefix || '%') THEN
        RAISE EXCEPTION 'Security error: manifest path must sit under your user folder.';
    END IF;

    FOREACH v_path IN ARRAY p_file_storage_paths LOOP
        IF NOT (v_path LIKE v_expected_prefix || '%') THEN
            RAISE EXCEPTION 'Security error: storage path must sit under your user folder.';
        END IF;
    END LOOP;

    -- Fetch user profile for immutable snapshot
    SELECT * INTO v_profile FROM public.profiles WHERE id = auth.uid();
    IF NOT FOUND THEN
        RAISE EXCEPTION 'User profile not found. Please complete onboarding first.';
    END IF;

    IF p_include_phone IS TRUE AND v_profile.phone IS NOT NULL THEN
        v_snapshot_phone := v_profile.phone;
    END IF;

    -- Insert print job
    INSERT INTO public.print_jobs (
        printer_id,
        user_id,
        owner_snapshot_name,
        owner_snapshot_phone,
        schema_version,
        key_version,
        status,
        wrapped_job_key,
        manifest_storage_path,
        file_storage_paths,
        file_count,
        total_cipher_bytes
    ) VALUES (
        p_printer_id,
        auth.uid(),
        v_profile.display_name,
        v_snapshot_phone,
        p_schema_version,
        p_key_version,
        'pending',
        p_wrapped_job_key,
        p_manifest_storage_path,
        p_file_storage_paths,
        v_file_count,
        p_total_cipher_bytes
    ) RETURNING id INTO v_job_id;

    RETURN jsonb_build_object(
        'success', true,
        'job_id', v_job_id,
        'status', 'pending'
    );
END;
$$;

-- 2. RPC: Claim Next Job (Daemon claims oldest pending job using SKIP LOCKED)
CREATE OR REPLACE FUNCTION public.rpc_claim_next_job()
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_daemon_printer_id UUID;
    v_candidate_job_id UUID;
    v_job RECORD;
    v_member RECORD;
BEGIN
    -- Authenticate caller daemon from JWT claims
    v_daemon_printer_id := public.get_authenticated_daemon_printer_id();

    -- Pick the oldest pending job with SKIP LOCKED
    SELECT id INTO v_candidate_job_id
    FROM public.print_jobs
    WHERE printer_id = v_daemon_printer_id
      AND status = 'pending'
    ORDER BY created_at ASC
    FOR UPDATE SKIP LOCKED
    LIMIT 1;

    IF v_candidate_job_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'reason', 'NO_PENDING_JOBS');
    END IF;

    -- Fetch job record
    SELECT * INTO v_job FROM public.print_jobs WHERE id = v_candidate_job_id;

    -- Re-check submitter active membership at claim time
    SELECT * INTO v_member
    FROM public.printer_members
    WHERE printer_id = v_daemon_printer_id AND user_id = v_job.user_id;

    IF NOT FOUND OR v_member.status <> 'active' THEN
        -- Mark failed due to membership revocation
        UPDATE public.print_jobs
        SET status = 'failed', error_code = 'ERR_MEMBER_REMOVED', error_message = 'Submitter membership revoked'
        WHERE id = v_candidate_job_id;

        RETURN jsonb_build_object('success', false, 'reason', 'MEMBER_REVOKED');
    END IF;

    -- Acquire atomic lease
    UPDATE public.print_jobs
    SET 
        status = 'claimed',
        lease_expires_at = NOW() + INTERVAL '2 minutes',
        claimed_at = NOW()
    WHERE id = v_candidate_job_id
    RETURNING * INTO v_job;

    RETURN jsonb_build_object(
        'success', true,
        'job_id', v_job.id,
        'wrapped_job_key', v_job.wrapped_job_key,
        'manifest_storage_path', v_job.manifest_storage_path,
        'file_storage_paths', v_job.file_storage_paths,
        'owner_snapshot_name', v_job.owner_snapshot_name,
        'owner_snapshot_phone', v_job.owner_snapshot_phone,
        'lease_expires_at', v_job.lease_expires_at
    );
END;
$$;

-- 3. RPC: Extend Lease (Caller authenticated via JWT)
CREATE OR REPLACE FUNCTION public.rpc_extend_job_lease(p_job_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_daemon_printer_id UUID;
BEGIN
    v_daemon_printer_id := public.get_authenticated_daemon_printer_id();

    UPDATE public.print_jobs
    SET lease_expires_at = NOW() + INTERVAL '2 minutes'
    WHERE id = p_job_id
      AND printer_id = v_daemon_printer_id
      AND status = 'claimed';

    RETURN jsonb_build_object('success', FOUND);
END;
$$;

-- 4. RPC: Update Job Status (Strict State Machine Validation)
CREATE OR REPLACE FUNCTION public.rpc_update_job_status(
    p_job_id UUID,
    p_new_status TEXT,
    p_error_code TEXT DEFAULT NULL,
    p_error_message TEXT DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_daemon_printer_id UUID;
    v_current_status TEXT;
BEGIN
    v_daemon_printer_id := public.get_authenticated_daemon_printer_id();

    SELECT status INTO v_current_status
    FROM public.print_jobs
    WHERE id = p_job_id AND printer_id = v_daemon_printer_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Job not found for authenticated printer.';
    END IF;

    -- Validate legal state transitions
    IF p_new_status = 'printing' THEN
        IF v_current_status NOT IN ('claimed', 'delayed') THEN
            RAISE EXCEPTION 'Illegal transition to printing from %', v_current_status;
        END IF;
    ELSIF p_new_status = 'printed' THEN
        IF v_current_status NOT IN ('claimed', 'printing') THEN
            RAISE EXCEPTION 'Illegal transition to printed from %', v_current_status;
        END IF;
    ELSIF p_new_status = 'delayed' THEN
        IF v_current_status NOT IN ('claimed', 'printing') THEN
            RAISE EXCEPTION 'Illegal transition to delayed from %', v_current_status;
        END IF;
    ELSIF p_new_status = 'failed' THEN
        IF v_current_status NOT IN ('claimed', 'printing', 'delayed') THEN
            RAISE EXCEPTION 'Illegal transition to failed from %', v_current_status;
        END IF;
    ELSE
        RAISE EXCEPTION 'Invalid status target: %', p_new_status;
    END IF;

    UPDATE public.print_jobs
    SET 
        status = p_new_status,
        error_code = p_error_code,
        error_message = p_error_message,
        lease_expires_at = CASE WHEN p_new_status IN ('printed', 'failed') THEN NULL ELSE lease_expires_at END
    WHERE id = p_job_id;

    RETURN jsonb_build_object('success', true, 'status', p_new_status);
END;
$$;

-- 5. RPC: Atomic Single-Statement Job Cancel (Zero-race condition)
CREATE OR REPLACE FUNCTION public.rpc_cancel_job(p_job_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_cancelled_id UUID;
BEGIN
    UPDATE public.print_jobs
    SET status = 'cancelled'
    WHERE id = p_job_id
      AND user_id = auth.uid()
      AND status = 'pending'
    RETURNING id INTO v_cancelled_id;

    IF v_cancelled_id IS NULL THEN
        RAISE EXCEPTION 'Cannot cancel job: either not found, not owned by caller, or already claimed/printing.';
    END IF;

    RETURN jsonb_build_object('success', true, 'status', 'cancelled');
END;
$$;

-- 6. Maintenance: Expire Stale Leases (Run by pg_cron every minute)
CREATE OR REPLACE FUNCTION public.cron_reconcile_expired_leases()
RETURNS INT
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_reset_count INT;
BEGIN
    -- Return claimed jobs with expired leases back to pending
    UPDATE public.print_jobs
    SET 
        status = 'pending',
        lease_expires_at = NULL,
        claimed_at = NULL
    WHERE status = 'claimed'
      AND lease_expires_at < NOW();

    GET DIAGNOSTICS v_reset_count = ROW_COUNT;
    RETURN v_reset_count;
END;
$$;

-- Revoke public execution, allow only authenticated users to call RPCs
REVOKE EXECUTE ON FUNCTION public.rpc_submit_print_job FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_claim_next_job FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_extend_job_lease FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_update_job_status FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.rpc_cancel_job FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.rpc_submit_print_job TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_claim_next_job TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_extend_job_lease TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_update_job_status TO authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_cancel_job TO authenticated;
