import {
  ConflictError,
  endpointMatchesEvent,
  generateApiKey,
  generateSigningSecret,
  NotFoundError,
  resolveAndAssertSafeHost,
  validateWebhookUrl,
  ValidationError,
  type DeliveryStatus,
  type DnsResolver,
  type Endpoint,
  type SecretCipher,
  type SsrfOptions,
  type WorkspaceRole,
} from '@ackwell/shared';
import type { CoreRepository } from '../repositories/core.repository.js';

export interface PublicEndpoint {
  id: string;
  workspaceId: string;
  url: string;
  description: string;
  eventTypes: string[];
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface Paginated<T> {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

function toPublicEndpoint(ep: Endpoint): PublicEndpoint {
  return {
    id: ep.id,
    workspaceId: ep.workspaceId,
    url: ep.url,
    description: ep.description,
    eventTypes: ep.eventTypes,
    isActive: ep.isActive,
    createdAt: ep.createdAt,
    updatedAt: ep.updatedAt,
  };
}

function slugify(name: string): string {
  const base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);
  const suffix = Math.random().toString(36).slice(2, 7);
  return `${base || 'workspace'}-${suffix}`;
}

function buildPage<T extends { id: string }>(rows: T[], limit: number): Paginated<T> {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore ? (items[items.length - 1]?.id ?? null) : null;
  return { items, nextCursor, hasMore };
}

export class CoreService {
  constructor(
    private readonly repo: CoreRepository,
    private readonly cipher: SecretCipher,
    private readonly ssrfOptions: SsrfOptions,
    private readonly dnsResolver?: DnsResolver,
  ) {}

  // --- Workspaces & Members ---

  async listWorkspaces(userId: string) {
    return this.repo.listWorkspacesForUser(userId);
  }

  async createWorkspace(userId: string, name: string) {
    return this.repo.createWorkspaceWithOwner(name.trim(), slugify(name), userId);
  }

  async listMembers(workspaceId: string) {
    return this.repo.listMembers(workspaceId);
  }

  async addMemberByEmail(workspaceId: string, email: string, role: WorkspaceRole) {
    const userId = await this.repo.findUserIdByEmail(email.trim().toLowerCase());
    if (!userId) {
      throw new NotFoundError('No user account found with that email');
    }
    const existing = await this.repo.getMembership(workspaceId, userId);
    if (existing) {
      throw new ConflictError('User is already a member of this workspace');
    }
    return this.repo.addMember(workspaceId, userId, role);
  }

  async updateMemberRole(workspaceId: string, targetUserId: string, newRole: WorkspaceRole) {
    const existing = await this.repo.getMembership(workspaceId, targetUserId);
    if (!existing) throw new NotFoundError('Workspace member not found');

    if (existing.role === 'owner' && newRole !== 'owner') {
      const owners = await this.repo.countOwners(workspaceId);
      if (owners <= 1) {
        throw new ValidationError('Cannot demote the last owner of a workspace');
      }
    }
    return this.repo.updateMemberRole(workspaceId, targetUserId, newRole);
  }

  async removeMember(workspaceId: string, targetUserId: string) {
    const existing = await this.repo.getMembership(workspaceId, targetUserId);
    if (!existing) throw new NotFoundError('Workspace member not found');

    if (existing.role === 'owner') {
      const owners = await this.repo.countOwners(workspaceId);
      if (owners <= 1) {
        throw new ValidationError('Cannot remove the last owner of a workspace');
      }
    }
    await this.repo.removeMember(workspaceId, targetUserId);
  }

  // --- API Keys ---

  async listApiKeys(workspaceId: string) {
    const rows = await this.repo.listApiKeys(workspaceId);
    return rows.map((k) => ({
      id: k.id,
      workspaceId: k.workspaceId,
      name: k.name,
      keyPrefix: k.keyPrefix,
      lastUsedAt: k.lastUsedAt,
      revokedAt: k.revokedAt,
      createdAt: k.createdAt,
    }));
  }

  async createApiKey(workspaceId: string, createdBy: string, name: string) {
    const generated = generateApiKey('live');
    const row = await this.repo.createApiKey({
      workspaceId,
      name: name.trim(),
      keyPrefix: generated.keyPrefix,
      keyHash: generated.keyHash,
      createdBy,
    });
    return {
      apiKey: {
        id: row.id,
        workspaceId: row.workspaceId,
        name: row.name,
        keyPrefix: row.keyPrefix,
        createdAt: row.createdAt,
      },
      // Returned ONCE at creation!
      rawKey: generated.rawKey,
    };
  }

  async revokeApiKey(workspaceId: string, keyId: string) {
    const ok = await this.repo.revokeApiKey(workspaceId, keyId);
    if (!ok) throw new NotFoundError('API key not found or already revoked');
  }

  // --- Endpoints ---

  private async assertSafeUrl(rawUrl: string): Promise<string> {
    const parsed = validateWebhookUrl(rawUrl, this.ssrfOptions);
    await resolveAndAssertSafeHost(parsed.hostname, this.ssrfOptions, this.dnsResolver);
    return parsed.toString();
  }

  async listEndpoints(
    workspaceId: string,
    limit: number,
    cursor?: string,
  ): Promise<Paginated<PublicEndpoint>> {
    const bounded = Math.min(Math.max(1, limit), 100);
    const rows = await this.repo.listEndpoints(workspaceId, bounded + 1, cursor);
    return buildPage(rows.map(toPublicEndpoint), bounded);
  }

