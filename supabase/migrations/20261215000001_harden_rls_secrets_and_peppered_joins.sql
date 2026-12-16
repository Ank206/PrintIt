-- Migration: 20261215000001_harden_rls_secrets_and_peppered_joins.sql
-- Description: DDR 0020 - Isolate printer_secrets, drop anon dev bypasses, lock down print-job-vault bucket,
--              add pepper_version + UNIQUE HMAC join index, and revoke public hash-accepting RPCs.

-- ============================================================================
-- 1. Create public.printer_secrets (Zero SELECT policies for anon/authenticated)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.printer_secrets (
    printer_id UUID PRIMARY KEY REFERENCES public.printers(id) ON DELETE CASCADE,
    join_code_hash TEXT NOT NULL,
    pepper_version INT NOT NULL DEFAULT 1,
    join_code_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    auth_token_hash TEXT,
    CONSTRAINT unique_pepper_join_hash UNIQUE (pepper_version, join_code_hash)
);

ALTER TABLE public.printer_secrets ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.printer_secrets FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.printer_secrets TO service_role;

-- Backfill existing printers if secret columns still exist on public.printers
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'printers' AND column_name = 'join_code_hash'
    ) THEN
        INSERT INTO public.printer_secrets (
            printer_id,
            join_code_hash,
            pepper_version,
            join_code_updated_at,
            auth_token_hash
        )
        SELECT
            p.id,
            CASE
                WHEN ROW_NUMBER() OVER (PARTITION BY p.join_code_hash ORDER BY p.created_at ASC) > 1
                    THEN p.join_code_hash || '-legacy-' || p.id::text
                ELSE p.join_code_hash
            END,
            1,
            COALESCE(p.join_code_updated_at, NOW()),
            p.auth_token_hash
        FROM public.printers p
        ON CONFLICT (printer_id) DO NOTHING;

        ALTER TABLE public.printers DROP COLUMN IF EXISTS join_code_hash;
        ALTER TABLE public.printers DROP COLUMN IF EXISTS join_code_updated_at;
        ALTER TABLE public.printers DROP COLUMN IF EXISTS auth_token_hash;
    END IF;
END $$;

-- ============================================================================
-- 2. Drop Over-Permissive Dev Policies & Restore Strict RLS
-- ============================================================================
DROP POLICY IF EXISTS "Public read printers" ON public.printers;
DROP POLICY IF EXISTS "Allow anon to view printers" ON public.printers;
DROP POLICY IF EXISTS "Public select jobs" ON public.print_jobs;
DROP POLICY IF EXISTS "Allow anon to view jobs" ON public.print_jobs;
DROP POLICY IF EXISTS "Public insert jobs" ON public.print_jobs;
DROP POLICY IF EXISTS "Public read profiles" ON public.profiles;

DROP POLICY IF EXISTS "Public upload print-job-vault" ON storage.objects;
DROP POLICY IF EXISTS "Public download print-job-vault" ON storage.objects;
DROP POLICY IF EXISTS "Allow uploads to print-job-vault" ON storage.objects;
DROP POLICY IF EXISTS "Allow downloads from print-job-vault" ON storage.objects;
DROP POLICY IF EXISTS "Allow deletes from print-job-vault" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated users can upload own job blobs" ON storage.objects;

-- Revoke broad anon table privileges granted in 20261012000004
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.printers FROM anon;
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.print_jobs FROM anon;
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.profiles FROM anon;
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.printer_members FROM anon;

-- Grant strictly scoped table privileges to authenticated (enforced by RLS)
GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.profiles TO authenticated;
GRANT SELECT, UPDATE, DELETE ON public.printers TO authenticated;
GRANT SELECT, DELETE ON public.printer_members TO authenticated;
GRANT SELECT ON public.print_jobs TO authenticated;
GRANT SELECT ON public.printer_events TO authenticated;

-- Ensure authenticated users only have strictly scoped Storage INSERT (bucket stays private for SELECT/DELETE)
CREATE POLICY "Authenticated users can upload own job blobs"
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
    bucket_id = 'print-job-vault'
    AND (storage.foldername(name))[1] = 'jobs'
    AND (storage.foldername(name))[2] = auth.uid()::text
);

-- Allow users to withdraw their own pending join request if local fingerprint check fails
DROP POLICY IF EXISTS "Users can withdraw own pending membership" ON public.printer_members;
CREATE POLICY "Users can withdraw own pending membership"
ON public.printer_members FOR DELETE TO authenticated
USING (user_id = auth.uid() AND status = 'pending_approval');

GRANT DELETE ON public.printer_members TO authenticated;

