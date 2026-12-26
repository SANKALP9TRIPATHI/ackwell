import { useEffect, useState } from 'react';
import { NavLink, Outlet, useNavigate, useParams } from 'react-router';
import { apiRequest } from '../api/client';
import type { Workspace, WorkspaceMetrics } from '../api/types';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { LoadingLine } from './LedgerFeedback';
import styles from './WorkspaceShell.module.css';

export interface WorkspaceOutletContext {
  workspace: Workspace;
  metrics: WorkspaceMetrics | null;
  refreshMetrics: () => void;
}

export function WorkspaceShell() {
  const { wsId } = useParams<{ wsId: string }>();
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();

  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [metrics, setMetrics] = useState<WorkspaceMetrics | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadMetrics = async (id: string) => {
    try {
      const m = await apiRequest<WorkspaceMetrics>(`/v1/workspaces/${id}/metrics`);
      setMetrics(m);
    } catch {
      // Non-fatal in shell nav
    }
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    apiRequest<{ items: Workspace[] }>('/v1/workspaces')
      .then((res) => {
        if (!active) return;
        setWorkspaces(res.items);
        if (wsId && res.items.some((w) => w.id === wsId)) {
          void loadMetrics(wsId);
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load workspaces');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [wsId]);

  const currentWorkspace = workspaces.find((w) => w.id === wsId);
  const deadCount = metrics?.deliveriesByStatus.dead ?? 0;

  if (loading) {
    return <LoadingLine label="Opening workspace ledger…" />;
  }

  if (error || !currentWorkspace) {
    return (
      <main className={styles.centered}>
        <div className="panel" style={{ padding: '24px', maxWidth: '420px', width: '100%' }}>
          <h1 style={{ margin: '0 0 8px 0', fontSize: '16px' }}>
            {error ? 'Could not load workspace' : 'Workspace not accessible'}
          </h1>
          <p style={{ margin: '0 0 16px 0', fontSize: '13px', color: 'var(--muted)' }}>
            {error ?? 'This workspace does not exist or you are not a member of it.'}
          </p>
          <button type="button" className="btn btn-primary" onClick={() => navigate('/workspaces')}>
            Back to workspaces
          </button>
        </div>
      </main>
    );
  }

  const contextValue: WorkspaceOutletContext = {
    workspace: currentWorkspace,
    metrics,
    refreshMetrics: () => {
      void loadMetrics(currentWorkspace.id);
    },
  };

  const tabClass = ({ isActive }: { isActive: boolean }) =>
    isActive ? `${styles.tab} ${styles.tabActive}` : styles.tab;

  return (
    <div className={styles.shell}>
      <a href="#main-content" className="sr-only">
        Skip to content
      </a>

      <header className={styles.header}>
        <div className={styles.headerLeft}>
          <NavLink to={`/w/${currentWorkspace.id}`} className={styles.brand}>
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
          </NavLink>

          <span className={styles.slash} aria-hidden="true">
            /
          </span>

          <label className="sr-only" htmlFor="ws-switcher">
            Switch workspace
          </label>
          <select
            id="ws-switcher"
            className={styles.wsSelect}
            value={currentWorkspace.id}
            onChange={(e) => {
              if (e.target.value === '__manage__') navigate('/workspaces');
              else navigate(`/w/${e.target.value}`);
            }}
          >
            {workspaces.map((ws) => (
              <option key={ws.id} value={ws.id}>
                {ws.name}
              </option>
            ))}
            <option value="__manage__">Manage workspaces…</option>
          </select>

          <span className={`mono ${styles.roleChip}`}>{currentWorkspace.role}</span>
        </div>

        <div className={styles.headerRight}>
          <span className={styles.userEmail}>{user?.email}</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={toggleTheme}
            aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`}
          >
            {theme === 'light' ? 'Dark' : 'Light'}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={async () => {
              await logout();
              navigate('/login');
            }}
          >
            Sign out
          </button>
        </div>
      </header>

      <nav className={styles.nav} aria-label="Workspace sections">
        <div className={styles.navInner}>
          <NavLink to={`/w/${currentWorkspace.id}`} end className={tabClass}>
            Overview
          </NavLink>
          <NavLink to={`/w/${currentWorkspace.id}/deliveries`} className={tabClass}>
            Deliveries
          </NavLink>
          <NavLink
            to={`/w/${currentWorkspace.id}/dlq`}
            className={({ isActive }) =>
              `${styles.tab} ${isActive ? styles.tabActive : ''} ${deadCount > 0 ? styles.tabAlert : ''}`
            }
          >
            <span>Dead-Letter</span>
            {deadCount > 0 && <span className={`mono ${styles.dlqCount}`}>{deadCount}</span>}
          </NavLink>
          <NavLink to={`/w/${currentWorkspace.id}/events`} className={tabClass}>
            Events
          </NavLink>
          <NavLink to={`/w/${currentWorkspace.id}/endpoints`} className={tabClass}>
            Endpoints
          </NavLink>
          <NavLink to={`/w/${currentWorkspace.id}/api-keys`} className={tabClass}>
            API Keys
          </NavLink>
        </div>
      </nav>

      <main id="main-content" className={styles.main}>
        <Outlet context={contextValue} />
      </main>
    </div>
  );
}
