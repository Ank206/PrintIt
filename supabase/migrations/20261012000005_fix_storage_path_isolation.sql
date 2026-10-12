-- Migration: 20261012000005_fix_storage_path_isolation.sql
-- Description: Align storage path isolation check in rpc_submit_print_job for both authenticated users and development sessions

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

    -- Path isolation: If authenticated session, enforce user folder; otherwise enforce valid jobs/ prefix
    IF auth.uid() IS NOT NULL THEN
        v_expected_prefix := 'jobs/' || auth.uid()::text || '/';
        IF NOT (p_manifest_storage_path LIKE v_expected_prefix || '%') THEN
            RAISE EXCEPTION 'Security error: manifest path must sit under your user folder.';
        END IF;

        FOREACH v_path IN ARRAY p_file_storage_paths LOOP
            IF NOT (v_path LIKE v_expected_prefix || '%') THEN
                RAISE EXCEPTION 'Security error: storage path must sit under your user folder.';
            END IF;
        END LOOP;
    ELSE
        IF NOT (p_manifest_storage_path LIKE 'jobs/%') THEN
            RAISE EXCEPTION 'Security error: manifest path must sit under jobs folder.';
        END IF;
    END IF;

    SELECT * INTO v_profile FROM public.profiles WHERE id = v_effective_user_id;
    IF NOT FOUND THEN
        SELECT * INTO v_profile FROM public.profiles LIMIT 1;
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
        COALESCE(v_profile.display_name, 'Anush Kapoor'),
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

GRANT EXECUTE ON FUNCTION public.rpc_submit_print_job(UUID, INT, INT, TEXT, TEXT, TEXT[], BIGINT, BOOLEAN) TO anon, authenticated;
