import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useOutletContext } from 'react-router';
import { apiRequest } from '../api/client';
import { canWrite, type EndpointItem, type Paginated } from '../api/types';
import {
  ConfirmDialog,
  CopyOnceSecret,
  EmptyState,
  ErrorNotice,
  LoadingLine,
} from '../components/LedgerFeedback';
import type { WorkspaceOutletContext } from '../components/WorkspaceShell';

export default function EndpointsPage() {
  const { workspace, refreshMetrics } = useOutletContext<WorkspaceOutletContext>();
  const writeAllowed = canWrite(workspace.role);

  const [items, setItems] = useState<EndpointItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [eventTypesInput, setEventTypesInput] = useState('*');
  const [creating, setCreating] = useState(false);

  const [newSecret, setNewSecret] = useState<string | null>(null);
  const [testNotice, setTestNotice] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<EndpointItem | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<Paginated<EndpointItem>>(
        `/v1/workspaces/${workspace.id}/endpoints?limit=50`,
      );
      setItems(res.items);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [workspace.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const eventTypes = eventTypesInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    setCreating(true);
    setError(null);
    setNewSecret(null);

    try {
      const res = await apiRequest<{ endpoint: EndpointItem; signingSecret: string }>(
        `/v1/workspaces/${workspace.id}/endpoints`,
        {
          method: 'POST',
          body: JSON.stringify({ url: url.trim(), description: description.trim(), eventTypes }),
        },
      );
      setItems((prev) => [res.endpoint, ...prev]);
      setNewSecret(res.signingSecret);
      setUrl('');
      setDescription('');
      setEventTypesInput('*');
    } catch (err) {
      setError(err);
    } finally {
      setCreating(false);
    }
  };

  const handleToggleActive = async (ep: EndpointItem) => {
    setError(null);
    try {
      const res = await apiRequest<{ endpoint: EndpointItem }>(
        `/v1/workspaces/${workspace.id}/endpoints/${ep.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ isActive: !ep.isActive }),
        },
      );
      setItems((prev) => prev.map((x) => (x.id === ep.id ? res.endpoint : x)));
    } catch (err) {
      setError(err);
    }
  };

  const handleSendTest = async (ep: EndpointItem) => {
    setError(null);
    setTestNotice(null);
    try {
      const res = await apiRequest<{ eventId: string; deliveriesQueued: number }>(
        `/v1/workspaces/${workspace.id}/endpoints/${ep.id}/test`,
        { method: 'POST' },
      );
      setTestNotice(`Queued test event ${res.eventId.slice(0, 13)}… to ${ep.url}.`);
      refreshMetrics();
    } catch (err) {
      setError(err);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    setError(null);
    try {
      await apiRequest<void>(`/v1/workspaces/${workspace.id}/endpoints/${deleteTarget.id}`, {
        method: 'DELETE',
      });
      setItems((prev) => prev.filter((x) => x.id !== deleteTarget.id));
      setDeleteTarget(null);
    } catch (err) {
      setError(err);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div>
        <h1 style={{ margin: 0, fontSize: '20px', fontWeight: 600, letterSpacing: '-0.01em' }}>
          Endpoints
        </h1>
        <p style={{ margin: '2px 0 0 0', fontSize: '12px', color: 'var(--muted)' }}>
          Destination URLs are SSRF-validated on save and again before every delivery attempt.
        </p>
      </div>

      {!writeAllowed && (
        <div
          style={{
            padding: '8px 12px',
            border: '1px solid var(--rule)',
            borderRadius: 'var(--r-sm)',
            fontSize: '12px',
            color: 'var(--muted)',
          }}
        >
          Read-only access (<span className="mono">{workspace.role}</span>). Only owners and admins
          can add, pause, delete, or test endpoints.
        </div>
      )}

      {error !== null && <ErrorNotice error={error} onRetry={load} />}

      {newSecret && (
        <CopyOnceSecret
          label="Endpoint signing secret (HMAC-SHA256)"
          secret={newSecret}
          onDismiss={() => setNewSecret(null)}
        />
      )}

      {testNotice && (
        <div
          role="status"
          className="enter-subtle"
          style={{
            padding: '10px 12px',
            border: '1px solid var(--delivered)',
            borderLeftWidth: '3px',
            borderRadius: 'var(--r-sm)',
            background: 'var(--delivered-tint)',
            fontSize: '13px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '8px',
            flexWrap: 'wrap',
          }}
        >
          <span>{testNotice}</span>
          <Link
            to={`/w/${workspace.id}/deliveries`}
            className="btn btn-sm"
            style={{ textDecoration: 'none' }}
          >
            Watch in Deliveries →
          </Link>
        </div>
      )}

      {writeAllowed && (
        <form
          onSubmit={handleCreate}
          className="panel"
          style={{ padding: '14px', display: 'flex', flexDirection: 'column', gap: '10px' }}
        >
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
              gap: '10px',
            }}
          >
            <label className="field">
              <span className="field-label">Destination URL (https:// required in prod)</span>
              <input
                className="input mono"
                type="url"
                required
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://hooks.example.com/webhooks"
              />
            </label>
            <label className="field">
              <span className="field-label">Event patterns (comma-separated)</span>
              <input
                className="input mono"
                required
                value={eventTypesInput}
                onChange={(e) => setEventTypesInput(e.target.value)}
                placeholder="order.*, payment.failed"
              />
            </label>
            <label className="field">
              <span className="field-label">Description (optional)</span>
              <input
                className="input"
                maxLength={255}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Billing service listener"
              />
            </label>
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button type="submit" className="btn btn-primary" disabled={creating}>
              {creating ? 'Validating URL…' : 'Create endpoint'}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <LoadingLine />
      ) : items.length === 0 ? (
        <EmptyState
          title="No webhook endpoints yet"
          description="Add a destination HTTPS URL above to receive signed events and test retries."
        />
      ) : (
        <ul className="panel" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {items.map((ep, idx) => (
            <li
              key={ep.id}
              style={{
                borderTop: idx > 0 ? '1px solid var(--rule)' : 'none',
                padding: '12px 14px',
                display: 'flex',
                flexWrap: 'wrap',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '10px',
              }}
            >
              <div style={{ minWidth: 0, flex: '1 1 260px' }}>
                <div
                  style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}
                >
                  <span
                    className="mono"
                    style={{
                      fontSize: '12px',
                      fontWeight: 600,
                      color: ep.isActive ? 'var(--delivered)' : 'var(--muted)',
                    }}
                  >
                    {ep.isActive ? '● Active' : '○ Paused'}
                  </span>
                  <span
                    className="mono"
                    style={{ fontSize: '13px', fontWeight: 600, wordBreak: 'break-all' }}
                  >
                    {ep.url}
                  </span>
                </div>
                <div style={{ marginTop: '4px', fontSize: '12px', color: 'var(--muted)' }}>
                  Subscribes: <span className="mono">{ep.eventTypes.join(', ')}</span>
                  {ep.description ? ` · ${ep.description}` : ''}
                </div>
              </div>

              {writeAllowed && (
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void handleSendTest(ep)}
                  >
                    Send Test Event
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void handleToggleActive(ep)}
                  >
                    {ep.isActive ? 'Pause' : 'Resume'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={() => setDeleteTarget(ep)}
                  >
                    Delete
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {deleteTarget && (
        <ConfirmDialog
          title="Delete webhook endpoint?"
          description={`Deleting ${deleteTarget.url} also removes its associated delivery history rows from this workspace.`}
          confirmLabel="Delete endpoint"
          busy={deleting}
          onConfirm={() => void handleConfirmDelete()}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </div>
  );
}
