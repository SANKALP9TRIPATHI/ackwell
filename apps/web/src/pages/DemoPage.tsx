import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import {
  deriveDisplayStatus,
  type AttemptTrailItem,
  type DeliveryOutcome,
  type DeliveryStatus,
} from '../api/types';
import { KnockTrail } from '../components/KnockTrail';
import { StatusBadge } from '../components/StatusBadge';
import { useTheme } from '../context/ThemeContext';

interface DemoAttempt extends AttemptTrailItem {
  errorMessage: string | null;
  responseBodySnippet: string;
}

interface DemoDelivery {
  id: string;
  eventType: string;
  endpointUrl: string;
  status: DeliveryStatus;
  attemptCount: number;
  maxAttempts: number;
  lastStatusCode: number | null;
  replayedFromId: string | null;
  payload: Record<string, unknown>;
  attempts: DemoAttempt[];
  createdAt: string;
}

type DemoFilter = 'all' | 'dead' | 'retrying' | 'delivered' | 'pending';

const DEMO_ENDPOINTS = [
  'https://hooks.acme.dev/billing',
  'https://api.partner.io/webhooks',
  'https://ops.acme.dev/events',
  'https://crm.acme.dev/hooks/ackwell',
] as const;

const DEMO_EVENT_TYPES = [
  'order.created',
  'order.paid',
  'invoice.payment_failed',
  'order.refunded',
  'customer.updated',
] as const;

function makeId(seq: number): string {
  const hex = seq.toString(16).padStart(12, '0');
  return `0194demo-0000-7000-8000-${hex}`;
}

function isoOffset(secondsAgo: number): string {
  return new Date(Date.now() - secondsAgo * 1000).toISOString();
}

