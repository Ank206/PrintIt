-- Migration: 20261218000002_fix_print_jobs_printed_at_and_service_grants.sql
-- Description: Ensure print_jobs has printed_at column (used by rpc_update_job_status)
--              and ensure service_role has full privileges across all public tables.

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
