import { randomBytes } from 'node:crypto';
import { createLogger, SecretCipher, uuidv7, verifyWebhookSignature } from '@ackwell/shared';
import { describe, expect, it, vi } from 'vitest';
import { classifyHttpStatus, computeRetryDelayMs } from '../src/backoff.js';
import {
  DeliveryWorker,
  type ClaimedDeliveryJob,
  type DeliveryQueueRepository,
  type RecordAttemptInput,
} from '../src/delivery.worker.js';
import { MAX_RESPONSE_BODY_BYTES, SafeOutboundHttpClient } from '../src/outbound-http.js';

function makeJob(
  cipher: SecretCipher,
  secret: string,
  overrides?: Partial<ClaimedDeliveryJob>,
): ClaimedDeliveryJob {
  const enc = cipher.encrypt(secret);
  return {
    deliveryId: uuidv7(),
    workspaceId: uuidv7(),
    eventId: uuidv7(),
    eventType: 'order.created',
    payload: { orderId: 'ord_1' },
    endpointId: uuidv7(),
    endpointUrl: 'https://hooks.example.com/receive',
    secretCiphertext: enc.ciphertext,
    secretIv: enc.iv,
    secretAuthTag: enc.authTag,
    attemptCount: 0,
    maxAttempts: 6,
    ...overrides,
  };
}

function makeSilentLogger() {
  const logger = createLogger('worker-test');
  logger.level = 'silent';
  return logger;
}

describe('backoff & status classification', () => {
  it('classifies HTTP status codes per ADR-0001', () => {
    expect(classifyHttpStatus(200)).toBe('succeeded');
    expect(classifyHttpStatus(204)).toBe('succeeded');
    expect(classifyHttpStatus(408)).toBe('retryable_failure');
    expect(classifyHttpStatus(429)).toBe('retryable_failure');
    expect(classifyHttpStatus(500)).toBe('retryable_failure');
    expect(classifyHttpStatus(503)).toBe('retryable_failure');
    expect(classifyHttpStatus(302)).toBe('permanent_failure');
    expect(classifyHttpStatus(400)).toBe('permanent_failure');
    expect(classifyHttpStatus(404)).toBe('permanent_failure');
  });

  it('computes bounded jitter around exponential schedule', () => {
    expect(computeRetryDelayMs(1, [10, 30, 120], () => 0)).toBe(8000);
    expect(computeRetryDelayMs(1, [10, 30, 120], () => 0.5)).toBe(10000);
    expect(computeRetryDelayMs(1, [10, 30, 120], () => 1)).toBe(12000);
    expect(computeRetryDelayMs(99, [10, 30, 120], () => 0.5)).toBe(120000);
  });
});

describe('SafeOutboundHttpClient', () => {
  it('caps response body reading at 4 KB and uses redirect: manual', async () => {
    const bigBody = 'A'.repeat(MAX_RESPONSE_BODY_BYTES * 3);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(bigBody, { status: 200, headers: { 'x-test': 'ok' } }));
    const client = new SafeOutboundHttpClient({}, async () => ['93.184.216.34'], fetchMock);

    const res = await client.post({
      url: 'https://hooks.example.com/wh',
      body: '{}',
      headers: { 'Content-Type': 'application/json' },
      timeoutMs: 5000,
    });

    expect(res.statusCode).toBe(200);
    expect(res.bodySnippet.length).toBe(MAX_RESPONSE_BODY_BYTES);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://hooks.example.com/wh',
      expect.objectContaining({ redirect: 'manual' }),
    );
  });

  it('blocks DNS resolving to private IP before calling fetch', async () => {
    const fetchMock = vi.fn();
    const client = new SafeOutboundHttpClient({}, async () => ['169.254.169.254'], fetchMock);

    await expect(
      client.post({
        url: 'https://rebind.example.com/wh',
        body: '{}',
        headers: {},
        timeoutMs: 5000,
      }),
    ).rejects.toThrow(/SSRF/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('DeliveryWorker', () => {
  it('signs outbound payload with verifiable HMAC-SHA256 and marks delivered on 200', async () => {
    const cipher = new SecretCipher(randomBytes(32).toString('hex'));
    const secret = 'whsec_worker_test';
    const job = makeJob(cipher, secret);
    const recorded: RecordAttemptInput[] = [];

    const repo: DeliveryQueueRepository = {
      claimDueDeliveries: async () => [job],
      recordAttemptAndTransition: async (input) => {
        recorded.push(input);
      },
    };

    let capturedBody = '';
    let capturedSig = '';
    const worker = new DeliveryWorker(
      repo,
      cipher,
      {
        post: async (req) => {
          capturedBody = req.body;
          capturedSig = req.headers['X-Ackwell-Signature'] ?? '';
          return { statusCode: 200, headers: {}, bodySnippet: 'ok', latencyMs: 12 };
        },
      },
      makeSilentLogger(),
      { workerId: 'w-1', concurrency: 2, pollIntervalMs: 1000, timeoutMs: 5000 },
    );

    await worker.pollAndProcessBatch();

    expect(recorded).toHaveLength(1);
    expect(recorded[0]!.nextStatus).toBe('delivered');
    expect(
      verifyWebhookSignature({ secret, rawBody: capturedBody, signatureHeader: capturedSig }),
    ).toBe(true);
  });

  it('schedules retry on 503 and moves to dead (DLQ) on final attempt or non-retryable 404', async () => {
    const cipher = new SecretCipher(randomBytes(32).toString('hex'));
    const recorded: RecordAttemptInput[] = [];
    const repo: DeliveryQueueRepository = {
      claimDueDeliveries: async () => [],
      recordAttemptAndTransition: async (input) => {
        recorded.push(input);
      },
    };

    // Case 1: 503 on attempt 1 -> retry pending with future nextAttemptAt
    const worker503 = new DeliveryWorker(
      repo,
      cipher,
      {
        post: async () => ({
          statusCode: 503,
          headers: {},
          bodySnippet: 'down',
          latencyMs: 25,
        }),
      },
      makeSilentLogger(),
      { workerId: 'w-1', concurrency: 2, pollIntervalMs: 1000, timeoutMs: 5000 },
    );
    await worker503.processJob(makeJob(cipher, 'sec', { attemptCount: 0, maxAttempts: 6 }));
    expect(recorded[0]!.nextStatus).toBe('pending');
    expect(recorded[0]!.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());

    // Case 2: 503 on final attempt (6/6) -> dead (DLQ)
    await worker503.processJob(makeJob(cipher, 'sec', { attemptCount: 5, maxAttempts: 6 }));
    expect(recorded[1]!.nextStatus).toBe('dead');

    // Case 3: 404 on attempt 1 -> fail fast straight to dead (DLQ)
    const worker404 = new DeliveryWorker(
      repo,
      cipher,
      {
        post: async () => ({
          statusCode: 404,
          headers: {},
          bodySnippet: 'not found',
          latencyMs: 10,
        }),
      },
      makeSilentLogger(),
      { workerId: 'w-1', concurrency: 2, pollIntervalMs: 1000, timeoutMs: 5000 },
    );
    await worker404.processJob(makeJob(cipher, 'sec', { attemptCount: 0, maxAttempts: 6 }));
    expect(recorded[2]!.nextStatus).toBe('dead');
    expect(recorded[2]!.outcome).toBe('permanent_failure');
  });
});
