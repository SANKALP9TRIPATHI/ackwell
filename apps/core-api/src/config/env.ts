import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  INSTANCE_ID: z.string().min(1).default('core-api-local'),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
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
});

export interface CoreEnv {
  nodeEnv: 'development' | 'test' | 'production';
  logLevel: string;
  port: number;
  instanceId: string;
  databaseUrl: string;
  redisUrl: string;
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
  };
}
