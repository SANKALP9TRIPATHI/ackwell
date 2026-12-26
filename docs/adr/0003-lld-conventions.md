# ADR-0003: Low-Level Design Conventions (IDs, Error Envelope, Workspaces)

- **Status:** Accepted
- **Date:** 2026-12-25
- **Context:** Before finalizing the database schema, REST API contracts, and monorepo layout in [LLD.md](../LLD.md), we need consistent low-level conventions across all services and the React dashboard.

## Decisions

1. **Primary Keys — UUIDv7 (L1, Option A)**
   - All entities use 128-bit **time-ordered UUIDv7** primary keys (`uuid` column in PostgreSQL, generated in the application layer via a minimal `uuidv7` helper).
   - **Why:** Prevents sequential ID enumeration while preserving B-tree index insert locality and simplifying cursor pagination (`WHERE id < $cursor ORDER BY id DESC`).

2. **Standard Error Response Envelope (L2, Option A)**
   - Every non-2xx API response returns:
     ```json
     {
       "error": {
         "code": "VALIDATION_ERROR",
         "message": "Human-readable summary",
         "details": [{ "field": "url", "reason": "Must use https://" }],
         "requestId": "0193..."
       }
     }
     ```
   - `details` is optional; `requestId` matches the `X-Request-Id` response header and structured logs.

3. **Monorepo Package Manager — `npm` Workspaces (L3, Option A)**
   - Uses built-in `npm` workspaces (`npm 11.13.0` on local `Node v24.16.0`), avoiding extra CLI installs in local dev, Dockerfiles, and CI.

## Consequences

- **Positive:** Consistent cross-service error handling, correlation tracing, index-friendly non-enumerable IDs, and zero extra tooling setup.
- **Negative / Trade-offs:** UUIDs take 16 bytes vs 8 bytes for `BIGINT` (negligible at portfolio scale); `npm` workspaces have slightly less strict phantom-dependency enforcement than `pnpm` (mitigated via ESLint/import discipline and clean `package.json` manifests).
