import {
  ConflictError,
  NotFoundError,
  UnauthorizedError,
  uuidv7,
  type User,
} from '@ackwell/shared';
import type { AuthRepository } from './auth.repository.js';
import type { PasswordHasher } from './password-hasher.js';
import type { TokenService } from './token.service.js';

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  createdAt: Date;
}

export interface AuthSessionResult {
  user: PublicUser;
  accessToken: string;
  refreshToken: string;
}

export interface AuthServiceConfig {
  refreshTokenTtlSeconds: number;
}

function toPublicUser(user: User): PublicUser {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    createdAt: user.createdAt,
  };
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function isPgUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  if ('code' in err && (err as { code: unknown }).code === '23505') return true;
  if ('cause' in err && typeof (err as { cause: unknown }).cause === 'object') {
    const cause = (err as { cause: { code?: unknown } | null }).cause;
    return cause?.code === '23505';
  }
  return false;
}

export class AuthService {
  // Precomputed once on startup so unknown-email logins still run scrypt (reduces timing leaks).
  private dummyHashPromise: Promise<string> | null = null;

  constructor(
    private readonly repo: AuthRepository,
    private readonly tokenService: TokenService,
    private readonly passwordHasher: PasswordHasher,
    private readonly config: AuthServiceConfig,
  ) {}

  private getDummyHash(): Promise<string> {
    if (this.dummyHashPromise === null) {
      this.dummyHashPromise = this.passwordHasher.hash('ackwell-timing-equalizer-placeholder');
    }
    return this.dummyHashPromise;
  }

  private refreshExpiryDate(): Date {
    return new Date(Date.now() + this.config.refreshTokenTtlSeconds * 1000);
  }

  private async issueNewSession(user: User): Promise<AuthSessionResult> {
    const familyId = uuidv7();
    const accessToken = await this.tokenService.signAccessToken({
      sub: user.id,
      email: user.email,
    });
    const refresh = this.tokenService.generateRefreshToken();

    await this.repo.createRefreshToken({
      userId: user.id,
      familyId,
      tokenHash: refresh.tokenHash,
      expiresAt: this.refreshExpiryDate(),
    });

    return {
      user: toPublicUser(user),
      accessToken,
      refreshToken: refresh.rawToken,
    };
  }

  async register(input: {
    email: string;
    password: string;
    displayName: string;
  }): Promise<AuthSessionResult> {
    const email = normalizeEmail(input.email);
    const existing = await this.repo.findUserByEmail(email);
    if (existing) {
      throw new ConflictError('An account with this email already exists', 'EMAIL_ALREADY_EXISTS');
    }

    const passwordHash = await this.passwordHasher.hash(input.password);
    let user: User;
    try {
      user = await this.repo.createUser({
        email,
        passwordHash,
        displayName: input.displayName.trim(),
      });
    } catch (err) {
      // Handle concurrent duplicate registration race (Postgres unique violation 23505)
      if (isPgUniqueViolation(err)) {
        throw new ConflictError(
          'An account with this email already exists',
          'EMAIL_ALREADY_EXISTS',
        );
      }
      throw err;
    }

    return this.issueNewSession(user);
  }

  async login(input: { email: string; password: string }): Promise<AuthSessionResult> {
    const email = normalizeEmail(input.email);
    const user = await this.repo.findUserByEmail(email);

    if (!user || user.passwordHash === null) {
      // Equalize response timing to hinder email enumeration.
      await this.passwordHasher.verify(input.password, await this.getDummyHash());
      throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    const valid = await this.passwordHasher.verify(input.password, user.passwordHash);
    if (!valid) {
      throw new UnauthorizedError('Invalid email or password', 'INVALID_CREDENTIALS');
    }

    return this.issueNewSession(user);
  }

  /**
   * Rotates a refresh token.
   * If an already-revoked token is replayed (theft indicator), revokes the ENTIRE token family.
   */
  async refresh(rawRefreshToken: string): Promise<AuthSessionResult> {
    const tokenHash = this.tokenService.hashRefreshToken(rawRefreshToken);
    const existing = await this.repo.findRefreshTokenByHash(tokenHash);

    if (!existing) {
      throw new UnauthorizedError('Invalid refresh token', 'INVALID_REFRESH_TOKEN');
    }

    if (existing.revokedAt !== null) {
      await this.repo.revokeRefreshTokenFamily(existing.familyId);
      throw new UnauthorizedError(
        'Refresh token reuse detected. Please log in again.',
        'TOKEN_REUSE_DETECTED',
      );
    }

    if (existing.expiresAt.getTime() <= Date.now()) {
      await this.repo.revokeRefreshToken(existing.id);
      throw new UnauthorizedError('Refresh token expired', 'REFRESH_TOKEN_EXPIRED');
    }

    const user = await this.repo.findUserById(existing.userId);
    if (!user) {
      await this.repo.revokeRefreshTokenFamily(existing.familyId);
      throw new UnauthorizedError('User no longer exists', 'INVALID_REFRESH_TOKEN');
    }

    const nextRefresh = this.tokenService.generateRefreshToken();
    const rotated = await this.repo.rotateRefreshTokenAtomic({
      oldTokenId: existing.id,
      userId: user.id,
      familyId: existing.familyId,
      newTokenHash: nextRefresh.tokenHash,
      expiresAt: this.refreshExpiryDate(),
    });

    if (!rotated) {
      // Another concurrent request already rotated this exact token!
      await this.repo.revokeRefreshTokenFamily(existing.familyId);
      throw new UnauthorizedError(
        'Refresh token reuse detected. Please log in again.',
        'TOKEN_REUSE_DETECTED',
      );
    }

    const accessToken = await this.tokenService.signAccessToken({
      sub: user.id,
      email: user.email,
    });

    return {
      user: toPublicUser(user),
      accessToken,
      refreshToken: nextRefresh.rawToken,
    };
  }

  /**
   * Idempotent logout: revokes the entire session family if token exists.
   */
  async logout(rawRefreshToken: string | undefined): Promise<void> {
    if (!rawRefreshToken) return;
    const tokenHash = this.tokenService.hashRefreshToken(rawRefreshToken);
    const existing = await this.repo.findRefreshTokenByHash(tokenHash);
    if (existing) {
      await this.repo.revokeRefreshTokenFamily(existing.familyId);
    }
  }

  async loginWithOAuth(input: {
    provider: 'github';
    providerUserId: string;
    email: string;
    displayName: string;
  }): Promise<AuthSessionResult> {
    const existingLink = await this.repo.findOAuthAccount(input.provider, input.providerUserId);
    if (existingLink) {
      const linkedUser = await this.repo.findUserById(existingLink.userId);
      if (!linkedUser) throw new NotFoundError('Linked user account not found');
      return this.issueNewSession(linkedUser);
    }

    const email = normalizeEmail(input.email);
    let user = await this.repo.findUserByEmail(email);
    if (!user) {
      user = await this.repo.createUser({
        email,
        passwordHash: null,
        displayName: input.displayName.trim() || email.split('@')[0] || 'User',
      });
    }

    await this.repo.linkOAuthAccount({
      userId: user.id,
      provider: input.provider,
      providerUserId: input.providerUserId,
    });

    return this.issueNewSession(user);
  }

  async getCurrentUser(userId: string): Promise<PublicUser> {
    const user = await this.repo.findUserById(userId);
    if (!user) throw new NotFoundError('User not found');
    return toPublicUser(user);
  }
}
