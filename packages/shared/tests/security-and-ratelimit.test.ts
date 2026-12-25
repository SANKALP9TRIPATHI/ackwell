import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  endpointMatchesEvent,
  generateApiKey,
  generateSigningSecret,
  hashApiKey,
  InMemoryRateLimiter,
  isBlockedIp,
  matchesEventPattern,
  RedisRateLimiter,
  resolveAndAssertSafeHost,
  SecretCipher,
  signWebhookPayload,
  validateWebhookUrl,
  verifyWebhookSignature,
} from '../src/index.js';

describe('SecretCipher (AES-256-GCM)', () => {
  it('encrypts and decrypts round-trip with unique IVs', () => {
    const key = randomBytes(32).toString('hex');
    const cipher = new SecretCipher(key);
    const secret = generateSigningSecret();

    const e1 = cipher.encrypt(secret);
    const e2 = cipher.encrypt(secret);

    expect(e1.iv.equals(e2.iv)).toBe(false);
    expect(cipher.decrypt(e1)).toBe(secret);
    expect(cipher.decrypt(e2)).toBe(secret);
  });

  it('rejects tampered ciphertext or wrong key', () => {
    const cipherA = new SecretCipher(randomBytes(32).toString('hex'));
    const cipherB = new SecretCipher(randomBytes(32).toString('hex'));
    const encrypted = cipherA.encrypt('whsec_supersecret');

    const tampered = Buffer.from(encrypted.ciphertext);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;

    expect(() => cipherA.decrypt({ ...encrypted, ciphertext: tampered })).toThrow();
    expect(() => cipherB.decrypt(encrypted)).toThrow();
    expect(() => new SecretCipher('short')).toThrow();
  });
});

describe('WebhookSigner (HMAC-SHA256)', () => {
  it('signs and verifies in constant time and rejects tamper / stale timestamps', () => {
    const secret = 'whsec_test_secret';
    const body = JSON.stringify({ event: 'order.created', id: 42 });
    const now = 1_700_000_000;

    const header = signWebhookPayload(secret, now, body);
    expect(header).toMatch(/^t=1700000000,v1=[a-f0-9]{64}$/);

    // Valid within tolerance
    expect(
      verifyWebhookSignature({
        secret,
        rawBody: body,
        signatureHeader: header,
        nowSeconds: now + 60,
      }),
    ).toBe(true);

    // Tampered body
    expect(
      verifyWebhookSignature({
        secret,
        rawBody: body.replace('42', '99'),
        signatureHeader: header,
        nowSeconds: now + 10,
      }),
    ).toBe(false);

    // Replay attack (outside 5-min window)
    expect(
      verifyWebhookSignature({
        secret,
        rawBody: body,
        signatureHeader: header,
        nowSeconds: now + 301,
      }),
    ).toBe(false);

    // Wrong secret / malformed header
    expect(
      verifyWebhookSignature({
        secret: 'wrong',
        rawBody: body,
        signatureHeader: header,
        nowSeconds: now,
      }),
    ).toBe(false);
    expect(
      verifyWebhookSignature({
        secret,
        rawBody: body,
        signatureHeader: 'garbage',
        nowSeconds: now,
      }),
    ).toBe(false);
  });
});

describe('SsrfGuard', () => {
  it('blocks loopback, private, metadata, multicast, and IPv4-mapped IPv6 addresses', () => {
    const blocked = [
      '127.0.0.1',
      '10.0.0.5',
      '172.16.10.1',
      '192.168.1.20',
      '169.254.169.254',
      '0.0.0.0',
      '100.64.0.1',
      '224.0.0.1',
      '::1',
      '::',
      'fc00::1',
      'fe80::1',
      '::ffff:127.0.0.1',
      '::ffff:169.254.169.254',
    ];
    for (const ip of blocked) {
      expect(isBlockedIp(ip), `expected ${ip} to be blocked`).toBe(true);
    }

    expect(isBlockedIp('8.8.8.8')).toBe(false);
    expect(isBlockedIp('1.1.1.1')).toBe(false);
    expect(isBlockedIp('93.184.216.34')).toBe(false);
  });

  it('enforces https, rejects embedded credentials, and respects allowPrivateTargets', () => {
    expect(() => validateWebhookUrl('http://example.com/hook')).toThrow();
    expect(() => validateWebhookUrl('https://user:pass@example.com/hook')).toThrow();
    expect(() => validateWebhookUrl('https://localhost/hook')).toThrow();
    expect(() => validateWebhookUrl('https://127.0.0.1/hook')).toThrow();
    expect(() => validateWebhookUrl('https://169.254.169.254/latest/meta-data')).toThrow();

    expect(validateWebhookUrl('https://hooks.example.com/webhook').hostname).toBe(
      'hooks.example.com',
    );
    expect(
      validateWebhookUrl('http://127.0.0.1:9999/hook', { allowPrivateTargets: true }).hostname,
    ).toBe('127.0.0.1');
  });

  it('defends against DNS rebinding (mixed public + private records)', async () => {
    const evilDns = vi.fn().mockResolvedValue(['93.184.216.34', '169.254.169.254']);
    await expect(resolveAndAssertSafeHost('evil.example', {}, evilDns)).rejects.toThrow();

    const safeDns = vi.fn().mockResolvedValue(['93.184.216.34']);
    await expect(resolveAndAssertSafeHost('safe.example', {}, safeDns)).resolves.toEqual([
      '93.184.216.34',
    ]);
  });
});

describe('RateLimiter', () => {
  it('enforces limit and returns retryAfterSeconds in memory', async () => {
    const limiter = new InMemoryRateLimiter();
    expect((await limiter.consume('ip:1', 2, 60)).allowed).toBe(true);
    expect((await limiter.consume('ip:1', 2, 60)).remaining).toBe(0);

    const blocked = await limiter.consume('ip:1', 2, 60);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThanOrEqual(1);
  });

  it('executes a single atomic Lua EVAL call in RedisRateLimiter', async () => {
    const evalSpy = vi.fn().mockResolvedValue([3, 42_000]);
    const limiter = new RedisRateLimiter({ eval: evalSpy } as never);

    const result = await limiter.consume('key:abc', 2, 60);
    expect(evalSpy).toHaveBeenCalledTimes(1);
    expect(result.allowed).toBe(false);
    expect(result.remaining).toBe(0);
    expect(result.retryAfterSeconds).toBe(42);
  });
});

describe('Event matcher & API key generator', () => {
  it('matches exact, wildcard prefix, and catch-all patterns', () => {
    expect(matchesEventPattern('order.created', '*')).toBe(true);
    expect(matchesEventPattern('order.created', 'order.*')).toBe(true);
    expect(matchesEventPattern('order.item.added', 'order.*')).toBe(true);
    expect(matchesEventPattern('order.', 'order.*')).toBe(false);
    expect(matchesEventPattern('payment.created', 'order.*')).toBe(false);
    expect(matchesEventPattern('order.created', 'order.created')).toBe(true);
    expect(endpointMatchesEvent('payment.failed', ['order.*', 'payment.failed'])).toBe(true);
  });

  it('generates prefixed API keys and deterministic SHA-256 hashes', () => {
    const k1 = generateApiKey('live');
    const k2 = generateApiKey('live');
    expect(k1.rawKey.startsWith('ak_live_')).toBe(true);
    expect(k1.rawKey).not.toBe(k2.rawKey);
    expect(k1.keyPrefix).toHaveLength(16);
    expect(k1.keyHash).toBe(hashApiKey(k1.rawKey));
  });
});
