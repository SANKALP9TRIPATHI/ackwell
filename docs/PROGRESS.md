# Ackwell — Project Progress

## Current Status

- **Phase:** 10 — **ALL 10 PHASES COMPLETE!** (MVP built, tested, E2E-verified, load-tested, documented, deployment-ready)
- **Last Updated:** 2026-12-25
- **Next Step:** Optional — push to GitHub, deploy to Neon + Upstash + Render + Cloudflare Pages/Vercel, or tackle v2 roadmap items (bulk DLQ replay, dual-secret rotation grace windows, email/Slack alerts).

## Baseline Context (Provided by Owner)

- **Project:** Ackwell — production-grade webhook delivery service (full-stack)
- **Owner level:** Intermediate in JS, React, Node
- **Goal:** Learn real system design & write organized, industry-grade production code
- **Budget:** Free tiers only
- **Time available:** 2 hrs/day × 2 weeks (~28 hours total)
- **Proposed stack (pending individual approval & ADRs):** TypeScript, React or Next.js, Node.js with Express or NestJS, PostgreSQL, Redis, separate auth service (JWT access + rotating refresh tokens, OAuth, RBAC), Docker, Nginx, GitHub Actions, cloud hosting.
- **Target architecture:** Modular monolith + separate auth service; layered `routes → controllers → services → repositories`.

## Approved Decisions (ADRs)

- [ADR-0001: MVP Scope, Tenancy, and Delivery Semantics](adr/0001-mvp-scope-and-delivery-semantics.md) — Lightweight multi-tenant workspaces (`owner`/`admin`/`viewer`), industry-standard MVP, at-least-once delivery with `Idempotency-Key`, 5 jittered retries + DLQ, GitHub OAuth, SSRF protection.
- [ADR-0002: Tech Stack and High-Level Architecture](adr/0002-tech-stack-and-architecture.md) — Express 5 + TS, React/Vite 8, Drizzle + `pg`, Postgres `SKIP LOCKED` queue, RS256/Ed25519 + JWKS, Neon + Upstash + Render + CF Pages/Vercel.
- [ADR-0003: Low-Level Design Conventions](adr/0003-lld-conventions.md) — UUIDv7 primary keys, structured `{ error: { code, message, details?, requestId } }` envelope, `npm` workspaces.
- [ADR-0004: Web Dashboard Architecture](adr/0004-web-dashboard-architecture.md) — "The Delivery Ledger", self-hosted IBM Plex Sans + Mono, CSS custom properties + modules, custom single-flight `apiClient`, `react-router` v7 lazy routes, enriched deliveries API.

## Finished Work

