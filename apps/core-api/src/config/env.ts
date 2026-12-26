import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  INSTANCE_ID: z.string().min(1).default('core-api-local'),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(8),
  DB_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300_000).default(30_000),
  DB_CONN_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30_000).default(5_000),
  AUTH_JWKS_URL: z.string().url(),
  JWT_ISSUER: z.string().min(1).default('ackwell-auth'),
  JWT_AUDIENCE: z.string().min(1).default('ackwell-api'),
  CORS_ALLOWED_ORIGINS: z.string().default('http://localhost:5173'),
  SIGNING_KEY_ENCRYPTION_SECRET: z.string().regex(/^[a-fA-F0-9]{64}$/),
  ALLOW_PRIVATE_WEBHOOK_TARGETS: z.string().optional(),
  RATE_LIMIT_API_PER_MIN: z.coerce.number().int().positive().default(120),
  RATE_LIMIT_INGEST_PER_MIN: z.coerce.number().int().positive().default(60),
  METRICS_TOKEN: z.string().optional(),
  RUN_WORKER: z.string().optional(),
  WORKER_ID: z.string().min(1).default('embedded-worker-1'),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(3),
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().min(100).max(60_000).default(5000),
  WEBHOOK_TIMEOUT_MS: z.coerce.number().int().min(500).max(30_000).default(5000),
  WEBHOOK_RETRY_DELAYS_SEC: z.string().optional(),
});

export interface CoreEnv {
  nodeEnv: 'development' | 'test' | 'production';
  logLevel: string;
  port: number;
  instanceId: string;
  databaseUrl: string;
  redisUrl: string;
  dbPool: {
    max: number;
    idleTimeoutMillis: number;
    connectionTimeoutMillis: number;
  };
  authJwksUrl: string;
  jwtIssuer: string;
  jwtAudience: string;
  corsAllowedOrigins: string[];
  signingKeyEncryptionSecret: string;
  allowPrivateWebhookTargets: boolean;
  rateLimitApiPerMin: number;
  rateLimitIngestPerMin: number;
  metricsToken: string | null;
  runWorker: boolean;
  worker: {
    workerId: string;
    concurrency: number;
    pollIntervalMs: number;
    timeoutMs: number;
    retryDelaysEnv: string | undefined;
  };
}

export function loadCoreEnv(raw: NodeJS.ProcessEnv = process.env): CoreEnv {
  const parsed = envSchema.parse(raw);
  return {
    nodeEnv: parsed.NODE_ENV,
    logLevel: parsed.LOG_LEVEL,
    port: parsed.API_PORT,
    instanceId: parsed.INSTANCE_ID,
    databaseUrl: parsed.DATABASE_URL,
    redisUrl: parsed.REDIS_URL,
    dbPool: {
      max: parsed.DB_POOL_MAX,
      idleTimeoutMillis: parsed.DB_IDLE_TIMEOUT_MS,
      connectionTimeoutMillis: parsed.DB_CONN_TIMEOUT_MS,
    },
    authJwksUrl: parsed.AUTH_JWKS_URL,
    jwtIssuer: parsed.JWT_ISSUER,
    jwtAudience: parsed.JWT_AUDIENCE,
    corsAllowedOrigins: parsed.CORS_ALLOWED_ORIGINS.split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    signingKeyEncryptionSecret: parsed.SIGNING_KEY_ENCRYPTION_SECRET,
    allowPrivateWebhookTargets: parsed.ALLOW_PRIVATE_WEBHOOK_TARGETS === 'true',
    rateLimitApiPerMin: parsed.RATE_LIMIT_API_PER_MIN,
    rateLimitIngestPerMin: parsed.RATE_LIMIT_INGEST_PER_MIN,
    metricsToken: parsed.METRICS_TOKEN?.trim() || null,
    runWorker: parsed.RUN_WORKER === 'true',
    worker: {
      workerId: parsed.WORKER_ID,
      concurrency: parsed.WORKER_CONCURRENCY,
      pollIntervalMs: parsed.WORKER_POLL_INTERVAL_MS,
      timeoutMs: parsed.WEBHOOK_TIMEOUT_MS,
      retryDelaysEnv: parsed.WEBHOOK_RETRY_DELAYS_SEC,
    },
  };
}
