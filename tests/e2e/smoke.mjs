import assert from 'node:assert/strict';
import { createHmac, timingSafeEqual } from 'node:crypto';
import http from 'node:http';

const AUTH_BASE = process.env.E2E_AUTH_URL ?? 'http://127.0.0.1:4001';
const API_BASE = process.env.E2E_API_URL ?? 'http://127.0.0.1:4000';

function verifyHmac(secret, rawBody, header) {
  let ts;
  let sig;
  for (const part of (header ?? '').split(',')) {
    const [k, v] = part.split('=');
    if (k === 't') ts = v;
    if (k === 'v1') sig = v;
  }
  if (!ts || !sig) return false;
  const expected = createHmac('sha256', secret).update(`${ts}.${rawBody}`, 'utf8').digest('hex');
  return timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(sig, 'hex'));
}

async function waitFor(fn, label, timeoutMs = 20_000, intervalMs = 500) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await fn();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

async function run() {
  let flakyHits = 0;
  let deadHits = 0;
  let flakySecret = '';
  const hmacResults = [];

  // Spin up real local webhook receiver to test retries + HMAC verification + fail-fast DLQ
  const receiver = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      if (req.url === '/flaky') {
        flakyHits += 1;
        hmacResults.push(verifyHmac(flakySecret, rawBody, req.headers['x-ackwell-signature']));
        if (flakyHits === 1) {
          res.writeHead(503, { 'Content-Type': 'text/plain' });
          res.end('temporary outage');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"received":true}');
        return;
      }
      if (req.url === '/dead') {
        deadHits += 1;
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('endpoint gone');
        return;
      }
      res.writeHead(404).end();
    });
  });

  await new Promise((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  const { port } = receiver.address();
  const receiverBase = `http://127.0.0.1:${port}`;

  try {
    const email = `e2e-${Date.now()}@ackwell.dev`;
    const password = 'E2eStrongPassword123!';

    // 1. Register user via Auth Service
    const regRes = await fetch(`${AUTH_BASE}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, displayName: 'E2E Tester' }),
    });
    assert.equal(regRes.status, 201, `register failed: ${regRes.status}`);
    const { accessToken } = await regRes.json();
    const authHeaders = {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    };

    // Verify duplicate email returns 409 (not 500)
    const dupReg = await fetch(`${AUTH_BASE}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.toUpperCase(), password, displayName: 'Dup' }),
    });
    assert.equal(dupReg.status, 409, 'duplicate email must return 409');

    // 2. Verify /ready against real Postgres + Redis
    const readyRes = await fetch(`${API_BASE}/ready`);
    assert.equal(readyRes.status, 200, '/ready must return 200');

    // 3. Create workspace
    const wsRes = await fetch(`${API_BASE}/v1/workspaces`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: 'E2E Verification' }),
    });
    assert.equal(wsRes.status, 201);
    const { workspace } = await wsRes.json();

    // 4. Create API key (rawKey shown once)
    const keyRes = await fetch(`${API_BASE}/v1/workspaces/${workspace.id}/api-keys`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: 'E2E Key' }),
    });
    assert.equal(keyRes.status, 201);
    const { rawKey } = await keyRes.json();
    assert.ok(rawKey.startsWith('ak_live_'));

    // 5. Create flaky (503 -> 200) and permanent-fail (404) endpoints
    const flakyEpRes = await fetch(`${API_BASE}/v1/workspaces/${workspace.id}/endpoints`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ url: `${receiverBase}/flaky`, eventTypes: ['order.*'] }),
    });
    assert.equal(flakyEpRes.status, 201);
    const flakyEp = await flakyEpRes.json();
    flakySecret = flakyEp.signingSecret;

    const deadEpRes = await fetch(`${API_BASE}/v1/workspaces/${workspace.id}/endpoints`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ url: `${receiverBase}/dead`, eventTypes: ['order.*'] }),
    });
    assert.equal(deadEpRes.status, 201);
    const deadEp = await deadEpRes.json();

    // 6. Ingest event with Idempotency-Key -> 202 queued to 2 endpoints
    const idemKey = `e2e-idem-${Date.now()}`;
    const ing1 = await fetch(`${API_BASE}/v1/events`, {
      method: 'POST',
      headers: {
        'X-API-Key': rawKey,
        'Idempotency-Key': idemKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ type: 'order.created', data: { orderId: 'ord_e2e_1' } }),
    });
    assert.equal(ing1.status, 202);
    assert.ok(ing1.headers.get('x-ratelimit-limit'), 'missing X-RateLimit-Limit header');
    const ing1Body = await ing1.json();
    assert.equal(ing1Body.deliveriesQueued, 2);

    // 7. Duplicate Idempotency-Key -> 200 deduplicated
    const ing2 = await fetch(`${API_BASE}/v1/events`, {
      method: 'POST',
      headers: {
        'X-API-Key': rawKey,
        'Idempotency-Key': idemKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ type: 'order.created', data: { orderId: 'ord_e2e_1' } }),
    });
    assert.equal(ing2.status, 200);
    const ing2Body = await ing2.json();
    assert.equal(ing2Body.eventId, ing1Body.eventId);
    assert.equal(ing2Body.deduplicated, true);

    // 8. Wait for real worker to process BOTH deliveries (flaky retries after ~10s!)
    console.log('Waiting for worker to deliver /dead (fast-fail 404) and retry /flaky (503 -> 200)...');
    const finalList = await waitFor(
      async () => {
        const res = await fetch(`${API_BASE}/v1/workspaces/${workspace.id}/deliveries`, {
          headers: authHeaders,
        });
        const { items } = await res.json();
        const f = items.find((d) => d.endpointId === flakyEp.endpoint.id);
        const dead = items.find((d) => d.endpointId === deadEp.endpoint.id);
        if (f?.status === 'delivered' && dead?.status === 'dead') {
          return { flaky: f, dead };
        }
        return null;
      },
      'flaky delivered + dead DLQ',
      25_000,
      700,
    );

    assert.equal(finalList.dead.attemptCount, 1, '404 must fail fast after 1 attempt');
    assert.equal(deadHits, 1);
    assert.equal(finalList.flaky.attemptCount, 2, '503 then 200 must succeed on attempt 2');
    assert.equal(flakyHits, 2);
    assert.equal(finalList.flaky.attemptTrail.length, 2, 'enriched attemptTrail must contain 2 items');
    assert.ok(hmacResults.every(Boolean), 'every outbound HMAC-SHA256 signature must verify');

    // 9. Verify immutable replay on dead delivery
    const replayRes = await fetch(
      `${API_BASE}/v1/workspaces/${workspace.id}/deliveries/${finalList.dead.id}/replay`,
      { method: 'POST', headers: authHeaders },
    );
    assert.equal(replayRes.status, 202);
    const replayBody = await replayRes.json();
    assert.equal(replayBody.replayedFromId, finalList.dead.id);
    assert.equal(replayBody.status, 'pending');

    console.log('E2E SMOKE TEST PASSED:', {
      email,
      flakyAttempts: finalList.flaky.attemptCount,
      flakyTrailStatuses: finalList.flaky.attemptTrail.map((a) => a.responseStatus),
      deadAttempts: finalList.dead.attemptCount,
      hmacVerifiedAll: hmacResults.every(Boolean),
      replayQueuedId: replayBody.deliveryId,
    });
  } finally {
    await new Promise((resolve) => receiver.close(resolve));
  }
}

run().catch((err) => {
  console.error('E2E SMOKE TEST FAILED:', err);
  process.exit(1);
});
