import crypto from 'crypto';
import { env } from '../config/env';

// ============================================
// PHI ENCRYPTION (HIPAA)
// ============================================
// Encrypts patient name / phone / email before they are written to the database.
// AES-256-GCM: confidentiality + tamper detection (decrypt fails if ciphertext was altered).
//
// Stored format:  v1:<iv>:<authTag>:<ciphertext>   (each part base64)
// The "v1" prefix lets us rotate to a new key later without breaking old rows.

const ALGORITHM = 'aes-256-gcm';
const VERSION = 'v1';
const IV_BYTES = 12; // recommended IV size for GCM

interface Keys {
  encryptionKey: Buffer;
  hashKey: Buffer;
}

let cachedKeys: Keys | null = null;

// Loaded on first use so the server can still start (e.g. /health) without a key configured
const getKeys = (): Keys => {
  if (cachedKeys) return cachedKeys;

  const masterKey = Buffer.from(env.ENCRYPTION_KEY || '', 'base64');
  if (masterKey.length !== 32) {
    throw new Error(
      'ENCRYPTION_KEY must be 32 bytes, base64-encoded. Generate one with: ' +
        `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
    );
  }

  // Derive separate keys for encryption and hashing so one key is never used for two purposes
  const derive = (purpose: string) =>
    Buffer.from(crypto.hkdfSync('sha256', masterKey, Buffer.alloc(0), purpose, 32));

  cachedKeys = {
    encryptionKey: derive('clinic-notify:phi-encryption:v1'),
    hashKey: derive('clinic-notify:identifier-hash:v1'),
  };
  return cachedKeys;
};

// ============================================
// ENCRYPT / DECRYPT
// ============================================

export const encrypt = (plaintext: string): string => {
  const { encryptionKey } = getKeys();
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, encryptionKey, iv);

  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return [VERSION, iv.toString('base64'), authTag.toString('base64'), ciphertext.toString('base64')].join(':');
};

export const decrypt = (payload: string): string => {
  const { encryptionKey } = getKeys();
  const [version, iv, authTag, ciphertext] = payload.split(':');

  if (version !== VERSION || !iv || !authTag || ciphertext === undefined) {
    throw new Error('Unrecognized encrypted value format');
  }

  const decipher = crypto.createDecipheriv(ALGORITHM, encryptionKey, Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(authTag, 'base64'));

  // final() throws if the data or auth tag was tampered with, or the key is wrong
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64')), decipher.final()]).toString('utf8');
};

// For optional fields (e.g. a patient with no email on file)
export const encryptOptional = (value?: string | null): string | null =>
  value === undefined || value === null || value === '' ? null : encrypt(value);

export const decryptOptional = (payload?: string | null): string | null =>
  payload ? decrypt(payload) : null;

// ============================================
// IDENTIFIER HASHING
// ============================================
// One-way keyed hash (HMAC-SHA256) for values we need to look up but never read back,
// e.g. EHR patient IDs. Same input always gives the same 64-char hex output.

export const hashIdentifier = (value: string): string => {
  const { hashKey } = getKeys();
  return crypto.createHmac('sha256', hashKey).update(value.trim()).digest('hex');
};
