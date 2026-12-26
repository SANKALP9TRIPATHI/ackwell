import {
  createErrorHandler,
  createHttpLoggerMiddleware,
  createRequestIdMiddleware,
  NotFoundError,
  RateLimitError,
  type RateLimiter,
} from '@ackwell/shared';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type Express, type RequestHandler } from 'express';
import helmet from 'helmet';
import type { Logger } from 'pino';
import { AuthController } from './modules/auth/auth.controller.js';
import type { AuthRepository } from './modules/auth/auth.repository.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { AuthService } from './modules/auth/auth.service.js';
import type { GitHubOAuthClient } from './modules/auth/github-oauth.client.js';
import { PasswordHasher } from './modules/auth/password-hasher.js';
import type { TokenService } from './modules/auth/token.service.js';

export interface AuthAppDeps {
  repo: AuthRepository;
  tokenService: TokenService;
  githubOAuth: GitHubOAuthClient | null;
  logger: Logger;
  isProduction: boolean;
  allowedOrigins: string[];
  frontendBaseUrl: string;
  refreshTokenTtlSeconds: number;
  rateLimiter?: RateLimiter;
  rateLimitAuthPerMin?: number;
}

function createAuthRateLimitMiddleware(
  limiter: RateLimiter,
  limitPerMin: number,
  logger: Logger,
): RequestHandler {
  return async (req, res, next) => {
    try {
      const ip = req.ip ?? 'unknown';
      const result = await limiter.consume(`auth:ip:${ip}`, limitPerMin, 60);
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
      // Log and fail open so a brief Redis blip doesn't lock out all users
      logger.warn({ err, requestId: req.requestId }, 'auth_rate_limiter_unavailable');
      next();
    }
  };
}

/**
 * Composition root for the Auth Service (manual Constructor DI — no framework magic).
 * Accepting deps makes HTTP integration tests trivial to wire with fakes or real Postgres!
 */
export function createAuthApp(deps: AuthAppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(helmet());
  app.use(
    cors({
      origin: (origin, callback) => {
        // Allow server-to-server / curl requests with no Origin header.
        if (!origin || deps.allowedOrigins.includes(origin)) {
          callback(null, true);
        } else {
          callback(null, false);
        }
      },
      credentials: true,
    }),
  );
  app.use(express.json({ limit: '16kb' }));
  app.use(cookieParser());
  app.use(createRequestIdMiddleware());
  app.use(createHttpLoggerMiddleware(deps.logger));

  const passwordHasher = new PasswordHasher();
  const authService = new AuthService(deps.repo, deps.tokenService, passwordHasher, {
    refreshTokenTtlSeconds: deps.refreshTokenTtlSeconds,
  });
  const controller = new AuthController(authService, deps.tokenService, deps.githubOAuth, {
    isProduction: deps.isProduction,
    refreshTokenTtlSeconds: deps.refreshTokenTtlSeconds,
    allowedOrigins: deps.allowedOrigins,
    frontendBaseUrl: deps.frontendBaseUrl,
  });

  const authRateLimit = deps.rateLimiter
    ? createAuthRateLimitMiddleware(deps.rateLimiter, deps.rateLimitAuthPerMin ?? 10, deps.logger)
    : undefined;

  app.get('/.well-known/jwks.json', controller.jwks);
  app.use('/auth', createAuthRouter(controller, authRateLimit ? { authRateLimit } : {}));

  app.use((_req, _res, next) => {
    next(new NotFoundError('Route not found'));
  });
  app.use(createErrorHandler(deps.logger));

  return app;
}
