import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { TokenService } from '../src/modules/auth/token.service.js';

function createTestService(ttlSeconds = 900) {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  return new TokenService({
    privateKeyPem: privateKey,
    publicKeyPem: publicKey,
    keyId: 'test-key-1',
    issuer: 'ackwell-auth',
    audience: 'ackwell-api',
    accessTokenTtlSeconds: ttlSeconds,
    algorithm: 'EdDSA',
  });
}

describe('TokenService', () => {
  it('signs and verifies an access token round-trip', async () => {
    const svc = createTestService();
    const token = await svc.signAccessToken({
      sub: '01941234-5678-7abc-def0-1234567890ab',
      email: 'alice@example.com',
    });

    const claims = await svc.verifyAccessToken(token);
    expect(claims.sub).toBe('01941234-5678-7abc-def0-1234567890ab');
    expect(claims.email).toBe('alice@example.com');
  });

  it('rejects a tampered access token', async () => {
    const svc = createTestService();
    const token = await svc.signAccessToken({ sub: 'user-1', email: 'a@b.com' });
    const parts = token.split('.');
    parts[1] = Buffer.from(JSON.stringify({ sub: 'admin', email: 'evil@b.com' })).toString(
      'base64url',
    );

    await expect(svc.verifyAccessToken(parts.join('.'))).rejects.toThrow();
  });

  it('rejects a token signed with a different key', async () => {
    const svcA = createTestService();
    const svcB = createTestService();
    const tokenFromA = await svcA.signAccessToken({ sub: 'user-1', email: 'a@b.com' });

    await expect(svcB.verifyAccessToken(tokenFromA)).rejects.toThrow();
  });

  it('exports public-only JWKS with kid, use, and alg (no private d field)', async () => {
    const svc = createTestService();
    const jwks = await svc.getJwks();

    expect(jwks.keys).toHaveLength(1);
    const key = jwks.keys[0]!;
    expect(key.kid).toBe('test-key-1');
    expect(key.use).toBe('sig');
    expect(key.alg).toBe('EdDSA');
    expect(key.d).toBeUndefined();
  });

  it('generates unique high-entropy refresh tokens and hashes deterministically', () => {
    const svc = createTestService();
    const t1 = svc.generateRefreshToken();
    const t2 = svc.generateRefreshToken();

    expect(t1.rawToken).not.toBe(t2.rawToken);
    expect(t1.rawToken.length).toBeGreaterThanOrEqual(40);
    expect(t1.tokenHash).toBe(svc.hashRefreshToken(t1.rawToken));
    expect(t1.tokenHash).toMatch(/^[a-f0-9]{64}$/);
    expect(t1.tokenHash).not.toBe(t1.rawToken);
  });
});
