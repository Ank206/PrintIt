import { AuthChangeEvent, createClient, Session, SupabaseClient } from '@supabase/supabase-js';
import {
  parseJoinCode,
  normalizeCrockford,
  encryptPrintJob,
  RawFileToEncrypt,
  ManifestPrintOptions,
  ManifestSlot,
} from '@printit/shared';
import { safeRandomUUID } from '../utils/uuid.js';
import {
  saveExpectedFingerprint,
  verifyAndPinPrinterKey,
  verifyPrinterKeyForDevice,
} from '../utils/keyPinning.js';

const RAW_URL = import.meta.env.VITE_SUPABASE_URL || '';
const SUPABASE_URL = RAW_URL.replace(/\/rest\/v1\/?$/, '').replace(/\/+$/, '');
const SUPABASE_ANON_KEY =
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
  '';

export const isSupabaseConfigured = Boolean(
  SUPABASE_URL && SUPABASE_ANON_KEY && !SUPABASE_URL.includes('your-project')
);

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      detectSessionInUrl: true,
      persistSession: true,
      autoRefreshToken: true,
    },
  })
  : null;

export interface PairingInfo {
  printer_name: string;
  model: string;
  fingerprint: string;
}

export interface JoinPrinterResult {
  success: boolean;
  status: 'requested' | 'already_active' | 'already_pending' | 'mock_joined';
  printer_id: string;
  printer_name: string;
  public_key?: string;
  key_fingerprint?: string;
  message?: string;
}

export interface DatabasePrinter {
  id: string;
  name: string;
  model: string;
  status: 'online' | 'offline' | 'paused';
  public_key: string;
  key_fingerprint: string;
  key_version: number;
  owner_id: string;
  capabilities?: Record<string, unknown>;
  last_seen_at?: string;
}

export interface DatabaseProfile {
  id: string;
  username: string;
  display_name: string;
  phone?: string | null;
}

export interface PrinterMemberItem {
  id: string;
  printer_id: string;
  user_id: string;
  status: 'pending_approval' | 'active';
  pinned_key_fingerprint: string;
  requested_at: string;
  approved_at?: string | null;
  username: string;
  display_name: string;
}

// ---------------- Auth & Profile Helpers ----------------

export function isUserEmailConfirmed(session: Session | null): boolean {
  if (!session?.user) return false;
  return Boolean(
    session.user.email_confirmed_at ||
    (session.user as { confirmed_at?: string | null }).confirmed_at
  );
}

export async function getCurrentSession(): Promise<Session | null> {
  if (!supabase) return null;
  const { data } = await supabase.auth.getSession();
  return data.session;
}

export function onAuthChange(
  callback: (session: Session | null, event: AuthChangeEvent) => void
): () => void {
  if (!supabase) return () => { };
  const { data } = supabase.auth.onAuthStateChange((event, session) => {
    callback(session, event);
  });
  return () => data.subscription.unsubscribe();
}

export async function signInWithPassword(email: string, password: string): Promise<Session | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.auth.signInWithPassword({
    email: email.trim(),
    password,
  });
  if (error) {
    throw new Error(error.message || 'Invalid email or password.');
  }
  if (!isUserEmailConfirmed(data.session)) {
    await supabase.auth.signOut();
    throw new Error('Email not confirmed. Please click the confirmation link in your inbox.');
  }
  return data.session;
}

export interface SignUpResult {
  session: Session | null;
  needsConfirmation: boolean;
  alreadyRegistered?: boolean;
}

export async function signUpWithPassword(email: string, password: string): Promise<SignUpResult> {
  if (!supabase) {
    return { session: null, needsConfirmation: false };
  }
  const redirectTo = typeof window !== 'undefined' ? window.location.origin : undefined;
  const { data, error } = await supabase.auth.signUp({
    email: email.trim(),
    password,
    options: { emailRedirectTo: redirectTo },
  });
  if (error) {
    throw new Error(error.message || 'Failed to create account.');
  }

  // Supabase returns empty identities when an existing confirmed email signs up again (anti-enumeration)
  if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
    return { session: null, needsConfirmation: true, alreadyRegistered: true };
  }

  if (data.session && isUserEmailConfirmed(data.session)) {
    return { session: data.session, needsConfirmation: false };
  }

  if (data.session && !isUserEmailConfirmed(data.session)) {
    await supabase.auth.signOut();
  }

  return { session: null, needsConfirmation: true };
}

