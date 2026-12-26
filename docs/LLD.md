# Ackwell — Low-Level Design (LLD)

- **Version:** 1.0 (Draft for Approval)
- **Date:** 2026-12-25
- **Related Documents:** [PRD.md](PRD.md) | [SRS.md](SRS.md) | [HLD.md](HLD.md) | [ADR-0001](adr/0001-mvp-scope-and-delivery-semantics.md) | [ADR-0002](adr/0002-tech-stack-and-architecture.md) | [ADR-0003](adr/0003-lld-conventions.md)

---

## 1. Entity-Relationship (ER) Diagram

All primary keys are **UUIDv7** (`uuid`). Every timestamp is `timestamptz` stored in UTC. Every tenant-owned record carries `workspace_id` for strict multi-tenant isolation.

```mermaid
erDiagram
    users ||--o{ oauth_accounts : links
    users ||--o{ refresh_tokens : holds
    users ||--o{ workspace_members : joins
    workspaces ||--o{ workspace_members : has
    workspaces ||--o{ api_keys : owns
    workspaces ||--o{ endpoints : owns
    workspaces ||--o{ events : ingests
    events ||--o{ deliveries : fans_out
    endpoints ||--o{ deliveries : targets
    deliveries ||--o{ delivery_attempts : records
    deliveries o|--o{ deliveries : replayed_from

    users {
        uuid id PK
        text email UK
        text password_hash "nullable for OAuth-only users"
        text display_name
        timestamptz created_at
        timestamptz updated_at
    }

    oauth_accounts {
        uuid id PK
        uuid user_id FK
        text provider "github"
        text provider_user_id
        timestamptz created_at
    }

    refresh_tokens {
        uuid id PK
        uuid user_id FK
        uuid family_id "revoked together on reuse"
        text token_hash UK "SHA-256 hex"
        timestamptz expires_at
        timestamptz revoked_at "nullable"
        uuid replaced_by_id "nullable"
        timestamptz created_at
    }

    workspaces {
        uuid id PK
        text name
        text slug UK
        timestamptz created_at
    }

    workspace_members {
        uuid workspace_id PK,FK
        uuid user_id PK,FK
        text role "owner | admin | viewer"
        timestamptz created_at
    }

    api_keys {
        uuid id PK
        uuid workspace_id FK
        text name
        text key_prefix "e.g. ak_live_9f2a"
        text key_hash UK "SHA-256 hex"
        timestamptz last_used_at "nullable"
        timestamptz revoked_at "nullable"
        uuid created_by FK
        timestamptz created_at
    }

    endpoints {
        uuid id PK
        uuid workspace_id FK
        text url
        text description
        text_array event_types "exact, prefix.*, or *"
        bytea secret_ciphertext "AES-256-GCM"
        bytea secret_iv "12-byte GCM nonce"
        bytea secret_auth_tag "16-byte GCM tag"
        boolean is_active
        timestamptz created_at
        timestamptz updated_at
    }

    events {
        uuid id PK
        uuid workspace_id FK
        text event_type
        jsonb payload "max 64 KB validated"
        text idempotency_key "nullable"
        boolean is_test
        timestamptz created_at
    }

    deliveries {
        uuid id PK
        uuid workspace_id FK
        uuid event_id FK
        uuid endpoint_id FK
        text status "pending | processing | delivered | dead"
        integer attempt_count "default 0"
        integer max_attempts "default 6 (1 initial + 5 retries)"
        timestamptz next_attempt_at
        timestamptz locked_until "nullable lease"
        text locked_by "nullable worker id"
        integer last_status_code "nullable"
        text last_error "nullable"
        uuid replayed_from_id FK "nullable self-ref"
        timestamptz delivered_at "nullable"
        timestamptz created_at
        timestamptz updated_at
    }

    delivery_attempts {
        uuid id PK
        uuid delivery_id FK
        integer attempt_number
        jsonb request_headers "redacted non-secret"
        integer response_status "nullable"
        jsonb response_headers "capped <= 2 KB"
        text response_body_snippet "truncated <= 4 KB"
        integer latency_ms
        text outcome "succeeded | retryable_failure | permanent_failure"
        text error_message "nullable"
        timestamptz attempted_at
    }
```

### Critical Indexes & Constraints

