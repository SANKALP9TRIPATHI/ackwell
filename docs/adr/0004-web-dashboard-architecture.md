# ADR-0004: Web Dashboard Architecture ("The Delivery Ledger")

- **Status:** Accepted
- **Date:** 2026-12-25
- **Context:** Slice 5 builds the developer-facing React + Vite dashboard (`apps/web`) under strict usability, accessibility (WCAG AA, keyboard nav, `prefers-reduced-motion`, 360px responsive), security (in-memory JWT + `HttpOnly` refresh cookie), and bundle-size (`< 150 KB` gzipped initial JS) constraints.

## Decisions

| #   | Area          | Approved Choice                                                   | Key Reason                                                                                                                                                                      |
| --- | ------------- | ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | Font Pairing  | **Self-hosted `IBM Plex Sans` + `IBM Plex Mono`** (`@fontsource`) | Crisp engineering-instrument feel, strong tabular numerals, zero external Google Fonts CDN calls.                                                                               |
| F2  | Styling       | **CSS Custom Properties + CSS Modules**                           | Zero runtime CSS overhead, exact light/dark token fidelity, tiny bundle, zero component-library default look.                                                                   |
| F3  | Data Fetching | **Custom `apiClient` + lightweight hooks**                        | Zero extra dependency bloat, explicit single-flight refresh lock (prevents false `TOKEN_REUSE_DETECTED`), `AbortController` cleanup.                                            |
| F4  | Routing       | **`react-router` v7 with `React.lazy()` routes**                  | Industry-standard nested workspace URLs (`/w/:wsId/...`) and automatic code-splitting per screen.                                                                               |
| F5  | API Gap G1    | **Enrich `GET /v1/workspaces/:wsId/deliveries`**                  | Join `eventType`, `endpointUrl`, and compact `attemptTrail` (single extra indexed `inArray` query per page, zero N+1) so table rows and mini Knock Trail render only real data. |

## Security Note (Token Handling)

- Short-lived access JWTs (15m) live **exclusively in JS memory** — never `localStorage`/`sessionStorage`.
- Rotating refresh tokens (7d) live exclusively in `HttpOnly`, `SameSite=Lax`, `Secure` (prod) cookies (`path: /auth`).
- A **single-flight promise lock** coalesces concurrent `401` refreshes into a single `POST /auth/refresh` call so parallel dashboard requests never trigger our reuse-detection family revocation.

## Consequences

- **Positive:** Fast initial load, strict WCAG AA contrast (`≥ 5.2:1` on all tokens), zero fake data or charts, full RBAC awareness (`owner` / `admin` / `viewer`).
- **Negative / Trade-offs:** Hand-rolled fetch hooks lack TanStack Query's automatic cross-tab background cache sync (acceptable for a lean v1 dashboard).