export async function resendConfirmationEmail(email: string): Promise<void> {
  if (!supabase) return;
  const redirectTo = typeof window !== 'undefined' ? window.location.origin : undefined;
  const { error } = await supabase.auth.resend({
    type: 'signup',
    email: email.trim(),
    options: { emailRedirectTo: redirectTo },
  });
  if (error) {
    throw new Error(error.message || 'Failed to resend confirmation email.');
  }
}

export async function sendPasswordReset(email: string): Promise<void> {
  if (!supabase) return;
  const redirectTo = typeof window !== 'undefined' ? window.location.origin : undefined;
  const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
    redirectTo,
  });
  if (error) {
    throw new Error(error.message || 'Failed to send password reset email.');
  }
}

export async function updatePassword(newPassword: string): Promise<void> {
  if (!supabase) return;
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) {
    throw new Error(error.message || 'Failed to update password.');
  }
}

export async function sendMagicLink(email: string): Promise<void> {
  if (!supabase) return;
  const redirectTo = typeof window !== 'undefined' ? window.location.origin : undefined;
  const { error } = await supabase.auth.signInWithOtp({
    email: email.trim(),
    options: {
      emailRedirectTo: redirectTo,
      shouldCreateUser: true,
    },
  });
  if (error) {
    throw new Error(error.message || 'Failed to send magic link.');
  }
}

export async function signOutUser(): Promise<void> {
  if (!supabase) return;
  await supabase.auth.signOut();
}

export async function fetchUserProfile(userId: string): Promise<DatabaseProfile | null> {
  if (!supabase) return null;
  const { data, error } = await supabase
    .from('profiles')
    .select('id, username, display_name, phone')
    .eq('id', userId)
    .maybeSingle();

  if (error) {
    console.error('Error fetching profile:', error);
    return null;
  }
  return (data as DatabaseProfile) || null;
}

export async function upsertUserProfile(
  userId: string,
  profile: { username: string; displayName: string; phone?: string | null }
): Promise<DatabaseProfile> {
  if (!supabase) {
    return {
      id: userId,
      username: profile.username,
      display_name: profile.displayName,
      phone: profile.phone || null,
    };
  }

  const { data, error } = await supabase
    .from('profiles')
    .upsert(
      {
        id: userId,
        username: profile.username.trim().toLowerCase(),
        display_name: profile.displayName.trim(),
        phone: profile.phone?.trim() || null,
      },
      { onConflict: 'id' }
    )
    .select('id, username, display_name, phone')
    .single();

  if (error) {
    throw new Error(error.message || 'Failed to save profile.');
  }
  return data as DatabaseProfile;
}

// ---------------- Pairing Helpers ----------------

export async function getPairingInfo(userCode: string): Promise<PairingInfo> {
  const clean = normalizeCrockford(userCode);
  if (clean.length !== 8) {
    throw new Error('Pairing code must be 8 characters (e.g. K7QM-2XPD).');
  }

  if (!supabase) {
    return {
      printer_name: 'Epson L380',
      model: 'Epson L380 Series',
      fingerprint: 'VHWK-9YCJ-9ENZ-T5G8',
    };
  }

  const { data, error } = await supabase.rpc('rpc_get_pairing_info', {
    p_user_code: clean,
  });

  if (error) {
    throw new Error(error.message || 'Pairing code not found or expired.');
  }

  return data as PairingInfo;
}