| Table               | Index / Constraint                                                         | Purpose (Hot Query)                                                                                      |
| ------------------- | -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `oauth_accounts`    | `UNIQUE (provider, provider_user_id)`                                      | Prevent duplicate GitHub account links; fast OAuth login lookup.                                         |
| `refresh_tokens`    | `INDEX (family_id)` where `revoked_at IS NULL`                             | Instant family-wide revocation on token reuse detection.                                                 |
| `api_keys`          | `UNIQUE (key_hash)`                                                        | Fast `O(log n)` API key authentication (filtered by `revoked_at IS NULL`).                               |
| `endpoints`         | `INDEX (workspace_id, is_active)`                                          | Fast active endpoint lookup during event fan-out.                                                        |
| `events`            | `UNIQUE (workspace_id, idempotency_key) WHERE idempotency_key IS NOT NULL` | Atomic idempotency enforcement on `POST /v1/events`.                                                     |
| `events`            | `INDEX (workspace_id, id DESC)`                                            | Cursor-paginated event list (newest first with UUIDv7).                                                  |
| `deliveries`        | `INDEX (next_attempt_at) WHERE status = 'pending'`                         | Partial index keeping worker `SKIP LOCKED` polls fast & tiny even with millions of old `delivered` rows! |
| `deliveries`        | `INDEX (locked_until) WHERE status = 'processing'`                         | Partial index for reclaiming expired worker leases after crashes.                                        |
| `deliveries`        | `INDEX (workspace_id, status, id DESC)`                                    | Cursor-paginated dashboard filtering (e.g., DLQ tab: `status = 'dead'`).                                 |
| `delivery_attempts` | `INDEX (delivery_id, attempt_number)`                                      | Ordered attempt history timeline on delivery detail page.                                                |

---

## 2. Delivery Lifecycle State Machine

```mermaid
stateDiagram-v2
    [*] --> pending : Event ingested OR manual replay
    pending --> processing : Worker claims via SKIP LOCKED (lease 30s)
    processing --> delivered : HTTP 2xx
    processing --> pending : 408 / 429 / 5xx / timeout / net error AND attempt_count < max_attempts (backoff + jitter)
    processing --> dead : Non-retryable 4xx / 3xx OR attempt_count >= max_attempts
    processing --> processing : Lease expired (worker crash) → reclaimed by another worker
    dead --> [*]
    delivered --> [*]
```

> **Design note on Replay:** Clicking **Replay** on a `dead` delivery does **not** overwrite its history. It inserts a **new** `deliveries` row in `pending` with `replayed_from_id` pointing to the original row. That preserves an immutable audit trail!

### Worker Claim Query (Reference SQL)

```sql
WITH due AS (
  SELECT id
  FROM deliveries
  WHERE
    (status = 'pending' AND next_attempt_at <= NOW())
    OR (status = 'processing' AND locked_until < NOW())
  ORDER BY next_attempt_at ASC
  LIMIT $1
  FOR UPDATE SKIP LOCKED
)
UPDATE deliveries d
SET
  status = 'processing',
  locked_until = NOW() + INTERVAL '30 seconds',
  locked_by = $2,
  updated_at = NOW()
FROM due
WHERE d.id = due.id
RETURNING d.*;
```

### Backoff + Full Jitter Formula

- Base retry schedule (configurable via env): `[10s, 30s, 120s, 600s, 1800s]`
- With bounded jitter (e.g., ±20% or random in `[0.8 × delay, 1.2 × delay]`), spreading retries so an endpoint recovering from an outage is not hammered by a **thundering herd** at the exact same second.

---

## 3. Layered Architecture & Dependency Injection (Class Diagram)

```mermaid
classDiagram
    class EventController {
        -ingestionService: EventIngestionService
        +ingest(req, res)
        +list(req, res)
    }
    class EventIngestionService {
        -eventRepo: EventRepository
        -endpointRepo: EndpointRepository
        -deliveryRepo: DeliveryRepository
        -cache: CachePort
        -db: TransactionRunner
        +ingestEvent(workspaceId, input, idempotencyKey)
    }
    class DeliveryWorker {
        -deliveryRepo: DeliveryRepository
        -endpointRepo: EndpointRepository
        -ssrfGuard: SsrfGuard
        -cipher: SecretCipher
        -signer: WebhookSigner
        -httpClient: OutboundHttpClient
        +pollAndProcessBatch()
        +processDelivery(delivery)
    }
    class SsrfGuard {
        +validateUrl(rawUrl, allowPrivate)
        +resolveAndAssertSafe(hostname, allowPrivate)
    }
    class WebhookSigner {
        +sign(secret, timestamp, rawBody) string
        +verify(secret, timestamp, rawBody, header, toleranceSec) boolean
    }
    class SecretCipher {
        +encrypt(plaintext) EncryptedSecret
        +decrypt(encrypted) string
    }

    EventController --> EventIngestionService
    EventIngestionService --> EventRepository
    EventIngestionService --> EndpointRepository
    EventIngestionService --> DeliveryRepository
    DeliveryWorker --> DeliveryRepository
    DeliveryWorker --> EndpointRepository
    DeliveryWorker --> SsrfGuard
    DeliveryWorker --> SecretCipher
    DeliveryWorker --> WebhookSigner
```

