import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useOutletContext } from 'react-router';
import { apiRequest } from '../api/client';
import type { EventItem, Paginated } from '../api/types';
import { EmptyState, ErrorNotice, LoadingLine } from '../components/LedgerFeedback';
import type { WorkspaceOutletContext } from '../components/WorkspaceShell';

export default function EventsPage() {
  const { workspace } = useOutletContext<WorkspaceOutletContext>();
  const [items, setItems] = useState<EventItem[]>([]);
  const [filterInput, setFilterInput] = useState('');
  const [appliedFilter, setAppliedFilter] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const load = useCallback(
    async (cursor?: string) => {
      if (cursor) setLoadingMore(true);
      else setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: '20' });
        if (appliedFilter) params.set('eventType', appliedFilter);
        if (cursor) params.set('cursor', cursor);

        const res = await apiRequest<Paginated<EventItem>>(
          `/v1/workspaces/${workspace.id}/events?${params.toString()}`,
        );
        if (cursor) setItems((prev) => [...prev, ...res.items]);
        else setItems(res.items);
        setNextCursor(res.nextCursor);
        setHasMore(res.hasMore);
      } catch (err) {
        setError(err);
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [appliedFilter, workspace.id],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const handleFilter = (e: FormEvent) => {
    e.preventDefault();
    setAppliedFilter(filterInput.trim());
  };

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
            Events
          </h1>
          <p style={{ margin: '2px 0 0 0', fontSize: '12px', color: 'var(--muted)' }}>
            Immutable ledger of events ingested via POST /v1/events and test events.
          </p>
        </div>

        <form onSubmit={handleFilter} style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          <label className="sr-only" htmlFor="event-type-filter">
            Filter by exact event type
          </label>
          <input
            id="event-type-filter"
            className="input mono"
            style={{ width: '200px', padding: '5px 8px', fontSize: '12px' }}
            placeholder="order.created"
            value={filterInput}
            onChange={(e) => setFilterInput(e.target.value)}
          />
          <button type="submit" className="btn btn-sm">
            Filter
          </button>
          {appliedFilter && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setFilterInput('');
                setAppliedFilter('');
              }}
            >
              Clear
            </button>
          )}
        </form>
      </div>

      {error !== null && <ErrorNotice error={error} onRetry={() => void load()} />}

      {loading ? (
        <LoadingLine />
      ) : items.length === 0 ? (
        <EmptyState
          title="No events recorded"
          description={
            appliedFilter
              ? `No events match "${appliedFilter}". Clear the filter to view all events.`
              : 'Events appear here as soon as a producer posts to /v1/events or you send a test event.'
          }
        />
      ) : (
        <div className="panel" style={{ overflow: 'hidden' }}>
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
                  <th style={{ padding: '8px 12px', fontWeight: 500 }}>Event type</th>
                  <th style={{ padding: '8px 8px', fontWeight: 500 }}>ID</th>
                  <th style={{ padding: '8px 8px', fontWeight: 500 }}>Idempotency key</th>
                  <th style={{ padding: '8px 12px', fontWeight: 500, textAlign: 'right' }}>
                    Recorded
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((ev) => {
                  const open = expandedId === ev.id;
                  return (
                    <tr
                      key={ev.id}
                      style={{ borderBottom: '1px solid var(--rule)', verticalAlign: 'top' }}
                    >
                      <td style={{ padding: '10px 12px' }}>
                        <button
                          type="button"
                          onClick={() => setExpandedId(open ? null : ev.id)}
                          className="mono"
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            fontWeight: 600,
                            color: 'var(--brand)',
                            cursor: 'pointer',
                            textAlign: 'left',
                          }}
                        >
                          {open ? '▾ ' : '▸ '}
                          {ev.eventType}
                        </button>
                        {ev.isTest && (
                          <span
                            className="mono"
                            style={{
                              marginLeft: '6px',
                              fontSize: '12px',
                              color: 'var(--muted)',
                              border: '1px solid var(--rule)',
                              padding: '0 4px',
                              borderRadius: '2px',
                            }}
                          >
                            test
                          </span>
                        )}
                        {open && (
                          <div className="enter-subtle" style={{ marginTop: '8px' }}>
                            <pre className="code-block">{JSON.stringify(ev.payload, null, 2)}</pre>
                          </div>
                        )}
                      </td>
                      <td
                        className="mono"
                        style={{ padding: '10px 8px', color: 'var(--muted)', whiteSpace: 'nowrap' }}
                      >
                        {ev.id.slice(0, 13)}…
                      </td>
                      <td className="mono" style={{ padding: '10px 8px', color: 'var(--muted)' }}>
                        {ev.idempotencyKey ?? '—'}
                      </td>
                      <td
                        className="mono"
                        style={{
                          padding: '10px 12px',
                          textAlign: 'right',
                          color: 'var(--muted)',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {new Date(ev.createdAt).toLocaleString()}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {hasMore && nextCursor && (
            <div style={{ padding: '10px 12px', display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-sm"
                disabled={loadingMore}
                onClick={() => void load(nextCursor)}
              >
                {loadingMore ? 'Loading…' : 'Load more'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
