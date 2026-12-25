import {
  resolveAndAssertSafeHost,
  validateWebhookUrl,
  type DnsResolver,
  type SsrfOptions,
} from '@ackwell/shared';

export const MAX_RESPONSE_BODY_BYTES = 4096; // 4 KB snippet cap protects 512 MB RAM + 1 GB DB
export const MAX_RESPONSE_HEADERS_BYTES = 2048;

export interface OutboundRequest {
  url: string;
  body: string;
  headers: Record<string, string>;
  timeoutMs: number;
}

export interface OutboundResponse {
  statusCode: number;
  headers: Record<string, string>;
  bodySnippet: string;
  latencyMs: number;
}

export interface OutboundHttpClient {
  post(req: OutboundRequest): Promise<OutboundResponse>;
}

/**
 * Reads up to `maxBytes` from a Web ReadableStream and immediately cancels the rest
 * so a malicious 1 GB response cannot OOM our worker container.
 */
async function readBodyCapped(
  body: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<string> {
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const remaining = maxBytes - total;
      if (value.byteLength > remaining) {
        chunks.push(value.subarray(0, remaining));
        total += remaining;
        await reader.cancel();
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  return Buffer.concat(chunks, total).toString('utf8');
}

function capResponseHeaders(headers: Headers, maxBytes: number): Record<string, string> {
  const result: Record<string, string> = {};
  let size = 0;

  headers.forEach((value, key) => {
    const entrySize = key.length + value.length + 4;
    if (size + entrySize <= maxBytes) {
      result[key] = value;
      size += entrySize;
    }
  });
  return result;
}

/**
 * Safe webhook HTTP client:
 *  - Pre-flight URL + DNS SSRF check on EVERY attempt (stops DNS rebinding)
 *  - Hard request timeout (`AbortSignal.timeout`)
 *  - `redirect: 'manual'` (never chases 3xx redirects to internal IPs)
 *  - Stream-capped 4 KB response body & 2 KB headers
 */
export class SafeOutboundHttpClient implements OutboundHttpClient {
  constructor(
    private readonly ssrfOptions: SsrfOptions = {},
    private readonly dnsResolver?: DnsResolver,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async post(req: OutboundRequest): Promise<OutboundResponse> {
    const parsedUrl = validateWebhookUrl(req.url, this.ssrfOptions);
    await resolveAndAssertSafeHost(parsedUrl.hostname, this.ssrfOptions, this.dnsResolver);

    const start = performance.now();
    const res = await this.fetchImpl(parsedUrl.toString(), {
      method: 'POST',
      headers: req.headers,
      body: req.body,
      redirect: 'manual',
      signal: AbortSignal.timeout(req.timeoutMs),
    });

    const bodySnippet = await readBodyCapped(res.body, MAX_RESPONSE_BODY_BYTES);
    const latencyMs = Math.max(0, Math.round(performance.now() - start));

    return {
      statusCode: res.status,
      headers: capResponseHeaders(res.headers, MAX_RESPONSE_HEADERS_BYTES),
      bodySnippet,
      latencyMs,
    };
  }
}
