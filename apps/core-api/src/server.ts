import { createDatabase, createLogger, RedisRateLimiter, SecretCipher } from '@ackwell/shared';
import {
  DeliveryWorker,
  DrizzleDeliveryQueueRepository,
  parseRetrySchedule,
  SafeOutboundHttpClient,
} from '@ackwell/worker';
import { Redis } from 'ioredis';
import { createCoreApp } from './app.js';
import { loadCoreEnv } from './config/env.js';
import { JwksJwtVerifier } from './middleware/auth.middleware.js';
import { DrizzleCoreRepository } from './repositories/core.repository.js';

const env = loadCoreEnv();
const logger = createLogger(`core-api:${env.instanceId}`);
const database = createDatabase(env.databaseUrl, env.dbPool);
const redis = new Redis(env.redisUrl, { maxRetriesPerRequest: 2, lazyConnect: true });
redis.on('error', (err) => logger.warn({ err }, 'redis_connection_error'));
void redis.connect().catch(() => {});

const cipher = new SecretCipher(env.signingKeyEncryptionSecret);
const ssrfOptions = { allowPrivateTargets: env.allowPrivateWebhookTargets };

const app = createCoreApp({
  repo: new DrizzleCoreRepository(database.db),
  jwtVerifier: new JwksJwtVerifier(env.authJwksUrl, env.jwtIssuer, env.jwtAudience),
  rateLimiter: new RedisRateLimiter(redis),
  cipher,
  logger,
  instanceId: env.instanceId,
  allowedOrigins: env.corsAllowedOrigins,
  ssrfOptions,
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

// Optional embedded worker mode (RUN_WORKER=true) for single-service free-tier deployments.
let embeddedWorker: DeliveryWorker | null = null;
if (env.runWorker) {
  embeddedWorker = new DeliveryWorker(
    new DrizzleDeliveryQueueRepository(database.db),
    cipher,
    new SafeOutboundHttpClient(ssrfOptions),
    logger.child({ component: 'embedded-worker' }),
    {
      workerId: env.worker.workerId,
      concurrency: env.worker.concurrency,
      pollIntervalMs: env.worker.pollIntervalMs,
      timeoutMs: env.worker.timeoutMs,
      retryScheduleSeconds: parseRetrySchedule(env.worker.retryDelaysEnv),
    },
  );
  embeddedWorker.start();
}

const server = app.listen(env.port, () => {
  logger.info(
    {
      port: env.port,
      instanceId: env.instanceId,
      runWorker: env.runWorker,
      dbPoolMax: env.dbPool.max,
    },
    'core_api_started',
  );
});

function shutdown(signal: string): void {
  logger.info({ signal }, 'core_api_shutting_down');
  const forceTimer = setTimeout(() => process.exit(1), 10_000);
  forceTimer.unref();

  server.close(async () => {
    try {
      if (embeddedWorker) {
        await embeddedWorker.stop();
      }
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
