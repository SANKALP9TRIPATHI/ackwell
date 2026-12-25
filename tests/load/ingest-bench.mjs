/**
 * Ackwell Ingestion Load Test (zero external dependencies, Node 24 native fetch).
 * Measures real throughput (req/s), p50 / p95 / p99 latency, and status distribution.
 *
 * Usage:
 *   node tests/load/ingest-bench.mjs
 * Optional env:
 *   LOAD_AUTH_URL=http://127.0.0.1:4001
 *   LOAD_API_URL=http://127.0.0.1:4000
 *   LOAD_TOTAL=300
 *   LOAD_CONCURRENCY=15
 *   LOAD_API_KEYS=10   (creates N keys so per-key 60/min rate limit stays realistic!)
 */

const AUTH_BASE = process.env.LOAD_AUTH_URL ?? 'http://127.0.0.1:4001';
const API_BASE = process.env.LOAD_API_URL ?? 'http://127.0.0.1:4000';
const TOTAL_REQUESTS = Number(process.env.LOAD_TOTAL ?? 300);
const CONCURRENCY = Number(process.env.LOAD_CONCURRENCY ?? 15);
const NUM_KEYS = Number(process.env.LOAD_API_KEYS ?? 10);

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

async function main() {
  // Provision isolated benchmark account + workspace + multiple API keys
  const email = `load-${Date.now()}@ackwell.dev`;
  const reg = await fetch(`${AUTH_BASE}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'LoadTestPassword123!', displayName: 'Load Bench' }),
  });
  const { accessToken } = await reg.json();
  const authHeaders = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  };

  const wsRes = await fetch(`${API_BASE}/v1/workspaces`, {
    method: 'POST',
    headers: authHeaders,
    body: JSON.stringify({ name: `Bench ${Date.now()}` }),
  });
  const { workspace } = await wsRes.json();

  const apiKeys = [];
  for (let i = 0; i < NUM_KEYS; i += 1) {
    const res = await fetch(`${API_BASE}/v1/workspaces/${workspace.id}/api-keys`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ name: `bench-key-${i}` }),
    });
    const { rawKey } = await res.json();
    apiKeys.push(rawKey);
  }

  console.log(
    `Running load test against ${API_BASE}/v1/events (${TOTAL_REQUESTS} reqs, concurrency=${CONCURRENCY}, keys=${NUM_KEYS})...`,
  );

  const latencies = [];
  const statuses = new Map();
  let nextIdx = 0;
  const startWall = performance.now();

  async function worker() {
    while (true) {
      const i = nextIdx;
      nextIdx += 1;
      if (i >= TOTAL_REQUESTS) break;

      const key = apiKeys[i % apiKeys.length];
      const t0 = performance.now();
      try {
        const res = await fetch(`${API_BASE}/v1/events`, {
          method: 'POST',
          headers: {
            'X-API-Key': key,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            type: 'bench.ping',
            data: { seq: i, ts: Date.now() },
          }),
        });
        await res.arrayBuffer();
        const ms = performance.now() - t0;
        latencies.push(ms);
        statuses.set(res.status, (statuses.get(res.status) ?? 0) + 1);
      } catch {
        statuses.set('ERR', (statuses.get('ERR') ?? 0) + 1);
      }
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  const elapsedSec = (performance.now() - startWall) / 1000;

  latencies.sort((a, b) => a - b);
  const ok202 = statuses.get(202) ?? 0;
  const errRate = ((TOTAL_REQUESTS - ok202) / TOTAL_REQUESTS) * 100;

  console.log('--- MEASURED LOAD TEST RESULTS ---');
  console.log(`Target:       ${API_BASE}/v1/events`);
  console.log(`Requests:     ${TOTAL_REQUESTS} (concurrency ${CONCURRENCY}, ${NUM_KEYS} API keys)`);
  console.log(`Duration:     ${elapsedSec.toFixed(2)} s`);
  console.log(`Throughput:   ${(TOTAL_REQUESTS / elapsedSec).toFixed(1)} req/s`);
  console.log(`Latency p50:  ${percentile(latencies, 50).toFixed(2)} ms`);
  console.log(`Latency p95:  ${percentile(latencies, 95).toFixed(2)} ms`);
  console.log(`Latency p99:  ${percentile(latencies, 99).toFixed(2)} ms`);
  console.log(`Latency max:  ${percentile(latencies, 100).toFixed(2)} ms`);
  console.log(`Status dist:  ${JSON.stringify(Object.fromEntries(statuses))}`);
  console.log(`Non-202 rate: ${errRate.toFixed(2)}%`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
