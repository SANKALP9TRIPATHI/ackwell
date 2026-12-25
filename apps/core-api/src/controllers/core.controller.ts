import type { DeliveryStatus } from '@ackwell/shared';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { CoreService } from '../services/core.service.js';

const createWorkspaceSchema = z.object({
  name: z.string().min(2).max(80),
});

const addMemberSchema = z.object({
  email: z.string().email().max(255),
  role: z.enum(['admin', 'viewer']),
});

const updateMemberRoleSchema = z.object({
  role: z.enum(['owner', 'admin', 'viewer']),
});

const createApiKeySchema = z.object({
  name: z.string().min(1).max(80),
});

const eventTypePatternSchema = z
  .string()
  .min(1)
  .max(100)
  .regex(/^(\*|[a-z0-9_]+(\.[a-z0-9_]+)*(\.\*)?)$/i, 'Invalid event pattern');

const createEndpointSchema = z.object({
  url: z.string().url().max(2048),
  description: z.string().max(255).default(''),
  eventTypes: z.array(eventTypePatternSchema).min(1).max(50),
});

const updateEndpointSchema = z.object({
  url: z.string().url().max(2048).optional(),
  description: z.string().max(255).optional(),
  eventTypes: z.array(eventTypePatternSchema).min(1).max(50).optional(),
  isActive: z.boolean().optional(),
});

const ingestEventSchema = z.object({
  type: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9_]+(\.[a-z0-9_]+)*$/i, 'Invalid event type format'),
  data: z.record(z.string(), z.unknown()),
});

const listQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().uuid().optional(),
});

const listEventsQuerySchema = listQuerySchema.extend({
  eventType: z.string().min(1).max(100).optional(),
});

const listDeliveriesQuerySchema = listQuerySchema.extend({
  status: z.enum(['pending', 'processing', 'delivered', 'dead']).optional(),
  endpointId: z.string().uuid().optional(),
});

function paramString(req: Request, name: string): string {
  const val = req.params[name];
  return typeof val === 'string' ? val : '';
}

export class CoreController {
  constructor(private readonly service: CoreService) {}

  // --- Workspaces & Members ---

  listWorkspaces = async (req: Request, res: Response): Promise<void> => {
    const items = await this.service.listWorkspaces(req.user!.id);
    res.status(200).json({ items });
  };

  createWorkspace = async (req: Request, res: Response): Promise<void> => {
    const input = createWorkspaceSchema.parse(req.body);
    const workspace = await this.service.createWorkspace(req.user!.id, input.name);
    res.status(201).json({ workspace });
  };

  listMembers = async (req: Request, res: Response): Promise<void> => {
    const items = await this.service.listMembers(req.workspaceId!);
    res.status(200).json({ items });
  };

  addMember = async (req: Request, res: Response): Promise<void> => {
    const input = addMemberSchema.parse(req.body);
    const member = await this.service.addMemberByEmail(req.workspaceId!, input.email, input.role);
    res.status(201).json({ member });
  };

  updateMemberRole = async (req: Request, res: Response): Promise<void> => {
    const input = updateMemberRoleSchema.parse(req.body);
    const member = await this.service.updateMemberRole(
      req.workspaceId!,
      paramString(req, 'userId'),
      input.role,
    );
    res.status(200).json({ member });
  };

  removeMember = async (req: Request, res: Response): Promise<void> => {
    await this.service.removeMember(req.workspaceId!, paramString(req, 'userId'));
    res.status(204).send();
  };

  // --- API Keys ---

  listApiKeys = async (req: Request, res: Response): Promise<void> => {
    const items = await this.service.listApiKeys(req.workspaceId!);
    res.status(200).json({ items });
  };

  createApiKey = async (req: Request, res: Response): Promise<void> => {
    const input = createApiKeySchema.parse(req.body);
    const result = await this.service.createApiKey(req.workspaceId!, req.user!.id, input.name);
    res.status(201).json(result);
  };

  revokeApiKey = async (req: Request, res: Response): Promise<void> => {
    await this.service.revokeApiKey(req.workspaceId!, paramString(req, 'keyId'));
    res.status(204).send();
  };

