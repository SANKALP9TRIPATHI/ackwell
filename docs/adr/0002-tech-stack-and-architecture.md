# ADR-0002: Tech Stack and High-Level Architecture

- **Status:** Accepted
- **Date:** 2026-12-25
- **Context:** Following [ADR-0001](0001-mvp-scope-and-delivery-semantics.md), [PRD](../PRD.md), and [SRS](../SRS.md), Ackwell needs a cohesive, industry-grade full-stack architecture that fits a 28-hour learning build on zero-cost free tiers.

## Decisions

| #   | Area                     | Approved Choice                                                                                              | Key Reason                                                                                                                                          |
| --- | ------------------------ | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Backend Framework        | **Express 5 (`5.1+`) + TypeScript** (with manual constructor DI)                                             | Fast to ship, native async error forwarding, teaches DI/SOLID explicitly without NestJS 12 ESM/decorator overhead.                                  |
| D2  | Frontend Framework       | **React + Vite 8 (`8.4+`) SPA**                                                                              | Auth-gated dashboard needs no SSR; fast builds, free static hosting, transparent cookie/CORS auth flow.                                             |
| D3  | Database Layer           | **PostgreSQL + Drizzle ORM (`0.45.x`) + `pg`**                                                               | Type-safe SQL-like queries, minimal runtime overhead, easy escape hatch for `FOR UPDATE SKIP LOCKED` and custom partial indexes.                    |
| D4  | Job Queue & Retry Engine | **PostgreSQL Queue (`SELECT ... FOR UPDATE SKIP LOCKED`)**                                                   | Atomic event+delivery insert (no dual-write bug), zero idle Redis commands (preserves Upstash 500K/mo free cap), strong concurrency learning value. |
| D5  | Service-to-Service Auth  | **Asymmetric JWT (`RS256` or `Ed25519`) + JWKS endpoint**                                                    | Least privilege: only Auth Service holds the private signing key; Core API verifies locally via cached public key with zero per-request auth RPC.   |
| D6  | Hosting Topology         | **Neon (Postgres) + Upstash (Redis) + Render Free (Node services) + Cloudflare Pages or Vercel Hobby (SPA)** | No credit card, no 30-day DB expiry; Docker Compose runs the full multi-instance Nginx LB topology locally and for load tests.                      |

## Alternatives Considered & Rejected

- **NestJS 12:** Too much boilerplate/learning overhead for a 2-week build.
- **Fastify:** Viable, less aligned with owner's existing Express familiarity.
- **Next.js 16:** Unnecessary SSR/server-runtime complexity for a private dashboard.
- **Prisma 7+:** Heavier abstraction layer hides SQL locking/indexing concepts the owner wants to learn.
- **BullMQ (Redis):** Dual-write complexity + idle polling exhausts Upstash's 500K monthly command limit.
- **pg-boss:** Hides the concurrency/lease/backoff mechanics the owner wants to write and explain.
- **HS256 shared secret / auth introspection:** Weak isolation (shared secret) or latency/SPOF (introspection).
- **Supabase / Render Postgres:** Supabase pauses after 7 days with 500 MB; Render free Postgres expires after 30 days.

## Consequences

- **Positive:** Atomic durability, minimal dependencies, free-tier safe, strong interview talking points across concurrency, cryptography, and load balancing.
- **Negative / Trade-offs:** Postgres polling introduces small dispatch lag (target p95 ≤ 2s, mitigated with short configurable poll interval locally and modest idle backoff in cloud to save Neon CU-hours); Render free tier sleeps after 15 min idle (~1 min cold start).
- **Deployment flexibility:** The delivery worker is implemented as a standalone module runnable either as its own process/container (default in Docker Compose) or co-located via `RUN_WORKER=true` (optional fallback for strict free-tier service limits).