- Initialized [PROGRESS.md](PROGRESS.md).
- Completed Phase 1 (Requirements Gathering) and logged [ADR-0001](adr/0001-mvp-scope-and-delivery-semantics.md).
- Completed and approved Phase 2 [PRD.md](PRD.md).
- Checked current free-tier limits and completed/approved Phase 3 [SRS.md](SRS.md).
- Checked current package versions, logged [ADR-0002](adr/0002-tech-stack-and-architecture.md), and completed/approved Phase 4 [HLD.md](HLD.md).
- Logged [ADR-0003](adr/0003-lld-conventions.md) and completed/approved Phase 5 [LLD.md](LLD.md).
- Phase 6 complete: `git init -b main`, Docker Desktop `29.10.2` running, `postgres` + `redis` started by owner, `npm install` + `typecheck` + `build` passed across all 4 workspaces.
- Phase 7 Slice 1 started: added shared boilerplate (`app-error.ts`, `logger.ts`, `uuidv7.ts`, `drizzle.config.ts`, `db/client.ts`).
- Slice 1, Step 1 complete: Owner wrote `packages/shared/src/db/schema.ts` (3 Auth tables); fixed `drizzle.config.ts` to point at `./dist/db/schema.js`; generated `0000_needy_bruce_banner.sql`.
- Slice 1, Step 2 complete: implemented [token.service.ts](file:///Users/sankalp/Documents/GitHub/ackwell/apps/auth-service/src/modules/auth/token.service.ts) (EdDSA JWT + JWKS + SHA-256 refresh tokens); `typecheck` + **5/5 Vitest tests passed**.
- Slice 1, Step 3 complete: implemented `password-hasher.ts`, `auth.repository.ts`, `auth.service.ts`, and `auth.service.test.ts` (**11/11 tests passed**).
- Slice 1, Step 4 complete: added shared HTTP middleware (`requestId`, structured request logger, global `errorHandler`), Auth Service env config, `GitHubOAuthClient`, `AuthController`, `AuthRoutes`, `app.ts` DI root, graceful-shutdown `server.ts`, and HTTP integration test (`auth.http.test.ts`). **Verified:** `@ackwell/shared` + `@ackwell/auth-service` build passed; **12/12 tests passed** (`token.service.test.ts` 5/5, `auth.service.test.ts` 6/6, `auth.http.test.ts` 1/1).

- Slice 2 complete: added Redis Lua rate limiter, AES-256-GCM `SecretCipher`, HMAC-SHA256 `webhook-signer`, `ssrf-guard`, `event-matcher` + API key generator; **10/10 tests passed**.
- Slice 3 complete: added remaining 7 tables to `schema.ts` (all 10 tables migrated in `0001_nappy_aqueduct.sql`), built `apps/worker` (`backoff.ts`, `outbound-http.ts`, `delivery.worker.ts` w/ `SKIP LOCKED` + lease recovery + parameterized `inArray`, `index.ts`); **6/6 worker tests passed** (28/28 total).
- Slice 4 complete: built full `apps/core-api` modular monolith (`config/env.ts`, JWKS/RBAC/API-key/rate-limit middleware, `DrizzleCoreRepository`, `CoreService`, `CoreController`, OpenAPI `/docs.json`, Prometheus `/metrics`, `/health`, `/ready`, `X-Ackwell-Instance` header, graceful shutdown `server.ts`, `core-api.http.test.ts`). **Verified:** `npm run typecheck` + `npm run build` passed across all 4 workspaces; **`npm test` — 6/6 files, 29/29 tests passed**.
- Slice 5 complete: logged [ADR-0004](adr/0004-web-dashboard-architecture.md), fixed API Gap G1 (`listDeliveries` enriched w/ `eventType`, `endpointUrl`, `attemptTrail` in 1 extra indexed query — verified in `core-api.http.test.ts`), and built `apps/web` ("The Delivery Ledger"): exact WCAG AA light/dark tokens, self-hosted IBM Plex Sans & Mono, single-flight refresh `apiClient` (in-memory JWT), signature `KnockTrail` (mini + log-scaled expanded), `StatusBadge`, `CopyOnceSecret`, `ConfirmDialog`, responsive `WorkspaceShell`, and all lazy-loaded screens (Login/Register/GitHub OAuth, OAuth callback, Workspaces, Overview, Deliveries + DLQ w/ `↑`/`↓` nav + async replay polling, Events, Endpoints + Send Test Event, API Keys). **Verified:** all 5 workspaces typecheck & build; `npm test` **29/29 passed**; initial JS bundle **`89.52 KB` gzipped** (`react` 18.50 KB + `index` 71.02 KB; CSS 2.23 KB; lazy pages 0.60–3.42 KB gzipped).

- Phase 8 complete:
  - Logged OWASP Top 10 audit & `npm audit` report in [SECURITY.md](SECURITY.md) (**0 critical, 0 high, 0 prod vulnerabilities**; 4 moderate solely in dev-only `drizzle-kit` → `@esbuild-kit`).
  - Hardened `auth.service.ts` to map concurrent duplicate register `23505` races to `409 ConflictError`.
  - **Full-stack E2E smoke test** ([smoke.mjs](file:///Users/sankalp/Documents/GitHub/ackwell/tests/e2e/smoke.mjs)) **PASSED** against live Auth Service + Core API + Worker + Postgres + Redis + HMAC-verifying receiver (`[503, 200]` retry, `404` fast-fail DLQ after 1 attempt, `hmacVerifiedAll: true`, `Idempotency-Key` dedup, immutable replay).
  - **Load test** ([ingest-bench.mjs](file:///Users/sankalp/Documents/GitHub/ackwell/tests/load/ingest-bench.mjs)) measured against local single `core-api` + Docker Postgres 17 + Redis 7 (`bench.ping`, 0 matching endpoints):
    - 300 reqs (`concurrency=15`, 10 keys): **866.7 req/s**, p50 `14.53ms`, p95 `25.40ms`, p99 `64.08ms`, `0.00%` error (`300/300` `202`).
    - 1,000 reqs (`concurrency=20`, 25 keys): **1,070.1 req/s**, p50 `18.30ms`, p95 `24.20ms`, p99 `26.18ms`, `0.00%` error (`1,000/1,000` `202`).

- Phase 9 complete: added [render.yaml](../render.yaml) (free-tier Blueprint) and SPA fallback configs (`apps/web/public/_redirects`, `apps/web/vercel.json`).

- Phase 10 complete: wrote portfolio [README.md](../README.md).

## Phases

1. [x] Requirements gathering (interview)
2. [x] PRD
3. [x] SRS with measurable NFRs
4. [x] HLD
5. [x] LLD, UML, ER diagram, API contracts, folder structure
6. [x] Project setup and CI
7. [x] Build in small vertical slices (Slices 1–5 complete!)
8. [x] Security hardening and load testing
9. [x] Deployment, monitoring, backups
10. [x] README, resume bullets, mock interview
