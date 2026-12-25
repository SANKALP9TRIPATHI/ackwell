import {
  deliveries,
  deliveryAttempts,
  endpoints,
  events,
  signWebhookPayload,
  type AppDatabase,
  type DeliveryOutcome,
  type SecretCipher,
} from '@ackwell/shared';
import { eq, inArray, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import { classifyHttpStatus, computeRetryDelayMs, DEFAULT_RETRY_DELAYS_SECONDS } from './backoff.js';
import type { OutboundHttpClient } from './outbound-http.js';

export interface ClaimedDeliveryJob {
  deliveryId: string;
  workspaceId: string;
  eventId: string;
  eventType: string;
  payload: Record<string, unknown>;
  endpointId: string;
  endpointUrl: string;
  secretCiphertext: Buffer;
  secretIv: Buffer;
  secretAuthTag: Buffer;
  attemptCount: number;
  maxAttempts: number;
}

export interface RecordAttemptInput {
  deliveryId: string;
  attemptNumber: number;
  requestHeaders: Record<string, string>;
  responseStatus: number | null;
  responseHeaders: Record<string, string> | null;
  responseBodySnippet: string | null;
  latencyMs: number;
  outcome: DeliveryOutcome;
  errorMessage: string | null;
  nextStatus: 'delivered' | 'pending' | 'dead';
  nextAttemptAt: Date | null;
}

export interface DeliveryQueueRepository {
  claimDueDeliveries(batchSize: number, workerId: string): Promise<ClaimedDeliveryJob[]>;
  recordAttemptAndTransition(input: RecordAttemptInput): Promise<void>;
}

/**
 * PostgreSQL-backed durable queue using `FOR UPDATE SKIP LOCKED` + 30s lease reclaim.
 * Safe to run multiple worker replicas simultaneously with zero duplicate claims!
 */
export class DrizzleDeliveryQueueRepository implements DeliveryQueueRepository {
  constructor(private readonly db: AppDatabase) {}

  async claimDueDeliveries(batchSize: number, workerId: string): Promise<ClaimedDeliveryJob[]> {
    const claimedIds = await this.db.transaction(async (tx) => {
      const result = await tx.execute<{ id: string }>(sql`
        WITH due AS (
          SELECT id
          FROM deliveries
          WHERE
            (status = 'pending' AND next_attempt_at <= NOW())
            OR (status = 'processing' AND locked_until < NOW())
          ORDER BY next_attempt_at ASC
          LIMIT ${batchSize}
          FOR UPDATE SKIP LOCKED
        )
        UPDATE deliveries d
        SET
          status = 'processing',
          locked_until = NOW() + INTERVAL '30 seconds',
          locked_by = ${workerId},
          updated_at = NOW()
        FROM due
        WHERE d.id = due.id
        RETURNING d.id
      `);
      return result.rows.map((r) => r.id);
    });

    if (claimedIds.length === 0) return [];

    const rows = await this.db
      .select({
        deliveryId: deliveries.id,
        workspaceId: deliveries.workspaceId,
        eventId: events.id,
        eventType: events.eventType,
        payload: events.payload,
        endpointId: endpoints.id,
        endpointUrl: endpoints.url,
        secretCiphertext: endpoints.secretCiphertext,
        secretIv: endpoints.secretIv,
        secretAuthTag: endpoints.secretAuthTag,
        attemptCount: deliveries.attemptCount,
        maxAttempts: deliveries.maxAttempts,
      })
      .from(deliveries)
      .innerJoin(events, eq(deliveries.eventId, events.id))
      .innerJoin(endpoints, eq(deliveries.endpointId, endpoints.id))
      .where(inArray(deliveries.id, claimedIds));

    return rows;
  }

  async recordAttemptAndTransition(input: RecordAttemptInput): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.insert(deliveryAttempts).values({
        deliveryId: input.deliveryId,
        attemptNumber: input.attemptNumber,
        requestHeaders: input.requestHeaders,
        responseStatus: input.responseStatus,
        responseHeaders: input.responseHeaders,
        responseBodySnippet: input.responseBodySnippet,
        latencyMs: input.latencyMs,
        outcome: input.outcome,
        errorMessage: input.errorMessage,
      });

      const now = new Date();
      await tx
        .update(deliveries)
        .set({
          status: input.nextStatus,
          attemptCount: input.attemptNumber,
          nextAttemptAt: input.nextAttemptAt ?? now,
          lockedUntil: null,
          lockedBy: null,
          lastStatusCode: input.responseStatus,
          lastError: input.errorMessage,
          deliveredAt: input.nextStatus === 'delivered' ? now : null,
          updatedAt: now,
        })
        .where(eq(deliveries.id, input.deliveryId));
    });
  }
}

export interface DeliveryWorkerConfig {
  workerId: string;
  concurrency: number;
  pollIntervalMs: number;
  timeoutMs: number;
  retryScheduleSeconds?: readonly number[];
}

export class DeliveryWorker {
  private running = false;
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<unknown> | null = null;
  private readonly retrySchedule: readonly number[];

