import { generateKeyPairSync } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  createLogger,
  InMemoryRateLimiter,
  uuidv7,
  type OAuthAccount,
  type RefreshToken,
  type User,
} from '@ackwell/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createAuthApp } from '../src/app.js';
import type {
  AuthRepository,
  CreateRefreshTokenInput,
  CreateUserInput,
  RotateRefreshTokenInput,
} from '../src/modules/auth/auth.repository.js';
import { TokenService } from '../src/modules/auth/token.service.js';

class TestAuthRepo implements AuthRepository {
  users: User[] = [];
  oauthAccounts: OAuthAccount[] = [];
  refreshTokens: RefreshToken[] = [];

  async findUserByEmail(email: string) {
    return this.users.find((u) => u.email === email) ?? null;
  }
  async findUserById(id: string) {
    return this.users.find((u) => u.id === id) ?? null;
  }
  async createUser(input: CreateUserInput): Promise<User> {
    const now = new Date();
    const user: User = { id: uuidv7(), ...input, createdAt: now, updatedAt: now };
    this.users.push(user);
    return user;
  }
  async findOAuthAccount(provider: string, providerUserId: string) {
    return (
      this.oauthAccounts.find(
        (a) => a.provider === provider && a.providerUserId === providerUserId,
      ) ?? null
    );
  }
  async linkOAuthAccount(input: {
    userId: string;
    provider: string;
    providerUserId: string;
  }): Promise<OAuthAccount> {
    const row: OAuthAccount = { id: uuidv7(), ...input, createdAt: new Date() };
    this.oauthAccounts.push(row);
    return row;
  }
  async createRefreshToken(input: CreateRefreshTokenInput): Promise<RefreshToken> {
    const row: RefreshToken = {
      id: uuidv7(),
      ...input,
      revokedAt: null,
      replacedById: null,
      createdAt: new Date(),
    };
    this.refreshTokens.push(row);
    return row;
  }
  async findRefreshTokenByHash(tokenHash: string) {
    return this.refreshTokens.find((t) => t.tokenHash === tokenHash) ?? null;
  }
  async revokeRefreshToken(tokenId: string) {
    const row = this.refreshTokens.find((t) => t.id === tokenId);
    if (row && row.revokedAt === null) row.revokedAt = new Date();
  }
  async revokeRefreshTokenFamily(familyId: string) {
    const now = new Date();
    for (const row of this.refreshTokens) {
      if (row.familyId === familyId && row.revokedAt === null) row.revokedAt = now;
    }
  }
  async rotateRefreshTokenAtomic(input: RotateRefreshTokenInput): Promise<RefreshToken | null> {
    const old = this.refreshTokens.find((t) => t.id === input.oldTokenId);
    if (!old || old.revokedAt !== null) return null;
    const newId = uuidv7();
    old.revokedAt = new Date();
    old.replacedById = newId;
    const inserted: RefreshToken = {
      id: newId,
      userId: input.userId,
      familyId: input.familyId,
      tokenHash: input.newTokenHash,
      expiresAt: input.expiresAt,
      revokedAt: null,
      replacedById: null,
      createdAt: new Date(),
    };
    this.refreshTokens.push(inserted);
    return inserted;
  }
}

function extractRefreshCookie(res: Response): string {
  const raw = res.headers.get('set-cookie') ?? '';
  const match = raw.match(/ackwell_refresh=([^;]+)/);
  return match?.[1] ? `ackwell_refresh=${match[1]}` : '';
}

