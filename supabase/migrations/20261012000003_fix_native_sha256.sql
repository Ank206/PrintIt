-- Migration: 20261012000003_fix_native_sha256.sql
-- Description: Drop all overloaded RPC signatures, enforce single unambiguous definitions with native PostgreSQL sha256, and add storage/table RLS policies.

-- ============================================================================
-- 1. DROP ALL OLD OVERLOADED FUNCTION SIGNATURES
-- ============================================================================
DROP FUNCTION IF EXISTS public.rpc_claim_next_job();
DROP FUNCTION IF EXISTS public.rpc_claim_next_job(TEXT, UUID);
DROP FUNCTION IF EXISTS public.rpc_claim_next_job(TEXT, INT, UUID);

DROP FUNCTION IF EXISTS public.rpc_update_job_status(UUID, TEXT);
DROP FUNCTION IF EXISTS public.rpc_update_job_status(UUID, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.rpc_update_job_status(UUID, TEXT, TEXT, TEXT, TEXT, UUID);

DROP FUNCTION IF EXISTS public.rpc_heartbeat_printer();
DROP FUNCTION IF EXISTS public.rpc_heartbeat_printer(TEXT);
DROP FUNCTION IF EXISTS public.rpc_heartbeat_printer(TEXT, TEXT, UUID);

DROP FUNCTION IF EXISTS public.rpc_submit_print_job(UUID, INT, INT, TEXT, TEXT, TEXT[], BIGINT);
DROP FUNCTION IF EXISTS public.rpc_submit_print_job(UUID, INT, INT, TEXT, TEXT, TEXT[], BIGINT, BOOLEAN);

-- ============================================================================
-- 2. CREATE SINGLE UNAMBIGUOUS rpc_claim_next_job
-- ============================================================================
CREATE OR REPLACE FUNCTION public.rpc_claim_next_job(
    p_daemon_token TEXT DEFAULT NULL,
    p_printer_id UUID DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_daemon_printer_id UUID;
    v_candidate_job_id UUID;
    v_job RECORD;
    v_member RECORD;
    v_calculated_hash TEXT;
BEGIN
    -- Authenticate daemon token or JWT
    IF p_daemon_token IS NOT NULL AND p_printer_id IS NOT NULL THEN
        v_calculated_hash := encode(sha256(p_daemon_token::bytea), 'hex');
        SELECT id INTO v_daemon_printer_id
        FROM public.printers
        WHERE id = p_printer_id AND auth_token_hash = v_calculated_hash;

        IF v_daemon_printer_id IS NULL THEN
            RAISE EXCEPTION 'Unauthorized: Invalid printer daemon token.';
        END IF;
    ELSE
        v_daemon_printer_id := public.get_authenticated_daemon_printer_id();
    END IF;

    -- Pick the oldest pending job with SKIP LOCKED
    SELECT id INTO v_candidate_job_id
    FROM public.print_jobs
    WHERE printer_id = v_daemon_printer_id
      AND status = 'pending'
    ORDER BY created_at ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    IF v_candidate_job_id IS NULL THEN
        RETURN jsonb_build_object('success', false, 'job', null);
    END IF;

    -- Atomically transition to 'claimed' with 3-minute lease lock
    UPDATE public.print_jobs
    SET
        status = 'claimed',
        claimed_at = NOW(),
        lease_expires_at = NOW() + INTERVAL '180 seconds',
        updated_at = NOW()
    WHERE id = v_candidate_job_id
    RETURNING * INTO v_job;

    -- Fetch active member details
    SELECT status, pinned_key_fingerprint INTO v_member
    FROM public.printer_members
    WHERE printer_id = v_daemon_printer_id
      AND user_id = v_job.user_id;

    RETURN jsonb_build_object(
        'success', true,
        'job', jsonb_build_object(
            'id', v_job.id,
            'printer_id', v_job.printer_id,
            'user_id', v_job.user_id,
            'owner_snapshot_name', v_job.owner_snapshot_name,
            'owner_snapshot_phone', v_job.owner_snapshot_phone,
            'schema_version', v_job.schema_version,
            'key_version', v_job.key_version,
            'status', v_job.status,
            'lease_expires_at', v_job.lease_expires_at,
            'wrapped_job_key', v_job.wrapped_job_key,
            'manifest_storage_path', v_job.manifest_storage_path,
            'file_storage_paths', v_job.file_storage_paths,
            'file_count', v_job.file_count,
            'total_cipher_bytes', v_job.total_cipher_bytes,
            'created_at', v_job.created_at
        ),
        'member_status', COALESCE(v_member.status, 'unknown'),
        'pinned_fingerprint', COALESCE(v_member.pinned_key_fingerprint, '')
    );
END;
$$;

-- ============================================================================
-- 3. CREATE SINGLE UNAMBIGUOUS rpc_update_job_status
-- ============================================================================
CREATE OR REPLACE FUNCTION public.rpc_update_job_status(
    p_job_id UUID,
    p_status TEXT,
    p_error_code TEXT DEFAULT NULL,
    p_error_message TEXT DEFAULT NULL,
    p_daemon_token TEXT DEFAULT NULL,
    p_printer_id UUID DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_daemon_printer_id UUID;
    v_job RECORD;
    v_calculated_hash TEXT;
BEGIN
    IF p_daemon_token IS NOT NULL AND p_printer_id IS NOT NULL THEN
        v_calculated_hash := encode(sha256(p_daemon_token::bytea), 'hex');
        SELECT id INTO v_daemon_printer_id
        FROM public.printers
        WHERE id = p_printer_id AND auth_token_hash = v_calculated_hash;

        IF v_daemon_printer_id IS NULL THEN
            RAISE EXCEPTION 'Unauthorized: Invalid printer daemon token.';
        END IF;
    ELSE
        v_daemon_printer_id := public.get_authenticated_daemon_printer_id();
    END IF;

    IF p_status NOT IN ('printing', 'printed', 'failed') THEN
        RAISE EXCEPTION 'Invalid target status: %', p_status;
    END IF;

    SELECT * INTO v_job
    FROM public.print_jobs
    WHERE id = p_job_id AND printer_id = v_daemon_printer_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Job not found or not assigned to caller printer.';
    END IF;

    IF v_job.status = 'claimed' AND p_status = 'printing' THEN
        UPDATE public.print_jobs
        SET status = 'printing', updated_at = NOW()
        WHERE id = p_job_id;
    ELSIF v_job.status IN ('claimed', 'printing') AND p_status = 'printed' THEN
        UPDATE public.print_jobs
        SET status = 'printed', updated_at = NOW()
        WHERE id = p_job_id;
    ELSIF v_job.status IN ('claimed', 'printing') AND p_status = 'failed' THEN
        UPDATE public.print_jobs
        SET
            status = 'failed',
            error_code = p_error_code,
            error_message = p_error_message,
            updated_at = NOW()
        WHERE id = p_job_id;
    ELSE
        RAISE EXCEPTION 'Illegal status transition from % to % for job %', v_job.status, p_status, p_job_id;
    END IF;

    RETURN jsonb_build_object('success', true, 'job_id', p_job_id, 'new_status', p_status);
END;
$$;

-- ============================================================================
-- 4. CREATE SINGLE UNAMBIGUOUS rpc_heartbeat_printer
-- ============================================================================
CREATE OR REPLACE FUNCTION public.rpc_heartbeat_printer(
    p_status TEXT DEFAULT 'online',
    p_daemon_token TEXT DEFAULT NULL,
    p_printer_id UUID DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_daemon_printer_id UUID;
    v_calculated_hash TEXT;
BEGIN
    IF p_daemon_token IS NOT NULL AND p_printer_id IS NOT NULL THEN
        v_calculated_hash := encode(sha256(p_daemon_token::bytea), 'hex');
        SELECT id INTO v_daemon_printer_id
        FROM public.printers
        WHERE id = p_printer_id AND auth_token_hash = v_calculated_hash;

        IF v_daemon_printer_id IS NULL THEN
            RAISE EXCEPTION 'Unauthorized: Invalid printer daemon token.';
        END IF;
    ELSE
        v_daemon_printer_id := public.get_authenticated_daemon_printer_id();
    END IF;

    IF p_status NOT IN ('online', 'offline', 'paused') THEN
        p_status := 'online';
    END IF;

    UPDATE public.printers
    SET 
        status = p_status,
        last_seen_at = NOW()
    WHERE id = v_daemon_printer_id;

    RETURN jsonb_build_object(
        'success', true,
        'printer_id', v_daemon_printer_id,
        'status', p_status,
        'timestamp', NOW()
    );
END;
$$;

-- ============================================================================
-- 5. CREATE SINGLE UNAMBIGUOUS rpc_submit_print_job
-- ============================================================================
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
    v_effective_user_id UUID;
BEGIN
    SELECT * INTO v_printer FROM public.printers WHERE id = p_printer_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Target printer not found.';
    END IF;
    IF v_printer.status = 'paused' THEN
        RAISE EXCEPTION 'Target printer is currently paused by the owner.';
    END IF;

    v_effective_user_id := COALESCE(auth.uid(), v_printer.owner_id);

    IF p_key_version <> v_printer.key_version THEN
        RAISE EXCEPTION 'Key version mismatch: printer key has rotated (used: %, active: %). Please rejoin printer.',
            p_key_version, v_printer.key_version;
    END IF;

    IF NOT (p_schema_version = ANY(v_printer.supported_schemas)) THEN
        RAISE EXCEPTION 'Schema version % is not supported by target printer.', p_schema_version;
    END IF;

    IF v_printer.owner_id <> v_effective_user_id THEN
        SELECT * INTO v_member
        FROM public.printer_members
        WHERE printer_id = p_printer_id AND user_id = v_effective_user_id;

        IF NOT FOUND OR v_member.status <> 'active' THEN
            RAISE EXCEPTION 'Unauthorized: User is not an active member of this printer.';
        END IF;
    END IF;

    SELECT count(*) INTO v_pending_count
    FROM public.print_jobs
    WHERE user_id = v_effective_user_id AND status = 'pending';

    IF v_pending_count >= 5 THEN
        RAISE EXCEPTION 'Queue limit reached: You have 5 pending jobs awaiting printing.';
    END IF;

    v_file_count := cardinality(p_file_storage_paths);
    IF v_file_count < 1 OR v_file_count > 4 THEN
        RAISE EXCEPTION 'File count must be between 1 and 4 files.';
    END IF;

    IF p_total_cipher_bytes > (100 * 1024 * 1024) THEN
        RAISE EXCEPTION 'Total job payload exceeds the 100 MB limit.';
    END IF;

    v_expected_prefix := 'jobs/' || v_effective_user_id::text || '/';
    IF NOT (p_manifest_storage_path LIKE v_expected_prefix || '%') THEN
        RAISE EXCEPTION 'Security error: manifest path must sit under your user folder.';
    END IF;

    FOREACH v_path IN ARRAY p_file_storage_paths LOOP
        IF NOT (v_path LIKE v_expected_prefix || '%') THEN
            RAISE EXCEPTION 'Security error: storage path must sit under your user folder.';
        END IF;
    END LOOP;

    SELECT * INTO v_profile FROM public.profiles WHERE id = v_effective_user_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'User profile not found. Please complete onboarding first.';
    END IF;

    IF p_include_phone IS TRUE AND v_profile.phone IS NOT NULL THEN
        v_snapshot_phone := v_profile.phone;
    END IF;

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
        v_effective_user_id,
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

-- ============================================================================
-- 6. RLS POLICIES FOR STORAGE AND TABLES
-- ============================================================================
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies WHERE tablename = 'printers' AND policyname = 'Allow anon to view printers'
    ) THEN
        CREATE POLICY "Allow anon to view printers"
        ON public.printers FOR SELECT TO anon
        USING (true);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_policies WHERE tablename = 'print_jobs' AND policyname = 'Allow anon to view jobs'
    ) THEN
        CREATE POLICY "Allow anon to view jobs"
        ON public.print_jobs FOR SELECT TO anon
        USING (true);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'Allow uploads to print-job-vault'
    ) THEN
        CREATE POLICY "Allow uploads to print-job-vault"
        ON storage.objects FOR INSERT TO anon, authenticated
        WITH CHECK (bucket_id = 'print-job-vault');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'Allow downloads from print-job-vault'
    ) THEN
        CREATE POLICY "Allow downloads from print-job-vault"
        ON storage.objects FOR SELECT TO anon, authenticated
        USING (bucket_id = 'print-job-vault');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'Allow deletes from print-job-vault'
    ) THEN
        CREATE POLICY "Allow deletes from print-job-vault"
        ON storage.objects FOR DELETE TO anon, authenticated
        USING (bucket_id = 'print-job-vault');
    END IF;
END $$;

-- ============================================================================
-- 7. GRANTS
-- ============================================================================
GRANT EXECUTE ON FUNCTION public.rpc_claim_next_job(TEXT, UUID) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_update_job_status(UUID, TEXT, TEXT, TEXT, TEXT, UUID) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_heartbeat_printer(TEXT, TEXT, UUID) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_submit_print_job(UUID, INT, INT, TEXT, TEXT, TEXT[], BIGINT, BOOLEAN) TO anon, authenticated;