  async getEndpoint(workspaceId: string, endpointId: string): Promise<PublicEndpoint> {
    const ep = await this.repo.findEndpointById(workspaceId, endpointId);
    if (!ep) throw new NotFoundError('Endpoint not found');
    return toPublicEndpoint(ep);
  }

  async createEndpoint(
    workspaceId: string,
    input: { url: string; description: string; eventTypes: string[] },
  ) {
    const safeUrl = await this.assertSafeUrl(input.url);
    const signingSecret = generateSigningSecret();
    const encrypted = this.cipher.encrypt(signingSecret);

    const ep = await this.repo.createEndpoint({
      workspaceId,
      url: safeUrl,
      description: input.description.trim(),
      eventTypes: input.eventTypes,
      secretCiphertext: encrypted.ciphertext,
      secretIv: encrypted.iv,
      secretAuthTag: encrypted.authTag,
    });

    return {
      endpoint: toPublicEndpoint(ep),
      // Returned ONCE at creation!
      signingSecret,
    };
  }

  async updateEndpoint(
    workspaceId: string,
    endpointId: string,
    patch: { url?: string; description?: string; eventTypes?: string[]; isActive?: boolean },
  ): Promise<PublicEndpoint> {
    const safePatch: {
      url?: string;
      description?: string;
      eventTypes?: string[];
      isActive?: boolean;
    } = {};

    if (patch.url !== undefined) safePatch.url = await this.assertSafeUrl(patch.url);
    if (patch.description !== undefined) safePatch.description = patch.description.trim();
    if (patch.eventTypes !== undefined) safePatch.eventTypes = patch.eventTypes;
    if (patch.isActive !== undefined) safePatch.isActive = patch.isActive;

    const updated = await this.repo.updateEndpoint(workspaceId, endpointId, safePatch);
    if (!updated) throw new NotFoundError('Endpoint not found');
    return toPublicEndpoint(updated);
  }

  async deleteEndpoint(workspaceId: string, endpointId: string) {
    const ok = await this.repo.deleteEndpoint(workspaceId, endpointId);
    if (!ok) throw new NotFoundError('Endpoint not found');
  }

  async sendTestEvent(workspaceId: string, endpointId: string) {
    const ep = await this.repo.findEndpointById(workspaceId, endpointId);
    if (!ep) throw new NotFoundError('Endpoint not found');

    const result = await this.repo.ingestEventAndDeliveries({
      workspaceId,
      eventType: 'ackwell.test',
      payload: {
        message: 'This is a synthetic test webhook from Ackwell.',
        endpointId: ep.id,
        sentAt: new Date().toISOString(),
      },
      idempotencyKey: null,
      isTest: true,
      targetEndpointIds: [ep.id],
    });

    return {
      eventId: result.event.id,
      eventType: result.event.eventType,
      deliveriesQueued: result.deliveriesQueued,
    };
  }

  // --- Event Ingestion ---

  async ingestEvent(
    workspaceId: string,
    input: { type: string; data: Record<string, unknown> },
    idempotencyKey: string | null,
  ) {
    if (idempotencyKey) {
      const existing = await this.repo.findEventByIdempotencyKey(workspaceId, idempotencyKey);
      if (existing) {
        return {
          eventId: existing.id,
          eventType: existing.eventType,
          deduplicated: true,
          deliveriesQueued: 0,
        };
      }
    }

    const activeEndpoints = await this.repo.listActiveEndpoints(workspaceId);
    const matchingIds = activeEndpoints
      .filter((ep) => endpointMatchesEvent(input.type, ep.eventTypes))
      .map((ep) => ep.id);

    const result = await this.repo.ingestEventAndDeliveries({
      workspaceId,
      eventType: input.type,
      payload: input.data,
      idempotencyKey,
      isTest: false,
      targetEndpointIds: matchingIds,
    });

    return {
      eventId: result.event.id,
      eventType: result.event.eventType,
      deduplicated: result.deduplicated,
      deliveriesQueued: result.deliveriesQueued,
    };
  }

  // --- Events, Deliveries, Replay & Metrics ---

  async listEvents(workspaceId: string, limit: number, cursor?: string, eventType?: string) {
    const bounded = Math.min(Math.max(1, limit), 100);
    const rows = await this.repo.listEvents(workspaceId, bounded + 1, cursor, eventType);
    return buildPage(rows, bounded);
  }

  async listDeliveries(
    workspaceId: string,
    limit: number,
    filters: { cursor?: string; status?: DeliveryStatus; endpointId?: string },
  ) {
    const bounded = Math.min(Math.max(1, limit), 100);
    const rows = await this.repo.listDeliveries(workspaceId, bounded + 1, filters);
    return buildPage(rows, bounded);
  }

  async getDeliveryDetail(workspaceId: string, deliveryId: string) {
    const detail = await this.repo.getDeliveryDetail(workspaceId, deliveryId);
    if (!detail) throw new NotFoundError('Delivery not found');
    return detail;
  }

  async replayDelivery(workspaceId: string, deliveryId: string) {
    const detail = await this.repo.getDeliveryDetail(workspaceId, deliveryId);
    if (!detail) throw new NotFoundError('Delivery not found');

    if (detail.delivery.status === 'pending' || detail.delivery.status === 'processing') {
      throw new ValidationError('Only completed or dead deliveries can be replayed');
    }

    const replayed = await this.repo.createReplayDelivery(workspaceId, detail.delivery);
    return {
      deliveryId: replayed.id,
      replayedFromId: detail.delivery.id,
      status: replayed.status,
    };
  }

  async getMetrics(workspaceId: string) {
    return this.repo.getWorkspaceMetrics(workspaceId);
  }
}
