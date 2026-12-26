import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { useOutletContext } from 'react-router';
import { apiRequest } from '../api/client';
import { canWrite, type ApiKeyItem } from '../api/types';
import {
  ConfirmDialog,
  CopyOnceSecret,
  EmptyState,
  ErrorNotice,
  LoadingLine,
} from '../components/LedgerFeedback';
import type { WorkspaceOutletContext } from '../components/WorkspaceShell';

export default function ApiKeysPage() {
  const { workspace } = useOutletContext<WorkspaceOutletContext>();
  const writeAllowed = canWrite(workspace.role);

  const [items, setItems] = useState<ApiKeyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [rawKey, setRawKey] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<ApiKeyItem | null>(null);
  const [revoking, setRevoking] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ items: ApiKeyItem[] }>(
        `/v1/workspaces/${workspace.id}/api-keys`,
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
    if (!name.trim()) return;
    setCreating(true);
    setError(null);
    setRawKey(null);
    try {
      const res = await apiRequest<{ apiKey: ApiKeyItem; rawKey: string }>(
        `/v1/workspaces/${workspace.id}/api-keys`,
        {
          method: 'POST',
          body: JSON.stringify({ name: name.trim() }),
        },
      );
      setItems((prev) => [res.apiKey, ...prev]);
      setRawKey(res.rawKey);
      setName('');
    } catch (err) {
      setError(err);
    } finally {
      setCreating(false);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    setError(null);
    try {
      await apiRequest<void>(`/v1/workspaces/${workspace.id}/api-keys/${revokeTarget.id}`, {
        method: 'DELETE',
      });
      setItems((prev) =>
        prev.map((k) =>
          k.id === revokeTarget.id ? { ...k, revokedAt: new Date().toISOString() } : k,
        ),
      );
      setRevokeTarget(null);
    } catch (err) {
      setError(err);
    } finally {
      setRevoking(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
      <div>
        <h1 style={{ margin: 0, fontSize: '20px', fontWeight: 600, letterSpacing: '-0.01em' }}>
          API Keys
        </h1>
        <p style={{ margin: '2px 0 0 0', fontSize: '12px', color: 'var(--muted)' }}>
          Keys authenticate producer requests to <span className="mono">POST /v1/events</span> via{' '}
          <span className="mono">X-API-Key</span>. Only SHA-256 hashes are stored.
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
          can create or revoke API keys.
        </div>
      )}

      {error !== null && <ErrorNotice error={error} onRetry={load} />}

      {rawKey && (
        <CopyOnceSecret label="New API key" secret={rawKey} onDismiss={() => setRawKey(null)} />
      )}

      {writeAllowed && (
        <form
          onSubmit={handleCreate}
          className="panel"
          style={{
            padding: '14px',
            display: 'flex',
            flexWrap: 'wrap',
            gap: '8px',
            alignItems: 'flex-end',
          }}
        >
          <label className="field" style={{ flex: '1 1 220px' }}>
            <span className="field-label">Key label</span>
            <input
              className="input"
              required
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Orders backend producer"
            />
          </label>
          <button type="submit" className="btn btn-primary" disabled={creating}>
            {creating ? 'Generating…' : 'Create API key'}
          </button>
        </form>
      )}

      {loading ? (
        <LoadingLine />
      ) : items.length === 0 ? (
        <EmptyState
          title="No API keys yet"
          description="Create an API key above so your backend service can submit events to Ackwell."
        />
      ) : (
        <div className="panel" style={{ overflowX: 'auto' }}>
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
                <th style={{ padding: '8px 12px', fontWeight: 500 }}>Label</th>
                <th style={{ padding: '8px 8px', fontWeight: 500 }}>Prefix</th>
                <th style={{ padding: '8px 8px', fontWeight: 500 }}>Status</th>
                <th style={{ padding: '8px 8px', fontWeight: 500 }}>Last used</th>
                <th style={{ padding: '8px 12px', fontWeight: 500, textAlign: 'right' }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {items.map((key) => {
                const revoked = key.revokedAt !== null;
                return (
                  <tr key={key.id} style={{ borderTop: '1px solid var(--rule)' }}>
                    <td style={{ padding: '10px 12px', fontWeight: 500 }}>{key.name}</td>
                    <td className="mono" style={{ padding: '10px 8px', color: 'var(--muted)' }}>
                      {key.keyPrefix}…
                    </td>
                    <td
                      className="mono"
                      style={{
                        padding: '10px 8px',
                        color: revoked ? 'var(--failed)' : 'var(--delivered)',
                        fontWeight: 600,
                      }}
                    >
                      {revoked ? 'Revoked' : 'Active'}
                    </td>
                    <td className="mono" style={{ padding: '10px 8px', color: 'var(--muted)' }}>
                      {key.lastUsedAt ? new Date(key.lastUsedAt).toLocaleString() : 'Never'}
                    </td>
                    <td style={{ padding: '10px 12px', textAlign: 'right' }}>
                      {writeAllowed && !revoked ? (
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => setRevokeTarget(key)}
                        >
                          Revoke
                        </button>
                      ) : (
                        <span style={{ color: 'var(--muted)' }}>—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {revokeTarget && (
        <ConfirmDialog
          title="Revoke API key?"
          description={`Any producer using "${revokeTarget.name}" (${revokeTarget.keyPrefix}…) will immediately receive HTTP 401 on POST /v1/events. This cannot be undone.`}
          confirmLabel="Revoke key"
          busy={revoking}
          onConfirm={() => void handleConfirmRevoke()}
          onCancel={() => setRevokeTarget(null)}
        />
      )}
    </div>
  );
}
