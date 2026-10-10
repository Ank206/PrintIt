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
CREATE OR REPLACE FUNCTION public.rpc_approve_pairing(p_user_code TEXT)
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

    UPDATE public.printer_pairings
    SET 
        status = 'approved_by_user',
        approved_by_user_id = auth.uid()
    WHERE id = v_pairing.id;

    RETURN jsonb_build_object('success', true);
END;
$$;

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
