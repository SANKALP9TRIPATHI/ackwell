export type WorkspaceRole = 'owner' | 'admin' | 'viewer';
export type DeliveryStatus = 'pending' | 'processing' | 'delivered' | 'dead';
export type DisplayDeliveryStatus = 'delivered' | 'retrying' | 'dead' | 'pending' | 'processing';
export type DeliveryOutcome = 'succeeded' | 'retryable_failure' | 'permanent_failure';

export interface PublicUser {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
}

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  role: WorkspaceRole;
  createdAt: string;
}

export interface WorkspaceMember {
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
  email: string;
  displayName: string;
  createdAt: string;
}

export interface ApiKeyItem {
  id: string;
  workspaceId: string;
  name: string;
  keyPrefix: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export interface EndpointItem {
  id: string;
  workspaceId: string;
  url: string;
  description: string;
  eventTypes: string[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface EventItem {
  id: string;
  workspaceId: string;
  eventType: string;
  payload: Record<string, unknown>;
  idempotencyKey: string | null;
  isTest: boolean;
  createdAt: string;
}

export interface AttemptTrailItem {
  attemptNumber: number;
  responseStatus: number | null;
  latencyMs: number;
  outcome: DeliveryOutcome;
  attemptedAt: string;
}

export interface DeliveryListItem {
  id: string;
  workspaceId: string;
  eventId: string;
  endpointId: string;
  status: DeliveryStatus;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: string;
  lastStatusCode: number | null;
  lastError: string | null;
  replayedFromId: string | null;
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
  eventType: string;
  endpointUrl: string;
  attemptTrail: AttemptTrailItem[];
}

export interface DeliveryAttemptDetail {
  id: string;
  deliveryId: string;
  attemptNumber: number;
  requestHeaders: Record<string, string>;
  responseStatus: number | null;
  responseHeaders: Record<string, string> | null;
  responseBodySnippet: string | null;
  latencyMs: number;
  outcome: DeliveryOutcome;
  errorMessage: string | null;
  attemptedAt: string;
}

export interface DeliveryDetailResponse {
  delivery: Omit<DeliveryListItem, 'eventType' | 'endpointUrl' | 'attemptTrail'>;
  event: EventItem;
  endpointUrl: string;
  attempts: DeliveryAttemptDetail[];
}

export interface WorkspaceMetrics {
  totalEvents: number;
  deliveriesByStatus: Record<DeliveryStatus, number>;
  successRatePercent: number;
}

export interface Paginated<T> {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

/** Honestly derives UI status from real API fields (no fake DB state). */
export function deriveDisplayStatus(
  status: DeliveryStatus,
  attemptCount: number,
): DisplayDeliveryStatus {
  if (status === 'pending' && attemptCount > 0) return 'retrying';
  return status;
}

export function canWrite(role: WorkspaceRole | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

export function isOwner(role: WorkspaceRole | undefined): boolean {
  return role === 'owner';
}