  constructor(
    private readonly repo: DeliveryQueueRepository,
    private readonly cipher: SecretCipher,
    private readonly httpClient: OutboundHttpClient,
    private readonly logger: Logger,
    private readonly config: DeliveryWorkerConfig,
  ) {
    this.retrySchedule = config.retryScheduleSeconds ?? DEFAULT_RETRY_DELAYS_SECONDS;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.logger.info(
      { workerId: this.config.workerId, pollIntervalMs: this.config.pollIntervalMs },
      'delivery_worker_started',
    );
    this.scheduleNextTick(0);
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.inFlight) {
      await this.inFlight;
    }
    this.logger.info({ workerId: this.config.workerId }, 'delivery_worker_stopped');
  }

  private scheduleNextTick(delayMs: number): void {
    if (!this.running) return;
    this.timer = setTimeout(() => {
      this.inFlight = this.pollAndProcessBatch()
        .catch((err) => {
          this.logger.error({ err }, 'worker_poll_error');
        })
        .finally(() => {
          this.inFlight = null;
          this.scheduleNextTick(this.config.pollIntervalMs);
        });
    }, delayMs);
  }

  async pollAndProcessBatch(): Promise<number> {
    const jobs = await this.repo.claimDueDeliveries(this.config.concurrency, this.config.workerId);
    if (jobs.length === 0) return 0;

    await Promise.allSettled(jobs.map((job) => this.processJob(job)));
    return jobs.length;
  }

  async processJob(job: ClaimedDeliveryJob): Promise<void> {
    const attemptNumber = job.attemptCount + 1;
    const rawBody = JSON.stringify({
      id: job.eventId,
      type: job.eventType,
      data: job.payload,
    });
    const timestampSeconds = Math.floor(Date.now() / 1000);

    let secret: string;
    try {
      secret = this.cipher.decrypt({
        ciphertext: job.secretCiphertext,
        iv: job.secretIv,
        authTag: job.secretAuthTag,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to decrypt signing secret';
      await this.repo.recordAttemptAndTransition({
        deliveryId: job.deliveryId,
        attemptNumber,
        requestHeaders: {},
        responseStatus: null,
        responseHeaders: null,
        responseBodySnippet: null,
        latencyMs: 0,
        outcome: 'permanent_failure',
        errorMessage: msg,
        nextStatus: 'dead',
        nextAttemptAt: null,
      });
      return;
    }

    const signature = signWebhookPayload(secret, timestampSeconds, rawBody);
    const requestHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'Ackwell-Webhooks/1.0',
      'X-Ackwell-Event-Id': job.eventId,
      'X-Ackwell-Delivery-Id': job.deliveryId,
      'X-Ackwell-Event-Type': job.eventType,
      'X-Ackwell-Timestamp': String(timestampSeconds),
      'X-Ackwell-Signature': signature,
    };

    const start = performance.now();
    let responseStatus: number | null = null;
    let responseHeaders: Record<string, string> | null = null;
    let responseBodySnippet: string | null = null;
    let latencyMs = 0;
    let outcome: DeliveryOutcome;
    let errorMessage: string | null = null;

    try {
      const res = await this.httpClient.post({
        url: job.endpointUrl,
        body: rawBody,
        headers: requestHeaders,
        timeoutMs: this.config.timeoutMs,
      });
      responseStatus = res.statusCode;
      responseHeaders = res.headers;
      responseBodySnippet = res.bodySnippet;
      latencyMs = res.latencyMs;
      outcome = classifyHttpStatus(res.statusCode);
      if (outcome !== 'succeeded') {
        errorMessage = `HTTP ${res.statusCode}`;
      }
    } catch (err) {
      latencyMs = Math.max(0, Math.round(performance.now() - start));
      errorMessage = err instanceof Error ? err.message : 'Outbound request failed';
      // SSRF blocks are permanent failures; network/timeout errors are retryable!
      outcome = errorMessage.toLowerCase().includes('ssrf')
        ? 'permanent_failure'
        : 'retryable_failure';
    }

    let nextStatus: 'delivered' | 'pending' | 'dead';
    let nextAttemptAt: Date | null = null;

    if (outcome === 'succeeded') {
      nextStatus = 'delivered';
    } else if (outcome === 'permanent_failure' || attemptNumber >= job.maxAttempts) {
      nextStatus = 'dead';
    } else {
      nextStatus = 'pending';
      nextAttemptAt = new Date(
        Date.now() + computeRetryDelayMs(attemptNumber, this.retrySchedule),
      );
    }

    await this.repo.recordAttemptAndTransition({
      deliveryId: job.deliveryId,
      attemptNumber,
      requestHeaders: {
        ...requestHeaders,
        // Redact signature in persisted inspection log if desired; kept masked prefix only
        'X-Ackwell-Signature': `t=${timestampSeconds},v1=[signed]`,
      },
      responseStatus,
      responseHeaders,
      responseBodySnippet,
      latencyMs,
      outcome,
      errorMessage,
      nextStatus,
      nextAttemptAt,
    });

    this.logger.info(
      {
        deliveryId: job.deliveryId,
        attemptNumber,
        outcome,
        nextStatus,
        responseStatus,
        latencyMs,
      },
      'delivery_attempt_completed',
    );
  }
}
