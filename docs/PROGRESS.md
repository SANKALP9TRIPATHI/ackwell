# Ackwell — Project Progress

## Current Status
- **Phase:** 6 — Project Setup & CI (complete pending local Postgres/Redis startup & owner approval to begin Phase 7)
- **Last Updated:** 2026-12-25
- **Next Step:** Owner starts local `postgres` + `redis` containers in Docker Desktop, copies `.env.example` → `.env`, and approves moving into **Phase 7, Slice 1: Shared Foundation & Auth Service** (first owner-coded crucial module!).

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

## Finished Work
- Initialized [PROGRESS.md](PROGRESS.md).
- Completed Phase 1 (Requirements Gathering) and logged [ADR-0001](adr/0001-mvp-scope-and-delivery-semantics.md).
- Completed and approved Phase 2 [PRD.md](PRD.md).
- Checked current free-tier limits and completed/approved Phase 3 [SRS.md](SRS.md).
- Checked current package versions, logged [ADR-0002](adr/0002-tech-stack-and-architecture.md), and completed/approved Phase 4 [HLD.md](HLD.md).
- Logged [ADR-0003](adr/0003-lld-conventions.md) and completed/approved Phase 5 [LLD.md](LLD.md).
- Phase 6 verified: `git init -b main`, Docker Desktop `29.10.2` detected, `npm install` succeeded (175 packages added, `package-lock.json` generated), `npm run typecheck` and `npm run build` passed across all 4 workspaces. Switched `Dockerfile.node` to `npm ci --ignore-scripts`. (Note: 4 moderate npm audit findings noted to review in Phase 8.)

## Phases
1. [x] Requirements gathering (interview)
2. [x] PRD
3. [x] SRS with measurable NFRs
4. [x] HLD
5. [x] LLD, UML, ER diagram, API contracts, folder structure
6. [~] Project setup and CI (build verified; awaiting Postgres/Redis start & Phase 7 go-ahead)
7. [ ] Build in small vertical slices (auth first)
8. [ ] Security hardening and load testing
9. [ ] Deployment, monitoring, backups
10. [ ] README, resume bullets, mock interview
