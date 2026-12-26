import { createDatabase, createLogger, SecretCipher } from '@ackwell/shared';
import { z } from 'zod';
import { parseRetrySchedule } from './backoff.js';
import { DeliveryWorker, DrizzleDeliveryQueueRepository } from './delivery.worker.js';
import { SafeOutboundHttpClient } from './outbound-http.js';

export { DeliveryWorker, DrizzleDeliveryQueueRepository } from './delivery.worker.js';
export { SafeOutboundHttpClient } from './outbound-http.js';
export { classifyHttpStatus, computeRetryDelayMs, parseRetrySchedule } from './backoff.js';

const envSchema = z.object({
  DATABASE_URL: z.string().min(1),
  SIGNING_KEY_ENCRYPTION_SECRET: z.string().regex(/^[a-fA-F0-9]{64}$/),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(50).optional(),
  DB_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300_000).default(30_000),
  DB_CONN_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30_000).default(5_000),
  WORKER_ID: z.string().min(1).default('worker-1'),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(5),
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().min(100).max(60_000).default(500),
  WEBHOOK_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5000),
  WEBHOOK_RETRY_DELAYS_SEC: z.string().optional(),
  ALLOW_PRIVATE_WEBHOOK_TARGETS: z.string().optional(),
});

function main(): void {
  const env = envSchema.parse(process.env);
  const logger = createLogger('worker');
  const database = createDatabase(env.DATABASE_URL, {
    max: env.DB_POOL_MAX ?? env.WORKER_CONCURRENCY + 2,
    idleTimeoutMillis: env.DB_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: env.DB_CONN_TIMEOUT_MS,
  });
  const cipher = new SecretCipher(env.SIGNING_KEY_ENCRYPTION_SECRET);
  const allowPrivate = env.ALLOW_PRIVATE_WEBHOOK_TARGETS === 'true';

  const worker = new DeliveryWorker(
    new DrizzleDeliveryQueueRepository(database.db),
    cipher,
    new SafeOutboundHttpClient({ allowPrivateTargets: allowPrivate }),
    logger,
    {
      workerId: env.WORKER_ID,
      concurrency: env.WORKER_CONCURRENCY,
      pollIntervalMs: env.WORKER_POLL_INTERVAL_MS,
      timeoutMs: env.WEBHOOK_TIMEOUT_MS,
      retryScheduleSeconds: parseRetrySchedule(env.WEBHOOK_RETRY_DELAYS_SEC),
    },
  );

  worker.start();

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'worker_shutting_down');
    await worker.stop();
    await database.close();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

// Run automatically only when executed directly (not imported by core-api or tests)
if (process.argv[1]?.endsWith('index.js') || process.argv[1]?.endsWith('index.ts')) {
  main();
}