export async function approvePairing(userCode: string): Promise<boolean> {
  const clean = normalizeCrockford(userCode);
  if (clean.length !== 8) {
    throw new Error('Pairing code must be 8 characters.');
  }

  if (!supabase) {
    return true;
  }

  const { data, error } = await supabase.rpc('rpc_approve_pairing', {
    p_user_code: clean,
  });

  if (error) {
    throw new Error(error.message || 'Failed to approve pairing.');
  }

  return Boolean(data?.success);
}

// ---------------- Joining & Key Pinning Helpers ----------------

export async function withdrawJoinRequest(printerId: string): Promise<void> {
  if (!supabase) return;
  const { data: userData } = await supabase.auth.getUser();
  const userId = userData?.user?.id;
  if (!userId) return;

  await supabase
    .from('printer_members')
    .delete()
    .eq('printer_id', printerId)
    .eq('user_id', userId)
    .eq('status', 'pending_approval');
}

async function extractEdgeFunctionError(
  error: unknown,
  data: unknown,
  fallback: string
): Promise<string> {
  if (data && typeof data === 'object' && 'error' in data && typeof (data as any).error === 'string') {
    return (data as any).error;
  }
  const ctx = (error as { context?: Response } | null)?.context;
  if (ctx && typeof ctx.json === 'function') {
    try {
      const body = (await ctx.json()) as { error?: string };
      if (body?.error) return body.error;
    } catch {
      // Ignore parse error and fall through
    }
  }
  if (error instanceof Error && error.message && !error.message.includes('non-2xx')) {
    return error.message;
  }
  return fallback;
}

/**
 * Requests access to a printer via the join-printer Edge Function (peppered HMAC).
 * Immediately verifies the returned public_key against the 16-char fingerprint in the join code,
 * withdrawing the pending request automatically if verification fails.
 */
export async function requestJoinPrinter(joinCode: string): Promise<JoinPrinterResult> {
  const parsed = parseJoinCode(joinCode);

  if (!supabase) {
    return {
      success: true,
      status: 'mock_joined',
      printer_id: safeRandomUUID(),
      printer_name: `Joined Printer (${parsed.formatted.slice(0, 4)})`,
      message: 'Demo mode: Added printer to local browser workspace.',
    };
  }

  const { data: userData } = await supabase.auth.getUser();
  const userId = userData?.user?.id;
  if (!userId) {
    throw new Error('You must sign in before joining a printer.');
  }

  const { data, error } = await supabase.functions.invoke('join-printer', {
    body: { secret_12: parsed.secretPart },
  });

  if (error || !data?.success) {
    const errMsg = await extractEdgeFunctionError(
      error,
      data,
      'Invalid join code or printer not found.'
    );
    throw new Error(errMsg);
  }

  const printerId = data.printer_id as string;
  const publicKey = data.public_key as string | undefined;

  if (publicKey) {
    const verified = await verifyAndPinPrinterKey(
      userId,
      printerId,
      publicKey,
      parsed.fingerprintPart
    );
    if (!verified) {
      await withdrawJoinRequest(printerId);
      throw new Error(
        'Security check failed: printer public key fingerprint did not match your join code. Pending request was withdrawn.'
      );
    }
  } else {
    // Delayed approval: persist expected fingerprint to verify when public key is accessible
    saveExpectedFingerprint(userId, printerId, parsed.fingerprintPart);
  }

  return {
    success: true,
    status: data.status,
    printer_id: printerId,
    printer_name: data.printer_name,
    public_key: publicKey,
    key_fingerprint: data.key_fingerprint,
    message:
      data.status === 'already_active'
        ? 'You are already an active member of this printer.'
        : data.status === 'already_pending'
          ? 'Your join request is pending owner approval.'
          : 'Join request submitted and key fingerprint verified! Waiting for owner approval.',
  };
}

// ---------------- Owner Member Management ----------------

export async function fetchPrinterMembers(printerId: string): Promise<PrinterMemberItem[]> {
  if (!supabase) return [];
  const { data, error } = await supabase.rpc('rpc_list_printer_members', {
    p_printer_id: printerId,
  });
  if (error) {
    throw new Error(error.message || 'Failed to load printer members.');
  }
  return (Array.isArray(data) ? data : []) as PrinterMemberItem[];
}

