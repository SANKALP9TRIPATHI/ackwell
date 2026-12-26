# Ackwell — Software Requirements Specification (SRS)

- **Version:** 1.0 (Draft for Approval)
- **Date:** 2026-12-25
- **Related Documents:** [PRD.md](PRD.md) | [ADR-0001](adr/0001-mvp-scope-and-delivery-semantics.md)

> **Important engineering note:** Targets below distinguish between **local Docker benchmarks** (controlled, reproducible, no sleep/cold starts — where we run load tests) and **free-tier cloud reality** (shared CPU, cold starts, hard monthly caps). Resume bullets will **only** cite numbers we actually measure.

---

## 1. Non-Functional Requirements (NFRs)

### 1.1 Performance & Latency

| ID            | Requirement                                                    | Target (Local Docker / Warm)                                          | Free-Tier Cloud Note                     | How We Verify                             |
| ------------- | -------------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------- | ----------------------------------------- |
| `NFR-PERF-01` | Event ingestion latency (`POST /v1/events` → `202 Accepted`)   | p95 ≤ **150 ms**, p99 ≤ **300 ms**                                    | Higher during Neon/Render cold starts    | Load test (`k6` or `autocannon`)          |
| `NFR-PERF-02` | Ingestion throughput (stateless API behind Nginx, 2 instances) | ≥ **100 req/s** sustained for 30s with <1% error rate                 | Bound by free-tier CPU & DB egress       | Load test across 2 instances              |
| `NFR-PERF-03` | Dashboard read API latency (`GET /v1/deliveries`, paginated)   | p95 ≤ **200 ms** with indexed queries (default page size 20, max 100) | Cold-start excluded                      | Integration benchmark + `EXPLAIN ANALYZE` |
| `NFR-PERF-04` | Outbound delivery dispatch lag (ingest → first HTTP attempt)   | p95 ≤ **2 s** under normal load                                       | Bound by worker polling/wake interval    | Timestamp delta in `delivery_attempts`    |
| `NFR-PERF-05` | Outbound HTTP request timeout per attempt                      | Hard **5,000 ms** timeout (connect + response)                        | Prevents slow receivers stalling workers | Automated test vs. slow stub server       |

### 1.2 Reliability, Durability & Recovery

| ID           | Requirement                   | Target                                                                                                                                | How We Verify                                    |
| ------------ | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `NFR-REL-01` | Durability of accepted events | **0 lost events** once `202 Accepted` is returned (persisted in Postgres transaction before response)                                 | Integration test + kill-worker test              |
| `NFR-REL-02` | Delivery guarantee            | **At-least-once**; duplicate suppression for producers via optional `Idempotency-Key` (24h TTL per workspace)                         | Concurrent duplicate `POST /events` test         |
| `NFR-REL-03` | Retry policy                  | 5 retries after initial attempt with exponential backoff + jitter (defaults: 10s, 30s, 2m, 10m, 30m; env-configurable)                | Unit + integration test with fast schedule       |
| `NFR-REL-04` | Fail-fast classification      | Retry only on `408`, `429`, `5xx`, timeout, network error. Non-retryable `4xx` → immediate `dead` (DLQ)                               | Unit + integration test matrix                   |
| `NFR-REL-05` | Worker crash recovery         | Locked/in-flight jobs carry a lease timeout (e.g., 30s); if a worker crashes, another worker reclaims the job without permanent stall | Simulate stuck `processing` row & verify reclaim |
| `NFR-REL-06` | Graceful shutdown             | On `SIGTERM`/`SIGINT`, stop accepting new HTTP requests/jobs, finish in-flight deliveries (up to 10s), close DB/Redis pools cleanly   | Container stop test                              |
| `NFR-REL-07` | Multi-instance health checks  | Nginx routes only to healthy API instances via `/health` (liveness) and `/ready` (DB + Redis check)                                   | Stop 1 of 2 containers during traffic            |

### 1.3 Security (Mapped to OWASP Top 10)

