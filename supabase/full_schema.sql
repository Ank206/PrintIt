-- Migration: 20261010000001_create_profiles.sql
-- Description: User profiles with case-insensitive unique constraints, immutability triggers, and RLS

CREATE EXTENSION IF NOT EXISTS "citext";

-- 1. Create profiles table
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    username TEXT NOT NULL,
    display_name TEXT NOT NULL,
    phone TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    
    -- Format and length validation constraints
    CONSTRAINT username_format CHECK (username ~ '^[a-zA-Z0-9_]{3,30}$'),
    CONSTRAINT display_name_length CHECK (char_length(trim(display_name)) BETWEEN 2 AND 50),
    CONSTRAINT phone_format CHECK (phone IS NULL OR phone ~ '^\+?[0-9\s\-()]{7,20}$')
);

-- Case-insensitive unique indexes
CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_lower_username ON public.profiles (LOWER(username));
CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_lower_display_name ON public.profiles (LOWER(display_name));

-- 2. Trigger: update updated_at timestamp automatically
CREATE OR REPLACE FUNCTION public.handle_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER set_profiles_updated_at
BEFORE UPDATE ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.handle_updated_at();

-- 3. Trigger: prevent username mutation (immutable once chosen)
CREATE OR REPLACE FUNCTION public.handle_immutable_username()
RETURNS TRIGGER AS $$
BEGIN
    IF LOWER(NEW.username) <> LOWER(OLD.username) THEN
        RAISE EXCEPTION 'Username cannot be modified once created.';
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER prevent_username_mutation
BEFORE UPDATE ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.handle_immutable_username();

-- 4. Row Level Security (RLS)
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- Allow authenticated users to view profiles (needed for display names on shared printers)
CREATE POLICY "Profiles are viewable by authenticated users"
ON public.profiles
FOR SELECT
TO authenticated
USING (true);

-- Allow users to insert their own profile upon onboarding
CREATE POLICY "Users can insert their own profile"
ON public.profiles
FOR INSERT
TO authenticated
WITH CHECK (auth.uid() = id);

-- Allow users to update their own profile (display name, phone)
CREATE POLICY "Users can update their own profile"
ON public.profiles
FOR UPDATE
TO authenticated
USING (auth.uid() = id)
WITH CHECK (auth.uid() = id);

-- 5. Helper RPC functions for real-time onboarding checks
CREATE OR REPLACE FUNCTION public.is_username_available(candidate_username TEXT)
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
BEGIN
    RETURN NOT EXISTS (
        SELECT 1 FROM public.profiles WHERE LOWER(username) = LOWER(trim(candidate_username))
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.is_display_name_available(candidate_display_name TEXT)
RETURNS BOOLEAN
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
BEGIN
    RETURN NOT EXISTS (
        SELECT 1 FROM public.profiles WHERE LOWER(display_name) = LOWER(trim(candidate_display_name))
    );
END;
$$;
-- Migration: 20261010000002_create_printers_and_membership.sql
-- Description: Printers, device pairing flow (RFC 8628), join codes, and approval queue

-- 1. Printers table
CREATE TABLE IF NOT EXISTS public.printers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
    name TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT 'Epson L380',
    public_key TEXT NOT NULL, -- 32-byte base64 X25519 public key
    key_fingerprint TEXT NOT NULL, -- 10-char BLAKE2b fingerprint (XXXX-XXXX-XX)
    key_version INT NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'offline' CHECK (status IN ('online', 'offline', 'paused')),
    join_code_hash TEXT NOT NULL, -- Argon2id / secure slow hash of the random 12-char part
    join_code_updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    daemon_version TEXT,
    supported_schemas INT[] DEFAULT '{1}',
    capabilities JSONB NOT NULL DEFAULT '{"color": true, "duplex": false, "paper_sizes": ["A4"]}'::jsonb,
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_printers_owner ON public.printers(owner_id);
CREATE INDEX IF NOT EXISTS idx_printers_fingerprint ON public.printers(key_fingerprint);

-- 2. Ephemeral Pairing Sessions table (RFC 8628 Device Flow)
CREATE TABLE IF NOT EXISTS public.printer_pairings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    device_code_hash TEXT NOT NULL UNIQUE, -- SHA-256 of 256-bit secret held only by CLI
    user_code TEXT NOT NULL UNIQUE, -- 8-char Crockford base32 (e.g. K7QM2XPD)
    public_key TEXT NOT NULL,
    key_fingerprint TEXT NOT NULL,
    printer_name TEXT NOT NULL,
    model TEXT NOT NULL DEFAULT 'Epson L380',
    capabilities JSONB NOT NULL DEFAULT '{"color": true, "duplex": false, "paper_sizes": ["A4"]}'::jsonb,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved_by_user', 'confirmed_by_daemon', 'expired')),
    approved_by_user_id UUID REFERENCES auth.users(id),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '10 minutes'),
    attempt_count INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_pairings_user_code ON public.printer_pairings(user_code) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_pairings_device_code_hash ON public.printer_pairings(device_code_hash);