export async function approveMember(membershipId: string): Promise<boolean> {
  if (!supabase) return true;
  const { data, error } = await supabase.rpc('rpc_approve_member', {
    p_membership_id: membershipId,
  });
  if (error) {
    throw new Error(error.message || 'Failed to approve member.');
  }
  return Boolean(data?.success);
}

export async function rejectMember(membershipId: string): Promise<boolean> {
  if (!supabase) return true;
  const { data, error } = await supabase.rpc('rpc_reject_member', {
    p_membership_id: membershipId,
  });
  if (error) {
    throw new Error(error.message || 'Failed to reject member.');
  }
  return Boolean(data?.success);
}

export async function removeMember(membershipId: string): Promise<boolean> {
  if (!supabase) return true;
  const { data, error } = await supabase.rpc('rpc_remove_member', {
    p_membership_id: membershipId,
  });
  if (error) {
    throw new Error(error.message || 'Failed to remove member.');
  }
  return Boolean(data?.success);
}

// ---------------- Printers & Jobs ----------------

export async function fetchPrinters(): Promise<DatabasePrinter[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('printers')
    .select(
      'id, owner_id, name, model, public_key, key_fingerprint, key_version, status, capabilities, last_seen_at'
    )
    .order('last_seen_at', { ascending: false, nullsFirst: false });

  if (error) {
    console.error('Error fetching printers:', error);
    return [];
  }
  return (data as DatabasePrinter[]) || [];
}

export interface SubmitJobParams {
  printerId: string;
  printerPublicKey: string;
  keyVersion?: number;
  files: { name: string; type: string; data: Uint8Array }[];
  options: {
    layout: '1-on-1' | '2-on-1' | '3-on-1' | '4-on-1';
    copies: number;
    color: boolean;
    quality: 'draft' | 'normal' | 'high';
    includeNameStamp: boolean;
  };
  slots: {
    slotIndex: number;
    fileIndex: number;
    fitMode: 'cover' | 'contain';
    rotation: number;
    scale: number;
    offsetX: number;
    offsetY: number;
  }[];
  userProfile: {
    username: string;
    displayName: string;
    phone?: string;
  };
}

