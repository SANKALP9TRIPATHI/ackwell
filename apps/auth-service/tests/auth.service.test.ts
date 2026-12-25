import { generateKeyPairSync } from 'node:crypto';
import {
  ConflictError,
  UnauthorizedError,
  uuidv7,
  type OAuthAccount,
  type RefreshToken,
  type User,
} from '@ackwell/shared';
import { describe, expect, it } from 'vitest';
import type {
  AuthRepository,
  CreateRefreshTokenInput,
  CreateUserInput,
  RotateRefreshTokenInput,
} from '../src/modules/auth/auth.repository.js';
import { AuthService } from '../src/modules/auth/auth.service.js';
import { PasswordHasher } from '../src/modules/auth/password-hasher.js';
import { TokenService } from '../src/modules/auth/token.service.js';

class InMemoryAuthRepository implements AuthRepository {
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
    const user: User = {
      id: uuidv7(),
      email: input.email,
      passwordHash: input.passwordHash,
      displayName: input.displayName,
      createdAt: now,
      updatedAt: now,
    };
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
    const account: OAuthAccount = {
      id: uuidv7(),
      userId: input.userId,
      provider: input.provider,
      providerUserId: input.providerUserId,
      createdAt: new Date(),
    };
    this.oauthAccounts.push(account);
    return account;
  }

  async createRefreshToken(input: CreateRefreshTokenInput): Promise<RefreshToken> {
    const token: RefreshToken = {
      id: uuidv7(),
      userId: input.userId,
      familyId: input.familyId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      revokedAt: null,
      replacedById: null,
      createdAt: new Date(),
    };
    this.refreshTokens.push(token);
    return token;
  }

  async findRefreshTokenByHash(tokenHash: string) {
    return this.refreshTokens.find((t) => t.tokenHash === tokenHash) ?? null;
  }

  async revokeRefreshToken(tokenId: string) {
    const token = this.refreshTokens.find((t) => t.id === tokenId);
    if (token && token.revokedAt === null) {
      token.revokedAt = new Date();
    }
  }

  async revokeRefreshTokenFamily(familyId: string) {
    const now = new Date();
    for (const token of this.refreshTokens) {
      if (token.familyId === familyId && token.revokedAt === null) {
        token.revokedAt = now;
      }
    }
  }

  async rotateRefreshTokenAtomic(input: RotateRefreshTokenInput): Promise<RefreshToken | null> {
    const oldToken = this.refreshTokens.find((t) => t.id === input.oldTokenId);
    if (!oldToken || oldToken.revokedAt !== null) {
      return null;
    }
    const newTokenId = uuidv7();
    oldToken.revokedAt = new Date();
    oldToken.replacedById = newTokenId;

    const inserted: RefreshToken = {
      id: newTokenId,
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

function setup() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  const repo = new InMemoryAuthRepository();
  const tokenService = new TokenService({
    privateKeyPem: privateKey,
    publicKeyPem: publicKey,
    keyId: 'test-1',
    issuer: 'ackwell-auth',
    audience: 'ackwell-api',
    accessTokenTtlSeconds: 900,
  });
  const hasher = new PasswordHasher();
  const authService = new AuthService(repo, tokenService, hasher, {
    refreshTokenTtlSeconds: 604_800,
  });
  return { repo, tokenService, hasher, authService };
}

describe('PasswordHasher', () => {
  it('hashes with unique salts and verifies correctly', async () => {
    const hasher = new PasswordHasher();
    const h1 = await hasher.hash('StrongPass123!');
    const h2 = await hasher.hash('StrongPass123!');

    expect(h1).not.toBe(h2);
    expect(await hasher.verify('StrongPass123!', h1)).toBe(true);
    expect(await hasher.verify('WrongPassword', h1)).toBe(false);
    expect(await hasher.verify('StrongPass123!', 'not-a-valid-hash')).toBe(false);
  });
});

describe('AuthService', () => {
  it('registers a user, normalizes email, never leaks passwordHash, and rejects duplicates', async () => {
    const { authService, repo } = setup();
    const session = await authService.register({
      email: '  Alice@Example.COM ',
      password: 'StrongPassword123!',
      displayName: 'Alice',
    });

    expect(session.user.email).toBe('alice@example.com');
    expect('passwordHash' in session.user).toBe(false);
    expect(repo.users[0]!.passwordHash).not.toBe('StrongPassword123!');
    expect(repo.refreshTokens).toHaveLength(1);
    expect(repo.refreshTokens[0]!.tokenHash).not.toBe(session.refreshToken);

    await expect(
      authService.register({
        email: 'alice@example.com',
        password: 'AnotherPassword1!',
        displayName: 'Alice 2',
      }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('authenticates valid credentials and returns generic error on failures', async () => {
    const { authService } = setup();
    await authService.register({
      email: 'bob@example.com',
      password: 'SecretPassword99!',
      displayName: 'Bob',
    });

    const ok = await authService.login({ email: 'BOB@example.com', password: 'SecretPassword99!' });
    expect(ok.user.email).toBe('bob@example.com');

    await expect(
      authService.login({ email: 'bob@example.com', password: 'wrong' }),
    ).rejects.toThrow('Invalid email or password');

    await expect(
      authService.login({ email: 'nobody@example.com', password: 'wrong' }),
    ).rejects.toThrow('Invalid email or password');
  });

  it('rotates refresh tokens and revokes entire family on reuse attack', async () => {
    const { authService, repo } = setup();
    const s1 = await authService.register({
      email: 'carol@example.com',
      password: 'Password1234!',
      displayName: 'Carol',
    });

    // Normal rotation
    const s2 = await authService.refresh(s1.refreshToken);
    expect(s2.refreshToken).not.toBe(s1.refreshToken);

    // Thief replays already-rotated s1 token -> REUSE DETECTED!
    await expect(authService.refresh(s1.refreshToken)).rejects.toMatchObject({
      code: 'TOKEN_REUSE_DETECTED',
    });

    // Even the newer legitimate s2 token must now be revoked!
    await expect(authService.refresh(s2.refreshToken)).rejects.toBeInstanceOf(UnauthorizedError);
    expect(repo.refreshTokens.every((t) => t.revokedAt !== null)).toBe(true);
  });

  it('revokes session family on logout and handles unknown tokens idempotently', async () => {
    const { authService } = setup();
    const s1 = await authService.register({
      email: 'dave@example.com',
      password: 'Password1234!',
      displayName: 'Dave',
    });

    await authService.logout('non-existent-token');
    await authService.logout(s1.refreshToken);

    await expect(authService.refresh(s1.refreshToken)).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it('creates passwordless user on first GitHub OAuth login and links existing email', async () => {
    const { authService, repo } = setup();
    const first = await authService.loginWithOAuth({
      provider: 'github',
      providerUserId: 'gh_100',
      email: 'OAuth@Example.com',
      displayName: 'Octocat',
    });
    expect(first.user.email).toBe('oauth@example.com');
    expect(repo.users[0]!.passwordHash).toBeNull();

    // OAuth-only user cannot log in with a password
    await expect(
      authService.login({ email: 'oauth@example.com', password: 'anything' }),
    ).rejects.toThrow('Invalid email or password');

    // Second OAuth login reuses the same user record
    const second = await authService.loginWithOAuth({
      provider: 'github',
      providerUserId: 'gh_100',
      email: 'oauth@example.com',
      displayName: 'Octocat',
    });
    expect(second.user.id).toBe(first.user.id);
    expect(repo.users).toHaveLength(1);
  });
});
