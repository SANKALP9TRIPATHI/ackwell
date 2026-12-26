import { sql } from 'drizzle-orm';
import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

/** Custom Drizzle column type for PostgreSQL `bytea` mapped cleanly to Node.js `Buffer`. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
});
import { uuidv7 } from '../ids/uuidv7.js';

/**
 * Ackwell Database Schema (Drizzle ORM + PostgreSQL)
 * Slice 1: Auth Service tables (users, oauth_accounts, refresh_tokens)
 * Reference: docs/LLD.md §1 (ER Diagram & Critical Indexes)
 *
 * Keep exports named: `users`, `oauthAccounts`, `refreshTokens`.
 * Keep imports above — you will use all of them!
 */

// -----------------------------------------------------------------------------
// TODO (YOU — Table 1 of 3): `users`
// -----------------------------------------------------------------------------
// Concept: Core human user identity table.
// Requirements:
//   - id:            uuid primary key, default generated with uuidv7()
//   - email:         text, NOT NULL, UNIQUE  (Hint: lowercase in service layer)
//   - passwordHash:  column "password_hash", text, NULLABLE (Why? GitHub OAuth-only users!)
//   - displayName:   column "display_name", text, NOT NULL
//   - createdAt:     column "created_at", timestamptz, NOT NULL, defaultNow()
//   - updatedAt:     column "updated_at", timestamptz, NOT NULL, defaultNow()
//
// Hint (Drizzle syntax):
//   export const users = pgTable('users', {
//     id: uuid('id').primaryKey().$defaultFn(() => uuidv7()),
//     ...
//     createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
//   });
//
// Write `export const users = ...` below:
export const users = pgTable('users', {
  id: uuid('id')
    .primaryKey()
    .$defaultFn(() => uuidv7()),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash'),
  displayName: text('display_name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// -----------------------------------------------------------------------------
// TODO (YOU — Table 2 of 3): `oauthAccounts` (DB table: "oauth_accounts")
// -----------------------------------------------------------------------------
// Concept: Links external OAuth identities (e.g. GitHub) to a local user.
//          Separating this from `users` allows one user to link multiple providers later.
// Requirements:
//   - id:              uuid primary key, default uuidv7()
//   - userId:          column "user_id", uuid, NOT NULL, FK -> users.id (onDelete: 'cascade')
//   - provider:        text, NOT NULL  (e.g. 'github')
//   - providerUserId:  column "provider_user_id", text, NOT NULL
//   - createdAt:       column "created_at", timestamptz, NOT NULL, defaultNow()
//   - Constraint:      UNIQUE (provider, provider_user_id)
//
// Hint (Drizzle composite constraint — 3rd argument array to pgTable):
//   (table) => [
//     uniqueIndex('oauth_accounts_provider_user_uidx').on(table.provider, table.providerUserId),
//   ]
//
// Edge case to think about:
//   - Why cascade on delete for `userId`?
//   - What happens if two OAuth callbacks race at the same millisecond?
//
// Write `export const oauthAccounts = ...` below:
export const oauthAccounts = pgTable(
  'oauth_accounts',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    providerUserId: text('provider_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('oauth_accounts_provider_user_uidx').on(table.provider, table.providerUserId),
  ],
);

// -----------------------------------------------------------------------------
// TODO (YOU — Table 3 of 3): `refreshTokens` (DB table: "refresh_tokens")
// -----------------------------------------------------------------------------
// Concept: Stores HASHED rotating refresh tokens grouped by `family_id`.
//          If an already-revoked token is presented again (reuse attack!),
//          we revoke EVERY row sharing that `family_id`.
// Requirements:
//   - id:            uuid primary key, default uuidv7()
//   - userId:        column "user_id", uuid, NOT NULL, FK -> users.id (onDelete: 'cascade')
//   - familyId:      column "family_id", uuid, NOT NULL
//   - tokenHash:     column "token_hash", text, NOT NULL, UNIQUE (SHA-256 hex, NEVER raw token!)
//   - expiresAt:     column "expires_at", timestamptz, NOT NULL
//   - revokedAt:     column "revoked_at", timestamptz, NULLABLE
//   - replacedById:  column "replaced_by_id", uuid, NULLABLE (ID of the newer rotated token)
//   - createdAt:     column "created_at", timestamptz, NOT NULL, defaultNow()
//   - Index:         PARTIAL index on `family_id` WHERE `revoked_at IS NULL`
//
// Hint (Drizzle partial index):
//   index('refresh_tokens_active_family_idx')
//     .on(table.familyId)
//     .where(sql`${table.revokedAt} IS NULL`)
//
// Write `export const refreshTokens = ...` below:
export const refreshTokens = pgTable(
  'refresh_tokens',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    familyId: uuid('family_id').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    replacedById: uuid('replaced_by_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('refresh_tokens_active_family_idx')
      .on(table.familyId)
      .where(sql`${table.revokedAt} IS NULL`),
  ],
);

// -----------------------------------------------------------------------------
// TODO (Optional, nice for repos): Export inferred TypeScript row types
// Hint:
//   export type User = typeof users.$inferSelect;
//   export type NewUser = typeof users.$inferInsert;
// -----------------------------------------------------------------------------
export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type OAuthAccount = typeof oauthAccounts.$inferSelect;
export type NewOAuthAccount = typeof oauthAccounts.$inferInsert;
export type RefreshToken = typeof refreshTokens.$inferSelect;
export type NewRefreshToken = typeof refreshTokens.$inferInsert;

// -----------------------------------------------------------------------------
// Slice 3: Multi-tenant Workspaces, API Keys, Endpoints, Events & Deliveries
// -----------------------------------------------------------------------------

export type WorkspaceRole = 'owner' | 'admin' | 'viewer';
export type DeliveryStatus = 'pending' | 'processing' | 'delivered' | 'dead';
export type DeliveryOutcome = 'succeeded' | 'retryable_failure' | 'permanent_failure';

export const workspaces = pgTable('workspaces', {
  id: uuid('id')
    .primaryKey()
    .$defaultFn(() => uuidv7()),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const workspaceMembers = pgTable(
  'workspace_members',
  {
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').$type<WorkspaceRole>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.userId] }),
    index('workspace_members_user_idx').on(table.userId),
  ],
);

export const apiKeys = pgTable(
  'api_keys',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    keyPrefix: text('key_prefix').notNull(),
    keyHash: text('key_hash').notNull().unique(),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('api_keys_workspace_idx').on(table.workspaceId)],
);

export const endpoints = pgTable(
  'endpoints',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    description: text('description').notNull().default(''),
    eventTypes: text('event_types').array().notNull(),
    secretCiphertext: bytea('secret_ciphertext').notNull(),
    secretIv: bytea('secret_iv').notNull(),
    secretAuthTag: bytea('secret_auth_tag').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('endpoints_workspace_active_idx').on(table.workspaceId, table.isActive)],
);

export const events = pgTable(
  'events',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    idempotencyKey: text('idempotency_key'),
    isTest: boolean('is_test').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('events_workspace_idempotency_uidx')
      .on(table.workspaceId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    index('events_workspace_id_desc_idx').on(table.workspaceId, table.id.desc()),
  ],
);

export const deliveries = pgTable(
  'deliveries',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    eventId: uuid('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    endpointId: uuid('endpoint_id')
      .notNull()
      .references(() => endpoints.id, { onDelete: 'cascade' }),
    status: text('status').$type<DeliveryStatus>().notNull().default('pending'),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(6),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    lockedBy: text('locked_by'),
    lastStatusCode: integer('last_status_code'),
    lastError: text('last_error'),
    replayedFromId: uuid('replayed_from_id'),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    // Partial index keeps worker SKIP LOCKED polls fast even with millions of old delivered rows!
    index('deliveries_due_pending_idx')
      .on(table.nextAttemptAt)
      .where(sql`${table.status} = 'pending'`),
    // Partial index for fast reclaim of expired leases after worker crashes!
    index('deliveries_expired_lease_idx')
      .on(table.lockedUntil)
      .where(sql`${table.status} = 'processing'`),
    index('deliveries_workspace_status_id_idx').on(
      table.workspaceId,
      table.status,
      table.id.desc(),
    ),
  ],
);

export const deliveryAttempts = pgTable(
  'delivery_attempts',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    deliveryId: uuid('delivery_id')
      .notNull()
      .references(() => deliveries.id, { onDelete: 'cascade' }),
    attemptNumber: integer('attempt_number').notNull(),
    requestHeaders: jsonb('request_headers').$type<Record<string, string>>().notNull(),
    responseStatus: integer('response_status'),
    responseHeaders: jsonb('response_headers').$type<Record<string, string>>(),
    responseBodySnippet: text('response_body_snippet'),
    latencyMs: integer('latency_ms').notNull(),
    outcome: text('outcome').$type<DeliveryOutcome>().notNull(),
    errorMessage: text('error_message'),
    attemptedAt: timestamp('attempted_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('delivery_attempts_delivery_num_idx').on(table.deliveryId, table.attemptNumber),
  ],
);

export type Workspace = typeof workspaces.$inferSelect;
export type WorkspaceMember = typeof workspaceMembers.$inferSelect;
export type ApiKey = typeof apiKeys.$inferSelect;
export type Endpoint = typeof endpoints.$inferSelect;
export type EventRecord = typeof events.$inferSelect;
export type Delivery = typeof deliveries.$inferSelect;
export type DeliveryAttempt = typeof deliveryAttempts.$inferSelect;
// Reference imports to avoid unused-import errors while filling in TODOs — remove when done:
// void sql;
// void index;
// void pgTable;
// void text;
// void timestamp;
// void uniqueIndex;
// void uuid;
// void uuidv7;
