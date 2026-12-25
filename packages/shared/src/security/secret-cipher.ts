import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH_BYTES = 12; // NIST-recommended nonce length for GCM
const AUTH_TAG_LENGTH_BYTES = 16;

export interface EncryptedSecret {
  ciphertext: Buffer;
  iv: Buffer;
  authTag: Buffer;
}

/**
 * Encrypts/decrypts webhook endpoint signing secrets at rest using AES-256-GCM.
 * Unlike password hashing, signing secrets MUST be recoverable so the worker can compute HMACs.
 */
export class SecretCipher {
  private readonly key: Buffer;

  constructor(hexKey: string) {
    if (!/^[a-fA-F0-9]{64}$/.test(hexKey)) {
      throw new Error('SIGNING_KEY_ENCRYPTION_SECRET must be a 64-character hex string (32 bytes)');
    }
    this.key = Buffer.from(hexKey, 'hex');
  }

  encrypt(plaintext: string): EncryptedSecret {
    const iv = randomBytes(IV_LENGTH_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.key, iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES,
    });
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return { ciphertext, iv, authTag };
  }

  decrypt(encrypted: EncryptedSecret): string {
    const decipher = createDecipheriv(ALGORITHM, this.key, encrypted.iv, {
      authTagLength: AUTH_TAG_LENGTH_BYTES,
    });
    decipher.setAuthTag(encrypted.authTag);
    const plaintext = Buffer.concat([
      decipher.update(encrypted.ciphertext),
      decipher.final(),
    ]);
    return plaintext.toString('utf8');
  }
}

export function generateSigningSecret(): string {
  return `whsec_${randomBytes(24).toString('base64url')}`;
}
