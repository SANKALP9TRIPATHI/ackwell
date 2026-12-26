# Ackwell — High-Level Design (HLD)

- **Version:** 1.0 (Draft for Approval)
- **Date:** 2026-12-25
- **Related Documents:** [PRD.md](PRD.md) | [SRS.md](SRS.md) | [ADR-0001](adr/0001-mvp-scope-and-delivery-semantics.md) | [ADR-0002](adr/0002-tech-stack-and-architecture.md)

---

## 1. Architecture Summary

Ackwell follows a **Modular Monolith + Separate Auth Service** pattern inside a TypeScript monorepo (`apps/auth-service`, `apps/core-api`, `apps/worker` or embedded worker mode, `apps/web`, and `packages/shared`).

Every backend service enforces strict layering:
`routes → controllers → services → repositories` (with **constructor Dependency Injection** wired at a single composition root `app.ts` / `container.ts`).

### System Component Diagram

```mermaid
flowchart LR
    U["Dashboard (React + Vite SPA)"] --> NGX["Nginx Reverse Proxy / LB"]
    P["Producer Backend (API Key)"] --> NGX

    NGX -->|"/auth/*, /.well-known/jwks.json"| AUTH["Auth Service (Express 5)"]
    NGX -->|"/v1/*, /health, /ready"| API1["Core API #1 (Express 5, Stateless)"]
    NGX -->|"/v1/*, /health, /ready"| API2["Core API #2 (Express 5, Stateless)"]

    AUTH --> PG[("PostgreSQL (Neon / Docker)")]
    AUTH --> RD[("Redis (Upstash / Docker)")]
    API1 --> PG
    API2 --> PG
    API1 --> RD
    API2 --> RD

    API1 -. "cached JWKS fetch" .-> AUTH
    API2 -. "cached JWKS fetch" .-> AUTH

    WRK["Delivery Worker (Node.js)"] --> PG
    WRK -->|"HTTPS POST + HMAC-SHA256"| EXT["Consumer Webhook Endpoints"]
```

### Component Responsibilities

| Component           | Owns                                                                                                                                                                                                                                                                                               | Stateless?                                       |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| **Nginx**           | Reverse proxy, TLS termination (in self-hosted/prod proxy), round-robin LB across Core API instances, upstream health checks, request-size caps, security headers.                                                                                                                                 | Yes                                              |
| **Auth Service**    | User registration/login (`argon2id`/`bcrypt`), GitHub OAuth callback, RS256/Ed25519 JWT access token signing (15m TTL), rotating refresh tokens (7d TTL, family reuse detection), logout, `/.well-known/jwks.json`, IP rate limiting.                                                              | Yes                                              |
| **Core API**        | Workspaces, membership RBAC (`owner`/`admin`/`viewer`), hashed API keys, endpoint CRUD + SSRF validation, `POST /v1/events` ingestion + `Idempotency-Key`, Redis rate limiting (per IP & API key), delivery logs, single manual replay, test-event trigger, metrics, OpenAPI `/docs`.              | Yes                                              |
| **Delivery Worker** | Polls due rows from `deliveries` using `FOR UPDATE SKIP LOCKED`, claims lease, re-checks DNS (SSRF), decrypts endpoint signing secret, computes HMAC-SHA256 signature, executes outbound HTTP POST (5s timeout, no redirects), records attempt, schedules jittered retry or moves to `dead` (DLQ). | Yes (safe to run multiple workers concurrently!) |
| **Web Dashboard**   | Minimal, clean React SPA: login/OAuth, workspace switcher, API keys, endpoints + test event, metrics overview, paginated event/delivery inspector, DLQ replay.                                                                                                                                     | Static SPA                                       |
| **PostgreSQL**      | Single source of truth: users, OAuth links, refresh token families, workspaces, memberships, API keys (hashed), endpoints (encrypted secrets), events, deliveries (durable queue!), delivery attempts.                                                                                             | Stateful                                         |
| **Redis**           | Sliding-window rate limits (per IP & per API key) + short-TTL read caches (API key lookup, active endpoints per workspace). Never holds irreplaceable event data.                                                                                                                                  | Ephemeral / Cache                                |

---

## 2. Core Request & Data Flows