-- ============================================================================
-- 3. Lock Down rpc_submit_print_job (Authenticated Only, No Owner Fallback)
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
    v_user_id UUID;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required to submit print jobs.';
    END IF;

    SELECT * INTO v_printer FROM public.printers WHERE id = p_printer_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Target printer not found.';
    END IF;
    IF v_printer.status = 'paused' THEN
        RAISE EXCEPTION 'Target printer is currently paused by the owner.';
    END IF;

    IF p_key_version <> v_printer.key_version THEN
        RAISE EXCEPTION 'Key version mismatch: printer key has rotated (used: %, active: %). Please rejoin printer.',
            p_key_version, v_printer.key_version;
    END IF;

    IF NOT (p_schema_version = ANY(v_printer.supported_schemas)) THEN
        RAISE EXCEPTION 'Schema version % is not supported by target printer.', p_schema_version;
    END IF;

    IF v_printer.owner_id <> v_user_id THEN
        SELECT * INTO v_member
        FROM public.printer_members
        WHERE printer_id = p_printer_id AND user_id = v_user_id;

        IF NOT FOUND OR v_member.status <> 'active' THEN
            RAISE EXCEPTION 'Unauthorized: User is not an active member of this printer.';
        END IF;
    END IF;

    SELECT count(*) INTO v_pending_count
    FROM public.print_jobs
    WHERE user_id = v_user_id AND status = 'pending';

    IF v_pending_count >= 10 THEN
        RAISE EXCEPTION 'Queue limit reached: You have pending jobs awaiting printing.';
    END IF;

    v_file_count := cardinality(p_file_storage_paths);
    IF v_file_count < 1 OR v_file_count > 4 THEN
        RAISE EXCEPTION 'File count must be between 1 and 4 files.';
    END IF;

    IF p_total_cipher_bytes > (100 * 1024 * 1024) THEN
        RAISE EXCEPTION 'Total job payload exceeds the 100 MB limit.';
    END IF;

    v_expected_prefix := 'jobs/' || v_user_id::text || '/';
    IF NOT (p_manifest_storage_path LIKE v_expected_prefix || '%') THEN
        RAISE EXCEPTION 'Security error: manifest path must sit under your user folder.';
    END IF;

    FOREACH v_path IN ARRAY p_file_storage_paths LOOP
        IF NOT (v_path LIKE v_expected_prefix || '%') THEN
            RAISE EXCEPTION 'Security error: storage path must sit under your user folder.';
        END IF;
    END LOOP;

    SELECT * INTO v_profile FROM public.profiles WHERE id = v_user_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Profile setup required before submitting print jobs.';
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
        v_user_id,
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

