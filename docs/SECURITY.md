# Ackwell — Security Hardening & OWASP Top 10 Audit

- **Date:** 2026-12-25
- **Scope:** `auth-service`, `core-api`, `worker`, `web`, `packages/shared`, dependencies

## 1. OWASP Top 10 Controls Mapped to Code

| Category | Control Implemented | File(s) |
| --- | --- | --- |
| **A01 Broken Access Control** | Workspace RBAC (`viewer < admin < owner`) derived strictly from DB membership; every tenant query filters by `workspace_id`; last-owner demotion/removal blocked. | `apps/core-api/src/middleware/auth.middleware.ts`, `core.repository.ts` |
| **A02 Cryptographic Failures** | Passwords hashed w/ `crypto.scrypt` (`N=16384, r=8, p=1`, unique 16-byte salt, `timingSafeEqual`). Endpoint signing secrets encrypted at rest w/ **AES-256-GCM** (12-byte IV + auth tag). API keys & refresh tokens stored as SHA-256 hashes only. Ed25519 asymmetric JWTs + public-only JWKS. | `password-hasher.ts`, `secret-cipher.ts`, `token.service.ts` |
| **A03 Injection** | 100% parameterized Drizzle queries (zero `sql.raw` interpolation). Strict Zod v4 runtime validation on all bodies, params, queries. Payload capped at **64 KB** (Core API) / **16 KB** (Auth Service). | `core.controller.ts`, `delivery.worker.ts`, `app.ts` |
| **A04 Insecure Design** | Zero dual-write bug (event + deliveries in 1 Postgres tx). Idempotency unique partial index (`23505` catch). Concurrent duplicate register `23505` → `409`. Refresh-token **family reuse detection**. Single-flight refresh lock in SPA. | `core.repository.ts`, `auth.service.ts`, `apps/web/src/api/client.ts` |
| **A05 Security Misconfiguration** | `helmet` headers, `x-powered-by` disabled, explicit CORS allowlist (`credentials: true`), Nginx `server_tokens off` + `client_max_body_size 128k`, non-root `USER node` Docker containers. | `app.ts`, `infra/nginx/nginx.conf`, `Dockerfile.node` |
| **A06 Vulnerable Components** | Audited via `npm audit` (2026-12-25): **0 critical, 0 high, 0 production vulnerabilities**. 4 moderate advisories solely in dev-only `drizzle-kit@0.31.11` → `@esbuild-kit/*` → `esbuild` dev-server chain (not present at runtime). | `package-lock.json` |
| **A07 Identification & Auth Failures** | Short-lived 15m JWTs (memory only in SPA), 7d `HttpOnly` + `SameSite=Lax` + `Secure` (prod) rotating refresh cookie, CSRF `Origin` validation on `/refresh` & `/logout`, timing-equalized dummy `scrypt` on unknown login emails, OAuth `state` verified with `timingSafeEqual`. | `auth.controller.ts`, `auth.service.ts`, `AuthContext.tsx` |
| **A08 Software & Data Integrity** | Outbound webhooks signed with `HMAC-SHA256(<ts>.<rawBody>)` and verified via `timingSafeEqual` + 5-min replay window. `npm ci --ignore-scripts` in Docker builds. | `webhook-signer.ts`, `Dockerfile.node` |
| **A09 Logging & Monitoring** | Structured `pino` JSON logs with correlation `X-Request-Id` and automatic `[REDACTED]` scrubbing for passwords, cookies, API keys, JWTs, and secrets. Prometheus `/metrics` endpoint (optional bearer token). | `logger.ts`, `middleware.ts`, `core-api/src/app.ts` |
| **A10 SSRF** | Rejects non-`https://` (prod), embedded credentials, loopback, RFC1918, CGNAT, cloud metadata (`169.254.169.254`), multicast, IPv6 local, and IPv4-mapped IPv6 (`::ffff:127.0.0.1`). DNS re-checked before **every** outbound request. `redirect: 'manual'`. Response stream capped at **4 KB**. | `ssrf-guard.ts`, `outbound-http.ts` |

## 2. Known Residual Items (Honest Notes)
- `auth-service` uses `express-rate-limit`? No — currently Auth Service relies on Nginx/gateway or adding `RedisRateLimiter` middleware directly on `/auth/*` routes (good fast follow-up before public exposure!).
- `drizzle-kit` dev-only moderate advisory (`@esbuild-kit`) clears when upgrading to `drizzle-kit@1.x` once stable.
- Ensure `ALLOW_PRIVATE_WEBHOOK_TARGETS=false` and `NODE_ENV=production` in all cloud deployments.
- Ensure `EMAIL` case-insensitivity also has a `lower(email)` DB unique index if direct SQL inserts are ever introduced.
