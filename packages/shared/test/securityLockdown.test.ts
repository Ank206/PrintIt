import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const ROOT = resolve(__dirname, '../../..');

describe('DDR 0020 & 0021 Security Lockdown & Auth Invariants', () => {
  const fullSchema = readFileSync(resolve(ROOT, 'supabase/full_schema.sql'), 'utf-8');
  const m20261215 = readFileSync(
    resolve(ROOT, 'supabase/migrations/20261215000001_harden_rls_secrets_and_peppered_joins.sql'),
    'utf-8'
  );
  const m20261217 = readFileSync(
    resolve(ROOT, 'supabase/migrations/20261217000001_fix_printer_events_rls_and_revoke_redundant_grants.sql'),
    'utf-8'
  );
  const realtimeTs = readFileSync(
    resolve(ROOT, 'apps/web/src/services/realtime.ts'),
    'utf-8'
  );
  const loginScreenTsx = readFileSync(
    resolve(ROOT, 'apps/web/src/components/LoginScreen.tsx'),
    'utf-8'
  );
  const supabaseClientTs = readFileSync(
    resolve(ROOT, 'apps/web/src/services/supabaseClient.ts'),
    'utf-8'
  );

  it('revokes anon table privileges and locks down printer_secrets & internal tables', () => {
    for (const sql of [m20261215, fullSchema]) {
      expect(sql).toContain('REVOKE ALL ON TABLE public.printer_secrets FROM PUBLIC, anon, authenticated;');
      expect(sql).toContain('REVOKE SELECT, INSERT, UPDATE, DELETE ON public.printers FROM anon;');
      expect(sql).toContain('REVOKE SELECT, INSERT, UPDATE, DELETE ON public.print_jobs FROM anon;');
      expect(sql).toContain('REVOKE SELECT, INSERT, UPDATE, DELETE ON public.profiles FROM anon;');
      expect(sql).toContain('REVOKE SELECT, INSERT, UPDATE, DELETE ON public.printer_members FROM anon;');
    }

    for (const sql of [m20261217, fullSchema]) {
      expect(sql).toContain('ALTER TABLE public.security_attempt_counters ENABLE ROW LEVEL SECURITY;');
      expect(sql).toContain('ALTER TABLE public.storage_cleanup_queue ENABLE ROW LEVEL SECURITY;');
      expect(sql).toContain('ALTER TABLE public.join_code_attempts ENABLE ROW LEVEL SECURITY;');
      expect(sql).toContain('REVOKE INSERT, UPDATE, DELETE ON public.print_jobs FROM authenticated;');
      expect(sql).toContain('REVOKE INSERT, UPDATE ON public.printer_members FROM authenticated;');
    }
  });

  it('fixes 42P17 RLS recursion via SECURITY DEFINER helpers and fixes printer_events active member check', () => {
    for (const sql of [m20261215, fullSchema]) {
      expect(sql).toContain('CREATE OR REPLACE FUNCTION public.is_current_user_printer_member(p_printer_id UUID)');
      expect(sql).toContain('CREATE OR REPLACE FUNCTION public.is_current_user_printer_owner(p_printer_id UUID)');
    }
    for (const sql of [m20261217, fullSchema]) {
      expect(sql).toContain('CREATE OR REPLACE FUNCTION public.is_current_user_active_printer_member(p_printer_id UUID)');
      expect(sql).toContain("AND status = 'active'");
    }
  });

  it('scopes Realtime WebSocket subscriptions strictly to authenticated userId', () => {
    expect(realtimeTs).toContain('if (!supabase || !userId)');
    expect(realtimeTs).toContain('filter: `user_id=eq.${userId}`');
    expect(realtimeTs).not.toContain("event: '*', schema: 'public', table: 'print_jobs'");
  });

  it('enforces Email+Password with mandatory email confirmation and Magic Link fallback (no OTP code entry)', () => {
    expect(supabaseClientTs).toContain('signInWithPassword');
    expect(supabaseClientTs).toContain('signUpWithPassword');
    expect(supabaseClientTs).toContain('isUserEmailConfirmed');
    expect(supabaseClientTs).toContain('sendMagicLink');
    expect(supabaseClientTs).not.toContain('verifyEmailOtp');
    expect(loginScreenTsx).not.toContain('otpCode');
    expect(loginScreenTsx).not.toContain('6-Digit Passcode');
  });

  it('enforces daemon key permission check, Edge Function email confirmation, and Cloudflare security headers', () => {
    const workerPy = readFileSync(
      resolve(ROOT, 'apps/daemon/printit_daemon/worker.py'),
      'utf-8'
    );
    const headersFile = readFileSync(
      resolve(ROOT, 'apps/web/public/_headers'),
      'utf-8'
    );
    const joinEdge = readFileSync(
      resolve(ROOT, 'supabase/functions/join-printer/index.ts'),
      'utf-8'
    );
    const cancelEdge = readFileSync(
      resolve(ROOT, 'supabase/functions/cancel-print-job/index.ts'),
      'utf-8'
    );

    expect(workerPy).toContain('load_private_key(DEFAULT_KEY_FILE)');
    expect(m20261217).toContain('CREATE OR REPLACE FUNCTION public.rpc_report_printer_event(');
    expect(headersFile).toContain('X-Frame-Options: DENY');
    expect(headersFile).toContain('X-Content-Type-Options: nosniff');
    expect(headersFile).toContain("frame-ancestors 'none'");
    expect(joinEdge).toContain('isUserEmailConfirmed');
    expect(cancelEdge).toContain('isUserEmailConfirmed');

    const m20261218 = readFileSync(
      resolve(ROOT, 'supabase/migrations/20261218000001_restrict_profiles_select_to_owner.sql'),
      'utf-8'
    );
    expect(m20261218).toContain('DROP POLICY IF EXISTS "Profiles are viewable by authenticated users" ON public.profiles;');
    expect(m20261218).toContain('USING (id = auth.uid());');
    expect(m20261218).toContain('REVOKE ALL ON FUNCTION public.is_username_available(TEXT) FROM PUBLIC, anon, authenticated;');
    expect(m20261218).toContain('REVOKE ALL ON FUNCTION public.is_display_name_available(TEXT) FROM PUBLIC, anon, authenticated;');
    expect(fullSchema).toContain('CREATE POLICY "Users can view own profile"');
    expect(supabaseClientTs).not.toContain('upsert: true');

    const m20261218Fix = readFileSync(
      resolve(ROOT, 'supabase/migrations/20261218000002_fix_print_jobs_printed_at_and_service_grants.sql'),
      'utf-8'
    );
    expect(m20261218Fix).toContain('ADD COLUMN IF NOT EXISTS printed_at TIMESTAMPTZ');
    expect(m20261218Fix).toContain('GRANT ALL ON TABLE public.print_jobs TO service_role;');
  });
});