REVOKE EXECUTE ON FUNCTION public.rpc_submit_print_job(UUID, INT, INT, TEXT, TEXT, TEXT[], BIGINT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_submit_print_job(UUID, INT, INT, TEXT, TEXT, TEXT[], BIGINT, BOOLEAN) TO authenticated;

-- ============================================================================
-- 4. Revoke Public Hash-Accepting RPCs & Add Service-Role Internal RPCs
-- ============================================================================
REVOKE ALL ON FUNCTION public.rpc_confirm_pairing(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rpc_rotate_join_code(UUID, TEXT) FROM PUBLIC, anon, authenticated;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'rpc_request_join_printer' AND pronargs = 2) THEN
        REVOKE ALL ON FUNCTION public.rpc_request_join_printer(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_proc WHERE proname = 'rpc_request_join_printer' AND pronargs = 3) THEN
        REVOKE ALL ON FUNCTION public.rpc_request_join_printer(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
    END IF;
END $$;

-- Service-role-only: Confirm pairing (called by confirm-pairing Edge Function)
CREATE OR REPLACE FUNCTION public.rpc_internal_confirm_pairing(
    p_device_code_hash TEXT,
    p_join_code_hmac TEXT,
    p_pepper_version INT DEFAULT 1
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
        RAISE EXCEPTION 'Pairing not yet approved by owner or expired.';
    END IF;

    INSERT INTO public.printers (
        owner_id,
        name,
        model,
        public_key,
        key_fingerprint,
        capabilities,
        status
    ) VALUES (
        v_pairing.approved_by_user_id,
        v_pairing.printer_name,
        v_pairing.model,
        v_pairing.public_key,
        v_pairing.key_fingerprint,
        v_pairing.capabilities,
        'online'
    ) RETURNING id INTO v_printer_id;

    INSERT INTO public.printer_secrets (
        printer_id,
        join_code_hash,
        pepper_version,
        auth_token_hash
    ) VALUES (
        v_printer_id,
        p_join_code_hmac,
        p_pepper_version,
        v_pairing.daemon_token_hash
    );

    DELETE FROM public.printer_pairings WHERE id = v_pairing.id;

    RETURN jsonb_build_object(
        'success', true,
        'printer_id', v_printer_id
    );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_internal_confirm_pairing(TEXT, TEXT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_internal_confirm_pairing(TEXT, TEXT, INT) TO service_role;

-- Service-role-only: Join printer via peppered HMAC candidates (called by join-printer Edge Function)
CREATE OR REPLACE FUNCTION public.rpc_internal_request_join(
    p_user_id UUID,
    p_candidates JSONB,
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
    SELECT COUNT(*) INTO v_failed_attempts
    FROM public.join_code_attempts
    WHERE success = FALSE
      AND attempted_at > (NOW() - INTERVAL '15 minutes')
      AND (
          (user_id IS NOT NULL AND user_id = p_user_id) OR
          (p_ip_address IS NOT NULL AND ip_address = p_ip_address)
      );

    IF v_failed_attempts >= 5 THEN
        RAISE EXCEPTION 'Rate limit exceeded: Too many failed join attempts. Please wait 15 minutes before retrying.';
    END IF;

    SELECT p.* INTO v_printer
    FROM public.printer_secrets ps
    JOIN public.printers p ON p.id = ps.printer_id
    WHERE EXISTS (
        SELECT 1
        FROM jsonb_to_recordset(p_candidates) AS c(pepper_version INT, join_code_hash TEXT)
        WHERE c.pepper_version = ps.pepper_version
          AND c.join_code_hash = ps.join_code_hash
    )
    LIMIT 1;

    IF NOT FOUND THEN
        INSERT INTO public.join_code_attempts (user_id, ip_address, success)
        VALUES (p_user_id, p_ip_address, FALSE);

        RAISE EXCEPTION 'Invalid join code or printer not found.';
    END IF;

    INSERT INTO public.join_code_attempts (user_id, ip_address, success)
    VALUES (p_user_id, p_ip_address, TRUE);

    IF v_printer.owner_id = p_user_id THEN
        RETURN jsonb_build_object(
            'status', 'already_active',
            'printer_id', v_printer.id,
            'printer_name', v_printer.name,
            'public_key', v_printer.public_key,
            'key_fingerprint', v_printer.key_fingerprint
        );
    END IF;

    SELECT * INTO v_member
    FROM public.printer_members
    WHERE printer_id = v_printer.id AND user_id = p_user_id;

    IF FOUND THEN
        IF v_member.status = 'active' THEN
            RETURN jsonb_build_object(
                'status', 'already_active',
                'printer_id', v_printer.id,
                'printer_name', v_printer.name,
                'public_key', v_printer.public_key,
                'key_fingerprint', v_printer.key_fingerprint
            );
        ELSIF v_member.status = 'pending_approval' THEN
            RETURN jsonb_build_object(
                'status', 'already_pending',
                'printer_id', v_printer.id,
                'printer_name', v_printer.name,
                'public_key', v_printer.public_key,
                'key_fingerprint', v_printer.key_fingerprint
            );
        ELSE
            UPDATE public.printer_members
            SET status = 'pending_approval',
                requested_at = NOW(),
                pinned_key_fingerprint = v_printer.key_fingerprint
            WHERE id = v_member.id;

            RETURN jsonb_build_object(
                'status', 'requested',
                'printer_id', v_printer.id,
                'printer_name', v_printer.name,
                'public_key', v_printer.public_key,
                'key_fingerprint', v_printer.key_fingerprint
            );
        END IF;
    END IF;

    INSERT INTO public.printer_members (
        printer_id,
        user_id,
        status,
        pinned_key_fingerprint
    ) VALUES (
        v_printer.id,
        p_user_id,
        'pending_approval',
        v_printer.key_fingerprint
    );

    RETURN jsonb_build_object(
        'status', 'requested',
        'printer_id', v_printer.id,
        'printer_name', v_printer.name,
        'public_key', v_printer.public_key,
        'key_fingerprint', v_printer.key_fingerprint
    );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_internal_request_join(UUID, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_internal_request_join(UUID, JSONB, TEXT) TO service_role;

-- Service-role-only: Rotate join code HMAC (called by rotate-join-code Edge Function)
CREATE OR REPLACE FUNCTION public.rpc_internal_rotate_join_code(
    p_printer_id UUID,
    p_new_join_code_hmac TEXT,
    p_pepper_version INT DEFAULT 1
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
BEGIN
    UPDATE public.printer_secrets
    SET join_code_hash = p_new_join_code_hmac,
        pepper_version = p_pepper_version,
        join_code_updated_at = NOW()
    WHERE printer_id = p_printer_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Printer secrets record not found for printer %.', p_printer_id;
    END IF;

    RETURN jsonb_build_object('success', true, 'pepper_version', p_pepper_version);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_internal_rotate_join_code(UUID, TEXT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_internal_rotate_join_code(UUID, TEXT, INT) TO service_role;

-- ============================================================================
-- 5. Update Daemon Token RPCs to Read From public.printer_secrets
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
    v_job RECORD;
    v_calculated_hash TEXT;
BEGIN
    IF p_daemon_token IS NOT NULL AND p_printer_id IS NOT NULL THEN
        v_calculated_hash := encode(sha256(p_daemon_token::bytea), 'hex');
        SELECT printer_id INTO v_daemon_printer_id
        FROM public.printer_secrets
        WHERE printer_id = p_printer_id AND auth_token_hash = v_calculated_hash;

        IF v_daemon_printer_id IS NULL THEN
            RAISE EXCEPTION 'Unauthorized: Invalid printer daemon token.';
        END IF;
    ELSE
        v_daemon_printer_id := public.get_authenticated_daemon_printer_id();
    END IF;

    SELECT * INTO v_job
    FROM public.print_jobs
    WHERE printer_id = v_daemon_printer_id
      AND status = 'pending'
    ORDER BY created_at ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'message', 'No pending jobs');
    END IF;

    IF v_job.user_id <> (SELECT owner_id FROM public.printers WHERE id = v_daemon_printer_id) THEN
        IF NOT EXISTS (
            SELECT 1 FROM public.printer_members
            WHERE printer_id = v_daemon_printer_id AND user_id = v_job.user_id AND status = 'active'
        ) THEN
            UPDATE public.print_jobs
            SET status = 'cancelled', error_message = 'Sender membership revoked'
            WHERE id = v_job.id;
            RETURN jsonb_build_object('success', false, 'message', 'Job skipped (revoked member)');
        END IF;
    END IF;

    UPDATE public.print_jobs
    SET
        status = 'claimed',
        claimed_at = NOW(),
        lease_expires_at = NOW() + INTERVAL '5 minutes'
    WHERE id = v_job.id;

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
            'wrapped_job_key', v_job.wrapped_job_key,
            'manifest_storage_path', v_job.manifest_storage_path,
            'file_storage_paths', v_job.file_storage_paths,
            'file_count', v_job.file_count,
            'total_cipher_bytes', v_job.total_cipher_bytes
        )
    );
END;
$$;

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
        SELECT printer_id INTO v_daemon_printer_id
        FROM public.printer_secrets
        WHERE printer_id = p_printer_id AND auth_token_hash = v_calculated_hash;

        IF v_daemon_printer_id IS NULL THEN
            RAISE EXCEPTION 'Unauthorized: Invalid printer daemon token.';
        END IF;
    ELSE
        v_daemon_printer_id := public.get_authenticated_daemon_printer_id();
    END IF;

    IF p_status NOT IN ('printing', 'printed', 'failed') THEN
        RAISE EXCEPTION 'Invalid status transition: %', p_status;
    END IF;

    SELECT * INTO v_job FROM public.print_jobs WHERE id = p_job_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Job not found: %', p_job_id;
    END IF;

    IF v_job.printer_id <> v_daemon_printer_id THEN
        RAISE EXCEPTION 'Security error: You can only update jobs for your assigned printer.';
    END IF;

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
        SELECT printer_id INTO v_daemon_printer_id
        FROM public.printer_secrets
        WHERE printer_id = p_printer_id AND auth_token_hash = v_calculated_hash;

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

-- Include 'failed' in terminal storage cleanup trigger
CREATE OR REPLACE FUNCTION public.handle_job_terminal_cleanup()
RETURNS TRIGGER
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
-- 6. Owner Member Management RPCs (Reject + List Pending/Active Members)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.rpc_reject_member(p_membership_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_member RECORD;
    v_printer RECORD;
BEGIN
    SELECT * INTO v_member FROM public.printer_members WHERE id = p_membership_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Membership record not found.';
    END IF;

    SELECT * INTO v_printer FROM public.printers WHERE id = v_member.printer_id AND owner_id = auth.uid();
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unauthorized: only printer owner can reject members.';
    END IF;

    UPDATE public.printer_members
    SET status = 'rejected'
    WHERE id = p_membership_id;

    RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_list_printer_members(p_printer_id UUID)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_printer RECORD;
    v_rows JSONB;
BEGIN
    SELECT * INTO v_printer FROM public.printers WHERE id = p_printer_id AND owner_id = auth.uid();
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Unauthorized: only printer owner can view member management list.';
    END IF;

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'id', pm.id,
                'printer_id', pm.printer_id,
                'user_id', pm.user_id,
                'status', pm.status,
                'pinned_key_fingerprint', pm.pinned_key_fingerprint,
                'requested_at', pm.requested_at,
                'approved_at', pm.approved_at,
                'username', pr.username,
                'display_name', pr.display_name
            )
            ORDER BY
                CASE WHEN pm.status = 'pending_approval' THEN 0 ELSE 1 END,
                pm.requested_at DESC
        ),
        '[]'::jsonb
    )
    INTO v_rows
    FROM public.printer_members pm
    JOIN public.profiles pr ON pr.id = pm.user_id
    WHERE pm.printer_id = p_printer_id
      AND pm.status IN ('pending_approval', 'active');

    RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_reject_member(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_reject_member(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.rpc_list_printer_members(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_list_printer_members(UUID) TO authenticated;

-- ============================================================================
-- 7. Harden Pairing Approval & Drop Stale Overloaded RPC Signatures
-- ============================================================================
DROP FUNCTION IF EXISTS public.rpc_start_pairing(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB);
DROP FUNCTION IF EXISTS public.rpc_claim_next_job();
DROP FUNCTION IF EXISTS public.rpc_update_job_status(UUID, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.rpc_heartbeat_printer(TEXT);

-- Require authenticated owner for rpc_get_pairing_info and rpc_approve_pairing (no anon fallback)
CREATE OR REPLACE FUNCTION public.rpc_get_pairing_info(p_user_code TEXT)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_pairing RECORD;
BEGIN
    IF auth.uid() IS NULL THEN
        RAISE EXCEPTION 'Authentication required to inspect pairing requests.';
    END IF;

    SELECT * INTO v_pairing
    FROM public.printer_pairings
    WHERE user_code = UPPER(replace(p_user_code, '-', ''))
      AND status = 'pending'
      AND expires_at > NOW();

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Pairing code not found or expired.';
    END IF;

    RETURN jsonb_build_object(
        'printer_name', v_pairing.printer_name,
        'model', v_pairing.model,
        'fingerprint', v_pairing.key_fingerprint
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.rpc_approve_pairing(p_user_code TEXT)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_pairing RECORD;
    v_user_id UUID;
BEGIN
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'Authentication required to approve a printer.';
    END IF;

    SELECT * INTO v_pairing
    FROM public.printer_pairings
    WHERE user_code = UPPER(replace(p_user_code, '-', ''))
      AND status = 'pending'
      AND expires_at > NOW();

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Pairing code not found or expired.';
    END IF;

    UPDATE public.printer_pairings
    SET
        status = 'approved_by_user',
        approved_by_user_id = v_user_id
    WHERE id = v_pairing.id;

    RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_get_pairing_info(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_get_pairing_info(TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.rpc_approve_pairing(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_approve_pairing(TEXT) TO authenticated;

-- ============================================================================
-- 8. Break Circular RLS Recursion Between printers & printer_members (42P17)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.is_current_user_printer_member(p_printer_id UUID)
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public
LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.printer_members
        WHERE printer_id = p_printer_id
          AND user_id = auth.uid()
          AND status IN ('active', 'pending_approval')
    );
$$;

CREATE OR REPLACE FUNCTION public.is_current_user_printer_owner(p_printer_id UUID)
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public
LANGUAGE sql STABLE AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.printers
        WHERE id = p_printer_id
          AND owner_id = auth.uid()
    );
$$;

REVOKE ALL ON FUNCTION public.is_current_user_printer_member(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_current_user_printer_member(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.is_current_user_printer_owner(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_current_user_printer_owner(UUID) TO authenticated;

DROP POLICY IF EXISTS "Members can view joined printers" ON public.printers;
CREATE POLICY "Members can view joined printers"
ON public.printers FOR SELECT TO authenticated
USING (public.is_current_user_printer_member(id));

DROP POLICY IF EXISTS "Owners can view all printer members" ON public.printer_members;
CREATE POLICY "Owners can view all printer members"
ON public.printer_members FOR SELECT TO authenticated
USING (public.is_current_user_printer_owner(printer_id));

DROP POLICY IF EXISTS "Owners can update memberships" ON public.printer_members;
CREATE POLICY "Owners can update memberships"
ON public.printer_members FOR UPDATE TO authenticated
USING (public.is_current_user_printer_owner(printer_id))
WITH CHECK (public.is_current_user_printer_owner(printer_id));