_Each dependency is injected through constructors in a single composition root (`container.ts`), making unit tests trivial with lightweight fakes/mocks (zero fragile module-mocking hacks)._

---

## 4. Webhook Signing Contract

Every outbound HTTP `POST` sent by Ackwell includes:

- `Content-Type: application/json`
- `User-Agent: Ackwell-Webhooks/1.0`
- `X-Ackwell-Event-Id: <event.id>`
- `X-Ackwell-Delivery-Id: <delivery.id>`
- `X-Ackwell-Event-Type: <event.event_type>`
- `X-Ackwell-Timestamp: <unix_seconds>`
- `X-Ackwell-Signature: t=<unix_seconds>,v1=<hmac_sha256_hex>`

Canonical signed string:

```text
<unix_seconds>.<exact_raw_json_body>
```

Signature verification compares HMAC digests using `crypto.timingSafeEqual` (constant-time comparison to prevent timing attacks) and rejects timestamps older than **5 minutes**.

---

## 5. REST API Contracts

### 5.1 Auth Service (`/auth/*` + `/.well-known/jwks.json`)

| Method | Path                          | Auth                  | Rate Limit | Summary                                                                                                     | Key Status Codes           |
| ------ | ----------------------------- | --------------------- | ---------- | ----------------------------------------------------------------------------------------------------------- | -------------------------- |
| `GET`  | `/.well-known/jwks.json`      | Public                | 120/min/IP | Public JWK set for Core API JWT verification                                                                | `200`                      |
| `POST` | `/auth/register`              | Public                | 10/min/IP  | Create user account (hashes password w/ `argon2id`/`bcrypt`), issues access JWT + `HttpOnly` refresh cookie | `201`, `400`, `409`, `429` |
| `POST` | `/auth/login`                 | Public                | 10/min/IP  | Email + password login; creates refresh token family                                                        | `200`, `401`, `429`        |
| `GET`  | `/auth/oauth/github`          | Public                | 10/min/IP  | Redirects to GitHub OAuth with signed/stored CSRF `state`                                                   | `302`                      |
| `GET`  | `/auth/oauth/github/callback` | Public                | 10/min/IP  | Exchanges code, links/creates user, sets refresh cookie, redirects to dashboard                             | `302`, `400`, `401`        |
| `POST` | `/auth/refresh`               | Refresh Cookie + CSRF | 30/min/IP  | Rotates refresh token; **reuse revokes entire family**                                                      | `200`, `401`, `403`        |
| `POST` | `/auth/logout`                | Refresh Cookie + CSRF | 30/min/IP  | Revokes refresh token family & clears cookie                                                                | `204`                      |
| `GET`  | `/auth/me`                    | Bearer JWT            | 60/min/IP  | Returns current user profile                                                                                | `200`, `401`               |
| `GET`  | `/auth/health`                | Public                | —          | Liveness check                                                                                              | `200`                      |

### 5.2 Core API (`/v1/*`)

