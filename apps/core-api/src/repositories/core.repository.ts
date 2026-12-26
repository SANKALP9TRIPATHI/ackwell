import {
  apiKeys,
  deliveries,
  deliveryAttempts,
  endpoints,
  events,
  users,
  workspaceMembers,
  workspaces,
  type ApiKey,
  type AppDatabase,
  type Delivery,
  type DeliveryAttempt,
  type DeliveryStatus,
  type Endpoint,
  type EventRecord,
  type Workspace,
  type WorkspaceMember,
  type WorkspaceRole,
} from '@ackwell/shared';
import { and, asc, desc, eq, inArray, isNull, lt, sql } from 'drizzle-orm';

export interface WorkspaceWithRole extends Workspace {
  role: WorkspaceRole;
}

export interface MemberWithUser {
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
  email: string;
  displayName: string;
  createdAt: Date;
}

export interface CreateEndpointData {
  workspaceId: string;
  url: string;
  description: string;
  eventTypes: string[];
  secretCiphertext: Buffer;
  secretIv: Buffer;
  secretAuthTag: Buffer;
}

export interface UpdateEndpointData {
  url?: string;
  description?: string;
  eventTypes?: string[];
  isActive?: boolean;
}

export interface IngestEventTxInput {
  workspaceId: string;
  eventType: string;
  payload: Record<string, unknown>;
  idempotencyKey: string | null;
  isTest: boolean;
  targetEndpointIds: string[];
}

export interface IngestEventTxResult {
  event: EventRecord;
  deduplicated: boolean;
  deliveriesQueued: number;
}

export interface WorkspaceMetrics {
  totalEvents: number;
  deliveriesByStatus: Record<DeliveryStatus, number>;
  successRatePercent: number;
}

export interface AttemptTrailItem {
  attemptNumber: number;
  responseStatus: number | null;
  latencyMs: number;
  outcome: DeliveryAttempt['outcome'];
  attemptedAt: Date;
}

export interface DeliveryListItem extends Delivery {
  eventType: string;
  endpointUrl: string;
  attemptTrail: AttemptTrailItem[];
}

export interface DeliveryDetail {
  delivery: Delivery;
  event: EventRecord;
  endpointUrl: string;
  attempts: DeliveryAttempt[];
}

export interface CoreRepository {
  // Workspaces & RBAC
  createWorkspaceWithOwner(name: string, slug: string, ownerUserId: string): Promise<Workspace>;
  listWorkspacesForUser(userId: string): Promise<WorkspaceWithRole[]>;
  getMembership(workspaceId: string, userId: string): Promise<WorkspaceMember | null>;
  listMembers(workspaceId: string): Promise<MemberWithUser[]>;
  findUserIdByEmail(email: string): Promise<string | null>;
  addMember(workspaceId: string, userId: string, role: WorkspaceRole): Promise<WorkspaceMember>;
  updateMemberRole(
    workspaceId: string,
    userId: string,
    role: WorkspaceRole,
  ): Promise<WorkspaceMember | null>;
  removeMember(workspaceId: string, userId: string): Promise<boolean>;
  countOwners(workspaceId: string): Promise<number>;

  // API keys
  listApiKeys(workspaceId: string): Promise<ApiKey[]>;
  createApiKey(input: {
    workspaceId: string;
    name: string;
    keyPrefix: string;
    keyHash: string;
    createdBy: string;
  }): Promise<ApiKey>;
  revokeApiKey(workspaceId: string, keyId: string): Promise<boolean>;
  findActiveApiKeyByHash(keyHash: string): Promise<ApiKey | null>;
  touchApiKeyLastUsed(keyId: string): Promise<void>;

  // Endpoints
  listEndpoints(workspaceId: string, limit: number, cursor?: string): Promise<Endpoint[]>;
  listActiveEndpoints(workspaceId: string): Promise<Endpoint[]>;
  findEndpointById(workspaceId: string, endpointId: string): Promise<Endpoint | null>;
  createEndpoint(input: CreateEndpointData): Promise<Endpoint>;
  updateEndpoint(
    workspaceId: string,
    endpointId: string,
    patch: UpdateEndpointData,
  ): Promise<Endpoint | null>;
  deleteEndpoint(workspaceId: string, endpointId: string): Promise<boolean>;

  // Events & Deliveries
  findEventByIdempotencyKey(workspaceId: string, key: string): Promise<EventRecord | null>;
  ingestEventAndDeliveries(input: IngestEventTxInput): Promise<IngestEventTxResult>;
  listEvents(
    workspaceId: string,
    limit: number,
    cursor?: string,
    eventType?: string,
  ): Promise<EventRecord[]>;
  listDeliveries(
    workspaceId: string,
    limit: number,
    filters: { cursor?: string; status?: DeliveryStatus; endpointId?: string },
  ): Promise<DeliveryListItem[]>;
  getDeliveryDetail(workspaceId: string, deliveryId: string): Promise<DeliveryDetail | null>;
  createReplayDelivery(workspaceId: string, sourceDelivery: Delivery): Promise<Delivery>;
  getWorkspaceMetrics(workspaceId: string): Promise<WorkspaceMetrics>;
}

function isPgUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  if ('code' in err && (err as { code: unknown }).code === '23505') return true;
  if ('cause' in err && typeof (err as { cause: unknown }).cause === 'object') {
    const cause = (err as { cause: { code?: unknown } | null }).cause;
    return cause?.code === '23505';
  }
  return false;
}

export class DrizzleCoreRepository implements CoreRepository {
  constructor(private readonly db: AppDatabase) {}

  async createWorkspaceWithOwner(
    name: string,
    slug: string,
    ownerUserId: string,
  ): Promise<Workspace> {
    return this.db.transaction(async (tx) => {
      const [ws] = await tx.insert(workspaces).values({ name, slug }).returning();
      if (!ws) throw new Error('Failed to create workspace');
      await tx.insert(workspaceMembers).values({
        workspaceId: ws.id,
        userId: ownerUserId,
        role: 'owner',
      });
      return ws;
    });
  }

  async listWorkspacesForUser(userId: string): Promise<WorkspaceWithRole[]> {
    return this.db
      .select({
        id: workspaces.id,
        name: workspaces.name,
        slug: workspaces.slug,
        createdAt: workspaces.createdAt,
        role: workspaceMembers.role,
      })
      .from(workspaceMembers)
      .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
      .where(eq(workspaceMembers.userId, userId))
      .orderBy(desc(workspaces.id));
  }