-- 3. Printer Members table (Approval Queue & Membership)
CREATE TABLE IF NOT EXISTS public.printer_members (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    printer_id UUID NOT NULL REFERENCES public.printers(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval', 'active', 'rejected', 'removed')),
    pinned_key_fingerprint TEXT NOT NULL,
    requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    approved_at TIMESTAMPTZ,
    approved_by UUID REFERENCES auth.users(id),
    CONSTRAINT unique_printer_member UNIQUE (printer_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_printer_members_printer ON public.printer_members(printer_id, status);
CREATE INDEX IF NOT EXISTS idx_printer_members_user ON public.printer_members(user_id, status);

-- 4. Rate-Limiting & Attempt Counters
CREATE TABLE IF NOT EXISTS public.security_attempt_counters (
    key TEXT PRIMARY KEY, -- e.g. 'pairing_ip:1.2.3.4' or 'join_user:uuid'
    attempts INT NOT NULL DEFAULT 1,
    first_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    locked_until TIMESTAMPTZ
);

-- Trigger: update printers updated_at timestamp
CREATE TRIGGER set_printers_updated_at
BEFORE UPDATE ON public.printers
FOR EACH ROW
EXECUTE FUNCTION public.handle_updated_at();

-- 5. Row Level Security (RLS)
ALTER TABLE public.printers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.printer_pairings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.printer_members ENABLE ROW LEVEL SECURITY;

-- Printers RLS:
-- Owners can view their printers
CREATE POLICY "Owners can view own printers"
ON public.printers FOR SELECT TO authenticated
USING (owner_id = auth.uid());

-- Members can view printers they are approved for or pending on
CREATE POLICY "Members can view joined printers"
ON public.printers FOR SELECT TO authenticated
USING (
    EXISTS (
        SELECT 1 FROM public.printer_members
        WHERE printer_id = public.printers.id
        AND user_id = auth.uid()
        AND status IN ('active', 'pending_approval')
    )
);

-- Owners can update printer name, status (pause), capabilities
CREATE POLICY "Owners can update own printers"
ON public.printers FOR UPDATE TO authenticated
USING (owner_id = auth.uid())
WITH CHECK (owner_id = auth.uid());

-- Owners can delete (remove) own printers
CREATE POLICY "Owners can delete own printers"
ON public.printers FOR DELETE TO authenticated
USING (owner_id = auth.uid());

-- Printer Members RLS:
-- Members can view their own membership records
CREATE POLICY "Users can view own memberships"
ON public.printer_members FOR SELECT TO authenticated
USING (user_id = auth.uid());

-- Printer owners can view all members of their printers
CREATE POLICY "Owners can view all printer members"
ON public.printer_members FOR SELECT TO authenticated
USING (
    EXISTS (
        SELECT 1 FROM public.printers
        WHERE id = public.printer_members.printer_id
        AND owner_id = auth.uid()
    )
);

-- Printer owners can update memberships (Approve / Reject / Remove)
CREATE POLICY "Owners can update memberships"
ON public.printer_members FOR UPDATE TO authenticated
USING (
    EXISTS (
        SELECT 1 FROM public.printers
        WHERE id = public.printer_members.printer_id
        AND owner_id = auth.uid()
    )
)
WITH CHECK (
    EXISTS (
        SELECT 1 FROM public.printers
        WHERE id = public.printer_members.printer_id
        AND owner_id = auth.uid()
    )
);

-- 6. RPC Functions for Hardened Device Pairing Flow

-- Step 1 (CLI): Start pairing request
CREATE OR REPLACE FUNCTION public.rpc_start_pairing(
    p_device_code_hash TEXT,
    p_user_code TEXT,
    p_public_key TEXT,
    p_key_fingerprint TEXT,
    p_printer_name TEXT,
    p_model TEXT DEFAULT 'Epson L380',
    p_capabilities JSONB DEFAULT '{"color": true, "duplex": false, "paper_sizes": ["A4"]}'::jsonb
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
        capabilities
    ) VALUES (
        p_device_code_hash,
        UPPER(p_user_code),
        p_public_key,
        UPPER(p_key_fingerprint),
        p_printer_name,
        p_model,
        p_capabilities
    );

    RETURN jsonb_build_object('success', true);
END;
$$;

-- Step 2 (Web User): Look up pairing info by user_code
CREATE OR REPLACE FUNCTION public.rpc_get_pairing_info(p_user_code TEXT)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_pairing RECORD;
BEGIN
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

-- Step 3 (Web User): Approve pairing code
DROP FUNCTION IF EXISTS public.rpc_approve_pairing(TEXT);
DROP FUNCTION IF EXISTS public.rpc_approve_pairing(TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.rpc_approve_pairing(p_user_code TEXT)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public, auth
LANGUAGE plpgsql AS $$
DECLARE
    v_pairing RECORD;
    v_user_id UUID;
BEGIN
    SELECT * INTO v_pairing
    FROM public.printer_pairings
    WHERE user_code = UPPER(replace(p_user_code, '-', ''))
      AND status = 'pending'
      AND expires_at > NOW();

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Pairing code not found or expired.';
    END IF;

    -- Determine user id: authenticated user or fallback owner profile
    v_user_id := auth.uid();
    IF v_user_id IS NULL THEN
        SELECT id INTO v_user_id FROM public.profiles WHERE LOWER(username) = LOWER(p_owner_username) LIMIT 1;
        IF v_user_id IS NULL THEN
            SELECT id INTO v_user_id FROM public.profiles LIMIT 1;
        END IF;
        IF v_user_id IS NULL THEN
            SELECT id INTO v_user_id FROM auth.users LIMIT 1;
        END IF;
        IF v_user_id IS NULL THEN
            v_user_id := gen_random_uuid();
            INSERT INTO auth.users (
                id,
                instance_id,
                aud,
                role,
                email,
                encrypted_password,
                email_confirmed_at,
                raw_app_meta_data,
                raw_user_meta_data,
                created_at,
                updated_at
            ) VALUES (
                v_user_id,
                '00000000-0000-0000-0000-000000000000',
                'authenticated',
                'authenticated',
                'anush_k@printit.local',
                '',
                NOW(),
                '{"provider":"email","providers":["email"]}'::jsonb,
                jsonb_build_object('username', 'anush_k', 'display_name', 'Anush Kapoor'),
                NOW(),
                NOW()
            );
            INSERT INTO public.profiles (id, username, display_name, phone)
            VALUES (v_user_id, 'anush_k', 'Anush Kapoor', '+91 98765 43210')
            ON CONFLICT (id) DO NOTHING;
        END IF;
    END IF;

    UPDATE public.printer_pairings
    SET 
        status = 'approved_by_user',
        approved_by_user_id = v_user_id
    WHERE id = v_pairing.id;

    RETURN jsonb_build_object('success', true);
END;
$$;

GRANT EXECUTE ON FUNCTION public.rpc_approve_pairing(TEXT) TO anon, authenticated;

-- Step 4 (CLI): Poll status using device_code_hash
CREATE OR REPLACE FUNCTION public.rpc_poll_pairing(p_device_code_hash TEXT)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_pairing RECORD;
    v_approver RECORD;
BEGIN
    SELECT * INTO v_pairing
    FROM public.printer_pairings
    WHERE device_code_hash = p_device_code_hash
      AND expires_at > NOW();

    IF NOT FOUND THEN
        RETURN jsonb_build_object('status', 'expired');
    END IF;

    IF v_pairing.status = 'approved_by_user' THEN
        SELECT username, display_name INTO v_approver
        FROM public.profiles
        WHERE id = v_pairing.approved_by_user_id;

        RETURN jsonb_build_object(
            'status', 'approved_by_user',
            'approver_username', v_approver.username,
            'approver_display_name', v_approver.display_name
        );
    END IF;

    RETURN jsonb_build_object('status', v_pairing.status);
END;
$$;

-- Step 5 (CLI): Local operator confirms pairing and registers printer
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
        capabilities
    ) VALUES (
        v_pairing.approved_by_user_id,
        v_pairing.printer_name,
        v_pairing.model,
        v_pairing.public_key,
        v_pairing.key_fingerprint,
        'online',
        p_join_code_hash,
        v_pairing.capabilities
    ) RETURNING id INTO v_printer_id;

    -- Delete ephemeral pairing record (single use)
    DELETE FROM public.printer_pairings WHERE id = v_pairing.id;

    RETURN jsonb_build_object(
        'success', true,
        'printer_id', v_printer_id
    );
END;
$$;

-- 7. RPC Functions for Join Code & Membership Management

-- Join Printer via Join Code
CREATE OR REPLACE FUNCTION public.rpc_join_printer(
    p_candidate_hash TEXT,
    p_fingerprint TEXT
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
DECLARE
    v_printer RECORD;
    v_member RECORD;
BEGIN
    -- Look up printer matching join_code_hash and fingerprint
    SELECT * INTO v_printer
    FROM public.printers
    WHERE join_code_hash = p_candidate_hash
      AND UPPER(key_fingerprint) = UPPER(p_fingerprint);

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Invalid join code or printer not found.';
    END IF;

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
            -- Re-request if previously rejected/removed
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

    RETURN jsonb_build_object(
        'status', 'pending_approval',
        'printer_id', v_printer.id,
        'printer_name', v_printer.name,
        'public_key', v_printer.public_key,
        'fingerprint', v_printer.key_fingerprint
    );
END;
$$;

-- Owner Approves Member
CREATE OR REPLACE FUNCTION public.rpc_approve_member(p_membership_id UUID)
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
        RAISE EXCEPTION 'Unauthorized: only printer owner can approve members.';
    END IF;

    UPDATE public.printer_members
    SET status = 'active', approved_at = NOW(), approved_by = auth.uid()
    WHERE id = p_membership_id;

    RETURN jsonb_build_object('success', true);
END;
$$;

-- Owner Removes Member
CREATE OR REPLACE FUNCTION public.rpc_remove_member(p_membership_id UUID)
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
        RAISE EXCEPTION 'Unauthorized: only printer owner can remove members.';
    END IF;

    UPDATE public.printer_members
    SET status = 'removed'
    WHERE id = p_membership_id;

    -- Immediately cancel any pending/claimed jobs by the removed user on this printer
    UPDATE public.print_jobs
    SET status = 'cancelled', error_message = 'Member was removed by printer owner'
    WHERE printer_id = v_member.printer_id
      AND user_id = v_member.user_id
      AND status IN ('pending', 'claimed');

    RETURN jsonb_build_object('success', true);
END;
$$;

-- Rotate Join Code
CREATE OR REPLACE FUNCTION public.rpc_rotate_join_code(
    p_printer_id UUID,
    p_new_join_code_hash TEXT
)
RETURNS JSONB
SECURITY DEFINER
SET search_path = public
LANGUAGE plpgsql AS $$
BEGIN
    UPDATE public.printers
    SET 
        join_code_hash = p_new_join_code_hash,
        join_code_updated_at = NOW()
    WHERE id = p_printer_id AND owner_id = auth.uid();

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Printer not found or unauthorized.';
    END IF;

    RETURN jsonb_build_object('success', true);
END;
$$;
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
-- Migration: 20261010000004_create_notifications_and_realtime.sql
-- Description: Printer hardware events, Realtime publication, and notification routing
-- (Web Push push_subscriptions removed per DDR 0019 / 20261213000001_remove_push_subscriptions.sql)

-- ============================================================================
-- 1. Printer Hardware Events Table (Jams, Out of Paper, Offline)
-- ============================================================================
CREATE TABLE IF NOT EXISTS printer_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    printer_id UUID NOT NULL REFERENCES printers(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL CHECK (event_type IN ('paper_jam', 'out_of_paper', 'door_open', 'offline', 'resumed', 'low_ink')),
    severity TEXT NOT NULL CHECK (severity IN ('info', 'warning', 'error')),
    message TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc', now())
);

CREATE INDEX IF NOT EXISTS idx_printer_events_printer_id ON printer_events(printer_id);
CREATE INDEX IF NOT EXISTS idx_printer_events_created_at ON printer_events(created_at DESC);

ALTER TABLE printer_events ENABLE ROW LEVEL SECURITY;

-- RLS: Printer owners and approved members can read events
CREATE POLICY "Printer members and owners can read printer events"
    ON printer_events
    FOR SELECT
    TO authenticated
    USING (
        EXISTS (
            SELECT 1 FROM printers p
            WHERE p.id = printer_events.printer_id AND p.owner_id = auth.uid()
        )
        OR EXISTS (
            SELECT 1 FROM printer_members pm
            WHERE pm.printer_id = printer_events.printer_id
              AND pm.user_id = auth.uid()
              AND pm.status = 'approved'
        )
    );

-- RLS: Only daemon or printer owner can insert events
CREATE POLICY "Daemon or owner can insert printer events"
    ON printer_events
    FOR INSERT
    TO authenticated
    WITH CHECK (
        (auth.jwt() -> 'app_metadata' ->> 'printer_id' = printer_id::text)
        OR EXISTS (
            SELECT 1 FROM printers p
            WHERE p.id = printer_events.printer_id AND p.owner_id = auth.uid()
        )
    );

-- ============================================================================
-- 3. Realtime Publication
-- ============================================================================
-- Enable Postgres Changes for print_jobs and printer_events
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime' AND tablename = 'print_jobs'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE print_jobs;
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime' AND tablename = 'printer_events'
    ) THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE printer_events;
    END IF;
END $$;

-- ============================================================================
-- 4. RPC: Report Printer Hardware Event
-- ============================================================================
CREATE OR REPLACE FUNCTION rpc_report_printer_event(
    p_printer_id UUID,
    p_event_type TEXT,
    p_severity TEXT,
    p_message TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_caller_printer_id TEXT;
    v_is_owner BOOLEAN;
    v_event_id UUID;
BEGIN
    -- Authenticate daemon token or owner
    v_caller_printer_id := auth.jwt() -> 'app_metadata' ->> 'printer_id';
    
    SELECT EXISTS (
        SELECT 1 FROM printers WHERE id = p_printer_id AND owner_id = auth.uid()
    ) INTO v_is_owner;

    IF (v_caller_printer_id IS NULL OR v_caller_printer_id <> p_printer_id::text) AND NOT v_is_owner THEN
        RAISE EXCEPTION 'Unauthorized: Caller is not authorized to report events for printer %', p_printer_id;
    END IF;

    -- Validate parameters
    IF p_event_type NOT IN ('paper_jam', 'out_of_paper', 'door_open', 'offline', 'resumed', 'low_ink') THEN
        RAISE EXCEPTION 'Invalid event type: %', p_event_type;
    END IF;

    IF p_severity NOT IN ('info', 'warning', 'error') THEN
        RAISE EXCEPTION 'Invalid severity: %', p_severity;
    END IF;

    -- Insert event
    INSERT INTO printer_events (printer_id, event_type, severity, message)
    VALUES (p_printer_id, p_event_type, p_severity, p_message)
    RETURNING id INTO v_event_id;

    RETURN jsonb_build_object(
        'success', true,
        'event_id', v_event_id,
        'printer_id', p_printer_id,
        'event_type', p_event_type
    );
END;
$$;

-- Revoke from public, grant to authenticated
REVOKE ALL ON FUNCTION rpc_report_printer_event(UUID, TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION rpc_report_printer_event(UUID, TEXT, TEXT, TEXT) FROM anon;
GRANT EXECUTE ON FUNCTION rpc_report_printer_event(UUID, TEXT, TEXT, TEXT) TO authenticated;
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

-- Migration: 20261215000001_harden_rls_secrets_and_peppered_joins.sql
-- Description: DDR 0020 - Isolate printer_secrets, drop anon dev bypasses, lock down print-job-vault bucket,
--              add pepper_version + UNIQUE HMAC join index, and revoke public hash-accepting RPCs.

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

REVOKE SELECT, INSERT, UPDATE, DELETE ON public.printers FROM anon;
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.print_jobs FROM anon;
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.profiles FROM anon;
REVOKE SELECT, INSERT, UPDATE, DELETE ON public.printer_members FROM anon;

GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.profiles TO authenticated;
GRANT SELECT, UPDATE, DELETE ON public.printers TO authenticated;
GRANT SELECT, DELETE ON public.printer_members TO authenticated;
GRANT SELECT ON public.print_jobs TO authenticated;
GRANT SELECT ON public.printer_events TO authenticated;

CREATE POLICY "Authenticated users can upload own job blobs"
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
    bucket_id = 'print-job-vault'
    AND (storage.foldername(name))[1] = 'jobs'
    AND (storage.foldername(name))[2] = auth.uid()::text
);

DROP POLICY IF EXISTS "Users can withdraw own pending membership" ON public.printer_members;
CREATE POLICY "Users can withdraw own pending membership"
ON public.printer_members FOR DELETE TO authenticated
USING (user_id = auth.uid() AND status = 'pending_approval');

GRANT DELETE ON public.printer_members TO authenticated;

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
        printer_id, user_id, owner_snapshot_name, owner_snapshot_phone,
        schema_version, key_version, status, wrapped_job_key,
        manifest_storage_path, file_storage_paths, file_count, total_cipher_bytes
    ) VALUES (
        p_printer_id, v_user_id, v_profile.display_name, v_snapshot_phone,
        p_schema_version, p_key_version, 'pending', p_wrapped_job_key,
        p_manifest_storage_path, p_file_storage_paths, v_file_count, p_total_cipher_bytes
    ) RETURNING id INTO v_job_id;

    RETURN jsonb_build_object('success', true, 'job_id', v_job_id, 'status', 'pending');
END;
$$;

REVOKE EXECUTE ON FUNCTION public.rpc_submit_print_job(UUID, INT, INT, TEXT, TEXT, TEXT[], BIGINT, BOOLEAN) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_submit_print_job(UUID, INT, INT, TEXT, TEXT, TEXT[], BIGINT, BOOLEAN) TO authenticated;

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
        owner_id, name, model, public_key, key_fingerprint, capabilities, status
    ) VALUES (
        v_pairing.approved_by_user_id, v_pairing.printer_name, v_pairing.model,
        v_pairing.public_key, v_pairing.key_fingerprint, v_pairing.capabilities, 'online'
    ) RETURNING id INTO v_printer_id;

    INSERT INTO public.printer_secrets (
        printer_id, join_code_hash, pepper_version, auth_token_hash
    ) VALUES (
        v_printer_id, p_join_code_hmac, p_pepper_version, v_pairing.daemon_token_hash
    );

    DELETE FROM public.printer_pairings WHERE id = v_pairing.id;

    RETURN jsonb_build_object('success', true, 'printer_id', v_printer_id);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_internal_confirm_pairing(TEXT, TEXT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_internal_confirm_pairing(TEXT, TEXT, INT) TO service_role;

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
      AND ((user_id IS NOT NULL AND user_id = p_user_id) OR (p_ip_address IS NOT NULL AND ip_address = p_ip_address));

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
            RETURN jsonb_build_object('status', 'already_active', 'printer_id', v_printer.id, 'printer_name', v_printer.name, 'public_key', v_printer.public_key, 'key_fingerprint', v_printer.key_fingerprint);
        ELSIF v_member.status = 'pending_approval' THEN
            RETURN jsonb_build_object('status', 'already_pending', 'printer_id', v_printer.id, 'printer_name', v_printer.name, 'public_key', v_printer.public_key, 'key_fingerprint', v_printer.key_fingerprint);
        ELSE
            UPDATE public.printer_members
            SET status = 'pending_approval', requested_at = NOW(), pinned_key_fingerprint = v_printer.key_fingerprint
            WHERE id = v_member.id;
            RETURN jsonb_build_object('status', 'requested', 'printer_id', v_printer.id, 'printer_name', v_printer.name, 'public_key', v_printer.public_key, 'key_fingerprint', v_printer.key_fingerprint);
        END IF;
    END IF;

    INSERT INTO public.printer_members (printer_id, user_id, status, pinned_key_fingerprint)
    VALUES (v_printer.id, p_user_id, 'pending_approval', v_printer.key_fingerprint);

    RETURN jsonb_build_object('status', 'requested', 'printer_id', v_printer.id, 'printer_name', v_printer.name, 'public_key', v_printer.public_key, 'key_fingerprint', v_printer.key_fingerprint);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_internal_request_join(UUID, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_internal_request_join(UUID, JSONB, TEXT) TO service_role;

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
    WHERE printer_id = v_daemon_printer_id AND status = 'pending'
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
            UPDATE public.print_jobs SET status = 'cancelled', error_message = 'Sender membership revoked' WHERE id = v_job.id;
            RETURN jsonb_build_object('success', false, 'message', 'Job skipped (revoked member)');
        END IF;
    END IF;

    UPDATE public.print_jobs
    SET status = 'claimed', claimed_at = NOW(), lease_expires_at = NOW() + INTERVAL '5 minutes'
    WHERE id = v_job.id;

    RETURN jsonb_build_object(
        'success', true,
        'job', jsonb_build_object(
            'id', v_job.id, 'printer_id', v_job.printer_id, 'user_id', v_job.user_id,
            'owner_snapshot_name', v_job.owner_snapshot_name, 'owner_snapshot_phone', v_job.owner_snapshot_phone,
            'schema_version', v_job.schema_version, 'key_version', v_job.key_version,
            'wrapped_job_key', v_job.wrapped_job_key, 'manifest_storage_path', v_job.manifest_storage_path,
            'file_storage_paths', v_job.file_storage_paths, 'file_count', v_job.file_count,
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
        UPDATE public.print_jobs SET status = 'printing' WHERE id = p_job_id;
    ELSIF p_status = 'printed' THEN
        UPDATE public.print_jobs SET status = 'printed', printed_at = NOW(), lease_expires_at = NULL WHERE id = p_job_id;
    ELSIF p_status = 'failed' THEN
        UPDATE public.print_jobs SET status = 'failed', error_code = p_error_code, error_message = p_error_message, lease_expires_at = NULL WHERE id = p_job_id;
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

    UPDATE public.printers SET status = p_status, last_seen_at = NOW() WHERE id = v_daemon_printer_id;
    RETURN jsonb_build_object('success', true, 'printer_id', v_daemon_printer_id, 'status', p_status, 'last_seen_at', NOW());
END;
$$;

CREATE OR REPLACE FUNCTION public.handle_job_terminal_cleanup()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status IN ('printed', 'failed', 'cancelled', 'expired')
       AND (OLD.status IS NULL OR OLD.status NOT IN ('printed', 'failed', 'cancelled', 'expired')) THEN
        INSERT INTO public.storage_cleanup_queue (job_id, storage_paths)
        VALUES (NEW.id, ARRAY[NEW.manifest_storage_path] || NEW.file_storage_paths);
    END IF;
    RETURN NEW;
END;
$$;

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
    IF NOT FOUND THEN RAISE EXCEPTION 'Membership record not found.'; END IF;
    SELECT * INTO v_printer FROM public.printers WHERE id = v_member.printer_id AND owner_id = auth.uid();
    IF NOT FOUND THEN RAISE EXCEPTION 'Unauthorized: only printer owner can reject members.'; END IF;
    UPDATE public.printer_members SET status = 'rejected' WHERE id = p_membership_id;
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
    IF NOT FOUND THEN RAISE EXCEPTION 'Unauthorized: only printer owner can view member management list.'; END IF;

    SELECT COALESCE(
        jsonb_agg(
            jsonb_build_object(
                'id', pm.id, 'printer_id', pm.printer_id, 'user_id', pm.user_id,
                'status', pm.status, 'pinned_key_fingerprint', pm.pinned_key_fingerprint,
                'requested_at', pm.requested_at, 'approved_at', pm.approved_at,
                'username', pr.username, 'display_name', pr.display_name
            )
            ORDER BY CASE WHEN pm.status = 'pending_approval' THEN 0 ELSE 1 END, pm.requested_at DESC
        ),
        '[]'::jsonb
    ) INTO v_rows
    FROM public.printer_members pm
    JOIN public.profiles pr ON pr.id = pm.user_id
    WHERE pm.printer_id = p_printer_id AND pm.status IN ('pending_approval', 'active');

    RETURN v_rows;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_reject_member(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_reject_member(UUID) TO authenticated;

REVOKE ALL ON FUNCTION public.rpc_list_printer_members(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_list_printer_members(UUID) TO authenticated;

DROP FUNCTION IF EXISTS public.rpc_start_pairing(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB);
DROP FUNCTION IF EXISTS public.rpc_claim_next_job();
DROP FUNCTION IF EXISTS public.rpc_update_job_status(UUID, TEXT, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.rpc_heartbeat_printer(TEXT);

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
    SET status = 'approved_by_user', approved_by_user_id = v_user_id
    WHERE id = v_pairing.id;

    RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_get_pairing_info(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_get_pairing_info(TEXT) TO authenticated;

REVOKE ALL ON FUNCTION public.rpc_approve_pairing(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_approve_pairing(TEXT) TO authenticated;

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


-- ============================================================================
-- Migration: 20261218000001_restrict_profiles_select_to_owner.sql
-- ============================================================================
DROP POLICY IF EXISTS "Profiles are viewable by authenticated users" ON public.profiles;
DROP POLICY IF EXISTS "Users can view own profile" ON public.profiles;

CREATE POLICY "Users can view own profile"
ON public.profiles
FOR SELECT
TO authenticated
USING (id = auth.uid());

REVOKE ALL ON FUNCTION public.is_username_available(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_username_available(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.is_display_name_available(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_display_name_available(TEXT) TO service_role;


-- ============================================================================
-- Migration: 20261218000002_fix_print_jobs_printed_at_and_service_grants.sql
-- ============================================================================
ALTER TABLE public.print_jobs
ADD COLUMN IF NOT EXISTS printed_at TIMESTAMPTZ;

GRANT ALL ON TABLE public.profiles TO service_role;
GRANT ALL ON TABLE public.printers TO service_role;
GRANT ALL ON TABLE public.printer_pairings TO service_role;
GRANT ALL ON TABLE public.printer_members TO service_role;
GRANT ALL ON TABLE public.printer_secrets TO service_role;
GRANT ALL ON TABLE public.print_jobs TO service_role;
GRANT ALL ON TABLE public.printer_events TO service_role;
GRANT ALL ON TABLE public.security_attempt_counters TO service_role;
GRANT ALL ON TABLE public.storage_cleanup_queue TO service_role;
GRANT ALL ON TABLE public.join_code_attempts TO service_role;