| Method   | Path                                            | Auth / RBAC               | Rate Limit     | Summary                                                                 | Key Status Codes                                 |
| -------- | ----------------------------------------------- | ------------------------- | -------------- | ----------------------------------------------------------------------- | ------------------------------------------------ |
| `GET`    | `/health`                                       | Public                    | —              | Liveness probe (process up)                                             | `200`                                            |
| `GET`    | `/ready`                                        | Public                    | —              | Readiness probe (`DB SELECT 1` + `Redis PING`)                          | `200`, `503`                                     |
| `GET`    | `/metrics`                                      | Internal / Key            | —              | Prometheus-format metrics                                               | `200`, `401`                                     |
| `GET`    | `/docs`                                         | Public                    | —              | Swagger UI (OpenAPI 3.x)                                                | `200`                                            |
| `GET`    | `/v1/workspaces`                                | JWT                       | 120/min/IP     | List workspaces user belongs to                                         | `200`                                            |
| `POST`   | `/v1/workspaces`                                | JWT                       | 20/min/IP      | Create workspace (creator becomes `owner`)                              | `201`, `400`, `409`                              |
| `GET`    | `/v1/workspaces/:wsId/members`                  | JWT (`viewer+`)           | 120/min/IP     | List workspace members                                                  | `200`, `403`                                     |
| `POST`   | `/v1/workspaces/:wsId/members`                  | JWT (`owner`)             | 20/min/IP      | Add existing user by email with role                                    | `201`, `404`, `409`                              |
| `PATCH`  | `/v1/workspaces/:wsId/members/:userId`          | JWT (`owner`)             | 20/min/IP      | Update member role (blocks demoting last owner)                         | `200`, `400`, `403`                              |
| `DELETE` | `/v1/workspaces/:wsId/members/:userId`          | JWT (`owner`)             | 20/min/IP      | Remove member (blocks removing last owner)                              | `204`, `400`, `403`                              |
| `GET`    | `/v1/workspaces/:wsId/api-keys`                 | JWT (`viewer+`)           | 120/min/IP     | List API key metadata (prefix, last used; never hash/raw)               | `200`                                            |
| `POST`   | `/v1/workspaces/:wsId/api-keys`                 | JWT (`admin+`)            | 20/min/IP      | Create API key (**raw key returned once**)                              | `201`                                            |
| `DELETE` | `/v1/workspaces/:wsId/api-keys/:keyId`          | JWT (`admin+`)            | 20/min/IP      | Revoke API key                                                          | `204`, `404`                                     |
| `GET`    | `/v1/workspaces/:wsId/endpoints`                | JWT (`viewer+`)           | 120/min/IP     | Cursor-paginated endpoint list                                          | `200`                                            |
| `POST`   | `/v1/workspaces/:wsId/endpoints`                | JWT (`admin+`)            | 30/min/IP      | Create endpoint (validates URL + SSRF, returns signing secret **once**) | `201`, `400`, `422`                              |
| `GET`    | `/v1/workspaces/:wsId/endpoints/:epId`          | JWT (`viewer+`)           | 120/min/IP     | Get endpoint details (no plaintext secret)                              | `200`, `404`                                     |
| `PATCH`  | `/v1/workspaces/:wsId/endpoints/:epId`          | JWT (`admin+`)            | 30/min/IP      | Update URL/events/description/`isActive`                                | `200`, `400`, `404`, `422`                       |
| `DELETE` | `/v1/workspaces/:wsId/endpoints/:epId`          | JWT (`admin+`)            | 30/min/IP      | Delete endpoint                                                         | `204`, `404`                                     |
| `POST`   | `/v1/workspaces/:wsId/endpoints/:epId/test`     | JWT (`admin+`)            | 10/min/IP      | Enqueue synthetic test event to this endpoint                           | `202`, `404`                                     |
| `POST`   | `/v1/events`                                    | **API Key** (`X-API-Key`) | **60/min/key** | Ingest event (optional `Idempotency-Key`, max 64 KB)                    | `202`, `200` (dedup), `400`, `401`, `413`, `429` |
| `GET`    | `/v1/workspaces/:wsId/events`                   | JWT (`viewer+`)           | 120/min/IP     | Cursor-paginated events (`?cursor&limit&eventType`)                     | `200`                                            |
| `GET`    | `/v1/workspaces/:wsId/deliveries`               | JWT (`viewer+`)           | 120/min/IP     | Cursor-paginated deliveries (`?status&endpointId&cursor&limit`)         | `200`                                            |
| `GET`    | `/v1/workspaces/:wsId/deliveries/:delId`        | JWT (`viewer+`)           | 120/min/IP     | Delivery detail + event payload + ordered `attempts[]`                  | `200`, `404`                                     |
| `POST`   | `/v1/workspaces/:wsId/deliveries/:delId/replay` | JWT (`admin+`)            | 20/min/IP      | Create new `pending` delivery linked via `replayed_from_id`             | `202`, `400`, `404`                              |
| `GET`    | `/v1/workspaces/:wsId/metrics`                  | JWT (`viewer+`)           | 60/min/IP      | Workspace dashboard summary counts + success rate                       | `200`                                            |

### Sample Payloads

`POST /v1/events` request:

```json
{
  "type": "order.created",
  "data": { "orderId": "ord_42", "amountCents": 4900, "currency": "USD" }
}
```

`202 Accepted` response:

```json
{
  "eventId": "01941234-5678-7abc-def0-1234567890ab",
  "eventType": "order.created",
  "deduplicated": false,
  "deliveriesQueued": 2
}
```

Standard list pagination envelope:

```json
{
  "items": [ ... ],
  "nextCursor": "01941230-1111-7000-8000-abcdef012345",
  "hasMore": true
}
```

---

## 6. Monorepo Folder Structure

```text
ackwell/
├── apps/
│   ├── auth-service/                 # Separate Express 5 Auth Service
│   │   ├── src/
│   │   │   ├── config/               # env validation (Zod)
│   │   │   ├── modules/auth/
│   │   │   │   ├── auth.routes.ts
│   │   │   │   ├── auth.controller.ts
│   │   │   │   ├── auth.service.ts   # ★ owner writes core logic
│   │   │   │   ├── auth.repository.ts
│   │   │   │   ├── token.service.ts  # ★ RS256/Ed25519 + JWKS + rotation
│   │   │   │   └── github-oauth.client.ts
│   │   │   ├── app.ts                # Express setup + DI composition root
│   │   │   └── server.ts             # graceful shutdown
│   │   ├── tests/
│   │   └── package.json
│   ├── core-api/                     # Modular Monolith Core API (Express 5)
│   │   ├── src/
│   │   │   ├── config/
│   │   │   ├── middleware/           # requestId, errorHandler, authJwt, rbac, apiKeyAuth, rateLimiter, csrf
│   │   │   ├── modules/
│   │   │   │   ├── workspaces/       # routes → controller → service → repo
│   │   │   │   ├── api-keys/         # routes → controller → service → repo
│   │   │   │   ├── endpoints/        # routes → controller → service → repo + ssrf.guard.ts
│   │   │   │   ├── events/           # routes → controller → service → repo + event-matcher.ts
│   │   │   │   ├── deliveries/       # routes → controller → service → repo (inspector + replay)
│   │   │   │   └── metrics/          # dashboard summary + Prometheus /metrics
│   │   │   ├── app.ts                # composition root
│   │   │   └── server.ts             # graceful shutdown (+ optional RUN_WORKER=true)
│   │   ├── tests/
│   │   └── package.json
│   ├── worker/                       # Standalone Delivery Worker process
│   │   ├── src/
│   │   │   ├── delivery.worker.ts    # ★ poll loop + SKIP LOCKED claim + lease recovery
│   │   │   ├── backoff.ts            # ★ exponential backoff + jitter + status classifier
│   │   │   ├── outbound-http.ts      # ★ 5s timeout, no redirects, DNS check, 4 KB cap
│   │   │   └── index.ts              # graceful shutdown
│   │   ├── tests/
│   │   └── package.json
│   └── web/                          # React + Vite 8 Dashboard SPA
│       ├── src/
│       │   ├── api/                  # typed fetch client w/ silent refresh
│       │   ├── components/
│       │   ├── pages/                # Login, Workspaces, Endpoints, ApiKeys, Events, Deliveries/DLQ
│       │   └── main.tsx
│       └── package.json
├── packages/
│   └── shared/                       # Shared across backend services
│       ├── src/
│       │   ├── db/                   # Drizzle schema, pool, migrations
│       │   ├── redis/                # Redis client + atomic Lua rate limiter
│       │   ├── security/             # ★ crypto (AES-GCM, HMAC signer, SHA-256, SSRF validator)
│       │   ├── errors/               # AppError hierarchy + error envelope
│       │   ├── logger/               # structured JSON logger (pino)
│       │   └── ids/                  # UUIDv7 generator
│       └── package.json
├── infra/
│   ├── nginx/nginx.conf              # Reverse proxy + LB across 2× Core API instances
│   ├── docker/                       # Dockerfiles
│   └── docker-compose.yml            # postgres, redis, auth, api-1, api-2, worker, nginx
├── tests/
│   ├── e2e/                          # Full flow tests (auth → ingest → deliver → retry → DLQ → replay)
│   └── load/                         # k6 / autocannon load test scripts
├── docs/
│   ├── adr/                          # ADR-0001, ADR-0002, ADR-0003
│   ├── PRD.md
│   ├── SRS.md
│   ├── HLD.md
│   ├── LLD.md
│   └── PROGRESS.md
├── .github/workflows/ci.yml          # lint, typecheck, unit & integration tests
├── package.json                      # npm workspaces root
└── tsconfig.base.json
```

_(Files marked `★` indicate the crucial core modules you'll write yourself with guided specs and code review!)_
