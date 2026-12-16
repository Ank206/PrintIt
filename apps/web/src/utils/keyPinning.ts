import {
  computePublicKeyFingerprintFromBase64,
  normalizeCrockford,
  verifyPublicKeyFingerprint,
} from '@printit/shared';

const PINNED_KEYS_STORAGE_KEY = 'printit-pinned-printer-keys-v1';

export interface PinnedPrinterKeyRecord {
  printerId: string;
  expectedFingerprint: string; // 16-char normalized Crockford
  pinnedPublicKey?: string;
  verifiedAt?: string;
}

export type KeyVerificationResult =
  | { ok: true; fingerprint: string }
  | {
      ok: false;
      reason: 'unpinned_device' | 'key_mismatch' | 'fingerprint_mismatch';
      message: string;
    };

function getScopeKey(userId: string | null | undefined): string {
  return userId || 'anon';
}

function readAllPinnedStore(): Record<string, Record<string, PinnedPrinterKeyRecord>> {
  try {
    const raw = localStorage.getItem(PINNED_KEYS_STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Record<string, Record<string, PinnedPrinterKeyRecord>>;
  } catch {
    return {};
  }
}

function writeAllPinnedStore(store: Record<string, Record<string, PinnedPrinterKeyRecord>>): void {
  try {
    localStorage.setItem(PINNED_KEYS_STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Ignore storage quota issues
  }
}

export function getPinnedPrinterRecord(
  userId: string | null | undefined,
  printerId: string
): PinnedPrinterKeyRecord | null {
  const store = readAllPinnedStore();
  return store[getScopeKey(userId)]?.[printerId] || null;
}

/**
 * Saves expected 16-char fingerprint immediately at join time (handles delayed owner approval).
 */
export function saveExpectedFingerprint(
  userId: string | null | undefined,
  printerId: string,
  expectedFingerprint: string
): void {
  const store = readAllPinnedStore();
  const scope = getScopeKey(userId);
  const existing = store[scope]?.[printerId];
  store[scope] = store[scope] || {};
  store[scope][printerId] = {
    printerId,
    expectedFingerprint: normalizeCrockford(expectedFingerprint),
    pinnedPublicKey: existing?.pinnedPublicKey,
    verifiedAt: existing?.verifiedAt,
  };
  writeAllPinnedStore(store);
}

/**
 * Verifies publicKey matches expectedFingerprint (16 chars) and pins both on this device.
 */
export async function verifyAndPinPrinterKey(
  userId: string | null | undefined,
  printerId: string,
  publicKeyBase64: string,
  expectedFingerprint: string
): Promise<boolean> {
  const matches = await verifyPublicKeyFingerprint(publicKeyBase64, expectedFingerprint);
  if (!matches) {
    return false;
  }

  const store = readAllPinnedStore();
  const scope = getScopeKey(userId);
  store[scope] = store[scope] || {};
  store[scope][printerId] = {
    printerId,
    expectedFingerprint: normalizeCrockford(expectedFingerprint),
    pinnedPublicKey: publicKeyBase64,
    verifiedAt: new Date().toISOString(),
  };
  writeAllPinnedStore(store);
  return true;
}

/**
 * Checks the server-supplied public key against this device's pinned record before encryption or selection.
 */
export async function verifyPrinterKeyForDevice(
  userId: string | null | undefined,
  printerId: string,
  serverPublicKey: string,
  serverFingerprint?: string
): Promise<KeyVerificationResult> {
  const record = getPinnedPrinterRecord(userId, printerId);
  if (!record) {
    return {
      ok: false,
      reason: 'unpinned_device',
      message:
        'This device has not verified this printer yet. Enter the 28-character join code or verify its 16-char fingerprint to pin the key on this device.',
    };
  }

  if (record.pinnedPublicKey && record.pinnedPublicKey !== serverPublicKey) {
    return {
      ok: false,
      reason: 'key_mismatch',
      message:
        'SECURITY ALERT: The server returned a different public key than the one pinned on this device. Refusing to encrypt.',
    };
  }

  const actualFp = await computePublicKeyFingerprintFromBase64(serverPublicKey);
  if (actualFp !== record.expectedFingerprint) {
    return {
      ok: false,
      reason: 'fingerprint_mismatch',
      message:
        'SECURITY ALERT: Printer public key fingerprint does not match the expected pinned fingerprint.',
    };
  }

  if (serverFingerprint && normalizeCrockford(serverFingerprint) !== actualFp) {
    return {
      ok: false,
      reason: 'fingerprint_mismatch',
      message:
        'SECURITY ALERT: Printer metadata fingerprint does not match its public key.',
    };
  }

  // Delayed approval completion: publicKey arrived after join-time expectedFingerprint was saved
  if (!record.pinnedPublicKey) {
    await verifyAndPinPrinterKey(userId, printerId, serverPublicKey, record.expectedFingerprint);
  }

  return { ok: true, fingerprint: actualFp };
}
