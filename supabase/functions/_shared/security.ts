/// <reference path="../deno.d.ts" />
import { createClient, SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';

export const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': Deno.env.get('ALLOWED_ORIGIN') || '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export function isUserEmailConfirmed(user: {
  email_confirmed_at?: string | null;
  confirmed_at?: string | null;
}): boolean {
  return Boolean(user.email_confirmed_at || user.confirmed_at);
}

export function handleCors(req: Request): Response | null {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  return null;
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

export function createServiceClient(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL') || '';
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!url || !serviceRoleKey) {
    throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variable.');
  }
  return createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

const CROCKFORD_REGEX = /^[0-9A-HJKMNP-TV-Z]+$/;

/**
 * Identical Crockford Base32 normalization as @printit/shared and apps/daemon:
 * strips hyphens/spaces, uppercases, maps O -> 0, I/L -> 1.
 */
export function normalizeCrockford(raw: string): string {
  return raw
    .replace(/[-\s]/g, '')
    .toUpperCase()
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
}

export function normalizeSecret12(raw: string): string | null {
  const normalized = normalizeCrockford(raw);
  if (normalized.length !== 12 || !CROCKFORD_REGEX.test(normalized)) {
    return null;
  }
  return normalized;
}

export interface PepperConfig {
  currentVersion: number;
  peppers: Record<number, string>;
}

export function loadPepperConfig(): PepperConfig {
  const multiJson = Deno.env.get('JOIN_CODE_PEPPERS');
  if (multiJson) {
    const parsed = JSON.parse(multiJson) as {
      currentVersion?: number;
      peppers?: Record<string, string>;
    };
    const peppers: Record<number, string> = {};
    for (const [k, v] of Object.entries(parsed.peppers || {})) {
      const ver = Number(k);
      if (Number.isInteger(ver) && ver > 0 && typeof v === 'string' && v.length >= 16) {
        peppers[ver] = v;
      }
    }
    const currentVersion = Number(parsed.currentVersion || 1);
    if (!peppers[currentVersion]) {
      throw new Error('Invalid JOIN_CODE_PEPPERS configuration.');
    }
    return { currentVersion, peppers };
  }

  const singlePepper = Deno.env.get('JOIN_CODE_PEPPER') || '';
  if (singlePepper.length < 16) {
    throw new Error('JOIN_CODE_PEPPER (or JOIN_CODE_PEPPERS) must be configured with at least 16 characters.');
  }
  return { currentVersion: 1, peppers: { 1: singlePepper } };
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function hexToBytes(hex: string): Uint8Array | null {
  const clean = hex.trim().toLowerCase();
  if (!/^[0-9a-f]+$/.test(clean) || clean.length % 2 !== 0) {
    return null;
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return bytesToHex(new Uint8Array(digest));
}

export async function hmacSha256Hex(pepper: string, normalizedSecret12: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(pepper),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(normalizedSecret12));
  return bytesToHex(new Uint8Array(sig));
}

/**
 * Constant-time equality comparison for ASCII/hex strings.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const bufA = enc.encode(a);
  const bufB = enc.encode(b);
  if (bufA.length !== bufB.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < bufA.length; i++) {
    diff |= bufA[i] ^ bufB[i];
  }
  return diff === 0;
}

export function getClientIp(req: Request): string | null {
  const cfIp = req.headers.get('cf-connecting-ip');
  if (cfIp) return cfIp.trim();
  const xff = req.headers.get('x-forwarded-for');
  if (xff) return xff.split(',')[0].trim();
  const realIp = req.headers.get('x-real-ip');
  return realIp ? realIp.trim() : null;
}

/**
 * Verifies daemon_token against printer_secrets.auth_token_hash in constant time,
 * with per-printer_id failure rate limiting via security_attempt_counters.
 */
export async function verifyDaemonAuth(
  supabaseAdmin: SupabaseClient,
  printerId: string,
  daemonToken: string
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(printerId) || !daemonToken || daemonToken.length < 32) {
    return { ok: false, status: 401, error: 'Unauthorized.' };
  }

  const counterKey = `daemon_auth:${printerId}`;
  const { data: counterRow } = await supabaseAdmin
    .from('security_attempt_counters')
    .select('attempts, locked_until, last_attempt_at')
    .eq('key', counterKey)
    .maybeSingle();

  if (counterRow?.locked_until && new Date(counterRow.locked_until).getTime() > Date.now()) {
    return { ok: false, status: 429, error: 'Too many failed daemon authentication attempts.' };
  }

  const { data: secretRow, error: secretErr } = await supabaseAdmin
    .from('printer_secrets')
    .select('auth_token_hash')
    .eq('printer_id', printerId)
    .maybeSingle();

  const candidateHash = await sha256Hex(daemonToken);
  const expectedHash = secretRow?.auth_token_hash || '';
  const valid = !secretErr && expectedHash.length === 64 && constantTimeEqual(candidateHash, expectedHash);

  if (!valid) {
    const windowMs = 15 * 60 * 1000;
    const withinWindow =
      counterRow?.last_attempt_at &&
      Date.now() - new Date(counterRow.last_attempt_at).getTime() < windowMs;
    const nextAttempts = withinWindow ? (counterRow?.attempts || 0) + 1 : 1;
    const lockedUntil =
      nextAttempts >= 5 ? new Date(Date.now() + windowMs).toISOString() : null;

    await supabaseAdmin.from('security_attempt_counters').upsert({
      key: counterKey,
      attempts: nextAttempts,
      first_attempt_at: withinWindow ? undefined : new Date().toISOString(),
      last_attempt_at: new Date().toISOString(),
      locked_until: lockedUntil,
    });

    return { ok: false, status: lockedUntil ? 429 : 401, error: 'Unauthorized.' };
  }

  if (counterRow) {
    await supabaseAdmin.from('security_attempt_counters').delete().eq('key', counterKey);
  }

  return { ok: true };
}
