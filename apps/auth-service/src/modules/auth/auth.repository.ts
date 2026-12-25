import {
  oauthAccounts,
  refreshTokens,
  users,
  uuidv7,
  type AppDatabase,
  type OAuthAccount,
  type RefreshToken,
  type User,
} from '@ackwell/shared';
import { and, eq, isNull } from 'drizzle-orm';

export interface CreateUserInput {
  email: string;
  passwordHash: string | null;
  displayName: string;
}

export interface CreateRefreshTokenInput {
  userId: string;
  familyId: string;
  tokenHash: string;
  expiresAt: Date;
}

export interface RotateRefreshTokenInput {
  oldTokenId: string;
  userId: string;
  familyId: string;
  newTokenHash: string;
  expiresAt: Date;
}

/**
 * Port/interface for Auth persistence (Dependency Inversion Principle).
 * Makes AuthService unit-testable with an in-memory fake and keeps SQL in one layer.
 */
export interface AuthRepository {
  findUserByEmail(email: string): Promise<User | null>;
  findUserById(id: string): Promise<User | null>;
  createUser(input: CreateUserInput): Promise<User>;

  findOAuthAccount(provider: string, providerUserId: string): Promise<OAuthAccount | null>;
  linkOAuthAccount(input: {
    userId: string;
    provider: string;
    providerUserId: string;
  }): Promise<OAuthAccount>;

  createRefreshToken(input: CreateRefreshTokenInput): Promise<RefreshToken>;
  findRefreshTokenByHash(tokenHash: string): Promise<RefreshToken | null>;
  revokeRefreshToken(tokenId: string): Promise<void>;
  revokeRefreshTokenFamily(familyId: string): Promise<void>;
  rotateRefreshTokenAtomic(input: RotateRefreshTokenInput): Promise<RefreshToken | null>;
}

export class DrizzleAuthRepository implements AuthRepository {
  constructor(private readonly db: AppDatabase) {}

  async findUserByEmail(email: string): Promise<User | null> {
    const [row] = await this.db.select().from(users).where(eq(users.email, email)).limit(1);
    return row ?? null;
  }

  async findUserById(id: string): Promise<User | null> {
    const [row] = await this.db.select().from(users).where(eq(users.id, id)).limit(1);
    return row ?? null;
  }

  async createUser(input: CreateUserInput): Promise<User> {
    const [row] = await this.db
      .insert(users)
      .values({
        email: input.email,
        passwordHash: input.passwordHash,
        displayName: input.displayName,
      })
      .returning();
    if (!row) throw new Error('Failed to insert user');
    return row;
  }

  async findOAuthAccount(provider: string, providerUserId: string): Promise<OAuthAccount | null> {
    const [row] = await this.db
      .select()
      .from(oauthAccounts)
      .where(
        and(eq(oauthAccounts.provider, provider), eq(oauthAccounts.providerUserId, providerUserId)),
      )
      .limit(1);
    return row ?? null;
  }

  async linkOAuthAccount(input: {
    userId: string;
    provider: string;
    providerUserId: string;
  }): Promise<OAuthAccount> {
    const [row] = await this.db
      .insert(oauthAccounts)
      .values({
        userId: input.userId,
        provider: input.provider,
        providerUserId: input.providerUserId,
      })
      .returning();
    if (!row) throw new Error('Failed to link OAuth account');
    return row;
  }

  async createRefreshToken(input: CreateRefreshTokenInput): Promise<RefreshToken> {
    const [row] = await this.db
      .insert(refreshTokens)
      .values({
        userId: input.userId,
        familyId: input.familyId,
        tokenHash: input.tokenHash,
        expiresAt: input.expiresAt,
      })
      .returning();
    if (!row) throw new Error('Failed to insert refresh token');
    return row;
  }

  async findRefreshTokenByHash(tokenHash: string): Promise<RefreshToken | null> {
    const [row] = await this.db
      .select()
      .from(refreshTokens)
      .where(eq(refreshTokens.tokenHash, tokenHash))
      .limit(1);
    return row ?? null;
  }

  async revokeRefreshToken(tokenId: string): Promise<void> {
    await this.db
      .update(refreshTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(refreshTokens.id, tokenId), isNull(refreshTokens.revokedAt)));
  }

  async revokeRefreshTokenFamily(familyId: string): Promise<void> {
    await this.db
      .update(refreshTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(refreshTokens.familyId, familyId), isNull(refreshTokens.revokedAt)));
  }

  /**
   * Atomically marks the old refresh token revoked (only if still active)
   * and inserts its replacement in the same family within ONE DB transaction.
   * Returns null if a concurrent request already rotated the old token!
   */
  async rotateRefreshTokenAtomic(input: RotateRefreshTokenInput): Promise<RefreshToken | null> {
    return this.db.transaction(async (tx) => {
      const newTokenId = uuidv7();
      const [revoked] = await tx
        .update(refreshTokens)
        .set({
          revokedAt: new Date(),
          replacedById: newTokenId,
        })
        .where(and(eq(refreshTokens.id, input.oldTokenId), isNull(refreshTokens.revokedAt)))
        .returning({ id: refreshTokens.id });

      if (!revoked) {
        return null;
      }

      const [inserted] = await tx
        .insert(refreshTokens)
        .values({
          id: newTokenId,
          userId: input.userId,
          familyId: input.familyId,
          tokenHash: input.newTokenHash,
          expiresAt: input.expiresAt,
        })
        .returning();

      return inserted ?? null;
    });
  }
}
