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
    
    -- Case-insensitive uniqueness constraints
    CONSTRAINT username_case_insensitive_unique UNIQUE (LOWER(username)),
    CONSTRAINT display_name_case_insensitive_unique UNIQUE (LOWER(display_name)),
    
    -- Format and length validation constraints
    CONSTRAINT username_format CHECK (username ~ '^[a-zA-Z0-9_]{3,30}$'),
    CONSTRAINT display_name_length CHECK (char_length(trim(display_name)) BETWEEN 2 AND 50),
    CONSTRAINT phone_format CHECK (phone IS NULL OR phone ~ '^\+?[0-9\s\-()]{7,20}$')
);

-- Index for case-insensitive lookup
CREATE INDEX IF NOT EXISTS idx_profiles_lower_username ON public.profiles (LOWER(username));
CREATE INDEX IF NOT EXISTS idx_profiles_lower_display_name ON public.profiles (LOWER(display_name));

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
