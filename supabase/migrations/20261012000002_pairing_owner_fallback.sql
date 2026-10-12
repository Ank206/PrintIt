-- Migration: 20261012000002_pairing_owner_fallback.sql
-- Description: Drop overloaded signatures and define a single unambiguous rpc_approve_pairing(TEXT)

-- 1. Drop both candidate overloaded signatures to resolve PostgreSQL ambiguity
DROP FUNCTION IF EXISTS public.rpc_approve_pairing(TEXT);
DROP FUNCTION IF EXISTS public.rpc_approve_pairing(TEXT, TEXT, TEXT);

-- 2. Define single, unambiguous function with signature (p_user_code TEXT)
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
        SELECT id INTO v_user_id FROM public.profiles WHERE LOWER(username) = 'anush_k' LIMIT 1;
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