| ID           | Category                     | Measurable Requirement                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------ | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NFR-SEC-01` | Broken Access Control (A01)  | Every workspace query filters explicitly by `workspace_id` derived from verified membership/API key (never trusting client-supplied IDs blindly). RBAC enforced by middleware (`owner`, `admin`, `viewer`).                                                                                                                                                                                                   |
| `NFR-SEC-02` | Cryptographic Failures (A02) | Passwords hashed with `argon2id` or `bcrypt` (cost ≥ 10). API keys stored as SHA-256 hash + non-secret prefix (raw key shown once). Endpoint signing secrets encrypted at rest (AES-256-GCM using env master key) because Ackwell needs the secret to sign outbound payloads.                                                                                                                                 |
| `NFR-SEC-03` | Token & Session Security     | JWT access tokens: **15 min** TTL, signed with strong secret/asymmetric key. Refresh tokens: **7 day** TTL, stored hashed in DB, **rotated on every use**, with **reuse detection** (reusing an old rotated token revokes the entire token family). Delivered via `HttpOnly`, `Secure` (prod), `SameSite=Lax` cookie for dashboard; CSRF protection applied to cookie-authenticated state-changing endpoints. |
| `NFR-SEC-04` | Injection (A03)              | 100% parameterized SQL queries (no string interpolation). Strict runtime schema validation on all inputs (body, params, query, headers). Max JSON payload **64 KB**; max stored response body snippet **4 KB**.                                                                                                                                                                                               |
| `NFR-SEC-05` | SSRF (A10)                   | Destination URL validator rejects non-`https://` (in prod), embedded credentials, loopback, private (`10/8`, `172.16/12`, `192.168/16`), link-local (`169.254/16`), and IPv6 local ranges. DNS is resolved and checked **both** on endpoint create/update **and** immediately before connecting at delivery time. HTTP redirects (`3xx`) are **not** automatically followed.                                  |
| `NFR-SEC-06` | Webhook Authenticity         | Every delivery includes `X-Ackwell-Timestamp` (unix seconds) and `X-Ackwell-Signature: t=<ts>,v1=<hmac_sha256_hex>` computed over `<ts>.<rawBody>`, allowing consumers to reject stale replays (e.g., > 5 min).                                                                                                                                                                                               |
| `NFR-SEC-07` | Rate Limiting                | Redis-backed rate limiting enforced **per IP** (e.g., auth endpoints: 10 req/min/IP; general API: 120 req/min/IP) and **per API key** (e.g., ingestion: 60 req/min/key, configurable per env), returning `429` with `Retry-After` and `X-RateLimit-*` headers.                                                                                                                                                |
| `NFR-SEC-08` | Security Headers & CORS      | Strict security headers (`Helmet` equivalent: HSTS in prod, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, CSP for API/docs). CORS allowlist driven by env variable (never `*` with credentials).                                                                                                                                                                                                      |
| `NFR-SEC-09` | Secrets & Logging Hygiene    | Zero secrets committed to git. Logs never print raw passwords, refresh tokens, JWTs, API keys, or endpoint signing secrets.                                                                                                                                                                                                                                                                                   |

### 1.4 Data, Caching & Scalability

| ID            | Requirement               | Target                                                                                                                                                                                                                               |
| ------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `NFR-DATA-01` | Pagination                | All list endpoints use **cursor-based** (or strictly indexed limit/offset with bounded `limit ≤ 100`) pagination; no unbounded `SELECT *`.                                                                                           |
| `NFR-DATA-02` | Indexing                  | Composite indexes covering hot paths: `(workspace_id, created_at DESC)`, `(status, next_attempt_at)` partial index for due deliveries, unique `(workspace_id, idempotency_key)` where not null.                                      |
| `NFR-DATA-03` | Caching                   | Cache read-heavy, rarely changing lookups (e.g., API key hash → workspace context, active endpoint list per workspace) with short TTL (30–60s) and explicit invalidation on write. Respect Upstash's **500K commands/month** budget. |
| `NFR-DATA-04` | Payload & Response Bounds | Event payload ≤ **64 KB**; stored response body ≤ **4 KB**; stored response headers filtered/capped (≤ **2 KB**) to protect free-tier DB storage.                                                                                    |

### 1.5 Observability, Maintainability & Testing

