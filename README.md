# Ackwell

A production-grade, multi-tenant **webhook delivery platform** built with TypeScript, Express 5, PostgreSQL, Redis, Nginx, Docker, and a React + Vite dashboard (**"The Delivery Ledger"**).

Producers ingest events once over a fast HTTP API (`202 Accepted`); Ackwell persists them atomically, signs every outbound payload with HMAC-SHA256, delivers asynchronously via a `FOR UPDATE SKIP LOCKED` worker with jittered exponential backoff, parks exhausted or non-retryable failures in a Dead-Letter Queue (DLQ), and provides a lightweight ledger UI with the **Knock Trail** attempt timeline.

---

## Architecture

```mermaid
flowchart LR
    U["Web Dashboard (React + Vite SPA)"] --> NGX["Nginx Reverse Proxy / LB"]
    P["Producer Backend (X-API-Key)"] --> NGX

    NGX -->|"/auth/*, /.well-known/jwks.json"| AUTH["Auth Service (Express 5)"]
    NGX -->|"/v1/*, /health, /ready"| API1["Core API #1 (Stateless)"]
    NGX -->|"/v1/*, /health, /ready"| API2["Core API #2 (Stateless)"]

    AUTH --> PG[("PostgreSQL 17")]
    API1 --> PG
    API2 --> PG
    API1 --> RD[("Redis 7")]
    API2 --> RD

    API1 -. "cached JWKS" .-> AUTH
    API2 -. "cached JWKS" .-> AUTH

    WRK["Delivery Worker"] --> PG
    WRK -->|"POST + HMAC-SHA256"| EXT["Consumer Endpoints"]
```

- **Auth Service (`apps/auth-service`):** `scrypt` password hashing, GitHub OAuth 2.0, **Ed25519 asymmetric JWTs** (`15m`), public-only `/.well-known/jwks.json`, **rotating `HttpOnly` refresh cookies** (`7d`) with family-wide reuse detection, CSRF `Origin` checks.
- **Core API (`apps/core-api`):** Modular monolith (`routes → controllers → services → repositories`, Constructor DI), workspace RBAC (`owner` / `admin` / `viewer`), hashed API keys, SSRF-validated endpoints, atomic event ingestion + `Idempotency-Key`, Redis Lua rate limiting, cursor pagination, immutable DLQ replay, OpenAPI `/docs.json`, Prometheus `/metrics`.
- **Delivery Worker (`apps/worker`):** PostgreSQL durable queue using `SELECT ... FOR UPDATE SKIP LOCKED` + 30s lease reclaim, pre-flight DNS SSRF protection, `redirect: 'manual'`, hard 5s timeout, stream-capped 4 KB response snippet, AES-256-GCM secret decryption, HMAC-SHA256 signing, exponential backoff + ±20% jitter.
- **Dashboard (`apps/web` — "The Delivery Ledger"):** Self-hosted `IBM Plex Sans` + `IBM Plex Mono`, CSS custom properties & modules (WCAG AA light/dark tokens), in-memory JWT + single-flight refresh lock, `react-router` v7 lazy routes, signature **Knock Trail** timeline, `↑`/`↓` keyboard nav, honest async replay polling.

---

## Verified Metrics & Benchmarks

All numbers below were measured directly on this codebase (local macOS, Node `v24.16.0`, Docker Postgres 17 + Redis 7):

| Metric                                                                                | Measured Result                                                                                                |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Automated unit & HTTP integration tests                                               | **29/29 passed** (`6/6` Vitest suites)                                                                         |
| Full-stack E2E smoke test (`tests/e2e/smoke.mjs`)                                     | **Passed** (`[503, 200]` retry, `404` fast-fail DLQ in 1 attempt, 100% HMAC-SHA256 verified, immutable replay) |
| Ingestion load test (1,000 reqs, concurrency 20, 25 keys, single instance, 0 fan-out) | **1,070.1 req/s**, p50 **18.30ms**, p95 **24.20ms**, p99 **26.18ms**, **0.00%** non-202 errors                 |
| Web dashboard initial JS bundle (gzipped)                                             | **89.52 KB** (`react` 18.50 KB + `index` 71.02 KB; CSS 2.23 KB; lazy routes 0.60–3.42 KB)                      |
| Dependency security audit (`npm audit`)                                               | **0 critical, 0 high, 0 production** (4 moderate dev-only via `drizzle-kit`)                                   |

---

## Quick Start (Local Development)

### Prerequisites

- Node.js `>= 22` (tested on `v24.16.0`) & npm `11+`
- Docker Desktop (for PostgreSQL 17 & Redis 7)

### 1. Install, configure & start Postgres/Redis

```bash
npm install
cp .env.example .env
# Generate local Ed25519 JWT keys + 32-byte SIGNING_KEY_ENCRYPTION_SECRET in .env
# Set ALLOW_PRIVATE_WEBHOOK_TARGETS=true ONLY for local webhook testing

docker compose -f infra/docker-compose.yml up -d postgres redis
```

### 2. Build & run database migrations

```bash
npm run build
cd packages/shared && npx drizzle-kit migrate && cd ../..
```

### 3. Run services locally

```bash
node --env-file=.env apps/auth-service/dist/server.js   # :4001
node --env-file=.env apps/core-api/dist/server.js       # :4000
node --env-file=.env apps/worker/dist/index.js          # background worker
npm run dev --workspace=@ackwell/web                    # http://localhost:5173
```

_(To run the full multi-instance Nginx load-balanced stack: `docker compose -f infra/docker-compose.yml up --build` — exposes Nginx on `http://localhost:8080`.)_

### 4. Run Tests & Load Benchmark

```bash
npm run typecheck
npm test
node tests/e2e/smoke.mjs
LOAD_TOTAL=1000 LOAD_CONCURRENCY=20 LOAD_API_KEYS=25 node tests/load/ingest-bench.mjs
```

---

## Documentation

- [PRD](docs/PRD.md) · [SRS (NFRs & free-tier limits)](docs/SRS.md) · [HLD](docs/HLD.md) · [LLD (ER, UML, API contracts)](docs/LLD.md)
- [Security & OWASP Top 10 Audit](docs/SECURITY.md)
- ADRs: [0001 Scope & Delivery](docs/adr/0001-mvp-scope-and-delivery-semantics.md) · [0002 Tech Stack](docs/adr/0002-tech-stack-and-architecture.md) · [0003 LLD Conventions](docs/adr/0003-lld-conventions.md) · [0004 Web Dashboard](docs/adr/0004-web-dashboard-architecture.md)
- [Project Progress Log](docs/PROGRESS.md)
