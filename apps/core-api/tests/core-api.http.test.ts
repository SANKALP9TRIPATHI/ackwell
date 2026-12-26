import { randomBytes } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  createLogger,
  InMemoryRateLimiter,
  SecretCipher,
  uuidv7,
  type ApiKey,
  type Delivery,
  type DeliveryAttempt,
  type DeliveryStatus,
  type Endpoint,
  type EventRecord,
  type Workspace,
  type WorkspaceMember,
  type WorkspaceRole,
} from '@ackwell/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createCoreApp } from '../src/app.js';
import type {
  CoreRepository,
  CreateEndpointData,
  DeliveryDetail,
  DeliveryListItem,
  IngestEventTxInput,
  IngestEventTxResult,
  MemberWithUser,
  UpdateEndpointData,
  WorkspaceMetrics,
  WorkspaceWithRole,
} from '../src/repositories/core.repository.js';

class InMemoryCoreRepository implements CoreRepository {
  users = new Map<string, { email: string; displayName: string }>([
    ['01940000-0000-7000-8000-000000000001', { email: 'owner@example.com', displayName: 'Owner' }],
    [
      '01940000-0000-7000-8000-000000000002',
      { email: 'viewer@example.com', displayName: 'Viewer' },
    ],
    [
      '01940000-0000-7000-8000-000000000003',
      { email: 'outsider@example.com', displayName: 'Outsider' },
    ],
  ]);
  workspaces: Workspace[] = [];
  members: WorkspaceMember[] = [];
  apiKeys: ApiKey[] = [];
  endpoints: Endpoint[] = [];
  events: EventRecord[] = [];
  deliveries: Delivery[] = [];
  attempts: DeliveryAttempt[] = [];

