/**
 * Same-origin Vercel Serverless Proxy for Ackwell Auth Service & Core API.
 * Keeps HttpOnly refresh cookies FIRST-PARTY so browsers send them reliably on
 * /auth/refresh and /auth/logout without cross-site cookie blocking.
 *
 * Configure in Vercel Project Settings → Environment Variables:
 *   AUTH_SERVICE_ORIGIN = https://<your-auth-service>.onrender.com
 *   CORE_API_ORIGIN     = https://<your-core-api>.onrender.com
 */

const HOP_BY_HOP = new Set([
  'host',
  'connection',
  'content-length',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
]);

async function readRawBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  }
  return chunks.length > 0 ? Buffer.concat(chunks) : undefined;
}

export default async function handler(req, res) {
  const rawUrl = req.url ?? '/';
  // Vercel rewrites `/auth/*` -> `/api/auth/*`, `/v1/*` -> `/api/v1/*`, etc.
  // Strip the single leading `/api` prefix so upstream services receive the real path.
  const url = rawUrl.startsWith('/api/') ? rawUrl.slice('/api'.length) : rawUrl;
  const isAuthRoute = url.startsWith('/auth/') || url.startsWith('/.well-known/jwks.json');
  const upstreamBase = isAuthRoute ? process.env.AUTH_SERVICE_ORIGIN : process.env.CORE_API_ORIGIN;

  if (!upstreamBase) {
    res.statusCode = 502;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        error: {
          code: 'PROXY_NOT_CONFIGURED',
          message: `Missing ${isAuthRoute ? 'AUTH_SERVICE_ORIGIN' : 'CORE_API_ORIGIN'} env var.`,
        },
      }),
    );
    return;
  }

  const targetUrl = new URL(url, upstreamBase);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (!value || HOP_BY_HOP.has(key.toLowerCase())) continue;
    if (Array.isArray(value)) headers.set(key, value.join(', '));
    else headers.set(key, value);
  }

  const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
  const body = hasBody ? await readRawBody(req) : undefined;

  const upstreamRes = await fetch(targetUrl.toString(), {
    method: req.method,
    headers,
    body,
    redirect: 'manual',
  });

  res.statusCode = upstreamRes.status;
  upstreamRes.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower === 'transfer-encoding' || lower === 'content-encoding' || lower === 'set-cookie') {
      return;
    }
    res.setHeader(key, value);
  });

  const setCookies =
    typeof upstreamRes.headers.getSetCookie === 'function'
      ? upstreamRes.headers.getSetCookie()
      : [];
  if (setCookies.length > 0) {
    res.setHeader('Set-Cookie', setCookies);
  }

  const buf = Buffer.from(await upstreamRes.arrayBuffer());
  res.end(buf);
}
