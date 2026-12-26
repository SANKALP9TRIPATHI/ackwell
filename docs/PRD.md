# Ackwell — Product Requirements Document (PRD)

- **Version:** 1.0 (Draft for Approval)
- **Date:** 2026-12-25
- **Related ADR:** [ADR-0001](adr/0001-mvp-scope-and-delivery-semantics.md)

## 1. Problem Statement & Vision

When backend applications emit events (like `order.created` or `payment.failed`), sending HTTP webhooks directly inside a request handler is fragile: slow or down receivers tie up threads, failed requests vanish silently, receivers cannot verify authenticity, and traffic spikes overwhelm clients.

**Ackwell** is a reliable, multi-tenant webhook delivery platform that decouples event ingestion from outbound delivery. Producers send events once over a fast HTTP API; Ackwell persists them, signs every payload with HMAC-SHA256, delivers asynchronously with jittered exponential backoff, parks exhausted deliveries in a Dead-Letter Queue (DLQ), and gives teams a dashboard to inspect and replay failures.

## 2. Target Users & Roles

| Actor                 | Description                                                                                               | Primary Auth                                              |
| --------------------- | --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| **Owner**             | Creates a workspace, manages members/roles, API keys, endpoints, and can delete workspace resources.      | Auth Service JWT + RBAC (`owner`)                         |
| **Admin**             | Manages webhook endpoints, API keys, sends test events, inspects logs, and replays failed/DLQ deliveries. | Auth Service JWT + RBAC (`admin`)                         |
| **Viewer**            | Read-only access to workspace endpoints, events, delivery attempts, and metrics.                          | Auth Service JWT + RBAC (`viewer`)                        |
| **Producer Service**  | A customer's backend system publishing events to Ackwell.                                                 | Workspace API Key (`X-API-Key` / `Authorization: Bearer`) |
| **Consumer Endpoint** | An external HTTPS server receiving signed webhook POST requests from Ackwell.                             | Verifies `X-Ackwell-Signature` HMAC header                |

## 3. Core User Journeys

1. **Onboarding & Setup:** A developer signs up via email/password or GitHub OAuth → creates (or gets) a Workspace → generates an API key (shown once, stored hashed) → registers a webhook endpoint URL subscribed to specific event types (e.g., `order.*`).
2. **Happy-Path Delivery:** A Producer sends `POST /events` with an optional `Idempotency-Key` → Ackwell validates, stores the event, fans out delivery jobs to matching active endpoints, and responds `202 Accepted` immediately → a background worker signs and POSTs the payload → Consumer returns `200 OK` → dashboard shows status `delivered` with latency.
3. **Failure, Retry & DLQ:** Consumer returns `503 Service Unavailable` or times out after 5s → Ackwell records the failed attempt and schedules the next retry using exponential backoff + jitter → if all 5 retries fail (or Consumer returns a non-retryable `4xx` like `404`), the delivery moves to `dead` (DLQ).
4. **Debug & Replay:** An Admin opens the dashboard → filters deliveries by `dead` → inspects request headers, response status, latency, and truncated response body → fixes their receiver → clicks **Replay** → Ackwell creates a fresh delivery attempt and succeeds.
5. **Quick Verification:** An Admin clicks **Send Test Event** on an endpoint to verify URL reachability and HMAC signature verification without needing their backend app running.

## 4. Functional Requirements (MVP)

### 4.1 Authentication & Access Control (`AUTH`)

- `FR-AUTH-01`: Users can register and log in with email + password (hashed securely with strong adaptive hashing).
- `FR-AUTH-02`: Users can sign in using GitHub OAuth.
- `FR-AUTH-03`: Separate auth service issues short-lived JWT access tokens and rotating refresh tokens (with reuse detection / revocation).
- `FR-AUTH-04`: Users can log out, invalidating the active refresh token session.
- `FR-AUTH-05`: All workspace routes enforce RBAC (`owner`, `admin`, `viewer`) and tenant isolation (`workspace_id`).

### 4.2 Workspaces & API Keys (`WS`)

- `FR-WS-01`: Authenticated users can create and list workspaces they belong to (auto-assigning creator as `owner`).
- `FR-WS-02`: `owner` can invite/add existing users to a workspace with a role (`admin` or `viewer`) and update/remove members (preventing removing the last `owner`).
- `FR-WS-03`: `owner` and `admin` can create and revoke workspace API keys. Raw key is displayed **once** at creation; only a cryptographic hash + non-secret prefix are stored.

### 4.3 Webhook Endpoints (`EP`)

- `FR-EP-01`: `owner` and `admin` can create, list (paginated), view, update, enable/disable, and delete webhook endpoints.
- `FR-EP-02`: Each endpoint stores a destination URL, description, active status, subscribed event patterns (exact like `order.created`, single-segment wildcard like `order.*`, or `*`), and an encrypted/managed signing secret.
- `FR-EP-03`: Endpoint URL validation rejects invalid schemes (`https://` required in production) and blocks private, loopback, and link-local IP addresses (SSRF protection; dev allowlist flag for local testing).
- `FR-EP-04`: `owner` and `admin` can trigger a **Send Test Event** to a specific endpoint and inspect the resulting delivery attempt.

### 4.4 Event Ingestion (`ING`)