  async createWorkspaceWithOwner(name: string, slug: string, ownerUserId: string) {
    const ws: Workspace = { id: uuidv7(), name, slug, createdAt: new Date() };
    this.workspaces.push(ws);
    this.members.push({
      workspaceId: ws.id,
      userId: ownerUserId,
      role: 'owner',
      createdAt: new Date(),
    });
    return ws;
  }
  async listWorkspacesForUser(userId: string): Promise<WorkspaceWithRole[]> {
    return this.members
      .filter((m) => m.userId === userId)
      .map((m) => ({ ...this.workspaces.find((w) => w.id === m.workspaceId)!, role: m.role }));
  }
  async getMembership(workspaceId: string, userId: string) {
    return this.members.find((m) => m.workspaceId === workspaceId && m.userId === userId) ?? null;
  }
  async listMembers(workspaceId: string): Promise<MemberWithUser[]> {
    return this.members
      .filter((m) => m.workspaceId === workspaceId)
      .map((m) => ({ ...m, ...this.users.get(m.userId)! }));
  }
  async findUserIdByEmail(email: string) {
    for (const [id, u] of this.users.entries()) if (u.email === email) return id;
    return null;
  }
  async addMember(workspaceId: string, userId: string, role: WorkspaceRole) {
    const row: WorkspaceMember = { workspaceId, userId, role, createdAt: new Date() };
    this.members.push(row);
    return row;
  }
  async updateMemberRole(workspaceId: string, userId: string, role: WorkspaceRole) {
    const m = this.members.find((x) => x.workspaceId === workspaceId && x.userId === userId);
    if (!m) return null;
    m.role = role;
    return m;
  }
  async removeMember(workspaceId: string, userId: string) {
    const before = this.members.length;
    this.members = this.members.filter(
      (x) => !(x.workspaceId === workspaceId && x.userId === userId),
    );
    return this.members.length < before;
  }
  async countOwners(workspaceId: string) {
    return this.members.filter((m) => m.workspaceId === workspaceId && m.role === 'owner').length;
  }
  async listApiKeys(workspaceId: string) {
    return this.apiKeys.filter((k) => k.workspaceId === workspaceId);
  }
  async createApiKey(input: {
    workspaceId: string;
    name: string;
    keyPrefix: string;
    keyHash: string;
    createdBy: string;
  }) {
    const row: ApiKey = {
      id: uuidv7(),
      ...input,
      lastUsedAt: null,
      revokedAt: null,
      createdAt: new Date(),
    };
    this.apiKeys.push(row);
    return row;
  }
  async revokeApiKey(workspaceId: string, keyId: string) {
    const k = this.apiKeys.find(
      (x) => x.workspaceId === workspaceId && x.id === keyId && !x.revokedAt,
    );
    if (!k) return false;
    k.revokedAt = new Date();
    return true;
  }
  async findActiveApiKeyByHash(keyHash: string) {
    return this.apiKeys.find((k) => k.keyHash === keyHash && !k.revokedAt) ?? null;
  }
  async touchApiKeyLastUsed(keyId: string) {
    const k = this.apiKeys.find((x) => x.id === keyId);
    if (k) k.lastUsedAt = new Date();
  }
  async listEndpoints(workspaceId: string, limit: number, cursor?: string) {
    return this.endpoints
      .filter((e) => e.workspaceId === workspaceId && (!cursor || e.id < cursor))
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, limit);
  }
  async listActiveEndpoints(workspaceId: string) {
    return this.endpoints.filter((e) => e.workspaceId === workspaceId && e.isActive);
  }
  async findEndpointById(workspaceId: string, endpointId: string) {
    return this.endpoints.find((e) => e.workspaceId === workspaceId && e.id === endpointId) ?? null;
  }
  async createEndpoint(input: CreateEndpointData) {
    const now = new Date();
    const ep: Endpoint = { id: uuidv7(), ...input, isActive: true, createdAt: now, updatedAt: now };
    this.endpoints.push(ep);
    return ep;
  }
  async updateEndpoint(workspaceId: string, endpointId: string, patch: UpdateEndpointData) {
    const ep = await this.findEndpointById(workspaceId, endpointId);
    if (!ep) return null;
    Object.assign(ep, patch, { updatedAt: new Date() });
    return ep;
  }
  async deleteEndpoint(workspaceId: string, endpointId: string) {
    const before = this.endpoints.length;
    this.endpoints = this.endpoints.filter(
      (e) => !(e.workspaceId === workspaceId && e.id === endpointId),
    );
    return this.endpoints.length < before;
  }
  async findEventByIdempotencyKey(workspaceId: string, key: string) {
    return (
      this.events.find((e) => e.workspaceId === workspaceId && e.idempotencyKey === key) ?? null
    );
  }
  async ingestEventAndDeliveries(input: IngestEventTxInput): Promise<IngestEventTxResult> {
    const event: EventRecord = {
      id: uuidv7(),
      workspaceId: input.workspaceId,
      eventType: input.eventType,
      payload: input.payload,
      idempotencyKey: input.idempotencyKey,
      isTest: input.isTest,
      createdAt: new Date(),
    };
    this.events.push(event);
    const now = new Date();
    for (const epId of input.targetEndpointIds) {
      this.deliveries.push({
        id: uuidv7(),
        workspaceId: input.workspaceId,
        eventId: event.id,
        endpointId: epId,
        status: 'pending',
        attemptCount: 0,
        maxAttempts: 6,
        nextAttemptAt: now,
        lockedUntil: null,
        lockedBy: null,
        lastStatusCode: null,
        lastError: null,
        replayedFromId: null,
        deliveredAt: null,
        createdAt: now,
        updatedAt: now,
      });
    }
    return { event, deduplicated: false, deliveriesQueued: input.targetEndpointIds.length };
  }
  async listEvents(workspaceId: string, limit: number, cursor?: string, eventType?: string) {
    return this.events
      .filter(
        (e) =>
          e.workspaceId === workspaceId &&
          (!cursor || e.id < cursor) &&
          (!eventType || e.eventType === eventType),
      )
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, limit);
  }
  async listDeliveries(
    workspaceId: string,
    limit: number,
    filters: { cursor?: string; status?: DeliveryStatus; endpointId?: string },
  ): Promise<DeliveryListItem[]> {
    return this.deliveries
      .filter(
        (d) =>
          d.workspaceId === workspaceId &&
          (!filters.cursor || d.id < filters.cursor) &&
          (!filters.status || d.status === filters.status) &&
          (!filters.endpointId || d.endpointId === filters.endpointId),
      )
      .sort((a, b) => (a.id < b.id ? 1 : -1))
      .slice(0, limit)
      .map((d) => ({
        ...d,
        eventType: this.events.find((e) => e.id === d.eventId)?.eventType ?? 'unknown',
        endpointUrl: this.endpoints.find((e) => e.id === d.endpointId)?.url ?? '',
        attemptTrail: this.attempts
          .filter((a) => a.deliveryId === d.id)
          .sort((a, b) => a.attemptNumber - b.attemptNumber)
          .map((a) => ({
            attemptNumber: a.attemptNumber,
            responseStatus: a.responseStatus,
            latencyMs: a.latencyMs,
            outcome: a.outcome,
            attemptedAt: a.attemptedAt,
          })),
      }));
  }
  async getDeliveryDetail(workspaceId: string, deliveryId: string): Promise<DeliveryDetail | null> {
    const d = this.deliveries.find((x) => x.workspaceId === workspaceId && x.id === deliveryId);
    if (!d) return null;
    return {
      delivery: d,
      event: this.events.find((e) => e.id === d.eventId)!,
      endpointUrl: this.endpoints.find((e) => e.id === d.endpointId)!.url,
      attempts: this.attempts.filter((a) => a.deliveryId === d.id),
    };
  }
  async createReplayDelivery(workspaceId: string, source: Delivery) {
    const now = new Date();
    const row: Delivery = {
      id: uuidv7(),
      workspaceId,
      eventId: source.eventId,
      endpointId: source.endpointId,
      status: 'pending',
      attemptCount: 0,
      maxAttempts: 6,
      nextAttemptAt: now,
      lockedUntil: null,
      lockedBy: null,
      lastStatusCode: null,
      lastError: null,
      replayedFromId: source.id,
      deliveredAt: null,
      createdAt: now,
      updatedAt: now,
    };
    this.deliveries.push(row);
    return row;
  }
  async getWorkspaceMetrics(workspaceId: string): Promise<WorkspaceMetrics> {
    const wsDel = this.deliveries.filter((d) => d.workspaceId === workspaceId);
    const deliveriesByStatus: Record<DeliveryStatus, number> = {
      pending: 0,
      processing: 0,
      delivered: 0,
      dead: 0,
    };
    for (const d of wsDel) deliveriesByStatus[d.status] += 1;
    const finished = deliveriesByStatus.delivered + deliveriesByStatus.dead;
    return {
      totalEvents: this.events.filter((e) => e.workspaceId === workspaceId).length,
      deliveriesByStatus,
      successRatePercent:
        finished === 0 ? 100 : Math.round((deliveriesByStatus.delivered / finished) * 1000) / 10,
    };
  }
}

