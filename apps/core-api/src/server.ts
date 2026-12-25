import { createDatabase, createLogger, RedisRateLimiter, SecretCipher } from '@ackwell/shared';
import { Redis } from 'ioredis';
import { createCoreApp } from './app.js';
import { loadCoreEnv } from './config/env.js';
import { JwksJwtVerifier } from './middleware/auth.middleware.js';
import { DrizzleCoreRepository } from './repositories/core.repository.js';

const env = loadCoreEnv();
const logger = createLogger(`core-api:${env.instanceId}`);
const database = createDatabase(env.databaseUrl);
const redis = new Redis(env.redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
redis.on('error', (err) => logger.warn({ err }, 'redis_connection_error'));
void redis.connect().catch(() => {});

const app = createCoreApp({
  repo: new DrizzleCoreRepository(database.db),
  jwtVerifier: new JwksJwtVerifier(env.authJwksUrl, env.jwtIssuer, env.jwtAudience),
  rateLimiter: new RedisRateLimiter(redis),
  cipher: new SecretCipher(env.signingKeyEncryptionSecret),
  logger,
  instanceId: env.instanceId,
  allowedOrigins: env.corsAllowedOrigins,
  ssrfOptions: { allowPrivateTargets: env.allowPrivateWebhookTargets },
  rateLimitApiPerMin: env.rateLimitApiPerMin,
  rateLimitIngestPerMin: env.rateLimitIngestPerMin,
  metricsToken: env.metricsToken,
  readiness: {
    async check() {
      let postgres = false;
      let redisOk = false;
      try {
        await database.pool.query('SELECT 1');
        postgres = true;
      } catch {
        postgres = false;
      }
      try {
        redisOk = (await redis.ping()) === 'PONG';
      } catch {
        redisOk = false;
      }
      return { ok: postgres && redisOk, postgres, redis: redisOk };
    },
  },
});

const server = app.listen(env.port, () => {
  logger.info(
    { port: env.port, instanceId: env.instanceId, runWorker: env.runWorker },
    'core_api_started',
  );
});

function shutdown(signal: string): void {
  logger.info({ signal }, 'core_api_shutting_down');
  const forceTimer = setTimeout(() => process.exit(1), 10_000);
  forceTimer.unref();

  server.close(async () => {
    try {
      await Promise.allSettled([database.close(), redis.quit()]);
      logger.info('core_api_stopped_cleanly');
      process.exit(0);
    } catch (err) {
      logger.error({ err }, 'shutdown_error');
      process.exit(1);
    }
  });
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