- `FR-ING-01`: Producers submit events via `POST /v1/events` authenticated by a valid, non-revoked workspace API key.
- `FR-ING-02`: Requests validate event type format, JSON payload structure, and maximum payload size (e.g., 64 KB).
- `FR-ING-03`: If `Idempotency-Key` header is supplied and already seen for that workspace within 24 hours, Ackwell returns the original event reference without creating duplicate deliveries.
- `FR-ING-04`: Ingestion persists the event, resolves matching active endpoints, enqueues delivery jobs, and returns `202 Accepted` immediately (never blocks on outbound HTTP calls).
- `FR-ING-05`: Rate limiting applies per IP and per client/API key (or user), returning `429 Too Many Requests` with `Retry-After` / rate-limit headers when exceeded.

### 4.5 Delivery Engine, Retries & DLQ (`DEL`)

- `FR-DEL-01`: Outbound deliveries are executed asynchronously by background workers with a 5-second timeout per attempt.
- `FR-DEL-02`: Every outbound request includes standard headers: `X-Ackwell-Event-Id`, `X-Ackwell-Delivery-Id`, `X-Ackwell-Timestamp`, and `X-Ackwell-Signature` (HMAC-SHA256 of `timestamp.rawBody`).
- `FR-DEL-03`: Only `2xx` responses mark a delivery as `delivered`. Redirects are not blindly followed to avoid SSRF bypasses.
- `FR-DEL-04`: Retryable failures (`408`, `429`, `5xx`, timeouts, network errors) retry up to 5 times with exponential backoff + jitter before transitioning to `dead` (DLQ). Non-retryable `4xx` responses transition immediately to `dead`.
- `FR-DEL-05`: Every attempt records attempt number, timestamp, HTTP status (if received), latency (ms), error summary, and truncated response body (e.g., max 4 KB).
- `FR-DEL-06`: Outbound connections re-check resolved IPs at request time (mitigating DNS-rebinding SSRF).
- `FR-DEL-07`: `owner` and `admin` can manually replay a single `dead` or failed delivery from the API/dashboard.

### 4.6 Observability & Dashboard (`OBS`)

- `FR-OBS-01`: Dashboard shows workspace summary metrics: total events ingested, delivery success rate, pending/retrying count, and DLQ count.
- `FR-OBS-02`: Paginated, filterable views for Events, Deliveries (by status, endpoint, event type), and Dead-Letter Queue.
- `FR-OBS-03`: Delivery detail drawer/page displays payload JSON, attempt history timeline, status codes, latency, and truncated response snippets, plus Replay button (for `owner`/`admin`).
- `FR-OBS-04`: Structured JSON logs, Prometheus-compatible metrics endpoint (or health/metrics summary), `/health` + `/ready` endpoints, and OpenAPI (Swagger) docs.

## 5. Out of Scope (v2 Roadmap)

To protect our 2-week (28-hour) timeline, the following are intentionally **deferred**:

- Bulk DLQ replay / scheduled auto-replay
- Zero-downtime dual-secret rotation grace windows
- Strict per-entity FIFO ordering guarantees
- Email / Slack / PagerDuty failure notifications
- Usage-based billing, custom pricing tiers, and SSO/SAML
- Webhook payload transformations / custom scripting

## 6. High-Level 2-Week Plan (~28 Hours)

| Days     | Hours | Milestone                                                                                               |
| -------- | ----- | ------------------------------------------------------------------------------------------------------- |
| Day 1    | 2h    | Phases 1–4: Requirements, PRD, SRS, HLD + stack ADRs                                                    |
| Day 2    | 2h    | Phase 5: LLD, ER diagram, API contracts, folder structure                                               |
| Day 3    | 2h    | Phase 6: Monorepo setup, Docker Compose, CI pipeline                                                    |
| Days 4–5 | 4h    | Slice 1: Auth service (email/password, JWT + refresh rotation, GitHub OAuth, RBAC middleware)           |
| Day 6    | 2h    | Slice 2: Workspaces, membership RBAC, hashed API keys                                                   |
| Day 7    | 2h    | Slice 3: Endpoints CRUD, SSRF validator, signing secret management                                      |
| Days 8–9 | 4h    | Slice 4: Event ingestion, idempotency, rate limiter, async delivery worker, HMAC signing, retries + DLQ |
| Day 10   | 2h    | Slice 5: Observability endpoints, replay & test-event APIs, dashboard integration                       |
| Day 11   | 2h    | Slice 6: Complete dashboard UX (metrics, logs, DLQ inspector, replay)                                   |
| Day 12   | 2h    | Phase 8: Security hardening pass, integration/E2E & k6/autocannon load tests                            |
| Day 13   | 2h    | Phase 9: Nginx multi-instance deployment, free-tier hosting, monitoring & backup plan                   |
| Day 14   | 2h    | Phase 10: Polish README, measured resume bullets, mock interview                                        |

> _Note:_ This timeline is ambitious because you are writing all core logic yourself. UI styling will stay clean and minimal so we prioritize backend correctness, tests, security, and deployment.

## 7. Open Questions for Phase 3 (SRS)

1. Exact quantitative targets for ingestion p95 latency, throughput (req/s) on free-tier/local benchmarks, and max payload/response sizes.
2. Exact free-tier limits for hosting, Postgres, and Redis (to be checked before finalizing stack ADRs).
3. Exact rate-limit tiers (per IP on auth/public routes vs. per API key on ingestion).
