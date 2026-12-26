# ADR-0001: MVP Scope, Tenancy, and Delivery Semantics

- **Status:** Accepted
- **Date:** 2026-12-25
- **Context:** Ackwell is a full-stack, production-grade webhook delivery service built on a 28-hour budget (2 hrs/day × 2 weeks) using free tiers only. The goal is to learn system design and ship organized, tested, deployed production code rather than an unfinished enterprise platform.

## Decisions

1. **Lightweight Multi-Tenancy (Option B)**
   - Users belong to one or more **Workspaces**. All endpoints, API keys, events, and deliveries are scoped by `workspace_id`.
   - Roles: `owner`, `admin`, `viewer` (enforced via RBAC middleware).
   - Machine-to-machine ingestion uses workspace-scoped API keys; human dashboard access uses the separate auth service (email/password + GitHub OAuth, JWT access tokens + rotating refresh tokens).

2. **Industry-Standard MVP Scope (Option B)**
   - **In scope:** Workspace & API key management, endpoint CRUD with event-type subscriptions (exact + simple wildcard like `payment.*`), `POST /events` ingestion, HMAC-SHA256 signed payloads with timestamp, exponential backoff retries + jitter, DLQ, delivery attempt log inspector, single manual replay, and "Send Test Event" action.
   - **Deferred to v2:** Bulk DLQ replay, zero-downtime secret rotation grace windows, strict per-entity FIFO ordering, email/Slack failure alerts, billing/quotas, SSO/SAML.

3. **Delivery Semantics (Option B)**
   - **At-least-once** delivery with best-effort ordering. Receivers deduplicate using `X-Ackwell-Delivery-Id`.
   - Optional `Idempotency-Key` header on `POST /events` with a 24-hour deduplication window per workspace.
   - **Retry policy:** Up to **5 retry attempts** after the initial attempt (configurable via env for demos/tests), exponential backoff with jitter (default schedule: ~10s, 30s, 2m, 10m, 30m), then moved to **DLQ** (`dead`).
   - **Timeout & classification:** 5s HTTP request timeout per attempt. `2xx` = delivered. Retry on `408`, `429`, `5xx`, timeouts, and network errors. Fail fast to `dead` on non-retryable `4xx` responses (e.g., `400`, `401`, `403`, `404`, `410`).

4. **OAuth Provider**
   - GitHub OAuth alongside email/password login in the separate auth service.

5. **SSRF Protection**
   - Destination URLs must reject loopback, private, and link-local IP ranges (including DNS resolution checks) to prevent Server-Side Request Forgery.
   - Production requires `https://`. An explicit dev/test-only environment flag allows targeting local test receivers during development.

## Consequences

- **Positive:** Achievable in ~28 hours while covering the highest-signal webhook engineering concepts (multi-tenant isolation, RBAC, idempotency, HMAC signing, jittered retries, DLQ, SSRF defense).
- **Negative / Trade-offs:** No strict ordering guarantees (out-of-order deliveries possible); single-secret rotation requires brief coordination on the receiver side until v2 adds dual-secret grace windows; no bulk replay in v1.