function createInitialDeliveries(): DemoDelivery[] {
  return [
    {
      id: makeId(105),
      eventType: 'invoice.payment_failed',
      endpointUrl: 'https://hooks.acme.dev/billing',
      status: 'dead',
      attemptCount: 6,
      maxAttempts: 6,
      lastStatusCode: 503,
      replayedFromId: null,
      createdAt: isoOffset(2520),
      payload: { invoiceId: 'inv_8821', amountCents: 12900, currency: 'USD' },
      attempts: [
        {
          attemptNumber: 1,
          responseStatus: 503,
          latencyMs: 312,
          outcome: 'retryable_failure',
          attemptedAt: isoOffset(2515),
          errorMessage: 'HTTP 503',
          responseBodySnippet: 'upstream billing db unreachable',
        },
        {
          attemptNumber: 2,
          responseStatus: 503,
          latencyMs: 289,
          outcome: 'retryable_failure',
          attemptedAt: isoOffset(2504),
          errorMessage: 'HTTP 503',
          responseBodySnippet: 'upstream billing db unreachable',
        },
        {
          attemptNumber: 3,
          responseStatus: 503,
          latencyMs: 405,
          outcome: 'retryable_failure',
          attemptedAt: isoOffset(2470),
          errorMessage: 'HTTP 503',
          responseBodySnippet: 'upstream billing db unreachable',
        },
        {
          attemptNumber: 4,
          responseStatus: 503,
          latencyMs: 510,
          outcome: 'retryable_failure',
          attemptedAt: isoOffset(2352),
          errorMessage: 'HTTP 503',
          responseBodySnippet: 'service overloaded',
        },
        {
          attemptNumber: 5,
          responseStatus: 503,
          latencyMs: 498,
          outcome: 'retryable_failure',
          attemptedAt: isoOffset(1740),
          errorMessage: 'HTTP 503',
          responseBodySnippet: 'service overloaded',
        },
        {
          attemptNumber: 6,
          responseStatus: 503,
          latencyMs: 5002,
          outcome: 'retryable_failure',
          attemptedAt: isoOffset(0),
          errorMessage: 'Timeout after 5000ms',
          responseBodySnippet: '(no response body)',
        },
      ],
    },
    {
      id: makeId(104),
      eventType: 'order.refunded',
      endpointUrl: 'https://hooks.acme.dev/billing',
      status: 'dead',
      attemptCount: 1,
      maxAttempts: 6,
      lastStatusCode: 404,
      replayedFromId: null,
      createdAt: isoOffset(600),
      payload: { orderId: 'ord_441', refundCents: 4900, currency: 'USD' },
      attempts: [
        {
          attemptNumber: 1,
          responseStatus: 404,
          latencyMs: 94,
          outcome: 'permanent_failure',
          attemptedAt: isoOffset(599),
          errorMessage: 'HTTP 404',
          responseBodySnippet: 'route /billing/refund not found',
        },
      ],
    },
    {
      id: makeId(103),
      eventType: 'order.created',
      endpointUrl: 'https://api.partner.io/webhooks',
      status: 'pending',
      attemptCount: 2,
      maxAttempts: 6,
      lastStatusCode: 429,
      replayedFromId: null,
      createdAt: isoOffset(120),
      payload: { orderId: 'ord_449', amountCents: 7500, currency: 'USD' },
      attempts: [
        {
          attemptNumber: 1,
          responseStatus: 429,
          latencyMs: 61,
          outcome: 'retryable_failure',
          attemptedAt: isoOffset(118),
          errorMessage: 'HTTP 429',
          responseBodySnippet: 'rate limit exceeded — Retry-After: 30',
        },
        {
          attemptNumber: 2,
          responseStatus: 429,
          latencyMs: 58,
          outcome: 'retryable_failure',
          attemptedAt: isoOffset(106),
          errorMessage: 'HTTP 429',
          responseBodySnippet: 'rate limit exceeded — Retry-After: 60',
        },
      ],
    },
    {
      id: makeId(102),
      eventType: 'order.paid',
      endpointUrl: 'https://ops.acme.dev/events',
      status: 'delivered',
      attemptCount: 2,
      maxAttempts: 6,
      lastStatusCode: 200,
      replayedFromId: null,
      createdAt: isoOffset(90),
      payload: { orderId: 'ord_448', amountCents: 2400, currency: 'USD' },
      attempts: [
        {
          attemptNumber: 1,
          responseStatus: 502,
          latencyMs: 201,
          outcome: 'retryable_failure',
          attemptedAt: isoOffset(89),
          errorMessage: 'HTTP 502',
          responseBodySnippet: 'bad gateway',
        },
        {
          attemptNumber: 2,
          responseStatus: 200,
          latencyMs: 84,
          outcome: 'succeeded',
          attemptedAt: isoOffset(80),
          errorMessage: null,
          responseBodySnippet: '{"ok":true}',
        },
      ],
    },
    {
      id: makeId(101),
      eventType: 'customer.updated',
      endpointUrl: 'https://crm.acme.dev/hooks/ackwell',
      status: 'delivered',
      attemptCount: 1,
      maxAttempts: 6,
      lastStatusCode: 200,
      replayedFromId: null,
      createdAt: isoOffset(45),
      payload: { customerId: 'cus_991', tier: 'pro' },
      attempts: [
        {
          attemptNumber: 1,
          responseStatus: 200,
          latencyMs: 73,
          outcome: 'succeeded',
          attemptedAt: isoOffset(44),
          errorMessage: null,
          responseBodySnippet: '{"synced":true}',
        },
      ],
    },
  ];
}