  // --- Endpoints ---

  listEndpoints = async (req: Request, res: Response): Promise<void> => {
    const query = listQuerySchema.parse(req.query);
    const page = await this.service.listEndpoints(req.workspaceId!, query.limit, query.cursor);
    res.status(200).json(page);
  };

  getEndpoint = async (req: Request, res: Response): Promise<void> => {
    const endpoint = await this.service.getEndpoint(req.workspaceId!, paramString(req, 'epId'));
    res.status(200).json({ endpoint });
  };

  createEndpoint = async (req: Request, res: Response): Promise<void> => {
    const input = createEndpointSchema.parse(req.body);
    const result = await this.service.createEndpoint(req.workspaceId!, input);
    res.status(201).json(result);
  };

  updateEndpoint = async (req: Request, res: Response): Promise<void> => {
    const parsed = updateEndpointSchema.parse(req.body);
    const patch: {
      url?: string;
      description?: string;
      eventTypes?: string[];
      isActive?: boolean;
    } = {};
    if (parsed.url !== undefined) patch.url = parsed.url;
    if (parsed.description !== undefined) patch.description = parsed.description;
    if (parsed.eventTypes !== undefined) patch.eventTypes = parsed.eventTypes;
    if (parsed.isActive !== undefined) patch.isActive = parsed.isActive;

    const endpoint = await this.service.updateEndpoint(
      req.workspaceId!,
      paramString(req, 'epId'),
      patch,
    );
    res.status(200).json({ endpoint });
  };

  deleteEndpoint = async (req: Request, res: Response): Promise<void> => {
    await this.service.deleteEndpoint(req.workspaceId!, paramString(req, 'epId'));
    res.status(204).send();
  };

  sendTestEvent = async (req: Request, res: Response): Promise<void> => {
    const result = await this.service.sendTestEvent(req.workspaceId!, paramString(req, 'epId'));
    res.status(202).json(result);
  };

  // --- Event Ingestion ---

  ingestEvent = async (req: Request, res: Response): Promise<void> => {
    const input = ingestEventSchema.parse(req.body);
    const rawIdem = req.header('idempotency-key')?.trim();
    const idempotencyKey = rawIdem && rawIdem.length <= 255 ? rawIdem : null;

    const result = await this.service.ingestEvent(req.workspaceId!, input, idempotencyKey);
    res.status(result.deduplicated ? 200 : 202).json(result);
  };

  // --- Events, Deliveries, Replay & Metrics ---

  listEvents = async (req: Request, res: Response): Promise<void> => {
    const query = listEventsQuerySchema.parse(req.query);
    const page = await this.service.listEvents(
      req.workspaceId!,
      query.limit,
      query.cursor,
      query.eventType,
    );
    res.status(200).json(page);
  };

  listDeliveries = async (req: Request, res: Response): Promise<void> => {
    const query = listDeliveriesQuerySchema.parse(req.query);
    const filters: { cursor?: string; status?: DeliveryStatus; endpointId?: string } = {};
    if (query.cursor !== undefined) filters.cursor = query.cursor;
    if (query.status !== undefined) filters.status = query.status;
    if (query.endpointId !== undefined) filters.endpointId = query.endpointId;

    const page = await this.service.listDeliveries(req.workspaceId!, query.limit, filters);
    res.status(200).json(page);
  };

  getDeliveryDetail = async (req: Request, res: Response): Promise<void> => {
    const detail = await this.service.getDeliveryDetail(
      req.workspaceId!,
      paramString(req, 'delId'),
    );
    res.status(200).json(detail);
  };

  replayDelivery = async (req: Request, res: Response): Promise<void> => {
    const result = await this.service.replayDelivery(req.workspaceId!, paramString(req, 'delId'));
    res.status(202).json(result);
  };

  getMetrics = async (req: Request, res: Response): Promise<void> => {
    const metrics = await this.service.getMetrics(req.workspaceId!);
    res.status(200).json(metrics);
  };
}
