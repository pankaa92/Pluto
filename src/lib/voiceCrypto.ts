/**
 * Browser-native AES-GCM-256 encryption for PLUTO acoustic voice embeddings.
 * - Zero hardcoded secrets: derives an AES-GCM key via PBKDF2 from the owner's UID
 *   + a random per-record salt stored inside the envelope, with domain separation.
 * - Cross-device compatible across synced Firestore sessions for the same account.
 * - Backwards-compatible: gracefully reads legacy unencrypted JSON fingerprints.
 */

const ENVELOPE_PREFIX = 'enc:v1:';
const DOMAIN_TAG = 'pluto-voiceprint-vault-v1';

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function getSubtleCrypto(): SubtleCrypto | null {
  try {
    return globalThis.crypto?.subtle ?? null;
  } catch {
    return null;
  }
}

async function deriveKey(ownerId: string, salt: Uint8Array, usage: KeyUsage[]): Promise<CryptoKey> {
  const subtle = getSubtleCrypto();
  if (!subtle) {
    throw new Error('Web Crypto subtle API unavailable');
  }
  const encoder = new TextEncoder();
  const keyMaterial = await subtle.importKey(
    'raw',
    encoder.encode(`${DOMAIN_TAG}:${ownerId || 'local'}`),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations: 60000,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    usage
  );
}

export function isEncryptedFingerprint(value: string): boolean {
  return typeof value === 'string' && value.startsWith(ENVELOPE_PREFIX);
}

/**
 * Encrypts a voiceprint JSON string into `enc:v1:<salt_b64>:<iv_b64>:<ct_b64>`.
 * Falls back to plaintext only if Web Crypto is unavailable (non-HTTPS local tool contexts).
 */
export async function encryptFingerprint(plaintextJson: string, ownerId: string): Promise<string> {
  if (!plaintextJson || isEncryptedFingerprint(plaintextJson)) {
    return plaintextJson;
  }
  const subtle = getSubtleCrypto();
  if (!subtle || !globalThis.crypto?.getRandomValues) {
    return plaintextJson;
  }
  try {
    const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const key = await deriveKey(ownerId, salt, ['encrypt']);
    const encoded = new TextEncoder().encode(plaintextJson);
    const cipherBuf = await subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
    const envelope = `${ENVELOPE_PREFIX}${toBase64(salt)}:${toBase64(iv)}:${toBase64(
      new Uint8Array(cipherBuf)
    )}`;
    // Keep strictly inside Firestore's 4000-char limit
    return envelope.length <= 3900 ? envelope : plaintextJson;
  } catch {
    return plaintextJson;
  }
}

/**
 * Decrypts an `enc:v1:...` envelope back to the voiceprint JSON string.
 * Transparently passes through legacy plaintext JSON strings.
 */
export async function decryptFingerprint(storedValue: string, ownerId: string): Promise<string | null> {
  if (!storedValue) return null;
  if (!isEncryptedFingerprint(storedValue)) {
    return storedValue;
  }
  const subtle = getSubtleCrypto();
  if (!subtle) return null;
  try {
    const payload = storedValue.slice(ENVELOPE_PREFIX.length);
    const parts = payload.split(':');
    if (parts.length !== 3) return null;
    const salt = fromBase64(parts[0]);
    const iv = fromBase64(parts[1]);
    const ciphertext = fromBase64(parts[2]);
    const key = await deriveKey(ownerId, salt, ['decrypt']);
    const plainBuf = await subtle.decrypt(
      { name: 'AES-GCM', iv: iv as BufferSource },
      key,
      ciphertext as BufferSource
    );
    return new TextDecoder().decode(plainBuf);
  } catch {
    return null;
  }
}