describe('Auth Service HTTP Integration', () => {
  let server: Server | null = null;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  async function startServer() {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const tokenService = new TokenService({
      privateKeyPem: privateKey,
      publicKeyPem: publicKey,
      keyId: 'http-test-key',
      issuer: 'ackwell-auth',
      audience: 'ackwell-api',
      accessTokenTtlSeconds: 900,
    });
    const logger = createLogger('auth-test');
    logger.level = 'silent';

    const app = createAuthApp({
      repo: new TestAuthRepo(),
      tokenService,
      githubOAuth: null,
      logger,
      isProduction: false,
      allowedOrigins: ['http://localhost:5173'],
      frontendBaseUrl: 'http://localhost:5173',
      refreshTokenTtlSeconds: 604_800,
      rateLimiter: new InMemoryRateLimiter(),
      rateLimitAuthPerMin: 20,
    });

    server = app.listen(0);
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    return `http://127.0.0.1:${port}`;
  }

  it('serves health check, JWKS, and full register -> me -> refresh -> CSRF block -> logout flow', async () => {
    const baseUrl = await startServer();

    const health = await fetch(`${baseUrl}/auth/health`);
    expect(health.status).toBe(200);
    expect(health.headers.get('x-request-id')).toBeTruthy();

    const jwksRes = await fetch(`${baseUrl}/.well-known/jwks.json`);
    expect(jwksRes.status).toBe(200);
    const jwks = (await jwksRes.json()) as { keys: Array<{ kid?: string; d?: string }> };
    expect(jwks.keys[0]?.kid).toBe('http-test-key');
    expect(jwks.keys[0]?.d).toBeUndefined();

    // Validation error envelope check
    const badReg = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'not-an-email', password: '123', displayName: '' }),
    });
    expect(badReg.status).toBe(400);
    const badBody = (await badReg.json()) as { error: { code: string; requestId: string } };
    expect(badBody.error.code).toBe('VALIDATION_ERROR');
    expect(badBody.error.requestId).toBeTruthy();

    // Weak password rejected by stronger policy
    const weakReg = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'weak@example.com',
        password: 'password123',
        displayName: 'Weak',
      }),
    });
    expect(weakReg.status).toBe(400);

    // Register
    const regRes = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'sankalp@example.com',
        password: 'SuperSecretPassword1!',
        displayName: 'Sankalp',
      }),
    });
    expect(regRes.status).toBe(201);
    const cookie1 = extractRefreshCookie(regRes);
    expect(cookie1).toContain('ackwell_refresh=');
    expect(regRes.headers.get('set-cookie')).toContain('HttpOnly');
    const regBody = (await regRes.json()) as { accessToken: string; user: { email: string } };
    expect(regBody.user.email).toBe('sankalp@example.com');

    // /auth/me with Bearer token
    const meRes = await fetch(`${baseUrl}/auth/me`, {
      headers: { Authorization: `Bearer ${regBody.accessToken}` },
    });
    expect(meRes.status).toBe(200);

    // CSRF Origin check blocks untrusted cross-origin refresh
    const csrfRes = await fetch(`${baseUrl}/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: cookie1, Origin: 'https://evil.example' },
    });
    expect(csrfRes.status).toBe(403);

    // Trusted refresh rotates cookie
    const refRes = await fetch(`${baseUrl}/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: cookie1, Origin: 'http://localhost:5173' },
    });
    expect(refRes.status).toBe(200);
    const cookie2 = extractRefreshCookie(refRes);
    expect(cookie2).not.toBe(cookie1);

    // Replaying cookie1 triggers reuse detection -> 401
    const replayRes = await fetch(`${baseUrl}/auth/refresh`, {
      method: 'POST',
      headers: { Cookie: cookie1 },
    });
    expect(replayRes.status).toBe(401);
    const replayBody = (await replayRes.json()) as { error: { code: string } };
    expect(replayBody.error.code).toBe('TOKEN_REUSE_DETECTED');

    // Logout
    const outRes = await fetch(`${baseUrl}/auth/logout`, {
      method: 'POST',
      headers: { Cookie: cookie2 },
    });
    expect(outRes.status).toBe(204);
    expect(outRes.headers.get('x-ratelimit-limit')).toBe('20');
  });

  it('rate-limits auth endpoints and returns 429 with Retry-After', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const logger = createLogger('auth-rl-test');
    logger.level = 'silent';

    const app = createAuthApp({
      repo: new TestAuthRepo(),
      tokenService: new TokenService({
        privateKeyPem: privateKey,
        publicKeyPem: publicKey,
        keyId: 'rl-test',
        issuer: 'ackwell-auth',
        audience: 'ackwell-api',
        accessTokenTtlSeconds: 900,
      }),
      githubOAuth: null,
      logger,
      isProduction: false,
      allowedOrigins: ['http://localhost:5173'],
      frontendBaseUrl: 'http://localhost:5173',
      refreshTokenTtlSeconds: 604_800,
      rateLimiter: new InMemoryRateLimiter(),
      rateLimitAuthPerMin: 2,
    });

    server = app.listen(0);
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${port}`;

    for (let i = 0; i < 2; i += 1) {
      const r = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'a@b.com', password: 'wrong' }),
      });
      expect(r.status).toBe(401);
    }

    const blocked = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.com', password: 'wrong' }),
    });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
  });
});
