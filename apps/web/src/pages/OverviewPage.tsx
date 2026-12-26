import { useEffect, useState } from 'react';
import { Link, useOutletContext } from 'react-router';
import { apiRequest } from '../api/client';
import {
  canWrite,
  deriveDisplayStatus,
  type DeliveryListItem,
  type Paginated,
  type WorkspaceMetrics,
} from '../api/types';
import { KnockTrail } from '../components/KnockTrail';
import { EmptyState, ErrorNotice, LoadingLine } from '../components/LedgerFeedback';
import { StatusBadge } from '../components/StatusBadge';
import type { WorkspaceOutletContext } from '../components/WorkspaceShell';

export default function OverviewPage() {
  const { workspace, refreshMetrics } = useOutletContext<WorkspaceOutletContext>();
  const [metrics, setMetrics] = useState<WorkspaceMetrics | null>(null);
  const [deadItems, setDeadItems] = useState<DeliveryListItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [m, dead] = await Promise.all([
        apiRequest<WorkspaceMetrics>(`/v1/workspaces/${workspace.id}/metrics`),
        apiRequest<Paginated<DeliveryListItem>>(
          `/v1/workspaces/${workspace.id}/deliveries?status=dead&limit=5`,
        ),
      ]);
      setMetrics(m);
      setDeadItems(dead.items);
      refreshMetrics();
    } catch (err) {
      setError(err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace.id]);

  if (loading) return <LoadingLine label="Reading ledger summary…" />;
  if (error !== null) return <ErrorNotice error={error} onRetry={load} />;
  if (!metrics) return null;

  const { dead, pending, processing, delivered } = metrics.deliveriesByStatus;
  const totalDeliveries = dead + pending + processing + delivered;
  const isEmpty = metrics.totalEvents === 0 && totalDeliveries === 0;
  const primaryDeadEndpoint = deadItems[0]?.endpointUrl.replace(/^https?:\/\//, '');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {/* 5-Second Alert Strip — quiet when healthy, impossible to miss when failing */}
      {dead > 0 ? (
        <section
          aria-live="polite"
          className="enter-subtle"
          style={{
            padding: '12px 14px',
            background: 'var(--failed-tint)',
            border: '1px solid var(--failed)',
            borderLeftWidth: '3px',
            borderRadius: 'var(--r-sm)',
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            fontSize: '13px',
          }}
        >
          <span>
            <strong style={{ color: 'var(--failed)' }}>
              {dead} dead-letter {dead === 1 ? 'delivery' : 'deliveries'}
            </strong>
            {primaryDeadEndpoint && (
              <span>
                {' '}
                — latest failure on <span className="mono">{primaryDeadEndpoint}</span>
              </span>
            )}
          </span>
          <Link
            to={`/w/${workspace.id}/dlq`}
            className="btn btn-sm btn-danger"
            style={{ textDecoration: 'none' }}
          >
            Inspect Dead-Letter ({dead})
          </Link>
        </section>
      ) : (
        <section
          aria-live="polite"
          style={{
            padding: '10px 14px',
            border: '1px solid var(--rule)',
            borderRadius: 'var(--r-sm)',
            fontSize: '13px',
            color: 'var(--muted)',
            background: 'var(--surface)',
          }}
        >
          <span style={{ color: 'var(--delivered)', fontWeight: 600 }}>All quiet</span> — zero
          dead-letter deliveries in {workspace.name}.
        </section>
      )}

      {/* Quiet Ledger Summary Row (intentionally NOT an identical stat-card grid) */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'baseline',
          justifyContent: 'space-between',
          gap: '16px',
          paddingBottom: '16px',
          borderBottom: '1px solid var(--rule)',
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: '20px', fontWeight: 600, letterSpacing: '-0.01em' }}>
            {workspace.name}
          </h1>
          <dl
            className="tnum"
            style={{
              margin: '8px 0 0 0',
              display: 'flex',
              flexWrap: 'wrap',
              gap: '20px',
              fontSize: '13px',
            }}
          >
            <div>
              <dt style={{ fontSize: '12px', color: 'var(--muted)' }}>Success rate</dt>
              <dd className="mono" style={{ margin: 0, fontWeight: 600, fontSize: '16px' }}>
                {totalDeliveries === 0 ? '—' : `${metrics.successRatePercent}%`}
              </dd>
            </div>
            <div>
              <dt style={{ fontSize: '12px', color: 'var(--muted)' }}>Events ingested</dt>
              <dd className="mono" style={{ margin: 0, fontWeight: 600, fontSize: '16px' }}>
                {metrics.totalEvents}
              </dd>
            </div>
            <div>
              <dt style={{ fontSize: '12px', color: 'var(--muted)' }}>Delivered</dt>
              <dd
                className="mono"
                style={{ margin: 0, fontWeight: 500, fontSize: '16px', color: 'var(--muted)' }}
              >
                {delivered}
              </dd>
            </div>
            <div>
              <dt style={{ fontSize: '12px', color: 'var(--muted)' }}>Pending / Retry</dt>
              <dd
                className="mono"
                style={{
                  margin: 0,
                  fontWeight: 500,
                  fontSize: '16px',
                  color: pending + processing > 0 ? 'var(--retrying)' : 'var(--muted)',
                }}
              >
                {pending + processing}
              </dd>
            </div>
            <div>
              <dt style={{ fontSize: '12px', color: 'var(--muted)' }}>Dead-Letter</dt>
              <dd
                className="mono"
                style={{
                  margin: 0,
                  fontWeight: 600,
                  fontSize: '16px',
                  color: dead > 0 ? 'var(--failed)' : 'var(--muted)',
                }}
              >
                {dead}
              </dd>
            </div>
          </dl>
        </div>

        <Link
          to={`/w/${workspace.id}/endpoints`}
          className="btn btn-primary"
          style={{ textDecoration: 'none' }}
        >
          {canWrite(workspace.role) ? 'Manage endpoints' : 'View endpoints'}
        </Link>
      </div>

      {/* Onboarding Empty State OR Needs Attention List */}
      {isEmpty ? (
        <EmptyState
          title="No webhook activity yet"
          description={
            canWrite(workspace.role)
              ? 'Register your first webhook endpoint and click Send Test Event to watch Ackwell sign, deliver, and record the Knock Trail.'
              : 'No events have been ingested in this workspace yet. Ask an admin to register an endpoint and send a test event.'
          }
          action={
            canWrite(workspace.role) ? (
              <Link
                to={`/w/${workspace.id}/endpoints`}
                className="btn btn-primary"
                style={{ textDecoration: 'none' }}
              >
                Create first endpoint
              </Link>
            ) : undefined
          }
        />
      ) : deadItems.length > 0 ? (
        <section style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2
              style={{
                margin: 0,
                fontSize: '13px',
                fontWeight: 600,
                textTransform: 'uppercase',
                letterSpacing: '0.04em',
                color: 'var(--muted)',
              }}
            >
              Needs attention
            </h2>
            <Link
              to={`/w/${workspace.id}/dlq`}
              style={{ fontSize: '12px', color: 'var(--brand)', textDecoration: 'none' }}
            >
              View all Dead-Letter →
            </Link>
          </div>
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
                  <th style={{ padding: '8px 12px', fontWeight: 500 }}>Status</th>
                  <th style={{ padding: '8px 8px', fontWeight: 500 }}>Event · Endpoint</th>
                  <th style={{ padding: '8px 8px', fontWeight: 500 }}>Knock Trail</th>
                  <th style={{ padding: '8px 12px', fontWeight: 500, textAlign: 'right' }}>
                    Action
                  </th>
                </tr>
              </thead>
              <tbody>
                {deadItems.map((item) => (
                  <tr
                    key={item.id}
                    style={{ borderTop: '1px solid var(--rule)', background: 'var(--failed-tint)' }}
                  >
                    <td style={{ padding: '10px 12px', borderLeft: '3px solid var(--failed)' }}>
                      <StatusBadge
                        status={deriveDisplayStatus(item.status, item.attemptCount)}
                        compact
                      />
                    </td>
                    <td style={{ padding: '10px 8px' }}>
                      <div className="mono" style={{ fontWeight: 600 }}>
                        {item.eventType}
                      </div>
                      <div className="mono" style={{ color: 'var(--muted)' }}>
                        {item.endpointUrl.replace(/^https?:\/\//, '')}
                      </div>
                    </td>
                    <td style={{ padding: '10px 8px' }}>
                      <KnockTrail attempts={item.attemptTrail} variant="mini" />
                    </td>
                    <td style={{ padding: '10px 12px', textAlign: 'right' }}>
                      <Link
                        to={`/w/${workspace.id}/dlq?selected=${item.id}`}
                        className="btn btn-sm"
                        style={{ textDecoration: 'none' }}
                      >
                        Inspect
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : (
        <section
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            fontSize: '13px',
            color: 'var(--muted)',
          }}
        >
          <span>Recent deliveries are healthy.</span>
          <Link
            to={`/w/${workspace.id}/deliveries`}
            style={{ color: 'var(--brand)', textDecoration: 'none' }}
          >
            Open full Deliveries ledger →
          </Link>
        </section>
      )}
    </div>
  );
}
