import {
  ForbiddenError,
  hashApiKey,
  RateLimitError,
  UnauthorizedError,
  type RateLimiter,
  type WorkspaceRole,
} from '@ackwell/shared';
import type { NextFunction, Request, Response } from 'express';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { CoreRepository } from '../repositories/core.repository.js';

export interface AuthenticatedUser {
  id: string;
  email: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthenticatedUser;
      workspaceId?: string;
      workspaceRole?: WorkspaceRole;
      apiKeyId?: string;
    }
  }
}

export interface JwtVerifier {
  verify(token: string): Promise<AuthenticatedUser>;
}

/**
 * Verifies JWTs locally using Auth Service's cached public JWKS (zero per-request auth RPC).
 */
export class JwksJwtVerifier implements JwtVerifier {
  private readonly jwks: ReturnType<typeof createRemoteJWKSet>;

  constructor(
    jwksUrl: string,
    private readonly issuer: string,
    private readonly audience: string,
  ) {
    this.jwks = createRemoteJWKSet(new URL(jwksUrl));
  }

  async verify(token: string): Promise<AuthenticatedUser> {
    const { payload } = await jwtVerify(token, this.jwks, {
      algorithms: ['EdDSA', 'RS256'],
      issuer: this.issuer,
      audience: this.audience,
    });

    if (typeof payload.sub !== 'string' || !payload.sub) {
      throw new Error('Token missing sub');
    }
    return {
      id: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : '',
    };
  }
}

const ROLE_RANK: Record<WorkspaceRole, number> = {
  viewer: 1,
  admin: 2,
  owner: 3,
};

export function hasRequiredRole(actual: WorkspaceRole, required: WorkspaceRole): boolean {
  return ROLE_RANK[actual] >= ROLE_RANK[required];
}

export function createJwtAuthMiddleware(verifier: JwtVerifier) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const header = req.header('authorization');
    if (!header || !header.startsWith('Bearer ')) {
      next(new UnauthorizedError('Missing Bearer access token'));
      return;
    }
    const token = header.slice('Bearer '.length).trim();
    if (!token) {
      next(new UnauthorizedError('Missing Bearer access token'));
      return;
    }

    try {
      req.user = await verifier.verify(token);
      next();
    } catch {
      next(new UnauthorizedError('Invalid or expired access token', 'INVALID_ACCESS_TOKEN'));
    }
  };
}

/**
 * Enforces workspace membership & RBAC (`viewer` < `admin` < `owner`).
 * Tenant isolation is derived ONLY from verified DB membership rows.
 */
export function createRbacMiddleware(repo: CoreRepository, minRole: WorkspaceRole) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const user = req.user;
    const wsId = req.params.wsId;
    if (!user) {
      next(new UnauthorizedError('Authentication required'));
      return;
    }
    if (typeof wsId !== 'string' || !wsId) {
      next(new ForbiddenError('Missing workspace identifier'));
      return;
    }

    const membership = await repo.getMembership(wsId, user.id);
    if (!membership || !hasRequiredRole(membership.role, minRole)) {
      next(new ForbiddenError('Insufficient workspace permissions'));
      return;
    }

    req.workspaceId = wsId;
    req.workspaceRole = membership.role;
    next();
  };
}

/**
 * Authenticates machine-to-machine event producers via workspace API key.
 * Accepts either `X-API-Key: ak_...` or `Authorization: Bearer ak_...`.
 */
export function createApiKeyAuthMiddleware(repo: CoreRepository) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    let rawKey = req.header('x-api-key')?.trim();
    if (!rawKey) {
      const auth = req.header('authorization');
      if (auth?.startsWith('Bearer ak_')) {
        rawKey = auth.slice('Bearer '.length).trim();
      }
    }

    if (!rawKey || !rawKey.startsWith('ak_')) {
      next(new UnauthorizedError('Missing valid API key', 'INVALID_API_KEY'));
      return;
    }

    const keyHash = hashApiKey(rawKey);
    const apiKey = await repo.findActiveApiKeyByHash(keyHash);
    if (!apiKey) {
      next(new UnauthorizedError('Invalid or revoked API key', 'INVALID_API_KEY'));
      return;
    }

    req.workspaceId = apiKey.workspaceId;
    req.apiKeyId = apiKey.id;
    // Best-effort non-blocking usage timestamp update
    void repo.touchApiKeyLastUsed(apiKey.id).catch(() => {});
    next();
  };
}

export function createRateLimitMiddleware(
  limiter: RateLimiter,
  options: {
    limit: number;
    windowSeconds: number;
    keyFn: (req: Request) => string;
    failOpen?: boolean;
  },
) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const result = await limiter.consume(
        options.keyFn(req),
        options.limit,
        options.windowSeconds,
      );
      res.setHeader('X-RateLimit-Limit', String(result.limit));
      res.setHeader('X-RateLimit-Remaining', String(result.remaining));
      res.setHeader('X-RateLimit-Reset', String(Math.ceil(result.resetAtMs / 1000)));

      if (!result.allowed) {
        res.setHeader('Retry-After', String(result.retryAfterSeconds));
        next(new RateLimitError(result.retryAfterSeconds));
        return;
      }
      next();
    } catch (err) {
      if (options.failOpen) {
        next();
        return;
      }
      next(err);
    }
  };
}
