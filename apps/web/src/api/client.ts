/**
 * Ackwell API client — secure token handling:
 *  - Access JWT lives ONLY in this module-scoped memory variable (never localStorage!).
 *  - Refresh token lives exclusively in the HttpOnly, SameSite=Lax cookie managed by auth-service.
 *  - A SINGLE-FLIGHT promise lock coalesces parallel 401 refreshes into ONE POST /auth/refresh
 *    call so concurrent dashboard requests never trip TOKEN_REUSE_DETECTED family revocation.
 */

import type { PublicUser } from './types';

const API_BASE = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';

let accessToken: string | null = null;
let refreshPromise: Promise<RefreshSessionResponse | null> | null = null;
let onSessionExpired: (() => void) | null = null;

export interface RefreshSessionResponse {
  user: PublicUser;
  accessToken: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;
  readonly details?: Array<{ field?: string; reason: string }>;

  constructor(
    status: number,
    code: string,
    message: string,
    requestId?: string,
    details?: Array<{ field?: string; reason: string }>,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
  }
}

export function setAccessToken(token: string | null): void {
  accessToken = token;
}

export function setSessionExpiredHandler(handler: () => void): void {
  onSessionExpired = handler;
}

async function parseErrorResponse(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as {
      error?: {
        code?: string;
        message?: string;
        requestId?: string;
        details?: Array<{ field?: string; reason: string }>;
      };
    };
    if (body.error) {
      return new ApiError(
        res.status,
        body.error.code ?? 'REQUEST_FAILED',
        body.error.message ?? `Request failed with HTTP ${res.status}`,
        body.error.requestId,
        body.error.details,
      );
    }
  } catch {
    // Non-JSON error (e.g. proxy 502)
  }
  return new ApiError(
    res.status,
    `HTTP_${res.status}`,
    `Server returned HTTP ${res.status}. Check that the API is running and retry.`,
  );
}

/**
 * Single-flight refresh: all callers share the same in-flight Promise.
 */
export function refreshSession(): Promise<RefreshSessionResponse | null> {
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    try {
      const res = await fetch(`${API_BASE}/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
      });
      if (!res.ok) {
        accessToken = null;
        return null;
      }
      const data = (await res.json()) as RefreshSessionResponse;
      accessToken = data.accessToken;
      return data;
    } catch {
      return null;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { skipAuth?: boolean; retryOn401?: boolean } = {},
): Promise<T> {
  const { skipAuth = false, retryOn401 = true, headers, ...rest } = options;

  const finalHeaders = new Headers(headers);
  if (!finalHeaders.has('Content-Type') && rest.body && typeof rest.body === 'string') {
    finalHeaders.set('Content-Type', 'application/json');
  }
  if (!skipAuth && accessToken) {
    finalHeaders.set('Authorization', `Bearer ${accessToken}`);
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...rest,
    headers: finalHeaders,
    credentials: 'include',
  });

  if (res.status === 401 && !skipAuth && retryOn401) {
    const refreshed = await refreshSession();
    if (refreshed) {
      return apiRequest<T>(path, { ...options, retryOn401: false });
    }
    onSessionExpired?.();
  }

  if (!res.ok) {
    throw await parseErrorResponse(res);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return (await res.json()) as T;
}

export function getGitHubOAuthUrl(): string {
  return `${API_BASE}/auth/oauth/github`;
}