### 2.1 Auth, Token Rotation & JWKS Verification Flow

```mermaid
sequenceDiagram
    actor User
    participant Web as React SPA
    participant Auth as Auth Service
    participant DB as PostgreSQL
    participant API as Core API

    User->>Web: Login (email/pass or GitHub OAuth)
    Web->>Auth: POST /auth/login
    Auth->>DB: Verify user + insert hashed refresh token (family_id)
    Auth-->>Web: 200 OK (access JWT 15m + HttpOnly refresh cookie 7d)

    Web->>API: GET /v1/workspaces (Bearer access JWT)
    API->>API: Verify JWT signature locally using cached JWKS public key
    API->>DB: Query memberships for sub (user_id)
    API-->>Web: 200 OK (workspaces)

    Note over Web,Auth: Access token expires after 15m
    Web->>Auth: POST /auth/refresh (HttpOnly cookie)
    Auth->>DB: Transaction: lookup hashed token
    alt Token already revoked (REUSE DETECTED!)
        Auth->>DB: Revoke ENTIRE token family_id
        Auth-->>Web: 401 Unauthorized (force re-login)
    else Valid unused token
        Auth->>DB: Mark old token rotated, insert new token (same family_id)
        Auth-->>Web: 200 OK (new access JWT + new refresh cookie)
    end
```

### 2.2 Event Ingestion, Async Delivery, Retry & DLQ Flow

```mermaid
sequenceDiagram
    participant Prod as Producer App
    participant API as Core API
    participant RD as Redis
    participant DB as PostgreSQL
    participant Wrk as Delivery Worker
    participant Cons as Consumer Endpoint

    Prod->>API: POST /v1/events (X-API-Key, optional Idempotency-Key)
    API->>RD: Check per-key rate limit (atomic Lua script)
    alt Limit exceeded
        API-->>Prod: 429 Too Many Requests + Retry-After
    else Allowed
        API->>DB: BEGIN TX: dedup check → insert event → match active endpoints → insert pending deliveries
        DB-->>API: COMMIT
        API-->>Prod: 202 Accepted (event_id, delivery_count)
    end

    loop Every poll interval (idle-friendly)
        Wrk->>DB: Claim batch (FOR UPDATE SKIP LOCKED, set status='processing', locked_until=+30s)
        Wrk->>Wrk: Resolve DNS & block private/link-local IPs (SSRF guard)
        Wrk->>Wrk: Decrypt secret & sign HMAC-SHA256(t.rawBody)
        Wrk->>Cons: POST payload (5s timeout, redirect='manual')
        alt 2xx response
            Wrk->>DB: Insert delivery_attempt + mark delivery 'delivered'
        else Non-retryable 4xx (not 408/429)
            Wrk->>DB: Insert delivery_attempt + mark delivery 'dead' (DLQ)
        else 408 / 429 / 5xx / timeout / network error
            Wrk->>DB: Insert delivery_attempt
            alt attempts < max_attempts (5 retries)
                Wrk->>DB: Set status='pending', next_attempt_at=now+backoff+jitter
            else attempts exhausted
                Wrk->>DB: Mark delivery 'dead' (DLQ)
            end
        end
    end
```

---

## 3. Key Cross-Cutting Design Choices

1. **Zero Dual-Write Bug:** Because `events` and `deliveries` commit in **one PostgreSQL transaction**, it is impossible to accept an event (`202`) and lose its delivery job.
2. **Idempotency & Concurrency:**
   - Ingestion deduplicates using a unique partial index on `(workspace_id, idempotency_key)`. Concurrent duplicate POSTs catch unique violation (`23505`) and return the existing event record.
   - Workers claim jobs with `FOR UPDATE SKIP LOCKED` + a 30s `locked_until` lease. Crashed workers never permanently lock rows; a subsequent poll reclaims expired leases (`status = 'processing' AND locked_until < NOW()`).
3. **Redis Command Budget Protection (Upstash 500K/mo):**
   - Rate limiting uses **1 atomic Redis Lua script** per request (not 3–4 separate calls).
   - Optional short-TTL cache (30–60s) only for hot lookups (API key hash → `workspace_id`, active endpoint subscriptions). Explicit `DEL` on write.
   - If Redis is temporarily unreachable: **fail open** for non-auth caching, and decide explicit fail-closed/fallback behavior for auth rate limiting (fail closed with `503` on sensitive auth writes, or bounded in-memory emergency limiter for demo resilience — documented clearly in LLD).
