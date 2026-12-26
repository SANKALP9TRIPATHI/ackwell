import { createDatabase, createLogger, RedisRateLimiter } from '@ackwell/shared';
import { Redis } from 'ioredis';
import { createAuthApp } from './app.js';
import { loadAuthEnv } from './config/env.js';
import { DrizzleAuthRepository } from './modules/auth/auth.repository.js';
import { GitHubOAuthClient } from './modules/auth/github-oauth.client.js';
import { TokenService } from './modules/auth/token.service.js';

const env = loadAuthEnv();
const logger = createLogger('auth-service');
const database = createDatabase(env.databaseUrl, env.dbPool);
const redis = new Redis(env.redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
redis.on('error', (err) => logger.warn({ err }, 'redis_connection_error'));
void redis.connect().catch(() => {});

const tokenService = new TokenService({
  privateKeyPem: env.jwtPrivateKeyPem,
  publicKeyPem: env.jwtPublicKeyPem,
  keyId: env.jwtKeyId,
  issuer: env.jwtIssuer,
  audience: env.jwtAudience,
  accessTokenTtlSeconds: env.accessTokenTtlSeconds,
});

const githubOAuth = env.github ? new GitHubOAuthClient(env.github) : null;
const repo = new DrizzleAuthRepository(database.db);

const app = createAuthApp({
  repo,
  tokenService,
  githubOAuth,
  logger,
  isProduction: env.nodeEnv === 'production',
  allowedOrigins: env.corsAllowedOrigins,
  frontendBaseUrl: env.frontendBaseUrl,
  refreshTokenTtlSeconds: env.refreshTokenTtlSeconds,
  rateLimiter: new RedisRateLimiter(redis),
  rateLimitAuthPerMin: env.rateLimitAuthPerMin,
});

const server = app.listen(env.port, () => {
  logger.info(
    {
      port: env.port,
      githubOAuthEnabled: Boolean(githubOAuth),
      rateLimitAuthPerMin: env.rateLimitAuthPerMin,
      dbPoolMax: env.dbPool.max,
    },
    'auth_service_started',
  );
});

function shutdown(signal: string): void {
  logger.info({ signal }, 'auth_service_shutting_down');
  const forceTimer = setTimeout(() => {
    logger.error('forced_shutdown_timeout');
    process.exit(1);
  }, 10_000);
  forceTimer.unref();

  server.close(async () => {
    try {
      await Promise.allSettled([database.close(), redis.quit()]);
      logger.info('auth_service_stopped_cleanly');
      process.exit(0);
    } catch (err) {
      logger.error({ err }, 'shutdown_error');
      process.exit(1);
    }
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
