-- Migration: 20261218000001_restrict_profiles_select_to_owner.sql
-- Description: Prevent authenticated users from enumerating other users' profiles (username, display_name, phone).
--              Printer owners already receive member username/display_name strictly via rpc_list_printer_members.

DROP POLICY IF EXISTS "Profiles are viewable by authenticated users" ON public.profiles;
DROP POLICY IF EXISTS "Users can view own profile" ON public.profiles;

CREATE POLICY "Users can view own profile"
ON public.profiles
FOR SELECT
TO authenticated
USING (id = auth.uid());

-- Revoke unused username/display_name availability RPCs from anon & authenticated to prevent enumeration
REVOKE ALL ON FUNCTION public.is_username_available(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_username_available(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.is_display_name_available(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_display_name_available(TEXT) TO service_role;