4. **Stateless Multi-Instance Readiness:**
   - Zero session state in Node.js memory.
   - `/health` returns `200` if process is alive; `/ready` verifies Postgres `SELECT 1` and Redis `PING`.
   - Nginx uses `max_fails` / `fail_timeout` and health-aware routing so killing one Core API container keeps traffic flowing with zero manual intervention.
5. **Security & SSRF Defense in Depth:**
   - Validate URL scheme + resolved DNS at **endpoint creation** AND again at **delivery execution** (prevents DNS rebinding).
   - Disable automatic HTTP redirects (`redirect: 'manual'`); any `3xx` is treated as non-retryable or explicit failure rather than chased.
   - Endpoint signing secrets are encrypted at rest with **AES-256-GCM** using a versioned master key env var (`SIGNING_KEY_ENCRYPTION_SECRET`).
   - Cookie-authenticated state-changing dashboard routes enforce **CSRF protection** (custom header / Origin validation + `SameSite=Lax` cookie).
6. **Graceful Shutdown & Backpressure:**
   - Worker bounds concurrency (e.g., `WORKER_CONCURRENCY=5`) so a slow receiver never creates unbounded sockets/memory on 512 MB RAM containers.
   - `SIGTERM` stops claiming new jobs, finishes in-flight requests/deliveries (≤ 10s), then drains DB/Redis pools.

---

## 4. Environments: Local Docker vs. Free-Tier Cloud

| Aspect           | Local Docker Compose (Dev, CI, Load Tests)                                                  | Free-Tier Cloud (Public Demo)                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **Ingress / LB** | Nginx routing `/auth/*` → Auth Service and round-robin `/v1/*` → **2× Core API** containers | Provider HTTPS proxy (Cloudflare Pages/Vercel → Render services)                                         |
| **Worker**       | Dedicated `worker` container (`WORKER_CONCURRENCY=5`)                                       | Standalone Render service OR embedded via `RUN_WORKER=true` flag inside Core API to fit free-tier limits |
| **PostgreSQL**   | `postgres:17-alpine` container                                                              | Neon Free Tier (1 GB, 100 CU-hrs/mo)                                                                     |
| **Redis**        | `redis:7-alpine` container                                                                  | Upstash Free Tier (250 MB, 500K cmds/mo)                                                                 |
| **Load Testing** | Run `k6` / `autocannon` **here** for honest, repeatable benchmarks                          | Never hammer free-tier cloud quotas with synthetic load                                                  |

---

## 5. Risk Register & Mitigations

| Risk                                            | Impact                                    | Mitigation                                                                                                                                                                                   |
| ----------------------------------------------- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Upstash 500K cmd/mo exhausted**               | Rate limiter/cache stops working          | Atomic Lua script (1 cmd/req), Postgres queue (0 idle Redis cmds), load tests run locally.                                                                                                   |
| **Neon 100 CU-hr/mo drained by worker polling** | DB suspends until next month              | Adaptive/configurable worker poll interval (e.g., `500ms` local, `5s–15s` or wake-on-ingest in cloud free tier). Also note Render free spins down after 15m idle, which lets Neon sleep too! |
| **SSRF / DNS rebinding attack**                 | Attacker probes internal network/metadata | Pre-save + pre-flight DNS IP validation, private/loopback/link-local blocklist, no redirect following.                                                                                       |
| **Refresh token theft**                         | Account hijacking                         | `HttpOnly` + `Secure` + `SameSite=Lax` cookie, hashed storage, rotation on every use, full family revocation on reuse.                                                                       |
| **Slow/malicious receiver stalls worker**       | Queue backlog, OOM on 512 MB RAM          | 5s hard timeout, bounded concurrency, 4 KB response body truncation (stop reading stream early).                                                                                             |
| **28-hour timeline overrun**                    | Unfinished project                        | Vertical slices built auth-first, minimal clean UI, core boilerplate generated by mentor while owner writes high-value domain logic.                                                         |
