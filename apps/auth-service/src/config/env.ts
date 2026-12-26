import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  AUTH_PORT: z.coerce.number().int().min(1).max(65535).default(4001),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(5),
  DB_IDLE_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300_000).default(30_000),
  DB_CONN_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30_000).default(5_000),
  RATE_LIMIT_AUTH_PER_MIN: z.coerce.number().int().positive().default(10),
  JWT_PRIVATE_KEY_PEM: z.string().min(1),
  JWT_PUBLIC_KEY_PEM: z.string().min(1),
  JWT_KEY_ID: z.string().min(1).default('ackwell-key-1'),
  JWT_ISSUER: z.string().min(1).default('ackwell-auth'),
  JWT_AUDIENCE: z.string().min(1).default('ackwell-api'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(604_800),
  CORS_ALLOWED_ORIGINS: z.string().default('http://localhost:5173'),
  FRONTEND_BASE_URL: z.string().url().default('http://localhost:5173'),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  GITHUB_CALLBACK_URL: z.string().url().optional(),
});

export interface AuthEnv {
  nodeEnv: 'development' | 'test' | 'production';
  logLevel: string;
  port: number;
  databaseUrl: string;
  redisUrl: string;
  dbPool: {
    max: number;
    idleTimeoutMillis: number;
    connectionTimeoutMillis: number;
  };
  rateLimitAuthPerMin: number;
  jwtPrivateKeyPem: string;
  jwtPublicKeyPem: string;
  jwtKeyId: string;
  jwtIssuer: string;
  jwtAudience: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  corsAllowedOrigins: string[];
  frontendBaseUrl: string;
  github: {
    clientId: string;
    clientSecret: string;
    callbackUrl: string;
  } | null;
}

function unescapePem(pem: string): string {
  return pem.replace(/\\n/g, '\n');
}

export function loadAuthEnv(raw: NodeJS.ProcessEnv = process.env): AuthEnv {
  const parsed = envSchema.parse(raw);
  const github =
    parsed.GITHUB_CLIENT_ID && parsed.GITHUB_CLIENT_SECRET && parsed.GITHUB_CALLBACK_URL
      ? {
          clientId: parsed.GITHUB_CLIENT_ID,
          clientSecret: parsed.GITHUB_CLIENT_SECRET,
          callbackUrl: parsed.GITHUB_CALLBACK_URL,
        }
      : null;

  return {
    nodeEnv: parsed.NODE_ENV,
    logLevel: parsed.LOG_LEVEL,
    port: parsed.AUTH_PORT,
    databaseUrl: parsed.DATABASE_URL,
    redisUrl: parsed.REDIS_URL,
    dbPool: {
      max: parsed.DB_POOL_MAX,
      idleTimeoutMillis: parsed.DB_IDLE_TIMEOUT_MS,
      connectionTimeoutMillis: parsed.DB_CONN_TIMEOUT_MS,
    },
    rateLimitAuthPerMin: parsed.RATE_LIMIT_AUTH_PER_MIN,
    jwtPrivateKeyPem: unescapePem(parsed.JWT_PRIVATE_KEY_PEM),
    jwtPublicKeyPem: unescapePem(parsed.JWT_PUBLIC_KEY_PEM),
    jwtKeyId: parsed.JWT_KEY_ID,
    jwtIssuer: parsed.JWT_ISSUER,
    jwtAudience: parsed.JWT_AUDIENCE,
    accessTokenTtlSeconds: parsed.ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTtlSeconds: parsed.REFRESH_TOKEN_TTL_SECONDS,
    corsAllowedOrigins: parsed.CORS_ALLOWED_ORIGINS.split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    frontendBaseUrl: parsed.FRONTEND_BASE_URL,
    github,
  };
}