  async getMembership(workspaceId: string, userId: string): Promise<WorkspaceMember | null> {
    const [row] = await this.db
      .select()
      .from(workspaceMembers)
      .where(
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)),
      )
      .limit(1);
    return row ?? null;
  }

  async listMembers(workspaceId: string): Promise<MemberWithUser[]> {
    return this.db
      .select({
        workspaceId: workspaceMembers.workspaceId,
        userId: workspaceMembers.userId,
        role: workspaceMembers.role,
        email: users.email,
        displayName: users.displayName,
        createdAt: workspaceMembers.createdAt,
      })
      .from(workspaceMembers)
      .innerJoin(users, eq(workspaceMembers.userId, users.id))
      .where(eq(workspaceMembers.workspaceId, workspaceId))
      .orderBy(asc(workspaceMembers.createdAt));
  }

  async findUserIdByEmail(email: string): Promise<string | null> {
    const [row] = await this.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);
    return row?.id ?? null;
  }

  async addMember(
    workspaceId: string,
    userId: string,
    role: WorkspaceRole,
  ): Promise<WorkspaceMember> {
    const [row] = await this.db
      .insert(workspaceMembers)
      .values({ workspaceId, userId, role })
      .returning();
    if (!row) throw new Error('Failed to add member');
    return row;
  }

  async updateMemberRole(
    workspaceId: string,
    userId: string,
    role: WorkspaceRole,
  ): Promise<WorkspaceMember | null> {
    const [row] = await this.db
      .update(workspaceMembers)
      .set({ role })
      .where(
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)),
      )
      .returning();
    return row ?? null;
  }

  async removeMember(workspaceId: string, userId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(workspaceMembers)
      .where(
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)),
      )
      .returning({ userId: workspaceMembers.userId });
    return deleted.length > 0;
  }

  async countOwners(workspaceId: string): Promise<number> {
    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(workspaceMembers)
      .where(
        and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, 'owner')),
      );
    return row?.count ?? 0;
  }

  async listApiKeys(workspaceId: string): Promise<ApiKey[]> {
    return this.db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.workspaceId, workspaceId))
      .orderBy(desc(apiKeys.id));
  }

  async createApiKey(input: {
    workspaceId: string;
    name: string;
    keyPrefix: string;
    keyHash: string;
    createdBy: string;
  }): Promise<ApiKey> {
    const [row] = await this.db.insert(apiKeys).values(input).returning();
    if (!row) throw new Error('Failed to create API key');
    return row;
  }

  async revokeApiKey(workspaceId: string, keyId: string): Promise<boolean> {
    const [row] = await this.db
      .update(apiKeys)
      .set({ revokedAt: new Date() })
      .where(
        and(eq(apiKeys.workspaceId, workspaceId), eq(apiKeys.id, keyId), isNull(apiKeys.revokedAt)),
      )
      .returning({ id: apiKeys.id });
    return Boolean(row);
  }

  async findActiveApiKeyByHash(keyHash: string): Promise<ApiKey | null> {
    const [row] = await this.db
      .select()
      .from(apiKeys)
      .where(and(eq(apiKeys.keyHash, keyHash), isNull(apiKeys.revokedAt)))
      .limit(1);
    return row ?? null;
  }

  async touchApiKeyLastUsed(keyId: string): Promise<void> {
    await this.db.update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, keyId));
  }

  async listEndpoints(workspaceId: string, limit: number, cursor?: string): Promise<Endpoint[]> {
    const conditions = [eq(endpoints.workspaceId, workspaceId)];
    if (cursor) conditions.push(lt(endpoints.id, cursor));
    return this.db
      .select()
      .from(endpoints)
      .where(and(...conditions))
      .orderBy(desc(endpoints.id))
      .limit(limit);
  }

  async listActiveEndpoints(workspaceId: string): Promise<Endpoint[]> {
    return this.db
      .select()
      .from(endpoints)
      .where(and(eq(endpoints.workspaceId, workspaceId), eq(endpoints.isActive, true)));
  }

  async findEndpointById(workspaceId: string, endpointId: string): Promise<Endpoint | null> {
    const [row] = await this.db
      .select()
      .from(endpoints)
      .where(and(eq(endpoints.workspaceId, workspaceId), eq(endpoints.id, endpointId)))
      .limit(1);
    return row ?? null;
  }

  async createEndpoint(input: CreateEndpointData): Promise<Endpoint> {
    const [row] = await this.db.insert(endpoints).values(input).returning();
    if (!row) throw new Error('Failed to create endpoint');
    return row;
  }

  async updateEndpoint(
    workspaceId: string,
    endpointId: string,
    patch: UpdateEndpointData,
  ): Promise<Endpoint | null> {
    const [row] = await this.db
      .update(endpoints)
      .set({ ...patch, updatedAt: new Date() })
      .where(and(eq(endpoints.workspaceId, workspaceId), eq(endpoints.id, endpointId)))
      .returning();
    return row ?? null;
  }

  async deleteEndpoint(workspaceId: string, endpointId: string): Promise<boolean> {
    const deleted = await this.db
      .delete(endpoints)
      .where(and(eq(endpoints.workspaceId, workspaceId), eq(endpoints.id, endpointId)))
      .returning({ id: endpoints.id });
    return deleted.length > 0;
  }

  async findEventByIdempotencyKey(workspaceId: string, key: string): Promise<EventRecord | null> {
    const [row] = await this.db
      .select()
      .from(events)
      .where(and(eq(events.workspaceId, workspaceId), eq(events.idempotencyKey, key)))
      .limit(1);
    return row ?? null;
  }

  /**
   * Atomically persists the event and fans out pending delivery rows in ONE Postgres transaction.
   * Zero dual-write bug! Handles concurrent duplicate Idempotency-Key races via 23505 catch.
   */
  async ingestEventAndDeliveries(input: IngestEventTxInput): Promise<IngestEventTxResult> {
    try {
      return await this.db.transaction(async (tx) => {
        const [event] = await tx
          .insert(events)
          .values({
            workspaceId: input.workspaceId,
            eventType: input.eventType,
            payload: input.payload,
            idempotencyKey: input.idempotencyKey,
            isTest: input.isTest,
          })
          .returning();

        if (!event) throw new Error('Failed to insert event');

        if (input.targetEndpointIds.length > 0) {
          await tx.insert(deliveries).values(
            input.targetEndpointIds.map((endpointId) => ({
              workspaceId: input.workspaceId,
              eventId: event.id,
              endpointId,
              status: 'pending' as const,
            })),
          );
        }

        return {
          event,
          deduplicated: false,
          deliveriesQueued: input.targetEndpointIds.length,
        };
      });
    } catch (err) {
      if (input.idempotencyKey && isPgUniqueViolation(err)) {
        const existing = await this.findEventByIdempotencyKey(
          input.workspaceId,
          input.idempotencyKey,
        );
        if (existing) {
          return { event: existing, deduplicated: true, deliveriesQueued: 0 };
        }
      }
      throw err;
    }
  }

  async listEvents(
    workspaceId: string,
    limit: number,
    cursor?: string,
    eventType?: string,
  ): Promise<EventRecord[]> {
    const conditions = [eq(events.workspaceId, workspaceId)];
    if (cursor) conditions.push(lt(events.id, cursor));
    if (eventType) conditions.push(eq(events.eventType, eventType));

    return this.db
      .select()
      .from(events)
      .where(and(...conditions))
      .orderBy(desc(events.id))
      .limit(limit);
  }

  async listDeliveries(
    workspaceId: string,
    limit: number,
    filters: { cursor?: string; status?: DeliveryStatus; endpointId?: string },
  ): Promise<DeliveryListItem[]> {
    const conditions = [eq(deliveries.workspaceId, workspaceId)];
    if (filters.cursor) conditions.push(lt(deliveries.id, filters.cursor));
    if (filters.status) conditions.push(eq(deliveries.status, filters.status));
    if (filters.endpointId) conditions.push(eq(deliveries.endpointId, filters.endpointId));

    const rows = await this.db
      .select({
        delivery: deliveries,
        eventType: events.eventType,
        endpointUrl: endpoints.url,
      })
      .from(deliveries)
      .innerJoin(events, eq(deliveries.eventId, events.id))
      .innerJoin(endpoints, eq(deliveries.endpointId, endpoints.id))
      .where(and(...conditions))
      .orderBy(desc(deliveries.id))
      .limit(limit);

    if (rows.length === 0) return [];

    // Fetch compact attempt trail for all page deliveries in ONE indexed query (zero N+1!)
    const deliveryIds = rows.map((r) => r.delivery.id);
    const attemptRows = await this.db
      .select({
        deliveryId: deliveryAttempts.deliveryId,
        attemptNumber: deliveryAttempts.attemptNumber,
        responseStatus: deliveryAttempts.responseStatus,
        latencyMs: deliveryAttempts.latencyMs,
        outcome: deliveryAttempts.outcome,
        attemptedAt: deliveryAttempts.attemptedAt,
      })
      .from(deliveryAttempts)
      .where(inArray(deliveryAttempts.deliveryId, deliveryIds))
      .orderBy(asc(deliveryAttempts.attemptNumber));

    const trailByDelivery = new Map<string, AttemptTrailItem[]>();
    for (const a of attemptRows) {
      const list = trailByDelivery.get(a.deliveryId) ?? [];
      list.push({
        attemptNumber: a.attemptNumber,
        responseStatus: a.responseStatus,
        latencyMs: a.latencyMs,
        outcome: a.outcome,
        attemptedAt: a.attemptedAt,
      });
      trailByDelivery.set(a.deliveryId, list);
    }

    return rows.map((r) => ({
      ...r.delivery,
      eventType: r.eventType,
      endpointUrl: r.endpointUrl,
      attemptTrail: trailByDelivery.get(r.delivery.id) ?? [],
    }));
  }

  async getDeliveryDetail(workspaceId: string, deliveryId: string): Promise<DeliveryDetail | null> {
    const [row] = await this.db
      .select({
        delivery: deliveries,
        event: events,
        endpointUrl: endpoints.url,
      })
      .from(deliveries)
      .innerJoin(events, eq(deliveries.eventId, events.id))
      .innerJoin(endpoints, eq(deliveries.endpointId, endpoints.id))
      .where(and(eq(deliveries.workspaceId, workspaceId), eq(deliveries.id, deliveryId)))
      .limit(1);

    if (!row) return null;

    const attempts = await this.db
      .select()
      .from(deliveryAttempts)
      .where(eq(deliveryAttempts.deliveryId, deliveryId))
      .orderBy(asc(deliveryAttempts.attemptNumber));

    return {
      delivery: row.delivery,
      event: row.event,
      endpointUrl: row.endpointUrl,
      attempts,
    };
  }

  async createReplayDelivery(workspaceId: string, sourceDelivery: Delivery): Promise<Delivery> {
    const [row] = await this.db
      .insert(deliveries)
      .values({
        workspaceId,
        eventId: sourceDelivery.eventId,
        endpointId: sourceDelivery.endpointId,
        status: 'pending',
        replayedFromId: sourceDelivery.id,
      })
      .returning();
    if (!row) throw new Error('Failed to create replay delivery');
    return row;
  }

  async getWorkspaceMetrics(workspaceId: string): Promise<WorkspaceMetrics> {
    const [eventCountRow] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(events)
      .where(eq(events.workspaceId, workspaceId));

    const statusRows = await this.db
      .select({
        status: deliveries.status,
        count: sql<number>`count(*)::int`,
      })
      .from(deliveries)
      .where(eq(deliveries.workspaceId, workspaceId))
      .groupBy(deliveries.status);

    const deliveriesByStatus: Record<DeliveryStatus, number> = {
      pending: 0,
      processing: 0,
      delivered: 0,
      dead: 0,
    };

    for (const r of statusRows) {
      deliveriesByStatus[r.status] = r.count;
    }

    const finished = deliveriesByStatus.delivered + deliveriesByStatus.dead;
    const successRatePercent =
      finished === 0 ? 100 : Math.round((deliveriesByStatus.delivered / finished) * 1000) / 10;

    return {
      totalEvents: eventCountRow?.count ?? 0,
      deliveriesByStatus,
      successRatePercent,
    };
  }
}
