import type { Redis } from 'ioredis';

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtMs: number;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult>;
}

/**
 * Atomic Lua script: increments counter, sets expiry ONLY on first hit, returns {count, pttlMs}.
 * Executes in a SINGLE Redis round-trip / command (protects Upstash's 500K/mo free cap)
 * and prevents the INCR+EXPIRE race condition where a crash leaves a key with no TTL.
 */
const FIXED_WINDOW_LUA = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local pttl = redis.call('PTTL', KEYS[1])
if pttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  pttl = tonumber(ARGV[1])
end
return { current, pttl }
`;

export class RedisRateLimiter implements RateLimiter {
  constructor(
    private readonly redis: Pick<Redis, 'eval'>,
    private readonly keyPrefix = 'ackwell:rl',
  ) {}

  async consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const windowMs = windowSeconds * 1000;
    const namespacedKey = `${this.keyPrefix}:${key}`;
    const raw = (await this.redis.eval(FIXED_WINDOW_LUA, 1, namespacedKey, String(windowMs))) as [
      number | string,
      number | string,
    ];

    const count = Number(raw[0]);
    const pttlMs = Math.max(0, Number(raw[1]));
    const allowed = count <= limit;
    const remaining = Math.max(0, limit - count);
    const resetAtMs = Date.now() + pttlMs;
    const retryAfterSeconds = allowed ? 0 : Math.max(1, Math.ceil(pttlMs / 1000));

    return { allowed, limit, remaining, resetAtMs, retryAfterSeconds };
  }
}

/**
 * Lightweight in-memory fallback / unit-test fake (NOT safe across multiple API instances).
 */
export class InMemoryRateLimiter implements RateLimiter {
  private readonly buckets = new Map<string, { count: number; resetAtMs: number }>();

  async consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const now = Date.now();
    const windowMs = windowSeconds * 1000;
    let bucket = this.buckets.get(key);

    if (!bucket || bucket.resetAtMs <= now) {
      bucket = { count: 0, resetAtMs: now + windowMs };
      this.buckets.set(key, bucket);
    }

    bucket.count += 1;
    const allowed = bucket.count <= limit;
    const remaining = Math.max(0, limit - bucket.count);
    const retryAfterSeconds = allowed
      ? 0
      : Math.max(1, Math.ceil((bucket.resetAtMs - now) / 1000));

    return {
      allowed,
      limit,
      remaining,
      resetAtMs: bucket.resetAtMs,
      retryAfterSeconds,
    };
  }
}
