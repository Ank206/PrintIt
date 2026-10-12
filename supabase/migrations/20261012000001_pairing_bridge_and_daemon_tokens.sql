-- Migration: 20261012000001_pairing_bridge_and_daemon_tokens.sql
-- Description: Adds daemon token authentication, closes the RFC 8628 pairing bridge, and supports deterministic join code hashing.

-- 1. Schema Extensions for Daemon Authentication
ALTER TABLE public.printer_pairings 
ADD COLUMN IF NOT EXISTS daemon_token_hash TEXT;

ALTER TABLE public.printers 
ADD COLUMN IF NOT EXISTS auth_token_hash TEXT;

CREATE INDEX IF NOT EXISTS idx_printers_auth_token_hash ON public.printers(auth_token_hash);

-- 2. Update rpc_start_pairing to store daemon_token_hash
CREATE OR REPLACE FUNCTION public.rpc_start_pairing(
    p_device_code_hash TEXT,
    p_user_code TEXT,
    p_public_key TEXT,
    p_key_fingerprint TEXT,
    p_printer_name TEXT,
    p_model TEXT DEFAULT 'Epson L380',
    p_capabilities JSONB DEFAULT '{"color": true, "duplex": false, "paper_sizes": ["A4"]}'::jsonb,
    p_daemon_token_hash TEXT DEFAULT NULL
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
BEGIN
    -- Purge any expired pairings
    DELETE FROM public.printer_pairings WHERE expires_at < NOW();

    INSERT INTO public.printer_pairings (
        device_code_hash,
        user_code,
        public_key,
        key_fingerprint,
        printer_name,
        model,
        capabilities,
        daemon_token_hash
    ) VALUES (
        p_device_code_hash,
        UPPER(replace(p_user_code, '-', '')),
        p_public_key,
        UPPER(p_key_fingerprint),
        p_printer_name,
        p_model,
        p_capabilities,
        p_daemon_token_hash
    );

    RETURN jsonb_build_object('success', true);
END;
$$;

-- 3. Update rpc_confirm_pairing to transfer auth_token_hash to printers table
CREATE OR REPLACE FUNCTION public.rpc_confirm_pairing(
    p_device_code_hash TEXT,
    p_join_code_hash TEXT
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_pairing RECORD;
    v_printer_id UUID;
BEGIN
    SELECT * INTO v_pairing
    FROM public.printer_pairings
    WHERE device_code_hash = p_device_code_hash
      AND status = 'approved_by_user'
      AND expires_at > NOW();

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Pairing not found or not approved by user.';
    END IF;

    -- Create permanent printer record
    INSERT INTO public.printers (
        owner_id,
        name,
        model,
        public_key,
        key_fingerprint,
        status,
        join_code_hash,
        auth_token_hash,
        capabilities
    ) VALUES (
        v_pairing.approved_by_user_id,
        v_pairing.printer_name,
        v_pairing.model,
        v_pairing.public_key,
        v_pairing.key_fingerprint,
        'online',
        p_join_code_hash,
        v_pairing.daemon_token_hash,
        v_pairing.capabilities
    ) RETURNING id INTO v_printer_id;

    -- Delete ephemeral pairing record (single use)
    DELETE FROM public.printer_pairings WHERE id = v_pairing.id;

    RETURN jsonb_build_object(
        'success', true,
        'printer_id', v_printer_id,
        'printer_name', v_pairing.printer_name
    );
END;
$$;

-- 4. Update rpc_claim_next_job to support token-based authentication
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
    -- Resolve printer identity: Token auth or JWT claim
    IF p_daemon_token IS NOT NULL AND p_printer_id IS NOT NULL THEN
        v_calculated_hash := encode(sha256(p_daemon_token::bytea), 'hex');
        SELECT id INTO v_daemon_printer_id
        FROM public.printers
        WHERE id = p_printer_id AND auth_token_hash = v_calculated_hash;

        IF v_daemon_printer_id IS NULL THEN
            RAISE EXCEPTION 'Unauthorized: Invalid printer daemon token.';
        END IF;
    ELSE
        -- Fall back to JWT authentication
        v_daemon_printer_id := public.get_authenticated_daemon_printer_id();
    END IF;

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

    -- Re-verify membership of job submitter
    SELECT * INTO v_member
    FROM public.printer_members
    WHERE printer_id = v_daemon_printer_id
      AND user_id = v_job.user_id
      AND status = 'active';

    IF NOT FOUND THEN
        UPDATE public.print_jobs
        SET status = 'cancelled'
        WHERE id = v_candidate_job_id;

        RETURN jsonb_build_object(
            'success', false,
            'reason', 'USER_NO_LONGER_ACTIVE_MEMBER',
            'job_id', v_candidate_job_id
        );
    END IF;

    -- Atomically assign 5-minute lease
    UPDATE public.print_jobs
    SET 
        status = 'claimed',
        claimed_at = NOW(),
        lease_expires_at = NOW() + INTERVAL '5 minutes'
    WHERE id = v_candidate_job_id;

    RETURN jsonb_build_object(
        'success', true,
        'job', jsonb_build_object(
            'id', v_job.id,
            'printer_id', v_job.printer_id,
            'wrapped_job_key', v_job.wrapped_job_key,
            'manifest_storage_path', v_job.manifest_storage_path,
            'file_storage_paths', v_job.file_storage_paths,
            'file_count', v_job.file_count,
            'total_cipher_bytes', v_job.total_cipher_bytes,
            'owner_snapshot_name', v_job.owner_snapshot_name,
            'owner_snapshot_phone', v_job.owner_snapshot_phone,
            'schema_version', v_job.schema_version,
            'key_version', v_job.key_version,
            'created_at', v_job.created_at
        )
    );
END;
$$;

-- 5. Update rpc_update_job_status to support token-based authentication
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
    -- Resolve printer identity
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

    -- Validate target status
    IF p_status NOT IN ('printing', 'printed', 'failed') THEN
        RAISE EXCEPTION 'Invalid status transition: %', p_status;
    END IF;

    -- Fetch and verify job ownership
    SELECT * INTO v_job FROM public.print_jobs WHERE id = p_job_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Job not found: %', p_job_id;
    END IF;

    IF v_job.printer_id <> v_daemon_printer_id THEN
        RAISE EXCEPTION 'Security error: You can only update jobs for your assigned printer.';
    END IF;

    -- Perform status update
    IF p_status = 'printing' THEN
        UPDATE public.print_jobs
        SET status = 'printing'
        WHERE id = p_job_id;
    ELSIF p_status = 'printed' THEN
        UPDATE public.print_jobs
        SET 
            status = 'printed',
            printed_at = NOW(),
            lease_expires_at = NULL
        WHERE id = p_job_id;
    ELSIF p_status = 'failed' THEN
        UPDATE public.print_jobs
        SET 
            status = 'failed',
            error_code = p_error_code,
            error_message = p_error_message,
            lease_expires_at = NULL
        WHERE id = p_job_id;
    END IF;

    RETURN jsonb_build_object('success', true, 'job_id', p_job_id, 'status', p_status);
END;
$$;

-- 6. Update rpc_heartbeat_printer to support token-based authentication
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

    RETURN jsonb_build_object('success', true, 'printer_id', v_daemon_printer_id, 'status', p_status, 'last_seen_at', NOW());
END;
$$;

-- Grant execution to anon and authenticated for pairing and token RPCs
GRANT EXECUTE ON FUNCTION public.rpc_start_pairing(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_poll_pairing(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_confirm_pairing(TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_claim_next_job(TEXT, UUID) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_update_job_status(UUID, TEXT, TEXT, TEXT, TEXT, UUID) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_heartbeat_printer(TEXT, TEXT, UUID) TO anon, authenticated;
