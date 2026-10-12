-- Migration: 20261012000004_grant_table_permissions.sql
-- Description: Grant table privileges to anon and authenticated roles so web client can query printers and submit print jobs

-- 1. Schema & Table Grants
GRANT USAGE ON SCHEMA public TO anon, authenticated;

GRANT SELECT ON public.printers TO anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.print_jobs TO anon, authenticated;
GRANT SELECT ON public.profiles TO anon, authenticated;
GRANT SELECT, INSERT ON public.printer_members TO anon, authenticated;

-- 2. Ensure RLS policies permit anon access for printer discovery & job status
DO $$
BEGIN
    -- Printers Table RLS
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies WHERE tablename = 'printers' AND policyname = 'Public read printers'
    ) THEN
        CREATE POLICY "Public read printers" ON public.printers FOR SELECT TO anon, authenticated USING (true);
    END IF;

    -- Print Jobs Table RLS
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies WHERE tablename = 'print_jobs' AND policyname = 'Public select jobs'
    ) THEN
        CREATE POLICY "Public select jobs" ON public.print_jobs FOR SELECT TO anon, authenticated USING (true);
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_policies WHERE tablename = 'print_jobs' AND policyname = 'Public insert jobs'
    ) THEN
        CREATE POLICY "Public insert jobs" ON public.print_jobs FOR INSERT TO anon, authenticated WITH CHECK (true);
    END IF;

    -- Profiles Table RLS
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies WHERE tablename = 'profiles' AND policyname = 'Public read profiles'
    ) THEN
        CREATE POLICY "Public read profiles" ON public.profiles FOR SELECT TO anon, authenticated USING (true);
    END IF;

    -- Storage Objects RLS for print-job-vault
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'Public upload print-job-vault'
    ) THEN
        CREATE POLICY "Public upload print-job-vault" ON storage.objects FOR INSERT TO anon, authenticated WITH CHECK (bucket_id = 'print-job-vault');
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_policies WHERE schemaname = 'storage' AND tablename = 'objects' AND policyname = 'Public download print-job-vault'
    ) THEN
        CREATE POLICY "Public download print-job-vault" ON storage.objects FOR SELECT TO anon, authenticated USING (bucket_id = 'print-job-vault');
    END IF;
END $$;