const OWNER_ID = '01940000-0000-7000-8000-000000000001';
const VIEWER_ID = '01940000-0000-7000-8000-000000000002';
const OUTSIDER_ID = '01940000-0000-7000-8000-000000000003';

describe('Core API HTTP Integration', () => {
  let server: Server | null = null;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  async function start() {
    const repo = new InMemoryCoreRepository();
    const logger = createLogger('core-api-test');
    logger.level = 'silent';

    const app = createCoreApp({
      repo,
      jwtVerifier: {
        verify: async (token) => {
          if (token === 'owner') return { id: OWNER_ID, email: 'owner@example.com' };
          if (token === 'viewer') return { id: VIEWER_ID, email: 'viewer@example.com' };
          if (token === 'outsider') return { id: OUTSIDER_ID, email: 'outsider@example.com' };
          throw new Error('invalid token');
        },
      },
      rateLimiter: new InMemoryRateLimiter(),
      cipher: new SecretCipher(randomBytes(32).toString('hex')),
      logger,
      instanceId: 'core-api-test-1',
      allowedOrigins: ['http://localhost:5173'],
      ssrfOptions: {},
      dnsResolver: async () => ['93.184.216.34'],
      rateLimitApiPerMin: 120,
      rateLimitIngestPerMin: 2, // low limit to test 429 cleanly!
      metricsToken: null,
      readiness: { check: async () => ({ ok: true, postgres: true, redis: true }) },
    });

    server = app.listen(0);
    await new Promise<void>((resolve) => server!.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    return { baseUrl: `http://127.0.0.1:${port}`, repo };
  }

  it('enforces RBAC, SSRF, API key hashing, idempotent ingestion, rate limits & immutable replay', async () => {
    const { baseUrl, repo } = await start();

    // Health, readiness, metrics, docs
    const ready = await fetch(`${baseUrl}/ready`);
    expect(ready.status).toBe(200);
    expect(ready.headers.get('x-ackwell-instance')).toBe('core-api-test-1');
    expect((await fetch(`${baseUrl}/metrics`)).status).toBe(200);
    expect((await fetch(`${baseUrl}/docs.json`)).status).toBe(200);

    // Owner creates workspace & adds viewer
    const wsRes = await fetch(`${baseUrl}/v1/workspaces`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Acme Prod' }),
    });
    expect(wsRes.status).toBe(201);
    const { workspace } = (await wsRes.json()) as { workspace: { id: string } };

    const addViewer = await fetch(`${baseUrl}/v1/workspaces/${workspace.id}/members`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'viewer@example.com', role: 'viewer' }),
    });
    expect(addViewer.status).toBe(201);

    // Last owner cannot demote themselves
    const demoteRes = await fetch(`${baseUrl}/v1/workspaces/${workspace.id}/members/${OWNER_ID}`, {
      method: 'PATCH',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ role: 'admin' }),
    });
    expect(demoteRes.status).toBe(400);

    // Outsider & viewer RBAC checks
    expect(
      (
        await fetch(`${baseUrl}/v1/workspaces/${workspace.id}/endpoints`, {
          headers: { Authorization: 'Bearer outsider' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/v1/workspaces/${workspace.id}/endpoints`, {
          headers: { Authorization: 'Bearer viewer' },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/v1/workspaces/${workspace.id}/endpoints`, {
          method: 'POST',
          headers: { Authorization: 'Bearer viewer', 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: 'https://hooks.example.com/a', eventTypes: ['*'] }),
        })
      ).status,
    ).toBe(403);

    // SSRF target blocked
    const ssrfRes = await fetch(`${baseUrl}/v1/workspaces/${workspace.id}/endpoints`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'http://127.0.0.1:5432/evil', eventTypes: ['*'] }),
    });
    expect(ssrfRes.status).toBe(400);

    // Safe endpoint created -> signingSecret returned once, omitted on GET
    const epRes = await fetch(`${baseUrl}/v1/workspaces/${workspace.id}/endpoints`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://hooks.example.com/orders', eventTypes: ['order.*'] }),
    });
    expect(epRes.status).toBe(201);
    const epBody = (await epRes.json()) as { endpoint: { id: string }; signingSecret: string };
    expect(epBody.signingSecret.startsWith('whsec_')).toBe(true);

    const getEp = await fetch(
      `${baseUrl}/v1/workspaces/${workspace.id}/endpoints/${epBody.endpoint.id}`,
      {
        headers: { Authorization: 'Bearer owner' },
      },
    );
    expect('signingSecret' in (await getEp.json())).toBe(false);

    // Create API key (rawKey returned once)
    const keyRes = await fetch(`${baseUrl}/v1/workspaces/${workspace.id}/api-keys`, {
      method: 'POST',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Backend Producer' }),
    });
    expect(keyRes.status).toBe(201);
    const { rawKey } = (await keyRes.json()) as { rawKey: string };

    // Ingest event -> 202 queued
    const ingest1 = await fetch(`${baseUrl}/v1/events`, {
      method: 'POST',
      headers: {
        'X-API-Key': rawKey,
        'Idempotency-Key': 'idem-order-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ type: 'order.created', data: { orderId: 'ord_99' } }),
    });
    expect(ingest1.status).toBe(202);
    const body1 = (await ingest1.json()) as {
      eventId: string;
      deliveriesQueued: number;
      deduplicated: boolean;
    };
    expect(body1.deliveriesQueued).toBe(1);
    expect(body1.deduplicated).toBe(false);

    // Duplicate Idempotency-Key -> 200 deduplicated (0 new deliveries)
    const ingest2 = await fetch(`${baseUrl}/v1/events`, {
      method: 'POST',
      headers: {
        'X-API-Key': rawKey,
        'Idempotency-Key': 'idem-order-1',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ type: 'order.created', data: { orderId: 'ord_99' } }),
    });
    expect(ingest2.status).toBe(200);
    const body2 = (await ingest2.json()) as {
      eventId: string;
      deliveriesQueued: number;
      deduplicated: boolean;
    };
    expect(body2.eventId).toBe(body1.eventId);
    expect(body2.deduplicated).toBe(true);
    expect(body2.deliveriesQueued).toBe(0);

    // 3rd ingestion within window hits per-key rate limit (limit=2) -> 429 + Retry-After
    const ingest3 = await fetch(`${baseUrl}/v1/events`, {
      method: 'POST',
      headers: { 'X-API-Key': rawKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'order.paid', data: { orderId: 'ord_99' } }),
    });
    expect(ingest3.status).toBe(429);
    expect(Number(ingest3.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);

    // Simulate dead delivery & verify immutable replay
    const originalDelivery = repo.deliveries[0]!;
    originalDelivery.status = 'dead';

    const replayRes = await fetch(
      `${baseUrl}/v1/workspaces/${workspace.id}/deliveries/${originalDelivery.id}/replay`,
      { method: 'POST', headers: { Authorization: 'Bearer owner' } },
    );
    expect(replayRes.status).toBe(202);
    const replayBody = (await replayRes.json()) as {
      deliveryId: string;
      replayedFromId: string;
      status: string;
    };
    expect(replayBody.replayedFromId).toBe(originalDelivery.id);
    expect(replayBody.status).toBe('pending');
    expect(repo.deliveries).toHaveLength(2); // original history preserved!

    // Enriched deliveries list (API Gap G1 fix: eventType, endpointUrl, attemptTrail)
    const listDelRes = await fetch(`${baseUrl}/v1/workspaces/${workspace.id}/deliveries`, {
      headers: { Authorization: 'Bearer viewer' },
    });
    expect(listDelRes.status).toBe(200);
    const listDelBody = (await listDelRes.json()) as {
      items: Array<{ eventType: string; endpointUrl: string; attemptTrail: unknown[] }>;
    };
    expect(listDelBody.items).toHaveLength(2);
    expect(listDelBody.items[0]?.eventType).toBe('order.created');
    expect(listDelBody.items[0]?.endpointUrl).toBe('https://hooks.example.com/orders');
    expect(Array.isArray(listDelBody.items[0]?.attemptTrail)).toBe(true);

    // Metrics reflect 1 event, 1 dead, 1 pending
    const metricsRes = await fetch(`${baseUrl}/v1/workspaces/${workspace.id}/metrics`, {
      headers: { Authorization: 'Bearer viewer' },
    });
    expect(metricsRes.status).toBe(200);
    expect(await metricsRes.json()).toEqual({
      totalEvents: 1,
      deliveriesByStatus: { pending: 1, processing: 0, delivered: 0, dead: 1 },
      successRatePercent: 0,
    });
  });
});
