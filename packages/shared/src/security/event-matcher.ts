import { createHash, randomBytes } from 'node:crypto';

/**
 * Matches an event type (e.g. "order.created") against endpoint subscription patterns:
 *  - "*"             -> matches all events
 *  - "order.*"       -> matches "order.created", "order.paid", "order.item.added"
 *  - "order.created" -> exact match only
 */
export function matchesEventPattern(eventType: string, pattern: string): boolean {
  if (pattern === '*') return true;
  if (pattern.endsWith('.*')) {
    const prefix = pattern.slice(0, -1); // keeps trailing dot, e.g. "order."
    return eventType.startsWith(prefix) && eventType.length > prefix.length;
  }
  return eventType === pattern;
}

export function endpointMatchesEvent(eventType: string, patterns: readonly string[]): boolean {
  return patterns.some((pattern) => matchesEventPattern(eventType, pattern));
}

export interface GeneratedApiKey {
  rawKey: string; // shown ONCE to user
  keyPrefix: string; // safe to display in dashboard, e.g. "ak_live_9f2a1b3c"
  keyHash: string; // SHA-256 hex stored in DB
}

export function hashApiKey(rawKey: string): string {
  return createHash('sha256').update(rawKey, 'utf8').digest('hex');
}

export function generateApiKey(envPrefix: 'live' | 'test' = 'live'): GeneratedApiKey {
  const randomPart = randomBytes(24).toString('base64url');
  const rawKey = `ak_${envPrefix}_${randomPart}`;
  const keyPrefix = rawKey.slice(0, 16);
  return {
    rawKey,
    keyPrefix,
    keyHash: hashApiKey(rawKey),
  };
}