| ID            | Requirement             | Target                                                                                                                                                                                                                                                                                          |
| ------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NFR-OBS-01`  | Structured Logging      | JSON logs with `timestamp`, `level`, `service`, `requestId` (correlation ID), `workspaceId` (when authenticated), `route`, `statusCode`, `latencyMs`.                                                                                                                                           |
| `NFR-OBS-02`  | Metrics                 | Prometheus-format `/metrics` (or internal metrics endpoint protected from public abuse) tracking HTTP request count/duration, deliveries succeeded/failed/dead, retry count, queue depth.                                                                                                       |
| `NFR-OBS-03`  | API Documentation       | OpenAPI 3.x spec served at `/docs` (Swagger UI), covering auth, workspaces, API keys, endpoints, events, deliveries, replay.                                                                                                                                                                    |
| `NFR-TEST-01` | Test Coverage           | Unit tests for core domain logic (HMAC signing/verify, backoff+jitter, SSRF validator, wildcard matcher, token rotation/reuse). Integration tests for auth, RBAC tenant isolation, ingestion idempotency, retry/DLQ lifecycle. Minimum **1 E2E happy+failure flow** and **1 load test script**. |
| `NFR-ARCH-01` | Layering & Code Quality | Strict `routes → controllers → services → repositories` layering, TypeScript strict mode, ESLint + Prettier enforced in CI, zero `any` in core domain paths.                                                                                                                                    |

---

## 2. Verified Free-Tier Constraints (Checked 2026-12-25)

| Component            | Provider Option             | Free-Tier Limits                                                                                                                      | Architecture Impact                                                                                                                                                                                                                                          |
| -------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **PostgreSQL**       | **Neon**                    | **1 GB** storage, **100 CU-hours/mo** (auto-scale to 2 CU, sleeps after 5 min idle), **5 GB** egress/mo, hard cap (no surprise bill). | Best fit — doesn't expire in 30 days. Requires cold-start-friendly connection pool + bounded row sizes.                                                                                                                                                      |
| **PostgreSQL (alt)** | **Supabase**                | **500 MB** storage, 0.5 GB RAM shared CPU, pauses after **7 days** inactivity, **5 GB** egress, no auto backups.                      | Viable backup option; watch 7-day pause.                                                                                                                                                                                                                     |
| **PostgreSQL (alt)** | **Render Postgres**         | **1 GB** storage, **expires after 30 days**.                                                                                          | Avoid for a lasting portfolio demo.                                                                                                                                                                                                                          |
| **Redis**            | **Upstash**                 | **250 MB** storage, **500,000 commands/mo**, **10 GB** bandwidth, 10K cmd/s, no card required.                                        | **Critical constraint:** Do NOT run an aggressive Redis-polling queue (e.g., idle polling every second burns ~2.6M cmds/mo!). Use Redis for **rate limiting + light caching**; use Postgres (`SELECT ... FOR UPDATE SKIP LOCKED`) for the durable job queue! |
| **Backend Hosting**  | **Render Free Web Service** | **512 MB** RAM, shared CPU, **750 hrs/mo** workspace total, spins down after **15 min idle** (~1 min cold start), ephemeral disk.     | Great for demo deployment; Nginx multi-instance load balancing runs reproducibly in Docker Compose (since Render free gives 1 sleeping instance per service).                                                                                                |

> _Note:_ Free-tier policies change without notice — we will double-check limits again right before Phase 9 (Deployment).

---

## 3. Back-of-the-Envelope Capacity Estimate (Portfolio Demo)

Assume average stored row footprint:

- Event row (avg ~2 KB payload) ≈ **2.5 KB**
- Delivery + 1–2 attempt rows (truncated 4 KB max response) ≈ **2 KB**
- Total per event (fan-out to 1 endpoint) ≈ **4.5 KB**

On **Neon 1 GB** free tier (reserving ~50% for indexes, WAL, bloat, system tables → ~500 MB usable):

- `500 MB / 4.5 KB` ≈ **~110,000 events** before cleanup/retention policy is needed.
- Adding a simple retention note/job (e.g., keep detailed attempt bodies for 30 days) keeps storage bounded indefinitely.

On **Upstash 500K commands/month**:

- If each API call runs 2–3 Redis commands (e.g., Lua sliding-window rate limiter + occasional cache hit): **~160K–250K API requests/month** — plenty for a portfolio demo & load tests (and we run heavy load tests against **local Docker Redis** so we never exhaust the cloud free tier!).

---

## 4. Assumptions & Dependencies

- Local development and CI run Postgres + Redis in Docker Compose so tests never touch cloud free-tier quotas.
- Real load tests (`k6` / `autocannon`) target the local Nginx + 2 API instances + Postgres + Redis Docker stack for honest, reproducible numbers.
- No credit card required anywhere in our free-tier deployment plan.
