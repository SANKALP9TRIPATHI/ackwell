import type { DeliveryOutcome } from '@ackwell/shared';

export const DEFAULT_RETRY_DELAYS_SECONDS = [10, 30, 120, 600, 1800] as const;

/**
 * Classifies an HTTP response status code according to ADR-0001:
 *  - 2xx           -> succeeded
 *  - 408, 429, 5xx -> retryable_failure (transient / rate-limited / server error)
 *  - 3xx, other 4xx -> permanent_failure (fail fast straight to DLQ; never chase 3xx!)
 */
export function classifyHttpStatus(statusCode: number): DeliveryOutcome {
  if (statusCode >= 200 && statusCode < 300) {
    return 'succeeded';
  }
  if (statusCode === 408 || statusCode === 429 || statusCode >= 500) {
    return 'retryable_failure';
  }
  return 'permanent_failure';
}

/**
 * Computes next retry delay in milliseconds using exponential schedule + ±20% jitter.
 * Jitter prevents a thundering herd when a customer's recovering server gets hammered
 * by all failed deliveries at the exact same millisecond.
 *
 * @param retryNumber 1-indexed retry count (1 after the initial attempt failed)
 */
export function computeRetryDelayMs(
  retryNumber: number,
  scheduleSeconds: readonly number[] = DEFAULT_RETRY_DELAYS_SECONDS,
  randomFn: () => number = Math.random,
): number {
  if (scheduleSeconds.length === 0) {
    return 10_000;
  }
  const idx = Math.min(Math.max(0, retryNumber - 1), scheduleSeconds.length - 1);
  const baseSeconds = scheduleSeconds[idx] ?? 10;
  const jitterFactor = 0.8 + randomFn() * 0.4; // [0.8, 1.2)
  return Math.max(100, Math.round(baseSeconds * 1000 * jitterFactor));
}

export function parseRetrySchedule(envValue: string | undefined): number[] {
  if (!envValue) return [...DEFAULT_RETRY_DELAYS_SECONDS];
  const parsed = envValue
    .split(',')
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isFinite(n) && n > 0);
  return parsed.length > 0 ? parsed : [...DEFAULT_RETRY_DELAYS_SECONDS];
}
