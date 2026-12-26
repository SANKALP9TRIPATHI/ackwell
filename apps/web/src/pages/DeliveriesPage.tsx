import { useCallback, useEffect, useState } from 'react';
import { useOutletContext, useSearchParams } from 'react-router';
import { apiRequest } from '../api/client';
import {
  canWrite,
  deriveDisplayStatus,
  type DeliveryDetailResponse,
  type DeliveryListItem,
  type DeliveryStatus,
  type Paginated,
} from '../api/types';
import { KnockTrail } from '../components/KnockTrail';
import { EmptyState, ErrorNotice, LoadingLine } from '../components/LedgerFeedback';
import { StatusBadge } from '../components/StatusBadge';
import type { WorkspaceOutletContext } from '../components/WorkspaceShell';

type FilterValue = 'all' | DeliveryStatus;

export default function DeliveriesPage({ mode = 'all' }: { mode?: 'all' | 'dlq' }) {
  const { workspace, refreshMetrics } = useOutletContext<WorkspaceOutletContext>();
  const [searchParams, setSearchParams] = useSearchParams();

  const initialFilter: FilterValue =
    mode === 'dlq' ? 'dead' : (searchParams.get('status') as FilterValue) || 'all';

  const [filter, setFilter] = useState<FilterValue>(initialFilter);
  const [items, setItems] = useState<DeliveryListItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const [selectedId, setSelectedId] = useState<string | null>(searchParams.get('selected'));
  const [detail, setDetail] = useState<DeliveryDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<unknown>(null);

  const [replaying, setReplaying] = useState(false);
  const [replayNote, setReplayNote] = useState<{ deliveryId: string; status: string } | null>(null);
  const [liveRefresh, setLiveRefresh] = useState(false);

  useEffect(() => {
    setFilter(mode === 'dlq' ? 'dead' : 'all');
  }, [mode]);

  const loadList = useCallback(
    async (cursor?: string) => {
      if (cursor) setLoadingMore(true);
      else setLoading(true);
      setError(null);

      try {
        const params = new URLSearchParams({ limit: '20' });
        if (filter !== 'all') params.set('status', filter);
        if (cursor) params.set('cursor', cursor);

        const res = await apiRequest<Paginated<DeliveryListItem>>(
          `/v1/workspaces/${workspace.id}/deliveries?${params.toString()}`,
        );

        if (cursor) {
          setItems((prev) => [...prev, ...res.items]);
        } else {
          setItems(res.items);
          setSelectedId((prev) => {
            if (prev && res.items.some((i) => i.id === prev)) return prev;
            return res.items[0]?.id ?? null;
          });
        }
        setNextCursor(res.nextCursor);
        setHasMore(res.hasMore);
      } catch (err) {
        setError(err);
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [filter, workspace.id],
  );

  useEffect(() => {
    void loadList();
  }, [loadList]);

  // Optional real-time polling toggle (off by default to protect free-tier DB/Redis quotas)
  useEffect(() => {
    if (!liveRefresh) return;
    const id = window.setInterval(() => {
      void loadList();
      refreshMetrics();
    }, 5000);
    return () => window.clearInterval(id);
  }, [liveRefresh, loadList, refreshMetrics]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      return;
    }
    let active = true;
    setDetailLoading(true);
    setDetailError(null);
    setReplayNote(null);

    apiRequest<DeliveryDetailResponse>(`/v1/workspaces/${workspace.id}/deliveries/${selectedId}`)
      .then((res) => {
        if (active) setDetail(res);
      })
      .catch((err) => {
        if (active) setDetailError(err);
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });

    return () => {
      active = false;
    };
  }, [selectedId, workspace.id]);

  // Honest async replay polling — stops when terminal status reached or component unmounts
  useEffect(() => {
    if (!replayNote || replayNote.status === 'delivered' || replayNote.status === 'dead') return;
    let attempts = 0;
    const timer = window.setInterval(async () => {
      attempts += 1;
      if (attempts > 15) {
        window.clearInterval(timer);
        return;
      }
      try {
        const d = await apiRequest<DeliveryDetailResponse>(
          `/v1/workspaces/${workspace.id}/deliveries/${replayNote.deliveryId}`,
        );
        setReplayNote({ deliveryId: d.delivery.id, status: d.delivery.status });
        if (d.delivery.status === 'delivered' || d.delivery.status === 'dead') {
          window.clearInterval(timer);
          void loadList();
          refreshMetrics();
        }
      } catch {
        window.clearInterval(timer);
      }
    }, 1500);

    return () => window.clearInterval(timer);
  }, [replayNote, workspace.id, loadList, refreshMetrics]);

  // Keyboard navigation (↑ / ↓ moves selected ledger row)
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
      if (items.length === 0) return;
      e.preventDefault();
      const idx = items.findIndex((i) => i.id === selectedId);
      const nextIdx =
        e.key === 'ArrowDown'
          ? Math.min(items.length - 1, idx + 1)
          : Math.max(0, (idx === -1 ? 1 : idx) - 1);
      const nextItem = items[nextIdx];
      if (nextItem) {
        setSelectedId(nextItem.id);
        setSearchParams(
          (prev) => {
            const copy = new URLSearchParams(prev);
            copy.set('selected', nextItem.id);
            return copy;
          },
          { replace: true },
        );
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [items, selectedId, setSearchParams]);

  const handleReplay = async () => {
    if (!detail) return;
    setReplaying(true);
    setDetailError(null);
    try {
      const res = await apiRequest<{ deliveryId: string; status: string }>(
        `/v1/workspaces/${workspace.id}/deliveries/${detail.delivery.id}/replay`,
        { method: 'POST' },
      );
      setReplayNote(res);
      refreshMetrics();
    } catch (err) {
      setDetailError(err);
    } finally {
      setReplaying(false);
    }
  };

  const tabs: Array<{ id: FilterValue; label: string }> = [
    { id: 'all', label: 'All' },
    { id: 'dead', label: 'Dead-Letter' },
    { id: 'pending', label: 'Pending / Retry' },
    { id: 'delivered', label: 'Delivered' },
  ];

  const writeAllowed = canWrite(workspace.role);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'flex-end',
          justifyContent: 'space-between',
          gap: '12px',
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: '20px', fontWeight: 600, letterSpacing: '-0.01em' }}>
            {mode === 'dlq' ? 'Dead-Letter Queue' : 'Deliveries'}
          </h1>
          <p style={{ margin: '2px 0 0 0', fontSize: '12px', color: 'var(--muted)' }}>
            {mode === 'dlq'
              ? 'Deliveries exhausted after retries or failed fast on non-retryable 4xx/3xx. Inspect and replay cleanly.'
              : 'Flat delivery ledger. Healthy rows stay quiet; click or press ↑ ↓ to inspect the Knock Trail.'}
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            className={liveRefresh ? 'btn btn-sm btn-primary' : 'btn btn-sm'}
            aria-pressed={liveRefresh}
            onClick={() => setLiveRefresh((v) => !v)}
          >
            {liveRefresh ? 'Live (5s)' : 'Auto-refresh'}
          </button>

          {mode === 'all' && (
            <div
              role="tablist"
              aria-label="Filter deliveries by status"
              style={{ display: 'flex', gap: '6px', overflowX: 'auto' }}
            >
              {tabs.map((t) => {
                const active = filter === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setFilter(t.id)}
                    className={active ? 'btn btn-sm btn-primary' : 'btn btn-sm'}
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {error !== null && <ErrorNotice error={error} onRetry={() => void loadList()} />}

      {loading ? (
        <LoadingLine />
      ) : items.length === 0 ? (
        <EmptyState
          title={mode === 'dlq' ? 'Dead-letter queue is empty' : 'No deliveries found'}
          description={
            mode === 'dlq'
              ? 'Nothing has exhausted retries or failed permanently in this workspace.'
              : 'Send a test event from Endpoints or POST to /v1/events with an API key.'
          }
        />
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))',
            gap: '16px',
            alignItems: 'start',
          }}
        >
          {/* Master Table */}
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
                  {items.map((item) => {
                    const displayStatus = deriveDisplayStatus(item.status, item.attemptCount);
                    const isSelected = item.id === selectedId;
                    const isDead = item.status === 'dead';
                    return (
                      <tr
                        key={item.id}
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
                            <StatusBadge status={displayStatus} compact />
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
                          <KnockTrail attempts={item.attemptTrail} variant="mini" />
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
              style={{
                padding: '8px 12px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                fontSize: '12px',
                color: 'var(--muted)',
              }}
            >
              <span className="mono">↑ ↓ keys to move</span>
              {hasMore && nextCursor && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={loadingMore}
                  onClick={() => void loadList(nextCursor)}
                >
                  {loadingMore ? 'Loading…' : 'Load more'}
                </button>
              )}
            </div>
          </div>

          {/* Detail Inspector with Signature Expanded Knock Trail */}
          <aside
            className="panel enter-subtle"
            aria-label="Delivery details"
            style={{
              padding: '16px',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
              minWidth: 0,
            }}
          >
            {detailLoading ? (
              <LoadingLine label="Loading attempt trail…" />
            ) : detailError !== null ? (
              <ErrorNotice error={detailError} />
            ) : !detail ? (
              <div style={{ color: 'var(--muted)', fontSize: '13px' }}>
                Select a delivery row to inspect attempts and replay.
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
                      status={deriveDisplayStatus(
                        detail.delivery.status,
                        detail.delivery.attemptCount,
                      )}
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
                      {detail.event.eventType}
                    </h2>
                    <div
                      className="mono"
                      style={{ fontSize: '12px', color: 'var(--muted)', wordBreak: 'break-all' }}
                    >
                      {detail.endpointUrl}
                    </div>
                  </div>

                  {writeAllowed &&
                    (detail.delivery.status === 'dead' ||
                      detail.delivery.status === 'delivered') && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={replaying}
                        onClick={() => void handleReplay()}
                      >
                        {replaying ? 'Queueing…' : 'Replay'}
                      </button>
                    )}
                </div>

                {replayNote && (
                  <div
                    role="status"
                    className="enter-subtle"
                    style={{
                      padding: '8px 10px',
                      fontSize: '12px',
                      borderRadius: 'var(--r-sm)',
                      border: `1px solid ${
                        replayNote.status === 'delivered'
                          ? 'var(--delivered)'
                          : replayNote.status === 'dead'
                            ? 'var(--failed)'
                            : 'var(--brand)'
                      }`,
                      color:
                        replayNote.status === 'delivered'
                          ? 'var(--delivered)'
                          : replayNote.status === 'dead'
                            ? 'var(--failed)'
                            : 'var(--text)',
                    }}
                  >
                    Replay copy <span className="mono">{replayNote.deliveryId.slice(0, 13)}…</span>{' '}
                    status: <strong className="mono">{replayNote.status}</strong>. Original delivery
                    history stays immutable.
                  </div>
                )}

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
                      {detail.delivery.attemptCount}/{detail.delivery.maxAttempts} attempts · log
                      scale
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
                    <KnockTrail attempts={detail.attempts} variant="expanded" />
                  </div>
                </div>

                {detail.attempts.length > 0 && (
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
                      {`HTTP ${detail.attempts[detail.attempts.length - 1]!.responseStatus ?? 'ERR'} · ${detail.attempts[detail.attempts.length - 1]!.latencyMs}ms\n`}
                      {detail.attempts[detail.attempts.length - 1]!.errorMessage
                        ? `${detail.attempts[detail.attempts.length - 1]!.errorMessage}\n`
                        : ''}
                      {detail.attempts[detail.attempts.length - 1]!.responseBodySnippet ||
                        '(empty body)'}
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
                  <pre className="code-block">{JSON.stringify(detail.event.payload, null, 2)}</pre>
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
                  <span>delivery: {detail.delivery.id.slice(0, 13)}…</span>
                  {detail.delivery.replayedFromId && (
                    <span>replayed from: {detail.delivery.replayedFromId.slice(0, 13)}…</span>
                  )}
                </div>
              </>
            )}
          </aside>
        </div>
      )}
    </div>
  );
}