export default function DemoPage() {
  const { theme, toggleTheme } = useTheme();
  const seqRef = useRef(106);
  const timersRef = useRef<number[]>([]);

  const [items, setItems] = useState<DemoDelivery[]>(() => createInitialDeliveries());
  const [filter, setFilter] = useState<DemoFilter>('all');
  const [selectedId, setSelectedId] = useState<string>(makeId(105));
  const [live, setLive] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });
  const [replayNotice, setReplayNotice] = useState<string | null>(null);

  const schedule = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timersRef.current = timersRef.current.filter((t) => t !== id);
      fn();
    }, ms);
    timersRef.current.push(id);
  }, []);

  useEffect(() => {
    return () => {
      timersRef.current.forEach((id) => window.clearTimeout(id));
      timersRef.current = [];
    };
  }, []);

  const emitScenario = useCallback(
    (scenario: 'healthy' | 'flaky' | 'dead') => {
      const id = makeId(seqRef.current++);
      const eventType = DEMO_EVENT_TYPES[seqRef.current % DEMO_EVENT_TYPES.length]!;
      const endpointUrl =
        scenario === 'dead'
          ? 'https://hooks.acme.dev/billing'
          : scenario === 'flaky'
            ? 'https://api.partner.io/webhooks'
            : DEMO_ENDPOINTS[seqRef.current % DEMO_ENDPOINTS.length]!;

      const fresh: DemoDelivery = {
        id,
        eventType,
        endpointUrl,
        status: 'pending',
        attemptCount: 0,
        maxAttempts: 6,
        lastStatusCode: null,
        replayedFromId: null,
        createdAt: new Date().toISOString(),
        payload: { seq: seqRef.current, simulated: true, mode: scenario },
        attempts: [],
      };

      setItems((prev) => [fresh, ...prev].slice(0, 30));
      setSelectedId(id);

      // Step 1: initial worker attempt
      schedule(() => {
        const status = scenario === 'healthy' ? 200 : scenario === 'flaky' ? 503 : 404;
        const outcome: DeliveryOutcome =
          scenario === 'healthy'
            ? 'succeeded'
            : scenario === 'flaky'
              ? 'retryable_failure'
              : 'permanent_failure';
        const attempt: DemoAttempt = {
          attemptNumber: 1,
          responseStatus: status,
          latencyMs:
            scenario === 'healthy' ? 42 + (seqRef.current % 60) : 140 + (seqRef.current % 180),
          outcome,
          attemptedAt: new Date().toISOString(),
          errorMessage: scenario === 'healthy' ? null : `HTTP ${status}`,
          responseBodySnippet:
            scenario === 'healthy'
              ? '{"ok":true}'
              : scenario === 'flaky'
                ? 'upstream temporarily unavailable'
                : 'route not found — fail fast to DLQ',
        };
        setItems((prev) =>
          prev.map((d) =>
            d.id === id
              ? {
                  ...d,
                  status:
                    scenario === 'healthy'
                      ? 'delivered'
                      : scenario === 'flaky'
                        ? 'pending'
                        : 'dead',
                  attemptCount: 1,
                  lastStatusCode: status,
                  attempts: [attempt],
                }
              : d,
          ),
        );

        // Step 2: flaky retries and succeeds with compressed demo delay
        if (scenario === 'flaky') {
          schedule(() => {
            const retryAttempt: DemoAttempt = {
              attemptNumber: 2,
              responseStatus: 200,
              latencyMs: 68,
              outcome: 'succeeded',
              attemptedAt: new Date(Date.now() + 9_000).toISOString(),
              errorMessage: null,
              responseBodySnippet: '{"ok":true,"recovered":true}',
            };
            setItems((prev) =>
              prev.map((d) =>
                d.id === id
                  ? {
                      ...d,
                      status: 'delivered',
                      attemptCount: 2,
                      lastStatusCode: 200,
                      attempts: [...d.attempts, retryAttempt],
                    }
                  : d,
              ),
            );
          }, 1800);
        }
      }, 650);
    },
    [schedule],
  );

  // Simulated real-time incoming webhook stream
  useEffect(() => {
    if (!live) return;
    const interval = window.setInterval(() => {
      const roll = seqRef.current % 7;
      if (roll === 0) emitScenario('dead');
      else if (roll === 3) emitScenario('flaky');
      else emitScenario('healthy');
    }, 3200);
    return () => window.clearInterval(interval);
  }, [live, emitScenario]);

  const counts = useMemo(() => {
    let dead = 0;
    let retrying = 0;
    let delivered = 0;
    let pending = 0;
    for (const d of items) {
      const ds = deriveDisplayStatus(d.status, d.attemptCount);
      if (ds === 'dead') dead += 1;
      else if (ds === 'retrying') retrying += 1;
      else if (ds === 'delivered') delivered += 1;
      else pending += 1;
    }
    const finished = delivered + dead;
    const successRate = finished === 0 ? 100 : Math.round((delivered / finished) * 1000) / 10;
    return { dead, retrying, delivered, pending, successRate };
  }, [items]);

  const filtered = useMemo(() => {
    if (filter === 'all') return items;
    return items.filter((d) => deriveDisplayStatus(d.status, d.attemptCount) === filter);
  }, [items, filter]);

  const selected = filtered.find((d) => d.id === selectedId) ?? filtered[0] ?? null;

  // Keyboard navigation (↑ / ↓)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      ) {
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      if (filtered.length === 0) return;
      e.preventDefault();
      const idx = filtered.findIndex((d) => d.id === selected?.id);
      const nextIdx =
        e.key === 'ArrowDown'
          ? Math.min(filtered.length - 1, idx + 1)
          : Math.max(0, (idx === -1 ? 1 : idx) - 1);
      const next = filtered[nextIdx];
      if (next) setSelectedId(next.id);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [filtered, selected?.id]);

  const handleReplay = (source: DemoDelivery) => {
    const replayId = makeId(seqRef.current++);
    const copy: DemoDelivery = {
      ...source,
      id: replayId,
      status: 'pending',
      attemptCount: 0,
      lastStatusCode: null,
      replayedFromId: source.id,
      createdAt: new Date().toISOString(),
      attempts: [],
    };
    setItems((prev) => [copy, ...prev].slice(0, 30));
    setSelectedId(replayId);
    setReplayNotice(
      `Queued immutable replay ${replayId.slice(0, 13)}… (from ${source.id.slice(0, 13)}…)`,
    );

    schedule(() => {
      const okAttempt: DemoAttempt = {
        attemptNumber: 1,
        responseStatus: 200,
        latencyMs: 54,
        outcome: 'succeeded',
        attemptedAt: new Date().toISOString(),
        errorMessage: null,
        responseBodySnippet: '{"replayed":true,"ok":true}',
      };
      setItems((prev) =>
        prev.map((d) =>
          d.id === replayId
            ? {
                ...d,
                status: 'delivered',
                attemptCount: 1,
                lastStatusCode: 200,
                attempts: [okAttempt],
              }
            : d,
        ),
      );
    }, 900);
  };

  const resetDemo = () => {
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current = [];
    seqRef.current = 106;
    const initial = createInitialDeliveries();
    setItems(initial);
    setFilter('all');
    setSelectedId(initial[0]!.id);
    setReplayNotice(null);
  };

  const latestDead = items.find((d) => d.status === 'dead');

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <header
        style={{
          height: '48px',
          padding: '0 16px',
          background: 'var(--surface)',
          borderBottom: '1px solid var(--rule)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          flexWrap: 'wrap',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
          <Link
            to="/login"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '7px',
              textDecoration: 'none',
              color: 'var(--text)',
              fontWeight: 600,
              fontSize: '14px',
            }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect
                x="1"
                y="1"
                width="14"
                height="14"
                rx="2"
                stroke="var(--brand)"
                strokeWidth="1.5"
              />
              <path
                d="M4 8.5L6.8 11L12 5"
                stroke="var(--brand)"
                strokeWidth="1.7"
                strokeLinecap="square"
              />
            </svg>
            <span>Ackwell</span>
          </Link>
          <span style={{ color: 'var(--rule-strong)' }}>/</span>
          <span
            className="mono"
            style={{ fontSize: '12px', color: 'var(--brand)', fontWeight: 600 }}
          >
            interactive-demo
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <button type="button" className="btn btn-sm" onClick={toggleTheme}>
            {theme === 'light' ? 'Dark' : 'Light'}
          </button>
          <Link to="/login" className="btn btn-sm btn-primary" style={{ textDecoration: 'none' }}>
            Sign in
          </Link>
        </div>
      </header>

      <main
        style={{
          flex: 1,
          width: '100%',
          maxWidth: '1200px',
          margin: '0 auto',
          padding: '20px 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
        }}
      >
        {/* Honest Demo Mode Banner */}
        <section
          style={{
            padding: '10px 12px',
            border: '1px solid var(--retrying)',
            borderLeftWidth: '3px',
            borderRadius: 'var(--r-sm)',
            background: 'var(--retrying-tint)',
            fontSize: '12px',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
          }}
        >
          <span>
            <strong style={{ color: 'var(--retrying)' }}>Interactive Demo</strong> — simulated
            real-time webhook data running locally in your browser (no account required).
          </span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
            <button
              type="button"
              className={live ? 'btn btn-sm btn-primary' : 'btn btn-sm'}
              onClick={() => setLive((v) => !v)}
            >
              {live ? 'Pause live stream' : 'Start live stream'}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => emitScenario('healthy')}>
              + Healthy (200)
            </button>
            <button type="button" className="btn btn-sm" onClick={() => emitScenario('flaky')}>
              + Flaky (503 → 200)
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              onClick={() => emitScenario('dead')}
            >
              + Fail (404 → DLQ)
            </button>
            <button type="button" className="btn btn-sm" onClick={resetDemo}>
              Reset
            </button>
          </div>
        </section>

        {/* 5-Second Alert Strip */}
        {counts.dead > 0 && latestDead ? (
          <section
            aria-live="polite"
            style={{
              padding: '10px 12px',
              background: 'var(--failed-tint)',
              border: '1px solid var(--failed)',
              borderLeftWidth: '3px',
              borderRadius: 'var(--r-sm)',
              fontSize: '13px',
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
            }}
          >
            <span>
              <strong style={{ color: 'var(--failed)' }}>
                {counts.dead} dead-letter {counts.dead === 1 ? 'delivery' : 'deliveries'}
              </strong>{' '}
              — latest on{' '}
              <span className="mono">{latestDead.endpointUrl.replace(/^https?:\/\//, '')}</span>{' '}
              (HTTP {latestDead.lastStatusCode})
            </span>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              onClick={() => setFilter('dead')}
            >
              Show Dead-Letter ({counts.dead})
            </button>
          </section>
        ) : (
          <section
            style={{
              padding: '8px 12px',
              border: '1px solid var(--rule)',
              borderRadius: 'var(--r-sm)',
              fontSize: '12px',
              color: 'var(--muted)',
              background: 'var(--surface)',
            }}
          >
            <span style={{ color: 'var(--delivered)', fontWeight: 600 }}>All quiet</span> — zero
            dead-letter deliveries.
          </section>
        )}

        {/* Quiet Summary Row + Filter Tabs */}
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'flex-end',
            justifyContent: 'space-between',
            gap: '12px',
            paddingBottom: '12px',
            borderBottom: '1px solid var(--rule)',
          }}
        >
          <div>
            <h1 style={{ margin: 0, fontSize: '20px', fontWeight: 600, letterSpacing: '-0.01em' }}>
              The Delivery Ledger
            </h1>
            <dl
              className="tnum"
              style={{
                margin: '6px 0 0 0',
                display: 'flex',
                flexWrap: 'wrap',
                gap: '16px',
                fontSize: '12px',
              }}
            >
              <div>
                <dt style={{ color: 'var(--muted)' }}>Success rate</dt>
                <dd className="mono" style={{ margin: 0, fontWeight: 600, fontSize: '14px' }}>
                  {counts.successRate}%
                </dd>
              </div>
              <div>
                <dt style={{ color: 'var(--muted)' }}>Delivered</dt>
                <dd
                  className="mono"
                  style={{ margin: 0, fontWeight: 500, fontSize: '14px', color: 'var(--muted)' }}
                >
                  {counts.delivered}
                </dd>
              </div>
              <div>
                <dt style={{ color: 'var(--muted)' }}>Retrying</dt>
                <dd
                  className="mono"
                  style={{
                    margin: 0,
                    fontWeight: 600,
                    fontSize: '14px',
                    color: counts.retrying > 0 ? 'var(--retrying)' : 'var(--muted)',
                  }}
                >
                  {counts.retrying}
                </dd>
              </div>
              <div>
                <dt style={{ color: 'var(--muted)' }}>Dead-Letter</dt>
                <dd
                  className="mono"
                  style={{
                    margin: 0,
                    fontWeight: 600,
                    fontSize: '14px',
                    color: counts.dead > 0 ? 'var(--failed)' : 'var(--muted)',
                  }}
                >
                  {counts.dead}
                </dd>
              </div>
            </dl>
          </div>

          <div
            role="tablist"
            aria-label="Filter simulated deliveries"
            style={{ display: 'flex', gap: '6px', overflowX: 'auto' }}
          >
            {(
              [
                ['all', `All (${items.length})`],
                ['dead', `Dead-Letter (${counts.dead})`],
                ['retrying', `Retrying (${counts.retrying})`],
                ['delivered', `Delivered (${counts.delivered})`],
                ['pending', `Pending (${counts.pending})`],
              ] as Array<[DemoFilter, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={filter === id}
                className={filter === id ? 'btn btn-sm btn-primary' : 'btn btn-sm'}
                onClick={() => setFilter(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {replayNotice && (
          <div
            role="status"
            className="enter-subtle"
            style={{
              padding: '8px 12px',
              border: '1px solid var(--delivered)',
              borderLeftWidth: '3px',
              borderRadius: 'var(--r-sm)',
              background: 'var(--delivered-tint)',
              fontSize: '12px',
              color: 'var(--delivered)',
            }}
          >
            {replayNotice}
          </div>
        )}

        {/* Master-Detail Ledger */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
            gap: '16px',
            alignItems: 'start',
          }}
        >
          <div className="panel" style={{ overflow: 'hidden', minWidth: 0 }}>
            <div style={{ overflowX: 'auto' }}>
              <table
                style={{
                  width: '100%',
                  borderCollapse: 'collapse',
                  fontSize: '12px',
                  textAlign: 'left',
                }}
              >
                <thead>
                  <tr
                    style={{
                      background: 'var(--surface-subtle)',
                      borderBottom: '1px solid var(--rule)',
                      color: 'var(--muted)',
                    }}
                  >
                    <th style={{ padding: '8px 10px', fontWeight: 500 }}>Status</th>
                    <th style={{ padding: '8px 8px', fontWeight: 500 }}>Event · Endpoint</th>
                    <th style={{ padding: '8px 8px', fontWeight: 500 }}>Knock Trail</th>
                    <th style={{ padding: '8px 10px', fontWeight: 500, textAlign: 'right' }}>
                      HTTP
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((item) => {
                    const ds = deriveDisplayStatus(item.status, item.attemptCount);
                    const isSelected = selected?.id === item.id;
                    const isDead = item.status === 'dead';
                    return (
                      <tr
                        key={item.id}
                        className="enter-subtle"
                        style={{
                          borderBottom: '1px solid var(--rule)',
                          background: isSelected
                            ? 'var(--surface-subtle)'
                            : isDead
                              ? 'var(--failed-tint)'
                              : 'transparent',
                        }}
                      >
                        <td
                          style={{
                            padding: '9px 10px',
                            borderLeft: isSelected
                              ? '3px solid var(--brand)'
                              : isDead
                                ? '3px solid var(--failed)'
                                : '3px solid transparent',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          <button
                            type="button"
                            onClick={() => setSelectedId(item.id)}
                            style={{
                              background: 'none',
                              border: 'none',
                              padding: 0,
                              cursor: 'pointer',
                              textAlign: 'left',
                            }}
                          >
                            <StatusBadge status={ds} compact />
                          </button>
                        </td>
                        <td style={{ padding: '9px 8px', maxWidth: '200px' }}>
                          <div
                            className="mono"
                            style={{
                              fontWeight: item.status === 'delivered' ? 400 : 600,
                              color: item.status === 'delivered' ? 'var(--muted)' : 'var(--text)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {item.eventType}
                          </div>
                          <div
                            className="mono"
                            style={{
                              color: 'var(--muted)',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {item.endpointUrl.replace(/^https?:\/\//, '')}
                          </div>
                        </td>
                        <td style={{ padding: '9px 8px' }}>
                          <KnockTrail attempts={item.attempts} variant="mini" />
                        </td>
                        <td
                          className="mono"
                          style={{
                            padding: '9px 10px',
                            textAlign: 'right',
                            color:
                              item.lastStatusCode && item.lastStatusCode >= 400
                                ? isDead
                                  ? 'var(--failed)'
                                  : 'var(--retrying)'
                                : 'var(--muted)',
                          }}
                        >
                          {item.lastStatusCode ?? '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div
              style={{ padding: '8px 12px', fontSize: '12px', color: 'var(--muted)' }}
              className="mono"
            >
              ↑ ↓ keys to inspect rows · {live ? 'live stream active' : 'stream paused'}
            </div>
          </div>

          <aside
            className="panel enter-subtle"
            aria-label="Simulated delivery details"
            style={{
              padding: '16px',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
              minWidth: 0,
            }}
          >
            {!selected ? (
              <div style={{ fontSize: '13px', color: 'var(--muted)' }}>
                No rows match the current filter.
              </div>
            ) : (
              <>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    justifyContent: 'space-between',
                    gap: '12px',
                    paddingBottom: '12px',
                    borderBottom: '1px solid var(--rule)',
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <StatusBadge
                      status={deriveDisplayStatus(selected.status, selected.attemptCount)}
                    />
                    <h2
                      className="mono"
                      style={{
                        margin: '8px 0 2px 0',
                        fontSize: '14px',
                        fontWeight: 600,
                        wordBreak: 'break-all',
                      }}
                    >
                      {selected.eventType}
                    </h2>
                    <div
                      className="mono"
                      style={{ fontSize: '12px', color: 'var(--muted)', wordBreak: 'break-all' }}
                    >
                      {selected.endpointUrl}
                    </div>
                  </div>
                  {(selected.status === 'dead' || selected.status === 'delivered') && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => handleReplay(selected)}
                    >
                      Replay
                    </button>
                  )}
                </div>

                <div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: '12px',
                      marginBottom: '6px',
                    }}
                  >
                    <span
                      style={{
                        fontWeight: 600,
                        textTransform: 'uppercase',
                        letterSpacing: '0.04em',
                        color: 'var(--muted)',
                      }}
                    >
                      Knock Trail
                    </span>
                    <span className="mono" style={{ color: 'var(--muted)' }}>
                      {selected.attemptCount}/{selected.maxAttempts} attempts · log scale
                    </span>
                  </div>
                  <div
                    style={{
                      padding: '8px 10px',
                      background: 'var(--bg)',
                      border: '1px solid var(--rule)',
                      borderRadius: 'var(--r-sm)',
                    }}
                  >
                    <KnockTrail attempts={selected.attempts} variant="expanded" />
                  </div>
                </div>

                {selected.attempts.length > 0 && (
                  <div>
                    <div
                      style={{
                        fontSize: '12px',
                        fontWeight: 600,
                        textTransform: 'uppercase',
                        letterSpacing: '0.04em',
                        color: 'var(--muted)',
                        marginBottom: '6px',
                      }}
                    >
                      Last response snippet (4 KB cap)
                    </div>
                    <pre className="code-block">
                      {`HTTP ${selected.attempts[selected.attempts.length - 1]!.responseStatus ?? 'ERR'} · ${selected.attempts[selected.attempts.length - 1]!.latencyMs}ms\n`}
                      {selected.attempts[selected.attempts.length - 1]!.responseBodySnippet}
                    </pre>
                  </div>
                )}

                <div>
                  <div
                    style={{
                      fontSize: '12px',
                      fontWeight: 600,
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em',
                      color: 'var(--muted)',
                      marginBottom: '6px',
                    }}
                  >
                    Event payload
                  </div>
                  <pre className="code-block">{JSON.stringify(selected.payload, null, 2)}</pre>
                </div>

                <div
                  className="mono"
                  style={{
                    fontSize: '12px',
                    color: 'var(--muted)',
                    paddingTop: '8px',
                    borderTop: '1px solid var(--rule)',
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: '12px',
                  }}
                >
                  <span>id: {selected.id.slice(0, 18)}…</span>
                  {selected.replayedFromId && (
                    <span>replayed from: {selected.replayedFromId.slice(0, 18)}…</span>
                  )}
                </div>
              </>
            )}
          </aside>
        </div>
      </main>
    </div>
  );
}