export async function submitRealPrintJob(
  params: SubmitJobParams
): Promise<{ success: boolean; jobId: string }> {
  if (!supabase) {
    throw new Error('Supabase is not configured.');
  }

  // Require authenticated user session (no unauthenticated owner fallback)
  const { data: userData } = await supabase.auth.getUser();
  const userId = userData?.user?.id;
  if (!userId) {
    throw new Error('You must be signed in to submit a print job.');
  }

  // Re-verify per-device pinned key on every job submission before encrypting
  const pinCheck = await verifyPrinterKeyForDevice(
    userId,
    params.printerId,
    params.printerPublicKey
  );
  if (!pinCheck.ok) {
    throw new Error(pinCheck.message);
  }

  const jobId = safeRandomUUID();
  const rawFiles: RawFileToEncrypt[] = params.files.map((f, idx) => ({
    fileIndex: idx,
    originalName: f.name,
    mimeType: f.type || 'application/octet-stream',
    data: f.data,
  }));

  const manifestOptions: ManifestPrintOptions = {
    layout: params.options.layout,
    color: params.options.color,
    quality: params.options.quality,
    copies: params.options.copies,
    includeNameStamp: params.options.includeNameStamp,
  };

  const manifestSlots: ManifestSlot[] = params.slots.map((s) => ({
    slotIndex: s.slotIndex,
    fileIndex: s.fileIndex,
    crop: {
      x: s.offsetX || 0,
      y: s.offsetY || 0,
      width: 1,
      height: 1,
      rotation: s.rotation || 0,
      zoom: s.scale || 1,
    },
  }));

  // 1. Client-Side E2EE Encryption with Libsodium
  const encryptedPayload = await encryptPrintJob({
    jobId,
    printerId: params.printerId,
    printerPublicKeyBase64: params.printerPublicKey,
    options: manifestOptions,
    slots: manifestSlots,
    files: rawFiles,
  });

  const bucket = import.meta.env.VITE_PRINTIT_STORAGE_BUCKET || 'print-job-vault';

  // 2. Upload manifest ciphertext to Storage (jobs/<auth.uid()>/<jobId>/...)
  const manifestStoragePath = `jobs/${userId}/${jobId}/manifest.enc`;
  const { error: manifestUploadErr } = await supabase.storage
    .from(bucket)
    .upload(manifestStoragePath, encryptedPayload.encryptedManifestBytes, {
      contentType: 'application/octet-stream',
      upsert: false,
    });

  if (manifestUploadErr) {
    throw new Error(`Failed to upload encrypted manifest: ${manifestUploadErr.message}`);
  }

  // 3. Upload file ciphertexts to Storage
  const fileStoragePaths: string[] = [];
  let totalCipherBytes = encryptedPayload.encryptedManifestBytes.length;

  for (const ef of encryptedPayload.encryptedFiles) {
    const filePath = `jobs/${userId}/${jobId}/file_${ef.fileIndex}.enc`;
    fileStoragePaths.push(filePath);
    totalCipherBytes += ef.encryptedBytes.length;

    const { error: fileUploadErr } = await supabase.storage
      .from(bucket)
      .upload(filePath, ef.encryptedBytes, {
        contentType: 'application/octet-stream',
        upsert: false,
      });

    if (fileUploadErr) {
      throw new Error(`Failed to upload encrypted file ${ef.fileIndex}: ${fileUploadErr.message}`);
    }
  }

  // 4. Register Job in Postgres queue via RPC
  const { data: rpcRes, error: rpcErr } = await supabase.rpc('rpc_submit_print_job', {
    p_printer_id: params.printerId,
    p_key_version: params.keyVersion ?? 1,
    p_schema_version: 1,
    p_wrapped_job_key: encryptedPayload.wrappedJobKeyBase64,
    p_manifest_storage_path: manifestStoragePath,
    p_file_storage_paths: fileStoragePaths,
    p_total_cipher_bytes: totalCipherBytes,
    p_include_phone: Boolean(params.userProfile.phone),
  });

  if (rpcErr) {
    throw new Error(`Failed to register print job: ${rpcErr.message}`);
  }

  return {
    success: true,
    jobId: rpcRes?.job_id || jobId,
  };
}

export async function cancelRealPrintJob(jobId: string): Promise<void> {
  if (!supabase) return;
  const { data, error } = await supabase.functions.invoke('cancel-print-job', {
    body: { job_id: jobId },
  });
  if (error || !data?.success) {
    const edgeErr = await extractEdgeFunctionError(error, data, '');
    const { error: rpcErr } = await supabase.rpc('rpc_cancel_job', { p_job_id: jobId });
    if (rpcErr) {
      throw new Error(edgeErr || rpcErr.message || 'Failed to cancel print job.');
    }
  }
}

export interface DatabaseJobSummary {
  id: string;
  printer_id: string;
  status: 'pending' | 'claimed' | 'printing' | 'printed' | 'failed' | 'cancelled' | 'expired' | 'delayed';
  file_count: number;
  created_at: string;
  printer_name?: string;
}

export async function fetchUserJobs(userId: string): Promise<DatabaseJobSummary[]> {
  if (!supabase) return [];
  const { data, error } = await supabase
    .from('print_jobs')
    .select('id, printer_id, status, file_count, created_at, printers(name)')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(30);

  if (error || !data) {
    return [];
  }

  return (data as any[]).map((row) => ({
    id: row.id,
    printer_id: row.printer_id,
    status: row.status,
    file_count: row.file_count || 1,
    created_at: row.created_at,
    printer_name: row.printers?.name || 'Printer',
  }));
}
