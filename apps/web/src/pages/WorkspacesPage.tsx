import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { apiRequest } from '../api/client';
import type { Workspace } from '../api/types';
import { EmptyState, ErrorNotice, LoadingLine } from '../components/LedgerFeedback';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';

export default function WorkspacesPage() {
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();

  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ items: Workspace[] }>('/v1/workspaces');
      setWorkspaces(res.items);
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const res = await apiRequest<{ workspace: { id: string } }>('/v1/workspaces', {
        method: 'POST',
        body: JSON.stringify({ name: name.trim() }),
      });
      navigate(`/w/${res.workspace.id}`);
    } catch (err) {
      setError(err);
    } finally {
      setCreating(false);
    }
  };

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <header
        style={{
          height: '48px',
          padding: '0 24px',
          background: 'var(--surface)',
          borderBottom: '1px solid var(--rule)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 600 }}>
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
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span style={{ fontSize: '12px', color: 'var(--muted)' }}>{user?.email}</span>
          <button type="button" className="btn btn-sm" onClick={toggleTheme}>
            {theme === 'light' ? 'Dark' : 'Light'}
          </button>
          <button type="button" className="btn btn-sm" onClick={logout}>
            Sign out
          </button>
        </div>
      </header>

      <main
        style={{
          maxWidth: '720px',
          width: '100%',
          margin: '0 auto',
          padding: '24px 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: '20px',
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: '20px', fontWeight: 600, letterSpacing: '-0.01em' }}>
            Workspaces
          </h1>
          <p style={{ margin: '4px 0 0 0', fontSize: '13px', color: 'var(--muted)' }}>
            Each workspace isolates its own webhook endpoints, API keys, events, and dead-letter
            queue.
          </p>
        </div>

        {error !== null && <ErrorNotice error={error} onRetry={load} />}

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
            <span className="field-label">New workspace name</span>
            <input
              className="input"
              required
              minLength={2}
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Acme Production"
            />
          </label>
          <button type="submit" className="btn btn-primary" disabled={creating}>
            {creating ? 'Creating…' : 'Create workspace'}
          </button>
        </form>

        {loading ? (
          <LoadingLine />
        ) : workspaces.length === 0 ? (
          <EmptyState
            title="No workspaces yet"
            description="Create your first workspace above to register a webhook endpoint and start inspecting deliveries."
          />
        ) : (
          <ul className="panel" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {workspaces.map((ws, idx) => (
              <li
                key={ws.id}
                style={{
                  borderTop: idx > 0 ? '1px solid var(--rule)' : 'none',
                }}
              >
                <Link
                  to={`/w/${ws.id}`}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '12px',
                    padding: '12px 16px',
                    textDecoration: 'none',
                    color: 'var(--text)',
                  }}
                >
                  <div>
                    <div style={{ fontWeight: 600, fontSize: '14px' }}>{ws.name}</div>
                    <div className="mono" style={{ fontSize: '12px', color: 'var(--muted)' }}>
                      {ws.slug}
                    </div>
                  </div>
                  <span
                    className="mono"
                    style={{
                      fontSize: '12px',
                      color: 'var(--muted)',
                      border: '1px solid var(--rule)',
                      padding: '2px 6px',
                      borderRadius: '2px',
                    }}
                  >
                    {ws.role}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}
